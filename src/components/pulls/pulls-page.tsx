import "@/components/ui/list-page.css"
import { CodePiece } from "@/components/ui/code-piece"
import { pullsPageCode } from "@/components/pulls/pulls-code"
import { useInboxView } from "@/state/inbox-view"

/**
 * The Pull requests page over the conversation while it's open (`PullsPage`); its code loads as it first opens, or on
 * idle after the first paint (`desk/pieces.ts`), and until then its surface stands in its place, already the page
 * (`data-pulls-page`) to whatever asks if it's open.
 * `folders`: the projects to list, where the window's rail knows them otherwise (a browser's, from the account's list).
 */
export function PullsPageView({ folders }: { folders?: readonly string[] }) {
  const open = useInboxView((state) => state.pulls)
  if (!open) return null
  return (
    <CodePiece code={pullsPageCode} what="Pull requests" fallback={<section data-pulls-page="loading" aria-label="Pull requests" aria-busy className="absolute inset-0 z-30 bg-surface" />}>
      {({ PullsPage }) => <PullsPage given={folders} />}
    </CodePiece>
  )
}
