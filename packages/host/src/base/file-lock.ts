import { type BigIntStats, closeSync, constants, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { dirname } from "node:path"
import { z } from "zod"
import { hostStopping } from "./host-scope.js"
import { StoppableWorker } from "./worker-stop.js"

/**
 * Mako's one lock between processes: an exclusive SQLite transaction on a
 * database at `path`, created empty. SQLite holds it with the operating
 * system's file locks (`fcntl` here, `LockFileEx` on Windows), which the kernel
 * drops the moment the holder exits, however it exits, and which also exclude
 * a second connection in the same process. A stopped holder keeps it. Nothing
 * else (a pid, a start time, a file's age) says who holds it.
 *
 * The file, and the journal SQLite keeps beside it while the lock is held,
 * stay on disk: removing a lock file another process has open would let two
 * processes each lock a file of their own.
 *
 * The file is always empty, so bytes in it are damage, and every lock on it would fail for as long as they were there.
 * They're cut away in place (`beginLock`), which keeps it the one file every process locks. A link there is never
 * followed to do it: some locks are in the person's repository, which may bring one that leads to any file of theirs.
 */
const SQLITE_BUSY = 5
/** A damaged database, and a file that isn't one. */
const DAMAGED = z.lazy(() => z.object({ errcode: z.union([z.literal(11), z.literal(26)]) }))
const SQLITE_IOERR_READ = 266
/** How long a caller waits for another holder by default. */
const WAIT_MS = 30_000

interface FileLockOptions {
  waitMs?: number
}

export class FileLockBusyError extends Error {
  readonly path: string

  constructor(path: string) {
    super(`Another process holds ${path}`)
    this.path = path
  }
}

const busy = (cause: unknown) => cause instanceof Error && "errcode" in cause && cause.errcode === SQLITE_BUSY
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Empties the file at `path` and says whether it did. Only a file that reads as having no other name is emptied, through
 * the handle it was checked by: where the system can't refuse to follow a link as it opens (Windows), the file opened
 * must be the one that was there, and no link.
 *
 * On Linux a program on this machine that swaps hard links here as fast as it can may still win: for a moment, a file
 * whose link is being replaced opens by the old name with its count already at one. That gains it nothing. Git carries
 * no hard links, so no repository can do it, and a program that can make the link could already empty the file.
 */
function emptied(path: string): boolean {
  const own = (info: BigIntStats) => info.isFile() && info.nlink === 1n
  let fd: number | undefined
  try {
    const there = lstatSync(path, { bigint: true })
    if (!own(there)) return false
    fd = openSync(path, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    const opened = fstatSync(fd, { bigint: true })
    if (!own(opened) || opened.dev !== there.dev || opened.ino !== there.ino) return false
    ftruncateSync(fd)
    return true
  } catch {
    // The lock stays damaged, and its own error says so.
    return false
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/**
 * Takes the lock on `db`, open on Mako's own lock file at `path`. A holder is met before the file is read, so one that
 * reads as damaged has none, and is emptied.
 *
 * On Mac and Linux, closing any handle on a file drops every lock this process has on it. So if one thread empties a
 * file whose lock another thread of the same host holds, that lock is gone. Nothing locks one path from two threads
 * today (`FileLocks` has its paths to itself); keep it so.
 */
export function beginLock(db: DatabaseSync, path: string): void {
  try {
    db.exec("BEGIN EXCLUSIVE")
  } catch (cause) {
    if (!DAMAGED.safeParse(cause).success || !emptied(path)) throw cause
    db.exec("BEGIN EXCLUSIVE")
  }
}

function open(path: string, timeout: number): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true })
  return new DatabaseSync(path, { timeout })
}

// A Windows whole-file lock also covers the SQLite header read, before BEGIN can report
// SQLITE_BUSY. A byte read identifies that sharing violation without masking other I/O errors.
function lockedHeader(path: string): boolean {
  const fd = openSync(path, "r")
  try {
    readSync(fd, Buffer.alloc(1), 0, 1, 0)
    return false
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EBUSY") return true
    throw error
  } finally {
    closeSync(fd)
  }
}

/** Runs `work` holding the lock at `path`, waiting up to `waitMs` for another holder, polled so the event loop runs. */
export async function withFileLock<T>(
  path: string,
  work: () => Promise<T>,
  options: FileLockOptions & { wholeFileLock?: true } = {},
): Promise<T> {
  let db = options.wholeFileLock ? undefined : open(path, 0)
  let retriedRead = false
  try {
    const deadline = Date.now() + (options.waitMs ?? WAIT_MS)
    for (let delay = 5; ; delay = Math.min(delay * 2, 50)) {
      try {
        db ??= open(path, 0)
        // A whole-file lock is another program's file, which is never written.
        if (options.wholeFileLock) db.exec("BEGIN EXCLUSIVE")
        else beginLock(db, path)
        break
      } catch (cause) {
        if (db) {
          if (!busy(cause)) throw cause
        } else {
          if (!(cause instanceof Error && "errcode" in cause && cause.errcode === SQLITE_IOERR_READ)) throw cause
          if (!lockedHeader(path)) {
            // The holder may have released between SQLite's read and ours.
            if (retriedRead) throw cause
            retriedRead = true
            continue
          }
        }
        if (Date.now() > deadline) throw new FileLockBusyError(path)
        await sleep(delay)
      }
    }
    try {
      return await work()
    } finally {
      db.exec("ROLLBACK")
    }
  } finally {
    db?.close()
  }
}

// Two hosts in one process coordinate through SQLite just like separate processes.
// Standalone callers outside a host share a queue of their own.
const standalone = Object.freeze({})
const hostQueues = new WeakMap<object, Map<string, Set<() => void>>>()

/**
 * Queue bursts of account preparation in arrival order. Only the front of each
 * queue opens SQLite and polls other hosts. Every caller still takes the real
 * lock and reads fresh state, with one wait budget across both steps.
 */
export async function withQueuedFileLock<T>(path: string, work: () => Promise<T>, options: FileLockOptions = {}): Promise<T> {
  const waitMs = options.waitMs ?? WAIT_MS
  const deadline = Date.now() + waitMs
  const owner = hostStopping() ?? standalone
  let waiting = hostQueues.get(owner)
  if (!waiting) {
    waiting = new Map()
    hostQueues.set(owner, waiting)
  }
  const queue = waiting.get(path) ?? new Set<() => void>()
  if (waiting.has(path)) {
    if (waitMs <= 0) throw new FileLockBusyError(path)
    await new Promise<void>((resolve, reject) => {
      const enter = () => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        queue.delete(enter)
        reject(new FileLockBusyError(path))
      }, waitMs)
      queue.add(enter)
    })
  } else waiting.set(path, queue)

  try {
    return await withFileLock(path, work, { waitMs: deadline - Date.now() })
  } finally {
    const next = queue.values().next()
    if (next.done) waiting.delete(path)
    else {
      queue.delete(next.value)
      next.value()
    }
  }
}

/**
 * Runs the synchronous `work` holding the lock at `path`, waiting for another holder up to `waitMs` with the event
 * loop running. The lock is taken and dropped with no await between, so this process never holds it while its event
 * loop is free: a synchronous caller (`withFileLockSync`) can't meet this process as the holder, only another one,
 * and only for as long as `work` takes.
 */
export async function withFileLockBriefly<T>(path: string, work: () => T, options: FileLockOptions = {}): Promise<T> {
  const db = open(path, 0)
  try {
    const deadline = Date.now() + (options.waitMs ?? WAIT_MS)
    for (let delay = 5; ; delay = Math.min(delay * 2, 50)) {
      try {
        beginLock(db, path)
      } catch (cause) {
        if (!busy(cause)) throw cause
        if (Date.now() > deadline) throw new FileLockBusyError(path)
        await sleep(delay)
        continue
      }
      try {
        return work()
      } finally {
        db.exec("ROLLBACK")
      }
    }
  } finally {
    db.close()
  }
}

/** The same for a caller that can't wait asynchronously: SQLite's own busy wait blocks this thread for up to `waitMs`. */
export function withFileLockSync<T>(path: string, work: () => T, options: FileLockOptions = {}): T {
  const db = open(path, options.waitMs ?? WAIT_MS)
  try {
    try {
      beginLock(db, path)
    } catch (cause) {
      throw busy(cause) ? new FileLockBusyError(path) : cause
    }
    try {
      return work()
    } finally {
      db.exec("ROLLBACK")
    }
  } finally {
    db.close()
  }
}

const AnswerSchema = z.lazy(() => z.union([
  z.object({ id: z.number(), taken: z.boolean() }),
  z.object({ id: z.number(), released: z.literal(true) }),
  z.object({ id: z.number(), error: z.string() }),
]))
type Answer = z.infer<typeof AnswerSchema>

/**
 * `withFileLock`'s lock, taken and let go of on a thread of its own (`file-lock-worker.ts`): the same SQLite
 * transaction, which keeps out every other process and every other connection here, with its file opened, locked,
 * unlocked and closed off the host's thread. Taken at every launch of a harness whose account is chosen, those calls
 * held the host's thread 1.9 s of a person-scale bench's 285 s, 80 to 150 ms at a time with the disk busy (2026-12-04).
 * Its thread starts at the first lock and holds nothing open for the process while no ask is under way.
 */
export class FileLocks {
  readonly #entry: URL
  readonly #asked = new Map<number, { resolve: (answer: Answer) => void; reject: (error: Error) => void }>()
  #worker: StoppableWorker | undefined
  #next = 0

  constructor(entry = new URL("./file-lock-worker.js", import.meta.url)) {
    this.#entry = entry
  }

  /** Runs `work` holding the lock at `path`, waiting up to `waitMs` for another holder, as `withFileLock` does. */
  async with<T>(path: string, work: () => Promise<T>, options: FileLockOptions = {}): Promise<T> {
    const deadline = Date.now() + (options.waitMs ?? WAIT_MS)
    let held: number | undefined
    for (let delay = 5; held === undefined; delay = Math.min(delay * 2, 50)) {
      const id = (this.#next += 1)
      const answer = await this.#ask({ op: "take", id, path })
      if ("error" in answer) throw new Error(answer.error)
      if ("taken" in answer && answer.taken) held = id
      else if (Date.now() > deadline) throw new FileLockBusyError(path)
      else await sleep(delay)
    }
    try {
      return await work()
    } finally {
      await this.#ask({ op: "release", id: (this.#next += 1), held })
    }
  }

  /** Lets every lock go and ends the thread. */
  async stop(): Promise<void> {
    await this.#worker?.stop().catch(() => undefined)
    this.#worker = undefined
  }

  #ask(ask: { op: "take"; id: number; path: string } | { op: "release"; id: number; held: number }): Promise<Answer> {
    const worker = this.#worker ?? this.#start()
    if (!this.#asked.size) worker.ref()
    return new Promise((resolve, reject) => {
      this.#asked.set(ask.id, { resolve, reject })
      worker.postMessage(ask)
    })
  }

  #start(): StoppableWorker {
    const worker = new StoppableWorker(this.#entry, { workerData: { fileLocks: true } })
    worker.on("message", (message) => {
      const answer = AnswerSchema.safeParse(message)
      if (!answer.success) return
      const asked = this.#asked.get(answer.data.id)
      if (!asked) return
      this.#asked.delete(answer.data.id)
      if (!this.#asked.size) worker.unref()
      asked.resolve(answer.data)
    })
    const gone = (why: string) => {
      if (this.#worker === worker) this.#worker = undefined
      for (const [id, asked] of this.#asked) {
        this.#asked.delete(id)
        asked.reject(new Error(`The lock thread ended: ${why}`))
      }
    }
    worker.on("error", (error) => gone(error.message))
    worker.on("exit", (code) => gone(`it exited with ${code}`))
    // Last: a "message" listener added after `unref` refs the worker's port again.
    worker.unref()
    this.#worker = worker
    return worker
  }
}
