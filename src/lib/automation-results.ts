import type { AutomationRun } from "@mako/host/contracts/automations"

/** A report can be shorter than the final reply. Keep both when they differ, even for quiet runs. */
export function resultText({ report, result }: AutomationRun): string | undefined {
  const summary = result?.summary.trim()
  if (!report) return summary || undefined
  const heading = [report.title, report.summary, ...(report.items?.map(item => `• ${item}`) ?? [])].join("\n")
  return summary && summary !== report.summary && summary !== heading ? [heading, summary].join("\n\n") : heading
}

export function hasResult(run: AutomationRun): boolean {
  return Boolean(run.report || run.result?.summary.trim())
}

/** Runs arrive newest first. A queued run or a skip between two results shouldn't hide the earlier one. */
export function previousResults(runs: readonly AutomationRun[]): Map<AutomationRun, AutomationRun> {
  const previous = new Map<AutomationRun, AutomationRun>()
  let newer: AutomationRun | undefined
  for (const run of runs) {
    if (!hasResult(run)) continue
    if (newer) previous.set(newer, run)
    newer = run
  }
  return previous
}

export function resultFilename(run: AutomationRun): string {
  return [run.automation, run.at, run.occurrence.slice(0, 60)].join("-").replace(/[^a-zA-Z0-9_-]/g, "_") + ".txt"
}
