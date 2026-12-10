import { useEffect } from "react"
import type { AutomationRun, AutomationRunOf, AutomationView } from "@mako/host/contracts/automations"
import { runWordsCode } from "@/desk/pieces"
import { activeAcp, useAcp } from "@/state/acp"
import { acpStore } from "@/state/acp-state"
import { automations, automationsStore, automationView, useAutomations } from "@/state/automations"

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
  useEffect(() => archiveOnceRead(key), [key])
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

/**
 * A run's own Thread, read and left, is put away (as archiveIfRead does elsewhere): it said what it had to and the run
 * keeps its record in Automations. Only a run that ended done, in a new Thread of its own that nobody wrote in after
 * it; a standing Thread, an Apex's, or a run that failed or waits on the person stays where it is.
 */
function archiveOnceRead(key: string | undefined): (() => void) | undefined {
  if (!key) return undefined
  const readable = () => {
    const run = automationsStore.get().byConversation[key]
    if (!run?.thread || run.status !== "completed" || run.archived) return undefined
    if (run.report?.outcome === "needs-you" || (run.result && run.result.status !== "done")) return undefined
    const view = automationView(automationsStore.get(), run.project, run.automation)
    if (!view || view.definition.thread !== "new" || view.definition.to !== "new") return undefined
    const conversation = acpStore.get().conversations[key]
    const last = conversation?.kind === "live" ? conversation.requests?.at(-1)?.id : undefined
    // The person wrote in it after the run: it's theirs now.
    if (last && last !== run.thread.request) return undefined
    return run
  }
  // Read means it had ended when it was opened, or while it was open.
  let read = Boolean(readable())
  const unsubscribe = automationsStore.subscribe(() => {
    if (!read && readable()) read = true
  })
  return () => {
    unsubscribe()
    if (!read || !readable()) return
    void import("@/state/thread-lifecycle").then(({ threadLifecycle }) => threadLifecycle.archive([{ kind: "live", id: key }], true, false))
  }
}
