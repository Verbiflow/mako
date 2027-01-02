import { useLayoutEffect, useRef } from "react"
import type { Virtualizer } from "@tanstack/react-virtual"
import type { Origin } from "@/state/screen-origin"
import type { ShiverRow } from "@/lib/shiver-rows"

type Place = { parent: string; child: string; top: number; keyboard: boolean; by?: Origin }

// The phone's pane already names the history visit. The desk arms this only on
// the breadcrumb's Back, with the same open intent that selects the parent.
let pending: Place | undefined

export function discussionBack(parent: string, child: string, top: number, keyboard: boolean) {
  return (by?: Origin) => {
    pending = { parent, child, top, keyboard, by }
  }
}

export function takeDiscussion(parent: string, rows: readonly ShiverRow[]) {
  const place = pending
  if (!place || place.parent !== parent) return
  pending = undefined
  if (place.by && !place.by.mine()) return
  const index = rows.findIndex(row => row.kind === "child" && row.agent.child?.thread === place.child &&
    row.agent.child.delivery?.discussion && !row.questions?.length)
  if (index >= 0) return { ...place, index }
}

/** Aim by row identity first. Once the virtualizer mounts the button, correct
 * the estimate once, then leave scrolling entirely to the reader. */
export function useDiscussionReturn(parent: string, rows: readonly ShiverRow[], list: Virtualizer<HTMLDivElement, Element>) {
  const aiming = useRef<(Place & { index: number; cancel: () => void }) | undefined>(undefined)
  useLayoutEffect(() => {
    const box = list.scrollElement
    if (!box || !rows.length) return
    const place = takeDiscussion(parent, rows)
    if (!place) return
    const start = list.measurementsCache[place.index]?.start
    if (start === undefined) return
    const controller = new AbortController()
    const cancel = () => {
      controller.abort()
      aiming.current = undefined
    }
    aiming.current = { ...place, cancel }
    box.scrollTop = start - place.top
    const events = ["pointerdown", "keydown", "wheel", "touchstart"]
    for (const name of events) document.addEventListener(name, cancel, { capture: true, signal: controller.signal })
    return cancel
  }, [parent, rows, list])
  useLayoutEffect(() => {
    const place = aiming.current
    const box = list.scrollElement
    if (!place || !box) return
    const button = box.querySelector<HTMLButtonElement>(`[data-index="${place.index}"] button[data-discussion]`)
    if (!button) return
    place.cancel()
    if (button.dataset.shiverRow !== place.child || (place.by && !place.by.mine())) return
    box.scrollTop += button.getBoundingClientRect().top - box.getBoundingClientRect().top - place.top
    if (place.keyboard) button.focus({ preventScroll: true })
  })
}
