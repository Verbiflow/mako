import assert from "node:assert/strict"
import { test } from "node:test"
import { createFakeGateway } from "@mako/protocol/fake-gateway"
import { problem, type MediaDelivery } from "@mako/protocol"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"
import { CONTROL_VIDEO_ENDINGS } from "@mako/host/contracts/control-video"
import { CloudControlPreviews } from "@mako/host/conversations/cloud-control-previews"
import { controlPreviewStore, receiveControlActivity, watchControlVideo } from "../src/state/control-preview.js"
import { encodeControlVideo, encodeControlVideoBatch } from "@mako/control-runtime/preview-contracts"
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
    readonly submitted: number[] = []
    decode(chunk: EncodedVideoChunk) { this.submitted.push(chunk.timestamp) }
    close() { this.state = "closed" }
    finish(id: number, timestamp = 1) {
      this.callbacks.output({ timestamp, displayWidth: 640, displayHeight: 400, close: () => closed.push(id) })
    }
  }
  const callbacks = new Map<number, FrameRequestCallback>()
  let next = 0
  const names = ["window", "document", "createImageBitmap", "VideoDecoder", "EncodedVideoChunk", "requestAnimationFrame", "cancelAnimationFrame"]
  const originals = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  Object.assign(globalThis, {
    createImageBitmap: () => new Promise((resolve) => {
      posters.push((id) => resolve({ width: 640, height: 400, close: () => closed.push(id) }))
    }),
    requestAnimationFrame(callback: FrameRequestCallback) {
      callbacks.set(++next, callback)
      return next
    },
    cancelAnimationFrame(id: number) { callbacks.delete(id) },
    VideoDecoder: Decoder,
    EncodedVideoChunk: class {
      readonly timestamp: number
      constructor(chunk: EncodedVideoChunkInit) { this.timestamp = chunk.timestamp }
    },
  })
  const player = new ControlVideoPlayer((_picture, _width, _height, time) => drawn.push(time), (error) => errors.push(error), remote)
  const push = (kind: "poster" | "key" | "delta", capturedAt: number, sequence = 1, width = 640) => {
    const common = { width, height: 400, capturedAt, sequence, data: Uint8Array.of(1) }
    return player.push(encodeControlVideo(kind === "key" ? { ...common, kind, description: Uint8Array.of(1, 66, 0, 30) } : { ...common, kind }))
  }
  return {
    player, drawn, errors, closed, decoders, push, callbacks,
    refresh() {
      const last = next
      for (const [id, callback] of callbacks) {
        if (id > last) break
        if (callbacks.delete(id)) callback(performance.now())
      }
    },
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

test("Changing viewer retires a pending picture even when the new key advances the sequence", async (t) => {
  let clears = 0
  const f = fixture({ clear: () => { clears++ } })
  t.after(f.restore)
  f.push("poster", 10)
  f.push("key", 20, 2)
  f.player.restart()
  f.push("delta", 30, 3)
  f.push("key", 40, 4)
  await f.finish(0, 10)
  f.decoders[0]!.finish(20, 2)
  f.decoders[1]!.finish(40, 4)
  assert.equal(clears, 2)
  assert.deepEqual(f.closed, [10, 20, 40])
  assert.deepEqual(f.drawn, [40])
  assert.equal(f.player.stats.skipped, 1)
})

test("A slow display gets the newest output at refresh and the last frame survives stillness", (t) => {
  const f = fixture({ clear() {} })
  t.after(f.restore)
  const deliver = (n: number) => {
    assert.equal(f.push(n === 1 ? "key" : "delta", n * 10, n), undefined)
    f.decoders[0]!.finish(n, n)
  }
  deliver(1)
  assert.deepEqual(f.drawn, [10], "The first action has no animation delay")
  f.refresh()
  deliver(2)
  deliver(3)
  deliver(4)
  f.refresh()
  deliver(5)
  deliver(6)
  assert.deepEqual(f.closed, [1, 2, 3, 4, 5], "Only a single decoded surface can wait")
  assert.equal(f.callbacks.size, 1)
  f.refresh()
  assert.deepEqual(f.drawn, [10, 20, 30, 40, 60])
  f.refresh()
  assert.equal(f.callbacks.size, 0, "A still picture has no animation loop")
  deliver(7)
  assert.equal(f.drawn.at(-1), 70, "The next isolated action is immediate again")
  f.player.close()
  assert.equal(f.callbacks.size, 0)
  assert.deepEqual(f.closed, [1, 2, 3, 4, 5, 6, 7])
})

test("A full decoder waits for a paint, keeps its dependencies and retires every pending frame", async (t) => {
  const f = fixture({ clear() {} })
  t.after(f.restore)
  function fill(first: number) {
    for (let i = first; i < first + 100; i++) {
      const ready = f.push(i === 1 ? "key" : "delta", i * 10, i)
      if (ready) return { last: i, ready }
    }
    assert.fail("A backlog needs a finite bound")
  }
  const part = fill(1)
  let resumed = false
  void part.ready.then(() => { resumed = true })
  for (let i = 1; i <= part.last; i++) f.decoders[0]!.finish(i, i)
  await Promise.resolve()
  assert.equal(resumed, false)
  assert.equal(f.drawn.length, 0)
  assert.equal(f.closed.length, part.last - 1)
  assert.equal(f.player.stats.decoded, part.last)
  f.refresh()
  await part.ready
  assert.equal(resumed, true)
  assert.deepEqual(f.drawn, [part.last * 10])
  const next = fill(part.last + 1)
  f.decoders[0]!.finish(part.last + 1, part.last + 1)
  f.player.restart()
  await next.ready
  f.decoders[0]!.finish(part.last + 2, part.last + 2)
  f.refresh()
  assert.deepEqual(f.drawn, [part.last * 10], "An old viewer cannot finish its paint")
  assert.deepEqual(f.closed, Array.from({ length: part.last + 2 }, (_, i) => i + 1))
  assert.equal(f.callbacks.size, 0)
  assert.equal(f.player.stats.skipped, 0)
})

test("A full decoder without output releases its reader for key recovery", async (t) => {
  const f = fixture({ clear() {} })
  t.after(f.restore)
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let ready = f.push("key", 1)
  for (let i = 2; i <= 100 && !ready; i++) ready = f.push("delta", i, i)
  assert.ok(ready)
  t.mock.timers.tick(1000)
  await assert.rejects(ready, /No video output/)
})

test("Drawing a picture already waiting before the decoder filled cannot reopen the reader", async (t) => {
  const f = fixture({ clear() {} })
  t.after(f.restore)
  f.push("key", 1)
  f.push("delta", 2, 2)
  f.decoders[0]!.finish(1)
  let ready: Promise<void> | undefined
  for (let i = 3; i <= 100 && !ready; i++) ready = f.push("delta", i, i)
  assert.ok(ready)
  let resumed = false
  void ready.then(() => { resumed = true })
  f.refresh()
  await Promise.resolve()
  assert.deepEqual(f.drawn, [1])
  assert.equal(resumed, false)
  f.decoders[0]!.finish(2, 2)
  f.refresh()
  await ready
  assert.equal(resumed, true)
  assert.deepEqual(f.drawn, [1, 2])
})

test("Closing a blocked player releases the read and cancels deferred output", async (t) => {
  const f = fixture({ clear() {} })
  t.after(f.restore)
  let ready = f.push("key", 1)
  for (let i = 2; i <= 100 && !ready; i++) ready = f.push("delta", i, i)
  assert.ok(ready)
  f.decoders[0]!.finish(1)
  f.player.close()
  await ready
  f.refresh()
  assert.deepEqual(f.drawn, [])
  assert.deepEqual(f.closed, [1])
  assert.equal(f.callbacks.size, 0)
})

test("Expensive canvas work shortens the step so a burst can show intermediate progress", (t) => {
  let clock = 0
  let cost = 0
  t.mock.method(performance, "now", () => { clock += cost; return clock })
  const fill = () => {
    const f = fixture({ clear() {} })
    try {
      for (let i = 1; i <= 20; i++) {
        f.push(i === 1 ? "key" : "delta", i, i)
        f.decoders[0]!.finish(i, i)
        f.refresh()
      }
      for (let i = 1; i <= 100; i++) {
        if (f.push("delta", 20 + i, 20 + i)) return i
      }
      assert.fail("The viewer must eventually yield")
    } finally {
      f.restore()
    }
  }
  const fast = fill()
  cost = 3
  const slow = fill()
  assert.ok(slow < fast)
  assert.ok(slow >= 6 && fast <= 12)
})

test("A paced reader retires old visits but drains the last paused visit", async (t) => {
  const gateway = createFakeGateway()
  const session = await gateway.connectClient({ kind: "client", client: "desktop", deviceId: "d-1" })
  let deliver: (packet: MediaDelivery) => void = () => assert.fail("No media watch")
  const host = new CloudControlPreviews({
    session: async () => ({
      ...session,
      watch: () => ({
        next: () => new Promise<MediaDelivery>((resolve) => { deliver = resolve }),
        ack() {}, update() {}, close() {},
      }),
    }),
  })
  const id = "paced-visits"
  const surface: number[] = []
  const f = fixture({ clear: () => surface.push(f.drawn.length) })
  const reads: Array<() => Promise<void>> = []
  const controlVideo: MakoBridge["controlVideo"] = (conversation, viewer, box, sourceId) =>
    new Promise((answer) => {
      reads.push(async () => {
        assert.equal(sourceId, host.preview(id)?.activity.sourceId)
        answer(encodeControlVideoBatch(await host.read(conversation, viewer, box, sourceId)))
      })
    })
  const visibility = Object.assign(new EventTarget(), { hidden: false })
  const old = controlPreviewStore.get()
  const watches: ReturnType<typeof watchControlVideo>[] = []
  Object.assign(globalThis, { window: { mako: { controlVideo } }, document: visibility })
  t.after(async () => {
    for (const watch of watches) watch.stop()
    f.restore()
    controlPreviewStore.set(old)
    host.close()
    await gateway.close()
  })
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
  const packet = async (sequence: number) => {
    const common = { width: 640, height: 400, capturedAt: sequence, sequence, data: Uint8Array.of(1) }
    deliver({ kind: "data", data: encodeControlVideo(sequence === 1
      ? { ...common, kind: "key", description: Uint8Array.of(1, 66, 0, 30) }
      : { ...common, kind: sequence === 0 ? "poster" : "delta" }) })
    await flush()
  }
  const visit = async () => {
    const activity = { conversationId: id, kind: "browser", operation: "click", target: "same", status: "running", updatedAt: 1, sourceId: crypto.randomUUID() } as const
    host.activity("t-0123456789abcdef", activity)
    receiveControlActivity(activity)
    controlPreviewStore.set({ previews: { [id]: host.preview(id) } })
    const watch = watchControlVideo(id, {
      box: () => undefined,
      packet: (bytes) => f.player.push(bytes),
      reset: () => f.player.restart(),
    })
    watches.push(watch)
    const poster = reads.shift()!()
    await flush()
    await packet(0)
    await poster
    await flush()
    return watch
  }
  const fill = async () => {
    for (let i = 1; i <= 14; i++) await packet(i)
    await reads.shift()!()
    await flush()
    assert.equal(reads.length, 0, "Two packets are still waiting behind a full decoder")
    await packet(15)
  }

  // A → B → A with the same title, timestamp, dimensions, sequences and codec.
  const a = await visit()
  await fill()
  const first = f.decoders[0]!
  first.finish(101, 1)
  assert.equal(f.callbacks.size, 1)
  const b = await visit()
  assert.equal(first.state, "closed")
  assert.equal(f.callbacks.size, 0)
  first.finish(102, 2)
  const held = reads.shift()!()
  const last = await visit()
  await held
  a.stop()
  b.stop()
  assert.deepEqual(first.submitted, Array.from({ length: 12 }, (_, i) => i + 1), "No delta from the old batch reached a replacement decoder")
  assert.equal(f.player.stats.skipped, 0, "No stale delta reached the player")
  await f.finish(1, 200)
  await f.finish(0, 100)
  f.refresh()
  assert.deepEqual(f.closed, [101, 102, 200, 100])
  assert.deepEqual(f.drawn, [])
  assert.equal(reads.length, 1, "Only the new visit may keep reading")

  await fill()
  const pause = CONTROL_VIDEO_ENDINGS.paused
  deliver({ kind: "ended", problem: problem(pause.type, pause.title, crypto.randomUUID(), "not-applied") })
  await flush()
  assert.equal(host.preview(id)?.paused, true)
  const current = f.decoders[1]!
  current.finish(312, 12)
  f.refresh()
  await flush()
  assert.equal(reads.length, 1)
  await reads.shift()!()
  await flush()
  assert.deepEqual(current.submitted, Array.from({ length: 15 }, (_, i) => i + 1), "The paused viewer drained both the batch tail and the final queued packet")
  current.finish(315, 15)
  f.refresh()
  const clears = surface.length
  visibility.hidden = true
  visibility.dispatchEvent(new Event("visibilitychange"))
  assert.equal(surface.length, clears)
  assert.deepEqual(f.drawn, [12, 15])
  assert.equal(reads.length, 0)
  last.stop()
  f.player.close()
  await f.finish(2, 300)
  current.finish(316, 16)
  f.refresh()
  assert.deepEqual(f.drawn, [12, 15])
  assert.deepEqual(f.closed.slice(-2), [300, 316])
  assert.deepEqual(f.errors, [])
})
