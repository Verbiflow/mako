import assert from "node:assert/strict"
import "./test-agent-list-results.ts"
import { execFile } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import { mock } from "node:test"
import { promisify } from "node:util"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { HostJobs } from "@mako/host/base/host-jobs"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { AGENT_TOOLS, ORCHESTRATION_INSTRUCTIONS } from "@mako/host/contracts/agent-tools"
import { REPORT_FOLLOW_UP_INSTRUCTIONS } from "@mako/host/contracts/report-actions"
import { hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import { hostCallReplay } from "@mako/host/contracts/host-call-policy"
import { decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { AgentAnswerSchema, declareAgentMethods, registerAgentTools, type AgentAnswer } from "@mako/host/conversations/agent-tools"
import { KeylessCalls } from "@mako/host/conversations/keyless-calls"
import { compactAnswer } from "@mako/host/conversations/agent-tool-compact"
import { HostMethods } from "@mako/host/transport/methods"
import { startWebHost } from "@mako/host/transport/server"
import { z } from "zod"
import { AgentsWorld } from "./lib/agents-world.ts"

/**
 * One operation set, every door a projection (`npm run test:agents-doors`):
 * the in-Thread `mako` server, `mako mcp` on stdio and `mako agents <verb>`,
 * each against one host's socket. Every MCP door lists every tool with the
 * schema generated from its host call; the same input gives the same answer
 * through each door, a repeated key and a refusal included; and no
 * `agents_*` tool is registered by hand anywhere.
 */
const repo = resolve(import.meta.dirname, "..")
const cli = join(repo, "packages/client/dist/cli.js")
const root = mkdtempSync(join(tmpdir(), "mako-agents-doors-"))
const run = promisify(execFile)
/** Waited between two lists that must read the same: over a second, so a clock reading left unpinned always differs. */
const BETWEEN_LISTS_MS = 1_100

function handRegistered(): string[] {
  const found: string[] = []
  const projection = join(repo, "packages/host/src/conversations/agent-tools.ts")
  const visit = (folder: string) => {
    for (const name of readdirSync(folder)) {
      if (name === "node_modules" || name === "dist") continue
      const path = join(folder, name)
      if (statSync(path).isDirectory()) visit(path)
      else if (/\.(ts|tsx|mts|mjs|js)$/.test(name) && path !== projection && /registerTool\(\s*["'`]agents_/.test(readFileSync(path, "utf8"))) found.push(relative(repo, path))
    }
  }
  for (const folder of ["packages", "src", "electron", "scripts"]) visit(join(repo, folder))
  return found
}

/** The fields a door's callers fill, by name: the generated input less what the door fills, and those it requires. */
function generatedFields(tool: (typeof AGENT_TOOLS)[number]) {
  const input = hostCallSchema(tool.channel).def.items[1]
  assert.ok(input instanceof z.ZodObject)
  const generated = z.toJSONSchema(input, { io: "input" })
  const asked = (name: string) => !tool.filled.some((field) => field === name)
  return { names: Object.keys(generated.properties ?? {}).filter(asked).sort(), required: (generated.required ?? []).filter(asked).sort() }
}

const ToolResultSchema = z.object({ content: z.array(z.object({ type: z.literal("text"), text: z.string() })), isError: z.boolean().optional() })
const StartedSchema = AgentAnswerSchema.extend({ child: z.string(), name: z.string(), conversation: z.string(), deduped: z.literal(true).optional() })
const SelectedSchema = z.object({ results: z.array(z.looseObject({ complete: z.boolean() })) })
const ReadSchema = AgentAnswerSchema.extend({ text: z.string() })
const ListedSchema = AgentAnswerSchema.extend({ children: z.array(z.looseObject({ name: z.string(), idle: z.string().optional() })) })

async function call(client: Client, name: string, args: Parameters<Client["callTool"]>[0]["arguments"]): Promise<AgentAnswer> {
  const result = ToolResultSchema.parse(await client.callTool({ name, arguments: args }))
  const text = result.content[0]!.text
  if (!result.isError) return AgentAnswerSchema.parse(JSON.parse(text))
  const [first, ...rest] = text.split("\n")
  const refused = AgentAnswerSchema.parse(JSON.parse(rest.join("\n")))
  assert.equal(first, `refused: ${refused.refused}`, "an error result is a refusal, named first")
  return refused
}

const world = new AgentsWorld({ root: join(root, "host"), script: async (turn) => {
  if (!turn.text.includes("You're fin:")) return "ok"
  await turn.world.hold(turn.conversation)
  return "Done: the sidebar is reviewed."
} })
const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
declareAgentMethods(methods, () => world.agents)
const socket = join(root, "host.sock")
const jobs = new HostJobs()
const host = await startWebHost(socket, (channel, args, client, history, correlationId) => methods.invoke(channel, args, client, history, correlationId), async () => new Response(null, { status: 404 }), undefined, undefined, undefined, undefined, undefined, jobs)
const clients: Client[] = []
try {
  assert.deepEqual(handRegistered(), [], "every agents_* tool comes from the projection")
  for (const tool of AGENT_TOOLS) assert.equal(hostCallReplay(tool.channel), tool.replay, `${tool.channel} replays as its definition says`)

  const apex = await world.apex("codex")
  const session = apex.caller.kind === "agent" ? apex.caller.session : ""
  const cwd = world.root

  const inThread = new McpServer({ name: "mako", version: "1.0.0" }, { instructions: ORCHESTRATION_INSTRUCTIONS })
  const olderStart = hostCallSchema("mako:agents-start").def.items[1].omit({ requires: true }).strip()
  const olderRead = hostCallSchema("mako:agents-read").def.items[1].omit({ select: true }).strip()
  let olderHost = false
  registerAgentTools(inThread, {
    invoke: async (channel, args) => {
      const old = channel === "mako:agents-start" ? olderStart : channel === "mako:agents-read" ? olderRead : undefined
      const wire = olderHost && old ? [args[0], old.parse(args[1])] : args
      return AgentAnswerSchema.parse(decodeRuntimeValue(await methods.invoke(channel, wire)))
    },
    caller: () => apex.caller,
    filled: () => ({ cwd }),
  })
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair()
  await inThread.connect(serverSide)
  const thread = new Client({ name: "in-thread", version: "1.0.0" })
  await thread.connect(clientSide)
  clients.push(thread)

  const stdio = new Client({ name: "mako-mcp", version: "1.0.0" })
  await stdio.connect(new StdioClientTransport({ command: process.execPath, args: [cli, "mcp", "--socket", socket, "--cwd", cwd], env: { ...getDefaultEnvironment(), MAKO_SESSION_ID: session }, stderr: "pipe" }))
  clients.push(stdio)

  const doors = { "in-thread": thread, "mako mcp": stdio }
  const listed: Record<string, Awaited<ReturnType<Client["listTools"]>>["tools"]> = {}
  for (const [door, client] of Object.entries(doors)) {
    listed[door] = (await client.listTools()).tools
    // Said once where a Fin reads it as it reports (and in its brief), not again in the server's instructions.
    assert.ok(listed[door]!.find((tool) => tool.name === "agents_report")?.description?.includes(REPORT_FOLLOW_UP_INSTRUCTIONS), `${door}'s agents_report carries the common actionable-report directive`)
    assert.deepEqual(listed[door]!.map((tool) => tool.name).filter((name) => name.startsWith("agents_")).sort(), AGENT_TOOLS.map((tool) => tool.mcp.name).sort(), `${door} lists every tool`)
    for (const tool of AGENT_TOOLS) {
      const schema = listed[door]!.find((listedTool) => listedTool.name === tool.mcp.name)!.inputSchema
      const fields = generatedFields(tool)
      // A cursor belongs to the MCP grant and must never become a host list argument.
      const expected = tool.verb === "list" ? [...fields.names, "cursor"].sort() : fields.names
      assert.deepEqual(Object.keys(schema.properties ?? {}).sort(), expected, `${door}'s ${tool.mcp.name} takes its host fields and any MCP continuation`)
      assert.deepEqual([...(schema.required ?? [])].sort(), fields.required.filter((field) => field !== "clientKey"), `${door}'s ${tool.mcp.name} requires what its host call requires, but a key, which Mako makes`)
    }
  }
  // The in-memory door keeps the undefined fields the wire drops.
  const agentsOnly = (tools: (typeof listed)[string]) => tools.filter((tool) => tool.name.startsWith("agents_"))
  assert.deepEqual(agentsOnly(listed["mako mcp"]!), JSON.parse(JSON.stringify(agentsOnly(listed["in-thread"]!))), "both MCP doors list the same tools, schemas and words")

  const command = async (...args: string[]) => {
    const { stdout } = await run(process.execPath, [cli, "agents", ...args, "--socket", socket, "--cwd", cwd, "--json"], { env: { ...process.env, MAKO_SESSION_ID: session } }).catch((error: { stdout?: string; code?: number }) => {
      if (error.code === 1 && error.stdout) return { stdout: error.stdout }
      throw error
    })
    return AgentAnswerSchema.parse(JSON.parse(stdout))
  }
  const briefFile = join(root, "brief.md")
  writeFileSync(briefFile, "Review the sidebar.\n")
  const brief = { objective: "Review the sidebar." }

  const invalid = { brief, clientKey: "same-key", device: "Studio" }
  await assert.rejects(methods.invoke("mako:agents-start", [apex.caller, invalid]), /device/)
  for (const client of Object.values(doors)) {
    for (const fields of [{ device: "Studio" }, { device: "Studio", place: "here" }, { destination: "cloud" }, { place: "device:   " }, { place: "Studio" }, { place: null }, { place: "requires:v1:here" }]) {
      const result = ToolResultSchema.parse(await client.callTool({ name: "agents_start", arguments: { brief, clientKey: "same-key", ...fields } }))
      assert.equal(result.isError, true, JSON.stringify(fields))
      assert.match(result.content[0]!.text, /place.*here.*device:<name>.*cloud/)
    }
  }
  assert.equal(world.store.edges().all.length, 0)
  assert.equal(world.store.queuedSpawns().length, 0)

  const first = StartedSchema.parse(await call(thread, "agents_start", { brief, harness: "claude", name: "sidebar", clientKey: "same-key" }))
  const repeated = StartedSchema.parse(await call(stdio, "agents_start", { brief, harness: "claude", name: "sidebar", clientKey: "same-key" }))
  const identity = ({ child, name, conversation }: z.infer<typeof StartedSchema>) => ({ child, name, conversation })
  assert.deepEqual(identity(repeated), identity(first), "mako mcp answers the same key with the same child")
  assert.equal(repeated.deduped, true)
  assert.deepEqual(await command("start", "claude", "--brief-file", briefFile, "--name", "sidebar", "--key", "same-key"), repeated, "and so does mako agents start, word for word")

  const status = z.object({ fins: z.record(z.string(), z.number()), list: z.array(z.looseObject({ name: z.string() })) })
  const hostStatus = status.parse(await command("status"))
  assert.ok(hostStatus.list[0]?.on, "the raw CLI still has model details")
  for (const client of Object.values(doors)) {
    const compact = status.parse(await call(client, "agents_status", { detail: false }))
    const full = status.parse(await call(client, "agents_status", { detail: true }))
    assert.deepEqual(compact.fins, hostStatus.fins)
    assert.equal(compact.list[0]?.name, "sidebar")
    assert.equal(compact.list[0]?.on, undefined)
    assert.equal(full.list[0]?.on, hostStatus.list[0]?.on)
  }

  const refusal = await call(thread, "agents_start", { brief, place: "cloud", clientKey: "cloud" })
  assert.equal(refusal.refused, "place-unavailable")
  assert.deepEqual(await call(stdio, "agents_start", { brief, place: "cloud", clientKey: "cloud" }), refusal, "a refusal reads the same through every door")

  // A newer MCP client can be connected to a host whose schema strips unknown fields.
  const gated = { brief, name: "dependent", clientKey: "guarded", requires: [{ kind: "commit", fin: "missing", revision: "a".repeat(40) }] }
  olderHost = true
  assert.equal((await call(thread, "agents_start", gated)).refused, "place-unavailable")
  olderHost = false
  assert.equal((await call(stdio, "agents_start", gated)).refused, "conflict")
  assert.equal((await call(thread, "agents_start", { ...gated, place: "cloud" })).refused, "unsupported")

  world.release(first.conversation)
  await world.settle()
  // A strip's idle time, its report's age and the list's `mark` read the clock as each door answers, so they can tick
  // between them: the rest is the same list. The model doors read it compacted; `mako agents list --json` whole.
  const raw = await command("list")
  assert.ok(z.object({ children: z.array(z.object({ idleFor: z.number().int(), startedAt: z.number() })) }).safeParse(raw).success, "the whole list keeps its clock readings")
  const lists = [await call(thread, "agents_list", {}), await call(stdio, "agents_list", {}), compactAnswer("agents_list", raw)].map((list) => ListedSchema.parse(list))
  assert.ok(lists[0]!.children.every((strip) => /^\d+[smhd]$/.test(strip.idle ?? "")), "a finished Fin's row says how long it's been idle, in words")
  assert.ok(lists[0]!.children.every((strip) => !("idleFor" in strip) && !("startedAt" in strip) && !("changedAt" in strip)), "and no raw clock readings")
  const unclocked = (list: z.infer<typeof ListedSchema>) => ({ ...Object.fromEntries(Object.entries(list).filter(([key]) => key !== "mark")), children: list.children.map((strip) => Object.fromEntries(Object.entries(strip).filter(([key]) => key !== "idle" && key !== "report"))) })
  assert.deepEqual(unclocked(lists[1]!), unclocked(lists[0]!))
  assert.deepEqual(unclocked(lists[2]!), unclocked(lists[0]!), "the same list through all three")
  const reads = [await call(thread, "agents_read", { child: "sidebar" }), await call(stdio, "agents_read", { child: "sidebar" }), await command("read", "sidebar")]
  assert.match(ReadSchema.parse(reads[0]).text, /the sidebar is reviewed/)
  assert.deepEqual(reads[1], reads[0])
  assert.deepEqual(reads[2], reads[0])
  const sha256 = "ab".repeat(32)
  const artifacts = [{ kind: "file" as const, ref: "/tmp/review.md", label: "Review notes", sha256 }]
  const question = await world.agents.report(world.caller(first.conversation), { status: "done", artifacts, summary: "The review needs a decision.", question: "Route the review?", clientKey: "retained-question" })
  assert.ok(!("refused" in question), JSON.stringify(question))
  await world.agents.report(world.caller(first.conversation), { status: "progress", summary: "Additional review evidence.", clientKey: "quiet-progress" })
  const long = await world.agents.report(world.caller(first.conversation), { status: "progress", summary: "a".repeat(15000) + "🧪hit hit", clientKey: "long" })
  assert.ok(!("refused" in long))
  const ref = { child: first.child, report: long.id }
  olderHost = true
  assert.equal((await call(thread, "agents_read", { ...ref, select: {} })).refused, "unsupported")
  olderHost = false
  const whole = await call(thread, "agents_read", { child: first.child })
  assert.equal(whole.report, long.id)
  assert.equal(whole.complete, true)
  assert.ok(ReadSchema.parse(whole).text.endsWith("🧪hit hit"))
  const select = async (args: Record<string, string | number>, maxChars = 8) => {
    const input = { ...ref, select: args, maxChars }
    const read = await call(thread, "agents_read", input)
    assert.deepEqual(await call(stdio, "agents_read", input), read)
    return SelectedSchema.parse(read).results[0]!
  }
  assert.equal((await select({ start: -7 })).text, "hit hit")
  assert.equal((await select({ start: 15000 }, 2)).text, "🧪")
  assert.equal((await select({ find: "absent" })).found, false)
  const hit = await select({ find: "hit" }, 3)
  assert.equal(hit.complete, false)
  assert.equal(hit.next, 15006)
  assert.equal((await select({ find: "hit", start: 15006 })).complete, true)
  assert.equal((await select({ field: "note" })).missing, true)
  assert.equal((await select({ field: "status" })).status, "progress")
  const batch = await call(thread, "agents_read", { ...ref, select: { field: "question", also: [{ child: first.child, report: question.id }, ref, { child: "unknown", report: long.id }] } })
  const rows = z.object({ results: z.array(z.record(z.string(), z.json())) }).parse(batch).results
  assert.deepEqual(rows[0], rows[2])
  assert.equal(rows[1]?.text, "Route the review?")
  assert.equal(rows[3]?.refused, "unknown-child")
  assert.equal((await call(thread, "agents_read", { ...ref, view: "saved", select: {} })).refused, "conflict")
  assert.equal((await call(thread, "agents_read", { ...ref, select: { also: Array(8).fill(ref) } })).refused, "conflict")
  const exact = await call(thread, "agents_read", { child: "sidebar", report: question.id })
  assert.match(ReadSchema.parse(exact).text, /The review needs a decision/)
  assert.ok(ReadSchema.parse(exact).text.includes(`file: /tmp/review.md (Review notes) · reported SHA-256 ${sha256}`))
  const short = await call(thread, "agents_read", { child: "sidebar", report: question.id, maxChars: 200 })
  assert.ok(short.truncated && ReadSchema.parse(short).text.length <= 200)
  assert.ok(ReadSchema.parse(short).text.includes(`#1 reported SHA-256 ${sha256}`))
  assert.ok(!ReadSchema.parse(short).text.includes("/tmp/"), "no clipped reference beside a hash")
  assert.deepEqual(await call(stdio, "agents_read", { child: "sidebar", report: question.id }), exact, "stdio preserves exact report selection after narration")
  assert.deepEqual(await command("read", "sidebar", "--report", question.id), exact, "the CLI preserves the same selector")
  const decision = { to: "sidebar", ask: question.id, answer: "Park", clientKey: "answer-retained" }
  const answered = await call(thread, "agents_answer", decision)
  assert.equal(answered.ask, question.id, "the generated tool accepts and returns the exact ask identity")
  const repeatedAnswer = await call(stdio, "agents_answer", decision)
  assert.equal(repeatedAnswer.ask, question.id)
  assert.equal(repeatedAnswer.deduped, true)
  const target = { ref: "fixture:sidebar-review", version: "head-1" }
  const action = await world.agents.report(world.caller(first.conversation), { status: "done", summary: "Action-only review handoff.", action: "Dispatch exact sidebar review.", followUp: target, clientKey: "action-only" })
  assert.ok(!("refused" in action), JSON.stringify(action))
  const disposition = { kind: "defer", reason: "Review slot pending.", resume: "Exact review slot assigned." }
  const settlement = { to: "sidebar", report: action.id, version: 1, target, disposition, clientKey: "same-action-disposition" }
  const deferred = await call(thread, "agents_settle", settlement)
  assert.equal(deferred.refused, undefined)
  const duplicateDisposition = await call(stdio, "agents_settle", settlement)
  assert.equal(duplicateDisposition.deduped, true)
  assert.deepEqual(await command("settle", "sidebar", "--report", action.id, "--version", "1", "--target", JSON.stringify(target), "--disposition", JSON.stringify(disposition), "--key", "same-action-disposition"), duplicateDisposition, "CLI/stdio/in-Thread resolve the exact same durable operation")
  const pendingAction = z.object({ actions: z.object({ items: z.array(z.object({ report: z.string(), version: z.number() })) }) }).parse(await call(thread, "agents_read", { child: "sidebar" }))
  assert.deepEqual(pendingAction.actions.items, [{ report: action.id, version: 2 }], "defer remains pending across all doors")
  const reclaimed = await command("settle", "sidebar", "--report", action.id, "--version", "2", "--target", JSON.stringify(target), "--disposition", JSON.stringify({ kind: "reclaim", reason: "Apex keeps the decision." }), "--key", "cli-reclaim")
  assert.equal(reclaimed.refused, undefined)
  const own = world.store.journalPlacement(apex.conversation)!.thread
  assert.deepEqual(await command("read", own, "--actions"), await call(thread, "agents_read", { child: own, view: "actions" }), "CLI custody view grants only the caller's own records")
  assert.deepEqual(await call(stdio, "agents_read", { child: own, view: "actions" }), await call(thread, "agents_read", { child: own, view: "actions" }))
  const dismissed = await command("settle", "sidebar", "--report", action.id, "--version", "3", "--target", JSON.stringify(target), "--disposition", JSON.stringify({ kind: "resolve", evidence: "fixture:verified-exact-target-outcome" }), "--key", "close-deferred-action")
  assert.equal(dismissed.refused, undefined)
  assert.equal((await call(thread, "agents_read", { child: "sidebar" })).actions, undefined, "silent exact disposition clears no unrelated question")
  const unknown = [await call(thread, "agents_stop", { child: "nobody" }), await command("stop", "nobody")]
  assert.equal(unknown[0]!.refused, "unknown-child")
  assert.deepEqual(unknown[1], unknown[0], "mako agents exits 1 with the same refusal")
  for (let number = 1; number <= 4; number++) {
    await world.agents.report(world.caller(first.conversation), { status: "progress", summary: `PR reference ${number}.`, artifacts: [{ kind: "pull-request", ref: `https://github.com/example/list-details/pull/${number}` }], clientKey: `pr-reference-${number}` })
  }
  const fullFacts = await world.agents.list(apex.caller, {})
  assert.ok("children" in fullFacts)
  const originalPulls = fullFacts.children.find(child => child.child === first.child)!.openPRs
  assert.equal(originalPulls?.length, 4)
  // Both lists read at one moment of the clock, and compared whole but for `mark`, which is each list's own: the next
  // tick of the host's change clock, so one list's is never another's. A list says its clock readings in words at the
  // model door (`compactAnswer`: a strip's `idle`, its report's `ago`, a wait's `since`), so two calls either side of a
  // second differ there and say nothing of the PR facts. Compared a call apart with only `mark` and the raw `idleFor`
  // left out, which this door never carries, `idle` read "3s" and then "4s" (gate 35, 2026-11-21).
  const unmarked = (list: AgentAnswer) => Object.fromEntries(Object.entries(list).filter(([key]) => key !== "mark"))
  const moment = Date.now()
  const pinned = mock.method(Date, "now", () => moment)
  try {
    const byDefault = await call(thread, "agents_list", {})
    // Past a second of the real clock: what a slow runner puts between two calls.
    await new Promise((resolve) => setTimeout(resolve, BETWEEN_LISTS_MS))
    assert.deepEqual(unmarked(byDefault), unmarked(await call(thread, "agents_list", { presentation: "full" })), "the model door defaults to complete PR facts")
  } finally {
    pinned.mock.restore()
  }
  const summarized = z.object({ children: z.array(z.looseObject({ child: z.string(), pulls: z.object({ reported: z.number(), read: z.object({ child: z.string(), view: z.literal("pulls"), snapshot: z.string() }) }) })) }).parse(await call(thread, "agents_list", { presentation: "summary" }))
  const reference = summarized.children.find(child => child.child === first.child)!.pulls.read
  assert.equal(summarized.children[0].pulls.reported, 4, "historical references stay explicitly unknown")
  const recovered: unknown[] = []
  let offset: number | undefined = 0
  while (offset !== undefined) {
    const page = ReadSchema.extend({ pulls: z.object({ next: z.number().optional() }) }).parse(await call(stdio, "agents_read", { ...reference, offset, limit: 2 }))
    recovered.push(...z.array(z.json()).parse(JSON.parse(page.text)))
    offset = page.pulls.next
  }
  assert.deepEqual(recovered, originalPulls, "a summary from one door recovers every fact through the real engine/read authorization at another door")
  const unchanged = await world.agents.list(apex.caller, {})
  assert.ok("children" in unchanged)
  assert.deepEqual(unchanged.children.find(child => child.child === first.child)!.openPRs, originalPulls, "the UI/engine still has full facts")
  console.log("agents doors: ok")

  // A call with no key, as Devin's models often make, isn't refused: Mako makes one, the same for a retry at once.
  const now = Date.now()
  const keys = new KeylessCalls()
  assert.equal(keys.keyFor("a", now), keys.keyFor("a", now + 60_000), "the same call again at once is its retry")
  assert.notEqual(keys.keyFor("a", now), keys.keyFor("b", now))
  assert.notEqual(keys.keyFor("a", now), keys.keyFor("a", now + 180_000), "later it's said again on purpose")
  const words = { to: "sidebar", text: "Check the footer too." }
  const wordsSent = await call(thread, "agents_send", words)
  assert.equal(wordsSent.refused, undefined, JSON.stringify(wordsSent))
  assert.equal((await call(thread, "agents_send", words)).request, wordsSent.request, "a keyless retry is one message")
  assert.notEqual((await call(thread, "agents_send", { ...words, text: "And the header." })).request, wordsSent.request)
} finally {
  for (const client of clients) await client.close().catch(() => undefined)
  await host.close()
  jobs.stop()
  await world.close()
  rmSync(root, { recursive: true, force: true })
}
