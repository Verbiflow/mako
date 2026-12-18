import { Worker } from "node:worker_threads"
import { z } from "zod"
import { recordingEncoder } from "./recording-encoder-process.js"
import { helperComposition, type HelperComposition } from "./video-helper-composite.js"
import type { RecordingRender } from "./recording-render.js"

const resultSchema = z.lazy(() => z.object({
  path: z.string(),
  durationMs: z.number().positive(),
  retainedFrames: z.number().int().positive().optional(),
  error: z.string().optional(),
}))
const replySchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ready") }),
  z.object({ kind: z.literal("initialized"), id: z.number().int() }),
  z.object({
    kind: z.literal("written"),
    id: z.number().int(),
    renderMs: z.number().nonnegative(),
    pipeMs: z.number().nonnegative(),
  }),
  z.object({
    kind: z.literal("failed"),
    reason: z.string(),
    id: z.number().int().optional(),
  }),
  z.object({
    kind: z.literal("finished"),
    id: z.number().int(),
    result: resultSchema,
  }),
]))
type Reply = z.infer<typeof replySchema>

/** Two bounded frame requests let rendering overlap pipe consumption. Repeats
 * reuse immutable pixels in the worker; acknowledgments still mean pipe admission. */
export class RecordingEncoder {
  private readonly worker: Worker
  private startupResolve!: () => void
  private startupReject!: (error: Error) => void
  readonly ready: Promise<void>
  private readonly composition: Promise<HelperComposition | undefined>
  private readonly workerReady = new Promise<void>((resolve, reject) => {
    this.startupResolve = resolve
    this.startupReject = reject
  })
  private readonly pending = new Map<
    number,
    {
      kind: "frame" | "initialize" | "finish"
      resolve: (reply: Reply) => void
      reject: (error: Error) => void
    }
  >()
  private nextId = 0
  private failure?: string
  private finishing?: Promise<z.infer<typeof resultSchema>>
  private ended = false
  private terminating = false

  constructor(directory: string, failed: (reason: string) => void) {
    // A cold helper probe took hundreds of milliseconds under load. Run it alongside worker startup,
    // before capture starts, so it cannot hold the first picture on screen.
    this.composition = helperComposition(recordingEncoder())
    this.ready = Promise.all([this.workerReady, this.composition]).then(() => {})
    // Source tests must not silently pick up a stale compiled worker from a
    // previous build. Shipped JS requires its matching packaged JS sidecar.
    const worker = new URL(
      import.meta.url.endsWith(".ts")
        ? "./recording-encoder-worker.ts"
        : "./recording-encoder-worker.js",
      import.meta.url
    )
    this.worker = new Worker(worker, {
      workerData: { directory },
      // A public SDK may be called from `node --input-type=module`/stdin.
      // That flag cannot be inherited by a file-backed worker. Compiled workers
      // need no caller flags; source tests retain their TypeScript loader.
      execArgv: import.meta.url.endsWith(".ts")
        ? process.execArgv.filter(
            (arg, index, args) =>
              arg !== "--input-type" &&
              !arg.startsWith("--input-type=") &&
              args[index - 1] !== "--input-type"
          )
        : [],
      resourceLimits: { maxOldGenerationSizeMb: 64 },
    })
    const startupTimeout = setTimeout(() => {
      this.startupReject(new Error("Video worker startup timed out"))
      this.terminating = true
      void this.worker.terminate()
    }, 5000)
    void this.workerReady.then(
      () => clearTimeout(startupTimeout),
      () => clearTimeout(startupTimeout)
    )
    const notify = (reason: string) => {
      if (this.failure) return
      this.failure = reason
      failed(reason)
    }
    const fail = (reason: string) => {
      this.startupReject(new Error(reason))
      for (const request of this.pending.values())
        request.reject(new Error(reason))
      this.pending.clear()
      notify(reason)
    }
    this.worker.on("message", (input) => {
      const reply = replySchema.safeParse(input)
      if (!reply.success) {
        fail("Video worker returned an invalid response")
        return
      }
      if (reply.data.kind === "ready") {
        this.startupResolve()
        return
      }
      if (reply.data.kind === "failed") {
        for (const [id, request] of this.pending) {
          if (request.kind !== "finish" || id === reply.data.id) {
            request.reject(new Error(reply.data.reason))
            this.pending.delete(id)
          }
        }
        // Finalization must still receive the verified playable-prefix result
        // after an asynchronous encoder exit. A failed finish reply has its ID.
        notify(reply.data.reason)
        return
      }
      this.pending.get(reply.data.id)?.resolve(reply.data)
      this.pending.delete(reply.data.id)
    })
    this.worker.on("error", (error) =>
      fail(`Video worker failed: ${error.message}`)
    )
    this.worker.once("exit", (code) => {
      this.ended = true
      if ((!this.terminating && code !== 0) || this.pending.size)
        fail(`Video worker exited: ${code}`)
    })
  }
  private request(
    message:
      | { kind: "frame"; at: number; pts: number; image?: Omit<RecordingRender, "at"> & { bytes: ArrayBuffer } }
      | { kind: "finish" }
      | { kind: "initialize"; width: number; height: number; fps: number; composition?: HelperComposition }
  ) {
    if (
      this.pending.size &&
      (message.kind !== "frame" ||
        this.pending.size >= 2 ||
        [...this.pending.values()].some((request) => request.kind !== "frame"))
    )
      return Promise.reject(new Error("Video worker request capacity exceeded"))
    if (this.ended)
      return Promise.reject(new Error(this.failure ?? "Video worker ended"))
    return new Promise<Reply>((resolve, reject) => {
      const id = ++this.nextId
      const timeout = setTimeout(
        () => {
          this.abort("Video worker response timed out")
          this.pending.delete(id)
          reject(new Error("Video worker response timed out"))
        },
        message.kind === "finish" ? 35_000 : 10_000
      )
      this.pending.set(id, {
        kind: message.kind,
        resolve: (reply) => {
          clearTimeout(timeout)
          resolve(reply)
        },
        reject: (error) => {
          clearTimeout(timeout)
          reject(error)
        },
      })
      try {
        this.worker.postMessage(
          { ...message, id },
          message.kind === "frame" && message.image ? [message.image.bytes] : []
        )
      } catch (error) {
        clearTimeout(timeout)
        this.pending.delete(id)
        reject(error)
      }
    })
  }
  async initialize(width: number, height: number, fps: number) {
    await this.ready
    const reply = await this.request({ kind: "initialize", width, height, fps, composition: await this.composition })
    if (reply.kind !== "initialized")
      throw new Error("Video worker did not initialize its encoder")
  }
  async write(at: number, pts: number, frame?: Omit<RecordingRender, "at"> & { bytes: Buffer }) {
    if (this.failure) throw new Error(this.failure)
    // Transfer compressed source pixels, never full RGBA frames through the host.
    // Make an owned copy: the recorder still retains the source for unchanged-image repeats.
    const image =
      frame === undefined
        ? undefined
        : { ...frame, bytes: Uint8Array.from(frame.bytes).buffer }
    const reply = await this.request({ kind: "frame", at, pts, image })
    if (reply.kind !== "written")
      throw new Error("Video worker did not acknowledge its frame")
    return { renderMs: reply.renderMs, pipeMs: reply.pipeMs }
  }
  abort(reason: string) {
    this.failure ??= reason
    if (!this.ended) this.worker.postMessage({ kind: "abort", reason })
  }
  finish() {
    return (this.finishing ??= (async () => {
      const reply = await this.request({ kind: "finish" })
      if (reply.kind !== "finished")
        throw new Error("Video worker did not finalize recording")
      return reply.result
    })().finally(async () => {
      this.terminating = true
      await this.worker.terminate()
    }))
  }
}
