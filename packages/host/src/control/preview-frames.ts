import { randomBytes } from "node:crypto"
import { z } from "zod"
import { StoppableWorker } from "../base/worker-stop.js"
import { hostWarn } from "../base/host-log.js"
import type { CastSource, ScreencastTap } from "@mako/control-runtime/browser"
import type { CastBox } from "./preview-frames-cast.js"

/** A stream of the frame server: its name, the key its producer posts with, and the key a window reads with. */
export interface FrameStream {
  stream: string
  inKey: string
  outKey: string
  /** Where the frame server listens. */
  socket: string
}

const WorkerMessageSchema = z.lazy(() => z.union([
  z.object({ listening: z.literal(true) }),
  z.object({ failed: z.string() }),
  z.object({ answered: z.number(), ok: z.boolean() }),
  z.object({ lost: z.string() }),
]))
/** How long the frame server has to answer a cast's start or pause before the host goes on without it. */
const ORDER_MS = 6_000

/**
 * The host's frame server (`preview-frames-worker.ts`), started on a thread of its own at the first stream: a tab's
 * frames reach the windows that show them from where they're made (the Mako Browser extension's native host, or the
 * server's own screencast of a browser reached over its debugging port) without a turn of the host's thread, so a host
 * busy with other work no longer slows its previews. This side only opens, casts and ends streams; a preview that
 * stops (its turn ended, its grant revoked, its tab changed) ends its stream here at once.
 */
export class PreviewFrames {
  readonly socket: string
  #worker: StoppableWorker | undefined
  #ready: Promise<boolean> | undefined
  readonly #entry: URL
  #closed = false
  #orders = 0
  readonly #answers = new Map<number, (ok: boolean) => void>()
  /** What each casting stream does when its cast is lost, by stream. */
  readonly #lost = new Map<string, () => void>()

  constructor(socket: string, entry = new URL("./preview-frames-worker.js", import.meta.url)) {
    this.socket = socket
    this.#entry = entry
  }

  /** A new stream, or nothing when the server can't run (its socket refused, the host closing). */
  async open(): Promise<FrameStream | undefined> {
    if (this.#closed || !(await this.#start())) return undefined
    const key = () => randomBytes(24).toString("base64url")
    const opened = { stream: randomBytes(12).toString("base64url"), inKey: key(), outKey: key(), socket: this.socket }
    this.#worker?.postMessage({ kind: "open", stream: opened.stream, inKey: opened.inKey, outKey: opened.outKey })
    return opened
  }

  /** Ends a stream: its producer is cut off and its readers are told it ended. */
  close(stream: string): void {
    this.#lost.delete(stream)
    this.#worker?.postMessage({ kind: "close", stream })
  }

  /**
   * The frame server takes `source`'s frames into `stream` itself, with a screencast of its own at `box()` (the
   * viewers' box, read as it starts): for a tab of a browser reached over its debugging port, whose frames would
   * otherwise each take a turn of this thread. `lost` hears once if the browser connection or the tab goes while it
   * runs. Closing the stream ends it too.
   */
  cast(stream: string, source: CastSource, box: () => CastBox | undefined, lost: () => void): ScreencastTap {
    return {
      start: async () => {
        const ok = await this.#order({ kind: "cast", stream, endpoint: source.endpoint, targetId: source.targetId, box: box() })
        if (ok) this.#lost.set(stream, lost)
        return ok
      },
      pause: async () => {
        await this.#order({ kind: "pause", stream })
      },
      end: async () => {
        this.#lost.delete(stream)
        this.#worker?.postMessage({ kind: "uncast", stream })
      },
    }
  }

  /** A casting stream's viewers draw another size. */
  resize(stream: string, box: CastBox | undefined): void {
    this.#worker?.postMessage({ kind: "resize", stream, box })
  }

  #order(order: { kind: "cast"; stream: string; endpoint: string; targetId: string; box: CastBox | undefined } | { kind: "pause"; stream: string }): Promise<boolean> {
    const worker = this.#worker
    if (!worker) return Promise.resolve(false)
    const id = ++this.#orders
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => settle(false), ORDER_MS)
      timer.unref()
      const settle = (ok: boolean) => {
        clearTimeout(timer)
        this.#answers.delete(id)
        resolve(ok)
      }
      this.#answers.set(id, settle)
      worker.postMessage({ ...order, id })
    })
  }

  async stop(): Promise<void> {
    this.#closed = true
    const worker = this.#worker
    this.#worker = undefined
    await worker?.stop()
  }

  #start(): Promise<boolean> {
    this.#ready ??= new Promise<boolean>((resolve) => {
      const worker = new StoppableWorker(this.#entry, { workerData: { socket: this.socket } })
      this.#worker = worker
      worker.unref()
      const failed = (reason: string) => {
        hostWarn("control", "the preview frame server didn't start", { reason })
        this.#worker = undefined
        void worker.stop()
        resolve(false)
      }
      worker.once("error", (error) => failed(error.message))
      worker.once("exit", () => {
        if (this.#worker === worker) this.#worker = undefined
        this.#ready = undefined
        for (const settle of this.#answers.values()) settle(false)
        // Its casts went with it: their windows go back to the host's own reads.
        const lost = [...this.#lost.values()]
        this.#lost.clear()
        for (const each of lost) each()
      })
      worker.on("message", (message) => {
        const said = WorkerMessageSchema.safeParse(message)
        if (!said.success) return
        if ("answered" in said.data) return this.#answers.get(said.data.answered)?.(said.data.ok)
        if ("lost" in said.data) {
          const lost = this.#lost.get(said.data.lost)
          this.#lost.delete(said.data.lost)
          return lost?.()
        }
        if ("listening" in said.data) resolve(true)
        else failed(said.data.failed)
      })
    })
    return this.#ready
  }
}
