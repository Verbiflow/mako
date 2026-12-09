import { useState } from "react"
import { toast } from "sonner"
import { causeText } from "@/lib/mend"
import { threadAppDriver, type RecipeApprovalView } from "@/state/thread-app"

/** What the card and Settings › Projects & Git call a recipe waiting for approval. */
export function approvalTitle(approval: RecipeApprovalView): string {
  if (approval.draft) return "A recipe an agent saved wants to run commands"
  return approval.changed ? "This project's recipe changed since you approved it" : "This project's recipe wants to run commands"
}

/** Approve, the one answer: the person's approval of the text shown, by its project and fingerprint. */
export function useApproveRecipe(cwd: string, approval: RecipeApprovalView, approved?: () => void) {
  const [busy, setBusy] = useState(false)
  const approve = () => {
    const driver = threadAppDriver()
    if (!driver?.approveRecipe || busy) return
    setBusy(true)
    driver.approveRecipe(cwd, approval).then(approved, (error) => {
      toast.error(causeText(error))
      setBusy(false)
    })
  }
  return { busy, approve }
}
