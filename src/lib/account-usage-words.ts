import { bindingWindow, windowsAt } from "@mako/host/contracts/account-usage"
import type { AccountUsageWindow, UsageLimitReading } from "@mako/protocol/account-usage"
import { usageWindowName } from "@/lib/usage-window"
import { meterReading, resetWords } from "@/lib/usage-meter"
import { leftWords, paceWords } from "@/lib/usage-meter-words"

export const ACCOUNT_SINCE = { day: "in the last 24 hours", week: "in the last 7 days", month: "in the last 30 days", quarter: "in the last 90 days" } satisfies Record<AccountUsageWindow, string>

/**
 * A plan reading in one line, as the desk's Settings › Usage says it of another place's reading: its fullest window as
 * it stands now (one past its reset has emptied), as its meter says it (`meterReading`): what's left, whether it's used
 * clearly off an even pace through the window, and when it resets. "Weekly limit · 19% left · ahead of pace · resets
 * Wed 1:00 PM".
 */
export function accountLimitWords(reading: UsageLimitReading, now: number): string {
  const window = bindingWindow(windowsAt(reading.windows, now))
  if (!window) return reading.plan ?? "No limits read"
  const meter = meterReading(window, now)
  return [usageWindowName(window), leftWords(meter, now), paceWords(meter), meter.out ? null : resetWords(meter, now)].filter(Boolean).join(" · ")
}
