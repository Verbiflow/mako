/**
 * How every surface names the limit an account hit (`docs/multiple-accounts.md`): the composer's line, a switch's line
 * in the transcript, a Fin's row and its Apex's digest. The host names the window once, from the account's reading or
 * its cooldown (`spentWindowName`), carries the name, and each surface says it with `hitWords`. Kept free of imports:
 * the desk draws it at start.
 */

const HOUR = 60
const DAY = 24 * HOUR

/** "5-hour", "daily", "weekly", "monthly": a window's length as a plan page names it. */
export function limitPeriod(minutes: number): string {
  if (minutes <= 0) return "current period"
  if (minutes === DAY) return "daily"
  if (minutes === 7 * DAY) return "weekly"
  if (minutes >= 28 * DAY && minutes <= 31 * DAY) return "monthly"
  if (minutes < DAY && minutes % HOUR === 0) return `${minutes / HOUR}-hour`
  if (minutes < HOUR) return `${minutes}-minute`
  if (minutes % DAY === 0) return `${minutes / DAY}-day`
  return `${Math.round(minutes / HOUR)}-hour`
}

/** "5-hour limit", "weekly limit", and one model's own cap by its model: "Opus limit". */
export function limitWindowName(window: { windowMinutes: number; scope?: string }): string {
  return `${window.scope ?? limitPeriod(window.windowMinutes)} limit`
}

/** "personal hit its 5-hour limit": an account at the limit it hit, by `limitWindowName`'s name. */
export function hitWords(who: string, window: string): string {
  return `${who} hit its ${window}`
}
