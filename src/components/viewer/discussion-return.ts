import { useLayoutEffect, useState } from "react"
import type { VirtualItem } from "@tanstack/react-virtual"
import type { Origin } from "@/state/screen-origin"
import type { ShiverRow } from "@/lib/shiver-rows"

type Layout = { initialOffset: number; initialMeasurementsCache: VirtualItem[]; initialRect: { width: number; height: number } }
type Place = { parent: string; child: string; top: number; keyboard: boolean; by?: Origin; layout?: Layout }

// The phone's pane already names the history visit. The desk arms this only on
// the breadcrumb's Back, with the same open intent that selects the parent.
let pending: Place | undefined

export function discussionBack(parent: string, child: string, top: number, keyboard: boolean, layout?: Layout) {
  return (by?: Origin) => {
    pending = { parent, child, top, keyboard, by, layout }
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

/** Seed the virtual list before it measures. Consume only when the returning
 * card actually paints, since a desk pane may remount during navigation. */
export function useDiscussionReturn(parent: string, rows: readonly ShiverRow[], scroller: React.RefObject<HTMLDivElement | null>) {
  const [saved] = useState(() => pending?.parent === parent ? pending : undefined)
  useLayoutEffect(() => {
    const box = scroller.current
    if (!saved || saved.parent !== parent || saved !== pending || !box || !rows.length) return
    const controller = new AbortController()
    const cancel = () => {
      if (pending === saved) pending = undefined
      controller.abort()
    }
    for (const name of ["pointerdown", "keydown", "wheel", "touchstart"]) {
      document.addEventListener(name, cancel, { capture: true, signal: controller.signal })
    }
    const frame = requestAnimationFrame(() => {
      controller.abort()
      if (pending !== saved || (saved.by && !saved.by.mine())) return
      const place = takeDiscussion(parent, rows)
      if (!place) {
        box.scrollTop = 0
        return
      }
      const button = box.querySelector<HTMLButtonElement>(`[data-index="${place.index}"] button[data-discussion]`)
      if (!button || button.dataset.shiverRow !== place.child) return
      box.scrollTop += button.getBoundingClientRect().top - box.getBoundingClientRect().top - place.top
      if (place.keyboard) button.focus({ preventScroll: true })
    })
    return () => {
      controller.abort()
      cancelAnimationFrame(frame)
    }
  }, [parent, rows, saved, scroller])
  return saved?.parent === parent && (!saved.by || saved.by.mine()) ? saved.layout : undefined
}
