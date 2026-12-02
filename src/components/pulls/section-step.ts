import { toggleFolded, type BoardPlace } from "@/state/pulls-view"

/**
 * `]` and `[`: select the first row of the next or previous section from the selected row's, opening a folded one as
 * it's entered, and bring it into view. False at either end, or with no section to step to. Read off what's drawn, so it follows the grouping and the
 * search as shown.
 */
export function stepSection(root: HTMLElement | null, place: BoardPlace, selected: string | undefined, by: 1 | -1, select: (key: string) => void): boolean {
  const sections = [...root?.querySelectorAll<HTMLElement>("[data-board-section]") ?? []]
  const holds = (section: HTMLElement) => [...section.querySelectorAll<HTMLElement>("[data-list-row]")].some((row) => row.dataset.listRow === selected)
  const at = selected === undefined ? -1 : sections.findIndex(holds)
  const next = sections[at === -1 ? (by > 0 ? 0 : sections.length - 1) : at + by]
  const section = next?.dataset.boardSection
  if (!next || section === undefined) return false
  // A folded section draws its rows once it opens: land on its first row when it's there.
  if (next.dataset.folded) toggleFolded(place, section, true)
  const land = (frames: number) => {
    const row = next.querySelector<HTMLElement>("[data-list-row]")
    const key = row?.dataset.listRow
    if (!row || key === undefined) {
      if (frames > 0) requestAnimationFrame(() => land(frames - 1))
      return
    }
    select(key)
    requestAnimationFrame(() => {
      row.focus({ preventScroll: true })
      // The section's header comes into view with its first row.
      next.scrollIntoView({ block: "nearest" })
      row.scrollIntoView({ block: "nearest" })
    })
  }
  land(10)
  return true
}
