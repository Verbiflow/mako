import { autoResetFor } from "../contracts/reset-credits.js"
import { scopeCovers } from "../contracts/limit-cooldown.js"
import { FIN_LOGIN_PREFIX, finLoginName } from "../contracts/fin-tuning.js"
import { AccountRenewals } from "./account-renewals.js"
import { listConnectionModels } from "./model-connections.js"
import { hostFetch } from "../base/host-fetch.js"
import type { ConnectionModel } from "../contracts/model-connections.js"
import { apiKeyAccountName, isApiKeyAccount } from "./api-key-accounts.js"
import { HostFailureError } from "../contracts/provider-failure.js"
/**
 * Several accounts per harness, one machine.
 *
 * Selectable adapters route isolated credential homes through their native
 * environment. The default account is the CLI's ordinary login, the same one
 * a terminal uses, whatever config-dir or token overrides the shell exported.
 * Other accounts are Mako-owned profiles signed into directly. Importing an
 * existing login remains available, but a copied OAuth login can refresh
 * independently.
 *
 * Managed profiles retain their original settings/store home. Sessions and
 * compatible tools remain shared; credential files and auth-storage policy
 * stay private. An adapter declares native sign-in support and returns a
 * secret-free command for its runtime. Native credential formats, OS stores
 * and profile preparation belong to that adapter, never this facade.
 *
 * Usage comes from the providers' own endpoints: Claude's OAuth usage API,
 * ChatGPT's backend usage API for Codex and OpenCode, Cursor's dashboard
 * service, Grok's ACP billing method and Devin's seat status. Each reports
 * whatever windows its plan has — five hours, a day, a week, a month — so
 * usage is a list, never a fixed pair. A stale token is a classified state,
 * not an error toast. Native refresh remains the provider's responsibility;
 * a stale token does not establish that a later refresh will succeed.
 *
 * Provider-specific parsing, capture, environment, and usage live in the
 * independent account capability registry. `HarnessAccounts` is what IPC,
 * admission and the process launchers ask.
 */

import { sealedHost } from "../base/sealed-host.js"
import { sealedRefusal, type ModelEndpoint } from "./sealed-launch.js"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { readdir, rm } from "node:fs/promises"
import { join } from "node:path"
import type { ProviderBinding } from "../contracts/conversation-control.js"
import type {
  AccountCatalog,
  AccountLoginResult,
  AccountProviderInfo,
  AccountHarness,
  AccountRemovalEvent,
  AccountRemovalOutcome,
  AccountUsage,
  HarnessAccount,
  ResetCreditOutcome,
  SelectedAccount,
} from "../contracts/accounts.js"
import { accountIdentity, sameLogin, selectionOf } from "../contracts/accounts.js"
import type { MachineAccounts } from "./machine-accounts.js"
import { clearLoginPending, loginPending, readOptionalFile, type AccountRoot } from "./accounts-common.js"
import { childProcessEnv } from "../base/child-environment.js"
import type { LoginPath } from "../base/login-path.js"
import { z } from "zod"
import { publishFile } from "../base/published-files.js"
import type {
  AccountLoginLaunch,
  AccountLoginTarget,
  ProviderAccountCapability,
  SelectableAccountCapability,
} from "./account-capability.js"
import type { ProviderRegistry } from "./registry.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { deviceCredentialMatches, identifyDeviceLogins } from "./device-accounts.js"
import { AccountHolds, type AccountHold, type AccountHolder } from "./account-holds.js"
import { AccountUsageReadings } from "./account-usage-readings.js"
import type { UsageViewers } from "./usage-viewers.js"
import { AccountCooldowns } from "./account-cooldowns.js"
import type { HostJobs, JobDemand } from "../base/host-jobs.js"
import { bindingWindow, LIMIT_NEAR_PERCENT, limitOffer, USAGE_SHOWN_MS, spentUntil, spentWindowName, unreadUsage, windowsAt, type AccountLimitOffer, type HarnessLimit, type HarnessStanding } from "../contracts/account-usage.js"
import type { FallbackAccount } from "../contracts/fin-fallback.js"
import { CredentialRevisions } from "./credential-revisions.js"
import { AccountSignIns, SignInRecoveryWriteError, type VerifiedSignIn } from "./account-sign-ins.js"

/** Host-only, prepared once for an execution. Never serialize the environment. */
export interface AccountLaunch {
  env: NodeJS.ProcessEnv
  account: SelectedAccount
  /** `pinned`: the account one conversation runs on instead of the one selected (`launch`'s `account`). */
  selection: { kind: "selectable"; name: string | null; pinned?: true } | { kind: "observed" } | { kind: "unavailable" }
  /** Opaque configured-source equality. Host-only, never a native principal. */
  credential?: { name: string; revision: string }
  /** Keeps a Mako-kept account's credentials until the launched work ends. */
  hold?: AccountHold
  /** The saved keys lent to the launching Thread for this launch (`routeLaunches`), released when its work ends. */
  lent?: { release(): Promise<void> }
}

/** The Thread a launch is for, and the checkout it runs in: the borrower a key it takes is lent to. */
export interface LaunchingThread {
  thread: string
  repository: string
}

/** A launch's environment with the routes its harness takes, and how to release the keys they lent it. */
export interface RoutedEnv {
  env: NodeJS.ProcessEnv
  release?: () => Promise<void>
}

export class ExecutionAccountChanged extends HostFailureError {
  readonly reason: "selection" | "credentials"
  constructor(reason: "selection" | "credentials") {
    super("unknown", reason === "selection"
      ? "The selected account changed. Reconnect this agent before sending; no prompt was dispatched and existing work was preserved."
      : "The account credentials changed. Reconnect this agent before sending; no prompt was dispatched and existing work was preserved.")
    this.name = "ExecutionAccountChanged"
    this.reason = reason
  }
}

/** The native process reported a different identity than the account it was launched with. */
export class ExecutionIdentityMismatch extends HostFailureError {
  constructor(principal: string, expected: string) {
    super("wrong-account", `This agent is signed in as ${principal}, not ${expected}, the account this session started with. Nothing was sent. Sign ${expected} in again in Settings › Accounts, or choose the account it is signed in as.`)
    this.name = "ExecutionIdentityMismatch"
  }
}

const SUGGEST_THROTTLE_MS = 60 * 60 * 1000
/** How long a warning counts for a window with no reset to read: a day. */
const WARNED_UNREAD_RESET_MS = 24 * 60 * 60_000
const WarnedSchema = z.lazy(() => z.record(z.string(), z.number()))

/** What's kept of a provider's warnings: nothing, should it not read, which at worst warns once more. */
function readWarned(text: string | null): Record<string, number> {
  try { return WarnedSchema.parse(JSON.parse(text ?? "{}")) } catch { return {} }
}
/** How often a harness with one account is read for a warning: turns end far more often than a limit moves. */
const SOLE_ACCOUNT_READ_MS = 10 * 60_000
/** How often the watch for limits spent elsewhere looks for a harness that is due. */
const ELSEWHERE_TICK_MS = 60_000
/** The longest a failing read elsewhere waits before trying again. */
const ELSEWHERE_BACKOFF_MS = 60 * 60_000
/**
 * The longest one harness's read elsewhere, or for a usage surface someone looks at, is waited for. Past it the read
 * counts as failed (and backs off), so the job ends: one stuck in a Keychain ask nobody answered stayed open for good,
 * never ran again, and was named in every later hold of the host's thread as though it held it.
 */
const ELSEWHERE_READ_DEADLINE_MS = 30_000

/** `reading`, or a failed reading once `ms` pass without it: the read goes on, but nothing waits for it. */
async function withDeadline<T>(reading: Promise<T>, ms: number): Promise<T | Exclude<AccountUsage, { status: "ok" }>> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<Exclude<AccountUsage, { status: "ok" }>>((resolve) => {
    timer = setTimeout(() => resolve({ status: "error", detail: `No reading in ${ms / 1_000} s` }), ms)
    timer.unref()
  })
  try {
    return await Promise.race([reading, late])
  } finally {
    clearTimeout(timer)
  }
}

function removalMarker(root: AccountRoot, provider: string, name: string): string {
  root.dir(provider, name)
  return join(root.removing(provider), `${name}.json`)
}

const Removal = z.lazy(() => z.object({ withdrawal: z.string().optional() }))

async function withdrawalAt(marker: string): Promise<string | undefined> {
  const raw = await readOptionalFile(marker)
  return raw === null ? undefined : Removal.parse(JSON.parse(raw)).withdrawal
}

/** Names whose removal waits; a marker is the whole record, read the same by every host. */
async function removingNames(root: AccountRoot, provider: string): Promise<ReadonlySet<string>> {
  const files = await readdir(root.removing(provider)).catch(() => [])
  return new Set(files.filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -".json".length)))
}

function capabilitySelection(root: AccountRoot, capability: ProviderAccountCapability): Promise<string | null> {
  return capability.mode === "selectable" ? root.readSelection(capability.provider) : Promise.resolve(null)
}

function spentPercent(usage: AccountUsage): number | null {
  if (usage.status !== "ok") return null
  return bindingWindow(windowsAt(usage.windows, Date.now()))?.usedPercent ?? 0
}

/** Every harness's accounts as one host sees them: listing, sign-in, selection, removal, launch and usage. */
/**
 * The one account a harness's sessions run on, as its limits are read: the active one, or the only one. An observed
 * harness whose logins are all in use at once, one per model provider (OpenCode), has none: which login a session spends
 * is its model's provider, so reading the first login's limit would say another provider's. Its turn's own refusal is
 * what says a limit there.
 */
function inUse(capability: ProviderAccountCapability | undefined, accounts: readonly HarnessAccount[]): HarnessAccount | undefined {
  const active = accounts.filter((account) => account.active)
  if (capability?.mode === "observed" && active.length > 1) return undefined
  return active[0] ?? (accounts.length === 1 ? accounts[0] : undefined)
}

/** An account a run can use now: its credentials are there, it isn't signed out, and it isn't being removed. */
function usableAccount(account: HarnessAccount): boolean {
  return !account.missing && !account.signedOut && !account.removing
}

export class HarnessAccounts {
  /** Where this host keeps accounts, their selection and their leases. */
  readonly root: AccountRoot
  /** Which running work holds each account Mako keeps. */
  readonly holds: AccountHolds
  readonly renewals: AccountRenewals
  /** Each account's usage, read from its provider on demand. */
  readonly usage: AccountUsageReadings
  /** Each account's cooldown after its harness refused it on a limit, for every Thread on it (`docs/multiple-accounts.md`). */
  readonly cooldowns: AccountCooldowns
  private readonly signIns: AccountSignIns
  /** Credential revisions held a few seconds; every account change made here ends what it holds (`changing`). */
  private readonly revisions: CredentialRevisions
  /** The account changes asked for here and not yet over, by harness: the account each changes, null for the selection. */
  private readonly underWay = new Map<string, Set<{ account: string | null; all: boolean; done: Promise<void> }>>()
  /** Serializes identity mutations per provider so selecting and deleting cannot race. */
  private readonly mutations = new Map<string, Promise<unknown>>()
  private readonly catalogListeners = new Set<(harness: string, name?: string) => void>()
  private readonly removalListeners = new Set<(harness: string, name: string, event: AccountRemovalEvent) => void>()
  /** Hear each round of `watchShown` that read an account anew. */
  private readonly shownRoundListeners = new Set<() => void>()
  private readonly suggestedAt = new Map<string, number>()
  /** Where each harness's model is, which a sealed host reads before it starts one (`readsModelAt`). */
  private readonly modelEndpoints = new Map<string, ModelEndpoint>()
  /** Started by a test, a bench or a development world (`MAKO_SEALED=1`): its harnesses start only on a stand-in. */
  private readonly sealed = sealedHost()
  private readonly soleReadAt = new Map<string, number>()
  private gate: ((provider: string) => Promise<void>) | undefined
  private machine: MachineAccounts | undefined
  private route: ((provider: string, env: NodeJS.ProcessEnv, launching?: LaunchingThread) => Promise<RoutedEnv>) | undefined
  private runtime: ((provider: string, env: NodeJS.ProcessEnv, starting: boolean) => Promise<NodeJS.ProcessEnv>) | undefined
  private login: Pick<LoginPath, "fresh" | "merge"> | undefined
  private readonly capabilities: ProviderRegistry<ProviderAccountCapability>

  constructor(capabilities: ProviderRegistry<ProviderAccountCapability>, root: AccountRoot, revisions = new CredentialRevisions()) {
    this.capabilities = capabilities
    this.revisions = revisions
    this.root = root
    this.holds = new AccountHolds(root)
    this.renewals = new AccountRenewals(this, capabilities)
    this.usage = new AccountUsageReadings(capabilities)
    this.cooldowns = new AccountCooldowns(root, this.usage)
    this.signIns = new AccountSignIns(root)
    this.holds.onReleased((provider, name) => {
      // Released before this check, so a removal marked after it reads no hold.
      if (existsSync(removalMarker(root, provider, name))) void this.completeRemoval(provider, name)
    })
  }

  /* ------------------------------------------------------------ listing */

  /** No name means the selected login or the harness's own store changed. */
  onCatalogChange(listener: (harness: string, name?: string) => void): () => void {
    this.catalogListeners.add(listener)
    return () => this.catalogListeners.delete(listener)
  }

  catalogChanged(harness: string, name?: string): void {
    if (name) this.usage.forget(harness, name)
    for (const listener of this.catalogListeners) listener(harness, name)
  }

  async list(): Promise<HarnessAccount[]> {
    const lists = await Promise.all(this.capabilities.list().map((capability) => this.capabilityAccounts(capability, "catalog")))
    const accounts = lists.flat()
    this.usage.noteIdentities(accounts)
    return accounts
  }

  /** Whether `harness` has a sign-in here to run on: an active account it can use. */
  async signedIn(harness: string): Promise<boolean> {
    const capability = this.capabilities.get(harness)
    if (!capability) return false
    return (await this.capabilityAccounts(capability)).some((account) => account.active && usableAccount(account))
  }

  async finLoginName(harness: string, choice: string): Promise<string | undefined> {
    const capability = this.capabilities.get(harness)
    if (capability?.mode !== "selectable") return undefined
    const entries = await this.capabilityAccounts(capability, choice.startsWith(FIN_LOGIN_PREFIX) ? "fin" : undefined)
    const name = choice.startsWith(FIN_LOGIN_PREFIX) ? finLoginName(entries, choice) : choice
    return entries.some((entry) => entry.name === name && usableAccount(entry)) ? name : undefined
  }

  readonly pendingResets = new Map<string, Promise<void>>()
  private readonly spendingResets = new Map<string, number>()
  private accountGeneration = 0

  /** Automatic moves require positive plan evidence on both sides. A cooldown alone can be a throttle. */
  async verifyLimitAccount(harness: string, account: string, login: string, model: string, source: boolean, resets: boolean): Promise<(() => boolean) | undefined> {
    const generation = this.accountGeneration
    if (this.machine || isApiKeyAccount(account) || this.underWay.has(harness)) return
    if (await this.finLoginName(harness, login) !== account) return
    const key = `${harness}\0${account}`
    await this.pendingResets.get(key)
    if (this.spendingResets.has(key)) return
    // A display reading may be a last good result retained after a failed refresh.
    const before = this.usage.heldOf(harness, account)?.usage
    const usage = await this.usage.readShown(harness, account, 0)
    const cooldown = await this.cooldowns.holding(harness, account, model)
    if (usage?.status !== "ok" || usage === before) return
    const windows = usage.windows.filter(window => scopeCovers(window.scope, model))
    if (!windows.length || windows.some(window => !Number.isFinite(window.usedPercent) || window.overage)) return
    if (await this.finLoginName(harness, login) !== account) return
    const valid = () => {
      if (this.spendingResets.has(key) || this.pendingResets.has(key) || this.accountGeneration !== generation || this.underWay.has(harness) || this.usage.heldOf(harness, account)?.usage !== usage) return false
      const now = Date.now()
      if (windows.some(window => window.resetsAt !== null && window.resetsAt <= now)) return false
      const spent = spentUntil(usage, now, model)
      if (!source) return !spent && !cooldown
      return !!spent && !(resets && autoResetFor(usage, now, model))
    }
    return valid() ? valid : undefined
  }

  /** A move can pin the CLI login even when another account is selected. */
  async deviceAccountReady(harness: string, name: string): Promise<boolean> {
    const capability = this.capabilities.get(harness)
    return capability?.mode === "selectable" && (await this.capabilityAccounts(capability)).some((account) => account.name === name && usableAccount(account))
  }

  async catalog(harness?: string): Promise<AccountCatalog> {
    if (harness !== undefined) {
      const accounts = await this.harnessAccounts(harness, "catalog")
      this.usage.noteIdentities(accounts, harness)
      return { providers: [], accounts }
    }
    return {
      providers: this.capabilities.list().map((capability) => {
        const info: AccountProviderInfo = {
          provider: capability.provider,
          label: capability.label,
          mode: capability.mode,
          loginCommand: capability.loginCommand,
        }
        if (capability.mode === "selectable" && capability.nativeLogin) {
          if (!capability.requiresLoginKind) info.nativeLogin = true
          if (capability.loginKinds?.length) info.kinds = capability.loginKinds.map((kind) => ({ ...kind, fields: kind.fields.map((field) => ({ ...field })) }))
        }
        if (capability.mode === "selectable" && capability.addApiKey) info.apiKey = true
        if (capability.mode === "selectable" && capability.addApiKey && capability.keyModels) info.keyCheck = true
        if (capability.readOnlyReason) info.readOnlyReason = capability.readOnlyReason
        return info
      }),
      accounts: await this.list(),
    }
  }

  /** The harness's own name for its accounts, as Settings shows it. */
  label(harness: string): string {
    return this.capabilities.get(harness)?.label ?? harness
  }

  /* ------------------------------------------------------------ capture */

  /**
   * Capture the harness's *current* login as a named account.
   *
   * Sign into the other account with the CLI the ordinary way, capture, and
   * switch back — browser OAuth is a dance only the CLI itself can drive.
   */
  /**
   * Check access for a pasted key before it's kept: the models it reaches, as its provider lists them
   * (`keyModels`). Nothing is saved and no prompt is sent; a refusal says the key was refused.
   */
  async checkApiKey(harness: AccountHarness, entered: string, request: typeof fetch = hostFetch): Promise<{ models: ConnectionModel[]; truncated: boolean }> {
    const key = entered.trim()
    if (!key || key.length > 4096 || /\s/.test(key)) throw new Error("Paste an API key without spaces or line breaks.")
    const capability = this.selectable(harness)
    if (!capability.keyModels) throw new Error(`${capability.label} doesn't list a key's models.`)
    return listConnectionModels(request, capability.keyModels.url, key, undefined, capability.keyModels.auth)
  }

  async addApiKey(harness: AccountHarness, entered: string): Promise<void> {
    const key = entered.trim()
    if (!key || key.length > 4096 || /\s/.test(key)) throw new Error("Paste an API key without spaces or line breaks.")
    const capability = this.selectable(harness)
    const save = capability.addApiKey
    if (!save) throw new Error(`${capability.label} does not accept API keys here.`)
    const name = apiKeyAccountName()
    await this.changing(harness, null, async () => {
      await save(name, key)
      try { await this.root.writeSelection(harness, name) }
      catch (error) { await capability.removeAccount(name); throw error }
    })
    this.catalogChanged(harness, name)
  }

  async capture(harness: AccountHarness, name: string): Promise<void> {
    await this.changing(harness, name, async () => {
      const capability = this.selectable(harness)
      if (!capability.captureAccount)
        throw new Error(`${capability.label} logins can't be copied. Add the account by signing in.`)
      await capability.captureAccount(name)
    })
    this.catalogChanged(harness, name)
  }

  /* ------------------------------------------------------------ removal */

  /**
   * Removing an account never pulls credentials from under running work.
   *
   * With nothing holding it, the account goes at once. Otherwise a marker
   * records the request: the account can't be selected or signed in again,
   * idle sessions on it let go now and busy ones when their work ends, and the
   * last holder to let go — in this Mako or another sharing its account root — finishes
   * the removal. A marker left by a quit finishes at the next start. Keep
   * withdraws it.
   */
  onRemoval(listener: (harness: string, name: string, event: AccountRemovalEvent) => void): () => void {
    this.removalListeners.add(listener)
    return () => this.removalListeners.delete(listener)
  }

  async remove(harness: AccountHarness, name: string): Promise<AccountRemovalOutcome> {
    const outcome = await this.changing(harness, name, async (): Promise<AccountRemovalOutcome> => {
      const capability = this.selectable(harness)
      if (await withdrawalAt(removalMarker(this.root, harness, name))) return { status: "pending" }
      // Removing credentials must never choose a different paying identity.
      // The user first selects another saved account or explicitly selects the
      // CLI login. Refusing also preserves selection if native deletion fails.
      if ((await this.root.readSelection(harness)) === name)
        throw new Error("This account is selected. Choose another account before removing it.")
      // The marker goes before holds are read: a holder letting go meanwhile
      // either finds it and finishes the removal, or is already gone below.
      const marker = removalMarker(this.root, harness, name)
      await publishFile(marker, JSON.stringify({ version: 1, requestedAt: new Date().toISOString() }), { mode: 0o600, dirMode: 0o700 })
      this.usage.scoped.forget(`${harness}:${name}`)
      if (await this.held(harness, name)) return { status: "pending" }
      return this.finishRemoval(capability, name)
    })
    if (outcome.status === "pending") {
      hostLog("accounts", "removal waits for work on the account", { harness, holders: this.holds.holders(harness, name).length })
      this.reportRemoval(harness, name, outcome)
    }
    if (outcome.status === "removed") this.catalogChanged(harness, name)
    return outcome
  }

  /** Called under the provider lease. A withdrawal also applies to the selected name, without changing selection. */
  async withdrawImport(capability: SelectableAccountCapability, name: string, withdrawal: string): Promise<boolean> {
    const provider = capability.provider
    const marker = removalMarker(this.root, provider, name)
    const pending = await withdrawalAt(marker)
    if (!pending) await publishFile(marker, JSON.stringify({ version: 1, withdrawal }), { mode: 0o600, dirMode: 0o700 })
    this.usage.scoped.forget(`${provider}:${name}`)
    if (await this.held(provider, name)) return !pending
    if (pending && pending !== withdrawal) return false
    await this.finishRemoval(capability, name, true)
    return true
  }

  /** Removals a quit left waiting finish now if nothing else holds them. */
  async completePendingRemovals(): Promise<void> {
    const providers = await readdir(this.root.removing()).catch(() => [])
    await Promise.all(providers.map(async (provider) => {
      for (const name of await removingNames(this.root, provider)) await this.completeRemoval(provider, name)
    }))
  }

  /** Withdraw a pending removal. False when it already finished. */
  async keep(harness: AccountHarness, name: string): Promise<boolean> {
    const kept = await this.changing(harness, name, async () => {
      const marker = removalMarker(this.root, harness, name)
      if (!existsSync(marker) || await withdrawalAt(marker)) return false
      await rm(marker, { force: true })
      return true
    })
    if (kept) this.reportRemoval(harness, name, { status: "kept" })
    return kept
  }

  /** Whether a removal waits on this account. */
  removalPending(provider: string, name: string): boolean {
    return existsSync(removalMarker(this.root, provider, name))
  }

  /** Who holds the account now, for the confirmation; this host's holders and whether another host has any. */
  async removalHolders(harness: AccountHarness, name: string): Promise<{ holders: AccountHolder[]; elsewhere: boolean }> {
    this.root.dir(harness, name)
    return { holders: this.holds.holders(harness, name), elsewhere: await this.holds.heldElsewhere(harness, name) }
  }

  /* ------------------------------------------------------------ sign-in */

  /**
   * Prepare one native sign-in without copying or changing any other login:
   * a new empty profile, or an account Mako keeps whose login expired.
   * Profiles left by an abandoned sign-in go first; the caller runs one
   * sign-in per provider at a time.
   */
  async prepareLogin(harness: AccountHarness, target: AccountLoginTarget): Promise<{ launch: AccountLoginLaunch; previousEmail?: string }> {
    if (isApiKeyAccount(target.name)) throw new Error("Add a new API key to change credentials.")
    if (target.kind && (target.renew || !this.nativeLogin(harness).loginKinds?.some((kind) => kind.id === target.kind?.id)))
      throw new Error(`${this.label(harness)} doesn't sign in that way.`)
    if (target.renew && isApiKeyAccount(target.name)) throw new Error("Add a new API key in Settings to replace this one.")
    return this.changing(harness, target.name, async () => {
      const capability = this.nativeLogin(harness)
      if (capability.requiresLoginKind && !target.kind) throw new Error("Choose a provider to add an account in Settings.")
      const root = this.root.provider(harness)
      for (const entry of await readdir(root).catch(() => []))
        if (!entry.startsWith(".") && entry !== target.name && loginPending(join(root, entry)))
          await capability.removeAccount(entry)
      if (!target.renew) return { launch: await capability.prepareAccountLogin(target) }
      this.refuseRemoving(harness, target.name)
      const listed = await capability.listAccounts(await this.root.readSelection(harness))
      const account = listed.find((entry) => entry.name === target.name && entry.source === "mako" && !entry.missing)
      if (!account) throw new Error("That account isn't one Mako keeps. Refresh to see your accounts.")
      const launch = await capability.prepareAccountLogin(target)
      return account.email === undefined ? { launch } : { launch, previousEmail: account.email }
    })
  }

  /**
   * Whether the sign-in has landed in the profile yet, for a CLI that keeps
   * running after it succeeds. Changes nothing until it has.
   */
  async loginLanded(harness: AccountHarness, target: AccountLoginTarget): Promise<boolean> {
    const capability = this.nativeLogin(harness)
    const confirm = capability.confirmAccountLogin?.bind(capability)
    if (!confirm) return false
    return this.changing(harness, target.name, () => confirm(target).then(() => true, () => false))
  }

  /**
   * The native sign-in finished: prove the profile is signed in, then list it.
   * A new login Mako already has is discarded and named instead, so signing in
   * twice as one person never makes two rows that spend the same plan. An
   * account signed in again keeps its name and says if it is someone else now.
   */
  async finishLogin(
    harness: AccountHarness,
    target: AccountLoginTarget,
    options: { verify?: (env: NodeJS.ProcessEnv) => Promise<void>; confirmed?: boolean; previousEmail?: string }
  ): Promise<AccountLoginResult> {
    const { result, receipt } = await this.changing(harness, target.name, async () => {
      const result = await this.finishVerifiedLogin(harness, target, options)
      const verified = options.confirmed || options.verify !== undefined || this.nativeLogin(harness).confirmAccountLogin !== undefined
      let receipt: VerifiedSignIn | undefined
      if (verified && (result.status === "renewed" || result.status === "added")) {
        try { receipt = await this.signIns.keep(harness, result.name) }
        catch (error) { throw new SignInRecoveryWriteError({ error }) }
      }
      return { result, receipt }
    })
    // The account mutation is released before a resumed session tries to launch on it.
    if (result.status === "added" || result.status === "renewed") this.catalogChanged(harness, result.name)
    if (receipt) this.signIns.publish(receipt)
    return result
  }

  onSignedIn(listener: (receipt: VerifiedSignIn) => void): () => void { return this.signIns.onSignedIn(listener) }
  signInProof(harness: string, account: string): VerifiedSignIn | undefined { return this.signIns.proof(harness, account) }
  signInSequence(harness: string): number | undefined { return this.signIns.sequence(harness) }

  private async finishVerifiedLogin(
    harness: AccountHarness,
    target: AccountLoginTarget,
    options: { verify?: (env: NodeJS.ProcessEnv) => Promise<void>; confirmed?: boolean; previousEmail?: string }
  ): Promise<AccountLoginResult> {
    const capability = this.nativeLogin(harness)
    const { name } = target
    if (!options.confirmed) await capability.confirmAccountLogin?.(target)
    const env = await capability.accountEnv(name, childProcessEnv(process.env))
    await options.verify?.(env)
    if (!target.renew) await clearLoginPending(this.root.dir(harness, name))
    this.usage.forget(harness, name)
    const listed = await capability.listAccounts(await this.root.readSelection(harness))
    const landed = listed.find((account) => account.name === name)
    const email = landed?.email
    if (target.renew) {
      const result: AccountLoginResult = { status: "renewed", name }
      if (email !== undefined) result.email = email
      if (options.previousEmail !== undefined && email !== undefined && email !== options.previousEmail)
        result.previousEmail = options.previousEmail
      return result
    }
    // The same login, by the provider's own ids where both say them: a Team org under the email of a personal one is
    // another account, kept, where comparing emails took it for this one and deleted it.
    const existing = landed && listed.find(
      (account) => account.name !== name && !account.missing && sameLogin(account, landed)
    )
    if (existing) {
      const { stillValid } = await capability.removeAccount(name)
      if (stillValid) hostWarn("accounts", "A duplicate sign-in's key could not be revoked", { harness, reason: stillValid.reason })
      return { status: "duplicate" as const, name: existing.name, email }
    }
    return email === undefined ? { status: "added" as const, name } : { status: "added" as const, name, email }
  }

  /** A sign-in that will not finish leaves nothing behind; an account being signed in again keeps what it had. */
  async discardLogin(harness: AccountHarness, target: AccountLoginTarget): Promise<void> {
    await this.changing(harness, target.name, async () => {
      const capability = this.nativeLogin(harness)
      await capability.abandonAccountLogin?.(target)
      if (!target.renew) await capability.removeAccount(target.name)
    })
  }

  /* ------------------------------------------------------------ selection */

  /** `null` is the CLI's ordinary login, the one a terminal signs in to. */
  async select(harness: AccountHarness, name: string | null): Promise<void> {
    await this.changing(harness, null, async () => {
      const capability = this.selectable(harness)
      if (name !== null) {
        this.refuseRemoving(harness, name)
        await capability.accountEnv(name, childProcessEnv(process.env))
      }
      await this.root.writeSelection(harness, name)
    })
    this.catalogChanged(harness)
  }

  /**
   * The environment for spawning a provider CLI under the selected account.
   *
   * Applied by every spawn path — headless drivers, fresh continuations, ACP —
   * so "switch account" means every future run, not some of them. Providers
   * strip auth env vars that could override the chosen isolated credentials.
   * Providers without account support keep the default account and environment.
   */
  async env(provider: string, base: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
    return (await this.launch(provider, base, { trackCredential: false })).env
  }

  /**
   * The environment the account a binding ran on launches with, not the one
   * selected now, to find where its native session lives. Holds nothing. An
   * account that is gone or signed out falls back to the CLI's own, which
   * shares every harness's session store.
   */
  async bindingEnv(binding: ProviderBinding): Promise<NodeJS.ProcessEnv> {
    const base = childProcessEnv(process.env)
    const capability = this.capabilities.get(binding.provider)
    const account = binding.executionContext?.account
    if (!capability || account?.kind !== "configured" || !account.managed) return base
    return capability.accountEnv(account.name, base).catch(() => base)
  }

  /**
   * Takes again the held credential reads of `providers` (`CredentialRevisions.refresh`): asked by the host while a
   * conversation of one is warm, so its next message's admission finds a read that stands. Returns how many it began.
   */
  refreshCredentials(providers: ReadonlySet<string>): number {
    return this.revisions.refresh(providers)
  }

  /* ------------------------------------------------------------ launch */

  /** Where `provider`'s model is, as its definition reads it (`installHarness`). */
  readsModelAt(provider: string, endpoint: ModelEndpoint): void {
    this.modelEndpoints.set(provider, endpoint)
  }

  /**
   * Why a sealed host doesn't start `provider` with this launch, or nothing when it may (and always nothing when the
   * host isn't sealed): its model isn't on this computer, or it runs in the user's own home (its home or any harness's
   * folder there). The person's host isn't sealed, so this is one test of a field there.
   */
  sealedRefusal(provider: string, env: NodeJS.ProcessEnv, cwd: string | undefined): string | undefined {
    if (!this.sealed) return undefined
    return sealedRefusal(provider, this.modelEndpoints.get(provider), { env, ...(cwd !== undefined && { cwd }) })
  }

  /**
   * The check on every launch: a session's, a run's or a utility call's, which send a prompt, and a sign-in's, a model
   * list's or a profile's, which reach the account without one.
   */
  private assertSealed(provider: string, env: NodeJS.ProcessEnv, cwd: string | undefined): void {
    const refusal = this.sealedRefusal(provider, env, cwd)
    if (refusal) throw new Error(refusal)
  }

  /** The email Mako lists for an account, to compare with what its native process reports. */
  async principal(provider: string, name: string): Promise<string | undefined> {
    const capability = this.capabilities.get(provider)
    if (!capability) return undefined
    try {
      return (await capability.listAccounts(await capabilitySelection(this.root, capability))).find(account => account.name === name && !account.missing)?.email
    } catch {
      return undefined
    }
  }

  /** Resolve selection under the identity lease, then its launch environment between two reads of the credential
   * revision, which must agree. This is configured identity, not proof of the identity reported by native code.
   * A `holder` keeps the account from being removed until it releases the
   * launch's `hold`; work that outlives the call must pass one.
   */
  /**
   * What a harness's launch waits for first: after a wake, the sign-in Mako Cloud refreshed meanwhile, so a harness
   * never starts on a pair the cloud moved past. Reads that track no credential (the cloud's own sync) don't wait.
   */
  gateLaunches(gate: (provider: string) => Promise<void>): void {
    this.gate = gate
  }

  /** On a cloud machine: an account a launch is pinned to is the sign-in the machine was given by that name. */
  onMachine(machine: MachineAccounts): void {
    this.machine = machine
  }

  /**
   * What every launch's environment starts from: the person's login shell's `PATH` (`login-path.ts`), waited for while
   * it's read, so the commands its agent runs find what their terminal finds.
   */
  launchOnLoginPath(login: Pick<LoginPath, "fresh" | "merge">): void {
    this.login = login
  }

  /**
   * What every launch's environment goes through first: pointed at Mako's own copy of the harness (`PinnedBuilds.launch`),
   * on the Mac and on a cloud machine alike, so its sessions, discoveries and sign-ins all run that build. `starting`:
   * a session or run's launch, which waits for a download of the copy under way.
   */
  launchOwnCopies(runtime: (provider: string, env: NodeJS.ProcessEnv, starting: boolean) => Promise<NodeJS.ProcessEnv>): void {
    this.runtime = runtime
  }

  /**
   * What every launch's environment goes through last: the person's model routes, for a harness whose adapter takes
   * them. A launch for a Thread (`launching`) takes their keys under leases to it, which `release` ends.
   */
  routeLaunches(route: (provider: string, env: NodeJS.ProcessEnv, launching?: LaunchingThread) => Promise<RoutedEnv>): void {
    this.route = route
  }

  /**
   * `account` runs this launch on one of the harness's accounts instead of the one selected: a Fin moved off an
   * account at its limit (`contracts/fin-fallback.ts`). Only a selectable harness takes it. `readOnly`: the account is
   * read for its name and environment and nothing starts on it here (Tools reading a harness's MCP or skill config), so
   * a sealed host checks only what a reader then starts, at its spawn (`assertSealedSpawn`). Refused here, a Claude
   * Thread's prompt failed because OpenCode, which no one started, would have used a hosted model.
   */
  async launch(
    provider: string,
    base: NodeJS.ProcessEnv,
    options: { trackCredential?: boolean; holder?: AccountHolder; account?: string; thread?: LaunchingThread; cwd?: string; readOnly?: true } = {}
  ): Promise<AccountLaunch> {
    if (options.trackCredential !== false) await this.gate?.(provider)
    const child = childProcessEnv(base)
    if (this.login) {
      // Its agent's commands run on the person's PATH, read again once a profile has changed.
      await this.login.fresh()
      child.PATH = this.login.merge(child.PATH)
    }
    const env = this.runtime ? await this.runtime(provider, child, options.holder !== undefined) : child
    const capability = this.capabilities.get(provider)
    if (!capability) {
      const routed = await this.routed(provider, env, options.thread)
      try { if (!options.readOnly) this.assertSealed(provider, routed.env, options.cwd) } catch (error) {
        await routed.release?.().catch(() => undefined)
        throw error
      }
      return { env: routed.env, account: { name: "default" }, selection: { kind: "unavailable" }, ...(routed.release && { lent: { release: routed.release } }) }
    }
    const pinned = capability.mode === "selectable" && options.account !== undefined ? selectionOf(options.account) : undefined
    // On a cloud machine an account is the sign-in the machine was given by name, in the harness's own store: the
    // launch waits for it, or is held for it (`MachineAccounts`), and runs on that store. Never on another account.
    const onMachine = this.machine !== undefined && pinned !== undefined && pinned !== null
    if (onMachine) await this.machine!.pinned(provider, pinned, capability.label)
    // The lease covers only what must not race an account change in any host sharing this root: reading the selection
    // and taking the hold that keeps the account from being removed. Reading the credentials under it held every
    // other launch of the harness behind two Keychain reads.
    const select = async () => {
      const selection = pinned !== undefined ? pinned : await capabilitySelection(this.root, capability)
      if (selection) this.refuseRemoving(provider, selection)
      // The CLI's own login is never Mako's to remove; only kept accounts are held.
      const hold = options.holder && capability.mode === "selectable" && selection !== null ? this.holds.hold(provider, selection, options.holder) : undefined
      return { selection, hold }
    }
    const { selection, hold } = capability.mode === "selectable" ? await this.mutate(provider, select) : await select()
    let routed: RoutedEnv | undefined
    try {
      const name = selection ?? "default"
      const store = onMachine ? "default" : name
      const before = options.trackCredential === false ? undefined : await capability.credentialRevision(store, env, this.revisions.holder(provider))
      const accountEnv = await capability.accountEnv(onMachine ? null : selection, env)
      routed = isApiKeyAccount(name) ? { env: accountEnv } : await this.routed(provider, accountEnv, options.thread)
      const resolved = routed.env
      if (!options.readOnly) this.assertSealed(provider, resolved, options.cwd)
      const revision = options.trackCredential === false ? undefined : await capability.credentialRevision(store, env, this.revisions.holder(provider))
      if (before !== revision) throw new ExecutionAccountChanged("credentials")
      if (capability.mode === "selectable") this.machine?.confirm(provider, pinned ?? null, capability.label)
      const launch: AccountLaunch = { env: resolved, account: capability.selectedAccount(selection, resolved), selection: capability.mode === "selectable"
        ? { kind: "selectable" as const, name: selection, ...(pinned !== undefined && { pinned: true as const }) }
        : { kind: "observed" as const }, credential: revision === undefined ? undefined : { name: store, revision } }
      if (hold) launch.hold = hold
      if (routed.release) launch.lent = { release: routed.release }
      return launch
    } catch (error) {
      hold?.release()
      await routed?.release?.().catch(() => undefined)
      throw error
    }
  }

  /** `env` with the routes `provider` takes; a route that can't be applied never stops the launch. */
  private async routed(provider: string, env: NodeJS.ProcessEnv, launching?: LaunchingThread): Promise<RoutedEnv> {
    if (!this.route) return { env }
    try {
      return await this.route(provider, env, launching)
    } catch (error) {
      hostWarn("model-routes", "routes were not applied", { harness: provider, error: error instanceof Error ? error.message : String(error) })
      return { env }
    }
  }

  /** Linearizes new input against configured selection and credential revision.
   * Running work keeps its launch identity. Equality of the configured source
   * does not prove the principal reported by native code or OAuth refresh health.
   * `pinned` is the account the conversation runs on now instead of the selected one; a pin set or cleared since
   * the launch changes it as a selection would. */
  async assertLaunch(provider: string, launch: AccountLaunch, pinned?: string, approvedLogin?: string): Promise<void> {
    const capability = this.capabilities.get(provider)
    const wanted = pinned !== undefined && capability?.mode === "selectable" ? selectionOf(pinned) : undefined
    const selected = async () => launch.selection.kind !== "selectable" || (wanted !== undefined ? wanted : await this.root.readSelection(provider)) === launch.selection.name
    const account = launch.credential?.name ?? (launch.selection.kind === "selectable" ? launch.selection.name ?? "default" : "default")
    // A change Mako is making to this account, or to the selection this launch follows, is decided before the input
    // is: asked for and not yet finished, it would otherwise be read half made, and the input let out under the
    // account being switched away from. Nothing is decided on a read such a change began under.
    const changing = () => [...this.underWay.get(provider) ?? []].filter((change) => change.all || change.account === account || (change.account === null && wanted === undefined)).map((change) => change.done)
    for (;;) {
      const changes = changing()
      if (changes.length) {
        await Promise.all(changes)
        continue
      }
      if (!await selected()) throw new ExecutionAccountChanged("selection")
      if (approvedLogin !== undefined && (!approvedLogin.startsWith(FIN_LOGIN_PREFIX) || pinned !== launch.account.name ||
          pinned !== account || await this.finLoginName(provider, approvedLogin) !== pinned))
        throw new Error("The approved login changed. Choose an account to continue.")
      if (!launch.credential) break
      if (!capability || await capability.credentialRevision(launch.credential.name, launch.env, this.revisions.holder(provider)) !== launch.credential.revision)
        throw new ExecutionAccountChanged("credentials")
      if (!changing().length) break
    }
    // Read again last: a switch another Mako on this root made while the revision was read must not let this input
    // out under the account switched away from.
    if (!await selected()) throw new ExecutionAccountChanged("selection")
    if (launch.selection.kind === "selectable" && account !== "default" && this.removalPending(provider, account)) throw new ExecutionAccountChanged("credentials")
    if (capability) this.machine?.confirm(provider, wanted ?? null, capability.label)
  }

  /**
   * What a session paused on a sign-out is measured against: the account a
   * launch would use now, and an opaque source-equality hint for deliberate
   * Resume. Principal equality is not renewed authentication: automatic
   * recovery uses the separately verified sign-in receipt and sequence.
   */
  async signInState(provider: string, account: string): Promise<{ selected: string; credential: string }> {
    const capability = this.capabilities.get(provider)
    const selected = (capability && await capabilitySelection(this.root, capability)) ?? "default"
    const revision = await capability?.credentialRevision(account, childProcessEnv(process.env)).catch(() => undefined)
    return { selected, credential: createHash("sha256").update(`mako-sign-in\0${provider}\0${revision ?? ""}`).digest("hex").slice(0, 24) }
  }

  /* ------------------------------------------------------------ limits */

  /**
   * Another account to switch to, when the one in use is near its plan
   * limit or the harness just refused a turn on it, and another of the
   * harness's accounts has room (`limitOffer`). Never switches the selection
   * by itself: an account is money, and money moves are the user's to make.
   * A Fin goes on under another account only by their switch in Settings ›
   * Fins, and only that Fin's launches (`launch`'s `account`). A harness
   * with one account is warned of its limit with nothing to switch to, read
   * for it at most `SOLE_ACCOUNT_READ_MS` apart, and once per limit window
   * (`firstWarning`). Offers near a limit come at most once an hour per
   * harness, since a nag repeated is a nag ignored; a refused turn always asks.
   */
  async limitOffer(harness: string, refused = false, name?: string): Promise<AccountLimitOffer | null> {
    if (this.capabilities.get(harness)?.mode !== "selectable") return null
    if (!refused && Date.now() - (this.suggestedAt.get(harness) ?? 0) < SUGGEST_THROTTLE_MS) return null
    const accounts = (await this.harnessAccounts(harness)).filter((account) => !account.missing && !account.removing)
    const active = accounts.find((account) => name ? account.name === name : account.active)
    if (!active || (refused && accounts.length < 2)) return null
    if (accounts.length < 2) {
      if (Date.now() - (this.soleReadAt.get(harness) ?? 0) < SOLE_ACCOUNT_READ_MS) return null
      this.soleReadAt.set(harness, Date.now())
    }
    // The account in use first: only one near its limit, or refused, is worth reading the others for.
    const usage = await this.usage.read(harness, active.name)
    if (!refused && (spentPercent(usage) ?? 0) < LIMIT_NEAR_PERCENT) return null
    const readings = []
    for (const account of accounts)
      readings.push({ ...account, active: account === active, usage: account === active ? usage : await this.usage.read(harness, account.name) })
    const offer = limitOffer(harness, readings, Date.now(), refused)
    if (offer && !refused) this.suggestedAt.set(harness, Date.now())
    if (offer && !refused && !offer.to && !await this.firstWarning(offer)) return null
    return offer
  }

  /**
   * Whether a warning with nothing to offer is the first for its account's limit window, kept on disk since another
   * host, or this one rebuilt, reads the same 96% and has nothing new to say. A reset that drifts between reads is the
   * same window; once it has passed the next is news.
   */
  private async firstWarning(offer: AccountLimitOffer): Promise<boolean> {
    const window = offer.from.window
    const key = `${offer.from.name}:${window?.windowMinutes ?? 0}:${window?.scope ?? ""}`
    const now = Date.now()
    const path = this.root.warned(offer.harness)
    const warned = Object.fromEntries(Object.entries(readWarned(await readOptionalFile(path).catch(() => null))).filter(([, until]) => until > now))
    if (warned[key] !== undefined) return false
    warned[key] = window?.resetsAt && window.resetsAt > now ? window.resetsAt : now + WARNED_UNREAD_RESET_MS
    try {
      await publishFile(path, JSON.stringify(warned))
    } catch (error) {
      hostWarn("accounts", "a limit's warning wasn't kept; it may come again", { harness: offer.harness, error: error instanceof Error ? error.message : String(error) })
    }
    return true
  }

  /** Whether the harness's accounts can spend a reset credit (`useResetCredit`). */
  spendsResets(harness: string): boolean {
    return this.capabilities.get(harness)?.useResetCredit !== undefined
  }

  /**
   * Spend one of `name`'s reset credits (`AccountUsageReadings.useResetCredit`): `credit`, a reading's option, or the
   * provider's next. One that reset the account, now or on an earlier try of the same attempt, gives it its room back:
   * its cooldowns end and what waits on it goes at once (`AccountCooldowns.restored`), not at the limit's own reset.
   */
  async useResetCredit(harness: string, name: string, attempt: string, credit?: string): Promise<ResetCreditOutcome> {
    // Fence a click immediately, including when automatic resets are off. Overlapping attempts
    // keep the fence until the last answer has invalidated the old usage reading.
    const key = `${harness}\0${name}`
    this.spendingResets.set(key, (this.spendingResets.get(key) ?? 0) + 1)
    try {
      const outcome = await this.usage.useResetCredit(harness, name, attempt, credit)
      if (outcome === "reset" || outcome === "already-used") await this.cooldowns.restored(harness, name)
      return outcome
    } finally {
      const left = this.spendingResets.get(key)! - 1
      if (left) this.spendingResets.set(key, left)
      else this.spendingResets.delete(key)
    }
  }

  /**
   * The harness's account in use when it's at its limit now, with when it resets and another of the harness's
   * accounts with room, or null: what a Fin's start reads before it runs there. A harness Mako reads no limits for,
   * or an account whose reading failed, reads as having room. `model`: the one the work runs on, whose own capped
   * window (Claude's weekly Opus) counts too (`spentUntil`).
   */
  async limited(harness: string, model?: string): Promise<HarnessLimit | null> {
    const accounts = (await this.harnessAccounts(harness)).filter((account) => !account.missing && !account.removing)
    const active = inUse(this.capabilities.get(harness), accounts)
    if (!active) return null
    const now = Date.now()
    const usage = await this.usage.read(harness, active.name)
    const spent = spentUntil(usage, now, model) ?? await this.cooledDown(harness, active.name, model, now)
    if (!spent) return null
    const readings = []
    for (const account of accounts)
      readings.push({ ...account, active: account === active, usage: account === active ? usage : await this.usage.read(harness, account.name) })
    const offer = accounts.length > 1 ? limitOffer(harness, readings, now, true) : null
    return { account: accountIdentity(active), until: spent.until, ...(offer?.to && { instead: accountIdentity(offer.to) }) }
  }

  /**
   * The harness's account in use (or `account`, the one a conversation is pinned to) as memory holds it: its name, how
   * it's billed and its last good reading of limits. Reads the selection's file and nothing else: no account is read
   * for it, so an account whose usage was never read here has no `usage`. An API key is billed by the token; an
   * account whose provider reports plan windows, by its plan.
   */
  async heldStanding(harness: string, account?: string): Promise<HarnessStanding> {
    const capability = this.capabilities.get(harness)
    if (!capability) return { route: "unknown" }
    const name = account ?? (await capabilitySelection(this.root, capability).catch(() => null)) ?? "default"
    if (isApiKeyAccount(name)) return { account: this.usage.heldOf(harness, name)?.identity || "an API key", route: "api" }
    const held = this.usage.heldOf(harness, name)
    const label = held?.identity || (name === "default" ? undefined : name)
    const route = held && (held.usage.windows.length || held.usage.plan) ? "subscription" : "unknown"
    return { ...(label && { account: label }), route, ...(held && { usage: held.usage }) }
  }

  /**
   * Each of the harness's accounts as a Fin's fallback order reads them (`fallbackOrder`), in the order Settings ›
   * Agents lists them: which is in use, which is at its limit and until when, and which can't be read or started on.
   * The account in use (or `on`) is read first and the others only when it is at its limit or `all` asks, so a start
   * with room reads one account. An account whose reading failed is unread, never taken as having room; one with no
   * plan to read (an API key, `unreadUsage`) has room. `model`: the work's, whose own capped window counts too.
   */
  async standing(harness: string, on?: string, all = false, model?: string): Promise<FallbackAccount[]> {
    const capability = this.capabilities.get(harness)
    if (!capability) return []
    const accounts = (await this.harnessAccounts(harness)).filter((account) => !account.missing)
    const active = inUse(capability, accounts)
    const from = accounts.find((account) => account.name === on) ?? active
    const now = Date.now()
    const first = from ? await this.usage.read(harness, from.name) : undefined
    const spent = from && (spentUntil(first, now, model) ?? await this.cooledDown(harness, from.name, model, now))
    const standing: FallbackAccount[] = []
    for (const account of accounts) {
      const usage = account === from ? first : spent || all ? await this.usage.read(harness, account.name) : undefined
      // A limit the reading doesn't show (an API key's, or one it lags) still stands while its refusal's cooldown does.
      const limit = (usage ? spentUntil(usage, now, model) : undefined) ?? await this.cooledDown(harness, account.name, model, now)
      standing.push({
        name: account.name,
        // As the person knows it: Mako names the accounts it adds by a random id, which nobody would recognize.
        label: accountIdentity(account),
        active: account === active,
        ...(limit && { spent: limit }),
        ...(unreadUsage(usage) && { unread: true as const }),
        ...((account.removing || account.signedOut || (capability.mode !== "selectable" && account !== active)) && { unusable: true as const }),
      })
    }
    return standing
  }

  /**
   * The limit `account` is out on, as every line names it ("5-hour limit", `spentWindowName`): the reading's window
   * that stops `model` and resets at `until`, else the one its last refusal's reading named (its cooldown's, which a
   * restart keeps). None where neither says which.
   */
  async limitWindow(harness: string, account: string, model?: string, until?: number): Promise<string | undefined> {
    const now = Date.now()
    return spentWindowName(this.usage.heldOf(harness, account)?.usage, now, until, model)
      ?? (await this.cooldowns.holding(harness, account, model, now).catch(() => undefined))?.window
  }

  /** The account's own refusal on a limit, as a reading's `spent` says it: until its reset, or none named. */
  private async cooledDown(harness: string, account: string, model: string | undefined, now: number): Promise<{ until: number | null } | undefined> {
    const cooldown = await this.cooldowns.holding(harness, account, model, now).catch(() => undefined)
    return cooldown && { until: cooldown.until ?? null }
  }

  /**
   * Re-reads, while a window is open, the account in use of each harness
   * whose login spends its limits where Mako can't see (`usedElsewhere`):
   * every `everyMs`, a fresh reading reused, and twice as long after each
   * failed read, up to an hour. One job checks them all each minute.
   */
  watchElsewhere(jobs: Pick<HostJobs, "every">, needs: readonly JobDemand[]): () => void {
    const due = new Map<string, { at: number; wait: number }>()
    return jobs.every("account-limits-elsewhere", ELSEWHERE_TICK_MS, async () => {
      for (const capability of this.capabilities.list()) {
        const elsewhere = capability.usedElsewhere
        const next = due.get(capability.provider)
        if (!elsewhere || (next && Date.now() < next.at)) continue
        const name = (await capabilitySelection(this.root, capability).catch(() => null)) ?? "default"
        const usage = await withDeadline(this.usage.readElsewhere(capability.provider, name, elsewhere.read, this.revisions.holder(capability.provider)), ELSEWHERE_READ_DEADLINE_MS)
        const wait = usage.status === "ok" ? elsewhere.everyMs : Math.min((next?.wait ?? elsewhere.everyMs) * 2, ELSEWHERE_BACKOFF_MS)
        due.set(capability.provider, { at: Date.now() + wait, wait })
      }
    }, { needs })
  }

  /**
   * Re-reads, while anyone looks at a usage surface (`UsageViewers`), the accounts in use of every harness: at once as
   * the first look begins (a surface opening, or another device's Settings › Usage), then each minute, through its
   * cheaper reader where it has one (`usedElsewhere`), else through its own, no more often than that read's cost allows
   * (`shownReads`): a dear one is read at once only if its last reading is older than its pace. One job for every
   * window, which holds no timer while nobody looks; another look while one holds reads nothing more. A round that
   * read an account anew is told (`onShownRound`), so another device's look gets it at once (`UsageDigestUpload.fresh`).
   */
  watchShown(jobs: Pick<HostJobs, "every">, viewers: UsageViewers, shown: JobDemand): () => void {
    return jobs.every("account-usage-shown", USAGE_SHOWN_MS, async () => {
      if (!viewers.any()) return
      const read = await Promise.all(this.capabilities.list().map(async (capability) => {
        const every = capability.usedElsewhere ? USAGE_SHOWN_MS : capability.shownReads?.everyMs ?? USAGE_SHOWN_MS
        const active = (await this.capabilityAccounts(capability)).filter((account) => account.active && !account.missing && !account.signedOut && !account.removing)
        return Promise.all(active.map((account) => withDeadline(this.usage.readShown(capability.provider, account.name, every, capability.usedElsewhere?.read, this.revisions.holder(capability.provider)), ELSEWHERE_READ_DEADLINE_MS)))
      }))
      if (read.flat().some((usage) => usage?.status === "ok")) for (const listener of this.shownRoundListeners) listener()
    }, { needs: [shown], firstAfterMs: 0 })
  }

  /** Hears each round of `watchShown` that read an account anew, once its reads are done. */
  onShownRound(listener: () => void): () => void {
    this.shownRoundListeners.add(listener)
    return () => this.shownRoundListeners.delete(listener)
  }

  /** The same offer in a sentence, for a headless run's notice. */
  async switchSuggestion(harness: AccountHarness): Promise<string | null> {
    const offer = await this.limitOffer(harness)
    if (!offer?.to) return null
    const percent = (side: AccountLimitOffer["from"]) => `${Math.round(side.window?.usedPercent ?? 0)}%`
    return `${this.label(harness)} account ${accountIdentity(offer.from)} is at ${percent(offer.from)} of its limit. ${accountIdentity(offer.to)} is at ${percent(offer.to)}. Switch in Settings → Agents.`
  }

  /* ------------------------------------------------------------ internals */

  private selectable(provider: string): SelectableAccountCapability {
    const capability = this.capabilities.get(provider)
    if (!capability || capability.mode !== "selectable") throw new Error(`Provider ${provider} does not support account selection`)
    return capability
  }

  private nativeLogin(harness: AccountHarness): Extract<SelectableAccountCapability, { nativeLogin: true }> {
    const capability = this.selectable(harness)
    if (!capability.nativeLogin) throw new Error(`${capability.label} accounts can't be added in Mako yet.`)
    return capability
  }

  private async capabilityAccounts(capability: ProviderAccountCapability, portable?: "catalog" | "fin"): Promise<HarnessAccount[]> {
    // One provider's slow or broken login must not hide every other account.
    const selection = await capabilitySelection(this.root, capability).catch(() => null)
    let accounts: HarnessAccount[]
    try {
      accounts = await capability.listAccounts(selection)
    } catch {
      return []
    }
    // A selection whose account is gone stays on screen, so new sessions
    // refusing to start has a row to explain it and another to switch to.
    if (selection !== null && !accounts.some((account) => account.name === selection))
      accounts.push({ harness: capability.provider, name: selection, dir: "", active: true, source: "mako", route: "managed", missing: true })
    if (capability.mode !== "selectable") return accounts
    if (portable) await identifyDeviceLogins(this.root, capability, accounts, portable).catch(() => undefined)
    const removing = await removingNames(this.root, capability.provider)
    return removing.size
      ? accounts.map((account) => removing.has(account.name) && account.source === "mako" ? { ...account, removing: true } : account)
      : accounts
  }

  private async harnessAccounts(harness: AccountHarness, portable?: "catalog"): Promise<HarnessAccount[]> {
    const capability = this.capabilities.get(harness)
    return capability ? this.capabilityAccounts(capability, portable) : []
  }

  /**
   * `run` as a change to `provider`'s accounts (a sign-in, a switch, a removal): no credential read held before it,
   * or while it runs, answers a prompt afterwards. Forgotten as it begins and as it ends, with nothing awaited
   * between the change and the forgetting. `account` is the account it changes, or null for the selection: input for
   * that account, or for whichever is selected, isn't admitted until it is over. An import batch can touch
   * every pin, so it sets `all` before it reads the profiles under the lease.
   */
  changing<T>(provider: string, account: string | null, run: () => Promise<T>, all = false): Promise<T> {
    this.accountGeneration++
    const task = this.mutate(provider, async () => {
      this.revisions.forget(provider)
      try {
        return await run()
      } finally {
        this.revisions.forget(provider)
      }
    })
    // Under way from the moment it is asked for, before its turn at the lease comes (`assertLaunch`).
    const change = { account, all, done: task.then(() => undefined, () => undefined) }
    const changes = this.underWay.get(provider) ?? new Set()
    this.underWay.set(provider, changes)
    changes.add(change)
    void change.done.then(() => {
      changes.delete(change)
      if (!changes.size && this.underWay.get(provider) === changes) this.underWay.delete(provider)
    })
    return task
  }

  private async mutate<T>(provider: string, run: () => Promise<T>): Promise<T> {
    const previous = this.mutations.get(provider) ?? Promise.resolve()
    const task = previous.catch(() => undefined).then(() => this.root.withMutation(provider, run))
    this.mutations.set(provider, task)
    try {
      return await task
    } finally {
      if (this.mutations.get(provider) === task) this.mutations.delete(provider)
    }
  }

  private reportRemoval(harness: string, name: string, event: AccountRemovalEvent): void {
    for (const listener of this.removalListeners) listener(harness, name, event)
  }

  /** Held by running work here or in another Mako. */
  private async held(provider: string, name: string): Promise<boolean> {
    return this.holds.holders(provider, name).length > 0 || this.holds.heldElsewhere(provider, name)
  }

  private refuseRemoving(provider: string, name: string): void {
    if (this.removalPending(provider, name))
      throw new Error("This account is being removed. Choose another account.")
  }

  /** Delete the credentials and the marker. A failed withdrawal stays fenced for a retry. */
  private async finishRemoval(capability: SelectableAccountCapability, name: string, withdrawal = false): Promise<Extract<AccountRemovalOutcome, { status: "removed" }>> {
    let removed = false
    try {
      const removal = await capability.removeAccount(name)
      removed = true
      this.usage.forget(capability.provider, name)
      return { status: "removed", ...removal }
    } finally {
      if (removed || !withdrawal) await rm(removalMarker(this.root, capability.provider, name), { force: true })
    }
  }

  /** Finish a pending removal once nothing holds the account; quiet when there is none. */
  private async completeRemoval(provider: string, name: string): Promise<void> {
    let event: AccountRemovalEvent | undefined
    try {
      event = await this.changing(provider, name, async () => {
        const marker = removalMarker(this.root, provider, name)
        if (!existsSync(marker)) return undefined
        const capability = this.capabilities.get(provider)
        if (capability?.mode !== "selectable" || await this.held(provider, name)) return undefined
        const withdrawal = await withdrawalAt(marker)
        if (withdrawal && await deviceCredentialMatches(capability, name, withdrawal))
          return this.finishRemoval(capability, name, true)
        // Selected meanwhile by a Mako that doesn't refuse it: that choice keeps it.
        if (withdrawal || (await this.root.readSelection(provider)) === name) {
          await rm(marker, { force: true })
          return { status: "kept" } satisfies AccountRemovalEvent
        }
        return this.finishRemoval(capability, name)
      })
    } catch (error) {
      hostWarn("accounts", "a pending removal failed", { harness: provider, error: error instanceof Error ? error.message : String(error) })
      event = { status: "failed", message: error instanceof Error ? error.message : String(error) }
    }
    if (!event) return
    hostLog("accounts", "pending removal finished", { harness: provider, status: event.status })
    this.reportRemoval(provider, name, event)
  }
}
