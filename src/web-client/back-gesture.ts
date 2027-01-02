import { SLOP_PX, Velocity } from "./motion"

const FLICK = 0.5

/** A touch near the edge is still a tap or scroll until it moves sideways.
 * Only then take the screen from its running animation, at its current position. */
export class BackGesture {
  private readonly velocity = new Velocity()
  private from?: number
  private rejected = false

  private readonly start: { x: number; y: number; at: number }

  constructor(x: number, y: number, at: number) {
    this.start = { x, y, at }
  }

  move(x: number, y: number, at: number, take: () => number): number | undefined {
    if (this.rejected) return
    const dx = x - this.start.x
    if (this.from === undefined) {
      const dy = y - this.start.y
      if (Math.hypot(dx, dy) < SLOP_PX) return
      if (dx <= 0 || Math.abs(dy) > dx) {
        this.rejected = true
        return
      }
      this.from = take()
      this.velocity.add(this.from, this.start.at)
    }
    const offset = this.from + dx - SLOP_PX
    this.velocity.add(offset, at)
    return offset
  }

  finish(cancelled: boolean, width: number, offset: number) {
    if (this.from === undefined || this.rejected) return
    this.rejected = true
    const speed = cancelled ? 0 : this.velocity.get()
    return { speed, back: !cancelled && (speed > FLICK || (offset > width / 3 && speed > -FLICK)) }
  }
}
