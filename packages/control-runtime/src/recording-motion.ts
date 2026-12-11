/**
 * How a recording's pointer, click and key feedback move over time. Input is dispatched at once; the picture is
 * composed afterwards, so the pointer can be shown gliding into each target before the moment it got there without
 * slowing the agent down. Every function here is pure: the live encoder and the native overlay ask the same questions
 * of the same timeline.
 */

export interface PointerSample {
  at: number
  x: number
  y: number
  pressed: boolean
}

export interface KeySample {
  at: number
  /** Inserted text, already masked for secret fields. */
  text?: string
  /** A named key or chord, such as "⌘A" or "⏎". */
  key?: string
}

/** The shortest and longest glide between two targets. */
export const GLIDE_MIN_MS = 150
export const GLIDE_MAX_MS = 350
/** How long a click ripple plays. */
export const PRESS_MS = 520
/** How long the pointer squashes as the button goes down. */
export const PRESS_SQUASH_MS = 120
/** How long a key hint stays after its last key. */
export const CAPTION_HOLD_MS = 1400
/** Keys closer than this join one hint. */
const CAPTION_JOIN_MS = 1500
/** How long the first glide takes to fade the pointer in. */
const FADE_IN_MS = 110
/** Zoom: how far in, how long before a click it starts and how long it stays after the last one. */
export const ZOOM_SCALE = 1.6
const ZOOM_IN_MS = 450
const ZOOM_HOLD_MS = 1500
const ZOOM_OUT_MS = 600
/**
 * How far ahead of the picture the timeline must be known: the longest glide, and a zoom's lead-in, start before the
 * input they show.
 */
export const MOTION_LOOKAHEAD_MS = Math.max(GLIDE_MAX_MS, ZOOM_IN_MS) + 50

/** A glide's length, from the shortest to the longest by distance as a share of the picture's diagonal. */
export function glideMs(distance: number, diagonal: number) {
  const share = Math.min(1, distance / Math.max(1, diagonal * 0.8))
  return Math.round(GLIDE_MIN_MS + (GLIDE_MAX_MS - GLIDE_MIN_MS) * Math.sqrt(share))
}

/** Minimum-jerk easing: how a hand moves between two points, quick in the middle and settling at the end. */
export function ease(u: number) {
  const t = Math.min(1, Math.max(0, u))
  return t * t * t * (10 - 15 * t + 6 * t * t)
}

/** A point on a shallow arc from `from` to `to`; a straight line reads as robotic. */
function arc(from: { x: number; y: number }, to: { x: number; y: number }, u: number, diagonal: number) {
  const dx = to.x - from.x,
    dy = to.y - from.y
  const distance = Math.hypot(dx, dy)
  const bow = Math.min(distance * 0.08, diagonal * 0.03)
  // Perpendicular, turned so a left-to-right move bows upward as a wrist does.
  const nx = distance ? dy / distance : 0,
    ny = distance ? -dx / distance : 0
  const cx = (from.x + to.x) / 2 + nx * bow,
    cy = (from.y + to.y) / 2 + ny * bow
  const a = 1 - u
  return { x: a * a * from.x + 2 * a * u * cx + u * u * to.x, y: a * a * from.y + 2 * a * u * cy + u * u * to.y }
}

/** The last sample at or before `at`, or -1. */
function lastAt<T extends { at: number }>(samples: readonly T[], at: number) {
  let low = 0,
    high = samples.length - 1,
    found = -1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (samples[middle]!.at <= at) {
      found = middle
      low = middle + 1
    } else high = middle - 1
  }
  return found
}

const samePlace = (a: { x: number; y: number }, b: { x: number; y: number }) => a.x === b.x && a.y === b.y

/** The pointer stays on what it clicked this long before leaving, so the click reads. */
const DWELL_AFTER_PRESS_MS = 120
/** The shortest glide when the next input follows a click closely. */
const GLIDE_SHORTEST_MS = 50

/** When the glide into `samples[index]` starts, or undefined when it doesn't move the pointer. */
function glideStart(samples: readonly PointerSample[], index: number, origin: { x: number; y: number }, diagonal: number) {
  const target = samples[index]
  if (!target) return
  const previous = samples[index - 1]
  const from = previous ?? origin
  if (previous && samePlace(previous, target)) return
  const start = target.at - glideMs(Math.hypot(target.x - from.x, target.y - from.y), diagonal)
  if (!previous) return Math.max(0, start)
  let clicked = false
  for (let i = index - 1, steps = 0; i >= 0 && steps < 8 && samePlace(samples[i]!, previous); i--, steps++)
    if (samples[i]!.pressed) clicked = true
  const earliest = previous.at + (clicked ? DWELL_AFTER_PRESS_MS : 0)
  const dwelling = Math.max(start, earliest)
  return target.at - dwelling >= GLIDE_SHORTEST_MS ? dwelling : Math.max(previous.at, target.at - GLIDE_SHORTEST_MS)
}

export interface PointerFrame {
  /** Where the tip is drawn, in the samples' coordinates. */
  pointer?: PointerSample
  /** 0 to 1: the pointer fades in on its first glide. */
  opacity: number
  /** The last press while its ripple plays. */
  press?: PointerSample
}

/**
 * The pointer at `at`: resting on its last sample, or on its way to the next one. The first glide starts from
 * `origin`, the middle of the picture, and fades in; before it there is no pointer.
 */
export function pointerAt(samples: readonly PointerSample[], at: number, origin: { x: number; y: number }, diagonal: number): PointerFrame {
  const index = lastAt(samples, at)
  const current = samples[index]
  let pointer: PointerSample | undefined = current
  let opacity = current ? 1 : 0
  const next = samples[index + 1]
  const start = glideStart(samples, index + 1, origin, diagonal)
  if (next && start !== undefined && at >= start) {
    const from = current ?? origin
    const u = ease((at - start) / Math.max(1, next.at - start))
    const point = arc(from, next, u, diagonal)
    pointer = { at, x: point.x, y: point.y, pressed: false }
    if (!current) opacity = Math.min(1, (at - start) / FADE_IN_MS)
  }
  const pressIndex = lastPress(samples, index)
  const press = pressIndex >= 0 && at - samples[pressIndex]!.at < PRESS_MS ? samples[pressIndex] : undefined
  return { pointer, opacity, press }
}

function lastPress(samples: readonly PointerSample[], index: number) {
  // Presses are rare next to moves; a short walk back is enough, bounded so a long drag stays cheap.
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
export function zoomAt(samples: readonly PointerSample[], at: number, frame: PointerFrame): ZoomFrame | undefined {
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
  if (amount <= 0 || !frame.pointer) return
  return { scale: 1 + (ZOOM_SCALE - 1) * amount, x: frame.pointer.x, y: frame.pointer.y }
}

/**
 * The first time at or after `after` when the picture's overlay may change: a glide, a ripple, a hint or a zoom in
 * progress, or the next one to start. The live encoder uses it to come back to the slot where motion begins.
 */
export function nextMotionAt(samples: readonly PointerSample[], keys: readonly KeySample[], after: number, origin: { x: number; y: number }, diagonal: number, zoom: boolean) {
  const index = lastAt(samples, after)
  const press = lastPress(samples, index)
  if (press >= 0 && after - samples[press]!.at < Math.max(PRESS_MS, zoom ? ZOOM_HOLD_MS + ZOOM_OUT_MS : 0)) return after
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
