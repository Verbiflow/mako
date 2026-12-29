import { mkdirSync } from "node:fs"
import { open } from "node:fs/promises"
import { join } from "node:path"
import type { DatabaseSync, StatementSync } from "node:sqlite"
import { z } from "zod"
import { HASH_BYTES, Packs } from "./record-chunks.js"
import { declareStoreFormat, readStoreFormat, storeAccess } from "./store-format.js"
import { DROPPED, VERSIONS_ADDED } from "./record-repack.js"
import { IntentOwner } from "./record-intents.js"
import type { WriterSource } from "./record-writers.js"
import { beginWriting } from "./providers/sqlite-busy.js"
import { HeldPrints } from "./held-redaction.js"
import { onWindows } from "./platform.js"
import { Blob, collect, FingerprintSchema, type Head, IdSchema, type UnitRole, type UnitRow, UnitRowSchema, type VersionKind, VersionKindSchema } from "./record-units.js"
import { MetaValueSchema, migrateStore, SCHEMA_VERSION } from "./record-format.js"

/**
 * The record store's storage, under every operation of `RecordStore`: its connection and its turn, write transactions
 * committed in slices so other work runs between them, and the rows each operation writes (sessions, units, versions,
 * marks) with the intents that keep what a capture stored from the repack until a version names it.
 */

/**
 * How long a write waits for another process to release the store's write lock: a backfill pass's capture keeps it
 * until its next commit, and a repack while it drops chunks.
 */
export const STORE_WRITE_WAIT_MS = 60_000

/** A long capture lets waiting work go first at its next slice; with none waiting, it commits what it took about this often. */
export const SLICE_MS = 2_000

export interface CaptureReport {
  /** The first `VERSIONS_LISTED` versions taken; `taken` counts them all. */
  versions: { unit: string; kind: VersionKind; bytes: number }[]
  taken: number
  /** Units whose placement or content hash showed nothing new. */
  unchanged: number
  newChunks: number
  /** Bytes of the new chunks, before and after compression. */
  newBytes: number
  storedBytes: number
  /** The capture's own time, from when it got the store until it was done. */
  ms: number
  /** Time it handed the store to work that was waiting, between its slices. */
  waitedMs: number
  /** Read transactions on harness databases: more than one for a database read in pieces so its harness could checkpoint meanwhile. */
  reads: number
  /** Rows read whole; a row never rewritten under its key, already held, isn't. */
  rowsRead: number
  /** Rows of such tables known held by one digest of the session's keys, without listing them. */
  rowsMatched: number
  /** The longest any one of them was open, during which its harness couldn't checkpoint past it. */
  longestReadMs: number
  /** The harness versions the versions taken were stamped with, by where each is known from. */
  writers: { record: string[]; observed: string[] }
}

export const ContentVersionSchema = z.object({ seq: z.number(), kind: VersionKindSchema, chunks: Blob })

export const DataVersionSchema = z.lazy(() => z.object({ data_version: z.number() }))

const HeldChunkSchema = z.lazy(() => z.object({ intent: z.number().nullable(), stored: z.number(), unnamed: z.number() }))

/** One operation at a time, in the order they asked. */
class Turns {
  private busy = false
  private readonly queue: (() => void)[] = []

  take(): Promise<void> {
    if (!this.busy) {
      this.busy = true
      return Promise.resolve()
    }
    return new Promise((resolve) => this.queue.push(resolve))
  }

  give(): void {
    const next = this.queue.shift()
    if (next) next()
    else this.busy = false
  }

  get waiting(): boolean {
    return this.queue.length > 0
  }
}

/** What a version is stamped with: the harness versions its bytes state, or the one observed, and which. */
export interface Writer {
  versions: readonly string[]
  source: WriterSource
}

/** A capture's intent (`record-intents.ts`): its session, as the readout names it, and the intent's id once registered. */
export interface CaptureIntent {
  session: string
  id: number | null
}

/**
 * Where a capture stands in its writes, for a test that kills its process
 * there (`RecordStoreOptions.step`): `written`, a new chunk's bytes staged
 * and indexed in the open transaction; `synced`, the transaction's pack
 * bytes on disk, the index not yet committed; `sliced`, a slice committed,
 * chunks a version doesn't name yet among it; `versioned`, a file's version
 * written in the open transaction; `stamped`, the last transaction holding
 * the stamp, not yet committed; `committed`, the capture done.
 */
type CaptureStep = "written" | "synced" | "sliced" | "versioned" | "stamped" | "committed"

/**
 * A chunk list's hashes, to ask whether a hash in another list is among them without a string or a view for each
 * (`dropVersion`): looked up by its first six bytes, then its eight words compared. A string for each hash made a
 * sweep of 48,000 superseded versions allocate about 400 MB, and the collector held the loop up to 142 ms at a time;
 * `Buffer.compare` with offsets spent a quarter of the sweep checking its arguments.
 */
export class ChunkListIndex {
  /** Each hash's eight words, in the list's order. */
  readonly #words: Uint32Array
  /** The hashes by their first six bytes: the first's index, and any others' with the same six. */
  readonly #byPrefix = new Map<number, number>()
  readonly #alsoByPrefix = new Map<number, number[]>()
  constructor(list: Uint8Array) {
    const bytes = Buffer.from(list.buffer, list.byteOffset, list.byteLength)
    const count = Math.floor(bytes.length / HASH_BYTES)
    this.#words = new Uint32Array(count * WORDS)
    for (let each = 0; each < count; each++) {
      const at = each * HASH_BYTES
      for (let word = 0; word < WORDS; word++) this.#words[each * WORDS + word] = bytes.readUInt32BE(at + word * 4)
      // A hash the list names again is indexed once: a list of one chunk repeated stays as quick to index as any other.
      if (this.has(bytes, at)) continue
      const prefix = prefixOf(bytes, at)
      const also = this.#alsoByPrefix.get(prefix)
      if (!this.#byPrefix.has(prefix)) this.#byPrefix.set(prefix, each)
      else if (also) also.push(each)
      else this.#alsoByPrefix.set(prefix, [each])
    }
  }

  /** Whether the hash at `at` in `other` is one of this list's. */
  has(other: Buffer, at: number): boolean {
    const prefix = prefixOf(other, at)
    const first = this.#byPrefix.get(prefix)
    if (first === undefined) return false
    return this.#same(first, other, at) || (this.#alsoByPrefix.get(prefix)?.some((each) => this.#same(each, other, at)) ?? false)
  }

  #same(each: number, other: Buffer, at: number): boolean {
    for (let word = 0; word < WORDS; word++) if (this.#words[each * WORDS + word] !== other.readUInt32BE(at + word * 4)) return false
    return true
  }
}

/** A hash's 32-bit words. */
const WORDS = HASH_BYTES / 4

/** A hash's first six bytes, as a number. */
function prefixOf(bytes: Buffer, at: number): number {
  return bytes.readUInt32BE(at) * 0x10000 + bytes.readUInt16BE(at + 4)
}

/** One push's hold on the versions it carries (`RecordStoreCore.pushing`): its version of each unit, by unit id. */
export interface PushPin {
  readonly carried: Map<number, number>
}

export interface RecordStoreOptions {
  /** How this build stamps a format it raises (`storeWriter`). */
  writer?: string
  /** Called at each step of a capture's writes; a test stops there to kill the process. */
  step?: (step: CaptureStep) => void | Promise<void>
  /**
   * Keeps only what a reader reads of each unit: its versions from its newest whole one on, and the one each remote
   * holds, whose chunks a push needn't carry again. A device's reading copies (`ReadingCopies`): each is rewritten
   * whole every few seconds while its Session works, and kept every version before, 207,016 of them taking 5.7 GB for
   * 1.5 GB of copies on one Mac. A version a capture supersedes goes in the same transaction, unless a remote holds
   * it; one a remote held goes once it holds a newer whole one. A push sends each unit from its newest whole version
   * only, numbered as the remote's next (`exportSteps`), so an offline week goes up as one version a copy. Versions
   * superseded before by a build that kept them go once, a turn at a time (`supersedeBacklog`).
   */
  newestOnly?: boolean
  /**
   * False: a file's whole versions carry no digest of the whole file (`RecordVersion.digest` null), and a capture
   * finds one unchanged by its size and chunk list, which names its bytes as surely. A device's reading copies
   * (`ReadingCopies`): no reader, push or account reads a copy's digest (a reader checks each chunk against its hash),
   * and the store never restores one; while a copy's head, its first line, changes every write, so its digest hashed
   * the whole copy again each time, most of a large copy's write (`writeCopy`). Only such a store takes a writer's
   * word on what it kept (`RewrittenFile`). A restore finds no file such a store holds captured whole by its digest.
   */
  fileDigests?: boolean
  /**
   * Cuts each file as a device's reading copy (`ReadingCopies`), written again whole with a new head, its first line,
   * every few seconds while its Session works: the head a chunk of its own, the body as any file from there, and the
   * body's bytes past its last cut, which grow at each write, finely (3 to 4 KiB a chunk, `fineChunks`). Cut with
   * the body, a new head made its first 16 KiB a new chunk at each write, and the body's last chunk was cut again as
   * it grew: each push of a busy Session's copy carried about 16 KiB for a line or two (`burst-cost.mjs`). A copy's
   * chunks past its last coarse cut are about six, never more than 22. A rewrite's capture (`RewrittenFile`) takes it.
   */
  copyLayout?: boolean
  /**
   * The values held on this computer, hidden in what the store takes of a session (`held-redaction.ts`): read from the
   * store's own `held` folder unless given; null hides nothing.
   */
  held?: HeldPrints | null
}

export const HeadRowSchema = z.lazy(() => z.object({ kind: VersionKindSchema, size: z.number(), digest: Blob.nullable(), tail: Blob.nullable() }))
export const SizedVersionSchema = z.lazy(() => z.object({ kind: VersionKindSchema, size: z.number() }))
export const NewestSeqSchema = z.lazy(() => z.object({ seq: z.number().nullable() }))
export const ChunkPlaceSchema = z.object({ pack: z.number(), offset: z.number(), stored: z.number(), size: z.number(), codec: z.union([z.literal(0), z.literal(1)]) })

const RootRowSchema = z.lazy(() => z.object({ root: z.string() }).array())

/**
 * How long a commit may wait in the page cache before the store puts it on the disk (`RecordStoreCore.settle`): what a
 * power cut can take back. A crash of the process takes back nothing, as the system holds every commit made.
 */
const TotalChangesSchema = z.lazy(() => z.object({ changes: z.number() }))
const SeqRowsSchema = z.lazy(() => z.object({ seq: z.number() }).array())
/**
 * The versions before a newest-only unit's new whole one that its capture judges (`addVersion`), newest first: the one
 * before, the account's, and one a push a quit or crash cut short kept (`pushing`), with room to spare. A build before
 * that kept every version left more; those go by `supersedeBacklog`, never all in one capture's transaction.
 */
const JUDGED_A_CAPTURE = 4

export const SETTLE_MS = 1_000

export class RecordStoreCore {
  readonly folder: string
  protected readonly db: DatabaseSync
  protected readonly packs: Packs
  protected readonly statements = new Map<string, StatementSync>()
  /**
   * What a push reads (`exportSteps`, `readChunk`), on a connection of its own: only what's committed. Through `db` a
   * push read the versions of a capture still in its transaction, which it then rolled back, failing or as the store
   * closed under it; the account kept versions this store numbered again with other bytes (`committedRead`).
   */
  protected committed: { db: DatabaseSync; statements: Map<string, StatementSync> } | null = null
  protected readonly turns = new Turns()
  /** Each session's capture in progress, so its next capture or a restore of it waits for it. */
  protected readonly capturing = new Map<string, Promise<unknown>>()
  /** When the store's current write transaction began. */
  protected sliceAt = 0
  protected closed = false
  /** The repack's drop generation (`DROPPED`) each capture in progress began under. */
  protected readonly generations = new WeakMap<CaptureReport, string>()
  /** This open store as the owner of its captures' intents (`record-intents.ts`). */
  protected readonly owner: IntentOwner
  /** Each capture's session, and its intent once it has stored or claimed a chunk. */
  protected readonly intents = new WeakMap<CaptureReport, CaptureIntent>()
  protected intentsTaken = 0
  protected readonly step: RecordStoreOptions["step"]
  /** `RecordStoreOptions.newestOnly`. */
  protected readonly newestOnly: boolean
  /**
   * In a newest-only store, the versions each push under way carries, a pin each (`pushPin`): set as the push exports
   * them (`exportSteps`), let go as that push ends however it ends (`pushEnded`). Each is kept meanwhile, as one a
   * remote holds is, since once taken it's what the remote holds, and the next push leaves out the chunks it names
   * (`RecordSync.#heldBefore`). Dropped by a capture while its push waited, the remote's version was one this store no
   * longer knew, and the next push carried every chunk again: every other push of a busy Session's copy
   * (`burst-cost.mjs`). A pin of its own each, so a push that ends never lets go of what another still carries. In
   * memory only: a version a quit or crash left pinned goes at its unit's next capture (`addVersion`).
   */
  protected readonly pushing = new Set<PushPin>()
  /** Puts what was committed since the last look on the disk each `SETTLE_MS` (`settle`). */
  private readonly settler: NodeJS.Timeout
  /** This connection's changes as last put on the disk (`total_changes()`). */
  private settledChanges = 0

  /**
   * `read` for a store a newer Mako's format holds that this build can read
   * but not write (`SCHEMA_VERSION`): it lists and restores what it holds,
   * and refuses to capture, forget or repack, so nothing it doesn't know is
   * written over. A store another build raises while this one has it open
   * turns `read` at the first look after that build's commit
   * (`PRAGMA data_version`, a look at shared memory).
   */
  get access(): "write" | "read" {
    if (this.opened === "read" || this.closed) return this.opened
    const version = DataVersionSchema.parse(this.prepared("PRAGMA data_version").get()).data_version
    if (version !== this.formatVersion) {
      this.formatVersion = version
      this.raised = storeAccess(readStoreFormat(this.db, "meta"), SCHEMA_VERSION) !== "write"
    }
    return this.raised ? "read" : "write"
  }

  protected readonly opened: "write" | "read"
  protected formatVersion = -1
  protected raised = false
  /** How this build stamps a format it raises (`storeWriter`), so an older build can name it. */
  protected readonly formatWriter: string | undefined

  constructor(folder: string, options: RecordStoreOptions) {
    this.formatWriter = options.writer
    this.step = options.step
    this.newestOnly = options.newestOnly ?? false
    this.folder = folder
    this.owner = new IntentOwner(folder)
    mkdirSync(folder, { recursive: true })
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite")
    this.db = new DatabaseSync(join(folder, "records.sqlite"), { timeout: STORE_WRITE_WAIT_MS })
    // A commit is written to the log and left to the system (`NORMAL`): a crash of this process loses none, and a power
    // cut at most the last `SETTLE_MS` of them, which the next start's backfill takes again from the harness's own files,
    // since the store's stamp of each session went back with them. Each commit's packs are synced before it, so no
    // commit that survives names a chunk that didn't; a push puts what it sends on the disk first (`durable`). With
    // `FULL` each capture waited for the drive, two syncs a capture while Fins worked.
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL")
    declareStoreFormat(this.db, SCHEMA_VERSION)
    try {
      this.opened = migrateStore(this.db, this.folder, this.formatWriter, this.newestOnly)
    } catch (error) {
      this.db.close()
      throw error
    }
    this.packs = new Packs(join(folder, "packs"))
    this.settler = setInterval(() => void this.settle(), SETTLE_MS)
    this.settler.unref()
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

  /** What this connection committed since the last look goes on the disk: one sync of the log for all of it. */
  protected async settle(): Promise<void> {
    if (!this.closed) await this.settleNow()
  }

  private async settleNow(): Promise<void> {
    const changes = TotalChangesSchema.parse(this.prepared("SELECT total_changes() AS changes").get()).changes
    if (changes === this.settledChanges) return
    this.settledChanges = changes
    try {
      await this.durable()
    } catch (error) {
      console.warn("The record store's log wasn't synced", this.folder, error instanceof Error ? error.message : error)
    }
  }

  /** Stops the settle and puts what's committed on the disk, for a store about to close. */
  protected async settleLast(): Promise<void> {
    clearInterval(this.settler)
    await this.settleNow()
  }

  protected writable(): void {
    if (this.access === "read")
      throw new Error(`The record store at ${this.folder} is in a newer Mako's format: this build reads it and writes nothing to it`)
  }

  protected async serially<T>(work: () => Promise<T>): Promise<T> {
    await this.turns.take()
    try {
      if (this.closed) throw new Error(`The record store at ${this.folder} is closed`)
      return await work()
    } finally {
      this.turns.give()
    }
  }

  protected prepared(sql: string): StatementSync {
    let statement = this.statements.get(sql)
    if (!statement) this.statements.set(sql, statement = this.db.prepare(sql))
    return statement
  }

  protected committedConnection(): { db: DatabaseSync; statements: Map<string, StatementSync> } {
    if (this.closed) throw new Error(`The record store at ${this.folder} is closed`)
    if (!this.committed) {
      const { DatabaseSync } = process.getBuiltinModule("node:sqlite")
      this.committed = { db: new DatabaseSync(join(this.folder, "records.sqlite"), { readOnly: true, timeout: STORE_WRITE_WAIT_MS }), statements: new Map() }
    }
    return this.committed
  }

  protected unitByKey(harness: string, key: string): UnitRow | undefined {
    const row = this.prepared("SELECT * FROM units WHERE harness = ? AND key = ?").get(harness, key)
    return row && UnitRowSchema.parse(row)
  }

  protected sessionId(harness: string, nativeId: string, create: boolean): number | null {
    if (create) this.prepared("INSERT INTO sessions (harness, native_id) VALUES (?, ?) ON CONFLICT DO NOTHING").run(harness, nativeId)
    return IdSchema.optional().parse(this.prepared("SELECT id FROM sessions WHERE harness = ? AND native_id = ?").get(harness, nativeId))?.id ?? null
  }

  protected unit(harness: string, key: string, role: UnitRole, session: number): UnitRow {
    this.prepared("INSERT INTO units (harness, key, role) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").run(harness, key, role)
    // SAFETY: the row was inserted just above, or already existed under the same unique key.
    const unit = this.unitByKey(harness, key)!
    this.prepared("INSERT INTO session_units (session, unit) VALUES (?, ?) ON CONFLICT DO NOTHING").run(session, unit.id)
    return unit
  }

  protected mark(session: number, name: string): string | undefined {
    return FingerprintSchema.optional().parse(this.prepared("SELECT fingerprint FROM marks WHERE session = ? AND name = ?").get(session, name))?.fingerprint
  }

  protected setMark(session: number, name: string, fingerprint: string): void {
    this.prepared("INSERT INTO marks (session, name, fingerprint) VALUES (?, ?, ?) ON CONFLICT (session, name) DO UPDATE SET fingerprint = excluded.fingerprint")
      .run(session, name, fingerprint)
  }

  // The store's write transaction

  protected async begin(): Promise<void> {
    await beginWriting(this.db, STORE_WRITE_WAIT_MS)
    this.sliceAt = Date.now()
    await this.packs.begin()
  }

  /** `work`'s writes in a transaction of their own. */
  protected async written<T>(work: () => T): Promise<T> {
    await beginWriting(this.db, STORE_WRITE_WAIT_MS)
    try {
      const result = work()
      this.db.exec("COMMIT")
      return result
    } catch (error) {
      this.rollback()
      throw error
    }
  }

  /** Ends the write transaction under way, if any, without its changes: the index's, and the pack entries waiting for it. */
  protected rollback(): void {
    if (this.db.isTransaction) this.db.exec("ROLLBACK")
    this.packs.abandon()
  }

  protected async commit(): Promise<void> {
    await this.packs.sync()
    if (this.step) await this.step("synced")
    this.db.exec("COMMIT")
  }

  /**
   * Between two slices of a long capture: what it took so far is committed
   * once it has run a while, and anything waiting runs before it goes on. Never
   * called while a harness's database is being read, so a capture that hands
   * over never holds the harness back.
   */
  protected async slice(report: CaptureReport): Promise<void> {
    const waiting = this.turns.waiting
    if (!waiting && Date.now() - this.sliceAt < SLICE_MS) return
    await this.commit()
    if (this.step) await this.step("sliced")
    if (waiting) {
      const handed = Date.now()
      this.turns.give()
      await this.turns.take()
      report.waitedMs += Date.now() - handed
      if (this.closed) throw new Error(`The record store at ${this.folder} closed during a capture`)
    }
    await this.begin()
    // A chunk this capture found held in an earlier slice may have been dropped since by a repack, or found unnamed and soon to be: it starts over, and stores or claims it again.
    if (this.generations.get(report) !== this.dropGeneration())
      throw new Error("A repack dropped chunks, or found some unnamed, while this capture ran; it is taken again")
  }

  /** Raised by `forget` and by each repack that drops chunks or finds new unnamed ones (`record-repack.ts`), in the transaction that does it. */
  protected dropGeneration(): string {
    return MetaValueSchema.optional().parse(this.prepared("SELECT value FROM meta WHERE key = ?").get(DROPPED))?.value ?? "0"
  }

  /**
   * A capture that failed: what it stored and never named is the repack's
   * to drop (`record-orphans.ts`). Still in its turn, right after the
   * rollback, so no other capture's intent can have taken a rolled-back id.
   */
  protected async endIntent(id: number | null): Promise<void> {
    if (id === null || this.closed) return
    try {
      await this.written(() => this.prepared("UPDATE intents SET ended = ? WHERE id = ? AND owner = ? AND ended IS NULL").run(Date.now(), id, this.owner.id))
    } catch (error) {
      // Left open, it ends with this store's lock, when the store closes or the process does.
      console.warn("A failed capture's intent could not be marked ended", this.folder, error instanceof Error ? error.message : error)
    }
  }

  protected addVersion(unit: { id: number; head: number }, kind: VersionKind, at: number, size: number, digest: Buffer | null, tail: Buffer | null, chunks: Buffer, detail: { path: string; display?: import("@mako/protocol/records").CopyBinding } | null, writer: Writer | null = null): void {
    const seq = unit.head + 1
    this.prepared("INSERT INTO versions (unit, seq, kind, at, size, digest, tail, chunks, captured_at, detail, writer, writer_source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(unit.id, seq, kind, at, size, digest, tail, chunks, Date.now(), detail ? JSON.stringify(detail) : null, writer?.versions.length ? writer.versions.join(" ") : null, writer?.versions.length ? writer.source : null)
    this.prepared("UPDATE units SET head = ? WHERE id = ?").run(seq, unit.id)
    this.prepared(`INSERT INTO meta (key, value) VALUES (?, '1') ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`).run(VERSIONS_ADDED)
    unit.head = seq
    // A whole version supersedes those before it: each kept only while a remote holds it, or a push carries it
    // (`newestOnly`). Not only the one before: one a push carried when the host quit or crashed stays below it.
    if (this.newestOnly && kind !== "append" && seq > 0) {
      let staying: ChunkListIndex | undefined
      for (const older of SeqRowsSchema.parse(this.prepared("SELECT seq FROM versions WHERE unit = ? AND seq < ? ORDER BY seq DESC LIMIT ?").all(unit.id, seq, JUDGED_A_CAPTURE)))
        if (!this.remoteHeld(unit.id, older.seq)) this.dropVersion(unit.id, older.seq, (staying ??= new ChunkListIndex(chunks)))
    }
  }

  /** Whether any remote is known to hold the unit's version `seq` as its head there (`remoteHolds`), or a push carries it to one (`pushing`). */
  protected remoteHeld(unit: number, seq: number): boolean {
    for (const pin of this.pushing) if (pin.carried.get(unit) === seq) return true
    return Boolean(this.prepared("SELECT 1 FROM remote_session_units WHERE unit = ? AND head = ? LIMIT 1").get(unit, seq))
  }

  /**
   * Drops a superseded version of a newest-only store, in the transaction under way: its chunks that `staying` (a
   * version kept) doesn't name become candidates for the repack, which drops each once no version names it, as it
   * does a forgotten session's (`forget`). No drop generation is raised: a capture that names one again takes it out
   * of the candidates (`namedAgain`), and the repack raises it when it drops. False when there was no such version.
   */
  protected dropVersion(unit: number, seq: number, staying: ChunkListIndex): boolean {
    const found = ContentVersionSchema.optional().parse(this.prepared("SELECT seq, kind, chunks FROM versions WHERE unit = ? AND seq = ?").get(unit, seq))
    if (!found) return false
    const orphan = this.prepared("INSERT OR IGNORE INTO orphans (hash) VALUES (?)")
    const list = Buffer.from(found.chunks.buffer, found.chunks.byteOffset, found.chunks.byteLength)
    for (let at = 0; at < list.length; at += HASH_BYTES) if (!staying.has(list, at)) orphan.run(list.subarray(at, at + HASH_BYTES))
    this.prepared("DELETE FROM versions WHERE unit = ? AND seq = ?").run(unit, seq)
    return true
  }

  /**
   * Whether a chunk about to be named is held already, and if so names it again for this capture or import: no longer
   * a candidate for the repack to drop, and claimed if another one's intent stored it or a sweep found it unnamed.
   */
  protected async namedAgain(hash: Buffer, report: CaptureReport): Promise<boolean> {
    const held = HeldChunkSchema.optional().parse(this.prepared(`
      SELECT c.intent, EXISTS (SELECT 1 FROM intents i WHERE i.id = c.intent) AS stored, EXISTS (SELECT 1 FROM unnamed u WHERE u.hash = c.hash) AS unnamed
      FROM chunks c WHERE c.hash = ?`).get(hash))
    if (!held) return false
    this.prepared("DELETE FROM orphans WHERE hash = ?").run(hash)
    if ((held.stored && held.intent !== this.intents.get(report)?.id) || held.unnamed) await this.claim(hash, held.stored ? held.intent : null, report)
    return true
  }

  /**
   * This capture's intent (`record-intents.ts`), registered in the open
   * transaction with the first chunk it stores or claims, and this owner's
   * lock taken before it commits.
   */
  protected async intentOf(report: CaptureReport): Promise<number> {
    // SAFETY: set by `captureNow` before anything is stored, and every chunk is stored by a capture.
    const intent = this.intents.get(report)!
    if (intent.id !== null) return intent.id
    const locked = await this.owner.locked()
    intent.id = Number(this.prepared("INSERT INTO intents (owner, scope, pid, start, locked, session, began) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(this.owner.id, this.owner.scope, this.owner.pid, this.owner.start, locked ? 1 : 0, intent.session, Date.now()).lastInsertRowid)
    this.intentsTaken += 1
    return intent.id
  }

  /**
   * A held chunk this capture is about to name that another capture stored
   * or claimed (its intent is still there: running, failed or gone), or a
   * sweep found unnamed. Claimed in the transaction that found it: the
   * chunk's intent moves to this capture and the one before stays among its
   * claims, so a repack that read the versions before this capture names
   * the chunk finds it claimed when it judges it.
   */
  protected async claim(hash: Buffer, from: number | null, report: CaptureReport): Promise<void> {
    const mine = await this.intentOf(report)
    if (from !== null && from !== mine) this.prepared("INSERT OR IGNORE INTO intent_claims (hash, intent) VALUES (?, ?)").run(hash, from)
    this.prepared("UPDATE chunks SET intent = ? WHERE hash = ?").run(mine, hash)
    this.prepared("DELETE FROM unnamed WHERE hash = ?").run(hash)
  }

  protected clearCold(harness: string, nativeId: string): void {
    // A new local capture or an explicit deletion supersedes a verified stub. Its detached
    // predecessor still needs collecting, including after the new capture claimed some units.
    this.prepared(`UPDATE retired_cleanup SET replaced = 1 WHERE mark =
      (SELECT mark FROM retired WHERE harness = ? AND native_id = ?)`).run(harness, nativeId)
    this.prepared("DELETE FROM cold WHERE harness = ? AND native_id = ?").run(harness, nativeId)
    this.prepared("DELETE FROM retired_paths WHERE harness = ? AND native_id = ?").run(harness, nativeId)
    this.prepared("DELETE FROM retired WHERE harness = ? AND native_id = ?").run(harness, nativeId)
  }

  protected head(unit: { id: number; head: number }): Head | null {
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

  protected async *unitContent(unit: number, upTo: number): AsyncGenerator<Buffer> {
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
  protected versionBytes(unit: number, seq: number): Promise<Buffer> {
    const version = ContentVersionSchema.parse(this.prepared("SELECT seq, kind, chunks FROM versions WHERE unit = ? AND seq = ?").get(unit, seq))
    return collect(this.chunksOf(Buffer.from(version.chunks)))
  }

  protected async *chunksOf(list: Buffer): AsyncGenerator<Buffer> {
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

  protected lastContentSeq(unit: number): number {
    return NewestSeqSchema.parse(this.prepared("SELECT max(seq) AS seq FROM versions WHERE unit = ? AND kind != 'delete'").get(unit)).seq ?? -1
  }

  /** The size a file unit has as of its last version holding content. */
  protected contentSize(unit: number): number {
    const versions = SizedVersionSchema.array().parse(this.prepared("SELECT kind, size FROM versions WHERE unit = ? ORDER BY seq").all(unit))
    let size = 0
    for (const version of versions) if (version.kind !== "delete") size = version.size
    return size
  }

  /** The roots a session's units are named under (`codex:sessions/…` is under `codex`). */
  protected unitRoots(session: number): string[] {
    const rows = RootRowSchema.parse(this.prepared("SELECT DISTINCT substr(u.key, 1, instr(u.key, ':') - 1) AS root FROM session_units s JOIN units u ON u.id = s.unit WHERE s.session = ? AND instr(u.key, ':') > 1").all(session))
    return rows.map((row) => row.root)
  }
}
