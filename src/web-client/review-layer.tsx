import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { activeAcp, useAcp } from "@/state/acp-state"
import { openTurnReviewWith } from "@/state/review-opener"
import { CodeLoading, CodeUnavailable } from "./code-unavailable"
import { EASE_OUT, EASE_SWIFT, reducedMotion } from "./motion"
import { closeReview, deskReviewCode, followReviewHistory, leftReview, openReview, touchReviewCode, useReviewOpen, type ReviewOpen } from "./review-open"
import type { WebForm } from "./route"
import { useDeskSideLeaving } from "./desk-side-leaving"

/**
 * Where Changes draws, mounted once by each form: over the Thread on a phone, sliding in from the right as a screen
 * does; over the Thread's pane on a tablet; beside the transcript on a laptop's desk, where it's the desktop's own
 * review (`desk-review.tsx`). The turn line's Review opens it on that turn (`reviewTurn`), the Thread's menu on every
 * turn. It's about the Session on screen: another Session's tab, another Thread or another screen takes it away.
 */
export function ReviewLayer({ form, place }: { form: WebForm; place: string | undefined }) {
  const open = useReviewOpen((state) => state.open)
  const reader = form === "desk" ? deskReviewCode : touchReviewCode
  const code = reader.use()
  const readReviewCode = reader.read
  const failed = reader.useFailed()
  const slow = reader.useSlow()
  const retry = useCallback(() => readReviewCode().then(() => undefined), [readReviewCode])
  useEffect(() => followReviewHistory(), [])
  useEffect(
    () =>
      openTurnReviewWith((_workspace, turn) => {
        void readReviewCode()
        openReview({ conversation: turn.conversation, scope: { kind: "turn", requestId: turn.requestId } })
      }),
    [readReviewCode]
  )
  // Somewhere else in the app (another Thread from the rail, the list): Changes was the last place's.
  const was = useRef(place)
  useEffect(() => {
    if (was.current !== place) leftReview()
    was.current = place
  }, [place])
  // Another Session of the Thread on screen: its composer isn't the one this review's comments are for.
  const onScreen = useAcp((state) => activeAcp(state)?.key)
  useEffect(() => {
    if (open && onScreen && onScreen !== open.conversation) leftReview()
  }, [open, onScreen])
  useEffect(() => {
    if (open && !code) void readReviewCode().catch(() => undefined)
  }, [open, code, readReviewCode])
  const [shown, setShown] = useState<ReviewOpen | null>(open)
  const layer = useRef<HTMLDivElement>(null)
  if (open && shown !== open) setShown(open)
  // On a laptop the right rail slides as a whole (`desk-side.tsx`): this keeps what it showed while that leaves.
  const sideLeaving = useDeskSideLeaving()
  if (form === "desk" && !open && shown && !sideLeaving) setShown(null)
  // In from the right on a phone, as a screen comes; a fade on a tablet's pane. Out on the leaving curve, faster. A laptop's slides with its rail.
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
  if (!shown) return null
  return (
    <div ref={layer} className={form === "desk" ? "rv-layer animate-switch" : "rv-layer"} data-form={form} data-closing={open ? undefined : ""}>
      {!code ? failed ? <CodeUnavailable what="Changes" retry={retry} onClose={closeReview} /> : <CodeLoading what="Changes" slow={slow} /> : "DeskReview" in code ? <code.DeskReview key={shown.conversation} open={shown} onClose={closeReview} /> : <code.ReviewScreen key={shown.conversation} open={shown} onClose={closeReview} />}
    </div>
  )
}
