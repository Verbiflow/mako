import { RotateCcwIcon } from "lucide-react"
import type { UsageWindow } from "@/lib/types"
import { usageWindowName, usageWindowShortName } from "@/lib/usage-window"
import { meterReading, resetWhen, resetWords, type MeterReading } from "@/lib/usage-meter"
import { leftWords, meterText, paceWords, TONE_TEXT } from "@/lib/usage-meter-words"
import { MeterBar } from "./meter-bar"
import { cn } from "@/lib/utils"

/*
 * One meter for a plan window, drawn the same wherever a limit is read with its words: Settings › Usage and › Agents,
 * the identity menu and the composer meter's popover. Its bar is `MeterBar`, which the model picker draws alone.
 */

type Layout =
  /** One line in fixed columns, so bars line up down a list: the identity menu (`density="menu"`) and Settings' rows. */
  | "row"
  /** The name and what's left over the bar, the pace and the reset under it: the composer meter's popover. */
  | "stack"

/** A plan window's meter: its bar and what it says, from the window as read and the time now. */
export function UsageMeter({
  window,
  now,
  layout = "row",
  density = "page",
  className,
}: {
  window: UsageWindow
  now: number
  layout?: Layout
  /** A row's columns: Settings names each window in full and has room for the pace in words; a menu's row has the gap. */
  density?: "page" | "menu"
  className?: string
}) {
  const reading = meterReading(window, now)
  const name = usageWindowName(window)
  const said = meterText(reading, now)
  const meter = {
    role: "meter",
    "aria-label": name,
    "aria-valuemin": 0,
    "aria-valuemax": 100,
    "aria-valuenow": reading.left,
    "aria-valuetext": said,
    title: `${name}: ${said}`,
    "data-usage-meter": usageWindowShortName(window),
    "data-left": reading.left,
    "data-tone": reading.tone,
    ...(reading.pace?.off && { "data-pace": reading.pace.off }),
    ...(reading.out && { "data-out": true }),
  } as const
  const bar = <MeterBar left={reading.left} tone={reading.tone} paceAt={reading.paceAt} className={layout === "row" ? "min-w-8 flex-1" : undefined} />
  if (layout === "stack")
    return (
      <div {...meter} className={cn("flex flex-col gap-1.5 text-label", className)}>
        <span className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 truncate text-muted-foreground">{name}</span>
          <span className={cn("shrink-0 tabular", TONE_TEXT[reading.tone])}>{leftWords(reading, now)}</span>
        </span>
        {bar}
        <PaceAndReset reading={reading} now={now} />
      </div>
    )
  return (
    <span {...meter} className={cn("flex h-6 items-center gap-3 text-label", className)}>
      <span className={cn("shrink-0 truncate text-muted-foreground", density === "page" ? "w-32" : "w-13")}>
        {density === "page" ? name : usageWindowShortName(window)}
      </span>
      {bar}
      {/* Said in words only where a row has room, in a column of its own so every row's bar is one length; a menu's
          row has the gap, and the words in its tip. */}
      {density === "page" ? (
        <span className="w-24 shrink-0 truncate text-faint" {...(reading.pace?.off && { "data-pace-words": true })}>
          {paceWords(reading)}
        </span>
      ) : null}
      <span className={cn("tabular w-16 shrink-0 text-right", TONE_TEXT[reading.tone])}>{reading.out ? "out" : `${reading.left}% left`}</span>
      <ResetWhen reading={reading} now={now} className={density === "page" ? "w-28" : "w-26"} />
    </span>
  )
}

/** The pace in words and the reset, under a bar. */
function PaceAndReset({ reading, now }: { reading: MeterReading; now: number }) {
  const pace = paceWords(reading)
  const reset = reading.out ? null : resetWords(reading, now)
  if (!pace && !reset) return null
  return (
    <span className="flex items-baseline justify-between gap-3 text-faint">
      <span className="min-w-0 truncate first-letter:uppercase" {...(pace && { "data-pace-words": true })}>{pace}</span>
      {reset ? <span className="shrink-0 tabular">{reset}</span> : null}
    </span>
  )
}

/**
 * When the window resets, in a column: the reset's mark and when, "in 2h 13m" today and "Wed 9:12 AM" this week, so
 * the column holds it whole at a menu's width. "just reset" once it has.
 */
export function ResetWhen({ reading, now, className }: { reading: MeterReading; now: number; className?: string }) {
  const when = reading.refilled ? "just reset" : reading.resetsAt !== null ? resetWhen(reading.resetsAt, now) : null
  return (
    <span className={cn("flex shrink-0 items-center justify-end gap-1 text-faint", className)}>
      {when && !reading.refilled ? <RotateCcwIcon aria-hidden className="size-3 shrink-0" /> : null}
      <span className="tabular truncate">{when}</span>
    </span>
  )
}
