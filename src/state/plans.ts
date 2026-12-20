import type { ProposedPlan } from "@mako/sessions/content"
import { getMako } from "@/lib/bridge"
import { proposedPlanFilename, proposedPlanMarkdown } from "@/lib/proposed-plan"

export function downloadPlan(plan: ProposedPlan): void {
  const url = URL.createObjectURL(
    new Blob([proposedPlanMarkdown(plan)], {
      type: "text/markdown;charset=utf-8",
    })
  )
  const link = document.createElement("a")
  link.href = url
  link.download = proposedPlanFilename(plan.text)
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function savePlan(
  cwd: string,
  path: string,
  plan: ProposedPlan
): Promise<string> {
  return getMako().createWorkspaceText(
    cwd,
    path.trim(),
    proposedPlanMarkdown(plan)
  )
}
