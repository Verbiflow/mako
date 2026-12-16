import { accountNaming, type AccountNaming, type AccountUsage, type UsageWindow } from "./accounts.js"
import { scopeCovers } from "./limit-cooldown.js"
import { limitWindowName } from "./limit-window.js"
import { prepaidRoom } from "./reset-credits.js"

/**
 * The window that stops the account first: the most spent one. A Codex
 * account at 20% of its five hours and 96% of its week is out of room, and
 * routing or warning on the shorter window alone would say otherwise.
 */
export function bindingWindow(
  windows: readonly UsageWindow[]
): UsageWindow | null {
  let binding: UsageWindow | null = null
  for (const window of windows)
    if (!binding || window.usedPercent > binding.usedPercent) binding = window
  return binding
}

/** Shortest window first; a scoped cap follows the general window it narrows. */
export function orderWindows(windows: UsageWindow[]): UsageWindow[] {
  return windows.sort(
    (a, b) =>
      a.windowMinutes - b.windowMinutes ||
      Number(a.scope !== undefined) - Number(b.scope !== undefined)
  )
}

/**
 * When the reading stops being true: the soonest reset still ahead of `now`.
 * A window past its reset has emptied, whatever the reading says.
 */
export function nextReset(usage: AccountUsage | undefined, now: number): number | null {
  if (usage?.status !== "ok") return null
  let soonest: number | null = null
  for (const window of usage.windows)
    if (window.resetsAt !== null && window.resetsAt > now && (soonest === null || window.resetsAt < soonest))
      soonest = window.resetsAt
  return soonest
}

/**
 * When a spent account takes work again: the latest reset among its windows
 * at their limit, since every one of them must give room back. Null while no
 * window is spent, or one that is names no reset. A window scoped to a model
 * (Claude's weekly Opus cap) counts only for `model` (`scopeCovers`).
 */
export function limitResetAt(usage: AccountUsage | undefined, now: number, model?: string): number | null {
  if (usage?.status !== "ok") return null
  let latest: number | null = null
  for (const window of usage.windows) {
    if (window.usedPercent < 100 || (window.resetsAt !== null && window.resetsAt <= now) || !scopeCovers(window.scope, model)) continue
    if (window.resetsAt === null) return null
    if (latest === null || window.resetsAt > latest) latest = window.resetsAt
  }
  return latest
}

/**
 * Whether the account is at a limit now, and until when (`limitResetAt`): undefined while no window is spent, `until`
 * null when a spent one names no reset. A window scoped to a model stops only that model: with `model` absent, only
 * the account's own windows count, since a turn on another model has room (`scopeCovers`). Prepaid credits its
 * harness spends past the windows keep it in room while any are left (`prepaidRoom`); once they run out the harness
 * refuses, and that refusal's cooldown holds the account as any limit's does.
 */
export function spentUntil(usage: AccountUsage | undefined, now: number, model?: string): { until: number | null } | undefined {
  if (usage?.status !== "ok" || prepaidRoom(usage)) return undefined
  const spent = usage.windows.some((window) => window.usedPercent >= 100 && (window.resetsAt === null || window.resetsAt > now) && scopeCovers(window.scope, model))
  return spent ? { until: limitResetAt(usage, now, model) } : undefined
}

/**
 * The spent window of a reading, as every line names it (`limitWindowName`): of those that stop `model` (its own cap
 * counts, `scopeCovers`), the one whose reset is `until`, else the account's own that frees it last, else a model's.
 * None while no such window is spent.
 */
export function spentWindowName(usage: AccountUsage | undefined, now: number, until?: number, model?: string): string | undefined {
  if (usage?.status !== "ok") return undefined
  const spent = usage.windows.filter((window) => window.usedPercent >= 100 && (window.resetsAt === null || window.resetsAt > now) && scopeCovers(window.scope, model))
  const window = spent.find((each) => until !== undefined && each.resetsAt !== null && Math.abs(each.resetsAt - until) < 60_000)
    ?? [...spent].sort((a, b) => Number(a.scope !== undefined) - Number(b.scope !== undefined) || (b.resetsAt ?? Infinity) - (a.resetsAt ?? Infinity))[0]
  return window && limitWindowName(window)
}

/**
 * Whether a reading leaves nothing known of the account's room: it failed (`error`), or its sign-in can't be read
 * (`stale-token`, `missing-credentials`), so it may be as spent. A reading `unavailable` is an account with no plan to
 * read, billed by the token (an API key) or by a route that reports none: it has room unless it refuses.
 */
export function unreadUsage(usage: AccountUsage | undefined): boolean {
  return usage !== undefined && usage.status !== "ok" && usage.status !== "unavailable"
}

/** A harness whose account in use is at its limit (`HarnessAccounts.limited`): which account, until when, and another of the harness's accounts with room. */
export interface HarnessLimit {
  account: string
  until: number | null
  instead?: string
}

/**
 * How what a harness's account spends is paid for: by its plan (`subscription`, whose windows run out and reset), by
 * the token at an API key's prices (`api`), or `unknown` while nothing Mako holds says which.
 */
export type BillingRoute = "subscription" | "api" | "unknown"

/**
 * A harness's account as memory holds it, read for nothing (`HarnessAccounts.heldStanding`): which, how it's billed, and its
 * last good reading of limits, if one was taken.
 */
export interface HarnessStanding {
  /** As a person reads it: the login's email, or the name Mako keeps it under. */
  account?: string
  route: BillingRoute
  usage?: Extract<AccountUsage, { status: "ok" }>
}

/**
 * "1:00 PM PST", or "Wed 1:00 PM PST" past today: when a limit resets, in this host's time zone and the person's
 * locale ("Mi., 13:00 MEZ" in German), or `locale`'s.
 */
export function resetWords(until: number, now: number, locale?: string): string {
  const day = (at: number) => new Date(at).toDateString()
  return new Date(until).toLocaleString(locale, {
    ...(day(until) !== day(now) && { weekday: "short" }),
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  })
}

/** The windows as they stand at `now`: one past its reset has emptied. */
export function windowsAt(windows: readonly UsageWindow[], now: number): UsageWindow[] {
  return windows.map((window) =>
    window.resetsAt !== null && window.resetsAt <= now ? { ...window, usedPercent: 0 } : window)
}

/** Whether a window in the reading has reset since it was taken. */
export function hasReset(usage: AccountUsage | undefined, now: number): boolean {
  return usage?.status === "ok" && usage.windows.some((window) => window.resetsAt !== null && window.resetsAt <= now)
}

function sameWindow(a: UsageWindow, b: UsageWindow): boolean {
  return a.windowMinutes === b.windowMinutes && a.scope === b.scope
}

/**
 * A live reading names only the windows a turn touched; the rest of the
 * account's reading still stands. Windows match by length and scope.
 * Without a whole reading to amend there is nothing to merge into: a lone
 * five-hour window would read as an account with no weekly limit.
 */
export function mergeWindows(
  previous: AccountUsage | undefined,
  windows: readonly UsageWindow[],
  readAt: number
): AccountUsage | undefined {
  if (windows.length === 0 || previous?.status !== "ok") return undefined
  const kept = previous.windows.filter((window) => !windows.some((update) => sameWindow(window, update)))
  return { ...previous, windows: orderWindows([...kept, ...windows]), readAt }
}

/**
 * How often the accounts in use are read again while a usage surface (Settings › Usage, the identity menu, the
 * composer meter's popover) is shown in some window, and how often that window says it still shows one.
 */
export const USAGE_SHOWN_MS = 60_000

/** A window this full makes the account worth switching from. */
export const LIMIT_NEAR_PERCENT = 90
/** An account offered instead must be at most this full in its binding window. */
export const LIMIT_HEADROOM_PERCENT = 70

/**
 * Another account of the same harness with room, offered when the one in
 * use is near its plan limit or the harness just refused a turn on it.
 * Never taken by itself: an account is money, so switching is the person's
 * click; a Fin moves on by their switch in Settings › Models alone
 * (`contracts/fin-fallback.ts`). `window` is the binding one, which names the limit.
 */
/** One account of an offer, with what names it (`accountIdentity`) and its binding window. */
export type AccountLimitSide = AccountNaming & { window?: UsageWindow }

export interface AccountLimitOffer {
  harness: string
  because: "near-limit" | "refused" | "overage"
  from: AccountLimitSide
  /** Absent near a limit with no account to offer: a warning before it, so the limit is no surprise. */
  to?: AccountLimitSide
}

/**
 * The offer the readings make, or `null`: the active account near its limit
 * (or refused, whatever its reading says) and the account with the most
 * room in its binding window under `LIMIT_HEADROOM_PERCENT`. Accounts whose
 * reading failed are never offered: an unread account may be as spent. Near a
 * limit with no such account it's still said, with nothing to switch to.
 */
export function limitOffer(
  harness: string,
  accounts: readonly (AccountNaming & { active?: boolean; removing?: boolean; usage?: AccountUsage })[],
  now: number,
  refused = false
): AccountLimitOffer | null {
  const active = accounts.find((account) => account.active)
  if (!active) return null
  const binding = (usage: AccountUsage | undefined) => usage?.status === "ok" ? bindingWindow(windowsAt(usage.windows, now)) : undefined
  const window = binding(active.usage)
  if (!refused && (window?.usedPercent ?? 0) < LIMIT_NEAR_PERCENT) return null
  let best: { account: (typeof accounts)[number]; window: UsageWindow | null } | undefined
  for (const account of accounts) {
    if (account === active || account.missing || account.removing || account.usage?.status !== "ok") continue
    const room = binding(account.usage) ?? null
    if ((room?.usedPercent ?? 0) >= LIMIT_HEADROOM_PERCENT) continue
    if (!best || (room?.usedPercent ?? 0) < (best.window?.usedPercent ?? 0)) best = { account, window: room }
  }
  // On a refusal, an account with no plan to read (an API key) has room as far as anyone knows: offered after every one
  // read to have it. Never near a limit: it's billed by the token, and a warning shouldn't steer work onto it.
  if (refused) best ??= accounts.filter((account) => account !== active && !account.missing && !account.removing && account.usage?.status === "unavailable").map((account) => ({ account, window: null }))[0]
  if (!best && (refused || !window)) return null
  const side = (account: (typeof accounts)[number], window: UsageWindow | null | undefined): AccountLimitSide => ({
    ...accountNaming(account),
    ...window && { window },
  })
  return { harness, because: refused ? "refused" : window?.overage ? "overage" : "near-limit", from: side(active, window), ...(best && { to: side(best.account, best.window) }) }
}
