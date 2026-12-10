import type { AutomationDay, AutomationWeek } from "@mako/host/contracts/automations"
import { weekWords } from "@/lib/automation-words"
import { cn } from "@/lib/utils"

interface DayMark {
  kind: "failed" | "missed" | "done" | "quiet" | "none"
  tone: string
  words: string
}

/** A day's one mark: what most needs a look wins, so a failed run isn't hidden behind a quiet one. */
function dayMark(day: AutomationDay): DayMark {
  if (day.failed) return { kind: "failed", tone: "bg-negative", words: `${day.failed} failed` }
  if (day.missed) return { kind: "missed", tone: "bg-caution", words: "missed" }
  if (day.done) return { kind: "done", tone: "bg-positive", words: `${day.done} done` }
  if (day.quiet) return { kind: "quiet", tone: "bg-foreground/35", words: `${day.quiet} quiet` }
  return { kind: "none", tone: "bg-foreground/10", words: "no run" }
}

const DAY = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" })

/** The last seven days, oldest first: a mark a day for done, quiet, failed or missed. */
export function WeekStrip({ week, className }: { week: AutomationWeek | undefined; className?: string }) {
  if (!week?.days.length) return null
  return (
    <span data-automation-week={week.days.map((day) => dayMark(day).kind).join(",")} className={cn("flex shrink-0 items-center gap-0.5", className)}>
      {week.days.map((day) => {
        const mark = dayMark(day)
        return <span key={day.day} aria-hidden title={`${DAY.format(day.day)}: ${mark.words}`} className={cn("h-2.5 w-1.5", mark.tone)} />
      })}
    </span>
  )
}

/** The strip with what it costs: "~40k tokens a run · 3 runs this week". */
export function WeekLine({ week }: { week: AutomationWeek | undefined }) {
  const words = weekWords(week)
  if (!words) return null
  return (
    <span data-automation-week-line className="flex min-w-0 items-center gap-2 text-label text-faint">
      <WeekStrip week={week} />
      <span className="truncate tabular">{words}</span>
    </span>
  )
}
