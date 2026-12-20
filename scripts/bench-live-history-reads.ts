// What live history reads cost while conversations stream. A window or peer reads a new revision of one of many held
// conversations, then reads details from that view, the way `mako:live-read` is called on a busy host. Each
// weighing of every view (`ContentWeights.share`) walks every block of every held conversation, so this reports how
// many such walks ran inside reads and captures, and the time each read took.
import { performance } from "node:perf_hooks"
import { setImmediate as tick } from "node:timers/promises"
import { mock } from "node:test"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { ContentWeights } from "@mako/host/contracts/residency"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { readHistoryParts } from "@mako/host/contracts/live-history"
import { auditId, auditSnapshot } from "./performance-audit-fixtures.ts"

const CONVERSATIONS = Number(process.env.BENCH_CONVERSATIONS ?? 24)
const TURNS = Number(process.env.BENCH_TURNS ?? 1500)
const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 400)
const DETAILS = 3

const held = new Map<string, LiveSnapshot>()
for (let index = 0; index < CONVERSATIONS; index++) {
  const snapshot = { ...auditSnapshot(TURNS, "fixture", 512, 1024), epoch: "bench" }
  snapshot.session = { ...snapshot.session, id: auditId(20_000 + index) }
  held.set(snapshot.session.id, snapshot)
}
const reader = new LiveHistoryReader(undefined, undefined, undefined, (id) => held.get(id))

let walked = 0
let inRead = false
let walkedInRead = 0
let weighingMs = 0
let weighingInReadMs = 0
function timed<Args extends unknown[], Result>(method: (this: ContentWeights, ...args: Args) => Result) {
  return function (this: ContentWeights, ...args: Args): Result {
    const at = performance.now()
    try {
      return method.apply(this, args)
    } finally {
      const spent = performance.now() - at
      weighingMs += spent
      if (inRead) weighingInReadMs += spent
    }
  }
}
// Times each weighing, and counts the blocks each weighing of every view (`share`) walks.
const share = timed(ContentWeights.prototype.share)
mock.method(ContentWeights.prototype, "share", function (this: ContentWeights, ...args: Parameters<ContentWeights["share"]>) {
  walked += args[0].blocks.length
  if (inRead) walkedInRead += args[0].blocks.length
  share.apply(this, args)
})
mock.method(ContentWeights.prototype, "of", timed(ContentWeights.prototype.of))
mock.method(ContentWeights.prototype, "beyond", timed(ContentWeights.prototype.beyond))

// A streamed revision: the last block replaced, as a delta does, and sometimes one appended.
function advance(snapshot: LiveSnapshot, round: number): LiveSnapshot {
  const blocks = snapshot.blocks.slice()
  const last = blocks.at(-1)!
  blocks[blocks.length - 1] = last.type === "text" ? { ...last, text: `${last.text} more ${round}` } : { ...last }
  if (round % 4 === 0) blocks.push({ type: "text", id: `streamed-${round}`, text: `Streamed ${round}` })
  return { ...snapshot, revision: snapshot.revision + 1, blocks }
}

const reads: number[] = []
const ids = [...held.keys()]
const started = performance.now()
for (let round = 0; round < ROUNDS; round++) {
  const id = ids[round % ids.length]!
  const next = advance(held.get(id)!, round)
  held.set(id, next)
  let at = performance.now()
  inRead = true
  const page = await readHistoryParts<LiveSnapshot>({ kind: "snapshot", epoch: "bench" }, (part) => reader.read(id, part, async () => next))
  inRead = false
  reads.push(performance.now() - at)
  const token = page.history?.token
  for (let detail = 0; detail < DETAILS && token; detail++) {
    at = performance.now()
    inRead = true
    await reader.read(id, { kind: "detail", token, at: { kind: "live", index: detail } }, async () => next)
    inRead = false
    reads.push(performance.now() - at)
  }
  // The loop turns between reads, as it does between IPC calls: work deferred to its own turn runs here.
  await tick()
}
const total = performance.now() - started
reads.sort((left, right) => left - right)
const quantile = (q: number) => reads[Math.min(reads.length - 1, Math.floor(q * reads.length))]!.toFixed(2)
console.log(JSON.stringify({
  conversations: CONVERSATIONS, blocksEach: TURNS * 3, rounds: ROUNDS, reads: reads.length,
  totalMs: Math.round(total), readP50Ms: quantile(0.5), readP90Ms: quantile(0.9), readMaxMs: quantile(1),
  weighingMs: Math.round(weighingMs), weighingInsideReadsMs: Math.round(weighingInReadMs),
  blocksWalkedForShare: walked, blocksWalkedInsideReads: walkedInRead,
}))
