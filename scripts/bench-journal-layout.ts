import { createHash } from "node:crypto"
import { statSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { JournalStore } from "@mako/host/attribution/journal-store"
import { vacuumIfSparse } from "@mako/host/attribution/journal-vacuum"

/*
 * What laying out the record of changes smaller (`journal-layout.ts`) does to a real journal: its size before and
 * after, how long the steps hold the writer's thread, the most disk and memory used on the way, and whether the
 * statements older builds read it by give the same rows before, partway and after. It rewrites the file it's given:
 * give it a copy.
 *
 *   npx tsx scripts/bench-journal-layout.ts <copy of journal.sqlite>
 */

const path = process.argv[2]
if (!path || /[\\/]\.mako[\\/]attribution[\\/]/.test(path)) throw new Error("Give it a copy of a journal: it rewrites the file.")
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(0)} MB`
const sizeOf = (file: string) => statSync(file, { throwIfNoEntry: false })?.size ?? 0
const onDisk = () => sizeOf(path) + sizeOf(`${path}-wal`)
const held = { disk: 0, memory: 0 }
const watch = () => {
  held.disk = Math.max(held.disk, onDisk())
  held.memory = Math.max(held.memory, process.memoryUsage().rss)
}

/** Each table's rows as an older build's statements read them, as one digest a table. */
interface Tables { stats: string; pinned: string; commits: string; activity: string }
const TABLES = ["stats", "pinned", "commits", "activity"] as const
function read(): Tables {
  const db = new DatabaseSync(path!, { readOnly: true })
  db.exec("PRAGMA cache_size=-65536")
  const digest = (sql: string) => {
    const hash = createHash("sha256")
    let rows = 0
    const statement = db.prepare(sql)
    statement.setReturnArrays(true)
    for (const row of statement.iterate()) {
      rows++
      for (const value of Object.values(row)) hash.update(value instanceof Uint8Array ? value : `${String(value)}\0`)
    }
    return `${rows} rows ${hash.digest("hex").slice(0, 16)}`
  }
  const out = {
    // A clean file's stat isn't kept; that it's known, and that it holds HEAD's content, is.
    stats: digest("SELECT root, path, ref FROM stats WHERE root IN (SELECT id FROM roots WHERE active=1) ORDER BY root, path"),
    pinned: digest("SELECT * FROM (SELECT root, path, dev, ino, size, mtime_ns / 1000 AS mtime, ref FROM stats) WHERE ref IS NOT NULL ORDER BY root, path"),
    commits: digest("SELECT root, oid, path, at, authors, ref FROM commits ORDER BY root, oid, path"),
    activity: digest("SELECT session, kind, id, thread, turn, checkout, cwd, label, named, record, started_at, ended_at, effects, status, run FROM activity ORDER BY session, kind, id"),
  }
  db.close()
  return out
}
const same = (when: string, before: Tables, now: Tables) => {
  for (const table of TABLES) if (now[table] !== before[table]) throw new Error(`${table} reads differently ${when}: ${before[table]}, then ${now[table]}`)
  console.log(`${when}: older statements read the same rows`)
}

async function main(): Promise<void> {
  const bytes = onDisk()
  const before = read()
  console.log(`before: ${mb(bytes)}`, before)
  let at = performance.now()
  const store = JournalStore.open(path, { device: "bench" })
  console.log(`opened with the views in place in ${Math.round(performance.now() - at)} ms`)
  same("with the views, nothing moved", before, read())
  const steps: number[] = []
  for (let done = false; !done; ) {
    at = performance.now()
    done = store.compactStep()
    steps.push(performance.now() - at)
    watch()
    if (steps.length === 300) same("partway", before, read())
  }
  const sorted = steps.toSorted((a, b) => a - b)
  const pick = (share: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]!)
  console.log(`${steps.length} steps, ${Math.round(steps.reduce((sum, ms) => sum + ms, 0))} ms in all; a step ${pick(0.5)} ms, ${pick(0.99)} ms at the 99th percentile, ${pick(1)} ms at most`)
  console.log(`most on disk ${mb(held.disk)} (${mb(held.disk - bytes)} more), most memory ${mb(held.memory)}`)
  same("after", before, read())
  at = performance.now()
  console.log(`counts for status in ${(store.statCounts(), Math.round(performance.now() - at))} ms`)
  store.close()
  const timer = setInterval(watch, 50)
  held.disk = 0
  const vacuumed = await vacuumIfSparse(path)
  clearInterval(timer)
  watch()
  console.log(`compacted at the next open in ${vacuumed.ms} ms:`, vacuumed, `most of the journal and its log on disk ${mb(held.disk)}`)
  console.log(`after: ${mb(onDisk())}`)
  same("compacted", before, read())
}

void main()
