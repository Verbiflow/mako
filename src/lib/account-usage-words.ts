import { bindingWindow, resetWords, windowsAt } from "@mako/host/contracts/account-usage"
import type { AccountUsageWindow, UsageLimitReading } from "@mako/protocol/account-usage"
import { usageWindowName, usedText } from "@/lib/usage-window"

export const ACCOUNT_SINCE = { day: "in the last 24 hours", week: "in the last 7 days", month: "in the last 30 days" } satisfies Record<AccountUsageWindow, string>

/**
 * A plan reading in one line, as the desk's Settings › Usage and the phone both say it: its fullest window as it stands
 * now (one past its reset has emptied), and when that resets. "Weekly limit · 42% used · resets Wed 1:00 PM PST".
 */
export function accountLimitWords(reading: UsageLimitReading, now: number): string {
  const window = bindingWindow(windowsAt(reading.windows, now))
  if (!window) return reading.plan ?? "No limits read"
  const resets = window.resetsAt !== null && window.resetsAt > now ? ` · resets ${resetWords(window.resetsAt, now)}` : ""
  return `${usageWindowName(window)} · ${usedText(window.usedPercent)}${resets}`
}
