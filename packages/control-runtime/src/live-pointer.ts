import type { InputGate } from "./browser-connection.js"
import { liveGlideMs } from "./pointer-motion.js"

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
 * go through at once. Events keep their order: each one waits at least until the one before it was let through.
 */
export class LivePointer {
  private last: { x: number; y: number } | undefined
  /** When the last event the gate saw is let through. */
  private freeAt = 0
  constructor(
    private readonly view: () => { width: number; height: number } | undefined,
    private readonly emit: (sample: LivePointerSample) => void,
    private readonly now: () => number = Date.now
  ) {}

  /** The pointer is at `point` from `at` on: a drag the driver performs itself ends there. */
  movedTo(point: { x: number; y: number }, at: number) {
    this.last = { x: point.x, y: point.y }
    this.freeAt = Math.max(this.freeAt, at)
  }

  /** Nobody waited for the moves so far, so the next one needn't queue behind them. */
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
    const glideMs = !dragging && distance >= STILL_PX ? liveGlideMs(distance, Math.hypot(view.width, view.height)) : 0
    const at = Math.max(now, this.freeAt) + glideMs
    this.freeAt = at
    this.last = { x: event.x, y: event.y }
    this.emit({ at, x: event.x, y: event.y, pressed, glideMs, width: view.width, height: view.height })
    const wait = at - now
    if (wait > 0) return new Promise((resolve) => setTimeout(resolve, wait))
  }
}
