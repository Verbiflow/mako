import { statSync, utimesSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { parentPort, workerData } from "node:worker_threads"
import { z } from "zod"

/** Free space worth rewriting a closed journal for, once its rows written ahead are dropped. */
const VACUUM_MIN_BYTES = 1024 * 1024
const FreelistRow = z.lazy(() => z.object({ freelist_count: z.number() }))
const PageSizeRow = z.lazy(() => z.object({ page_size: z.number() }))

const { path, cancellation } = z.object({
  path: z.string(),
  cancellation: z.instanceof(SharedArrayBuffer).refine(buffer => buffer.byteLength === Int32Array.BYTES_PER_ELEMENT),
}).parse(workerData)
const flag = new Int32Array(cancellation)
const cancelled = () => Atomics.load(flag, 0) !== 0
const { size: before, atime, mtime: written } = statSync(path)
// The last write is the file's or its log's, which the checkpoint below folds into the file.
const log = (() => { try { return statSync(`${path}-wal`) } catch { return undefined } })()
const mtime = log?.size && log.mtime > written ? log.mtime : written
const db = new DatabaseSync(path)
let skipped: boolean
try {
  db.exec("PRAGMA busy_timeout=1000; BEGIN IMMEDIATE")
  // Check after taking the write lock. An opener either cancels us first, or its writes wait until this deletion
  // commits. There is no gap in which it can stage new rows after our check but before our deletion.
  skipped = cancelled()
  if (!skipped && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='base_entries'").get())
    db.exec("DELETE FROM base_entries WHERE NOT EXISTS (SELECT 1 FROM base WHERE id=1 AND json_extract(value, '$.entryRows') IS NOT NULL)")
  db.exec("COMMIT")
  skipped ||= cancelled()
  // Rewritten only for what it frees: the rows a reader writes ahead as it opens a small journal go, and the file
  // stays. One 225 KB journal was rewritten at 136 of its closes in four days, for 70 KB each time.
  if (!skipped) db.exec(freeBytes(db) >= VACUUM_MIN_BYTES ? "VACUUM; PRAGMA wal_checkpoint(TRUNCATE);" : "PRAGMA wal_checkpoint(TRUNCATE);")
} finally {
  db.close()
}
// Compacting rewrites the file but adds nothing to the conversation: its time stays the last write's, which is when
// the conversation last moved (`LiveConversations.lastMoved`). Stamped now, a closed journal compacted hours on was
// listed on every device as worked in then.
if (!skipped) utimesSync(path, atime, mtime)
parentPort?.postMessage(skipped ? { skipped: true } : { before, after: statSync(path).size })

function freeBytes(db: DatabaseSync): number {
  return FreelistRow.parse(db.prepare("PRAGMA freelist_count").get()).freelist_count * PageSizeRow.parse(db.prepare("PRAGMA page_size").get()).page_size
}
