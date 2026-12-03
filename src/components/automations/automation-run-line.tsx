import { useEffect } from "react"
import type { AutomationRun, AutomationRunOf, AutomationView } from "@mako/host/contracts/automations"
import { runWordsCode } from "@/desk/pieces"
import { activeAcp, useAcp } from "@/state/acp"
import { automations, automationView, useAutomations } from "@/state/automations"

export interface RunLineProps {
  run: { project: string; id: string }
  heard?: AutomationRun
  asked?: AutomationRunOf | null
  view?: AutomationView
}

/**
 * Over a Thread an automation started: "Run of Nightly triage · <what started it> · next tomorrow 7:00", the
 * automation a press away. The runs this window heard of answer at once (`byConversation`); any other Thread is asked
 * of the host once (`mako:automations-run-of`), however old its run. Until its words' code is here the line stands
 * empty at its height, so what's under it doesn't move when they land.
 */
export function AutomationRunLine() {
  const key = useAcp((state) => activeAcp(state)?.key)
  const heard = useAutomations((state) => (key ? state.byConversation[key] : undefined))
  const asked = useAutomations((state) => (key ? state.runOf[key] : undefined))
  useEffect(() => {
    if (key && !heard) void automations.runOf(key)
  }, [key, heard])
  const run = heard ? { project: heard.project, id: heard.automation } : asked ? { project: asked.project, id: asked.id } : undefined
  const view = useAutomations((state) => (run ? automationView(state, run.project, run.id) : undefined))
  const code = runWordsCode.use()
  if (!run) return null
  if (!code) {
    void runWordsCode.read().catch(() => undefined)
    return <nav aria-label="Automation" aria-busy className="h-8 shrink-0" />
  }
  return <code.AutomationRunWords run={run} heard={heard} asked={asked} view={view} />
}
