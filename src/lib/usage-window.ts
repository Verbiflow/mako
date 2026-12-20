import { limitPeriod } from "@mako/host/contracts/limit-window"
import type { UsageBalance, UsageResetCredits, UsageWindow } from "@/lib/types"
import { upperFirst } from "@/lib/format"

const HOUR = 60

/** "5-hour", "Daily", "Weekly", "Monthly": the name a plan page uses (`limitPeriod`). */
function usageWindowPeriod(minutes: number): string {
  return limitPeriod(minutes).replace(/^\S/, (first) => first.toUpperCase())
}

/** "5-hour limit", "Weekly Opus limit". */
export function usageWindowName(window: UsageWindow): string {
  const period = usageWindowPeriod(window.windowMinutes)
  return window.scope ? `${period} ${window.scope} limit` : `${period} limit`
}

/** "5-hour", "Weekly", "Opus": the name where a column already says limit. */
export function usageWindowShortName(window: UsageWindow): string {
  return window.scope ?? usageWindowPeriod(window.windowMinutes)
}

function amount(balance: UsageBalance, value: number): string {
  if (balance.unit === "credits")
    return `${Math.round(value).toLocaleString()} credits`
  return value.toLocaleString(undefined, {
    style: "currency",
    currency: "USD",
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: value >= 100 ? 0 : 2,
    minimumFractionDigits: value >= 100 || Number.isInteger(value) ? 0 : 2,
  })
}

/** "$3,730 of $5,000 promotional credit left", "62,494 credits left". */
export function balanceText(balance: UsageBalance): string {
  const label = balance.label.toLowerCase()
  const noun = balance.unit === "credits" && label === "credits" ? "" : ` ${label}`
  const remaining = amount(balance, balance.remaining)
  if (balance.total !== undefined && balance.total !== balance.remaining)
    return `${remaining} of ${amount(balance, balance.total)}${noun} left`
  return `${remaining}${noun} left`
}

/** "pro" and "X Premium+" alike read as a plan name. */
export function planText(plan: string): string {
  return plan.length > 0 && plan === plan.toLowerCase()
    ? upperFirst(plan)
    : plan
}

function shortDate(at: number): string {
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

/** "2 resets available · first expires Oct 12": early resets the provider granted. */
export function resetCreditsText(credits: UsageResetCredits): string {
  const count = credits.available === 1 ? "1 reset available" : `${credits.available} resets available`
  if (credits.expiresAt === null) return count
  return `${count} · ${credits.available === 1 ? "expires" : "first expires"} ${shortDate(credits.expiresAt)}`
}

/**
 * How old a reading is, once that matters: a refresh failed and the last
 * good reading is standing in. Fresh readings say nothing.
 */
export function readingAgeText(readAt: number | undefined, now: number): string | null {
  if (readAt === undefined) return null
  const minutes = Math.floor((now - readAt) / 60_000)
  if (minutes < 5) return null
  if (minutes < HOUR) return `Read ${minutes}m ago`
  return `Read ${Math.floor(minutes / HOUR)}h ago`
}
