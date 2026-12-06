import { CodePiece } from "@/components/ui/code-piece"
import { chunk } from "@/lib/code-chunk"
import type { ImageMarkupProps } from "./image-markup"

/** Drawing on a picture before it's sent (`image-markup.tsx`): code of its own, read the first time it opens. */
const markupCode = chunk(() => import("./image-markup"))

export function ImageMarkupSlot(props: ImageMarkupProps) {
  return <CodePiece code={markupCode} what="Drawing">{({ ImageMarkup }) => <ImageMarkup {...props} />}</CodePiece>
}
