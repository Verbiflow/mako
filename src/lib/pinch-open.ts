/** A wheel's delta in pixels, whatever unit it came in. */
export function wheelPixels(delta: number, mode: number, page: number): number {
  return mode === 1 ? delta * 16 : mode === 2 ? delta * page : delta
}

/** How far a pinch out on a thumbnail travels, in wheel pixels, before it opens the viewer. */
export const PINCH_OPEN_DISTANCE = 24
/** A pause this long between two of a pinch's wheels, by their own timestamps, ends it: the next starts afresh. */
export const PINCH_OPEN_GAP_MS = 240
/** A Safari pinch past this scale opens the viewer. */
const PINCH_OPEN_SCALE = 1.2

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
