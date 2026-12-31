import assert from "node:assert/strict"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { AgentAsk } from "@mako/host/contracts/agent-asks"
import type { JsonValue } from "@mako/host/contracts/json"
import { AgentAskWantSchema, agentAskLine } from "@mako/host/contracts/agent-asks"
import { agentAskWords } from "@mako/host/contracts/agent-ask-words"
import { hostCallReplay } from "@mako/host/contracts/host-call-policy"
import { AUTOMATION_TOOL, HARNESS_TOOL, MACHINE_TOOL, SETTINGS_TOOL, THREAD_ACT_TOOL, type ThreadActResult } from "@mako/host/contracts/thread-tools"
import { AUTOMATION_DEFINITION_GUIDE, AutomationDefinitionSchema, automationFingerprint, CLOUD_TRIGGER_KINDS, LIVE_TRIGGER_KINDS, type AutomationDefinition, type AutomationRun } from "@mako/host/contracts/automations"
import { z } from "zod"
import type { AutomationToolApi } from "@mako/host/conversations/automation-tool"
import { AgentAskGate, AutomationTool, HarnessTool, MachineTool, registerThreadTools, SettingsTool, ThreadActTool, ThreadMoveAnswerSchema } from "@mako/host/conversations"
import { automationInput, harnessInput, settingsInput, threadActInput } from "../packages/client/src/thread"

/** A Settings call's argument as the stub host keeps it. */
const JsonArg = z.json()
const TextArg = z.string()

/** What `mako:commit-attribution-set` is given, as the stand-in host reads it back. */
const CommitAttributionSet = z.object({ on: z.boolean() })
const RetentionSet = z.object({ kind: z.literal("days"), days: z.number() }).strict()

/** `thread`: Rename, Archive and Restore through the host calls the app's menu makes, asking below full access. */
const agent = (session: string) => ({ kind: "agent" as const, session })
const FreeUpLine = z.object({ at: z.string(), line: z.string() })
const FinishedFreeUpReading = z.object({ freeUp: FreeUpLine }).loose()
const FreeUpReading = z.object({ freeUp: z.json() }).loose()
const person = { kind: "person" as const }
const ActSchema = z.object({ action: z.enum(["rename", "archive", "restore", "file", "unfile", "status", "unread", "model"]), model: z.string().optional(), apex: z.string().optional(), status: z.enum(["backlog", "in-progress", "in-review", "done", "none"]).optional(), title: z.string().optional(), clientKey: z.string() })
const operationOf = (call: { args: unknown[] } | undefined) => z.object({ id: z.string() }).parse(call?.args[0]).id

const ListedSchema = z.object({ automations: z.array(z.object({ id: z.string() }).loose()) }).loose()

function world(tier: "full" | "auto" = "full", fails = false, archiveAnswer: JsonValue = { revision: 1, keys: [] }, apiRun?: string) {
  const calls: Array<{ channel: string; args: unknown[] }> = []
  const pinned: string[] = []
  const kept = new Map<string, AgentAsk[]>()
  const asks = {
    open: (id: string) => kept.get(id) ?? [],
    raise: (id: string, ask: AgentAsk) => void kept.set(id, [...(kept.get(id) ?? []), ask]),
    settle: (id: string, ask: string) => {
      const found = kept.get(id)?.find((each) => each.id === ask)
      if (found) kept.set(id, (kept.get(id) ?? []).filter((each) => each !== found))
      return found
    },
  }
  const gate = new AgentAskGate(asks)
  const tool = new ThreadActTool({
    conversationOf: (session) => (session === "s-mine" ? "mine" : undefined),
    named: (ref) => (ref === "mako-7f3k" ? { conversation: "mine" } : ref === "7f3" ? { why: "2 Threads share the handle 7f3: 7f3k, 7f3q. Name one with more of its characters." } : { conversation: ref }),
    threadOf: (id) => (id === "mine" ? "thread-mine" : undefined),
    apexNamed: (ref) => (ref.toLowerCase() === "backend" ? { thread: "thread-backend", name: "Backend" } : undefined),
    tier: () => tier,
    invoke: async (channel, args) => {
      calls.push({ channel, args })
      if (fails) throw new Error("That Thread no longer exists")
      if (channel === "mako:apex-file") return { filed: true, apex: "thread-backend", name: "Backend", thread: "thread-mine", fin: "importer" }
      if (channel === "mako:apex-unfile") return { unfiled: true, thread: "thread-mine" }
      return channel === "mako:thread-archive" ? archiveAnswer : undefined
    },
    gate,
    pinApiRun: (id) => void (apiRun !== undefined && pinned.push(id)),
  })
  const run = async (_id: string, want: Parameters<ThreadActTool["run"]>[1]) => void (await tool.run("mine", want))
  gate.runs = { rename: run, archive: run, restore: run, file: run, unfile: run }
  return { tool, gate, calls, kept, asks, pinned, setFailure: (value: boolean) => { fails = value }, setArchiveAnswer: (value: JsonValue) => { archiveAnswer = value } }
}

{
  // An API run's Thread files and unfiles as the person would; its binding is kept on the Thread first, so it keeps its
  // key's limits out of its lead's tree.
  const { tool, calls, pinned } = world("full", false, undefined, "CI")
  for (const input of [{ action: "file" as const, apex: "Backend", clientKey: "f" }, { action: "unfile" as const, clientKey: "u" }]) {
    const answer = await tool.act(agent("s-mine"), input)
    assert.ok("outcome" in answer, JSON.stringify(answer))
  }
  assert.deepEqual(calls.map((call) => call.channel), ["mako:apex-file", "mako:apex-unfile"])
  assert.deepEqual(pinned, ["mine", "mine"], "its binding was kept on it each time")
}

{
  // On full access it happens now, through the app's own calls, under one operation per key.
  const { tool, calls } = world()
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "rename", title: "  Ship the importer ", clientKey: "k" }), { outcome: "renamed", title: "Ship the importer" })
  await tool.act(agent("s-mine"), { action: "rename", title: "Ship the importer", clientKey: "k" })
  assert.equal(calls[0]?.channel, "mako:thread-rename")
  assert.deepEqual(calls[0]?.args.slice(1), ["thread-mine", "Ship the importer"])
  assert.equal(calls[0]?.args[0], calls[1]?.args[0], "a repeat with the key is the same operation")
  assert.equal((await tool.act(agent("s-mine"), { action: "archive", clientKey: "a" })) && calls.at(-1)?.channel, "mako:thread-archive")
  assert.deepEqual(calls.at(-1)?.args, [{ id: operationOf(calls.at(-1)), target: { kind: "live", id: "mine" }, archived: true }])
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "restore", clientKey: "r" }), { outcome: "restored" })
  assert.deepEqual(calls.at(-1)?.args, [{ id: operationOf(calls.at(-1)), target: { kind: "live", id: "mine" }, archived: false }])
}

{
  // Status and unread: the menu's marks, at once at any access, through mako:thread-mark.
  const { tool, calls } = world("auto")
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "status", status: "in-review", clientKey: "m" }), { outcome: "marked", status: "in-review" })
  assert.deepEqual(calls.at(-1)?.args.slice(1), ["thread-mine", { status: "in-review" }])
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "status", status: "none", clientKey: "n" }), { outcome: "marked", status: null })
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "unread", clientKey: "u" }), { outcome: "marked", unread: true })
  assert.deepEqual(calls.at(-1)?.args.slice(1), ["thread-mine", { unread: true }])
  assert.equal("refused" in (await tool.act(agent("s-mine"), { action: "status", clientKey: "x" })), true)
}

{
  // File under an Apex: Part of an Apex's own call, by the Apex's name; unknown names and a missing one say how to find it.
  const { tool, calls } = world()
  const filed = await tool.act(agent("s-mine"), { action: "file", apex: "backend", clientKey: "f" })
  assert.equal("outcome" in filed && filed.outcome, "filed")
  assert.deepEqual(calls.at(-1), { channel: "mako:apex-file", args: ["thread-mine", "thread-backend"] })
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "unfile", clientKey: "u" }), { outcome: "unfiled" })
  assert.deepEqual(calls.at(-1), { channel: "mako:apex-unfile", args: ["thread-mine"] })
  const unknown = await tool.act(agent("s-mine"), { action: "file", apex: "Frontend", clientKey: "x" })
  assert.equal("refused" in unknown && unknown.refused, "no-apex")
  assert.match("why" in unknown ? unknown.why : "", /apex with action list/)
  assert.equal("refused" in (await tool.act(agent("s-mine"), { action: "file", clientKey: "y" })) , true)
  assert.equal(calls.length, 2, "a refused file calls nothing")
  // Below full access it's the person's to allow, and the card names the Apex.
  const asking = world("auto")
  const asked = await asking.tool.act(agent("s-mine"), { action: "file", apex: "Backend", clientKey: "f" })
  assert.equal("outcome" in asked && asked.outcome, "asked")
  assert.equal(asking.calls.length, 0)
  const ask = asking.kept.get("mine")?.[0]
  assert.ok(ask && ask.want.kind === "file")
  assert.equal(agentAskLine(ask.want), "Wants to file this Thread under Backend")
  assert.equal(agentAskWords(ask.want, "Claude").allow, "File it")
  await asking.gate.answer("mine", ask.id, true)
  assert.equal(asking.calls.at(-1)?.channel, "mako:apex-file")
  assert.deepEqual(threadActInput(["thread", "file", "Backend"]).apex, "Backend")
}

{
  // Below full access the person is asked, once for the same thing; allowed, it happens as the agent asked; refused, nothing does.
  const { tool, gate, calls, kept } = world("auto")
  const asked = await tool.act(agent("s-mine"), { action: "rename", title: "One", clientKey: "k1" })
  const again = await tool.act(agent("s-mine"), { action: "rename", title: "One", clientKey: "k2" })
  const askOf = (result: ThreadActResult) => ("ask" in result ? result.ask : "")
  assert.equal("outcome" in asked && asked.outcome, "asked")
  assert.equal(askOf(again), askOf(asked))
  const other = await tool.act(agent("s-mine"), { action: "rename", title: "Two", clientKey: "k3" })
  assert.notEqual(askOf(other), askOf(asked), "another title is another ask")
  assert.equal(calls.length, 0, "nothing happened on the agent's word alone")
  await gate.answer("mine", askOf(other), false)
  await gate.answer("mine", askOf(asked), true)
  assert.deepEqual(calls.map((call) => call.args.slice(1)), [["thread-mine", "One"]])
  await gate.answer("mine", askOf(asked), true)
  assert.equal(calls.length, 1, "a repeat of an answer finds nothing")
  assert.equal(kept.get("mine")?.length, 0)
  const archive = await tool.act(agent("s-mine"), { action: "archive", clientKey: "k4" })
  assert.equal(agentAskLine(kept.get("mine")![0]!.want), "Wants to archive this Thread")
  assert.equal(agentAskWords(kept.get("mine")![0]!.want, "Codex").title, "Codex wants to archive this Thread")
  await gate.answer("mine", askOf(archive), true)
  assert.equal(calls.at(-1)?.channel, "mako:thread-archive")
}

{
  // Refusals are typed; an agent acts on its own Thread only, and the person's own shell names one.
  const { tool, calls } = world()
  assert.equal(await tool.act(agent("s-other"), { action: "archive", clientKey: "k" }).then((answer) => "refused" in answer && answer.refused), "no-thread")
  assert.equal(await tool.act(agent("s-mine"), { action: "archive", conversation: "theirs", clientKey: "k" }).then((answer) => "refused" in answer && answer.refused), "not-yours")
  assert.equal(await tool.act(agent("s-mine"), { action: "rename", title: "  ", clientKey: "k" }).then((answer) => "refused" in answer && answer.refused), "no-title")
  assert.equal(await tool.act(person, { action: "archive", clientKey: "k" }).then((answer) => "refused" in answer && answer.refused), "no-thread")
  assert.equal(calls.length, 0)
  assert.deepEqual(await tool.act(person, { action: "restore", conversation: "elsewhere", clientKey: "k" }), { outcome: "restored" })
  // The person's shell names it by its Thread's handle too; one several Threads share is refused with them, and nothing runs.
  const byHandle = await tool.act(person, { action: "archive", conversation: "mako-7f3k", clientKey: "h" })
  assert.ok("outcome" in byHandle && byHandle.outcome === "archived", JSON.stringify(byHandle))
  assert.deepEqual(calls.at(-1)?.args, [{ id: operationOf(calls.at(-1)), target: { kind: "live", id: "mine" }, archived: true }], "the conversation its handle names")
  const shared = await tool.act(person, { action: "archive", conversation: "7f3", clientKey: "h2" })
  assert.ok("refused" in shared && shared.refused === "no-thread" && shared.why.includes("7f3k, 7f3q"), JSON.stringify(shared))
  assert.equal(calls.length, 2)
  assert.deepEqual(await world("full", true).tool.act(agent("s-mine"), { action: "archive", clientKey: "k" }), { refused: "failed", why: "That Thread no longer exists" })
  // A cloud Thread's archive is its object's to refuse, which the host answers rather than throws.
  const stayed = world("full", false, { revision: 1, keys: [], cloud: { kind: "refused", thread: "t-1", reason: "Its machine still has unsaved work.", anyway: true } })
  assert.deepEqual(await stayed.tool.act(agent("s-mine"), { action: "archive", clientKey: "k" }), { refused: "failed", why: "Its machine still has unsaved work." })
  assert.deepEqual(await stayed.tool.act(agent("s-mine"), { action: "restore", clientKey: "r" }), { refused: "failed", why: "Its machine still has unsaved work." })
  // Allowed below full access, a refusal reaches the person's answer instead of passing as done.
  const asked = world("auto", false, { revision: 1, keys: [], cloud: { kind: "refused", thread: "t-1", reason: "Its machine still has unsaved work." } })
  const archiving = await asked.tool.act(agent("s-mine"), { action: "archive", clientKey: "k" })
  await assert.rejects(asked.gate.answer("mine", "ask" in archiving ? archiving.ask : "", true), /unsaved work/)
}

{
  // A returned failure leaves the exact durable choice answerable, including on a recreated owner.
  for (const action of ["archive", "restore", "rename"] as const) {
    const refused = { revision: 1, keys: [], cloud: { kind: "refused", reason: "Its machine still has unsaved work." } }
    const current = world("auto", action === "rename", refused)
    const result = await current.tool.act(agent("s-mine"), { action, title: "Kept title", clientKey: `retry-${action}` })
    assert.ok("ask" in result)
    const original = structuredClone(current.gate.open("mine")[0]!)
    await assert.rejects(current.gate.answer("mine", result.ask, true), action === "rename" ? /no longer exists/ : /unsaved work/)
    assert.deepEqual(current.gate.open("mine"), [original], `${action}: failure retains the same ask, timestamp and operation`)
    const changed = await current.tool.act(agent("s-mine"), { action, title: "Kept title", clientKey: "new-call-key" })
    assert.ok("ask" in changed && changed.ask === result.ask, "another tool call still finds that exact choice")
    current.setFailure(false)
    current.setArchiveAnswer({ revision: 2, keys: [] })
    const recovered = new AgentAskGate(current.asks)
    recovered.runs = current.gate.runs
    await recovered.answer("mine", result.ask, true)
    assert.equal(current.calls.length, 2, "an explicit retry invokes the action again")
    assert.deepEqual(current.calls[1], current.calls[0], "the retry uses the exact same operation and arguments")
    assert.deepEqual(recovered.open("mine"), [], "success settles that ask")
    await new AgentAskGate(current.asks).answer("mine", result.ask, true)
    assert.equal(current.calls.length, 2, "a successful duplicate stays settled after recreation")
  }
}

{
  // Matching choices share one in-flight outcome; another choice cannot silently become a grant or a refusal.
  const { gate, calls, tool } = world("auto")
  const asked = await tool.act(agent("s-mine"), { action: "archive", clientKey: "concurrent" })
  assert.ok("ask" in asked)
  const entered = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  let runs = 0
  gate.runs.archive = async (id, want) => { runs += 1; entered.resolve(); await finish.promise; await tool.run(id, want) }
  const first = gate.answer("mine", asked.ask, true)
  await entered.promise
  const duplicate = gate.answer("mine", asked.ask, true)
  assert.equal(gate.open("mine").length, 1, "an in-flight allow has not consumed the durable ask")
  await assert.rejects(gate.answer("mine", asked.ask, false), /answer.*under way/i)
  const distinct = gate.ask("mine", { kind: "rename", op: "other-operation", title: "Another title" })
  await gate.answer("mine", distinct.id, true)
  assert.equal(calls.length, 1, "another ask is not blocked by this action")
  finish.resolve()
  await Promise.all([first, duplicate])
  assert.equal(runs, 1, "concurrent allows invoke once")
  assert.equal(calls.length, 2)
  await gate.answer("mine", asked.ask, true)
  assert.equal(calls.length, 2, "a successful duplicate invokes nothing")
  assert.deepEqual(gate.open("mine"), [])
  const kept = gate.ask("mine", { kind: "archive", op: "kept-operation" })
  await Promise.all([gate.answer("mine", kept.id, false), gate.answer("mine", kept.id, true)])
  assert.equal(runs, 1, "a refusal taken first never becomes permission")
}

{
  const { gate } = world("auto")
  const ask = gate.ask("mine", { kind: "archive", op: "same-operation" })
  const entered = Promise.withResolvers<void>()
  const failure = Promise.withResolvers<void>()
  let runs = 0
  gate.runs.archive = async () => { runs += 1; entered.resolve(); await failure.promise }
  const first = gate.answer("mine", ask.id, true)
  await entered.promise
  const duplicate = gate.answer("mine", ask.id, true)
  const rejected = Promise.all([assert.rejects(first, /refused/), assert.rejects(duplicate, /refused/)])
  failure.reject(new Error("refused"))
  await rejected
  assert.equal(runs, 1)
  assert.deepEqual(gate.open("mine"), [ask], "every matching answer sees the failure without consuming the ask")
  delete gate.runs.archive
  await assert.rejects(gate.answer("mine", ask.id, true), /can't answer/)
  assert.deepEqual(gate.open("mine"), [ask], "a missing action is not success")
  gate.runs.archive = () => { runs += 1 }
  await gate.answer("mine", ask.id, true)
  assert.equal(runs, 2)
  assert.deepEqual(gate.open("mine"), [])
}

{
  // The door: the tool's schema is the host call's, less what an agent can't name.
  assert.equal(hostCallReplay(THREAD_ACT_TOOL.channel), THREAD_ACT_TOOL.replay)
  const server = new McpServer({ name: "mako", version: "1.0.0" })
  const { tool } = world()
  registerThreadTools(server, {
    invoke: async (_channel, args) => ThreadMoveAnswerSchema.parse(await tool.act(agent("s-mine"), ActSchema.parse(args[1]))),
    caller: () => agent("s-mine"),
  })
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  const client = new Client({ name: "in-thread", version: "1.0.0" })
  await client.connect(clientSide)
  const listed = (await client.listTools()).tools.find((each) => each.name === "thread")
  assert.ok(listed, "the server lists thread")
  assert.deepEqual(Object.keys(listed.inputSchema.properties ?? {}).sort(), ["action", "apex", "clientKey", "model", "status", "title"], "never another conversation")
  assert.ok(THREAD_ACT_TOOL.mcp.description.length < 700, "its description stays short")
  const model = await client.callTool({ name: "thread", arguments: { action: "model", model: "second", clientKey: "m" } })
  assert.match(JSON.stringify(model.content), /cannot select a model/)
  const answer = await client.callTool({ name: "thread", arguments: { action: "rename", title: "From the door", clientKey: "d" } })
  assert.match(JSON.stringify(answer.content), /renamed/)
  await client.close()
  await server.close()
}

assert.deepEqual(threadActInput(["thread", "model", "Deep", "Two", "--key", "m"]), { action: "model", model: "Deep Two", clientKey: "m" })
assert.throws(() => threadActInput(["thread", "model", "--conversation", "other"]), /active Thread/)
assert.deepEqual({ ...threadActInput(["thread", "rename", "Ship", "it", "--key", "k"]) }, { action: "rename", clientKey: "k", title: "Ship it" })
assert.deepEqual({ ...threadActInput(["thread", "archive", "--conversation", "c", "--key", "k"]) }, { action: "archive", clientKey: "k", conversation: "c" })
assert.throws(() => threadActInput(["thread", "pin"]), /needs a command/)
assert.deepEqual({ ...settingsInput(["settings", "set", "harness-order", "codex,claude", "--key", "k"]) }, { action: "set", setting: "harness-order", value: ["codex", "claude"], clientKey: "k" })
assert.deepEqual({ ...settingsInput(["settings", "set", "models", "codex,claude:opus,claude", "--key", "k"]) }, { action: "set", setting: "models", value: ["codex", "claude:opus", "claude"], clientKey: "k" })
assert.deepEqual({ ...settingsInput(["settings", "set", "hand-off-on-sleep", "false", "--key", "k"]) }, { action: "set", setting: "hand-off-on-sleep", value: false, clientKey: "k" })
assert.deepEqual({ ...settingsInput(["settings", "read", "--key", "k"]) }, { action: "read", clientKey: "k" })

{
  // `settings`: reads at any access; a change through the host call Settings makes, asked below full access.
  const calls: Array<{ channel: string; args: unknown[] }> = []
  const kept = new Map<string, AgentAsk[]>()
  const gate = new AgentAskGate({
    open: (id) => kept.get(id) ?? [],
    raise: (id, ask) => void kept.set(id, [...(kept.get(id) ?? []), ask]),
    settle: (id, ask) => {
      const found = kept.get(id)?.find((each) => each.id === ask)
      if (found) kept.set(id, (kept.get(id) ?? []).filter((each) => each !== found))
      return found
    },
  })
  let tier: "full" | "auto" = "auto"
  let savedOrder: string[] = []
  let savedModels: JsonValue = null
  let runOut = "continue"
  const answers = new Map<string, JsonValue>()
  const handlers = new Map<string, (args: unknown[]) => JsonValue>()
  const tool = new SettingsTool({
    conversationOf: (session) => (session === "s-mine" ? "mine" : undefined),
    tier: () => tier,
    harnesses: () => ["claude", "codex", "cursor"],
    invoke: async (channel, args) => {
      calls.push({ channel, args })
      const handled = handlers.get(channel)
      if (handled) return handled(args)
      const said = answers.get(channel)
      if (said !== undefined) return said
      if (channel === "mako:handoff-settings-set") return { onSleep: args[0] === true }
      if (channel === "mako:conversation-settings-set") return z.record(z.string(), z.json()).parse(args[0])
      if (channel === "mako:keep-awake-set") return { settings: { on: true, lidClosed: false, ...z.record(z.string(), z.boolean()).parse(args[0]) }, hold: { kind: "rest" } }
      if (channel === "mako:keep-awake") return { settings: { on: true, lidClosed: false }, hold: { kind: "rest" } }
      if (channel === "mako:commit-attribution-set") return CommitAttributionSet.parse(args[0])
      if (channel === "mako:commit-attribution") return { on: true }
      if (channel === "mako:preferences") return { theme: "dark", ...(savedModels !== null && { "models.order": savedModels }) }
      if (channel === "mako:preference-set" && args[0] === "models.order") savedModels = JsonArg.parse(args[1])
      if (channel === "mako:harness-order") savedOrder = z.array(z.string()).parse(args[0])
      if (channel === "mako:fin-on-run-out") runOut = TextArg.parse(args[0])
      if (channel === "mako:fin-defaults" || channel === "mako:fin-on-run-out") return { onRunOut: runOut }
      return channel === "mako:harness-order-saved" ? savedOrder : { saved: true }
    },
    gate,
  })
  gate.runs = { setting: async (_id, want) => void (await tool.run(want.setting)) }
  const read = await tool.call(agent("s-mine"), { action: "read", clientKey: "k" })
  assert.deepEqual(read, { outcome: "read", settings: { handOff: { saved: true }, conversations: { saved: true }, models: ["claude", "codex", "cursor"], runOut: "continue", keepAwake: { on: true, lidClosed: false }, commitAttribution: { on: true }, theme: "dark", storage: null } })
  answers.clear()
  calls.length = 0
  const asked = await tool.call(agent("s-mine"), { action: "set", setting: "hand-off-on-sleep", value: true, clientKey: "k" })
  assert.equal("outcome" in asked && asked.outcome, "asked")
  assert.equal(calls.length, 0, "nothing changed on the agent's word alone")
  assert.equal(agentAskLine(kept.get("mine")![0]!.want), "Wants to turn on handing agents off when this Mac sleeps")
  const original = structuredClone(gate.open("mine"))
  answers.set("mako:handoff-settings-set", { onSleep: false, unavailable: "This Mako doesn't hand agents to the cloud." })
  await assert.rejects(gate.answer("mine", "ask" in asked ? asked.ask : "", true), /doesn't hand agents/)
  assert.deepEqual(gate.open("mine"), original, "a refused setting keeps its exact ask")
  answers.clear()
  await gate.answer("mine", "ask" in asked ? asked.ask : "", true)
  await gate.answer("mine", "ask" in asked ? asked.ask : "", true)
  assert.deepEqual(calls, [{ channel: "mako:handoff-settings-set", args: [true] }, { channel: "mako:handoff-settings-set", args: [true] }], "one failed attempt and one successful retry, with no duplicate")
  assert.deepEqual(gate.open("mine"), [])
  tier = "full"
  const cases: Array<[string, boolean | string | string[], string, unknown[]]> = [
    ["continue-after-restart", false, "mako:conversation-settings-set", [{ continueAfterRestart: false }]],
    ["harness-order", ["codex", "claude"], "mako:harness-order", [["codex", "claude", "cursor"]]],
    ["run-out", "wait", "mako:fin-on-run-out", ["wait"]],
    ["commit-model", "auto", "mako:utility-choice", ["commit", "auto"]],
    ["commit-attribution", false, "mako:commit-attribution-set", [{ on: false }]],
    ["theme", "light", "mako:preference-set", ["theme", "light"]],
  ]
  for (const [setting, value, channel, args] of cases) {
    assert.deepEqual(await tool.call(agent("s-mine"), { action: "set", setting, value, clientKey: "k" }), { outcome: "set", setting, value })
    assert.ok(calls.some((call) => call.channel === channel && JSON.stringify(call.args) === JSON.stringify(args)), channel)
  }
  // Settings › Maintenance: the days Threads stay whole here, and Free up, which takes only what may go by itself.
  const nothingKept: string[] = []
  let retention = { mode: "preview", days: 7, kept: nothingKept }
  handlers.set("mako:worktree-retention", () => ({ settings: retention }))
  handlers.set("mako:worktree-retention-set", (args) => { retention = { ...retention, days: RetentionSet.parse(args[0]).days }; return { settings: retention } })
  assert.deepEqual(await tool.call(agent("s-mine"), { action: "set", setting: "hot-days", value: "14", clientKey: "kd" }), { outcome: "set", setting: "hot-days", value: "14" })
  assert.equal(retention.days, 14)
  assert.equal(await tool.call(agent("s-mine"), { action: "set", setting: "hot-days", value: "5", clientKey: "kd5" }).then((answer) => "refused" in answer && answer.refused), "bad-value")
  const items = [{ id: "worktrees:/a", class: "now", bytes: 3 * 1024 ** 3 }, { id: "scratch:/b", class: "approve", bytes: 1024 ** 3 }, { id: "snapshots:/c", class: "keep", bytes: 1 }]
  type FakeStorage = { at: null; disk: { freeBytes: number; totalBytes: number }; parts: { bytes: number }[]; plan: null | { at: string; items: typeof items }; planning: boolean; reclaiming: boolean; reclaims: JsonValue[] }
  let storage: FakeStorage = { at: null, disk: { freeBytes: 10 * 1024 ** 3, totalBytes: 100 * 1024 ** 3 }, parts: [{ bytes: 50 * 1024 ** 3 }], plan: null, planning: false, reclaiming: false, reclaims: [] }
  const reclaimed: unknown[] = []
  const previous = { at: "2026-11-29T00:00:00.000Z", trigger: "person", consent: "now", freedBytes: 0, removed: [], kept: [] }
  storage.reclaims = Array.from({ length: 8 }, (_, index) => ({ ...previous, at: new Date(Date.parse(previous.at) - index).toISOString() }))
  handlers.set("mako:storage", () => storage)
  handlers.set("mako:storage-plan", () => { storage = { ...storage, plan: { at: "2026-11-30T00:00:00.000Z", items } }; return storage })
  handlers.set("mako:storage-reclaim", (args) => {
    reclaimed.push(args)
    // The history stays full and another low-disk receipt arrives before the tool reads it.
    const result = { ...previous, at: "2026-11-30T00:00:01.000Z", freedBytes: 3 * 1024 ** 3, removed: [items[0]!] }
    const automatic = { ...previous, at: "2026-11-30T00:00:02.000Z", trigger: "low disk" }
    storage = { ...storage, reclaims: [automatic, result, ...storage.reclaims.slice(0, 6)] }
    return storage
  })
  const freed = await tool.call(agent("s-mine"), { action: "set", setting: "free-space", value: "now", clientKey: "kf" })
  assert.deepEqual(freed, { outcome: "set", setting: "free-space", value: "now", note: "Freed 3.0 GB: 1 folders removed." })
  assert.deepEqual(reclaimed, [["now", ["worktrees:/a"]]], "only what may go by itself, never what needs the person's OK")
  const reading = await tool.call(agent("s-mine"), { action: "read", clientKey: "ks" })
  assert.ok("settings" in reading)
  const { freeUp, ...looked } = FinishedFreeUpReading.parse(reading.settings.storage)
  assert.deepEqual(looked, { freeBytes: 10 * 1024 ** 3, totalBytes: 100 * 1024 ** 3, makoBytes: 50 * 1024 ** 3, canGoNowBytes: 3 * 1024 ** 3, withPersonsOkBytes: 1024 ** 3, lookedAt: "2026-11-30T00:00:00.000Z", hotDays: 14 })
  assert.equal(freeUp.line, "Freed 3.0 GB: 1 folders removed.", "the last Free up's result reads back")
  tier = "auto"
  const askedFree = await tool.call(agent("s-mine"), { action: "set", setting: "free-space", value: "now", clientKey: "kf2" })
  assert.equal("outcome" in askedFree && askedFree.outcome, "asked", "below full access the person is asked first")
  assert.equal(agentAskLine(kept.get("mine")!.at(-1)!.want), "Wants to free up space on this Mac: what Mako can make again, which nothing uses")
  tier = "full"
  handlers.clear()
  await freeUpWaitsOutALongLook()
  // Your models: the list top to bottom, a pinned model as harness:model, the harness order beside it; a harness left
  // out keeps its rows after, and `harness-order` keeps a named harness's pins.
  calls.length = 0
  assert.deepEqual(await tool.call(agent("s-mine"), { action: "set", setting: "models", value: ["cursor", "claude:opus", "claude"], clientKey: "km" }), { outcome: "set", setting: "models", value: ["cursor", "claude:opus", "claude"] })
  assert.deepEqual(savedOrder, ["cursor", "claude", "codex"])
  assert.deepEqual(savedModels, [{ harness: "cursor" }, { harness: "claude", model: "opus" }, { harness: "claude" }, { harness: "codex" }])
  const models = await tool.call(agent("s-mine"), { action: "read", clientKey: "kr" })
  assert.ok("settings" in models && JSON.stringify(models.settings.models) === JSON.stringify(["cursor", "claude:opus", "claude", "codex"]) && models.settings.runOut === "wait")
  await tool.call(agent("s-mine"), { action: "set", setting: "harness-order", value: ["claude", "cursor"], clientKey: "kh" })
  assert.deepEqual(savedModels, [{ harness: "claude" }, { harness: "claude", model: "opus" }, { harness: "cursor" }, { harness: "codex" }], "the harness order keeps the pin")
  assert.ok("refused" in (await tool.call(agent("s-mine"), { action: "set", setting: "models", value: ["nobody"], clientKey: "kn" })))
  assert.ok("refused" in (await tool.call(agent("s-mine"), { action: "set", setting: "run-out", value: "later", clientKey: "ko" })))
  // Mako moves nothing at a limit by itself, so an agent can't ask for `continue`; an ask kept from before reads as ask.
  calls.length = 0
  const keepGoing = await tool.call(agent("s-mine"), { action: "set", setting: "run-out", value: "continue", clientKey: "kc" })
  assert.equal("refused" in keepGoing && keepGoing.refused, "bad-value")
  assert.equal(calls.length, 0, "nothing was asked or set")
  const keptContinue = AgentAskWantSchema.parse({ kind: "setting", setting: { name: "run-out", value: "continue" } })
  assert.deepEqual(keptContinue, { kind: "setting", setting: { name: "run-out", value: "ask" } })
  assert.equal(agentAskLine(keptContinue), "Wants Mako to ask you when a model runs out")
  // Keeping this Mac awake while agents work, and with its lid closed, as Settings sets them.
  assert.deepEqual(await tool.call(agent("s-mine"), { action: "set", setting: "keep-awake", value: false, clientKey: "ka" }), { outcome: "set", setting: "keep-awake", value: false })
  assert.deepEqual(calls.at(-1), { channel: "mako:keep-awake-set", args: [{ on: false }] })
  assert.deepEqual(await tool.call(agent("s-mine"), { action: "set", setting: "keep-awake-lid-closed", value: true, clientKey: "kl" }), { outcome: "set", setting: "keep-awake-lid-closed", value: true })
  answers.set("mako:keep-awake-set", { settings: { on: false, lidClosed: false }, hold: { kind: "rest" }, unavailable: "This Mako doesn't keep a Mac awake." })
  assert.deepEqual(await tool.call(agent("s-mine"), { action: "set", setting: "keep-awake", value: true, clientKey: "kc" }), { refused: "failed", why: "This Mako doesn't keep a Mac awake." })
  answers.clear()
  // What the host kept is what's said: a host that can't hand off keeps it off, and says why.
  answers.set("mako:handoff-settings-set", { onSleep: false, unavailable: "This Mako doesn't hand agents to the cloud." })
  assert.deepEqual(await tool.call(agent("s-mine"), { action: "set", setting: "hand-off-on-sleep", value: true, clientKey: "k" }), { refused: "failed", why: "This Mako doesn't hand agents to the cloud." })
  // Kept, but it can't take effect yet: said beside the answer.
  answers.set("mako:handoff-settings-set", { onSleep: true, unavailable: "Sign in to Mako Cloud to hand agents to the cloud." })
  assert.deepEqual(await tool.call(agent("s-mine"), { action: "set", setting: "hand-off-on-sleep", value: true, clientKey: "k" }), { outcome: "set", setting: "hand-off-on-sleep", value: true, note: "Sign in to Mako Cloud to hand agents to the cloud." })
  answers.set("mako:conversation-settings-set", { continueAfterRestart: true })
  assert.equal(await tool.call(agent("s-mine"), { action: "set", setting: "continue-after-restart", value: false, clientKey: "k" }).then((answer) => "refused" in answer && answer.refused), "failed")
  answers.set("mako:harness-order-saved", ["claude"])
  assert.equal(await tool.call(agent("s-mine"), { action: "set", setting: "harness-order", value: ["codex", "claude"], clientKey: "k" }).then((answer) => "refused" in answer && answer.refused), "failed", "an order the host didn't keep isn't set")
  answers.clear()
  for (const bad of [{ setting: "telemetry", value: true }, { setting: "hand-off-on-sleep", value: "yes" }, { setting: "harness-order", value: [] }, {}])
    assert.equal(await tool.call(agent("s-mine"), { action: "set", clientKey: "k", ...bad }).then((answer) => "refused" in answer && answer.refused), "bad-value", JSON.stringify(bad))
  assert.equal(await tool.call(agent("nobody"), { action: "set", setting: "commit-model", value: "m", clientKey: "k" }).then((answer) => "refused" in answer && answer.refused), "no-thread")
  assert.equal(hostCallReplay(SETTINGS_TOOL.channel), SETTINGS_TOOL.replay)
  assert.ok(SETTINGS_TOOL.mcp.description.length < 700, "its description stays short")
}

{
  // `harness`: a read at any access; Install and Update through the calls Settings makes, asked below full access.
  const calls: string[][] = []
  const kept = new Map<string, AgentAsk[]>()
  const gate = new AgentAskGate({
    open: (id) => kept.get(id) ?? [],
    raise: (id, ask) => void kept.set(id, [...(kept.get(id) ?? []), ask]),
    settle: (id, ask) => {
      const found = kept.get(id)?.find((each) => each.id === ask)
      if (found) kept.set(id, (kept.get(id) ?? []).filter((each) => each !== found))
      return found
    },
  })
  let tier: "full" | "auto" = "auto"
  let hold: Promise<void> = Promise.resolve()
  let answer: JsonValue = { versions: true }
  const deps = {
    conversationOf: (session: string) => (session === "s-mine" ? "mine" : undefined),
    tier: () => tier,
    invoke: async (channel: string, args: unknown[]) => {
      calls.push([channel, ...z.array(z.union([z.string(), z.boolean()])).parse(args).map(String)])
      if (args[0] === "nope") throw new Error("nope does not install through Mako")
      await hold
      return answer
    },
    gate,
    startedAfterMs: 20,
  }
  const tool = new HarnessTool({ ...deps, machine: false })
  gate.runs = { harness: (_id, want) => tool.allowed(want.action, want.harness) }
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "read", clientKey: "h1" }), { outcome: "read", harnesses: { versions: true } })
  const asked = await tool.act(agent("s-mine"), { action: "install", harness: "codex", clientKey: "h2" })
  assert.equal("outcome" in asked && asked.outcome, "asked")
  assert.equal(calls.length, 1, "nothing installed on the agent's word alone")
  assert.equal(agentAskLine(kept.get("mine")![0]!.want), "Wants to install codex")
  await gate.answer("mine", "ask" in asked ? asked.ask : "", true)
  assert.deepEqual(calls.at(-1), ["mako:harness-install", "codex"])
  tier = "full"
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "update", harness: "grok", clientKey: "h3" }), { outcome: "finished", action: "update", harness: "grok" })
  hold = new Promise(() => undefined)
  // The tool's timer never keeps a host alive; this one keeps the test's process up to hear it.
  const alive = setInterval(() => undefined, 10)
  const long = await tool.act(agent("s-mine"), { action: "update", harness: "grok", clientKey: "h4" })
  clearInterval(alive)
  assert.equal("outcome" in long && long.outcome, "started", "an install that outlasts the call says it's under way")
  hold = Promise.resolve()
  assert.equal(await tool.act(agent("s-mine"), { action: "install", harness: "nope", clientKey: "h5" }).then((answer) => "refused" in answer && answer.refused), "failed", "one refused at once says so")
  // The host answers a failed install or update as a receipt, not a rejection: the agent hears it failed, in its words.
  answer = { result: { at: 1, outcome: "failed", message: "npm error EACCES" } }
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "update", harness: "grok", clientKey: "h6" }), { refused: "failed", why: "npm error EACCES" })
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "install", harness: "grok", clientKey: "h7" }), { refused: "failed", why: "npm error EACCES" })
  answer = { result: { at: 1, outcome: "failed" } }
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "update", harness: "grok", clientKey: "h8" }), { refused: "failed", why: "Updating grok failed." })
  // One that failed after the call said it started: `read` hands the receipt on, which `next` tells the agent to do.
  const late = Promise.withResolvers<void>()
  hold = late.promise
  answer = { result: { at: 2, outcome: "failed", message: "disk full" } }
  const running = setInterval(() => undefined, 10)
  const started = await tool.act(agent("s-mine"), { action: "update", harness: "grok", clientKey: "h9" })
  clearInterval(running)
  assert.equal("outcome" in started && started.outcome, "started")
  late.resolve()
  hold = Promise.resolve()
  answer = { grok: { result: { at: 2, outcome: "failed", message: "disk full" } } }
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "read", clientKey: "h10" }), { outcome: "read", harnesses: { grok: { result: { at: 2, outcome: "failed", message: "disk full" } } } })
  // A repeat with the same key is the same action: it gets the first outcome and installs nothing again.
  answer = { result: { at: 3, outcome: "installed" } }
  const before = calls.length
  const first = await tool.act(agent("s-mine"), { action: "install", harness: "devin", clientKey: "once" })
  assert.deepEqual(first, { outcome: "finished", action: "install", harness: "devin", result: "installed" })
  answer = { result: { at: 4, outcome: "failed", message: "already installed" } }
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "install", harness: "devin", clientKey: "once" }), first, "a replay answers the first outcome")
  assert.equal(calls.length, before + 1, "and runs nothing")
  // Allowed below full access, a failure reaches the person's answer instead of passing as done.
  tier = "auto"
  answer = { result: { at: 5, outcome: "failed", message: "npm error EACCES" } }
  const failing = await tool.act(agent("s-mine"), { action: "update", harness: "devin", clientKey: "allowed" })
  const original = structuredClone(gate.open("mine"))
  await assert.rejects(gate.answer("mine", "ask" in failing ? failing.ask : "", true), /EACCES/)
  assert.deepEqual(gate.open("mine"), original, "a refused harness action keeps its exact ask")
  answer = { result: { at: 6, outcome: "updated" } }
  const attempts = calls.length
  await Promise.all([gate.answer("mine", "ask" in failing ? failing.ask : "", true), gate.answer("mine", "ask" in failing ? failing.ask : "", true)])
  assert.equal(calls.length, attempts + 1, "matching retries install once")
  assert.deepEqual(gate.open("mine"), [])
  tier = "full"
  // What it came to is said: installed, updated, or already there.
  answer = { result: { at: 3, outcome: "unchanged" } }
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "update", harness: "grok", clientKey: "h11" }), { outcome: "finished", action: "update", harness: "grok", result: "unchanged" })
  answer = { versions: true }
  assert.equal(await tool.act(agent("s-mine"), { action: "install", clientKey: "h12" }).then((answer) => "refused" in answer && answer.refused), "no-harness")
  assert.equal(await new HarnessTool({ ...deps, machine: true }).act(agent("s-mine"), { action: "update", harness: "grok", clientKey: "h13" }).then((answer) => "refused" in answer && answer.refused), "cloud-machine")
  assert.equal(hostCallReplay(HARNESS_TOOL.channel), HARNESS_TOOL.replay)
  assert.ok(HARNESS_TOOL.mcp.description.length < 700, "its description stays short")
}

{
  // `machine`: read at any access; add and remove run on full access, and below it are the person's, in one field of
  // Settings, which the refusal names; never from another device's Apex. A setup it starts answers once it waits on
  // the person's approval.
  let tier: "full" | "auto" = "auto"
  const started: string[] = []
  const approving = { id: "m1", ssh: "ada@box", startedAt: 1, state: { step: "approve" as const, code: "BCDF-GHJK", page: "https://cloud.example.com/device?code=BCDF-GHJK", expiresAt: "" } }
  const setups = {
    list: () => [approving],
    start: (input: { ssh: string }) => (started.push(input.ssh), approving),
    settled: async () => approving,
    remove: async () => ({ left: true }),
  }
  // SAFETY: the tool calls only list, start, settled and remove, each given here as a setup that waits on its approval.
  const tool = new MachineTool({ conversationOf: (session) => (session === "s-mine" ? "mine" : undefined), tier: () => tier, setups: () => setups as never })
  const agent = (session: string) => ({ kind: "agent" as const, session })
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "read", clientKey: "m0" }), { outcome: "read", setups: [approving] })
  const theirs = await tool.act(agent("s-mine"), { action: "add", ssh: "ada@box", clientKey: "m1" })
  assert.equal("refused" in theirs && theirs.refused, "the-persons")
  assert.match("refused" in theirs ? theirs.why : "", /Settings › Devices › Add a machine and press Set up with ada@box/, "it says where the person does it")
  assert.deepEqual(started, [], "nothing reaches the machine below full access")
  tier = "full"
  const going = await tool.act(agent("s-mine"), { action: "add", ssh: "ada@box", clientKey: "m2" })
  assert.equal("outcome" in going && going.outcome === "approve" && going.code, "BCDF-GHJK", "the agent hears the code to tell the person")
  assert.deepEqual(started, ["ada@box"])
  assert.equal(await tool.act({ kind: "apex", device: "d", thread: "t", session: "s", access: "full" }, { action: "add", ssh: "ada@box", clientKey: "m3" }).then((answer) => "refused" in answer && answer.refused), "no-thread")
  assert.equal(await tool.act(agent("s-mine"), { action: "add", clientKey: "m4" }).then((answer) => "refused" in answer && answer.refused), "no-ssh")
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "remove", ssh: "ada@box", clientKey: "m5" }), { outcome: "removed", left: true })

  // Waking one of the person's devices: at any access, from another device's Apex too, answered once the device
  // answers or with why it didn't and the fix; asked again under one key, it's one wake.
  const woken: string[] = []
  const waker = new MachineTool({
    conversationOf: () => "mine",
    tier: () => "auto",
    setups: () => undefined,
    wake: () => ({
      wakeAndWait: async (device: string) => {
        woken.push(device)
        return device === "Studio" ? { answered: true as const, by: "mini" } : { answered: false as const, by: "mini", why: "box didn't wake.", fix: "Turn on wake-on-LAN on box." }
      },
    }),
  })
  assert.deepEqual(await waker.act(agent("s-mine"), { action: "wake", device: "Studio", clientKey: "w1" }), { outcome: "awake", device: "Studio", by: "mini" })
  assert.deepEqual(await waker.act(agent("s-mine"), { action: "wake", device: "Studio", clientKey: "w1" }), { outcome: "awake", device: "Studio", by: "mini" })
  assert.deepEqual(woken, ["Studio"], "one key, one wake")
  assert.deepEqual(await waker.act({ kind: "apex", device: "d", thread: "t", session: "s", access: "auto" }, { action: "wake", device: "box", clientKey: "w2" }), { outcome: "not-awake", device: "box", by: "mini", why: "box didn't wake.", fix: "Turn on wake-on-LAN on box." })
  assert.equal(await waker.act(agent("s-mine"), { action: "wake", clientKey: "w3" }).then((answer) => "refused" in answer && answer.refused), "no-device")
  assert.equal(await tool.act(agent("s-mine"), { action: "wake", device: "Studio", clientKey: "w4" }).then((answer) => "refused" in answer && answer.refused), "unavailable", "a host that can't wake says so")
  assert.equal(hostCallReplay(MACHINE_TOOL.channel), MACHINE_TOOL.replay)
  assert.ok(MACHINE_TOOL.mcp.description.length < 700, "its description stays short")
}

{
  // `automation`: reads at any access; run_now and disable asked below full access; create, update, delete and enable
  // proposals at every access, the person's to approve.
  const calls: unknown[][] = []
  const kept = new Map<string, AgentAsk[]>()
  const gate = new AgentAskGate({
    open: (id) => kept.get(id) ?? [],
    raise: (id, ask) => void kept.set(id, [...(kept.get(id) ?? []), ask]),
    settle: (id, ask) => {
      const found = kept.get(id)?.find((each) => each.id === ask)
      if (found) kept.set(id, (kept.get(id) ?? []).filter((each) => each !== found))
      return found
    },
  })
  let tier: "full" | "auto" = "auto"
  let runStatus: AutomationRun["status"] = "fired"
  // An automation the person approved: its kept definition matches the file, so an agent's run_now may ask.
  const view = (id: string, enabled: boolean) => {
    const definition: AutomationDefinition = { id, name: id, prompt: { objective: "x" }, start: { access: "edits", place: "here", whenAway: "queue" }, thread: "new", to: "new", triggers: [{ kind: "manual" }], limits: { overlap: "skip", timeoutMin: 60 }, result: "report" }
    const fingerprint = automationFingerprint(definition)
    return { project: "/fixture/workspace", definition, local: { enabled, failures: 0, approved: fingerprint, approvedDefinition: definition }, standing: enabled ? "on" as const : "off" as const, fingerprint, issues: [] }
  }
  let enabled = true
  const reading = () => ({ project: "/fixture/workspace", automations: [view("nightly", enabled)], proposals: [], file: { exists: true } })
  const runs = new Map<string, AutomationRun>()
  const api: AutomationToolApi = {
    reading: async () => reading(),
    runs: () => [],
    runNow: async (project, id, key, cause) => {
      calls.push(["run", id, key, project])
      const kept = runs.get(key)
      if (kept) return { run: kept }
      const run: AutomationRun = { occurrence: key, automation: id, project, clientKey: `automation:${id}:${key}`, cause: cause ?? { kind: "person" }, status: runStatus, at: 1, ...(runStatus === "failed-to-start" && { why: "No harness can run it" }) }
      if (runStatus !== "failed-to-start") runs.set(key, run)
      return { run }
    },
    setEnabled: async (_project, id, on) => (calls.push(["enabled", id, on]), (enabled = on), reading()),
    save: async () => reading(),
    remove: async () => reading(),
    propose: async (by, input) => (calls.push(["propose", input.change, input.id]), { id: `p-${input.clientKey}`, project: input.project, automation: input.id ?? "x", change: input.change, by, at: 1, expiresAt: 2, status: "pending" }),
    proposal: () => undefined,
    legacyLaunched: async () => false,
  }
  const tool = new AutomationTool({ conversationOf: (session) => (session === "s-mine" ? "mine" : undefined), tier: () => tier, folderOf: () => "/fixture/workspace", automations: () => api, gate })
  gate.runs = { automation: (id, want, ask) => tool.allowed(id, want, ask) }
  const listed = await tool.act(agent("s-mine"), { action: "list", clientKey: "a1" })
  assert.ok("outcome" in listed && listed.outcome === "listed")
  assert.deepEqual(ListedSchema.parse(listed.automations).automations.map((each) => each.id), ["nightly"])
  const asked = await tool.act(agent("s-mine"), { action: "run_now", id: "nightly", clientKey: "a2" })
  assert.equal("outcome" in asked && asked.outcome, "asked")
  assert.equal(calls.length, 0, "nothing ran on the agent's word alone")
  await gate.answer("mine", "ask" in asked ? asked.ask : "", true)
  assert.deepEqual(calls.at(-1), ["run", "nightly", JSON.stringify(["mine", "ask" in asked ? asked.ask : ""]), "/fixture/workspace"])
  tier = "full"
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "disable", id: "nightly", clientKey: "a3" }), { outcome: "done", action: "disable", id: "nightly" })
  assert.deepEqual(calls.at(-1), ["enabled", "nightly", false])
  // Turning one on is the person's even on full access: a proposal.
  const on = await tool.act(agent("s-mine"), { action: "enable", id: "nightly", clientKey: "a4" })
  assert.ok("outcome" in on && on.outcome === "proposed" && on.status === "pending")
  assert.deepEqual(calls.at(-1), ["propose", "enable", "nightly"])
  // A run that never began is said.
  runStatus = "failed-to-start"
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "run_now", id: "nightly", clientKey: "a5" }), { refused: "failed", why: "No harness can run it" })
  runStatus = "fired"
  const done = await tool.act(agent("s-mine"), { action: "run_now", id: "nightly", clientKey: "a6" })
  assert.ok("outcome" in done && done.outcome === "done" && done.action === "run_now")
  assert.equal(await tool.act(agent("s-mine"), { action: "disable", clientKey: "a7" }).then((answer) => "refused" in answer && answer.refused), "no-automation")
  assert.equal(await tool.act(agent("s-mine"), { action: "run_now", id: "gone", clientKey: "a8" }).then((answer) => "refused" in answer && answer.refused), "no-automation", "a run of nothing never says done")
  assert.equal(await tool.act(agent("s-other"), { action: "list", clientKey: "a9" }).then((answer) => "refused" in answer && answer.refused), "no-thread")
  // A replay under one key gets the first outcome and launches nothing.
  const launched = calls.filter(([what]) => what === "run").length
  const once = await tool.act(agent("s-mine"), { action: "run_now", id: "nightly", clientKey: "again" })
  assert.deepEqual(await tool.act(agent("s-mine"), { action: "run_now", id: "nightly", clientKey: "again" }), once)
  assert.equal(calls.filter(([what]) => what === "run").length, launched + 1, "the same key runs it once")
  // Allowed below full access, a failure reaches the person's answer instead of passing as done.
  tier = "auto"
  runStatus = "failed-to-start"
  const failing = await tool.act(agent("s-mine"), { action: "run_now", id: "nightly", clientKey: "allowed" })
  const original = structuredClone(gate.open("mine"))
  await assert.rejects(gate.answer("mine", "ask" in failing ? failing.ask : "", true), /No harness/)
  assert.deepEqual(gate.open("mine"), original, "a returned automation failure keeps its exact ask")
  runStatus = "fired"
  await Promise.all([gate.answer("mine", "ask" in failing ? failing.ask : "", true), gate.answer("mine", "ask" in failing ? failing.ask : "", true)])
  await gate.answer("mine", "ask" in failing ? failing.ask : "", true)
  assert.deepEqual(gate.open("mine"), [])
  tier = "full"
  assert.equal(hostCallReplay(AUTOMATION_TOOL.channel), AUTOMATION_TOOL.replay)
  assert.ok(AUTOMATION_TOOL.mcp.description.length < 700, "its description stays short")
  // list says what a definition holds, so a create can be written whole: every part of one and every trigger that fires.
  assert.equal("definitionGuide" in listed && listed.definitionGuide, AUTOMATION_DEFINITION_GUIDE)
  for (const key of AutomationDefinitionSchema.keyof().options) assert.match(AUTOMATION_DEFINITION_GUIDE, new RegExp(`(^|[\\s{])${key}\\??[: =]`), `the guide names ${key}`)
  for (const kind of [...LIVE_TRIGGER_KINDS, ...CLOUD_TRIGGER_KINDS]) assert.ok(AUTOMATION_DEFINITION_GUIDE.includes(`{kind: ${kind}`), `the guide names ${kind}`)
  // The door lists a definition as an object, in a few tokens, and hands one on whole.
  const server = new McpServer({ name: "mako", version: "1.0.0" })
  const handed: unknown[] = []
  registerThreadTools(server, { invoke: async (_channel, args) => (handed.push(args[1]), { outcome: "proposed" }), caller: () => agent("s-mine") })
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  const client = new Client({ name: "in-thread", version: "1.0.0" })
  await client.connect(clientSide)
  const door = (await client.listTools()).tools.find((each) => each.name === "automation")
  assert.equal(z.object({ type: z.string() }).loose().parse(door?.inputSchema.properties?.definition).type, "object")
  assert.ok(!JSON.stringify(door?.inputSchema).includes("$ref"), "no recursive JSON union")
  const definition = {
    id: "nightly", name: "Nightly", prompt: { objective: "Sweep", doneWhen: ["swept"] }, triggers: [{ kind: "schedule", cron: "0 3 * * *" }],
    outputs: [{ name: "Daily report", file: "daily.html" }], thread: "new", to: "new", start: { place: "here", whenAway: ["wait"] },
  }
  assert.deepEqual(AutomationDefinitionSchema.parse(definition).outputs, definition.outputs)
  assert.equal(AutomationDefinitionSchema.safeParse({ ...definition, start: { place: "here", whenAway: ["cloud", "wait"] } }).success, false)
  await client.callTool({ name: "automation", arguments: { action: "create", definition, why: "Sweeps nightly.", clientKey: "door" } })
  assert.deepEqual(handed, [{ action: "create", definition, why: "Sweeps nightly.", clientKey: "door" }])
  const refused = await client.callTool({ name: "automation", arguments: { action: "create", definition: "not one", clientKey: "door2" } })
  assert.equal(refused.isError, true, "a definition that isn't an object is refused at the door")
  await client.close()
  await server.close()
}

assert.deepEqual({ ...automationInput(["automation", "on", "nightly", "--key", "k"]) }, { action: "enable", clientKey: "k", id: "nightly" })
assert.deepEqual({ ...automationInput(["automation", "run_now", "nightly", "--key", "k"]) }, { action: "run_now", clientKey: "k", id: "nightly" })
assert.deepEqual({ ...harnessInput(["harness", "update", "codex", "--key", "k"]) }, { action: "update", harness: "codex", clientKey: "k" })
assert.deepEqual({ ...harnessInput(["harness", "read", "--key", "k"]) }, { action: "read", clientKey: "k" })

console.log("thread tool: ok")

/**
 * Free up on a Mac whose look at each store takes longer than a tool call waits (4.5 to 15 minutes, seen on
 * 2026-12-26): a call joins the look under way or uses one from the last minutes instead of starting another, and a
 * look or removal that outlasts the call finishes behind its answer, with one result line for the next read.
 */
async function freeUpWaitsOutALongLook() {
  const items = [{ id: "worktrees:/a", class: "now", bytes: 3 * 1024 ** 3 }]
  const plans: string[] = [], reclaims: unknown[] = []
  let planningEnds = Infinity, reclaimingEnds = Infinity
  type Storage = { at: null; disk: { freeBytes: number; totalBytes: number }; parts: { bytes: number }[]; plan: { at: string; items: typeof items } | null; planning: boolean; reclaiming: boolean; reclaims: JsonValue[] }
  let storage: Storage = {
    at: null, disk: { freeBytes: 10 * 1024 ** 3, totalBytes: 100 * 1024 ** 3 }, parts: [{ bytes: 1 }],
    plan: { at: new Date(Date.now() - 60 * 60_000).toISOString(), items },
    planning: true, reclaiming: false, reclaims: [],
  }
  const read = () => {
    if (storage.planning && Date.now() >= planningEnds) storage = { ...storage, planning: false, plan: { at: new Date().toISOString(), items } }
    if (storage.reclaiming && Date.now() >= reclaimingEnds) {
      const receipt = { at: new Date(Date.parse("2026-12-26T00:00:00.000Z") + storage.reclaims.length * 1000).toISOString(), trigger: "person", consent: "now", freedBytes: 2 * 1024 ** 3, removed: items, kept: [] }
      storage = { ...storage, reclaiming: false, reclaims: [receipt, ...storage.reclaims] }
    }
    return storage
  }
  const tool = new SettingsTool({
    conversationOf: () => "mine", tier: () => "full", harnesses: () => [], gate: new AgentAskGate({ open: () => [], raise: () => undefined, settle: () => undefined }),
    storageWait: { answerMs: 60, pollMs: 5 },
    invoke: async (channel, args): Promise<JsonValue> => {
      if (channel === "mako:storage") return read()
      if (channel === "mako:storage-plan") {
        plans.push(new Date().toISOString())
        storage = { ...storage, planning: true }
        return read()
      }
      if (channel === "mako:storage-reclaim") {
        reclaims.push(args)
        storage = { ...storage, reclaiming: true }
        return read()
      }
      if (channel === "mako:worktree-retention") return { settings: { days: 14 } }
      return {}
    },
  })
  const freeSpace = async (clientKey: string) => {
    const answer = await tool.call(agent("s-mine"), { action: "set", setting: "free-space", value: "now", clientKey })
    assert.ok("outcome" in answer && answer.outcome === "set", JSON.stringify(answer))
    return answer.note ?? ""
  }
  const freeUpRead = async () => {
    const reading = await tool.call(agent("s-mine"), { action: "read", clientKey: "kr" })
    assert.ok("settings" in reading)
    return FreeUpReading.parse(reading.settings.storage).freeUp
  }
  // A look outlasts the call: it answers instead of failing, and a second call joins the same Free up.
  const first = await freeSpace("k1")
  assert.match(first, /under way/, "answers while the look goes on")
  assert.deepEqual(plans, [], "the look under way is joined, never started again")
  assert.equal(await freeUpRead(), "under way")
  const second = await freeSpace("k2")
  assert.match(second, /under way/)
  assert.deepEqual(plans, [], "a second call joins too")
  // The look and the removal finish behind the answers, once, with one result line.
  planningEnds = Date.now()
  await waitFor(() => reclaims.length === 1)
  reclaimingEnds = Date.now()
  await waitFor(async () => (await freeUpRead()) !== "under way")
  const done = FreeUpLine.parse(await freeUpRead())
  assert.equal(done.line, "Freed 2.0 GB: 1 folders removed.")
  assert.deepEqual(reclaims, [["now", ["worktrees:/a"]]], "removed once for both calls")
  assert.deepEqual(plans, [])
  // A look from the last minutes is used as it is; an old one is looked at again.
  storage = { ...storage, plan: { at: new Date(Date.now() - 60_000).toISOString(), items } }
  reclaimingEnds = 0
  const fresh = await freeSpace("k3")
  assert.equal(fresh, "Freed 2.0 GB: 1 folders removed.")
  assert.deepEqual(plans, [], "a recent look is used")
  storage = { ...storage, plan: { at: new Date(Date.now() - 60 * 60_000).toISOString(), items } }
  planningEnds = 0
  const stale = await freeSpace("k4")
  assert.equal(stale, "Freed 2.0 GB: 1 folders removed.")
  assert.equal(plans.length, 1, "an old look is made again")
  // A removal already under way finishes before Free up looks.
  storage = { ...storage, reclaiming: true, plan: { at: new Date().toISOString(), items } }
  reclaimingEnds = Infinity
  const queued = freeSpace("k5")
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(reclaims.length, 3, "nothing more is asked while the earlier removal runs")
  reclaimingEnds = 0
  await queued
  assert.equal(reclaims.length, 4)
}

async function waitFor(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 5_000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("timed out")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
