import { CodePiece } from "@/components/ui/code-piece"
import { inboxCode } from "@/desk/pieces"
import { useInboxView } from "@/state/inbox-view"

/** The Inbox over the conversation (`InboxPane`), while it's open; its code loads as it first opens (`desk/pieces.ts`). */
export function InboxView() {
  const open = useInboxView((state) => state.open)
  if (!open) return null
  return (
    <CodePiece code={inboxCode} what="The Inbox" fallback={<section aria-label="Inbox" aria-busy className="absolute inset-0 z-30 bg-surface" />}>
      {({ InboxPane }) => <InboxPane />}
    </CodePiece>
  )
}
