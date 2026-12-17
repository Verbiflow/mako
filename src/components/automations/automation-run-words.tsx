import { WorkflowIcon } from "lucide-react"
import { causeWords, localTime, nextRunOf, nextRunTitle, whenAheadIn } from "@/lib/automation-words"
import type { RunLineProps } from "./automation-run-line"
import { automations } from "@/state/automations"
import { showAutomation } from "@/state/automations-view"
import { localWords } from "@mako/protocol/computer-words"

/** The run line's words (`AutomationRunLine`), read once a Thread turns out to be an automation's run. */
export function AutomationRunWords({ run, heard, asked, view }: RunLineProps) {
  const name = view?.definition.name ?? asked?.name ?? run.id
  const next = view ? nextRunOf(view) : undefined
  const local = next ? localTime(next.at, next.zone) : undefined
  return (
    <nav aria-label="Automation" data-automation-run-line={run.id} className="flex h-8 shrink-0 items-center gap-2 px-3 text-label whitespace-nowrap text-faint">
      <button
        type="button"
        data-automation-run-link
        onClick={() => showAutomation(run.project, run.id)}
        title={`Open ${name} in Automations`}
        className="pressable flex h-6 min-w-0 items-center gap-1.5 px-1.5 text-muted-foreground hover:bg-fill-hover hover:text-foreground"
      >
        <WorkflowIcon aria-hidden className="size-3 shrink-0" />
        <span className="truncate">
          Run of <span className="font-medium text-foreground">{name}</span>
        </span>
      </button>
      {heard ? <span className="min-w-0 truncate">{causeWords(heard.cause)}</span> : null}
      {next ? (
        <>
          {heard ? <span aria-hidden>·</span> : null}
          <span className="shrink-0 tabular" title={nextRunTitle(next)}>
            next {whenAheadIn(next.at, next.zone)}
            {local ? ` (${local})` : ""}
          </span>
        </>
      ) : view && !view.local.enabled ? (
        <>
          {heard ? <span aria-hidden>·</span> : null}
          <span className="shrink-0">{localWords("off on this Mac")}</span>
        </>
      ) : null}
      {view?.shipped && view.local.enabled ? (
        // One Mako turned on by itself is turned off from its own Thread with one press.
        <button
          type="button"
          data-automation-run-turn-off
          onClick={() => void automations.setEnabled(run.project, run.id, false)}
          className="pressable ml-auto flex h-6 shrink-0 items-center px-1.5 text-muted-foreground hover:bg-fill-hover hover:text-foreground"
        >
          Turn off
        </button>
      ) : null}
    </nav>
  )
}
