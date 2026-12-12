import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { chmodSync, rmSync } from "node:fs"
import { parentPort, workerData } from "node:worker_threads"
import { timingSafeEqual } from "node:crypto"
import { z } from "zod"
import {
  FRAME_KEY_HEADER,
  FRAME_READ_WAIT_MS,
  FrameRecordReader,
  encodeFramePacket,
} from "@mako/control-runtime/preview-contracts"
import { ScreencastOrder } from "@mako/control-runtime/screencast-order"
import { exitWhenStopped } from "../base/worker-stop.js"
import { ScreencastCast } from "./preview-frames-cast.js"

/**
 * The host's frame server (`preview-frames.ts`), on a thread of its own: a preview's frames go from where they're made
 * to the windows that show them without waiting on the host's thread, whatever holds it. The host's thread says which
 * streams exist and ends them (`open`, `close`), and for a browser reached over its debugging port, which tab a stream
 * casts itself and when (`cast`, `pause`, `resize`, `uncast`); everything else is here.
 */
const DataSchema = z.lazy(() => z.object({ socket: z.string().min(1) }))
const BoxSchema = z.lazy(() => z.object({ width: z.number().positive(), height: z.number().positive() }).optional())
const ControlSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("open"), stream: z.string(), inKey: z.string(), outKey: z.string() }),
  z.object({ kind: z.literal("close"), stream: z.string() }),
  z.object({ kind: z.literal("cast"), id: z.number(), stream: z.string(), endpoint: z.string(), targetId: z.string(), box: BoxSchema }),
  z.object({ kind: z.literal("pause"), id: z.number(), stream: z.string() }),
  z.object({ kind: z.literal("resize"), stream: z.string(), box: BoxSchema }),
  z.object({ kind: z.literal("uncast"), stream: z.string() }),
]))

/** A request's key header, as Node gives it: one string when sent once. */
const HeaderSchema = z.string()
/** The host publishes at most this many frames a second, as its own previews do (`ControlPreviews`). */
const PUBLISH_FPS = 60

interface Stream {
  inKey: Buffer
  outKey: Buffer
  /** The producer's body, while one posts. */
  producer?: IncomingMessage
  /** The newest frame not yet published, waiting for the pace. */
  pending?: { capturedAt: number; jpeg: Uint8Array<ArrayBuffer> }
  latest?: Uint8Array<ArrayBuffer>
  /** Frames published: what a read waits to pass. */
  index: number
  /** Source-clock 60 fps slots in which a frame came, as `ControlPreviews` counts them for the shown rate. */
  sequence: number
  slot?: number
  nextAt?: number
  timer?: NodeJS.Timeout
  readers: Set<() => void>
  /** The tab's screencast this server runs itself, for a browser reached over its debugging port. */
  cast?: ScreencastCast
}

function sameKey(given: string | string[] | undefined, key: Buffer): boolean {
  const header = HeaderSchema.safeParse(given)
  if (!header.success) return false
  const bytes = Buffer.from(header.data)
  return bytes.byteLength === key.byteLength && timingSafeEqual(bytes, key)
}

function publish(stream: Stream) {
  stream.timer = undefined
  const frame = stream.pending
  stream.pending = undefined
  if (!frame) return
  const now = performance.now()
  stream.nextAt = Math.max((stream.nextAt ?? now) + 1000 / PUBLISH_FPS, now)
  stream.latest = encodeFramePacket({ index: ++stream.index, sequence: stream.sequence, capturedAt: frame.capturedAt, publishedAt: Date.now(), jpeg: frame.jpeg })
  for (const wake of stream.readers) wake()
}

function take(stream: Stream, order: ScreencastOrder, timestamp: number | undefined, jpeg: Uint8Array<ArrayBuffer>) {
  if (!order.accept(timestamp)) return
  const capturedAt = timestamp ?? Date.now()
  const slot = Math.floor(capturedAt / (1000 / PUBLISH_FPS))
  if (slot !== stream.slot) {
    stream.slot = slot
    stream.sequence++
  }
  stream.pending = { capturedAt, jpeg }
  if (stream.timer) return
  const wait = (stream.nextAt ?? -Infinity) - performance.now()
  if (wait <= 0) publish(stream)
  else stream.timer = setTimeout(() => publish(stream), Math.ceil(wait))
}

function indexOf(packet: Uint8Array): number {
  return new DataView(packet.buffer, packet.byteOffset, 8).getUint32(4)
}

function end(response: ServerResponse, status: number) {
  if (!response.headersSent) response.writeHead(status, { "content-length": 0 })
  response.end()
}

function produce(request: IncomingMessage, response: ServerResponse, stream: Stream) {
  stream.producer?.destroy()
  stream.producer = request
  const order = new ScreencastOrder()
  const reader = new FrameRecordReader()
  request.on("data", (chunk: Buffer) => {
    if (stream.producer !== request) return
    let records
    try {
      records = reader.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))
    } catch {
      request.destroy()
      return
    }
    for (const { capturedAt, jpeg } of records) take(stream, order, capturedAt, jpeg)
  })
  const done = () => {
    if (stream.producer === request) stream.producer = undefined
    end(response, 204)
  }
  request.once("end", done)
  request.once("close", done)
  request.once("error", done)
}

function read(streams: Map<string, Stream>, request: IncomingMessage, response: ServerResponse, name: string, stream: Stream, url: URL) {
  const after = Number(url.searchParams.get("after") ?? -1)
  const answer = () => {
    const current = streams.get(name)
    if (current !== stream) return end(response, 410)
    const latest = stream.latest
    if (!latest || indexOf(latest) <= after) return false
    response.writeHead(200, { "content-type": "application/octet-stream", "content-length": latest.byteLength })
    response.end(latest)
    return true
  }
  if (answer() !== false) return
  const wake = () => {
    if (answer() === false) return
    stream.readers.delete(wake)
    clearTimeout(timer)
  }
  stream.readers.add(wake)
  const timer = setTimeout(() => {
    stream.readers.delete(wake)
    if (streams.get(name) !== stream) end(response, 410)
    else end(response, 204)
  }, FRAME_READ_WAIT_MS)
  request.once("close", () => {
    stream.readers.delete(wake)
    clearTimeout(timer)
  })
}

function serve(socket: string, port: NonNullable<typeof parentPort>) {
  const streams = new Map<string, Stream>()
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://frames")
    const [, way, name] = url.pathname.split("/")
    const stream = name === undefined ? undefined : streams.get(name)
    if (!stream) return end(response, 410)
    if (way === "in" && request.method === "POST" && sameKey(request.headers[FRAME_KEY_HEADER], stream.inKey))
      return produce(request, response, stream)
    if (way === "out" && request.method === "GET" && sameKey(request.headers[FRAME_KEY_HEADER], stream.outKey))
      return read(streams, request, response, name!, stream, url)
    end(response, 403)
  })
  server.keepAliveTimeout = 30_000
  if (process.platform !== "win32") rmSync(socket, { force: true })
  server.listen(socket, () => {
    if (process.platform !== "win32") chmodSync(socket, 0o600)
    port.postMessage({ listening: true })
  })
  server.once("error", (error) => port.postMessage({ failed: error.message }))
  const answer = (id: number, ok: boolean) => port.postMessage({ answered: id, ok })
  port.on("message", (message) => {
    const control = ControlSchema.safeParse(message)
    if (!control.success) return
    const order = control.data
    if (order.kind === "open") {
      streams.set(order.stream, {
        inKey: Buffer.from(order.inKey),
        outKey: Buffer.from(order.outKey),
        index: 0,
        sequence: 0,
        readers: new Set(),
      })
      return
    }
    const stream = streams.get(order.stream)
    if (order.kind === "cast") {
      if (!stream) return answer(order.id, false)
      let cast = stream.cast
      if (!cast) {
        try {
          const casting: ScreencastCast = new ScreencastCast(order,
            (frameOrder, capturedAt, jpeg) => { if (stream.cast === casting) take(stream, frameOrder, capturedAt, jpeg) },
            () => { if (stream.cast === casting) lost(order.stream, stream) })
          cast = casting
        } catch {
          return answer(order.id, false)
        }
        stream.cast = cast
      }
      const started = cast
      void started.start(order.box).then(
        () => answer(order.id, stream.cast === started && streams.get(order.stream) === stream),
        () => {
          if (stream.cast === started) {
            stream.cast = undefined
            void started.end()
          }
          answer(order.id, false)
        }
      )
      return
    }
    if (order.kind === "pause") {
      const cast = stream?.cast
      if (!cast) return answer(order.id, true)
      void cast.pause().then(() => answer(order.id, true))
      return
    }
    if (order.kind === "resize") {
      void stream?.cast?.resize(order.box).catch(() => {})
      return
    }
    if (!stream) return
    const cast = stream.cast
    stream.cast = undefined
    void cast?.end()
    if (order.kind === "uncast") return
    streams.delete(order.stream)
    clearTimeout(stream.timer)
    stream.producer?.destroy()
    for (const wake of stream.readers) wake()
  })
  /** A cast whose browser connection or tab went: the host hears, and its windows go back to its own reads. */
  const lost = (name: string, stream: Stream) => {
    stream.cast = undefined
    port.postMessage({ lost: name })
  }
}

exitWhenStopped()
const data = DataSchema.safeParse(workerData)
// Imported anywhere but its own thread, it does nothing.
if (parentPort && data.success) serve(data.data.socket, parentPort)
