import { useCallback, useEffect } from "react"
import { openTurnReviewWith } from "@/state/review-opener"
import { CodeLoading, CodeUnavailable } from "./code-unavailable"
import { closeReview, deskReviewCode, followReviewHistory, leftReview, openReview, touchReviewCode, useReviewOpen } from "./review-open"
import type { WebForm } from "./route"
import { useSideLayer } from "./side-layer"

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
  useEffect(() => {
    if (open && !code) void readReviewCode().catch(() => undefined)
  }, [open, code, readReviewCode])
  const { layer, shown } = useSideLayer(open, form, place, leftReview)
  if (!shown) return null
  return (
    <div ref={layer} className={form === "desk" ? "rv-layer animate-switch" : "rv-layer"} data-form={form} data-closing={open ? undefined : ""}>
      {!code ? failed ? <CodeUnavailable what="Changes" retry={retry} onClose={closeReview} /> : <CodeLoading what="Changes" slow={slow} /> : "DeskReview" in code ? <code.DeskReview key={shown.conversation} open={shown} onClose={closeReview} /> : <code.ReviewScreen key={shown.conversation} open={shown} onClose={closeReview} />}
    </div>
  )
}
