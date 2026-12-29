import { selectionRange } from "./selection-range"

interface Suggestion {
  id: string
  thread: string
  activity: number
  offline?: boolean
}

/** Only act on the revision the person saw, including when remembering unchecked rows. */
export function reviewSelection<T extends Suggestion>(shown: readonly T[], current: readonly T[], picked: ReadonlySet<string>) {
  const live = new Map(current.map(row => [row.id, row]))
  const stale = new Set<string>()
  const offline = new Set<string>()
  const checked: T[] = []
  const unchecked: T[] = []
  for (const row of shown) {
    const now = live.get(row.id)
    if (!now || now.thread !== row.thread || now.activity !== row.activity) {
      stale.add(row.id)
      continue
    }
    live.delete(row.id)
    if (now.offline) {
      offline.add(row.id)
      continue
    }
    if (row.offline) {
      stale.add(row.id)
      continue
    }
    if (picked.has(row.id)) checked.push(row)
    else unchecked.push(row)
  }
  return { checked, unchecked, stale, offline, added: live.size }
}

export function toggleReview(order: readonly Suggestion[], picked: ReadonlySet<string>, id: string, anchor?: string) {
  const next = new Set(picked)
  const from = order.findIndex(row => row.id === anchor)
  const to = order.findIndex(row => row.id === id)
  for (const row of selectionRange(order, from, to)) {
    if (picked.has(id)) next.delete(row.id)
    else next.add(row.id)
  }
  return next
}

export function inTidyInbox(row: { notificationDelivery?: string; thread: string }) {
  return row.notificationDelivery !== "silent"
}
