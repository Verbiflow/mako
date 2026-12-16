import { statSync } from "node:fs"
import { basename, dirname } from "node:path"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { hostWarn } from "../base/host-log.js"
import { StoppableWorker } from "../base/worker-stop.js"
import { storedRetirementState } from "./live-journal.js"

/** Whether a journal's conversation had settled as its file was last written, and when (`storedRetirementState`). */
export type RetirementState = ReturnType<typeof storedRetirementState>

/** How long a reader has for the journals it was given: past it, what it didn't read is asked again at the next look. */
const READ_MS = 60_000
/**
 * How long the reader waits for its next batch before it ends. The passes that ask look about once a minute while
 * Fins work, and a reader started for each read loaded its modules again every time.
 */
export const READER_REST_MS = 3 * 60_000
/** In the reader's worker data: this thread is the retirement reader. */
export const READER_DATA = "retirementReader"

/**
 * A journal file as a stat finds it: any commit to it, its log's or a checkpoint's, moves its log's or its own size or
 * time. Undefined when there's no file.
 */
export function journalSignature(path: string): string | undefined {
  const db = statSync(path, { throwIfNoEntry: false })
  if (!db) return undefined
  const wal = statSync(`${path}-wal`, { throwIfNoEntry: false })
  return `${db.ino}:${db.size}:${db.mtimeMs}:${wal?.size ? `${wal.size}:${wal.mtimeMs}` : "-"}`
}

/** A read's fields, as `readRetirement` returns them and the reader posts them, each with its batch. */
const readFields = () => ({ path: z.string(), state: z.object({ finished: z.boolean(), at: z.number() }).optional(), signature: z.string().optional(), error: z.string().optional() })
export type RetirementRead = z.infer<z.ZodObject<ReturnType<typeof readFields>>>
const PostSchema = z.lazy(() => z.union([z.object({ batch: z.number(), ...readFields() }), z.object({ batch: z.number(), done: z.literal(true) })]))
type ReaderPost = z.infer<typeof PostSchema>

/**
 * One journal's retirement state, read as `storedRetirementState` reads it, with the file's signature when the file
 * stood still through the read: one that moved under it is read again at its next look.
 */
export function readRetirement(path: string): RetirementRead {
  const before = journalSignature(path)
  let state: RetirementState
  let error: string | undefined
  try {
    state = storedRetirementState(dirname(path), basename(path, ".sqlite"))
  } catch (thrown) {
    error = errorMessage({ error: thrown })
  }
  const after = journalSignature(path)
  return { path, ...state && { state }, ...before !== undefined && before === after && { signature: after }, ...error !== undefined && { error } }
}

/**
 * Each journal's retirement state (`storedRetirementState`: whether its conversation had settled and when), kept with
 * the signature of the file it was read from and read off the host's thread. Opened and its requests scanned on the
 * thread for every Thread at each look, the person's 385 journals held it 5.5 to 6.6 s when the hourly cold pass
 * looked at every Thread, and up to 1.5 s in each of the scratch, worktree and collector passes (2026-12-03). A look
 * costs a stat of the file and its log now: a journal unchanged since it was read answers from memory; one not read
 * yet, or changed since, is unknown, which every pass takes as not settled (it keeps what it would have retired until
 * its next look), and is read on a worker thread with the others asked in the same turn. That thread lives while reads
 * come (`READER_REST_MS`), so a look a minute doesn't start one each time.
 */
export class JournalRetirements {
  readonly #read = new Map<string, { signature: string; state: RetirementState }>()
  readonly #asked = new Set<string>()
  readonly #entry: URL
  readonly #restMs: number
  #reading: Promise<void> | undefined
  #worker: StoppableWorker | undefined
  #resting: ReturnType<typeof setTimeout> | undefined
  #batches = 0
  /** What the batch under way does with the reader's next post. */
  #heard: ((post: ReaderPost) => void) | undefined
  #stopped = false
  /** Readers started, for a test: one while reads keep coming. */
  started = 0

  constructor(entry = new URL("./journal-retirement-worker.js", import.meta.url), restMs = READER_REST_MS) {
    this.#entry = entry
    this.#restMs = restMs
  }

  /** The journal at `path`'s state as last read, while the file hasn't changed; undefined (unknown) until it's read. */
  state(path: string): RetirementState {
    const signature = journalSignature(path)
    if (signature === undefined) {
      this.#read.delete(path)
      return undefined
    }
    const held = this.#read.get(path)
    if (held?.signature === signature) return held.state
    this.#ask(path)
    return undefined
  }

  /** Reads each of `paths` not read yet, ahead of the first look: as the host starts, before any pass looks. */
  warm(paths: Iterable<string>): void {
    for (const path of paths) this.state(path)
  }

  /** Once every journal asked for so far is read, or given up on. */
  async settled(): Promise<void> {
    while (this.#reading) await this.#reading
  }

  /** Ends the reader; nothing more is read. */
  async stop(): Promise<void> {
    this.#stopped = true
    this.#asked.clear()
    clearTimeout(this.#resting)
    await this.#worker?.stop().catch(() => undefined)
    await this.#reading?.catch(() => undefined)
  }

  #ask(path: string): void {
    if (this.#stopped) return
    this.#asked.add(path)
    this.#start()
  }

  #start(): void {
    if (this.#reading || this.#stopped || !this.#asked.size) return
    this.#reading = this.#drain().finally(() => {
      this.#reading = undefined
      this.#start()
    })
  }

  async #drain(): Promise<void> {
    // What a pass asks in one turn of the loop goes to one reader.
    await new Promise<void>((resolve) => setImmediate(resolve))
    while (this.#asked.size && !this.#stopped) {
      const paths = [...this.#asked]
      this.#asked.clear()
      for (const read of await this.#readOn(paths))
        if (read.signature !== undefined) this.#read.set(read.path, { signature: read.signature, state: read.state })
    }
  }

  #readOn(paths: readonly string[]): Promise<RetirementRead[]> {
    const worker = this.#reader()
    const batch = this.#batches += 1
    clearTimeout(this.#resting)
    // Referenced while it reads: a read under way holds the process until its answer comes.
    worker.ref()
    return new Promise((resolve) => {
      const read: RetirementRead[] = []
      let settled = false
      const finish = (failed: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(late)
        if (this.#heard === heard) this.#heard = undefined
        worker.off("exit", exited)
        if (failed) this.#end(worker)
        else this.#rest(worker)
        resolve(read)
      }
      const late = setTimeout(() => {
        hostWarn("journal", "a journal retirement reader took too long; the rest are read at their next look", { read: read.length, of: paths.length })
        finish(true)
      }, READ_MS)
      late.unref?.()
      const heard = (post: ReaderPost) => {
        if (post.batch !== batch) return
        if ("done" in post) return finish(false)
        read.push(post)
      }
      // A reader that fails says so (`#reader`'s error) and then exits.
      const exited = () => finish(true)
      this.#heard = heard
      worker.once("exit", exited)
      try { worker.postMessage({ batch, paths: [...paths] }) }
      catch (error) {
        hostWarn("journal", "a journal retirement reader couldn't be asked; the rest are read at their next look", { error: errorMessage({ error }) })
        finish(true)
      }
    })
  }

  /** The reader, started if none is running. */
  #reader(): StoppableWorker {
    if (this.#worker) return this.#worker
    const worker = this.#worker = new StoppableWorker(this.#entry, { workerData: { [READER_DATA]: true } })
    this.started += 1
    worker.on("message", (message) => {
      const post = PostSchema.safeParse(message)
      if (post.success) this.#heard?.(post.data)
    })
    worker.on("error", (error) => {
      hostWarn("journal", "a journal retirement reader failed; the rest are read at their next look", { error: errorMessage({ error }) })
    })
    worker.once("exit", () => { if (this.#worker === worker) this.#worker = undefined })
    return worker
  }

  /** Between batches the reader holds nothing up, and ends once none has come for `READER_REST_MS`. */
  #rest(worker: StoppableWorker): void {
    if (this.#worker !== worker) return
    worker.unref()
    this.#resting = setTimeout(() => this.#end(worker), this.#restMs)
    this.#resting.unref?.()
  }

  #end(worker: StoppableWorker): void {
    if (this.#worker === worker) this.#worker = undefined
    clearTimeout(this.#resting)
    void worker.stop().catch(() => undefined)
  }
}
