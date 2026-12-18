import type { InputGate } from "./browser-connection.js"
import { glideMs } from "./pointer-motion.js"

/** Where the agent's pointer goes next, for a live view: in the page's CSS pixels, with the page's size beside it. */
export interface LivePointerSample {
  /** When the pointer gets there and the input happens, in epoch milliseconds. */
  at: number
  x: number
  y: number
  pressed: boolean
  /** How long the move there takes; 0 for a press, a release or a drag step. */
  glideMs: number
  width: number
  height: number
}

/** Moves shorter than this, in CSS pixels, aren't worth a glide. */
const STILL_PX = 2

/**
 * The live view's pointer for one page: an input gate (`BrowserConnection.gateInput`) that tells the viewer where the
 * pointer goes before the input does, then holds the input until it gets there. A drag's steps, a press and a release
 * go through at once. Events keep their order: they wait in one queue, and each is let through only after the one before
 * it. Separate timers would not keep that order: a press right behind a move shares its time of arrival, and if the
 * clock ticks between the two calls the press's timer is a millisecond shorter and fires first, so the page would see
 * a press before the move it follows.
 */
export class LivePointer {
  private last: { x: number; y: number } | undefined
  /** When the last event the gate saw is let through. */
  private freeAt = 0
  /** The last held event's release, while one is held: every later event is let through after it. */
  private held: Promise<void> | undefined
  constructor(
    private readonly view: () => { width: number; height: number } | undefined,
    private readonly emit: (sample: LivePointerSample) => void,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  ) {}

  /** The pointer is at `point` from `at` on: a drag the driver performs itself ends there. */
  movedTo(point: { x: number; y: number }, at: number) {
    this.last = { x: point.x, y: point.y }
    this.freeAt = Math.max(this.freeAt, at)
  }

  /**
   * Nobody waited for the moves so far, so the next one needn't wait for their glide. An event still held stays ahead
   * of it in the queue.
   */
  release() {
    this.freeAt = 0
  }

  readonly gate: InputGate = (event) => {
    const view = this.view()
    if (!view) return
    const now = this.now()
    const pressed = event.type === "mousePressed"
    const dragging = event.type === "mouseMoved" && event.buttons !== 0
    const from = this.last ?? { x: view.width / 2, y: view.height / 2 }
    const distance = Math.hypot(event.x - from.x, event.y - from.y)
    const glide = !dragging && distance >= STILL_PX ? glideMs(distance, Math.hypot(view.width, view.height)) : 0
    const at = Math.max(now, this.freeAt) + glide
    this.freeAt = at
    this.last = { x: event.x, y: event.y }
    this.emit({ at, x: event.x, y: event.y, pressed, glideMs: glide, width: view.width, height: view.height })
    const before = this.held
    if (at <= now && !before) return
    // Its own wait starts once the event ahead of it is let through, and counts down to its time of arrival from then.
    const letThrough = (before ?? Promise.resolve()).then(() => {
      const left = at - this.now()
      return left > 0 ? this.sleep(left) : undefined
    })
    this.held = letThrough
    void letThrough.then(() => {
      if (this.held === letThrough) this.held = undefined
    })
    return letThrough
  }
}
