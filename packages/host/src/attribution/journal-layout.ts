import { createHash } from "node:crypto"
import type { DatabaseSync, StatementSync } from "node:sqlite"
import { z } from "zod"
import type { StatRow } from "./journal-store.js"

/*
 * How the journal lays out its three largest tables, under the names every build reads and writes. The shared
 * journal's folder is named for `MIGRATION` (`SHARED_FORMAT`): a new format is a new folder, which copies the whole
 * journal, keeps both for two weeks, and leaves whatever an older build records meanwhile in a file no newer one
 * reads. So the format stays, and `stats` and `commits` are views over smaller tables, with triggers that take an
 * older build's writes. An older build may own the journal before, between or after any step here and reads and writes
 * the same rows as ever.
 *
 * - `stats` held a row for every file of every root: 4.4 million for 585 roots on 2026-12-21, 97% of them clean files,
 *   whose content is the root's HEAD's and whose row said only that the path is known. A clean file is now a path in a
 *   list, one list a folder, shared by every root whose folder holds the same names. Its last stat isn't kept: a root
 *   that wakes reads what changed from the system's history, and asks Git where that can't say. A path in none of the
 *   shared lists, such as one with uncommitted content, is in a list of its root's own, so the lists name every path:
 *   an older build looks for the next root by `min(root)`, once a root, which over one join in the root's order stops
 *   at its first row and over a UNION of two tables read all 4.4 million, 3 s each time.
 * - `commits` held a 32-bit number a line for who wrote it; lines come in runs by one writer, so it keeps the runs.
 * - `activity` is a table still, keyed by row number: keyed by its text key alone, half of each page was left empty.
 *
 * What's in the old shapes moves over in steps of milliseconds while the owner works (`LaptopTracker.compact`), each
 * one transaction. Until then the views read both. Only the step that puts the new `activity` in place is long, about
 * a second for 190,000 calls: its indexes are made there, under names older builds read by.
 */

/** What a clean file's row says where its stat isn't kept: no file has these, so it's read again when heard of. */
export const NO_STAT = -1

/** A folder's path as the lists are found by it, `src/` for `src/a.ts` and empty at the top. */
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1)
/** The same, in SQL. */
const FOLDER = (path: string) => `rtrim(${path}, replace(${path}, '/', ''))`

const TABLES = `
  CREATE TABLE IF NOT EXISTS stat_rows (
    root TEXT NOT NULL, path TEXT NOT NULL, dev INTEGER NOT NULL, ino INTEGER NOT NULL, size INTEGER NOT NULL, mode INTEGER NOT NULL,
    mtime_ns INTEGER NOT NULL, ctime_ns INTEGER NOT NULL, ref TEXT, checked_ns INTEGER NOT NULL, PRIMARY KEY (root, path)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS clean_lists (list INTEGER PRIMARY KEY, folder TEXT NOT NULL, hash BLOB NOT NULL UNIQUE, paths INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS clean_lists_folder ON clean_lists(folder);
  CREATE TABLE IF NOT EXISTS clean_paths (list INTEGER NOT NULL, path TEXT NOT NULL, PRIMARY KEY (list, path)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS clean_roots (root TEXT NOT NULL, list INTEGER NOT NULL, PRIMARY KEY (root, list)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS clean_gone (root TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY (root, path)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS commit_runs (
    root TEXT NOT NULL, oid TEXT NOT NULL, path TEXT NOT NULL, at INTEGER NOT NULL, runs TEXT NOT NULL, ref TEXT, PRIMARY KEY (root, oid, path)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS commit_runs_ref ON commit_runs(root, path, ref, at);
`

/** Whether a root's shared lists hold a path: found by its folder, of which there are few versions. */
const listed = (root: string, path: string) => `SELECT 1 FROM clean_lists l CROSS JOIN clean_roots c ON c.root=${root} AND c.list=l.list
  CROSS JOIN clean_paths p ON p.list=l.list AND p.path=${path} WHERE l.folder=${FOLDER(path)}`

/** What a root's own list has for a folder, which no path is in, and for a hash. */
const OWN_FOLDER = "//"
const ownHash = (root: string) => `cast('own ' || ${root} AS BLOB)`
const ownList = (root: string) => `(SELECT list FROM clean_lists WHERE hash=${ownHash(root)})`
/**
 * Put a path no shared list of its root holds in the root's own, made when there's none; and take one out. Each row is
 * looked for first, never left to `OR IGNORE`: a trigger's conflicts go by the statement that fired it, and an older
 * build's `INSERT OR REPLACE` would make the list again under a new number.
 */
const OWN_ADD = (root: string, path: string) => [
  `INSERT INTO clean_lists (folder, hash, paths) SELECT '${OWN_FOLDER}', ${ownHash(root)}, 0 WHERE NOT EXISTS (SELECT 1 FROM clean_lists WHERE hash=${ownHash(root)}) AND NOT EXISTS (${listed(root, path)})`,
  `INSERT INTO clean_roots (root, list) SELECT ${root}, l.list FROM clean_lists l WHERE l.hash=${ownHash(root)}
      AND NOT EXISTS (SELECT 1 FROM clean_roots o WHERE o.root=${root} AND o.list=l.list) AND NOT EXISTS (${listed(root, path)})`,
  `INSERT INTO clean_paths (list, path) SELECT l.list, ${path} FROM clean_lists l WHERE l.hash=${ownHash(root)}
      AND NOT EXISTS (SELECT 1 FROM clean_paths o WHERE o.list=l.list AND o.path=${path}) AND NOT EXISTS (${listed(root, path)})`,
]
const OWN_DROP = (root: string, path: string) => `DELETE FROM clean_paths WHERE list=${ownList(root)} AND path=${path}`

/** Runs of lines by one writer, `[[entry, lines], …]`, as the 32-bit numbers a line, low byte first, that `commits` held. */
const LINES = `coalesce((SELECT unhex(group_concat(replace(hex(zeroblob(json_extract(r.value, '$[1]'))), '00',
    substr(printf('%08X', json_extract(r.value, '$[0]') & 4294967295), 7, 2) || substr(printf('%08X', json_extract(r.value, '$[0]') & 4294967295), 5, 2) ||
    substr(printf('%08X', json_extract(r.value, '$[0]') & 4294967295), 3, 2) || substr(printf('%08X', json_extract(r.value, '$[0]') & 4294967295), 1, 2)), '' ORDER BY r.key))
  FROM json_each(runs) r), x'')`

/** `stats`, over the lists; `before` while the table from before still holds rows, which are read and written beside them. */
const statsView = (before: boolean) => `
  CREATE VIEW stats AS
    SELECT c.root AS root, p.path AS path, coalesce(s.dev, ${NO_STAT}) AS dev, coalesce(s.ino, ${NO_STAT}) AS ino, coalesce(s.size, ${NO_STAT}) AS size, coalesce(s.mode, 0) AS mode,
      coalesce(s.mtime_ns, 0) AS mtime_ns, coalesce(s.ctime_ns, 0) AS ctime_ns, s.ref AS ref, coalesce(s.checked_ns, 0) AS checked_ns
    FROM clean_roots c CROSS JOIN clean_paths p ON p.list=c.list LEFT JOIN stat_rows s ON s.root=c.root AND s.path=p.path
    WHERE NOT EXISTS (SELECT 1 FROM clean_gone g WHERE g.root=c.root AND g.path=p.path)
    ${before ? "UNION ALL SELECT root, path, dev, ino, size, mode, mtime_ns, ctime_ns, ref, checked_ns FROM stats_before" : ""};
  CREATE TRIGGER stats_insert INSTEAD OF INSERT ON stats BEGIN
    ${before ? "DELETE FROM stats_before WHERE root=NEW.root AND path=NEW.path;" : ""}
    DELETE FROM clean_gone WHERE root=NEW.root AND path=NEW.path;
    DELETE FROM stat_rows WHERE root=NEW.root AND path=NEW.path;
    INSERT INTO stat_rows VALUES (NEW.root, NEW.path, NEW.dev, NEW.ino, NEW.size, NEW.mode, NEW.mtime_ns, NEW.ctime_ns, NEW.ref, NEW.checked_ns);
    ${OWN_ADD("NEW.root", "NEW.path").map((sql) => `${sql};`).join("\n    ")}
  END;
  CREATE TRIGGER stats_delete INSTEAD OF DELETE ON stats BEGIN
    ${before ? "DELETE FROM stats_before WHERE root=OLD.root AND path=OLD.path;" : ""}
    DELETE FROM stat_rows WHERE root=OLD.root AND path=OLD.path;
    ${OWN_DROP("OLD.root", "OLD.path")};
    INSERT OR IGNORE INTO clean_gone SELECT OLD.root, OLD.path WHERE EXISTS (${listed("OLD.root", "OLD.path")});
  END;
`

const COMMITS_VIEW = `
  CREATE VIEW commits AS
    SELECT root, oid, path, at, ${LINES} AS authors, ref FROM commit_runs
    UNION ALL SELECT root, oid, path, at, authors, ref FROM commits_before;
  CREATE TRIGGER commits_insert INSTEAD OF INSERT ON commits BEGIN
    DELETE FROM commit_runs WHERE root=NEW.root AND oid=NEW.oid AND path=NEW.path;
    DELETE FROM commits_before WHERE root=NEW.root AND oid=NEW.oid AND path=NEW.path;
    INSERT INTO commits_before (root, oid, path, at, authors, ref) VALUES (NEW.root, NEW.oid, NEW.path, NEW.at, NEW.authors, NEW.ref);
  END;
  CREATE TRIGGER commits_delete INSTEAD OF DELETE ON commits BEGIN
    DELETE FROM commit_runs WHERE root=OLD.root AND oid=OLD.oid AND path=OLD.path;
    DELETE FROM commits_before WHERE root=OLD.root AND oid=OLD.oid AND path=OLD.path;
  END;
`

/** `activity` as `MIGRATION` and the columns since make it, in their order, keyed by row number. */
const ACTIVITY_COLUMNS = "session, kind, id, thread, turn, checkout, cwd, label, named, record, started_at, ended_at, effects, status, run"
const ACTIVITY_ROWS = `
  CREATE TABLE activity_rows (
    session TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, thread TEXT NOT NULL, turn TEXT, checkout TEXT, cwd TEXT, label TEXT,
    named TEXT NOT NULL, record TEXT, started_at INTEGER NOT NULL, ended_at INTEGER, effects TEXT, status TEXT, run TEXT, PRIMARY KEY (session, kind, id)
  );
  ${["INSERT", "UPDATE"].map((event) => `CREATE TRIGGER activity_rows_${event.toLowerCase()} AFTER ${event} ON activity BEGIN
    DELETE FROM activity_rows WHERE session=NEW.session AND kind=NEW.kind AND id=NEW.id;
    INSERT INTO activity_rows (${ACTIVITY_COLUMNS}) SELECT ${ACTIVITY_COLUMNS} FROM activity WHERE session=NEW.session AND kind=NEW.kind AND id=NEW.id;
  END;`).join("\n")}
  CREATE TRIGGER activity_rows_delete AFTER DELETE ON activity BEGIN
    DELETE FROM activity_rows WHERE session=OLD.session AND kind=OLD.kind AND id=OLD.id;
  END;
`
/** `meta`'s key for how far `activity` is copied: every write since goes to both tables, by trigger, whoever makes it. */
const ACTIVITY_COPIED = "activity copied"

const PathRow = z.lazy(() => z.object({ path: z.string() }))
const RootRow = z.lazy(() => z.object({ root: z.string().nullable() }))
const RootCountRow = z.lazy(() => z.object({ root: z.string(), count: z.number().int() }))
const ListRow = z.lazy(() => z.object({ list: z.number().int() }))
const CommitRow = z.lazy(() => z.object({ root: z.string(), oid: z.string(), path: z.string(), at: z.number().int(), authors: z.instanceof(Uint8Array), ref: z.string().nullable() }))
const KeyRow = z.lazy(() => z.object({ session: z.string(), kind: z.string(), id: z.string() }))
const KeySchema = z.lazy(() => z.tuple([z.string(), z.string(), z.string()]))
const ValueRow = z.lazy(() => z.object({ value: z.string() }))
const SqlRow = z.lazy(() => z.object({ sql: z.string().nullable() }))

/** Commits whose lines are turned into runs in one step: each may carry thousands of lines. */
const COMMITS_A_STEP = 128
const ACTIVITY_A_STEP = 512

/** Who wrote each line, as runs: what `commit_runs` keeps. */
function runsOf(authors: Int32Array): string {
  const runs: [number, number][] = []
  for (const author of authors) {
    const last = runs.at(-1)
    if (last?.[0] === author) last[1]++
    else runs.push([author, 1])
  }
  return JSON.stringify(runs)
}

/** The content the stat cache keeps, without the view's walk of every path. */
export const PINNED_REFS = "SELECT ref FROM stat_rows WHERE ref IS NOT NULL UNION SELECT ref FROM stats_before WHERE ref IS NOT NULL"

/** Whether a journal has the views: an older build's, read before any newer one owned it, doesn't. */
export function laidOut(db: DatabaseSync): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='stats'").get() !== undefined
}

/**
 * Put the views in place of `stats` and `commits`, in one transaction that moves no row: the tables are renamed, and
 * read beneath the views until they're empty.
 */
export function layOut(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE")
  try {
    if (!laidOut(db)) db.exec(`${TABLES} ALTER TABLE stats RENAME TO stats_before; ALTER TABLE commits RENAME TO commits_before; ${statsView(true)} ${COMMITS_VIEW}`)
    db.exec("COMMIT")
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK")
    throw error
  }
}

/** The owner's reads and writes of the tables beneath the views, and the steps that empty the ones from before. */
export class JournalLayout {
  private readonly db: DatabaseSync
  private readonly statement: (sql: string) => StatementSync
  private readonly transaction: <T>(run: () => T) => T

  constructor(db: DatabaseSync, statement: (sql: string) => StatementSync, transaction: <T>(run: () => T) => T) {
    this.db = db
    this.statement = statement
    this.transaction = transaction
  }

  /** Whether a root's shared lists hold a path, whatever its own row says. */
  listed(root: string, path: string): boolean {
    return this.statement(listed("?1", "?2")).get(root, path) !== undefined
  }

  /** A path known to hold HEAD's content: in its root's lists already it needs no row. */
  forgetRow(root: string, path: string): void {
    this.statement("DELETE FROM stat_rows WHERE root=? AND path=?").run(root, path)
    this.statement("DELETE FROM clean_gone WHERE root=? AND path=?").run(root, path)
  }

  /** Keep a path's row, and its path in the root's own list when no shared one holds it. */
  saveRow(root: string, path: string, row: StatRow): void {
    this.statement("INSERT OR REPLACE INTO stat_rows (root, path, dev, ino, size, mode, mtime_ns, ctime_ns, ref, checked_ns) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(root, path, row.dev, row.ino, row.size, row.mode, row.mtimeNs, row.ctimeNs, row.ref, row.checkedNs)
    this.statement("DELETE FROM clean_gone WHERE root=? AND path=?").run(root, path)
    if (this.listed(root, path)) return
    for (const sql of OWN_ADD("?1", "?2")) this.statement(sql).run(root, path)
  }

  deleteStat(root: string, path: string): void {
    this.statement("DELETE FROM stat_rows WHERE root=? AND path=?").run(root, path)
    this.statement("DELETE FROM stats_before WHERE root=? AND path=?").run(root, path)
    this.statement(OWN_DROP("?1", "?2")).run(root, path)
    this.statement(`INSERT OR IGNORE INTO clean_gone SELECT ?1, ?2 WHERE EXISTS (${listed("?1", "?2")})`).run(root, path)
  }

  /** Every row of a root's stat cache, at once: not a row a path through the view's trigger. */
  dropRoot(root: string): void {
    this.statement(`DELETE FROM clean_paths WHERE list=${ownList("?")}`).run(root)
    for (const table of ["stat_rows", "stats_before", "clean_roots", "clean_gone"]) this.statement(`DELETE FROM ${table} WHERE root=?`).run(root)
  }

  /** Make `paths` the root's clean files, by lists other roots may share, and the rest it has rows of its own list, in the caller's transaction. */
  setClean(root: string, paths: Iterable<string>): void {
    const folders = new Map<string, string[]>()
    for (const path of paths) {
      const folder = folderOf(path)
      const held = folders.get(folder)
      if (held) held.push(path)
      else folders.set(folder, [path])
    }
    const wanted = new Set<number>()
    for (const [folder, names] of folders) wanted.add(this.listOf(folder, names.sort()))
    const had = new Set(this.statement("SELECT list FROM clean_roots WHERE root=?").all(root).map((row) => ListRow.parse(row).list))
    for (const list of had) if (!wanted.has(list)) this.statement("DELETE FROM clean_roots WHERE root=? AND list=?").run(root, list)
    for (const list of wanted) if (!had.has(list)) this.statement("INSERT INTO clean_roots (root, list) VALUES (?, ?)").run(root, list)
    this.statement("DELETE FROM clean_gone WHERE root=?").run(root)
    this.statement("DELETE FROM stat_rows WHERE root=? AND ref IS NULL").run(root)
    this.statement(`DELETE FROM clean_paths WHERE list=${ownList("?")}`).run(root)
    if (!this.statement("SELECT 1 FROM stat_rows WHERE root=? LIMIT 1").get(root)) return
    this.statement(`INSERT OR IGNORE INTO clean_lists (folder, hash, paths) VALUES ('${OWN_FOLDER}', ${ownHash("?")}, 0)`).run(root)
    this.statement(`INSERT INTO clean_roots (root, list) SELECT ?1, ${ownList("?1")}`).run(root)
    this.statement(`INSERT INTO clean_paths (list, path) SELECT ${ownList("?1")}, path FROM stat_rows WHERE root=?1`).run(root)
  }

  private listOf(folder: string, paths: readonly string[]): number {
    const hash = createHash("sha256").update(paths.join("\0")).digest()
    const known = this.statement("SELECT list FROM clean_lists WHERE hash=?").get(hash)
    if (known) return ListRow.parse(known).list
    const list = Number(this.statement("INSERT INTO clean_lists (folder, hash, paths) VALUES (?, ?, ?)").run(folder, hash, paths.length).lastInsertRowid)
    const put = this.statement("INSERT INTO clean_paths (list, path) VALUES (?, ?)")
    for (const path of paths) put.run(list, path)
    return list
  }

  /** Put a root's clean files into its lists: its rows from before, and the ones changed since its lists were made. */
  fold(root: string): void {
    const loose = this.statement(`SELECT EXISTS (SELECT 1 FROM stats_before WHERE root=?1) OR EXISTS (SELECT 1 FROM clean_gone WHERE root=?1)
      OR EXISTS (SELECT 1 FROM stat_rows WHERE root=?1 AND ref IS NULL) AS count, ?1 AS root`).get(root)
    if (!RootCountRow.parse(loose).count) return
    this.transaction(() => {
      const clean = this.statement("SELECT path FROM stats WHERE root=? AND ref IS NULL").all(root).map((row) => PathRow.parse(row).path)
      this.statement("INSERT OR IGNORE INTO stat_rows SELECT * FROM stats_before WHERE root=? AND ref IS NOT NULL").run(root)
      this.statement("DELETE FROM stats_before WHERE root=?").run(root)
      this.setClean(root, clean)
    })
  }

  saveCommit(commit: { root: string; oid: string; path: string; at: number; authors: Int32Array; ref: string }): void {
    this.statement("DELETE FROM commits_before WHERE root=? AND oid=? AND path=?").run(commit.root, commit.oid, commit.path)
    this.statement("INSERT OR REPLACE INTO commit_runs (root, oid, path, at, runs, ref) VALUES (?, ?, ?, ?, ?, ?)")
      .run(commit.root, commit.oid, commit.path, commit.at, runsOf(commit.authors), commit.ref)
  }

  /** How many paths each root's stat cache holds, from the lists' own counts. */
  counts(): Map<string, number> {
    const out = new Map<string, number>()
    const add = (sql: string) => {
      for (const row of this.statement(sql).all()) {
        const { root, count } = RootCountRow.parse(row)
        out.set(root, (out.get(root) ?? 0) + count)
      }
    }
    add(`SELECT c.root, sum(CASE l.folder WHEN '${OWN_FOLDER}' THEN (SELECT count(*) FROM clean_paths p WHERE p.list=l.list) ELSE l.paths END) AS count
      FROM clean_roots c CROSS JOIN clean_lists l ON l.list=c.list GROUP BY c.root`)
    add("SELECT root, -count(*) AS count FROM clean_gone GROUP BY root")
    add("SELECT root, count(*) AS count FROM stats_before GROUP BY root")
    return out
  }

  /** The first root after `after` anything of the stat cache names. */
  nextRoot(after: string): string | undefined {
    return RootRow.parse(this.statement(`SELECT min(root) AS root FROM (${["stat_rows", "stats_before", "clean_roots", "clean_gone"].map((table) => `SELECT min(root) AS root FROM ${table} WHERE root > ?1`).join(" UNION ALL ")})`).get(after)).root ?? undefined
  }

  /** Drop lists no root names any more; how many. */
  dropUnusedLists(limit: number): number {
    const unused = this.statement("SELECT list FROM clean_lists EXCEPT SELECT list FROM clean_roots LIMIT ?").all(limit).map((row) => ListRow.parse(row).list)
    if (!unused.length) return 0
    this.transaction(() => {
      for (const list of unused) {
        this.statement("DELETE FROM clean_paths WHERE list=?").run(list)
        this.statement("DELETE FROM clean_lists WHERE list=?").run(list)
      }
    })
    return unused.length
  }

  /** Move the next few rows out of the tables from before; true once there are none. Each step is one short transaction. */
  step(recreate: () => void): boolean {
    const root = RootRow.parse(this.statement("SELECT min(root) AS root FROM stats_before").get()).root
    if (root !== null) {
      if (this.statement("SELECT 1 FROM roots WHERE id=? AND active=1").get(root)) this.fold(root)
      else this.transaction(() => this.statement("DELETE FROM stats_before WHERE root=?").run(root))
      return false
    }
    if (this.beside()) {
      this.transaction(() => this.db.exec(`DROP VIEW stats; ${statsView(false)}`))
      return false
    }
    return this.commitStep() && this.activityStep(recreate)
  }

  /** Whether `stats` still reads the table from before. */
  private beside(): boolean {
    return /stats_before/.test(SqlRow.parse(this.statement("SELECT sql FROM sqlite_master WHERE type='view' AND name='stats'").get()).sql ?? "")
  }

  private commitStep(): boolean {
    const rows = this.statement("SELECT root, oid, path, at, authors, ref FROM commits_before LIMIT ?").all(COMMITS_A_STEP).map((row) => CommitRow.parse(row))
    if (!rows.length) return true
    this.transaction(() => {
      for (const row of rows) {
        const { authors } = row
        const lines = new Int32Array(authors.buffer.slice(authors.byteOffset, authors.byteOffset + authors.byteLength))
        this.statement("INSERT OR REPLACE INTO commit_runs (root, oid, path, at, runs, ref) VALUES (?, ?, ?, ?, ?, ?)").run(row.root, row.oid, row.path, row.at, runsOf(lines), row.ref)
        this.statement("DELETE FROM commits_before WHERE root=? AND oid=? AND path=?").run(row.root, row.oid, row.path)
      }
    })
    return false
  }

  /** The next rows of `activity` into the table that replaces it, then that table in its place, then the old one's rows away. */
  private activityStep(recreate: () => void): boolean {
    const table = (name: string) => {
      const row = this.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(name)
      return row ? SqlRow.parse(row).sql ?? "" : undefined
    }
    if (table("activity_before") !== undefined) {
      const dropped = this.transaction(() => Number(this.statement("DELETE FROM activity_before WHERE (session, kind, id) IN (SELECT session, kind, id FROM activity_before LIMIT ?)").run(ACTIVITY_A_STEP).changes))
      if (!dropped) this.transaction(() => this.db.exec("DROP TABLE activity_before"))
      return false
    }
    if (!/WITHOUT\s+ROWID/i.test(table("activity") ?? "")) return true
    if (table("activity_rows") === undefined) {
      this.transaction(() => {
        this.db.exec(ACTIVITY_ROWS)
        this.statement("DELETE FROM meta WHERE key=?").run(ACTIVITY_COPIED)
      })
    }
    const copied = this.statement("SELECT value FROM meta WHERE key=?").get(ACTIVITY_COPIED)
    const after = copied ? KeySchema.parse(JSON.parse(ValueRow.parse(copied).value)) : ["", "", ""]
    return this.transaction(() => {
      const last = this.statement("SELECT session, kind, id FROM (SELECT session, kind, id FROM activity WHERE (session, kind, id) > (?, ?, ?) ORDER BY session, kind, id LIMIT ?) ORDER BY session DESC, kind DESC, id DESC LIMIT 1")
        .get(...after, ACTIVITY_A_STEP)
      if (last) {
        const { session, kind, id } = KeyRow.parse(last)
        this.statement(`INSERT INTO activity_rows (${ACTIVITY_COLUMNS}) SELECT ${ACTIVITY_COLUMNS} FROM activity
          WHERE (session, kind, id) > (?, ?, ?) AND (session, kind, id) <= (?, ?, ?) ORDER BY session, kind, id ON CONFLICT DO NOTHING`).run(...after, session, kind, id)
        this.statement("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(ACTIVITY_COPIED, JSON.stringify([session, kind, id]))
        return false
      }
      // A trigger follows its table's new name, so each goes first; `recreate` makes the journal's own again, and its indexes.
      const triggers = this.db.prepare("SELECT name AS path FROM sqlite_master WHERE type='trigger' AND tbl_name='activity'").all().map((row) => PathRow.parse(row).path)
      const indexes = this.db.prepare("SELECT name AS path FROM sqlite_master WHERE type='index' AND tbl_name='activity' AND sql IS NOT NULL").all().map((row) => PathRow.parse(row).path)
      this.db.exec([...triggers.map((name) => `DROP TRIGGER ${name};`), ...indexes.map((name) => `DROP INDEX ${name};`)].join(""))
      this.db.exec("ALTER TABLE activity RENAME TO activity_before; ALTER TABLE activity_rows RENAME TO activity;")
      this.statement("DELETE FROM meta WHERE key=?").run(ACTIVITY_COPIED)
      recreate()
      return false
    })
  }
}
