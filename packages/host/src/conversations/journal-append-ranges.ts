import type { DatabaseSync } from "node:sqlite"

/**
 * The streamed suffixes of a turn in progress, as a journal made by this build holds them. Every reader orders them by
 * `sequence` and every writer inserts and deletes them plainly, so a primary key bought nothing but its index, which
 * each streamed flush (about 20 a second) wrote a page of: a quarter of the flush's pages. A journal made before keeps
 * its keyed table, and each build reads and writes both alike, the key-less one by its rowid as any table.
 */
export const BLOCK_APPENDS_TABLE = "CREATE TABLE IF NOT EXISTS block_appends (block_id INTEGER NOT NULL, sequence INTEGER NOT NULL, value TEXT NOT NULL)"

/**
 * One streamed suffix, put only where its block holds none at or past it: a stray row in its place (another writer's)
 * fails the write, as the keyed table's key made it fail, and the journal writes the block whole instead. It reads the
 * turn's own appends, a few hundred rows at most, and writes nothing more than the row.
 */
export const APPEND = "INSERT INTO block_appends SELECT ?1, ?2, ?3 WHERE NOT EXISTS (SELECT 1 FROM block_appends WHERE block_id=?1 AND sequence>=?2)"

/** Throws where `APPEND` found its place taken. */
export function appended(result: { changes: number | bigint }): void {
  if (Number(result.changes) !== 1) throw new Error("A streamed append's place in its journal is taken")
}

// An older writer knows only block_appends. Its deletes must retire the
// coordinates too, even with foreign keys off. REPLACE can omit the delete
// trigger, so a new occupant also starts without any predecessor's ranges.
// Later patches can reuse a prefix from the changed row. Retire those too.
const removeOld = "DELETE FROM block_append_ranges WHERE block_id=OLD.block_id AND sequence>=OLD.sequence;"
const removeNew = "DELETE FROM block_append_ranges WHERE block_id=NEW.block_id AND sequence>=NEW.sequence;"
export const RANGE_LAYOUT = [
  "CREATE TABLE block_append_ranges (block_id INTEGER NOT NULL, sequence INTEGER NOT NULL, patch TEXT NOT NULL, PRIMARY KEY (block_id, sequence)) WITHOUT ROWID",
  `CREATE TRIGGER block_append_ranges_delete AFTER DELETE ON block_appends BEGIN ${removeOld} END`,
  `CREATE TRIGGER block_append_ranges_insert AFTER INSERT ON block_appends BEGIN ${removeNew} END`,
  `CREATE TRIGGER block_append_ranges_update AFTER UPDATE ON block_appends BEGIN ${removeOld} ${removeNew} END`,
] as const

function installed(db: DatabaseSync) {
  const rows = db.prepare("SELECT sql FROM sqlite_schema WHERE name GLOB 'block_append_ranges*'").all()
  if (!rows.length) return false
  if (rows.length !== RANGE_LAYOUT.length || RANGE_LAYOUT.some(sql => !rows.some(row => row.sql === sql)))
    throw new Error("Incomplete journal append layout")
  return true
}

// Only the first changed range needs the layout. Create it inside that
// flush, so opening an old journal never needs a migration or write lock.
export function prepareRangeWrite(db: DatabaseSync) {
  if (!installed(db)) db.exec(RANGE_LAYOUT.join(";"))
  return db.prepare("INSERT INTO block_append_ranges VALUES (?, ?, ?)")
}

/** A reader gets both halves of an append in the same statement. */
export function appendRows(db: DatabaseSync, single: boolean) {
  const source = installed(db)
    ? "SELECT block_id, value, patch FROM block_appends LEFT JOIN block_append_ranges USING (block_id, sequence)"
    : "SELECT block_id, value, NULL AS patch FROM block_appends"
  return db.prepare(source + (single ? " WHERE block_id=? ORDER BY sequence" : " ORDER BY block_id, sequence"))
}
