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
 * A journal file as a stat finds it: any commit to it, its log's or a checkpoint's, moves its log's or its own size or
 * time. Undefined when there's no file.
 */
export function journalSignature(path: string): string | undefined {
  const db = statSync(path, { throwIfNoEntry: false })
  if (!db) return undefined
  const wal = statSync(`${path}-wal`, { throwIfNoEntry: false })
  return `${db.ino}:${db.size}:${db.mtimeMs}:${wal ? `${wal.size}:${wal.mtimeMs}` : "-"}`
}

const ReadSchema = z.lazy(() => z.object({ path: z.string(), state: z.object({ finished: z.boolean(), at: z.number() }).optional(), signature: z.string().optional(), error: z.string().optional() }))
export type RetirementRead = z.infer<typeof ReadSchema>
const PostSchema = z.lazy(() => z.union([ReadSchema, z.object({ done: z.literal(true) })]))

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
 * its next look), and is read on a worker thread with the others asked in the same turn.
 */
export class JournalRetirements {
  readonly #read = new Map<string, { signature: string; state: RetirementState }>()
  readonly #asked = new Set<string>()
  readonly #entry: URL
  #reading: Promise<void> | undefined
  #worker: StoppableWorker | undefined
  #stopped = false

  constructor(entry = new URL("./journal-retirement-worker.js", import.meta.url)) {
    this.#entry = entry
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
    return new Promise((resolve) => {
      const read: RetirementRead[] = []
      let settled = false
      const worker = this.#worker = new StoppableWorker(this.#entry, { workerData: { paths: [...paths] } })
      const finish = () => {
        if (settled) return
        settled = true
        clearTimeout(late)
        if (this.#worker === worker) this.#worker = undefined
        void worker.stop().catch(() => undefined)
        resolve(read)
      }
      const late = setTimeout(() => {
        hostWarn("journal", "a journal retirement reader took too long; the rest are read at their next look", { read: read.length, of: paths.length })
        finish()
      }, READ_MS)
      late.unref?.()
      worker.on("message", (message) => {
        const post = PostSchema.safeParse(message)
        if (!post.success) return
        if ("done" in post.data) return finish()
        read.push(post.data)
      })
      worker.once("error", (error) => {
        hostWarn("journal", "a journal retirement reader failed; the rest are read at their next look", { error: errorMessage({ error }) })
        finish()
      })
      // Referenced: a read under way holds the process until its answer comes, and the reader ends with its read.
      worker.once("exit", finish)
    })
  }
}
