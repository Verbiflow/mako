import assert from "node:assert/strict"
import { request } from "node:http"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FRAME_KEY_HEADER, FRAME_READ_WAIT_MS, decodeFramePacket, encodeFrameRecord } from "@mako/control-runtime/preview-contracts"
import { PreviewFrames } from "@mako/host/control/preview-frames"
import { requestPreviewFrame } from "@mako/host/transport/connection"

// The host's frame server, as the built host runs it: a worker thread a producer posts frames to and windows read from.
const root = await mkdtemp(join(tmpdir(), "mako-frames-"))
const frames = new PreviewFrames(join(root, "host.sock.frames"), new URL("../packages/host/dist/control/preview-frames-worker.js", import.meta.url))
const jpeg = (n: number) => new Uint8Array([0xff, 0xd8, n, 0xff, 0xd9])
try {
  const opened = await frames.open()
  assert.ok(opened, "The frame server starts at its first stream")
  const { socket, stream, inKey, outKey } = opened
  const producer = request({ socketPath: socket, method: "POST", path: `/in/${stream}`, headers: { [FRAME_KEY_HEADER]: inKey } })
  producer.on("error", () => {})
  producer.flushHeaders()

  let began = performance.now()
  assert.equal(await requestPreviewFrame(socket, stream, outKey, -1), "none", "A stream with no frame yet says so after its wait")
  assert.ok(performance.now() - began >= FRAME_READ_WAIT_MS - 50)
  assert.equal(await requestPreviewFrame(socket, stream, inKey, -1), "ended", "The producer's key reads nothing")
  assert.equal(await requestPreviewFrame(socket, "no-such-stream", outKey, -1), "ended", "nor does an unknown stream")

  const waiting = requestPreviewFrame(socket, stream, outKey, -1)
  await new Promise((resolve) => setTimeout(resolve, 50))
  began = performance.now()
  producer.write(encodeFrameRecord(1_010, jpeg(1)))
  const first = await waiting
  assert.ok(first instanceof Uint8Array, "A waiting read gets the frame the producer sends")
  assert.ok(performance.now() - began < 100, `at once (${Math.round(performance.now() - began)} ms)`)
  const packet = decodeFramePacket(first)
  assert.deepEqual([packet.index, packet.sequence, packet.capturedAt, [...packet.jpeg]], [1, 1, 1_010, [...jpeg(1)]])

  // Frames within one 60 fps slot count once, as the host's own previews count them; the newest is kept.
  producer.write(encodeFrameRecord(1_012, jpeg(2)))
  producer.write(encodeFrameRecord(1_100, jpeg(3)))
  let latest = decodeFramePacket(first)
  for (let i = 0; i < 20 && latest.capturedAt !== 1_100; i++) {
    const next = await requestPreviewFrame(socket, stream, outKey, latest.index)
    if (next instanceof Uint8Array) latest = decodeFramePacket(next)
  }
  assert.equal(latest.capturedAt, 1_100, "A reader always reaches the newest frame")
  assert.equal(latest.sequence, 2, "numbered by source slots: 1,010 and 1,012 ms share one")
  assert.ok(latest.index > latest.sequence || latest.index === 2, "while reads go by frames published, so a source faster than 60 fps skips none of them")
  const again = await requestPreviewFrame(socket, stream, outKey, latest.index - 1)
  assert.ok(again instanceof Uint8Array && decodeFramePacket(again).index === latest.index, "A reader behind gets the newest at once")

  // Ending the stream answers its waiting readers at once and cuts its producer off.
  const held = requestPreviewFrame(socket, stream, outKey, latest.index)
  const producerClosed = new Promise((resolve) => producer.once("close", resolve))
  await new Promise((resolve) => setTimeout(resolve, 50))
  began = performance.now()
  frames.close(stream)
  assert.equal(await held, "ended")
  assert.ok(performance.now() - began < 100, "A stream the host ends answers its readers at once")
  await producerClosed
  assert.equal(await requestPreviewFrame(socket, stream, outKey, -1), "ended")

  // A malformed body ends that producer only.
  const second = await frames.open()
  assert.ok(second)
  const bad = request({ socketPath: second.socket, method: "POST", path: `/in/${second.stream}`, headers: { [FRAME_KEY_HEADER]: second.inKey } })
  const badClosed = new Promise((resolve) => bad.once("close", resolve))
  bad.on("error", () => {})
  bad.write(new Uint8Array(12))
  await badClosed
  assert.equal(await requestPreviewFrame(second.socket, second.stream, second.outKey, -1), "none", "and leaves the stream open")
  console.log("Preview frames: a server off the host's thread, keyed streams, held reads, newest-only, slot numbering, ending at once and malformed producers passed")
} finally {
  await frames.stop()
  await rm(root, { recursive: true, force: true })
}
