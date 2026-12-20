/*
 * What the record of changes costs the host's own thread, read from a copy of a real journal
 * (`npx tsx scripts/bench-attribution-host-reads.ts --journal <copy of journal.sqlite> [--runs 5]`).
 *
 * Opens the copy read-only, as a host that follows the journal does, and times every read `openAttribution` still
 * makes on the host's thread, each with the busiest Thread and checkout the journal holds: the view a read builds
 * when the journal moved, a turn's settle and recount checks, `running`, `head`, `outside`, `threadHistory`, a
 * rewind's writers and a kept version. Prints the median and worst of `--runs` for each. Never writes to the copy.
 */
import { parseArgs } from "node:util"
import { performance } from "node:perf_hooks"
import { DatabaseSync } from "node:sqlite"
import { JournalStore } from "@mako/host/attribution/journal-store"
import { storedView } from "@mako/host/attribution/queries"
import { runningIn } from "@mako/host/attribution/turn-lines"
import { threadHistory } from "@mako/host/attribution/thread-history"
import { writersSince } from "@mako/host/attribution/writers-since"

const { values } = parseArgs({ options: { journal: { type: "string" }, runs: { type: "string", default: "5" } } })
if (!values.journal) throw new Error("--journal <copy of journal.sqlite> is required")
const runs = Number(values.runs)

// The busiest Thread, root and a large kept version, chosen from the copy itself.
const probe = new DatabaseSync(values.journal, { readOnly: true })
const one = <T>(sql: string): T => probe.prepare(sql).get() as T
const thread = one<{ thread: string }>("SELECT thread FROM entries WHERE thread IS NOT NULL GROUP BY thread ORDER BY count(*) DESC LIMIT 1").thread
const root = one<{ id: string; path: string }>("SELECT r.id, r.path FROM entries e JOIN roots r ON r.id = e.root WHERE r.active = 1 GROUP BY e.root ORDER BY count(*) DESC LIMIT 1")
const paths = (probe.prepare("SELECT DISTINCT path FROM entries WHERE root = ? ORDER BY seq DESC LIMIT 50").all(root.id) as { path: string }[]).map((row) => `${root.path}/${row.path}`)
const ref = one<{ ref: string }>("SELECT ref FROM blobs ORDER BY size DESC LIMIT 1").ref
const newest = one<{ at: number }>("SELECT max(at) AS at FROM entries").at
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
  time("threadHistory (per move)", () => threadHistory(store, thread, newest))
  time("rewindWriters, 50 files (per rewind preview)", () => writersSince(view, paths, 0))
  time("blob, the largest kept (per turn review)", () => store.blob(ref as never))
}
store.close()

const fmt = (ms: number) => ms.toFixed(1).padStart(9)
console.log(`journal ${values.journal}\nthread ${thread}, root of ${paths.length} recent files, ${runs} runs\n`)
console.log(`${"read on the host's thread".padEnd(48)}   median     worst`)
for (const [name, all] of timings) {
  const sorted = [...all].sort((a, b) => a - b)
  console.log(`${name.padEnd(48)}${fmt(sorted[Math.floor(sorted.length / 2)]!)}${fmt(sorted.at(-1)!)}`)
}
