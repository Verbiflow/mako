import type { KeyboardEvent } from "react"
import type { PlaceHarness } from "@mako/host/contracts/place-harnesses"
import type { UsageLimitReading } from "@mako/protocol/account-usage"
import type { HarnessUpdates } from "@mako/host/contracts/harness-updates"
import type { AccountProviderInfo, AccountUsage, UsageWindow } from "@/lib/types"
import type { ProviderAccount } from "@/state/accounts"
import { authName, isSignedOut, providerName } from "@/lib/account-identity"
import type { AccountHealth } from "@/lib/account-health"
import { meterLeft } from "@/lib/meter-left"

/*
 * Settings › Accounts' rules, apart from what draws them: what each account row says at its end, each harness's
 * header state, the steps Set up all goes through, the keys along the rows, and the words for a key's models.
 */

/** Where ↑ and ↓ move between account rows: every row on the page, across harnesses, in the order drawn. */
export const ACCOUNT_ROWS_ROOT = "data-account-rows-root"
export const ACCOUNT_ROW = "data-account-row"

/**
 * ↑ and ↓ move between the account rows of the page, Home and End to its first and last, and Return or Space uses the
 * focused one for new Threads: a switch is always this one press, never something Mako does by itself.
 */
export function accountRowKeys(event: KeyboardEvent<HTMLElement>, choose: (() => void) | undefined): void {
  if (event.target !== event.currentTarget || event.altKey || event.metaKey || event.ctrlKey) return
  if (event.key === "Enter" || event.key === " ") {
    if (!choose) return
    event.preventDefault()
    choose()
    return
  }
  const root = event.currentTarget.closest(`[${ACCOUNT_ROWS_ROOT}]`)
  if (!root) return
  const rows = Array.from(root.querySelectorAll<HTMLElement>(`[${ACCOUNT_ROW}]`))
  const at = rows.indexOf(event.currentTarget)
  const next =
    event.key === "ArrowDown" ? rows[Math.min(at + 1, rows.length - 1)]
      : event.key === "ArrowUp" ? rows[Math.max(at - 1, 0)]
        : event.key === "Home" ? rows[0]
          : event.key === "End" ? rows.at(-1)
            : undefined
  if (!next) return
  event.preventDefault()
  next.focus()
}

/** A window's name in a meter's few letters: "5h", "Week", "Opus". */
export function meterName(window: Pick<UsageWindow, "windowMinutes" | "scope">): string {
  if (window.scope) return window.scope
  const minutes = window.windowMinutes
  if (minutes > 0 && minutes < 24 * 60) return `${Math.round(minutes / 60)}h`
  if (minutes === 24 * 60) return "Day"
  if (minutes >= 6 * 24 * 60 && minutes <= 8 * 24 * 60) return "Week"
  if (minutes >= 28 * 24 * 60) return "Month"
  return "Limit"
}

/** Where a login came from, in the words a person would use, or nothing when its name says it all. */
export function accountOrigin(account: ProviderAccount, label: string): string | undefined {
  if (account.missing) return `New ${label} Threads wait until you choose another`
  if (account.source === "model-provider")
    return account.email ? `${providerName(account.providerId ?? account.name)} ${authName(account.authType)}` : undefined
  if (account.name === "default") return account.route ? "Same login as your terminal" : `${label}’s own login`
  if (account.source === "mako" && account.providerId && account.authType === "oauth" && account.email)
    return `${account.label ?? providerName(account.providerId)} subscription`
  if (account.source === "mako") return account.authType === "api" ? "Key kept in your keychain" : "Added in Mako"
  return undefined
}

/**
 * What an account row says and offers at its end, from its health (`accountHealth`, the one table every surface reads)
 * and whether it's the one new Threads use. Every state has one action or none: an account out says when it's back,
 * the one in use says when its tightest window resets, another account with room offers itself for new Threads.
 */
export type RowEnd =
  | { kind: "removing" }
  | { kind: "choose" }
  | { kind: "switching" }
  | { kind: "signing-in" }
  | { kind: "sign-in-again" }
  | { kind: "signed-out" }
  | { kind: "out"; until: number | null }
  | { kind: "resets"; at: number }
  | { kind: "use"; loud: boolean }
  | { kind: "quiet" }

export function rowEnd(input: {
  account: ProviderAccount
  health: AccountHealth
  usage: AccountUsage | undefined
  /** Mako can sign this login in again from here. */
  renewable: boolean
  /** The harness has more than one account to choose between. */
  several: boolean
  /** The account in use is out or near its limit, so another with room is the one thing worth pressing. */
  inUseShort: boolean
  switching: boolean
  renewing: boolean
  now: number
}): RowEnd {
  const { account, health, usage, now } = input
  if (account.removing) return { kind: "removing" }
  if (account.missing) return { kind: "choose" }
  if (input.switching) return { kind: "switching" }
  if (input.renewing) return { kind: "signing-in" }
  if (isSignedOut(account, usage)) return input.renewable && account.source === "mako" ? { kind: "sign-in-again" } : { kind: "signed-out" }
  if (health.kind === "out") return { kind: "out", until: health.until }
  if (!account.active && input.several) return { kind: "use", loud: input.inUseShort && health.kind === "connected" }
  if (account.active && usage?.status === "ok") {
    const soonest = usage.windows
      .map((window) => window.resetsAt)
      .filter((at): at is number => at !== null && at > now)
      .sort((left, right) => left - right)[0]
    if (soonest !== undefined) return { kind: "resets", at: soonest }
  }
  return { kind: "quiet" }
}

/** A switch that isn't the one thing worth pressing waits for the pointer or the row's focus; a finger sees it always. */
export const QUIET_USE = "opacity-0 transition-opacity duration-100 group-focus-visible/account:opacity-100 group-hover/account:opacity-100 [@media(hover:none)]:opacity-100"

/**
 * What a harness's header says on its right, in one place: a state, or the one thing to press. Installing and
 * updating are the installation's own (its Install line, its update beside the version), so the slot holds the rest.
 */
type HarnessSlot =
  | { kind: "ready" }
  | { kind: "signing-in" }
  | { kind: "choose" }
  | { kind: "sign-in" }
  | { kind: "none" }

export function harnessSlot(input: {
  notInstalled: boolean
  signingIn: boolean
  /** The account new Threads used is gone, so one has to be chosen. */
  selectedMissing: boolean
  needsSignIn: boolean
  /** It has an account, or its own login, to run on. */
  signedIn: boolean
}): HarnessSlot {
  if (input.notInstalled) return { kind: "none" }
  if (input.signingIn) return { kind: "signing-in" }
  if (input.selectedMissing) return { kind: "choose" }
  if (input.needsSignIn) return { kind: "sign-in" }
  return input.signedIn ? { kind: "ready" } : { kind: "none" }
}

/** One harness's next steps on its way to being usable: installing it, then signing it in. */
interface SetUpStep {
  harness: string
  install: boolean
  signIn: boolean
}

/**
 * The harnesses Set up all goes through, in the order listed: each one Mako can install that isn't here, and each one
 * whose own sign-in Mako runs that has no account yet. A harness signed in, or one that signs in some other way (its
 * CLI, a conversation), has nothing to set up here.
 */
export function setUpSteps(input: {
  harnesses: readonly string[]
  availability: Record<string, boolean> | null
  updates: HarnessUpdates | null | undefined
  providers: readonly AccountProviderInfo[]
  accounts: readonly ProviderAccount[]
}): SetUpStep[] {
  return input.harnesses.flatMap((harness) => {
    const reading = input.updates?.[harness]
    if (reading?.download === "removed") return []
    const install = input.availability?.[harness] === false && reading?.install !== undefined && !reading.binary
    const provider = input.providers.find((entry) => entry.provider === harness)
    const signIn = provider?.mode === "selectable" && provider.nativeLogin === true &&
      !input.accounts.some((account) => account.harness === harness && !account.missing)
    return install || signIn ? [{ harness, install, signIn: Boolean(signIn) }] : []
  })
}

/** The first few models a key reaches, by name, and how many more: enough to see it's the key meant. */
export function checkedModelsWords(models: readonly { id: string; name?: string }[], truncated: boolean): string {
  if (!models.length) return "It reaches no models. Check the key's project or permissions."
  const shown = models.slice(0, 3).map((model) => model.name ?? model.id)
  const more = models.length - shown.length
  const count = `${models.length.toLocaleString()}${truncated ? "+" : ""} model${models.length === 1 && !truncated ? "" : "s"}`
  return `Reaches ${count}: ${shown.join(", ")}${more > 0 ? ` and ${more.toLocaleString()} more` : ""}`
}

/** What a web account row says at its end, the same table as the desk's (`rowEnd`), from what a Mac tells another device. */
type WebRowEnd = { kind: "signed-out" } | { kind: "out"; until: number } | { kind: "resets"; at: number } | { kind: "use" } | { kind: "quiet" }

export function webRowEnd(account: PlaceHarness["accounts"][number], several: boolean, reading: UsageLimitReading | undefined, now: number): WebRowEnd {
  if (account.signedOut) return { kind: "signed-out" }
  const windows = reading?.windows ?? []
  const out = windows.flatMap((window) => (meterLeft(window, now) === 0 && window.resetsAt !== null ? [window.resetsAt] : [])).sort((left, right) => right - left)[0]
  if (out !== undefined) return { kind: "out", until: out }
  if (!account.active && several) return { kind: "use" }
  const soonest = windows.map((window) => window.resetsAt).filter((at): at is number => at !== null && at > now).sort((left, right) => left - right)[0]
  return account.active && soonest !== undefined ? { kind: "resets", at: soonest } : { kind: "quiet" }
}

