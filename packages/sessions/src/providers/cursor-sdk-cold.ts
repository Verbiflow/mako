import { closeSync, fsyncSync, openSync, linkSync, lstatSync, mkdirSync, readdirSync, rmdirSync, unlinkSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { parentPort, Worker, workerData } from "node:worker_threads"
import { z } from "zod"
import type { SessionRecords } from "../harness-records.js"
import type { NativeStores } from "../read-only-sqlite.js"
import { cursorSdkIndexRecords, deleteCursorSdkRows } from "./cursor-sdk-index.js"
import { cursorSdkIndexPath, cursorSdkStorePath } from "./cursor-sdk-paths.js"
import { checkCursorRecovery, checkCursorSchema, matchCursorRows, requireCursor, restoreCursorRows, UnsafeCursorRecovery } from "./cursor-sdk-recovery.js"

// The final index transaction and its durability barrier must stay in the same turn as
// the live proof. An 18 MiB event log held that turn for over 100 ms. Bound only the
// retiring agent's recovered index, never its checkpoints, its neighbors or a return.
const RETIRE_INDEX_BYTES = 8n * 1024n * 1024n

export interface CursorSdkRecovery {
  stateRoot: string
  stores: NativeStores
  agentId: string
  path: string
  /** A private, closed RecordStore.restore of this exact verified capture, with the installed version gate applied. */
  recoveredRoot: string
  /**
   * The caller holds the agent against opens and writes throughout. Recheck the current proof, owner, every
   * binding and child, capture head and all holds synchronously. A prior upload receipt cannot answer this.
   */
  verify: () => boolean
}

export interface CursorSdkCooling extends CursorSdkRecovery {
  /** The exclusive activity cutoff in UTC epoch milliseconds. */
  beforeMs: number
  /** Refresh native child membership after the worker finishes and before the write locks. */
  records(): Promise<SessionRecords | null>
}

export type CursorSdkColdResult =
  | { outcome: "removed" | "restored" | "present"; bytes: number }
  | { outcome: "kept"; reason: string }

function checkScope({ stateRoot, path, agentId }: CursorSdkCooling, records: SessionRecords | null): void {
  requireCursor(records !== null, "Missing agent records")
  const [store, index] = records.databases
  requireCursor(records.roots.find((root) => root.name === "cursor-sdk")?.path === stateRoot &&
    !records.files.length && !records.lines?.length && !records.children?.length && records.databases.length === 2 &&
    store?.path === path && isDeepStrictEqual(store.tables, [{ table: "blobs", immutable: true }, { table: "meta" }]) &&
    isDeepStrictEqual(index, cursorSdkIndexRecords(cursorSdkIndexPath(stateRoot), agentId)), "Incomplete or shared agent records")
}

function file(path: string, allowEmpty = false) {
  const info = lstatSync(path, { bigint: true })
  requireCursor(info.isFile() && info.nlink === 1n && (allowEmpty || info.size > 0n), "Unsafe database path")
  return { dev: info.dev, ino: info.ino, size: info.size, changed: info.ctimeNs, written: info.mtimeNs }
}

function directory(path: string): void {
  requireCursor(lstatSync(path).isDirectory(), "Unsafe directory")
}

function exists(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined
}

/** A plain read of a WAL database can leave empty sidecars. Only SQLite may remove them. */
function sidecars(path: string): void {
  requireCursor(!exists(path + "-journal"), "Unfinished journal")
  for (const name of ["-wal", "-shm"]) if (exists(path + name)) file(path + name, true)
}

function closedIndex(path: string) {
  requireCursor(!exists(path + "-journal") && !exists(path + "-wal") && !exists(path + "-shm"), "Open recovery index")
  return file(path)
}

function closedStore(path: string, allowReader = false) {
  directory(dirname(path))
  const names = readdirSync(dirname(path))
  if (allowReader) {
    sidecars(path)
    requireCursor(names.every((name) => /^store\.db(?:-shm|-wal)?$/.test(name)) &&
      (!exists(path + "-wal") || file(path + "-wal", true).size === 0n), "Open or shared checkpoint store")
  } else requireCursor(isDeepStrictEqual(names, ["store.db"]), "Open or shared checkpoint store")
  return file(path)
}

function attach(db: DatabaseSync, path: string, name: "native" | "proof" | "recovered", writable = false): void {
  const url = pathToFileURL(path)
  url.searchParams.set("mode", writable ? "rw" : "ro")
  if (name !== "native") url.searchParams.set("immutable", "1")
  db.prepare(`ATTACH DATABASE ? AS ${name}`).run(url.href)
}

/**
 * RecordStore.restore has already staged a whole SQLite file under a private name. Link that exact
 * file into place without replacing anything. The caller discards its private home before releasing
 * the hold, so the SDK opens a store with a single name. No second copy of a large store is needed.
 */
function publish(proof: string, path: string): void {
  if (!exists(dirname(path))) mkdirSync(dirname(path))
  directory(dirname(path))
  requireCursor(!readdirSync(dirname(path)).length, "Occupied agent directory")
  linkSync(proof, path)
}

/**
 * The only interruption between databases leaves the agent unlisted with its complete store still on disk.
 * Warm accepts that store only after comparing every row again. Never evict the compressed copy on "kept".
 */
export function coolCursorSdkAgent(input: CursorSdkCooling): Promise<CursorSdkColdResult> {
  return transfer({ cooling: true, input })
}

export function warmCursorSdkAgent(input: CursorSdkRecovery): Promise<CursorSdkColdResult> {
  return transfer({ cooling: false, input })
}

async function transfer(request: { cooling: true; input: CursorSdkCooling } | { cooling: false; input: CursorSdkRecovery }): Promise<CursorSdkColdResult> {
  const { input } = request
  const cooling = request.cooling ? request.input : undefined
  let uncertain = false
  try {
    const { stateRoot, stores, path, agentId, recoveredRoot, verify } = input
    stores.refuseWrite("Cursor SDK records")
    requireCursor(basename(stateRoot) === "cursor-sdk" && resolve(stateRoot) === stateRoot &&
      agentId.length > 0 && path === cursorSdkStorePath(stateRoot, agentId) && resolve(recoveredRoot) === recoveredRoot &&
      recoveredRoot !== stateRoot, "Unmanaged agent")
    if (cooling) requireCursor(Number.isSafeInteger(cooling.beforeMs) && cooling.beforeMs > 0 && cooling.beforeMs <= Date.now(), "Invalid activity cutoff")
    requireCursor(verify() === true, "Unverified recovery")
    for (const root of [stateRoot, recoveredRoot]) {
      directory(root)
      directory(join(root, "agents"))
    }
    const index = cursorSdkIndexPath(stateRoot)
    const recovered = cursorSdkIndexPath(recoveredRoot)
    const proof = cursorSdkStorePath(recoveredRoot, agentId)
    const staged = closedStore(proof)
    // Warm publishes with a no-replace hard link. A stage on a different device cannot do that.
    requireCursor(staged.dev === lstatSync(join(stateRoot, "agents"), { bigint: true }).dev, "Recovery crosses devices")
    const source = closedIndex(recovered)
    if (cooling) requireCursor(source.size <= RETIRE_INDEX_BYTES, "Large agent index")
    const original = file(index)
    sidecars(index)
    requireCursor(original.dev !== source.dev || original.ino !== source.ino, "Shared index")
    const native = exists(path) ? closedStore(path, true) : undefined
    if (cooling) requireCursor(native !== undefined && Number(native.written) / 1e6 < cooling.beforeMs, "Missing or recent store")
    const db = stores.openForWriting(index)
    let checkpoint: DatabaseSync | undefined
    try {
      db.exec("PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 0; PRAGMA main.secure_delete = ON; PRAGMA main.synchronous = FULL")
      attach(db, recovered, "recovered")
      if (native) {
        checkpoint = new DatabaseSync(":memory:", { timeout: 0 })
        checkpoint.exec("PRAGMA trusted_schema = OFF")
        attach(checkpoint, path, "native", true)
        checkpoint.exec("BEGIN")
        checkCursorSchema(checkpoint, "native")
      }
      // Pin both snapshots before the worker opens its readers. A rollback journal prevents a
      // concurrent commit. In WAL mode a commit to either store makes its upgrade fail with
      // SQLITE_BUSY_SNAPSHOT, even if that writer put the same values back.
      db.exec("BEGIN")
      checkCursorSchema(db, "main")
      const present = !!db.prepare("SELECT 1 FROM main.agents WHERE agent_id = ?").get(agentId)
      requireCursor(!present || !!native, "Missing native checkpoints")
      requireCursor(present || !cooling, "Missing or conflicting index rows")
      await compare({ index, recovered, proof, path: native ? path : null, agentId, present, beforeMs: cooling?.beforeMs })
      if (cooling) checkScope(cooling, await cooling.records())
      // Upgrade the snapshots only after comparison. A writer that got there first forces a busy rollback.
      db.exec("UPDATE main.agents SET status = status WHERE 0")
      if (checkpoint) {
        // A restored checkpoint can still be in rollback-journal mode. Its read lock only
        // becomes exclusive at COMMIT. Finish a no-op transaction on its own connection so
        // busy readers veto the index write. Exclusive mode retains the lock until close.
        const mode = checkpoint.prepare("PRAGMA native.locking_mode = EXCLUSIVE").get()
        requireCursor(mode?.["locking_mode"] === "exclusive", "Busy checkpoint store")
        checkpoint.exec("UPDATE native.meta SET value = value WHERE 0; COMMIT")
      }
      requireCursor(verify() === true && isDeepStrictEqual(file(index), original) && isDeepStrictEqual(closedIndex(recovered), source) &&
        isDeepStrictEqual(closedStore(proof), staged) && (!native || isDeepStrictEqual(closedStore(path, true), native)), "Recovery changed")
      if (cooling) {
        requireCursor(deleteCursorSdkRows(db, agentId), "Missing index rows")
      } else {
        if (present) return { outcome: "present", bytes: 0 }
        restoreCursorRows(db)
        if (!native) {
          publish(proof, path)
          uncertain = true
        }
      }
      requireCursor(verify() === true && (!native || isDeepStrictEqual(closedStore(path, true), native)), "Recovery changed before commit")
      uncertain = true
      db.exec("COMMIT")
    } finally {
      // Closing rolls back an unfinished transaction and releases SQLite's file handles before unlink on Windows.
      try {
        db.close()
      } finally {
        checkpoint?.close()
      }
    }
    if (!cooling) return { outcome: "restored", bytes: native ? 0 : Number(staged.size) }
    requireCursor(native !== undefined && isDeepStrictEqual(closedStore(path), native), "Store changed after retiring index rows")
    unlinkSync(path)
    rmdirSync(dirname(path))
    return { outcome: "removed", bytes: Number(native.size) }
  } catch (error) {
    if (uncertain) throw new Error("Cursor recovery interrupted. Reconcile both stores before continuing.")
    return { outcome: "kept", reason: error instanceof UnsafeCursorRecovery ? error.message : "Busy or unreadable SDK records" }
  }
}

const Comparison = z.lazy(() => z.object({
  index: z.string(), recovered: z.string(), proof: z.string(), path: z.string().nullable(),
  agentId: z.string(), present: z.boolean(), beforeMs: z.number().optional(),
}))
type Comparison = z.infer<typeof Comparison>
const ComparisonReply = z.lazy(() => z.union([z.literal(true), z.string()]))

/** Only the owning thread can promote the snapshots, check the live proof and publish or remove anything. */
function compare(input: Comparison): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./cursor-sdk-cold.js", import.meta.url), {
      workerData: { cursorComparison: input },
      resourceLimits: { maxOldGenerationSizeMb: 96 },
    })
    let result: true | string | undefined
    worker.once("message", value => {
      const reply = ComparisonReply.safeParse(value)
      if (reply.success) result = reply.data
    })
    worker.once("error", () => { result = "Could not verify SDK records" })
    // Join even on failure. No reader can still hold the native file or the private stage.
    worker.once("exit", code => {
      if (code === 0 && result === true) resolve()
      else reject(new UnsafeCursorRecovery(result && result !== true ? result : "Could not verify SDK records"))
    })
  })
}

function compareRows({ index, recovered, proof, path, agentId, present, beforeMs }: Comparison): void {
  const db = new DatabaseSync(index, { readOnly: true, timeout: 0 })
  try {
    db.exec("PRAGMA trusted_schema = OFF")
    attach(db, recovered, "recovered")
    attach(db, proof, "proof")
    if (path) attach(db, path, "native")
    db.exec("BEGIN")
    checkCursorRecovery(db, agentId, beforeMs ?? Infinity)
    if (path) matchCursorRows(db, agentId, false)
    if (present) matchCursorRows(db, agentId, true)
    else requireCursor(!db.prepare("SELECT 1 FROM main.runs WHERE agent_id = ? OR run_id IN (SELECT run_id FROM recovered.runs) LIMIT 1").get(agentId)
      && !db.prepare("SELECT 1 FROM main.run_events WHERE run_id IN (SELECT run_id FROM recovered.runs) LIMIT 1").get(), "Missing or conflicting index rows")
    requireCursor(!db.prepare("SELECT 1 FROM main.agents WHERE active_run_id IN (SELECT run_id FROM recovered.runs) OR (agent_id != ? AND instr(metadata_json, ?) > 0) LIMIT 1").get(agentId, agentId), "Shared agent or run")
  } finally {
    db.close()
  }
  if (!path) {
    // Flush the verified file before the owner publishes its link.
    const descriptor = openSync(proof, "r+")
    try {
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
  }
}

if (parentPort) {
  const job = z.object({ cursorComparison: Comparison }).safeParse(workerData)
  if (job.success) {
    try {
      compareRows(job.data.cursorComparison)
      parentPort.postMessage(true)
    } catch (error) {
      parentPort.postMessage(error instanceof UnsafeCursorRecovery ? error.message : "Busy or unreadable SDK records")
    }
  }
}
