/// <reference lib="es2024.arraybuffer" />
import { parentPort, workerData } from "node:worker_threads"
import { z } from "zod"
import { RecordingEncoderProcess, recordingEncoder } from "./recording-encoder-process.js"
import {
  RecordingRenderSchema,
  RecordingRenderer,
  type RecordingLayout,
} from "./recording-render.js"
import { helperComposes } from "./video-helper-composite.js"

const port = parentPort
if (!port) throw new Error("Video encoder must run in its owned worker")
const settings = z.object({ directory: z.string() }).parse(workerData)
const command = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("initialize"),
    id: z.number().int(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    fps: z.number().int().min(1).max(60),
  }),
  z.object({
    kind: z.literal("frame"),
    at: z.number().finite().nonnegative(),
    /** Presentation time; `at` stays the wall-clock time the cursor is drawn at. */
    pts: z.number().finite().nonnegative(),
    id: z.number().int(),
    image: RecordingRenderSchema.omit({ at: true }).extend({
      bytes: z.instanceof(ArrayBuffer),
    }).optional(),
  }),
  z.object({ kind: z.literal("finish"), id: z.number().int() }),
  z.object({ kind: z.literal("abort"), reason: z.string() }),
]))
let encoder: RecordingEncoderProcess | undefined
const renderer = new RecordingRenderer()
let frameBytes = 0
let width = 0,
  height = 0
let pixels: Buffer | undefined
let queuedFrames = 0
/** The helper decodes and composes pictures itself (`helperComposes`), and the JPEG it was last given. */
let composes = false
let lastJpeg: Buffer | undefined
let rendering: Promise<void> = Promise.resolve()
let writing: Promise<void> = Promise.resolve()
let finishing = false
function releasePixels() {
  if (!pixels) return
  // Node >=24 supports detaching an owned ArrayBuffer. Sharp gives us a full,
  // unpooled output allocation; never detach a slice or a shared allocation.
  // Waiting for the pipe callback before this call ensures no native write can
  // still read it. Repeats retain the current frame until a replacement arrives.
  if (
    !(pixels.buffer instanceof ArrayBuffer) ||
    pixels.byteOffset !== 0 ||
    pixels.byteLength !== pixels.buffer.byteLength
  )
    throw new Error("Video worker cannot release unowned frame memory")
  pixels.buffer.transfer(0)
  pixels = undefined
}
/**
 * Whether the helper draws this picture as sharp would. It decodes only JPEG, which every screencast frame is; another
 * source picture (a PNG) is rendered here. sharp decodes a JPEG it shrinks by three or more at a fraction of its size
 * (shrink-on-load), which the helper doesn't, so such a picture is rendered here too.
 */
function helperDraws(source: Buffer, frame: { width: number; height: number }, layout: RecordingLayout) {
  const jpeg = source.length > 3 && source[0] === 0xff && source[1] === 0xd8 && source[2] === 0xff
  return jpeg && Math.max(frame.width / layout.canvas.width, frame.height / layout.canvas.height) < 3
}
port.on("message", (input) => {
  const parsed = command.safeParse(input)
  if (!parsed.success) {
    const reason = "Invalid video worker command"
    encoder?.abort(reason)
    port.postMessage({
      kind: "failed",
      id: z.object({ id: z.number().int() }).safeParse(input).data?.id,
      reason,
    })
    return
  }
  const value = parsed.data
  if (value.kind === "abort") {
    encoder?.abort(value.reason)
    return
  }
  const fail = (reason: string) => {
    encoder?.abort(reason)
    port.postMessage({ kind: "failed", id: value.id, reason })
  }
  if (value.kind === "frame") {
    if (!encoder || finishing || queuedFrames >= 2) {
      fail("Video worker frame capacity exceeded or encoder unavailable")
      return
    }
    queuedFrames++
    // Render the next immutable image while the pipe consumes its predecessor.
    // At most two commands/images are retained, and pipe writes remain ordered.
    rendering = rendering
      .then(async () => {
        const renderStart = performance.now()
        // A picture rendered here, or one the helper composes; neither repeats the last picture.
        let image: Buffer | undefined
        let composed: { layout: RecordingLayout; jpeg?: Buffer } | undefined
        if (value.image) {
          const { bytes, frame, ...overlay } = value.image
          const source = Buffer.from(bytes)
          const layout = composes ? await renderer.layout(frame, value.at, overlay, width, height) : undefined
          if (layout && helperDraws(source, frame, layout)) {
            // The same page picture as last time (the pointer moved over a still page) isn't sent again.
            composed = { layout, jpeg: lastJpeg?.equals(source) ? undefined : source }
            lastJpeg = source
          } else image = await renderer.render(source, frame, value.at, overlay, width, height, "rgb")
        }
        const renderMs = performance.now() - renderStart
        await writing
        const pipeStart = performance.now()
        if (composed) writing = encoder!.compose(composed.layout, composed.jpeg, value.pts)
        else if (!image && composes) writing = encoder!.again(value.pts)
        else {
          image ??= pixels
          if (!image || image.length !== frameBytes)
            throw new Error("Video worker received invalid frame dimensions")
          if (image !== pixels) releasePixels()
          pixels = image
          writing = encoder!.write(image, value.pts)
        }
        void writing.then(
          () => {
            queuedFrames--
            port.postMessage({
              kind: "written",
              id: value.id,
              renderMs,
              pipeMs: performance.now() - pipeStart,
            })
          },
          (error) => {
            queuedFrames--
            fail(error instanceof Error ? error.message : "Video encoder failed")
          }
        )
      })
      .catch((error) => {
        queuedFrames--
        fail(error instanceof Error ? error.message : "Video encoder failed")
      })
    return
  }
  void (async () => {
    if (value.kind === "initialize") {
      if (encoder) throw new Error("Video encoder is already initialized")
      composes = await helperComposes(recordingEncoder())
      encoder = new RecordingEncoderProcess(
        settings.directory,
        value.width,
        value.height,
        value.fps,
        (reason) => port.postMessage({ kind: "failed", reason })
      )
      frameBytes = value.width * value.height * 3
      width = value.width
      height = value.height
      port.postMessage({ kind: "initialized", id: value.id })
      return
    }
    if (!encoder)
      throw new Error("No video frames were received; no video was produced")
    if (value.kind === "finish") {
      if (finishing) throw new Error("Video worker is already finalizing")
      finishing = true
      await rendering
      await writing.catch(() => {})
      const result = await encoder.finish()
      // A timed-out write can reject before its native pipe callback. Finalize
      // waits for the child and its stdio to close before releasing that buffer.
      releasePixels()
      port.postMessage({ kind: "finished", id: value.id, result })
      port.close()
    }
  })().catch(async (error) => {
    fail(error instanceof Error ? error.message : "Video encoder failed")
    if (value.kind === "finish") {
      await encoder?.finish().catch(() => {})
      port.close()
    }
  })
})
port.once("close", () => {
  encoder?.abort("Video worker owner closed")
})
port.postMessage({ kind: "ready" })
