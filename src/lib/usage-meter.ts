import type { UsageWindow } from "@/lib/types"
import { resetWords as limitTime } from "@mako/host/contracts/account-usage"
import { PACE_WORDS, paceText, usagePace, type UsagePace } from "@/lib/usage-pace"

/*
 * What one plan window's meter says, wherever it's drawn (`UsageMeter`): how much is left, said as left, its tone, where
 * an even pace would leave it, and when it gives its room back. Every surface reads it from here, so a window reads the
 * same in Settings, the identity menu, the composer's popover, the model picker and the phone.
 */

/** At or under this much left a window's meter takes the warning hue, and the near-limit offer stands (`WARN_AT_PERCENT_LEFT`). */
export const LOW_LEFT = 10

/**
 * A meter's hue. A limit near is `--caution` by the design's own table (`docs/design.md`); one that's out is the same
 * warning, since held work resumes at its reset, and nothing about a plan window is a failure (`--negative`).
 */
export type MeterTone = "neutral" | "caution"

export function meterTone(left: number): MeterTone {
  return left <= LOW_LEFT ? "caution" : "neutral"
}

/** A meter's words in its tone. */
export const TONE_TEXT = {
  neutral: "text-foreground/80",
  caution: "text-caution",
} satisfies Record<MeterTone, string>

/** The hatching for what a reset gives back, the same as the context bar's reserve (`usage-details.tsx`). */
export const HATCH = "bg-[repeating-linear-gradient(135deg,var(--color-foreground)_0_1px,transparent_1px_4px)] opacity-30"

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
  const used = refilled ? 0 : Math.min(100, Math.max(0, window.usedPercent))
  const out = used >= 100
  // Never "0% left" while the provider still says there's room: that's what out means.
  const left = out ? 0 : Math.max(1, Math.round(100 - used))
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
  const minutes = Math.round((resetsAt - now) / 60_000)
  if (minutes <= 0) return "now"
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

/** "58% left", "out until 3:10 PM PST", "out". */
export function leftWords(reading: MeterReading, now: number): string {
  if (!reading.out) return `${reading.left}% left`
  return reading.resetsAt !== null ? `out until ${limitTime(reading.resetsAt, now)}` : "out"
}

/** "resets in 2h 13m", "resets Wed 9:12 AM", "just reset"; nothing for a window with no reset. */
export function resetWords(reading: MeterReading, now: number): string | null {
  if (reading.refilled) return "just reset"
  return reading.resetsAt !== null ? `resets ${resetWhen(reading.resetsAt, now)}` : null
}

/** The pace in the words a row with room says: "ahead of pace", "behind pace", or nothing near the line. */
export function paceWords(reading: MeterReading): string | null {
  return reading.pace?.off ? PACE_WORDS[reading.pace.off] : null
}

/** Everything a meter says, for its tip and a screen reader: "58% left, 40% of the window passed, behind pace, resets in 2h". */
export function meterText(reading: MeterReading, now: number): string {
  return [leftWords(reading, now), reading.pace && paceText(reading.pace), reading.out ? null : resetWords(reading, now)].filter(Boolean).join(", ")
}
