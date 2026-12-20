import type { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { ENTRY_HEADER_BYTES, HASH_BYTES } from "./record-chunks.js"
import { packFiles } from "./record-orphans.js"
import { LIVE_RATIO } from "./record-repack.js"
import { hasTable } from "./record-rows.js"

/**
 * What a newest-only store (`RecordStoreOptions.newestOnly`, a device's reading copies) keeps of each unit: its
 * versions from its newest whole one (`replace` or `delete`) on, and the one each remote is known to hold. Every other
 * version is superseded: no reader reads it, and no push sends it. A store a build kept every version in holds them
 * all; `RecordStore.supersede` drops them, and its repack the chunks only they named.
 *
 * `planSupersede` says, reading only, what that would drop and give back: run on a connection opened read-only, it
 * writes nothing to the store (its temporary table is the connection's own).
 */

/** What dropping a store's superseded versions drops, and the bytes it gives back. */
export interface SupersedePlan {
  /** Units with a version to drop. */
  units: number
  versions: { held: number; dropped: number; kept: number }
  /** The dropped versions' rows in the index: their chunk lists, and those and the rest of their columns. */
  chunkListBytes: number
  rowBytes: number
  chunks: {
    held: number
    /** Named by a dropped version and by no version kept: what the repack after drops, and their bytes in the packs. */
    dropped: number
    droppedBytes: number
    /** Named by no version even now (a capture cut short, an old build's): left to the repack's own sweep. */
    unnamed: number
    unnamedBytes: number
  }
  packs: {
    files: number
    bytes: number
    /** The bytes the index names in them, before and after. */
    liveBefore: number
    liveAfter: number
    /**
     * What the repack gives back of the dropped chunks' bytes: a pack below the newest left with nothing is removed,
     * one under `LIVE_RATIO` live is rewritten. The newest pack's dead bytes wait until it is no longer the newest.
     */
    returned: number
  }
  /** The index's file: its pages are reused once its rows go, and the file shrinks only by a `VACUUM`. */
  sqlite: { bytes: number; freeBytes: number }
  ms: number
}

const UnitSeqSchema = z.lazy(() => z.object({ unit: z.number(), seq: z.number() }))
const ChunksSchema = z.lazy(() => z.object({ chunks: z.instanceof(Uint8Array) }))
const DroppedSchema = z.lazy(() => z.object({ unit: z.number(), chunks: z.instanceof(Uint8Array), bytes: z.number() }))
const ChunkSchema = z.lazy(() => z.object({ hash: z.instanceof(Uint8Array), pack: z.number(), stored: z.number() }))
const PragmaSchema = z.lazy(() => z.object({ n: z.number() }))

/**
 * The superseded versions of the store in `folder`, read on `db` (open it read-only to plan without writing): which
 * would be dropped, which chunks only they name, and what that gives back. Bounded memory but for the chunks no kept
 * version names, one entry each: 406,599 chunks for a 5.7 GB store of copies.
 */
export function planSupersede(db: DatabaseSync, folder: string): SupersedePlan {
  const started = Date.now()
  supersededTable(db)
  const kept = new Set<string>()
  const name = (list: Uint8Array, at: number) => Buffer.from(list.buffer, list.byteOffset + at, HASH_BYTES).toString("latin1")
  // Every hash a version that stays names.
  for (const row of db.prepare("SELECT v.chunks FROM versions v WHERE NOT EXISTS (SELECT 1 FROM temp.superseded s WHERE s.unit = v.unit AND s.seq = v.seq)").iterate()) {
    const list = ChunksSchema.parse(row).chunks
    for (let at = 0; at < list.length; at += HASH_BYTES) kept.add(name(list, at))
  }
  // The chunks no version that stays names, and every pack's live bytes.
  const candidates = new Map<string, { pack: number; bytes: number }>()
  const live = new Map<number, number>()
  let held = 0
  for (const row of db.prepare("SELECT hash, pack, stored FROM chunks").iterate()) {
    const chunk = ChunkSchema.parse(row)
    const bytes = chunk.stored + ENTRY_HEADER_BYTES
    held += 1
    live.set(chunk.pack, (live.get(chunk.pack) ?? 0) + bytes)
    const hash = Buffer.from(chunk.hash).toString("latin1")
    if (!kept.has(hash)) candidates.set(hash, { pack: chunk.pack, bytes })
  }
  kept.clear()
  // Those a dropped version names go with it; the rest no version names now.
  const plan: SupersedePlan = {
    units: 0, versions: { held: count(db, "SELECT count(*) AS n FROM versions"), dropped: 0, kept: 0 }, chunkListBytes: 0, rowBytes: 0,
    chunks: { held, dropped: 0, droppedBytes: 0, unnamed: 0, unnamedBytes: 0 },
    packs: { files: 0, bytes: 0, liveBefore: 0, liveAfter: 0, returned: 0 },
    sqlite: { bytes: 0, freeBytes: 0 }, ms: 0,
  }
  const dead = new Map<number, number>()
  const units = new Set<number>()
  for (const row of db.prepare(`
    SELECT v.unit, v.chunks, length(v.chunks) + length(v.kind) + coalesce(length(v.digest), 0) + coalesce(length(v.tail), 0) + coalesce(length(v.detail), 0)
      + coalesce(length(v.writer), 0) + coalesce(length(v.writer_source), 0) + 40 AS bytes
    FROM temp.superseded s JOIN versions v ON v.unit = s.unit AND v.seq = s.seq`).iterate()) {
    const version = DroppedSchema.parse(row)
    units.add(version.unit)
    plan.versions.dropped += 1
    plan.chunkListBytes += version.chunks.length
    plan.rowBytes += version.bytes
    for (let at = 0; at < version.chunks.length; at += HASH_BYTES) {
      const hash = name(version.chunks, at)
      const chunk = candidates.get(hash)
      if (!chunk) continue
      candidates.delete(hash)
      plan.chunks.dropped += 1
      plan.chunks.droppedBytes += chunk.bytes
      dead.set(chunk.pack, (dead.get(chunk.pack) ?? 0) + chunk.bytes)
    }
  }
  plan.units = units.size
  plan.versions.kept = plan.versions.held - plan.versions.dropped
  for (const chunk of candidates.values()) {
    plan.chunks.unnamed += 1
    plan.chunks.unnamedBytes += chunk.bytes
  }
  const files = packFiles(folder)
  const newest = files.at(-1)?.pack
  for (const file of files) {
    const before = live.get(file.pack) ?? 0
    const after = before - (dead.get(file.pack) ?? 0)
    plan.packs.files += 1
    plan.packs.bytes += file.bytes
    plan.packs.liveBefore += before
    plan.packs.liveAfter += after
    // As the repack judges a pack (`compact`, `removeEmpty`), but for what it gave back already.
    if (file.pack === newest || !(dead.get(file.pack) ?? 0)) continue
    if (after === 0) plan.packs.returned += file.bytes
    else if (after < file.bytes * LIVE_RATIO) plan.packs.returned += file.bytes - after
  }
  const pageSize = count(db, "SELECT page_size AS n FROM pragma_page_size")
  plan.sqlite = { bytes: count(db, "SELECT page_count AS n FROM pragma_page_count") * pageSize, freeBytes: count(db, "SELECT freelist_count AS n FROM pragma_freelist_count") * pageSize }
  plan.ms = Date.now() - started
  return plan
}

/**
 * `temp.superseded`: each version the rule drops, by unit and `seq`. A version is kept from its unit's newest whole
 * one on (every version of a unit with none, which only appends built), and where a remote holds it.
 */
export function supersededTable(db: DatabaseSync): number {
  const held = hasTable(db, "remote_session_units") ? "AND NOT EXISTS (SELECT 1 FROM remote_session_units r WHERE r.unit = v.unit AND r.head = v.seq)" : ""
  db.exec(`
    CREATE TEMP TABLE IF NOT EXISTS whole (unit INTEGER PRIMARY KEY, seq INTEGER NOT NULL);
    CREATE TEMP TABLE IF NOT EXISTS superseded (unit INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (unit, seq)) WITHOUT ROWID;
    DELETE FROM temp.whole; DELETE FROM temp.superseded;
    INSERT INTO temp.whole (unit, seq) SELECT unit, max(seq) FROM versions WHERE kind != 'append' GROUP BY unit;
    INSERT INTO temp.superseded (unit, seq) SELECT v.unit, v.seq FROM temp.whole w JOIN versions v ON v.unit = w.unit AND v.seq < w.seq WHERE true ${held};
  `)
  return count(db, "SELECT count(*) AS n FROM temp.superseded")
}

/** The superseded versions `supersededTable` listed, a unit's at a time in order, at most `most` of them past `after`. */
export function supersededPage(db: DatabaseSync, after: { unit: number; seq: number }, most: number): Array<{ unit: number; seq: number }> {
  return UnitSeqSchema.array().parse(db.prepare("SELECT unit, seq FROM temp.superseded WHERE (unit, seq) > (?, ?) ORDER BY unit, seq LIMIT ?").all(after.unit, after.seq, most))
}

function count(db: DatabaseSync, sql: string): number {
  return PragmaSchema.parse(db.prepare(sql).get()).n
}
