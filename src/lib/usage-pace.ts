import type { UsageWindow } from "@/lib/types"

/** How far use and time must part, in points of the window, before a window reads as off pace: nearer, the tick says enough. */
const PACE_MARGIN = 10

/** Where use stands against time through a window (`usagePace`). */
export interface UsagePace {
  /** How much of the window's time has passed, 0 to 1: where its bar's tick sits. */
  elapsed: number
  /** Used clearly faster than an even spend of the window would (it runs out before it resets), or clearly slower. */
  off?: "ahead" | "behind"
}

/**
 * Where use stands against the time a window has run, from its length and its reset. Undefined for a window with no
 * length or reset to place it by, one past its reset (a new reading follows), and one already out, which says so.
 */
export function usagePace(window: UsageWindow, now: number): UsagePace | undefined {
  if (window.resetsAt === null || window.windowMinutes <= 0 || window.resetsAt <= now || window.usedPercent >= 100) return undefined
  const length = window.windowMinutes * 60_000
  return paceOf(window.usedPercent, Math.max(0, Math.min(1, 1 - (window.resetsAt - now) / length)))
}

/** Use against time: `usedPercent` spent with `elapsed` (0 to 1) of the time gone. A pool weighs its windows' first. */
export function paceOf(usedPercent: number, elapsed: number): UsagePace {
  const gap = usedPercent - elapsed * 100
  const off = gap > PACE_MARGIN ? "ahead" : gap < -PACE_MARGIN ? "behind" : undefined
  return { elapsed, ...(off && { off }) }
}

export const PACE_WORDS = { ahead: "ahead of pace", behind: "behind pace" } satisfies Record<NonNullable<UsagePace["off"]>, string>

/** A window's pace for a tip or a screen reader: "40% of the window passed, ahead of pace". */
export function paceText(pace: UsagePace): string {
  const passed = `${Math.round(pace.elapsed * 100)}% of the window passed`
  return pace.off ? `${passed}, ${PACE_WORDS[pace.off]}` : passed
}
