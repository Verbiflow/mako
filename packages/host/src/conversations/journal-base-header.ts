/** The header fields of a base row `value` names, in `base_header`'s column order after its id. */
export const baseHeaderOf = (value: string) => `octet_length(${value}), json_extract(${value},'$.start'), json_extract(${value},'$.hasEarlier'), json_extract(${value},'$.preview'), json_extract(${value},'$.ref.harness'), json_extract(${value},'$.ref.nativeId'), json_extract(${value},'$.ref.path'), json_extract(${value},'$.entryRows'), json_array_length(${value},'$.entries')`

/** A trigger's body that writes the header of the row it wrote, after dropping the header of the rows `gone` names. */
const written = (gone: string) =>
  `BEGIN DELETE FROM base_header WHERE id IN (${gone}); INSERT INTO base_header SELECT NEW.id, ${baseHeaderOf("NEW.value")} WHERE json_valid(NEW.value); END`

/**
 * The base row's header as columns, written with the row: what the sweep and the inspector read of a base. Read out of
 * the row with `json_extract`, a copy an earlier build kept whole in it was parsed entire at each read, 1.3 s for one
 * of 140MB, and one held the host's loop 1.6 s in a sweep (2026-12-20). The triggers keep it with the row whichever
 * build writes the row, an earlier one included: such a build knows nothing of the table, but SQLite runs the triggers
 * all the same. A row written before the table was made has none until it's written again (`backfillBaseHeader`), and a
 * reader that finds none, or one that doesn't match the row's size, reads the row itself (`storedBaseHeader`).
 *
 * As `sqlite_schema` keeps each statement, so a layout check (`coldJournalManifest`) can tell it apart from others.
 */
export const BASE_HEADER_LAYOUT = [
  "CREATE TABLE base_header (id INTEGER PRIMARY KEY, bytes INTEGER NOT NULL, start, has_earlier, preview, harness, native_id, path, entry_rows, entries)",
  `CREATE TRIGGER base_header_inserted AFTER INSERT ON base ${written("NEW.id")}`,
  `CREATE TRIGGER base_header_updated AFTER UPDATE ON base ${written("OLD.id, NEW.id")}`,
  "CREATE TRIGGER base_header_deleted AFTER DELETE ON base BEGIN DELETE FROM base_header WHERE id=OLD.id; END",
] as const

/** `BASE_HEADER_LAYOUT` made where it's missing, for a journal's opening: a journal that has it is left as it is. */
export const BASE_HEADER_TABLES = BASE_HEADER_LAYOUT.map((sql) => sql.replace(/^CREATE (TABLE|TRIGGER) /, "CREATE $1 IF NOT EXISTS ") + ";").join("\n")
