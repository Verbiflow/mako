import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { agentAskLine, personOnlyAsk, type AgentAskWant } from "@mako/host/contracts/agent-asks"
import { agentAskWords } from "@mako/host/contracts/agent-ask-words"
import { HookProposalSchema, McpProposalSchema, RuleProposalSchema, type McpProposal, type ProposedLayer } from "@mako/host/contracts/config-kinds"
import type { ConfigProposalsDeps } from "@mako/host/base/config-proposals"
import { ProposalCards, RemovalHold } from "@mako/host/base/config-proposals"
import { ProposalFile } from "@mako/host/base/proposal-file"
import { memorySecrets } from "@mako/host/base/secrets"
import type { AuthoringChange, AuthoringPlan, AuthoringTarget, AuthoringView } from "@mako/host/contracts/native-authoring"
import type { MemorySaveResult } from "@mako/host/contracts/apexes"
import type { HookActResult } from "@mako/host/contracts/hook-tool"
import { RuleProposals } from "@mako/host/conversations/rule-proposals"
import { diffLines } from "@mako/host/tools/authoring-text"
import { HookTool } from "@mako/host/tools/hook-tool"
import { McpList } from "@mako/host/tools/mcp-list"
import { McpProposals, serverFingerprint } from "@mako/host/tools/mcp-proposals"
import { CREDENTIAL_TEXT } from "@mako/host/tools/skill-folder"

/**
 * The config proposal kinds past automations and skills (`docs/agent-abilities.md` §4): a server on Mako's MCP list, a
 * rule layer and a harness's hook. Each is the one lifecycle (`ConfigProposals`): raised once per call's key, carried
 * to the person by a person-only ask, applied only while its target is what it was proposed against, its agent told;
 * the person's "Agents may …" switch applies it at once, but a run of removals of any kind waits for them; and the
 * Inbox's one card reads and decides every kind (`ProposalCards`). Scratch files, stand-ins for the asks and notes.
 */
const root = await mkdtemp(join(tmpdir(), "mako-config-proposals-"))
try {
  let now = 1_000
  const asks: AgentAskWant[] = []
  const notes: string[] = []
  const settled: string[] = []
  const deps: ConfigProposalsDeps = {
    asks: { raise: (_conversation, want) => (asks.push(want), `ask-${asks.length}`), settle: (_conversation, ask) => void settled.push(ask) },
    tell: async (_conversation, _request, text) => void notes.push(text),
    uuid: (name) => createHash("sha256").update(name).digest("hex").slice(0, 32),
    now: () => now,
  }
  const removals = new RemovalHold(() => now)
  const cards = new ProposalCards()

  // ── A server on Mako's list ──
  const projects = new Map([[join(root, "app"), "github.com/acme/app"], [join(root, "site"), "github.com/acme/site"]])
  const list = new McpList(join(root, "mcp-servers.json"), memorySecrets(), async (folder) => { const project = projects.get(folder); return project ? [project] : [] })
  const servers = new McpProposals({ list, store: new ProposalFile(join(root, "proposals", "mcp.json"), McpProposalSchema), proposals: deps })
  cards.add("mcp", { ready: () => servers.ready(), view: (proposal) => servers.view(proposal) })
  const linear = { name: "linear", enabled: true, secrets: ["Authorization"], transport: "http" as const, url: "https://mcp.linear.app/mcp" }
  const offerServer = async (clientKey: string, change: Pick<McpProposal, "change" | "scope" | "name" | "before" | "after" | "base">) =>
    (await servers.ready()).offer("conv-1", clientKey, { title: "Servers", harness: "codex", why: "The person asked for it." }, () => change,
      (id) => ({ kind: "proposal", proposal: id, of: "mcp", change: change.change, target: change.name }))
  const added = await offerServer("m1", { change: "create", scope: "you", name: "linear", after: linear })
  assert.equal((await offerServer("m1", { change: "create", scope: "you", name: "linear", after: linear })).id, added.id, "a repeat is the same proposal")
  assert.equal(asks.length, 1)
  assert.equal(agentAskLine(asks[0]!), "Wants to add the MCP server linear")
  assert.ok(personOnlyAsk(asks[0]!), "only the person answers a proposal")
  assert.match(agentAskWords(asks[0]!, "Codex").description, /every Thread, on Mako's list/)
  const card = await cards.read("mcp", added.id)
  assert.deepEqual(card?.secrets, ["Authorization"], "the card names the values it needs")
  assert.deepEqual(card?.form.fields, [
    { label: "Connects to", after: "https://mcp.linear.app/mcp", code: true },
    { label: "Over", after: "HTTP" },
    { label: "For", after: "Every Thread" },
    { label: "Turned on", after: "Yes" },
  ], "the card shows the server as settings, never as a file's lines")
  assert.ok(!JSON.stringify(card).includes("Bearer"), "no value is on the card")
  assert.equal(await list.server("linear"), undefined, "nothing written before the person decides")
  assert.equal((await cards.decide("mcp", added.id, true))?.status, "approved")
  assert.deepEqual(await list.server("linear"), linear)
  assert.match(notes.at(-1)!, /approved your proposal to add the MCP server linear on Mako's list .*: Threads get it from their next start/)
  assert.deepEqual(settled, ["ask-1"], "deciding on the card settles its ask")
  console.log("ok  a server on Mako's list: proposed once per key, its card names its values without any, approved it's on the list")

  // A project's server reaches Threads there only; a change since it was proposed makes it stale.
  const site = { name: "sitemap", enabled: true, secrets: [], transport: "stdio" as const, command: "npx", args: ["-y", "sitemap-mcp"], project: "github.com/acme/site" }
  const project = await offerServer("m2", { change: "create", scope: "project", name: "sitemap", after: site })
  await cards.decide("mcp", project.id, true)
  assert.deepEqual((await list.definitions(join(root, "site"))).map((each) => each.definition.name).sort(), ["linear", "sitemap"])
  assert.deepEqual((await list.definitions(join(root, "app"))).map((each) => each.definition.name), ["linear"], "another project's server isn't there")
  const edit = await offerServer("m3", { change: "update", scope: "you", name: "linear", before: linear, after: { ...linear, url: "https://mcp.linear.app/v2" }, base: serverFingerprint(linear)! })
  assert.deepEqual((await cards.read("mcp", edit.id))?.form.fields.find((field) => field.label === "Connects to"), { label: "Connects to", before: "https://mcp.linear.app/mcp", after: "https://mcp.linear.app/v2", code: true }, "a change keeps what it was beside what it would be")
  await list.change({ action: "enable", name: "linear", enabled: false })
  assert.equal((await cards.decide("mcp", edit.id, true))?.status, "stale", "the person switched it off since")
  assert.equal((await list.server("linear"))?.enabled, false, "their change stands")
  console.log("ok  a project's server reaches only its project; a server changed since is stale and applies nothing")

  // ── A rule layer ──
  const layers = new Map<string, string>([["folder:/work/app", "Keep pull requests under 400 lines."]])
  let editRules = false
  const rules = new RuleProposals({
    read: (layer: ProposedLayer, folder) => layers.get(`${layer}:${folder ?? ""}`) ?? "",
    write: (layer, text, folder) => (layers.set(`${layer}:${folder ?? ""}`, text), { chars: text.length }),
    editRules: () => editRules,
    secret: (text) => CREDENTIAL_TEXT.test(text),
    store: new ProposalFile(join(root, "proposals", "rule.json"), RuleProposalSchema),
    proposals: deps,
  })
  cards.add("rule", { ready: () => rules.ready(), view: (proposal) => rules.view(proposal) })
  const save = (input: { scope: ProposedLayer; lesson: string; replaces?: string; clientKey: string; quote?: string }, folder: string | null = "/work/app"): Promise<MemorySaveResult> =>
    rules.act("conv-1", folder ?? undefined, { topic: "lint", rule: true, ...input })
  const lint = await save({ scope: "folder", lesson: "Run npm run lint before every commit.", quote: "always run lint before committing here", clientKey: "r1" })
  assert.ok("outcome" in lint && lint.outcome === "proposed")
  assert.equal(agentAskLine(asks.at(-1)!), "Wants to change the rules for this folder")
  const ruleCard = await cards.read("rule", lint.proposal)
  assert.equal(ruleCard?.scope, "project")
  assert.equal(ruleCard?.why, "\"always run lint before committing here\"", "the person's own words are its reason")
  assert.deepEqual(ruleCard?.form, { fields: [], prose: { unit: "rule", before: ["Keep pull requests under 400 lines."], after: ["Keep pull requests under 400 lines.", "Run npm run lint before every commit."] } }, "the card reads the layer's rules before and after")
  assert.equal(ruleCard?.project, "/work/app", "and names the folder's project")
  await cards.decide("rule", lint.proposal, true)
  assert.equal(layers.get("folder:/work/app"), "Keep pull requests under 400 lines.\nRun npm run lint before every commit.")
  assert.match(notes.at(-1)!, /approved your proposal to change the rules for this folder/)
  assert.ok("refused" in await save({ scope: "folder", lesson: "- run npm run LINT before every commit.", clientKey: "r2" }), "a rule there already is refused")
  assert.ok("refused" in await save({ scope: "folder", lesson: `Use ghp_${"a".repeat(36)}`, clientKey: "r3" }), "a rule that holds a key is refused")
  assert.ok("refused" in await save({ scope: "you-folder", lesson: "Mine.", clientKey: "r4" }, null), "a Thread with no folder has no folder rules")
  const swap = await save({ scope: "folder", lesson: "Keep pull requests under 300 lines.", replaces: "Keep pull requests under 400 lines.", clientKey: "r5" })
  assert.ok("outcome" in swap && swap.outcome === "proposed")
  assert.deepEqual((await cards.read("rule", swap.proposal))?.form.prose?.after, ["Keep pull requests under 300 lines.", "Run npm run lint before every commit."], "a list's dash and blank lines aren't rules")
  layers.set("folder:/work/app", "Changed by hand.")
  assert.equal((await cards.decide("rule", swap.proposal, true))?.status, "stale", "the person's edit since stands")
  editRules = true
  const you = await save({ scope: "you", lesson: "Write commit messages in the imperative.", clientKey: "r6" })
  assert.ok("outcome" in you && you.outcome === "ruled", "with the switch on it applies at once")
  assert.equal(layers.get("you:"), "Write commit messages in the imperative.")
  // Another folder's rules (an automation's run, from a folder of its own, for the Threads that showed the lesson) are
  // proposed whatever the switch says.
  const elsewhere = await rules.act("conv-1", "/work/notes", { topic: "pnpm", rule: true, scope: "folder", lesson: "Use pnpm here, never npm.", folder: "/work/notes", clientKey: "r7" }, { propose: true })
  assert.ok("outcome" in elsewhere && elsewhere.outcome === "proposed", "another folder's rule waits for the person, switch on or not")
  assert.equal(layers.get("folder:/work/notes"), undefined)
  assert.equal((await cards.read("rule", elsewhere.proposal))?.path, "/work/notes", "its card names the folder it's for")
  console.log("ok  a rule layer: proposed with the person's words, its rules before and after on its card, applied once approved; stale after an edit; at once with the switch, never for another folder")

  // ── A hook ──
  // A harness's settings files as native authoring reads them: their hooks by id, a file's revision the hash of its text.
  interface Hook { id: string; event: string; run: string; matcher?: string }
  const PATHS = { project: "/work/app/.claude/settings.json", user: "/home/.claude/settings.json" } as const
  const files = new Map<string, Hook[]>([[PATHS.project, []]])
  const textOf = (path: string) => (files.has(path) ? JSON.stringify({ hooks: files.get(path) }) : "")
  const revision = (path: string) => (files.has(path) ? createHash("sha256").update(textOf(path)).digest("hex") : null)
  const hooksOf = (path: string): Hook[] => files.get(path) ?? []
  let made = 0
  const changed = (change: AuthoringChange, path: string): Hook[] => {
    const hooks = hooksOf(path)
    if (change.kind === "create" && change.draft.kind === "hook") return [...hooks, { id: `h${++made}`, event: change.draft.event, run: change.draft.run, ...(change.draft.matcher && { matcher: change.draft.matcher }) }]
    if (change.kind === "remove") return hooks.filter((hook) => hook.id !== change.entryId)
    if (change.kind === "edit" && change.draft.kind === "hook") {
      const run = change.draft.run
      return hooks.map((hook) => (hook.id === change.entryId ? { ...hook, run } : hook))
    }
    throw new Error("not a hook's change")
  }
  const pathOf = (change: AuthoringChange): string => {
    if (change.kind === "create") return change.sourceId === "user" ? PATHS.user : PATHS.project
    const id = "entryId" in change ? change.entryId : ""
    return Object.values(PATHS).find((path) => hooksOf(path).some((hook) => hook.id === id)) ?? PATHS.project
  }
  const plan = (target: AuthoringTarget, change: AuthoringChange): AuthoringPlan => {
    const path = pathOf(change)
    const next = changed(change, path)
    if (change.kind === "create") made--
    const after = JSON.stringify({ hooks: next })
    return { target, change, path, scope: path === PATHS.project ? "project" : "user", summary: "", revision: revision(path), effect: textOf(path) === after ? "unchanged" : files.has(path) ? "edit-file" : "create-file", lines: diffLines(textOf(path), after), backup: true }
  }
  const authoring = {
    view: async (_cwd: string, target: AuthoringTarget): Promise<AuthoringView> => ({
      provider: target.provider, family: "hooks", label: "Claude Code", form: "hook", precedence: "", reload: "",
      operations: { create: { supported: true }, edit: { supported: true }, disable: { supported: true }, remove: { supported: true }, trust: { supported: false, reason: "" } },
      hooks: { events: ["PreToolUse", "Stop"], handlers: [{ type: "command", run: "command" }], matcher: true },
      sources: [{ id: "project", scope: "project", path: PATHS.project, label: "Project", rank: 1, exists: true, writable: { supported: true } }, { id: "user", scope: "user", path: PATHS.user, label: "You", rank: 0, exists: false, writable: { supported: true } }],
      entries: Object.entries(PATHS).flatMap(([sourceId, path]) => hooksOf(path).map((hook) => ({ id: hook.id, sourceId, name: hook.event, enabled: true, hook: { event: hook.event, type: "command", run: hook.run, ...(hook.matcher && { matcher: hook.matcher }), other: [] } }))),
    }),
    preview: async (_cwd: string, target: AuthoringTarget, change: AuthoringChange) => plan(target, change),
    apply: async (_cwd: string, target: AuthoringTarget, change: AuthoringChange, expected: string | null) => {
      const planned = plan(target, change)
      if (planned.revision !== expected) throw new Error(`${planned.path} changed after the preview.`)
      files.set(planned.path, changed(change, planned.path))
      return { plan: planned, backup: null, view: await authoring.view("", target) }
    },
  }
  let editHooks = false
  const hooks = new HookTool({
    conversationOf: (session) => (session === "s-1" ? "conv-1" : undefined),
    cwdOf: () => "/work/app",
    harnessOf: () => "claude",
    label: () => "Claude Code",
    authoring,
    editHooks: () => editHooks,
    removals,
    store: new ProposalFile(join(root, "proposals", "hook.json"), HookProposalSchema),
    proposals: deps,
  })
  cards.add("hook", { ready: () => hooks.ready(), view: (proposal) => hooks.view(proposal) })
  const agent = { kind: "agent" as const, session: "s-1" }
  const hook = (input: Parameters<HookTool["act"]>[1]): Promise<HookActResult> => hooks.act(agent, input)
  const listed = await hook({ action: "list", clientKey: "h0" })
  assert.ok("outcome" in listed && listed.outcome === "listed" && listed.events.join() === "PreToolUse,Stop")
  assert.ok("refused" in await hook({ action: "add", event: "OnSave", command: "npm run lint", clientKey: "h1" }), "an event the harness doesn't have is refused with its events")
  assert.ok("refused" in await hook({ action: "add", event: "Stop", command: `curl -H 'x: ghp_${"a".repeat(36)}'`, clientKey: "h2" }), "a command holding a key is refused")
  const lintHook = await hook({ action: "add", event: "PreToolUse", matcher: "Bash", command: "npm run lint", why: "Lint before each commit.", clientKey: "h3" })
  assert.ok("outcome" in lintHook && lintHook.outcome === "proposed")
  assert.equal(agentAskLine(asks.at(-1)!), "Wants to add the hook PreToolUse in Claude Code")
  const hookCard = await cards.read("hook", lintHook.proposal)
  assert.equal(hookCard?.path, PATHS.project)
  assert.deepEqual(hookCard?.form.fields, [{ label: "Event", after: "PreToolUse" }, { label: "Matches", after: "Bash" }, { label: "Runs", after: "npm run lint", code: true }], "the card shows the hook as settings, never the file's lines")
  assert.equal(hookCard?.project, "/work/app")
  assert.equal(hooksOf(PATHS.project).length, 0, "nothing written before the person decides")
  assert.equal((await cards.decide("hook", lintHook.proposal, true))?.status, "approved")
  assert.deepEqual(hooksOf(PATHS.project), [{ id: "h1", event: "PreToolUse", run: "npm run lint", matcher: "Bash" }])
  assert.match(notes.at(-1)!, /approved your proposal to add the hook PreToolUse in Claude Code .*: the harness runs it from its next session/)
  // Another add proposed against this file, then the file changes under it: stale, and what's there stands.
  const stop = await hook({ action: "add", event: "Stop", command: "npm test", clientKey: "h4" })
  assert.ok("outcome" in stop && stop.outcome === "proposed")
  files.set(PATHS.project, [...hooksOf(PATHS.project), { id: "h9", event: "Stop", run: "echo hand" }])
  assert.equal((await cards.decide("hook", stop.proposal, true))?.status, "stale")
  assert.equal(hooksOf(PATHS.project).length, 2)
  // Declined through its ask: nothing changes, and its agent hears so.
  const mine = await hook({ action: "add", scope: "you", event: "Stop", command: "say done", clientKey: "h5" })
  assert.ok("outcome" in mine && mine.outcome === "proposed")
  assert.equal((await cards.decide("hook", mine.proposal, false, "ask"))?.status, "declined")
  assert.match(notes.at(-1)!, /declined your proposal to add the hook Stop/)
  assert.equal(files.has(PATHS.user), false)
  console.log("ok  a hook: previewed as Settings previews it, shown as settings, applied against its revision; stale when the file moved; declined from its ask")

  // ── Together ──
  // With the switch on, an agent's third removal in ten minutes of any kind still waits for the person: here a skill's
  // (the skill tool counts on the same hold) and two hooks'.
  editHooks = true
  assert.equal(removals.held("conv-1"), false, "a skill removed")
  const first = await hook({ action: "remove", id: "h1", clientKey: "x1" })
  assert.ok("outcome" in first && first.outcome === "done")
  const third = await hook({ action: "remove", id: "h9", clientKey: "x3" })
  assert.ok("outcome" in third && third.outcome === "proposed", "the third removal across kinds is held")
  assert.deepEqual((await cards.read("hook", third.proposal))?.form.fields, [{ label: "Event", before: "Stop" }, { label: "Matches", before: "Everything" }, { label: "Runs", before: "echo hand", code: true }], "a removal's card shows the hook it takes out")
  now += 11 * 60_000
  const later = await hook({ action: "remove", id: "h9", clientKey: "x4" })
  assert.ok("outcome" in later && later.outcome === "done", "ten minutes on, the switch applies again")
  console.log("ok  a run of removals across kinds is held for the person whatever the switches say")

  // Kept across a restart, and expired unanswered with their agents told.
  const reread = new ProposalCards()
  const again = new McpProposals({ list, store: new ProposalFile(join(root, "proposals", "mcp.json"), McpProposalSchema), proposals: deps })
  reread.add("mcp", { ready: () => again.ready(), view: (proposal) => again.view(proposal) })
  const pending = await offerServer("m9", { change: "create", scope: "you", name: "sentry", after: { name: "sentry", enabled: true, secrets: [], transport: "http", url: "https://mcp.sentry.dev/mcp" } })
  assert.equal((await reread.read("mcp", pending.id))?.status, "pending", "another host reads it from its file")
  now += 4 * 24 * 60 * 60_000
  await cards.expire(now)
  assert.equal((await cards.read("mcp", pending.id))?.status, "expired")
  assert.match(notes.at(-1)!, /expired without a decision/)
  console.log("ok  proposals of every kind survive a restart and expire unanswered, their agents told")
} finally {
  await rm(root, { recursive: true, force: true })
}
