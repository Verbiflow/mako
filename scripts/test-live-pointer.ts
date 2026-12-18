import assert from "node:assert/strict"
import { z } from "zod"
import { WebSocketServer } from "ws"
import { BrowserConnection } from "../packages/control-runtime/src/browser-connection.js"
import { LivePointer, type LivePointerSample } from "../packages/control-runtime/src/live-pointer.js"
import { GLIDE_MAX_MS, GLIDE_MIN_MS, glideMs } from "../packages/control-runtime/src/pointer-motion.js"
import { ControlPreviews } from "../packages/host/src/control/previews.js"
import type { BrowserTarget, ControlPointer } from "../packages/control-runtime/src/contracts.js"

// The live view's pointer: while someone watches, each mouse event waits for the pointer to glide there, the same
// glide a recording draws; nobody watching, nothing waits. Events keep their order.
const view = { width: 1280, height: 720 }
const diagonal = Math.hypot(view.width, view.height)
assert.equal(glideMs(0, diagonal), GLIDE_MIN_MS)
assert.equal(glideMs(diagonal, diagonal), GLIDE_MAX_MS)
assert.ok(GLIDE_MAX_MS <= 700, "A watched agent waits at most about two thirds of a second a move")

// A fake clock and its timers, so the order is proven by the clock and not by luck. Time runs in fractions of a
// millisecond and the clock reads whole ones, as Date.now does: two calls a fraction apart can read different
// milliseconds. `advance` fires each timer due by `to` in the order it falls due, letting promise chains run between.
let real = 10_000.95
const now = () => Math.floor(real)
const timers: { due: number; fire: () => void }[] = []
const sleep = (ms: number) => new Promise<void>((resolve) => timers.push({ due: real + ms, fire: resolve }))
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
const advance = async (to: number) => {
  for (;;) {
    await settle()
    timers.sort((a, b) => a.due - b.due)
    const next = timers[0]
    if (!next || next.due > to) break
    timers.shift()
    real = Math.max(real, next.due)
    next.fire()
  }
  real = Math.max(real, to)
  await settle()
}

const heard: LivePointerSample[] = []
const order: string[] = []
const live = new LivePointer(() => view, (sample) => heard.push(sample), now, sleep)
const first = live.gate({ x: 100, y: 100, type: "mouseMoved", buttons: 0 })
const glide = glideMs(Math.hypot(540, 260), diagonal)
assert.ok(first instanceof Promise, "A move waits")
assert.deepEqual(heard[0], { at: now() + glide, x: 100, y: 100, pressed: false, glideMs: glide, ...view }, "and the view hears where and when first")
void first.then(() => order.push("move"))
// The clock ticks over between the move and the press, a tenth of a millisecond apart. On a timer of its own the press
// would wait a millisecond less than the move and leave first.
real += 0.1
const press = live.gate({ x: 100, y: 100, type: "mousePressed", buttons: 1 })
assert.ok(press instanceof Promise && heard[1]!.at === heard[0]!.at && heard[1]!.pressed, "A press right behind it waits for the move, not longer")
void press.then(() => order.push("press"))
await advance(heard[0]!.at + 1)
assert.deepEqual(order, ["move", "press"], "The press is let through after the move it follows, though the clock ticked between them")
assert.equal(live.gate({ x: 100, y: 100, type: "mouseReleased", buttons: 0 }), undefined, "A release in place, nothing held, goes at once")
const dragged = live.gate({ x: 101, y: 140, type: "mouseMoved", buttons: 1 })
assert.equal(dragged, undefined, "A drag's step goes at once")
assert.equal(heard.at(-1)!.glideMs, 0)
// An event with no wait of its own still waits for one held ahead of it: here the move's timer fires late, after the
// clock passed its time, and the press behind it must not overtake it.
order.length = 0
const far = live.gate({ x: 1200, y: 700, type: "mouseMoved", buttons: 0 })
assert.ok(far instanceof Promise)
void far.then(() => order.push("far move"))
real = heard.at(-1)!.at + 40
const late = live.gate({ x: 1200, y: 700, type: "mousePressed", buttons: 1 })
assert.ok(late instanceof Promise, "A press with no wait left still waits behind a held move")
void late.then(() => order.push("press"))
await advance(real)
assert.deepEqual(order, ["far move", "press"])
assert.equal(timers.length, 0, "nothing is left waiting")
const unknown = new LivePointer(() => undefined, () => assert.fail("nothing is said without the page's size"))
assert.equal(unknown.gate({ x: 1, y: 1, type: "mouseMoved", buttons: 0 }), undefined, "Without the page's size, nothing waits")

// Through a connection: a gated move holds its event, the next keeps its place behind it, and a cancel during the
// wait sends nothing.
const server = new WebSocketServer({ host: "127.0.0.1", port: 0 })
await new Promise<void>((resolve) => server.once("listening", resolve))
const received: { method: string; type?: string; at: number }[] = []
server.on("connection", (socket) => socket.on("message", (data) => {
  const { id, method, params } = JSON.parse(data.toString())
  received.push({ method, type: params?.type, at: performance.now() })
  socket.send(JSON.stringify({ id, result: {} }))
}))
const address = z.object({ port: z.number() }).parse(server.address())
const connection = await BrowserConnection.connect(`ws://127.0.0.1:${address.port}`, AbortSignal.timeout(1000))
try {
  const samples: LivePointerSample[] = []
  const gated = new LivePointer(() => view, (sample) => samples.push(sample))
  const ungate = connection.gateInput("page", gated.gate)
  const started = performance.now()
  const moved = connection.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1200, y: 700, buttons: 0 }, AbortSignal.timeout(2000), "page")
  const pressed = connection.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 1200, y: 700, buttons: 1 }, AbortSignal.timeout(2000), "page")
  const other = connection.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5, buttons: 0 }, AbortSignal.timeout(2000), "other-page")
  await Promise.all([moved, pressed, other])
  const wait = samples[0]!.glideMs
  assert.deepEqual(received.map((each) => each.type), ["mouseMoved", "mouseMoved", "mousePressed"], "Another page's input isn't held; this page's keeps its order")
  assert.ok(received[1]!.at - started >= wait - 5, `The move waited for the pointer: ${Math.round(received[1]!.at - started)} ms for a ${wait} ms glide`)
  assert.ok(received[1]!.at - started < wait + 120, "and not much longer")
  received.length = 0
  const cancel = new AbortController()
  const cancelled = connection.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 10, buttons: 0 }, cancel.signal, "page")
  cancel.abort()
  await assert.rejects(cancelled, (error: Error & { detail?: { outcome?: string } }) => error.detail?.outcome === "not-dispatched")
  await new Promise((resolve) => setTimeout(resolve, GLIDE_MAX_MS + 30))
  assert.equal(received.length, 0, "An input cancelled while the pointer travels is never sent")
  ungate()
  const at = performance.now()
  await connection.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1000, y: 100, buttons: 0 }, AbortSignal.timeout(2000), "page")
  assert.ok(performance.now() - at < 60, "Ungated, input goes at once")
} finally {
  connection.close()
  server.close()
}

// The host follows the pointer only while a watcher watches the preview, and tells the desk where it goes.
const target: BrowserTarget = { browser: "fixture", tab: "tab-1", lease: "lease-1", generation: "generation-1" }
let following = 0
let stops = 0
let gateSample: ((sample: LivePointerSample) => void) | undefined
const pointers: ControlPointer[] = []
const previews = new ControlPreviews({
  previewStream: async () => async () => {},
  previewResized: async () => {},
  previewPoster: async () => assert.fail("no poster"),
  previewPointer: async (_owner, _target, authorize, listener) => {
    authorize()
    following++
    gateSample = listener
    return () => {
      stops++
      gateSample = undefined
    }
  },
}, async (image) => image, () => {}, {}, (pointer) => pointers.push(pointer))
previews.observe({ conversationId: "task", kind: "browser", operation: "click", target: "fixture:tab", status: "running" })
previews.browserTarget("task", target, () => {})
assert.equal(following, 0, "Nobody watching: the pointer isn't followed and input never waits")
previews.read("task", true, "card")
await new Promise((resolve) => setTimeout(resolve, 10))
assert.equal(following, 1, "A watcher starts it")
previews.read("task", true, "card")
await new Promise((resolve) => setTimeout(resolve, 10))
assert.equal(following, 1, "once")
gateSample!({ at: 1, x: 2, y: 3, pressed: false, glideMs: 140, width: 1280, height: 720 })
assert.deepEqual(pointers, [{ conversationId: "task", sourceId: previews.sourceId("task"), at: 1, x: 2, y: 3, pressed: false, glideMs: 140, width: 1280, height: 720 }])
previews.read("task", false, "card")
assert.equal(stops, 1, "The last watcher leaving stops it")
previews.close()
console.log("live pointer: input waits for the pointer only while watched, within budget, in order; the host follows and tells")
