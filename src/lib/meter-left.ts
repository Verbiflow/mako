import type { UsageWindow } from "@/lib/types"

/*
 * The least of a plan window's meter: how much is left and its tone. The model picker and the near-limit warning read
 * it in the composer's first paint; the rest of a meter (`usage-meter.ts`: its pace, its reset, its bar, its words)
 * loads with the views that draw one.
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

/**
 * Percent left, whole, as every meter says it: full again past its reset, 0 only once out, and never "0% left" while
 * the provider still says there's room, since that's what out means.
 */
export function meterLeft(window: UsageWindow, now: number): number {
  if (window.resetsAt !== null && window.resetsAt <= now) return 100
  const used = Math.min(100, Math.max(0, window.usedPercent))
  return used >= 100 ? 0 : Math.max(1, Math.round(100 - used))
}
