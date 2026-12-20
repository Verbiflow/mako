/*
 * What the record of changes costs the host's own thread, read from a copy of a real journal
 * (`npx tsx scripts/bench-attribution-host-reads.ts --journal <copy of journal.sqlite> [--runs 5]`).
 *
 * Opens the copy read-only, as a host that follows the journal does, and times every read `openAttribution` still
 * makes on the host's thread, each with the busiest Thread and checkout the journal holds: the view a read builds
 * when the journal moved, a turn's settle and recount checks, `running`, `head`, `outside`, a rewind's writers and a
 * kept version. Then the reads the Changes panel and a move make on the journal's reader worker, timed from the host
 * as each answer arrives. Prints the median and worst of `--runs` for each. Never writes to the copy.
 */
import { parseArgs } from "node:util"
import { performance } from "node:perf_hooks"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { ContentRefSchema } from "@mako/protocol"
import { JournalStore } from "@mako/host/attribution/journal-store"
import { storedView } from "@mako/host/attribution/queries"
import { runningIn } from "@mako/host/attribution/turn-lines"
import { writersSince } from "@mako/host/attribution/writers-since"
import { JournalReader } from "@mako/host/attribution/journal-reader"

const { values } = parseArgs({ options: { journal: { type: "string" }, runs: { type: "string", default: "5" } } })
if (!values.journal) throw new Error("--journal <copy of journal.sqlite> is required")
const runs = Number(values.runs)

// The busiest Thread, root and a large kept version, chosen from the copy itself.
const probe = new DatabaseSync(values.journal, { readOnly: true })
const one = <T extends z.ZodType>(schema: T, sql: string, ...args: string[]): z.infer<T> => schema.parse(probe.prepare(sql).get(...args))
const thread = one(z.object({ thread: z.string() }), "SELECT thread FROM entries WHERE thread IS NOT NULL GROUP BY thread ORDER BY count(*) DESC LIMIT 1").thread
const root = one(z.object({ id: z.string(), path: z.string() }), "SELECT r.id, r.path FROM entries e JOIN roots r ON r.id = e.root WHERE r.active = 1 GROUP BY e.root ORDER BY count(*) DESC LIMIT 1")
const paths = z.array(z.object({ path: z.string() })).parse(probe.prepare("SELECT DISTINCT path FROM entries WHERE root = ? ORDER BY seq DESC LIMIT 50").all(root.id)).map((row) => `${root.path}/${row.path}`)
const ref = one(z.object({ ref: ContentRefSchema }), "SELECT ref FROM blobs ORDER BY size DESC LIMIT 1").ref
const newest = one(z.object({ at: z.number() }), "SELECT max(at) AS at FROM entries").at
// What the Changes panel and a move ask the reader worker: the turn of the busiest Thread with the most entries.
const turn = one(z.object({ turn: z.string() }), "SELECT turn FROM entries WHERE thread = ? AND turn IS NOT NULL GROUP BY turn ORDER BY count(*) DESC LIMIT 1", thread).turn
probe.close()

const store = JournalStore.open(values.journal, { device: "bench", readOnly: true })
const timings = new Map<string, number[]>()
const time = <T>(name: string, read: () => T): T => {
  const began = performance.now()
  const value = read()
  const ms = performance.now() - began
  timings.set(name, [...(timings.get(name) ?? []), ms])
  return value
}

for (let run = 0; run < runs; run++) {
  // A new view each run: the host builds one each time the journal's data version moves, which a busy writer does every flush.
  const view = time("view: storedView + roots()", () => {
    const view = storedView(store)
    for (const state of view.roots()) void state.files
    return view
  })
  time("settledThrough (per turn end)", () => store.unsettledThrough(newest))
  time("turnsChangedAfter (per turn end)", () => store.turnsChangedAfter(thread, 0))
  time("running (per undo, per turn review)", () => runningIn(storedView(store), root.path))
  time("head (per checkpoint, per move)", () => [...storedView(store).roots()].find((state) => state.root.path === root.path)?.root.head)
  time("outside (per move, per handoff)", () => store.footprint("thread", thread))
  time("rewindWriters, 50 files (per rewind preview)", () => writersSince(view, paths, 0))
  time("blob, the largest kept (per turn review)", () => store.blob(ref))
}
store.close()

// The reader worker's reads: the host's thread only posts the question and takes the answer.
const reader = new JournalReader(values.journal)
const timeAsync = async (name: string, read: () => Promise<object | undefined>) => {
  const began = performance.now()
  await read()
  timings.set(name, [...(timings.get(name) ?? []), performance.now() - began])
}
for (let run = 0; run < runs; run++) {
  await timeAsync("worker: threadChanges (Changes made)", () => reader.threadChanges(thread))
  await timeAsync("worker: countTurn, its biggest turn", () => reader.countTurn(thread, turn, "settled"))
  await timeAsync("worker: shares of the busiest checkout", () => reader.shares(root.path, thread))
  await timeAsync("worker: partition of the busiest checkout", () => reader.partition(root.path, thread))
  await timeAsync("worker: changeUsage (Settings › Usage)", () => reader.changeUsage(newest - 14 * 86_400_000))
  await timeAsync("worker: threadHistory (per move)", () => reader.threadHistory(thread, newest))
}
await reader.close()

const fmt = (ms: number) => ms.toFixed(1).padStart(9)
console.log(`journal ${values.journal}\nthread ${thread}, root of ${paths.length} recent files, ${runs} runs\n`)
console.log(`${"read (ms)".padEnd(48)}   median     worst`)
for (const [name, all] of timings) {
  const sorted = [...all].sort((a, b) => a - b)
  console.log(`${name.padEnd(48)}${fmt(sorted[Math.floor(sorted.length / 2)]!)}${fmt(sorted.at(-1)!)}`)
}
