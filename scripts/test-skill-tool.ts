import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentAskWant } from "@mako/host/contracts/agent-asks"
import { agentAskLine } from "@mako/host/contracts/agent-asks"
import { SkillProposalSchema, type SkillActResult } from "@mako/host/contracts/skill-tool"
import { discoverSkillRecords } from "@mako/host/tools/skill-registry"
import { SkillTool } from "@mako/host/tools/skill-tool"
import { ProposalFile } from "@mako/host/base/proposal-file"
import { RemovalHold } from "@mako/host/base/config-proposals"

/**
 * The `skill` tool: a Thread's own skill is written at once; the project's and the person's are proposals the person
 * approves where the change is shown, applied only while what they change is what was proposed against, unless the
 * person lets agents add them; a run of removals is held either way; a skill holding a secret is refused. Scratch
 * folders, stand-ins for the asks, the notes and the account follow.
 */
const root = await mkdtemp(join(tmpdir(), "mako-skill-tool-"))
try {
  const project = join(root, "project")
  const thread = join(root, "thread")
  const agentsRoot = join(root, "home", ".agents", "skills")
  await mkdir(project, { recursive: true })
  const asks: Array<{ conversation: string; want: AgentAskWant }> = []
  const notes: string[] = []
  let addTools = false
  let spread = 0
  let now = 1_000
  const file = join(root, "data", "proposals", "skill.json")
  const tool = (store = new ProposalFile(file, SkillProposalSchema)) => new SkillTool({
    conversationOf: (session) => (session === "s-1" ? "conv-1" : undefined),
    cwdOf: () => project,
    harnessOf: () => "codex",
    titleOf: () => "Skills",
    threadFolder: async () => thread,
    discover: async (cwd) => ({
      cwd, generatedAt: 0,
      skills: await discoverSkillRecords([{ provider: "agents", account: "local", scope: "workspace", root: join(cwd, ".agents", "skills") }]),
      providers: [{ id: "codex", label: "Codex", account: "default", available: true, readsUniversalRoot: true, readsWorkspace: true }],
    }),
    agentsRoot,
    backups: join(root, "data", "backups", "skills"),
    addTools: () => addTools,
    spread: async () => void spread++,
    store,
    removals: new RemovalHold(() => now),
    proposals: {
      asks: { raise: (conversation, want) => (asks.push({ conversation, want }), `ask-${asks.length}`), settle: () => {} },
      tell: async (_conversation, _request, text) => void notes.push(text),
      uuid: (name) => `id-${Buffer.from(name).toString("hex").slice(-24)}`,
      now: () => now,
    },
  })
  const skills = tool()
  const agent = { kind: "agent" as const, session: "s-1" }
  const act = (input: Parameters<SkillTool["act"]>[1]) => skills.act(agent, input)
  const outcome = (result: SkillActResult) => ("outcome" in result ? result.outcome : `refused ${result.refused}`)

  // A Thread's own skill: at once, read back, listed for the harness to read, changed and removed into the backups.
  assert.equal(outcome(await act({ action: "create", name: "fix-flakes", description: "Use when a test flakes.", body: "Rerun it three times.", clientKey: "t1" })), "done")
  const read = await act({ action: "read", name: "fix-flakes", clientKey: "t2" })
  assert.ok("outcome" in read && read.outcome === "read" && read.body === "Rerun it three times.")
  const listed = await act({ action: "list", clientKey: "t3" })
  assert.ok("outcome" in listed && listed.outcome === "listed")
  assert.deepEqual(listed.skills, [{ name: "fix-flakes", description: "Use when a test flakes.", scope: "thread", loads: "skill read" }])
  assert.equal(outcome(await act({ action: "create", name: "fix-flakes", description: "Again.", body: "Again.", clientKey: "t4" })), "refused invalid", "create doesn't replace")
  assert.equal(outcome(await act({ action: "edit", name: "fix-flakes", description: "Use when a test flakes.", body: "Rerun it five times.", clientKey: "t5" })), "done")
  const updated = await act({ action: "read", name: "fix-flakes", clientKey: "read-current" })
  assert.ok("outcome" in updated && updated.outcome === "read" && updated.body === "Rerun it five times.")
  assert.equal(outcome(await act({ action: "remove", name: "fix-flakes", clientKey: "t6" })), "done")
  assert.equal(outcome(await act({ action: "read", name: "fix-flakes", clientKey: "read-missing" })), "refused missing")
  assert.equal(existsSync(join(thread, "skills", "fix-flakes")), false)
  const [kept] = await readdir(join(root, "data", "backups", "skills"))
  assert.ok((await readdir(join(root, "data", "backups", "skills", kept!))).some((name) => name.startsWith("fix-flakes-")), "removed into Mako's backups")
  console.log("ok  a Thread's own skill is made, read, listed, changed and removed at once")

  // The project's: a proposal, the same one on a repeat, applied once the person approves where it's shown.
  const proposed = await act({ action: "create", scope: "project", name: "release", description: "Use to cut a release.", body: "Tag, then push.", why: "We release weekly.", clientKey: "p1" })
  assert.ok("outcome" in proposed && proposed.outcome === "proposed")
  const again = await act({ action: "create", scope: "project", name: "release", description: "Use to cut a release.", body: "Tag, then push.", clientKey: "p1" })
  assert.ok("outcome" in again && again.outcome === "proposed" && again.proposal === proposed.proposal, "a repeat is the same proposal")
  assert.equal(asks.length, 1)
  assert.equal(agentAskLine(asks[0]!.want), "Wants to add the skill release")
  assert.ok(asks[0]!.want.kind === "proposal" && asks[0]!.want.cwd === project, "its card names the project")
  assert.equal(existsSync(join(project, ".agents", "skills", "release")), false, "nothing written yet")
  const card = skills.view((await skills.ready()).proposal(proposed.proposal)!)
  assert.deepEqual(card.form, { fields: [{ label: "Name", after: "release" }, { label: "Description", after: "Use to cut a release." }], prose: { unit: "paragraph", before: [], after: ["Tag, then push."] } }, "its card reads SKILL.md as a form, never its lines")
  assert.equal(card.project, project, "and names the project")
  const decided = await (await skills.ready()).decide(proposed.proposal, true)
  assert.equal(decided.status, "approved")
  assert.match(await readFile(join(project, ".agents", "skills", "release", "SKILL.md"), "utf8"), /name: release\ndescription: "Use to cut a release."\n---\n\nTag, then push.\n/)
  assert.match(notes.at(-1)!, /approved your proposal to create the project's skill release/)
  console.log("ok  a project skill is a proposal: a repeat is the same one, approved it's written and its agent hears so")

  // Stale: the skill changed after an edit was proposed, so approving applies nothing.
  const edit = await act({ action: "edit", scope: "project", name: "release", description: "Use to cut a release.", body: "Tag, push, announce.", clientKey: "p2" })
  assert.ok("outcome" in edit && edit.outcome === "proposed")
  assert.deepEqual(skills.view((await skills.ready()).proposal(edit.proposal)!).form.prose, { unit: "paragraph", before: ["Tag, then push."], after: ["Tag, push, announce."] }, "an edit's card has both sides to mark")
  await writeFile(join(project, ".agents", "skills", "release", "SKILL.md"), "---\nname: release\ndescription: Changed by hand.\n---\n\nHand.\n")
  assert.equal((await (await skills.ready()).decide(edit.proposal, true)).status, "stale")
  assert.match(await readFile(join(project, ".agents", "skills", "release", "SKILL.md"), "utf8"), /Hand\./, "the person's edit stands")
  console.log("ok  a proposal whose skill changed since goes stale and applies nothing")

  // Kept across a restart, and expired unanswered.
  const late = await act({ action: "create", scope: "you", name: "standup", description: "Use for a standup note.", body: "Three lines.", clientKey: "p3" })
  assert.ok("outcome" in late && late.outcome === "proposed")
  const reread = tool()
  assert.equal((await reread.ready()).proposal(late.proposal)?.status, "pending", "kept across a restart")
  now += 4 * 24 * 60 * 60_000
  await reread.expire(now)
  assert.equal((await reread.ready()).proposal(late.proposal)?.status, "expired")
  console.log("ok  a pending proposal survives a restart and expires unanswered")

  // With the person's switch on: the person's skill is added at once and spread; a third removal in ten minutes is held.
  addTools = true
  assert.equal(outcome(await act({ action: "create", scope: "you", name: "standup", description: "Use for a standup note.", body: "Three lines.", clientKey: "y1" })), "done")
  assert.equal(spread, 1, "a new skill of the person's reaches the harnesses that don't read ~/.agents/skills")
  for (const name of ["one", "two", "three"]) await act({ action: "create", scope: "you", name, description: `Use for ${name}.`, body: "Do it.", clientKey: `c-${name}` })
  assert.equal(outcome(await act({ action: "remove", scope: "you", name: "one", clientKey: "r1" })), "done")
  assert.equal(outcome(await act({ action: "remove", scope: "you", name: "two", clientKey: "r2" })), "done")
  assert.equal(outcome(await act({ action: "remove", scope: "you", name: "three", clientKey: "r3" })), "proposed", "a run of removals waits for the person")
  assert.ok(existsSync(join(agentsRoot, "three")))
  console.log("ok  with agents allowed to add skills, the person's are written at once; a run of removals is still held")

  // A skill names a secret, never holds one.
  const secret = await act({ action: "create", name: "deploy", description: "Use to deploy.", body: `export GH=ghp_${"a".repeat(36)}`, clientKey: "s1" })
  assert.equal(outcome(secret), "refused secret")
  console.log("ok  a skill that holds a key is refused")
} finally {
  await rm(root, { recursive: true, force: true })
}
