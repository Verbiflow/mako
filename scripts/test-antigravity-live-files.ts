// What Mako reads of agy's own files while its turn runs (`AgyLiveFiles`): the retries agy logs and nowhere else, and
// a backgrounded command's output so far, on files laid out and worded as agy 1.5.22 wrote them in a scratch home.
import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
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
assert.equal(agyRetry("I1202 02:44:30.101270      41 server.go:1255] Created conversation " + SESSION), undefined)
console.log("PASS: a retry line of agy's log reads as its attempt, Gemini's status and words, and agy's wait")

const home = testScratch("mako-agy-live-files-")
const data = join(home, ".gemini", "antigravity-acp")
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
