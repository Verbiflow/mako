import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite"
import { z } from "zod"
import {
  THREAD_INDEX_HITS,
  THREAD_INDEX_TEXT_CHARS,
  type ThreadIndexAnswer,
  type ThreadIndexHit,
  type ThreadIndexOlder,
  type ThreadIndexOrigin,
  type ThreadIndexPage,
  type ThreadIndexQuery,
  type ThreadIndexState,
} from "../contracts/thread-index.js"

/**
 * The Thread index's file (`docs/thread-index.md`): a row a Thread and an FTS5 table over its title and its sources'
 * excerpts. Only the index's worker opens it (`thread-index-worker.ts`), so a write or a search never holds the host's
 * thread. Nothing in it is a record of its own: it's a projection of the journals, the Thread store, the catalog and the
 * account, and a file deleted or of an older shape is built again from them.
 */
const SCHEMA = 1
/** A Thread's FTS body, all its sources together: an Apex with many conversations keeps a little of each. */
const BODY_CHARS = THREAD_INDEX_TEXT_CHARS * 2
/** Candidates a search ranks by recency as well as by match, before it pages. */
const RANKED = 400
/** A week, in ms: how fast recency's share of a hit's score falls. */
const RECENCY_MS = 14 * 24 * 60 * 60 * 1000

/** A change to one Thread's row: fields left out keep what the row had. */
export interface ThreadIndexPatch {
  thread: string
  /** The Thread's own name, as the Thread store holds it: the person's or the one Mako generated. */
  title?: string | null
  /** A session's title, which a Thread without a name of its own is shown by. */
  label?: string | null
  folder?: string | null
  project?: string | null
  device?: string | null
  harness?: string | null
  parent?: string | null
  createdAt?: number
  activityAt?: number
  state?: ThreadIndexState
  archived?: boolean
  path?: string | null
  conversation?: string | null
  origin: ThreadIndexOrigin
}

const RowSchema = z.lazy(() => z.object({
  id: z.number().int(), thread: z.string(), title: z.string().nullable(), label: z.string().nullable(), folder: z.string().nullable(), project: z.string().nullable(),
  device: z.string().nullable(), harness: z.string().nullable(), parent: z.string().nullable(), created: z.number().nullable(),
  activity: z.number(), state: z.enum(["hot", "cold", "remote"]), archived: z.number(), path: z.string().nullable(),
  conversation: z.string().nullable(), origin: z.enum(["local", "listing", "inventory", "cloud"]),
}))
type Row = z.infer<typeof RowSchema>
/** A hit with the journal its body is in, which opening it needs and a search surface doesn't. */
export type IndexedThread = ThreadIndexHit & { conversation?: string }
const RankedSchema = z.lazy(() => RowSchema.and(z.object({ rank: z.number(), snip: z.string().nullable() })))
const CountSchema = z.lazy(() => z.object({ count: z.number().int() }))
const TextSchema = z.lazy(() => z.object({ key: z.string(), version: z.string(), text: z.string() }))
const ValueSchema = z.lazy(() => z.object({ value: z.string() }))
const VersionSchema = z.lazy(() => z.object({ version: z.string() }))
const KeyVersionSchema = z.lazy(() => z.object({ key: z.string(), version: z.string() }))
const StoredExcerptSchema = z.lazy(() => z.object({ thread: z.string(), version: z.string(), same: z.number() }))
const ThreadSchema = z.lazy(() => z.object({ thread: z.string() }))
const UnplacedSchema = z.lazy(() => z.object({ thread: z.string(), path: z.string() }))
const UserVersionSchema = z.lazy(() => z.object({ user_version: z.number() }))

const COLUMNS = "t.id, t.thread, t.title, t.label, t.folder, t.project, t.device, t.harness, t.parent, t.created, t.activity, t.state, t.archived, t.path, t.conversation, t.origin"

/** A remote row never replaces what this device holds of the same Thread. */
const LOCAL: ReadonlySet<ThreadIndexOrigin> = new Set(["local"])

/**
 * What was typed, as an FTS5 query: each word a phrase of its tokens, the last token a prefix (it may still be typed),
 * all of them required. A quoted run is one phrase. Undefined when nothing in it is a token.
 */
export function ftsQuery(query: string): string | undefined {
  const terms: string[] = []
  for (const match of query.matchAll(/"([^"]*)"?|(\S+)/g)) {
    const tokens = (match[1] ?? match[2] ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu)
    if (tokens?.length) terms.push(`"${tokens.join(" ")}"*`)
  }
  return terms.length ? terms.join(" AND ") : undefined
}

function like(value: string): string {
  return `%${value.replace(/[\\%_]/g, (found) => `\\${found}`)}%`
}

function hitOf(row: Row, snippet?: string | null): ThreadIndexHit {
  return {
    thread: row.thread,
    ...(row.title ?? row.label) && { title: row.title ?? row.label ?? undefined },
    ...row.folder && { folder: row.folder },
    ...row.project && { project: row.project },
    ...row.device && { device: row.device },
    ...row.harness && { harness: row.harness },
    ...row.parent && { parent: row.parent },
    ...row.created !== null && { createdAt: row.created },
    activityAt: row.activity,
    state: row.state,
    ...row.archived && { archived: true as const },
    ...row.path && { path: row.path },
    ...snippet?.trim() && { snippet: snippet.trim() },
  }
}

export class ThreadIndexStore {
  readonly db: DatabaseSync
  readonly #statements = new Map<string, StatementSync>()

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path, { timeout: 2_000 })
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY")
    const version = UserVersionSchema.safeParse(this.db.prepare("PRAGMA user_version").get()).data?.user_version ?? 0
    // An index of another shape is a projection like any other: built again from its sources, never migrated.
    if (version !== SCHEMA) this.db.exec("DROP TABLE IF EXISTS threads; DROP TABLE IF EXISTS texts; DROP TABLE IF EXISTS search; DROP TABLE IF EXISTS meta")
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS threads (
        id INTEGER PRIMARY KEY, thread TEXT NOT NULL UNIQUE, title TEXT, label TEXT, folder TEXT, project TEXT, device TEXT, harness TEXT,
        parent TEXT, created INTEGER, activity INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
        path TEXT, conversation TEXT, origin TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS threads_activity ON threads(activity);
      CREATE INDEX IF NOT EXISTS threads_path ON threads(path) WHERE path IS NOT NULL;
      CREATE TABLE IF NOT EXISTS texts (key TEXT PRIMARY KEY, thread TEXT NOT NULL, version TEXT NOT NULL, text TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS texts_thread ON texts(thread);
      CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(title, body, tokenize = 'unicode61 remove_diacritics 2');
      PRAGMA user_version = ${SCHEMA};`)
  }

  close(): void {
    this.db.close()
  }

  #sql(text: string): StatementSync {
    let statement = this.#statements.get(text)
    if (!statement) {
      statement = this.db.prepare(text)
      this.#statements.set(text, statement)
    }
    return statement
  }

  /** `work` in one transaction: a batch of rows is one commit, and a reader never sees half of it. */
  write<T>(work: () => T): T {
    if (this.db.isTransaction) return work()
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const done = work()
      this.db.exec("COMMIT")
      return done
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK")
      throw error
    }
  }

  meta(key: string): string | undefined {
    return ValueSchema.safeParse(this.#sql("SELECT value FROM meta WHERE key = ?").get(key)).data?.value
  }

  setMeta(key: string, value: string): void {
    this.#sql("INSERT INTO meta VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value)
  }

  #row(thread: string): Row | undefined {
    return RowSchema.safeParse(this.#sql(`SELECT ${COLUMNS} FROM threads t WHERE thread = ?`).get(thread)).data
  }

  /** The FTS row of `thread` again, from its title and every source's excerpt. */
  #reindex(row: Row): void {
    const texts = this.#sql("SELECT key, version, text FROM texts WHERE thread = ? ORDER BY key").all(row.thread).map((each) => TextSchema.parse(each))
    let body = texts.map((each) => each.text).join("\n")
    if (body.length > BODY_CHARS) body = body.slice(0, BODY_CHARS)
    this.#sql("DELETE FROM search WHERE rowid = ?").run(row.id)
    this.#sql("INSERT INTO search (rowid, title, body) VALUES (?, ?, ?)").run(row.id, [row.title, row.label].filter(Boolean).join("\n"), body)
  }

  /** Each patch merged into its Thread's row; returns how many rows changed. */
  upsert(patches: readonly ThreadIndexPatch[]): number {
    return this.write(() => {
      let changed = 0
      for (const patch of patches) if (this.#apply(patch)) changed += 1
      return changed
    })
  }

  #apply(patch: ThreadIndexPatch): boolean {
    const held = this.#row(patch.thread)
    // What the account says of a Thread this device holds adds nothing: the local row is the fresher one.
    if (held && LOCAL.has(held.origin) && !LOCAL.has(patch.origin)) return false
    const pick = <T>(next: T | null | undefined, kept: T | null): T | null => next === undefined ? kept : next
    // A Thread's sessions each say where they are; the newest one's word is the Thread's, whichever comes first.
    const older = held !== undefined && held.path !== null && patch.path !== undefined && (patch.activityAt ?? 0) < held.activity
    // Records gone cold don't make a Thread cold while its journal, its own copy, is here.
    const state = older ? undefined : patch.state === "cold" && held?.conversation ? "hot" : patch.state
    const row: Omit<Row, "id"> = {
      thread: patch.thread,
      title: pick(patch.title, held?.title ?? null),
      label: pick(patch.label, held?.label ?? null),
      // A session file can name another folder than its conversation's: one back from the cloud still names the machine's
      // until its harness opens it here. The conversation's own is where the Thread works.
      folder: patch.path !== undefined && held?.conversation && held.folder ? held.folder : pick(patch.folder, held?.folder ?? null),
      project: pick(patch.project, held?.project ?? null),
      device: pick(patch.device, held?.device ?? null),
      harness: pick(patch.harness, held?.harness ?? null),
      parent: pick(patch.parent, held?.parent ?? null),
      created: patch.createdAt ?? held?.created ?? null,
      activity: Math.max(patch.activityAt ?? 0, held?.activity ?? 0, patch.createdAt ?? 0),
      state: state ?? held?.state ?? (LOCAL.has(patch.origin) ? "hot" : "remote"),
      archived: patch.archived === undefined || older ? held?.archived ?? 0 : patch.archived ? 1 : 0,
      path: older ? held.path : pick(patch.path, held?.path ?? null),
      conversation: pick(patch.conversation, held?.conversation ?? null),
      origin: held && LOCAL.has(held.origin) ? held.origin : patch.origin,
    }
    // SAFETY: `row` is the literal built just above, so its own keys are exactly the ones its type declares.
    if (held && (Object.keys(row) as (keyof typeof row)[]).every((key) => row[key] === held[key])) return false
    const values: SQLInputValue[] = [row.title, row.label, row.folder, row.project, row.device, row.harness, row.parent, row.created, row.activity,
      row.state, row.archived, row.path, row.conversation, row.origin]
    if (held) this.#sql(`UPDATE threads SET title = ?, label = ?, folder = ?, project = ?, device = ?, harness = ?, parent = ?, created = ?, activity = ?,
      state = ?, archived = ?, path = ?, conversation = ?, origin = ? WHERE id = ?`).run(...values, held.id)
    else this.#sql(`INSERT INTO threads (title, label, folder, project, device, harness, parent, created, activity, state, archived, path,
      conversation, origin, thread) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...values, row.thread)
    if (!held || held.title !== row.title || held.label !== row.label) {
      const now = this.#row(row.thread)
      if (now) this.#reindex(now)
    }
    return true
  }

  /** The version of a source's excerpt the index holds, so an unchanged journal isn't read again. */
  textVersion(key: string): string | undefined {
    return VersionSchema.safeParse(this.#sql("SELECT version FROM texts WHERE key = ?").get(key)).data?.version
  }

  /** Every source's version, for a backfill to skip what it already read in one look. */
  textVersions(prefix: string): Map<string, string> {
    return new Map(this.#sql("SELECT key, version FROM texts WHERE key >= ? AND key < ?").all(prefix, `${prefix}\uffff`)
      .map((row) => KeyVersionSchema.parse(row)).map((row) => [row.key, row.version]))
  }

  /** A source's excerpt for `thread`, replacing what it said before, wherever that was. */
  setText(key: string, thread: string, version: string, text: string): void {
    this.write(() => {
      // A tool result or a reply growing past the excerpt cap can advance the
      // journal version without changing any searchable words. Compare in
      // SQLite so the prior excerpt stays there even when it has changed.
      const before = StoredExcerptSchema.safeParse(this.#sql("SELECT thread, version, text = ? AS same FROM texts WHERE key = ?").get(text, key)).data
      if (before?.thread === thread && before.same) {
        if (before.version !== version) this.#sql("UPDATE texts SET version = ? WHERE key = ?").run(version, key)
        return
      }
      this.#sql("INSERT INTO texts VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET thread = excluded.thread, version = excluded.version, text = excluded.text")
        .run(key, thread, version, text)
      for (const each of new Set([before?.thread, thread])) {
        const row = each && this.#row(each)
        if (row) this.#reindex(row)
      }
    })
  }

  /** Threads gone (deleted, merged into another): their rows, excerpts and FTS rows. */
  forget(threads: readonly string[]): number {
    return this.write(() => {
      let gone = 0
      for (const thread of threads) {
        const row = this.#row(thread)
        if (!row) continue
        this.#sql("DELETE FROM search WHERE rowid = ?").run(row.id)
        this.#sql("DELETE FROM threads WHERE id = ?").run(row.id)
        this.#sql("DELETE FROM texts WHERE thread = ?").run(thread)
        gone += 1
      }
      return gone
    })
  }

  /** The rows a source of `origin` told the index of, by Thread: what a full resync of that source compares against. */
  threadsOf(origin: ThreadIndexOrigin): Set<string> {
    return new Set(this.#sql("SELECT thread FROM threads WHERE origin = ?").all(origin).map((row) => ThreadSchema.parse(row).thread))
  }

  /** Every unplaced native session's row (`session:`), with its file. */
  unplaced(): [string, string][] {
    return this.#sql("SELECT thread, path FROM threads WHERE thread LIKE 'session:%' AND path IS NOT NULL").all()
      .map((row) => UnplacedSchema.parse(row)).map((row) => [row.thread, row.path])
  }

  /** The Thread whose newest session is the native file at `path`. */
  threadAt(path: string): string | undefined {
    return ThreadSchema.safeParse(this.#sql("SELECT thread FROM threads WHERE path = ?").get(path)).data?.thread
  }

  hit(thread: string): IndexedThread | undefined {
    const row = this.#row(thread)
    return row && { ...hitOf(row), ...row.conversation && { conversation: row.conversation } }
  }

  count(): number {
    return CountSchema.parse(this.#sql("SELECT count(*) AS count FROM threads").get()).count
  }

  #where(query: Pick<ThreadIndexQuery, "archived" | "topLevel">): string {
    const parts = [query.archived === "only" ? "t.archived = 1" : query.archived === "include" ? "" : "t.archived = 0", query.topLevel ? "t.parent IS NULL" : ""]
    return parts.filter(Boolean).map((part) => ` AND ${part}`).join("")
  }

  /**
   * Threads matching `query`, best first: FTS5's BM25 over the title (ten times the weight) and the excerpts, then
   * nudged by how recently each was worked in. A word that's part of a longer one in a title ("kens" in "tokens") and
   * a Thread ID's head are found too, after the words' own matches.
   */
  search(query: ThreadIndexQuery, now = Date.now()): ThreadIndexAnswer {
    const began = performance.now()
    const limit = Math.max(1, Math.min(query.limit ?? 50, THREAD_INDEX_HITS))
    const offset = Math.max(0, query.offset ?? 0)
    const typed = query.query.trim()
    const where = this.#where(query)
    const seen = new Set<string>()
    const ranked: { hit: ThreadIndexHit; score: number }[] = []
    const match = ftsQuery(typed)
    let total = 0
    if (match) {
      total = CountSchema.parse(this.#sql(`SELECT count(*) AS count FROM search JOIN threads t ON t.id = search.rowid WHERE search MATCH ?${where}`).get(match)).count
      const rows = this.#sql(`SELECT ${COLUMNS}, bm25(search, 10.0, 1.0) AS rank, snippet(search, 1, '', '', '…', 14) AS snip
        FROM search JOIN threads t ON t.id = search.rowid WHERE search MATCH ?${where} ORDER BY rank LIMIT ${RANKED}`).all(match)
      for (const each of rows) {
        const row = RankedSchema.parse(each)
        seen.add(row.thread)
        const recency = 1 / (1 + Math.max(0, now - row.activity) / RECENCY_MS)
        ranked.push({ hit: hitOf(row, row.snip), score: -row.rank * (1 + recency) })
      }
      ranked.sort((left, right) => right.score - left.score || right.hit.activityAt - left.hit.activityAt)
    }
    // The rail's search always found a title by any part of it; a word inside a longer one isn't an FTS token.
    if (typed.length >= 2 && ranked.length < offset + limit) {
      const head = /^[0-9a-f-]{6,}$/i.test(typed) ? `${typed.toLowerCase()}%` : undefined
      const rows = this.#sql(`SELECT ${COLUMNS} FROM threads t WHERE (t.title LIKE ? ESCAPE '\\' OR t.label LIKE ? ESCAPE '\\'${head ? " OR t.thread LIKE ?" : ""})${where}
        ORDER BY t.activity DESC LIMIT ${RANKED}`).all(...(head ? [like(typed), like(typed), head] : [like(typed), like(typed)]))
      for (const each of rows) {
        const row = RowSchema.parse(each)
        if (seen.has(row.thread)) continue
        seen.add(row.thread)
        total += 1
        ranked.push({ hit: hitOf(row), score: 0 })
      }
    }
    return { hits: ranked.slice(offset, offset + limit).map((each) => each.hit), total, ms: performance.now() - began, complete: true }
  }

  /** Threads worked in before `before`, newest first, and how many there are. */
  older(query: ThreadIndexOlder): ThreadIndexPage {
    const limit = Math.max(1, Math.min(query.limit ?? 50, THREAD_INDEX_HITS))
    const where = " AND t.archived = 0 AND t.parent IS NULL"
    const total = CountSchema.parse(this.#sql(`SELECT count(*) AS count FROM threads t WHERE t.activity < ?${where}`).get(query.before)).count
    const rows = this.#sql(`SELECT ${COLUMNS} FROM threads t WHERE t.activity < ?${where} ORDER BY t.activity DESC LIMIT ? OFFSET ?`)
      .all(query.before, limit, Math.max(0, query.offset ?? 0))
    return { hits: rows.map((row) => hitOf(RowSchema.parse(row))), total }
  }
}
