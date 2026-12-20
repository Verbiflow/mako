import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { open, stat } from "node:fs/promises"
import { setImmediate as nextTurn } from "node:timers/promises"
import { join } from "node:path"
import { DatabaseSync as DatabaseSyncConstructor, type DatabaseSync, type StatementSync } from "node:sqlite"
import { z } from "zod"
import { ColdManifest } from "./cold-recovery.js"
import { Chunker, chunkHash, HASH_BYTES } from "./record-chunks.js"
import { plainRecordPath, recordChunks, statRecord } from "./record-files.js"
import type { RecordDatabase, RecordLines, RecordRoot, RecordRow, RecordTable, RecordValue, SessionRecords } from "./harness-records.js"
import { checkRoots, placeIn, qualify, rootFolders } from "./record-roots.js"
import {
  decodeRow, encodeRow, rowIdentity, KEY_DIGESTS, type KeyDigests, KeyDigestsSchema, keyColumns, keyLiteralSql, lookupSql, positionColumns, quoted, registerKeyDigests, rowKeyOf, rowUnitKey, SqlValueSchema, tagged,
} from "./record-rows.js"
import { openReadOnly, NativeStores } from "./read-only-sqlite.js"
import { onWindows } from "./platform.js"
import { STREAMS_ROOT } from "./record-streams.js"
import { DROPPED, repackStore, type RepackOptions, type RepackReport } from "./record-repack.js"
import { planSupersede, supersededPage, supersededTable, type SupersedePlan } from "./record-supersede.js"
import { EVIDENCE_RULES, mergeWriters, STREAM_RUNTIME_SCAN, type RecordWriterRule, type SessionWriters, SessionWritersSchema, type WriterEvidence, type WriterScan, type WriterSource } from "./record-writers.js"
import { namesBuild } from "./runtime-version.js"
import { beginWriting } from "./providers/sqlite-busy.js"
import { inSlices, SLICE_MS as TURN_MS, type Steps } from "./slices.js"
import { HeldPrints, type HeldRedaction } from "./held-redaction.js"
import { schemaInOrder, type SchemaSnapshot, SchemaSnapshotSchema, UserVersionSchema } from "./record-schema.js"
import { appendsOnly, Blob, collect, FingerprintSchema, type Head, KeySchema, linesOf, linesUnitKey, makoFile, placements, SessionAtSchema, type SessionLayout, SessionLayoutSchema, SessionRowSchema, sha256, TableNameSchema, UnitHeadSchema, type UnitRole, UnitRoleSchema, UnitRowSchema, type VersionKind, VersionKindSchema, WRITERS } from "./record-units.js"
import { type RestoreInput, type RestoreReport, type RestoreSource, StoreRestore } from "./record-restore.js"
import { SCHEMA_VERSION } from "./record-format.js"
import { type CaptureIntent, type CaptureReport, ContentVersionSchema, DataVersionSchema, type RecordStoreOptions, STORE_WRITE_WAIT_MS, type Writer } from "./record-store-core.js"
import { capturePages, ChangedUnitsSchema, ChunkPlaceSchema, EXPORT_VERSION_COLUMNS, exportedVersion, ExportUnitSchema, extendLayout, HELD_STAMP, LastCaptureSchema, RecordStoreCrossing, WholeVersionSchema } from "./record-store-crossing.js"

export { decodeRow, encodeRow, taggedRow } from "./record-rows.js"
// What `@mako/sessions/record-store` has always published, from the modules that now keep it.
export { recordStoreStanding } from "./record-format.js"
export { recordedPaths, recordWritersAt } from "./record-lookup.js"
export type { CaptureReport, RecordStoreOptions } from "./record-store-core.js"
export type { CapturedBytes, CaptureHeads, ExportPage, HeldContent, PushState } from "./record-store-crossing.js"

/**
 * Mako's copy of every session's records, as the harness wrote them.
 *
 * A **unit** is the smallest thing a harness writes on its own: one file,
 * one row, a database's schema, or a session's lines in a shared index. Its
 * key is logical: named by the root it lies under (`record-roots.ts`),
 * without the encoding, and for Codex without the date folder or
 * `archived_sessions`, so a rollout Codex compressed or archived, or the same
 * session on another machine, is the same unit. A unit's history is a list of
 * **versions**, each appending to the one before, replacing it, or deleting
 * it. A version's bytes are content-defined chunks (`record-chunks.ts`), each
 * stored once by hash.
 *
 * Capture reads only what changed: a file whose placement (path, inode,
 * size, mtime) is unchanged isn't opened; an append-only file is read from
 * where the last version ended, once the bytes before that point check out;
 * a database unchanged since the last capture isn't opened, and rows are
 * compared by content hash. A harness's database is read in short
 * transactions, so a large first capture never holds back the harness's
 * checkpoint, and the store commits as it goes, so a capture cut short keeps
 * what it took and other work runs between its slices.
 *
 * Restore writes a session as its newest versions have it: whole where
 * nothing is there, appending where the destination holds an earlier
 * version. Where the destination went on without Mako, its copy is never
 * written: given the harness's fork rule (`RecordFork`), the arriving
 * version becomes a new session beside it, as the harness writes its own
 * forks, under an id the same restore always derives again; without one,
 * nothing is written.
 */

/** Captures a store reads through to find a session's while they aren't indexed (`capturesFound`): a few milliseconds. */
const UNINDEXED_CAPTURES = 20_000
const CaptureIdsSchema = z.lazy(() => z.object({ ids: z.string() }))
/** A capture's time, as `lastCaptureAt` reads it. */
const CaptureAtSchema = z.lazy(() => z.object({ at: z.number() }).optional())
const ColdVersionSchema = ExportUnitSchema.omit({ held: true }).extend(EXPORT_VERSION_COLUMNS)
/** What forgetting a session dropped (`RecordStore.forget`). */
type DroppedSession = { units: number; versions: number }
/** A cold mark's row (`RecordStore.evictCold`). */
const ColdRowSchema = z.lazy(() => z.object({ harness: z.string(), nativeId: z.string(), capture: z.number(), fingerprint: z.string(), paths: z.string(), children: z.string(), bytes: z.number(), at: z.number() }))
const PathListSchema = z.lazy(() => z.array(z.string()))
const CaptureHeadSchema = z.lazy(() => z.object({ capture: z.number(), bytes: z.number(), at: z.number() }))
const VersionCountSchema = z.lazy(() => z.object({ versions: z.number() }))
/**
 * Detached session ids stay reserved until maintenance has removed every reference.
 */
const CleanupSchema = z.lazy(() => z.object({ id: z.number(), mark: z.string(), replaced: z.number() }).optional())
const DestinationSchema = z.lazy(() => z.object({ remote: z.string().nullable() }))
const WritesSchema = z.lazy(() => z.object({ writes: z.number() }))
// No other reader may see half a unit. Defer an individually oversized unit before touching the provider.
const UNIT_VERSIONS = 4096
const UNIT_HASHES = 2048
const CLEANUP_ROWS = 128
const RetiredRowSchema = z.lazy(() => z.object({ mark: z.string() }).optional())
const RetiredSchema = z.lazy(() => z.object({
  harness: z.string(), nativeId: z.string(), capture: z.number(), fingerprint: z.string(), paths: PathListSchema,
  children: PathListSchema, bytes: z.number(), at: z.number(),
  stub: z.object({ listing: z.string(), owner: z.string(), digest: z.string(), writers: SessionWritersSchema.nullable(), native: z.boolean() }),
}))
export type RetiredSession = z.infer<typeof RetiredSchema>
export type ColdMark = Omit<RetiredSession, "stub"> & Partial<Pick<RetiredSession, "stub">>
const coldMarkOf = (row: z.infer<typeof ColdRowSchema>): ColdMark => ({ ...row, paths: PathListSchema.parse(JSON.parse(row.paths)), children: PathListSchema.parse(JSON.parse(row.children)) })

/** Superseded versions one turn of `RecordStore.supersede` drops: a copy's chunk lists are a few KB to tens of KB each. */
const SUPERSEDE_A_TURN = 500

/** How far back from an append cursor a capture checks that nothing before it was rewritten. */
const TAIL_BYTES = 64 * 1024
/** A rewritten file is read this much at a time (`storeRewritten`): most of the time, the first chunk or two are all it cuts before it takes the rest as it was. */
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
const LISTING = "listing"
/** The mark (`marks`) that says the session's children's paths are kept (`child_paths`): by a capture whose records named them, or the backfill's link (`keepChildPaths`). */
const CHILDREN_LINKED = "children linked"

export interface CaptureInput {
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

// Mako's index, as its rows read back.

const SessionSummarySchema = z.lazy(() => z.object({ harness: z.string(), nativeId: z.string(), units: z.number(), bytes: z.number() }))
export type SessionSummary = z.infer<typeof SessionSummarySchema>

/** The newest mtime among a session's stream files, as the store last captured them (`RecordStore.streamsWritten`). */
const StreamsWrittenSchema = z.lazy(() => z.object({ at: z.number().nullable() }))

const UnitSummarySchema = z.lazy(() => z.object({
  id: z.number(), key: z.string(), role: UnitRoleSchema, path: z.string().nullable(), versions: z.number(), size: z.number(), kind: VersionKindSchema,
}))
type UnitSummary = z.infer<typeof UnitSummarySchema>

const CaptureSummarySchema = z.lazy(() => z.object({
  harness: z.string(), nativeId: z.string(), at: z.number(), versions: z.number(), newBytes: z.number(), storedBytes: z.number(), ms: z.number(),
  waitedMs: z.number(), reads: z.number(), longestReadMs: z.number(), rowsRead: z.number(), rowsMatched: z.number(),
}))
type CaptureSummary = z.infer<typeof CaptureSummarySchema>

/** A unit's newest version, as far as capture and restore compare it. */
const UnitKeySchema = z.lazy(() => z.object({ id: z.number(), key: z.string() }))
const ChunkSizeSchema = z.lazy(() => z.object({ size: z.number() }))
const HeadRowSchema = z.lazy(() => z.object({ kind: VersionKindSchema, size: z.number(), digest: Blob.nullable(), tail: Blob.nullable() }))
const VersionRowSchema = z.lazy(() => z.object({
  seq: z.number(), kind: VersionKindSchema, at: z.number(), size: z.number(), chunkBytes: z.number(), captured_at: z.number(), digest: Blob.nullable(),
  writer: z.string().nullable(), writer_source: z.enum(["record", "observed"]).nullable(),
}))
const SizedVersionSchema = z.lazy(() => z.object({ kind: VersionKindSchema, size: z.number() }))
const ChunkEntrySchema = ChunkPlaceSchema.extend({ hash: Blob })
const CountSchema = z.lazy(() => z.object({ n: z.number() }))
const NewestSeqSchema = z.lazy(() => z.object({ seq: z.number().nullable() }))
const WriterRowSchema = z.lazy(() => z.object({ writer: z.string() }))
const PathRowSchema = z.lazy(() => z.object({ path: z.string() }))
/** A table's mark: the session's highest rowid and the digest of its keys, when the capture that set it took every row it listed. */
const KeysMarkSchema = z.lazy(() => z.object({ through: z.string().regex(/^-?\d+$/).transform((value) => BigInt(value)), keys: z.string() }))
type KeysMark = z.infer<typeof KeysMarkSchema>
const KeyDigestRowSchema = z.lazy(() => z.object({ digests: z.string().nullable(), through: z.bigint().nullable() }))
const SchemaStatementSchema = z.lazy(() => z.object({ sql: z.string() }))

const HeldStampSchema = z.lazy(() => z.object({ harness: z.string(), nativeId: z.string(), stamp: z.string() }))

interface StoreStats {
  sessions: number
  units: number
  versions: number
  chunks: number
  /** Distinct chunk bytes, before and after compression. */
  bytes: number
  stored: number
}

interface VersionSummary {
  seq: number
  kind: VersionKind
  at: number
  size: number
  chunks: number
  capturedAt: string
  digest: string | null
  /** The harness version that wrote what the version took, and where that's known from; null when nothing says. */
  writer: { versions: string[]; source: WriterSource } | null
}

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

export class RecordStore extends RecordStoreCrossing {
  private readonly preparedRetirements = new WeakMap<RetiredSession, string>()
  /** What each capture in progress observed of its session's writers. */
  private readonly takings = new WeakMap<CaptureReport, Taking>()
  /** `RecordStoreOptions.fileDigests`. */
  private readonly fileDigests: boolean
  /** `RecordStoreOptions.held`. */
  private readonly held: HeldPrints | null
  /** What each capture in progress hides, read as it began. */
  private readonly redactions = new WeakMap<CaptureReport, HeldRedaction>()
  /** What a restore reads of this store (`record-restore.ts`). */
  private readonly source: RestoreSource = {
    prepared: (sql) => this.prepared(sql),
    versionBytes: (unit, seq) => this.versionBytes(unit, seq),
    unitContent: (unit, upTo) => this.unitContent(unit, upTo),
    lastContentSeq: (unit) => this.lastContentSeq(unit),
    contentSize: (unit) => this.contentSize(unit),
    head: (unit) => this.head(unit),
    unitByKey: (harness, key) => this.unitByKey(harness, key),
    mark: (session, name) => this.mark(session, name),
    writers: (harness, nativeId) => this.writers(harness, nativeId),
  }

  constructor(folder: string, private readonly stores: NativeStores, options: RecordStoreOptions = {}) {
    super(folder, options)
    this.fileDigests = options.fileDigests ?? true
    this.held = options.held === undefined ? new HeldPrints(folder) : options.held
  }

  /** Takes what's new in a session's records. A session's captures run one after another; other work runs between the slices of a long one. */
  capture(input: CaptureInput): Promise<CaptureReport> {
    this.writable()
    const session = `${input.harness}\n${input.nativeId}`
    const before = this.capturing.get(session)
    const run = (before ? before.catch(() => undefined) : Promise.resolve()).then(() => this.serially(() => this.captureNow(input)))
    this.capturing.set(session, run)
    const settled = () => {
      if (this.capturing.get(session) === run) this.capturing.delete(session)
    }
    run.then(settled, settled)
    return run
  }

  /** Writes a session into a home; waits for a capture of it in progress, so it never restores half of one. */
  async restore(input: RestoreInput): Promise<RestoreReport> {
    await this.capturing.get(`${input.harness}\n${input.nativeId}`)?.catch(() => undefined)
    const restoring = (await this.held?.current()) ?? null
    return this.serially(() => new StoreRestore(this.source, input.stores ?? this.stores, restoring).restoreNow(input))
  }

  /**
   * The session as it stood when Mako had captured it by `asOf` (a capture
   * time), written whole into `home`, which holds none of it: each unit at
   * its newest version captured by then, a unit first captured later left
   * out. A journal that names a span of a session (`BaseSource.span`) reads
   * it back this way once the harness has rewritten the session since, so
   * the history it continues is the one it was. Nothing is compared or
   * forked: `home` is Mako's own, made for the read.
   */
  async restoreAsOf(input: { harness: string; nativeId: string; home: string; asOf: number; roots?: RecordRoot[] }): Promise<RestoreReport> {
    await this.capturing.get(`${input.harness}\n${input.nativeId}`)?.catch(() => undefined)
    return this.serially(() => new StoreRestore(this.source, this.stores, null).restoreAsOfNow(input))
  }

  /**
   * Closes once the work in progress ends; work asked for after that fails.
   * A capture still under way (it waits for its next slice) ends here: its
   * intent is marked ended, so the repack drops what it stored and never
   * named, and this owner's lock goes.
   */
  async close(): Promise<void> {
    if (this.closed) return
    await this.turns.take()
    try {
      if (this.closed) return
      this.closed = true
      if (this.intentsTaken && this.opened === "write") {
        try {
          this.prepared("UPDATE intents SET ended = ? WHERE owner = ? AND ended IS NULL").run(Date.now(), this.owner.id)
        } catch (error) {
          // A store raised under this one refuses the write; the lock let go below says the same, once this process ends.
          console.warn("The record store's open captures could not be marked ended", this.folder, error instanceof Error ? error.message : error)
        }
      }
      await this.packs.close()
      this.committed?.db.close()
      this.committed = null
      this.db.close()
      await this.owner.release()
    } finally {
      this.turns.give()
    }
  }

  sessions(harness?: string): SessionSummary[] {
    return SessionSummarySchema.array().parse(this.prepared(`
      SELECT s.harness, s.native_id AS nativeId, count(u.id) AS units, coalesce(sum(v.size), 0) AS bytes
      FROM sessions s JOIN session_units su ON su.session = s.id JOIN units u ON u.id = su.unit
      LEFT JOIN versions v ON v.unit = u.id AND v.seq = u.head
      WHERE ?1 IS NULL OR s.harness = ?1 GROUP BY s.id ORDER BY s.harness, s.native_id`)
      .all(harness ?? null))
  }

  /**
   * Whether the store holds any of the session's records: a version of one of its units, as `units` lists them, found
   * by the first. Asked as each page of a session read back is (`RecordReads.holds`) and before each capture, where
   * `units` read every unit to count them: a Cursor agent's store is 450 thousand, 0.4 to 2 s and hundreds of MB of
   * the sync daemon's heap each time, which retired it for its memory as a host started (2026-12-02).
   */
  holdsSession(harness: string, nativeId: string): boolean {
    return this.prepared(`
      SELECT 1 FROM sessions s JOIN session_units su ON su.session = s.id JOIN units u ON u.id = su.unit
      JOIN versions v ON v.unit = u.id AND v.seq = u.head
      WHERE s.harness = ? AND s.native_id = ? LIMIT 1`).get(harness, nativeId) !== undefined
  }

  /**
   * When the store last captured the session, as `captures` says it with a limit of one, read by the session's own
   * rows: by the captures' index (`indexCaptures`) where there is one. Asked at every page of a session read back
   * (`RecordReads`), where `captures` walked the table back from its newest row through every other session's:
   * most of 1.4 million rows for a session captured weeks ago, 0.25 to 1.9 s a page, on the sync daemon's loop.
   */
  lastCaptureAt(harness: string, nativeId: string): number | null {
    const session = this.sessionId(harness, nativeId, false)
    if (session === null) return null
    return CaptureAtSchema.parse(this.prepared("SELECT at FROM captures WHERE session = ? ORDER BY id DESC LIMIT 1").get(session))?.at ?? null
  }

  /**
   * Indexes the captures by session (`lastCaptureAt`; a session's newest capture for the uploads, `captureHeads`, and
   * `captured`), once. Built in a backfill pass's own process: on 1.4 million captures it takes seconds, and the sync
   * daemon's loop serves the windows. A build that doesn't know the index writes captures through it as any.
   *
   * With their bytes beside them (`captures_by_session_bytes`): a session's newest capture and what all its captures
   * stored (`captureHead`, asked of every cold Thread's Sessions each hour) are read from the index alone. Read through
   * the table, one session of 268,000 captures took 415 ms with its pages cached, all 1,710 sessions 3.4 s, and with
   * them out of the cache the hourly cold pass held the daemon's loop 4 to 8 s three times an hour (2026-12-03); from
   * the index, 13 ms and 98 ms.
   */
  indexCaptures(): Promise<void> {
    this.writable()
    return this.serially(async () => {
      await beginWriting(this.db, STORE_WRITE_WAIT_MS)
      try {
        this.db.exec("CREATE INDEX IF NOT EXISTS captures_by_session ON captures (session, id)")
        this.db.exec("CREATE INDEX IF NOT EXISTS captures_by_session_bytes ON captures (session, id, stored_bytes)")
        this.db.exec("COMMIT")
      } catch (error) {
        this.rollback()
        throw error
      }
    })
  }

  /**
   * Whether a session's captures are found without reading them all: indexed by session (`indexCaptures`), or few enough
   * that reading them all is quick (a store its first backfill pass hasn't indexed yet).
   */
  capturesFound(): boolean {
    if (this.prepared("SELECT 1 AS found FROM sqlite_master WHERE type = 'index' AND name = 'captures_by_session'").get()) return true
    return (LastCaptureSchema.parse(this.prepared("SELECT max(id) AS last FROM captures").get()).last ?? 0) < UNINDEXED_CAPTURES
  }

  /** Captures that took versions or were slow, newest first. */
  captures(options: { harness?: string; nativeId?: string; limit?: number } = {}): CaptureSummary[] {
    return CaptureSummarySchema.array().parse(this.prepared(`
      SELECT s.harness, s.native_id AS nativeId, c.at, c.versions, c.new_bytes AS newBytes, c.stored_bytes AS storedBytes, c.ms, c.waited_ms AS waitedMs, c.reads, c.longest_read_ms AS longestReadMs, c.rows_read AS rowsRead, c.rows_matched AS rowsMatched
      FROM captures c JOIN sessions s ON s.id = c.session
      WHERE (?1 IS NULL OR s.harness = ?1) AND (?2 IS NULL OR s.native_id = ?2)
      ORDER BY c.id DESC LIMIT ?3`)
      .all(options.harness ?? null, options.nativeId ?? null, options.limit ?? 50))
  }

  /** The stamp the session's last finished capture was given (`CaptureInput.stamp`); null when none was. */
  heldStamp(harness: string, nativeId: string): string | null {
    const session = this.sessionId(harness, nativeId, false)
    return session === null ? null : this.mark(session, HELD_STAMP) ?? null
  }

  /**
   * Replaces the session's held stamp `from` with `to`, only if it's still
   * `from`: pruning a stream file the store holds whole changes what the
   * stamp says of the session's streams, not what the store holds of it.
   */
  restamp(harness: string, nativeId: string, from: string, to: string): Promise<boolean> {
    this.writable()
    return this.serially(async () => {
      const session = this.sessionId(harness, nativeId, false)
      if (session === null) return false
      return await this.written(() => Number(this.prepared("UPDATE marks SET fingerprint = ? WHERE session = ? AND name = ? AND fingerprint = ?").run(to, session, HELD_STAMP, from).changes) > 0)
    })
  }

  /** Every session's held stamp, by `<harness>\n<native id>`, in one read. */
  heldStamps(): Map<string, string> {
    const rows = HeldStampSchema.array().parse(this.prepared(`
      SELECT s.harness, s.native_id AS nativeId, m.fingerprint AS stamp FROM marks m JOIN sessions s ON s.id = m.session WHERE m.name = ?`).all(HELD_STAMP))
    return new Map(rows.map((row) => [`${row.harness}\n${row.nativeId}`, row.stamp]))
  }

  /** The rail's row kept with the session's captures (`CaptureInput.listing`), or null when none was. */
  listing(harness: string, nativeId: string): string | null {
    const session = this.sessionId(harness, nativeId, false)
    return session === null ? null : this.mark(session, LISTING) ?? null
  }

  /** Every session's kept row (`CaptureInput.listing`), in one read: what the catalog lists once a harness deletes a session. */
  listings(): string[] {
    const rows = FingerprintSchema.array().parse(this.prepared(this.access === "read" ? "SELECT fingerprint FROM marks WHERE name = ?" :
      `SELECT m.fingerprint FROM marks m JOIN sessions s ON s.id = m.session WHERE m.name = ?
       AND NOT EXISTS (SELECT 1 FROM retired r WHERE r.harness = s.harness AND r.native_id = s.native_id AND r.state = 'cold')
       UNION ALL SELECT json_extract(mark, '$.stub.listing') AS fingerprint FROM retired WHERE state = 'cold'`).all(LISTING))
    return rows.map((row) => row.fingerprint)
  }

  /**
   * Keeps `listing` as the session's row, and `path` as a place it's found
   * by (`sessionAt`), without a capture: the row of a session its harness
   * deleted before captures kept one. False when the store holds no such
   * session.
   */
  keepListing(harness: string, nativeId: string, path: string, listing: string): Promise<boolean> {
    this.writable()
    return this.serially(async () => {
      const session = this.sessionId(harness, nativeId, false)
      if (session === null) return false
      await beginWriting(this.db, STORE_WRITE_WAIT_MS)
      try {
        this.prepared("INSERT INTO session_paths (path, session) VALUES (?, ?) ON CONFLICT (path) DO UPDATE SET session = excluded.session").run(path, session)
        this.setMark(session, LISTING, listing)
        this.db.exec("COMMIT")
        return true
      } catch (error) {
        this.rollback()
        throw error
      }
    })
  }

  /**
   * Whether the session was taken whole from another store (`importSession` with the remote it came from): a pull
   * commits a session's versions together once every chunk is here, so what it took is a finished copy, as a capture's.
   */
  pulled(harness: string, nativeId: string): boolean {
    const session = this.sessionId(harness, nativeId, false)
    return session !== null && Boolean(this.prepared("SELECT 1 FROM remote_sessions WHERE session = ? LIMIT 1").get(session))
  }

  /** Whether a capture of the session ever finished: one kept its stamp, or recorded itself. Slices of a capture that stopped don't count. */
  captured(harness: string, nativeId: string): boolean {
    const session = this.sessionId(harness, nativeId, false)
    if (session === null) return false
    return this.mark(session, HELD_STAMP) !== undefined || Boolean(this.prepared("SELECT 1 FROM captures WHERE session = ? LIMIT 1").get(session))
  }

  /** The paths captures of the session named (`CaptureInput.path`). */
  pathsOf(harness: string, nativeId: string): string[] {
    const session = this.sessionId(harness, nativeId, false)
    if (session === null) return []
    return PathRowSchema.array().parse(this.prepared("SELECT path FROM session_paths WHERE session = ? ORDER BY path").all(session)).map((row) => row.path)
  }

  /**
   * The names of the roots a session's records lie under: those its layout keeps (whose store they're from), and any
   * its units name besides.
   */
  rootNames(harness: string, nativeId: string): string[] {
    const found = SessionRowSchema.optional().parse(this.prepared("SELECT id, layout FROM sessions WHERE harness = ? AND native_id = ?").get(harness, nativeId))
    if (!found?.layout) return []
    return [...new Set([...Object.keys(SessionLayoutSchema.parse(JSON.parse(found.layout)).roots), ...this.unitRoots(found.id)])]
  }

  /** The roots a session's units are named under (`codex:sessions/…` is under `codex`). */
  private unitRoots(session: number): string[] {
    const rows = z.object({ root: z.string() }).array().parse(this.prepared("SELECT DISTINCT substr(u.key, 1, instr(u.key, ':') - 1) AS root FROM session_units s JOIN units u ON u.id = s.unit WHERE s.session = ? AND instr(u.key, ':') > 1").all(session))
    return rows.map((row) => row.root)
  }

  /**
   * A capture's layout: its records' roots, and every root it doesn't name that the session's units still lie under,
   * where the layout before had it (a pruned stream's, a folder gone since), so each unit has a place to be restored
   * to. One the layout before kept under its home is put under this one's.
   */
  private layoutKept(session: number, home: string, records: SessionRecords): SessionLayout {
    const layout = layoutOf(home, records)
    const found = z.object({ layout: z.string().nullable() }).optional().parse(this.prepared("SELECT layout FROM sessions WHERE id = ?").get(session))
    if (!found?.layout) return layout
    const before = SessionLayoutSchema.parse(JSON.parse(found.layout))
    extendLayout(layout, before, new Set(this.unitRoots(session)))
    return layout
  }

  /** The keys of `harness`'s units matching a GLOB `pattern`: a stream's file by its launch, once the session's id took it. */
  unitKeys(harness: string, pattern: string): string[] {
    return KeySchema.array().parse(this.prepared("SELECT key FROM units WHERE harness = ? AND key GLOB ? ORDER BY key").all(harness, pattern)).map((row) => row.key)
  }

  /**
   * Drops a session the person deleted in Mako: its units no other session
   * shares, with every version, and everything that names it. A session its
   * harness deleted is never forgotten; its records are what's left of it.
   * The chunks stay in the packs, unnamed, until a repack leaves them out.
   */
  async forget(harness: string, nativeId: string): Promise<{ units: number; versions: number }> {
    this.writable()
    await this.capturing.get(`${harness}\n${nativeId}`)?.catch(() => undefined)
    return this.serially(async () => {
      const session = this.sessionId(harness, nativeId, false)
      // Find the copy's diagnostic rows before taking the writer. If another
      // process changed the store during the walk, discard the entire plan.
      const scan = this.newestOnly && session !== null && !this.capturesFound()
      const stamp = scan ? this.writerStamp() : undefined
      const ids = scan ? await inSlices(this.copyCaptureIds(session)) : undefined
      await beginWriting(this.db, STORE_WRITE_WAIT_MS)
      try {
        if (stamp !== undefined && (stamp !== this.writerStamp() || this.sessionId(harness, nativeId, false) !== session))
          throw new Error("The copy store changed during cleanup.")
        this.clearCold(harness, nativeId)
        const dropped = session === null ? { units: 0, versions: 0 } : this.dropSession(session, ids)
        this.db.exec("COMMIT")
        return dropped
      } catch (error) {
        this.rollback()
        throw error
      }
    })
  }

  /**
   * In the write transaction under way: the session's units no other session shares, with every version, and every
   * row that names it, its chunks left to the repack (`forget`).
   */
  private dropSession(session: number, captureIds?: readonly string[]): DroppedSession {
    // Each of the session's units that no other session names, found by the unit index, not by listing every other session's units.
    const own = "SELECT su.unit FROM session_units su WHERE su.session = ?1 AND NOT EXISTS (SELECT 1 FROM session_units o WHERE o.unit = su.unit AND o.session != ?1)"
    // What the dropped versions named is a candidate for the repack to drop, once it finds no other version names it.
    const orphan = this.prepared("INSERT OR IGNORE INTO orphans (hash) VALUES (?)")
    for (const row of this.prepared(`SELECT chunks FROM versions WHERE unit IN (${own})`).iterate(session)) {
      const list = ContentVersionSchema.pick({ chunks: true }).parse(row).chunks
      for (let at = 0; at < list.length; at += HASH_BYTES) orphan.run(list.subarray(at, at + HASH_BYTES))
    }
    const versions = Number(this.prepared(`DELETE FROM versions WHERE unit IN (${own})`).run(session).changes)
    const units = Number(this.prepared(`DELETE FROM units WHERE id IN (${own})`).run(session).changes)
    // What remotes are known to hold of it goes too: a session made later may be given its number again.
    if (captureIds) {
      const remove = this.prepared("DELETE FROM captures WHERE session = ? AND id IN (SELECT value FROM json_each(?))")
      for (const page of captureIds) remove.run(session, page)
    } else this.prepared("DELETE FROM captures WHERE session = ?").run(session)
    for (const table of ["session_units", "session_paths", "child_paths", "marks", "remote_pushed", "remote_session_units", "remote_sessions", "remote_whole", "session_changes", "session_unit_changes"]) this.prepared(`DELETE FROM ${table} WHERE session = ?`).run(session)
    this.prepared("DELETE FROM sessions WHERE id = ?").run(session)
    this.raiseDropGeneration()
    return { units, versions }
  }

  /** Only the selected copy's IDs cross into the write transaction. Keep
   * each list encoded for SQLite to look up by primary key at deletion. */
  private *copyCaptureIds(session: number): Steps<string[]> {
    const through = LastCaptureSchema.parse(this.prepared("SELECT max(id) AS last FROM captures").get()).last ?? 0
    const pages: string[] = []
    const find = this.prepared("SELECT json_group_array(id) AS ids FROM captures WHERE id BETWEEN ? AND ? AND session = ?")
    for (const [first, last] of capturePages(this.db, through)) {
      const { ids } = CaptureIdsSchema.parse(find.get(first, last, session))
      if (ids !== "[]") pages.push(ids)
      yield
    }
    return pages
  }

  /** A capture that saw a chunk held before it became a candidate must start over. */
  private raiseDropGeneration(): void {
    this.prepared(`INSERT INTO meta (key, value) VALUES (?, '1') ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`).run(DROPPED)
  }

  /** Only this session's units, in one committed snapshot. A gap cannot be replayed by a fresh store. */
  *coldDigest(harness: string, nativeId: string, retiring = false): Steps<string> {
    // An export may still have a snapshot open on the usual committed reader. A
    // verification must observe every commit made before the writer fence was taken.
    const snapshot = new DatabaseSyncConstructor(join(this.folder, "records.sqlite"), { readOnly: true })
    const manifest = new ColdManifest()
    try {
      snapshot.exec("BEGIN")
      const found = SessionRowSchema.optional().parse(snapshot.prepare("SELECT id, layout FROM sessions WHERE harness = ? AND native_id = ?").get(harness, nativeId))
      if (!found?.layout) throw new Error("There is no session layout.")
      const head = { harness, nativeId, layout: SessionLayoutSchema.parse(JSON.parse(found.layout)) }
      const rows = snapshot.prepare(`SELECT u.id, u.key, u.role, u.head, u.seen_path, u.places,
        v.seq, v.kind, v.at, v.size, v.digest, v.tail, v.chunks, v.detail, v.writer, v.writer_source
        FROM session_units su CROSS JOIN units u ON u.id = su.unit LEFT JOIN versions v ON v.unit = u.id
        WHERE su.session = ? ORDER BY su.unit, v.seq`)
      const databases = new Set<string>()
      const complete = snapshot.prepare("SELECT 1 FROM marks WHERE session = ? AND name = ? AND fingerprint != ''")
      let previous = 0
      let next = 0
      let end = 0
      let count = 0
      let hashes = 0
      for (const raw of rows.iterate(found.id)) {
        const row = ColdVersionSchema.parse(raw)
        if (row.id !== previous) {
          if (next !== end) throw new Error("A unit is incomplete.")
          if (row.role === "row" || row.role === "schema") {
            const name = row.key.split("\t", 1)[0]!
            if (!databases.has(name) && !complete.get(found.id, name)) throw new Error("An incomplete database cannot be restored.")
            databases.add(name)
          }
          previous = row.id
          hashes = 0
          next = 0
          end = row.head + 1
        }
        hashes += row.chunks.length / HASH_BYTES
        if (retiring && (end > UNIT_VERSIONS || hashes > UNIT_HASHES)) throw new Error("A single unit is too large to retire safely.")
        if (row.seq !== next++) throw new Error("A version is missing.")
        manifest.add({ key: row.key, role: row.role, path: row.seen_path, places: row.places }, exportedVersion(row))
        if (++count % 128 === 0) yield
      }
      if (next !== end) throw new Error("A unit is incomplete.")
      return yield* manifest.digest(head)
    } finally {
      snapshot.close()
      manifest.close()
    }
  }

  /** SQLite counts commits on other connections separately from this one's own writes. */
  private writerStamp(): string {
    const other = DataVersionSchema.parse(this.prepared("PRAGMA data_version").get()).data_version
    const local = WritesSchema.parse(this.prepared("SELECT total_changes() AS writes").get()).writes
    return `${other}:${local}`
  }

  /** Commit the pending mark before touching native files. Repeat the local comparison after
   * the network reads, then fence every write through the provider's last check and detachment.
   * Even a shared unit losing a version need not change the session's newest capture. */
  async prepareCold(mark: RetiredSession, current: () => boolean): Promise<boolean> {
    this.writable()
    const { harness, nativeId, stub } = mark
    if (this.db.isTransaction || !current() || mark.paths.length + mark.children.length > CLEANUP_ROWS) return false
    const stamp = this.writerStamp()
    if (await inSlices(this.coldDigest(harness, nativeId, true), TURN_MS, () => !current()) !== stub.digest) return false
    return this.serially(() => this.written(() => {
      if (this.writerStamp() !== stamp || !current() || this.pendingCold(harness, nativeId) || this.restoringCold(harness, nativeId)) return false
      const owns = (session: { harness: string; nativeId: string } | null) => session?.harness === harness && session.nativeId === nativeId
      if (!mark.paths.every(path => owns(this.sessionAt(path))) || !mark.children.every(path => owns(this.parentAt(path))) ||
          this.listing(harness, nativeId) !== stub.listing) return false
      this.clearCold(harness, nativeId)
      this.prepared("INSERT INTO retired VALUES (?, ?, ?, 'pending')").run(harness, nativeId, JSON.stringify(RetiredSchema.parse(mark)))
      const add = this.prepared("INSERT INTO retired_paths VALUES (?, ?, ?)")
      for (const path of new Set([...mark.paths, ...mark.children])) add.run(path, harness, nativeId)
      this.preparedRetirements.set(mark, this.writerStamp())
      return true
    }))
  }

  /** A partial provider transfer may leave a file without the index needed to resume it. */
  interruptedPaths(): Set<string> {
    const paths = new Set<string>()
    for (const row of this.prepared(`SELECT p.path FROM retired r JOIN retired_paths p ON p.harness = r.harness AND p.native_id = r.native_id
      WHERE r.state IN ('pending', 'warming') AND json_extract(r.mark, '$.stub.native')`).iterate())
      paths.add(PathRowSchema.parse(row).path)
    return paths
  }

  pendingCold(harness: string, nativeId: string): boolean {
    return !!this.prepared("SELECT 1 FROM retired WHERE harness = ? AND native_id = ? AND state = 'pending'").get(harness, nativeId)
  }

  restoringCold(harness: string, nativeId: string): boolean {
    return !!this.prepared("SELECT 1 FROM retired WHERE harness = ? AND native_id = ? AND state = 'warming'").get(harness, nativeId)
  }

  /** Read back after commit, and inside the transaction which lets the capture go. */
  preparedCold(mark: RetiredSession): boolean {
    return !this.capturing.has(`${mark.harness}\n${mark.nativeId}`) && this.preparedRetirements.get(mark) === this.writerStamp() && this.pendingMatches(mark)
  }

  private pendingMatches(mark: RetiredSession): boolean {
    const { harness, nativeId } = mark
    const row = this.prepared("SELECT mark FROM retired WHERE harness = ? AND native_id = ? AND state = 'pending'").get(harness, nativeId)
    if (row?.mark !== JSON.stringify(RetiredSchema.parse(mark))) return false
    return this.pathsReady(mark)
  }

  private pathsReady(mark: RetiredSession): boolean {
    const { harness, nativeId } = mark
    const expected = new Set([...mark.paths, ...mark.children])
    for (const row of this.prepared("SELECT path FROM retired_paths WHERE harness = ? AND native_id = ?").iterate(harness, nativeId))
      if (!expected.delete(PathRowSchema.parse(row).path)) return false
    return expected.size === 0
  }

  /** A definite refusal can be tried later. Unknown outcomes keep their pending mark and local records. */
  cancelCold(mark: RetiredSession, previous: RetiredSession | null): Promise<void> {
    this.writable()
    return this.serially(() => this.written(() => {
      if (!this.pendingMatches(mark)) return
      if (previous) this.prepared("UPDATE retired SET state = 'read', mark = ? WHERE harness = ? AND native_id = ?")
        .run(JSON.stringify(previous), mark.harness, mark.nativeId)
      else this.clearCold(mark.harness, mark.nativeId)
    }))
  }

  /** The committed stub and its lookup paths must survive in the very transaction that drops the records. */
  async evictCold(mark: RetiredSession, current: () => boolean): Promise<boolean> {
    this.writable()
    const { harness, nativeId } = mark
    await this.capturing.get(`${harness}\n${nativeId}`)?.catch(() => undefined)
    return this.serially(() => this.written(() => {
      const session = this.sessionId(harness, nativeId, false)
      if (session === null || !this.preparedCold(mark) || !current()) return false
      this.prepared("UPDATE retired SET state = 'cold' WHERE harness = ? AND native_id = ?").run(harness, nativeId)
      // Commit the visibility change and the work it leaves in one short transaction. All
      // dependent rows keep their old owner number until repack reclaims them in batches.
      const saved = JSON.stringify(RetiredSchema.parse(mark))
      this.prepared("INSERT INTO retired_cleanup (id, mark) VALUES (?, ?)").run(session, saved)
      for (const path of mark.paths) this.prepared("DELETE FROM session_paths WHERE path = ? AND session = ?").run(path, session)
      for (const path of mark.children) this.prepared("DELETE FROM child_paths WHERE path = ? AND session = ?").run(path, session)
      this.prepared("DELETE FROM sessions WHERE id = ?").run(session)
      this.raiseDropGeneration()
      if (JSON.stringify(this.coldMark(harness, nativeId)) !== saved || !this.pathsReady(mark)) throw new Error("The recovery mark could not be saved.")
      return true
    }))
  }

  private clearCold(harness: string, nativeId: string): void {
    // A new local capture or an explicit deletion supersedes a verified stub. Its detached
    // predecessor still needs collecting, including after the new capture claimed some units.
    this.prepared(`UPDATE retired_cleanup SET replaced = 1 WHERE mark =
      (SELECT mark FROM retired WHERE harness = ? AND native_id = ?)`).run(harness, nativeId)
    this.prepared("DELETE FROM cold WHERE harness = ? AND native_id = ?").run(harness, nativeId)
    this.prepared("DELETE FROM retired_paths WHERE harness = ? AND native_id = ?").run(harness, nativeId)
    this.prepared("DELETE FROM retired WHERE harness = ? AND native_id = ?").run(harness, nativeId)
  }

  /** Read only the small index, never the version or capture tables, while building a sync scope. */
  retiredKeys(): Set<string> {
    const keys = new Set<string>()
    for (const raw of this.prepared("SELECT harness, native_id AS nativeId FROM retired").iterate()) {
      const { harness, nativeId } = SessionAtSchema.parse(raw)
      keys.add(`${harness}\n${nativeId}`)
    }
    return keys
  }

  coldMark(harness: string, nativeId: string): ColdMark | null {
    const stub = this.prepared("SELECT mark FROM retired WHERE harness = ? AND native_id = ? AND state = 'cold'").get(harness, nativeId)
    const saved = RetiredRowSchema.parse(stub)
    if (saved) return RetiredSchema.parse(JSON.parse(saved.mark))
    const row = ColdRowSchema.optional().parse(this.prepared("SELECT harness, native_id AS nativeId, capture, fingerprint, paths, children, bytes, at FROM cold WHERE harness = ? AND native_id = ?").get(harness, nativeId))
    return row && !this.captured(harness, nativeId) ? coldMarkOf(row) : null
  }

  /** The recovery owner is still checked between a history read and a later launch. */
  retiredAt(path: string): RetiredSession | null {
    const row = this.prepared(`SELECT r.mark FROM retired_paths p JOIN retired r ON r.harness = p.harness AND r.native_id = p.native_id
      WHERE p.path = ?`).get(path)
    const saved = RetiredRowSchema.parse(row)
    return saved ? RetiredSchema.parse(JSON.parse(saved.mark)) : null
  }

  /** Persist the attempt before touching a provider index. Only a known refusal can reset it. */
  warming(mark: RetiredSession, start: boolean, pending: boolean): Promise<boolean> {
    this.writable()
    return this.serially(() => this.written(() => {
      const previous = pending ? "pending" : "read"
      const result = this.prepared("UPDATE retired SET state = ? WHERE harness = ? AND native_id = ? AND mark = ? AND state = ?")
        .run(start ? "warming" : previous, mark.harness, mark.nativeId, JSON.stringify(mark), start ? previous : "warming")
      return result.changes === 1
    }))
  }

  /** Only legacy marks lack path indexes and need automatic recovery after native pruning. */
  legacyCold(): ColdMark[] {
    const rows = ColdRowSchema.array().parse(this.prepared("SELECT c.harness, c.native_id AS nativeId, c.capture, c.fingerprint, c.paths, c.children, c.bytes, c.at FROM cold c WHERE NOT EXISTS (SELECT 1 FROM sessions s JOIN captures k ON k.session = s.id WHERE s.harness = c.harness AND s.native_id = c.native_id)").all())
    return rows.map(coldMarkOf)
  }

  /** The session's newest capture that took something (`captureHeads`), and the bytes all its captures stored; zeros for one the store doesn't hold. */
  captureHead(harness: string, nativeId: string): { capture: number; bytes: number; at: number } {
    return CaptureHeadSchema.parse(this.prepared("SELECT coalesce(max(c.id), 0) AS capture, coalesce(sum(c.stored_bytes), 0) AS bytes, coalesce(max(c.at), 0) AS at FROM captures c JOIN sessions s ON s.id = c.session WHERE s.harness = ? AND s.native_id = ?").get(harness, nativeId))
  }

  /**
   * A cold session's records were pulled back from the account (`RecordSync.pull`): it's a finished capture again,
   * found at the paths and children it was read at, and listed as its records keep it, its mark gone in the same
   * transaction. False, the mark kept, when the store holds none of it.
   */
  restoredCold(mark: ColdMark, current: () => boolean): Promise<boolean> {
    this.writable()
    const { harness, nativeId, paths, children, bytes, stub } = mark
    return this.serially(() => this.written(() => {
      const session = this.sessionId(harness, nativeId, false)
      if (session === null || !current() || this.captured(harness, nativeId) ||
          JSON.stringify(this.coldMark(harness, nativeId)) !== JSON.stringify(mark)) return false
      const versions = VersionCountSchema.parse(this.prepared("SELECT count(*) AS versions FROM session_units su JOIN versions v ON v.unit = su.unit WHERE su.session = ?").get(session)).versions
      if (!versions) return false
      this.prepared("INSERT INTO captures (session, at, versions, new_bytes, stored_bytes, ms, waited_ms, reads, longest_read_ms, rows_read, rows_matched) VALUES (?, ?, ?, 0, ?, 0, 0, 0, 0, 0, 0)").run(session, Date.now(), versions, bytes)
      for (const path of paths) this.prepared("INSERT INTO session_paths (path, session) VALUES (?, ?)").run(path, session)
      for (const path of children) this.prepared("INSERT INTO child_paths (path, session) VALUES (?, ?)").run(path, session)
      if (stub) {
        this.setMark(session, LISTING, stub.listing)
        this.setMark(session, HELD_STAMP, mark.fingerprint)
        if (stub.writers) this.setMark(session, WRITERS, JSON.stringify(stub.writers))
        this.prepared("UPDATE retired SET state = 'read' WHERE harness = ? AND native_id = ?").run(harness, nativeId)
      } else this.clearCold(harness, nativeId)
      return true
    }))
  }

  /** The session the catalog last read at `path`, by a capture that named it. */
  sessionAt(path: string): { harness: string; nativeId: string } | null {
    return SessionAtSchema.optional().parse(this.prepared(`
      SELECT s.harness, s.native_id AS nativeId FROM session_paths p JOIN sessions s ON s.id = p.session WHERE p.path = ?`).get(path)) ?? null
  }

  /** The session whose records hold the child agent read at `path` (`SessionRecords.children`): a child is read through its parent. */
  parentAt(path: string): { harness: string; nativeId: string } | null {
    return SessionAtSchema.optional().parse(this.prepared(`
      SELECT s.harness, s.native_id AS nativeId FROM child_paths p JOIN sessions s ON s.id = p.session WHERE p.path = ?`).get(path)) ?? null
  }

  /**
   * Keeps `paths` as the session's child agents' (`parentAt`) without a
   * capture: the children of a session captured before captures named
   * them, once they're listed from its records. Returns how many were new.
   */
  keepChildPaths(harness: string, nativeId: string, paths: readonly string[], options: { linked?: true } = {}): Promise<number> {
    this.writable()
    return this.serially(async () => {
      const session = this.sessionId(harness, nativeId, false)
      if (session === null || (!paths.length && !options.linked)) return 0
      await beginWriting(this.db, STORE_WRITE_WAIT_MS)
      try {
        let added = 0
        for (const path of paths) added += Number(this.prepared("INSERT INTO child_paths (path, session) VALUES (?, ?) ON CONFLICT (path) DO NOTHING").run(path, session).changes)
        if (options.linked) this.setMark(session, CHILDREN_LINKED, "1")
        this.db.exec("COMMIT")
        return added
      } catch (error) {
        this.rollback()
        throw error
      }
    })
  }

  /**
   * Sessions whose children's paths nothing has kept yet: captured before
   * captures named them, and not linked since (`keepChildPaths` with
   * `linked`), newest capture first, with the paths captures read them at.
   */
  sessionsWithoutChildLinks(): { harness: string; nativeId: string; paths: string[] }[] {
    const rows = z.object({ id: z.number(), harness: z.string(), nativeId: z.string() }).array().parse(this.prepared(`
      SELECT s.id, s.harness, s.native_id AS nativeId FROM sessions s
      WHERE NOT EXISTS (SELECT 1 FROM marks m WHERE m.session = s.id AND m.name = ?)
      ORDER BY (SELECT max(c.at) FROM captures c WHERE c.session = s.id) DESC`).all(CHILDREN_LINKED))
    const paths = this.prepared("SELECT path FROM session_paths WHERE session = ? ORDER BY path")
    return rows.map((row) => ({ harness: row.harness, nativeId: row.nativeId, paths: PathRowSchema.array().parse(paths.all(row.id)).map((path) => path.path) }))
  }

  /** The paths of the session's child agents its captures named. */
  childPaths(harness: string, nativeId: string): string[] {
    const session = this.sessionId(harness, nativeId, false)
    if (session === null) return []
    return PathRowSchema.array().parse(this.prepared("SELECT path FROM child_paths WHERE session = ? ORDER BY path").all(session)).map((row) => row.path)
  }

  units(harness: string, nativeId: string): UnitSummary[] {
    return UnitSummarySchema.array().parse(this.prepared(`
      SELECT u.id, u.key, u.role, u.seen_path AS path, u.head + 1 AS versions, v.size, v.kind
      FROM sessions s JOIN session_units su ON su.session = s.id JOIN units u ON u.id = su.unit
      JOIN versions v ON v.unit = u.id AND v.seq = u.head
      WHERE s.harness = ? AND s.native_id = ? ORDER BY u.role, u.key`)
      .all(harness, nativeId))
  }

  versions(harness: string, key: string): VersionSummary[] {
    const unit = this.unitByKey(harness, key)
    if (!unit) return []
    return VersionRowSchema.array().parse(this.prepared("SELECT seq, kind, at, size, length(chunks) AS chunkBytes, captured_at, digest, writer, writer_source FROM versions WHERE unit = ? ORDER BY seq").all(unit.id)).map((row) => ({
      seq: row.seq, kind: row.kind, at: row.at, size: row.size, chunks: row.chunkBytes / HASH_BYTES,
      capturedAt: new Date(row.captured_at).toISOString(), digest: row.digest ? Buffer.from(row.digest).toString("hex") : null,
      writer: row.writer && row.writer_source ? { versions: row.writer.split(" "), source: row.writer_source } : null,
    }))
  }

  /**
   * Every harness version that wrote the session, as its captured versions
   * were stamped (`record-writers.ts`), from one read: null when the store
   * holds no such session, empty lists when nothing stated or observed one.
   */
  writers(harness: string, nativeId: string): SessionWriters | null {
    const session = this.sessionId(harness, nativeId, false)
    if (session === null) return null
    const kept = this.mark(session, WRITERS)
    return kept ? SessionWritersSchema.parse(JSON.parse(kept)) : { record: [], observed: [] }
  }

  /**
   * When the newest of Mako's launches of the session last wrote its stream, as the store last captured each stream
   * file (its mtime): a launch's stream ends with its process (`{ "ended": true }`), so nothing that launch ran wrote
   * the session after it. Null when the store holds no stream of the session.
   */
  streamsWritten(harness: string, nativeId: string): number | null {
    const session = this.sessionId(harness, nativeId, false)
    if (session === null) return null
    const row = StreamsWrittenSchema.parse(this.prepared(`
      SELECT MAX(u.seen_mtime) AS at FROM session_units su JOIN units u ON u.id = su.unit
      WHERE su.session = ? AND u.role = 'file' AND substr(u.key, 1, ?) = ?`).get(session, STREAMS_ROOT.length + 1, `${STREAMS_ROOT}:`))
    return row.at
  }

  /**
   * Sessions nothing names a writer of yet: no version their records state
   * or Mako observed, and no evidence beside the store, or only `unknown`
   * or `range` evidence read before the session's last capture (a log or an
   * install may since say more), by older rules (`EVIDENCE_RULES`), or, for
   * `unknown`, before `unknownBefore`. What the backfill's pass looks at
   * (`fillWriters`), newest capture first.
   */
  sessionsWithoutWriters(options: { unknownBefore?: number } = {}): { harness: string; nativeId: string; paths: string[] }[] {
    // Each session's latest capture from one pass over `captures`, which has no index by session: asked per session, it
    // read the whole table once for each, 61 s a backfill pass on a store of 900,000 captures and 1,600 sessions.
    const rows = z.object({ id: z.number(), harness: z.string(), nativeId: z.string(), writers: z.string().nullable(), captured: z.number().nullable() }).array().parse(this.prepared(`
      SELECT s.id, s.harness, s.native_id AS nativeId, (SELECT fingerprint FROM marks m WHERE m.session = s.id AND m.name = ?) AS writers,
        c.captured AS captured
      FROM sessions s LEFT JOIN (SELECT session, max(at) AS captured FROM captures GROUP BY session) c ON c.session = s.id
      ORDER BY captured DESC`).all(WRITERS))
    return rows.flatMap((row) => {
      const writers = row.writers ? SessionWritersSchema.parse(JSON.parse(row.writers)) : null
      // A version that names no build (Devin's handshake's `0.0.0-dev`) names no writer: the evidence beside the store is read for it.
      if (writers && [...writers.record, ...writers.observed].some(namesBuild)) return []
      const evidence = writers?.evidence
      // Named versions stand. A range or nothing is looked at again once the session is captured anew, once the rules learn more, or, for nothing, once there's newer evidence to read (`unknownBefore`: the release dates were read again).
      const settled = evidence && (evidence.source === "log" || evidence.source === "install")
      const stale = evidence && ((row.captured ?? 0) > evidence.at || (evidence.rules ?? 1) < EVIDENCE_RULES || (evidence.source === "unknown" && evidence.at < (options.unknownBefore ?? 0)))
      if (evidence && (settled || !stale)) return []
      return [{ harness: row.harness, nativeId: row.nativeId, paths: PathRowSchema.array().parse(this.prepared("SELECT path FROM session_paths WHERE session = ? ORDER BY path").all(row.id)).map((path) => path.path) }]
    })
  }

  /**
   * Reads the versions a session's own records state from what the store
   * holds of them (`rule`, its harness's `RecordWriterRule`), for versions
   * captured before the rule existed: each version still unstamped is
   * scanned whole, a file's appended bytes or a row as it was, and stamped
   * `record`. Returns the versions found.
   */
  rescanWriters(harness: string, nativeId: string, rule: RecordWriterRule): Promise<string[]> {
    this.writable()
    return this.serially(async () => {
      const session = this.sessionId(harness, nativeId, false)
      if (session === null) return []
      const versions = z.object({ unit: z.number(), seq: z.number(), key: z.string(), role: UnitRoleSchema, kind: VersionKindSchema }).array().parse(this.prepared(`
        SELECT v.unit, v.seq, u.key, u.role, v.kind FROM session_units su JOIN units u ON u.id = su.unit JOIN versions v ON v.unit = u.id
        WHERE su.session = ? AND v.writer IS NULL AND v.kind != 'delete' AND u.role IN ('file', 'row') ORDER BY v.unit, v.seq`).all(session))
      const found: string[] = []
      const stamps: { unit: number; seq: number; versions: string[] }[] = []
      for (const version of versions) {
        let stated: string[] = []
        if (version.role === "file") {
          const scan = rule.file?.(version.key)
          if (!scan) continue
          scan.push(await this.versionBytes(version.unit, version.seq))
          stated = scan.end()
        } else if (rule.row) {
          const table = rowKeyOf(version.key).table
          const value = rule.row(table, decodeRow(await this.versionBytes(version.unit, version.seq)))
          if (value) stated = [value]
        }
        if (!stated.length) continue
        note(found, stated)
        stamps.push({ unit: version.unit, seq: version.seq, versions: stated })
      }
      if (!stamps.length) return found
      await beginWriting(this.db, STORE_WRITE_WAIT_MS)
      try {
        const stamp = this.prepared("UPDATE versions SET writer = ?, writer_source = 'record' WHERE unit = ? AND seq = ? AND writer IS NULL")
        for (const each of stamps) stamp.run(each.versions.join(" "), each.unit, each.seq)
        const known = this.mark(session, WRITERS)
        this.setMark(session, WRITERS, JSON.stringify(mergeWriters(known ? SessionWritersSchema.parse(JSON.parse(known)) : null, { record: found })))
        this.db.exec("COMMIT")
      } catch (error) {
        this.rollback()
        throw error
      }
      return found
    })
  }

  /** Keeps what the harness left beside its store about who wrote the session (`WriterEvidence`), with whatever its records or Mako already said. */
  noteEvidence(harness: string, nativeId: string, evidence: WriterEvidence): Promise<boolean> {
    this.writable()
    return this.serially(async () => {
      const session = this.sessionId(harness, nativeId, false)
      if (session === null) return false
      const known = this.mark(session, WRITERS)
      const writers = known ? SessionWritersSchema.parse(JSON.parse(known)) : { record: [], observed: [] }
      this.setMark(session, WRITERS, JSON.stringify({ ...writers, evidence }))
      return true
    })
  }

  /** A unit's bytes as of version `seq` (the newest by default): a file's content, a row or schema in its encoding, a session's lines. */
  async *content(harness: string, key: string, seq?: number): AsyncGenerator<Buffer> {
    const unit = this.unitByKey(harness, key)
    if (!unit) throw new Error(`No unit ${key} of ${harness}`)
    yield* this.unitContent(unit.id, seq ?? unit.head)
  }

  /** A row or schema version decoded. */
  async decoded(harness: string, key: string, seq?: number): Promise<RecordRow | SchemaSnapshot> {
    const unit = this.unitByKey(harness, key)
    if (!unit || (unit.role !== "row" && unit.role !== "schema")) throw new Error(`${key} isn't a row or schema of ${harness}`)
    const bytes = await collect(this.unitContent(unit.id, seq ?? unit.head))
    return unit.role === "schema" ? SchemaSnapshotSchema.parse(JSON.parse(bytes.toString("utf8"))) : decodeRow(bytes)
  }

  stats(): StoreStats {
    const count = (sql: string) => CountSchema.parse(this.prepared(sql).get()).n
    return {
      sessions: count("SELECT count(*) AS n FROM sessions"),
      units: count("SELECT count(*) AS n FROM units"),
      versions: count("SELECT count(*) AS n FROM versions"),
      chunks: count("SELECT count(*) AS n FROM chunks"),
      bytes: count("SELECT coalesce(sum(size), 0) AS n FROM chunks"),
      stored: count("SELECT coalesce(sum(stored), 0) AS n FROM chunks"),
    }
  }

  /** Reads every chunk back and checks its hash; the chunks that fail. */
  async verify(): Promise<string[]> {
    return this.serially(async () => {
      const failures: string[] = []
      for (const row of this.prepared("SELECT hash, pack, offset, stored, size, codec FROM chunks").iterate()) {
        const entry = ChunkEntrySchema.parse(row)
        const hash = Buffer.from(entry.hash)
        try {
          const bytes = await this.packs.read(entry)
          if (!chunkHash(bytes).equals(hash)) failures.push(`${hash.toString("hex")}: its bytes hash differently`)
        } catch (error) {
          failures.push(`${hash.toString("hex")}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      return failures
    })
  }

  /**
   * Puts every commit so far on the disk itself, past the drive's cache, as the packs' syncs do (`Packs.sync`): a
   * push calls it between reading what it sends and sending it, so another store never holds a version this one can
   * lose. A forced restart of the Mac on 2026-11-18 took back three versions the sync daemon had sent seconds before;
   * the account kept them, this store numbered the next captures in their place, and the two Sessions never synced
   * again. Syncing the log syncs every commit in it; one a checkpoint moved out was synced there.
   */
  async durable(): Promise<void> {
    let handle: Awaited<ReturnType<typeof open>>
    try {
      // Windows needs write access to flush the log. Open only an existing log, without writing or truncating it.
      handle = await open(join(this.folder, "records.sqlite-wal"), onWindows() ? "r+" : "r")
    } catch (error) {
      // No log: every commit is in the database file, synced by the checkpoint that emptied it.
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return
      throw error
    }
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  }

  private head(unit: { id: number; head: number }): Head | null {
    if (unit.head < 0) return null
    const found = this.prepared("SELECT kind, size, digest, tail FROM versions WHERE unit = ? AND seq = ?").get(unit.id, unit.head)
    if (!found) return null
    const row = HeadRowSchema.parse(found)
    return {
      unit: unit.id, seq: unit.head, kind: row.kind, size: row.size,
      digest: row.digest ? Buffer.from(row.digest) : null,
      tail: row.tail ? Buffer.from(row.tail) : null,
    }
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

  /**
   * Detached rows are invisible to readers but continue to protect their chunks. Resume
   * here, before a repack, never on startup. Every commit is a restart point. The job
   * leaves only after all references to the old session number are gone.
   */
  private async reclaimRetired(): Promise<void> {
    let after = 0
    while (!this.closed && !this.capturing.size) {
      const job = CleanupSchema.parse(this.prepared("SELECT id, mark, replaced FROM retired_cleanup WHERE id > ? ORDER BY id LIMIT 1").get(after))
      if (!job) return
      const more = await this.serially(() => this.written(() => {
        this.writable()
        const { id, mark, replaced } = job
        if (!this.prepared("SELECT 1 FROM retired_cleanup WHERE id = ? AND mark = ? AND replaced = ?").get(id, mark, replaced) ||
            this.prepared("SELECT 1 FROM sessions WHERE id = ?").get(id)) return false
        if (!replaced) {
          const saved = RetiredSchema.parse(JSON.parse(mark))
          if (!this.prepared("SELECT 1 FROM retired WHERE harness = ? AND native_id = ? AND mark = ?").get(saved.harness, saved.nativeId, mark) ||
              !this.pathsReady(saved)) return false
        }
        return this.reclaimBatch(id)
      }))
      if (!more) after = job.id
      await nextTurn()
    }
  }

  /** Remote indexes start with the destination. A seek to the next one costs the
   * same however many other sessions have acknowledgements in this store. */
  private reclaimBatch(id: number): boolean {
    const destinations = ["remote_session_units", "remote_sessions", "remote_pushed", "remote_whole"]
    const cursor = this.prepared("SELECT destination FROM retired_cleanup WHERE id = ?").get(id)
    const after = DestinationSchema.parse({ remote: cursor?.destination }).remote
    const seek = destinations.map(table => `SELECT (SELECT remote FROM ${table} ${after === null ? "" : "WHERE remote > ?1"} ORDER BY remote LIMIT 1) AS remote`)
    const next = this.prepared(`SELECT min(remote) AS remote FROM (${seek.join(" UNION ALL ")})`)
    const { remote } = DestinationSchema.parse(after === null ? next.get() : next.get(after))
    if (remote !== null) {
      const removed = this.prepared(`DELETE FROM remote_session_units WHERE remote = ?1 AND session = ?2 AND unit IN
        (SELECT unit FROM remote_session_units WHERE remote = ?1 AND session = ?2 LIMIT ${CLEANUP_ROWS})`).run(remote, id)
      if (removed.changes === CLEANUP_ROWS) return true
      for (const table of destinations.slice(1)) this.prepared(`DELETE FROM ${table} WHERE remote = ? AND session = ?`).run(remote, id)
      this.prepared("UPDATE retired_cleanup SET destination = ? WHERE id = ?").run(remote, id)
      return true
    }

    const batch = ChangedUnitsSchema.parse(this.prepared(`SELECT unit FROM session_units WHERE session = ? ORDER BY unit LIMIT ${CLEANUP_ROWS}`).all(id))
    if (batch.length) {
      const started = performance.now()
      let versions = 0
      let hashes = 0
      for (const { unit } of batch) {
        // A capture or pull may have claimed this key since the previous commit.
        this.prepared("DELETE FROM session_units WHERE session = ? AND unit = ?").run(id, unit)
        if (!this.prepared("SELECT 1 FROM session_units WHERE unit = ? LIMIT 1").get(unit)) {
          const before = hashes
          let count = 0
          for (const row of this.prepared("SELECT chunks FROM versions WHERE unit = ?").iterate(unit)) {
            const chunks = Blob.parse(row.chunks)
            hashes += chunks.length / HASH_BYTES
            if (++count > UNIT_VERSIONS || hashes - before > UNIT_HASHES) throw new Error("A detached unit grew during cleanup.")
            for (let at = 0; at < chunks.length; at += HASH_BYTES)
              this.prepared("INSERT OR IGNORE INTO orphans (hash) VALUES (?)").run(chunks.subarray(at, at + HASH_BYTES))
          }
          versions += count
          this.prepared("DELETE FROM versions WHERE unit = ?").run(unit)
          this.prepared("DELETE FROM units WHERE id = ?").run(unit)
        }
        if (versions >= CLEANUP_ROWS || hashes >= CLEANUP_ROWS || performance.now() - started >= TURN_MS) break
      }
      if (versions) this.raiseDropGeneration()
      return true
    }
    for (const [table, key] of [["marks", "name"], ["captures", "id"], ["session_unit_changes", "unit"]]) {
      const removed = this.prepared(`DELETE FROM ${table} WHERE session = ?1 AND ${key} IN
        (SELECT ${key} FROM ${table} WHERE session = ?1 LIMIT ${CLEANUP_ROWS})`).run(id)
      if (removed.changes === CLEANUP_ROWS) return true
    }
    this.prepared("DELETE FROM session_changes WHERE session = ?").run(id)
    this.prepared("DELETE FROM retired_cleanup WHERE id = ?").run(id)
    return false
  }

  /**
   * Drops the chunks no version names, of those `forget` left as candidates,
   * and lays each quiet session's chunks out together in packs of their own
   * (`record-repack.ts`). It reads and copies between turns, and takes the
   * store's turn only to switch the index over.
   */
  async repack(options: RepackOptions = {}): Promise<RepackReport> {
    this.writable()
    await this.reclaimRetired()
    return repackStore({ folder: this.folder, packs: this.packs, turn: (work) => this.serially(work), format: SCHEMA_VERSION }, options)
  }

  /** What `supersede` would drop and give back, read only (`planSupersede`). */
  supersedePlan(): SupersedePlan {
    return planSupersede(this.committedConnection().db, this.folder)
  }

  /**
   * Drops the versions a newest-only store keeps no more (`record-supersede.ts`): each unit's before its newest whole
   * one, but where a remote holds it. What a build that kept every version left; `newestOnly` drops what it
   * supersedes itself as it goes. A page of versions to a transaction under the store's turn, each judged again as
   * the store stands then, so a capture or push meanwhile is never undone, and a run cut short or run again drops
   * only what's left. Their chunks become candidates for the repack, which drops those no version names (`repack`).
   */
  async supersede(): Promise<{ versions: number; units: number; ms: number }> {
    this.writable()
    const started = Date.now()
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite")
    // The list on a read-only connection of its own: its temporary table is never the store's.
    const list = new DatabaseSync(join(this.folder, "records.sqlite"), { readOnly: true, timeout: STORE_WRITE_WAIT_MS })
    const units = new Set<number>()
    let versions = 0
    try {
      supersededTable(list)
      let after = { unit: -1, seq: -1 }
      for (;;) {
        const page = supersededPage(list, after, SUPERSEDE_A_TURN)
        const last = page.at(-1)
        if (!last) break
        after = last
        versions += await this.serially(() => this.written(() => {
          let dropped = 0
          const wholes = new Map<number, { seq: number; chunks: Uint8Array } | null>()
          const orphaned = new Map<number, Set<string>>()
          for (const { unit, seq } of page) {
            let whole = wholes.get(unit)
            if (whole === undefined) {
              whole = WholeVersionSchema.parse(this.prepared("SELECT seq, chunks FROM versions WHERE unit = ? AND kind != 'append' ORDER BY seq DESC LIMIT 1").get(unit)) ?? null
              wholes.set(unit, whole)
            }
            if (!whole || seq >= whole.seq || this.remoteHeld(unit, seq)) continue
            const seen = orphaned.get(unit) ?? new Set<string>()
            orphaned.set(unit, seen)
            if (this.dropVersion(unit, seq, whole.chunks, seen)) {
              dropped += 1
              units.add(unit)
            }
          }
          return dropped
        }))
      }
    } finally {
      list.close()
    }
    return { versions, units: units.size, ms: Date.now() - started }
  }

  // Capture

  private async captureNow({ harness, nativeId, home, records, path: read, stamp, listing, observed, rewritten }: CaptureInput): Promise<CaptureReport> {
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
        const unit = await this.captureFile(harness, session, records, path, report, rewritten?.path === path ? rewritten : undefined)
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

  private async captureFile(harness: string, session: number, records: SessionRecords, path: string, report: CaptureReport, rewritten?: RewrittenFile): Promise<number | null> {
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
      const kept = rewritten && !redaction && !this.fileDigests && !scan && head?.kind === "replace" && head.size === rewritten.was.bytes && unit.seen_path === seenPath && sameSeen(rewritten.was, unit.seen_identity, unit.seen_mtime, unit.seen_bytes) && sameSeen(rewritten.is, info.identity, info.mtimeMs, info.bytes)
        ? await this.storeRewritten(path, info.bytes, head, rewritten, report)
        : null
      const { chunks, digest, tail } = kept ?? (await this.storeStream(take(0, size), report, true, this.fileDigests, scan))
      if (head && head.kind !== "delete" && head.size === size && (digest ? head.digest?.equals(digest) : this.sameChunks(head, chunks))) report.unchanged += 1
      else {
        this.addVersion(unit, "replace", 0, size, digest, tail, chunks, { path: seenPath }, this.stamped(report, unit.id, scan, stream))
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
   * between its chunks.
   */
  private async storeStream(source: AsyncIterable<{ bytes: Buffer }> | Iterable<{ bytes: Buffer }>, report: CaptureReport, sliced: boolean, digested: boolean, scan: WriterScan | null = null): Promise<{ chunks: Buffer; digest: Buffer | null; tail: Buffer }> {
    const chunker = new Chunker()
    const digest = digested ? createHash("sha256") : null
    const hashes: Buffer[] = []
    let size = 0
    let window: Buffer = Buffer.alloc(0)
    for await (const { bytes } of source) {
      digest?.update(bytes)
      scan?.push(bytes)
      size += bytes.length
      window = keepTail(window, bytes)
      for (const chunk of chunker.push(bytes)) await this.storeChunk(chunk, hashes, report, sliced)
    }
    for (const chunk of chunker.end()) await this.storeChunk(chunk, hashes, report, sliced)
    return { chunks: Buffer.concat(hashes), digest: digest?.digest() ?? null, tail: windowHash(window, size) }
  }

  /**
   * A rewritten file's chunk list (`RewrittenFile`), cutting only the bytes that changed. Cut from the start, the file
   * is cut as the version before it was from where a cut falls on one of that version's cuts inside the kept bytes:
   * each cut depends only on the bytes since the one before. From there each of that version's chunks that ends inside
   * the kept bytes is taken as it was (its last, cut by the file's end, never), and cutting goes on after the last.
   * Null when the version's chunks can't be measured.
   */
  private async storeRewritten(path: string, size: number, head: Head, rewritten: RewrittenFile, report: CaptureReport): Promise<{ chunks: Buffer; digest: null; tail: Buffer } | null> {
    const { from, to, shift } = rewritten.kept
    const list = WholeVersionSchema.parse(this.prepared("SELECT seq, chunks FROM versions WHERE unit = ? AND seq = ?").get(head.unit, head.seq))
    if (!list) return null
    const before: Buffer[] = []
    for (let at = 0; at < list.chunks.length; at += HASH_BYTES) before.push(Buffer.from(list.chunks.subarray(at, at + HASH_BYTES)))
    const sized = this.prepared("SELECT size FROM chunks WHERE hash = ?")
    const sizeOf = (index: number): number | null => {
      // SAFETY: every caller passes an index below `before.length`.
      const row = sized.get(before[index]!)
      return row ? ChunkSizeSchema.parse(row).size : null
    }
    const hashes: Buffer[] = []
    // The version's chunk `index` starts at `start` in the file as it was.
    let index = 0
    let start = 0
    let cutAt = 0
    let synced = false
    while (cutAt < size) {
      const chunker = new Chunker()
      let resumeAt: number | null = null
      read: for await (const { bytes } of recordChunks(path, cutAt, size, undefined, REWRITE_PIECE)) {
        for (const chunk of chunker.push(bytes)) {
          await this.storeChunk(chunk, hashes, report, true)
          cutAt += chunk.length
          if (synced || cutAt < from) continue
          while (index < before.length && start + shift < cutAt) {
            const each = sizeOf(index)
            if (each === null) return null
            start += each
            index += 1
          }
          // A chunk of the version starts here, so the one before it was cut by its bytes, not by the file's end.
          if (index >= before.length || start + shift !== cutAt) continue
          synced = true
          while (index < before.length - 1) {
            const each = sizeOf(index)
            if (each === null) return null
            if (start + each + shift > to) break
            // SAFETY: `index` is below `before.length`.
            hashes.push(before[index]!)
            start += each
            index += 1
          }
          resumeAt = start + shift
          break read
        }
      }
      if (resumeAt === null) {
        for (const chunk of chunker.end()) {
          await this.storeChunk(chunk, hashes, report, true)
          cutAt += chunk.length
        }
        break
      }
      cutAt = resumeAt
    }
    if (cutAt !== size) return null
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

  private async *unitContent(unit: number, upTo: number): AsyncGenerator<Buffer> {
    const versions = ContentVersionSchema.array().parse(this.prepared("SELECT seq, kind, chunks FROM versions WHERE unit = ? AND seq <= ? ORDER BY seq").all(unit, upTo))
    let from = 0
    versions.forEach((version, index) => {
      if (version.kind === "replace") from = index
    })
    for (const version of versions.slice(from)) {
      if (version.kind === "delete") continue
      yield* this.chunksOf(Buffer.from(version.chunks))
    }
  }

  /** One version's own bytes: a row, schema or lines version is whole in itself. */
  private versionBytes(unit: number, seq: number): Promise<Buffer> {
    const version = ContentVersionSchema.parse(this.prepared("SELECT seq, kind, chunks FROM versions WHERE unit = ? AND seq = ?").get(unit, seq))
    return collect(this.chunksOf(Buffer.from(version.chunks)))
  }

  private async *chunksOf(list: Buffer): AsyncGenerator<Buffer> {
    const placeOf = (hash: Buffer) => {
      const place = this.prepared("SELECT pack, offset, stored, size, codec FROM chunks WHERE hash = ?").get(hash)
      if (!place) throw new Error(`The chunk ${hash.toString("hex")} is missing from the record store`)
      return ChunkPlaceSchema.parse(place)
    }
    for (let at = 0; at < list.length; at += HASH_BYTES) {
      const hash = list.subarray(at, at + HASH_BYTES)
      const place = placeOf(hash)
      let bytes: Buffer
      try {
        bytes = await this.packs.read(place)
      } catch (error) {
        // A repack may have moved the chunk and removed its pack between the lookup and the read: its new place is in the index.
        const moved = placeOf(hash)
        if (moved.pack === place.pack && moved.offset === place.offset) throw error
        await this.packs.drop(place.pack)
        bytes = await this.packs.read(moved)
      }
      yield bytes
    }
  }

  private lastContentSeq(unit: number): number {
    return NewestSeqSchema.parse(this.prepared("SELECT max(seq) AS seq FROM versions WHERE unit = ? AND kind != 'delete'").get(unit)).seq ?? -1
  }

  /** The size a file unit has as of its last version holding content. */
  private contentSize(unit: number): number {
    const versions = SizedVersionSchema.array().parse(this.prepared("SELECT kind, size FROM versions WHERE unit = ? ORDER BY seq").all(unit))
    let size = 0
    for (const version of versions) if (version.kind !== "delete") size = version.size
    return size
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
function note(list: string[], versions: readonly string[]): void {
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

