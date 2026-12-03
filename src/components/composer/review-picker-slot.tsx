import { CodePiece } from "@/components/ui/code-piece"
import { reviewPickerCode } from "@/desk/pieces"
import { useReviewPicker } from "@/state/reviews"

/** `/review`'s choices (`review-picker.tsx`), code of its own read when the picker opens, or on idle before that. */
export function ReviewPickerSlot({ cwd }: { cwd?: string }) {
  const open = useReviewPicker((state) => state.open)
  if (!open) return null
  return <CodePiece code={reviewPickerCode} what="Review">{({ ReviewPicker }) => <ReviewPicker cwd={cwd} />}</CodePiece>
}
