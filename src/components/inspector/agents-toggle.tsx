import { GitBranchIcon, HourglassIcon } from "lucide-react"
import { ApexMark } from "@/components/ui/apex-mark"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { useHarnessIdentity } from "@/lib/harness-label"
import { agentsChipReading } from "@/state/agents-offered"
import { useAcp } from "@/state/acp"
import { shallowEqual } from "@/state/store"
import { toggleAgentsPanel } from "@/state/window-open"

/**
 * The composer's doorway to the Agents panel, there while the roster holds
 * anything. It counts what still runs, and wears the hourglass while the
 * turn has ended and that work is what the session waits on. An Apex's Fins
 * are their number and, when any needs the person, the needs pip; the whole
 * line is its name and tooltip.
 */
export function AgentsToggle() {
  useHarnessIdentity()
  const reading = useAcp(agentsChipReading, shallowEqual)
  if (!reading.total) return null
  const label = reading.fins || (reading.running ? `${reading.running} running` : `${reading.total} finished`)
  const marks = reading.harnesses && !reading.fins ? reading.harnesses.split(" ") : []
  return (
    <button
      type="button"
      data-agents-toggle
      data-fin-counts={reading.finsLabel || undefined}
      onClick={toggleAgentsPanel}
      aria-label={reading.fins || undefined}
      title={reading.finsLabel ? `${reading.finsLabel}; open the Overview` : reading.waiting ? "Background work the session waits on; open the Agents panel" : "Open the Agents panel"}
      className="pressable flex h-7 shrink-0 items-center gap-1.5 px-2 text-ui text-faint hover:bg-fill-hover hover:text-foreground"
    >
      {marks.length ? (
        <span className="flex items-center -space-x-1">
          {marks.map((harness) => (
            <span key={harness} className="flex size-4 items-center justify-center rounded-full bg-surface ring-1 ring-surface">
              <HarnessIcon harness={harness} className="size-3" />
            </span>
          ))}
        </span>
      ) : reading.fins ? (
        <ApexMark className="size-3" />
      ) : reading.waiting ? (
        <HourglassIcon className="size-3" />
      ) : (
        <GitBranchIcon className="size-3" />
      )}
      {reading.fins ? <span className="tabular">{reading.finsTotal}</span> : label}
      {reading.needs ? <span aria-hidden className="fin-pip" data-pip="needs" /> : null}
    </button>
  )
}

