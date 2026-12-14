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
  easeOut,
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
/** Give an isolated click a little emphasis without moving its target across the screen. */
export const ZOOM_SCALE = 1.18
const ZOOM_IN_MS = 600
const ZOOM_HOLD_MS = 1500
const ZOOM_OUT_MS = 600
/** A short sequence of different targets should read as taps on a single still picture. */
const BURST_MS = 450
const TAP_FADE_MS = 80
/** The encoder needs to see the longest glide before drawing it. */
export const MOTION_LOOKAHEAD_MS = GLIDE_MAX_MS + 50
export const HINT_LOOKAHEAD_MS = 500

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

const samePoint = (a: PointerSample, b: PointerSample) => a.x === b.x && a.y === b.y

/** Keep recent rings visible across fast taps, without drawing a trail along a drag. */
export const MAX_EARLIER_TAPS = 3

/**
 * A fast script can cross the page between adjacent video frames. When even a straight flight would exceed
 * the speed of a full-screen glide, dissolve at the endpoints. Keep the press on its own clock and never
 * replace the path of a held drag. A move, down and up at one location count as one arrival.
 */
export function recordingPointerAt(samples: readonly PointerSample[], at: number, view: PointerView): PointerFrame & { earlierTaps?: PointerSample[] } {
  const frame = pointerAt(samples, at, view)
  if (!frame.pose) return frame
  const origin = { x: view.width / 2, y: view.height / 2 }
  const diagonal = Math.hypot(view.width, view.height)
  const cut = (index: number) => {
    const target = samples[index]
    const previous = samples[index - 1]
    if (!target || previous?.pressed) return false
    // Browser drags send ordinary move samples between down and up. Only dissolve on arrival at a tap.
    const down = samples[index + 1]
    if (!target.pressed && !(down?.pressed && samePoint(target, down) && down.at - target.at <= TAP_FADE_MS)) return false
    const start = glideStart(samples, index, origin, diagonal)
    if (start === undefined) return false
    const from = previous ?? origin
    const distance = Math.hypot(target.x - from.x, target.y - from.y)
    return distance > 8 && target.at - start < GLIDE_MAX_MS * distance / diagonal
  }
  const index = lastAt(samples, at)
  const current = samples[index]
  const next = samples[index + 1]
  if (next && cut(index + 1)) {
    if (!current) return {}
    const fade = Math.min(TAP_FADE_MS, next.at - current.at)
    frame.pose = {
      ...frame.pose, x: current.x, y: current.y, lean: 0, stretch: 1, travel: 0,
      opacity: frame.pose.opacity * ease((next.at - at) / fade),
    }
  }
  if (current) {
    let arrival = index
    while (arrival > 0 && at - samples[arrival]!.at < TAP_FADE_MS && samePoint(current, samples[arrival - 1]!)) arrival--
    const age = at - samples[arrival]!.at
    if (age < TAP_FADE_MS && cut(arrival)) frame.pose.opacity *= easeOut(age / TAP_FADE_MS)
  }
  if (frame.press) {
    const earlierTaps: PointerSample[] = []
    for (let i = index - 1; i >= 0 && earlierTaps.length < MAX_EARLIER_TAPS; i--) {
      const tap = samples[i]!
      if (at - tap.at >= PRESS_MS) break
      if (tap.pressed && tap !== frame.press && !samples[i + 1]!.pressed && !samePoint(tap, frame.press)) earlierTaps.push(tap)
    }
    if (earlierTaps.length) return { ...frame, earlierTaps }
  }
  return frame
}

/**
 * Anchor the camera to an isolated press, never to the travelling pointer. Start at the press so even an
 * input in the first frame has a complete ease-in. The next move is visible within the encoder's lookahead.
 * Pull back before it lands, without starting a zoom at either end of a burst.
 */
export function zoomAt(samples: readonly PointerSample[], at: number): ZoomFrame | undefined {
  const index = lastAt(samples, at)
  const current = samples[index]
  if (!current) return
  let next = index + 1
  while (samples[next] && samples[next]!.at <= at + GLIDE_MAX_MS && samePoint(current, samples[next]!)) next++
  const nextMove = samples[next]?.at ?? Infinity
  let first = index
  const oldest = at - ZOOM_HOLD_MS - ZOOM_OUT_MS - BURST_MS
  while (first > 0 && samples[first]!.at > oldest && samePoint(current, samples[first - 1]!)) first--
  const previous = samples[first - 1]
  let amount = 0
  for (let i = index; i >= first; i--) {
    const sample = samples[i]!
    const age = at - sample.at
    if (age >= ZOOM_HOLD_MS + ZOOM_OUT_MS) break
    if (!sample.pressed || nextMove - sample.at < BURST_MS) continue
    if (previous && sample.at - previous.at < BURST_MS) break
    amount = Math.max(amount, ease(Math.min(age / ZOOM_IN_MS, (ZOOM_HOLD_MS + ZOOM_OUT_MS - age) / ZOOM_OUT_MS)))
    if (amount === 1) break
  }
  amount *= ease((nextMove - at) / GLIDE_MAX_MS)
  if (amount > 0) return { scale: 1 + (ZOOM_SCALE - 1) * amount, x: current.x, y: current.y }
}

/**
 * The first time at or after `after` when the picture's overlay may change: a glide, a ripple, a hint or a zoom in
 * progress, or the next one to start. The live encoder uses it to come back to the slot where motion begins.
 */
export function nextMotionAt(samples: readonly PointerSample[], keys: readonly KeySample[], after: number, view: PointerView, zoom: boolean) {
  const origin = { x: view.width / 2, y: view.height / 2 },
    diagonal = Math.hypot(view.width, view.height)
  const index = lastAt(samples, after)
  if (index >= 0 && after - samples[index]!.at < TAP_FADE_MS) return after
  const press = lastPress(samples, index)
  if (press >= 0 && after - samples[press]!.at < Math.max(PRESS_MS, zoom ? ZOOM_HOLD_MS + ZOOM_OUT_MS : 0)) return after
  const keyIndex = lastAt(keys, after)
  if (keyIndex >= 0 && after - keys[keyIndex]!.at < CAPTION_HOLD_MS) return after
  let next = keys[keyIndex + 1]?.at ?? Infinity
  for (let i = index + 1; i < samples.length; i++) {
    const start = glideStart(samples, i, origin, diagonal) ?? samples[i]!.at
    next = Math.min(next, start)
    if (samples[i]!.at > next) break
  }
  return Math.max(after, next)
}
