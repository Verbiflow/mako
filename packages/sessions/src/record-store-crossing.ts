import { createHash } from "node:crypto"
import { join } from "node:path"
import { DatabaseSync as DatabaseSyncConstructor, type DatabaseSync, type StatementSync } from "node:sqlite"
import { z } from "zod"
import { checkStoredChunk, type StoredChunk } from "./record-chunks.js"
import { currentVersions, planRecordImport, recordChunks as versionChunks, versionChunks as orderedChunks, type HeldUnit, type RecordBundle, type RecordHoldings, type RecordUnit, type RecordVersion } from "@mako/protocol/records"
import { rebaseRoot, splitQualified } from "./record-roots.js"
import { mergeWriters, SessionWritersSchema } from "./record-writers.js"
import { beginWriting } from "./providers/sqlite-busy.js"
import { atOnce, type Steps } from "./slices.js"
import { Blob, type SessionLayout, SessionLayoutSchema, SessionRowSchema, VersionKindSchema, WRITERS } from "./record-units.js"
import { type CaptureIntent, type CaptureReport, ChunkListIndex, ChunkPlaceSchema, type PushPin, RecordStoreCore, STORE_WRITE_WAIT_MS } from "./record-store-core.js"

/**
 * The record store's side of crossing between stores (`record-sync.ts` drives it): what it exports of a session and
 * imports from another store, what each remote is known to hold of each unit and session, a remote's numbering where
 * it parts from this store's, and the committed reads a push takes so it never sends a capture still in its
 * transaction. `RecordStore` extends it with capture, cold sessions and maintenance.
 */

const CAPTURE_PAGE = 8_192
const CopyHeadSchema = z.lazy(() => z.object({ session: z.number(), capture: z.number() }))
const CopySessionSchema = z.lazy(() => z.object({ id: z.number(), harness: z.string(), nativeId: z.string() }))
export const LastCaptureSchema = z.lazy(() => z.object({ last: z.number().nullable() }))

/** A session's change count and the count a remote was found holding it whole at (`RecordStore.pushState`). */
const PushStateSchema = z.lazy(() => z.object({ changes: z.number().nullable(), whole: z.number().nullable() }).optional())

/**
 * Where a session stands for a push to one remote: its change count, whether the remote was found holding it whole at
 * that count, and when it was found whole at an earlier count, which (`wholeAt`): only units changed past it can send.
 */
export type PushState = { changes: number; whole: boolean; wholeAt?: number }
export const ChangedUnitsSchema = z.lazy(() => z.object({ unit: z.number() }).array())

/** The most changed units a push looks at by the log (`changedUnits`); past it, it reads the session through. */
const CHANGED_UNITS_MOST = 50_000

/** Each session's newest capture by `<harness>\n<native id>` (`RecordStore.captureHeads`), and the newest capture of all. */
export type CaptureHeads = { heads: Map<string, number>; through: number }

/**
 * One batch of `RecordStore.exportFor`. `units`: the only units to look at, in unit order (`changedUnits`); every unit
 * of the session without it. `pin`: the push it's for (`RecordStore.pushPin`), which keeps what it carries.
 */
export type ExportPage = { limit?: number; cursor?: number; units?: readonly number[]; pin?: PushPin }

/** A unit as an export reads it, with what a remote is known to hold of it. */
export const ExportUnitSchema = z.object({ id: z.number(), key: z.string(), role: z.enum(["file", "row", "schema", "lines"]), head: z.number(), seen_path: z.string().nullable(), places: z.string().nullable(), held: z.number().nullable() })

/** A version's columns as an export reads them. */
export const EXPORT_VERSION_COLUMNS = {
  seq: z.number(), kind: z.enum(["append", "replace", "delete"]), at: z.number(), size: z.number(),
  digest: z.instanceof(Uint8Array).nullable(), tail: z.instanceof(Uint8Array).nullable(), chunks: z.instanceof(Uint8Array),
  detail: z.string().nullable(), writer: z.string().nullable(), writer_source: z.enum(["record", "observed"]).nullable(),
}

const ExportVersionSchema = z.lazy(() => z.object(EXPORT_VERSION_COLUMNS))

/** A version and its unit, as one batch of `RecordStore.exportFor` reads them together. */
/** Each unit's offset from its local numbering to the account's. */
const UnitShiftsSchema = z.lazy(() => z.object({ key: z.string(), shift: z.number() }).array())
const UnitShiftSchema = z.lazy(() => z.object({ shift: z.number() }).optional())

/** One side of a version where two copies part: what a conflict names. */
const VersionSideSchema = z.lazy(() => z.object({ seq: z.number(), kind: z.string(), size: z.number(), chunks: z.instanceof(Uint8Array) }).optional())
const ExportRowSchema = ExportUnitSchema.extend({ ...EXPORT_VERSION_COLUMNS, shift: z.number(), held: z.number() })

/** A unit's current version as `RecordStore.heldContentSteps` reads it, its head in the remote's numbers. */
const HeldContentRowSchema = z.lazy(() => z.object({ id: z.number(), key: z.string(), head: z.number(), kind: z.enum(["append", "replace", "delete"]), chunks: z.instanceof(Uint8Array) }))
const PushedCaptureSchema = z.lazy(() => z.object({ capture: z.number().int().positive() }).optional())

/** A capture's stored bytes and its session (`RecordStore.capturedBytes`). */
const CapturedBytesRowSchema = z.lazy(() => z.object({ id: z.number(), harness: z.string(), nativeId: z.string(), bytes: z.number() }))

/** The last unit of one read of `RecordStore.heldContentSteps`, when there are more. */
const HeldThroughSchema = z.lazy(() => z.object({ unit: z.number() }).optional())

/** Units `RecordStore.heldContentSteps` reads at once. */
const HELD_UNITS_A_READ = 2_000

/**
 * A session's units as `remote` should hold them (`RecordStore.heldContentSteps`): each unit's head in the remote's
 * numbers, and its content's chunk hashes, laid end to end as hex. A unit with no version isn't one.
 */
/** The bytes captures stored, by session, and the last capture read (`RecordStore.capturedBytes`); null when none was. */
export type CapturedBytes = { bytes: Map<string, number>; through: number | null }
export type HeldContent = { units: Array<{ key: string; head: number; content: string }> }

/** Rows an export reads at once (`RecordStore.exportSteps`): a few ms of the loop, however large its batch. */
const EXPORT_ROWS_A_READ = 500

/** Units an export's read passes over at most, held whole by the remote or not. */
const EXPORT_UNITS_A_READ = 2_000

/** Units whose remote heads a write notes between turns of the loop (`RecordStore.remoteHolds`). */
const REMOTE_HEADS_A_TURN = 500

/** A version as it crosses to another store: its bytes in hex. */
export function exportedVersion(version: z.infer<typeof ExportVersionSchema>): RecordVersion {
  const hex = (bytes: Uint8Array | null) => (bytes ? Buffer.from(bytes).toString("hex") : null)
  return {
    seq: version.seq, kind: version.kind, at: version.at, size: version.size, digest: hex(version.digest), tail: hex(version.tail),
    chunks: Buffer.from(version.chunks).toString("hex"), detail: version.detail, writer: version.writer, writerSource: version.writer_source,
  }
}

/** The mark (`marks`) that keeps `CaptureInput.stamp`. */
export const HELD_STAMP = "held stamp"
const StoredRowSchema = z.lazy(() => z.object({ stored: z.number() }))

/** What `importSession` took: versions added, versions it already held, and the chunks it stored. */
interface ImportReport {
  versions: number
  held: number
  chunks: number
  /** Bytes once decoded, and as stored. */
  bytes: number
  storedBytes: number
  ms: number
  /** Time waiting for the store's turn before the import began. */
  queuedMs?: number
}

/** A unit's whole version a newest-only store keeps (`dropVersion`). */
export const WholeVersionSchema = z.lazy(() => z.object({ seq: z.number(), chunks: Blob }).optional())

/** What a remote is known to hold of a unit (`remoteHeadOf`). */
const RemoteUnitHeadSchema = z.lazy(() => z.object({ unit: z.number(), head: z.number() }).optional())

/** A unit this store wrote past what a remote holds of it: `held` and `shift` as `remote_session_units` has them, -1 and 0 where it holds none. */
const AheadUnitSchema = z.lazy(() => z.object({ id: z.number(), key: z.string(), head: z.number(), held: z.number(), shift: z.number() }))

/** Where a version was read from, as its `detail` says. */
const VersionDetailSchema = z.lazy(() => z.object({ path: z.string() }))

/** A unit gone, as `setAside` takes one back to a remote that never held it. */
const EMPTY_VERSION: Omit<z.infer<typeof ExportVersionSchema>, "at"> = { seq: 0, kind: "delete", size: 0, digest: null, tail: null, chunks: new Uint8Array(0), detail: null, writer: null, writer_source: null }

/** Units a remote numbers apart from this store (`rebased`, `setAside`): what it's known to hold, in this store's numbers, and the shift. */
const ShiftedUnitSchema = z.lazy(() => z.object({ key: z.string(), head: z.number(), shift: z.number() }))
const RemoteHeadSchema = z.lazy(() => z.object({ head: z.number() }).optional())
const UnitHeadSchema = z.lazy(() => z.object({ head: z.number() }).optional())

/** The units a newest-only store's export numbered past a gap, by `<remote>\n<session>\n<unit key>`: the remote's number for the first version it sent, and the shift from this store's numbers. */
type Renumbered = { from: number; shift: number }

const HeldVersionSchema = z.lazy(() => z.object({ kind: VersionKindSchema, chunks: z.instanceof(Uint8Array) }).optional())
const PulledSchema = z.lazy(() => z.object({ pulled: z.number() }).optional())
const RemoteVersionsSchema = z.lazy(() => z.object({ versions: z.number().nullable() }))
const PushedRowSchema = z.lazy(() => z.object({ harness: z.string(), nativeId: z.string(), capture: z.number(), at: z.number() }).array())
const MarkRowSchema = z.lazy(() => z.object({ name: z.string(), fingerprint: z.string() }).array())
const UnitHeadKeySchema = z.lazy(() => z.object({ key: z.string(), head: z.number() }).array())

export class RecordStoreCrossing extends RecordStoreCore {
  /** What `exportSteps` numbered past a gap, for `remoteHolds` to note once the remote took it. */
  private readonly renumbered = new Map<string, Renumbered>()

  /**
   * `sql` on a connection that sees only what's committed: for what another store will hold (`exportSteps`,
   * `readChunk`). `db` sees the writes of the transaction under way, a capture's between two of its awaits.
   */
  private committedRead(sql: string): StatementSync {
    const committed = this.committedConnection()
    let statement = committed.statements.get(sql)
    if (!statement) committed.statements.set(sql, statement = committed.db.prepare(sql))
    return statement
  }

  // Crossing between stores

  /** What this store holds of a session: each unit's newest `seq`, by key, for another store's `exportSession`. */
  holdings(harness: string, nativeId: string): RecordHoldings {
    const session = this.sessionId(harness, nativeId, false)
    if (session === null) return {}
    const units = UnitHeadKeySchema.parse(this.prepared("SELECT u.key, u.head FROM session_units su JOIN units u ON u.id = su.unit WHERE su.session = ?").all(session))
    return Object.fromEntries(units.map((unit) => [unit.key, unit.head]))
  }

  /**
   * The session's records past what another store holds (`have`, its `holdings`): its units and their newer
   * versions, each naming its chunks, with the session's layout and marks; no units when there's nothing newer. Null
   * when this store holds none of it. Its chunks cross apart (`readChunk`, `missingChunks`).
   */
  exportSession(harness: string, nativeId: string, have: RecordHoldings = {}): RecordBundle | null {
    return this.exportPast(harness, nativeId, null, (unit) => have[unit.key] ?? -1)
  }

  /**
   * `exportSession` past what `remote`, a store this one pushes to, is known to hold (`remoteHolds`), a batch at a
   * time: at most `limit` versions, from the unit after `cursor` on. A long session's hundreds of thousands of rows
   * are read once across its batches and never held whole; `cursor` says where the next batch begins, null after the
   * last. A unit cut short is taken up again past what the remote then holds.
   */
  exportFor(remote: string, harness: string, nativeId: string, page: ExportPage = {}): { bundle: RecordBundle; cursor: number | null } | null {
    return atOnce(this.exportSteps(remote, harness, nativeId, page))
  }

  /**
   * `exportFor` as `Steps`: the batch's versions in unit order, and one past it to tell whether a unit or the session
   * goes on, read `EXPORT_ROWS_A_READ` at a time from where the last read ended. A version a query held the sync daemon
   * 1.4 s for a batch of a Cursor chat's 342,965 rows; a batch of 10,000 in one read, 80 ms on a loaded Mac.
   */
  *exportSteps(remote: string, harness: string, nativeId: string, page: ExportPage = {}): Steps<{ bundle: RecordBundle; cursor: number | null } | null> {
    const found = SessionRowSchema.optional().parse(this.committedRead("SELECT id, layout FROM sessions WHERE harness = ? AND native_id = ?").get(harness, nativeId))
    if (!found?.layout) return null
    const limit = page.limit ?? Number.POSITIVE_INFINITY
    const wanted = limit + 1
    const rows: z.infer<typeof ExportRowSchema>[] = []
    // Past the cursor's unit, then past each read's last version, `EXPORT_UNITS_A_READ` units at most: a session the
    // remote holds nearly whole is mostly units to pass over, 42,000 of them in one read of a large Cursor agent's.
    let after = { unit: page.cursor ?? 0, seq: Number.MAX_SAFE_INTEGER }
    while (rows.length < wanted) {
      const most = Math.min(EXPORT_ROWS_A_READ, wanted - rows.length)
      // The units this read passes over: the session's next `EXPORT_UNITS_A_READ`, or the next of those it was given.
      let through: number | undefined
      let listed: string | undefined
      if (page.units) {
        const from = unitsFrom(page.units, after.unit)
        const next = unitsFrom(page.units, after.unit + 1)
        through = page.units[next + EXPORT_UNITS_A_READ - 1]
        listed = JSON.stringify(page.units.slice(from, through === undefined ? undefined : next + EXPORT_UNITS_A_READ))
      } else through = HeldThroughSchema.parse(this.committedRead("SELECT unit FROM session_units WHERE session = ? AND unit > ? ORDER BY unit LIMIT 1 OFFSET ?").get(found.id, after.unit, EXPORT_UNITS_A_READ - 1))?.unit
      // A newest-only store sends each unit from its newest whole version on: what came before it, a reader never reads.
      const newest = this.newestOnly ? "AND v.seq >= coalesce((SELECT max(w.seq) FROM versions w WHERE w.unit = u.id AND w.seq <= u.head AND w.kind != 'append'), 0)" : ""
      // Units given are looked up one by one, the list first: a range of the session's would pass over all between them.
      const units = listed === undefined ? "session_units su" : "json_each(?) listed CROSS JOIN session_units su ON su.unit = listed.value"
      const read = ExportRowSchema.array().parse(this.committedRead(`SELECT u.id, u.key, u.role, u.head, u.seen_path, u.places, coalesce(r.shift, 0) AS shift, coalesce(r.head, -1) AS held,
          v.seq, v.kind, v.at, v.size, v.digest, v.tail, v.chunks, v.detail, v.writer, v.writer_source
        FROM ${units} JOIN units u ON u.id = su.unit
        LEFT JOIN remote_session_units r ON r.remote = ? AND r.session = su.session AND r.unit = u.id
        JOIN versions v ON v.unit = u.id AND v.seq > coalesce(r.head, -1) ${newest}
        WHERE su.session = ? AND su.unit >= ? AND su.unit <= ? AND (su.unit > ? OR v.seq > ?) AND u.head > coalesce(r.head, -1) ORDER BY su.unit, v.seq LIMIT ?`)
        .all(...listed === undefined ? [] : [listed], remote, found.id, after.unit, through ?? Number.MAX_SAFE_INTEGER, after.unit, after.seq, most))
      rows.push(...read)
      const last = read.at(-1)
      if (read.length === most && last) after = { unit: last.id, seq: last.seq }
      else if (through === undefined) break
      else after = { unit: through, seq: Number.MAX_SAFE_INTEGER }
      yield
    }
    const more = rows.length > limit ? rows.pop() : undefined
    const bundled: RecordUnit[] = []
    const pin = this.newestOnly ? page.pin : undefined
    if (pin) this.pushing.add(pin)
    let current: { id: number; unit: RecordUnit; shift: number } | undefined
    for (const row of rows) {
      if (current?.id !== row.id) {
        current = { id: row.id, unit: { key: row.key, role: row.role, path: row.seen_path, places: row.places, versions: [] }, shift: row.shift }
        bundled.push(current.unit)
        // A newest-only unit whose versions since the remote's were superseded: its newest goes as the remote's next,
        // so the remote takes it by the one rule, with no gap. `remoteHolds` notes the shift once it took it.
        if (this.newestOnly && row.kind !== "append" && row.seq !== row.held + 1) {
          const from = row.held + row.shift + 1
          current.shift = from - row.seq
          this.renumbered.set(`${remote}\n${found.id}\n${row.key}`, { from, shift: current.shift })
        } else if (this.newestOnly) this.renumbered.delete(`${remote}\n${found.id}\n${row.key}`)
      }
      // Numbered as the remote numbers the unit: shifted past a line of it this store lost (`rebased`), or past
      // versions a newest-only store dropped.
      current.unit.versions.push(exportedVersion({ ...row, seq: row.seq + current.shift }))
      pin?.carried.set(row.id, row.seq)
    }
    if (!more) return { bundle: { ...this.sessionHead(found.id, harness, nativeId, found.layout), units: bundled }, cursor: null }
    // A unit taken whole moves the cursor past it; one cut short is the next batch's first, taken up past what the
    // remote holds by then.
    let whole = current?.id
    if (more.id === whole) whole = bundled.length > 1 ? rows[rows.length - 1 - (bundled.at(-1)?.versions.length ?? 0)]?.id : undefined
    return { bundle: { ...this.sessionHead(found.id, harness, nativeId, found.layout), units: bundled }, cursor: whole ?? page.cursor ?? 0 }
  }

  private exportPast(harness: string, nativeId: string, remote: string | null, after: (unit: { key: string; held: number | null }) => number): RecordBundle | null {
    const found = SessionRowSchema.optional().parse(this.committedRead("SELECT id, layout FROM sessions WHERE harness = ? AND native_id = ?").get(harness, nativeId))
    if (!found?.layout) return null
    const units = ExportUnitSchema.array()
      .parse(this.committedRead(`SELECT u.id, u.key, u.role, u.head, u.seen_path, u.places, r.head AS held FROM session_units su JOIN units u ON u.id = su.unit
        LEFT JOIN remote_session_units r ON r.remote = ? AND r.session = su.session AND r.unit = u.id WHERE su.session = ? ORDER BY u.id`).all(remote, found.id))
    const bundled = units.flatMap((unit) => {
      const past = after(unit)
      if (unit.head <= past) return []
      return [{ key: unit.key, role: unit.role, path: unit.seen_path, places: unit.places, versions: this.versionsPast(unit.id, past, Number.POSITIVE_INFINITY) }]
    })
    return { ...this.sessionHead(found.id, harness, nativeId, found.layout), units: bundled }
  }

  /** A unit's versions past `after`, in order, at most `most`. */
  private versionsPast(unit: number, after: number, most: number): RecordVersion[] {
    const rows = ExportVersionSchema.array().parse(this.committedRead("SELECT seq, kind, at, size, digest, tail, chunks, detail, writer, writer_source FROM versions WHERE unit = ? AND seq > ? ORDER BY seq LIMIT ?")
      .all(unit, after, Number.isFinite(most) ? most : -1))
    return rows.map(exportedVersion)
  }

  /** What a bundle of the session carries besides its units: its layout, and its marks but the stamp naming one machine's files. */
  private sessionHead(session: number, harness: string, nativeId: string, layout: string): Omit<RecordBundle, "units"> {
    const marks = MarkRowSchema.parse(this.committedRead("SELECT name, fingerprint FROM marks WHERE session = ? AND name != ?").all(session, HELD_STAMP))
    return { harness, nativeId, layout: SessionLayoutSchema.parse(JSON.parse(layout)), marks: Object.fromEntries(marks.map((mark) => [mark.name, mark.fingerprint])) }
  }

  /**
   * A remote store took `bundle` (or already held it): from now on `exportFor(remote, …)` sends only what's
   * past it. `holdings` instead replaces what's known of the session there with what the remote says it holds, as
   * after a push it refused for a gap.
   */
  remoteHolds(remote: string, harness: string, nativeId: string, held: RecordBundle | { holdings: RecordHoldings }): Promise<void> {
    this.writable()
    return this.serially(async () => {
      const session = this.sessionId(harness, nativeId, false)
      if (session === null) return
      await beginWriting(this.db, STORE_WRITE_WAIT_MS)
      try {
        // The remote's numbers, each turned back into this store's by its unit's shift, which a reset remote keeps. Read for
        // every unit for holdings, which replace them all; for a bundle, its own units' only: read for every unit the
        // remote holds, 35 ms of CPU at each push of a turn of a 645,856-unit chat.
        let shiftOf: (key: string) => number
        if ("holdings" in held) {
          const shifts = new Map(UnitShiftsSchema
            .parse(this.prepared("SELECT u.key, r.shift FROM remote_session_units r JOIN units u ON u.id = r.unit WHERE r.remote = ? AND r.session = ? AND r.shift != 0").all(remote, session))
            .map((row) => [row.key, row.shift]))
          shiftOf = (key) => shifts.get(key) ?? 0
          this.prepared("DELETE FROM remote_session_units WHERE remote = ? AND session = ?").run(remote, session)
        } else {
          const read = this.prepared("SELECT r.shift FROM units u JOIN remote_session_units r ON r.remote = ? AND r.session = ? AND r.unit = u.id WHERE u.harness = ? AND u.key = ?")
          shiftOf = (key) => UnitShiftSchema.parse(read.get(remote, session, harness, key))?.shift ?? 0
        }
        const heads = "holdings" in held ? Object.entries(held.holdings) : held.units.map((unit): [string, number] => [unit.key, unit.versions.at(-1)?.seq ?? -1])
        // A push's batch names up to 10,000 units: the loop turns between parts of it, the write lock kept.
        for (let from = 0; from < heads.length; from += REMOTE_HEADS_A_TURN) {
          if (from > 0) await new Promise((resolve) => setImmediate(resolve))
          for (const [key, head] of heads.slice(from, from + REMOTE_HEADS_A_TURN)) {
            // What a newest-only export numbered past a gap: noted with its shift once the remote took it.
            const named = `${remote}\n${session}\n${key}`
            const renumbered = "holdings" in held ? undefined : this.renumbered.get(named)
            if (renumbered) this.renumbered.delete(named)
            const before = this.newestOnly && !("holdings" in held) ? this.remoteHeadOf(remote, session, harness, key) : undefined
            if (renumbered && head >= renumbered.from) this.noteRenumbered(remote, session, harness, key, head - renumbered.shift, renumbered.shift)
            else {
              const shift = shiftOf(key)
              this.noteRemoteHead(remote, session, harness, key, head - shift, shift)
            }
            if (before) this.dropOnceHeldPast(remote, session, before)
          }
        }
        this.db.exec("COMMIT")
      } catch (error) {
        this.rollback()
        throw error
      }
    })
  }

  /**
   * Large display stores can predate indexing. Read one committed snapshot
   * on its own connection so no writer or export waits for the next turn.
   * Once every session has a head, earlier pages cannot change the answer.
   */
  *initialCopyHeads(): Steps<CaptureHeads> {
    const read = new DatabaseSyncConstructor(join(this.folder, "records.sqlite"), { readOnly: true })
    try {
      read.exec("BEGIN")
      const through = LastCaptureSchema.parse(read.prepare("SELECT max(id) AS last FROM captures").get()).last ?? 0
      const heads = new Map<string, number>()
      const pending = new Map<number, string>()
      for (const row of read.prepare("SELECT id, harness, native_id AS nativeId FROM sessions WHERE layout IS NOT NULL ORDER BY id").iterate()) {
        const { id, harness, nativeId } = CopySessionSchema.parse(row)
        const key = `${harness}\n${nativeId}`
        heads.set(key, 0)
        pending.set(id, key)
        if (!(heads.size % 256)) yield
      }
      const page = read.prepare("SELECT session, max(id) AS capture FROM captures WHERE id BETWEEN ? AND ? GROUP BY session")
      for (const [first, last] of capturePages(read, through)) {
        let count = 0
        for (const row of page.iterate(first, last)) {
          if (++count % 256 === 0) yield
          const { session, capture } = CopyHeadSchema.parse(row)
          const key = pending.get(session)
          if (key === undefined) continue
          heads.set(key, capture)
          pending.delete(session)
        }
        if (!pending.size) break
        yield
      }
      return { heads, through }
    } finally {
      read.close()
    }
  }

  private initialHeads(through: number) {
    // The originals backfill builds this index. Look up just the last row of each Session.
    // A reading-copy store can lack it. Group that store once to avoid a scan per Session.
    if (this.committedRead("SELECT 1 FROM sqlite_master WHERE type='index' AND name='captures_by_session'").get()) {
      return this.committedRead(`SELECT s.harness, s.native_id AS nativeId,
        coalesce((SELECT max(id) FROM captures WHERE session = s.id AND id <= ?), 0) AS capture
        FROM sessions s WHERE s.layout IS NOT NULL ORDER BY s.id`).all(through)
    }
    return this.committedRead(`SELECT s.harness, s.native_id AS nativeId, coalesce(h.latest, 0) AS capture
      FROM sessions s LEFT JOIN (SELECT session, max(id) AS latest FROM captures WHERE id <= ? GROUP BY session) h
      ON h.session = s.id WHERE s.layout IS NOT NULL ORDER BY s.id`).all(through)
  }

  /**
   * Each session's newest capture that took something, by `<harness>\n<native id>`, past capture `after` only: a
   * session the store holds with no such capture (pulled, not captured) reads 0 when `after` is 0. With the newest
   * capture's number, which the next call passes as `after` to read only what landed since, from any process.
   */
  captureHeads(after = 0): CaptureHeads {
    const heads = new Map<string, number>()
    const rows = z.object({ harness: z.string(), nativeId: z.string(), capture: z.number() }).array()
    // Only what's committed, in one snapshot: a push exports only that (`exportSteps`), so a capture still awaiting its
    // commit, read here, was marked pushed with none of its versions sent, and its Session counted in the account
    // without its last turn. Its number, freed by a rollback, would have been passed over when taken again. A commit
    // between the two reads would have been passed over too.
    const read = this.committedConnection().db
    read.exec("BEGIN")
    try {
      const through = this.captureThrough()
      const found = after > 0
        ? this.committedRead("SELECT s.harness, s.native_id AS nativeId, max(c.id) AS capture FROM captures c JOIN sessions s ON s.id = c.session WHERE c.id > ? AND c.id <= ? GROUP BY c.session").all(after, through)
        : this.initialHeads(through)
      for (const row of rows.parse(found)) heads.set(`${row.harness}\n${row.nativeId}`, row.capture)
      return { heads, through }
    } finally {
      read.exec("COMMIT")
    }
  }

  /** The largest committed row number can fall when the newest copy goes cold. */
  captureThrough(): number {
    return LastCaptureSchema.parse(this.committedRead("SELECT max(id) AS last FROM captures").get()).last ?? 0
  }

  /** Cleanup looks at a handful of Sessions. Only read their own receipts. */
  pushedCapture(remote: string, harness: string, nativeId: string): number | undefined {
    const row = this.prepared(`
      SELECT p.capture FROM sessions s JOIN remote_pushed p ON p.session = s.id
      WHERE s.harness = ? AND s.native_id = ? AND p.remote = ?`).get(harness, nativeId, remote)
    return PushedCaptureSchema.parse(row)?.capture
  }

  /** What `remote` holds whole of each session, by the capture its last whole push took (`notePushed`), and when. */
  pushed(remote: string): Map<string, { capture: number; at: number }> {
    const rows = PushedRowSchema.parse(this.prepared("SELECT s.harness, s.native_id AS nativeId, p.capture, p.at FROM remote_pushed p JOIN sessions s ON s.id = p.session WHERE p.remote = ?").all(remote))
    return new Map(rows.map((row) => [`${row.harness}\n${row.nativeId}`, { capture: row.capture, at: row.at }]))
  }

  /** `remote` took every version of the session there was as of capture `capture` (`captureHeads`): a push of it ended with nothing left. */
  notePushed(remote: string, harness: string, nativeId: string, capture: number, at: number): Promise<void> {
    this.writable()
    return this.serially(async () => {
      const session = this.sessionId(harness, nativeId, false)
      if (session === null) return
      await this.written(() => this.prepared("INSERT INTO remote_pushed (remote, session, capture, at) VALUES (?, ?, ?, ?) ON CONFLICT (remote, session) DO UPDATE SET capture = max(capture, excluded.capture), at = excluded.at").run(remote, session, capture, at))
    })
  }

  /**
   * How far the session has changed for a push (`session_changes`), as committed, and whether `remote` was found
   * holding it whole at that count (`noteRemoteWhole`): then a push has nothing to send. Null for a session the store
   * doesn't hold.
   */
  pushState(remote: string, harness: string, nativeId: string): PushState | null {
    // A store this build only reads may not have the count: every push reads the session then, as before it.
    if (this.access !== "write") return null
    const row = PushStateSchema.parse(this.committedRead(`
      SELECT c.changes, w.changes AS whole FROM sessions s LEFT JOIN session_changes c ON c.session = s.id
      LEFT JOIN remote_whole w ON w.remote = ? AND w.session = s.id WHERE s.harness = ? AND s.native_id = ?`).get(remote, harness, nativeId))
    if (!row) return null
    const changes = row.changes ?? 0
    return { changes, whole: row.whole === changes, ...row.whole !== null && row.whole < changes && { wholeAt: row.whole } }
  }

  /**
   * The session's units that changed past its count `after` (`session_unit_changes`), in unit order, read by the count's
   * index: what a push of a session a remote held whole at `after` looks at, and nothing else. Undefined past `most`,
   * when reading the session through costs no more.
   */
  changedUnits(harness: string, nativeId: string, after: number, most = CHANGED_UNITS_MOST): number[] | undefined {
    const units = ChangedUnitsSchema.parse(this.committedRead(`
      SELECT c.unit FROM sessions s JOIN session_unit_changes c ON c.session = s.id AND c.changed > ?
      WHERE s.harness = ? AND s.native_id = ? LIMIT ?`).all(after, harness, nativeId, most + 1)).map((row) => row.unit)
    if (units.length > most) return undefined
    return units.sort((left, right) => left - right)
  }

  /** A push of the session to `remote` ended with nothing left to send, as of `changes` (`pushState`, read as it began). */
  noteRemoteWhole(remote: string, harness: string, nativeId: string, changes: number): Promise<void> {
    this.writable()
    return this.serially(async () => {
      const session = this.sessionId(harness, nativeId, false)
      if (session === null) return
      await this.written(() => this.prepared("INSERT INTO remote_whole (remote, session, changes) VALUES (?, ?, ?) ON CONFLICT (remote, session) DO UPDATE SET changes = excluded.changes").run(remote, session, changes))
    })
  }

  /**
   * What the session's units hold now, for checking that `remote` holds it whole (`ScopedUploads.verify`): each unit's
   * head as the remote numbers it (its shift added, `rebased`) and its content's chunks, the hashes of its current
   * versions (`currentVersions`) laid end to end, which a rebase's one `replace` names alike. Read `HELD_UNITS_A_READ`
   * units at a time, as an export reads them: a Cursor chat holds 42,000. Null when the store holds none of it.
   */
  *heldContentSteps(remote: string, harness: string, nativeId: string): Steps<HeldContent | null> {
    const found = SessionRowSchema.optional().parse(this.committedRead("SELECT id, layout FROM sessions WHERE harness = ? AND native_id = ?").get(harness, nativeId))
    if (!found?.layout) return null
    const units: HeldContent["units"] = []
    const kept = (unit: { key: string; head: number; versions: Array<{ kind: string; chunks: Uint8Array }> } | undefined) => {
      if (!unit) return
      // From the newest `replace` on, as the read starts: what's current, but nothing after a delete that ends it.
      const content = unit.versions.at(-1)?.kind === "delete" ? "" : unit.versions.filter((version) => version.kind !== "delete").map((version) => Buffer.from(version.chunks).toString("hex")).join("")
      units.push({ key: unit.key, head: unit.head, content })
    }
    for (let after = 0; ;) {
      const through = HeldThroughSchema.parse(this.committedRead("SELECT unit FROM session_units WHERE session = ? AND unit > ? ORDER BY unit LIMIT 1 OFFSET ?").get(found.id, after, HELD_UNITS_A_READ - 1))?.unit
      const rows = HeldContentRowSchema.array().parse(this.committedRead(`SELECT u.id, u.key, u.head + coalesce(r.shift, 0) AS head, v.kind, v.chunks
          FROM session_units su JOIN units u ON u.id = su.unit
          LEFT JOIN remote_session_units r ON r.remote = ? AND r.session = su.session AND r.unit = u.id
          JOIN versions v ON v.unit = u.id AND v.seq <= u.head
            AND v.seq >= coalesce((SELECT max(w.seq) FROM versions w WHERE w.unit = u.id AND w.seq <= u.head AND w.kind = 'replace'), 0)
          WHERE su.session = ? AND su.unit > ? AND su.unit <= ? ORDER BY su.unit, v.seq`)
        .all(remote, found.id, after, through ?? Number.MAX_SAFE_INTEGER))
      let unit: { id: number; key: string; head: number; versions: Array<{ kind: string; chunks: Uint8Array }> } | undefined
      for (const row of rows) {
        if (unit?.id !== row.id) {
          kept(unit)
          unit = { id: row.id, key: row.key, head: row.head, versions: [] }
        }
        unit.versions.push({ kind: row.kind, chunks: row.chunks })
      }
      kept(unit)
      if (through === undefined) break
      after = through
      yield
    }
    return { units }
  }

  /**
   * The bytes each session's captures stored (`captures.stored_bytes`), by `<harness>\n<native id>`, over the captures
   * past `after`, at most `most` of them: what its records take in packs, and about what pushing them whole sends. With
   * the last capture read, which the next call passes as `after`; null when none was past it.
   */
  capturedBytes(after: number, most: number): CapturedBytes {
    const rows = CapturedBytesRowSchema.array().parse(this.committedRead("SELECT c.id, s.harness, s.native_id AS nativeId, c.stored_bytes AS bytes FROM captures c JOIN sessions s ON s.id = c.session WHERE c.id > ? ORDER BY c.id LIMIT ?").all(after, most))
    const bytes = new Map<string, number>()
    for (const row of rows) bytes.set(`${row.harness}\n${row.nativeId}`, (bytes.get(`${row.harness}\n${row.nativeId}`) ?? 0) + row.bytes)
    return { bytes, through: rows.at(-1)?.id ?? null }
  }

  /**
   * A pin for one push (`pushing`): what its batches carry is kept until it ends (`pushEnded`). That's known only in
   * this process's memory, so a newest-only store holds its owner's lock (`IntentOwner.locked`) before it pins
   * anything, until it closes: a sweep from another process (`records supersede`) finds the lock and leaves the store
   * alone (`heldByAnother`). A capture takes the same lock only once it stores a chunk, and one whose chunks are all
   * held stores none, so the push takes it itself. Where the lock can't be held (no local sockets, or on Linux a name
   * file that can't be made) the pin is still made: a sweep from outside can't see it, nor would it see the push
   * without one, but it keeps what the push carries from this store's own captures meanwhile, which is the common
   * case, and spares the next push sending those chunks again. None in a store this build only reads (`access`): it
   * drops nothing, so there's nothing to keep a version from.
   */
  async pushPin(): Promise<PushPin | undefined> {
    if (!this.newestOnly || this.closed || this.access !== "write") return undefined
    await this.owner.locked()
    return { carried: new Map() }
  }

  /**
   * The push `pin` was for ended, however it went (`RecordSync.push`): the versions it carried are kept no longer for
   * it, and each the remote didn't take, which a capture since superseded, goes as a superseded version does
   * (`dropVersion`). Kept while it's the unit's head, or a remote holds it, or another push carries it. Most pushes
   * end with nothing to drop, the remote holding what they carried, and take no turn of the store. A store closed
   * meanwhile, or one this build only reads, drops nothing: the unit's next capture does (`addVersion`).
   */
  pushEnded(pin: PushPin): Promise<void> {
    if (!this.pushing.delete(pin) || this.closed || this.access === "read") return Promise.resolve()
    const superseded = () => [...pin.carried].filter(([unit, seq]) => !this.remoteHeld(unit, seq) && (UnitHeadSchema.parse(this.prepared("SELECT head FROM units WHERE id = ?").get(unit))?.head ?? seq) > seq)
    if (!superseded().length) return Promise.resolve()
    return this.serially(() => this.written(() => {
      for (const [unit, seq] of superseded()) {
        const whole = WholeVersionSchema.parse(this.prepared("SELECT seq, chunks FROM versions WHERE unit = ? AND seq > ? AND kind != 'append' ORDER BY seq DESC LIMIT 1").get(unit, seq))
        if (whole) this.dropVersion(unit, seq, new ChunkListIndex(whole.chunks))
      }
    }))
  }

  /**
   * How many versions of the session `remote` is known to hold (`remoteHolds`): each unit's held head and those before
   * it. What the remote says it holds is set against this to find what it lost; one session's units read, so a
   * comparison goes a session at a time between other work.
   */
  remoteVersionCount(remote: string, harness: string, nativeId: string): number {
    return RemoteVersionsSchema.parse(this.prepared("SELECT sum(r.head + 1 + r.shift) AS versions FROM remote_session_units r JOIN sessions s ON s.id = r.session WHERE r.remote = ? AND s.harness = ? AND s.native_id = ?").get(remote, harness, nativeId)).versions ?? 0
  }

  /** `remote` no longer holds the session whole as of any capture: its next push goes through to its newest. */
  forgetPushed(remote: string, harness: string, nativeId: string): Promise<void> {
    this.writable()
    return this.serially(async () => {
      const session = this.sessionId(harness, nativeId, false)
      if (session !== null) await this.written(() => this.prepared("DELETE FROM remote_pushed WHERE remote = ? AND session = ?").run(remote, session))
    })
  }

  /** How far this store has pulled the session from `remote`: the remote's own number for the last version taken, 0 before any. */
  pulledThrough(remote: string, harness: string, nativeId: string): number {
    const session = this.sessionId(harness, nativeId, false)
    if (session === null) return 0
    return PulledSchema.parse(this.prepared("SELECT pulled FROM remote_sessions WHERE remote = ? AND session = ?").get(remote, session))?.pulled ?? 0
  }

  /** `head` in this store's numbers, and `shift` set anew: what a newest-only export numbered past a gap (`exportSteps`). */
  private noteRenumbered(remote: string, session: number, harness: string, key: string, head: number, shift: number): void {
    this.prepared(`INSERT INTO remote_session_units (remote, session, unit, head, shift) SELECT ?, ?, id, ?, ? FROM units WHERE harness = ? AND key = ?
      ON CONFLICT (remote, session, unit) DO UPDATE SET head = excluded.head, shift = excluded.shift WHERE excluded.head > head`).run(remote, session, head, shift, harness, key)
  }

  /** The unit, and the head `remote` was known to hold of it for the session; null where it held none. */
  private remoteHeadOf(remote: string, session: number, harness: string, key: string): { unit: number; head: number } | null {
    return RemoteUnitHeadSchema.parse(this.prepared("SELECT r.unit, r.head FROM remote_session_units r JOIN units u ON u.id = r.unit WHERE r.remote = ? AND r.session = ? AND u.harness = ? AND u.key = ?").get(remote, session, harness, key)) ?? null
  }

  /**
   * In a newest-only store, the version `remote` held before a push (`before`), dropped once it holds a newer whole
   * one: no reader reads it, and no push carries its chunks again. Kept while it's the unit's head, or another remote
   * still holds it.
   */
  private dropOnceHeldPast(remote: string, session: number, before: { unit: number; head: number }): void {
    const now = RemoteHeadSchema.parse(this.prepared("SELECT head FROM remote_session_units WHERE remote = ? AND session = ? AND unit = ?").get(remote, session, before.unit))
    if (!now || now.head <= before.head) return
    const whole = WholeVersionSchema.parse(this.prepared("SELECT seq, chunks FROM versions WHERE unit = ? AND seq > ? AND seq <= ? AND kind != 'append' ORDER BY seq DESC LIMIT 1").get(before.unit, before.head, now.head))
    if (!whole) return
    if (this.prepared("SELECT 1 FROM remote_session_units WHERE unit = ? AND head = ? AND NOT (remote = ? AND session = ?) LIMIT 1").get(before.unit, before.head, remote, session)) return
    this.dropVersion(before.unit, before.head, new ChunkListIndex(whole.chunks))
  }

  /** `head` in this store's numbers; `shift`, how the remote numbers what's past it (`rebased`). */
  private noteRemoteHead(remote: string, session: number, harness: string, key: string, head: number, shift = 0): void {
    if (head < 0) return
    this.prepared("INSERT INTO remote_session_units (remote, session, unit, head, shift) SELECT ?, ?, id, ?, ? FROM units WHERE harness = ? AND key = ? ON CONFLICT (remote, session, unit) DO UPDATE SET head = max(head, excluded.head)")
      .run(remote, session, head, shift, harness, key)
  }

  /**
   * The unit's content now as one version for `remote`, a remote only this store writes (a device's own records in
   * the account), which holds a line of the unit this store no longer has: versions it sent and then lost, as a
   * forced restart takes back commits not yet on disk. Its newest whole version and the appends after it, laid end to
   * end as one `replace` numbered past the remote's head, which the remote takes by the one rule as it takes any
   * replace; what it held before stays there as history. `local`: this store's head the version stands for, which
   * `rebased` notes once the remote took it. Null for a unit the store doesn't hold.
   */
  async rebasing(harness: string, nativeId: string, key: string, remoteHead: number): Promise<{ bundle: RecordBundle; local: number } | null> {
    const found = SessionRowSchema.optional().parse(this.committedRead("SELECT id, layout FROM sessions WHERE harness = ? AND native_id = ?").get(harness, nativeId))
    const unit = ExportUnitSchema.omit({ held: true }).optional()
      .parse(this.committedRead("SELECT u.id, u.key, u.role, u.head, u.seen_path, u.places FROM session_units su JOIN units u ON u.id = su.unit WHERE su.session = ? AND u.key = ?").get(found?.id ?? -1, key))
    if (!found?.layout || !unit || unit.head < 0) return null
    const versions = ExportVersionSchema.array().parse(this.committedRead("SELECT seq, kind, at, size, digest, tail, chunks, detail, writer, writer_source FROM versions WHERE unit = ? ORDER BY seq").all(unit.id))
    if (versions.at(-1)?.seq !== unit.head) return null
    const whole = exportedVersion({ ...await this.wholeOf(versions), seq: remoteHead + 1 })
    return {
      bundle: { ...this.sessionHead(found.id, harness, nativeId, found.layout), units: [{ key: unit.key, role: unit.role, path: unit.seen_path, places: unit.places, versions: [whole] }] },
      local: unit.head,
    }
  }

  /**
   * A unit's content as of the last of `versions` (its versions from the first, in order), as one version: a `replace`
   * of its newest whole one and the appends after it laid end to end, with the whole content's digest as a capture's
   * replace carries it (read once, where the last is an append), or a `delete`.
   */
  private async wholeOf(versions: readonly z.infer<typeof ExportVersionSchema>[]): Promise<z.infer<typeof ExportVersionSchema>> {
    // SAFETY: every caller passes a unit's versions, of which there's at least one.
    const last = versions.at(-1)!
    const current = currentVersions(versions.map(exportedVersion))
    let digest = last.kind === "replace" ? last.digest : null
    if (last.kind === "append") {
      const hash = createHash("sha256")
      for (const version of current) for (const chunk of orderedChunks(version)) hash.update(await this.chunkBytes(chunk))
      digest = hash.digest()
    }
    return { ...last, digest, chunks: Buffer.from(current.map((version) => version.chunks).join(""), "hex"), kind: last.kind === "delete" ? "delete" : "replace" }
  }

  /**
   * A session `remote` took over past what this store sent it, as the Mac a Thread comes back to takes it from the
   * cloud (`RecordSync.pull`'s `remoteOwns`): each of its files and rows this store wrote past what `remote` is known
   * to hold (a turn's last writes before it was stopped here) goes back to that, as one version past its head, and the
   * remote's versions go on from there (`shift`). What this store wrote is set aside, never lost: it stays the unit's
   * history, a file's laid whole as one version, so it reads back as the local copy, and a restore finding it where
   * the harness keeps the session takes it for a version Mako captured, which the remote's replaces. Units that
   * describe the store (`describesStore`) and a session's lines stay as they are. Runs in the session's capture turn.
   */
  setAside(remote: string, harness: string, nativeId: string, describesStore?: (key: string) => boolean): Promise<{ units: number; versions: number }> {
    this.writable()
    const session = `${harness}\n${nativeId}`
    const before = this.capturing.get(session)
    const run = (before ? before.catch(() => undefined) : Promise.resolve()).then(() => this.serially(() => this.setAsideNow(remote, harness, nativeId, describesStore)))
    this.capturing.set(session, run)
    const settled = () => {
      if (this.capturing.get(session) === run) this.capturing.delete(session)
    }
    run.then(settled, settled)
    return run
  }

  private async setAsideNow(remote: string, harness: string, nativeId: string, describesStore: ((key: string) => boolean) | undefined): Promise<{ units: number; versions: number }> {
    const session = this.sessionId(harness, nativeId, false)
    if (session === null) return { units: 0, versions: 0 }
    const ahead = AheadUnitSchema.array().parse(this.prepared(`SELECT u.id, u.key, u.head, coalesce(r.head, -1) AS held, coalesce(r.shift, 0) AS shift FROM session_units su JOIN units u ON u.id = su.unit
      LEFT JOIN remote_session_units r ON r.remote = ? AND r.session = su.session AND r.unit = u.id
      WHERE su.session = ? AND u.role IN ('file', 'row') AND u.head > coalesce(r.head, -1)`).all(remote, session)).filter((unit) => !describesStore?.(unit.key))
    // Read first, written in one transaction: a file's own content past what the remote holds, laid whole where its
    // head is an append, then the content the remote holds, or none.
    const adding: Array<{ unit: z.infer<typeof AheadUnitSchema>; versions: z.infer<typeof ExportVersionSchema>[] }> = []
    for (const unit of ahead) {
      const versions = ExportVersionSchema.array().parse(this.prepared("SELECT seq, kind, at, size, digest, tail, chunks, detail, writer, writer_source FROM versions WHERE unit = ? ORDER BY seq").all(unit.id))
      const held = versions.filter((version) => version.seq <= unit.held)
      const back = held.length ? await this.wholeOf(held) : { ...EMPTY_VERSION, at: Date.now() }
      adding.push({ unit, versions: versions.at(-1)?.kind === "append" ? [await this.wholeOf(versions), back] : [back] })
    }
    if (!adding.length) return { units: 0, versions: 0 }
    return this.written(() => {
      let added = 0
      for (const { unit, versions } of adding) {
        const row = { id: unit.id, head: unit.head }
        for (const version of versions) {
          const detail = version.detail ? VersionDetailSchema.parse(JSON.parse(version.detail)) : null
          const writer = version.writer && version.writer_source ? { versions: version.writer.split(" "), source: version.writer_source } : null
          this.addVersion(row, version.kind, version.at, version.size, version.digest && Buffer.from(version.digest), version.tail && Buffer.from(version.tail), Buffer.from(version.chunks), detail, writer)
          added += 1
        }
        // The remote's next version follows the one just added: what it held, in its own numbers, stands at this store's head.
        this.prepared(`INSERT INTO remote_session_units (remote, session, unit, head, shift) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (remote, session, unit) DO UPDATE SET head = excluded.head, shift = excluded.shift`).run(remote, session, unit.id, row.head, unit.held + unit.shift - row.head)
      }
      return { units: adding.length, versions: added }
    })
  }

  /** `remote` took `rebasing`'s version at `remoteSeq`: it holds the unit through this store's `local`, and numbers what's past it from there. */
  rebased(remote: string, harness: string, nativeId: string, key: string, local: number, remoteSeq: number): Promise<void> {
    this.writable()
    return this.serially(async () => {
      const session = this.sessionId(harness, nativeId, false)
      if (session === null) return
      await this.written(() => this.prepared(`INSERT INTO remote_session_units (remote, session, unit, head, shift) SELECT ?, ?, id, ?, ? FROM units WHERE harness = ? AND key = ?
        ON CONFLICT (remote, session, unit) DO UPDATE SET head = excluded.head, shift = excluded.shift`).run(remote, session, local, remoteSeq - local, harness, key))
    })
  }

  /**
   * A unit's version as a remote numbers it (`seq`), and what it holds, for saying where two lines of it part and for
   * what a push's part leaves out (`RecordSync.#heldBefore`); null when this store doesn't hold it. The unit is found by
   * its key, then checked to be the session's: found from the session's side, each call read every unit of it, 8.9 ms
   * in a Cursor chat of 645,856 units, once for each unit of a push's part, and such pushes held the sync daemon's
   * loop up to 101 s.
   */
  versionFor(remote: string, harness: string, nativeId: string, key: string, seq: number): { seq: number; kind: string; size: number; chunks: string } | null {
    const row = VersionSideSchema.parse(this.committedRead(`
      SELECT v.seq, v.kind, v.size, v.chunks FROM sessions s JOIN units u ON u.harness = s.harness AND u.key = ?
      JOIN session_units su ON su.session = s.id AND su.unit = u.id
      LEFT JOIN remote_session_units r ON r.remote = ? AND r.session = s.id AND r.unit = u.id
      JOIN versions v ON v.unit = u.id AND v.seq = ? - coalesce(r.shift, 0)
      WHERE s.harness = ? AND s.native_id = ?`).get(key, remote, seq, harness, nativeId))
    return row ? { seq: row.seq, kind: row.kind, size: row.size, chunks: Buffer.from(row.chunks).toString("hex") } : null
  }

  private async chunkBytes(hash: string): Promise<Buffer> {
    const place = ChunkPlaceSchema.optional().parse(this.committedRead("SELECT pack, offset, stored, size, codec FROM chunks WHERE hash = ?").get(Buffer.from(hash, "hex")))
    if (!place) throw new Error(`The chunk ${hash} this store's versions name isn't in it`)
    return this.packs.read(place)
  }

  /** Of `hashes`, the chunks this store lacks. */
  missingChunks(hashes: readonly string[]): string[] {
    const held = this.prepared("SELECT 1 FROM chunks WHERE hash = ?")
    return hashes.filter((hash) => !held.get(Buffer.from(hash, "hex")))
  }

  /** A chunk as this store keeps it, for another store's import; null when it lacks the chunk. */
  /** The bytes a chunk takes as this store keeps it (what `readChunk` reads), without reading it; null when it lacks it. */
  storedBytes(hash: string): number | null {
    const row = this.committedRead("SELECT stored FROM chunks WHERE hash = ?").get(Buffer.from(hash, "hex"))
    return row ? StoredRowSchema.parse(row).stored : null
  }

  async readChunk(hash: string): Promise<StoredChunk | null> {
    const key = Buffer.from(hash, "hex")
    const placeOf = () => {
      const place = this.committedRead("SELECT pack, offset, stored, size, codec FROM chunks WHERE hash = ?").get(key)
      return place ? ChunkPlaceSchema.parse(place) : null
    }
    const place = placeOf()
    if (!place) return null
    try {
      return await this.packs.readStored(place)
    } catch (error) {
      // A repack may have moved it between the lookup and the read: its new place is in the index.
      const moved = placeOf()
      if (!moved || (moved.pack === place.pack && moved.offset === place.offset)) throw error
      return this.packs.readStored(moved)
    }
  }

  /**
   * Takes a session's records from another store: `bundle` (that store's `exportSession` past this one's
   * `holdings`), and from `fetch` the chunks this store lacks, each checked against its hash before it's kept. Versions
   * go on after the ones held by `planRecordImport`'s rule: one this store already holds must be the same, and a gap
   * is refused, so a session that went on in two places is never stitched together (a restore then forks it). Runs in
   * the session's capture turn, so it never interleaves with a capture of it; `restore` then writes it where its
   * harness reads it. `from`: the remote it came from, and its number for the bundle's last version, kept with the
   * versions in one commit, so the next pull asks only past it and the next push sends none of it back.
   */
  importSession(bundle: RecordBundle, fetch: (hashes: string[]) => AsyncIterable<{ hash: string; chunk: StoredChunk }>, from?: { remote: string; through: number }, describesStore?: (unit: RecordUnit) => boolean): Promise<ImportReport> {
    this.writable()
    const session = `${bundle.harness}\n${bundle.nativeId}`
    const before = this.capturing.get(session)
    const asked = Date.now()
    const run = (before ? before.catch(() => undefined) : Promise.resolve()).then(() => this.serially(async () => {
      const queuedMs = Date.now() - asked
      return { ...await this.importNow(bundle, fetch, from, describesStore), queuedMs }
    }))
    this.capturing.set(session, run)
    const settled = () => {
      if (this.capturing.get(session) === run) this.capturing.delete(session)
    }
    run.then(settled, settled)
    return run
  }

  /**
   * What this store holds of one unit, as `planRecordImport` asks it. For a unit the remote numbers apart (`shifted`:
   * `rebased`, `setAside`), in the remote's numbers: what the remote is known to hold of it is this store's own line,
   * sent or taken, and stands as held (`arriving`, as it arrives); past that, this store's versions shifted.
   */
  private heldUnit(harness: string, key: string, shifted?: z.infer<typeof ShiftedUnitSchema>, arriving?: RecordUnit): HeldUnit | undefined {
    const unit = this.unitByKey(harness, key)
    if (!unit) return undefined
    const version = this.prepared("SELECT kind, chunks FROM versions WHERE unit = ? AND seq = ?")
    const local = (seq: number) => {
      const held = HeldVersionSchema.parse(version.get(unit.id, seq))
      return held && { kind: held.kind, chunks: Buffer.from(held.chunks).toString("hex") }
    }
    if (!shifted) return { head: unit.head, version: local }
    const known = shifted.head + shifted.shift
    return {
      head: unit.head + shifted.shift,
      // A unit's versions arrive in order, one after another (`RecordUnit.versions`).
      version: (seq) => (seq <= known ? arriving?.versions[seq - (arriving.versions[0]?.seq ?? 0)] : local(seq - shifted.shift)),
    }
  }

  /** The units of a session `remote` numbers apart from this store, by key. */
  private shiftedUnits(remote: string, harness: string, nativeId: string): Map<string, z.infer<typeof ShiftedUnitSchema>> {
    const session = this.sessionId(harness, nativeId, false)
    if (session === null) return new Map()
    const rows = ShiftedUnitSchema.array().parse(this.prepared("SELECT u.key, r.head, r.shift FROM remote_session_units r JOIN units u ON u.id = r.unit WHERE r.remote = ? AND r.session = ? AND r.shift != 0").all(remote, session))
    return new Map(rows.map((row) => [row.key, row]))
  }

  private async importNow(bundle: RecordBundle, fetch: (hashes: string[]) => AsyncIterable<{ hash: string; chunk: StoredChunk }>, from: { remote: string; through: number } | undefined, describesStore: ((unit: RecordUnit) => boolean) | undefined): Promise<ImportReport> {
    const started = Date.now()
    const report: CaptureReport = { versions: [], taken: 0, unchanged: 0, newChunks: 0, newBytes: 0, storedBytes: 0, ms: 0, waitedMs: 0, reads: 0, longestReadMs: 0, rowsRead: 0, rowsMatched: 0, writers: { record: [], observed: [] } }
    const imported: ImportReport = { versions: 0, held: 0, chunks: 0, bytes: 0, storedBytes: 0, ms: 0 }
    const shifted = from ? this.shiftedUnits(from.remote, bundle.harness, bundle.nativeId) : new Map<string, z.infer<typeof ShiftedUnitSchema>>()
    const arriving = shifted.size ? new Map(bundle.units.map((unit) => [unit.key, unit])) : undefined
    const held = (key: string) => this.heldUnit(bundle.harness, key, shifted.get(key), arriving?.get(key))
    // Refused before anything is written or fetched.
    const planned = planRecordImport(bundle, held, describesStore)
    await this.begin()
    this.generations.set(report, this.dropGeneration())
    const intent: CaptureIntent = { session: `${bundle.harness} ${bundle.nativeId}`, id: null }
    this.intents.set(report, intent)
    try {
      // The chunks first, each under the import's intent: a long fetch commits in slices, and what a failure leaves is the repack's to drop.
      const needed = new Set(this.missingChunks(versionChunks(planned.taking.map(({ version }) => version))))
      if (needed.size)
        for await (const { hash, chunk } of fetch([...needed])) {
          if (!needed.delete(hash)) continue
          const key = Buffer.from(hash, "hex")
          checkStoredChunk(key, chunk)
          // Another import or capture may have stored it since this one asked what it lacked (the store's turn passes
          // between them at each slice): named again, as a capture names one it finds held, never stored twice.
          if (await this.namedAgain(key, report)) continue
          const stored = await this.intentOf(report)
          const place = await this.packs.writeStored(key, chunk)
          this.prepared("INSERT INTO chunks (hash, pack, offset, stored, size, codec, intent) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .run(key, place.pack, place.offset, place.stored, place.size, place.codec, stored)
          imported.chunks += 1
          imported.bytes += place.size
          imported.storedBytes += place.stored
          await this.slice(report)
        }
      if (needed.size) throw new Error(`${needed.size} chunks of ${bundle.harness} session ${bundle.nativeId} didn't come`)
      // Then the versions, in the last commit, by the rule again: a slice may have let another session sharing a unit go first.
      const { taking, held: already, kept } = planRecordImport(bundle, held, describesStore)
      if (this.missingChunks(versionChunks(taking.map(({ version }) => version))).length)
        throw new Error(`The records of ${bundle.harness} session ${bundle.nativeId} changed while they were imported; import them again`)
      imported.held = already
      // SAFETY: created just above when it didn't exist.
      const session = this.sessionId(bundle.harness, bundle.nativeId, true)!
      // Later pages and captures can introduce roots and database path columns
      // after the first layout. Keep local placements authoritative.
      const saved = SessionRowSchema.parse(this.prepared("SELECT id, layout FROM sessions WHERE id = ?").get(session))
      const layout = saved.layout ? SessionLayoutSchema.parse(JSON.parse(saved.layout)) : bundle.layout
      if (saved.layout) extendLayout(layout, bundle.layout)
      const merged = JSON.stringify(layout)
      if (merged !== saved.layout) this.prepared("UPDATE sessions SET layout = ? WHERE id = ?").run(merged, session)
      // Each version names the builds that wrote it: what the session's writers become with them, whatever the bundle's
      // own mark says, since a mark is only taken where this store has none.
      const wrote = { record: new Array<string>(), observed: new Array<string>() }
      for (const { unit: arriving, version } of taking) {
        if (version.writer && version.writerSource) wrote[version.writerSource].push(...version.writer.split(" ").filter(Boolean))
        const unit = this.unit(bundle.harness, arriving.key, arriving.role, session)
        // Where its root names it: this store's own sight of the file, which its captures stamp, stays where it has one.
        if (arriving.path !== null) this.prepared("UPDATE units SET seen_path = coalesce(seen_path, ?), places = coalesce(places, ?) WHERE id = ?").run(arriving.path, arriving.places, unit.id)
        const detail = version.detail ? VersionDetailSchema.parse(JSON.parse(version.detail)) : null
        const writer = version.writer && version.writerSource ? { versions: version.writer.split(" "), source: version.writerSource } : null
        this.addVersion(unit, version.kind, version.at, version.size, version.digest ? Buffer.from(version.digest, "hex") : null, version.tail ? Buffer.from(version.tail, "hex") : null, Buffer.from(version.chunks, "hex"), detail, writer)
        imported.versions += 1
      }
      // A unit held already but not yet in this session's list (a bundle can name one another session brought).
      for (const unit of bundle.units) this.unit(bundle.harness, unit.key, unit.role, session)
      for (const [name, fingerprint] of Object.entries(bundle.marks))
        if (name !== HELD_STAMP && this.mark(session, name) === undefined) this.setMark(session, name, fingerprint)
      // A session pulled once and pulled again, or a bundle whose mark predates its newest versions: without its versions'
      // writers, a restore here weighed the build that wrote the session's start, not its newest, and wrote records the
      // build here may not read into its store (a machine resumed an OpenCode session its newer build had written, 2026-12-06).
      if (wrote.record.length || wrote.observed.length) {
        const known = this.mark(session, WRITERS)
        this.setMark(session, WRITERS, JSON.stringify(mergeWriters(known ? SessionWritersSchema.parse(JSON.parse(known)) : null, wrote)))
      }
      if (from) {
        // A schema unit kept as this store's own numbers its versions apart from the remote's: nothing of it is noted.
        for (const unit of bundle.units) {
          if (kept.includes(unit.key)) continue
          const last = unit.versions.at(-1)?.seq ?? -1
          const apart = shifted.get(unit.key)
          if (!apart) this.noteRemoteHead(from.remote, session, bundle.harness, unit.key, last)
          else if (last > apart.head + apart.shift) this.noteRemoteHead(from.remote, session, bundle.harness, unit.key, last - apart.shift, apart.shift)
        }
        this.prepared("INSERT INTO remote_sessions (remote, session, pulled) VALUES (?, ?, ?) ON CONFLICT (remote, session) DO UPDATE SET pulled = max(pulled, excluded.pulled)").run(from.remote, session, from.through)
      }
      if (intent.id !== null) this.prepared("DELETE FROM intents WHERE id = ?").run(intent.id)
      await this.commit()
      imported.ms = Date.now() - started
      return imported
    } catch (error) {
      if (!this.closed) this.rollback()
      await this.endIntent(intent.id)
      throw error
    }
  }
}

/** Bound each query by primary key and seek past holes left by older cleanups. */
export function* capturePages(db: DatabaseSync, through: number): Generator<[number, number]> {
  const previous = db.prepare("SELECT max(id) AS last FROM captures WHERE id < ?")
  while (through > 0) {
    const first = Math.max(1, through - CAPTURE_PAGE + 1)
    yield [first, through]
    through = LastCaptureSchema.parse(previous.get(first)).last ?? 0
  }
}

/** A later page may add a root or path declaration. It cannot move one
 * already in use. A recapture only carries forward roots still in use. */
export function extendLayout(layout: SessionLayout, other: SessionLayout, used?: ReadonlySet<string>): void {
  for (const [name, path] of Object.entries(other.roots)) {
    if (name in layout.roots || (used && !used.has(name))) continue
    layout.roots[name] = rebaseRoot(other.home, path, layout.home)
  }
  for (const [database, tables] of Object.entries(other.paths)) {
    const { root } = splitQualified(database)
    if (used && !used.has(root)) continue
    const paths = layout.paths[database] ??= {}
    for (const [table, columns] of Object.entries(tables)) if (!(table in paths)) paths[table] = columns
  }
}

/** The first place in `units` (ascending) holding `unit` or one after it: `units.length` when there's none. */
function unitsFrom(units: readonly number[], unit: number): number {
  let low = 0
  let high = units.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if ((units[middle] ?? Number.POSITIVE_INFINITY) < unit) low = middle + 1
    else high = middle
  }
  return low
}
