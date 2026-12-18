/**
 * Zooming and panning a picture the way Preview and Quick Look do, without React or the DOM: the math of where a
 * zoomed picture sits, and `ZoomPan`, which turns wheels, pointers, double-clicks and keys into that position. The
 * picture is laid out at the size that fits its box (scale 1) and centred there; a view moves its centre by `x`, `y`
 * and scales it about that centre, so its transform is `translate(x, y) scale(scale)`. Every point a caller passes is
 * in client coordinates; `ZoomMeasure.centre` is where the box's centre is on the client.
 *
 * `ZoomSurface` (`src/components/viewer/zoom-surface.tsx`) is its one user on the page; `scripts/test-zoom-pan.ts`
 * drives it with a fake clock.
 */

export interface ZoomView {
  scale: number
  x: number
  y: number
}

export interface ZoomPoint {
  x: number
  y: number
}

export interface ZoomSize {
  width: number
  height: number
}

/** What the page measures of a zoomable picture, read again whenever it might have changed. */
export interface ZoomMeasure {
  /** The box the picture is seen through. */
  viewport: ZoomSize
  /** The picture's laid-out size at scale 1, before any transform. */
  content: ZoomSize
  /** The box's centre in client coordinates. */
  centre: ZoomPoint
  /** The scale that draws one picture pixel to one device pixel: what Actual size shows. */
  actual: number
}

export const FIT: ZoomView = Object.freeze({ scale: 1, x: 0, y: 0 })

/** Never smaller than fitted. */
export const MIN_SCALE = 1
/** Eight times fitted, or four times actual size for a picture far larger than its box. */
export function maxScale(actual: number): number {
  return Math.max(8, actual * 4)
}

const EPSILON = 0.001

export function isZoomed(view: ZoomView): boolean {
  return view.scale > MIN_SCALE + EPSILON
}

/**
 * The view at `scale` that keeps the picture's point under `anchor` (relative to the box's centre) where it is:
 * the point the cursor or the fingers are on stays under them.
 */
export function zoomAround(view: ZoomView, scale: number, anchor: ZoomPoint): ZoomView {
  const ratio = scale / view.scale
  return { scale, x: anchor.x - ratio * (anchor.x - view.x), y: anchor.y - ratio * (anchor.y - view.y) }
}

/** How far the picture's centre may move from the box's on each axis at `scale`: none while it fits. */
export function panLimit(scale: number, content: ZoomSize, viewport: ZoomSize): ZoomPoint {
  return {
    x: Math.max(0, (scale * content.width - viewport.width) / 2),
    y: Math.max(0, (scale * content.height - viewport.height) / 2),
  }
}

// `+ 0` turns a clamped -0 into 0, so a view at rest compares equal to `FIT`.
const clampTo = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value)) + 0

/** A view the picture can rest at: its scale within bounds, and no edge pulled inside the box while it overflows. */
export function clampView(view: ZoomView, measure: Pick<ZoomMeasure, "content" | "viewport" | "actual">): ZoomView {
  const scale = clampTo(view.scale, MIN_SCALE, maxScale(measure.actual))
  const limit = panLimit(scale, measure.content, measure.viewport)
  return { scale, x: clampTo(view.x, -limit.x, limit.x), y: clampTo(view.y, -limit.y, limit.y) }
}

/**
 * Past an edge the picture follows less the further it goes, as iOS's scroll views do: `overshoot` past the edge in a
 * box `dimension` long moves it this far.
 */
export function rubberband(overshoot: number, dimension: number, constant = 0.55): number {
  if (dimension <= 0) return 0
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot))
}

function rubberAxis(value: number, limit: number, dimension: number): number {
  if (value > limit) return limit + rubberband(value - limit, dimension)
  if (value < -limit) return -limit + rubberband(value + limit, dimension)
  return value
}

/**
 * What a gesture draws while a finger or a pinch holds the picture past where it can rest: it resists, rather than
 * stopping hard, and goes back when let go (`clampView`). Scale resists in proportion, so a pinch below fitted or
 * past the most it zooms gives a little and no more.
 */
export function rubberView(view: ZoomView, measure: Pick<ZoomMeasure, "content" | "viewport" | "actual">): ZoomView {
  const high = maxScale(measure.actual)
  const log = Math.log(view.scale)
  const scale =
    view.scale > high ? high * Math.exp(rubberband(log - Math.log(high), 0.5, 0.4))
    : view.scale < MIN_SCALE ? MIN_SCALE * Math.exp(rubberband(log - Math.log(MIN_SCALE), 0.5, 0.4))
    : view.scale
  const limit = panLimit(scale, measure.content, measure.viewport)
  return { scale, x: rubberAxis(view.x, limit.x, measure.viewport.width), y: rubberAxis(view.y, limit.y, measure.viewport.height) }
}

/**
 * What a double-click or double-tap at `anchor` goes to: back to fitted from any zoom, or in at that point, to
 * actual size where that's a real step in and to twice fitted otherwise.
 */
export function toggleTarget(view: ZoomView, measure: ZoomMeasure, anchor: ZoomPoint): ZoomView {
  if (isZoomed(view)) return FIT
  const scale = Math.min(maxScale(measure.actual), measure.actual >= 1.5 ? measure.actual : 2)
  return clampView(zoomAround(view, scale, anchor), measure)
}

export const KEY_STEP = Math.SQRT2

/**
 * One ⌘+ or ⌘− from `view`, about the box's centre. A step that would pass actual size stops there, as Preview's
 * does, so the sharpest view is always a key press away.
 */
export function stepScale(scale: number, direction: 1 | -1, actual: number): number {
  const next = direction > 0 ? scale * KEY_STEP : scale / KEY_STEP
  const passes = direction > 0 ? scale < actual - EPSILON && next > actual + EPSILON : scale > actual + EPSILON && next < actual - EPSILON
  return passes ? actual : next
}

/** A wheel's delta in pixels, whatever unit it came in. */
export function wheelPixels(delta: number, mode: number, page: number): number {
  return mode === 1 ? delta * 16 : mode === 2 ? delta * page : delta
}

/**
 * How much one ctrl-wheel event (a trackpad pinch, or ⌃ and a mouse wheel) scales by. A pinch sends many small
 * deltas; a mouse wheel's notch is 100 px or more, capped so one notch is a step, not a leap.
 */
export function pinchFactor(deltaY: number): number {
  return Math.exp(-clampTo(deltaY, -32, 32) * 0.01)
}

/**
 * Where a flick lands: a decelerating scroll's projection (Apple's `project`, deceleration 0.998 a millisecond) from
 * a velocity in pixels a millisecond.
 */
export function projectFlick(velocity: number, deceleration = 0.998): number {
  return (velocity * deceleration) / (1 - deceleration)
}

/** How far a pinch out on a thumbnail travels, in wheel pixels, before it opens the viewer. */
export const PINCH_OPEN_DISTANCE = 24
/** A pause this long between two of a pinch's wheels, by their own timestamps, ends it: the next starts afresh. */
export const PINCH_OPEN_GAP_MS = 240
/** A Safari pinch past this scale opens the viewer. */
export const PINCH_OPEN_SCALE = 1.2

/**
 * A pinch out on a thumbnail, gathered from its ctrl-wheels until it has gone far enough to open the viewer. A pinch
 * in takes back what a pinch out gathered. Wheels are told apart by their own timestamps (`event.timeStamp`, when the
 * trackpad made them), never by when the page got round to them: a renderer busy for half a second hands over a
 * pinch's wheels late and all at once, still 8 ms apart by their stamps, and they still add up.
 */
export class PinchOpen {
  private gathered = 0
  private last = -Infinity

  /** One ctrl-wheel; true when the pinch has gone far enough to open, which starts the next afresh. */
  wheel(deltaY: number, deltaMode: number, time: number, page: number): boolean {
    if (time - this.last > PINCH_OPEN_GAP_MS || time < this.last) this.gathered = 0
    this.last = time
    this.gathered -= wheelPixels(deltaY, deltaMode, page)
    if (this.gathered <= PINCH_OPEN_DISTANCE) return false
    this.gathered = 0
    this.last = -Infinity
    return true
  }

  /** Safari's pinch, by its scale since it began. */
  gesture(scale: number): boolean {
    return scale > PINCH_OPEN_SCALE
  }
}

/** A critically damped spring on one value: it arrives without overshoot, and keeps the velocity it's handed. */
export interface Spring {
  value: number
  velocity: number
  target: number
}

/** Response in seconds: how quickly a spring closes on its target (Apple's `response`). */
export const SPRING_RESPONSE = 0.32

export function stepSpring(spring: Spring, ms: number, response = SPRING_RESPONSE): void {
  const omega = (2 * Math.PI) / (response * 1000)
  // Small fixed steps: a long frame can't make the integration overshoot.
  for (let left = ms; left > 0; left -= 4) {
    const dt = Math.min(4, left)
    const acceleration = -omega * omega * (spring.value - spring.target) - 2 * omega * spring.velocity
    spring.velocity += acceleration * dt
    spring.value += spring.velocity * dt
  }
}

export function springSettled(spring: Spring, tolerance: number): boolean {
  return Math.abs(spring.value - spring.target) < tolerance && Math.abs(spring.velocity) < tolerance / 16
}

/** The input the page hands `ZoomPan`, already read off its DOM events. */
export interface ZoomWheel {
  deltaX: number
  deltaY: number
  deltaMode: number
  ctrlKey: boolean
  clientX: number
  clientY: number
  /** When the trackpad or mouse made it (`event.timeStamp`), on the same clock as `ZoomHost.now`. */
  timeStamp: number
}

export interface ZoomPointer {
  id: number
  kind: "mouse" | "touch" | "pen"
  /** The mouse button pressed; 0 for a finger or pen. */
  button: number
  clientX: number
  clientY: number
  time: number
}

/** What `ZoomPan` asks of the page: measuring, drawing, a clock and frames. */
export interface ZoomHost {
  measure(): ZoomMeasure | null
  /** Draws `view`; `moving` while a gesture or animation is under way (the page may promote the layer). */
  render(view: ZoomView, moving: boolean): void
  /** Told when the picture comes to rest, and when a gesture starts. */
  rest?(view: ZoomView): void
  now(): number
  frame(callback: () => void): number
  cancelFrame(handle: number): void
  timer(callback: () => void, ms: number): () => void
  reducedMotion(): boolean
  /**
   * A viewer that closes by a swipe down, as Photos does on a phone: told how far a finger has pulled the fitted
   * picture down, from 0 to 1, so the viewer can fade with it, and `dismiss` once it's let go far or fast enough.
   * Without it, a finger on a fitted picture never moves it.
   */
  pull?: { moved(progress: number): void; dismiss(): void }
}

const DOUBLE_TAP_MS = 300
const DOUBLE_TAP_SLOP = 30
const TAP_SLOP = 10
/** A pull let go this far down, in pixels, or this fast, in pixels a millisecond, dismisses the viewer. */
export const PULL_DISMISS_DISTANCE = 110
export const PULL_DISMISS_VELOCITY = 0.5
/** How much a picture pulled down by the viewport's whole height shrinks, as Photos' does as it's swiped away. */
const PULL_SHRINK = 0.3
/**
 * How long after the last ctrl-wheel a pinch counts as over: the trackpad sends no end. Measured between the wheels'
 * own stamps, never by when the page got round to them (`ZoomPan.wheel`).
 */
export const PINCH_IDLE_MS = 140

interface Sample {
  x: number
  y: number
  time: number
}

type Gesture =
  | { kind: "idle" }
  | { kind: "drag"; id: number; from: ZoomPoint; start: ZoomView; samples: Sample[]; rubber: boolean }
  | { kind: "pinch"; ids: [number, number]; distance: number; middle: ZoomPoint; start: ZoomView }
  | { kind: "pull"; id: number; from: ZoomPoint; samples: Sample[] }

type Animation =
  | { kind: "linked"; scale: Spring; from: ZoomView; to: ZoomView }
  | { kind: "free"; scale: Spring; x: Spring; y: Spring }

/**
 * The trackpad pinch under way, as its ctrl-wheels' own stamps tell it: `raw` is the view it has pinched to, apart from
 * the resisting one it draws, or null for the pinch that opened this picture, which never zooms it; `stamp` is its last
 * wheel's; `rest` is where it was let settle once no wheel had come for a while, if it was.
 */
interface WheelPinch {
  raw: ZoomView | null
  stamp: number
  rest: ZoomView | null
}

const sameView = (a: ZoomView, b: ZoomView) => Math.abs(a.scale - b.scale) < EPSILON && Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5

/**
 * One zoomable picture's state and the gestures that change it. Wheels and keys return whether they used the event,
 * so the page prevents the browser's own handling (its page zoom, a scroll, a menu's shortcut) only then.
 */
export class ZoomPan {
  private current: ZoomView = FIT
  private gesture: Gesture = { kind: "idle" }
  private readonly pointers = new Map<number, ZoomPoint & { kind: ZoomPointer["kind"] }>()
  private animation: Animation | null = null
  private frameHandle: number | null = null
  private lastFrame = 0
  private pinchEnd: (() => void) | null = null
  private lastTap: (Sample & { kind: ZoomPointer["kind"] }) | null = null
  private press: (Sample & { id: number }) | null = null
  private safariStart: ZoomView | null = null
  /** The trackpad pinch under way: its raw view, so pinching back out of a rubber-band retraces it. */
  private pinch: WheelPinch | null = null
  private lastTouchAt = -Infinity
  /** When this picture was made, on the host's clock: a wheel stamped before it belongs to whatever opened it. */
  private readonly born: number

  private readonly host: ZoomHost

  constructor(host: ZoomHost) {
    this.host = host
    this.born = host.now()
  }

  get view(): ZoomView {
    return this.current
  }

  get zoomed(): boolean {
    return isZoomed(this.current)
  }

  /** Whether a finger, the mouse or an animation is moving the picture now. */
  get moving(): boolean {
    return this.gesture.kind !== "idle" || this.animation !== null || this.pinchEnd !== null
  }

  // Drawing

  private draw(view: ZoomView, moving: boolean): void {
    this.current = view
    this.host.render(view, moving)
  }

  private settleNow(view: ZoomView): void {
    this.stopAnimation()
    this.draw(view, false)
    this.host.rest?.(view)
  }

  private stopAnimation(): void {
    if (this.frameHandle !== null) this.host.cancelFrame(this.frameHandle)
    this.frameHandle = null
    this.animation = null
  }

  /**
   * Moves to `target`, from wherever the picture is drawn now and with `velocity` (pixels a millisecond) carried
   * in. Zooming to a point keeps that point still the whole way (`linked`); a flick or a let-go springs each axis.
   */
  private animateTo(target: ZoomView, velocity: ZoomPoint = { x: 0, y: 0 }): void {
    const from = this.current
    if (this.host.reducedMotion()) return this.settleNow(target)
    if (Math.abs(from.scale - target.scale) < EPSILON && Math.abs(from.x - target.x) < 0.5 && Math.abs(from.y - target.y) < 0.5 && !velocity.x && !velocity.y)
      return this.settleNow(target)
    const scale: Spring = { value: Math.log(from.scale), velocity: 0, target: Math.log(target.scale) }
    this.animation = Math.abs(from.scale - target.scale) > EPSILON && !velocity.x && !velocity.y
      ? { kind: "linked", scale, from, to: target }
      : { kind: "free", scale, x: { value: from.x, velocity: velocity.x, target: target.x }, y: { value: from.y, velocity: velocity.y, target: target.y } }
    this.lastFrame = this.host.now()
    if (this.frameHandle === null) this.frameHandle = this.host.frame(this.tick)
  }

  private readonly tick = () => {
    this.frameHandle = null
    const animation = this.animation
    if (!animation) return
    const now = this.host.now()
    const ms = Math.min(64, Math.max(0, now - this.lastFrame))
    this.lastFrame = now
    stepSpring(animation.scale, ms)
    const scale = Math.exp(animation.scale.value)
    let view: ZoomView
    let done: boolean
    if (animation.kind === "linked") {
      const { from, to } = animation
      const share = (scale - from.scale) / (to.scale - from.scale)
      view = { scale, x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share }
      done = springSettled(animation.scale, 0.002)
      if (done) view = to
    } else {
      stepSpring(animation.x, ms)
      stepSpring(animation.y, ms)
      view = { scale, x: animation.x.value, y: animation.y.value }
      done = springSettled(animation.scale, 0.002) && springSettled(animation.x, 0.5) && springSettled(animation.y, 0.5)
      if (done) view = { scale: Math.exp(animation.scale.target), x: animation.x.target, y: animation.y.target }
    }
    if (done) {
      this.animation = null
      this.draw(view, false)
      this.host.rest?.(view)
      return
    }
    this.draw(view, true)
    this.frameHandle = this.host.frame(this.tick)
  }

  private anchor(measure: ZoomMeasure, clientX: number, clientY: number): ZoomPoint {
    return { x: clientX - measure.centre.x, y: clientY - measure.centre.y }
  }

  // Public commands, for buttons and keys

  /** Back to fitted. */
  fit(): void {
    this.animateTo(FIT)
  }

  /** Actual size about the box's centre: one picture pixel to one device pixel. */
  actualSize(): void {
    const measure = this.host.measure()
    if (!measure) return
    this.animateTo(clampView(zoomAround(this.current, measure.actual, { x: 0, y: 0 }), measure))
  }

  /** One key step in or out, about the box's centre. */
  step(direction: 1 | -1): void {
    const measure = this.host.measure()
    if (!measure) return
    const target = this.restingTarget()
    const scale = clampTo(stepScale(target.scale, direction, measure.actual), MIN_SCALE, maxScale(measure.actual))
    this.animateTo(clampView(zoomAround(target, scale, { x: 0, y: 0 }), measure))
  }

  /** Where the running animation is headed, so quick key presses add up rather than restart. */
  private restingTarget(): ZoomView {
    const animation = this.animation
    if (!animation) return this.current
    return animation.kind === "linked" ? animation.to : { scale: Math.exp(animation.scale.target), x: animation.x.target, y: animation.y.target }
  }

  /** Straight back to fitted with no motion: a new picture, or the viewer closing. */
  reset(): void {
    this.cancelGestures()
    this.settleNow(FIT)
  }

  /** The box or the picture changed size: keep the zoom, and keep the picture in the box. */
  remeasure(): void {
    const measure = this.host.measure()
    if (!measure || this.gesture.kind !== "idle" || this.animation) return
    const clamped = clampView(this.current, measure)
    this.draw(clamped, false)
  }

  /** A key the picture's scope saw: ⌘+, ⌘−, ⌘0, and the arrows while zoomed. Plain + − 0 too. */
  key(key: string): boolean {
    if (key === "+" || key === "=") return this.step(1), true
    if (key === "-" || key === "_" || key === "−") return this.step(-1), true
    if (key === "0") {
      if (!this.zoomed && !this.animation) return false
      return this.fit(), true
    }
    if (!this.zoomed) return false
    const measure = this.host.measure()
    if (!measure) return false
    const by = 64
    const delta = key === "ArrowLeft" ? { x: by, y: 0 } : key === "ArrowRight" ? { x: -by, y: 0 } : key === "ArrowUp" ? { x: 0, y: by } : key === "ArrowDown" ? { x: 0, y: -by } : null
    if (!delta) return false
    const target = this.restingTarget()
    const moved = clampView({ ...target, x: target.x + delta.x, y: target.y + delta.y }, measure)
    // An arrow that can't move the picture any further goes on to whatever else it does (the gallery's next).
    if (Math.abs(moved.x - target.x) < 0.5 && Math.abs(moved.y - target.y) < 0.5) return false
    this.animateTo(moved)
    return true
  }

  // Wheels: a trackpad's pinch and two-finger scroll, a mouse's wheel

  /**
   * A wheel: with ctrl, a trackpad's pinch or ⌃ and a mouse wheel, which zooms at the cursor; without, a scroll, which
   * pans a zoomed picture.
   *
   * One pinch is the ctrl-wheels its trackpad made within `PINCH_IDLE_MS` of each other, by their own stamps. A busy
   * renderer hands a pinch's wheels over late and far apart, long enough for the idle timer to let the picture settle
   * part way (a fitted-size picture settles back to the middle); the next wheel of the same pinch carries on from where
   * the pinch had got to, not from where it settled, so the point under the cursor stays under it however late the
   * wheels come. A pinch begun before this picture was made is the one that opened it, finishing: held from the page
   * and never zooming what it opened.
   */
  wheel(input: ZoomWheel): boolean {
    const measure = this.host.measure()
    if (!measure) return false
    if (input.ctrlKey) {
      if (this.gesture.kind !== "idle") return true
      const delta = wheelPixels(input.deltaY, input.deltaMode, measure.viewport.height)
      if (!delta) return true
      const stamp = input.timeStamp
      const run = this.pinch
      const same = run !== null && stamp >= run.stamp && stamp - run.stamp <= PINCH_IDLE_MS && (run.rest === null || sameView(this.restingTarget(), run.rest))
      if (same ? run.raw === null : stamp < this.born) {
        this.pinch = { raw: null, stamp, rest: null }
        return true
      }
      this.stopAnimation()
      const raw = same && run.raw ? run.raw : this.current
      const next = zoomAround(raw, raw.scale * pinchFactor(delta), this.anchor(measure, input.clientX, input.clientY))
      const pinch: WheelPinch = { raw: next, stamp, rest: null }
      this.pinch = pinch
      this.draw(rubberView(next, measure), true)
      this.pinchEnd?.()
      this.pinchEnd = this.host.timer(() => {
        this.pinchEnd = null
        pinch.rest = clampView(this.current, measure)
        this.animateTo(pinch.rest)
      }, PINCH_IDLE_MS)
      return true
    }
    // A plain scroll pans a zoomed picture, its momentum the system's own, and leaves a fitted one to the page.
    if (!this.zoomed || this.gesture.kind !== "idle") return this.zoomed
    this.endWheelPinch()
    this.stopAnimation()
    const dx = wheelPixels(input.deltaX, input.deltaMode, measure.viewport.width)
    const dy = wheelPixels(input.deltaY, input.deltaMode, measure.viewport.height)
    const view = clampView({ ...this.current, x: this.current.x - dx, y: this.current.y - dy }, measure)
    this.draw(view, false)
    return true
  }

  /** Safari's own pinch (`gesturestart`/`gesturechange`), with no wheel: `scale` since it began. */
  safariGesture(phase: "start" | "change" | "end", scale: number, clientX: number, clientY: number): boolean {
    // Fingers on an iPhone send both: their pointers zoom the picture, and the gesture is held so the page never does.
    if (this.pointers.size) return true
    const measure = this.host.measure()
    if (!measure) return false
    if (phase === "start") {
      this.stopAnimation()
      this.safariStart = this.current
      return true
    }
    const start = this.safariStart ?? this.current
    if (phase === "change") {
      this.draw(rubberView(zoomAround(start, start.scale * scale, this.anchor(measure, clientX, clientY)), measure), true)
      return true
    }
    this.safariStart = null
    this.animateTo(clampView(this.current, measure))
    return true
  }

  // Pointers: a mouse drag pans, one finger pans, two pinch, a double tap toggles

  /** Returns whether the page should capture the pointer. */
  pointerDown(input: ZoomPointer): boolean {
    if (input.kind === "mouse" && input.button !== 0) return false
    const measure = this.host.measure()
    if (!measure) return false
    this.pointers.set(input.id, { x: input.clientX, y: input.clientY, kind: input.kind })
    if (input.kind !== "mouse") this.lastTouchAt = input.time
    this.press = this.pointers.size === 1 ? { id: input.id, x: input.clientX, y: input.clientY, time: input.time } : null
    if (this.pointers.size === 2 && input.kind !== "mouse") {
      this.beginPinch()
      return true
    }
    // Zoomed, or on its way to a zoom: a press on a picture springing back to fitted (the second double-click of two)
    // leaves it springing, rather than catching it part way and toggling from there.
    if (this.pointers.size === 1 && isZoomed(this.restingTarget())) {
      this.beginDrag(input.id, input.clientX, input.clientY, input.time, input.kind !== "mouse")
      return true
    }
    // A fitted picture takes a finger only to see whether a second joins it, or a second tap follows.
    return input.kind !== "mouse"
  }

  pointerMove(input: ZoomPointer): void {
    const pointer = this.pointers.get(input.id)
    if (!pointer) return
    pointer.x = input.clientX
    pointer.y = input.clientY
    const measure = this.host.measure()
    if (!measure) return
    const gesture = this.gesture
    if (gesture.kind === "pinch") {
      const [a, b] = gesture.ids.map((id) => this.pointers.get(id))
      if (!a || !b) return
      const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
      const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const scaled = zoomAround(gesture.start, gesture.start.scale * (distance / gesture.distance), this.anchor(measure, gesture.middle.x, gesture.middle.y))
      const view = { ...scaled, x: scaled.x + middle.x - gesture.middle.x, y: scaled.y + middle.y - gesture.middle.y }
      this.draw(rubberView(view, measure), true)
      return
    }
    if (gesture.kind === "pull" && gesture.id === input.id) {
      gesture.samples.push({ x: input.clientX, y: input.clientY, time: input.time })
      while (gesture.samples.length > 2 && input.time - (gesture.samples[0]?.time ?? input.time) > 100) gesture.samples.shift()
      this.drawPull(gesture.from, input.clientX, input.clientY, measure)
      return
    }
    const press = this.press
    if (gesture.kind === "idle" && this.host.pull && press?.id === input.id && this.pointers.size === 1 && input.kind !== "mouse" && !isZoomed(this.restingTarget())) {
      const dx = input.clientX - press.x
      const dy = input.clientY - press.y
      // Mostly down and past a tap's slop: the fitted picture follows the finger, to be swiped away.
      if (dy > TAP_SLOP && dy > Math.abs(dx)) {
        this.stopAnimation()
        this.lastTap = null
        this.gesture = { kind: "pull", id: input.id, from: { x: press.x, y: press.y }, samples: [{ x: input.clientX, y: input.clientY, time: input.time }] }
        this.drawPull(this.gesture.from, input.clientX, input.clientY, measure)
      }
      return
    }
    if (gesture.kind === "drag" && gesture.id === input.id) {
      gesture.samples.push({ x: input.clientX, y: input.clientY, time: input.time })
      while (gesture.samples.length > 2 && input.time - (gesture.samples[0]?.time ?? input.time) > 100) gesture.samples.shift()
      const view = { ...gesture.start, x: gesture.start.x + input.clientX - gesture.from.x, y: gesture.start.y + input.clientY - gesture.from.y }
      this.draw(gesture.rubber ? rubberView(view, measure) : clampView(view, measure), true)
    }
  }

  pointerUp(input: ZoomPointer): void {
    if (!this.pointers.has(input.id)) return
    const press = this.press?.id === input.id ? this.press : null
    this.pointers.delete(input.id)
    const measure = this.host.measure()
    const gesture = this.gesture
    if (gesture.kind === "pinch") {
      // One finger lifted: the other carries on panning from where the pinch left the picture.
      const [left] = [...this.pointers]
      if (left && measure) {
        this.gesture = { kind: "drag", id: left[0], from: { x: left[1].x, y: left[1].y }, start: this.current, samples: [], rubber: true }
        return
      }
      this.gesture = { kind: "idle" }
      if (measure) this.letGo(measure, { x: 0, y: 0 })
      return
    }
    if (gesture.kind === "drag" && gesture.id === input.id) {
      this.gesture = { kind: "idle" }
      if (measure) this.letGo(measure, gesture.rubber ? this.velocity(gesture.samples, input.time) : { x: 0, y: 0 })
    }
    if (gesture.kind === "pull" && gesture.id === input.id) {
      this.gesture = { kind: "idle" }
      const velocity = this.velocity(gesture.samples, input.time)
      const pulled = input.clientY - gesture.from.y
      // Let go far enough down, or flicked down: the viewer closes with the picture where the finger left it.
      if (pulled > PULL_DISMISS_DISTANCE || (velocity.y > PULL_DISMISS_VELOCITY && pulled > TAP_SLOP)) return this.host.pull?.dismiss()
      this.host.pull?.moved(0)
      return this.animateTo(FIT)
    }
    if (press && input.kind !== "mouse" && measure) this.tap(press, input, measure)
  }

  pointerCancel(input: ZoomPointer): void {
    if (!this.pointers.delete(input.id)) return
    if (this.press?.id === input.id) this.press = null
    if (this.gesture.kind === "pull") this.host.pull?.moved(0)
    if (this.pointers.size === 0 && this.gesture.kind !== "idle") {
      this.gesture = { kind: "idle" }
      const measure = this.host.measure()
      if (measure) this.letGo(measure, { x: 0, y: 0 })
    }
  }

  /** A mouse's double-click at a point: toggles fitted and zoomed in there. A finger's double tap is `tap`'s. */
  doubleClick(clientX: number, clientY: number): void {
    const measure = this.host.measure()
    if (!measure) return
    this.lastTap = null
    this.animateTo(toggleTarget(this.restingTarget(), measure, this.anchor(measure, clientX, clientY)))
  }

  private tap(press: Sample, release: ZoomPointer, measure: ZoomMeasure): void {
    const moved = Math.hypot(release.clientX - press.x, release.clientY - press.y)
    if (moved > TAP_SLOP || release.time - press.time > DOUBLE_TAP_MS) {
      this.lastTap = null
      return
    }
    const last = this.lastTap
    if (last && release.time - last.time < DOUBLE_TAP_MS && Math.hypot(release.clientX - last.x, release.clientY - last.y) < DOUBLE_TAP_SLOP) {
      this.lastTap = null
      this.animateTo(toggleTarget(this.restingTarget(), measure, this.anchor(measure, release.clientX, release.clientY)))
      return
    }
    this.lastTap = { x: release.clientX, y: release.clientY, time: release.time, kind: release.kind }
  }

  /** Whether a double-click the browser reports came from a double tap `tap` already handled. */
  get recentTouch(): boolean {
    return this.lastTouchAt > this.host.now() - 800
  }

  private beginDrag(id: number, x: number, y: number, time: number, rubber: boolean): void {
    this.stopAnimation()
    this.endWheelPinch()
    this.gesture = { kind: "drag", id, from: { x, y }, start: this.current, samples: [{ x, y, time }], rubber }
    this.host.rest?.(this.current)
  }

  private beginPinch(): void {
    const [first, second] = [...this.pointers].slice(-2)
    if (!first || !second) return
    const [idA, a] = first
    const [idB, b] = second
    this.stopAnimation()
    this.press = null
    this.lastTap = null
    if (this.gesture.kind === "pull") this.host.pull?.moved(0)
    this.gesture = { kind: "pinch", ids: [idA, idB], distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, start: this.current }
  }

  /** A fitted picture pulled by a finger from `from`: it follows the finger, shrinking the further down it goes. */
  private drawPull(from: ZoomPoint, x: number, y: number, measure: ZoomMeasure): void {
    const down = Math.max(0, y - from.y)
    const progress = Math.min(1, down / measure.viewport.height)
    this.draw({ scale: 1 - PULL_SHRINK * progress, x: x - from.x, y: y - from.y }, true)
    this.host.pull?.moved(Math.min(1, down / (measure.viewport.height / 2)))
  }

  /** The finger's velocity over its last 100 ms, in pixels a millisecond; still if it paused before lifting. */
  private velocity(samples: Sample[], time: number): ZoomPoint {
    const first = samples[0]
    const last = samples.at(-1)
    if (!first || !last || last === first || time - last.time > 60) return { x: 0, y: 0 }
    const span = Math.max(8, last.time - first.time)
    return { x: (last.x - first.x) / span, y: (last.y - first.y) / span }
  }

  /** A gesture ended: back inside bounds, carrying a flick on to where it would have coasted. */
  private letGo(measure: ZoomMeasure, velocity: ZoomPoint): void {
    const view = this.current
    const resting = clampView(view, measure)
    if (this.host.reducedMotion()) return this.settleNow(resting)
    const inBounds = Math.abs(resting.x - view.x) < 0.5 && Math.abs(resting.y - view.y) < 0.5 && Math.abs(resting.scale - view.scale) < EPSILON
    const coasting = inBounds && isZoomed(resting) && Math.hypot(velocity.x, velocity.y) > 0.05
    if (!coasting) return this.animateTo(resting)
    const landing = clampView({ ...resting, x: resting.x + projectFlick(velocity.x), y: resting.y + projectFlick(velocity.y) }, measure)
    this.animateTo(landing, velocity)
  }

  /** Whatever ends a trackpad pinch (a drag, a scroll): the next ctrl-wheel starts one afresh from where it is. */
  private endWheelPinch(): void {
    this.pinchEnd?.()
    this.pinchEnd = null
    this.pinch = null
  }

  private cancelGestures(): void {
    this.pointers.clear()
    this.gesture = { kind: "idle" }
    this.press = null
    this.lastTap = null
    this.endWheelPinch()
    this.safariStart = null
  }

  destroy(): void {
    this.cancelGestures()
    this.stopAnimation()
  }
}
