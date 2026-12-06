import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { hostWarn } from "../base/host-log.js"
import { StoppableWorker } from "../base/worker-stop.js"
import type { CatalogWrite, CatalogWriter } from "./snapshot-catalog.js"

const ReplySchema = z.lazy(() => z.union([
  z.object({ id: z.number(), before: z.number(), after: z.number() }),
  z.object({ id: z.number(), error: z.string() }),
]))

/**
 * The checkpoint catalog's writes, committed on a worker's own connection (`snapshot-catalog-worker.ts`) in the order
 * they're given, each answered once it's on the disk. Started at the first write; an idle writer holds nothing open
 * for the process, and one that ends fails only the writes it had, which their callers see as any failed write.
 */
export class SnapshotCatalogWriter implements CatalogWriter {
  readonly #path: string
  readonly #entry: URL
  readonly #asked = new Map<number, { resolve: (generations: { before: number; after: number }) => void; reject: (error: Error) => void }>()
  #worker: StoppableWorker | undefined
  #next = 0
  #closed = false

  constructor(path: string, entry = new URL("./snapshot-catalog-worker.js", import.meta.url)) {
    this.#path = path
    this.#entry = entry
  }

  write(write: CatalogWrite): Promise<{ before: number; after: number }> {
    if (this.#closed) return Promise.reject(new Error("The checkpoint catalog is closed."))
    const worker = this.#worker ?? this.#start()
    const id = (this.#next += 1)
    if (!this.#asked.size) worker.ref()
    return new Promise((resolve, reject) => {
      this.#asked.set(id, { resolve, reject })
      worker.postMessage({ id, statements: write.statements })
    })
  }

  /** What was given is written, then the worker ends. */
  async close(): Promise<void> {
    this.#closed = true
    await Promise.allSettled([...this.#asked.keys()].map((id) => new Promise<void>((resolve) => {
      const asked = this.#asked.get(id)
      if (!asked) return resolve()
      this.#asked.set(id, { resolve: (generations) => { asked.resolve(generations); resolve() }, reject: (error) => { asked.reject(error); resolve() } })
    })))
    await this.#worker?.stop().catch(() => undefined)
    this.#worker = undefined
  }

  #start(): StoppableWorker {
    const worker = new StoppableWorker(this.#entry, { workerData: { path: this.#path } })
    worker.on("message", (message) => {
      const reply = ReplySchema.safeParse(message)
      if (!reply.success) return
      const asked = this.#asked.get(reply.data.id)
      if (!asked) return
      this.#asked.delete(reply.data.id)
      if (!this.#asked.size) worker.unref()
      if ("error" in reply.data) asked.reject(new Error(`The checkpoint catalog couldn't be written: ${reply.data.error}`))
      else asked.resolve({ before: reply.data.before, after: reply.data.after })
    })
    const gone = (why: string) => {
      if (this.#worker === worker) this.#worker = undefined
      for (const [id, asked] of this.#asked) {
        this.#asked.delete(id)
        asked.reject(new Error(`The checkpoint catalog's writer ended: ${why}`))
      }
    }
    worker.on("error", (error) => {
      hostWarn("checkpoints", "the checkpoint catalog's writer failed", { error: errorMessage({ error }) })
      gone(errorMessage({ error }))
    })
    worker.on("exit", (code) => gone(`it exited with ${code}`))
    // Last: a "message" listener added after `unref` refs the worker's port again.
    worker.unref()
    this.#worker = worker
    return worker
  }
}
