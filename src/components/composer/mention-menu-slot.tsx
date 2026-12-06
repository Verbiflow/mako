import type { ComponentProps } from "react"
import { CodePiece } from "@/components/ui/code-piece"
import { mentionMenuCode } from "@/desk/pieces"
import type { MentionMenu } from "./mention-menu"

/**
 * The composer's `@`, `/`, `$` and `#` menu (`mention-menu.tsx`): code of its own, which the first paint never draws,
 * read on idle once the window has settled (`readDeskPieces`), or the first time a sigil is typed before that.
 */
export function MentionMenuSlot(props: ComponentProps<typeof MentionMenu>) {
  return <CodePiece code={mentionMenuCode} what="Mentions">{({ MentionMenu }) => <MentionMenu {...props} />}</CodePiece>
}
