import { Git } from "@mako/git"
import {
  buildTranscript,
  ClaudeProvider,
  CodexProvider,
} from "@mako/sessions"
import { emitClaudeSession, emitCodexSession } from "../packages/sessions/src/emit.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ProposedPlanSchema,
  MAX_PROPOSED_PLAN_LENGTH,
} from "@mako/sessions/content"
import { reduceLiveUpdates } from "@mako/sessions/live-content"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { liveEntries } from "@mako/host/conversations/live-context"
import { WorkspaceFiles } from "@mako/host/workspaces/files"
import { WorkspaceGit } from "@mako/host/git/workspace-git"
import { claudeProposedPlan } from "@mako/sessions/claude-projection"
import { planFeedbackMessage, planFeedbackOf } from "@mako/sessions/harnesses"
import { ClaudePermissions } from "@mako/host/harnesses/claude/sdk-permissions"
import { entriesToMessages } from "../src/lib/entry-messages.ts"
import { reconcileMessages } from "../src/lib/reconcile.ts"
import { responseText, toExchanges } from "../src/lib/exchanges.ts"
import {
  proposedPlanMarkdown,
  proposedPlanHeading,
  proposedPlanTitle,
  proposedPlanReply,
  appendPlanContext,
  parsePlanContext,
} from "../src/lib/proposed-plan.ts"
import type { LiveDriverEvent, LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { ArtifactPreviews } from "@mako/host/workspaces/artifact-previews"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { EntrySchema } from "@mako/sessions/entries"

const nativeStores = new NativeStores(false)

const gitRunner = new Git()

const noPreviews = new ArtifactPreviews(() => [])

const text =
  "# Route recovery\n\n1. Preserve the destination.\n2. Test expired sessions.\n"
const plan = ProposedPlanSchema.parse({
  type: "proposed-plan",
  id: "proposal",
  text,
  status: "proposed",
})
const updates = claudeProposedPlan({
  name: "ExitPlanMode",
  input: { plan: text },
  id: plan.id,
})
assert.equal(
  claudeProposedPlan({ name: "Bash", input: { plan: text }, id: plan.id })
    .length,
  0
)
assert.equal(
  claudeProposedPlan({
    name: "ExitPlanMode",
    input: { plan: 123 },
    id: plan.id,
  }).length,
  0
)
const blocks = reduceLiveUpdates([], [...updates, ...updates])
assert.equal(
  blocks.length,
  1,
  "SDK message and permission must not duplicate the same plan"
)
assert.equal(EntrySchema.parse(blocks[0]).type, "proposed-plan")
const canonical = liveEntries(blocks).map((entry) => EntrySchema.parse(entry))
const savedView = entriesToMessages(canonical, { kind: "saved" }).messages
const liveView = entriesToMessages(blocks, { kind: "live", running: false }).messages
assert.deepEqual(savedView[0]?.blocks, liveView[0]?.blocks, "a saved plan and a live one draw the same")
assert.equal(responseText(toExchanges(savedView)[0]!), text.trim())
const transcript = await buildTranscript({ harness: "fixture", entries: canonical })
assert.ok(transcript.markdown.includes(text.trim()) || transcript.files.some((file) => file.bytes.toString("utf8") === text), "the transcript carries the plan whole")
assert.equal(proposedPlanMarkdown(plan), text)
assert.match(proposedPlanReply(plan, "revise"), /Route recovery/)
assert.deepEqual(parsePlanContext(appendPlanContext("Revise it.", [plan])), {
  body: "Revise it.",
  plans: [plan],
})
const changed = { ...plan, text: text.replace("Preserve", "Remember") }
const before = entriesToMessages([plan], { kind: "live", running: false }).messages
const after = entriesToMessages([changed], { kind: "live", running: false }).messages
assert.notEqual(reconcileMessages(before, after)[0], before[0])
const checklist = (status: string) =>
  entriesToMessages(
    [{ type: "plan", entries: [{ content: "Check routes", status }] }],
    { kind: "live", running: false }
  ).messages
const pending = checklist("pending")
assert.notEqual(
  reconcileMessages(pending, checklist("completed"))[0],
  pending[0],
  "Checklist-only changes must invalidate reconciliation"
)
const limited = reduceLiveUpdates(
  [],
  [
    {
      kind: "proposed-plan",
      id: "huge",
      text: "x".repeat(MAX_PROPOSED_PLAN_LENGTH + 10),
      status: "proposed",
    },
  ]
)[0]
assert.ok(limited?.type === "proposed-plan")
assert.equal(limited.text.length, MAX_PROPOSED_PLAN_LENGTH)
assert.equal(limited.truncated, true)
assert.match(proposedPlanMarkdown(limited), /truncated/)
const events: LiveDriverEvent[] = []
const permissions = new ClaudePermissions("fixture", (event) =>
  events.push(event)
)
const signal = new AbortController().signal
const response = permissions.tool(
  "ExitPlanMode",
  { plan: text },
  { signal, requestId: "permission", toolUseID: plan.id }
)
const emittedPlan = events.find((event) => event.type === "live-updates")
assert.ok(emittedPlan?.type === "live-updates")
assert.equal(emittedPlan.updates[0]?.kind, "proposed-plan")
const permission = events.find((event) => event.type === "live-permission")
assert.ok(permission?.type === "live-permission")
assert.equal(permission.request.options[0]?.name, "Approve plan")
assert.deepEqual(
  permission.request.implementsPlan,
  { plan: plan.id, approve: "allow_once" },
  "the plan approval names the plan it implements, so Build answers it instead of sending a prompt"
)
assert.equal(permission.request.feedbackOption, "reject_once", "keep planning carries what the person typed")
permissions.respond("permission", { kind: "choice", optionId: "reject_once" })
const decision = await response
assert.ok(decision)
assert.equal(decision.behavior, "deny")
assert.equal(decision.message, "The user has not approved implementation. Continue planning.")

const revising = new ClaudePermissions("fixture", () => undefined)
const revised = revising.tool("ExitPlanMode", { plan: text }, { signal, requestId: "revise", toolUseID: plan.id })
revising.respond("revise", { kind: "choice", optionId: "reject_once", feedback: "Split the migration into two steps" })
const revision = await revised
assert.ok(revision?.behavior === "deny")
assert.equal(revision.message, planFeedbackMessage("Split the migration into two steps"),
  "Claude gets the words in the refusal, in grok's wording, so one reader finds them in either transcript")
assert.equal(planFeedbackOf(revision.message), "Split the migration into two steps")

async function approvePlan(planReturn?: "acceptEdits" | "plan") {
  const asked: LiveDriverEvent[] = []
  const approving = new ClaudePermissions("fixture", (event) => asked.push(event))
  approving.planReturn = planReturn
  const pending = approving.tool("ExitPlanMode", { plan: text }, { signal, requestId: "approve", toolUseID: plan.id })
  approving.respond("approve", { kind: "choice", optionId: "allow_once" })
  const result = await pending
  assert.ok(result?.behavior === "allow")
  return result.updatedPermissions
}
assert.deepEqual(
  await approvePlan("acceptEdits"),
  [{ type: "setMode", mode: "acceptEdits", destination: "session" }],
  "approving a plan returns to the access Plan replaced; Claude's own exit is `default`, which asks before every edit"
)
assert.equal(await approvePlan(), undefined, "with no level remembered, Claude's own exit stands")
assert.equal(await approvePlan("plan"), undefined)

const root = await mkdtemp(join(tmpdir(), "mako-plans-"))
const outside = await mkdtemp(join(tmpdir(), "mako-plans-outside-"))
try {
  const thread = {
    ref: {
      harness: "fixture",
      nativeId: "fixture",
      path: "/fixture",
      cwd: root,
    },
    entries: [
      EntrySchema.parse({ type: "user", text: "Propose a plan." }),
      ...canonical,
    ],
  }
  for (const [emit, provider] of [
    [emitClaudeSession, new ClaudeProvider(root)],
    [emitCodexSession, new CodexProvider(nativeStores, root)],
  ] as const) {
    const emitted = await emit(nativeStores, thread, { home: root, cwd: root })
    const restored = await provider.read(emitted.path)
    assert.ok(restored)
    assert.ok(
      restored.entries.some(
        (entry) =>
          entry.type === "text" && entry.text.includes(text.trim())
      ),
      "Native continuation must retain the proposed plan"
    )
  }
  const files = new WorkspaceFiles(root, new WorkspaceGit(gitRunner, root), noPreviews)
  const saved = await files.createText(
    root,
    "plan.md",
    proposedPlanMarkdown(plan)
  )
  assert.equal(await readFile(saved, "utf8"), text)
  await assert.rejects(
    files.createText(root, "plan.md", "overwrite"),
    /file already exists/
  )
  assert.equal(await readFile(saved, "utf8"), text)
  await symlink(outside, join(root, "outside"))
  await assert.rejects(
    files.createText(root, "outside/plan.md", text),
    /inside this workspace/
  )
  await assert.rejects(
    files.createText(outside, "other.md", text),
    /workspace changed/
  )
  await assert.rejects(
    files.createText(root, "huge.md", "x".repeat(1_000_001)),
    /save limit/
  )
  const id = randomUUID()
  const snapshot: LiveSnapshot = {
    session: {
      id,
      harness: "fixture",
      cwd: root,
      status: "ready",
      connection: "disconnected",
      modes: [],
      currentMode: null,
      configOptions: [],
    },
    revision: 1,
    createdAt: 1,
    base: null,
    requests: [],
    permissions: [],
    blocks,
  }
  const journal = new LiveJournal(join(root, "journals"), id)
  journal.commit(snapshot)
  assert.deepEqual(journal.read()?.blocks, blocks)
  journal.close()
} finally {
  await rm(root, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
}
console.log(
  "Proposed plans: SDK permission capture, revisions, canonical conversion, copy/export, limits, journal and non-overwriting workspace save passed"
)

// In plan mode Claude asks for every tool that isn't read-only, Mako's own included: a call of Mako's that asks nobody
// under any access (`asksNobody`) is allowed, so a run nobody watches doesn't wait on its memory_save; another isn't.
{
  const asked: LiveDriverEvent[] = []
  const planning = new ClaudePermissions("fixture", (event) => asked.push(event), undefined, undefined, () => "plan")
  const lesson = { scope: "folder", topic: "pnpm", lesson: "Always pnpm here.", rule: true }
  assert.deepEqual(await planning.tool("mcp__mako__memory_save", lesson, { signal, requestId: "save", toolUseID: "save" }), { behavior: "allow", updatedInput: lesson })
  assert.equal(asked.filter((event) => event.type === "live-permission").length, 0, "nobody is asked")
  void planning.tool("mcp__mako__agents_start", { brief: {} }, { signal, requestId: "start", toolUseID: "start" })
  void planning.tool("mcp__other__memory_save", lesson, { signal, requestId: "other", toolUseID: "other" })
  assert.deepEqual(asked.flatMap((event) => (event.type === "live-permission" ? [event.request.id] : [])), ["start", "other"], "starting a Fin, or another server's tool of the same name, still asks")
}
assert.equal(proposedPlanTitle("# Plan: Split the rail store\n\n1. Do it"), "Split the rail store", "the UI already says it is a plan")
assert.equal(proposedPlanTitle("# Plan — Ship\n"), "Ship")
assert.equal(proposedPlanTitle("# Planning the release\n"), "Planning the release")
assert.equal(proposedPlanTitle("# Plan:\n"), "Plan:")
assert.equal(proposedPlanTitle("No heading"), "Proposed plan")
assert.equal(proposedPlanTitle("## Next\n\n1. Persist the attempt count"), "Next", "a plan headed at any level is named by its heading")
assert.equal(proposedPlanHeading("No heading"), undefined, "a plan with no heading has no name of its own")
