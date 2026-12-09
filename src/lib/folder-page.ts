/**
 * Rows a folder shows before "More". The same count for every folder:
 * selecting a project must not grow it and shrink the one you came from.
 */
export const FOLDER_LEAD_ROWS = 4
/** Each press of "More" reveals this many further rows. */
export const PAGE_ROWS = 5

/**
 * What a folder of the rail draws after `pages` presses of "More": its live agents first, then its Threads, the lead
 * rows and a page per press, and how many wait behind "Show N more". An Apex's Fins hang under its row and count for
 * none of these: a folder pages its Threads alike whether or not they lead Fins.
 */
export function folderPage<Ref, Live>(refs: readonly Ref[], live: readonly Live[], pages: number) {
  const limit = FOLDER_LEAD_ROWS + pages * PAGE_ROWS
  const shownLive = live.slice(0, limit)
  const visible = refs.slice(0, Math.max(0, limit - shownLive.length))
  return { shownLive, visible, more: refs.length + live.length - visible.length - shownLive.length }
}
