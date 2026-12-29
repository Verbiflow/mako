import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { stat } from "node:fs/promises"
import type { DatabaseSync, StatementSync } from "node:sqlite"
import { z } from "zod"
import { Chunker, chunkHash, FINE_MOST, fineChunks, HASH_BYTES, MAX_CHUNK } from "./record-chunks.js"
import { plainRecordPath, recordChunks, statRecord } from "./record-files.js"
import type { RecordDatabase, RecordLines, RecordRoot, RecordRow, RecordTable, RecordValue, SessionRecords } from "./harness-records.js"
import { checkRoots, placeIn, qualify, rootFolders } from "./record-roots.js"
import { encodeRow, rowIdentity, KEY_DIGESTS, type KeyDigests, KeyDigestsSchema, keyColumns, keyLiteralSql, lookupSql, positionColumns, quoted, registerKeyDigests, rowKeyOf, rowUnitKey, SqlValueSchema, tagged } from "./record-rows.js"
import { openReadOnly } from "./read-only-sqlite.js"
import { STREAMS_ROOT } from "./record-streams.js"
import { mergeWriters, STREAM_RUNTIME_SCAN, type RecordWriterRule, SessionWritersSchema, type WriterScan } from "./record-writers.js"
import { HeldPrints, type HeldRedaction } from "./held-redaction.js"
import { schemaInOrder, UserVersionSchema } from "./record-schema.js"
import { appendsOnly, type Head, linesOf, linesUnitKey, makoFile, placements, type SessionLayout, SessionLayoutSchema, sha256, TableNameSchema, UnitHeadSchema, type UnitRole, UnitRowSchema, type VersionKind, WRITERS } from "./record-units.js"
import type { CaptureIntent, CaptureReport, RecordStoreOptions, Writer } from "./record-store-core.js"
import { extendLayout, HELD_STAMP, RecordStoreCrossing, WholeVersionSchema } from "./record-store-crossing.js"

/**
 * Capture: what's new in a session's records taken into the store (`RecordStore.capture`). Files are read from where
 * their last version ended or hashed against it, a harness's database in short read transactions its harness can
 * checkpoint between, its rows compared by content hash, and each version's bytes stored as chunks once by hash. A
 * capture commits in slices, so one cut short keeps what it took and other work runs between them.
 */

/** How far back from an append cursor a capture checks that nothing before it was rewritten. */
const TAIL_BYTES = 64 * 1024

/** A rewritten copy is read this much at a time (`storeRewritten`): most of the time, its bytes from its last coarse cut on are less. */
const REWRITE_PIECE = 64 * 1024

/** A capture that found nothing new is logged only when it took this long. */
const SLOW_CAPTURE_MS = 50

/**
 * A read of a harness's database ends once it has held a snapshot this long, or read this many bytes of rows; those are
 * stored with the read ended. A read holds the loop too, so this stays inside a turn's budget.
 */
const READ_MS = 25
const READ_BYTES = 8 * 1024 * 1024

/** Rows a capture asks for in one statement, by position. */
const FETCH_ROWS = 128

/** A report names this many of the versions it took and counts the rest, so a first capture of half a million rows doesn't keep a key for each. */
const VERSIONS_LISTED = 1_000

/** The mark (`marks`) that keeps `CaptureInput.listing`. */
export const LISTING = "listing"

/** The mark (`marks`) that says the session's children's paths are kept (`child_paths`): by a capture whose records named them, or the backfill's link (`keepChildPaths`). */
export const CHILDREN_LINKED = "children linked"

export interface CaptureInput {
  /** Bound at draw time so an upload delayed across a move retains its original placement. */
  display?: import("@mako/protocol/records").CopyBinding
  harness: string
  nativeId: string
  /** The machine's home: a restore elsewhere puts each root that was under it at the same place under the destination's home. */
  home: string
  records: SessionRecords
  /** Where the catalog reads the session (`ThreadRef.path`), so it can be found by that once its harness forgets it. */
  path?: string
  /**
   * The catalog's stamp of the session as it stood before this capture read
   * it (`RecordCapture`), kept once the capture finishes, in its last
   * transaction: a session whose stamp hasn't moved since is held, and the
   * backfill passes it by without reading it.
   */
  stamp?: string
  /**
   * The rail's row for the session (a `ThreadRef`, as JSON), kept with the
   * capture: once the harness deletes the session, the catalog lists it from
   * this and reads it back from the store. Asked as the capture commits, not
   * as it's asked for: one that waited behind another capture of the session
   * doesn't put back a row the catalog has since moved or stopped listing
   * (null keeps the row the store has).
   */
  listing?: () => string | null
  /**
   * The harness version observed writing the session as this capture runs,
   * for a write heard as it landed (`observedInstall`): stamped, as
   * `observed`, on each version this capture takes whose bytes state no
   * version of their own. A backfill gives none: it reads what was written
   * long ago, by whichever build was installed then.
   */
  observed?: string
  /**
   * A file of `records.files` its writer has just written again knowing which of its bytes it kept (`RewrittenFile`):
   * its capture hashes only the bytes that changed, and takes the chunks of the rest from the version it holds of the
   * file as the writer found it.
   */
  rewritten?: RewrittenFile
}

/** A file as `statRecord` saw it. */
type FileSeen = { identity: string; mtimeMs: number; bytes: number }

/**
 * What a file's own writer knows of a rewrite of it: the file as it found it and as it left it, and which bytes it
 * kept. Taken only by a store that keeps no digest of a whole file (`RecordStoreOptions.fileDigests`), whose version
 * of the file is the file as the writer found it (`was`, the store's own sight of it), and only while the file is
 * still as the writer left it (`is`); the file is read whole otherwise.
 */
export interface RewrittenFile {
  path: string
  was: FileSeen
  is: FileSeen
  /** Bytes `from` up to `to` of the file now are the bytes `shift` before them in the file as it was. */
  kept: { from: number; to: number; shift: number }
}

/** A unit's newest version, as far as capture and restore compare it. */
const UnitKeySchema = z.lazy(() => z.object({ id: z.number(), key: z.string() }))
const ChunkSizeSchema = z.lazy(() => z.object({ size: z.number() }))
const WriterRowSchema = z.lazy(() => z.object({ writer: z.string() }))

/** A table's mark: the session's highest rowid and the digest of its keys, when the capture that set it took every row it listed. */
const KeysMarkSchema = z.lazy(() => z.object({ through: z.string().regex(/^-?\d+$/).transform((value) => BigInt(value)), keys: z.string() }))
type KeysMark = z.infer<typeof KeysMarkSchema>
const KeyDigestRowSchema = z.lazy(() => z.object({ digests: z.string().nullable(), through: z.bigint().nullable() }))
const SchemaStatementSchema = z.lazy(() => z.object({ sql: z.string() }))

/** A unit as capture and restore keep it in memory: enough to compare and to add a version, a few dozen bytes each. */
interface KnownUnit {
  id: number
  head: number
  kind: VersionKind
  digest: Buffer | null
  /** This capture listed it. */
  seen: boolean
}

/**
 * A harness's database, read in short transactions, each on a connection
 * of its own: a long read would keep the harness from checkpointing its
 * write-ahead log, and a writer that appeared since the last read is then
 * read as live rather than as an unchanging file.
 */
class SourceRead {
  private open: { db: DatabaseSync; statements: Map<string, StatementSync>; since: number } | null = null
  /** Reads begun so far. */
  reads = 0
  longestMs = 0

  constructor(private readonly path: string) {}

  get db(): DatabaseSync {
    return this.connection().db
  }

  /** A statement on the current read, prepared once per read; rows come back with SQLite's integers as integers, as arrays when asked. */
  statement(sql: string, arrays = false): StatementSync {
    const { db, statements } = this.connection()
    const cached = `${arrays ? "arrays" : "objects"}\t${sql}`
    let statement = statements.get(cached)
    if (!statement) {
      statement = db.prepare(sql)
      statement.setReadBigInts(true)
      statement.setReturnArrays(arrays)
      statements.set(cached, statement)
    }
    return statement
  }

  /** The current read has held its snapshot long enough. */
  get due(): boolean {
    return this.open !== null && Date.now() - this.open.since >= READ_MS
  }

  /** Ends the current read, if one is open; the next statement begins another. */
  end(): void {
    if (!this.open) return
    const { db, since } = this.open
    this.open = null
    this.longestMs = Math.max(this.longestMs, Date.now() - since)
    try {
      if (db.isTransaction) db.exec("COMMIT")
    } finally {
      db.close()
    }
  }

  private connection(): { db: DatabaseSync; statements: Map<string, StatementSync>; since: number } {
    if (this.open) return this.open
    const { database } = openReadOnly(this.path, { timeout: 5_000 })
    registerKeyDigests(database)
    database.exec("BEGIN")
    this.reads += 1
    return (this.open = { db: database, statements: new Map(), since: Date.now() })
  }
}

/** A listed rowid: the store's own reads of a harness's database take SQLite's integers as BigInts. */
const RowidSchema = z.bigint()

function countVersion(report: CaptureReport, version: CaptureReport["versions"][number]): void {
  report.taken += 1
  if (report.versions.length < VERSIONS_LISTED) report.versions.push(version)
}

/**
 * The positions a table's listing found, in the order it found them. A rowid
 * is kept in eight bytes of a typed array, outside the JavaScript heap, so a
 * listing of half a million rows takes 4 MB rather than an array and a
 * BigInt for each; other positions are kept as their columns.
 */
class Listed {
  private ids: BigInt64Array | null
  private readonly rows: RecordValue[][] = []
  length = 0

  constructor(rowid: boolean) {
    this.ids = rowid ? new BigInt64Array(4_096) : null
  }

  push(at: RecordValue[]): void {
    if (this.ids) {
      if (this.length === this.ids.length) {
        const grown = new BigInt64Array(this.ids.length * 2)
        grown.set(this.ids)
        this.ids = grown
      }
      this.ids[this.length] = RowidSchema.parse(at[0])
    } else this.rows.push(at)
    this.length += 1
  }

  slice(from: number, to: number): RecordValue[][] {
    if (!this.ids) return this.rows.slice(from, to)
    return Array.from(this.ids.subarray(from, Math.min(to, this.length)), (id) => [id])
  }
}

/** A row read from the harness, encoded and ready to store once the read has ended. */
interface ReadRow {
  key: string
  bytes: Buffer
  digest: Buffer
  /** The version the row's own columns state (`RecordWriterRule.row`). */
  writer?: string | null
}

/** What one capture knows of the versions it takes as it goes: the version observed running the session, once known, and what it stamped. */
interface Taking {
  observed: string | null
  writers: CaptureReport["writers"]
}

const LayoutRowSchema = z.lazy(() => z.object({ layout: z.string().nullable() }).optional())

export class RecordStoreCapture extends RecordStoreCrossing {
  /** What each capture in progress observed of its session's writers. */
  private readonly takings = new WeakMap<CaptureReport, Taking>()
  /** `RecordStoreOptions.fileDigests`. */
  private readonly fileDigests: boolean
  /** `RecordStoreOptions.copyLayout`. */
  private readonly copyLayout: boolean
  /** `RecordStoreOptions.held`. */
  protected readonly held: HeldPrints | null
  /** What each capture in progress hides, read as it began. */
  private readonly redactions = new WeakMap<CaptureReport, HeldRedaction>()

  constructor(folder: string, options: RecordStoreOptions) {
    super(folder, options)
    this.fileDigests = options.fileDigests ?? true
    this.copyLayout = options.copyLayout ?? false
    this.held = options.held === undefined ? new HeldPrints(folder) : options.held
  }

  /**
   * A capture's layout: its records' roots, and every root it doesn't name that the session's units still lie under,
   * where the layout before had it (a pruned stream's, a folder gone since), so each unit has a place to be restored
   * to. One the layout before kept under its home is put under this one's.
   */
  private layoutKept(session: number, home: string, records: SessionRecords): SessionLayout {
    const layout = layoutOf(home, records)
    const found = LayoutRowSchema.parse(this.prepared("SELECT layout FROM sessions WHERE id = ?").get(session))
    if (!found?.layout) return layout
    const before = SessionLayoutSchema.parse(JSON.parse(found.layout))
    extendLayout(layout, before, new Set(this.unitRoots(session)))
    return layout
  }

  /** Whether `head`, a whole version, lists `chunks`: the same bytes, where its store keeps no digest to say so (`fileDigests`). */
  private sameChunks(head: Head, chunks: Buffer): boolean {
    if (head.kind !== "replace") return false
    const found = WholeVersionSchema.parse(this.prepared("SELECT seq, chunks FROM versions WHERE unit = ? AND seq = ?").get(head.unit, head.seq))
    return Boolean(found && Buffer.from(found.chunks).equals(chunks))
  }

  private clearMark(session: number, name: string): void {
    this.prepared("DELETE FROM marks WHERE session = ? AND name = ?").run(session, name)
  }

  private keysMark(session: number, name: string): KeysMark | null {
    const mark = this.mark(session, name)
    return mark === undefined ? null : KeysMarkSchema.parse(JSON.parse(mark))
  }

  /** The digests of the session's keys in `table`, and its highest rowid, in the current read. Null when a row's key holds a NULL. */
  private keyDigests(source: SourceRead, table: RecordTable, rowid: string, keys: readonly string[], through: bigint | null): { keys: KeyDigests; through: bigint | null } | null {
    const where = table.where ? ` WHERE ${table.where}` : ""
    const sql = `SELECT ${KEY_DIGESTS}(${keyLiteralSql(keys)}, ${quoted(rowid)} <= ?) AS digests, max(${quoted(rowid)}) AS through FROM ${quoted(table.table)}${where}`
    const row = KeyDigestRowSchema.parse(source.statement(sql).get(through, ...(table.params ?? [])))
    return row.digests === null ? null : { keys: KeyDigestsSchema.parse(JSON.parse(row.digests)), through: row.through }
  }

  // Capture

  protected async captureNow({ harness, nativeId, home, records, path: read, stamp, listing, observed, rewritten, display }: CaptureInput): Promise<CaptureReport> {
    checkRoots(records.roots)
    const folders = rootFolders(records.roots)
    const started = Date.now()
    const report: CaptureReport = { versions: [], taken: 0, unchanged: 0, newChunks: 0, newBytes: 0, storedBytes: 0, ms: 0, waitedMs: 0, reads: 0, longestReadMs: 0, rowsRead: 0, rowsMatched: 0, writers: { record: [], observed: [] } }
    // The session's own file gone is its harness deleting or moving it, which is never captured: a deleted session
    // reads back as its newest versions (`RecordReads`), and a moved one is captured where it's listed now. A capture
    // asked for before the harness deleted it, and run after, takes nothing.
    const own = read !== undefined && records.files.includes(read)
    if (own && !(await statRecord(read))) return report
    // What's held is read once a capture: every unit it takes hides the same values.
    const redaction = (await this.held?.current()) ?? null
    if (redaction) this.redactions.set(report, redaction)
    await this.begin()
    this.generations.set(report, this.dropGeneration())
    this.takings.set(report, { observed: observed ?? null, writers: report.writers })
    const intent: CaptureIntent = { session: `${harness} ${nativeId}`, id: null }
    this.intents.set(report, intent)
    try {
      // SAFETY: created just above when it didn't exist.
      const session = this.sessionId(harness, nativeId, true)!
      this.prepared("UPDATE sessions SET layout = ? WHERE id = ?").run(JSON.stringify(this.layoutKept(session, home, records)), session)
      if (read) this.prepared("INSERT INTO session_paths (path, session) VALUES (?, ?) ON CONFLICT (path) DO UPDATE SET session = excluded.session").run(read, session)
      // Its child agents' paths, read through it once its harness deletes it; a child the harness drops later keeps its path, and its records' last version.
      for (const child of records.children ?? [])
        if (child !== read) this.prepared("INSERT INTO child_paths (path, session) VALUES (?, ?) ON CONFLICT (path) DO UPDATE SET session = excluded.session WHERE session != excluded.session").run(child, session)
      const seen = new Set<number>()
      // A launch's stream names the version that ran it, which stamps what the capture takes after it where the records state none: streams go first.
      const streams = `${STREAMS_ROOT}:`
      const files = [...records.files.filter((path) => qualify(records.roots, path).startsWith(streams)), ...records.files.filter((path) => !qualify(records.roots, path).startsWith(streams))]
      let ownGone = false
      for (const path of files) {
        const unit = await this.captureFile(harness, session, records, path, report, rewritten?.path === path ? rewritten : undefined, display)
        if (unit !== null) seen.add(unit)
        else if (own && path === read) ownGone = true
        await this.slice(report)
      }
      // Gone as this capture read it: what else of the session is gone says nothing either.
      if (!ownGone) await this.captureGoneFiles(session, folders, seen, report)
      for (const lines of records.lines ?? []) await this.captureLines(harness, session, records.roots, lines, report)
      for (const database of records.databases) await this.captureDatabase(harness, session, records, database, report)
      if (report.writers.record.length || report.writers.observed.length) {
        const known = this.mark(session, WRITERS)
        this.setMark(session, WRITERS, JSON.stringify(mergeWriters(known ? SessionWritersSchema.parse(JSON.parse(known)) : null, report.writers)))
      }
      report.ms = Date.now() - started - report.waitedMs
      if (report.taken || report.ms >= SLOW_CAPTURE_MS)
        this.prepared("INSERT INTO captures (session, at, versions, new_bytes, stored_bytes, ms, waited_ms, reads, longest_read_ms, rows_read, rows_matched) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .run(session, started, report.taken, report.newBytes, report.storedBytes, report.ms, report.waitedMs, report.reads, report.longestReadMs, report.rowsRead, report.rowsMatched)
      if (stamp !== undefined) this.setMark(session, HELD_STAMP, stamp)
      const listed = listing?.() ?? null
      const row = listed !== null && redaction ? redaction.maskText(listed) : listed
      if (row !== null) this.setMark(session, LISTING, row)
      if (records.children) this.setMark(session, CHILDREN_LINKED, "1")
      // Captured whole from its harness's files: the session is this store's again, no longer cold.
      this.clearCold(harness, nativeId)
      // Every chunk it stored is named now, with the stamp: the intent goes in the same transaction.
      if (intent.id !== null) this.prepared("DELETE FROM intents WHERE id = ?").run(intent.id)
      if (this.step) await this.step("stamped")
      await this.commit()
      if (this.step) await this.step("committed")
      return report
    } catch (error) {
      // Slices already committed stay: each is true of the records as they were read.
      if (!this.closed) this.rollback()
      await this.endIntent(intent.id)
      throw error
    }
  }

  private async captureFile(harness: string, session: number, records: SessionRecords, path: string, report: CaptureReport, rewritten?: RewrittenFile, display?: CaptureInput["display"]): Promise<number | null> {
    const seenPath = qualify(records.roots, path)
    const placed = records.place?.(plainRecordPath(seenPath)) ?? null
    const unit = this.unit(harness, placed?.key ?? plainRecordPath(seenPath), "file", session)
    const info = await statRecord(path)
    if (!info) return null
    if (unit.seen_path === seenPath && unit.seen_identity === info.identity && unit.seen_mtime === info.mtimeMs && unit.seen_bytes === info.bytes && unit.head >= 0) {
      report.unchanged += 1
      return unit.id
    }
    const head = this.head(unit)
    const redaction = this.redactions.get(report) ?? null
    // With values held, a transcript is taken to its last whole line: a value its harness is still writing out is taken
    // once it's whole, and hidden, never its first part as it was when the capture read. A line ending is never inside a
    // value's form in a JSON Lines file, which escapes it.
    let size = redaction && appendsOnly(seenPath) ? await wholeLinesEnd(path, info.bytes) : info.bytes
    if (head && head.kind !== "delete" && head.size <= info.bytes) size = Math.max(size, head.size)
    const take = (from: number, to: number) => (redaction ? redaction.stream(recordChunks(path, from, to)) : recordChunks(path, from, to))
    const tail = head && head.kind !== "delete" && size >= head.size && appendsOnly(seenPath) ? head.tail : null
    // A launch's stream states the version that ran it; the harness's own files state theirs where its rule says.
    const stream = seenPath.startsWith(`${STREAMS_ROOT}:`)
    const scan = stream ? STREAM_RUNTIME_SCAN() : records.writer?.file?.(unit.key) ?? null
    if (head && tail && (await tailHash(path, head.size, redaction)).equals(tail)) {
      if (size > head.size) {
        const { chunks } = await this.storeStream(take(head.size, size), report, true, false, scan)
        this.addVersion(unit, "append", head.size, size, null, await tailHash(path, size, redaction), chunks, { path: seenPath }, this.stamped(report, unit.id, scan, stream))
        countVersion(report, { unit: unit.key, kind: "append", bytes: size - head.size })
        if (this.step) await this.step("versioned")
      } else report.unchanged += 1
    } else {
      // The writer's word on what it kept is taken only for the version the store holds of the file as the writer found it.
      const kept = rewritten && !redaction && !this.fileDigests && this.copyLayout && !scan && head?.kind === "replace" && head.size === rewritten.was.bytes && unit.seen_path === seenPath && sameSeen(rewritten.was, unit.seen_identity, unit.seen_mtime, unit.seen_bytes) && sameSeen(rewritten.is, info.identity, info.mtimeMs, info.bytes)
        ? await this.storeRewritten(path, info.bytes, head, rewritten, report)
        : null
      const { chunks, digest, tail } = kept ?? (await this.storeStream(take(0, size), report, true, this.fileDigests, scan, this.copyLayout))
      if (head && head.kind !== "delete" && head.size === size && (digest ? head.digest?.equals(digest) : this.sameChunks(head, chunks))) report.unchanged += 1
      else {
        this.addVersion(unit, "replace", 0, size, digest, tail, chunks, { path: seenPath, display }, this.stamped(report, unit.id, scan, stream))
        countVersion(report, { unit: unit.key, kind: "replace", bytes: size })
        if (this.step) await this.step("versioned")
      }
    }
    // A line held back leaves the file unseen as it is, so the next capture takes it whole.
    this.prepared("UPDATE units SET seen_path = ?, seen_identity = ?, seen_mtime = ?, seen_bytes = ?, places = ? WHERE id = ?")
      .run(seenPath, info.identity, info.mtimeMs, size, placed ? JSON.stringify(placed.places) : null, unit.id)
    return unit.id
  }

  /**
   * A file of the session the harness no longer lists is deleted only once
   * it's gone from every place the harness keeps it. A capture runs only
   * while the session exists, so this is the harness moving or dropping one
   * of its files (Grok's folder for another directory), never the session
   * expiring. A stream is Mako's own record of a launch that is over once
   * its file stops growing: the store keeps it whether or not the file is
   * still there.
   */
  private async captureGoneFiles(session: number, folders: ReadonlyMap<string, string>, seen: Set<number>, report: CaptureReport): Promise<void> {
    const units = UnitRowSchema.array().parse(this.prepared(`SELECT u.* FROM session_units su JOIN units u ON u.id = su.unit WHERE su.session = ? AND u.role = 'file'`).all(session))
    for (const unit of units) {
      if (seen.has(unit.id) || unit.head < 0 || !unit.seen_path || makoFile(unit.seen_path)) continue
      const head = this.head(unit)
      if (!head || head.kind === "delete") continue
      const present = await Promise.all(placements(unit.seen_path, unit.places).map((place) => {
        try {
          return statRecord(placeIn(folders, place))
        } catch {
          // A root the harness no longer declares holds nothing of it.
          return null
        }
      }))
      if (present.some(Boolean)) continue
      this.addVersion(unit, "delete", 0, 0, null, null, Buffer.alloc(0), { path: unit.seen_path })
      countVersion(report, { unit: unit.key, kind: "delete", bytes: 0 })
    }
  }

  /** The session's lines in a shared JSON Lines file, as one unit; the file is read only when it changed. */
  private async captureLines(harness: string, session: number, roots: readonly RecordRoot[], lines: RecordLines, report: CaptureReport): Promise<void> {
    const key = linesUnitKey(qualify(roots, lines.path), lines)
    const info = await stat(lines.path).catch(() => null)
    const fingerprint = info ? `${info.ino}:${info.size}:${info.mtimeMs}` : "missing"
    if (this.mark(session, key) === fingerprint) {
      report.unchanged += 1
      return
    }
    const read = info ? await linesOf(lines.path, lines) : Buffer.alloc(0)
    const redaction = this.redactions.get(report)
    const found = redaction ? redaction.mask(read) : read
    if (found.length) await this.captureValue(harness, session, key, "lines", found, sha256(found), report)
    else {
      const unit = this.unitByKey(harness, key)
      const head = unit && this.head(unit)
      if (unit && head && head.kind !== "delete") {
        this.addVersion(unit, "delete", 0, 0, null, null, Buffer.alloc(0), null)
        countVersion(report, { unit: key, kind: "delete", bytes: 0 })
      }
    }
    this.setMark(session, key, fingerprint)
  }

  private async captureDatabase(harness: string, session: number, records: SessionRecords, database: RecordDatabase, report: CaptureReport): Promise<void> {
    const roots = records.roots
    if (!existsSync(database.path)) return
    const name = qualify(roots, database.path)
    // A database neither written nor checkpointed since the last whole capture, asked for the same rows, holds nothing new.
    const fingerprint = await databaseFingerprint(database)
    if (this.mark(session, name) === fingerprint) {
      report.unchanged += 1
      return
    }
    const source = new SourceRead(database.path)
    try {
      const statements = schemaInOrder(SchemaStatementSchema.array().parse(source.statement("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all()).map((row) => row.sql))
      const userVersion = Number(UserVersionSchema.parse(source.statement("PRAGMA user_version").get()).user_version)
      const schema = Buffer.from(JSON.stringify({ statements, userVersion }))
      const schemaDigest = sha256(schema)
      await this.captureValue(harness, session, `${name}\tschema`, "schema", schema, schemaDigest, report)
      // A migration that adds a column changes every row, rewritten or not, so rows are skipped by key only under the schema this session last read whole.
      const settled = this.mark(session, `${name}\tschema`) === schemaDigest.toString("hex")
      const tables = new Set(TableNameSchema.array().parse(source.statement("SELECT name FROM sqlite_master WHERE type = 'table'").all()).map((row) => row.name))
      for (const table of database.tables) {
        if (tables.has(table.table)) await this.captureTable(harness, session, name, source, table, settled, report, records.writer?.row)
      }
      // Only a capture that read every table marks the database, so a restore can tell one cut short, and the next capture rereads what this one didn't reach.
      this.setMark(session, `${name}\tschema`, schemaDigest.toString("hex"))
    } finally {
      source.end()
      report.reads += source.reads
      report.longestReadMs = Math.max(report.longestReadMs, source.longestMs)
    }
    this.setMark(session, name, fingerprint)
  }

  /**
   * One table's rows of the session. The rows are listed by where they are
   * in one read, then read whole in reads of their own, each ended before
   * what it read is stored. A row of an immutable table whose key Mako holds
   * is never read whole again while the database's schema is `settled`.
   *
   * Nor, where its position is its rowid, listed again. A capture that took
   * every row it listed, and found none of the session's it didn't list,
   * marks the table with the session's highest rowid and a digest of its
   * keys, both taken in the listing's own read. The next capture, with the
   * schema settled, digests the keys again: the same digest, nothing changed;
   * the same below that rowid, only rows above it, where SQLite puts each new
   * row, are listed. Anything else lists the table as if unmarked.
   */
  private async captureTable(harness: string, session: number, name: string, source: SourceRead, table: RecordTable, settled: boolean, report: CaptureReport, writerOf?: RecordWriterRule["row"]): Promise<void> {
    const keys = keyColumns(source.db, table.table)
    // An earlier build named this table's rows by its rowid alias, which names no row (`keyColumns`): the session lets
    // go of those units, and this capture takes the rows again under their identity, with bytes the store holds already.
    const alias = rowIdentity(source.db, table.table).alias
    // A table of a database many sessions share (`where`: the session's rows of it) names every session's rows under one
    // key range: the session's own units are read from its side.
    const shared = table.where !== undefined
    if (alias) this.retireAliasKeys(harness, session, `${name}\trow\t${table.table}\t`, alias, shared)
    const located = positionColumns(source.db, table.table, keys)
    const positions = located?.columns
    const immutable = Boolean(table.immutable && keys.length && settled)
    const params = table.params ?? []
    const rowid = table.immutable && keys.length && located?.rowid ? located.columns[0] : undefined
    const marked = `${name}\tkeys\t${table.table}`
    const mark = this.keysMark(session, marked)
    let digests = immutable && rowid && mark ? this.keyDigests(source, table, rowid, keys, mark.through) : null
    if (mark && digests?.keys.all === mark.keys) {
      report.rowsMatched += digests.keys.rows
      return
    }
    const above = mark && digests?.keys.below === mark.keys ? mark.through : null
    let known = new Map<string, KnownUnit>()
    if (above === null) {
      // A capture cut short leaves no mark for rows it may not have reached.
      if (mark) this.clearMark(session, marked)
      // What the session holds loads with no read open, which would keep the harness from checkpointing meanwhile.
      source.end()
      known = this.known(session, harness, `${name}\trow\t${table.table}\t`, `${name}\trow\t${table.table}\n`, shared)
      // In the read that lists the rows, so the mark names the rows this capture takes; under a schema not yet settled too, when it reads every row whole.
      digests = rowid ? this.keyDigests(source, table, rowid, keys, null) : null
    } else if (digests) report.rowsMatched += digests.keys.rowsBelow
    const conditions: string[] = []
    if (table.where) conditions.push(`(${table.where})`)
    if (above !== null && rowid) conditions.push(`${quoted(rowid)} > ?`)
    const where = conditions.length ? ` WHERE ${conditions.join(" AND ")}` : ""
    const listParams = above === null ? params : [...params, above]
    let whole = true
    const page: ReadRow[] = []
    let pageBytes = 0
    const redaction = this.redactions.get(report)
    const read = (row: RecordRow) => {
      report.rowsRead += 1
      const bytes = encodeRow(redaction ? redaction.maskRow(row) : row)
      page.push({ key: rowUnitKey(name, table.table, keys, row), bytes, digest: sha256(bytes), writer: writerOf?.(table.table, row) ?? null })
      pageBytes += bytes.length
    }
    const store = async () => {
      source.end()
      pageBytes = 0
      // A page read in `READ_MS` can take seconds to store: waiting work goes between its rows.
      for (const row of page.splice(0)) {
        await this.captureRow(harness, session, row, known.get(row.key), report)
        await this.slice(report)
      }
    }
    if (!located || !positions) {
      // Its rows can't be found again by position: read as SQLite lists them, in one read, each stored as it comes.
      for (const row of source.statement(`SELECT * FROM ${quoted(table.table)}${where}`).iterate(...listParams)) {
        read({ ...row })
        for (const each of page.splice(0)) await this.captureRow(harness, session, each, known.get(each.key), report)
      }
      pageBytes = 0
    } else {
      // SQLite names a selected rowid after the column aliasing it, so each position is read under a name of its own.
      const named = positions.map((_, index) => `mako_position_${index}`)
      const listed = [...positions.map((column, index) => `${quoted(column)} AS ${named[index]}`), ...(immutable ? keys.map(quoted) : [])]
      const pending = new Listed(located.rowid)
      const listing = source.statement(`SELECT ${listed.join(", ")} FROM ${quoted(table.table)}${where}`, true)
      // Without keys to tell held rows by, positions are kept as the listing reads them, rows as arrays, column N at N, skip an object each.
      if (!immutable) {
        for (const row of listing.iterate(...listParams)) {
          const at = positions.map((_, index) => row[index] ?? null)
          if (at.includes(null)) throw new Error(`A row of ${name} ${table.table} has no position to read it again by (${positions.join(", ")})`)
          pending.push(at)
        }
        if (source.due) source.end()
      }
      // Telling held rows by their keys takes longer than listing them: the read ends first.
      const keyed = immutable ? listing.all(...listParams) : []
      if (immutable) source.end()
      for (const row of keyed) {
        const at = positions.map((_, index) => row[index] ?? null)
        if (keys.every((_, index) => row[positions.length + index] !== null)) {
          const key = rowUnitKey(name, table.table, keys, Object.fromEntries(keys.map((column, index) => [column, row[positions.length + index] ?? null])))
          const have = known.get(key)
          if (have) {
            have.seen = true
            if (have.kind !== "delete") {
              report.unchanged += 1
              continue
            }
          } else {
            const unit = this.unitByKey(harness, key)
            const head = unit && this.head(unit)
            if (head && head.kind !== "delete") {
              // Another session holds the same row, or this one took it in a capture that didn't finish: it's this session's, with nothing to read.
              this.unit(harness, key, "row", session)
              report.unchanged += 1
              continue
            }
          }
        }
        if (at.includes(null)) throw new Error(`A row of ${name} ${table.table} has no position to read it again by (${positions.join(", ")})`)
        pending.push(at)
      }
      // Rows are read FETCH_ROWS positions at a time, so the session's condition (a subquery, for some) is evaluated once per batch, not per row.
      const tuple = positions.length === 1 ? quoted(positions[0] ?? "") : `(${positions.map(quoted).join(", ")})`
      const slot = positions.length === 1 ? "?" : `(${positions.map(() => "?").join(", ")})`
      const fetch = (count: number) => `SELECT *, ${positions.map((column, index) => `${quoted(column)} AS ${named[index]}`).join(", ")} FROM ${quoted(table.table)} ${located.access}
        WHERE ${tuple} IN (${positions.length === 1 ? "" : "VALUES "}${Array.from({ length: count }, () => slot).join(", ")})${table.where ? ` AND (${table.where})` : ""}`
      const spot = (at: readonly RecordValue[]) => JSON.stringify(at.map((value) => tagged(SqlValueSchema.parse(value))))
      let next = 0
      let carried: RecordValue[][] = []
      while (carried.length || next < pending.length) {
        const batch = [...carried, ...pending.slice(next, next + FETCH_ROWS - carried.length)]
        next += batch.length - carried.length
        carried = []
        const done = new Set<string>()
        let cut = false
        for (const row of source.statement(fetch(batch.length)).iterate(...batch.flat(), ...params)) {
          done.add(spot(named.map((column) => row[column] ?? null)))
          read(Object.fromEntries(Object.entries(row).filter(([column]) => !named.includes(column))))
          if (pageBytes >= READ_BYTES || source.due) {
            cut = true
            break
          }
        }
        // What the batch didn't reach goes first in the next read. A position it reached without a row is gone, or no longer the session's: the write that did it brings another capture.
        if (cut) carried = batch.filter((at) => !done.has(spot(at)))
        else if (done.size < batch.length) whole = false
        if (cut || pageBytes >= READ_BYTES || source.due) await store()
      }
    }
    if (page.length) await store()
    if (above === null && await this.captureMissing(harness, session, name, source, table, known, report, writerOf)) whole = false
    if (digests && digests.through !== null && whole) this.setMark(session, marked, JSON.stringify({ through: String(digests.through), keys: digests.keys.all }))
  }

  /**
   * The table's units this capture didn't list: still the session's (written
   * again under the key after the listing), taken now; still there but
   * another's, no longer this session's; gone, deleted. True when it took one.
   */
  private async captureMissing(harness: string, session: number, name: string, source: SourceRead, table: RecordTable, known: Map<string, KnownUnit>, report: CaptureReport, writerOf?: RecordWriterRule["row"]): Promise<boolean> {
    const prefix = `${name}\trow\t${table.table}\t`
    const params = table.params ?? []
    let took = false
    for (const [key, have] of known) {
      if (have.seen || have.kind === "delete" || !key.startsWith(prefix)) continue
      const lookup = rowKeyOf(key)
      const own = source.statement(lookupSql(table.table, lookup.columns, table.where)).get(...lookup.values, ...params)
      if (own) {
        took = true
        report.rowsRead += 1
        const row: RecordRow = { ...own }
        const redaction = this.redactions.get(report)
        const bytes = encodeRow(redaction ? redaction.maskRow(row) : row)
        await this.captureRow(harness, session, { key, bytes, digest: sha256(bytes), writer: writerOf?.(table.table, row) ?? null }, have, report)
      } else if (source.statement(lookupSql(table.table, lookup.columns)).get(...lookup.values)) {
        this.prepared("DELETE FROM session_units WHERE session = ? AND unit = ?").run(session, have.id)
      } else {
        this.addVersion(have, "delete", 0, 0, null, null, Buffer.alloc(0), null)
        countVersion(report, { unit: key, kind: "delete", bytes: 0 })
      }
      if (source.due) {
        source.end()
        await this.slice(report)
      }
    }
    return took
  }

  private async captureRow(harness: string, session: number, row: ReadRow, have: KnownUnit | undefined, report: CaptureReport): Promise<void> {
    if (have) {
      have.seen = true
      if (have.kind !== "delete" && have.digest?.equals(row.digest)) {
        report.unchanged += 1
        return
      }
      const chunks = await this.storeValue(row.bytes, report)
      this.addVersion(have, "replace", 0, row.bytes.length, row.digest, null, chunks, null, this.stated(report, row.writer ? [row.writer] : []))
      have.kind = "replace"
      have.digest = row.digest
      countVersion(report, { unit: row.key, kind: "replace", bytes: row.bytes.length })
      return
    }
    await this.captureValue(harness, session, row.key, "row", row.bytes, row.digest, report, row.writer)
  }

  /**
   * Lets go of `session`'s units of a table that an earlier build named by its rowid alias `alias` alone, and drops
   * each no other session names, with what the store noted a remote holds of it. Their chunks are left unnamed, for a
   * sweep to take once nothing names them.
   */
  private retireAliasKeys(harness: string, session: number, prefix: string, alias: string, shared: boolean): void {
    const from = `${prefix}{${JSON.stringify(alias)}:`
    const units = UnitKeySchema.array().parse(this.prepared(`
      SELECT u.id, u.key FROM session_units su ${unitsJoin(shared)} units u ON u.id = su.unit
      WHERE su.session = ? AND u.harness = ? AND u.key >= ? AND u.key < ?`).all(session, harness, from, `${from}\uffff`))
    for (const unit of units) {
      const key = rowKeyOf(unit.key)
      if (key.columns.length !== 1 || key.columns[0] !== alias) continue
      this.prepared("DELETE FROM session_units WHERE session = ? AND unit = ?").run(session, unit.id)
      this.prepared("DELETE FROM remote_session_units WHERE session = ? AND unit = ?").run(session, unit.id)
      if (this.prepared("SELECT 1 FROM session_units WHERE unit = ?").get(unit.id)) continue
      this.prepared("DELETE FROM remote_session_units WHERE unit = ?").run(unit.id)
      this.prepared("DELETE FROM remote_units WHERE unit = ?").run(unit.id)
      this.prepared("DELETE FROM versions WHERE unit = ?").run(unit.id)
      this.prepared("DELETE FROM units WHERE id = ?").run(unit.id)
    }
  }

  /** The newest version of each of a session's units with keys in [from, to), in one read; `shared`, see `unitsJoin`. */
  private known(session: number, harness: string, from: string, to: string, shared: boolean): Map<string, KnownUnit> {
    const known = new Map<string, KnownUnit>()
    for (const row of this.prepared(`
      SELECT u.id, u.key, u.role, u.head, v.kind, v.size, v.digest FROM session_units su ${unitsJoin(shared)} units u ON u.id = su.unit JOIN versions v ON v.unit = u.id AND v.seq = u.head
      WHERE su.session = ? AND u.harness = ? AND u.key >= ? AND u.key < ?`).iterate(session, harness, from, to)) {
      const head = UnitHeadSchema.parse(row)
      known.set(head.key, { id: head.id, head: head.head, kind: head.kind, digest: head.digest ? Buffer.from(head.digest) : null, seen: false })
    }
    return known
  }

  private async captureValue(harness: string, session: number, key: string, role: UnitRole, bytes: Buffer, digest: Buffer, report: CaptureReport, writer?: string | null): Promise<void> {
    const unit = this.unit(harness, key, role, session)
    const head = this.head(unit)
    if (head && head.kind !== "delete" && head.digest?.equals(digest)) {
      report.unchanged += 1
      return
    }
    const chunks = await this.storeValue(bytes, report)
    this.addVersion(unit, "replace", 0, bytes.length, digest, null, chunks, null, this.stated(report, writer ? [writer] : []))
    countVersion(report, { unit: key, kind: "replace", bytes: bytes.length })
  }

  /**
   * What a file's version is stamped with: the versions its bytes state, or
   * else the version observed running the session. A launch's stream states
   * the version that ran it (`runtime`) once, as it starts; what it appends
   * later is that same launch's, so it takes the version an earlier version
   * of the stream stated. Either is the observed version for the rest of the
   * capture, ahead of the install the host read.
   */
  private stamped(report: CaptureReport, unit: number, scan: WriterScan | null, stream: boolean): Writer | null {
    const versions = scan?.end() ?? []
    if (!stream) return versions.length ? this.stated(report, versions) : this.observedWriter(report)
    const ran = versions.length ? versions : [WriterRowSchema.optional().parse(this.prepared("SELECT writer FROM versions WHERE unit = ? AND writer IS NOT NULL ORDER BY seq DESC LIMIT 1").get(unit))?.writer.split(" ").at(-1)].filter((version): version is string => Boolean(version))
    if (!ran.length) return this.observedWriter(report)
    const taking = this.takings.get(report)
    if (taking) taking.observed = ran.at(-1)!
    note(report.writers.observed, ran)
    return { versions: ran, source: "observed" }
  }

  /** A version stamped with what its own bytes or columns state, or else with the version observed. */
  private stated(report: CaptureReport, versions: readonly string[]): Writer | null {
    if (!versions.length) return this.observedWriter(report)
    note(report.writers.record, versions)
    return { versions, source: "record" }
  }

  private observedWriter(report: CaptureReport): Writer | null {
    const observed = this.takings.get(report)?.observed
    if (!observed) return null
    note(report.writers.observed, [observed])
    return { versions: [observed], source: "observed" }
  }

  /**
   * Chunks a stream of bytes, storing each chunk not yet stored; the chunk
   * list, the whole digest where it's `digested`, and the tail hash. A long
   * stream is `sliced`: what it stored so far commits, and waiting work runs,
   * between its chunks. A reading copy (`RecordStoreOptions.copyLayout`) is cut as `storeRewritten` cuts it again.
   */
  private async storeStream(source: AsyncIterable<{ bytes: Buffer }> | Iterable<{ bytes: Buffer }>, report: CaptureReport, sliced: boolean, digested: boolean, scan: WriterScan | null = null, copy = false): Promise<{ chunks: Buffer; digest: Buffer | null; tail: Buffer }> {
    const chunker = new Chunker()
    const digest = digested ? createHash("sha256") : null
    const hashes: Buffer[] = []
    let size = 0
    let window: Buffer = Buffer.alloc(0)
    // A copy's first line, while it's being read: a chunk of its own once it ends within a chunk's most.
    let head: Buffer[] | null = copy ? [] : null
    let headBytes = 0
    for await (const { bytes } of source) {
      digest?.update(bytes)
      scan?.push(bytes)
      size += bytes.length
      window = keepTail(window, bytes)
      let rest = bytes
      if (head) {
        const line = rest.indexOf(0x0a)
        const ends = line === -1 ? null : headBytes + line + 1
        if (ends !== null && ends <= MAX_CHUNK) {
          await this.storeChunk(Buffer.concat([...head, rest.subarray(0, line + 1)]), hashes, report, sliced)
          rest = rest.subarray(line + 1)
          head = null
        } else if (ends === null && headBytes + rest.length < MAX_CHUNK) {
          head.push(rest)
          headBytes += rest.length
          continue
        } else {
          // A first line longer than a chunk is cut with what follows it.
          for (const part of head) for (const chunk of chunker.push(part)) await this.storeChunk(chunk, hashes, report, sliced)
          head = null
        }
      }
      for (const chunk of chunker.push(rest)) await this.storeChunk(chunk, hashes, report, sliced)
    }
    if (head) for (const part of head) for (const chunk of chunker.push(part)) await this.storeChunk(chunk, hashes, report, sliced)
    for (const rest of chunker.end()) for (const chunk of copy ? fineChunks(rest) : [rest]) await this.storeChunk(chunk, hashes, report, sliced)
    return { chunks: Buffer.concat(hashes), digest: digest?.digest() ?? null, tail: windowHash(window, size) }
  }

  /**
   * A reading copy's chunk list after its writer wrote it again (`RewrittenFile`), hashing only what changed. A copy is
   * cut as `storeStream` cuts it whole (`RecordStoreOptions.copyLayout`): its first line a chunk of its own, its body
   * coarsely from there, and its bytes past the body's last coarse cut finely. A cut falls only by the bytes since the
   * one before it, so each chunk of the version before that ends within the bytes the writer kept is the copy's own
   * still, a coarse chunk's length saying which it is (`FINE_MOST`). Only the bytes from the last coarse cut kept on are
   * read again, to find whether the bytes after them make a coarse cut, and only those after the last chunk kept are
   * hashed, or the coarse chunks they made: a copy that grew a line sends that line and its head, not its last 16 KiB
   * cut again. Null when the version wasn't cut this way (a build before cut a copy's head with its body), or its
   * chunks can't be measured: the copy is read whole.
   */
  private async storeRewritten(path: string, size: number, head: Head, rewritten: RewrittenFile, report: CaptureReport): Promise<{ chunks: Buffer; digest: null; tail: Buffer } | null> {
    const { from, to, shift } = rewritten.kept
    const list = WholeVersionSchema.parse(this.prepared("SELECT seq, chunks FROM versions WHERE unit = ? AND seq = ?").get(head.unit, head.seq))
    if (!list || from > MAX_CHUNK) return null
    const sized = this.prepared("SELECT size FROM chunks WHERE hash = ?")
    const hashAt = (index: number) => Buffer.from(list.chunks.subarray(index * HASH_BYTES, (index + 1) * HASH_BYTES))
    const sizeOf = (hash: Buffer): number | null => {
      const row = sized.get(hash)
      return row ? ChunkSizeSchema.parse(row).size : null
    }
    const count = list.chunks.length / HASH_BYTES
    if (count === 0 || sizeOf(hashAt(0)) !== from - shift) return null
    // The chunks of the body before that end within the kept bytes, by where they end in the copy now.
    const coarse: Buffer[] = []
    const fine: Buffer[] = []
    let keptTo = from
    let lastCut = from
    for (let index = 1; index < count; index++) {
      const hash = hashAt(index)
      const each = sizeOf(hash)
      if (each === null) return null
      // The last fine chunk ended where the copy did, not where its bytes cut: it's cut again with what follows it.
      if (keptTo + each > to || (index === count - 1 && each <= FINE_MOST)) break
      keptTo += each
      if (each <= FINE_MOST) fine.push(hash)
      // No copy this build cuts has a coarse chunk after a fine one, nor one a build before cut whose head was a chunk of
      // its own: this refuses only a list cut some other way, which is then read whole.
      else if (fine.length) return null
      else {
        coarse.push(hash)
        lastCut = keptTo
      }
    }
    const hashes: Buffer[] = []
    const heads: Buffer[] = []
    for await (const { bytes } of recordChunks(path, 0, from)) heads.push(bytes)
    await this.storeChunk(Buffer.concat(heads), hashes, report, true)
    hashes.push(...coarse)
    const chunker = new Chunker()
    let cut = false
    for await (const { bytes } of recordChunks(path, lastCut, size, undefined, REWRITE_PIECE)) {
      for (const chunk of chunker.push(bytes)) {
        cut = true
        await this.storeChunk(chunk, hashes, report, true)
      }
    }
    // The bytes past the last coarse cut: cut finely after the fine chunks kept, or wholly where a coarse cut moved it.
    let [rest] = chunker.end()
    if (!cut) {
      hashes.push(...fine)
      rest = rest?.subarray(keptTo - lastCut)
    }
    if (rest?.length) for (const chunk of fineChunks(rest)) await this.storeChunk(chunk, hashes, report, true)
    return { chunks: Buffer.concat(hashes), digest: null, tail: await tailHash(path, size) }
  }

  /** A row, schema or lines version, whose digest the caller took: only its chunk list. */
  private async storeValue(bytes: Buffer, report: CaptureReport): Promise<Buffer> {
    const chunker = new Chunker()
    const hashes: Buffer[] = []
    for (const chunk of [...chunker.push(bytes), ...chunker.end()]) await this.storeChunk(chunk, hashes, report, false)
    return Buffer.concat(hashes)
  }

  private async storeChunk(chunk: Buffer, hashes: Buffer[], report: CaptureReport, sliced: boolean): Promise<void> {
    const hash = chunkHash(chunk)
    hashes.push(hash)
    if (await this.namedAgain(hash, report)) return
    const intent = await this.intentOf(report)
    const place = await this.packs.write(hash, chunk)
    this.prepared("INSERT INTO chunks (hash, pack, offset, stored, size, codec, intent) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(hash, place.pack, place.offset, place.stored, place.size, place.codec, intent)
    report.newChunks += 1
    report.newBytes += place.size
    report.storedBytes += place.stored
    if (this.step) await this.step("written")
    // Committed before the version naming it, it carries this capture's intent: the repack drops it only once the capture failed or its process is gone.
    if (sliced) await this.slice(report)
  }
}

function layoutOf(home: string, records: SessionRecords): SessionLayout {
  const paths: SessionLayout["paths"] = {}
  for (const database of records.databases) {
    const declared = database.tables.filter((table) => table.paths?.length)
    if (declared.length) paths[qualify(records.roots, database.path)] = Object.fromEntries(declared.map((table) => [table.table, table.paths ?? []]))
  }
  return { home, roots: Object.fromEntries(records.roots.map((root) => [root.name, root.path])), paths }
}

// Files and lines

async function databaseFingerprint(database: RecordDatabase): Promise<string> {
  const files = await Promise.all(["", "-wal"].map(async (suffix) => {
    const info = await stat(`${database.path}${suffix}`).catch(() => null)
    return info ? [info.ino, info.size, info.mtimeMs] : null
  }))
  const tables = database.tables.map((table) => [table.table, table.where ?? null, (table.params ?? []).map((param) => tagged(SqlValueSchema.parse(param))), table.immutable ?? false])
  return sha256(Buffer.from(JSON.stringify([files, tables]))).toString("hex")
}

function sameSeen(seen: FileSeen, identity: string | null, mtimeMs: number | null, bytes: number | null): boolean {
  return seen.identity === identity && seen.mtimeMs === mtimeMs && seen.bytes === bytes
}

function keepTail(window: Buffer, bytes: Buffer): Buffer {
  if (bytes.length >= TAIL_BYTES) return Buffer.from(bytes.subarray(bytes.length - TAIL_BYTES))
  const joined = Buffer.concat([window, bytes])
  return joined.length > TAIL_BYTES ? joined.subarray(joined.length - TAIL_BYTES) : joined
}

function windowHash(window: Buffer, size: number): Buffer {
  return createHash("sha256").update(`${size}\n`).update(window).digest()
}

/**
 * The hash of the bytes just before `size`, which a rewrite of the transcript changes: with what's held hidden, as the
 * store holds them, read from far enough before the window that a value crossing into it is found whole.
 */
async function tailHash(path: string, size: number, redaction: HeldRedaction | null = null): Promise<Buffer> {
  let window: Buffer = Buffer.alloc(0)
  const from = Math.max(0, size - TAIL_BYTES - (redaction ? redaction.longest - 1 : 0))
  const read = recordChunks(path, from, size)
  for await (const { bytes } of redaction ? redaction.stream(read) : read) window = keepTail(window, bytes)
  return windowHash(window, size)
}

/** How far a capture takes a transcript: past its last line ending within `LINE_LOOK` of its end, else to its end. */
async function wholeLinesEnd(path: string, size: number): Promise<number> {
  if (size === 0) return 0
  const from = Math.max(0, size - LINE_LOOK)
  let end = -1
  let at = from
  for await (const { bytes } of recordChunks(path, from, size)) {
    const found = bytes.lastIndexOf(0x0a)
    if (found !== -1) end = at + found + 1
    at += bytes.length
  }
  return end === -1 ? size : end
}

/** How far back a capture looks for a transcript's last line ending; a line longer than this is taken as it stands. */
const LINE_LOOK = 4 * 1024 * 1024

/** Adds each of `versions` to `list` once, in the order they first come. */
export function note(list: string[], versions: readonly string[]): void {
  for (const version of versions) if (!list.includes(version)) list.push(version)
}

/**
 * How a session's units of one key range are joined to its list of them. Found by the range in `units (harness, key)`
 * (a plain join), a table of a database many sessions share is every session's rows: a capture of one Devin CLI session
 * walked every Devin session's rows of each table, in one stretch of the sync daemon's loop (14.8 s on 2026-12-02).
 * `shared` reads the session's own units instead (`CROSS JOIN` keeps `session_units` the outer loop), which a session's
 * own database's range already is.
 */
function unitsJoin(shared: boolean): string {
  return shared ? "CROSS JOIN" : "JOIN"
}
