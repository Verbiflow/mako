/**
 * "What the model saw" (`contracts/model-trace.ts`): Claude's, Codex's and Devin's record readers, OpenCode's
 * requests as Mako's plugin records them and their reader, the turn picked for a
 * prompt, Mako's blocks named among the harness's own, held values hidden and credentials scrubbed before anything
 * leaves the host, the size cap and its marker, the desk-only door, and every installed harness's contract cell.
 */
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { z } from "zod"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HeldRedaction, printKey, printsOf } from "@mako/sessions/held-redaction"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { redactHeld } from "@mako/host/base/variable-values"
import { MODEL_TRACE_LIMITS, type ModelTrace } from "@mako/host/contracts/model-trace"
import { POLICY, primerBlocks } from "@mako/host/contracts/primer"
import { readModelTrace } from "@mako/host/conversations/model-trace"
import { readClaudeModelTrace } from "@mako/host/harnesses/claude/model-trace"
import { readCodexModelTrace } from "@mako/host/harnesses/codex/model-trace"
import { readDevinModelTrace } from "@mako/host/harnesses/devin/model-trace"
import { configureOpenCodeCalls, openCodeRequestsFile, openCodeRequestsFolder } from "@mako/host/harnesses/opencode/call-plugin"
import { readOpenCodeModelTrace } from "@mako/host/harnesses/opencode/model-trace"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { finishTrace, pickTurn } from "@mako/host/harnesses/model-trace"
import type { ModelTraceCapability } from "@mako/host/harnesses/live-driver"
import { callerRefusal, LOCAL_ONLY } from "@mako/host/transport/callers"

const root = mkdtempSync(join(tmpdir(), "mako-model-trace-"))
const lines = (records: readonly object[]) => `${records.map((record) => JSON.stringify(record)).join("\n")}\n`
const NOTE = "<mako-local-control>\nThis Thread's own values: ports 3000-3009.\n</mako-local-control>"
const FAKE_SECRET = "sk-fake-0123456789abcdefFAKE"
/** A request as OpenCode's session hooks pass it to a plugin. */
interface OpenCodeRequest {
  sessionID: string
  agent: string
  model: { providerID: string; id: string }
  system: Array<{ text: string }>
  tools: Record<string, { description: string; input: Record<string, never> }>
  options: { maxTokens: number }
  messages: Array<{ role: string; content: string | Array<{ type: string; text?: string; output?: string }> }>
}
const routes = primerBlocks({ role: "thread", noRecipe: false, computer: true })[0]!.text

try {
  // ── Claude Code: requests, a steer, a compaction, a cut tool output, a response
  const claudePath = join(root, "claude.jsonl")
  writeFileSync(claudePath, lines([
    { type: "api-request-shape", "shapeHash": "shape-1", "shape": { system: [{ type: "text", text: "You are Claude Code." }, { type: "text", text: `Harness words.\n\n${routes}\n\n${POLICY}` }], tools: [{ name: "Bash" }, { name: "Read" }] } },
    { type: "user", uuid: "attempt-1", promptId: "p-1", timestamp: "2026-12-11T10:00:00.000Z", turnPosition: { turnIndex: 1, promptIndex: 0 }, message: { role: "user", content: [{ type: "text", text: `${NOTE}\n\nFix the failing test with ${FAKE_SECRET}` }] } },
    { type: "api-request", id: "req-1", "shapeHash": "shape-1", keep: 3, tail: ["a", "b"], params: { model: "claude-opus-5-5", max_tokens: 64000, thinking: { type: "adaptive" }, output_config: { effort: "high" }, context_management: { edits: [{ type: "clear_tool_uses_20250919", keep: "all" }] } } },
    { type: "assistant", uuid: "a-1", requestRef: "req-1", requestId: "req_api_1", timestamp: "2026-12-11T10:00:05.000Z", message: { id: "msg_1", model: "claude-opus-5-5", stop_reason: "tool_use", usage: { input_tokens: 1200, output_tokens: 40, cache_read_input_tokens: 1000, cache_creation_input_tokens: 50, service_tier: "standard" }, content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] } },
    { type: "user", uuid: "r-1", timestamp: "2026-12-11T10:00:06.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "<persisted-output>\nOutput too large (44.6KB). Full output saved to: /tmp/x\n</persisted-output>" }] } },
    { type: "queue-operation", operation: "enqueue", content: "And then the docs.", timestamp: "2026-12-11T10:00:07.000Z" },
    { type: "user", uuid: "steer-1", timestamp: "2026-12-11T10:00:08.000Z", turnPosition: { turnIndex: 1, promptIndex: 1 }, message: { role: "user", content: "Use the smaller fixture." } },
    { type: "system", subtype: "compact_boundary", timestamp: "2026-12-11T10:00:09.000Z", compactMetadata: { trigger: "auto", preTokens: 168000, postTokens: 21000, preservedMessages: { uuids: ["u1", "u2", "u3"] } } },
    { type: "user", isCompactSummary: true, uuid: "s-1", message: { role: "user", content: "Summary: the fixture was stale." } },
    { type: "assistant", uuid: "a-2", timestamp: "2026-12-11T10:00:10.000Z", message: { id: "msg_2", model: "claude-opus-5-5", stop_reason: "end_turn", usage: { input_tokens: 900, output_tokens: 120 }, content: [{ type: "text", text: "Done." }] } },
    { type: "user", uuid: "attempt-2", timestamp: "2026-12-11T10:05:00.000Z", turnPosition: { turnIndex: 2, promptIndex: 0 }, message: { role: "user", content: "Now the docs." } },
    { type: "assistant", uuid: "a-3", timestamp: "2026-12-11T10:05:04.000Z", message: { id: "msg_3", model: "claude-opus-5-5", stop_reason: "max_tokens", content: [] } },
  ]))
  const claude = await readClaudeModelTrace(claudePath)
  assert.equal(claude.turns.length, 2, "a steer stays in its turn; the next prompt opens the next")
  const [first, second] = claude.turns
  assert.deepEqual(first!.ids, ["attempt-1", "p-1"], "Claude's prompt is found by the attempt id Mako gave it")
  assert.deepEqual(first!.trace.delivered.map((each) => each.kind), ["prompt", "queued", "steer"])
  assert.equal(first!.trace.delivered[0]!.note, NOTE, "Mako's note is split off the person's words as delivered")
  assert.equal(first!.trace.delivered[0]!.words, `Fix the failing test with ${FAKE_SECRET}`)
  assert.deepEqual(first!.trace.layers.map((layer) => [layer.by, layer.label]), [
    ["harness", "System block 1"], ["harness", "System block 2"], ["mako", "Mako's routes block"], ["mako", "Mako's policy block"], ["tools", "2 tools"],
  ], "Mako's blocks are named inside the system prompt Claude Code sent")
  assert.deepEqual(first!.trace.compactions, [{ at: Date.parse("2026-12-11T10:00:09.000Z"), trigger: "auto", tokensBefore: 168000, tokensAfter: 21000, tailKept: 3, summary: "Summary: the fixture was stale." }])
  assert.deepEqual(first!.trace.truncations.map((each) => each.what), ["Older tool results", "A tool's output"])
  const response = first!.trace.responses[0]!
  assert.equal(response.model, "claude-opus-5-5")
  assert.equal(response.stop, "tool_use")
  assert.deepEqual(response.usage, { input: 1200, output: 40, cacheRead: 1000, cacheWrite: 50 })
  assert.deepEqual(Object.fromEntries(response.details), { "request id": "req_api_1", "service tier": "standard", "messages in the request": "5", "model asked for": "claude-opus-5-5", "max output tokens": "64000", thinking: "adaptive", "request effort": "high" })
  assert.equal(first!.trace.responses[1]!.stop, "end_turn")
  assert.deepEqual(second!.trace.truncations.map((each) => each.what), ["The response"], "a response cut at its token limit is said")
  assert.equal(claude.unknowable, undefined, "a build that records its requests leaves nothing more unknown")

  const older = join(root, "claude-old.jsonl")
  writeFileSync(older, lines([{ type: "user", uuid: "x", timestamp: "2026-12-11T10:00:00.000Z", message: { role: "user", content: "Hi" } }]))
  assert.match((await readClaudeModelTrace(older)).unknowable?.[0] ?? "", /didn't record its requests/, "an older build's record says what it lacks")

  // ── OpenCode: Mako's plugin records each request its session hooks pass, and the reader turns them into turns
  const openCodeSession = `ses_trace_test_${process.pid}`
  const openCodeFile = openCodeRequestsFile(openCodeSession)
  try {
    const env: NodeJS.ProcessEnv = {}
    await configureOpenCodeCalls(env, "conv", undefined, openCodeRequestsFolder())
    const Plugin = z.object({ package: z.string(), options: z.object({ requests: z.string() }).strict() })
    const plugin = z.object({ plugins: z.tuple([Plugin]) }).parse(JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? "{}")).plugins[0]
    const loaded = z.object({ default: z.object({ setup: z.instanceof(Function) }) }).parse(await import(pathToFileURL(join(plugin.package, "server.js")).href)).default
    const hooks = new Map<string, (request: OpenCodeRequest) => void>()
    const toolHooks: string[] = []
    await loaded.setup({ options: plugin.options, session: { hook: async (name: string, run: (request: OpenCodeRequest) => void) => { hooks.set(name, run) } }, tool: { hook: async (name: string) => { toolHooks.push(name) } } })
    assert.deepEqual([...hooks.keys()], ["context", "compaction"], "the plugin listens to the requests a turn and a compaction send")
    assert.deepEqual(toolHooks, [], "without a gate it records and gates nothing")
    const system = [{ text: `You are OpenCode.\n\n${routes}` }]
    const tools = { bash: { description: "Run a shell command.\nMore words.", input: {} }, read: { description: "Read a file.", input: {} } }
    const ask = { sessionID: openCodeSession, agent: "build", model: { providerID: "anthropic", id: "claude-opus-5-5" }, system, tools, options: { maxTokens: 32000 } }
    hooks.get("context")!({ ...ask, messages: [{ role: "user", content: [{ type: "text", text: "Fix the build." }] }] })
    hooks.get("context")!({ ...ask, messages: [{ role: "user", content: [{ type: "text", text: "Fix the build." }] }, { role: "assistant", content: [{ type: "tool-call" }] }, { role: "tool", content: [{ type: "tool-result", output: "[... 1200 lines cut (52 KB); full output saved to /tmp/out.txt]" }] }] })
    hooks.get("compaction")!({ ...ask, messages: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" }] })
    hooks.get("context")!({ ...ask, messages: [{ role: "assistant", content: "Done." }, { role: "user", content: [{ type: "text", text: "Now the docs." }] }] })
    const repeated = { role: "user", content: "Now the docs." }
    const followUp = { ...ask, messages: [repeated, { role: "assistant", content: "Done." }, repeated] }
    hooks.get("context")!(followUp)
    hooks.get("context")!(followUp)
    const written = () => (existsSync(openCodeFile) ? readFileSync(openCodeFile, "utf8").split("\n").length : 0)
    for (let tries = 0; written() < 7 && tries < 100; tries++) await delay(20)
    assert.equal(statSync(openCodeFile).mode & 0o777, 0o600, "only the person can read the record")
    const recorded = readFileSync(openCodeFile, "utf8")
    assert.equal(recorded.match(/You are OpenCode/g)?.length, 1, "the system blocks are written only when they change")
    const openCode = await readOpenCodeModelTrace(`/Users/someone/.local/share/opencode/opencode.db#${openCodeSession}`)
    assert.equal(openCode.turns.length, 3, "repeated prompts after another answer open separate turns")
    assert.equal(openCode.turns[2]?.trace.responses.length, 2, "two requests with identical history belong to one turn")
    const [build, docs] = openCode.turns
    assert.deepEqual(build!.trace.layers.map((layer) => [layer.by, layer.label]), [["harness", "System block 1"], ["mako", "Mako's routes block"], ["tools", "2 tools"]])
    assert.equal(build!.trace.layers.at(-1)!.text, "bash: Run a shell command. More words.\nread: Read a file.")
    assert.deepEqual(build!.trace.delivered.map((each) => [each.kind, each.words]), [["prompt", "Fix the build."]])
    assert.equal(build!.trace.responses.length, 2)
    assert.ok(build!.trace.responses.every((each) => each.requestOnly), "prepared requests do not count as responses")
    assert.deepEqual(Object.fromEntries(build!.trace.responses[1]!.details), { agent: "build", "max output tokens": "32000", "messages in the request": "3" })
    assert.equal(build!.trace.responses[0]!.model, "anthropic/claude-opus-5-5")
    assert.deepEqual(build!.trace.truncations.map((each) => each.what), ["A tool's output"])
    assert.equal(build!.trace.compactions.length, 1, "a compaction between turns is told in the turn it came in")
    assert.match(build!.trace.compactions[0]!.summaryUnknown ?? "", /summarize 3 messages/)
    assert.deepEqual(docs!.trace.delivered.map((each) => each.words), ["Now the docs."])
    assert.equal(openCode.unknowable, undefined)
    const unrecorded = await readOpenCodeModelTrace("/Users/someone/.local/share/opencode/opencode.db#ses_never_recorded")
    assert.deepEqual([unrecorded.turns.length, /no record/.test(unrecorded.unknowable?.[0] ?? "")], [0, true], "a session Mako never recorded says so")
  } finally {
    rmSync(openCodeFile, { force: true })
  }
  assert.ok(!existsSync(openCodeFile))

  // ── Devin: its store's main chain, an earlier chain it compacted, a cut skills list, the answers' metrics
  const devinPath = join(root, "sessions.db")
  {
    const db = new DatabaseSync(devinPath)
    db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, main_chain_id INTEGER); CREATE TABLE message_nodes (row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, node_id INTEGER NOT NULL, parent_node_id INTEGER, chat_message TEXT NOT NULL, created_at INTEGER NOT NULL, metadata TEXT)")
    const at = (second: number) => `2026-12-11T12:00:${String(second).padStart(2, "0")}.000000Z`
    const nodes: Array<[number, number | null, object, object?]> = [
      [1, null, { role: "system", content: "<system_info>You are Devin.</system_info>" }],
      [2, 1, { role: "system", content: "<available_skills>review</available_skills>\n[additional skills truncated; use your skill tools to list them]" }],
      [3, 2, { message_id: "u-1", role: "user", content: "Audit the parser.", metadata: { created_at: at(1), is_user_input: true } }],
      [4, 3, { role: "assistant", content: "", tool_calls: [{ id: "t" }], metadata: { created_at: at(2), request_id: "req-1", generation_model: "swe-1.5", finish_reason: "tool_calls", metrics: { input_tokens: 900, output_tokens: 30 } } }],
      [5, 4, { role: "tool", content: "ok" }],
      [6, 5, { message_id: "u-2", role: "user", content: "Skip the tests.", metadata: { created_at: at(3), is_user_input: true } }],
      [7, 6, { role: "user", content: "Now summarize the conversation above.", metadata: { created_at: at(4) } }],
      [8, 7, { role: "assistant", content: "Found two bugs.", metadata: { created_at: at(5), request_id: "req-2", generation_model: "swe-1.5", finish_reason: "stop" } }],
      [9, null, { role: "system", content: "<system_info>You are Devin.</system_info>" }],
      [10, 9, { role: "system", content: "You are continuing work from a previous conversation thread. Below is a summary: two bugs.", metadata: { created_at: at(6), extensions: { "devin-rs/summary": { source: "file_compactor" } } } }, { summarized_from: 8 }],
      [11, 10, { message_id: "u-3", role: "user", content: "Fix them.", metadata: { created_at: at(7), is_user_input: true } }],
      [12, 11, { role: "assistant", content: "Fixed.", metadata: { created_at: at(8), generation_model: "swe-1.5", finish_reason: "stop" } }],
    ]
    const insert = db.prepare("INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at, metadata) VALUES (?, ?, ?, ?, ?, ?)")
    for (const [node, parent, message, metadata] of nodes) insert.run("dv-1", node, parent, JSON.stringify(message), 1_796_990_400, metadata ? JSON.stringify(metadata) : null)
    db.prepare("INSERT INTO sessions VALUES (?, ?)").run("dv-1", 12)
    db.close()
  }
  const devin = await readDevinModelTrace(new NativeStores(false), `${devinPath}#dv-1`)
  assert.deepEqual(devin.turns.map((turn) => turn.ids), [["u-1"], ["u-3"]], "a person's message mid-turn is a steer, and the chain before a compaction is read first")
  const [audit, fix] = devin.turns
  assert.deepEqual(audit!.trace.delivered.map((each) => [each.kind, each.words]), [["prompt", "Audit the parser."], ["steer", "Skip the tests."]], "a message Devin wrote itself isn't the person's")
  assert.deepEqual(audit!.trace.layers.map((layer) => [layer.by, layer.label]), [["harness", "System info"], ["harness", "Skills"]])
  assert.deepEqual(audit!.trace.truncations.map((each) => each.what), ["Skills"])
  assert.deepEqual(audit!.trace.responses.map((each) => [each.model, each.id, each.stop]), [["swe-1.5", "req-1", "tool_calls"], ["swe-1.5", "req-2", "stop"]])
  assert.equal(audit!.trace.responses[0]!.usage?.output, 30)
  assert.deepEqual(fix!.trace.compactions, [{ at: Date.parse("2026-12-11T12:00:06.000Z"), trigger: "file_compactor", summary: "You are continuing work from a previous conversation thread. Below is a summary: two bugs.", tailKept: 0 }], "Devin's compaction summary is read from its store")
  assert.deepEqual(fix!.trace.layers.map((layer) => layer.label), ["System info"], "a new chain starts its system messages again")

  // ── Picking the turn: by id, else by time and words
  assert.equal(pickTurn(claude.turns, { ids: [], at: second.at, words: "A missing turn." }), undefined)
  assert.equal(pickTurn(claude.turns, { ids: [], at: second.at }), undefined, "time alone is insufficient")
  assert.equal(pickTurn(claude.turns, { ids: [], at: second.at, words: "Now" }), undefined, "a short prefix is a different prompt")
  assert.equal(pickTurn([second, second], { ids: [], words: second.words }), undefined, "no guess on identical prompts without times")
  const longPrompt = { ...second, words: "abc ".repeat(120) }
  assert.equal(pickTurn([longPrompt], { ids: [], words: longPrompt.words.slice(0, 400) }), longPrompt)
  assert.equal(pickTurn(claude.turns, { ids: ["attempt-2"] }), second)
  assert.equal(pickTurn(claude.turns, { ids: ["acp-user-3"], at: Date.parse("2026-12-11T10:04:58.000Z"), words: "Now the docs." }), second, "a live prompt with no native id is found by its time and words")
  assert.equal(pickTurn(claude.turns, { ids: [], at: Date.parse("2026-12-12T10:00:00.000Z") }), undefined, "a prompt far from every turn finds none")

  // ── Codex: base instructions, Mako's entries, tools, AGENTS.md, a server compaction, a cut output
  const codexPath = join(root, "rollout.jsonl")
  writeFileSync(codexPath, lines([
    { type: "session_meta", timestamp: "2026-12-11T11:00:00.000Z", payload: { id: "thread-1", base_instructions: { text: "You are Codex." } } },
    { type: "event_msg", timestamp: "2026-12-11T11:00:01.000Z", payload: { type: "task_started", turn_id: "turn-1", model_context_window: 258400 } },
    { type: "response_item", payload: { type: "additional_tools", role: "developer", tools: [{ name: "mcp__mako", tools: [{ name: "wait" }, { name: "agents_start" }] }] } },
    { type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "<permissions instructions>sandbox</permissions instructions>" }, { type: "input_text", text: "<mako_01>Prefer Mako's tool for this Thread.</mako_01>" }] } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions for /Users/someone/app\n\nRun the tests." }] } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>cwd</environment_context>" }] } },
    { type: "turn_context", payload: { turn_id: "turn-1", model: "gpt-6", effort: "high" } },
    { type: "response_item", timestamp: "2026-12-11T11:00:02.000Z", payload: { type: "message", role: "user", id: "item-1", content: [{ type: "input_text", text: `${NOTE}\n\nWhy is the build red?` }] } },
    { type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: "head …4821 tokens truncated… tail" } },
    { type: "token_usage_record", timestamp: "2026-12-11T11:00:05.000Z", payload: { response_id: "resp_1", usage: { input_tokens: 9000, cached_input_tokens: 8000, output_tokens: 200, reasoning_output_tokens: 64 } } },
    { type: "response_item", timestamp: "2026-12-11T11:00:06.000Z", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Only the unit tests." }] } },
    { type: "compacted", timestamp: "2026-12-11T11:00:07.000Z", payload: { message: "", replacement_history: [{ type: "message", role: "developer", content: [{ type: "input_text", text: "<mako_01>Prefer Mako's tool for this Thread.</mako_01>" }] }, { type: "message", role: "user", content: [{ type: "input_text", text: "Why is the build red?" }] }, { type: "message", role: "user", content: [{ type: "input_text", text: "Only the unit tests." }] }, { type: "compaction", encrypted_content: "opaque" }], latest_token_usage_record: { usage: { input_tokens: 240000 } } } },
    { type: "event_msg", payload: { type: "task_complete", turn_id: "turn-1", duration_ms: 6000, time_to_first_token_ms: 900 } },
  ]))
  const codex = await readCodexModelTrace(codexPath)
  assert.equal(codex.turns.length, 1)
  const turn = codex.turns[0]!
  assert.deepEqual(turn.ids, ["turn-1", "item-1"])
  assert.equal(turn.words, "Why is the build red?")
  assert.deepEqual(turn.trace.delivered.map((each) => [each.kind, each.note !== undefined]), [["prompt", true], ["steer", false]])
  assert.deepEqual(turn.trace.layers.map((layer) => [layer.by, layer.label]), [["harness", "Base instructions"], ["mako", "Mako's entry mako_01"]], "after a compaction the context is what replaced the history")
  assert.deepEqual(turn.trace.compactions, [{ at: Date.parse("2026-12-11T11:00:07.000Z"), tokensBefore: 240000, tailKept: 2, summaryUnknown: "Codex compacted on OpenAI's side: the summary came back encrypted." }])
  assert.deepEqual(turn.trace.truncations, [{ what: "A tool's output", detail: "Codex cut 4821 tokens out of its middle before the model read it." }])
  assert.deepEqual(turn.trace.responses[0]!.usage, { input: 9000, output: 200, cacheRead: 8000, reasoning: 64 })
  assert.equal(turn.trace.responses[0]!.model, "gpt-6")
  assert.equal(turn.trace.responses[0]!.stop, "turn complete")
  const compactedBefore = join(root, "rollout-plain.jsonl")
  writeFileSync(compactedBefore, lines([
    { type: "session_meta", payload: { base_instructions: { text: "You are Codex." } } },
    { type: "event_msg", timestamp: "2026-12-11T11:00:01.000Z", payload: { type: "task_started", turn_id: "turn-1" } },
    { type: "response_item", payload: { type: "additional_tools", role: "developer", tools: [{ name: "mcp__mako", tools: [{ name: "wait" }] }] } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions for /Users/someone/app\n\nRun the tests." }] } },
    { type: "response_item", timestamp: "2026-12-11T11:00:02.000Z", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Go." }] } },
  ]))
  assert.deepEqual((await readCodexModelTrace(compactedBefore)).turns[0]!.trace.layers.map((layer) => [layer.by, layer.label]), [["harness", "Base instructions"], ["tools", "1 tools"], ["person", "The project's AGENTS.md"]])

  // ── The door: held values hidden, credentials scrubbed, then cut to fit
  const key = await printKey(join(root, "held"))
  const redaction = new HeldRedaction(printsOf("FAKE_API_TOKEN", FAKE_SECRET, key), key)
  const recorded: ModelTraceCapability = { kind: "recorded", via: "fixture", unknowable: ["Fixture unknown."], read: readClaudeModelTrace }
  const answer = await readModelTrace({ live: "conversation-1" }, { ids: ["attempt-1"] }, {
    live: () => ({ harness: "claude", nativePath: claudePath }),
    saved: () => undefined,
    capability: () => recorded,
    hide: (value) => redactHeld(value, redaction),
  })
  assert.equal(answer.kind, "trace")
  const shown = JSON.stringify(answer)
  assert.ok(!shown.includes(FAKE_SECRET), "a held value never leaves the host in a trace")
  assert.ok(shown.includes("[FAKE_API_TOKEN hidden]"), "it's hidden behind its name")
  assert.deepEqual(answer.kind === "trace" && answer.trace.unknowable, ["Fixture unknown."])

  const bearer: ModelTrace = { harness: "claude", source: "fixture", layers: [{ by: "harness", label: "System", slot: "system", text: "Authorization: Bearer abcdefghijklmnop" }], delivered: [], compactions: [], truncations: [], responses: [], unknowable: [] }
  assert.doesNotMatch(finishTrace(bearer, (value) => value).layers[0]!.text, /abcdefghijklmnop/, "a bearer credential is scrubbed even when no variable holds it")

  const long: ModelTrace = { ...bearer, layers: [{ by: "harness", label: "System", slot: "system", text: "x".repeat(500) }], delivered: [{ kind: "prompt", words: "y".repeat(300) }] }
  const cut = finishTrace(long, (value) => value, { text: 200, total: 350 })
  assert.match(cut.delivered[0]!.words, /^y{200}\n\[trimmed: 100 more characters\]$/, "each text is cut with a marker saying how much")
  assert.match(cut.layers[0]!.text, /^x{150}\n\[trimmed: 350 more characters\]$/, "the whole is cut at its total, the person's words first")
  assert.deepEqual(cut.trimmed, { characters: 450 })
  assert.equal(finishTrace(bearer, (value) => value).trimmed, undefined, "a trace that fits carries no marker")
  assert.ok(MODEL_TRACE_LIMITS.total >= MODEL_TRACE_LIMITS.text)

  const metadata = finishTrace({ ...bearer, layers: [], responses: [{ model: bearer.layers[0]!.text, details: [["agent", "z".repeat(500)]] }] }, (value) => value, { text: 100, total: 200 })
  assert.doesNotMatch(JSON.stringify(metadata), /abcdefghijklmnop/)
  assert.match(metadata.responses[0]!.details[0]![1], /trimmed: 400 more characters/)
  const unreadable = await readModelTrace({ live: "c" }, { ids: ["attempt-1"] }, {
    live: () => ({ harness: "claude", nativePath: claudePath }),
    saved: () => undefined,
    capability: () => ({ ...recorded, read: async () => { throw new Error("private reader details") } }),
    hide: (value) => value,
  })
  assert.equal(unreadable.kind, "unavailable")
  assert.doesNotMatch(JSON.stringify(unreadable), /private reader details/)

  const absent = await readModelTrace({ path: "/Users/someone/session" }, { ids: [] }, {
    live: () => undefined,
    saved: () => ({ harness: "grok" }),
    capability: () => ({ kind: "unavailable", reason: "ACP never shows the request.", unknowable: ["The system prompt."] }),
    hide: (value) => value,
  })
  assert.deepEqual(absent, { kind: "unavailable", reason: "ACP never shows the request.", unknowable: ["The system prompt."] }, "a harness that can't show it says why and what")
  const missing = await readModelTrace({ live: "c" }, { ids: ["nope"] }, { live: () => ({ harness: "claude", nativePath: claudePath }), saved: () => undefined, capability: () => recorded, hide: (value) => value })
  assert.equal(missing.kind === "unavailable" && missing.reason, "This turn isn't in the harness's record yet, or the record no longer holds it.")

  // ── Only this computer's desk may ask
  assert.ok(LOCAL_ONLY.has("mako:model-trace"))
  assert.equal(callerRefusal("mako:model-trace", { kind: "desk" }, "local"), undefined)
  for (const caller of [{ kind: "device", client: "web", device: "phone" }, { kind: "machine" }, { kind: "account" }, { kind: "session", session: "s", verified: true }, { kind: "apex", device: "d" }] as const)
    assert.match(callerRefusal("mako:model-trace", caller, "gateway:web:phone") ?? "", /stays on the computer that runs the session/, caller.kind)

  // ── Every installed harness declares it: Claude Code, Codex, OpenCode and Devin read it, the rest say what's unknowable
  const host = createHarnessHost(detachedHarnessContext(new NativeStores(false)))
  const cells = new Map(host.harnesses.list().map((harness) => [harness.provider, harness.contract.modelTrace]))
  assert.equal(cells.get("claude")?.state, "implemented")
  for (const harness of ["codex", "opencode", "devin"]) assert.equal(cells.get(harness)?.state, "implemented", harness)
  for (const harness of ["cursor", "grok", "antigravity"]) {
    const cell = cells.get(harness)
    assert.equal(cell?.state, "absent", harness)
    assert.match(cell && "reason" in cell ? cell.reason : "", /Not shown: /, `${harness} says what it can't show`)
  }
  console.log("model trace: Claude, Codex, OpenCode and Devin readers, OpenCode's recording plugin, turn picking, redaction, size cap, desk-only door and contract cells pass")
} finally {
  rmSync(root, { recursive: true, force: true })
}
