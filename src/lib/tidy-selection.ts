import { selectionRange } from "./selection-range"

interface Suggestion {
  id: string
  thread: string
  activity: number
  blocked?: string
  device?: string
  ownerElsewhere?: boolean
}

/** Only act on the revision the person saw, including when remembering unchecked rows. */
export function reviewSelection<T extends Suggestion>(shown: readonly T[], current: readonly T[], picked: ReadonlySet<string>) {
  const live = new Map(current.map(row => [row.id, row]))
  const stale = new Set<string>()
  const blocked = new Map<string, string>()
  const available: T[] = []
  const checked: T[] = []
  const unchecked: T[] = []
  for (const row of shown) {
    const now = live.get(row.id)
    if (!now || now.thread !== row.thread || now.activity !== row.activity || now.device !== row.device || now.ownerElsewhere !== row.ownerElsewhere) {
      stale.add(row.id)
      continue
    }
    live.delete(row.id)
    if (now.blocked) {
      blocked.set(row.id, now.blocked)
      continue
    }
    if (row.blocked) {
      stale.add(row.id)
      continue
    }
    available.push(row)
    if (picked.has(row.id)) checked.push(row)
    else unchecked.push(row)
  }
  return { available, checked, unchecked, stale, blocked, added: live.size }
}

export function toggleAvailable(rows: readonly Suggestion[], picked: ReadonlySet<string>, select: boolean) {
  const next = new Set(picked)
  for (const row of rows) {
    if (select) next.add(row.id)
    else next.delete(row.id)
  }
  return next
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
