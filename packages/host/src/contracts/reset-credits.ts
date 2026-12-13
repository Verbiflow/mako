import type { AccountUsage, ResetCreditKind, ResetCreditOption, UsageResetCredits, UsageWindow } from "./accounts.js"
import { scopeCovers } from "./limit-cooldown.js"

/**
 * Reset credits (`docs/multiple-accounts.md`, Reset credits): early resets a provider granted, which empty an account's
 * windows. The person spends one from the account's row or a limit's card; Mako spends one by itself only at a limit
 * that would otherwise hold the work for long (`autoResetFor`), never ahead of one.
 */

/**
 * A limit that refills by itself within this long keeps its reset: three hours is most of a 5-hour window, so a reset is
 * spent on a 5-hour limit hit early in its window, or on a weekly one, never an hour before the window refills anyway.
 */
export const AUTO_RESET_MIN_AHEAD_MS = 3 * 60 * 60_000

/** A 5-hour window or shorter is a session's; any longer one is the plan's weekly allowance. */
const SESSION_MINUTES = 300

/** Cheapest first: a reset that refills less is spent before one that refills more. */
const KIND_RANK = { session: 0, model: 0, weekly: 1, full: 2 } satisfies Record<ResetCreditKind, number>

/** Whether spending `option` empties `window`. */
export function resetClears(option: Pick<ResetCreditOption, "kind" | "scope">, window: UsageWindow): boolean {
  switch (option.kind) {
    case "full":
      return true
    case "session":
      return window.scope === undefined && window.windowMinutes > 0 && window.windowMinutes <= SESSION_MINUTES
    case "weekly":
      return window.scope === undefined && (window.windowMinutes === 0 || window.windowMinutes > SESSION_MINUTES)
    case "model":
      return window.scope !== undefined && option.scope !== undefined && window.scope.toLowerCase() === option.scope.toLowerCase()
  }
}

/** The windows at their limit now that stop `model` (`scopeCovers`): with `model` absent, the account's own. */
export function spentWindows(usage: AccountUsage | undefined, now: number, model?: string): UsageWindow[] {
  if (usage?.status !== "ok") return []
  return usage.windows.filter((window) => window.usedPercent >= 100 && (window.resetsAt === null || window.resetsAt > now) && scopeCovers(window.scope, model))
}

/** The options a reading offers: its own, else the one any reset is when it names no kinds. */
export function resetOptions(credits: UsageResetCredits | undefined): ResetCreditOption[] {
  if (!credits || credits.available <= 0) return []
  if (credits.options?.length) return credits.options.filter((option) => option.available > 0)
  return [{ id: "", kind: "full", label: "Reset", available: credits.available, expiresAt: credits.expiresAt }]
}

/**
 * The reset that empties every window in `windows`, the cheapest kind first and the one expiring soonest among equals,
 * or none when no reset the account holds refills them all.
 */
export function resetCovering(credits: UsageResetCredits | undefined, windows: readonly UsageWindow[]): ResetCreditOption | undefined {
  if (windows.length === 0) return undefined
  return resetOptions(credits)
    .filter((option) => windows.every((window) => resetClears(option, window)))
    .sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity))[0]
}

/**
 * The reset Mako spends by itself for an account at its limit, or none: the provider isn't cooling resets down, a reset
 * empties every window that stops the work, and the latest of them refills no sooner than `AUTO_RESET_MIN_AHEAD_MS`
 * from now. A window that names no reset counts as far off.
 */
export function autoResetFor(usage: AccountUsage | undefined, now: number, model?: string): ResetCreditOption | undefined {
  if (usage?.status !== "ok" || prepaidRoom(usage)) return undefined
  const credits = usage.resetCredits
  if (credits?.coolingUntil !== undefined && credits.coolingUntil > now) return undefined
  const spent = spentWindows(usage, now, model)
  // The work waits for the last of them to refill: a 5-hour window an hour from its reset still waits on a spent week.
  const refills = spent.some((window) => window.resetsAt === null) ? Infinity : Math.max(...spent.map((window) => window.resetsAt!))
  if (refills - now < AUTO_RESET_MIN_AHEAD_MS) return undefined
  return resetCovering(credits, spent)
}

/**
 * Whether the account has prepaid credits left that its harness spends by itself past the plan's windows
 * (`UsageBalance.prepaid`): it has room while they last, and its harness says when they're gone by refusing.
 */
export function prepaidRoom(usage: AccountUsage | undefined): boolean {
  return usage?.status === "ok" && (usage.balances ?? []).some((balance) => balance.prepaid && balance.remaining > 0)
}
