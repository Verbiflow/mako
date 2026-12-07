import type { ComponentProps } from "react"
import { CodePiece } from "@/components/ui/code-piece"
import { chunk, readOnIdle } from "@/lib/code-chunk"
import type { MentionMenu } from "./mention-menu"

/**
 * The composer's `@`, `/`, `$` and `#` menu (`mention-menu.tsx`), code of its own that the first paint never draws:
 * read on idle once the desk has settled (`readOnIdle`), or the first time a sigil is typed before that. Here rather
 * than in `desk/pieces.ts`, which the web client and Node checks read without the composer.
 */
const mentionMenuCode = chunk(() => import("./mention-menu"))

readOnIdle(mentionMenuCode)

export function MentionMenuSlot(props: ComponentProps<typeof MentionMenu>) {
  return <CodePiece code={mentionMenuCode} what="Mentions">{({ MentionMenu }) => <MentionMenu {...props} />}</CodePiece>
}
