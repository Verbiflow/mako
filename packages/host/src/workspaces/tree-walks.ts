import type { FootprintRoots } from "./thread-footprints.js"
import { Worker } from "node:worker_threads"
import { z } from "zod"
import { workerLimits } from "../base/worker-limits.js"

/** A walk's worker ends after this long with nothing asked; the next walk starts another. */
const IDLE_MS = 30_000

const ReplySchema = z.lazy(() => z.union([
  z.object({ id: z.number(), ok: z.literal(true), value: z.unknown() }),
  z.object({ id: z.number(), ok: z.literal(false), error: z.string() }),
]))
const CheckoutWalkSchema = z.lazy(() => z.object({
  packages: z.array(z.object({ path: z.string(), device: z.number(), inode: z.number() })),
  outside: z.boolean(),
  recent: z.boolean(),
  markerText: z.string().optional(),
  stopped: z.string().optional(),
}))

const FingerprintSchema = z.lazy(() => z.string())
const AllocatedSchema = z.lazy(() => z.number())
const FootprintSchema = z.lazy(() => z.object({
  bytes: z.number(), parts: z.object({ scratch: z.number(), data: z.number(), worktree: z.number() }),
  largest: z.array(z.object({ path: z.string(), bytes: z.number() })).max(3),
  sharing: z.object({ covered: z.number(), privateBytes: z.number() }).optional(),
  incremental: z.number().optional(), stamp: z.string().optional(), partial: z.boolean(), logical: z.number(), lengths: z.boolean(),
}))
export type MeasuredFootprint = z.infer<typeof FootprintSchema>
const FolderFactsSchema = z.lazy(() => z.array(z.object({
  real: z.string().nullable(),
  keep: z.boolean(),
  parts: z.array(z.union([z.object({ entry: z.string(), newest: z.number(), walked: z.boolean() }), z.object({ error: z.string() })])),
})))

/**
 * What the app-data pass reads of each folder (`tree-walk-worker.ts`): its real path (`null` unreadable), whether it
 * holds `.keep`, and for each part its own entry and newest write, or why that couldn't be read. `walked` says the
 * part was read now rather than taken from what was saved.
 */
export type FolderFacts = z.infer<typeof FolderFactsSchema>[number]

/** A folder to read: its parts, each with the newest write saved for it and the entry it was saved for, if any. */
export interface FolderAsk {
  path: string
  parts: { path: string; saved?: { entry: string; newest: number } }[]
}

/**
 * What a walk of a checkout found (`tree-walk-worker.ts`): its installed package folders, whether anything but Mako's
 * project file lies outside its repositories, that file's text if it's there, whether a file changed since the cutoff,
 * and, when the walk stopped early, why. What it found before it stopped is kept.
 */
export type CheckoutWalk = z.infer<typeof CheckoutWalkSchema>

/** A checkout to walk: its folder, its repositories, where Mako's project file would be, and what counts as recent. */
interface CheckoutWalkJob {
  path: string
  members: string[]
  marker: string
  markerMaxBytes: number
  cutoff: number
  limit: number
}

type Reply = z.infer<typeof ReplySchema>
/** A walk asked and not yet answered: what reads its reply, and what fails it. */
interface Asked {
  answer(reply: Reply): void
  fail(error: Error): void
}

type Job =
  | { kind: "cache"; path: string }
  | { kind: "scratch"; path: string }
  | { kind: "folders"; folders: FolderAsk[]; limit: number }
  | { kind: "allocated"; paths: string[] }
  | { kind: "footprint"; roots: FootprintRoots }
  | ({ kind: "checkout" } & CheckoutWalkJob)

/**
 * The retention passes' tree walks, run on a worker so the host's main thread only reads their answers: on
 * 2026-12-19 they were about 31 s of its CPU across 425 s of profiles. One worker serves every pass while walks are
 * asked, and ends once none has been for `IDLE_MS`.
 */
export class TreeWalks {
  readonly #entry: URL
  readonly #asked = new Map<number, Asked>()
  #worker: Worker | undefined
  #idle: NodeJS.Timeout | undefined
  #next = 0

  constructor(entry = new URL("./tree-walk-worker.js", import.meta.url)) { this.#entry = entry }

  async cache(path: string): Promise<MeasuredFootprint> {
    return this.#ask({ kind: "cache", path }, FootprintSchema)
  }

  async scratchFingerprint(path: string): Promise<string> {
    return this.#ask({ kind: "scratch", path }, FingerprintSchema)
  }

  /** Each folder's facts in order, reading at most `limit` entries of each part for its newest write. */
  async folders(folders: FolderAsk[], limit: number): Promise<FolderFacts[]> {
    return this.#ask({ kind: "folders", folders, limit }, FolderFactsSchema)
  }

  /** Allocated bytes of the trees at `paths`, as `du` counts them; links are not followed. */
  async allocatedBytes(paths: readonly string[]): Promise<number> {
    return this.#ask({ kind: "allocated", paths: [...paths] }, AllocatedSchema)
  }

  /** All of one Thread's roots together so a file linked between them counts once. */
  async footprint(roots: FootprintRoots): Promise<MeasuredFootprint> {
    return this.#ask({ kind: "footprint", roots }, FootprintSchema)
  }

  async checkout(job: CheckoutWalkJob): Promise<CheckoutWalk> {
    return this.#ask({ kind: "checkout", ...job }, CheckoutWalkSchema)
  }

  /** Ends the worker; walks still asked fail. */
  async close(): Promise<void> {
    const worker = this.#worker
    this.#worker = undefined
    clearTimeout(this.#idle)
    this.#fail(new Error("Tree walks were stopped."))
    await worker?.terminate()
  }

  #ask<T>(job: Job, schema: z.ZodType<T>): Promise<T> {
    const worker = this.#worker ?? this.#start()
    clearTimeout(this.#idle)
    worker.ref()
    const id = ++this.#next
    return new Promise<T>((resolve, reject) => {
      this.#asked.set(id, {
        answer: (reply) => {
          if (!reply.ok) return reject(new Error(reply.error))
          const value = schema.safeParse(reply.value)
          if (value.success) resolve(value.data)
          else reject(new Error("A tree walk's answer couldn't be read."))
        },
        fail: reject,
      })
      worker.postMessage({ id, job })
    })
  }

  #start(): Worker {
    const worker = new Worker(this.#entry, { resourceLimits: workerLimits({ maxOldGenerationSizeMb: 64 }) })
    this.#worker = worker
    worker.on("message", (message) => {
      const reply = ReplySchema.parse(message)
      const asked = this.#asked.get(reply.id)
      this.#asked.delete(reply.id)
      asked?.answer(reply)
      if (!this.#asked.size) this.#rest(worker)
    })
    worker.once("error", (error) => this.#ended(worker, error))
    worker.once("exit", (code) => this.#ended(worker, new Error(`The tree walk worker exited with ${code}.`)))
    return worker
  }

  /** Nothing asked: the worker no longer holds the host open, and ends if nothing is asked soon. */
  #rest(worker: Worker): void {
    worker.unref()
    clearTimeout(this.#idle)
    this.#idle = setTimeout(() => {
      if (this.#worker !== worker || this.#asked.size) return
      this.#worker = undefined
      void worker.terminate()
    }, IDLE_MS)
    this.#idle.unref()
  }

  #ended(worker: Worker, error: Error): void {
    if (this.#worker !== worker) return
    this.#worker = undefined
    clearTimeout(this.#idle)
    this.#fail(error)
  }

  #fail(error: Error): void {
    for (const asked of this.#asked.values()) asked.fail(error)
    this.#asked.clear()
  }
}
