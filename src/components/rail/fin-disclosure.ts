import type { PointerEvent } from "react"

/** Under a project header, ordinary titles line up whether or not the Thread has Fins. */
export function finDisclosure(indent: boolean | undefined, madeApex: boolean, leads: boolean, allOpen = false) {
  if (allOpen && (madeApex || leads)) return "fixed"
  if (madeApex) return "mark"
  if (!leads) return undefined
  return indent ? "menu" : "mark"
}

/** The synthetic tap after a long press would dismiss the menu and open the Thread underneath.
 * React's touch listeners are passive, so cancel just this release on the row itself. */
export function keepFinMenuOpen(event: PointerEvent<HTMLElement>) {
  if (event.pointerType === "touch" && event.currentTarget.dataset.state === "open") {
    event.currentTarget.addEventListener("touchend", (end) => end.preventDefault(), { once: true, passive: false })
  }
}
