import { channel } from "node:diagnostics_channel"

const outOfOrder = channel("mako:screencast-order")

/**
 * Chrome can finish a newer JPEG first. Keep the newest capture time for one run of one screencast, even when
 * that picture is still waiting for the publisher. Arrival time is no evidence about the order of untimed pictures.
 */
export class ScreencastOrder {
  #newest = -Infinity
  #receivedAt = -Infinity
  #candidate = -Infinity
  #observations = 0

  accept(capturedAt: number | undefined, receivedAt = Date.now()): boolean {
    if (capturedAt === undefined) return true
    const clockWentBack = receivedAt < this.#receivedAt
    this.#receivedAt = receivedAt
    if (capturedAt < this.#newest) {
      // A local clock step is visible here too. On another clock, allow a late picture or pair, then take
      // a third ordered sample as evidence of a reset. A straggler on that new clock needn't stall recovery.
      if (capturedAt >= this.#candidate) {
        this.#candidate = capturedAt
        this.#observations++
      }
      const reset = clockWentBack || this.#observations >= 3
      outOfOrder.publish({ capturedAt, newest: this.#newest, reset })
      if (!reset) return false
    }
    this.#newest = capturedAt
    this.#candidate = -Infinity
    this.#observations = 0
    return true
  }
}
