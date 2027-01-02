import { createHook, createStore } from "@/state/store"
import type { CooldownReading } from "@mako/host/contracts/limit-cooldown"
import { errorMessage } from "@mako/host/contracts/error-message"
import { quietly } from "@/lib/quiet-retry"
import { getMako, hasBridge } from "@/lib/bridge"
import { toast } from "sonner"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { providers } from "@/state/providers"
import { confirmAction } from "@/state/confirm"
import { desktop } from "@/state/desktop"
import { nextReset, resetWords, type AccountLimitOffer } from "@mako/host/contracts/account-usage"
import { openSettings } from "@/lib/open-settings"

/**
 * Provider accounts — several logins per CLI, switchable.
 *
 * Adding one is a sign-in the host runs: the provider's CLI opens the
 * browser into a new isolated profile and the account appears when it
 * finishes. One sign-in at a time, and its card is state here so Settings
 * and the identity menu agree on it. The host retains settings/store origins
 * and isolates credentials; this state presents declared controls without
 * provider-name switches. Usage windows come from the providers' own endpoints.
 *
 * State rather than component state because several surfaces read it — the
 * rail's identity row and menu, Settings → Agents and Settings → Usage — and
 * because the identity menu opens often: the staleness guard keeps a curious
 * click from hammering the providers' usage endpoints.
 */

import type {
  AccountHarness,
  AccountLogin,
  AccountLoginKind,
  AccountLoginResult,
  AccountProvider,
  AccountRemoval,
  AccountRemovalEvent,
  AccountRemovalPlan,
  AccountUsage,
  AccountProviderInfo,
  HarnessAccount,
  ResetCreditOption,
} from "@/lib/types"
import { accountIdentity } from "@/lib/account-identity"
import { removalConfirmation } from "@/lib/account-removal"
export type { AccountHarness, AccountProvider, AccountUsage } from "@/lib/types"
export type ProviderAccount = Omit<HarnessAccount, "dir">

/** What the window says after removing an account whose key its provider still accepts. */
export function removalNotice(label: string, stillValid: NonNullable<AccountRemoval["stillValid"]>) {
  const until = stillValid.expiresAt === undefined
    ? "until you revoke it"
    : `until ${new Date(stillValid.expiresAt).toLocaleDateString(undefined, { dateStyle: "medium" })} unless you revoke it`
  return {
    title: `${label} still accepts this account's key`,
    description: `Mako removed the account, but ${stillValid.reason}. The key Mako made for it keeps working ${until}.`,
  }
}

export interface AccountGroup {
  provider: AccountProviderInfo
  /** In discovery order, so switching moves the check, not the rows. */
  accounts: ProviderAccount[]
}

/**
 * The account being added, or signed in again when `renew` names it:
 * opening the provider's sign-in, waiting on the browser, or why it stopped.
 */
/** Which sign-in: a new account for `harness`, or the one `renew` names signing in again. */
interface SignInTarget {
  harness: AccountHarness
  renew?: string
  /** The kind a new account signs in as, kept so Try again asks the same. */
  kind?: AccountLoginKind
}

export type AccountSignIn =
  | (SignInTarget & { phase: "starting" })
  | (SignInTarget & { phase: "waiting"; login: AccountLogin; codeSent: boolean })
  | (SignInTarget & { phase: "failed"; message: string })

interface AccountsState {
  providers: AccountProviderInfo[]
  accounts: ProviderAccount[]
  usage: Record<string, AccountUsage>
  /** What each account's limits hold it to now, by `harness:name` (`accountCooldowns`): its own, and each model's. */
  cooldowns: Record<string, readonly AccountCooldown[]>
  /** `harness:name` of the account a switch/remove is acting on. */
  busy?: string
  /** What `busy` is doing when it isn't switching: "Removing…". */
  busyText?: string
  /** `harness:name` of the account spending a reset credit. */
  resetting?: string
  signIn?: AccountSignIn
  /** `harness:name` of an account added a moment ago, so its row can say so. */
  added?: string
  /** `harness:name` of an account signed in again a moment ago. */
  renewed?: string
  loadedAt?: number
  /** Another account to switch to, per harness, while the one in use is near its limit or was refused; see `AccountLimitOffer`. */
  limitOffers: Record<string, AccountLimitOffer>
}

const STALE_MS = 60_000

/** One limit an account is held to (`HarnessAccounts.cooldowns`): the whole account's, or one model's. */
interface AccountCooldown {
  model?: string
  reading: CooldownReading
}

const NO_COOLDOWNS: readonly AccountCooldown[] = []

export const accountsStore = createStore<AccountsState>({
  providers: [],
  accounts: [],
  usage: {},
  cooldowns: {},
  limitOffers: {},
})
export const useAccounts = createHook(accountsStore)

export function usageKey(harness: AccountProvider, name: string): string {
  return `${harness}:${name}`
}

let grouped: {
  providers: AccountProviderInfo[]
  accounts: ProviderAccount[]
  groups: AccountGroup[]
} | undefined

/**
 * Accounts under the harness that spends them, in the host's provider order.
 * Harnesses with no login are left out: an empty group is a sign-in prompt,
 * and Settings → Agents is where those live.
 */
export function accountGroups(state: AccountsState): AccountGroup[] {
  if (grouped?.providers === state.providers && grouped.accounts === state.accounts)
    return grouped.groups
  const groups = state.providers
    .map((provider) => ({
      provider,
      accounts: state.accounts.filter(
        (account) => account.harness === provider.provider
      ),
    }))
    .filter((group) => group.accounts.length > 0)
  grouped = { providers: state.providers, accounts: state.accounts, groups }
  return groups
}

function setUsage(harness: AccountProvider, name: string, value: AccountUsage) {
  const key = usageKey(harness, name)
  const held = accountsStore.get().usage[key]
  if (held?.status === "ok" && value.status === "ok" && held.readAt !== undefined && value.readAt !== undefined && held.readAt > value.readAt) return false
  accountsStore.set((state) => ({
    usage: { ...state.usage, [key]: value },
  }))
  scheduleReset(harness, name)
  return true
}

// A focus refresh and a switch can overlap. A live usage event also supersedes the probe in flight.
let catalogRead = 0
let fullRead = 0
const scopedReads = new Map<string, number>()
const probes = new Map<string, symbol>()
const cooldownReads = new Map<string, symbol>()

function canReadUsage(account: ProviderAccount): boolean {
  return !account.missing && !account.signedOut && !account.removing
}

function readUsage(account: ProviderAccount) {
  if (!canReadUsage(account)) return
  const key = usageKey(account.harness, account.name)
  const probe = Symbol()
  probes.set(key, probe)
  void getMako()
    .accountUsage(account.harness, account.name)
    .then((value) => {
      if (probes.get(key) !== probe) return
      setUsage(account.harness, account.name, value)
      if (accountsStore.get().cooldowns[key]?.length) readCooldowns(account.harness, account.name)
    })
    .catch(() => {
      if (probes.get(key) === probe) setUsage(account.harness, account.name, { status: "error" })
    })
  readCooldowns(account.harness, account.name)
}

function readCooldowns(harness: string, name: string) {
  const key = usageKey(harness, name)
  const probe = Symbol()
  cooldownReads.set(key, probe)
  void getMako()
    .accountCooldowns(harness, name)
    .then((readings) => {
      if (cooldownReads.get(key) !== probe) return
      accountsStore.set((state) => ({ cooldowns: { ...state.cooldowns, [key]: readings.length ? readings : NO_COOLDOWNS } }))
      scheduleReset(harness, name)
    })
    .catch(() => {})
}

function forgetReading(key: string) {
  clearTimeout(resetTimers.get(key))
  resetTimers.delete(key)
  probes.delete(key)
  cooldownReads.delete(key)
  accountsStore.set((state) => {
    const usage = { ...state.usage }
    const cooldowns = { ...state.cooldowns }
    delete usage[key]
    delete cooldowns[key]
    return { usage, cooldowns }
  })
}

/** A reset's new reading may lag the reset itself by a moment at the provider. */
const RESET_GRACE_MS = 3_000
/** Timers far ahead are re-armed rather than trusted across sleep. */
const MAX_RESET_WAIT_MS = 60 * 60_000
const resetTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** A window, a refusal with no window, or a retry on a key can all be the first thing to expire. */
function scheduleReset(harness: string, name: string) {
  const key = usageKey(harness, name)
  const { usage, cooldowns } = accountsStore.get()
  const now = Date.now()
  const soonest = Math.min(
    nextReset(usage[key], now) ?? Infinity,
    ...(cooldowns[key] ?? []).map(({ reading }) => reading.state === "out" ? reading.until : reading.next).filter(at => at > now),
  )
  clearTimeout(resetTimers.get(key))
  resetTimers.delete(key)
  if (!Number.isFinite(soonest)) return
  resetTimers.set(key, setTimeout(() => {
    resetTimers.delete(key)
    if (Date.now() >= soonest) accounts.spent(harness, name)
    scheduleReset(harness, name)
  }, Math.min(soonest - now + RESET_GRACE_MS, MAX_RESET_WAIT_MS)))
}

/** Whether the card on screen is still this sign-in's; a newer one or a cancel took it over otherwise. */
function ownsSignIn(id: string): boolean {
  const signIn = accountsStore.get().signIn
  return signIn?.phase === "waiting" && signIn.login.id === id
}

/** The "Added" toast offers choosing the account, which is stale once it was chosen anywhere. */
function addedToast(key: string): string {
  return `account-added:${key}`
}

export const accounts = {
  /** Load the list and fan out usage reads; recent loads are reused. */
  load(force = false) {
    if (!hasBridge()) return
    const { loadedAt } = accountsStore.get()
    if (!force && loadedAt && Date.now() - loadedAt < STALE_MS) return
    void accounts.reload()
  },

  /** Read the list now; resolves once it, or its failure, is on screen. */
  async reload(provider?: string, changedName?: string) {
    const harness = accountsStore.get().loadedAt === undefined ? undefined : provider
    const read = ++catalogRead
    if (harness) scopedReads.set(harness, read)
    else {
      fullRead = read
      scopedReads.clear()
      accountsStore.set({ loadedAt: Date.now() })
    }
    const current = (id: string) => (scopedReads.get(id) ?? fullRead) === read
    try {
      const catalog = await quietly("accounts", () => getMako().accounts(harness))
      if (harness ? !current(harness) : fullRead !== read) return
      // A peer edit can beat a complete list. Replace only the providers this read still owns.
      const state = accountsStore.get()
      const incoming = catalog.accounts.filter(entry => current(entry.harness))
      const listed = incoming.filter(canReadUsage)
      const byKey = new Map(listed.map(entry => [usageKey(entry.harness, entry.name), entry]))
      const previous = new Map(state.accounts.filter(entry => current(entry.harness)).map(entry => [usageKey(entry.harness, entry.name), entry]))
      // Clear a previous principal's reading before publishing a new account under the same name.
      for (const [key, old] of previous) {
        const account = byKey.get(key)
        if (!account || old.identity !== account.identity || old.email !== account.email || old.portableIdentity !== account.portableIdentity) forgetReading(key)
      }
      accountsStore.set({
        ...(!harness && { providers: catalog.providers }),
        accounts: [...state.accounts.filter(entry => !current(entry.harness)), ...incoming],
      })
      for (const [key, account] of byKey) {
        if (!harness || (changedName ? account.name === changedName : account.active) || !previous.has(key) || !accountsStore.get().usage[key]) readUsage(account)
      }
    } catch (error) {
      if (harness ? !current(harness) : fullRead !== read) return
      accountsStore.set({ loadedAt: undefined })
      console.warn(`Accounts went unread ${JSON.stringify({ error: errorMessage({ error }) })}`)
    }
  },

  changed(harness?: string, name?: string) {
    if (!hasBridge() || (accountsStore.get().loadedAt === undefined && !accountsStore.get().accounts.length)) return
    if (harness && name) forgetReading(usageKey(harness, name))
    void accounts.reload(harness, name)
  },

  cooldownChanged(harness: string, name: string) {
    if (hasBridge() && accountsStore.get().accounts.some(entry => entry.harness === harness && entry.name === name && canReadUsage(entry)))
      readCooldowns(harness, name)
  },

  /** The host found another account with room while the one in use is near its limit, or was refused on it. */
  offered(offer: AccountLimitOffer) {
    accountsStore.set((state) => ({ limitOffers: { ...state.limitOffers, [offer.harness]: offer } }))
  },

  /**
   * Mako spent `name`'s reset by itself at a limit that would have held work for hours (Settings › Usage): said once,
   * with the wait it saved, since a reset is the person's to know about. Its new reading comes as any other.
   */
  autoReset(harness: string, name: string, reset: string, until: number | null) {
    const account = accountsStore.get().accounts.find((entry) => entry.harness === harness && entry.name === name)
    const provider = accountsStore.get().providers.find((entry) => entry.provider === harness)?.label ?? harness
    const who = account ? accountIdentity(account) : provider
    const saved = until !== null ? ` instead of waiting until ${resetWords(until, Date.now())}` : ""
    toast(`Used a ${reset.toLowerCase()} on ${who}`, {
      duration: ACTION_TOAST_MS,
      description: `${provider} hit its limit, so its work goes on now${saved}.`,
      action: { label: "Settings", onClick: () => openSettings("usage") },
    })
    // The limit's offer to switch is moot now: the account has its room back.
    accounts.declineOffer(harness)
  },

  /** Not now: the offer goes until the host makes the next one. */
  declineOffer(harness: string) {
    accountsStore.set((state) => {
      if (!state.limitOffers[harness]) return {}
      const limitOffers = { ...state.limitOffers }
      delete limitOffers[harness]
      return { limitOffers }
    })
  },

  /** A live session reported its account's limits; no request needed. */
  observed(harness: AccountProvider, name: string, usage: AccountUsage) {
    const state = accountsStore.get()
    if (!state.accounts.some((entry) => entry.harness === harness && entry.name === name && canReadUsage(entry))) return
    if (!setUsage(harness, name, usage)) return
    probes.delete(usageKey(harness, name))
    readCooldowns(harness, name)
  },

  /**
   * A turn on `harness` ended: read the accounts it could have spent from
   * again. Only once something has asked for accounts, so a desk that never
   * opens them never polls providers for them.
   */
  spent(harness: AccountProvider, name?: string) {
    if (!hasBridge() || accountsStore.get().loadedAt === undefined) return
    for (const account of accountsStore.get().accounts) {
      if (account.harness !== harness || (name && account.name !== name)) continue
      readUsage(account)
    }
  },

  /** Check access for a key before it's kept: the models it reaches, as its provider lists them. Nothing is saved. */
  async checkKey(harness: AccountHarness, key: string) {
    return await getMako().checkAccountKey(harness, key)
  },

  async addKey(harness: AccountHarness, key: string) {
    await getMako().addAccountKey(harness, key)
    void accounts.reload(harness)
    await providers.refreshAccount(harness)
  },

  async select(harness: AccountHarness, name: string) {
    const key = usageKey(harness, name)
    if (accountsStore.get().busy) return
    accountsStore.set({ busy: key })
    try {
      await getMako().selectAccount(harness, name === "default" ? null : name)
      accountsStore.set((state) => ({
        accounts: state.accounts.map((account) => account.harness === harness ? { ...account, active: account.name === name } : account),
      }))
      toast.dismiss(addedToast(key))
      accounts.declineOffer(harness)
      void accounts.reload(harness)
      void providers.refreshAccount(harness).catch(() => {})
      return true
    } catch (error) {
      toast.error("Account was not switched", {
        duration: ACTION_TOAST_MS,
        description: error instanceof Error ? error.message : String(error),
        action: {
          label: "Retry",
          onClick: () => void accounts.select(harness, name),
        },
      })
      return false
    } finally {
      accountsStore.set({ busy: undefined })
    }
  },

  /**
   * Spend a reset credit, after the user confirms: `option`, one of the reading's kinds, or the provider's next. One
   * attempt id per confirmation: retrying a lost answer repeats it and spends nothing more. Held work on the account
   * goes as soon as the host hears the reset.
   */
  async useReset(harness: AccountProvider, name: string, label: string, option?: ResetCreditOption, attempt?: string) {
    const key = usageKey(harness, name)
    if (accountsStore.get().resetting) return
    if (!attempt) {
      const confirmed = await confirmAction({
        title: option ? `Use a ${option.label.toLowerCase()}?` : "Use a reset credit?",
        body: `${option?.description ?? `This empties every ${label} limit on this account now.`} The reset is spent and can't be given back.`,
        confirm: "Use reset",
      })
      if (!confirmed) return
    }
    const id = attempt ?? crypto.randomUUID()
    accountsStore.set({ resetting: key })
    try {
      const outcome = await getMako().useResetCredit(harness, name, id, option?.id || undefined)
      if (outcome === "reset") toast.success(`${label} limits reset`, { duration: ACTION_TOAST_MS, description: "Work waiting on this account goes on now." })
      else if (outcome === "nothing-to-reset")
        toast(`Nothing to reset`, { duration: ACTION_TOAST_MS, description: `${label} had no limit to empty, so the reset wasn't used.` })
      else if (outcome === "no-credit")
        toast.error("No resets left", { duration: ACTION_TOAST_MS })
      else if (outcome === "busy")
        toast(`${label} can't take a reset this minute`, {
          duration: ACTION_TOAST_MS,
          description: "Another reset may be going through. Nothing was used.",
          action: { label: "Try again", onClick: () => void accounts.useReset(harness, name, label, option, crypto.randomUUID()) },
        })
      else if (outcome === "changed")
        toast(`That reset is no longer on offer`, { duration: ACTION_TOAST_MS, description: "Nothing was used. The account's resets are read again." })
      else toast(`That reset was already used`, { duration: ACTION_TOAST_MS })
    } catch (error) {
      toast.error("The reset may not have gone through", {
        duration: ACTION_TOAST_MS,
        description: error instanceof Error ? error.message : String(error),
        action: { label: "Try again", onClick: () => void accounts.useReset(harness, name, label, option, id) },
      })
    } finally {
      accountsStore.set({ resetting: undefined })
      const account = accountsStore.get().accounts.find((entry) => entry.harness === harness && entry.name === name)
      if (account) readUsage(account)
    }
  },

  /**
   * Add an account, or sign the one `renew` names in again: the host starts
   * the provider's sign-in in the browser and this resolves when it
   * finishes, fails or is cancelled. Starting another replaces whichever
   * was waiting.
   */
  async signIn(harness: AccountHarness, renew?: string, kind?: AccountLoginKind) {
    const current = accountsStore.get().signIn
    if (current?.phase === "starting") return
    if (current?.phase === "waiting") void getMako().cancelAccountLogin(current.login.id).catch(() => {})
    const started: SignInTarget = { harness }
    if (renew !== undefined) started.renew = renew
    else if (kind) started.kind = kind
    const starting = { ...started, phase: "starting" } as const
    accountsStore.set({ signIn: starting, added: undefined, renewed: undefined })
    let login: AccountLogin
    try {
      login = started.kind ? await getMako().startAccountKindLogin(harness, started.kind) : await getMako().startAccountLogin(harness, renew)
    } catch (error) {
      if (accountsStore.get().signIn === starting)
        accountsStore.set({ signIn: { ...started, phase: "failed", message: error instanceof Error ? error.message : String(error) } })
      return
    }
    const now = accountsStore.get().signIn
    if (now !== starting) {
      // Cancelled while the sign-in was opening.
      void getMako().cancelAccountLogin(login.id).catch(() => {})
      return
    }
    accountsStore.set({ signIn: { ...started, phase: "waiting", login, codeSent: false } })
    if (login.openPage && login.url) void desktop.openUrl(login.url)
    let result: AccountLoginResult
    try {
      result = await getMako().waitAccountLogin(login.id)
    } catch (error) {
      if (ownsSignIn(login.id))
        accountsStore.set({ signIn: { ...started, phase: "failed", message: error instanceof Error ? error.message : String(error) } })
      return
    }
    if (!ownsSignIn(login.id)) return
    if (result.status === "cancelled") {
      accountsStore.set({ signIn: undefined })
      return
    }
    // The card gives way to the account's row only once the row shows the new
    // login; a reading from before it would still say signed out.
    const signedInKey = usageKey(harness, result.name)
    forgetReading(signedInKey)
    await accounts.reload(harness, result.name)
    if (!ownsSignIn(login.id)) return
    accountsStore.set({ signIn: undefined })
    void providers.refreshAccount(harness)
    if (result.status === "renewed") {
      accountsStore.set({ renewed: usageKey(harness, result.name) })
      if (result.previousEmail)
        toast(`Now signed in as ${result.email ?? "another account"}`, {
          duration: ACTION_TOAST_MS,
          description: `This login was ${result.previousEmail}. New sessions that use it run as ${result.email ?? "the new account"}.`,
        })
      else toast.success(`Signed in again${result.email ? ` as ${result.email}` : ""}`, { duration: ACTION_TOAST_MS })
      return
    }
    if (result.status === "duplicate") {
      const existing = accountsStore.get().accounts.find(
        (account) => account.harness === harness && account.name === result.name
      )
      const title = `${result.email ?? "That account"} is already added`
      const description = "Sign in with a different account to add another."
      if (existing && !existing.active)
        toast(title, {
          duration: ACTION_TOAST_MS,
          description,
          action: { label: "Use for new Threads", onClick: () => void accounts.select(harness, result.name) },
        })
      else toast(title, { description })
      return
    }
    accountsStore.set({ added: usageKey(harness, result.name) })
    const added = accountsStore.get().accounts.find((account) => account.harness === harness && account.name === result.name)
    toast.success(`Added ${result.email ?? added?.label ?? "the account"}`, {
      id: addedToast(usageKey(harness, result.name)),
      duration: ACTION_TOAST_MS,
      description: "Choose the default for new Threads. To move an existing Thread, choose its account beside the model.",
      action: { label: "Use for new Threads", onClick: () => void accounts.select(harness, result.name) },
    })
  },

  /** Paste the code a sign-in page showed instead of returning to the app. */
  async submitSignInCode(code: string) {
    const signIn = accountsStore.get().signIn
    if (signIn?.phase !== "waiting") return false
    try {
      await getMako().submitAccountLoginCode(signIn.login.id, code)
    } catch (error) {
      toast.error("The code wasn't sent", {
        duration: ACTION_TOAST_MS,
        description: error instanceof Error ? error.message : String(error),
        action: { label: "Try again", onClick: () => void accounts.submitSignInCode(code) },
      })
      return false
    }
    if (ownsSignIn(signIn.login.id)) accountsStore.set({ signIn: { ...signIn, codeSent: true } })
    return true
  },

  openSignInPage() {
    const signIn = accountsStore.get().signIn
    if (signIn?.phase === "waiting" && signIn.login.url) void desktop.openUrl(signIn.login.url)
  },

  /** For signing in from another browser or a private window, where a different account is signed in on the web. */
  async copySignInLink() {
    const signIn = accountsStore.get().signIn
    if (signIn?.phase !== "waiting" || !signIn.login.url) return
    try {
      await navigator.clipboard.writeText(signIn.login.url)
      toast("Sign-in link copied", {
        duration: ACTION_TOAST_MS,
        description: "Open it in the browser or private window where you'll sign in.",
      })
    } catch {
      toast.error("The link couldn't be copied", { duration: ACTION_TOAST_MS })
    }
  },

  /** Stop waiting; the host removes the half-made profile. */
  cancelSignIn() {
    const signIn = accountsStore.get().signIn
    accountsStore.set({ signIn: undefined })
    if (signIn?.phase === "waiting") void getMako().cancelAccountLogin(signIn.login.id).catch(() => {})
  },

  /**
   * Ask with every session on the account named and what happens to it,
   * then remove. Work still running keeps the account until it ends; the
   * host finishes the removal then and says so through `removal`.
   */
  async remove(harness: AccountHarness, name: string) {
    const key = usageKey(harness, name)
    if (accountsStore.get().busy) return
    const { label, identity, selected } = describe(harness, name)
    let plan: AccountRemovalPlan
    try {
      plan = await getMako().accountRemovalPlan(harness, name)
    } catch (error) {
      removalFailed(harness, name, error instanceof Error ? error.message : String(error))
      return
    }
    if (!await confirmAction(removalConfirmation(label, identity, selected, plan))) return
    accountsStore.set({ busy: key, busyText: "Removing…" })
    try {
      const outcome = await getMako().removeAccount(harness, name)
      void accounts.reload(harness)
      await providers.refreshAccount(harness)
      if (outcome.status === "pending") removalPending(harness, name, identity)
      else removed(label, outcome)
    } catch (error) {
      removalFailed(harness, name, error instanceof Error ? error.message : String(error))
    } finally {
      accountsStore.set({ busy: undefined, busyText: undefined })
    }
  },

  /** Withdraw a removal that waits for work on the account. */
  async keep(harness: AccountHarness, name: string) {
    const key = usageKey(harness, name)
    if (accountsStore.get().busy) return
    accountsStore.set({ busy: key, busyText: "Keeping…" })
    try {
      if (!await getMako().keepAccount(harness, name))
        toast("It was already removed", { duration: ACTION_TOAST_MS })
      void accounts.reload(harness)
    } catch (error) {
      toast.error("Account was not kept", {
        duration: ACTION_TOAST_MS,
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      accountsStore.set({ busy: undefined, busyText: undefined })
    }
  },

  /** A removal changed on the host: it began waiting, finished, failed or was withdrawn, maybe from another window. */
  removal(harness: AccountHarness, name: string, event: AccountRemovalEvent) {
    const { label, identity } = describe(harness, name)
    void accounts.reload(harness)
    if (event.status === "removed") {
      void providers.refreshAccount(harness)
      toast(`Removed ${identity}`, { duration: ACTION_TOAST_MS, description: "The work using it has finished." })
      removed(label, event)
    } else if (event.status === "failed") removalFailed(harness, name, event.message)
  },
}

function describe(harness: AccountHarness, name: string) {
  const { accounts: listed, providers: known } = accountsStore.get()
  const account = listed.find((entry) => entry.harness === harness && entry.name === name)
  const selected = listed.find((entry) => entry.harness === harness && entry.active)
  return {
    label: known.find((entry) => entry.provider === harness)?.label ?? harness,
    identity: account ? accountIdentity(account) : "this account",
    selected: selected ? accountIdentity(selected) : "the selected account",
  }
}

function removed(label: string, removal: AccountRemoval) {
  const { stillValid } = removal
  if (!stillValid) return
  const notice = removalNotice(label, stillValid)
  toast.warning(notice.title, {
    duration: ACTION_TOAST_MS,
    description: notice.description,
    action: { label: "Open API keys", onClick: () => void desktop.openUrl(stillValid.manageUrl) },
  })
}

function removalPending(harness: AccountHarness, name: string, identity: string) {
  toast(`${identity} is removed when its work ends`, {
    duration: ACTION_TOAST_MS,
    description: "Sessions using it finish what they're doing first. Until then it can't be selected.",
    action: { label: "Keep it", onClick: () => void accounts.keep(harness, name) },
  })
}

function removalFailed(harness: AccountHarness, name: string, message: string) {
  toast.error("Account was not removed", {
    duration: ACTION_TOAST_MS,
    description: message,
    action: { label: "Retry", onClick: () => void accounts.remove(harness, name) },
  })
}
