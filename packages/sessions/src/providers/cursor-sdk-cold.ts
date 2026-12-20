import { closeSync, fsyncSync, openSync, linkSync, lstatSync, mkdirSync, readdirSync, rmdirSync, unlinkSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { parentPort, Worker, workerData } from "node:worker_threads"
import { z } from "zod"
import { SLICE_MS } from "../slices.js"
import type { SessionRecords } from "../harness-records.js"
import type { NativeStores } from "../read-only-sqlite.js"
import { cursorSdkIndexRecords, deleteCursorSdkRows } from "./cursor-sdk-index.js"
import { cursorSdkIndexPath, cursorSdkStorePath } from "./cursor-sdk-paths.js"
import { checkCursorRecovery, checkCursorSchema, matchCursorRows, requireCursor, restoreCursorRows, UnsafeCursorRecovery } from "./cursor-sdk-recovery.js"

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
  /** Refresh native child membership after comparison and before the checkpoint lock. */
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

function file(path: string, allowEmpty = false, links = 1n) {
  const info = lstatSync(path, { bigint: true })
  requireCursor(info.isFile() && info.nlink === links && (allowEmpty || info.size > 0n), "Unsafe database path")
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
    const original = file(index)
    sidecars(index)
    requireCursor(original.dev !== source.dev || original.ino !== source.ino, "Shared index")
    const native = exists(path) ? closedStore(path, true) : undefined
    if (cooling) requireCursor(native !== undefined && Number(native.written) / 1e6 < cooling.beforeMs, "Missing or recent store")
    // Watch commits made before the worker opens its snapshot, including a write
    // that restores the same values. The worker holds both read snapshots
    // when this reader closes. Only those snapshots may become writers.
    const watcher = stores.open(index, { timeout: 0 })
    try {
      watcher.exec("PRAGMA trusted_schema = OFF")
      const version = dataVersion(watcher, "main")
      if (native) attach(watcher, path, "native")
      const nativeVersion = native && dataVersion(watcher, "native")
      checkCursorSchema(watcher, "main")
      const present = !!watcher.prepare("SELECT 1 FROM agents WHERE agent_id = ?").get(agentId)
      requireCursor(!present || !!native, "Missing native checkpoints")
      requireCursor(present || !cooling, "Missing or conflicting index rows")
      const checkFiles = () => {
        const live = file(index)
        requireCursor(live.dev === original.dev && live.ino === original.ino &&
          isDeepStrictEqual(closedIndex(recovered), source) && isDeepStrictEqual(closedStore(proof), staged) &&
          (!native || isDeepStrictEqual(closedStore(path, true), native)), "Recovery changed")
      }
      const checkPublished = () => {
        const linked = file(path, false, 2n)
        requireCursor(linked.dev === staged.dev && linked.ino === staged.ino && linked.size === staged.size &&
          linked.written === staged.written && isDeepStrictEqual(readdirSync(dirname(path)), ["store.db"]), "Published store changed")
      }
      await transact({ index, recovered, proof, path, native: !!native, agentId, present, beforeMs: cooling?.beforeMs }, {
        async scope() {
          if (cooling) checkScope(cooling, await cooling.records())
          requireCursor(version === dataVersion(watcher, "main") && isDeepStrictEqual(file(index), original) &&
            (!native || nativeVersion === dataVersion(watcher, "native")), "SDK changed")
          watcher.close()
        },
        locked() {
          requireCursor(verify() === true, "Recovery changed")
          checkFiles()
        },
        commit(grant) {
          if (!native) {
            requireCursor(verify() === true, "Recovery changed before publication")
            checkFiles()
            publish(proof, path)
            uncertain = true
          }
          requireCursor(verify() === true, "Recovery changed before commit")
          if (native) checkFiles()
          else checkPublished()
          grant()
          uncertain = true
        },
        committed() {
          // A hold acquired during durability must still prevent checkpoint removal.
          const live = file(index)
          requireCursor(live.dev === original.dev && live.ino === original.ino && verify() === true, "Recovery changed after commit")
          if (native) checkFiles()
          else checkPublished()
        },
      })
      if (cooling && native) return { outcome: "removed", bytes: Number(native.size) }
      return { outcome: present ? "present" : "restored", bytes: native ? 0 : Number(staged.size) }
    } finally {
      if (watcher.isOpen) watcher.close()
    }
  } catch (error) {
    if (uncertain) throw new Error("Cursor recovery interrupted. Reconcile both stores before continuing.")
    return { outcome: "kept", reason: error instanceof UnsafeCursorRecovery ? error.message : "Busy or unreadable SDK records" }
  }
}

function dataVersion(db: DatabaseSync, name: "main" | "native") {
  const version = db.prepare(`PRAGMA ${name}.data_version`).get()?.["data_version"]
  requireCursor(version !== undefined, "Missing index version")
  return version
}

const Transaction = z.lazy(() => z.object({
  index: z.string(), recovered: z.string(), proof: z.string(), path: z.string(), native: z.boolean(),
  agentId: z.string(), present: z.boolean(), beforeMs: z.number().optional(),
}))
type Transaction = z.infer<typeof Transaction>
const Reply = z.lazy(() => z.union([
  z.object({ step: z.enum(["scope", "locked", "commit", "committed"]), cell: z.instanceof(SharedArrayBuffer) }),
  z.object({ error: z.string() }),
  z.literal("done"),
]))

interface Guards {
  scope(): Promise<void>
  locked(): void
  commit(grant: () => void): void
  committed(): void
}

const WAITING = 0
const GRANTED = 1
const CLAIMED = 2
const DENIED = -1

function signal(cell: Int32Array, value: number): void {
  Atomics.store(cell, 0, value)
  Atomics.notify(cell, 0)
}

/**
 * No turn of the daemon may run between the live check and the worker claiming
 * COMMIT or removal. Only wait for the claim, never for SQLite or the disk. If the worker is
 * descheduled for a full slice, revoke an unclaimed grant before yielding.
 */
function grantNow(cell: Int32Array): void {
  signal(cell, GRANTED)
  Atomics.wait(cell, 0, GRANTED, SLICE_MS)
  requireCursor(Atomics.compareExchange(cell, 0, GRANTED, DENIED) === CLAIMED, "Authorization was not claimed")
}

function transact(input: Transaction, guards: Guards): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./cursor-sdk-cold.js", import.meta.url), {
      workerData: { cursorIndexTransaction: input },
      // A young generation of its own size: in the host, a worker naming none gets V8's, up to 128 MB (`workerLimits`).
      resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 4 },
    })
    let failure: Error | undefined
    let done = false
    let handling = Promise.resolve()
    worker.on("message", value => {
      handling = handling.then(async () => {
        const reply = Reply.parse(value)
        if (reply === "done") {
          done = true
          return
        }
        if ("error" in reply) {
          failure ??= new UnsafeCursorRecovery(reply.error)
          return
        }
        const cell = new Int32Array(reply.cell)
        try {
          if (reply.step === "commit") {
            guards.commit(() => grantNow(cell))
            return
          }
          if (reply.step === "committed") {
            guards.committed()
            grantNow(cell)
            return
          }
          if (reply.step === "scope") await guards.scope()
          else guards.locked()
          signal(cell, GRANTED)
        } catch (error) {
          failure = error instanceof Error ? error : new Error("Guard failed")
          signal(cell, DENIED)
        }
      }).catch(() => {
        failure = new Error("Invalid transaction reply")
        void worker.terminate()
      })
    })
    worker.once("error", error => { failure = error })
    // Join on every path. A lost success reply after publication or commit is
    // uncertain. Never retry a write or dispose of a stage still in use.
    worker.once("exit", code => {
      void handling.then(() => {
        if (code === 0 && done && !failure) resolve()
        else reject(failure ?? new Error("Cursor transaction interrupted"))
      })
    })
  })
}

function authorize(step: "scope" | "locked" | "commit" | "committed"): void {
  const cell = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
  parentPort?.postMessage({ step, cell: cell.buffer })
  Atomics.wait(cell, 0, WAITING)
  requireCursor(Atomics.compareExchange(cell, 0, GRANTED, CLAIMED) === GRANTED, "Recovery refused")
  Atomics.notify(cell, 0)
}

function writeIndex({ index, recovered, proof, path, native, agentId, present, beforeMs }: Transaction): void {
  const original = native ? closedStore(path, true) : undefined
  const url = pathToFileURL(index)
  url.searchParams.set("mode", "rw")
  const db = new DatabaseSync(url, { timeout: 0 })
  let checkpoint: DatabaseSync | undefined
  try {
    db.exec("PRAGMA trusted_schema = OFF; PRAGMA main.secure_delete = ON; PRAGMA main.synchronous = FULL")
    attach(db, recovered, "recovered")
    attach(db, proof, "proof")
    db.exec("BEGIN")
    checkCursorSchema(db, "main")
    checkCursorRecovery(db, agentId, beforeMs ?? Infinity)
    if (!native) {
      requireCursor(!present && beforeMs === undefined, "Missing native checkpoints")
      const descriptor = openSync(proof, "r+")
      try {
        fsyncSync(descriptor)
      } finally {
        closeSync(descriptor)
      }
    }
    checkpoint = new DatabaseSync(":memory:", { timeout: 0 })
    checkpoint.exec("PRAGMA trusted_schema = OFF")
    attach(checkpoint, native ? path : proof, "native", true)
    if (native) attach(checkpoint, proof, "proof")
    checkpoint.exec("BEGIN")
    checkCursorSchema(checkpoint, "native")
    if (native) matchCursorRows(checkpoint, agentId, false)
    if (present) matchCursorRows(db, agentId, true)
    else requireCursor(!db.prepare("SELECT 1 FROM main.runs WHERE agent_id = ? OR run_id IN (SELECT run_id FROM recovered.runs) LIMIT 1").get(agentId)
      && !db.prepare("SELECT 1 FROM main.run_events WHERE run_id IN (SELECT run_id FROM recovered.runs) LIMIT 1").get(), "Missing or conflicting index rows")
    requireCursor(!db.prepare("SELECT 1 FROM main.agents WHERE active_run_id IN (SELECT run_id FROM recovered.runs) OR (agent_id != ? AND instr(metadata_json, ?) > 0) LIMIT 1").get(agentId, agentId), "Shared agent or run")
    // Upgrade both read snapshots after the owner's last child scan. A competing
    // WAL commit makes an upgrade fail even if the writer put the same bytes back.
    authorize("scope")
    db.exec("UPDATE main.agents SET status = status WHERE 0")
    // A rollback-journal checkpoint only takes its exclusive lock at COMMIT.
    // This no-op transaction holds it through publication and durable index commit.
    const mode = checkpoint.prepare("PRAGMA native.locking_mode = EXCLUSIVE").get()
    requireCursor(mode?.["locking_mode"] === "exclusive", "Busy checkpoint store")
    checkpoint.exec("UPDATE native.meta SET value = value WHERE 0; COMMIT")
    authorize("locked")
    if (beforeMs !== undefined) requireCursor(deleteCursorSdkRows(db, agentId), "Missing index rows")
    else if (!present) restoreCursorRows(db)
    else return
    const version = dataVersion(db, "main")
    const commit = db.prepare("COMMIT")
    authorize("commit")
    commit.run()
    // COMMIT drops the index write lock. Reacquire it and exclude an intervening
    // writer before the final live check. Only this lock holder can remove the file.
    db.exec("BEGIN IMMEDIATE")
    requireCursor(dataVersion(db, "main") === version, "Index changed after commit")
    authorize("committed")
    if (beforeMs !== undefined) {
      checkpoint.close()
      checkpoint = undefined
      requireCursor(original !== undefined && isDeepStrictEqual(closedStore(path), original), "Store changed after retiring index rows")
      unlinkSync(path)
      rmdirSync(dirname(path))
    }
  } finally {
    try {
      checkpoint?.close()
    } finally {
      db.close()
    }
  }
}

if (parentPort) {
  const job = z.object({ cursorIndexTransaction: Transaction }).safeParse(workerData)
  if (job.success) {
    try {
      writeIndex(job.data.cursorIndexTransaction)
      parentPort.postMessage("done")
    } catch (error) {
      parentPort.postMessage({ error: error instanceof UnsafeCursorRecovery ? error.message : "Busy or unreadable SDK records" })
    }
  }
}
