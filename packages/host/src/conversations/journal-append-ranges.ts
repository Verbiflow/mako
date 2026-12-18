import type { DatabaseSync } from "node:sqlite"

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
