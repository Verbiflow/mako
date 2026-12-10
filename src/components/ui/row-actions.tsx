import type { ComponentProps } from "react"
import { cn } from "@/lib/utils"

/*
 * A row whose actions show under the pointer or the keyboard's focus: the Shiver card's and the Overview's Fins, the
 * Agents panel, the Git log, and the list pages (`ListRow`). The row (`HOVER_ROW`) carries the one fill, from edge to
 * edge; its actions (`RowActions`) stand inside it at its right end, vertically centred, over its trailing slot (the
 * element marked `data-row-end`, usually its time, which hides while they show). They cover the end of the line on the
 * row's own paint rather than joining it, so nothing re-truncates or moves as the pointer passes. The styles are
 * `.hover-row` and `.row-actions` in `index.css`; the left rail's rows do the same through `.rail-row-actions`.
 *
 * The rows these sat beside, rather than inside, lit only up to their time and floated "Message · Stop" on the bare
 * pane past it, or drew the actions on a box of the pane's colour over the fill.
 *
 * A row on the shell or in a popover rather than on a pane's surface says so (`ROW_ON_SHELL`, `ROW_ON_POPOVER`), so the
 * actions' backdrop matches it. A selected row is `data-selected`; one that shouldn't light under the pointer is
 * `data-flat`.
 */
export const HOVER_ROW = "hover-row"
/** For a row on the shell (the right rail's panels): the actions' backdrop is the shell under the row's fill. */
export const ROW_ON_SHELL = "[--row-under:var(--shell)]"
/** For a row in a popover (the branch's history). */
export const ROW_ON_POPOVER = "[--row-under:var(--popover)]"

/** The row's actions; `always` keeps them in the line and shown, for a row that is itself a question for the person. */
export function RowActions({ always = false, className, children, ...props }: ComponentProps<"span"> & { always?: boolean }) {
  return (
    <span data-row-actions data-always={always || undefined} className={cn("row-actions", className)} {...props}>
      {children}
    </span>
  )
}
