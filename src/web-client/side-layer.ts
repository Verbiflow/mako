import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react"
import { activeAcp, useAcp } from "@/state/acp-state"
import { EASE_OUT, EASE_SWIFT, reducedMotion } from "./motion"
import type { WebForm } from "./route"
import { useDeskSideLeaving } from "./desk-side-leaving"

/** What a side layer draws, held through its way out, and the element that moves. */
export interface SideLayer<Open> {
  layer: RefObject<HTMLDivElement | null>
  shown: Open | null
}

/**
 * What Changes and Files share as layers about one Session: either goes when the app goes somewhere else (another
 * Thread from the rail, the list) or another Session of the Thread comes on screen, since its comments and files were
 * the last one's. On a phone it slides in from the right, as a screen comes; on a tablet's pane it fades; out on the
 * leaving curve, faster. A laptop's slides with its rail (`desk-side.tsx`), and keeps what it showed while that leaves.
 */
export function useSideLayer<Open extends { conversation: string }>(open: Open | null, form: WebForm, place: string | undefined, leave: () => void): SideLayer<Open> {
  useLeavesWithPlace(place, leave)
  const onScreen = useAcp((state) => activeAcp(state)?.key)
  useEffect(() => {
    if (open && onScreen && onScreen !== open.conversation) leave()
  }, [open, onScreen, leave])
  const [shown, setShown] = useState<Open | null>(open)
  if (open && shown !== open) setShown(open)
  const sideLeaving = useDeskSideLeaving()
  if (form === "desk" && !open && shown && !sideLeaving) setShown(null)
  const layer = useRef<HTMLDivElement>(null)
  const wasOpen = useRef(false)
  useLayoutEffect(() => {
    const element = layer.current
    const isOpen = open !== null
    if (isOpen === wasOpen.current || !element) return
    wasOpen.current = isOpen
    if (form === "desk") return
    const slide = form === "phone" && !reducedMotion()
    const away: Keyframe = slide ? { transform: "translate3d(100%, 0, 0)" } : { opacity: 0, transform: "none" }
    const here: Keyframe = slide ? { transform: "none" } : { opacity: 1, transform: "none" }
    if (isOpen) {
      element.animate([away, here], { duration: slide ? 240 : 160, easing: EASE_OUT })
      return
    }
    const gone = () => setShown(null)
    void element.animate([here, away], { duration: slide ? 180 : 120, easing: EASE_SWIFT, fill: "forwards" }).finished.then(gone, gone)
  }, [open, form])
  return { layer, shown }
}

/** A layer of the right rail goes when the app goes somewhere else: what it showed was the last place's. */
export function useLeavesWithPlace(place: string | undefined, leave: () => void): void {
  const was = useRef(place)
  useEffect(() => {
    if (was.current !== place) leave()
    was.current = place
  }, [place, leave])
}
