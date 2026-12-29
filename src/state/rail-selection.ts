import { selectionRange } from "@/lib/selection-range"
import { doneCandidate, eligibleDone, finishPicked, type DoneCandidate } from "@/state/rail-done"
import { settleCandidate, type SettleRow } from "@/state/rail-settle"
import { toast } from "sonner"
import { ARCHIVE_BUSY } from "@mako/host/contracts/thread-lifecycle"
import { createHook, createStore } from "@/state/store"
import { threadLifecycle, type ThreadTarget } from "@/state/thread-lifecycle"
import { wholeThreadTargets } from "@/state/session-archive"
import { markThreads } from "@/state/thread-marks"

/**
 * Rows of the rail picked together: ⌘-click adds or drops one, ⇧-click picks every row from the last one picked
 * through it, in the rail's order. While any is picked the footer is the selection's bar (Mark read U, Archive E,
 * Esc to let go), and a plain click on a row lets go and opens it. A window's own: nothing of it is kept.
 */
export interface PickedRow {
  /** The row's key in the rail (`data-flip-key`). */
  key: string
  thread?: string
  archiveBlocked?: boolean
  archived?: boolean
  target: ThreadTarget
  settle?: SettleRow
  doneCandidate?: DoneCandidate
}

interface RailSelection {
  picked: readonly PickedRow[]
}

export const railSelectionStore = createStore<RailSelection>({ picked: [] })
export const useRailSelection = createHook(railSelectionStore)

/** Every row on screen that can be picked, by its key, so a ⇧-click's range knows what each row in it is. */
const pickable = new Map<string, PickedRow>()

/** A row says what picking it means while it's drawn; the function it returns takes that back. */
export function offerPick(row: PickedRow): () => void {
  pickable.set(row.key, row)
  return () => {
    if (pickable.get(row.key) !== row) return
    pickable.delete(row.key)
    // A rerender can immediately offer the same key again. A folded or filtered row stays gone.
    if (railSelectionStore.get().picked.some(each => each.key === row.key)) queueMicrotask(() => {
      if (!pickable.has(row.key)) railSelectionStore.set(state => ({ picked: state.picked.filter(each => each.key !== row.key) }))
    })
  }
}

/** The rows of `keys` (the rail's rows in the order drawn) that can be picked. */
export function pickableRows(keys: readonly string[]): PickedRow[] {
  return keys.flatMap((key) => pickable.get(key) ?? [])
}

/** A click with ⌘ or ⇧ picks rather than opens: `rows` are the rail's row keys as drawn. */
export function pickByClick(row: PickedRow, event: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }, rows: () => readonly string[]): boolean {
  if (event.shiftKey) pickRange(row, pickableRows(rows()))
  else if (event.metaKey || event.ctrlKey) togglePicked(row)
  else return false
  return true
}

// A Thread that works or becomes eligible after the click wasn't picked for that activity.
function pickedNow(row: PickedRow): PickedRow {
  const settle = settleCandidate(row.key, row.thread)
  const current = pickable.get(row.key)
  const candidate = current && current.thread === row.thread ? doneCandidate(current) : undefined
  return { ...row, ...(settle && { settle }), ...(candidate && { doneCandidate: candidate }) }
}

/** ⌘-click: picks the row, or drops it if it's picked. */
export function togglePicked(row: PickedRow): void {
  const { picked } = railSelectionStore.get()
  railSelectionStore.set({ picked: picked.some((each) => each.key === row.key) ? picked.filter((each) => each.key !== row.key) : [...picked, pickedNow(row)] })
}

/**
 * ⇧-click: every row from the last one picked through this one, in `order` (the rail's rows as drawn, each with what
 * picking it needs). With none picked yet, this one alone.
 */
export function pickRange(row: PickedRow, order: readonly PickedRow[]): void {
  const { picked } = railSelectionStore.get()
  const anchor = picked.at(-1)
  const from = anchor ? order.findIndex((each) => each.key === anchor.key) : -1
  const to = order.findIndex((each) => each.key === row.key)
  if (from < 0 || to < 0) {
    railSelectionStore.set({ picked: [pickedNow(row)] })
    return
  }
  const range = selectionRange(order, from, to)
  const held = new Set(picked.map((each) => each.key))
  // The row clicked is the next range's anchor.
  railSelectionStore.set({ picked: [...picked, ...range.filter((each) => !held.has(each.key) && each.key !== row.key).map(pickedNow), ...(held.has(row.key) ? [] : [pickedNow(row)])] })
}

export function clearPicked(): void {
  if (railSelectionStore.get().picked.length) railSelectionStore.set({ picked: [] })
}

/** Mark read (U): every picked Thread's Mark as unread is dropped, and so is the selection. */
export async function markPickedRead(): Promise<void> {
  const { picked } = railSelectionStore.get()
  clearPicked()
  await markThreads(picked.flatMap((row) => (row.thread ? [row.thread] : [])), { unread: false })
}

/** Archive (E): every picked Thread, whole, with one Undo; the selection goes. */
export async function archivePicked(): Promise<void> {
  const { picked } = railSelectionStore.get()
  if (!picked.length) return
  const rows = pickableRows(picked.map(row => row.key)).filter(row => !row.archived)
  if (rows.some(row => row.archiveBlocked)) {
    toast("Nothing archived", { description: ARCHIVE_BUSY })
    return
  }
  const seen = new Set<string>()
  const targets = rows.flatMap((row) => {
    const whole = (row.thread && wholeThreadTargets(row.thread)) || [row.target]
    return whole.filter((target) => {
      const key = target.kind === "live" ? `live:${target.id}` : JSON.stringify(target)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  })
  if (targets.length && await threadLifecycle.archive(targets, true) && railSelectionStore.get().picked === picked) clearPicked()
}

export function selectQuietThreads(keys: readonly string[]): string | undefined {
  const cutoff = Date.now() - 24 * 3600_000
  const picked = []
  for (const row of pickableRows(keys)) {
    const item = pickedNow(row)
    if (item.doneCandidate && item.doneCandidate.activity <= cutoff) picked.push(item)
  }
  railSelectionStore.set({ picked })
  if (!picked.length) toast("No quiet Threads to select", { description: "Show read, unpinned Threads with no status or open Fins and 24 quiet hours." })
  return picked[0]?.key
}

export function markPickedDone(): Promise<void> {
  const { picked } = railSelectionStore.get()
  const rows = eligibleDone(picked, pickable)
  clearPicked()
  return finishPicked(rows, picked.length)
}
