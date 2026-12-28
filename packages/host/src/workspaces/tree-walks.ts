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

const AllocatedSchema = z.lazy(() => z.number())
const FootprintSchema = z.lazy(() => z.object({
  bytes: z.number(), parts: z.object({ scratch: z.number(), data: z.number(), worktree: z.number() }),
  largest: z.array(z.object({ path: z.string(), bytes: z.number() })).max(3),
  sharing: z.object({ covered: z.number(), privateBytes: z.number() }).optional(),
  partial: z.boolean(), logical: z.number(), lengths: z.boolean(),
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

const CacheSizeSchema = z.lazy(() => z.object({ bytes: z.number(), nestedGit: z.boolean(), stopped: z.string().optional() }))
/** What removing a build cache frees, whether a repository is inside it, and why its walk stopped early, if it did. */
export type CacheSize = z.infer<typeof CacheSizeSchema>
/** What the folder a cache walk measures is: asked of every caller, so none passes over a clone by default. */
export interface CacheWalk {
  /** It holds a cache directory tag now (`cacheTagged`), as a Cargo target does; installed packages don't. */
  tagged: boolean
  /** Folders inside it whose files share their blocks with a store elsewhere (pnpm's), so free nothing. */
  shared?: readonly string[]
}
const TaggedSchema = z.lazy(() => z.object({ tagged: z.array(z.string()), repositories: z.array(z.string()), stopped: z.string().optional() }))
/** The folders a tool tagged as its cache under a root, and the repositories there, each walked no further. */
export type TaggedFolders = z.infer<typeof TaggedSchema>

type Reply = z.infer<typeof ReplySchema>
/** A walk asked and not yet answered: what reads its reply, and what fails it. */
interface Asked {
  answer(reply: Reply): void
  fail(error: Error): void
}

type Job =
  | { kind: "folders"; folders: FolderAsk[]; limit: number }
  | { kind: "allocated"; paths: string[] }
  | { kind: "footprint"; roots: FootprintRoots }
  | ({ kind: "checkout" } & CheckoutWalkJob)
  | { kind: "cache"; path: string; limit: number; tagged: boolean; shared?: string[] }
  | { kind: "tagged"; path: string; depth: number; limit: number }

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

  /**
   * What removing the folder at `path` frees, a file with another name, or one in a folder of `of.shared`, counted as
   * nothing, reading at most `limit` entries. Only in a folder its tool tagged as a cache (`of.tagged`) is a build
   * script's clone in its output folder passed over (`build-script-output.ts`); anywhere else every `.git` keeps the
   * folder.
   */
  async cacheSize(path: string, limit: number, of: CacheWalk): Promise<CacheSize> {
    return this.#ask({ kind: "cache", path, limit, tagged: of.tagged, ...of.shared?.length && { shared: [...of.shared] } }, CacheSizeSchema)
  }

  /** The tagged cache folders and the repositories under `path`, to `depth` folders down, reading at most `limit`. */
  async taggedFolders(path: string, depth: number, limit: number): Promise<TaggedFolders> {
    return this.#ask({ kind: "tagged", path, depth, limit }, TaggedSchema)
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
