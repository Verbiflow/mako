import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises"
import { setImmediate as nextTurn } from "node:timers/promises"
import { dirname, isAbsolute, relative } from "node:path"
import { DatabaseSync as DatabaseSyncConstructor, type DatabaseSync, type StatementSync } from "node:sqlite"
import { stageFile } from "@mako/lazy/atomic-file"
import { z } from "zod"
import { plainRecordPath, recordChunks, statRecord } from "./record-files.js"
import type { ForkFile, ForkIds, ForkRow, RecordFork, RecordRoot, RecordRow, RecordValue, SessionRecords } from "./harness-records.js"
import { forkIds, forkLines } from "./record-fork.js"
import { qualify, RootPlaces, splitQualified } from "./record-roots.js"
import { decodeRow, encodeRow, forkIdentity, type ForkIdentity, rowIdentity, keyColumns, lookupStatement, type RowKey, quoted, rowKeyOf, rowUnitKey, SqlValueSchema, tagged } from "./record-rows.js"
import { openReadOnly, NativeStores } from "./read-only-sqlite.js"
import { noteCarriedFolders } from "./record-carried.js"
import { givenVersion, outdatedOf, restoreGate, type InstalledReading, type OutdatedRuntime, type SessionWriters } from "./record-writers.js"
import type { HeldRedaction } from "./held-redaction.js"
import { beginWriting } from "./providers/sqlite-busy.js"
import { inSlices, SLICE_MS as TURN_MS, type Steps } from "./slices.js"
import { mapLimit } from "@mako/protocol/map-limit"
import { applySchema, SchemaSnapshotSchema, withoutAbsent } from "./record-schema.js"
import { appendsOnly, Blob, carriedFile, collect, fileUnitKey, IdSchema, KeySchema, linesOf, makoFile, placements, PlacesSchema, type SessionLayout, SessionLayoutSchema, SessionRowSchema, sha256, TableNameSchema, UnitHeadSchema, type UnitRow, UnitRowSchema, VersionKindSchema, type Head } from "./record-units.js"

/**
 * Restore: a session written back from the record store (`RecordStore.restore`), as its newest versions have it, or
 * as Mako had captured it by a time (`RecordStore.restoreAsOf`). Each restore is one `StoreRestore`, made under the
 * store's turn, reading the store through `RestoreSource`.
 */

/** The most of a deferred file's first line a restore writes (`RestoreInput.files`). */
const HEAD_BYTES = 1024 * 1024

/** How many files a restore writes at once. */
const FILES_AT_ONCE = 8

/** Rows a restore's plan reads at once for the columns they hold: each read is a small one of a pack, mostly waiting. */
const ROWS_READ_AT_ONCE = 16

/** The most of those rows' bytes a plan keeps for its write, which reads the rest again. */
const ROW_BYTES_KEPT = 64 * 1024 * 1024

/** Bound the synchronous SQLite commit on a private, unpublished restore. */
const STAGED_BYTES = 4 * 1024 * 1024

/** How long a restore waits for a running harness to release its database's write lock. */
const WRITE_BUSY_TIMEOUT_MS = 30_000

export interface RestoreInput {
  harness: string
  nativeId: string
  /** The destination's home. */
  home: string
  /** The destination's private records folder for Mako files whose original location is unknown. */
  recordsPath?: string
  /** Where the destination keeps each root, by name. Explicit placements take precedence over the provider's. */
  roots?: RecordRoot[]
  /** The destination's own records for the session, when it has them: a file or row Mako never saw there means the session went on without it. Its roots supply the default placements. */
  destination?: SessionRecords
  /** True while something on the machine holds the session open; a restore then writes nothing. */
  held?: () => boolean | Promise<boolean>
  /**
   * The harness's fork rule (`SessionProvider.fork`). Given one, a
   * destination whose copy went on without Mako keeps it untouched and gets
   * the arriving version as a new session of the harness's own, a fork
   * (`RestoreReport.fork`); units no single session owns are written only
   * where the destination lacks them. Without one, such a restore writes
   * nothing.
   */
  fork?: RecordFork
  dryRun?: boolean
  /**
   * How the destination's databases are opened for writing, when not as the
   * store's own (`RecordStore`'s `stores`): a catalog whose store reads
   * sessions back only into its private homes restores into a harness's own
   * store, for the harness to resume a session it deleted, with the host's.
   */
  stores?: Pick<NativeStores, "openForWriting">
  /**
   * The version of the harness installed where the session goes. Records go
   * only into the same version or a newer one (`restoreGate`): when this is
   * older than the newest version that wrote them, nothing is written and
   * the report says so (`RestoreReport.outdated`). Unset, or a version
   * that's unknown, blocks nothing; Mako's own private homes, which no
   * harness resumes from, give none. A reading with when its binary was put
   * there lets a session nothing names the writer of go into an install
   * provably at least as new (`restoreGate`).
   */
  installed?: string | InstalledReading | null
  /**
   * Which of the session's files to write, by where each goes; the rest
   * are left as the destination has them and listed in
   * `RestoreReport.deferred`. Unset writes every one. A private home a
   * session is read back into writes its children's transcripts only once
   * one is opened (`RecordReads`).
   */
  files?: (target: string) => boolean
}

type RestoreActionKind = "skip" | "write" | "append" | "write-plain" | "delete"

/** What a restore does to a file, or to a session's lines in a shared file. */
export interface RestoreAction {
  unit: string
  action: RestoreActionKind
  /** As the store names it (`codex:sessions/…`). */
  path: string
  bytes: number
}

/** What a restore does to one table's rows of the session, counted: a session can own millions. */
export interface RestoreRows {
  /** The database, as the store names it (`cursor-sdk:index.db`). */
  path: string
  table: string
  insert: number
  replace: number
  delete: number
  /** Rows the destination already holds as Mako's newest version has them. */
  skip: number
  /** The bytes of the rows written. */
  bytes: number
}

export interface RestoreReport {
  actions: RestoreAction[]
  rows: RestoreRows[]
  /**
   * Units the destination holds a version of that Mako never captured, or
   * that have nowhere to go. None of them is written. Without a fork, nothing
   * at all is written when there are any; with one, the session's own units
   * go to the fork (`fork`).
   */
  diverged: { unit: string; reason: string }[]
  /** Units no single session owns (a project or migration row) that the destination holds otherwise, left as it has them. */
  kept: { unit: string; reason: string }[]
  /** The arriving version written as a new session beside the destination's, when its copy went on without Mako and a fork rule was given. */
  fork?: RestoreFork
  /** Values in rows that named a path in one of the session's roots, moved to where the root is in the destination. */
  movedPaths: number
  written: boolean
  /**
   * The destination's harness is older than the newest version that wrote
   * the records (`RestoreInput.installed`), or its store has no column for
   * one the rows hold (`OutdatedRuntime.lacks`): nothing was written.
   */
  outdated?: OutdatedRuntime
  /** Where the files `RestoreInput.files` left out would have gone. */
  deferred?: string[]
}

/** What a restore wrote as a fork: enough for the caller to log it (`fork` in Mako's log) and bind it. */
interface RestoreFork {
  /** The fork's native id: the same for the same arriving version and destination, so a second restore finds it. */
  nativeId: string
  /** Each unit the destination went on from, with the bytes from its start it shares with the arriving version, cut back to a line's end in a transcript (0 for a row). */
  from: { unit: string; shared: number }[]
  /** The fork's files and lines, and its rows by table, as `actions` and `rows` report the session's. */
  actions: RestoreAction[]
  rows: RestoreRows[]
  /** The fork's own units the destination already holds otherwise: the fork went on there too, so nothing is written. */
  diverged: { unit: string; reason: string }[]
  written: boolean
}

/** A unit at the version a restore as of a time takes (`restoreAsOf`): `head` is that version, `kind` what it did. */
const PinnedUnitSchema = UnitRowSchema.extend({ kind: VersionKindSchema, size: z.number() })
const CapturedAtSchema = z.lazy(() => z.object({ captured_at: z.number() }))
const PriorContentSchema = z.lazy(() => z.object({ seq: z.number(), size: z.number() }).optional())
const LinesKeySchema = z.lazy(() => z.record(z.string(), z.string()))
const SeqSchema = z.lazy(() => z.object({ seq: z.number() }))
const BigIntSchema = z.bigint()
const ForkSeedSchema = z.lazy(() => z.object({ key: z.string(), kind: VersionKindSchema, size: z.number(), digest: Blob.nullable() }))

/** What a restore reads of the store it restores from. */
export interface RestoreSource {
  prepared(sql: string): StatementSync
  versionBytes(unit: number, seq: number): Promise<Buffer>
  unitContent(unit: number, upTo: number): AsyncGenerator<Buffer>
  lastContentSeq(unit: number): number
  contentSize(unit: number): number
  head(unit: { id: number; head: number }): Head | null
  unitByKey(harness: string, key: string): UnitRow | undefined
  mark(session: number, name: string): string | undefined
  writers(harness: string, nativeId: string): SessionWriters | null
}

/** One restore from a store: how it opens the destination's databases, and what it hides of them as it compares. */
export class StoreRestore {
  constructor(
    private readonly store: RestoreSource,
    /** How the restore opens its destination's databases (`RestoreInput.stores`). */
    private readonly writer: Pick<NativeStores, "openForWriting">,
    /** What the restore hides of the destination's files and rows as it compares them with what the store holds. */
    private readonly restoring: HeldRedaction | null,
  ) {}

  async restoreAsOfNow(input: { harness: string; nativeId: string; home: string; asOf: number; roots?: RecordRoot[] }): Promise<RestoreReport> {
    const found = SessionRowSchema.optional().parse(this.store.prepared("SELECT id, layout FROM sessions WHERE harness = ? AND native_id = ?").get(input.harness, input.nativeId))
    if (!found?.layout) throw new Error(`Mako holds no records of ${input.harness} session ${input.nativeId}`)
    const layout = SessionLayoutSchema.parse(JSON.parse(found.layout))
    const places = new RootPlaces({ home: layout.home, roots: new Map(Object.entries(layout.roots)) }, { home: input.home, roots: input.roots })
    const report: RestoreReport = { actions: [], rows: [], diverged: places.missing.map(({ root, reason }) => ({ unit: `${root}:`, reason })), kept: [], movedPaths: 0, written: false }
    if (report.diverged.length) return report
    const pinned = PinnedUnitSchema.array().parse(this.store.prepared(`
      SELECT u.id, u.key, u.role, u.seen_path, u.seen_identity, u.seen_mtime, u.seen_bytes, u.places, p.seq AS head, v.kind, v.size
      FROM (SELECT su.unit AS unit, max(v.seq) AS seq FROM session_units su JOIN versions v ON v.unit = su.unit WHERE su.session = ? AND v.captured_at <= ? GROUP BY su.unit) p
      JOIN units u ON u.id = p.unit JOIN versions v ON v.unit = p.unit AND v.seq = p.seq ORDER BY u.key`).all(found.id, input.asOf))
    // Check every destination before writing the first file in this home.
    for (const unit of pinned) {
      if (unit.role !== "file") {
        prepareNative(places, unit.key)
        continue
      }
      await prepareFile(places, unit)
      if (unit.kind === "delete" && carriedFile(unit.key)) {
        const content = PriorContentSchema.parse(this.store.prepared(
          "SELECT seq, size FROM versions WHERE unit = ? AND seq < ? AND kind != 'delete' ORDER BY seq DESC LIMIT 1",
        ).get(unit.id, unit.head))
        if (!content) throw new Error(`No saved content remains for ${unit.key}`)
        unit.head = content.seq
        unit.size = content.size
      }
    }
    const databases = new Map<string, DatabasePlan & { bytes: number }>()
    for (const unit of pinned) {
      if (unit.kind === "delete" && !carriedFile(unit.key)) continue
      if (unit.role === "file") {
        if (!unit.seen_path) continue
        const target = places.place(plainRecordPath(unit.seen_path))
        await this.applyFile(unit, { action: "write", target, from: 0, seq: unit.head })
        report.actions.push({ unit: unit.key, action: "write", path: plainRecordPath(unit.seen_path), bytes: unit.size })
      } else if (unit.role === "lines") {
        const [name = ""] = unit.key.split("\t")
        const bytes = await this.store.versionBytes(unit.id, unit.head)
        await this.applyLines({ target: places.place(name), bytes })
        report.actions.push({ unit: unit.key, action: "append", path: name, bytes: bytes.length })
      } else {
        const [name = ""] = unit.key.split("\t")
        if (!this.store.mark(found.id, name)) {
          report.diverged.push({ unit: name, reason: "Mako's first capture of this database never finished, so it holds only part of the session's rows" })
          continue
        }
        const plan = databases.get(name) ?? { schema: null, rows: [], moves: layout.paths[name] ?? {}, resolved: new Set<string>(), lacks: [], bytes: 0 }
        databases.set(name, plan)
        if (unit.role === "schema") plan.schema = { id: unit.id, head: unit.head }
        else {
          plan.rows.push({ id: unit.id, head: unit.head, delete: false })
          plan.bytes += unit.size
        }
      }
    }
    if (report.diverged.length) return report
    for (const [name, plan] of databases) {
      await this.applyDatabase(places, name, plan)
      report.rows.push({ path: name, table: "*", insert: plan.rows.length, replace: 0, delete: 0, skip: 0, bytes: plan.bytes })
    }
    report.written = report.actions.length > 0 || report.rows.some((rows) => rows.insert > 0)
    return report
  }

  // Restore

  async restoreNow(input: RestoreInput): Promise<RestoreReport> {
    const { harness, nativeId } = input
    const found = SessionRowSchema.optional().parse(this.store.prepared("SELECT id, layout FROM sessions WHERE harness = ? AND native_id = ?").get(harness, nativeId))
    if (!found?.layout) throw new Error(`Mako holds no records of ${harness} session ${nativeId}`)
    const session = found.id
    const layout = SessionLayoutSchema.parse(JSON.parse(found.layout))
    const roots = input.roots ?? []
    const provider = input.destination?.roots.filter(({ name }) => !roots.some(root => root.name === name)) ?? []
    const places = new RootPlaces({ home: layout.home, roots: new Map(Object.entries(layout.roots)) }, {
      home: input.home, recordsPath: input.recordsPath, roots: [...roots, ...provider],
    })
    const report: RestoreReport = { actions: [], rows: [], diverged: places.missing.map(({ root, reason }) => ({ unit: `${root}:`, reason })), kept: [], movedPaths: 0, written: false }
    // Records go only into the version of their harness that wrote them, or a newer one: asked first, so the answer never depends on where they'd go.
    const outdated = input.installed === undefined ? null : outdatedOf(restoreGate(this.store.writers(harness, nativeId), input.installed))
    if (outdated) {
      report.outdated = outdated
      return report
    }
    if (report.diverged.length) return report

    let plan = await this.planRestore(input, session, layout, places, report, null)
    let forkPlan: ForkPlan | null = null
    // Only a destination that went on pays for the fork's ids: every unit's newest version, read once.
    const owners = input.fork && report.diverged.length && !plan.incomplete ? this.forkOwners(input.fork, harness, nativeId, session, places) : null
    if (owners) {
      const own = await this.ownDiverged(owners, harness, places, report, plan.destinationRows)
      if (own.unknown.length) report.diverged.push(...own.unknown)
      else if (!own.units.length) {
        // Only units no single session owns went on here: they stay as the destination has them, and the session restores in place.
        report.kept.push(...report.diverged.splice(0))
      } else {
        const fresh: RestoreReport = { ...report, actions: [], rows: [], diverged: [], kept: [], movedPaths: 0 }
        plan = await this.planRestore(input, session, layout, places, fresh, owners)
        // What diverges now is shared, and stays as the destination has it; a unit the rule doesn't know keeps the session from forking.
        fresh.kept.push(...fresh.diverged.filter((entry) => entry.reason !== UNKNOWN_TO_FORK))
        fresh.diverged = fresh.diverged.filter((entry) => entry.reason === UNKNOWN_TO_FORK)
        Object.assign(report, fresh)
        if (!report.diverged.length) forkPlan = await this.planFork(owners, places, plan.own, own.units, report)
      }
    }
    // A row the store here has no column for is one an older build of the harness can't hold, whatever the versions
    // said: refused as the gate refuses, before anything is written, a dry run included.
    const lacks = [...new Set([...plan.rowPlans.values()].flatMap((rows) => rows.lacks))]
    if (lacks.length) {
      report.outdated = { installed: givenVersion(input.installed), lacks }
      return report
    }
    const indexRecords = places.privateCarried.size && !input.files && !report.kept.length && !report.fork ? input.recordsPath : undefined
    if (indexRecords) await places.prepareCarriedIndex(harness, nativeId)
    if (report.diverged.length || report.fork?.diverged.length || input.dryRun) return report
    if (await input.held?.()) {
      report.diverged.push({ unit: nativeId, reason: "Something on this machine holds the session open" })
      return report
    }
    // Several files at a time: each waits on its own sync, which is most of restoring a session of many small files (its subagents' transcripts).
    // A file left out is there by its first line, which is what a reader listing it reads (a rollout's meta); the rest follows when it's restored.
    const files = [
      ...plan.files.flatMap((unit) => {
        const filePlan = plan.filePlans.get(unit.id)
        return filePlan ? [() => this.applyFile(unit, filePlan)] : []
      }),
      ...plan.deferred.flatMap(({ unit, target }) => (existsSync(target) ? [] : [() => this.writeHead(unit, target)])),
    ]
    // A file that fails still lets every write already under way land before the restore says so.
    await mapLimit(files, FILES_AT_ONCE, (write) => write())
    for (const linePlan of plan.linePlans) await this.applyLines(linePlan)
    for (const [name, rowPlan] of plan.rowPlans) await this.applyDatabase(places, name, rowPlan)
    if (forkPlan && report.fork) await this.applyFork(owners!, places, forkPlan, report.fork)
    // Publish the private folder index only after all of its files landed.
    // Read-back homes, deferred reads and unconfirmed copies never register.
    if (indexRecords) await noteCarriedFolders(indexRecords, harness, nativeId, places.privateCarried)
    report.written = wrote(report) || Boolean(report.fork?.written)
    return report
  }

  /** One paced membership walk. Three SQL sorts filtering all the session's units
   * held the loop even when a large database had just one schema and no files. */
  private *restoreInventory(session: number): Steps<{ files: number[]; lines: number[]; databases: string[] }> {
    const files: number[] = []
    const lines: number[] = []
    const databases = new Set<string>()
    let count = 0
    for (const row of this.store.prepared(`SELECT u.id, u.role, substr(u.key, 1, instr(u.key, char(9)) - 1) AS name
        FROM session_units su CROSS JOIN units u ON u.id = su.unit WHERE su.session = ?`).iterate(session)) {
      if (row.role === "file") files.push(IdSchema.parse(row).id)
      else if (row.role === "lines") lines.push(IdSchema.parse(row).id)
      else databases.add(TableNameSchema.parse(row).name)
      if (++count % 256 === 0) yield
    }
    return { files, lines, databases: [...databases].sort() }
  }

  /**
   * What a restore writes to the session's own place: its files, lines and
   * rows as the destination lacks them. With the fork rule (`own`), units it
   * calls the session's own are left out and listed for the fork instead,
   * and the destination isn't checked for units Mako never saw: those are
   * the destination's own turns, which the fork leaves.
   */
  private async planRestore(input: RestoreInput, session: number, layout: SessionLayout, places: RootPlaces, report: RestoreReport, own: ForkOwners | null): Promise<RestorePlan> {
    const plan: RestorePlan = { files: [], filePlans: new Map(), linePlans: [], rowPlans: new Map(), incomplete: false, own: { files: [], lines: [], rows: [] }, destinationRows: new Map(), deferred: [] }
    const inventory = await inSlices(this.restoreInventory(session))
    plan.files = UnitRowSchema.array().parse(this.store.prepared("SELECT u.* FROM units u JOIN session_units su ON su.unit = u.id WHERE su.session = ? AND u.id IN (SELECT value FROM json_each(?)) ORDER BY u.key").all(session, JSON.stringify(inventory.files)))
    for (const unit of plan.files) {
      await prepareFile(places, unit)
      if (!unit.seen_path) continue
      if (this.store.lastContentSeq(unit.id) < 0) {
        if (carriedFile(unit.key)) throw new Error(`No saved content remains for ${unit.key}`)
        continue
      }
      const rule = own?.file(unit.seen_path)
      if (rule === null) {
        report.diverged.push({ unit: unit.key, reason: UNKNOWN_TO_FORK })
        continue
      }
      if (rule && rule !== "shared") {
        plan.own.files.push({ unit, rule })
        continue
      }
      // A file its harness deleted is planned as one, deferred or not.
      const target = input.files && (carriedFile(unit.key) || this.store.head(unit)?.kind !== "delete") && places.place(plainRecordPath(unit.seen_path))
      if (target && !input.files?.(target)) {
        (report.deferred ??= []).push(target)
        plan.deferred.push({ unit, target })
        continue
      }
      const filePlan = await this.planFile(places, unit, report)
      if (filePlan) plan.filePlans.set(unit.id, filePlan)
    }
    const lines = UnitHeadSchema.array().parse(this.store.prepared(`
      SELECT u.id, u.key, u.role, u.head, v.kind, v.size, v.digest FROM units u JOIN session_units su ON su.unit = u.id JOIN versions v ON v.unit = u.id AND v.seq = u.head
      WHERE su.session = ? AND u.id IN (SELECT value FROM json_each(?)) ORDER BY u.key`).all(session, JSON.stringify(inventory.lines)))
    for (const unit of lines) {
      prepareNative(places, unit.key)
      if (own?.linesOwn(unit.key)) {
        plan.own.lines.push(unit)
        continue
      }
      const linePlan = await this.planLines(places, unit, report)
      if (linePlan) plan.linePlans.push(linePlan)
    }
    for (const name of inventory.databases) {
      prepareNative(places, name)
      if (!this.store.mark(session, name)) {
        plan.incomplete = true
        report.diverged.push({ unit: name, reason: "Mako's first capture of this database never finished, so it holds only part of the session's rows" })
        continue
      }
      const forkRows = own ? this.forkRows(own, places, layout, name) : null
      try {
        plan.rowPlans.set(name, await this.planDatabase(input.harness, session, places, name, layout.paths[name] ?? {}, report, forkRows))
      } finally {
        forkRows?.close()
      }
      if (forkRows && (forkRows.plan.rows.length || forkRows.plan.tallies.length || forkRows.plan.diverged.length)) plan.own.rows.push(forkRows.plan)
    }
    if (input.destination && !own) {
      const known = new Set([...plan.files.map((unit) => unit.key), ...this.sessionKeys(session)])
      for (const rows of plan.rowPlans.values()) for (const key of rows.resolved) known.add(key)
      this.checkDestination(input.destination, known, report, input.fork ? plan.destinationRows : null)
    }
    return plan
  }

  // Forks

  /**
   * How the fork rule sorts this session's units: the fork's id and every
   * id derived for it come from the arriving version (each unit's newest
   * version) and where the restore places the roots, so the same restore
   * again names the same fork.
   */
  private forkOwners(fork: RecordFork, harness: string, nativeId: string, session: number, places: RootPlaces): ForkOwners {
    const hash = createHash("sha256").update(`mako fork 1\n${harness}\n${nativeId}\n`)
    for (const [name, folder] of [...places.folders].sort(([left], [right]) => left.localeCompare(right))) hash.update(`${name}\t${folder}\n`)
    for (const row of this.store.prepared(`
      SELECT u.key, v.kind, v.size, coalesce(v.digest, v.tail) AS digest FROM session_units su JOIN units u ON u.id = su.unit JOIN versions v ON v.unit = u.id AND v.seq = u.head
      WHERE su.session = ? ORDER BY u.key`).iterate(session)) {
      const version = ForkSeedSchema.parse(row)
      hash.update(`${version.key}\t${version.kind}\t${version.size}\t`).update(version.digest ?? new Uint8Array()).update("\n")
    }
    const seed = hash.digest()
    const to = fork.id(seed, nativeId)
    if (to === nativeId) throw new Error(`The fork rule for ${harness} gave the fork the session's own id ${nativeId}`)
    const ids = forkIds(seed, nativeId, to)
    const renamed = new Map<string, string>()
    const database = (name: string) => {
      let named = renamed.get(name)
      if (named === undefined) renamed.set(name, named = fork.database?.(name, ids) ?? name)
      return named
    }
    const rules = new Map<string, ForkRow | "shared" | null>()
    const tableRule = (name: string, table: string) => {
      const key = `${name}\t${table}`
      if (!rules.has(key)) rules.set(key, fork.table(name, table, ids))
      return rules.get(key) ?? null
    }
    const rowOf = (name: string, table: string, row: RecordRow): { row: RecordRow } | "shared" | null => {
      const rule = tableRule(name, table)
      if (rule === null) return null
      const moved = database(name) !== name
      if (rule === "shared") return moved ? { row } : "shared"
      const forked = rule(row)
      return forked === "shared" ? (moved ? { row } : "shared") : { row: forked }
    }
    return {
      fork, ids, database, rowOf,
      // Mako keeps streams and carried transcripts independently of the harness. A fork shares them.
      file: (path) => (makoFile(path) ? "shared" : fork.file(plainRecordPath(path), ids)),
      linesOwn: (key) => {
        const [, , encoded = "{}"] = key.split("\t")
        return Object.values(LinesKeySchema.parse(JSON.parse(encoded))).includes(nativeId)
      },
      rowOwn: async (name, table, unit) => {
        const rule = tableRule(name, table)
        if (rule === null) return "unknown"
        if (database(name) !== name) return { row: null, same: rule === "shared" }
        if (rule === "shared" || unit.kind === "delete") return "shared"
        const forked = rule(decodeRow(await this.store.versionBytes(unit.id, unit.head)))
        return forked === "shared" ? "shared" : { row: forked, same: false }
      },
    }
  }

  /** The diverged units the fork would hold, with what each shares with the arriving version; and units the rule doesn't know, which keep the session from forking. */
  private async ownDiverged(owners: ForkOwners, harness: string, places: RootPlaces, report: RestoreReport, destinationRows: ReadonlyMap<string, RecordRow>): Promise<{ units: { unit: string; shared: number }[]; unknown: { unit: string; reason: string }[] }> {
    const units: { unit: string; shared: number }[] = []
    const unknown: { unit: string; reason: string }[] = []
    const unrecognized = (unit: string) => unknown.push({ unit, reason: UNKNOWN_TO_FORK })
    for (const { unit: key } of report.diverged) {
      const parts = key.split("\t")
      const captured = this.store.unitByKey(harness, key)
      if (parts[1] === "lines") {
        if (owners.linesOwn(key)) units.push({ unit: key, shared: 0 })
      } else if (parts[1] === "row") {
        const table = parts[2] ?? ""
        const head = captured && this.store.head(captured)
        const seq = head?.kind === "delete" ? this.store.lastContentSeq(captured!.id) : captured?.head
        const row = captured && seq !== undefined && seq >= 0 ? decodeRow(await this.store.versionBytes(captured.id, seq)) : destinationRows.get(key)
        const found = row ? owners.rowOf(parts[0] ?? "", table, row) : null
        if (found === null) unrecognized(key)
        else if (found !== "shared") units.push({ unit: key, shared: 0 })
      } else {
        const rule = owners.file(captured?.seen_path ?? key)
        if (rule === null) unrecognized(key)
        else if (rule !== "shared") units.push({ unit: key, shared: captured ? await this.sharedBytes(places, captured) : 0 })
      }
    }
    return { units, unknown }
  }

  /** How many bytes from the start the destination's copy of a file shares with Mako's newest version, cut back to a line's end in a transcript. */
  private async sharedBytes(places: RootPlaces, unit: UnitRow): Promise<number> {
    // SAFETY: only a unit planFile compared, which has a seen path, reaches here.
    const path = unit.seen_path!
    for (const place of placements(path, unit.places)) {
      const at = places.place(place)
      const info = await statRecord(at)
      if (!info) continue
      let shared = 0
      let lineEnd = 0
      const ours = this.store.unitContent(unit.id, this.store.lastContentSeq(unit.id))
      let pending: Buffer = Buffer.alloc(0)
      compare: for await (const { bytes } of recordChunks(at, 0, info.bytes)) {
        let offset = 0
        while (offset < bytes.length) {
          if (!pending.length) {
            const next = await ours.next()
            if (next.done) break compare
            pending = next.value
          }
          const take = Math.min(pending.length, bytes.length - offset)
          let same = 0
          while (same < take && pending[same] === bytes[offset + same]) same++
          const newline = pending.subarray(0, same).lastIndexOf(0x0a)
          if (newline !== -1) lineEnd = shared + newline + 1
          shared += same
          if (same < take) break compare
          pending = pending.subarray(take)
          offset += take
        }
      }
      await ours.return(undefined)
      return appendsOnly(path) ? lineEnd : shared
    }
    return 0
  }

  /**
   * The fork's rows of one database, sorted as `planDatabase` reads the
   * session's: each own row is looked up where the fork keeps it, by the
   * columns that name it there, and is new there, already there as the fork
   * has it, or there otherwise (the fork went on). A database the fork keeps
   * apart (`RecordFork.database`) that doesn't exist yet takes every row
   * without a lookup or a read.
   */
  private forkRows(owners: ForkOwners, places: RootPlaces, layout: SessionLayout, name: string): ForkRowsPlanner {
    const forkName = owners.database(name)
    const target = places.place(forkName)
    const db = existsSync(target) ? openReadOnly(target, { timeout: 5_000 }).database : null
    const moves = places.moving ? layout.paths[name] ?? {} : {}
    const plan: ForkDatabasePlan = { name, forkName, schema: this.schemaUnit(name), rows: [], moves, tallies: [], diverged: [] }
    const tables = new Map<string, { lookup: StatementSync; columns: string[]; alias: string | null } | null>()
    const tallies = new Map<string, RestoreRows>()
    const tableOf = (table: string) => {
      if (!tables.has(table)) {
        const present = db && TableNameSchema.optional().parse(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table))
        if (!present) tables.set(table, null)
        else {
          const { columns, alias } = forkIdentity(db, table)
          tables.set(table, { lookup: lookupStatement(db, table, columns), columns, alias })
        }
      }
      return tables.get(table) ?? null
    }
    const owns = async (unit: z.infer<typeof UnitHeadSchema>, table: string): Promise<"own" | "shared" | "unknown"> => {
      const owner = await owners.rowOwn(name, table, unit)
      if (owner === "unknown" || owner === "shared") return owner
      if (unit.kind === "delete") return "own"
      let rows = tallies.get(table)
      if (!rows) tallies.set(table, rows = { path: forkName, table, insert: 0, replace: 0, delete: 0, skip: 0, bytes: 0 })
      const existing = tableOf(table)
      const key = owner.same && existing && !existing.alias && !moves[table]?.length ? rowKeyOf(unit.key) : null
      if (existing && key && key.columns.join("\n") === existing.columns.join("\n")) {
        // A row the fork holds as it is: found by its own key, and compared by the digest its version keeps, without reading it.
        const found = existing.lookup.get(...key.values)
        if (found) {
          if (unit.digest && sha256(encodeRow({ ...found })).equals(Buffer.from(unit.digest))) rows.skip += 1
          else plan.diverged.push({ unit: `${forkName}\t${table}\t${unit.key.split("\t")[3] ?? ""}`, reason: FORK_WENT_ON })
          return "own"
        }
      } else if (existing) {
        const forked = moveRow(places, owner.row ?? await this.forkRow(owners, name, table, unit.id, unit.head), moves[table] ?? [])
        const found = existing.lookup.get(...existing.columns.map((column) => forked[column] ?? null))
        if (found) {
          const present: RecordRow = { ...found }
          if (existing.alias) {
            delete present[existing.alias]
            delete forked[existing.alias]
          }
          if (sha256(encodeRow(present)).equals(sha256(encodeRow(forked)))) rows.skip += 1
          else plan.diverged.push({ unit: `${forkName}\t${table}\t${JSON.stringify(existing.columns.map((column) => tagged(SqlValueSchema.parse(forked[column] ?? null))))}`, reason: FORK_WENT_ON })
          return "own"
        }
      }
      rows.insert += 1
      rows.bytes += unit.size
      plan.rows.push({ id: unit.id, head: unit.head, table })
      return "own"
    }
    return {
      plan, owns,
      close: () => {
        db?.close()
        plan.tallies = [...tallies.values()]
      },
    }
  }

  /**
   * The fork's rows with those of a table keyed by a rowid alias in the order
   * of the session's own numbers: the destination numbers them anew, in the
   * order they're written, as the harness numbered them. `aliases` is filled
   * with each table's alias as the destination declares it.
   */
  private async inRowidOrder(db: DatabaseSync, rows: ForkDatabasePlan["rows"], aliases: Map<string, string | null>): Promise<ForkDatabasePlan["rows"]> {
    const order = new Map<number, bigint>()
    for (const row of rows) {
      if (!aliases.has(row.table)) aliases.set(row.table, forkIdentity(db, row.table).alias)
      const alias = aliases.get(row.table)
      if (!alias) continue
      // The session's number is the row's own, not its unit's key, which names the row by its identity (`keyColumns`).
      order.set(row.id, BigIntSchema.catch(0n).parse(decodeRow(await this.store.versionBytes(row.id, row.head))[alias]))
    }
    if (!order.size) return rows
    // Table by table, as they came; within a numbered table, by the session's numbers.
    const tables = new Map<string, ForkDatabasePlan["rows"]>()
    for (const row of rows) {
      const list = tables.get(row.table)
      if (list) list.push(row)
      else tables.set(row.table, [row])
    }
    const number = (row: ForkDatabasePlan["rows"][number]) => order.get(row.id) ?? 0n
    return [...tables.values()].flatMap((list) => (aliases.get(list[0]!.table) ? [...list].sort((left, right) => (number(left) < number(right) ? -1 : number(left) > number(right) ? 1 : 0)) : list))
  }

  /** A row of the session as the fork holds it, read from its version. */
  private async forkRow(owners: ForkOwners, name: string, table: string, id: number, head: number): Promise<RecordRow> {
    const row = decodeRow(await this.store.versionBytes(id, head))
    const forked = owners.rowOf(name, table, row)
    return forked !== null && forked !== "shared" && forked.row ? forked.row : row
  }

  /** The schema unit of a database, as the store names it. */
  private schemaUnit(name: string): { id: number; head: number } | null {
    const unit = UnitHeadSchema.optional().parse(this.store.prepared(`
      SELECT u.id, u.key, u.role, u.head, v.kind, v.size, v.digest FROM units u JOIN versions v ON v.unit = u.id AND v.seq = u.head
      WHERE u.key >= ? AND u.key < ? AND u.role = 'schema' LIMIT 1`).get(`${name}\t`, `${name}\n`))
    return unit ? { id: unit.id, head: unit.head } : null
  }

  /** The fork's files and lines: written where the destination has none, skipped where it holds them as the fork has them. */
  private async planFork(owners: ForkOwners, places: RootPlaces, own: OwnUnits, from: { unit: string; shared: number }[], report: RestoreReport): Promise<ForkPlan> {
    const fork: RestoreFork = { nativeId: owners.ids.to, from, actions: [], rows: [], diverged: [], written: false }
    report.fork = fork
    const plan: ForkPlan = { files: [], lines: [], databases: own.rows }
    for (const { unit, rule } of own.files) {
      const record = (action: RestoreActionKind, bytes: number) => fork.actions.push({ unit: unit.key, action, path: rule.path, bytes })
      if (this.store.head(unit)?.kind === "delete") {
        record("skip", 0)
        continue
      }
      const target = places.place(rule.path)
      const existing = (await statRecord(target)) ? target : (await statRecord(`${target}.zst`)) ? `${target}.zst` : null
      if (!existing) {
        record("write", this.store.contentSize(unit.id))
        plan.files.push({ unit, rule, target })
      } else if (await sameBytes(this.forkContent(unit, rule), recordChunks(existing, 0, Number.MAX_SAFE_INTEGER))) record("skip", 0)
      else fork.diverged.push({ unit: rule.path, reason: FORK_WENT_ON })
    }
    for (const unit of own.lines) {
      const [name = "", , encoded = "{}"] = unit.key.split("\t")
      const [field = ""] = Object.keys(LinesKeySchema.parse(JSON.parse(encoded)))
      const rule = owners.file(name)
      if (rule === null || rule === "shared") {
        report.diverged.push({ unit: unit.key, reason: UNKNOWN_TO_FORK })
        continue
      }
      const record = (action: RestoreActionKind, bytes: number) => fork.actions.push({ unit: unit.key, action, path: rule.path, bytes })
      if (unit.kind === "delete") {
        record("skip", 0)
        continue
      }
      const ours = await collect(forkLines([await this.store.versionBytes(unit.id, unit.head)], rule.line ?? ((line) => line)))
      const target = places.place(rule.path)
      const theirs = existsSync(target) ? await linesOf(target, { field, value: owners.ids.to }) : Buffer.alloc(0)
      if (theirs.equals(ours)) record("skip", 0)
      else if (theirs.length) fork.diverged.push({ unit: unit.key, reason: FORK_WENT_ON })
      else {
        record("append", ours.length)
        plan.lines.push({ target, bytes: ours })
      }
    }
    for (const database of own.rows) {
      fork.rows.push(...database.tallies)
      fork.diverged.push(...database.diverged)
    }
    return plan
  }

  /** A file unit's newest bytes as the fork holds them. */
  private async *forkContent(unit: UnitRow, rule: ForkFile): AsyncGenerator<Buffer> {
    const source = this.store.unitContent(unit.id, this.store.lastContentSeq(unit.id))
    if (rule.whole) yield rule.whole(await collect(source))
    else if (rule.line) yield* forkLines(source, rule.line)
    else yield* source
  }

  private async applyFork(owners: ForkOwners, places: RootPlaces, plan: ForkPlan, fork: RestoreFork): Promise<void> {
    for (const { unit, rule, target } of plan.files) {
      await mkdir(dirname(target), { recursive: true })
      const temporary = `${target}.mako-restore-${process.pid}`
      const handle = await open(temporary, "w")
      let size = 0
      try {
        for await (const chunk of this.forkContent(unit, rule)) {
          await handle.write(chunk)
          size += chunk.length
        }
        await handle.sync()
      } finally {
        await handle.close()
      }
      await rename(temporary, target)
      const action = fork.actions.find((candidate) => candidate.unit === unit.key)
      if (action) action.bytes = size
    }
    for (const lines of plan.lines) await this.applyLines(lines)
    for (const database of plan.databases) await this.applyForkRows(owners, places, database)
    fork.written = fork.actions.some((action) => action.action !== "skip") || fork.rows.some((rows) => rows.insert > 0)
  }

  /** The fork's new rows of one database, in one transaction; a rowid alias is left for the destination to give, since the session's copy holds the same numbers. */
  private async applyForkRows(owners: ForkOwners, places: RootPlaces, plan: ForkDatabasePlan): Promise<void> {
    if (!plan.rows.length) return
    const target = places.place(plan.forkName)
    await mkdir(dirname(target), { recursive: true })
    const db = this.writer.openForWriting(target)
    db.exec("PRAGMA foreign_keys = OFF")
    await beginWriting(db, WRITE_BUSY_TIMEOUT_MS)
    try {
      if (plan.schema) applySchema(db, SchemaSnapshotSchema.parse(JSON.parse((await this.store.versionBytes(plan.schema.id, plan.schema.head)).toString("utf8"))))
      const aliases = new Map<string, string | null>()
      const statements = new Map<string, StatementSync>()
      for (const row of await this.inRowidOrder(db, plan.rows, aliases)) {
        const alias = aliases.get(row.table) ?? null
        const values = withoutAbsent(db, row.table, moveRow(places, await this.forkRow(owners, plan.name, row.table, row.id, row.head), plan.moves[row.table] ?? []))
        if (alias) delete values[alias]
        const names = Object.keys(values)
        // A row the plan found missing that is there now (a trigger of the harness's added it, or the harness itself meanwhile) stays as it is.
        const sql = `INSERT INTO ${quoted(row.table)} (${names.map(quoted).join(", ")}) VALUES (${names.map(() => "?").join(", ")}) ON CONFLICT DO NOTHING`
        let statement = statements.get(sql)
        if (!statement) statements.set(sql, statement = db.prepare(sql))
        if (Number(statement.run(...names.map((column) => values[column] ?? null)).changes) === 0) {
          const tally = plan.tallies.find((rows) => rows.table === row.table)
          if (tally) {
            tally.insert -= 1
            tally.skip += 1
          }
        }
      }
      db.exec("COMMIT")
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK")
      throw error
    } finally {
      db.close()
    }
  }

  /** Every row, schema and lines key of a session, for comparing with what a destination holds. */
  private sessionKeys(session: number): string[] {
    return KeySchema.array().parse(this.store.prepared("SELECT u.key FROM session_units su JOIN units u ON u.id = su.unit WHERE su.session = ? AND u.role != 'file'").all(session)).map((row) => row.key)
  }

  /**
   * A file as its newest version has it. One the harness has since dropped
   * from the session is left out, and taken out of a destination that still
   * holds a version of it Mako knows.
   */
  private async planFile(places: RootPlaces, unit: UnitRow, report: RestoreReport): Promise<FilePlan | null> {
    // SAFETY: the caller passes only units with a seen path.
    const path = unit.seen_path!
    const size = this.store.contentSize(unit.id)
    const target = places.place(plainRecordPath(path))
    let existing: string | undefined
    let info: Awaited<ReturnType<typeof statRecord>> = null
    for (const place of placements(path, unit.places)) {
      info = await statRecord(places.place(place))
      if (info) {
        existing = places.place(place)
        break
      }
    }
    const record = (action: RestoreActionKind, bytes: number) => report.actions.push({ unit: unit.key, action, path: plainRecordPath(path), bytes })
    // Before carried folders were protected from captureGoneFiles, a
    // recapture on another host could record a spurious deletion. Recover
    // the last content without changing the saved version chain.
    const dropped = !carriedFile(path) && this.store.head(unit)?.kind === "delete"
    if (!existing || !info) {
      if (dropped) {
        record("skip", 0)
        return null
      }
      record("write", size)
      return { action: "write", target, from: 0 }
    }
    if (info.bytes > size || !(await this.prefixMatches(unit.id, existing, info.bytes))) {
      // A file its harness writes whole again (Grok's summary.json, prompt_context.json and system prompt on every load)
      // holding a version Mako captured is behind the newest, not gone on without Mako: the newest replaces it.
      if (!(await this.capturedWhole(unit.id, existing, info.bytes))) {
        report.diverged.push({ unit: unit.key, reason: info.bytes > size ? `The destination holds ${info.bytes} bytes; Mako's newest version has ${size}` : `The destination's ${info.bytes} bytes differ from Mako's version` })
        return null
      }
      if (dropped) {
        record("delete", 0)
        return { action: "delete", target: existing, from: 0 }
      }
      record("write", size)
      return { action: "write", target, from: 0, ...existing !== target && { existing } }
    }
    if (dropped) {
      record("delete", 0)
      return { action: "delete", target: existing, from: 0 }
    }
    if (info.bytes === size) {
      record("skip", 0)
      return null
    }
    if (info.encoding === "plain") {
      record("append", size - info.bytes)
      return { action: "append", target: existing, from: info.bytes }
    }
    record("write-plain", size)
    return { action: "write-plain", target, from: 0, existing }
  }

  /** A file's first line, at most `HEAD_BYTES` of it, where it goes. */
  private async writeHead(unit: UnitRow, target: string): Promise<void> {
    const parts: Buffer[] = []
    let held = 0
    for await (const chunk of this.store.unitContent(unit.id, this.store.lastContentSeq(unit.id))) {
      const end = chunk.indexOf(0x0a)
      const piece = end === -1 ? chunk : chunk.subarray(0, end + 1)
      parts.push(piece)
      held += piece.length
      if (end !== -1 || held >= HEAD_BYTES) break
    }
    const head = Buffer.concat(parts, held)
    const line = head.indexOf(0x0a)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, line === -1 ? Buffer.alloc(0) : head.subarray(0, line + 1))
  }

  /**
   * Whether the destination's file is, whole, a version Mako captured of the unit: an earlier state of the session,
   * which the newest descends from (a unit's versions are one line, `planRecordImport`). Only a version taken whole
   * (`replace`) has its digest, in a store that keeps them (`fileDigests`); a file that only appends is compared by its
   * prefix instead.
   */
  private async capturedWhole(unit: number, path: string, length: number): Promise<boolean> {
    if (!this.store.prepared("SELECT 1 FROM versions WHERE unit = ? AND kind = 'replace' AND size = ? LIMIT 1").get(unit, length)) return false
    const digest = createHash("sha256")
    for await (const { bytes } of this.destinationBytes(path, length)) digest.update(bytes)
    return Boolean(this.store.prepared("SELECT 1 FROM versions WHERE unit = ? AND kind = 'replace' AND size = ? AND digest = ? LIMIT 1").get(unit, length, digest.digest()))
  }

  /**
   * The destination's file to `length`, as the store would hold it: with what's held hidden, as a capture hides it, so a
   * file that kept a value its agent printed is the version the store holds of it (masks are the values' lengths).
   */
  private destinationBytes(path: string, length: number): AsyncIterable<{ bytes: Buffer }> {
    return this.restoring ? this.restoring.stream(recordChunks(path, 0, length)) : recordChunks(path, 0, length)
  }

  /** Whether the destination's first `length` bytes are the store's. */
  private async prefixMatches(unit: number, path: string, length: number): Promise<boolean> {
    if (length === 0) return true
    const ours = this.store.unitContent(unit, this.store.lastContentSeq(unit))
    let pending: Buffer = Buffer.alloc(0)
    for await (const { bytes } of this.destinationBytes(path, length)) {
      let offset = 0
      while (offset < bytes.length) {
        if (!pending.length) {
          const next = await ours.next()
          if (next.done) return false
          pending = next.value
        }
        const take = Math.min(pending.length, bytes.length - offset)
        if (!pending.subarray(0, take).equals(bytes.subarray(offset, offset + take))) return false
        pending = pending.subarray(take)
        offset += take
      }
    }
    await ours.return(undefined)
    return true
  }

  private async applyFile(unit: UnitRow, plan: FilePlan): Promise<void> {
    if (plan.action === "delete") {
      await rm(plan.target, { force: true })
      return
    }
    const seq = plan.seq ?? this.store.lastContentSeq(unit.id)
    if (plan.action === "append") {
      const handle = await open(plan.target, "a")
      try {
        const { size } = await handle.stat()
        if (size !== plan.from) throw new Error(`${plan.target} changed while restoring: ${size} bytes, expected ${plan.from}`)
        let at = 0
        for await (const chunk of this.store.unitContent(unit.id, seq)) {
          const end = at + chunk.length
          if (end > plan.from) await handle.write(chunk.subarray(Math.max(0, plan.from - at)))
          at = end
        }
        await handle.sync()
      } finally {
        await handle.close()
      }
      return
    }
    await mkdir(dirname(plan.target), { recursive: true })
    const staged = await stageFile(plan.target, "")
    try {
      const handle = await open(staged.temporary, "r+")
      try {
        for await (const chunk of this.store.unitContent(unit.id, seq)) await handle.writeFile(chunk)
        await handle.sync()
      } finally {
        await handle.close()
      }
      await staged.commit()
    } catch (error) {
      await staged.discard()
      throw error
    }
    if (plan.existing && plan.existing !== plan.target) await rm(plan.existing, { force: true })
  }

  /** A session's lines go at the end of the destination's file, after whatever of them it already holds; lines it holds that Mako never saw mean it went on there. */
  private async planLines(places: RootPlaces, unit: z.infer<typeof UnitHeadSchema>, report: RestoreReport): Promise<LinesPlan | null> {
    const [name = "", , encoded = "{}"] = unit.key.split("\t")
    const [[field = "", value = ""] = []] = Object.entries(LinesKeySchema.parse(JSON.parse(encoded)))
    const target = places.place(name)
    const record = (action: RestoreActionKind, bytes: number) => report.actions.push({ unit: unit.key, action, path: name, bytes })
    if (unit.kind === "delete") {
      record("skip", 0)
      return null
    }
    const ours = await this.store.versionBytes(unit.id, unit.head)
    const read = existsSync(target) ? await linesOf(target, { field, value }) : Buffer.alloc(0)
    const theirs = this.restoring ? this.restoring.mask(read) : read
    if (theirs.equals(ours)) {
      record("skip", 0)
      return null
    }
    if (theirs.length > ours.length || !ours.subarray(0, theirs.length).equals(theirs)) {
      report.diverged.push({ unit: unit.key, reason: "The destination holds lines of the session Mako never captured" })
      return null
    }
    record("append", ours.length - theirs.length)
    return { target, bytes: ours.subarray(theirs.length) }
  }

  private async applyLines(plan: LinesPlan): Promise<void> {
    await mkdir(dirname(plan.target), { recursive: true })
    const handle = await open(plan.target, "a+")
    try {
      const { size } = await handle.stat()
      const last = Buffer.alloc(1)
      if (size > 0) await handle.read(last, 0, 1, size - 1)
      await handle.write(size > 0 && last[0] !== 0x0a ? Buffer.concat([Buffer.from("\n"), plan.bytes]) : plan.bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
  }

  /**
   * Each row and the schema of one database, as the destination should hold
   * them. Values naming a path in one of the session's roots are compared,
   * and written, as they are where the root goes.
   */
  private async planDatabase(
    harness: string, session: number, places: RootPlaces, name: string, paths: Record<string, string[]>, report: RestoreReport,
    forking: { owns: (unit: z.infer<typeof UnitHeadSchema>, table: string) => Promise<"own" | "shared" | "unknown"> } | null = null
  ): Promise<DatabasePlan> {
    let until = performance.now() + TURN_MS
    const yieldPlan = async () => {
      await nextTurn()
      until = performance.now() + TURN_MS
    }
    const path = places.place(name)
    const db = existsSync(path) ? openReadOnly(path, { timeout: 5_000 }).database : null
    const moving = places.moving && Object.keys(paths).length > 0
    const plan: DatabasePlan = { schema: null, rows: [], moves: moving ? paths : {}, resolved: new Set(), lacks: [] }
    const lookups = new Map<string, StatementSync>()
    const tallies = new Map<string, RestoreRows>()
    /** Rows to write whose columns are still to be read: after the rows are planned, several at a time. */
    const unread: { row: DatabasePlan["rows"][number]; table: string }[] = []
    let closeIdentities = () => {}
    try {
      const tables = new Set(db ? TableNameSchema.array().parse(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).map((row) => row.name) : [])
      const identity = await this.rowIdentities(name, db, tables)
      closeIdentities = identity.close
      // A column the table here has no place for is lacking only where the row holds a value in it: one it leaves
      // empty (a newer build's column an older one wrote the row without) says nothing the store here can't, and the
      // row is written without it (`withoutAbsent`).
      const fits = (table: string, row: RecordRow) => {
        const columns = identity.columns(table)
        for (const [column, value] of Object.entries(row)) {
          const lacking = `${table}.${column}`
          if (!columns?.has(column) && value !== null && !plan.lacks.includes(lacking)) plan.lacks.push(lacking)
        }
      }
      /** A row unit, found at the destination by `found`: as `key` names it, or as its content does. */
      const consider = async (unit: z.infer<typeof UnitHeadSchema>, key: RowKey, found: RowKey): Promise<void> => {
        if (forking) {
          // A fork's own rows go to the fork; a shared row is only ever added or brought up to date, never deleted.
          const owner = await forking.owns(unit, key.table)
          if (owner === "unknown") report.diverged.push({ unit: unit.key, reason: UNKNOWN_TO_FORK })
          if (owner !== "shared" || unit.kind === "delete") return
        }
        const moves = movesOf(plan, key.table)
        let present: RecordRow | undefined
        if (db && tables.has(key.table)) {
          const sql = `${found.table}\n${found.columns.join("\n")}`
          let lookup = lookups.get(sql)
          if (!lookup) lookups.set(sql, lookup = lookupStatement(db, found.table, found.columns))
          const row = lookup.get(...movedKey(places, found, moves))
          present = row && (this.restoring ? this.restoring.maskRow({ ...row }) : { ...row })
        }
        // The newest version as the destination would hold it, read only when a value in it may move.
        const newest = moves && unit.kind !== "delete" ? decodeRow(await this.store.versionBytes(unit.id, unit.head)) : null
        const moved = newest && moves ? moveRow(places, newest, moves) : null
        const action = await (async (): Promise<"skip" | "insert" | "replace" | "delete" | null> => {
          if (!present) return unit.kind === "delete" ? "skip" : "insert"
          const digest = sha256(encodeRow(present))
          const expected = unit.kind === "delete" ? null : moved ? sha256(encodeRow(moved)) : unit.digest && Buffer.from(unit.digest)
          if (expected?.equals(digest)) return "skip"
          if (!(await this.knownVersion(unit.id, digest, moves ? (bytes) => sha256(encodeRow(moveRow(places, decodeRow(bytes), moves))) : null))) return null
          return unit.kind === "delete" ? "delete" : "replace"
        })()
        if (action === null) report.diverged.push({ unit: unit.key, reason: "The destination's row differs from every version Mako captured" })
        else {
          let rows = tallies.get(key.table)
          if (!rows) tallies.set(key.table, rows = { path: name, table: key.table, insert: 0, replace: 0, delete: 0, skip: 0, bytes: 0 })
          rows[action] += 1
          if (action === "insert" || action === "replace") rows.bytes += unit.size
          if (action !== "skip") {
            const planned: DatabasePlan["rows"][number] = { id: unit.id, head: unit.head, delete: action === "delete", replace: action === "replace" }
            plan.rows.push(planned)
            if (newest && moved) report.movedPaths += Object.keys(newest).filter((column) => newest[column] !== moved[column]).length
            // A row goes in whole, every column it was captured with: one the table here has no place for fails the write.
            if (action !== "delete") {
              if (newest) fits(key.table, newest)
              else unread.push({ row: planned, table: key.table })
            }
          }
        }
      }
      // A table with a rowid alias may hold units an earlier build named by the alias: each is found by its content,
      // and where two units name one row, the newest capture of it stands.
      const numbered: { unit: z.infer<typeof UnitHeadSchema>; key: RowKey; capturedAt: number }[] = []
      for (const row of this.store.prepared(`
        SELECT u.id, u.key, u.role, u.head, v.kind, v.size, v.digest, v.captured_at FROM session_units su JOIN units u ON u.id = su.unit JOIN versions v ON v.unit = u.id AND v.seq = u.head
        WHERE su.session = ? AND u.harness = ? AND u.key >= ? AND u.key < ? ORDER BY u.key`).iterate(session, harness, `${name}\t`, `${name}\n`)) {
        if (performance.now() >= until) await yieldPlan()
        const unit = UnitHeadSchema.parse(row)
        if (unit.role === "schema") {
          plan.schema = { id: unit.id, head: unit.head }
          continue
        }
        const key = rowKeyOf(unit.key)
        if (identity.of(key.table)?.alias) numbered.push({ unit, key, capturedAt: CapturedAtSchema.parse(row).captured_at })
        else await consider(unit, key, key)
      }
      const standing = new Map<string, { unit: z.infer<typeof UnitHeadSchema>; key: RowKey; found: RowKey; capturedAt: number }>()
      for (const { unit, key, capturedAt } of numbered) {
        if (performance.now() >= until) await yieldPlan()
        const spec = identity.of(key.table)!
        let found = key
        if (!sameColumns(key.columns, spec.columns)) {
          const seq = unit.kind === "delete" ? this.store.lastContentSeq(unit.id) : unit.head
          if (seq < 0) continue
          const content = decodeRow(await this.store.versionBytes(unit.id, seq))
          found = { table: key.table, columns: spec.columns, values: spec.columns.map((column) => content[column] ?? null) }
        }
        const named = rowUnitKey(name, key.table, found.columns, Object.fromEntries(found.columns.map((column, index) => [column, found.values[index] ?? null])))
        const held = standing.get(named)
        if (!held || held.capturedAt < capturedAt) standing.set(named, { unit, key, found, capturedAt })
      }
      for (const [named, { unit, key, found }] of standing) {
        if (performance.now() >= until) await yieldPlan()
        plan.resolved.add(named)
        await consider(unit, key, found)
      }
      // Asked as the plan is made, so a dry run sees it too, and a restore it refuses writes nothing (`RestoreReport.outdated`).
      // What's read is kept for the write, up to a bound, so a restore reads each row once.
      // A read that fails lets the others finish before the database below is closed.
      let kept = 0
      await mapLimit(unread, ROWS_READ_AT_ONCE, async (each) => {
        const bytes = await this.store.versionBytes(each.row.id, each.row.head)
        fits(each.table, decodeRow(bytes))
        if (kept + bytes.length <= ROW_BYTES_KEPT) {
          kept += bytes.length
          each.row.bytes = bytes
        }
      })
    } finally {
      db?.close()
      closeIdentities()
    }
    report.rows.push(...tallies.values())
    return plan
  }

  /**
   * How a row of each table is found and written (`rowIdentity`): as the destination's table declares it, else, for a
   * table it lacks, as the schema the rows were captured under does, read into a database of its own.
   */
  private async rowIdentities(name: string, db: DatabaseSync | null, tables: ReadonlySet<string>): Promise<{ of: (table: string) => ForkIdentity | null; columns: (table: string) => ReadonlySet<string> | null; close: () => void }> {
    const schema = this.schemaUnit(name)
    let captured: DatabaseSync | null = null
    let capturedTables = new Set<string>()
    if (schema) {
      captured = new DatabaseSyncConstructor(":memory:")
      applySchema(captured, SchemaSnapshotSchema.parse(JSON.parse((await this.store.versionBytes(schema.id, schema.head)).toString("utf8"))))
      capturedTables = new Set(TableNameSchema.array().parse(captured.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).map((row) => row.name))
    }
    const found = new Map<string, ForkIdentity | null>()
    const columns = new Map<string, ReadonlySet<string> | null>()
    /** Where a table's rows are written: the destination's table, else the one the restore makes from the captured schema. */
    const holder = (table: string) => (db && tables.has(table) ? db : captured && capturedTables.has(table) ? captured : null)
    return {
      of: (table) => {
        if (!found.has(table)) {
          const at = holder(table)
          found.set(table, at && rowIdentity(at, table))
        }
        return found.get(table) ?? null
      },
      columns: (table) => {
        if (!columns.has(table)) {
          const at = holder(table)
          columns.set(table, at && new Set(TableNameSchema.array().parse(at.prepare("SELECT name FROM pragma_table_xinfo(?)").all(table)).map((column) => column.name)))
        }
        return columns.get(table) ?? null
      },
      close: () => captured?.close(),
    }
  }

  /** A row unit's identity as its last content gives it: for one an earlier build named by the alias. */
  private async contentKey(unit: number, table: string, columns: readonly string[]): Promise<RowKey | null> {
    const seq = this.store.lastContentSeq(unit)
    if (seq < 0) return null
    const content = decodeRow(await this.store.versionBytes(unit, seq))
    return { table, columns: [...columns], values: columns.map((column) => content[column] ?? null) }
  }

  /** Whether `digest` is the digest of a version Mako captured, as the destination would hold it. */
  private async knownVersion(unit: number, digest: Buffer, as: ((bytes: Buffer) => Buffer) | null): Promise<boolean> {
    if (!as) return Boolean(this.store.prepared("SELECT 1 FROM versions WHERE unit = ? AND digest = ?").get(unit, digest))
    for (const { seq } of SeqSchema.array().parse(this.store.prepared("SELECT seq FROM versions WHERE unit = ? AND kind = 'replace' ORDER BY seq DESC").all(unit)))
      if (as(await this.store.versionBytes(unit, seq)).equals(digest)) return true
    return false
  }

  private async applyDatabase(places: RootPlaces, name: string, plan: DatabasePlan): Promise<void> {
    if (!plan.rows.length) return
    const target = places.place(name)
    await mkdir(dirname(target), { recursive: true })
    // Only a new database in a private restore home can be written in parts. Its
    // final name stays absent through the last commit and close. A racing creator wins.
    const own = this.writer instanceof NativeStores && this.writer.strict && this.writer.ownFolder
    const below = own && relative(own, target)
    if (below && !below.startsWith("..") && !isAbsolute(below) && !existsSync(target)) {
      const staged = await stageFile(target, "", { durable: true })
      try {
        await this.writeDatabase(places, staged.temporary, plan, true)
      } catch (error) {
        await staged.discard()
        throw error
      }
      await staged.commit({ exclusive: true })
    } else await this.writeDatabase(places, target, plan, false)
  }

  private async writeDatabase(places: RootPlaces, target: string, plan: DatabasePlan, staged: boolean): Promise<void> {
    const db = this.writer.openForWriting(target)
    try {
      // Children can arrive before parents. A replacement must not cascade into rows already restored.
      db.exec("PRAGMA foreign_keys = OFF")
      // Keep a native database's lock through the whole restore, including while yielding.
      await beginWriting(db, WRITE_BUSY_TIMEOUT_MS)
      if (plan.schema) applySchema(db, SchemaSnapshotSchema.parse(JSON.parse((await this.store.versionBytes(plan.schema.id, plan.schema.head)).toString("utf8"))))
      // One statement per table and set of columns, however many rows use it.
      const statements = new Map<string, StatementSync>()
      const statement = (sql: string) => {
        let prepared = statements.get(sql)
        if (!prepared) statements.set(sql, prepared = db.prepare(sql))
        return prepared
      }
      // A table whose rowid alias isn't its rows' name (`keyColumns`) has them found by their name, a row there updated in
      // place, and new rows added in the order the session numbered them: under the same number where it's free, so the
      // row reads as it did; under one SQLite gives it where another session's row has it.
      const identities = new Map<string, ForkIdentity>()
      const identityOf = (table: string) => {
        let found = identities.get(table)
        if (!found) identities.set(table, found = rowIdentity(db, table))
        return found
      }
      const where = (columns: readonly string[]) => columns.map((column) => `${quoted(column)} IS ?`).join(" AND ")
      const numbered = new Map<string, { values: RecordRow; at: bigint; size: number }[]>()
      let until = performance.now() + TURN_MS
      let pending = 0
      let written = 0
      const full = () => staged && (pending >= STAGED_BYTES || written >= 512)
      const yieldWrite = async () => {
        if (full()) {
          db.exec("COMMIT; BEGIN IMMEDIATE")
          pending = 0
          written = 0
        }
        await nextTurn()
        until = performance.now() + TURN_MS
      }
      const due = () => performance.now() >= until || full()
      for (const row of plan.rows) {
        if (due()) await yieldWrite()
        const key = rowKeyOf(KeySchema.parse(this.store.prepared("SELECT key FROM units WHERE id = ?").get(row.id)).key)
        const moves = movesOf(plan, key.table)
        const { columns, alias } = identityOf(key.table)
        if (row.delete) {
          // A unit an earlier build named by the alias is found by what its last content says.
          const found = !alias || sameColumns(key.columns, columns) ? key : await this.contentKey(row.id, key.table, columns)
          if (found) statement(`DELETE FROM ${quoted(key.table)} WHERE ${where(found.columns)}`).run(...movedKey(places, found, moves))
          continue
        }
        const bytes = row.bytes ?? await this.store.versionBytes(row.id, row.head)
        const decoded = decodeRow(bytes)
        const values = withoutAbsent(db, key.table, moves ? moveRow(places, decoded, moves) : decoded)
        if (!alias || row.replace) {
          pending += bytes.length
          written++
        }
        if (!alias) {
          const names = Object.keys(values)
          statement(`INSERT OR REPLACE INTO ${quoted(key.table)} (${names.map(quoted).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
            .run(...names.map((column) => values[column] ?? null))
          continue
        }
        const { [alias]: at, ...rest } = values
        const names = Object.keys(rest)
        if (row.replace) {
          statement(`UPDATE ${quoted(key.table)} SET ${names.map((column) => `${quoted(column)} = ?`).join(", ")} WHERE ${where(columns)}`)
            .run(...names.map((column) => rest[column] ?? null), ...columns.map((column) => rest[column] ?? null))
          continue
        }
        const list = numbered.get(key.table) ?? []
        list.push({ values: rest, at: BigIntSchema.catch(0n).parse(at), size: bytes.length })
        numbered.set(key.table, list)
      }
      for (const [table, rows] of numbered) {
        const { alias } = identityOf(table)
        rows.sort((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : 0))
        for (const { values, at, size } of rows) {
          if (due()) await yieldWrite()
          pending += size
          written++
          const taken = statement(`SELECT 1 FROM ${quoted(table)} WHERE ${quoted(alias!)} = ?`).get(at)
          const row = taken ? values : { [alias!]: at, ...values }
          const names = Object.keys(row)
          statement(`INSERT OR REPLACE INTO ${quoted(table)} (${names.map(quoted).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
            .run(...names.map((column) => row[column] ?? null))
        }
      }
      db.exec("COMMIT")
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK")
      throw error
    } finally {
      db.close()
    }
  }

  /** A file or owned row at the destination that Mako never captured means the session went on there. */
  private checkDestination(destination: SessionRecords, known: Set<string>, report: RestoreReport, rows: Map<string, RecordRow> | null): void {
    for (const path of destination.files) {
      const key = fileUnitKey(destination, path)
      if (!known.has(key)) report.diverged.push({ unit: key, reason: "The destination holds a file of the session Mako never captured" })
    }
    for (const database of destination.databases) {
      if (!existsSync(database.path)) continue
      const name = qualify(destination.roots, database.path)
      const { database: db } = openReadOnly(database.path, { timeout: 5_000 })
      try {
        const tables = new Set(TableNameSchema.array().parse(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).map((row) => row.name))
        for (const table of database.tables) {
          if (!tables.has(table.table)) continue
          const keys = keyColumns(db, table.table)
          const statement = db.prepare(`SELECT * FROM ${quoted(table.table)}${table.where ? ` WHERE ${table.where}` : ""}`)
          statement.setReadBigInts(true)
          for (const row of statement.iterate(...(table.params ?? []))) {
            const key = rowUnitKey(name, table.table, keys, { ...row })
            if (known.has(key)) continue
            report.diverged.push({ unit: key, reason: "The destination holds a row of the session Mako never captured" })
            rows?.set(key, { ...row })
          }
        }
      } finally {
        db.close()
      }
    }
  }
}

interface FilePlan {
  action: "write" | "append" | "write-plain" | "delete"
  /** Where it's written; for an append or a delete, the file there now. */
  target: string
  from: number
  /** A compressed copy the plain one replaces. */
  existing?: string
  /** The version written; the newest holding content by default. */
  seq?: number
}

interface LinesPlan {
  target: string
  bytes: Buffer
}

interface DatabasePlan {
  schema: { id: number; head: number } | null
  /**
   * Each row to write or delete by its unit and newest version, its key read again when it's written: a session can own
   * millions. `bytes`: the version as the plan read it for its columns, while they fit `ROW_BYTES_KEPT`.
   */
  rows: { id: number; head: number; delete: boolean; replace?: boolean; bytes?: Buffer }[]
  /** The unit keys, by identity, of the rows of tables with a rowid alias, for what the destination holds that Mako saw. */
  resolved: Set<string>
  /** Path columns by table, moved as the plan compared them. */
  moves: Record<string, string[]>
  /** Columns the rows to write hold that the table they go into has no place for, as `table.column` (`OutdatedRuntime.lacks`). */
  lacks: string[]
}

/** What a restore writes to the session's own place, and, when forking, the units it leaves for the fork. */
interface RestorePlan {
  files: UnitRow[]
  filePlans: Map<number, FilePlan>
  linePlans: LinesPlan[]
  rowPlans: Map<string, DatabasePlan>
  /** A database whose first capture never finished: the session can't be restored whole, nor forked. */
  incomplete: boolean
  own: OwnUnits
  /** Rows the destination holds that Mako never captured, by unit key, so the fork rule can say whose they are. */
  destinationRows: Map<string, RecordRow>
  /** Files `RestoreInput.files` left out, with where each would go. */
  deferred: { unit: UnitRow; target: string }[]
}

interface OwnUnits {
  files: { unit: UnitRow; rule: ForkFile }[]
  lines: z.infer<typeof UnitHeadSchema>[]
  rows: ForkDatabasePlan[]
}

/** The fork rule as the restore asks it, with the fork's ids. */
interface ForkOwners {
  fork: RecordFork
  ids: ForkIds
  /** Where the fork keeps a database's rows. */
  database(name: string): string
  file(path: string): ForkFile | "shared" | null
  /** Whether a lines unit names the session itself. */
  linesOwn(key: string): boolean
  /** A row as the fork holds it, or whose it is when that isn't the fork's. */
  rowOf(name: string, table: string, row: RecordRow): { row: RecordRow } | "shared" | null
  /** A row unit's owner from its newest version, and the row as the fork holds it when reading it told; null when the row needn't be read to know. */
  rowOwn(name: string, table: string, unit: z.infer<typeof UnitHeadSchema>): Promise<{ row: RecordRow | null; same: boolean } | "shared" | "unknown">
}

interface ForkPlan {
  files: { unit: UnitRow; rule: ForkFile; target: string }[]
  lines: LinesPlan[]
  databases: ForkDatabasePlan[]
}

interface ForkDatabasePlan {
  /** The database as the session's rows name it, and where the fork's go. */
  name: string
  forkName: string
  schema: { id: number; head: number } | null
  /** Each row the fork lacks, by its unit and newest version, read again when it's written. */
  rows: { id: number; head: number; table: string }[]
  moves: Record<string, string[]>
  tallies: RestoreRows[]
  diverged: { unit: string; reason: string }[]
}

interface ForkRowsPlanner {
  plan: ForkDatabasePlan
  owns(unit: z.infer<typeof UnitHeadSchema>, table: string): Promise<"own" | "shared" | "unknown">
  close(): void
}

const UNKNOWN_TO_FORK = "The harness's fork rule doesn't know this unit, so the session can't be forked"
const FORK_WENT_ON = "The destination holds the fork with other content: it went on there too, so it's left as it is"

/** Whether a restore wrote anything to the session's own place. */
export const wrote = (report: RestoreReport) => report.actions.some((action) => action.action !== "skip") || report.rows.some((rows) => rows.insert + rows.replace + rows.delete > 0)

/** Whether two byte streams hold the same bytes. */
async function sameBytes(left: AsyncIterable<Buffer>, right: AsyncIterable<{ bytes: Buffer }>): Promise<boolean> {
  const theirs = right[Symbol.asyncIterator]()
  let pending: Buffer = Buffer.alloc(0)
  try {
    for await (const ours of left) {
      let offset = 0
      while (offset < ours.length) {
        if (!pending.length) {
          const next = await theirs.next()
          if (next.done) return false
          pending = next.value.bytes
        }
        const take = Math.min(pending.length, ours.length - offset)
        if (!pending.subarray(0, take).equals(ours.subarray(offset, offset + take))) return false
        pending = pending.subarray(take)
        offset += take
      }
    }
    if (pending.length) return false
    return Boolean((await theirs.next()).done)
  } finally {
    await theirs.return?.(undefined)
  }
}

function prepareNative(places: RootPlaces, key: string): void {
  const [path = ""] = key.split("\t")
  if (path.startsWith("mako-carried:") || path.startsWith("mako-streams@")) throw new Error(`Invalid Mako record root in ${key}`)
  if (makoFile(path)) throw new Error(`Only file units may use the Mako record folder in ${key}`)
  places.place(path)
}

async function prepareFile(places: RootPlaces, unit: Pick<UnitRow, "key" | "seen_path" | "places" | "head">): Promise<void> {
  const path = unit.seen_path
  if (!path && unit.head < 0) return
  if (!path) throw new Error(`No file path is known for ${unit.key}`)
  if (makoFile(unit.key) || makoFile(path)) {
    const { below } = splitQualified(path)
    if (plainRecordPath(path) !== unit.key || unit.places !== null || !below.includes("/") || below.includes("\0") || /[\\:]/.test(below))
      throw new Error(`Invalid Mako record file ${unit.key}`)
    await places.prepareMakoFile(unit.key)
  } else {
    if (unit.key !== path && unit.key.includes(":")) prepareNative(places, unit.key)
    prepareNative(places, path)
    if (unit.places) for (const other of PlacesSchema.parse(JSON.parse(unit.places))) prepareNative(places, other)
  }
}

// Moving paths

const TextSchema = z.string()

function movedValue(places: RootPlaces, value: RecordValue): RecordValue {
  const text = TextSchema.safeParse(value)
  return text.success ? places.moved(text.data) : value
}

function sameColumns(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((column, index) => column === right[index])
}

function movesOf(plan: DatabasePlan, table: string): string[] | null {
  const columns = plan.moves[table]
  return columns?.length ? columns : null
}

/** A row key's values as the destination holds them. */
function movedKey(places: RootPlaces, key: RowKey, moves: readonly string[] | null): RecordValue[] {
  return moves ? key.values.map((value, index) => (moves.includes(key.columns[index] ?? "") ? movedValue(places, value) : value)) : key.values
}

function moveRow(places: RootPlaces, row: RecordRow, columns: readonly string[]): RecordRow {
  const moved = { ...row }
  for (const column of columns) if (column in moved) moved[column] = movedValue(places, moved[column] ?? null)
  return moved
}
