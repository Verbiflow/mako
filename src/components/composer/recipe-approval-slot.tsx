import { useEffect } from "react"
import { CodePiece } from "@/components/ui/code-piece"
import { recipeApprovalCode } from "@/desk/pieces"
import { activeAcp, useAcp } from "@/state/acp"
import { appViewOf, threadAppDriver, useThreadApp } from "@/state/thread-app"

/**
 * Over the composer of a Thread whose project commits a recipe (`.mako/recipe.json`) the person hasn't approved as it's
 * written now: its card (`recipe-approval-card.tsx`). Until they approve, nothing of it runs, not even a spare's
 * install; a recipe saved in Mako never asks.
 */
export function RecipeApprovalCard({ folder }: { folder: string | undefined }) {
  // The live conversation's folder (a worktree, say) before the window's: the project is the same either way.
  const cwd = useAcp((state) => activeAcp(state)?.cwd) || folder
  const approval = useThreadApp((state) => {
    const view = cwd ? appViewOf(state, cwd) : undefined
    return view?.kind === "none" ? view.approval : undefined
  })
  // The strip follows the app while it shows; the card follows it too, so it's there whatever the strip does.
  useEffect(() => (cwd ? threadAppDriver()?.watch?.(cwd) : undefined), [cwd])
  if (!cwd || !approval) return null
  return (
    <div data-composer-row className="mx-3">
      <CodePiece code={recipeApprovalCode} what="Recipe approval">
        {({ RecipeApproval }) => <RecipeApproval key={approval.fingerprint} cwd={cwd} approval={approval} />}
      </CodePiece>
    </div>
  )
}
