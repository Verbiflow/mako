import type { LiveSnapshot } from "../contracts/live-conversations.js"

// A resident journal already computes the first changed block on every commit.
// Carry one marker along an uninterrupted run of commits that left every live
// block below the fresh head unchanged. The marker holds no arrays or history.
type Journal = Pick<LiveSnapshot, "blocks" | "revision">
interface Prefix { through: number; revision: number }
const prefixes = new WeakMap<Journal["blocks"], Prefix>()

export function markPrefix(view: Journal, through: number): Prefix {
  const held = prefixes.get(view.blocks)
  if (held?.through === through && held.revision === view.revision) return held
  const next = { through, revision: view.revision }
  prefixes.set(view.blocks, next)
  return next
}

export function advancePrefix(previous: Journal, next: Journal, from?: number): void {
  const held = prefixes.get(previous.blocks)
  if (!held || held.revision !== previous.revision || next.revision !== previous.revision + 1 ||
      from === undefined || held.through > from) return
  held.revision = next.revision
  if (previous.blocks !== next.blocks) {
    prefixes.delete(previous.blocks)
    prefixes.set(next.blocks, held)
  }
}
