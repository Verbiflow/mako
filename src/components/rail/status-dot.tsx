import { observeVisibleAnimation } from "@/lib/visible-animation"
import { liveMarkWord, type LiveMarkState } from "@/lib/live-mark-state"
import { cn } from "@/lib/utils"

/** States that turn a ring: work under way, its own or one it waits on. */
const TURNING: ReadonlySet<LiveMarkState> = new Set(["working", "background", "starting", "quiet", "lead"])

/**
 * A row's status in one quiet mark at its end, before its time: a turning ring while it works (fainter while it waits on
 * background work, asks its Apex or starts), a dot in the attention hue while it needs the person, in the negative hue
 * once it failed, in the foreground with an answer to read, a hollow ring queued or open in another app, and nothing at
 * all at rest. Who runs it is in the row's tip, never a badge on the row. It carries `data-live-mark` as the fin did, so
 * what reads a row's state reads it the same.
 */
export function StatusDot({ state, label, className }: { state: LiveMarkState; label?: string; className?: string }) {
  const turning = TURNING.has(state)
  return (
    <span role="img" aria-label={label ?? liveMarkWord(state)} data-live-mark={state} data-status-dot className={cn("status-dot", className)}>
      {state === "idle" ? null : turning ? <span ref={observeVisibleAnimation} aria-hidden className="rail-spin spinner" /> : <span aria-hidden className="status-dot-fill" />}
    </span>
  )
}
