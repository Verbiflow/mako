/** Shift selects the inclusive range in display order. A missing anchor starts a new range. */
export function selectionRange<T>(order: readonly T[], from: number, to: number): readonly T[] {
  if (to < 0) return []
  if (from < 0) return order.slice(to, to + 1)
  return order.slice(Math.min(from, to), Math.max(from, to) + 1)
}
