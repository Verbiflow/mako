import "@/components/ui/list-page.css"
import { CodePiece } from "@/components/ui/code-piece"
import { inboxCode } from "@/desk/pieces"
import { useInboxView } from "@/state/inbox-view"

/**
 * The Inbox over the conversation (`InboxPane`), while it's open; its code loads as it first opens (`desk/pieces.ts`),
 * and until then its surface stands in its place, already the Inbox (`data-inbox`) to whatever asks if it's open.
 */
export function InboxView() {
  const open = useInboxView((state) => state.open)
  if (!open) return null
  return (
    <CodePiece code={inboxCode} what="The Inbox" fallback={<section data-inbox="loading" aria-label="Inbox" aria-busy className="absolute inset-0 z-30 bg-surface" />}>
      {({ InboxPane }) => <InboxPane />}
    </CodePiece>
  )
}
