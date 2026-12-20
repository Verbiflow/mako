// What Mako reads of agy's own files while its turn runs (`AgyLiveFiles`): the retries agy logs and nowhere else, and
// a backgrounded command's output so far, on files laid out and worded as agy 1.5.22 wrote them in a scratch home.
import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { BinaryWriter } from "@bufbuild/protobuf"
import type { JsonObject } from "@mako/host/contracts/json"
import { join } from "node:path"
import type { SessionNotification } from "@agentclientprotocol/sdk"
import { AgyLiveFiles, agyRetry } from "@mako/host/harnesses/antigravity/live-files"
import { testScratch } from "./lib/test-scratch.mjs"

const SESSION = "5695184e-1732-4d44-9165-9c3a5eb71ee9"
const OTHER = "7aa1d1a4-33b5-4799-ae88-98f2a37a5cd0"
const quota = "I1202 02:31:40.809053     249 run.go:308] Run: attempt 2 failed (Error 429, Message: You exceeded your current quota., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:37s]]), retrying in 39.084440341s"
const overloaded = "I1202 02:42:41.968649     261 run.go:308] Run: attempt 2 failed (Error 503, Message: The model is overloaded. Please try again later., Status: UNAVAILABLE, Details: []), retrying in 7.596529107s"

assert.deepEqual(agyRetry(quota), { attempt: 2, reason: "You exceeded your current quota. (429 RESOURCE_EXHAUSTED)", delayMs: 39_084, status: 429 })
assert.deepEqual(agyRetry(overloaded), { attempt: 2, reason: "The model is overloaded. Please try again later. (503 UNAVAILABLE)", delayMs: 7_597, status: 503 })
// agy 1.5.32's words, from the scripted endpoint on 2026-12-20: the same line, logged from another source file.
const moved = "I1220 06:21:07.285249      62 machine_generate.go:598] Run: attempt 1 failed (Error 429, Message: You exceeded your current quota., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:6s]]), retrying in 6.470267213s"
assert.deepEqual(agyRetry(moved), { attempt: 1, reason: "You exceeded your current quota. (429 RESOURCE_EXHAUSTED)", delayMs: 6_470, status: 429 })
assert.equal(agyRetry("I1202 02:44:30.101270      41 server.go:1255] Created conversation " + SESSION), undefined)
console.log("PASS: a retry line of agy's log reads as its attempt, Gemini's status and words, and agy's wait")

const home = testScratch("mako-agy-live-files-")
// A Google sign-in's store, where agy keeps it by default from 1.5.19 (`agyDataDirectory`).
const data = join(home, ".gemini", "antigravity-cli")
const log = join(data, "log")
mkdirSync(log, { recursive: true })
let now = 1_800_000_000_000
const files = new AgyLiveFiles({ nativeId: SESSION, env: { HOME: home }, since: Date.now() - 1_000, clock: () => now })
// Two workers start together; only one runs this session.
writeFileSync(join(log, "acp-worker-20261202_024429-91285.log"), `I1202 02:44:29.979379     157 reconcile_summaries.go:94] [Summaries] reconcile\nI1202 02:44:30.101270      41 server.go:1255] Created conversation ${OTHER} (backend=BACKEND_TYPE_UNSPECIFIED)\n${quota}\n`)
const worker = join(log, "acp-worker-20261202_024430-91299.log")
writeFileSync(worker, `I1202 02:44:30.101270      41 server.go:1255] Created conversation ${SESSION} (backend=BACKEND_TYPE_UNSPECIFIED)\n${quota}\n`)
// A retry logged before the first read, once the line naming the session is there, still shows; another session's doesn't.
assert.deepEqual(await files.read(), { activity: { kind: "retrying", attempt: 3, reason: "You exceeded your current quota. (429 RESOURCE_EXHAUSTED)", retryAt: now + 39_084 }, outputs: [] })
now += 1_000
assert.deepEqual(await files.read(), { outputs: [] }, "a retry is said once, until agy logs something else")
appendFileSync(worker, "I1202 02:44:50.103475     258 server.go:1887] Sending user message to conversation " + SESSION + "\n")
assert.deepEqual(await files.read(), { activity: null, outputs: [] }, "the next line of its own ends the retry")
console.log("PASS: the session's own worker log is found among agy's, and a retry shows until agy moves on")

const tasks = join(data, "brain", SESSION, ".system_generated", "tasks")
const call = (status: "in_progress" | "completed", toolCallId = "call_1"): SessionNotification["update"] => status === "in_progress"
  ? { sessionUpdate: "tool_call", toolCallId, title: "for i in 1 2 3; do echo tick $i; done", kind: "execute", status, rawInput: { CommandLine: "for i in 1 2 3; do echo tick $i; done", WaitMsBeforeAsync: 3000 } }
  : { sessionUpdate: "tool_call_update", toolCallId, status }
files.observe({ sessionUpdate: "tool_call", toolCallId: "call_0", title: "File a.txt", kind: "read", status: "in_progress", rawInput: { Path: "a.txt" } })
files.observe(call("in_progress"))
assert.deepEqual(await files.read(), { outputs: [] }, "a command still within its wait has no file")
mkdirSync(tasks, { recursive: true })
writeFileSync(join(tasks, "task-2.log"), "tick 1\ntick 2\n")
assert.deepEqual(await files.read(), { outputs: [{ id: "call_1", output: "tick 1\ntick 2\n" }] }, "the file agy made as it backgrounded the command is that call's output")
appendFileSync(join(tasks, "task-2.log"), "tick 3\n")
assert.deepEqual(await files.read(), { outputs: [{ id: "call_1", output: "tick 1\ntick 2\ntick 3\n" }] }, "what it prints next is added")
assert.deepEqual(await files.read(), { outputs: [] }, "nothing new, nothing drawn")
files.observe(call("completed"))
appendFileSync(join(tasks, "task-2.log"), "late\n")
assert.deepEqual(await files.read(), { outputs: [] }, "an ended call's output is its own update's")
appendFileSync(join(tasks, "task-2.log"), "x".repeat(20_000))
files.observe(call("in_progress", "call_2"))
writeFileSync(join(tasks, "task-5.log"), "y".repeat(20_000))
const long = await files.read()
assert.deepEqual(long.outputs.map((output) => [output.id, output.output.length, output.output.at(-1)]), [["call_2", 8 * 1024, "y"]], "a long output keeps its last 8 KB, and a new call takes the new file, never an ended one's")
console.log("PASS: a backgrounded command's output so far is its call's, read as agy appends it")

/** An update as agy sends it, with the tool's own `name`, which ACP's types don't declare. */
function agy(fields: JsonObject): SessionNotification["update"] {
  // SAFETY: each is shaped as agy 1.5.22 sent it (scripted endpoint, 2026-12-02), with the fields `AgyLiveFiles` reads.
  return fields as SessionNotification["update"]
}
// A workflow goes on in the background as a command does: its log, as agy writes it, is its call's output so far.
const workflow = { Description: "One helper answers", Script: "log(\"start\")", WaitMsBeforeAsync: 2000 }
files.observe(agy({ sessionUpdate: "tool_call", toolCallId: "wf", name: "run_workflow", kind: "other", title: "Run run_workflow", status: "in_progress", rawInput: workflow }))
writeFileSync(join(tasks, "task-7.log"), "- start\n")
assert.deepEqual((await files.read()).outputs.filter((output) => output.id === "wf"), [{ id: "wf", output: "- start\n" }], "a workflow's log is its call's")
// Its result, a search's and a swarm call's end with no output over ACP: what the model read is the step's output file.
const conversations = join(data, "conversations")
mkdirSync(conversations, { recursive: true })
const store = new DatabaseSync(join(conversations, SESSION + ".db"))
store.exec("CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB)")
const ran = (idx: number, toolId: string) => store.prepare("INSERT INTO steps VALUES (?, 132, ?)").run(idx,
  new BinaryWriter().tag(5, 2).bytes(new BinaryWriter().tag(4, 2).bytes(new BinaryWriter().tag(1, 2).string(toolId).finish()).finish()).finish())
ran(7, "wf")
ran(8, "search")
const steps = join(data, "brain", SESSION, ".system_generated", "steps")
files.observe(agy({ sessionUpdate: "tool_call", toolCallId: "search", name: "search_web", kind: "search", title: "\"python f-strings\" on Web", status: "in_progress", rawInput: { query: "python f-strings" } }))
files.observe(agy({ sessionUpdate: "tool_call_update", toolCallId: "search", name: "search_web", kind: "search", status: "completed", rawInput: { query: "python f-strings" } }))
files.observe(agy({ sessionUpdate: "tool_call_update", toolCallId: "wf", name: "run_workflow", kind: "other", status: "completed", rawInput: workflow }))
const results = async () => (await files.read()).outputs.filter((output) => output.id === "wf" || output.id === "search")
assert.deepEqual(await results(), [], "not written yet")
mkdirSync(join(steps, "8"), { recursive: true })
writeFileSync(join(steps, "8", "output.txt"), "Created At: 2026-12-02T05:26:49-08:00\nCompleted At: 2026-12-02T05:26:49-08:00\nThe search for \"python f-strings\" returned the following summary:\nF-strings format values inline.\n")
mkdirSync(join(steps, "7"), { recursive: true })
writeFileSync(join(steps, "7", "output.txt"), "Workflow \"One helper answers\" completed.\nLogs:\n- start\n- [agent:self] Helper: done (46e67e31-8682-4fd8-9abd-2b465d6dcf7e): {\"answer\":\"42\"}\n")
assert.deepEqual(await results(), [
  { id: "search", output: "The search for \"python f-strings\" returned the following summary:\nF-strings format values inline." },
  { id: "wf", output: "Workflow \"One helper answers\" completed.\nLogs:\n- start\n- [agent:self] Helper: done (46e67e31-8682-4fd8-9abd-2b465d6dcf7e): {\"answer\":\"42\"}" },
], "each reads as what the model read, without the times agy puts before it")
assert.deepEqual(await results(), [], "and once")
store.close()
console.log("PASS: a workflow's log while it runs, and a workflow's, a search's and a swarm call's result once they end, fill their calls")

// A timer waiting on a background task (`TimerCondition`, the call a person's session sent) shows that task's output
// as it's written: the work going on while nothing else is said.
writeFileSync(join(tasks, "task-483.log"), "calibrating 1/40\n")
files.observe(agy({ sessionUpdate: "tool_call", toolCallId: "timer", name: "schedule", kind: "other", title: "Run schedule", status: "in_progress",
  rawInput: { DurationSeconds: 600, Prompt: "Check live GPU calibration task-483 progress or completion", TimerCondition: `${SESSION}/task-483` } }))
const timed = async () => (await files.read()).outputs.filter((output) => output.id === "timer")
assert.deepEqual(await timed(), [{ id: "timer", output: "calibrating 1/40\n" }], "the task's output so far is the timer's")
appendFileSync(join(tasks, "task-483.log"), "calibrating 2/40\n")
assert.deepEqual(await timed(), [{ id: "timer", output: "calibrating 1/40\ncalibrating 2/40\n" }])
console.log("PASS: a timer waiting on a background task shows that task's output while it waits")
