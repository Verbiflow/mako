import type { AccountSwitchWait } from "./live-conversations.js"

/** Account discovery is registry-driven, so provider modules may add more ids. */
export type AccountHarness = string
export type AccountProvider = string

/** The CLI's own login needs no named selection. Keep the original binding for launch and change checks. */
export function selectionOf(account: string | undefined): string | null {
  return account === "default" ? null : account ?? null
}

/** A native sign-in Mako is running into an isolated profile. Contains no credentials. */
export interface AccountLogin {
  id: string
  harness: AccountHarness
  /** The account being signed in again; absent when adding one. */
  renew?: string
  /** The provider's sign-in page. */
  url?: string
  /** Nobody has opened the page yet: the window opens it once. */
  openPage: boolean
  /**
   * What the person can paste back: the code the page shows, or the address
   * the browser ended on when it could not hand back to the CLI.
   */
  paste?: "code" | "address"
  /** The page hands back only through what is pasted, so pasting is the next step rather than a fallback. */
  pasteOnly?: true
}
/** How a sign-in ended. A failed one rejects with its reason instead. */
export type AccountLoginResult =
  | { status: "added"; name: string; email?: string }
  /** The login is one Mako already has, under `name`; nothing new was kept. */
  | { status: "duplicate"; name: string; email?: string }
  /** An existing account signed in again; `previousEmail` when it is now someone else. */
  | { status: "renewed"; name: string; email?: string; previousEmail?: string }
  | { status: "cancelled" }
export type OpenCodeAuthType = "oauth" | "api" | "wellknown"

export interface HarnessAccount {
  harness: AccountProvider
  name: string
  /** The email a human recognizes: a label, never what tells two logins apart (`identity` does). */
  email?: string
  /** What names a login that has no email, such as the cloud project an Agent Platform account bills: a label too. */
  label?: string
  /** The kind it was added as (`AccountKindInfo.id`), where it isn't the harness's own sign-in: signing in again asks the same. */
  kind?: string
  accountId?: string
  /**
   * Who the login is at its provider, by the provider's own ids: Claude's organization and account, a ChatGPT
   * workspace, a Grok user and team. Two orgs under one email are two identities. Absent where the provider names
   * none Mako reads; the email stands in then (`sameLogin`).
   */
  identity?: string
  /** A stable digest of the provider's principal and account scope, only when the harness can verify both. */
  portableIdentity?: string
  providerId?: string
  authType?: OpenCodeAuthType
  /** The isolated config home or credential file this account lives in. */
  dir: string
  active: boolean
  /**
   * Where the login came from: added in Mako, the CLI's own login that Mako
   * only reads, or one model provider's login (`providerId`) in a harness
   * that signs into several, such as OpenCode.
   */
  source?: "mako" | "cli" | "model-provider"
  /** Profile provenance, independent of the account's email or saved name. */
  route?: "native" | "managed"
  /** The plan as the provider names it, when discovery already knows it. */
  plan?: string
  /** A profile Mako keeps whose login is gone or expired; signing in again restores it. */
  signedOut?: true
  /** The selected account no longer exists; new sessions refuse until another is chosen. */
  missing?: true
  /** Removal waits for the work still running on it; it can't be selected meanwhile. */
  removing?: true
}

/**
 * Whether two listed accounts are the same login at the provider: by `identity` where both have one, so a personal
 * and a Team org under one email stay two accounts; by email only where either lacks it. Never by name.
 */
export function sameLogin(a: Pick<HarnessAccount, "email" | "identity">, b: Pick<HarnessAccount, "email" | "identity">): boolean {
  if (a.identity !== undefined && b.identity !== undefined) return a.identity === b.identity
  return a.email !== undefined && b.email !== undefined && a.email.trim().toLowerCase() === b.email.trim().toLowerCase()
}

/** A key shorter than this shows no ending: four characters would be too much of it. */
const KEY_ENDING_MIN_LENGTH = 12

/**
 * What an API key's account is called (`HarnessAccount.label`): what its provider calls the key and the key's last four
 * characters, "Gemini API key ••••c7ab", the way the provider's own console lists it. Never more of the key than that.
 */
export function apiKeyLabel(keyName: string, key: string): string {
  const trimmed = key.trim()
  return trimmed.length >= KEY_ENDING_MIN_LENGTH ? `${keyName} ••••${trimmed.slice(-4)}` : keyName
}

const OPENCODE_PROVIDERS = new Map([
  ["openai", "OpenAI"],
  ["anthropic", "Anthropic"],
  ["google", "Google"],
  ["openrouter", "OpenRouter"],
])

export function providerName(id: string): string {
  return OPENCODE_PROVIDERS.get(id) ?? id.charAt(0).toUpperCase() + id.slice(1)
}

export function authName(type: HarnessAccount["authType"]): string {
  if (type === "oauth") return "subscription"
  if (type === "api") return "API key"
  if (type === "wellknown") return "well-known login"
  return "login"
}

/** What `accountIdentity` reads of an account: everything optional but its name. */
export type AccountNaming = Pick<HarnessAccount, "name"> &
  Partial<Pick<HarnessAccount, "email" | "label" | "authType" | "source" | "route" | "providerId" | "missing">>

/** Just what names `account`, for a line that names it somewhere else (`AccountLimitOffer`). */
export function accountNaming(account: AccountNaming): AccountNaming {
  const naming: AccountNaming = { name: account.name }
  if (account.email !== undefined) naming.email = account.email
  if (account.label !== undefined) naming.label = account.label
  if (account.authType !== undefined) naming.authType = account.authType
  if (account.source !== undefined) naming.source = account.source
  if (account.route !== undefined) naming.route = account.route
  if (account.providerId !== undefined) naming.providerId = account.providerId
  return naming
}

/**
 * An account as the person knows it, one rule for every harness and every place that names one (Settings, the
 * composer's model chip, limit and switch cards, the host's own lines): its email, else the label its harness gave it
 * (an API key's `apiKeyLabel`, an Agent Platform project), else words for what it is. Never its `name`, where Mako made
 * that name (`account-1a2b3c4d`, `key.<uuid>`): nobody would recognize a random id.
 */
export function accountIdentity(account: AccountNaming): string {
  if (account.missing) return "Account no longer available"
  if (account.email) return account.email
  if (account.label) return account.label
  if (account.source === "model-provider")
    return `${providerName(account.providerId ?? account.name)} ${authName(account.authType)}`
  if (account.authType === "api") return "API key"
  if (account.name === "default") return account.route ? "Your terminal’s login" : "Signed in"
  return account.source === "mako" ? "Account added in Mako" : account.name
}

/** One limit an account spends against, as the provider reports it. */
export interface UsageWindow {
  usedPercent: number
  /** How long the window runs; `0` when the provider only gives its reset. */
  windowMinutes: number
  /** Unix ms when the window resets, when the provider says. */
  resetsAt: number | null
  /**
   * What the limit covers when the length alone doesn't say: "Opus" for
   * Claude's weekly Opus cap, "Auto" for Cursor's Auto-model share.
   */
  scope?: string
  /** Spent, and the account pays for extra usage past it now, as the harness's own stream said (Claude's `isUsingOverage`). */
  overage?: true
}

/** Money or credits an account can spend past its windows. */
export interface UsageBalance {
  /** What the balance is: "Extra usage", "Credits", "Promotional credit". */
  label: string
  remaining: number
  /** The starting amount, when the provider reports one. */
  total?: number
  unit: "usd" | "credits"
  /**
   * Paid for already, and spent by the harness itself once the plan's windows are used up (Codex's credits): while any
   * is left the account has room, whatever its windows say (`prepaidRoom`). Absent for money billed afterwards (extra
   * usage, on-demand spend), which Mako never starts spending for the person.
   */
  prepaid?: true
}

/**
 * What a reset refills: the account's short window (`session`, a 5-hour limit), its longer ones (`weekly`), one
 * model's own cap (`model`, named by `scope` as its window is), or every window (`full`).
 */
export type ResetCreditKind = "session" | "weekly" | "model" | "full"

/** The resets of one kind an account holds, spent by `id`. */
export interface ResetCreditOption {
  /** The credit the provider spends when this one is chosen: the one of its kind expiring soonest. */
  id: string
  kind: ResetCreditKind
  /** For `model`: the scope of the window it refills, as the reading names it ("Fable"). */
  scope?: string
  /** As the provider names it: "Full reset", "5-hour reset", "Fable reset". */
  label: string
  /** What spending it does, in a sentence. */
  description?: string
  available: number
  /** Unix ms the soonest of them expires. */
  expiresAt: number | null
  /** The provider takes it only while the account is at a limit: none is spent ahead of one. */
  atLimitOnly?: true
}

/** Early resets the provider granted, each spendable to empty the account's windows. */
export interface UsageResetCredits {
  available: number
  /** Unix ms the soonest available one expires. */
  expiresAt: number | null
  /** Each kind the account holds, narrowest first; absent where a reading names no kinds (one spends the next). */
  options?: ResetCreditOption[]
  /** Unix ms until which the provider takes no reset, after one was just used. */
  coolingUntil?: number
}

/**
 * What spending a reset credit did; `attempt` makes a repeated request spend at most one. Only `reset` spent one:
 * `busy` is a reset the provider can't take this minute (another is going through, or resets are cooling down), and
 * `changed` one no longer on offer, the reading being out of date.
 */
export type ResetCreditOutcome = "reset" | "nothing-to-reset" | "no-credit" | "already-used" | "busy" | "changed"

export type AccountUsage =
  | {
      status: "ok"
      plan?: string
      /** Shortest window first; empty when the plan reports no limits. */
      windows: UsageWindow[]
      balances?: UsageBalance[]
      resetCredits?: UsageResetCredits
      /** Unix ms the provider gave this reading; older than now when a refresh failed. */
      readAt?: number
      detail?: string
    }
  | {
      status: "stale-token" | "missing-credentials" | "unavailable" | "error"
      plan?: string
      detail?: string
    }

export interface SelectedAccount {
  name: string
  dir?: string
}

/** What removing an account left at its provider. */
export interface AccountRemoval {
  /** A key Mako minted that the provider still accepts, because revoking it failed. */
  stillValid?: {
    /** Why, worded to follow "but": "Cursor couldn't be reached (…)". */
    reason: string
    /** ISO time the key lapses on its own. */
    expiresAt?: string
    /** Where the person can revoke it themselves. */
    manageUrl: string
  }
}

/**
 * What Remove did. Work still running on the account keeps its credentials:
 * removal is then pending and finishes by itself when that work ends.
 */
export type AccountRemovalOutcome =
  | ({ status: "removed" } & AccountRemoval)
  | { status: "pending" }

/** Every step of a removal, as the host reports it to windows. */
export type AccountRemovalEvent =
  | AccountRemovalOutcome
  | { status: "failed"; message: string }
  | { status: "kept" }

/**
 * What a session on the account waits for before it lets go of it, or
 * `close` for a harness that can't reopen a session and keeps the process
 * until the session is closed. Absent when it is idle and lets go now.
 */
export type AccountRemovalWait = AccountSwitchWait | "close"

export interface AccountRemovalSession {
  conversation: string
  title: string
  waitingFor?: AccountRemovalWait
}

/** Who still uses an account, read before asking to remove it. */
export interface AccountRemovalPlan {
  sessions: AccountRemovalSession[]
  /** Runs outside a session in this Mako, such as a headless turn or a title. */
  runs: number
  /** Another copy of Mako on this Mac runs work on it. */
  elsewhere: boolean
}

/** Public account controls contributed by the provider, without credential data. */
export interface AccountProviderInfo {
  provider: string
  label: string
  mode: "selectable" | "observed"
  loginCommand: string
  /** Accounts can be added and signed in again inside Mako. */
  nativeLogin?: true
  apiKey?: true
  /** A pasted key is checked before it's kept: the models it reaches are listed first (`mako:account-check-key`). */
  keyCheck?: true
  /** Why accounts can't be added in Mako, said once beside the provider's login. */
  readOnlyReason?: string
  /** Other ways it signs an account in, beside its own sign-in and an API key (`AccountLoginKinds`). */
  kinds?: AccountKindInfo[]
}

/** One thing an account kind asks for before it signs in: a cloud project, a location, a key file's path. */
export interface AccountKindField {
  id: string
  label: string
  placeholder?: string
  /** What the field starts with. */
  value?: string
  optional?: true
  /** One line beneath the field: what leaving it empty does. */
  hint?: string
}

/**
 * Another way a harness signs an account in, such as Antigravity's Gemini Enterprise and Agent Platform. Settings
 * offers it beside the harness's own sign-in and asks for only its `fields`; with none it starts at one click.
 */
export interface AccountKindInfo {
  id: string
  label: string
  /** The button that starts it: "Sign in with Gemini Enterprise". */
  action: string
  fields: AccountKindField[]
  /** It signs in on a page in the browser; without, what was entered is all it signs in with. */
  browser?: true
}

/** The kind a new account signs in as, with what the person entered for its fields. */
export interface AccountLoginKind {
  id: string
  fields: Record<string, string>
}

export interface AccountCatalog {
  providers: AccountProviderInfo[]
  accounts: HarnessAccount[]
}
