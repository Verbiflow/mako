import { CodePiece } from "@/components/ui/code-piece"
import { searchCode } from "@/desk/pieces"
import { useSearch } from "@/state/search"

/**
 * Search over the conversation while it's open (`SearchPane`); its code loads as it first opens, or on idle after the
 * first paint (`desk/pieces.ts`), and until then its surface stands in its place, already Search (`data-search-view`)
 * to whatever asks if it's open. Once its code is here the pane stays mounted, drawing nothing while closed, so the
 * selection is where it was when Search opens again.
 */
export function SearchView() {
  const open = useSearch((state) => state.open)
  const loaded = searchCode.use()
  if (!open && !loaded) return null
  return (
    <CodePiece code={searchCode} what="Search" fallback={<div data-search-view="loading" aria-busy className="absolute inset-0 z-30 bg-surface" />}>
      {({ SearchPane }) => <SearchPane />}
    </CodePiece>
  )
}
