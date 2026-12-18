import assert from "node:assert/strict"
import {
  CAPTION_HOLD_MS,
  MOTION_LOOKAHEAD_MS,
  ZOOM_SCALE,
  captionAt,
  ease,
  nextMotionAt,
  recordingPointerAt,
  zoomAt,
} from "../packages/control-runtime/src/recording-motion.js"
import {
  APPEAR_MS,
  GLIDE_MAX_MS,
  GLIDE_MIN_MS,
  IDLE_AFTER_MS,
  LEAVE_MS,
  POINTER_REST_HEADING,
  PRESS_MS,
  glideEase,
  glideMs,
  glidePath,
  pointerAt,
  rippleAt,
  type PointerSample,
} from "../packages/control-runtime/src/pointer-motion.js"
import {
  POINTER_ACCENT,
  pointerBox,
  pointerHeight,
  pointerSvg,
  poseCssTransform,
  poseMatrix,
} from "../packages/control-runtime/src/pointer-art.js"

// The agent's pointer moves the same way in the live view and in a recording: an ease along a scored arc, landing
// on each target at the moment input reached it. These are the rules every renderer draws by.
const view = { width: 1280, height: 720 }
const diagonal = Math.hypot(view.width, view.height)
const origin = { x: 640, y: 360 }

assert.equal(ease(0), 0)
assert.equal(ease(1), 1)
assert.ok(ease(0.5) > 0.49 && ease(0.5) < 0.51, "The zoom's easing is symmetric")

// The ease gathers speed from rest, never jumps off its start, never overshoots, and settles to rest at the end.
assert.equal(glideEase(0), 0)
assert.equal(glideEase(1), 1)
let fastest = 0,
  fastestAt = 0,
  last = 0
for (let i = 1; i <= 1000; i++) {
  const value = glideEase(i / 1000)
  assert.ok(value >= last && value <= 1, "It only moves forward and stops on its target")
  if ((value - last) * 1000 > fastest) [fastest, fastestAt] = [(value - last) * 1000, i / 1000]
  last = value
}
assert.ok(fastest < 2.2 && fastestAt > 0.3, `Its peak speed is ${fastest.toFixed(2)}× its average, ${fastestAt} of the way`)
assert.ok(glideEase(0.02) < 0.01 && 1 - glideEase(0.98) < 0.001, "It starts and ends at rest")

assert.equal(glideMs(0, diagonal), GLIDE_MIN_MS)
assert.equal(glideMs(diagonal, diagonal), GLIDE_MAX_MS)
assert.ok(glideMs(100, diagonal) < glideMs(600, diagonal), "Farther targets take longer")
assert.ok(MOTION_LOOKAHEAD_MS > GLIDE_MAX_MS, "The encoder trails capture by more than the longest glide")
// The longest move travels at most about a twentieth of the picture per frame at 60 fps, so it reads as motion.
const across = [{ at: 0, x: 40, y: 40, pressed: false }, { at: 2000, x: 1240, y: 680, pressed: false }]
let widest = 0
for (let at = 1000; at <= 2000; at += 1000 / 60) {
  const [a, b] = [pointerAt(across, at, view).pose!, pointerAt(across, at + 1000 / 60, view).pose!]
  widest = Math.max(widest, Math.hypot(b.x - a.x, b.y - a.y))
}
assert.ok(widest < diagonal / 18, `A frame moves it at most ${widest.toFixed(1)} px of a ${diagonal.toFixed(0)} px diagonal`)

// Paths: short hops are straight, long moves arc, and an arc near an edge bows back into the picture.
const hop = glidePath({ x: 100, y: 100 }, { x: 140, y: 110 }, view)
assert.equal(hop.c1.x, 100 + 40 / 3, "A short hop goes straight")
const long = glidePath({ x: 100, y: 400 }, { x: 1100, y: 400 }, view)
assert.ok(long.c1.y < 400, "A long move bows upward, as a wrist does")
const edge = glidePath({ x: 100, y: 12 }, { x: 1100, y: 12 }, view)
assert.ok(edge.c1.y > 12 && edge.c2.y > 12, "Along the top edge it bows down, staying in the picture")

// A click at (100, 100) at 1 s, then one at (900, 500) at 3 s: move, press and release each.
const click = (at: number, x: number, y: number): PointerSample[] => [
  { at, x, y, pressed: false },
  { at: at + 1, x, y, pressed: true },
  { at: at + 2, x, y, pressed: false },
]
const samples = [...click(1000, 100, 100), ...click(3000, 900, 500)]
const first = glideMs(Math.hypot(100 - origin.x, 100 - origin.y), diagonal)

assert.equal(pointerAt(samples, 1000 - first - 1, view).pose, undefined, "No pointer before its first move")
const appearing = pointerAt(samples, 1000 - first + APPEAR_MS / 4, view).pose!
assert.ok(appearing.opacity > 0 && appearing.opacity < 1 && appearing.blur > 0 && appearing.scale < 1, "It appears with a fade, a blur and a grow")
const arrived = pointerAt(samples, 1000, view).pose!
assert.deepEqual([arrived.x, arrived.y, arrived.opacity, arrived.blur], [100, 100, 1, 0], "The tip is on the target when input lands")

const second = glideMs(Math.hypot(800, 400), diagonal)
const resting = pointerAt(samples, 3000 - second - 1, view).pose!
assert.deepEqual([resting.x, resting.y, resting.lean, resting.stretch], [100, 100, 0, 1], "Between actions it rests at its heading")
const halfway = pointerAt(samples, 3000 - second / 2, view).pose!
assert.ok(halfway.x > 300 && halfway.x < 950, `Midway it is between the targets: ${JSON.stringify(halfway)}`)
const facing = (pose: { lean: number; travel: number }) => ((((POINTER_REST_HEADING + pose.lean - pose.travel + 180) % 360) + 360) % 360) - 180
assert.ok(Math.abs(facing(halfway)) < 2, `Midway its tip faces its travel: ${facing(halfway).toFixed(1)}° off`)
assert.ok(halfway.stretch > 1 && halfway.stretch <= 1.12, "and it stretches a little with speed")
assert.ok(Math.abs(pointerAt(samples, 3000 - second * 0.03, view).pose!.lean) < 10, "Landing, it has turned back to rest")
const landed = pointerAt(samples, 3000, view).pose!
assert.deepEqual([landed.x, landed.y, landed.lean], [900, 500, 0])
// Straight away from its rest heading it turns one way the whole move, never flipping from frame to frame.
const away = [{ at: 0, x: 300, y: 100, pressed: false }, { at: 3000, x: 600, y: 620, pressed: false }]
let turnedBefore = 0
for (let at = 2000; at <= 3000; at += 4) {
  const lean = pointerAt(away, at, view).pose!.lean
  assert.ok(Math.abs(lean - turnedBefore) < 20, `It turns smoothly: ${turnedBefore.toFixed(1)}° then ${lean.toFixed(1)}° at ${at}`)
  turnedBefore = lean
}
// A short hop only tilts toward its travel.
const tilt = [{ at: 0, x: 400, y: 300, pressed: false }, { at: 1000, x: 480, y: 340, pressed: false }]
for (let at = 600; at <= 1000; at += 8) assert.ok(Math.abs(pointerAt(tilt, at, view).pose!.lean) <= 40)

// Many quick moves with the button held, as a drag sends, follow the hand straight away.
const drag = [{ at: 500, x: 100, y: 100, pressed: true }, ...Array.from({ length: 10 }, (_, index) => ({ at: 516 + index * 16, x: 120 + index * 20, y: 100, pressed: true }))]
let previous = -Infinity
for (let at = 500; at <= 680; at += 4) {
  const x = pointerAt(drag, at, view).pose!.x
  assert.ok(x >= previous - 1, `A drag moves forward: ${x} after ${previous} at ${at}`)
  previous = x
}

// After a click the pointer stays on its target a moment, even when the next input follows closely.
const quick = [{ at: 1000, x: 100, y: 100, pressed: true }, { at: 1120, x: 300, y: 100, pressed: false }]
assert.equal(pointerAt(quick, 1060, view).pose?.x, 100, "A click is seen before the pointer leaves")
assert.ok(pointerAt(quick, 1100, view).pose!.x > 100, "and it still lands on time")
assert.equal(pointerAt(quick, 1120, view).pose?.x, 300)
assert.ok(pointerAt(quick, 1040, view).pose!.scale < 1, "It squashes as the button goes down")

assert.equal(pointerAt(samples, 1001 + PRESS_MS / 2, view).press?.at, 1001, "A click's ripple plays")
assert.equal(pointerAt(samples, 1001 + PRESS_MS, view).press, undefined, "and ends")
assert.ok(rippleAt(0).radius < rippleAt(PRESS_MS / 2).radius && rippleAt(PRESS_MS).stroke === 0, "A ripple widens and fades out")

// A live sender can choose the move's length: the pointer leaves exactly that long before the input.
const chosen = [{ at: 1000, x: 100, y: 100, pressed: false }, { at: 2000, x: 900, y: 100, pressed: false, glideMs: 200 }]
assert.equal(pointerAt(chosen, 1799, view).pose!.x, 100)
assert.ok(pointerAt(chosen, 1900, view).pose!.x > 100)

// While the agent works with the pointer still, it drifts by a little; it never drifts in a recording's stillness.
const still = [{ at: 0, x: 400, y: 300, pressed: false }]
const thinking = pointerAt(still, IDLE_AFTER_MS + 900, view, { working: true }).pose!
assert.ok(Math.abs(thinking.driftX) + Math.abs(thinking.driftY) > 0.05, "A thinking agent's pointer drifts")
assert.ok(Math.abs(thinking.driftX) < 1 && Math.abs(thinking.driftY) < 1, "by about a pixel")
assert.deepEqual([pointerAt(still, IDLE_AFTER_MS + 900, view).pose!.driftX], [0], "Without work it stays still")
assert.equal(pointerAt(still, IDLE_AFTER_MS - 1, view, { working: true }).pose!.driftX, 0, "and it rests first")
// Leaving: a fade and a blur once the view stops being live.
const leaving = pointerAt(still, 5000 + LEAVE_MS / 2, view, { leaveAt: 5000 }).pose!
assert.ok(leaving.opacity > 0 && leaving.opacity < 1 && leaving.blur > 0)
// Once it has left there is nothing to draw, so the live view stops its frames.
assert.equal(pointerAt(still, 5000 + LEAVE_MS, view, { leaveAt: 5000 }).pose, undefined)

// Key hints: runs of keys join, long text keeps its end, and the hint goes after a while.
const keys = [{ at: 100, text: "Atlas" }, { at: 300, key: "⏎" }, { at: 5000, key: "⌘A" }]
assert.equal(captionAt(keys, 50), undefined)
assert.equal(captionAt(keys, 120), "Atlas")
assert.equal(captionAt(keys, 400), "Atlas ⏎")
assert.equal(captionAt(keys, 300 + CAPTION_HOLD_MS + 1), undefined)
assert.equal(captionAt(keys, 5100), "⌘A")
const longText = captionAt([{ at: 0, text: "x".repeat(80) + "end" }], 10)!
assert.ok(longText.startsWith("…") && longText.endsWith("end") && longText.length <= 42)

// A tap just after recording starts cannot cause a hard cut into an already magnified page.
const isolated = click(20, 35, 685)
assert.equal(zoomAt(isolated, 21), undefined)
assert.ok(zoomAt(isolated, 40)!.scale < 1.001)
assert.deepEqual(zoomAt(isolated, 700), { scale: ZOOM_SCALE, x: 35, y: 685 })
assert.equal(zoomAt(isolated, 2200), undefined)
const pair = [...isolated, ...click(1400, 1200, 85)]
for (let at = 0; at <= 3500; at += 10) {
  const focus = zoomAt(pair, at)
  assert.deepEqual(focus, zoomAt(pair.filter((p) => p.at <= at + MOTION_LOOKAHEAD_MS), at), "seeking and streaming agree")
  if (focus) assert.equal(focus.x, at < 1400 ? 35 : 1200, "a camera never chases a flight")
  const next = zoomAt(pair, at + 10)
  assert.ok(Math.abs((focus?.scale ?? 1) - (next?.scale ?? 1)) < 0.007)
}

// A fast script crosses the page twice in less time than a normal glide. Every press stays legible.
const rapid = [...click(50, 310, 100), ...click(90, 730, 600), ...click(250, 1180, 45)]
for (let at = 0; at < 2400; at += 5) {
  assert.equal(zoomAt(rapid, at), undefined)
  const motion = recordingPointerAt(rapid, at, view)
  const target = rapid.findLast((p) => p.at <= at)
  if (motion.pose) assert.deepEqual([motion.pose.x, motion.pose.y], [target!.x, target!.y])
  assert.deepEqual(motion, recordingPointerAt(rapid.filter((p) => p.at <= at + MOTION_LOOKAHEAD_MS), at, view))
}
const burst = recordingPointerAt(rapid, 260, view)
assert.deepEqual([burst.press, ...burst.earlierTaps!], rapid.filter((p) => p.pressed).reverse())
assert.ok(recordingPointerAt(rapid, 89, view).pose!.opacity < 0.01)
assert.ok(recordingPointerAt(rapid, 91, view).pose!.opacity < 0.05)
const held = [{ at: 800, x: 105, y: 240, pressed: true }, { at: 860, x: 1150, y: 430, pressed: true }]
assert.deepEqual(recordingPointerAt(held, 830, view), pointerAt(held, 830, view), "the recorded drag follows the hand")
const moves = [held[0]!, { at: 820, x: 250, y: 260, pressed: false }, { at: 842, x: 800, y: 400, pressed: false }]
assert.deepEqual(recordingPointerAt(moves, 831, view), pointerAt(moves, 831, view), "browser move samples keep their path too")
assert.deepEqual(recordingPointerAt(samples, 2800, view), pointerAt(samples, 2800, view), "normal glides keep their path")

// The encoder comes back for motion: a glide's start, a hint, or now while one plays.
assert.equal(nextMotionAt(samples, [], 0, view, false), 1000 - first)
assert.equal(nextMotionAt(samples, [], 1100, view, false), 1100, "A ripple still playing is motion now")
assert.equal(nextMotionAt(samples, [], 2000, view, false), 3000 - second)
assert.equal(nextMotionAt([], keys, 3000, view, false), 5000)

// The artwork: one SVG arrowhead with the accent's two-layer glow; a pose turns it about its tip, in CSS and on pixels
// alike.
assert.ok(pointerHeight(162, 0.22) >= 18, "A small live view still shows a readable pointer")
assert.ok(pointerHeight(720, 1) >= 26, "and a page at its own size a platform-sized one")
const svg = pointerSvg({ height: 30 })
assert.equal((svg.match(new RegExp(POINTER_ACCENT, "g")) ?? []).length, 2, "The glow has two accent layers")
assert.ok(!pointerSvg({ height: 30, accent: '"/><script>' }).includes("<script>"), "An accent can't escape its attribute")
const box = pointerBox(30)
assert.deepEqual([box.tipX, box.tipY], [box.width / 2, box.height / 2], "The tip is the frame's centre, so a turn never leaves it")
// Drawn at the rest heading the motion turns from: from the tip, the notch lies straight back along it.
const [, notchX, notchY] = svg.match(/Q[-\d.]+ [-\d.]+ ([-\d.]+) ([-\d.]+) Q/)!.map(Number)
const back = (Math.atan2(notchY!, notchX!) * 180) / Math.PI
assert.ok(Math.abs(((back - POINTER_REST_HEADING + 360) % 360) - 180) < 0.5, `The tip points along the rest heading: ${back}`)
// One matrix poses the pointer for both renderers: the live view's CSS and a recording's pixels.
const rest = { x: 0, y: 0, opacity: 1, blur: 0, scale: 1, lean: 0, stretch: 1, travel: 0, driftX: 0, driftY: 0 }
assert.deepEqual(poseMatrix(rest, 2).map((value) => Math.round(value * 1e6) / 1e6), [1, 0, 0, 1, 0, 0], "At rest it is the identity")
const turned = poseMatrix({ ...rest, lean: 90, driftX: 0.5 }, 2)
assert.ok(Math.abs(turned[0]) < 1e-9 && Math.abs(turned[1] - 1) < 1e-9 && turned[4] === 1, "A lean turns it clockwise on screen; drift is in artwork units")
const stretched = poseMatrix({ ...rest, stretch: 1.21, travel: 0 }, 1)
assert.ok(Math.abs(stretched[0] - 1.21) < 1e-9 && Math.abs(stretched[3] - 1 / 1.1) < 1e-9, "It stretches along its travel and narrows across it")
assert.match(poseCssTransform({ ...rest, lean: 90 }, 1), /^matrix\(0, 1, -1, 0, 0, 0\)$/)
console.log("pointer motion: eases from rest along scored arcs, turns to face its travel and back, stretches, squashes, appears, drifts, leaves; recording zoom stays anchored through a click")
