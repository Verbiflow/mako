import { HourglassIcon } from "lucide-react"
import { healthWords, type ApexHealth } from "@mako/host/contracts/apexes"

/**
 * An Apex's load at rest, before its time, only what isn't 0 (design §33.4): ↘ messages from other Apexes waiting for
 * its next turn, ↗ answers it owes, and its Fins waiting for room. Faint and tabular, never colour alone; the row's
 * tip says each in words.
 */
export function HealthMarks({ health }: { health: ApexHealth }) {
  return (
    <span data-apex-health className="flex shrink-0 items-center gap-1.5 text-label tabular text-faint" aria-label={healthWords(health).join(", ")}>
      {health.waiting ? <span data-apex-waiting={health.waiting}>↘{health.waiting}</span> : null}
      {health.owes ? <span data-apex-owes={health.owes}>↗{health.owes}</span> : null}
      {health.queued ? <span data-apex-queued={health.queued} className="flex items-center gap-0.5"><HourglassIcon aria-hidden className="size-3" />{health.queued}</span> : null}
    </span>
  )
}
