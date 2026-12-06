import { AlarmClockIcon } from "lucide-react"
import { Action } from "@/components/ui/kit"
import { Spinner } from "@/components/ui/spinner"
import { wakingWords, type WakeState } from "@/lib/wake-state"

/**
 * Wake on a line: the button, "Waking Studio…" with a spinner while it's sent, or why it didn't answer and its fix with
 * Wake again. `unable` says what would let it only where `explain` (Settings › Devices); elsewhere the line's own fix
 * stands. Nothing for `none`.
 */
export function WakeAction({ state, explain = false, className }: { state: WakeState; explain?: boolean; className?: string }) {
  if (state.kind === "none" || (state.kind === "unable" && !explain)) return null
  if (state.kind === "unable") return <span className={className ?? "block text-label text-faint"} data-wake="unable">{state.words}</span>
  if (state.kind === "waking") {
    return (
      <span className={className ?? "flex items-center gap-1.5 text-label text-muted-foreground"} data-wake="waking" role="status">
        <Spinner className="size-3.5 shrink-0" />
        {wakingWords(state)}
      </span>
    )
  }
  if (state.kind === "failed") {
    return (
      <span className={className ?? "flex flex-wrap items-center gap-x-2 gap-y-1 text-label"} data-wake="failed">
        <span className="min-w-0 flex-1 text-pretty">
          <span className="text-foreground">{state.why}</span> <span className="text-muted-foreground">{state.fix}</span>
        </span>
        <Action size="xs" tone="ghost" onClick={state.wake} data-wake-press>
          Wake again
        </Action>
      </span>
    )
  }
  return (
    <span className={className ?? "flex items-center"} data-wake="ready">
      <Action size="xs" tone="ghost" onClick={state.wake} title={`Sent from ${state.by}, on its network`} data-wake-press>
        <AlarmClockIcon aria-hidden />
        Wake {state.name}
      </Action>
    </span>
  )
}
