import { existsSync, readdirSync, rmSync, statfsSync, statSync } from "node:fs"
import { join } from "node:path"
import type { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import type { NativeStores } from "../read-only-sqlite.js"
import { COMPACTION_READINGS_KEY, compactionReadingsValue, cursorCompactionReadings, savedCompactionReadings, type CursorCompactionPlace, type CursorCompactionRun } from "./cursor-compactions.js"
import { parseRootExtent } from "./cursor-records.js"
import { checkpointBlobId, cursorSdkDirectoryName, removeCursorSdkAgent } from "./cursor-sdk-index.js"
import { cursorSdkIndexPath } from "./cursor-sdk-paths.js"

/**
 * The checkpoints the Cursor SDK leaves behind in Mako's agent stores.
 *
 * The SDK saves a checkpoint after every step of a run: a new root blob
 * listing every message hash of the conversation so far, then the agent's
 * `latestCheckpoint` in `index.db` names it. Nothing deletes the root it
 * replaced (the SDK's `deleteBlob` is never called), so a store grows by the
 * whole conversation's hash list at every step: on 2026-11-01 one agent's
 * 59,609 roots took 9.45 GB of its 10.5 GB, 2,271 steps for each of its 26
 * runs.
 *
 * What a store keeps is the newest copy of its conversation: the agent's
 * latest checkpoint and everything it reaches, the start and latest
 * checkpoint of each of its runs (the SDK's resume, a fork, the fold's stops
 * and replays, a journal's history read as it was at a turn's end), anything
 * else its index rows or the store's own meta name (an imported
 * `cursor-agent` store's `latestRootBlobId`), and whatever those reach:
 * summary windows, subagent states, turns, prompts, file states. Marking
 * follows every 32-byte field at any depth of a protobuf, and every
 * 64-character hex id in a blob's bytes to anything but a root, so it keeps
 * more than it must rather than less. Every other root goes, and with it
 * what only those roots reached (the turn and step records each step wrote
 * again); a blob nothing reaches at all stays, as a prompt record the fold
 * finds by scanning does.
 *
 * Two things named superseded roots without needing them, and on 2026-12-01
 * kept 15,756 of them in one store (1.7 GB): a prompt's record
 * (`agent.v1.UserMessage`) names the conversation it was sent against in its
 * field 10 (`conversation_state_blob_id`), which nothing reads back, and a
 * tool's output quoting a root's id named it as text. Neither is followed to
 * a root. The fold also placed each summary window by a binary search over a
 * run's intermediate roots (`cursor-compactions.ts`), which kept a few
 * hundred more per long agent: the readings that search finds are kept in
 * the store's `meta` (`savedCompactionReadings`) before those roots go, and
 * the fold reads them from there. A reading not final yet (its run ended
 * before measuring what the summary left) keeps the roots its search
 * settles on, as before, until a later run measures it.
 *
 * An agent is collected only while quiet: not running, no run running or
 * queued, and nothing in its index rows or its store changed for `quietMs`.
 * A run the index still calls running whose agent moved nothing for
 * `STALE_RUN_MS` died with the process that ran it (the largest store here
 * had been left `RUNNING` since 2026-10-03 and never collected); its
 * checkpoints are kept like any run's. Deletes go in short transactions
 * (`BATCH_ROWS`), each of which first checks, holding the store's write lock,
 * that the index holds the agent as it was when marked and that the store's
 * newest rowid hasn't moved (the SDK writes `INSERT OR REPLACE`, so even a
 * blob written again moves it); anything moved ends the agent's sweep. The
 * first also keeps the compaction readings. A run starts in the index before
 * it writes a blob, so no root a run is about to name goes. What only
 * superseded roots reached goes before them, so a sweep cut short leaves the
 * roots the next pass reaches the rest from, and nothing kept ever names a
 * blob that's gone. A batch holds the store's lock for
 * milliseconds. Then, once what went is at least `VACUUM_MIN_BYTES` and an
 * eighth of the file, a VACUUM gives the space back, if the disk can hold
 * what's kept twice over (VACUUM writes a copy and the WAL another). A VACUUM
 * holds the lock for seconds (10.7 s for 1.9 GB kept), so Mako's patch of the
 * SDK waits a minute on a busy store rather than its 5 s, and the host stops
 * a sweep of an agent it is about to open.
 */

/** What a pass did to one agent's store. */
export interface CursorCheckpointSweep {
  /** The `agents/agent-<sha256>` folder. */
  directory: string
  agentId?: string
  outcome: "collected" | "skipped"
  /** Why an agent was skipped, or why its sweep stopped early. */
  reason?: CursorSweepReason
  blobs: number
  /** Blobs shaped as roots. */
  roots: number
  /** Blobs the kept checkpoints reach, roots and messages alike. */
  marked: number
  /** Intermediate roots kept because a compaction's reading isn't final and its search settles on them. */
  placed: number
  /** Superseded roots deleted (or, in a dry run, that would be). */
  deleted: number
  /** Other blobs deleted because only superseded roots reached them. */
  stranded: number
  deletedBytes: number
  fileBefore: number
  fileAfter: number
  vacuumed: boolean
  ms: number
  /** The store as the pass left it, for the next pass's `stamps`. */
  stamp?: CursorSweepStamp
}

export type CursorSweepReason =
  | "not in the index"
  | "running"
  | "recent"
  | "unchanged"
  | "moved"
  | "unreadable"
  | "no room to compact"
  | "dry run"

export interface CursorCollectOptions {
  stateRoot: string
  stores: NativeStores
  /** The `agent-<sha256>` folders to sweep; every agent's when absent. */
  directories?: readonly string[]
  now?: number
  /** How long an agent's index rows and store must have been still. */
  quietMs?: number
  /** Count what would go without deleting anything. */
  dryRun?: boolean
  /** What each agent's store was at its last pass (`CursorSweepStamp`): an agent whose store is as it was is skipped. */
  stamps?: ReadonlyMap<string, CursorSweepStamp>
  /** Free bytes on the store's disk; `statfs` unless a test says. */
  freeBytes?: (path: string) => number
  /** What must have gone before a VACUUM; `VACUUM_MIN_BYTES` unless a test says. */
  vacuumMinBytes?: number
  /** Test hook: runs before each batch of deletes takes the store's lock. */
  beforeBatch?: (batch: number) => void
}

/** A store as a pass left it: its size and when it was last written, its WAL included, and the marking that left it so. */
export interface CursorSweepStamp {
  size: number
  mtimeMs: number
  /** `COLLECT_RULE` of the pass: a store left by an older marking is swept again. */
  rule?: number
  /** Whether the agent was dormant (`DORMANT_MS`) at the pass: one that went dormant since is swept once more, to compact. */
  dormant?: boolean
}

export const CURSOR_QUIET_MS = 30 * 60_000
/** A run the index calls running whose agent wrote nothing for a day is a dead process's; no live run is that still. */
export const STALE_RUN_MS = 24 * 60 * 60_000
/** The marking's version: 2 stopped following a prompt's state and quoted ids to roots, and kept compaction readings. */
export const COLLECT_RULE = 2
const BATCH_ROWS = 256
export const VACUUM_MIN_BYTES = 64 * 1024 * 1024
const VACUUM_SHARE = 8
/**
 * An agent whose index rows haven't moved for a day is dormant: what a sweep freed in its store waits for steps that may
 * never come, so it goes back to the disk from a sixteenth of the file and 16 MiB. Under an eighth and 64 MiB it stayed
 * in the file: on 2026-12-01 one Mac's 76 stores held 0.68 GB free after their pass, none over the line.
 */
export const DORMANT_MS = 24 * 60 * 60_000
export const DORMANT_VACUUM_MIN_BYTES = 16 * 1024 * 1024
const DORMANT_VACUUM_SHARE = 16
/** How deep the marking follows nested protobuf messages. */
const MAX_DEPTH = 8
const HEX_ID = /[0-9a-f]{64}/g
const RUNNING = new Set(["RUNNING", "CREATING", "QUEUED"])

const AgentRowSchema = z.lazy(() => z.looseObject({
  agent_id: z.string(),
  status: z.string(),
  updated_at: z.string(),
}))
const SqlTextSchema = z.string()
const RunRowSchema = z.lazy(() => z.looseObject({
  run_id: z.string().nullish(),
  status: z.string(),
  updated_at: z.string(),
  start_checkpoint_ref_json: z.string().nullish(),
  latest_checkpoint_ref_json: z.string().nullish(),
}))
const MetaRowSchema = z.lazy(() => z.object({ key: z.string(), value: z.string() }))
const RowidSchema = z.lazy(() => z.object({ rowid: z.number().nullable() }))
const IdRowSchema = z.lazy(() => z.object({ rowid: z.number(), id: z.string() }))
const DataRowSchema = z.lazy(() => z.object({ data: z.instanceof(Uint8Array) }))
const SizeRowSchema = z.lazy(() => z.object({ size: z.number() }))
const BlobPlaceSchema = z.lazy(() => z.object({ rowid: z.number(), size: z.number() }))
const PragmaSchema = z.lazy(() => z.record(z.string(), z.number()))

/** One agent's rows in the index: what the sweep keeps from, and what must not move while it deletes. */
interface IndexedAgent {
  agentId: string
  status: string
  updatedMs: number
  running: boolean
  /** Every 64-character hex id in the agent's row and its runs' rows: its checkpoints and anything else they name. */
  named: string[]
  /** The runs as the fold reads them (`readCursorSdkAgent`), for its compaction search. */
  runs: CursorCompactionRun[]
  /** The rows as read, compared before each batch. */
  fingerprint: string
}

/** Sweeps every agent store under `stateRoot`, one at a time. */
export function collectCursorCheckpoints(options: CursorCollectOptions): CursorCheckpointSweep[] {
  const agentsFolder = join(options.stateRoot, "agents")
  if (!existsSync(agentsFolder)) return []
  const sweeps: CursorCheckpointSweep[] = []
  const indexed = readIndex(options.stores, options.stateRoot)
  const only = options.directories && new Set(options.directories)
  for (const directory of readdirSync(agentsFolder).filter((name) => name.startsWith("agent-") && (!only || only.has(name))).sort()) {
    const store = join(agentsFolder, directory, "store.db")
    if (!existsSync(store)) continue
    sweeps.push(sweepAgent(options, directory, store, indexed?.get(directory)))
  }
  return sweeps
}

/** The index's agents by the folder the SDK gives each, or null when the index can't be read. */
function readIndex(stores: NativeStores, stateRoot: string): Map<string, IndexedAgent> | null {
  const path = cursorSdkIndexPath(stateRoot)
  if (!existsSync(path)) return null
  let database: DatabaseSync
  try {
    database = stores.open(path, { timeout: 2_000 })
  } catch {
    return null
  }
  try {
    return indexedAgents(database)
  } catch {
    return null
  } finally {
    database.close()
  }
}

function indexedAgents(database: DatabaseSync, only?: string): Map<string, IndexedAgent> {
  const agents = new Map<string, IndexedAgent>()
  const rows = only === undefined
    ? database.prepare("SELECT * FROM agents").all()
    : database.prepare("SELECT * FROM agents WHERE agent_id = ?").all(only)
  const runs = database.prepare("SELECT * FROM runs WHERE agent_id = ? ORDER BY turn_number")
  for (const raw of rows) {
    const agent = AgentRowSchema.parse(raw)
    const runRows = runs.all(agent.agent_id).map((row) => ({ row, run: RunRowSchema.parse(row) }))
    const named = new Set<string>()
    for (const row of [raw, ...runRows.map((each) => each.row)])
      for (const [column, value] of Object.entries(row)) {
        const text = SqlTextSchema.safeParse(value).data
        if (text === undefined) continue
        hexIdsIn(text, named)
        const blobId = column.endsWith("checkpoint_ref_json") ? checkpointBlobId(text) : undefined
        if (blobId) named.add(blobId)
      }
    const updatedMs = Math.max(Date.parse(agent.updated_at) || 0, ...runRows.map(({ run }) => Date.parse(run.updated_at) || 0))
    agents.set(cursorSdkDirectoryName(agent.agent_id), {
      agentId: agent.agent_id,
      status: agent.status,
      updatedMs,
      running: agent.status === "RUNNING" || runRows.some(({ run }) => RUNNING.has(run.status)),
      named: [...named],
      runs: runRows.flatMap(({ run }) => {
        if (!run.run_id) return []
        const compaction: CursorCompactionRun = { runId: run.run_id }
        const startRootId = checkpointBlobId(run.start_checkpoint_ref_json ?? undefined)
        const rootId = checkpointBlobId(run.latest_checkpoint_ref_json ?? undefined)
        if (startRootId) compaction.startRootId = startRootId
        if (rootId && rootId !== startRootId) compaction.rootId = rootId
        return [compaction]
      }),
      fingerprint: JSON.stringify([raw, ...runRows.map((each) => each.row)]),
    })
  }
  return agents
}

function hexIdsIn(text: string, into: Set<string>): void {
  for (const match of text.matchAll(HEX_ID)) into.add(match[0])
}

function sweepAgent(options: CursorCollectOptions, directory: string, store: string, agent: IndexedAgent | undefined): CursorCheckpointSweep {
  const started = performance.now()
  const fileBefore = storeBytes(store)
  const sweep: CursorCheckpointSweep = {
    directory, outcome: "skipped", blobs: 0, roots: 0, marked: 0, placed: 0, deleted: 0, stranded: 0, deletedBytes: 0, fileBefore, fileAfter: fileBefore, vacuumed: false, ms: 0,
  }
  let dormant = false
  const done = (reason?: CursorSweepReason): CursorCheckpointSweep => {
    if (reason) sweep.reason = reason
    sweep.fileAfter = storeBytes(store)
    // Only a sweep that went through marks the store as done: one skipped or cut short is looked at again.
    if (sweep.outcome === "collected" && !reason) sweep.stamp = { ...stampOf(store), ...dormant && { dormant } }
    sweep.ms = Math.round(performance.now() - started)
    return sweep
  }
  if (!agent) return done("not in the index")
  sweep.agentId = agent.agentId
  const now = options.now ?? Date.now()
  const still = Math.min(now - agent.updatedMs, now - lastWrite(store))
  if (agent.running && still < STALE_RUN_MS) return done("running")
  if (still < (options.quietMs ?? CURSOR_QUIET_MS)) return done("recent")
  // The index's rows, not the store's last write: a sweep writes the store itself.
  dormant = !agent.running && now - agent.updatedMs >= DORMANT_MS
  const before = options.stamps?.get(directory)
  const current = stampOf(store)
  if (before && before.rule === COLLECT_RULE && before.size === current.size && before.mtimeMs === current.mtimeMs && (before.dormant || !dormant)) return done("unchanged")
  let database: DatabaseSync
  try {
    database = options.dryRun ? options.stores.open(store, { timeout: 2_000 }) : options.stores.openForWriting(store)
  } catch {
    return done("unreadable")
  }
  let outcome: CursorSweepReason | undefined
  try {
    database.exec("PRAGMA busy_timeout = 0")
    sweep.outcome = "collected"
    outcome = collectStore(database, options, store, agent, sweep, dormant)
  } catch {
    sweep.outcome = "skipped"
    outcome = "unreadable"
  } finally {
    database.close()
  }
  // Closing the last connection checkpoints the WAL, so the store is measured after.
  return done(outcome)
}

/** Marks, then deletes the superseded roots and what only they reached; the reason it stopped short, if it did. */
function collectStore(database: DatabaseSync, options: CursorCollectOptions, store: string, agent: IndexedAgent, sweep: CursorCheckpointSweep, dormant: boolean): CursorSweepReason | undefined {
  const newest = () => RowidSchema.parse(database.prepare("SELECT max(rowid) AS rowid FROM blobs").get()).rowid ?? 0
  const through = newest()
  const read = database.prepare("SELECT data FROM blobs WHERE id = ?")
  /**
   * Every blob `seeds` reach that `stop` doesn't hold, into `into`; `root` hears each root reached. A root is reached
   * by a protobuf field only: an id a blob holds as text (a tool's output quoting it) isn't one it needs.
   */
  const reach = (seeds: Iterable<string>, into: Set<string>, stop: ReadonlySet<string>, root?: (bytes: Uint8Array) => void) => {
    const pending = [...seeds].map((id) => ({ id, quoted: false }))
    while (pending.length) {
      const next = pending.pop()
      if (next === undefined || into.has(next.id) || stop.has(next.id)) continue
      const row = read.get(next.id)
      if (!row) continue
      const bytes = DataRowSchema.parse(row).data
      const isRoot = readsAsRoot(bytes)
      if (isRoot && next.quoted) continue
      into.add(next.id)
      if (isRoot) root?.(bytes)
      const { fields, text } = idsNamedBy(bytes)
      // Checked as they're queued: a superseded root lists thousands of messages the kept ones hold already.
      for (const id of fields) if (!into.has(id) && !stop.has(id)) pending.push({ id, quoted: false })
      for (const id of text) if (!into.has(id) && !stop.has(id) && !fields.has(id)) pending.push({ id, quoted: true })
    }
  }
  const marked = new Set<string>()
  const windows = new Set<string>()
  const none = new Set<string>()
  reach([...agent.named, ...metaIds(database)], marked, none, (bytes) => {
    for (const window of parseRootExtent(bytes).windows) windows.add(window)
  })
  // Each window's reading, found while the roots its search reads are here: a final one is kept for the fold, and an
  // unfinished one keeps the roots its search settles on, so it settles the same once a later run measures it.
  const saved = savedCompactionReadings(database)
  const readings = new Map<string, CursorCompactionPlace>(saved)
  const settled = new Set<number>()
  for (const window of windows) {
    if (saved.has(window)) continue
    const rows = new Set<number>()
    const place = cursorCompactionReadings(database, agent.runs, new Set([window]), (row) => rows.add(row)).get(window)
    if (place?.tokensAfter !== undefined) readings.set(window, place)
    else for (const row of rows) settled.add(row)
  }
  const idAt = database.prepare("SELECT rowid, id FROM blobs WHERE rowid = ?")
  const placedIds = [...settled].flatMap((row) => {
    const found = IdRowSchema.safeParse(idAt.get(row))
    return found.success ? [found.data.id] : []
  })
  sweep.placed = placedIds.filter((id) => !marked.has(id)).length
  reach(placedIds, marked, none)
  sweep.marked = marked.size
  const doomed: { rowid: number; id: string }[] = []
  const data = database.prepare("SELECT data FROM blobs WHERE rowid = ?")
  for (const raw of database.prepare("SELECT rowid, id FROM blobs WHERE rowid <= ? ORDER BY rowid").iterate(through)) {
    const row = IdRowSchema.parse(raw)
    sweep.blobs += 1
    const body = data.get(row.rowid)
    if (!body || !readsAsRoot(DataRowSchema.parse(body).data)) continue
    sweep.roots += 1
    if (!marked.has(row.id)) doomed.push(row)
  }
  // What only the superseded roots reach: the turn and step records each step wrote again, the messages of a history
  // the SDK rewrote. Roots among them are superseded roots already.
  const doomedIds = new Set(doomed.map((row) => row.id))
  const reached = new Set<string>()
  reach(doomedIds, reached, marked)
  const place = database.prepare("SELECT rowid, length(data) AS size FROM blobs WHERE id = ?")
  const stranded: { rowid: number; id: string }[] = []
  for (const id of reached) {
    if (doomedIds.has(id)) continue
    const found = BlobPlaceSchema.safeParse(place.get(id))
    if (found.success && found.data.rowid <= through) stranded.push({ rowid: found.data.rowid, id })
  }
  const size = database.prepare("SELECT length(data) AS size FROM blobs WHERE rowid = ?")
  // What only superseded roots reach goes first: a sweep cut short leaves those roots, which the next pass reaches the
  // rest from again. The other way round, a blob whose last root went would be reached by nothing, and stay.
  const gone = [...stranded, ...doomed]
  if (options.dryRun) {
    sweep.deleted = doomed.length
    sweep.stranded = stranded.length
    for (const row of gone) sweep.deletedBytes += SizeRowSchema.parse(size.get(row.rowid)).size
    return "dry run"
  }
  const fresh = readings.size !== saved.size
  const remove = database.prepare("DELETE FROM blobs WHERE rowid = ? AND id = ?")
  const keepReadings = database.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)")
  for (let start = 0; start < gone.length; start += BATCH_ROWS) {
    options.beforeBatch?.(start / BATCH_ROWS)
    database.exec("BEGIN IMMEDIATE")
    let committed = false
    try {
      if (newest() !== through || !unmoved(options, agent)) return "moved"
      // The readings go in with the first batch: no root their search read is gone before they're kept.
      if (start === 0 && fresh) keepReadings.run(COMPACTION_READINGS_KEY, compactionReadingsValue(readings))
      for (const [at, row] of gone.slice(start, start + BATCH_ROWS).entries()) {
        const bytes = size.get(row.rowid)
        if (remove.run(row.rowid, row.id).changes !== 1 || !bytes) continue
        if (start + at < stranded.length) sweep.stranded += 1
        else sweep.deleted += 1
        sweep.deletedBytes += SizeRowSchema.parse(bytes).size
      }
      database.exec("COMMIT")
      committed = true
    } finally {
      if (!committed) database.exec("ROLLBACK")
    }
  }
  return compact(database, options, store, sweep, dormant)
}

/** Whether the index still holds the agent exactly as the sweep marked it. */
function unmoved(options: CursorCollectOptions, agent: IndexedAgent): boolean {
  let index: DatabaseSync
  try {
    index = options.stores.open(cursorSdkIndexPath(options.stateRoot), { timeout: 2_000 })
  } catch {
    return false
  }
  try {
    return indexedAgents(index, agent.agentId).get(cursorSdkDirectoryName(agent.agentId))?.fingerprint === agent.fingerprint
  } catch {
    return false
  } finally {
    index.close()
  }
}

/** VACUUM once what went is worth it and the disk can hold what's kept twice over; a dormant agent's at a smaller share. */
function compact(database: DatabaseSync, options: CursorCollectOptions, store: string, sweep: CursorCheckpointSweep, dormant: boolean): CursorSweepReason | undefined {
  const least = options.vacuumMinBytes ?? (dormant ? DORMANT_VACUUM_MIN_BYTES : VACUUM_MIN_BYTES)
  const verdict = vacuumVerdict(database, least, (options.freeBytes ?? diskFree)(store), dormant ? DORMANT_VACUUM_SHARE : VACUUM_SHARE)
  if (verdict !== "vacuum") return verdict
  database.exec("VACUUM")
  database.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()
  sweep.vacuumed = true
  return undefined
}

/**
 * Whether a VACUUM of `database` is worth it: at least `least` bytes and a `share`th of the file free (an eighth unless
 * said), and room on the disk (`room` bytes) for what's kept twice over. Undefined when it isn't worth it. An eighth,
 * not more: on 2026-12-01 a 1.9 GB store's superseded roots were 0.31 GB, which a quarter left in the file.
 */
export function vacuumVerdict(database: DatabaseSync, least: number, room: number, share = VACUUM_SHARE): "vacuum" | "no room to compact" | undefined {
  const pages = PragmaSchema.parse(database.prepare("PRAGMA page_count").get())["page_count"] ?? 0
  const free = PragmaSchema.parse(database.prepare("PRAGMA freelist_count").get())["freelist_count"] ?? 0
  const pageSize = PragmaSchema.parse(database.prepare("PRAGMA page_size").get())["page_size"] ?? 4096
  const freeBytes = free * pageSize
  if (freeBytes < least || freeBytes * share < pages * pageSize) return undefined
  const kept = (pages - free) * pageSize
  return room < kept * 2 + VACUUM_MIN_BYTES ? "no room to compact" : "vacuum"
}

export function diskFree(path: string): number {
  const stats = statfsSync(path)
  return stats.bavail * stats.bsize
}

/** Ids the store's own meta row names: an imported `cursor-agent` store keeps its `latestRootBlobId` there. Mako's own key names none it needs. */
function metaIds(database: DatabaseSync): string[] {
  const ids = new Set<string>()
  for (const row of database.prepare("SELECT key, value FROM meta").all()) {
    const parsed = MetaRowSchema.safeParse(row).data
    if (parsed === undefined || parsed.key === COMPACTION_READINGS_KEY) continue
    hexIdsIn(parsed.value, ids)
    // The SDK's meta values are hex-encoded JSON; the ids inside are read from the decoded text.
    if (/^(?:[0-9a-f]{2})+$/.test(parsed.value)) hexIdsIn(Buffer.from(parsed.value, "hex").toString("latin1"), ids)
  }
  return [...ids]
}

/** The ids a blob names: by protobuf field, and as text (a 64-character hex id anywhere in its bytes). */
export interface NamedIds {
  fields: Set<string>
  text: Set<string>
}

/**
 * Every id a blob might name: each 32-byte field at any depth it parses to (`fields`), and each 64-character hex id in
 * its bytes (`text`). A prompt's record (`agent.v1.UserMessage`: its text in field 1, the conversation it was sent
 * against in field 10, when in field 25, as `parsePromptRecord` reads it) doesn't name that conversation: nothing
 * reads it back, and following it kept a superseded root for every prompt.
 */
export function idsNamedBy(data: Uint8Array): NamedIds {
  const fields = new Set<string>()
  const text = new Set<string>()
  hexIdsIn(Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("latin1"), text)
  const top = strictFields(data)
  const prompt = top !== null && isPromptRecord(top)
  const visit = (found: { field: number; value: number | Uint8Array }[], depth: number) => {
    for (const { field, value } of found) {
      if (!(value instanceof Uint8Array)) continue
      if (value.length === 32) {
        if (!(prompt && depth === 0 && field === 10)) fields.add(Buffer.from(value).toString("hex"))
      } else if (depth < MAX_DEPTH) {
        const nested = strictFields(value)
        if (nested) visit(nested, depth + 1)
      }
    }
  }
  if (top) visit(top, 0)
  return { fields, text }
}

/** `parsePromptRecord`'s shape: text in field 1, a 32-byte state in field 10, a time in field 25. */
function isPromptRecord(fields: readonly { field: number; value: number | Uint8Array }[]): boolean {
  let text = false
  let state = false
  let at = false
  for (const { field, value } of fields) {
    if (field === 1 && value instanceof Uint8Array) text = true
    else if (field === 10 && value instanceof Uint8Array && value.length === 32) state = true
    else if (field === 25 && !(value instanceof Uint8Array)) at = true
  }
  return text && state && at
}

/**
 * Whether a blob is shaped as a checkpoint root (`ConversationStateStructure`): a protobuf read to its last byte whose
 * field 1 is the message hash list, each 32 bytes, and whose field 10 (its mode) is a number. Messages are JSON, which
 * never starts so; a prompt record (`parsePromptRecord`, which the fold finds by scanning, so nothing names it) keeps
 * its text in field 1 and the state it was sent against in field 10, 32 bytes, and is never one. A summary window and a
 * turn (`AgentConversationTurnStructure`, its prompt in field 1) are shaped so too: a collection deletes one only once
 * nothing kept reaches it, as it does a root.
 */
export function readsAsRoot(data: Uint8Array): boolean {
  if (data[0] !== 0x0a || data[1] !== 0x20) return false
  const fields = strictFields(data)
  if (!fields) return false
  let hashes = 0
  for (const { field, value } of fields) {
    if (field === 10 && value instanceof Uint8Array) return false
    if (field !== 1) continue
    if (!(value instanceof Uint8Array) || value.length !== 32) return false
    hashes += 1
  }
  return hashes > 0
}

/** A protobuf's top-level fields, or null unless every byte reads as one. */
function strictFields(data: Uint8Array): { field: number; value: number | Uint8Array }[] | null {
  const fields: { field: number; value: number | Uint8Array }[] = []
  let index = 0
  const varint = (): number | undefined => {
    let value = 0
    for (let shift = 0; shift <= 49 && index < data.length; shift += 7) {
      const byte = data[index++] ?? 0
      value += (byte & 0x7f) * 2 ** shift
      if ((byte & 0x80) === 0) return value
    }
    return undefined
  }
  while (index < data.length) {
    const tag = varint()
    if (tag === undefined || tag < 8) return null
    const field = Math.floor(tag / 8)
    const wire = tag % 8
    if (wire === 0) {
      const value = varint()
      if (value === undefined) return null
      fields.push({ field, value })
    } else if (wire === 2) {
      const length = varint()
      if (length === undefined || length > data.length - index) return null
      fields.push({ field, value: data.subarray(index, index + length) })
      index += length
    } else if (wire === 1 || wire === 5) {
      const width = wire === 1 ? 8 : 4
      if (data.length - index < width) return null
      index += width
    } else return null
  }
  return fields
}

function storeBytes(store: string): number {
  return ["", "-wal"].reduce((total, suffix) => total + (existsSync(store + suffix) ? statSync(store + suffix).size : 0), 0)
}

/** When the store or its WAL was last written; an empty WAL is one a reader made, which holds no write. */
export function lastWrite(store: string): number {
  return Math.max(...["", "-wal"].map((suffix) => {
    if (!existsSync(store + suffix)) return 0
    const stats = statSync(store + suffix)
    return suffix && !stats.size ? 0 : stats.mtimeMs
  }))
}

function stampOf(store: string): CursorSweepStamp {
  return { size: storeBytes(store), mtimeMs: lastWrite(store), rule: COLLECT_RULE }
}

/**
 * An agent of a Thread that ended, as it stands: its index rows (the agent's and its runs'), how many events its runs
 * keep and the newest, and its store's size and last write. Read before and after Mako's records take the agent
 * (`SessionCatalog.hold`), it says whether the capture took the agent as it is: the same reading on both sides is a
 * capture of exactly what's on disk, which is what lets `retireCursorSdkAgent` remove it.
 */
export interface CursorAgentReading {
  agentId: string
  /** The rows and the store, reduced to one comparable string. */
  stamp: string
  /** Whether a run is running or queued, by the index, and not a dead process's (`STALE_RUN_MS`). */
  running: boolean
  /**
   * How long its index rows haven't moved: the SDK's own record of the agent's last turn. Not the store's last write,
   * which a collection of its superseded checkpoints moves too.
   */
  stillMs: number
}

export function readCursorAgent(options: { stateRoot: string; stores: NativeStores; agentId: string; now?: number }): CursorAgentReading | null {
  let index: DatabaseSync
  try {
    index = options.stores.open(cursorSdkIndexPath(options.stateRoot), { timeout: 2_000 })
  } catch {
    return null
  }
  try {
    return agentReading(index, options.stateRoot, options.agentId, options.now ?? Date.now())
  } catch {
    return null
  } finally {
    index.close()
  }
}

const EventsRowSchema = z.lazy(() => z.object({ events: z.number(), newest: z.number().nullable() }))

function agentReading(index: DatabaseSync, stateRoot: string, agentId: string, now: number): CursorAgentReading | null {
  const directory = cursorSdkDirectoryName(agentId)
  const agent = indexedAgents(index, agentId).get(directory)
  const store = join(stateRoot, "agents", directory, "store.db")
  if (!agent || !existsSync(store)) return null
  // An index from before the SDK kept events has no `run_events`.
  const evented = index.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'run_events'").get() !== undefined
  const events = evented
    ? EventsRowSchema.parse(index.prepare("SELECT count(*) AS events, max(rowid) AS newest FROM run_events WHERE run_id IN (SELECT run_id FROM runs WHERE agent_id = ?)").get(agentId))
    : { events: 0, newest: null }
  const written = lastWrite(store)
  return {
    agentId,
    stamp: JSON.stringify([agent.fingerprint, events.events, events.newest, storeBytes(store), written]),
    running: agent.running && Math.min(now - agent.updatedMs, now - written) < STALE_RUN_MS,
    stillMs: now - agent.updatedMs,
  }
}

export type CursorRetireOutcome =
  | { outcome: "removed"; bytes: number }
  | { outcome: "kept"; reason: "not in the index" | "running" | "recent" | "moved" | "unremovable" }

/**
 * Removes an ended Thread's agent from the SDK's store, folder and index rows (`removeCursorSdkAgent`), once Mako's
 * records hold it whole: only while it reads as `stamp`, the reading taken before and after the records took it,
 * checked again holding the index's write lock. Its next message restores it from the records
 * (`SessionCatalog.restoreKept`) before the SDK opens it. A running agent, or one moved since, is kept.
 */
export function retireCursorSdkAgent(options: { stateRoot: string; stores: NativeStores; agentId: string; stamp: string; quietMs: number; now?: number }): CursorRetireOutcome {
  const now = options.now ?? Date.now()
  const directory = cursorSdkDirectoryName(options.agentId)
  const folder = join(options.stateRoot, "agents", directory)
  const bytes = folderBytes(folder)
  let kept: CursorRetireOutcome | undefined
  const removed = removeCursorSdkAgent(options.stores, cursorSdkIndexPath(options.stateRoot), { agentId: options.agentId, directoryName: directory }, (index, agentId) => {
    const reading = agentId === options.agentId ? agentReading(index, options.stateRoot, agentId, now) : null
    if (!reading) kept = { outcome: "kept", reason: "not in the index" }
    else if (reading.running) kept = { outcome: "kept", reason: "running" }
    else if (reading.stillMs < options.quietMs) kept = { outcome: "kept", reason: "recent" }
    else if (reading.stamp !== options.stamp) kept = { outcome: "kept", reason: "moved" }
    return kept === undefined
  })
  if (kept) return kept
  if (removed === null) return { outcome: "kept", reason: "unremovable" }
  // The rows went first: a folder the index no longer names is never opened by the SDK.
  rmSync(folder, { recursive: true, force: true })
  return { outcome: "removed", bytes }
}

function folderBytes(folder: string): number {
  try {
    return readdirSync(folder).reduce((total, name) => total + statSync(join(folder, name)).size, 0)
  } catch {
    return 0
  }
}

export interface CursorIndexCompaction {
  outcome: "vacuumed" | "skipped"
  reason?: "running" | "recent" | "small" | "no room to compact" | "unreadable"
  fileBefore: number
  fileAfter: number
  ms: number
}

/**
 * Gives `index.db` back the space removed agents' rows left free: a VACUUM, once what's free is at least
 * `VACUUM_MIN_BYTES` and an eighth of the file and the disk can hold what's kept twice over (`vacuumVerdict`). Its `run_events` keep every
 * message of every run (2.6 GB of a 3.2 GB index on 2026-12-01), and every one is read while its agent lives: the fold
 * replays each run from them (`cursorSdkRunEventSteps`), the subagent links scan them, Mako's records capture them. So
 * rows go only with their agent, and this only frees what they held. A VACUUM holds the index's lock for as long as it
 * takes to copy it, so it runs only while no agent runs or queued a run, nothing wrote the index for `quietMs`, and the
 * host holds no agent open.
 */
export function compactCursorSdkIndex(options: { stateRoot: string; stores: NativeStores; quietMs: number; now?: number; vacuumMinBytes?: number; freeBytes?: (path: string) => number }): CursorIndexCompaction {
  const started = performance.now()
  const path = cursorSdkIndexPath(options.stateRoot)
  const fileBefore = storeBytes(path)
  const done = (outcome: CursorIndexCompaction["outcome"], reason?: CursorIndexCompaction["reason"]): CursorIndexCompaction =>
    ({ outcome, ...reason && { reason }, fileBefore, fileAfter: storeBytes(path), ms: Math.round(performance.now() - started) })
  const now = options.now ?? Date.now()
  if (now - lastWrite(path) < options.quietMs) return done("skipped", "recent")
  let database: DatabaseSync
  try {
    database = options.stores.openForWriting(path)
  } catch {
    return done("skipped", "unreadable")
  }
  try {
    const running = database.prepare(`SELECT 1 FROM runs WHERE status IN (${[...RUNNING].map(() => "?").join(", ")}) AND updated_at > ? LIMIT 1`).get(...RUNNING, new Date(now - STALE_RUN_MS).toISOString())
    if (running) return done("skipped", "running")
    const verdict = vacuumVerdict(database, options.vacuumMinBytes ?? VACUUM_MIN_BYTES, (options.freeBytes ?? diskFree)(path))
    if (verdict === undefined) return done("skipped", "small")
    if (verdict === "no room to compact") return done("skipped", verdict)
    database.exec("VACUUM")
    database.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()
  } catch {
    return done("skipped", "unreadable")
  } finally {
    database.close()
  }
  return done("vacuumed")
}
