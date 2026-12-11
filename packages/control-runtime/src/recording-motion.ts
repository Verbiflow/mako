/**
 * How a recording's feedback moves over time: the pointer (`pointer-motion.ts`, the same motion the live view draws),
 * key hints and the zoom toward the action. Input is dispatched at once; the picture is composed afterwards, so the
 * pointer is shown gliding into each target before the moment it got there without slowing the agent down. Every
 * function here is pure: the live encoder and the native overlay ask the same questions of the same timeline.
 */
import {
  GLIDE_MAX_MS,
  PRESS_MS,
  glideStart,
  lastAt,
  pointerAt,
  type PointerFrame,
  type PointerSample,
  type PointerView,
} from "./pointer-motion.js"

export { GLIDE_MAX_MS, GLIDE_MIN_MS, PRESS_MS, PRESS_SQUASH_MS, glideMs, pointerAt } from "./pointer-motion.js"
export type { PointerFrame, PointerPose, PointerSample } from "./pointer-motion.js"

export interface KeySample {
  at: number
  /** Inserted text, already masked for secret fields. */
  text?: string
  /** A named key or chord, such as "⌘A" or "⏎". */
  key?: string
}

/** How long a key hint stays after its last key. */
export const CAPTION_HOLD_MS = 1400
/** Keys closer than this join one hint. */
const CAPTION_JOIN_MS = 1500
/** Zoom: how far in, how long before a click it starts and how long it stays after the last one. */
export const ZOOM_SCALE = 1.6
const ZOOM_IN_MS = 450
const ZOOM_HOLD_MS = 1500
const ZOOM_OUT_MS = 600
/** The zoomed view follows the pointer through a low-pass of this long, so it pans smoothly rather than jumping. */
const ZOOM_FOLLOW_MS = 320
/**
 * How far ahead of the picture the timeline must be known: the longest glide, and a zoom's lead-in, start before the
 * input they show.
 */
export const MOTION_LOOKAHEAD_MS = Math.max(GLIDE_MAX_MS, ZOOM_IN_MS) + 50
/**
 * How far a recording that draws key hints or a zoom but no pointer trails capture: enough for the zoom's lead-in, the
 * lead every recording had before glides grew to 650 ms. A hint never shows ahead of its key, and a longer lead only
 * holds more source history; under an encoder stall it turned skipped slots into idle cuts in the receipt.
 */
export const HINT_LOOKAHEAD_MS = ZOOM_IN_MS + 50

/** Minimum-jerk easing, for the zoom: quick in the middle and settling at both ends. */
export function ease(u: number) {
  const t = Math.min(1, Math.max(0, u))
  return t * t * t * (10 - 15 * t + 6 * t * t)
}

function lastPress(samples: readonly PointerSample[], index: number) {
  for (let i = index, steps = 0; i >= 0 && steps < 64; i--, steps++) if (samples[i]!.pressed) return i
  return -1
}

/** The key hint showing at `at`, or undefined. Keys close together read as one run. */
export function captionAt(keys: readonly KeySample[], at: number): string | undefined {
  const index = lastAt(keys, at)
  if (index < 0 || at - keys[index]!.at >= CAPTION_HOLD_MS) return
  let first = index
  while (first > 0 && keys[first]!.at - keys[first - 1]!.at < CAPTION_JOIN_MS) first--
  let text = ""
  for (let i = first; i <= index; i++) {
    const key = keys[i]!
    if (key.text !== undefined) text += key.text
    else if (key.key) text += (text && !text.endsWith(" ") ? " " : "") + key.key + " "
  }
  text = text.replace(/\s+/g, " ").trim()
  if (!text) return
  return text.length > 42 ? `…${text.slice(-41)}` : text
}

export interface ZoomFrame {
  scale: number
  x: number
  y: number
}

/**
 * Optional zoom toward the action: it eases in before a click, follows the pointer while clicks keep coming, and
 * eases out once they stop.
 */
export function zoomAt(samples: readonly PointerSample[], at: number, frame: PointerFrame, view: PointerView): ZoomFrame | undefined {
  let amount = 0
  for (let i = lastAt(samples, at + ZOOM_IN_MS); i >= 0; i--) {
    const sample = samples[i]!
    if (at - sample.at > ZOOM_HOLD_MS + ZOOM_OUT_MS) break
    if (!sample.pressed) continue
    const lead = sample.at - at
    const level = lead > 0
      ? 1 - lead / ZOOM_IN_MS
      : -lead <= ZOOM_HOLD_MS
        ? 1
        : 1 - (-lead - ZOOM_HOLD_MS) / ZOOM_OUT_MS
    amount = Math.max(amount, ease(level))
    if (amount >= 1) break
  }
  if (amount <= 0 || !frame.pose) return
  // Follow the pointer through the average of where it was over the last moments: the camera trails and settles.
  let x = 0,
    y = 0,
    weight = 0
  for (let step = 0; step <= 4; step++) {
    const pose = step ? pointerAt(samples, at - (ZOOM_FOLLOW_MS * step) / 4, view).pose : frame.pose
    if (!pose) break
    const w = 5 - step
    x += pose.x * w
    y += pose.y * w
    weight += w
  }
  return { scale: 1 + (ZOOM_SCALE - 1) * amount, x: x / weight, y: y / weight }
}

/**
 * The first time at or after `after` when the picture's overlay may change: a glide, a ripple, a hint or a zoom in
 * progress, or the next one to start. The live encoder uses it to come back to the slot where motion begins.
 */
export function nextMotionAt(samples: readonly PointerSample[], keys: readonly KeySample[], after: number, view: PointerView, zoom: boolean) {
  const origin = { x: view.width / 2, y: view.height / 2 },
    diagonal = Math.hypot(view.width, view.height)
  const index = lastAt(samples, after)
  const press = lastPress(samples, index)
  if (press >= 0 && after - samples[press]!.at < Math.max(PRESS_MS, zoom ? ZOOM_HOLD_MS + ZOOM_OUT_MS + ZOOM_FOLLOW_MS : 0)) return after
  const keyIndex = lastAt(keys, after)
  if (keyIndex >= 0 && after - keys[keyIndex]!.at < CAPTION_HOLD_MS) return after
  let next = keys[keyIndex + 1]?.at ?? Infinity
  for (let i = index + 1; i < samples.length; i++) {
    const start = glideStart(samples, i, origin, diagonal) ?? samples[i]!.at
    const lead = zoom && samples[i]!.pressed ? samples[i]!.at - ZOOM_IN_MS : Infinity
    next = Math.min(next, start, lead)
    if (samples[i]!.at > next) break
  }
  return Math.max(after, next)
}
