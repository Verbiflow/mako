import { Action } from "@/components/ui/kit"
import { foldedTestWords } from "@/lib/test-files"
import { cn } from "@/lib/utils"
import { setPref } from "@/state/prefs"

/**
 * Where Changes' folded test files would be: how many, and Show, which lists them again (the view menu folds them
 * back). The Files list and the Review stream both end in it.
 */
export function FoldedTests({ folded, className }: { folded: number; className?: string }) {
  return (
    <div data-folded-tests={folded} className={cn("flex h-8 shrink-0 items-center gap-1 pr-1.5 pl-2.5 text-label text-faint", className)}>
      <span className="min-w-0 truncate">{foldedTestWords(folded)}</span>
      <Action size="xs" tone="ghost" data-show-tests="" onClick={() => setPref("foldTestFiles", false)}>
        Show
      </Action>
    </div>
  )
}
