// What routing costs each line Codex sends, nearly all of them token deltas,
// on the host's thread: with no side thread open, and with one open while the
// main thread streams. Each loose parse of a line's params copied them, 0.3 s
// of a 10-Fin bench:host-load run; the budgets hold it to a read of one field.
//   npx tsx scripts/bench-codex-side-route.ts [--lines 400000]
import assert from "node:assert/strict"
import { performance } from "node:perf_hooks"
import { parseArgs } from "node:util"
import type { JsonObject } from "@mako/host/contracts/json"
import type { RpcResults } from "@mako/host/harnesses/codex-app-types"
import { CodexSideQuestions } from "@mako/host/harnesses/codex/side-questions"

const { values } = parseArgs({ options: { lines: { type: "string", default: "400000" } } })
const LINES = Number(values.lines)
/** Per line, in nanoseconds; the loose parse it replaced took about 175 with no side thread and 620 with one open. */
const BUDGET_NONE_NS = 50
const BUDGET_OPEN_NS = 100

type SideRequest = ConstructorParameters<typeof CodexSideQuestions>[0]
const replies: Partial<RpcResults> = {
  "config/read": {},
  "thread/fork": { thread: { id: "side-thread" } },
  "thread/inject_items": {},
  "turn/start": { turn: { id: "side-turn", items: [], status: "inProgress", error: null } },
  "turn/interrupt": {},
  "thread/unsubscribe": { status: "unsubscribed" },
}
let started = false
const request: SideRequest = async (method) => {
  if (method === "turn/start") started = true
  const reply = replies[method]
  if (reply === undefined) throw new Error(`No reply for ${method}`)
  return reply
}

// Deltas as Codex sends them, one token each.
const deltas: JsonObject[] = Array.from({ length: 1_000 }, (_, index) => ({
  threadId: "019b0000-0000-7000-8000-000000000001",
  turnId: "019b0000-0000-7000-8000-000000000002",
  itemId: `msg_${index % 7}`,
  delta: ` token${index}`,
}))

function perLine(sides: CodexSideQuestions): number {
  let routed = 0
  for (let index = 0; index < 50_000; index++) if (sides.route("item/agentMessage/delta", deltas[index % deltas.length]!)) routed++
  const start = performance.now()
  for (let index = 0; index < LINES; index++) if (sides.route("item/agentMessage/delta", deltas[index % deltas.length]!)) routed++
  const ns = (performance.now() - start) * 1e6 / LINES
  assert.equal(routed, 0, "a main thread's delta was routed to a side thread")
  return ns
}

const sides = new CodexSideQuestions(request, () => undefined)
const none = perLine(sides)
void sides.ask({ threadId: "main", cwd: "/Users/someone/project" }, {
  side: "s1", question: "Why?", earlier: [], stream: () => undefined, signal: new AbortController().signal,
})
while (!started) await new Promise<void>((resolve) => setImmediate(resolve))
const open = perLine(sides)

console.log(JSON.stringify({ lines: LINES, noSideNsPerLine: Number(none.toFixed(1)), sideOpenNsPerLine: Number(open.toFixed(1)), budgets: { none: BUDGET_NONE_NS, open: BUDGET_OPEN_NS } }))
assert.ok(none <= BUDGET_NONE_NS, `route with no side thread took ${none.toFixed(1)} ns a line, over ${BUDGET_NONE_NS}`)
assert.ok(open <= BUDGET_OPEN_NS, `route with a side thread open took ${open.toFixed(1)} ns a line, over ${BUDGET_OPEN_NS}`)
process.exit(0)
