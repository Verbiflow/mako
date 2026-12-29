import { createHash } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { hostLog, hostWarn } from "../base/host-log.js"
import { errorMessage } from "../base/error-message.js"
import type { AccountUsage, ResetCreditOption, ResetCreditOutcome } from "../contracts/accounts.js"
import type { Cooldown } from "../contracts/limit-cooldown.js"
import { scopeCovers } from "../contracts/limit-cooldown.js"
import { autoResetFor } from "../contracts/reset-credits.js"

/** What Mako spent by itself, as every window hears it. */
export interface AutoResetUsed {
  harness: string
  account: string
  /** The reset spent, as its provider names it: "Full reset". */
  reset: string
  /** When the work would have waited for without it. */
  until: number | null
}

/** What auto-resets read and spend through: the host's accounts. */
export interface AutoResetAccounts {
  readonly pendingResets?: Map<string, Promise<void>>
  cooldowns: { onRefused(listener: (harness: string, account: string, cooldown: Cooldown, model: string | undefined) => void): () => void }
  usage: { forget(harness: string, name: string): void; read(harness: string, name: string): Promise<AccountUsage> }
  /** Whether the harness's accounts can spend a reset at all. */
  spendsResets(harness: string): boolean
  useResetCredit(harness: string, name: string, attempt: string, credit?: string): Promise<ResetCreditOutcome>
}

/** How many times a claim that couldn't say whether it spent, or that the provider couldn't take this minute, goes again. */
const TRIES = 3
const RETRY_MS = 60_000

/**
 * Spends a reset credit by itself when a harness refuses an account on a plan limit (`autoResetFor`): only while the
 * person leaves it on (Settings › Usage), only a reset that refills every window holding the work, and only when that
 * work would otherwise wait at least `AUTO_RESET_MIN_AHEAD_MS`. The account stays the one in use: this spends the
 * account's own reset and switches nothing. Its attempt is named by the account, the reset and the limit's refill, so
 * a second host, a repeated refusal or a retry after a lost answer spends at most one.
 */
export function followAutoResets(accounts: AutoResetAccounts, input: { enabled(): boolean; used(event: AutoResetUsed): void; retryMs?: number }): () => void {
  const underWay = accounts.pendingResets ?? new Map<string, Promise<void>>()
  return accounts.cooldowns.onRefused((harness, account, cooldown, model) => {
    if (cooldown.kind !== "plan" || !input.enabled() || !accounts.spendsResets(harness)) return
    const key = `${harness}\0${account}`
    if (underWay.has(key)) return
    const pending = spend(accounts, harness, account, cooldown, model, input)
      .catch((error) => hostWarn("accounts", "an automatic reset failed", { harness, error: errorMessage({ error }) }))
      .finally(() => underWay.delete(key))
    underWay.set(key, pending)
  })
}

async function spend(accounts: AutoResetAccounts, harness: string, account: string, cooldown: Cooldown, model: string | undefined, input: { enabled(): boolean; used(event: AutoResetUsed): void; retryMs?: number }): Promise<void> {
  let changed = false
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    // Read afresh: the reading held at the refusal may lag the limit, or predate a reset already spent.
    accounts.usage.forget(harness, account)
    const now = Date.now()
    const usage = refusedReading(await accounts.usage.read(harness, account), cooldown, now, model)
    const option = autoResetFor(usage, now, model)
    if (!option) return
    const until = refillOf(usage, now, model)
    const id = attemptId(harness, account, option, until)
    hostLog("accounts", "spending a reset at a limit", { harness, kind: option.kind, attempt })
    let outcome: ResetCreditOutcome | undefined
    try {
      outcome = await accounts.useResetCredit(harness, account, id, option.id || undefined)
    } catch (error) {
      hostWarn("accounts", "an automatic reset's answer was unclear; it goes again with the same attempt", { harness, error: errorMessage({ error }) })
    }
    if (outcome === "reset" || outcome === "already-used") {
      if (outcome === "reset") input.used({ harness, account, reset: option.label, until })
      return
    }
    if (outcome === "nothing-to-reset" || outcome === "no-credit") {
      hostLog("accounts", "an automatic reset spent nothing", { harness, outcome })
      return
    }
    // A reading out of date names a reset no longer next: read again once and spend what it offers now.
    if (outcome === "changed") {
      if (changed) return
      changed = true
      continue
    }
    if (!input.enabled()) return
    await delay(input.retryMs ?? RETRY_MS)
  }
}

/**
 * The reading as the refusal says it: a window the reading lags, whose refill is the one the refusal named, is at its
 * limit, since the harness just said so.
 */
function refusedReading(usage: AccountUsage, cooldown: Cooldown, now: number, model: string | undefined): AccountUsage {
  if (usage.status !== "ok" || cooldown.until === undefined) return usage
  const named = (resetsAt: number | null) => resetsAt !== null && Math.abs(resetsAt - cooldown.until!) < 60_000
  if (usage.windows.some((window) => window.usedPercent >= 100 && (window.resetsAt === null || window.resetsAt > now))) return usage
  return { ...usage, windows: usage.windows.map((window) => named(window.resetsAt) && scopeCovers(window.scope, model) ? { ...window, usedPercent: 100 } : window) }
}

/** When the windows holding the work refill: the latest of them, or null when one names none. */
function refillOf(usage: AccountUsage, now: number, model: string | undefined): number | null {
  if (usage.status !== "ok") return null
  const spent = usage.windows.filter((window) => window.usedPercent >= 100 && (window.resetsAt === null || window.resetsAt > now) && scopeCovers(window.scope, model))
  return spent.some((window) => window.resetsAt === null) ? null : Math.max(...spent.map((window) => window.resetsAt!))
}

/**
 * One limit's one reset, the same on every host: the account, the reset and its refill to ten minutes, since a
 * provider's reset time drifts a little between reads. A new window after the reset refills at a new time, so the
 * next limit's reset is a new attempt.
 */
export function attemptId(harness: string, account: string, option: Pick<ResetCreditOption, "id" | "kind">, until: number | null): string {
  const refill = until === null ? "none" : String(Math.round(until / 600_000))
  return `auto-${createHash("sha256").update(`${harness}\0${account}\0${option.kind}\0${option.id}\0${refill}`).digest("hex").slice(0, 40)}`
}
