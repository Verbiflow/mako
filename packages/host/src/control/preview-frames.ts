import { randomBytes } from "node:crypto"
import { z } from "zod"
import { StoppableWorker } from "../base/worker-stop.js"
import { hostWarn } from "../base/host-log.js"

/** A stream of the frame server: its name, the key its producer posts with, and the key a window reads with. */
export interface FrameStream {
  stream: string
  inKey: string
  outKey: string
  /** Where the frame server listens. */
  socket: string
}

const WorkerMessageSchema = z.union([z.object({ listening: z.literal(true) }), z.object({ failed: z.string() })])

/**
 * The host's frame server (`preview-frames-worker.ts`), started on a thread of its own at the first stream: a tab's
 * frames reach the windows that show them from where they're made (the Mako Browser extension's native host) without
 * a turn of the host's thread, so a host busy with other work no longer slows its previews. This side only opens and
 * ends streams; a preview that stops (its turn ended, its grant revoked, its tab changed) ends its stream here at once.
 */
export class PreviewFrames {
  readonly socket: string
  #worker: StoppableWorker | undefined
  #ready: Promise<boolean> | undefined
  readonly #entry: URL
  #closed = false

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
    this.#worker?.postMessage({ kind: "close", stream })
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
      })
      worker.on("message", (message) => {
        const said = WorkerMessageSchema.safeParse(message)
        if (!said.success) return
        if ("listening" in said.data) resolve(true)
        else failed(said.data.failed)
      })
    })
    return this.#ready
  }
}
