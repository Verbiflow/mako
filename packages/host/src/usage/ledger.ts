import { DatabaseSync } from "node:sqlite"
import type { JsonValue } from "../contracts/json.js"
import type { MovedSessions } from "./moved-sessions.js"
import { DAYS, type UsageEvent } from "./scan.js"
import { isBillingUnit } from "../contracts/usage-ledger.js"

/** Where a file's last read stopped, and the reader's state there. */
export interface FileCursor {
  offset: number
  state: JsonValue
  /** Why part of the file was left unread; kept while the file is in the window. */
  unread?: string
}

/** The reader of Mako's own journals, which counts a harness only while the harness's own store keeps no counts. */
export const JOURNALS = "Mako journals"

/**
 * What harnesses' records said they spent, kept between summaries: each file
 * is read from where its last read stopped and each store from its own
 * cursor, so a summary costs what was written since the last one. Events
 * older than the window are dropped; a file's events stay after it is gone.
 * Each event keeps the reader that wrote it, so a harness that gains its own
 * history drops what Mako's journals measured of it, never counting a call
 * twice.
 */
/** A kept call as the summary reads it (`UsageLedger.events`): a `UsageEvent` with its time in epoch ms. */
export type LedgerEvent = Omit<UsageEvent, "key" | "session" | "timestamp"> & { at: number }

export class UsageLedger {
  /** Bump when a reader or this schema changes what a record counts as: an older ledger is dropped and every file read again. */
  static readonly VERSION = 6

  private readonly db: DatabaseSync
  private queue: Promise<unknown> = Promise.resolve()

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA journal_size_limit = 4194304;
      PRAGMA synchronous = NORMAL;
    `)
    const version = Number(this.db.prepare("PRAGMA user_version").get()?.user_version)
    if (version === 4) this.fromVersion4()
    else if (version === 5) this.fromVersion5()
    else if (version !== UsageLedger.VERSION) {
      this.db.exec(`
        DROP TABLE IF EXISTS files; DROP TABLE IF EXISTS stores; DROP TABLE IF EXISTS events; DROP TABLE IF EXISTS sessions; DROP TABLE IF EXISTS billed; DROP TABLE IF EXISTS kept; DROP TABLE IF EXISTS cache_facts;
        PRAGMA user_version = ${UsageLedger.VERSION};
      `)
    }
    this.addBilling()
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS files (source TEXT NOT NULL, identity TEXT NOT NULL, offset INTEGER NOT NULL, state TEXT NOT NULL, unread TEXT, PRIMARY KEY (source, identity));
      CREATE TABLE IF NOT EXISTS stores (source TEXT NOT NULL, id TEXT NOT NULL, cursor REAL NOT NULL, PRIMARY KEY (source, id));
      CREATE TABLE IF NOT EXISTS events (
        key TEXT PRIMARY KEY, source TEXT NOT NULL, session TEXT NOT NULL, at INTEGER NOT NULL, model TEXT NOT NULL, cwd TEXT NOT NULL,
        input INTEGER NOT NULL, output INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, cache_write_1h INTEGER NOT NULL, cost REAL, summed INTEGER NOT NULL,
        incomplete INTEGER NOT NULL, estimate REAL, price_table TEXT, fast INTEGER NOT NULL DEFAULT 0, reader TEXT
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS cache_facts (key TEXT PRIMARY KEY, reads INTEGER, writes INTEGER, revision REAL) WITHOUT ROWID;
      CREATE TRIGGER IF NOT EXISTS forget_cache AFTER DELETE ON events BEGIN DELETE FROM cache_facts WHERE key = OLD.key; END;
      CREATE INDEX IF NOT EXISTS events_at ON events (at);
      CREATE TABLE IF NOT EXISTS sessions (source TEXT NOT NULL, session TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (source, session)) WITHOUT ROWID;
    `)
    this.keepDays()
  }

  /**
   * A version 4 ledger kept no reader, and holds what Mako's journals
   * measured of Cursor before Cursor's own history was read, beside the same
   * runs from Cursor's store. Its events are kept, since the files of some
   * are gone; the journals' are told apart by their keys (`<source>:<conversation>:<request>`
   * on a turn's sum), and the next summary drops those of a harness that has a history.
   * Every file is read again, so a call made in fast mode, which version 4
   * didn't mark, merges into its event marked.
   */
  private fromVersion4(): void {
    this.transaction(() => {
      this.db.exec(`
        ALTER TABLE events ADD COLUMN fast INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE events ADD COLUMN reader TEXT;
        UPDATE events SET reader = '${JOURNALS}' WHERE summed = 1 AND key GLOB source || ':????????-????-????-????-????????????:*';
        DELETE FROM files;
        DELETE FROM stores;
        PRAGMA user_version = ${UsageLedger.VERSION};
      `)
    })
  }

  /**
   * A version 5 ledger may hold a call of a store whose first row named no
   * model (Antigravity's step, before its generation), kept as "unknown":
   * every store is read again, and a key read again with its model takes it.
   */
  private fromVersion5(): void {
    this.db.exec(`DELETE FROM stores; PRAGMA user_version = ${UsageLedger.VERSION};`)
  }

  /**
   * How many days the ledger holds, in a table of its own that a build from before it never reads, so a longer window
   * needs no new version (which would have an older build drop the ledger, and with it the spend of files since
   * deleted). A ledger that held fewer days than `DAYS` keeps its events and reads every file and store again from its
   * start, once: a file read since holds calls from before the shorter window that it dropped, and a store's cursor
   * stood past them. Read again, each call's key merges into the event it already has, so nothing counts twice, and that
   * first summary takes as long as one on a new Mac.
   *
   * A build from before keeps 30 days and drops what's older when it summarizes; a trigger left in the ledger notes that
   * (a call of a harness's own store gone from well inside `DAYS`, which only that does), so this build reads every
   * file again once more and gets those calls back. Mako's journals' calls also go when a harness gains its own history
   * (`keepRecorded`), so they never note it.
   */
  private keepDays(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kept (id INTEGER PRIMARY KEY CHECK (id = 1), days INTEGER NOT NULL);
      CREATE TRIGGER IF NOT EXISTS kept_cut AFTER DELETE ON events
        WHEN OLD.at > (CAST(strftime('%s', 'now') AS INTEGER) - ${DAYS - 5} * 86400) * 1000 AND OLD.reader IS NOT '${JOURNALS}'
        BEGIN UPDATE kept SET days = 0; END;
    `)
    const days = Number(this.db.prepare("SELECT days FROM kept WHERE id = 1").get()?.days ?? 0)
    if (days >= DAYS) return
    this.transaction(() => {
      this.db.exec(`DELETE FROM files; DELETE FROM stores; INSERT INTO kept VALUES (1, ${DAYS}) ON CONFLICT (id) DO UPDATE SET days = excluded.days;`)
    })
  }

  /**
   * What a harness billed an event in a unit of its own (Devin's credits) is
   * kept in a table of its own, beside `events` rather than in it: a build
   * from before it inserts into `events` by position and reads the ledger at
   * the same version, never seeing this table. A ledger without it is read
   * again from every store, so calls already in it get their bill.
   */
  private addBilling(): void {
    const had = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'billed'").get()
    this.db.exec("CREATE TABLE IF NOT EXISTS billed (key TEXT PRIMARY KEY, unit TEXT NOT NULL, amount REAL NOT NULL) WITHOUT ROWID")
    if (!had) this.db.exec("DROP TABLE IF EXISTS stores")
  }

  /** Runs summaries one at a time: two reads of one file must not race on its cursor. */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work)
    this.queue = run.catch(() => undefined)
    return run
  }

  /** A file's cursor by its identity on disk, wherever it has moved since. */
  cursor(source: string, identity: string): FileCursor | undefined {
    const row = this.db.prepare("SELECT offset, state, unread FROM files WHERE source = ? AND identity = ?").get(source, identity)
    if (!row) return undefined
    const state: JsonValue = JSON.parse(String(row.state))
    const cursor: FileCursor = { offset: Number(row.offset), state }
    if (row.unread !== null) cursor.unread = String(row.unread)
    return cursor
  }

  /** Records a file's events and where its read stopped, together. */
  advance(source: string, identity: string, cursor: FileCursor, events: readonly UsageEvent[]): void {
    this.transaction(() => {
      this.insert(source, events)
      this.db.prepare("INSERT OR REPLACE INTO files VALUES (?, ?, ?, ?, ?)")
        .run(source, identity, cursor.offset, JSON.stringify(cursor.state), cursor.unread ?? null)
    })
  }

  /** Files in the window with records left unread. */
  unreadFiles(): number {
    return Number(this.db.prepare("SELECT count(*) AS count FROM files WHERE unread IS NOT NULL").get()?.count ?? 0)
  }

  /** Forgets cursors of a source's files not seen in this summary: gone, or untouched for the whole window. */
  keepFiles(source: string, identities: ReadonlySet<string>): void {
    const rows = this.db.prepare("SELECT identity FROM files WHERE source = ?").all(source)
    const forget = this.db.prepare("DELETE FROM files WHERE source = ? AND identity = ?")
    this.transaction(() => {
      for (const row of rows) if (!identities.has(String(row.identity))) forget.run(source, String(row.identity))
    })
  }

  /**
   * Drops what Mako's journals measured of every harness but `recorded`, the
   * labels whose own stores keep no counts: another harness's calls are its
   * history's to count. A session left with no call goes with them.
   */
  keepRecorded(recorded: ReadonlySet<string>): void {
    const labels = JSON.stringify([...recorded])
    const stale = `reader = '${JOURNALS}' AND source NOT IN (SELECT value FROM json_each(?))`
    // Found in one pass over the events, and almost always none: asking each session about every event took seconds.
    const sessions = this.db.prepare(`SELECT DISTINCT source, session FROM events WHERE ${stale}`).all(labels)
    if (!sessions.length) return
    const left = this.db.prepare("SELECT 1 FROM events WHERE source = ? AND session = ? LIMIT 1")
    const forget = this.db.prepare("DELETE FROM sessions WHERE source = ? AND session = ?")
    this.transaction(() => {
      this.db.prepare(`DELETE FROM events WHERE ${stale}`).run(labels)
      for (const { source, session } of sessions)
        if (!left.get(String(source), String(session))) forget.run(String(source), String(session))
    })
  }

  storeCursor(source: string, id: string): number | undefined {
    const row = this.db.prepare("SELECT cursor FROM stores WHERE source = ? AND id = ?").get(source, id)
    return row ? Number(row.cursor) : undefined
  }

  advanceStore(source: string, id: string, cursor: number | undefined, events: readonly UsageEvent[]): void {
    this.transaction(() => {
      this.insert(source, events)
      if (cursor === undefined) this.db.prepare("DELETE FROM stores WHERE source = ? AND id = ?").run(source, id)
      else this.db.prepare("INSERT OR REPLACE INTO stores VALUES (?, ?, ?)").run(source, id, cursor)
    })
  }

  /** Drops events before `since`; the window only moves forward. */
  forgetBefore(since: number): void {
    this.db.prepare("DELETE FROM events WHERE at < ?").run(since)
    this.db.prepare("DELETE FROM sessions WHERE at < ?").run(since)
    // Bills of events gone, here or by `keepRecorded`, or dropped by a build that doesn't know them.
    this.db.exec("DELETE FROM billed WHERE key NOT IN (SELECT key FROM events)")
  }

  /**
   * Each session with a call at or after `since`, by its source and its last
   * call, a fork's copy of its parent's calls included; Mako's helper runs
   * are no session.
   */
  *sessions(since: number, moved: MovedSessions): Generator<{ source: string; at: number }> {
    for (const row of this.db.prepare("SELECT source, session, at FROM sessions WHERE at >= ? AND session NOT LIKE 'helper:%'").iterate(since)) {
      const source = String(row.source)
      // A return may have added a later call from elsewhere. Count this Session at its last local call instead.
      const session = moved.get(source)?.get(String(row.session))
      const at = session ? session.lastHere : Number(row.at)
      if (at !== undefined) yield { source, at }
    }
  }

  /** Oldest first. Leave copied events in the ledger so a handoff learned after a scan needs no rescan. */
  *events(since: number, moved: MovedSessions = new Map()): Generator<LedgerEvent> {
    const query = `SELECT source, ${moved.size ? "session," : ""} at, model, cwd, input, output, cache_read, cache_write, cache_write_1h, cost, summed, fast, incomplete, estimate, price_table, reads, writes, billed.unit AS billed_unit, billed.amount AS billed_amount FROM events LEFT JOIN billed USING (key) LEFT JOIN cache_facts USING (key) WHERE at >= ? ORDER BY at`
    for (const row of this.db.prepare(query).iterate(since)) {
      const source = String(row.source)
      const at = Number(row.at)
      const session = moved.get(source)?.get(String(row.session))
      if (session) {
        if (session.away.some((span) => at > span.after && at <= span.through)) continue
        session.lastHere = at
      }
      const event: LedgerEvent = {
        source,
        at,
        model: String(row.model),
        cwd: String(row.cwd),
        input: Number(row.input),
        output: Number(row.output),
        cacheRead: Number(row.cache_read),
        cacheWrite: Number(row.cache_write),
      }
      if (row.reads) event.readKnown = true
      if (row.writes) event.writeKnown = true
      if (row.cache_write_1h) event.cacheWrite1h = Number(row.cache_write_1h)
      if (row.summed) event.summed = true
      if (row.fast) event.fast = true
      if (row.incomplete) event.incomplete = true
      if (row.cost !== null) event.reportedCost = Number(row.cost)
      if (row.estimate !== null && row.price_table !== null) event.estimate = { amount: Number(row.estimate), currency: "USD", table: String(row.price_table) }
      if (row.billed_unit !== null) {
        const unit = String(row.billed_unit)
        if (isBillingUnit(unit)) event.billed = { amount: Number(row.billed_amount), unit }
      }
      yield event
    }
  }

  close(): void {
    this.db.close()
  }

  /**
   * Keep the input split from one observation. Combining maxima double counts tokens when a store first
   * reports total input and later identifies the cached part. A revision orders corrections in mutable stores.
   * For unordered forks or streams, prefer more input, then a more detailed split of the same input.
   * Only explicit zeroes and revisions need a side row. Older builds insert into events by position.
   */
  private insert(reader: string, events: readonly UsageEvent[]): void {
    if (!events.length) return
    const insert = this.db.prepare("INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING")
    const previous = this.db.prepare("SELECT input, cache_read, cache_write, cache_write_1h, reads, writes, revision FROM events LEFT JOIN cache_facts USING (key) WHERE key = ?")
    const update = this.db.prepare(`
      UPDATE events SET input = ?, cache_read = ?, cache_write = ?, cache_write_1h = ?,
        output = CASE WHEN ? THEN ? ELSE max(output, ?) END,
        incomplete = max(incomplete, ?), fast = max(fast, ?),
        cost = CASE WHEN ? THEN ? ELSE coalesce(max(cost, ?), cost, ?) END,
        estimate = coalesce(estimate, ?), price_table = coalesce(price_table, ?),
        model = CASE WHEN model = 'unknown' THEN ? ELSE model END
      WHERE key = ?
    `)
    const facts = this.db.prepare("INSERT OR REPLACE INTO cache_facts VALUES (?, ?, ?, ?)")
    const clear = this.db.prepare("DELETE FROM cache_facts WHERE key = ?")
    const session = this.db.prepare("INSERT INTO sessions VALUES (?, ?, ?) ON CONFLICT (source, session) DO UPDATE SET at = max(at, excluded.at)")
    const billed = this.db.prepare("INSERT INTO billed VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET unit = excluded.unit, amount = max(amount, excluded.amount)")
    for (const event of events) {
      const at = Date.parse(event.timestamp)
      if (Number.isNaN(at)) continue
      const { changes } = insert.run(
        event.key, event.source, event.session, at, event.model, event.cwd,
        event.input, event.output, event.cacheRead, event.cacheWrite, event.cacheWrite1h ?? 0, event.reportedCost ?? null, event.summed ? 1 : 0,
        event.incomplete ? 1 : 0, event.estimate?.amount ?? null, event.estimate?.table ?? null, event.fast ? 1 : 0, reader
      )
      session.run(event.source, event.session, at)
      const revision = event.revision !== undefined && Number.isFinite(event.revision) ? event.revision : null
      let reads = event.cacheRead === 0 && event.readKnown
      let writes = event.cacheWrite === 0 && event.writeKnown
      if (!changes) {
        const row = previous.get(event.key)!
        if (row.revision !== null && (revision === null || revision < Number(row.revision))) continue
        const corrected = revision !== null && (row.revision === null || revision > Number(row.revision))
        const cached = event.cacheRead + event.cacheWrite
        const oldCached = Number(row.cache_read) + Number(row.cache_write)
        const growth = event.input + cached - (Number(row.input) + oldCached)
        const same = growth === 0 && cached === oldCached && event.cacheRead === row.cache_read
        const replace = corrected || growth > 0 || (growth === 0 && (cached > oldCached ||
          (cached === oldCached && event.cacheRead > Number(row.cache_read)) ||
          (same && (event.cacheWrite1h ?? 0) >= Number(row.cache_write_1h))))
        const cost = event.reportedCost ?? null
        update.run(
          replace ? event.input : Number(row.input), replace ? event.cacheRead : Number(row.cache_read),
          replace ? event.cacheWrite : Number(row.cache_write), replace ? event.cacheWrite1h ?? 0 : Number(row.cache_write_1h),
          Number(corrected), event.output, event.output, Number(!!event.incomplete), Number(!!event.fast),
          Number(corrected), cost, cost, cost, event.estimate?.amount ?? null, event.estimate?.table ?? null, event.model, event.key
        )
        if (!corrected && same) {
          reads ||= !!row.reads
          writes ||= !!row.writes
        } else if (!replace) {
          reads = !!row.reads
          writes = !!row.writes
        }
        if (!reads && !writes && revision === null && (row.reads || row.writes)) clear.run(event.key)
      }
      if (reads || writes || revision !== null) facts.run(event.key, Number(!!reads), Number(!!writes), revision)
      if (event.billed) billed.run(event.key, event.billed.unit, event.billed.amount)
    }
  }

  private transaction(work: () => void): void {
    this.db.exec("BEGIN")
    try {
      work()
      this.db.exec("COMMIT")
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
  }
}
