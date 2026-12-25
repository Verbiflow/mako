import { join } from "node:path"
import type { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { guardStoreWrites, inspectStoreFormat, NewerStoreError, readStoreFormat, storeAccess, writeStoreFormat, type StoreStanding } from "./store-format.js"

/**
 * The store's format, as two numbers kept in `meta`, the way SQLite keeps
 * its own file format's: `schema`, the format a build must know to write
 * the store, and `reads`, the oldest format whose builds can still read it.
 * A change an older build can live with (a column or a table it never
 * reads, such as each version's writer) changes neither: it's additive, and
 * named in `additions`. A build older than `schema` but not than `reads`
 * opens the store read-only: it lists and restores what it holds and
 * captures nothing, so it never writes what it doesn't know. One older than
 * `reads` leaves the store as it is and serves without it.
 */
export const SCHEMA_VERSION = 3
/**
 * The oldest format whose builds can read the store. Format 3 names a row's unit by what its table says names it
 * (`keyColumns`: Devin's `(session_id, node_id)`), where format 2 named some by their rowid; a format-2 build reads
 * either, and writes only its own names, which is why it may read but not write.
 */
const READS_VERSION = 2
/** The first format Mako released: a store from before it is moved aside. */
const RELEASED_SCHEMA = 2
/** Every table of the store, each guarded against an older build's writes once the format is raised (`guardStoreWrites`). */
const RECORD_TABLES = ["chunks", "units", "versions", "sessions", "session_units", "session_paths", "child_paths", "marks", "captures", "orphans", "intents", "intent_claims", "unnamed", "remote_units", "remote_sessions", "remote_session_units", "remote_pushed", "cold", "retired", "retired_paths", "retired_cleanup", "session_changes", "remote_whole", "session_unit_changes", "meta"] as const
/** Additive changes this build made to the format, each a name in `meta.additions`; a build that doesn't know one ignores what it added. */
const ADDITIONS = ["writers", "children", "intents", "remotes", "remote-sessions", "remote-pushed", "remote-shifts", "cold", "retired", "remote-whole", "unit-changes", "retired-cleanup"]

/**
 * In `meta`, `SUPERSEDED_ALL` once a newest-only store's superseded versions were all dropped, by a sweep to its end
 * or because this build made the store (`supersedeBacklog`). A store a build before kept every version in has none,
 * and is swept once.
 */
export const SUPERSEDED = "superseded"
export const SUPERSEDED_ALL = "all"

export const MetaValueSchema = z.lazy(() => z.object({ value: z.string() }))
/** `PRAGMA table_info`'s columns, by name. */
const TableColumnsSchema = z.lazy(() => z.object({ name: z.string() }).array())

/** Where the record store in `folder` stands for this build, read without writing: for Settings › Maintenance. */
export function recordStoreStanding(folder: string): StoreStanding {
  const format = inspectStoreFormat(join(folder, "records.sqlite"), "meta")
  return format ? { access: storeAccess(format, SCHEMA_VERSION), build: SCHEMA_VERSION, format } : { access: "write", build: SCHEMA_VERSION }
}

/**
 * Opens the store in `db` at this build's format: makes its tables, adds each addition an older build left out, and
 * raises a format an older build wrote (`raiseFormat`). `read` when a newer build's format holds it, which this build
 * may read but not write; a store newer still, or from before Mako first released it, is refused.
 */
export function migrateStore(db: DatabaseSync, folder: string, formatWriter: string | undefined, newestOnly = false): "write" | "read" {
  db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID")
  const meta = (key: string) => MetaValueSchema.optional().parse(db.prepare("SELECT value FROM meta WHERE key = ?").get(key))?.value
  const version = meta("schema")
  const format = readStoreFormat(db, "meta")
  const access = storeAccess(format, SCHEMA_VERSION)
  if (access === "read") return "read"
  if (format && access === "refused") throw new NewerStoreError(`the record store at ${folder}`, format, SCHEMA_VERSION)
  if (version !== undefined && Number(version) < RELEASED_SCHEMA)
    throw new Error(`The record store at ${folder} has schema ${version}, from before Mako's first release of it; this build reads ${SCHEMA_VERSION}. Move the folder aside to start a new store.`)
  db.exec(`
    CREATE TABLE IF NOT EXISTS chunks (
      hash BLOB PRIMARY KEY, pack INTEGER NOT NULL, offset INTEGER NOT NULL,
      stored INTEGER NOT NULL, size INTEGER NOT NULL, codec INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS units (
      id INTEGER PRIMARY KEY, harness TEXT NOT NULL, key TEXT NOT NULL, role TEXT NOT NULL,
      head INTEGER NOT NULL DEFAULT -1,
      seen_path TEXT, seen_identity TEXT, seen_mtime REAL, seen_bytes INTEGER, places TEXT,
      UNIQUE (harness, key)
    );
    CREATE TABLE IF NOT EXISTS versions (
      unit INTEGER NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL,
      at INTEGER NOT NULL, size INTEGER NOT NULL, digest BLOB, tail BLOB, chunks BLOB NOT NULL,
      captured_at INTEGER NOT NULL, detail TEXT,
      PRIMARY KEY (unit, seq)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY, harness TEXT NOT NULL, native_id TEXT NOT NULL, layout TEXT, UNIQUE (harness, native_id)
    );
    CREATE TABLE IF NOT EXISTS session_units (session INTEGER NOT NULL, unit INTEGER NOT NULL, PRIMARY KEY (session, unit)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS session_paths (path TEXT PRIMARY KEY, session INTEGER NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS child_paths (path TEXT PRIMARY KEY, session INTEGER NOT NULL) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS child_paths_by_session ON child_paths (session);
    CREATE INDEX IF NOT EXISTS session_units_by_unit ON session_units (unit);
    CREATE TABLE IF NOT EXISTS marks (session INTEGER NOT NULL, name TEXT NOT NULL, fingerprint TEXT NOT NULL, PRIMARY KEY (session, name)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS captures (
      id INTEGER PRIMARY KEY, session INTEGER NOT NULL, at INTEGER NOT NULL,
      versions INTEGER NOT NULL, new_bytes INTEGER NOT NULL, stored_bytes INTEGER NOT NULL, ms INTEGER NOT NULL,
      waited_ms INTEGER NOT NULL, reads INTEGER NOT NULL, longest_read_ms INTEGER NOT NULL, rows_read INTEGER NOT NULL, rows_matched INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orphans (hash BLOB PRIMARY KEY) WITHOUT ROWID;
  `)
  // Additions: each version's writer (`record-writers.ts`), the harness version that wrote what the version took and where that's known from.
  const columns = new Set(TableColumnsSchema.parse(db.prepare("PRAGMA table_info(versions)").all()).map((column) => column.name))
  if (!columns.has("writer")) db.exec("ALTER TABLE versions ADD COLUMN writer TEXT")
  if (!columns.has("writer_source")) db.exec("ALTER TABLE versions ADD COLUMN writer_source TEXT")
  // Additions: the intent of each capture in progress, the chunks it stored and claimed, and chunks a sweep found unnamed (`record-orphans.ts`).
  // An older build inserts chunks without an intent; the repack's sweep judges those by how long they stay unnamed.
  db.exec(`
    CREATE TABLE IF NOT EXISTS intents (
      id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, scope TEXT NOT NULL, pid INTEGER NOT NULL, start INTEGER,
      locked INTEGER NOT NULL, session TEXT NOT NULL, began INTEGER NOT NULL, ended INTEGER
    );
    CREATE TABLE IF NOT EXISTS intent_claims (hash BLOB NOT NULL, intent INTEGER NOT NULL, PRIMARY KEY (hash, intent)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS unnamed (hash BLOB PRIMARY KEY, since INTEGER NOT NULL) WITHOUT ROWID;
  `)
  // Additions: what each remote store is known to hold of a unit, and how far this store has pulled each session from it (`exportSession`, `importSession`).
  db.exec(`
    CREATE TABLE IF NOT EXISTS remote_units (remote TEXT NOT NULL, unit INTEGER NOT NULL, head INTEGER NOT NULL, PRIMARY KEY (remote, unit)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS remote_sessions (remote TEXT NOT NULL, session INTEGER NOT NULL, pulled INTEGER NOT NULL, PRIMARY KEY (remote, session)) WITHOUT ROWID;
  `)
  // Addition: what a remote holds of a unit, for each session, as a remote keeps them. A unit several sessions share (OpenCode's
  // project row, a database's schema) is a unit of each session there, so what one session's push took says nothing of
  // another's. `remote_units` stays for older builds; this one neither reads nor writes it, and a push it never noted
  // sends again what the remote holds, which the remote takes as held.
  db.exec(`
    CREATE TABLE IF NOT EXISTS remote_session_units (remote TEXT NOT NULL, session INTEGER NOT NULL, unit INTEGER NOT NULL, head INTEGER NOT NULL, PRIMARY KEY (remote, session, unit)) WITHOUT ROWID;
  `)
  // Addition: how far each remote holds a session, by the last capture a push of it took whole (`notePushed`): what a
  // device's uploads read to know which Sessions are in the account, without reading their units.
  db.exec(`
    CREATE TABLE IF NOT EXISTS remote_pushed (remote TEXT NOT NULL, session INTEGER NOT NULL, capture INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (remote, session)) WITHOUT ROWID;
  `)
  // Addition: the sessions whose records went from this store once the account held them whole (`evictCold`), each
  // with what brings them back. An older build never reads it: it captures such a session again from its harness's
  // files, which a capture here takes as the session being local again (the mark goes with it).
  db.exec(`
    CREATE TABLE IF NOT EXISTS cold (
      harness TEXT NOT NULL, native_id TEXT NOT NULL, capture INTEGER NOT NULL, fingerprint TEXT NOT NULL,
      paths TEXT NOT NULL, children TEXT NOT NULL, bytes INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (harness, native_id)
    ) WITHOUT ROWID;
  `)
  // A separate index keeps new recoveries independent of the old cold table. Older builds
  // would eagerly pull a mark there. A pending retirement still has all its local records.
  db.exec(`
    CREATE TABLE IF NOT EXISTS retired (
      harness TEXT NOT NULL, native_id TEXT NOT NULL, mark TEXT NOT NULL, state TEXT NOT NULL,
      PRIMARY KEY (harness, native_id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS retired_paths (
      path TEXT PRIMARY KEY, harness TEXT NOT NULL, native_id TEXT NOT NULL
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS interrupted_retirements ON retired (state) WHERE state IN ('pending', 'warming');
    CREATE INDEX IF NOT EXISTS retired_by_session ON retired_paths (harness, native_id);
    CREATE TABLE IF NOT EXISTS retired_cleanup (id INTEGER PRIMARY KEY, mark TEXT NOT NULL, replaced INTEGER NOT NULL DEFAULT 0, destination TEXT);
    CREATE INDEX IF NOT EXISTS cleanup_by_mark ON retired_cleanup (mark);
    -- SQLite may recycle the highest rowid immediately. Even an older writer must leave
    -- a detached session's number alone. Writers resolve the id by name after insertion.
    CREATE TRIGGER IF NOT EXISTS reserve_retired_session AFTER INSERT ON sessions
      WHEN EXISTS (SELECT 1 FROM retired_cleanup WHERE id = NEW.id)
      BEGIN
        UPDATE sessions SET id = 1 + max((SELECT max(id) FROM sessions), (SELECT max(id) FROM retired_cleanup))
          WHERE id = NEW.id;
      END;
  `)
  if (!TableColumnsSchema.parse(db.prepare("PRAGMA table_info(chunks)").all()).some((column) => column.name === "intent"))
    db.exec("ALTER TABLE chunks ADD COLUMN intent INTEGER")
  // Addition: how a remote only this store writes numbers a unit's versions past `head` (`rebased`): this store's
  // `seq` plus `shift`. 0 but where the remote held a line of the unit this store lost and took its content anew.
  if (!TableColumnsSchema.parse(db.prepare("PRAGMA table_info(remote_session_units)").all()).some((column) => column.name === "shift"))
    db.exec("ALTER TABLE remote_session_units ADD COLUMN shift INTEGER NOT NULL DEFAULT 0")
  // Addition: how often each session changed in a way a push could have something new to send for (a version added
  // to one of its units, a unit added to it, what a remote is known to hold of it lowered or forgotten), counted by the
  // store itself so every build's writes count; and the count at which each remote was found holding it whole
  // (`noteRemoteWhole`). A push of a session the remote holds whole, nothing changed since, sends
  // nothing and reads none of its units (`RecordSync.push`): a Cursor chat of 645,856 units was read through, 370 ms of
  // CPU, to find nothing to send.
  db.exec(`
    CREATE TABLE IF NOT EXISTS session_changes (session INTEGER PRIMARY KEY, changes INTEGER NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS remote_whole (remote TEXT NOT NULL, session INTEGER NOT NULL, changes INTEGER NOT NULL, PRIMARY KEY (remote, session)) WITHOUT ROWID;
  `)
  // A peer can have resolved a session number before it waited for our transaction.
  // Never let its late acknowledgements or path bindings follow a detached number.
  for (const table of ["session_units", "session_paths", "child_paths", "marks", "captures", "remote_pushed", "remote_sessions", "remote_whole", "remote_session_units"]) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS fence_retired_${table} BEFORE INSERT ON ${table}
      WHEN EXISTS (SELECT 1 FROM retired_cleanup WHERE id = NEW.session)
      BEGIN SELECT RAISE(ABORT, 'The session was retired during a write.'); END`)
  }
  logUnitChanges(db)
  // A newest-only store asks, at each version it would drop, whether a remote holds it as its head (`remoteHeld`):
  // by unit and head, which the table's key (remote, session, unit) can't answer but by reading every row. Only
  // there, where the table has a row a copy: a Cursor chat's own store notes 645,856 units, and never asks.
  if (newestOnly) db.exec("CREATE INDEX IF NOT EXISTS remote_session_units_by_head ON remote_session_units (unit, head)")
  // A store this build makes holds no version a build before kept: nothing for `supersedeBacklog` to catch up on.
  if (version === undefined) db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING").run(SUPERSEDED, SUPERSEDED_ALL)
  const additions = new Set((meta("additions") ?? "").split(" ").filter(Boolean))
  if (ADDITIONS.some((name) => !additions.has(name)))
    db.prepare("INSERT INTO meta (key, value) VALUES ('additions', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run([...new Set([...additions, ...ADDITIONS])].join(" "))
  if (version === undefined) writeStoreFormat(db, "meta", { writableBy: SCHEMA_VERSION, readableBy: READS_VERSION }, formatWriter)
  else if (format && format.writableBy < SCHEMA_VERSION) raiseFormat(db, formatWriter)
  return "write"
}

/**
 * Addition: which of a session's units changed, at which of its counts (`session_unit_changes`), written by the same
 * triggers that count, so every build's writes are logged in the order they're counted. A push of a session a remote
 * held whole at count W reads only the units logged past it (`changedUnits`): a Cursor chat of 645,856 units was read
 * through at each push of a turn, 340 ms of CPU, to send its last few rows. The log is taken in one transaction with
 * the triggers that write it, and the counts remotes were found whole at are forgotten then: one noted before it could
 * stand for changes the log never saw. A unit's row goes when it leaves the session.
 */
function logUnitChanges(db: DatabaseSync): void {
  if (db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'session_unit_changes'").get()) return
  db.exec("BEGIN IMMEDIATE")
  try {
    if (!db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'session_unit_changes'").get()) {
      // Each trigger counts, then logs at the count it just took: two triggers on one write fire in no order SQLite promises.
      // A unit no longer in the session isn't logged: a session forgotten whole lets its units go first.
      const counted = (session: string, unit: string) => `
        INSERT INTO session_changes (session, changes) VALUES (${session}, 1) ON CONFLICT (session) DO UPDATE SET changes = changes + 1;
        INSERT INTO session_unit_changes (session, unit, changed) SELECT session, ${unit}, changes FROM session_changes
          WHERE session = ${session} AND EXISTS (SELECT 1 FROM session_units WHERE session = ${session} AND unit = ${unit})
          ON CONFLICT (session, unit) DO UPDATE SET changed = excluded.changed;`
      db.exec(`
        CREATE TABLE session_unit_changes (session INTEGER NOT NULL, unit INTEGER NOT NULL, changed INTEGER NOT NULL, PRIMARY KEY (session, unit)) WITHOUT ROWID;
        CREATE INDEX session_unit_changes_by_count ON session_unit_changes (session, changed);
        DROP TRIGGER IF EXISTS session_changes_version;
        DROP TRIGGER IF EXISTS session_changes_unit;
        DROP TRIGGER IF EXISTS session_changes_forgotten;
        DROP TRIGGER IF EXISTS session_changes_lowered;
        CREATE TRIGGER session_changes_version AFTER INSERT ON versions BEGIN
          INSERT INTO session_changes (session, changes) SELECT session, 1 FROM session_units WHERE unit = NEW.unit AND true
            ON CONFLICT (session) DO UPDATE SET changes = changes + 1;
          INSERT INTO session_unit_changes (session, unit, changed) SELECT su.session, su.unit, c.changes FROM session_units su
            JOIN session_changes c ON c.session = su.session WHERE su.unit = NEW.unit AND true
            ON CONFLICT (session, unit) DO UPDATE SET changed = excluded.changed;
        END;
        CREATE TRIGGER session_changes_unit AFTER INSERT ON session_units BEGIN ${counted("NEW.session", "NEW.unit")} END;
        CREATE TRIGGER session_changes_forgotten AFTER DELETE ON remote_session_units BEGIN ${counted("OLD.session", "OLD.unit")} END;
        CREATE TRIGGER session_changes_lowered AFTER UPDATE OF head, shift ON remote_session_units WHEN NEW.head < OLD.head OR NEW.shift != OLD.shift BEGIN
          ${counted("OLD.session", "OLD.unit")}
        END;
        CREATE TRIGGER session_unit_changes_left AFTER DELETE ON session_units BEGIN
          DELETE FROM session_unit_changes WHERE session = OLD.session AND unit = OLD.unit;
        END;
        DELETE FROM remote_whole;
      `)
    }
    db.exec("COMMIT")
  } catch (error) {
    db.exec("ROLLBACK")
    throw error
  }
}

/**
 * Raises a store an older build wrote to this build's format, so an older build reads it and writes nothing: it would
 * name rows by their rowid beside this build's names for them, and the two would split one row's history. One that has
 * it open now is stopped inside SQLite (`guardStoreWrites`), and turns read-only at its next look at the format.
 */
function raiseFormat(db: DatabaseSync, formatWriter: string | undefined): void {
  db.exec("BEGIN IMMEDIATE")
  try {
    writeStoreFormat(db, "meta", { writableBy: SCHEMA_VERSION, readableBy: READS_VERSION }, formatWriter)
    guardStoreWrites(db, RECORD_TABLES, SCHEMA_VERSION)
    db.exec("COMMIT")
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK")
    throw error
  }
}
