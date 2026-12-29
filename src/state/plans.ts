import { downloadFile } from "@/state/download-file"
import type { ProposedPlan } from "@mako/sessions/content"
import { getMako } from "@/lib/bridge"
import { proposedPlanFilename, proposedPlanMarkdown } from "@/lib/proposed-plan"

export function downloadPlan(plan: ProposedPlan): void {
  downloadFile(new Blob([proposedPlanMarkdown(plan)], { type: "text/markdown;charset=utf-8" }), proposedPlanFilename(plan.text))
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
