// Antigravity's subagents, its live checklist and its documents, read from what agy 1.5.22 kept and sent in a scratch
// home against a scripted Gemini endpoint (scripts/fixtures/native-decoding/antigravity/subagents): the parent
// conversation invoked a `research` subagent that read a file and answered.
import assert from "node:assert/strict"
import { z } from "zod"
import { cp, mkdtemp, rename, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"
import { AntigravityProvider, agyConversationCalls } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import type { AcpToolUpdate } from "@mako/sessions/acp-tool-details"
import type { SessionUpdate } from "@agentclientprotocol/sdk"
import type { JsonObject } from "@mako/host/contracts/json"
import { ANTIGRAVITY_ACP_HOOKS, agyArtifact, agyMcpName, agyProxiedCall } from "@mako/sessions/harnesses"
import { agyChildUpdate, AntigravityAgents } from "@mako/host/harnesses/antigravity/agents"
import { identifyTool } from "@mako/sessions/tool-identity"
import { readFileSync } from "node:fs"
import type { NativeAgentObservation } from "@mako/host/contracts/native-agents"
import type { TokenCounts } from "@mako/host/contracts/providers-acp"

/** A conversation's steps' calls as saved history reads them, each once by its first id. */
function storedSpend(path: string): TokenCounts {
  const seen = new Set<string>()
  const total: TokenCounts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  for (const calls of agyConversationCalls(new NativeStores(false), path, false)) {
    for (const { ids, tokens } of calls) {
      if (ids[0] && seen.has(ids[0])) continue
      if (ids[0]) seen.add(ids[0])
      total.input += tokens.input
      total.output += tokens.output
      total.cacheRead += tokens.cacheRead
      total.cacheWrite += tokens.cacheWrite
    }
  }
  return total
}

function summed(spent: readonly TokenCounts[]): TokenCounts {
  return spent.reduce((total, tokens) => ({ input: total.input + tokens.input, output: total.output + tokens.output, cacheRead: total.cacheRead + tokens.cacheRead, cacheWrite: total.cacheWrite + tokens.cacheWrite }),
    { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
}

/** A frame as agy sends it: ACP's fields with agy's own `name`, which ACP's types don't declare. */
function sent(fields: JsonObject): SessionUpdate & AcpToolUpdate {
  // SAFETY: each frame below is one agy 1.5.22 sent (calls-plan-and-documents.json), with the fields the hooks read.
  return fields as SessionUpdate & AcpToolUpdate
}

/** A call's first frame, as `toolName` reads it. */
function opened(fields: JsonObject): Extract<SessionUpdate, { sessionUpdate: "tool_call" }> {
  // SAFETY: a `tool_call` frame agy 1.5.22 sent, as above.
  return fields as Extract<SessionUpdate, { sessionUpdate: "tool_call" }>
}

const PARENT = "6b97e514-d43d-4ca7-9ad8-b03c4d898f18"
const CHILD = "cc31372c-7c10-44d1-b2cb-5f52efa2c59b"
/** The parent's `invoke_subagent` call, as ACP named it live. */
const CALL = "2cd4dc04-7bf6-4470-a03d-1c46394899ec"
const home = await mkdtemp(join(tmpdir(), "mako-agy-subagents-"))
await cp(join(import.meta.dirname, "fixtures/native-decoding/antigravity/subagents/home"), home, { recursive: true })
// Recorded where an older agy kept a Google sign-in's conversations; agy 1.5.19 and later keep them in `antigravity-cli`,
// where Mako's launch names it (`agyDataDirectory`).
await rename(join(home, ".gemini", "antigravity-acp"), join(home, ".gemini", "antigravity-cli"))
const data = join(home, ".gemini", "antigravity-cli")
const summaries = join(data, "conversation_summaries.db")
const status = (value: string, killed = 0) => {
  const db = new DatabaseSync(summaries)
  try { db.prepare("UPDATE conversation_summaries SET status = ?, killed = ? WHERE conversation_id = ?").run(value, killed, CHILD) }
  finally { db.close() }
}

try {
  // The saved view: the subagent is its parent's child, under the call that started it, never a row of its own.
  const stores = new NativeStores(false)
  const provider = new AntigravityProvider(stores, join(home, ".gemini"))
  const files = await provider.discover()
  const rows = (await Promise.all(files.map((file) => provider.peek(file)))).filter((row) => row !== null)
  assert.deepEqual(rows.map((row) => row.nativeId), [PARENT], "a subagent's conversation is not a Thread of its own")
  const children = await provider.children(join(data, "conversations", PARENT + ".db"))
  assert.equal(children?.length, 1)
  assert.equal(children[0]!.nativeId, CHILD)
  assert.equal(children[0]!.toolId, CALL, "the child hangs off the parent's invoke_subagent call")
  assert.equal(children[0]!.title, "Codebase Researcher")
  assert.equal(children[0]!.role, "research")
  assert.equal(children[0]!.state.kind, "complete")
  const child = await provider.read(children[0]!.path!)
  assert.equal(child?.ref.childOf?.nativeId, PARENT)
  assert.ok(child?.entries.some((entry) => entry.type === "text" && entry.text.includes("CHILD-RESULT")), "the child's own transcript reads")
  const records = await provider.records(join(data, "conversations", PARENT + ".db"))
  assert.ok(records?.databases.some((database) => database.path.endsWith(CHILD + ".db")), "a session's records hold its subagent's")

  // The saved parent draws its checklist as the plan, never as an `update_steps` call.
  const parent = await provider.read(join(data, "conversations", PARENT + ".db"))
  const plans = parent?.entries.filter((entry) => entry.type === "plan") ?? []
  assert.equal(plans.length, 3)
  assert.deepEqual(plans[0]!.type === "plan" && plans[0]!.entries, [
    { content: "Write the module", status: "in_progress" }, { content: "Run the checks", status: "pending" }, { content: "Write a walkthrough", status: "pending" },
  ])
  assert.ok(!parent?.entries.some((entry) => entry.type === "tool" && entry.name === "update_steps"))
  // The documents it made for the person read as documents after their writes; a plain file stays a write.
  const documents = parent?.entries.filter((entry) => entry.type === "attachment") ?? []
  assert.deepEqual(documents.map((entry) => entry.type === "attachment" && entry.attachment.name), ["implementation_plan.md", "walkthrough.md"])
  // A command's row holds what it printed, not the times and exit agy hands the model before it.
  const command = parent?.entries.find((entry) => entry.type === "tool" && entry.name === "run_command")
  assert.equal(command?.type === "tool" && command.output, "hello, world!\nhello.py\n")

  // Live: the subagent is read from agy's record of it and its summary, working, then answered.
  status("CASCADE_RUN_STATUS_RUNNING")
  const seen: NativeAgentObservation[] = []
  const spentBefore: TokenCounts[] = []
  const observer = new AntigravityAgents({ nativeId: PARENT, env: { HOME: home }, publish: (agent) => seen.push(agent), spent: (tokens) => spentBefore.push(tokens) })
  const until = async (check: () => boolean, what: string) => {
    for (const end = Date.now() + 5000; !check(); await delay(20)) assert.ok(Date.now() < end, what)
  }
  try {
    assert.equal(observer.observe({ sessionId: PARENT, update: sent({ sessionUpdate: "tool_call", toolCallId: CALL, title: "Run invoke_subagent", status: "in_progress",
      rawInput: { Prompt: "CHILD-TASK: read hello.py and say what it prints.", Role: "Codebase Researcher", TypeName: "research" }, name: "invoke_subagent" }) }), undefined)
    // The subagent's own call, forwarded onto the parent's session with its permission request, is the child's.
    assert.equal(observer.observe({ sessionId: PARENT, update: sent({ sessionUpdate: "tool_call", toolCallId: "be80fdce-1cc4-4307-9200-567dd9c51503:call_1", title: "echo hi",
      status: "pending", kind: "execute", rawInput: { CommandLine: "echo hi" }, name: "run_command" }) }), "child")
    await until(() => seen.at(-1)?.state.kind === "working", "the running subagent is observed")
    const working = seen.at(-1)!
    assert.equal(working.toolId, CALL)
    assert.equal(working.parentNativeId, PARENT)
    assert.equal(working.title, "Codebase Researcher")
    assert.equal(working.role, "research")
    assert.equal(working.detail, "CHILD-TASK: read hello.py and say what it prints.")
    assert.equal(working.transcript?.path, join(data, "conversations", CHILD + ".db"), "its own transcript opens from its row")
    status("CASCADE_RUN_STATUS_IDLE")
    observer.observe({ sessionId: PARENT, update: sent({ sessionUpdate: "tool_call", toolCallId: "list", title: "Run manage_subagents", status: "in_progress", rawInput: { Action: "list" }, name: "manage_subagents" }) })
    await until(() => seen.at(-1)?.state.kind === "completed", "an idle subagent has answered")
    const done = seen.at(-1)!
    assert.equal(done.state.kind === "completed" && done.state.summary, "CHILD-RESULT: it prints hello, world!")
    status("CASCADE_RUN_STATUS_IDLE", 1)
    observer.observe({ sessionId: PARENT, update: sent({ sessionUpdate: "tool_call", toolCallId: "kill", title: "Run manage_subagents", status: "in_progress", rawInput: { Action: "kill_all" }, name: "manage_subagents" }) })
    await until(() => seen.at(-1)?.state.kind === "canceled", "a killed subagent was stopped")
    // Its calls were all made before this observer started: the launch that made them counted them.
    assert.deepEqual(spentBefore, [], "a child's calls from before the launch aren't this launch's spend")
  } finally { observer.dispose() }

  // A swarm's worker is a subagent under the `swarm` call that added it, and a web search's saved row holds its answer.
  for (const [fixture, check] of [["swarm-and-search", async (store: AntigravityProvider, conversations: string) => {
    const parentPath = join(conversations, "dfda998e-6b02-48c4-8131-fd3d5b5eb4c3.db")
    const kids = await store.children(parentPath)
    assert.deepEqual(kids?.map(({ nativeId, toolId, title }) => ({ nativeId, toolId, title })), [
      { nativeId: "d625fdeb-5133-429c-a42d-fdb1275f7ed9", toolId: "4810513f-8a53-4285-8477-06f94f6aabe3", title: "Swarm Worker (helper)" }])
    const saved = await store.read(parentPath)
    const search = saved?.entries.find((entry) => entry.type === "tool" && entry.name === "search_web")
    assert.ok(search?.type === "tool" && search.output?.startsWith("The search for \"python f-strings\""), "a saved search reads as its answer, not its times")
  }], ["workflow", async (store: AntigravityProvider, conversations: string) => {
    // A workflow's agents name no parent in agy's summaries: its `run_workflow` result names each.
    const kids = await store.children(join(conversations, "758a1d6b-5577-459e-9100-47d592ec3318.db"))
    assert.deepEqual(kids?.map(({ nativeId, toolId, title, state }) => ({ nativeId, toolId, title, state: state.kind })), [
      { nativeId: "c841993e-31bc-4a86-aac8-7d9b6e972bd7", toolId: "6fc6c2cf-dc4b-4556-be0e-c11f1524fe9a", title: "Helper", state: "complete" }])
    // Its own metadata names the run that made it, so it's its parent's child and never a row of its own.
    const listed = (await Promise.all((await store.discover()).map((file) => store.peek(file)))).filter((row) => row !== null)
    assert.deepEqual(listed.map((row) => row.nativeId), ["758a1d6b-5577-459e-9100-47d592ec3318"], "a workflow agent's conversation is not a Thread of its own")
    const agent = await store.read(join(conversations, "c841993e-31bc-4a86-aac8-7d9b6e972bd7.db"))
    assert.deepEqual(agent?.ref.childOf && { nativeId: agent.ref.childOf.nativeId, toolId: agent.ref.childOf.toolId },
      { nativeId: "758a1d6b-5577-459e-9100-47d592ec3318", toolId: "6fc6c2cf-dc4b-4556-be0e-c11f1524fe9a" })
    // Live, the same: once the session runs a workflow, its agent is observed under the call.
    const home = join(conversations, "..", "..", "..")
    const observed: NativeAgentObservation[] = []
    const spent: TokenCounts[] = []
    const live = new AntigravityAgents({ nativeId: "758a1d6b-5577-459e-9100-47d592ec3318", env: { HOME: home }, since: 0, publish: (each) => observed.push(each), spent: (tokens) => spent.push(tokens) })
    const agentPath = join(conversations, "c841993e-31bc-4a86-aac8-7d9b6e972bd7.db")
    try {
      live.observe({ sessionId: "758a1d6b-5577-459e-9100-47d592ec3318", update: sent({ sessionUpdate: "tool_call", toolCallId: "6fc6c2cf-dc4b-4556-be0e-c11f1524fe9a", title: "Run run_workflow", status: "in_progress",
        rawInput: { Description: "One helper answers", Script: "agent(...)", WaitMsBeforeAsync: 10000 }, name: "run_workflow" }) })
      for (const end = Date.now() + 5000; !observed.length; await delay(20)) assert.ok(Date.now() < end, "the workflow agent is observed")
      const seen = observed.at(-1)!
      assert.deepEqual({ nativeId: seen.nativeId, parent: seen.parentNativeId, toolId: seen.toolId, title: seen.title, state: seen.state.kind },
        { nativeId: "c841993e-31bc-4a86-aac8-7d9b6e972bd7", parent: "758a1d6b-5577-459e-9100-47d592ec3318", toolId: "6fc6c2cf-dc4b-4556-be0e-c11f1524fe9a", title: "Helper", state: "completed" })
      // What its calls spent, which agy's prompt reply leaves out, is read from its own conversation: each call once.
      for (const end = Date.now() + 5000; !spent.length; await delay(20)) assert.ok(Date.now() < end, "the workflow agent's spend is read")
      const stored = storedSpend(agentPath)
      assert.ok(stored.input + stored.output > 0, "the fixture's agent made calls")
      assert.deepEqual(summed(spent), stored, "the agent's stored calls, each counted once")
      // A database written again with no new call adds nothing: what was counted stays counted.
      const db = new DatabaseSync(agentPath)
      try { db.exec("UPDATE steps SET metadata = metadata") } finally { db.close() }
      live.observe({ sessionId: "758a1d6b-5577-459e-9100-47d592ec3318", update: sent({ sessionUpdate: "tool_call", toolCallId: "6fc6c2cf-dc4b-4556-be0e-c11f1524fe9a", title: "Run run_workflow", status: "in_progress", rawInput: {}, name: "run_workflow" }) })
      await delay(500)
      assert.deepEqual(summed(spent), stored, "a read that finds no new call adds nothing")
    } finally { live.dispose() }
  }]] as const) {
    const scratch = await mkdtemp(join(tmpdir(), `mako-agy-${fixture}-`))
    try {
      await cp(join(import.meta.dirname, `fixtures/native-decoding/antigravity/${fixture}/home`), scratch, { recursive: true })
      await rename(join(scratch, ".gemini", "antigravity-acp"), join(scratch, ".gemini", "antigravity-cli"))
      await check(new AntigravityProvider(new NativeStores(false), join(scratch, ".gemini")), join(scratch, ".gemini", "antigravity-cli", "conversations"))
    } finally { await rm(scratch, { recursive: true, force: true }) }
  }

  // Live calls read as their tools: agy names each on its updates, beside ACP's kind.
  assert.equal(ANTIGRAVITY_ACP_HOOKS.toolName(opened({ sessionUpdate: "tool_call", toolCallId: "a", title: "Run invoke_subagent", name: "invoke_subagent" })), "invoke_subagent")
  // Live, the same: the output the person reads, and the exit apart, so a command that failed reads failed.
  const ran = sent({ sessionUpdate: "tool_call_update", toolCallId: "c", name: "run_command", status: "completed",
    rawOutput: { output: "Created At: 2026-12-02T02:44:59-08:00\nCompleted At: 2026-12-02T02:45:00-08:00\nCommand exited with code 2.\n\nCommand output:\nboom\r\n", exit_code: 2 } })
  assert.equal(ANTIGRAVITY_ACP_HOOKS.toolReading.output?.(ran), "boom\n")
  assert.equal(ANTIGRAVITY_ACP_HOOKS.toolReading.exitCode?.(ran), 2)
  // An MCP tool's name is read as Mako names one: Mako's own servers whole, another's to its first underscore.
  assert.equal(agyMcpName("mcp_mako_worktree_status"), "mcp__mako__worktree_status")
  assert.equal(agyMcpName("mcp_mako-computer_js"), "mcp__mako-computer__js")
  assert.equal(agyMcpName("mcp_github_create_issue"), "mcp__github__create_issue")
  assert.equal(agyMcpName("read_file"), "read_file")
  // Its checklist is a plan once agy took it: the update that completes the call draws it, from the input it repeats.
  // Before then, and when agy refused it ("steps must not be empty"), the call draws nothing and the plan before stands.
  const steps = { steps: [{ title: "One", status: "done" }, { title: "Two", status: "skipped" }, { title: "Three", status: "in_progress" }] }
  assert.equal(ANTIGRAVITY_ACP_HOOKS.restated(sent({ sessionUpdate: "tool_call", toolCallId: "s", title: "Run update_steps", name: "update_steps", status: "in_progress", rawInput: steps })), null)
  const plan = ANTIGRAVITY_ACP_HOOKS.restated(sent({ sessionUpdate: "tool_call_update", toolCallId: "s", title: "Run update_steps", name: "update_steps", status: "completed", rawInput: steps }))
  assert.deepEqual(plan, { sessionUpdate: "plan", entries: [
    { content: "One", status: "completed", priority: "medium" }, { content: "Two (skipped)", status: "completed", priority: "medium" }, { content: "Three", status: "in_progress", priority: "medium" },
  ] })
  // A replay sends the call once, completed: it draws the plan too.
  assert.deepEqual(ANTIGRAVITY_ACP_HOOKS.restated(sent({ sessionUpdate: "tool_call", toolCallId: "s", name: "update_steps", status: "completed", rawInput: steps })), plan)
  assert.equal(ANTIGRAVITY_ACP_HOOKS.restated(sent({ sessionUpdate: "tool_call_update", toolCallId: "e", name: "update_steps", status: "failed", rawInput: { steps: [] } })), null)
  assert.equal(ANTIGRAVITY_ACP_HOOKS.restated(sent({ sessionUpdate: "tool_call", toolCallId: "r", name: "read_file", status: "in_progress" })), undefined)
  // A server's tool reached through call_mcp_tool is that tool, its arguments its input, whether sent as an object or as JSON text.
  const proxied = { ServerName: "chrome-devtools", ToolName: "navigate_page", Arguments: { url: "https://example.com" } }
  assert.equal(ANTIGRAVITY_ACP_HOOKS.toolName(opened({ sessionUpdate: "tool_call", toolCallId: "m", title: "MCP Tool navigate_page", name: "call_mcp_tool", rawInput: proxied })), "mcp__chrome-devtools__navigate_page")
  assert.deepEqual(ANTIGRAVITY_ACP_HOOKS.toolReading.input?.(sent({ sessionUpdate: "tool_call", toolCallId: "m", name: "call_mcp_tool", rawInput: proxied })), { url: "https://example.com" })
  assert.deepEqual(agyProxiedCall(sent({ sessionUpdate: "tool_call", toolCallId: "m", name: "call_mcp_tool", rawInput: { ...proxied, Arguments: "{\"url\":\"https://example.com\"}" } })), { name: "mcp__chrome-devtools__navigate_page", input: { url: "https://example.com" } })
  assert.equal(agyProxiedCall(sent({ sessionUpdate: "tool_call", toolCallId: "m", name: "call_mcp_tool", rawInput: { ToolName: "navigate_page" } })), undefined, "a call that names no server stays call_mcp_tool")
  assert.equal(ANTIGRAVITY_ACP_HOOKS.toolReading.input?.(sent({ sessionUpdate: "tool_call", toolCallId: "r", name: "read_file", rawInput: { Path: "/x" } })), undefined)
  // A subagent's call agy forwards onto its parent's session (`<childConversationId>:<toolCallId>`) is the child's.
  const parentId = "be66aa79-0408-43fb-b6ed-64c1f4cf14f4"
  const forwarded = (toolCallId: string) => ({ sessionId: parentId, update: { sessionUpdate: "tool_call" as const, toolCallId, title: "echo marker-9" } })
  assert.equal(agyChildUpdate(forwarded("be80fdce-1cc4-4307-9200-567dd9c51503:0322674e-e0e4-49af-9862-ef5cd7a7f487")), true)
  assert.equal(agyChildUpdate(forwarded("0322674e-e0e4-49af-9862-ef5cd7a7f487")), false, "the parent's own call")
  assert.equal(agyChildUpdate(forwarded("call_13347576314095519317")), false, "the parent's own call")
  assert.equal(agyChildUpdate(forwarded(`${parentId}:0322674e-e0e4-49af-9862-ef5cd7a7f487`)), false, "a call on its own conversation")
  assert.equal(agyChildUpdate({ sessionId: parentId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "be80fdce-1cc4-4307-9200-567dd9c51503:x" } } }), false)
  // A document it made for the person is drawn as one; a plan that asks to be built is the proposed plan instead.
  const walkthrough = "/x/brain/s/walkthrough.md"
  const made = agyArtifact(sent({ sessionUpdate: "tool_call_update", toolCallId: "w", status: "completed",
    rawInput: { Path: walkthrough, Content: "# Walkthrough\n", ArtifactMetadata: { Summary: "s", UserFacing: true, RequestFeedback: false } },
    content: [{ type: "diff", path: walkthrough, newText: "# Walkthrough\n" }] }))
  assert.deepEqual(made, { kind: "attachment", attachment: { type: "attachment", name: "walkthrough.md", mimeType: "text/markdown", source: { kind: "inline", data: Buffer.from("# Walkthrough\n").toString("base64") } } })
  assert.equal(agyArtifact(sent({ sessionUpdate: "tool_call_update", toolCallId: "p", status: "completed",
    rawInput: { Path: "/x/implementation_plan.md", ArtifactMetadata: { Summary: "s", UserFacing: true, RequestFeedback: true } },
    content: [{ type: "diff", path: "/x/implementation_plan.md", newText: "# Plan" }] })), undefined)
  assert.equal(agyArtifact(sent({ sessionUpdate: "tool_call_update", toolCallId: "f", status: "completed", rawInput: { Path: "/x/a.py", Content: "x" },
    content: [{ type: "diff", path: "/x/a.py", newText: "x" }] })), undefined, "a file that isn't an artifact stays a write")
  // A timer reads as what it waits for and what it will do, from the call a person's session sent (timer-schedule.json):
  // never "Tool 600", a number among its arguments.
  const timerFixture = z.object({ steps: z.array(z.object({ decoded: z.array(z.object({ update: z.json() })) })) })
    .parse(JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/native-decoding/antigravity/timer-schedule.json"), "utf8")))
  const timerCall = z.object({ name: z.string(), input: z.string(), toolKind: z.string(), title: z.string() }).parse(timerFixture.steps[0]!.decoded[0]!.update)
  const timer = identifyTool({ harness: "antigravity", name: timerCall.name, input: timerCall.input, acpKind: timerCall.toolKind, title: timerCall.title })
  assert.deepEqual({ kind: timer.kind, label: timer.label, target: timer.target }, { kind: "wait", label: "Timer", target: "up to 10 min for task-483 · Check live GPU calibration task-483 progress or completion" })
  const recurring = identifyTool({ harness: "antigravity", name: "schedule", input: JSON.stringify({ CronExpression: "*/5 * * * *", Prompt: "Look at the queue", MaxIterations: 3 }), acpKind: "other" })
  assert.equal(recurring.target, "on */5 * * * * · Look at the queue")
  // A tool no vocabulary knows says its name, never an argument's value, and no number anywhere is a title.
  const unknown = identifyTool({ harness: "antigravity", name: "tune_gpu", input: JSON.stringify({ Seconds: 600, Label: "calibration" }), acpKind: "other", title: "Run tune_gpu" })
  assert.deepEqual({ label: unknown.label, target: unknown.target }, { label: "Tune gpu", target: undefined })
  const nameless = identifyTool({ harness: "antigravity", input: JSON.stringify({ DurationSeconds: 600 }), acpKind: "other", title: "Run something" })
  assert.ok(!nameless.target?.includes("600"), `a nameless call isn't titled by a number (${nameless.label} ${nameless.target})`)
  console.log("PASS: a timer reads as its wait and its prompt; no Antigravity call is titled by a number")
  console.log("antigravity subagents, plans and documents: ok")
} finally {
  await rm(home, { recursive: true, force: true })
}
