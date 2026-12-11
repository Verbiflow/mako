import assert from "node:assert/strict"
import { NativePointerAnnouncer, NativePointerGeometry, nativePointVisible } from "../packages/control-runtime/src/native-pointer.js"
import { GLIDE_MAX_MS, GLIDE_MIN_MS, pointerAt } from "../packages/control-runtime/src/pointer-motion.js"
import type { ControlPointer, NativePointRequest } from "../packages/control-runtime/src/contracts.js"
import type { ScreenPointer } from "../packages/host/src/contracts/desktop-channel.js"
import { NativePointers } from "../packages/host/src/control/native-pointers.js"
import { startControlService } from "../packages/host/src/control/service.js"
import { agentPointerMove, displayOverlap } from "../packages/host/src/contracts/agent-pointer.js"

// The agent's pointer for native computer use: where a driver action lands in the window's points, whether the person
// can see it on their screen, and the host's gate, which holds the action for the glide only while someone watches.

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// --- Where an action lands, from the driver's own read of the window ------------------------------------------------
// A 900×600-point window at (200, 160) on the screen, pictured 1568 pixels wide, as the driver reports it.
const state = {
  pid: 42,
  window_id: 7,
  snapshot_id: "s0000000d",
  window_bounds: { x: 200, y: 160, width: 900, height: 600 },
  screenshot_width: 1568,
  screenshot_height: 1045,
  screenshot_frame_valid: true,
  elements: [
    { element_index: 1, element_token: "s0000000d:1", role: "AXButton", frame: { x: 300, y: 260, w: 100, h: 40 } },
    { element_index: 2, element_token: "s0000000d:2", role: "AXGroup", frame: { x: 0, y: 0, w: 0, h: 0 } },
    { element_index: 3, element_token: "s0000000d:3", role: "AXButton", frame: { x: 1500, y: 260, w: 20, h: 20 } },
  ],
}
const geometry = new NativePointerGeometry()
assert.equal(geometry.plan("click", { pid: 42, window_id: 7, x: 10, y: 10 }), undefined, "Before any read, a point isn't known")
geometry.remember(state)
const scale = 1568 / 900
const pixels = geometry.plan("click", { pid: 42, window_id: 7, x: 450 * scale, y: 150 * (1045 / 600) })!
assert.deepEqual(pixels.window, { pid: 42, windowId: 7 })
assert.deepEqual(pixels.bounds, state.window_bounds)
assert.equal(pixels.points.length, 1)
assert.ok(Math.abs(pixels.points[0]!.x - 450) < 1e-9 && Math.abs(pixels.points[0]!.y - 150) < 1e-9, "Picture pixels become window points")
assert.equal(pixels.points[0]!.kind, "press")
const byToken = geometry.plan("click", { element_token: "s0000000d:1" })!
assert.deepEqual(byToken.points, [{ x: 150, y: 120, kind: "press" }], "A token lands on its element's centre, in window points, and finds its window")
assert.deepEqual(geometry.plan("double_click", { element_index: 1, snapshot_id: "s0000000d", pid: 42, window_id: 7 })?.points, [{ x: 150, y: 120, kind: "press" }])
assert.equal(geometry.plan("click", { element_token: "s0000000d:2" }), undefined, "An element without a frame has no point")
assert.equal(geometry.plan("click", { element_token: "s0000000d:3" }), undefined, "nor one outside its window")
assert.equal(geometry.plan("click", { element_token: "s00000099:1" }), undefined, "nor a token from a snapshot never read")
assert.equal(geometry.plan("click", { pid: 42, window_id: 7, x: 10, y: 10, from_zoom: true }), undefined, "A zoomed picture's pixels aren't the window's")
assert.equal(geometry.plan("type_text", { pid: 42, window_id: 7, text: "hi" }), undefined, "Keys don't move the pointer")
assert.deepEqual(geometry.plan("scroll", { pid: 42, window_id: 7, x: 0, y: 0, direction: "down" })?.points, [{ x: 0, y: 0, kind: "move" }], "A scroll moves without a press")
const drag = geometry.plan("drag", { pid: 42, window_id: 7, from_x: 0, from_y: 0, to_x: 1568, to_y: 1045, duration_ms: 600 })!
assert.deepEqual(drag.points, [{ x: 0, y: 0, kind: "press" }, { x: 900, y: 600, kind: "drag" }])
assert.equal(drag.dragMs, 600)
assert.equal(geometry.plan("drag", { pid: 42, window_id: 7, from_x: 0, from_y: 0, to_x: 1568, to_y: 1045 })?.dragMs, 500, "The driver's default drag length")
// A later read without a picture moves the window and keeps its scale.
geometry.remember({ pid: 42, window_id: 7, window_bounds: { x: 0, y: 0, width: 900, height: 600 } })
assert.deepEqual(geometry.plan("click", { pid: 42, window_id: 7, x: 1568, y: 0 })?.bounds, { x: 0, y: 0, width: 900, height: 600 })

// --- Whether the person sees it -------------------------------------------------------------------------------------
const request: NativePointRequest = { window: { pid: 42, windowId: 7 }, bounds: { x: 200, y: 160, width: 900, height: 600 }, points: [{ x: 450, y: 150, kind: "press" }] }
// A type, not an interface: the driver's reply is JSON, and only a type's fields are known to be JSON values.
type Row = {
  pid?: number
  window_id?: number
  z_index?: number
  layer?: number
  is_on_screen?: boolean
  bounds?: { x: number; y: number; width: number; height: number }
}
const onScreen = (others: Row[], target: Row = {}) => ({
  windows: [
    ...others,
    { pid: 42, window_id: 7, z_index: 5, layer: 0, is_on_screen: true, bounds: request.bounds, ...target },
    { pid: 9, window_id: 1, z_index: 1, layer: 0, is_on_screen: true, bounds: { x: 0, y: 0, width: 3000, height: 2000 } },
  ],
})
assert.equal(nativePointVisible(onScreen([]), request), true, "In front: visible")
assert.equal(nativePointVisible(onScreen([{ pid: 9, window_id: 2, z_index: 8, layer: 0, bounds: { x: 600, y: 280, width: 100, height: 100 } }]), request), false, "A window in front over the point hides it")
assert.equal(nativePointVisible(onScreen([{ pid: 42, window_id: 8, z_index: 8, layer: 0, bounds: { x: 600, y: 280, width: 100, height: 100 } }]), request), false, "even the same app's")
assert.equal(nativePointVisible(onScreen([{ pid: 9, window_id: 2, z_index: 8, layer: 0, bounds: { x: 900, y: 600, width: 100, height: 100 } }]), request), true, "One in front elsewhere doesn't")
assert.equal(nativePointVisible(onScreen([{ pid: 9, window_id: 3, z_index: 9, layer: 25, bounds: { x: 0, y: 0, width: 3000, height: 30 } }, { pid: 9, window_id: 4, z_index: 10, layer: 1000, bounds: { x: 0, y: 0, width: 3000, height: 2000 } }]), request), true, "The menu bar and overlays (Mako's own pointer's) don't cover")
assert.equal(nativePointVisible(onScreen([], { is_on_screen: false }), request), false, "Off screen: not visible")
assert.equal(nativePointVisible({ windows: [] }, request), false, "Not on this Space: not visible")
assert.equal(nativePointVisible(undefined, request), false, "Unknown: not visible")
const dragged = { ...request, points: [{ x: 10, y: 10, kind: "press" as const }, { x: 450, y: 150, kind: "drag" as const }] }
assert.equal(nativePointVisible(onScreen([{ pid: 9, window_id: 2, z_index: 8, layer: 0, bounds: { x: 600, y: 280, width: 100, height: 100 } }]), dragged), false, "A drag needs both ends seen")

// --- Where the overlay draws it -------------------------------------------------------------------------------------
const second = { x: 1352, y: 0, width: 2560, height: 1080 }
assert.equal(displayOverlap({ x: 200, y: 160, width: 900, height: 600 }, second), 0, "A window on the first display isn't on the second")
assert.equal(displayOverlap({ x: 1300, y: 160, width: 100, height: 100 }, second), 4_800)
assert.deepEqual(
  agentPointerMove({ conversationId: "t", at: 5, x: 450, y: 150, pressed: true, glideMs: 150, width: 900, height: 600, screen: { x: 1500, y: 200, width: 900, height: 600 } }, second),
  { id: "t", at: 5, x: 450, y: 150, pressed: true, glideMs: 150, width: 900, height: 600, left: 148, top: 200 },
  "The window's corner is measured from its display's"
)

// --- The host's gate ------------------------------------------------------------------------------------------------
const desk: ControlPointer[] = []
const screen: ScreenPointer[] = []
let deskWatching = false
let screenShows = true
let turnOver = false
const pointers = new NativePointers({
  watching: () => deskWatching,
  desk: (pointer) => desk.push(pointer),
  screen: async (pointer) => {
    screen.push(pointer)
    return !("leave" in pointer) && screenShows
  },
  checkMs: 20,
})
const authorize = () => {
  if (turnOver) throw new Error("turn over")
}
const visible = { ...request, visible: true }

// Nobody watching (the screen says it doesn't show, the desk doesn't watch): no wait.
screenShows = false
let started = performance.now()
assert.deepEqual(await pointers.point("thread", visible, authorize), { heldMs: 0, screen: true })
assert.ok(performance.now() - started < 50, "An unwatched action goes at once")
assert.equal(desk.length, 0, "The desk isn't told while nobody watches it")

// The person's screen shows it: the action waits for the glide.
screenShows = true
screen.length = 0
started = performance.now()
const held = await pointers.point("thread", { ...visible, points: [{ x: 10, y: 590, kind: "press" }] }, authorize)
const took = performance.now() - started
const shown = screen[0]
assert.ok(shown && !("leave" in shown), "The screen hears the move")
assert.ok(!("leave" in shown) && shown.glideMs >= GLIDE_MIN_MS && shown.glideMs <= GLIDE_MAX_MS, "with a live glide")
assert.ok(!("leave" in shown) && shown.pressed && shown.x === 10 && shown.y === 590 && shown.width === 900 && shown.screen.x === 200, "where it lands, in the window's points, with the window's frame")
assert.ok(held.heldMs >= GLIDE_MIN_MS - 5 && took < GLIDE_MAX_MS + 60, `It held ${held.heldMs} ms, ${Math.round(took)} ms in all`)
const released = screen[1]
assert.ok(
  released && !("leave" in released) && !released.pressed && released.at === shown.at + 40 && released.x === 10 && released.glideMs === 0,
  "A click's release follows its press, where it pressed"
)

// The next click glides from the last one, not from a press held down: its sample isn't drawn as a drag.
screen.length = 0
await pointers.point("thread", { ...visible, points: [{ x: 600, y: 100, kind: "press" }] }, authorize)
const moves = screen.filter((each): each is Exclude<ScreenPointer, { leave: true }> => !("leave" in each))
const nextPress = moves[0]
assert.ok(nextPress && nextPress.pressed && nextPress.glideMs >= GLIDE_MIN_MS, "It glides there")
// The sample reaches the screen as its glide starts: the pointer must still be on the last click then, not most of
// the way over, which is how a press after a press (a drag) would be drawn.
const setOff = pointerAt([released, nextPress], nextPress.at - nextPress.glideMs + 1, { width: 900, height: 600 }).pose
assert.ok(setOff && setOff.x < 20, `As the glide starts the pointer is still on the last click, at ${setOff?.x.toFixed(0)}`)
const arrived = pointerAt([released, nextPress], nextPress.at, { width: 900, height: 600 }).pose
assert.ok(arrived && Math.abs(arrived.x - 600) < 1, "and it lands as the click does")

// A covered point isn't drawn on the screen and isn't held for it; the pointer already there leaves.
screen.length = 0
started = performance.now()
assert.deepEqual(await pointers.point("thread", { ...request, visible: false }, authorize), { heldMs: 0, screen: true })
assert.ok(performance.now() - started < 50)
assert.deepEqual(screen, [{ conversationId: "thread", leave: true }], "Not shown over another window: it leaves the screen")

// The desk watching: it hears the move and the action waits for it, even with the screen not showing.
deskWatching = true
screenShows = false
started = performance.now()
const watched = await pointers.point("thread", { ...visible, points: [{ x: 890, y: 10, kind: "move" }] }, authorize)
assert.equal(desk.length, 1)
assert.equal(desk[0]!.pressed, false, "A scroll's move doesn't press")
assert.ok(watched.heldMs >= GLIDE_MIN_MS - 5, "A watched card holds the action too")
deskWatching = false

// A drag: the pointer glides to its start and presses; its end is drawn over the driver's drag, which isn't held.
screenShows = true
screen.length = 0
started = performance.now()
const dragHeld = await pointers.point("thread", { ...visible, points: [{ x: 100, y: 100, kind: "press" }, { x: 800, y: 500, kind: "drag" }], dragMs: 600 }, authorize)
assert.ok(dragHeld.heldMs < GLIDE_MAX_MS + 60, "The drag's own length isn't added")
const [pressAt, end] = screen.filter((each): each is Exclude<ScreenPointer, { leave: true }> => !("leave" in each))
assert.ok(pressAt && end && end.at - pressAt.at === 600 && end.glideMs === 600 && end.pressed && end.x === 800, "Its end lands as the drag does")

// Another window: the pointer comes in afresh from its middle; the turn ending takes the pointer off the screen.
screen.length = 0
await pointers.point("thread", { ...visible, window: { pid: 42, windowId: 8 } }, authorize)
turnOver = true
await sleep(80)
assert.deepEqual(screen.at(-1), { conversationId: "thread", leave: true }, "The turn's end takes the pointer off the screen")
pointers.close()

// --- The agent's side: never held past its limit, never failed -----------------------------------------------------
assert.deepEqual(await new NativePointerAnnouncer({}).before(request), { heldMs: 0 }, "Without a host, nothing waits")
const failing = new NativePointerAnnouncer({ MAKO_CONTROL_URL: "http://127.0.0.1:1/browser", MAKO_CONTROL_TOKEN: "t" }, async () => {
  throw new Error("refused")
})
assert.deepEqual(await failing.before(request), { heldMs: 0 }, "A failed request lets the action go")
const remote = new NativePointerAnnouncer({ MAKO_CONTROL_URL: "http://example.com/browser", MAKO_CONTROL_TOKEN: "t" }, async () => assert.fail("only the loopback host is asked"))
assert.deepEqual(await remote.before(request), { heldMs: 0 })

// --- Through the host's control service, as a control session asks ------------------------------------------------
let shows = true
const served = new NativePointers({ watching: () => false, desk: () => {}, screen: async (pointer) => !("leave" in pointer) && shows })
// SAFETY: the pointer route never reaches the browser; closing the service and revoking a grant call only these two.
const browser = { close() {}, releaseOwner: async () => ({ released: 0, closed: 0 }) } as never
const service = await startControlService(browser, () => {}, undefined, undefined, served)
try {
  const credentials = service.mint("thread", "binding")
  const announcer = new NativePointerAnnouncer({ MAKO_CONTROL_URL: credentials.url, MAKO_CONTROL_TOKEN: credentials.token })
  const watchedMs: number[] = []
  const unwatchedMs: number[] = []
  const heldFor: number[] = []
  const timings = { watched: watchedMs, unwatched: unwatchedMs, held: heldFor }
  // The process's first request sets up its HTTP client; an agent's session has long done so.
  shows = false
  await announcer.before({ ...request, visible: true })
  for (let i = 0; i < 20; i++) {
    shows = i % 2 === 0
    const at = performance.now()
    const { heldMs } = await announcer.before({ ...request, visible: true, points: [{ x: shows ? (i % 4 === 0 ? 20 : 880) : 450, y: 300, kind: "press" }] })
    const ms = performance.now() - at
    if (shows) {
      timings.watched.push(ms)
      timings.held.push(heldMs)
      assert.ok(heldMs >= GLIDE_MIN_MS - 5 && ms < GLIDE_MAX_MS + 80, `Watched: held ${heldMs} ms, ${ms.toFixed(1)} ms in all`)
    } else {
      timings.unwatched.push(ms)
      assert.equal(heldMs, 0)
    }
  }
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]!
  const overhead = timings.watched.map((ms, i) => ms - timings.held[i]!)
  assert.ok(median(timings.unwatched) < 20, "Unwatched, the request costs a loopback round trip")
  service.revoke("thread", "binding").catch(() => {})
  console.log(
    `native pointer: unwatched action +${median(timings.unwatched).toFixed(1)} ms (median of ${timings.unwatched.length}); ` +
      `watched action held ${median(timings.held)} ms for the glide, +${median(overhead).toFixed(1)} ms besides`
  )
} finally {
  service.close()
}
console.log("native pointer: points map to the window, covered points stay off the screen, actions wait only while watched")
