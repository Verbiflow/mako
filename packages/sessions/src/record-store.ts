import { setImmediate as nextTurn } from "node:timers/promises"
import { join } from "node:path"
import { DatabaseSync as DatabaseSyncConstructor } from "node:sqlite"
import { z } from "zod"
import { ColdManifest } from "./cold-recovery.js"
import { chunkHash, HASH_BYTES } from "./record-chunks.js"
import type { RecordRoot, RecordRow } from "./harness-records.js"
import { decodeRow, rowKeyOf } from "./record-rows.js"
import { NativeStores } from "./read-only-sqlite.js"
import { type OwnerLock, OwnersWatch } from "./record-intents.js"
import { STREAMS_ROOT } from "./record-streams.js"
import { DROPPED, repackStore, type RepackOptions, type RepackReport } from "./record-repack.js"
import { planSupersede, type SupersedePlan } from "./record-supersede.js"
import { EVIDENCE_RULES, mergeWriters, type RecordWriterRule, type SessionWriters, SessionWritersSchema, type WriterEvidence, type WriterSource } from "./record-writers.js"
import { namesBuild } from "./runtime-version.js"
import { beginWriting } from "./providers/sqlite-busy.js"
import { inSlices, SLICE_MS as TURN_MS, type Steps } from "./slices.js"
import { type SchemaSnapshot, SchemaSnapshotSchema } from "./record-schema.js"
import { Blob, collect, FingerprintSchema, KeySchema, SessionAtSchema, SessionLayoutSchema, SessionRowSchema, UnitRoleSchema, type VersionKind, VersionKindSchema, WRITERS } from "./record-units.js"
import { type RestoreInput, type RestoreReport, type RestoreSource, StoreRestore } from "./record-restore.js"
import { MetaValueSchema, SCHEMA_VERSION, SUPERSEDED, SUPERSEDED_ALL } from "./record-format.js"
import { type CaptureReport, ChunkListIndex, ChunkPlaceSchema, ContentVersionSchema, DataVersionSchema, type RecordStoreOptions, STORE_WRITE_WAIT_MS } from "./record-store-core.js"
import { capturePages, ChangedUnitsSchema, EXPORT_VERSION_COLUMNS, exportedVersion, ExportUnitSchema, HELD_STAMP, LastCaptureSchema, WholeVersionSchema } from "./record-store-crossing.js"
import { type CaptureInput, CHILDREN_LINKED, LISTING, note, RecordStoreCapture } from "./record-store-capture.js"

export { decodeRow, encodeRow, taggedRow } from "./record-rows.js"
// What `@mako/sessions/record-store` has always published, from the modules that now keep it.
export { recordStoreStanding } from "./record-format.js"
export { recordedPaths, recordWritersAt } from "./record-lookup.js"
export type { CaptureReport, PushPin, RecordStoreOptions } from "./record-store-core.js"
export type { CapturedBytes, CaptureHeads, ExportPage, HeldContent, PushState } from "./record-store-crossing.js"
export type { CaptureInput, RewrittenFile } from "./record-store-capture.js"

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

/**
 * One turn of a sweep of superseded versions (`RecordStore.supersede`): versions it reads, by unit and seq without
 * their chunk lists, and those it drops at most, each a copy's chunk list of a few KB to tens of KB made the repack's
 * candidates. The loop turns between turns, so a backlog of 48,000 never holds it as one. Read past the drops a turn
 * makes, enough to pass over what a store of copies keeps, two versions a copy: what's read past the last drop is
 * read again in the next turn.
 */
const SWEEP_READ_A_TURN = 256
const SWEEP_DROPS_A_TURN = 16
const SweptRowSchema = z.lazy(() => z.object({ unit: z.number(), seq: z.number() }))
/** What a sweep of superseded versions dropped. */
/** What a sweep dropped; `stopped`, the lock that stopped it before its end (`RecordStore.supersede`). */
export type SweepReport = { versions: number; units: number; ms: number; stopped?: OwnerLock }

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

const VersionRowSchema = z.lazy(() => z.object({
  seq: z.number(), kind: VersionKindSchema, at: z.number(), size: z.number(), chunkBytes: z.number(), captured_at: z.number(), digest: Blob.nullable(),
  writer: z.string().nullable(), writer_source: z.enum(["record", "observed"]).nullable(),
}))
const ChunkEntrySchema = ChunkPlaceSchema.extend({ hash: Blob })
const CountSchema = z.lazy(() => z.object({ n: z.number() }))
const PathRowSchema = z.lazy(() => z.object({ path: z.string() }))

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

const SessionVersionRowSchema = z.lazy(() => z.object({ unit: z.number(), seq: z.number(), key: z.string(), role: UnitRoleSchema, kind: VersionKindSchema }).array())
const SessionWritersRowSchema = z.lazy(() => z.object({ id: z.number(), harness: z.string(), nativeId: z.string(), writers: z.string().nullable(), captured: z.number().nullable() }).array())
const SessionIdentitySchema = z.lazy(() => z.object({ id: z.number(), harness: z.string(), nativeId: z.string() }).array())

export class RecordStore extends RecordStoreCapture {
  /** Whether `supersedeBacklog` has nothing left to do in this store. */
  private backlogSwept = false
  private readonly preparedRetirements = new WeakMap<RetiredSession, string>()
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
      try {
        await this.settleLast()
        await this.packs.close()
        this.committed?.db.close()
        this.committed = null
        this.db.close()
      } finally {
        // Held on, the lock would say a store closed is open for as long as this process lives (`heldByAnother`).
        await this.owner.release()
      }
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
    const rows = SessionIdentitySchema.parse(this.prepared(`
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
    const rows = SessionWritersRowSchema.parse(this.prepared(`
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
      const versions = SessionVersionRowSchema.parse(this.prepared(`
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

  /**
   * Another open store of this one that may hold what its pushes carry (`heldByAnother`): a running host keeps that
   * only in its own memory, so a sweep from outside it (`records supersede`) would drop it.
   */
  heldElsewhere(): Promise<OwnerLock | null> {
    return this.ownersWatch().held()
  }

  /** The owners' locks but this store's own, as a sweep from outside a running host watches them (`supersede`). */
  ownersWatch(): OwnersWatch {
    return new OwnersWatch(this.folder, this.owner.id)
  }

  /** What `supersede` would drop and give back, read only (`planSupersede`). */
  supersedePlan(): SupersedePlan {
    return planSupersede(this.committedConnection().db, this.folder)
  }

  /**
   * Drops the versions a newest-only store keeps no more (`record-supersede.ts`): each unit's before its newest whole
   * one, but where a remote holds it or a push carries it (`remoteHeld`). What a build that kept every version left;
   * `newestOnly` drops what it supersedes itself as it goes. The store's versions are walked in order, a turn of the
   * store at a time (`SWEEP_READ_A_TURN`, `SWEEP_DROPS_A_TURN`), each version judged as the store stands in its turn,
   * so a capture or push meanwhile is never undone, and the loop turns between turns. Their chunks become candidates
   * for the repack, which drops those no version names (`repack`). Once at its end, the store is noted swept
   * (`SUPERSEDED`). One cut short begins again from the first: what it dropped is gone, so it reads again only the
   * versions it keeps, a copy's newest and the account's.
   *
   * `watch`: a sweep from outside a running host (`records supersede`) can't see what that host's pushes carry, so it
   * stops once one holds the store, whenever in the sweep it opens (`OwnersWatch`): asked before each turn, and again
   * in the turn's transaction, before it drops anything.
   */
  async supersede(options: { watch?: OwnersWatch } = {}): Promise<SweepReport> {
    this.writable()
    const started = Date.now()
    const units = new Set<number>()
    let after = { unit: -1, seq: -1 }
    let versions = 0
    const { watch } = options
    for (;;) {
      const swept = await this.serially(async () => {
        const held = await watch?.held()
        if (held) return { stopped: held }
        return this.written(() => {
          const rows = SweptRowSchema.array().parse(this.prepared("SELECT unit, seq FROM versions WHERE (unit, seq) > (?, ?) ORDER BY unit, seq LIMIT ?").all(after.unit, after.seq, SWEEP_READ_A_TURN))
          // A host that opened since the watch last asked: any capture of its superseding what it pinned committed before this
          // transaction began, after the host's lock file was made.
          const named = watch?.named()
          if (named) return { stopped: { path: named, standing: "held" as const } }
          // A unit's newest whole version, and what of it stays, indexed only once something of the unit is dropped.
          const wholes = new Map<number, { seq: number; chunks: Uint8Array; staying?: ChunkListIndex } | null>()
          let dropped = 0
          let read = 0
          for (const row of rows) {
            read += 1
            after = row
            let whole = wholes.get(row.unit)
            if (whole === undefined) {
              const newest = WholeVersionSchema.parse(this.prepared("SELECT seq, chunks FROM versions WHERE unit = ? AND kind != 'append' ORDER BY seq DESC LIMIT 1").get(row.unit))
              whole = newest ? { seq: newest.seq, chunks: newest.chunks } : null
              wholes.set(row.unit, whole)
            }
            if (!whole || row.seq >= whole.seq || this.remoteHeld(row.unit, row.seq)) continue
            if (this.dropVersion(row.unit, row.seq, (whole.staying ??= new ChunkListIndex(whole.chunks)))) {
              dropped += 1
              units.add(row.unit)
            }
            if (dropped === SWEEP_DROPS_A_TURN) break
          }
          const ended = rows.length < SWEEP_READ_A_TURN && read === rows.length
          if (ended) this.prepared("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(SUPERSEDED, SUPERSEDED_ALL)
          return { dropped, ended }
        })
      })
      if ("stopped" in swept) return { versions, units: units.size, ms: Date.now() - started, stopped: swept.stopped }
      versions += swept.dropped
      if (swept.ended) break
      await new Promise((resolve) => setImmediate(resolve))
    }
    return { versions, units: units.size, ms: Date.now() - started }
  }

  /**
   * The versions a build before kept that a newest-only store keeps no more, dropped once in the store's life
   * (`supersede`): a store this build made has none, and one swept to its end is never walked again. What a capture
   * supersedes goes as it's captured (`addVersion`), what a push carried as the push ends (`pushEnded`): neither leaves
   * anything for a later sweep but a version a quit or crash left pinned, which the unit's next capture judges.
   *
   * The mark misses two things, both bounded. An older build that writes to the store after it, keeping every version,
   * leaves what it wrote while it ran: each unit's next capture here judges the newest `JUDGED_A_CAPTURE` of those, and
   * drops each no account holds and no push carries.
   * And a crash with several pushes under way can leave a unit several pinned versions, one a push: those deeper than
   * `JUDGED_A_CAPTURE` below its next capture stay, as many as there were pushes.
   */
  async supersedeBacklog(): Promise<SweepReport> {
    if (this.backlogSwept) return { versions: 0, units: 0, ms: 0 }
    const at = MetaValueSchema.optional().parse(this.prepared("SELECT value FROM meta WHERE key = ?").get(SUPERSEDED))?.value
    const swept = at === SUPERSEDED_ALL ? { versions: 0, units: 0, ms: 0 } : await this.supersede()
    this.backlogSwept = true
    return swept
  }

}

