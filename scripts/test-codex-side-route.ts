// Codex side questions' routing, which every line Codex sends passes through:
// with no side thread open it reads nothing of the line; with one open, that
// thread's notifications reach its answer, its requests are refused, and the
// main thread's lines go on to the decoder; once closed, nothing is routed.
import assert from "node:assert/strict"
import type { JsonObject } from "@mako/host/contracts/json"
import type { RpcResults } from "@mako/host/harnesses/codex-app-types"
import { CodexSideQuestions } from "@mako/host/harnesses/codex/side-questions"

type SideRequest = ConstructorParameters<typeof CodexSideQuestions>[0]

const SIDE = "side-thread"
const MAIN = "main-thread"
const turn = { id: "side-turn", items: [], status: "inProgress", error: null }
const replies: Partial<RpcResults> = {
  "config/read": {},
  "thread/fork": { thread: { id: SIDE } },
  "thread/inject_items": {},
  "turn/start": { turn },
  "turn/interrupt": {},
  "thread/unsubscribe": { status: "unsubscribed" },
}
const asked: string[] = []
const request: SideRequest = async (method) => {
  asked.push(method)
  const reply = replies[method]
  if (reply === undefined) throw new Error(`No reply for ${method}`)
  return reply
}
const refused: Array<string | number> = []
const sides = new CodexSideQuestions(request, (id) => { refused.push(id) })

// A line's params that throw when read: with no side thread open, route must not look.
const unread: JsonObject = new Proxy({}, { get: () => { throw new Error("route read a line's params with no side thread open") } })
assert.equal(sides.route("item/agentMessage/delta", unread), false)
assert.equal(sides.route("item/commandExecution/requestApproval", unread, 7), false)
assert.deepEqual(refused, [])

const streamed: string[] = []
const answer = sides.ask({ threadId: MAIN, cwd: "/Users/someone/project" }, {
  side: "s1", question: "What is this?", earlier: [], stream: (text) => { streamed.push(text) }, signal: new AbortController().signal,
})
while (!asked.includes("turn/start")) await new Promise<void>((resolve) => setImmediate(resolve))
await new Promise<void>((resolve) => setImmediate(resolve))

// The main thread's lines, and lines with no thread, go on to the decoder.
assert.equal(sides.route("item/agentMessage/delta", { threadId: MAIN, itemId: "m", delta: "main" }), false)
assert.equal(sides.route("item/agentMessage/delta", { itemId: "m", delta: "none" }), false)
assert.equal(sides.route("item/agentMessage/delta", { threadId: 5, itemId: "m", delta: "number" }), false)
// The side thread's notifications reach its answer; its requests are refused.
assert.equal(sides.route("item/agentMessage/delta", { threadId: SIDE, itemId: "a", delta: "It is " }), true)
assert.equal(sides.route("item/agentMessage/delta", { threadId: SIDE, itemId: "a", delta: "a test." }), true)
assert.equal(sides.route("item/commandExecution/requestApproval", { threadId: SIDE }, 9), true)
assert.deepEqual(refused, [9])
assert.equal(sides.route("turn/completed", { threadId: SIDE, turn: { ...turn, status: "completed" } }), true)
assert.equal(await answer, "It is a test.")
assert.deepEqual(streamed, ["It is ", "a test."])

await sides.close("s1")
assert.equal(asked.at(-1), "thread/unsubscribe")
assert.equal(sides.route("item/agentMessage/delta", unread), false)
assert.equal(sides.route("item/agentMessage/delta", { threadId: SIDE, itemId: "a", delta: "late" }), false)

console.log("codex side route: no side open reads nothing, side lines routed and refused, main lines pass, closed routes nothing")
