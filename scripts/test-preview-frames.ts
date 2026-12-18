import assert from "node:assert/strict"
import { request } from "node:http"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FRAME_KEY_HEADER, FRAME_READ_WAIT_MS, decodeFramePacket, encodeFrameRecord } from "@mako/control-runtime/preview-contracts"
import { PreviewFrames } from "@mako/host/control/preview-frames"
import { requestPreviewFrame } from "@mako/host/transport/connection"
import { WebSocketServer, type WebSocket } from "ws"
import { z } from "zod"

/** What the fake browser below is sent, and where it listens. */
const CommandSchema = z.object({ id: z.number(), method: z.string(), params: z.record(z.string(), z.json()), sessionId: z.string().optional() })
const AddressSchema = z.object({ port: z.number() })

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

  // One body chunk can contain a new frame and a late JPEG. Neither the pending frame nor its slot may roll back.
  producer.write(Buffer.concat([encodeFrameRecord(1_200, jpeg(4)), encodeFrameRecord(1_150, jpeg(5))]))
  const next = await requestPreviewFrame(socket, stream, outKey, latest.index)
  assert.ok(next instanceof Uint8Array)
  latest = decodeFramePacket(next)
  assert.deepEqual([latest.sequence, latest.capturedAt, latest.jpeg], [3, 1_200, jpeg(4)])
  producer.write(encodeFrameRecord(1_200, jpeg(6)))
  const equal = await requestPreviewFrame(socket, stream, outKey, latest.index)
  assert.ok(equal instanceof Uint8Array)
  latest = decodeFramePacket(equal)
  assert.deepEqual([latest.sequence, latest.capturedAt, latest.jpeg], [3, 1_200, jpeg(6)])

  const replaced = new Promise((resolve) => producer.once("close", resolve))
  const resumed = request({ socketPath: socket, method: "POST", path: `/in/${stream}`, headers: { [FRAME_KEY_HEADER]: inKey } })
  resumed.on("error", () => {})
  resumed.write(encodeFrameRecord(200, jpeg(7)))
  const fresh = await requestPreviewFrame(socket, stream, outKey, latest.index)
  assert.ok(fresh instanceof Uint8Array)
  latest = decodeFramePacket(fresh)
  assert.deepEqual([latest.sequence, latest.capturedAt, latest.jpeg], [4, 200, jpeg(7)], "The next producer starts a fresh clock")
  await replaced

  // Ending the stream answers its waiting readers at once and cuts its producer off.
  const held = requestPreviewFrame(socket, stream, outKey, latest.index)
  const producerClosed = new Promise((resolve) => resumed.once("close", resolve))
  await new Promise((resolve) => setTimeout(resolve, 50))
  began = performance.now()
  frames.close(stream)
  assert.equal(await held, "ended")
  assert.ok(performance.now() - began < 100, "A stream the host ends answers its readers at once")
  await producerClosed
  assert.equal(await requestPreviewFrame(socket, stream, outKey, -1), "ended")

  // A malformed body ends that producer only.
  const malformed = await frames.open()
  assert.ok(malformed)
  const bad = request({ socketPath: malformed.socket, method: "POST", path: `/in/${malformed.stream}`, headers: { [FRAME_KEY_HEADER]: malformed.inKey } })
  const badClosed = new Promise((resolve) => bad.once("close", resolve))
  bad.on("error", () => {})
  bad.write(new Uint8Array(12))
  await badClosed
  assert.equal(await requestPreviewFrame(malformed.socket, malformed.stream, malformed.outKey, -1), "none", "and leaves the stream open")

  // A tab of a browser reached over its debugging port: the frame server screencasts it itself, on its own connection.
  const browser = new WebSocketServer({ host: "127.0.0.1", port: 0 })
  await new Promise((resolve) => browser.once("listening", resolve))
  const { port } = AddressSchema.parse(browser.address())
  const commands: Array<z.infer<typeof CommandSchema>> = []
  const peers: WebSocket[] = []
  browser.on("connection", (peer) => {
    peers.push(peer)
    peer.on("message", (data) => {
      const command = CommandSchema.parse(JSON.parse(data.toString()))
      commands.push(command)
      const result = command.method === "Target.attachToTarget" ? { sessionId: "S-cast" } : {}
      peer.send(JSON.stringify({ id: command.id, result }))
    })
  })
  const screencastFrame = (n: number, at?: number) => JSON.stringify({ method: "Page.screencastFrame", sessionId: "S-cast",
    params: { sessionId: n, data: Buffer.from(jpeg(n)).toString("base64"), metadata: at === undefined ? {} : { timestamp: at / 1000 } } })
  const until = async (check: () => boolean, label: string) => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.ok(check(), label)
  }
  const casting = await frames.open()
  assert.ok(casting)
  let box: { width: number; height: number } | undefined = { width: 288, height: 162 }
  let lost = 0
  const endpoint = `ws://127.0.0.1:${port}/devtools/browser/scratch`
  assert.equal(await frames.cast(casting.stream, { endpoint: `ws://192.0.2.1:${port}/devtools/browser/x`, targetId: "T1" }, () => box, () => {}).start(), false,
    "The frame server refuses a browser off this machine's loopback")
  const cast = frames.cast(casting.stream, { endpoint, targetId: "T1" }, () => box, () => { lost++ })
  assert.equal(await cast.start(), true, "and casts one on it")
  assert.deepEqual(commands.map((command) => command.method), ["Target.attachToTarget", "Page.startScreencast"])
  assert.deepEqual(commands[0]!.params, { targetId: "T1", flatten: true }, "on a flat session of its own")
  assert.deepEqual([commands[1]!.sessionId, commands[1]!.params.maxWidth, commands[1]!.params.maxHeight], ["S-cast", 288, 162], "at its viewers' box")
  const castRead = requestPreviewFrame(casting.socket, casting.stream, casting.outKey, -1)
  peers[0]!.send(screencastFrame(1, 5_000))
  const castFrame = await castRead
  assert.ok(castFrame instanceof Uint8Array, "Its frames reach the stream's windows")
  assert.deepEqual([decodeFramePacket(castFrame).capturedAt, [...decodeFramePacket(castFrame).jpeg]], [5_000, [...jpeg(1)]])
  await until(() => commands.some((command) => command.method === "Page.screencastFrameAck" && command.params.sessionId === 1), "and it acks them itself")

  peers[0]!.send(screencastFrame(3, 4_950))
  peers[0]!.send(screencastFrame(4, 4_975))
  await until(() => commands.filter((command) => command.method === "Page.screencastFrameAck").length === 3, "Late frames are also acknowledged")
  assert.deepEqual(commands.slice(-3).map((command) => command.params.sessionId), [1, 3, 4])
  assert.equal(await requestPreviewFrame(casting.socket, casting.stream, casting.outKey, 1), "none", "Late pictures cannot wake a reader")

  // Around a screenshot it pauses: frames on their way are dropped, and its screencast stops before the host's capture.
  await cast.pause()
  assert.equal(commands.at(-1)!.method, "Page.stopScreencast", "A pause stops its screencast before it resolves")
  peers[0]!.send(screencastFrame(2, 5_100))
  assert.equal(await requestPreviewFrame(casting.socket, casting.stream, casting.outKey, 1), "none", "and a frame sent while paused never reaches the stream")
  assert.equal(await cast.start(), true)
  assert.equal(commands.filter((command) => command.method === "Target.attachToTarget").length, 1, "Starting again keeps its session")
  let castIndex = decodeFramePacket(castFrame).index
  const readCast = async (n: number, at?: number) => {
    peers[0]!.send(screencastFrame(n, at))
    const bytes = await requestPreviewFrame(casting.socket, casting.stream, casting.outKey, castIndex)
    assert.ok(bytes instanceof Uint8Array)
    const packet = decodeFramePacket(bytes)
    assert.equal(packet.index, ++castIndex)
    assert.deepEqual(packet.jpeg, jpeg(n))
    return packet
  }
  assert.equal((await readCast(5, 2_000)).capturedAt, 2_000, "Resuming starts a fresh clock")
  assert.ok((await readCast(6)).capturedAt > 2_000)
  assert.equal((await readCast(7, 2_100)).capturedAt, 2_100, "An untimed picture does not displace the clock")
  box = { width: 576, height: 324 }
  frames.resize(casting.stream, box)
  await until(() => commands.at(-1)?.method === "Page.startScreencast" && commands.at(-1)?.params.maxWidth === 576, "A resize starts its screencast again at the new box")

  // Ending the stream ends the cast: it stops, detaches and closes, and its windows hear at once.
  const castHeld = requestPreviewFrame(casting.socket, casting.stream, casting.outKey, castIndex)
  const peerClosed = new Promise((resolve) => peers[0]!.once("close", resolve))
  await new Promise((resolve) => setTimeout(resolve, 50))
  frames.close(casting.stream)
  assert.equal(await castHeld, "ended")
  await peerClosed
  const ending = commands.slice(-2).map((command) => command.method)
  assert.deepEqual(ending, ["Page.stopScreencast", "Target.detachFromTarget"], "Closing its stream stops the cast and detaches it")
  assert.equal(lost, 0, "an end the host asked for isn't a loss")

  // A browser that goes while a cast runs: the host hears once, so its windows go back to its own reads.
  const second = await frames.open()
  assert.ok(second)
  let secondLost = 0
  assert.equal(await frames.cast(second.stream, { endpoint, targetId: "T2" }, () => undefined, () => { secondLost++ }).start(), true)
  assert.deepEqual([commands.at(-1)!.params.maxWidth, commands.at(-1)!.params.maxHeight], [1920, 1080], "A boxless cast takes full size")
  peers[1]!.terminate()
  await until(() => secondLost === 1, "A lost browser connection is reported")
  frames.close(second.stream)
  browser.close()
  console.log("Preview frames: a server off the host's thread, keyed streams, held reads, newest-only, slot numbering, ending at once, malformed producers and its own casts of directly reached tabs passed")
} finally {
  await frames.stop()
  await rm(root, { recursive: true, force: true })
}
