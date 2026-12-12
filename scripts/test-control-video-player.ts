import assert from "node:assert/strict"
import { test } from "node:test"
import { encodeControlVideo } from "@mako/control-runtime/preview-contracts"
import { ControlVideoPlayer } from "../src/lib/control-video-player.js"

// Hold both kinds of decode until the test delivers their callbacks. A restarted capture can have the very same
// dimensions, decoder configuration and sequence. The capture time identifies the picture we expected to see.
function fixture(remote?: { clear(): void }) {
  const drawn: number[] = []
  const errors: string[] = []
  const closed: number[] = []
  const posters: Array<(id: number) => void> = []
  const decoders: Decoder[] = []
  interface Callbacks {
    output(frame: Pick<VideoFrame, "timestamp" | "displayWidth" | "displayHeight" | "close">): void
    error(reason: DOMException): void
  }
  class Decoder {
    state = "unconfigured"
    readonly callbacks: Callbacks
    constructor(callbacks: Callbacks) {
      this.callbacks = callbacks
      decoders.push(this)
    }
    configure() { this.state = "configured" }
    decode() {}
    close() { this.state = "closed" }
    finish(id: number, timestamp = 1) {
      this.callbacks.output({ timestamp, displayWidth: 640, displayHeight: 400, close: () => closed.push(id) })
    }
  }
  const names = ["createImageBitmap", "VideoDecoder", "EncodedVideoChunk"]
  const originals = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  Object.assign(globalThis, {
    createImageBitmap: () => new Promise((resolve) => {
      posters.push((id) => resolve({ width: 640, height: 400, close: () => closed.push(id) }))
    }),
    VideoDecoder: Decoder,
    EncodedVideoChunk: class {},
  })
  const player = new ControlVideoPlayer((_picture, _width, _height, time) => drawn.push(time), (error) => errors.push(error), remote)
  const push = (kind: "poster" | "key" | "delta", capturedAt: number, sequence = 1, width = 640) => {
    const common = { width, height: 400, capturedAt, sequence, data: Uint8Array.of(1) }
    player.push(encodeControlVideo(kind === "key" ? { ...common, kind, description: Uint8Array.of(1, 66, 0, 30) } : { ...common, kind }))
  }
  return {
    player, drawn, errors, closed, decoders, push,
    async finish(index: number, id: number) {
      posters[index]!(id)
      await Promise.resolve()
    },
    restore() {
      player.close()
      for (const [name, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor)
        else Reflect.deleteProperty(globalThis, name)
      }
    },
  }
}

test("A late JPEG cannot replace a newer poster, even when sequence and size repeat", async (t) => {
  const f = fixture()
  t.after(f.restore)
  f.push("poster", 100)
  f.push("poster", 200)
  await f.finish(1, 200)
  await f.finish(0, 100)
  assert.deepEqual(f.drawn, [200])
  assert.deepEqual(f.closed, [200, 100])
})

test("Reusing a remote canvas clears the old picture before either outstanding JPEG completes", async (t) => {
  const surface: number[] = []
  const f = fixture({ clear: () => surface.push(f.drawn.length) })
  t.after(f.restore)
  f.push("key", 90)
  f.decoders[0]!.finish(90)
  f.push("poster", 100)
  f.push("poster", 200)
  assert.deepEqual(surface, [1, 1])
  await f.finish(0, 100)
  assert.deepEqual(f.drawn, [90])
  await f.finish(1, 200)
  assert.deepEqual(f.drawn, [90, 200])
  assert.deepEqual(f.closed, [90, 100, 200])
})

test("A live frame retires its poster permanently, including across a later JPEG fallback", async (t) => {
  const f = fixture()
  t.after(f.restore)
  f.push("poster", 100)
  f.push("key", 110)
  f.decoders[0]!.finish(110)
  f.push("poster", 200, 1, 320)
  await f.finish(1, 200)
  await f.finish(0, 100)
  assert.deepEqual(f.drawn, [110, 200])
  assert.deepEqual(f.closed, [110, 200, 100])
})

test("A poster retires a submitted key even before its first output", async (t) => {
  const f = fixture()
  t.after(f.restore)
  f.push("key", 100)
  f.push("poster", 200)
  await f.finish(0, 200)
  f.decoders[0]!.finish(100)
  assert.deepEqual(f.drawn, [200])
  assert.deepEqual(f.closed, [200, 100])
})

test("A key that restarts the same sequence owns its timestamps, errors and output", (t) => {
  const f = fixture()
  t.after(f.restore)
  f.push("key", 100)
  f.push("key", 200)
  f.decoders[0]!.callbacks.error(new DOMException("old"))
  f.decoders[0]!.finish(100)
  assert.deepEqual(f.drawn, [])
  assert.deepEqual(f.errors, [])
  f.decoders[1]!.finish(200)
  f.push("delta", 220, 3)
  f.decoders[1]!.finish(220, 3)
  f.push("key", 230, 4)
  f.decoders[1]!.finish(230, 4)
  assert.deepEqual(f.drawn, [200, 220, 230])
  assert.deepEqual(f.closed, [100, 200, 220, 230])
  assert.equal(f.decoders.length, 2)
  assert.deepEqual(f.player.stats, { decoded: 3, skipped: 0, unsent: 1, sequence: 4, capturedAt: 230 })
})

test("Reconfiguration discards old output without losing the new capture time", (t) => {
  const f = fixture()
  t.after(f.restore)
  f.push("key", 100)
  f.push("key", 200, 2, 320)
  f.decoders[1]!.finish(200, 2)
  f.decoders[0]!.finish(100)
  assert.deepEqual(f.closed, [200, 100])
  assert.deepEqual(f.drawn, [200])
  assert.equal(f.player.stats.decoded, 1)
  assert.equal(f.player.stats.capturedAt, 200)
})

test("Closing a viewer releases late JPEG and video output without painting or restarting it", async (t) => {
  const f = fixture()
  t.after(f.restore)
  f.push("poster", 100)
  f.push("key", 110)
  f.player.close()
  await f.finish(0, 100)
  f.decoders[0]!.finish(110)
  f.decoders[0]!.callbacks.error(new DOMException("old"))
  assert.deepEqual(f.drawn, [])
  assert.deepEqual(f.errors, [])
  assert.deepEqual(f.closed, [100, 110])
})
