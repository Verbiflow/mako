import type { LiveSnapshot } from "../contracts/live-conversations.js"

// The journal already computes the first changed block on every commit. Keep
// the low water mark for the resident views, including the part of a former
// head that can move below the next page. Never hold arrays or history here.
type Journal = Pick<LiveSnapshot, "blocks" | "revision"> &
  Partial<Pick<LiveSnapshot, "base" | "baseSource" | "baseCoveredBlocks" | "baseLiveStart" | "baseSupplied">>
interface Prefix { start: number; born: number; revision: number; unchanged: number; evicted?: boolean; uncertain?: boolean; baseChanged?: boolean }
const prefixes = new WeakMap<Journal["blocks"], Prefix[]>()
export const VIEWS_PER_CONVERSATION = 4

export function markPrefix(view: Journal, start: number): Prefix {
  const marks = prefixes.get(view.blocks) ?? []
  const held = marks.find(mark => mark.start === start && mark.born === view.revision)
  if (held) return held
  const next = { start, born: view.revision, revision: view.revision, unchanged: view.blocks.length }
  if (marks.length >= VIEWS_PER_CONVERSATION) marks.shift()!.evicted = true
  marks.push(next)
  prefixes.set(view.blocks, marks)
  return next
}

// A reader can run between two slices, before the sweep tells all of
// the reader's views to let go of their warm entries.
export function uncertainPaging(view: Journal): void {
  for (const mark of prefixes.get(view.blocks) ?? []) mark.uncertain = true
}

export function prefixGap(view: Journal, mark: Prefix, start: number) {
  if (mark.uncertain) return "paged"
  if (mark.evicted) return "mark-lost"
  if (mark.revision !== view.revision) return "untracked"
  if (!prefixes.get(view.blocks)?.includes(mark)) return "mark-lost"
  if (start < mark.start) return "boundary"
  if (start > mark.unchanged) return "changed"
}

export function advancePrefix(previous: Journal, next: Journal, from?: number): void {
  const marks = prefixes.get(previous.blocks)
  if (!marks || next.revision !== previous.revision + 1 || from === undefined) return
  for (const mark of marks) {
    if (mark.revision !== previous.revision) continue
    // A base replaced and then restored between heads no longer has
    // uninterrupted evidence, even if the final coordinates agree.
    if (previous.base !== next.base || previous.baseSource !== next.baseSource ||
        previous.baseCoveredBlocks !== next.baseCoveredBlocks || previous.baseLiveStart !== next.baseLiveStart ||
        previous.baseSupplied !== next.baseSupplied) mark.baseChanged = true
    mark.revision = next.revision
    mark.unchanged = Math.min(mark.unchanged, from)
  }
  if (previous.blocks !== next.blocks) {
    prefixes.delete(previous.blocks)
    prefixes.set(next.blocks, marks)
  }
}
