import assert from "node:assert/strict"
import {
  CAPTION_HOLD_MS,
  GLIDE_MAX_MS,
  GLIDE_MIN_MS,
  MOTION_LOOKAHEAD_MS,
  PRESS_MS,
  ZOOM_SCALE,
  captionAt,
  ease,
  glideMs,
  nextMotionAt,
  pointerAt,
  zoomAt,
  type PointerSample,
} from "../packages/control-runtime/src/recording-motion.js"

// A recording draws the pointer gliding into each target before the moment input reached it, so the agent is never
// slowed down and the viewer still sees where it went. These are the rules the live encoder and the native overlay
// both draw by.
const diagonal = Math.hypot(1280, 720)
const origin = { x: 640, y: 360 }

assert.equal(ease(0), 0)
assert.equal(ease(1), 1)
assert.ok(ease(0.5) > 0.49 && ease(0.5) < 0.51, "Minimum-jerk easing is symmetric")
assert.ok(ease(0.1) < 0.1 && ease(0.9) > 0.9, "It starts and settles gently")

assert.equal(glideMs(0, diagonal), GLIDE_MIN_MS)
assert.equal(glideMs(diagonal, diagonal), GLIDE_MAX_MS)
assert.ok(glideMs(100, diagonal) < glideMs(600, diagonal), "Farther targets take longer")
for (const distance of [5, 80, 300, 900, 5000]) {
  const ms = glideMs(distance, diagonal)
  assert.ok(ms >= GLIDE_MIN_MS && ms <= GLIDE_MAX_MS, `${distance}px glides in ${ms} ms`)
}
assert.ok(MOTION_LOOKAHEAD_MS > GLIDE_MAX_MS, "The encoder trails capture by more than the longest glide")

// A click at (100, 100) at 1 s, then one at (900, 500) at 3 s: move, press and release each.
const click = (at: number, x: number, y: number): PointerSample[] => [
  { at, x, y, pressed: false },
  { at: at + 1, x, y, pressed: true },
  { at: at + 2, x, y, pressed: false },
]
const samples = [...click(1000, 100, 100), ...click(3000, 900, 500)]
const first = glideMs(Math.hypot(100 - origin.x, 100 - origin.y), diagonal)

assert.equal(pointerAt(samples, 1000 - first - 1, origin, diagonal).pointer, undefined, "No pointer before its first glide")
const appearing = pointerAt(samples, 1000 - first + 20, origin, diagonal)
assert.ok(appearing.pointer && appearing.opacity > 0 && appearing.opacity < 1, "The first glide fades the pointer in from the middle")
const arrived = pointerAt(samples, 1000, origin, diagonal)
assert.deepEqual([arrived.pointer?.x, arrived.pointer?.y, arrived.opacity], [100, 100, 1], "The tip is on the target when input lands")

const second = glideMs(Math.hypot(800, 400), diagonal)
const resting = pointerAt(samples, 3000 - second - 1, origin, diagonal)
assert.deepEqual([resting.pointer?.x, resting.pointer?.y], [100, 100], "Between actions the pointer rests where it last was")
const halfway = pointerAt(samples, 3000 - second / 2, origin, diagonal).pointer!
assert.ok(halfway.x > 300 && halfway.x < 700, `Halfway it is between the targets: ${JSON.stringify(halfway)}`)
const straight = 100 + ((halfway.x - 100) / 800) * 400
assert.ok(halfway.y < straight - 1, "The path bows instead of drawing a straight line")
assert.deepEqual([pointerAt(samples, 3000, origin, diagonal).pointer?.x, pointerAt(samples, 3000, origin, diagonal).pointer?.y], [900, 500])

// Many quick moves, as a drag sends, never glide back in time: each one starts no earlier than the last.
const drag = Array.from({ length: 10 }, (_, index) => ({ at: 500 + index * 16, x: 100 + index * 20, y: 100, pressed: false }))
let previous = -Infinity
for (let at = 500; at <= 650; at += 4) {
  const x = pointerAt(drag, at, origin, diagonal).pointer!.x
  assert.ok(x >= previous - 0.001, `A drag moves forward: ${x} after ${previous} at ${at}`)
  previous = x
}

// After a click the pointer stays on its target a moment, even when the next input follows closely.
const quick = [{ at: 1000, x: 100, y: 100, pressed: true }, { at: 1120, x: 300, y: 100, pressed: false }]
assert.equal(pointerAt(quick, 1060, origin, diagonal).pointer?.x, 100, "A click is seen before the pointer leaves")
assert.ok(pointerAt(quick, 1100, origin, diagonal).pointer!.x > 100, "and it still lands on time")
assert.equal(pointerAt(quick, 1120, origin, diagonal).pointer?.x, 300)

assert.equal(pointerAt(samples, 1001 + PRESS_MS / 2, origin, diagonal).press?.at, 1001, "A click's ripple plays")
assert.equal(pointerAt(samples, 1001 + PRESS_MS, origin, diagonal).press, undefined, "and ends")

// Key hints: runs of keys join, long text keeps its end, and the hint goes after a while.
const keys = [{ at: 100, text: "Atlas" }, { at: 300, key: "⏎" }, { at: 5000, key: "⌘A" }]
assert.equal(captionAt(keys, 50), undefined)
assert.equal(captionAt(keys, 120), "Atlas")
assert.equal(captionAt(keys, 400), "Atlas ⏎")
assert.equal(captionAt(keys, 300 + CAPTION_HOLD_MS + 1), undefined)
assert.equal(captionAt(keys, 5100), "⌘A")
const long = captionAt([{ at: 0, text: "x".repeat(80) + "end" }], 10)!
assert.ok(long.startsWith("…") && long.endsWith("end") && long.length <= 42)

// Zoom eases in before a click, holds and eases out.
const pressed = [{ at: 2000, x: 400, y: 300, pressed: true }]
const frameAt = (at: number) => pointerAt(pressed, at, origin, diagonal)
assert.equal(zoomAt(pressed, 1000, frameAt(1000)), undefined)
const easing = zoomAt(pressed, 1800, frameAt(1800))!
assert.ok(easing.scale > 1 && easing.scale < ZOOM_SCALE)
assert.equal(zoomAt(pressed, 2500, frameAt(2500))!.scale, ZOOM_SCALE)
assert.equal(zoomAt(pressed, 6000, frameAt(6000)), undefined)

// The encoder comes back for motion: a glide's start, a hint, or now while one plays.
assert.equal(nextMotionAt(samples, [], 0, origin, diagonal, false), 1000 - first)
assert.equal(nextMotionAt(samples, [], 1100, origin, diagonal, false), 1100, "A ripple still playing is motion now")
assert.equal(nextMotionAt(samples, [], 2000, origin, diagonal, false), 3000 - second)
assert.equal(nextMotionAt([], keys, 3000, origin, diagonal, false), 5000)
console.log("recording motion: glides land on time, bow, fade in, ripple, key hints join and expire, zoom eases")
