type Paint = (frame: VideoFrame, capturedAt: number) => void

// Let the reader submit roughly 10 ms worth of ordinary canvas work at a time.
// Even a slow canvas needs several dependencies in flight. A fast one should
// still give intermediate states a chance to show during a long catch-up.
const DRAW_BUDGET_MS = 10
const MIN_STEP = 6
const MAX_STEP = 12

/** Per remote viewer. Animation callbacks mark opportunities to paint. Time
 * inside draw measures synchronous work, including stalls waiting on the GPU. */
export class ControlVideoPace {
  private pending?: { frame: VideoFrame; capturedAt: number }
  private tick?: number
  private waiting?: { progressed: boolean; resume(): void }
  private cost = 0
  private outputs = 0
  private limited = false
  private readonly paint: Paint

  constructor(paint: Paint) {
    this.paint = paint
  }

  submitted(depth: number) {
    const limit = this.cost ? Math.max(MIN_STEP, Math.min(MAX_STEP, Math.round(DRAW_BUDGET_MS / this.cost))) : MAX_STEP
    if (depth < limit) return
    // A full decoder that never returns another frame must not strand the
    // reader. Only a full window starts this clock. A still picture never does.
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiting?.progressed) this.flush()
        else reject(new Error("No video output while the decoder was full"))
      }, 1000)
      this.waiting = {
        progressed: false,
        resume() {
          clearTimeout(timer)
          resolve()
        },
      }
    })
  }

  output(frame: VideoFrame, capturedAt: number, depth: number) {
    this.outputs++
    if (this.tick === undefined) this.tick = requestAnimationFrame(this.refresh)
    this.pending?.frame.close()
    this.pending = { frame, capturedAt }
    if (this.waiting) this.waiting.progressed = true
    else if (!this.limited && !depth) this.flush()
  }

  private readonly refresh = () => {
    this.tick = undefined
    // Ignore an occasional double delivery at a refresh boundary. If the
    // display keeps falling behind, draw only the newest picture at each tick.
    this.limited = this.outputs >= (this.limited ? 2 : 3)
    this.outputs = 0
    this.flush()
    if (this.limited) this.tick = requestAnimationFrame(this.refresh)
  }

  private flush() {
    const pending = this.pending
    if (!pending) return
    this.pending = undefined
    try {
      const start = performance.now()
      this.paint(pending.frame, pending.capturedAt)
      this.cost += (performance.now() - start - this.cost) / 8
    } finally {
      pending.frame.close()
      // Painting a picture decoded before the reader stopped frees no room.
      if (this.waiting?.progressed) this.release()
    }
  }

  private release() {
    this.waiting?.resume()
    this.waiting = undefined
  }

  reset() {
    if (this.tick !== undefined) cancelAnimationFrame(this.tick)
    this.tick = undefined
    this.pending?.frame.close()
    this.pending = undefined
    this.release()
    this.cost = 0
    this.outputs = 0
    this.limited = false
  }
}
