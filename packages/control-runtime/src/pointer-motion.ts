/**
 * How the agent's pointer moves: one motion for the live view the person watches and for saved recordings, so the
 * two never drift apart. Every function is pure and reads only the samples and the time, so a renderer can ask about
 * any moment in any order (the desk at each animation frame, a recording's encoder at each output frame).
 *
 * A move eases along a curved path: it starts from rest, peaks a little before halfway and settles softly, never
 * jumping off its start. The path is the best of a few arcs, scored to stay inside the picture and bow the way a wrist
 * does; short hops go straight. While it travels the arrowhead turns its tip to the way it goes, like something
 * flying, and settles back to its rest heading as it lands; it stretches a little with speed, squashes as the button
 * goes down, fades in with a blur where it first appears, and while the agent thinks with the pointer still it drifts
 * by a pixel or two so the picture reads as alive.
 *
 * No Node APIs: the desk imports this through `@mako/control-runtime/pointer`.
 */

export interface PointerSample {
  /** When the pointer reaches this point, in milliseconds on the caller's clock: the moment the input happened. */
  at: number
  x: number
  y: number
  pressed: boolean
  /**
   * How long the move into this point takes, when the sender chose it (the live view's input waits for exactly this
   * long). Without it the length comes from the distance (`glideMs`).
   */
  glideMs?: number
}

/** Where the samples live: the picture's size in the samples' units, such as a page's CSS pixels. */
export interface PointerView {
  width: number
  height: number
}

/**
 * The shortest and longest move between two targets. Long enough that a move across the picture travels at most about
 * a twentieth of it per frame at 60 fps: shorter moves read as jumps, as ours did at 150–350 ms. The live view's input
 * waits for exactly this, so it is also what watching costs an agent per move.
 */
export const GLIDE_MIN_MS = 280
export const GLIDE_MAX_MS = 650
/** How long a click's ripple plays. */
export const PRESS_MS = 520
/** How long the pointer squashes as the button goes down. */
export const PRESS_SQUASH_MS = 140
/** How long the pointer takes to appear: a fade, a blur clearing and a small grow. */
export const APPEAR_MS = 160
/** How long the pointer takes to leave once it is told to. */
export const LEAVE_MS = 240
/** How long the pointer rests before it starts to drift while the agent thinks. */
export const IDLE_AFTER_MS = 1200
/** The pointer stays on what it clicked this long before leaving, so the click reads. */
const DWELL_AFTER_PRESS_MS = 120
/** The shortest move when the next input follows a click closely. */
const GLIDE_SHORTEST_MS = 50
/** Moves shorter than this share of the diagonal go straight: an arc on a short hop reads as a wobble. */
const STRAIGHT_SHARE = 0.1
/**
 * Where the arrowhead's tip points at rest, in degrees on screen (0 is right, 90 is down): up and to the left. The
 * artwork is drawn this way (`pointer-art.ts`), and in flight the pointer turns from it toward its travel.
 */
export const POINTER_REST_HEADING = -120
/** A short straight hop only tilts toward its travel, at most this many degrees, rather than turning around. */
const HOP_TURN = 40
/** How much it stretches along its travel at full speed. */
const MAX_STRETCH = 0.12

/** A move's length, from the shortest to the longest by distance as a share of the picture's diagonal. */
export function glideMs(distance: number, diagonal: number) {
  const share = Math.min(1, distance / Math.max(1, diagonal * 0.8))
  return Math.round(GLIDE_MIN_MS + (GLIDE_MAX_MS - GLIDE_MIN_MS) * Math.sqrt(share))
}

/**
 * A move's progress, 0 at its start and exactly 1 at its end: a minimum-jerk curve on a clock that runs a little fast
 * early, so the pointer gathers speed from rest, peaks at about 2.1 times its average speed a little before halfway and
 * settles with a long soft tail. (A spring released from rest peaked at 2.95 times its average 15% in: a jump off the
 * start.) Closed form, so every renderer gets the same answer for a moment.
 */
export function glideEase(u: number) {
  if (u <= 0) return 0
  if (u >= 1) return 1
  const t = 1 - (1 - u) ** 1.35
  return t * t * t * (10 - 15 * t + 6 * t * t)
}

/** Ease-out for appearing, pressing and ripples. */
export const easeOut = (u: number) => 1 - (1 - Math.min(1, Math.max(0, u))) ** 3

interface Point {
  x: number
  y: number
}

/** A cubic Bézier from `from` to `to`. */
interface Path {
  from: Point
  c1: Point
  c2: Point
  to: Point
}

function bezier(path: Path, u: number): Point {
  const a = 1 - u
  const w0 = a * a * a,
    w1 = 3 * a * a * u,
    w2 = 3 * a * u * u,
    w3 = u * u * u
  return {
    x: w0 * path.from.x + w1 * path.c1.x + w2 * path.c2.x + w3 * path.to.x,
    y: w0 * path.from.y + w1 * path.c1.y + w2 * path.c2.y + w3 * path.to.y,
  }
}

/** How far each candidate arc bows, as a share of the move's length. */
const BENDS = [-0.26, -0.18, -0.12, -0.06, 0.06, 0.12, 0.18, 0.26]
/** The bow a hand prefers, as a share of the move's length. */
const NATURAL_BEND = 0.12

/**
 * The path for a move: straight when short, otherwise the best scoring of a few arcs. An arc is cubic and bows more
 * near its start than its end, as a wrist leads and the fingers settle. Scores keep the path inside the picture,
 * prefer a moderate bow, and prefer bowing upward.
 */
export function glidePath(from: Point, to: Point, view: PointerView): Path {
  const dx = to.x - from.x,
    dy = to.y - from.y
  const length = Math.hypot(dx, dy)
  const diagonal = Math.hypot(view.width, view.height)
  const straight = {
    from,
    c1: { x: from.x + dx / 3, y: from.y + dy / 3 },
    c2: { x: from.x + (2 * dx) / 3, y: from.y + (2 * dy) / 3 },
    to,
  }
  if (!length || length < diagonal * STRAIGHT_SHARE) return straight
  // The left normal of the move; a positive bend bows toward it.
  const nx = -dy / length,
    ny = dx / length
  const margin = Math.min(view.width, view.height) * 0.02
  let best = straight,
    bestScore = Infinity
  for (const bend of BENDS) {
    const offset = bend * length
    const path = {
      from,
      c1: { x: from.x + dx / 3 + nx * offset, y: from.y + dy / 3 + ny * offset },
      c2: { x: from.x + (2 * dx) / 3 + nx * offset * 0.55, y: from.y + (2 * dy) / 3 + ny * offset * 0.55 },
      to,
    }
    let outside = 0
    for (let step = 1; step < 8; step++) {
      const point = bezier(path, step / 8)
      outside +=
        Math.max(0, margin - point.x) + Math.max(0, point.x - (view.width - margin)) +
        Math.max(0, margin - point.y) + Math.max(0, point.y - (view.height - margin))
    }
    const middle = bezier(path, 0.5)
    // Upward is smaller y: a bow below the chord costs a little.
    const downward = middle.y > from.y + dy / 2 ? 0.02 : 0
    const score = (outside / length) * 10 + (Math.abs(bend) - NATURAL_BEND) ** 2 * 6 + downward
    if (score < bestScore) {
      bestScore = score
      best = path
    }
  }
  return best
}

/** The last sample at or before `at`, or -1. */
export function lastAt<T extends { at: number }>(samples: readonly T[], at: number) {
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

const samePlace = (a: Point, b: Point) => a.x === b.x && a.y === b.y

/** When the move into `samples[index]` starts, or undefined when it doesn't move the pointer. */
export function glideStart(samples: readonly PointerSample[], index: number, origin: Point, diagonal: number) {
  const target = samples[index]
  if (!target) return
  const previous = samples[index - 1]
  const from = previous ?? origin
  if (previous && samePlace(previous, target)) return
  const length = target.glideMs ?? glideMs(Math.hypot(target.x - from.x, target.y - from.y), diagonal)
  const start = target.at - length
  if (!previous) return Math.max(0, start)
  // A drag's dense moves follow the hand; a press held through them keeps them straight and immediate.
  if (previous.pressed && target.pressed) return previous.at
  let clicked = false
  for (let i = index - 1, steps = 0; i >= 0 && steps < 8 && samePlace(samples[i]!, previous); i--, steps++)
    if (samples[i]!.pressed) clicked = true
  const earliest = previous.at + (clicked ? DWELL_AFTER_PRESS_MS : 0)
  const dwelling = Math.max(start, earliest)
  return target.at - dwelling >= GLIDE_SHORTEST_MS ? dwelling : Math.max(previous.at, target.at - GLIDE_SHORTEST_MS)
}

/** How the pointer looks at one moment. */
export interface PointerPose {
  /** The tip, in the samples' coordinates. */
  x: number
  y: number
  /** 0 to 1. */
  opacity: number
  /** Blur, in the artwork's units, while it appears or leaves. */
  blur: number
  /** Uniform scale: under 1 while it appears and as the button goes down. */
  scale: number
  /** Degrees it turns about its tip from its rest heading: toward its travel in flight, and a little as it drifts. */
  lean: number
  /** Stretch along its travel, 1 when still. */
  stretch: number
  /** The direction of travel, in degrees, for `stretch`. */
  travel: number
  /** A drift while the agent thinks, in the artwork's units. */
  driftX: number
  driftY: number
}

export interface PointerFrame {
  pose?: PointerPose
  /** The last press, while its ripple plays. */
  press?: PointerSample
}

export interface PointerMoment {
  /** Where the pointer starts when it first appears; the middle of the picture when absent. */
  origin?: Point
  /** The agent is still working: a still pointer drifts after `IDLE_AFTER_MS`. */
  working?: boolean
  /** The pointer leaves from this time on, as the work ends or the view is no longer live. */
  leaveAt?: number
}

/** The pointer at `at`: resting on its last sample, or on its way to the next one. Before its first move there is none. */
export function pointerAt(samples: readonly PointerSample[], at: number, view: PointerView, moment: PointerMoment = {}): PointerFrame {
  const origin = moment.origin ?? { x: view.width / 2, y: view.height / 2 }
  const diagonal = Math.hypot(view.width, view.height)
  const index = lastAt(samples, at)
  const current = samples[index]
  const next = samples[index + 1]
  const start = glideStart(samples, index + 1, origin, diagonal)
  const moving = next && start !== undefined && at >= start
  if (!current && !moving) return {}
  let point: Point = current ?? origin
  let lean = 0,
    stretch = 1,
    travel = 0
  let appearedAt = samples[0] ? (glideStart(samples, 0, origin, diagonal) ?? samples[0].at) : at
  if (moving) {
    const from = current ?? origin
    const path = glidePath(from, next, view)
    const span = Math.max(1, next.at - start)
    const u = (at - start) / span
    point = bezier(path, glideEase(u))
    // Velocity from a short step along the same ease, in diagonals per second.
    const step = 4 / span
    const ahead = bezier(path, glideEase(Math.min(1, u + step)))
    const behind = bezier(path, glideEase(Math.max(0, u - step)))
    const vx = ahead.x - behind.x,
      vy = ahead.y - behind.y
    const speed = Math.hypot(vx, vy) / (8 * Math.max(1, diagonal)) * 1000
    if (speed > 0) {
      travel = (Math.atan2(vy, vx) * 180) / Math.PI
      // The tip turns to face the way it goes: in over the first fifth of the move, back to rest over the last third,
      // so it banks into the arc and lands pointing as a pointer does. A short hop only tilts.
      const hop = Math.hypot(next.x - from.x, next.y - from.y) < diagonal * STRAIGHT_SHARE
      // Measured through the move's chord, which stays put for the whole move, so a travel straight away from the rest
      // heading never flips between turning left and right from one frame to the next.
      const chord = (Math.atan2(next.y - from.y, next.x - from.x) * 180) / Math.PI
      const turn = wrap(chord - POINTER_REST_HEADING) + wrap(travel - chord)
      const amount = smooth(u / 0.2) * (1 - smooth((u - 0.67) / 0.33))
      lean = (hop ? clamp(turn, -HOP_TURN, HOP_TURN) : turn) * amount
      stretch = 1 + MAX_STRETCH * Math.min(1, speed / 3)
    }
    if (!current) appearedAt = start
  }
  // Appear where it first shows; leave when told.
  const appear = easeOut((at - appearedAt) / APPEAR_MS)
  const leave = moment.leaveAt !== undefined && at > moment.leaveAt ? easeOut((at - moment.leaveAt) / LEAVE_MS) : 0
  // Gone once it has left, so whoever draws it can stop.
  if (leave >= 1) return {}
  const opacity = appear * (1 - leave)
  const blur = (1 - appear) * 3 + leave * 3
  let scale = (0.72 + 0.28 * appear) * (1 - 0.2 * leave)
  const pressIndex = lastPress(samples, index)
  const pressSample = pressIndex >= 0 ? samples[pressIndex] : undefined
  const pressAge = pressSample ? at - pressSample.at : Infinity
  if (pressSample && pressAge >= 0 && pressAge < PRESS_SQUASH_MS && !moving) {
    // Down quickly, back with a little give.
    const u = pressAge / PRESS_SQUASH_MS
    scale *= 1 - 0.14 * Math.sin(Math.PI * Math.min(1, u * 1.15))
  }
  let driftX = 0,
    driftY = 0
  const stillSince = current ? Math.max(current.at, pressSample && pressAge < PRESS_MS ? pressSample.at + PRESS_MS : 0) : at
  if (moment.working && !moving && current && at - stillSince > IDLE_AFTER_MS) {
    // A slow figure of eight a pixel or two across, eased in so it never starts with a jump.
    const t = (at - stillSince - IDLE_AFTER_MS) / 1000
    const ramp = easeOut(t / 0.8)
    driftX = 0.9 * ramp * Math.sin((2 * Math.PI * t) / 2.6)
    driftY = 0.6 * ramp * Math.sin((4 * Math.PI * t) / 2.6 + 0.6)
    lean += 3 * ramp * Math.sin((2 * Math.PI * t) / 3.4)
  }
  return {
    pose: { x: point.x, y: point.y, opacity, blur, scale, lean, stretch, travel, driftX, driftY },
    press: pressSample && pressAge >= 0 && pressAge < PRESS_MS ? pressSample : undefined,
  }
}

function lastPress(samples: readonly PointerSample[], index: number) {
  // Presses are rare next to moves; a short walk back is enough, bounded so a long drag stays cheap.
  for (let i = index, steps = 0; i >= 0 && steps < 64; i--, steps++) if (samples[i]!.pressed) return i
  return -1
}

/** A click's ripple at `age` milliseconds: a soft disc under a ring that widens and fades. */
export function rippleAt(age: number) {
  const phase = Math.min(1, Math.max(0, age / PRESS_MS))
  const out = easeOut(phase)
  const alpha = (1 - phase) ** 1.4
  /** Radius and ring width as shares of the ripple's size. */
  return { radius: 0.1 + 0.34 * out, ring: 0.045, fill: 0.22 * alpha, stroke: 0.9 * alpha }
}

const wrap = (degrees: number) => ((((degrees + 180) % 360) + 360) % 360) - 180
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
/** 0 below 0, 1 above 1, an S between. */
const smooth = (u: number) => {
  const t = clamp(u, 0, 1)
  return t * t * (3 - 2 * t)
}
