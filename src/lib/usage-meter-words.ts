import { resetWords as limitTime } from "@mako/host/contracts/account-usage"
import type { UsagePace } from "@/lib/usage-pace"
import type { MeterTone } from "@/lib/meter-left"
import { resetWords, type MeterReading } from "@/lib/usage-meter"

// What a plan window's meter says in words (`UsageMeter`, the phone's line): kept from `usage-meter.ts`, which the
// model picker's bar reads in the composer's first paint.

export const PACE_WORDS = { ahead: "ahead of pace", behind: "behind pace" } satisfies Record<NonNullable<UsagePace["off"]>, string>

/** A window's pace for a tip or a screen reader: "40% of the window passed, ahead of pace". */
export function paceText(pace: UsagePace): string {
  const passed = `${Math.round(pace.elapsed * 100)}% of the window passed`
  return pace.off ? `${passed}, ${PACE_WORDS[pace.off]}` : passed
}

/** A meter's words in its tone. */
export const TONE_TEXT = {
  neutral: "text-foreground/80",
  caution: "text-caution",
} satisfies Record<MeterTone, string>

/** "58% left", "out until 3:10 PM PST", "out". */
export function leftWords(reading: MeterReading, now: number): string {
  if (!reading.out) return `${reading.left}% left`
  return reading.resetsAt !== null ? `out until ${limitTime(reading.resetsAt, now)}` : "out"
}

/** The pace in the words a row with room says: "ahead of pace", "behind pace", or nothing near the line. */
export function paceWords(reading: Pick<MeterReading, "pace">): string | null {
  return reading.pace?.off ? PACE_WORDS[reading.pace.off] : null
}

/** Everything a meter says, for its tip and a screen reader: "58% left, 40% of the window passed, behind pace, resets in 2h". */
export function meterText(reading: MeterReading, now: number): string {
  return [leftWords(reading, now), reading.pace && paceText(reading.pace), reading.out ? null : resetWords(reading, now)].filter(Boolean).join(", ")
}
