import type { UsageWindow } from "@/lib/types"
import { usagePace, type UsagePace } from "@/lib/usage-pace"
import { meterLeft, meterTone, type MeterTone } from "@/lib/meter-left"

/*
 * One plan window as its meter reads it, wherever it's drawn (`MeterBar`, `UsageMeter`): how much is left, its tone,
 * where an even pace would leave it, and when it gives its room back. Every surface reads it from here, so a window
 * reads the same in Settings, the identity menu, the composer's popover, the model picker and the phone. What a meter
 * says in words beyond its reset is `usage-meter-words.ts`, which only the views that say it load.
 */

/** The hatching for what a reset gives back, the same as the context bar's reserve (`usage-details.tsx`). */
export const HATCH = "bg-[repeating-linear-gradient(135deg,var(--color-foreground)_0_1px,transparent_1px_4px)] opacity-25"

/** One window as its meter reads at `now`. */
export interface MeterReading {
  /** Percent left, 0 to 100, whole. */
  left: number
  /** Nothing left and its reset still ahead (or unknown). */
  out: boolean
  /** Its reset has passed since the reading: it's full again until a new reading says otherwise. */
  refilled: boolean
  tone: MeterTone
  /** Where use stands against the window's time; absent without a length and a reset, once out, or refilled. */
  pace?: UsagePace
  /** Where an even pace would leave the bar, 0 to 1 of it: the share of the window's time still to run. */
  paceAt?: number
  /** Its reset, while still ahead. */
  resetsAt: number | null
}

export function meterReading(window: UsageWindow, now: number): MeterReading {
  const refilled = window.resetsAt !== null && window.resetsAt <= now
  const left = meterLeft(window, now)
  const out = left === 0
  const pace = refilled ? undefined : usagePace(window, now)
  return {
    left,
    out,
    refilled,
    tone: meterTone(left),
    ...(pace && { pace, paceAt: 1 - pace.elapsed }),
    resetsAt: refilled ? null : window.resetsAt,
  }
}

const HOUR = 60
const DAY = 24 * HOUR

/**
 * When a window gives its room back, in the grain that matters at that distance and without the verb: "in 48m",
 * "in 2h 13m", "Wed 9:12 AM", "Dec 31". The reset column and the refill line read it.
 */
export function resetWhen(resetsAt: number, now: number): string {
  if (resetsAt <= now) return "now"
  // A reset still ahead is never "now": under a minute away it's "in 1m".
  const minutes = Math.max(1, Math.round((resetsAt - now) / 60_000))
  if (minutes < HOUR) return `in ${minutes}m`
  if (minutes < DAY) {
    const hours = Math.floor(minutes / HOUR)
    const rest = minutes % HOUR
    return rest === 0 ? `in ${hours}h` : `in ${hours}h ${rest}m`
  }
  const date = new Date(resetsAt)
  if (minutes < 6 * DAY)
    return `${date.toLocaleDateString(undefined, { weekday: "short" })} ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

/** "resets in 2h 13m", "resets Wed 9:12 AM", "just reset"; nothing for a window with no reset. */
export function resetWords(reading: MeterReading, now: number): string | null {
  if (reading.refilled) return "just reset"
  return reading.resetsAt !== null ? `resets ${resetWhen(reading.resetsAt, now)}` : null
}
