import type { CSSProperties, ReactNode } from "react"
import type { UsageWindow } from "@/lib/types"
import type { MeterTone } from "@/lib/meter-left"
import { HATCH, meterReading, resetWords } from "@/lib/usage-meter"
import { cn } from "@/lib/utils"

/*
 * A plan window's bar, drawn the same wherever a limit is read (`UsageMeter`, the model picker, Settings › Usage's
 * pools). It's what's left, like a battery: its fill shrinks as the window is spent. Where an even spend of the window
 * would leave it, a gap is cut through the bar (`paceAt`), so a fill short of the gap is running ahead of the window's
 * time. What the next reset gives back can be hatched after the fill (`refill`). Corners are square, as every corner in
 * Mako is (`docs/design.md`). Its own module, read by the model picker as code of its own (`meterBarCode`), so the composer's first paint carries none
 * of it.
 */

const FILL = {
  neutral: "bg-foreground/45",
  caution: "bg-caution",
} satisfies Record<MeterTone, string>

/** The gap the pace cuts, in pixels: wide enough to read as a notch in a 6px bar, narrow enough not to read as a part. */
const PACE_GAP = 2

/** A mask that cuts the pace's gap through the whole bar, fill and track alike, showing whatever is behind it. */
function paceMask(at: number): CSSProperties {
  const percent = Math.min(100, Math.max(0, at * 100))
  const half = PACE_GAP / 2
  const edge = `clamp(${half}px, ${percent}%, calc(100% - ${half}px))`
  const image = `linear-gradient(to right, #000 calc(${edge} - ${half}px), transparent calc(${edge} - ${half}px), transparent calc(${edge} + ${half}px), #000 calc(${edge} + ${half}px))`
  return { maskImage: image, WebkitMaskImage: image }
}

/**
 * The bar alone: `left` percent filled from the start, the pace's gap at `paceAt` (0 to 1 of the bar), and `refill`
 * percent hatched after the fill. 6px in a row, 8px where a window is read on its own (`size="md"`).
 */
export function MeterBar({
  left,
  tone,
  paceAt,
  refill,
  size = "sm",
  className,
  children,
}: {
  left: number
  tone: MeterTone
  paceAt?: number
  refill?: number
  size?: "sm" | "md"
  className?: string
  children?: ReactNode
}) {
  const fill = Math.min(100, Math.max(0, left))
  const back = Math.min(100 - fill, Math.max(0, refill ?? 0))
  return (
    <span
      aria-hidden
      data-meter-bar
      {...(paceAt !== undefined && { "data-pace-at": paceAt.toFixed(3) })}
      className={cn("relative block w-full overflow-hidden bg-foreground/8", size === "md" ? "h-2" : "h-1.5", className)}
      style={paceAt !== undefined ? paceMask(paceAt) : undefined}
    >
      {/* Grown by transform from the start, so a new reading glides rather than lays the row out again. */}
      <span
        data-meter-fill
        className={cn("absolute inset-0 origin-left transition-transform duration-(--duration-panel) ease-(--ease-out) motion-reduce:transition-none", FILL[tone])}
        style={{ transform: `scaleX(${fill / 100})` }}
      />
      {back > 0 ? <span data-meter-refill className={cn("absolute inset-y-0", HATCH)} style={{ left: `${fill}%`, width: `${back}%` }} /> : null}
      {children}
    </span>
  )
}

/** A window's bar as it reads at `now`, alone: the model picker's account rows, read as code of their own (`meterBarCode`). */
export function WindowBar({ window, now }: { window: UsageWindow; now: number }) {
  const reading = meterReading(window, now)
  return <MeterBar left={reading.left} tone={reading.tone} paceAt={reading.paceAt} />
}

/** When the window gives its room back, as its meter says it ("resets in 2h 13m"), for the picker's line beside the bar. */
export function WindowResets({ window, now }: { window: UsageWindow; now: number }) {
  return <>{resetWords(meterReading(window, now), now)}</>
}
