import type { CooldownReading } from "@mako/host/contracts/limit-cooldown"
import { resetWords } from "@mako/host/contracts/account-usage"
import { accountIdentity, type AccountNaming } from "@mako/host/contracts/accounts"
import { accountQuota, type ModelQuota } from "@/lib/model-readings"
import { LOW_LEFT } from "@/lib/meter-left"
import type { AccountUsage } from "@/lib/types"
import type { ProviderAccount } from "@/state/accounts"

/**
 * One account's health, the same on every surface that lists accounts (`docs/multiple-accounts.md`, Account health):
 * each state names the one action that fixes it, and Connected needs none. Read from what the window already holds
 * (the account's listing, its last reading of limits, and its cooldown), never asked for here.
 */
export type AccountHealth =
  | { kind: "connected" }
  | { kind: "near"; percentLeft: number }
  | { kind: "out"; until: number | null }
  | { kind: "throttled"; next: number }
  | { kind: "expiring" }
  | { kind: "signed-out" }
  | { kind: "off" }

/**
 * The default warning: 90% used, a tenth left, where every meter turns to the warning hue too (`LOW_LEFT`). The person
 * can set their own per account (`limits.warnAt`).
 */
export const WARN_AT_PERCENT_LEFT = LOW_LEFT

export function accountHealth(input: {
  account: Pick<ProviderAccount, "signedOut" | "removing" | "missing">
  usage?: AccountUsage
  cooldowns?: readonly { model?: string; reading: CooldownReading }[]
  /** Warn at this much left, in percent (`WARN_AT_PERCENT_LEFT` by default). */
  warnAt?: number
  now: number
}): AccountHealth {
  const { account, usage, now } = input
  if (account.missing || account.removing) return { kind: "off" }
  if (account.signedOut || usage?.status === "missing-credentials") return { kind: "signed-out" }
  if (usage?.status === "stale-token") return { kind: "expiring" }
  // The account's own cooldown, not one model's: a model's limit leaves the account connected for the others.
  const own = input.cooldowns?.find((each) => each.model === undefined)?.reading
  if (own?.state === "out" && own.until > now) return { kind: "out", until: own.until }
  if (own?.state === "checking" && own.next > now) return { kind: "out", until: null }
  const quota: ModelQuota | undefined = accountQuota(usage, now)
  if (quota?.kind === "out") return { kind: "out", until: quota.until !== null && quota.until > now ? quota.until : null }
  if (own?.state === "throttled" && own.next > now) return { kind: "throttled", next: own.next }
  if (quota?.kind === "left" && quota.percent <= (input.warnAt ?? WARN_AT_PERCENT_LEFT)) return { kind: "near", percentLeft: quota.percent }
  return { kind: "connected" }
}

/** A state in words, for a row: "Connected", "12% left", "Out until 5:00 PM", "Signed out". */
export function healthWords(health: AccountHealth, clock: (at: number) => string): string {
  switch (health.kind) {
    case "connected":
      return "Connected"
    case "near":
      return `Near its limit · ${health.percentLeft}% left`
    case "out":
      return health.until !== null ? `Out until ${clock(health.until)}` : "Out of usage"
    case "throttled":
      return `Rate limited · back at ${clock(health.next)}`
    case "expiring":
      return "Login expiring"
    case "signed-out":
      return "Signed out"
    case "off":
      return "Turned off"
  }
}

/** The one action a state offers, by what it does; Connected and a throttle, which clears itself, offer none. */
export function healthAction(health: AccountHealth): "sign-in" | "switch" | "manage" | undefined {
  switch (health.kind) {
    case "signed-out":
    case "expiring":
      return "sign-in"
    case "out":
    case "near":
      return "switch"
    case "off":
      return "manage"
    default:
      return undefined
  }
}

/** Whether the state says the person should look: out, signed out, near its limit, or a login that won't last. */
export function healthLoud(health: AccountHealth): boolean {
  return health.kind !== "connected" && health.kind !== "throttled" && health.kind !== "off"
}

/**
 * An account as the person knows it (`accountIdentity`, the one rule every place that names an account follows). Two
 * orgs can share an email, so where another listed account has the same one, its plan, else its name, tells them
 * apart: "work@example.com · Team".
 */
export function accountLabel(account: AccountNaming & Pick<ProviderAccount, "plan">, peers: readonly Pick<ProviderAccount, "name" | "email">[] = []): string {
  const base = accountIdentity(account)
  const shared = account.email !== undefined && peers.some((peer) => peer.name !== account.name && peer.email?.toLowerCase() === account.email?.toLowerCase())
  return shared ? `${base} · ${account.plan ?? account.name}` : base
}

/**
 * When a limit resets, said the one way every surface says it, the host's transcript lines included (`resetWords`):
 * "5:08 AM PST", or "Sun 2:08 AM PST" past today.
 */
export function limitTime(at: number, now = Date.now()): string {
  return resetWords(at, now)
}
