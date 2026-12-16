import type { ReclaimItem } from "../contracts/storage.js"

/** Each eligible item gets a turn before we retry a failed upload or verification.
 * Keep only IDs between passes so newly active Threads fall out of the next batch. */
export class ColdBatch {
  #remaining = new Set<string>()

  take(items: readonly ReclaimItem[], limit: number): ReclaimItem[] {
    const ready = items.filter((item) => item.class === "now").sort((a, b) => (a.usedAt ?? 0) - (b.usedAt ?? 0))
    const left = ready.filter((item) => this.#remaining.has(item.id))
    const round = left.length ? left : ready
    this.#remaining = new Set(round.slice(limit).map((item) => item.id))
    return round.slice(0, limit)
  }
}
