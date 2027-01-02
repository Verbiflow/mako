import { ScopedUsage } from "./scoped-usage.js"
import { isApiKeyAccount } from "./api-key-accounts.js"
import type { AccountProvider, AccountUsage, HarnessAccount, ResetCreditOutcome, UsageWindow } from "../contracts/accounts.js"
import { hasReset, nextReset } from "../contracts/account-usage.js"
import type { ProviderAccountCapability } from "./account-capability.js"
import type { CredentialHold } from "./credential-revisions.js"
import type { ProviderRegistry } from "./registry.js"

/** A reading's amendment from limits a live session reported; `undefined` asks for a fresh read. */
export type UsageAmendment = (previous: AccountUsage | undefined) => AccountUsage | undefined

interface CachedUsage {
  usage: AccountUsage
  /** When it was read or amended, so a look can tell a reading taken moments ago from one about to expire. */
  at: number
  expiresAt: number
}

const USAGE_FRESH_MS = 60_000
const USAGE_RETRY_MS = 15_000
/** How old a kept reading may be before a failed refresh stops covering for it. */
const LAST_GOOD_MS = 30 * 60_000
const SPENT_THROTTLE_MS = 20_000
/** Half a look's minute (`USAGE_SHOWN_MS`): a reading this much short of its pace is read again, as a look's timer drifts. */
const SHOWN_SLACK_MS = 30_000

/**
 * One reading per account, read on demand and kept until it stops being true.
 *
 * Nothing polls, but for limits a harness's login spends where Mako can't
 * see (`usedElsewhere`, read through `readElsewhere`) and while someone looks
 * at a usage surface (`readShown`). A reading is read
 * again when it is asked for after it expired: a minute after a good read (sooner on a failed one), at once when
 * one of its windows resets, and whenever the account was spent — a turn
 * ended in Mako, the harness wrote to its session store from anywhere, or a
 * live session reported its limits (which needs no request at all). A login
 * that changes identity under the same name starts over. Readers asking at
 * once share one request, and a failed refresh keeps the last good reading
 * with its age rather than blanking it.
 */
export class AccountUsageReadings {
  readonly scoped = new ScopedUsage()
  private readonly cache = new Map<string, CachedUsage>()
  /** The latest good reading per account, kept through failed refreshes. */
  private readonly lastGood = new Map<string, Extract<AccountUsage, { status: "ok" }>>()
  private readonly reads = new Map<string, Promise<AccountUsage>>()
  private readonly background = new Map<string, Promise<AccountUsage>>()
  /** A credential check can outlive the login or turn it started under. */
  private readonly generations = new Map<string, symbol>()
  /** Effective credential equality remains host-only, independent of display name/email. */
  private readonly revisions = new Map<string, string>()
  /** Who each `harness:name` was signed in as when the accounts were last listed. */
  private readonly identities = new Map<string, { label: string; principal?: string }>()
  private readonly listeners = new Set<(harness: string, name: string, usage: AccountUsage) => void>()
  /** Told every good reading as it's kept, moved or not: what ends a cooldown early (`AccountCooldowns`). */
  private readonly readers = new Set<(harness: string, name: string, usage: Extract<AccountUsage, { status: "ok" }>) => void>()
  private readonly spentAt = new Map<string, number>()
  /** A use inside the throttle, read when it ends (`spent`'s `later`). */
  private readonly trailing = new Map<string, ReturnType<typeof setTimeout>>()

  private readonly capabilities: ProviderRegistry<ProviderAccountCapability>

  constructor(capabilities: ProviderRegistry<ProviderAccountCapability>) {
    this.capabilities = capabilities
  }

  /** Every good reading as it's kept, from a request, a live session or the watch elsewhere alike. */
  onReading(listener: (harness: string, name: string, usage: Extract<AccountUsage, { status: "ok" }>) => void): () => void {
    this.readers.add(listener)
    return () => this.readers.delete(listener)
  }

  /** A new reading reaches every window and the usage digest, whoever asked first. */
  onChange(listener: (harness: string, name: string, usage: AccountUsage) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async read(provider: AccountProvider, name: string): Promise<AccountUsage> {
    const key = `${provider}:${name}`
    const capability = this.capabilities.get(provider)
    const generation = this.generations.get(key)
    const slot = this.scoped.owner(key)
    let before: string | undefined
    let revision: string | undefined
    try { revision = await capability?.credentialRevision(name, undefined, undefined, slot && (proof => { before = proof })) }
    catch {
      if (generation === this.generations.get(key)) this.scoped.drop(key)
      return { status: "error", detail: "The account credentials could not be read." }
    }
    if (generation !== this.generations.get(key) && revision !== this.revisions.get(key)) return superseded()
    if (revision !== undefined && this.revisions.get(key) !== revision) {
      this.forgetKey(key)
      this.revisions.set(key, revision)
    }
    if (slot && before !== slot.proof) this.scoped.drop(key)
    const cached = this.cache.get(key)
    if (cached && Date.now() < cached.expiresAt) return cached.usage
    const reading = this.reads.get(key)
    if (reading) return reading
    this.background.delete(key)
    const read: Promise<AccountUsage> = this.readNative(capability, provider, name)
      .then(async (result) => {
        // A native refresh can rotate credentials while reading. Never cache a
        // result or carry last-good usage across that unacknowledged boundary.
        let confirmed: string | undefined
        const after = await capability?.credentialRevision(name, undefined, undefined, slot && (proof => { confirmed = proof })).catch(() => undefined)
        if (after !== revision) {
          if (this.reads.get(key) === read) this.forgetKey(key)
          return superseded()
        }
        if (this.reads.get(key) !== read) return superseded()
        this.scoped.settle(key, slot, result, Date.now(), before, confirmed)
        const usage = this.settle(key, result)
        this.publish(provider, name, usage)
        return usage
      })
      .finally(() => {
        if (this.reads.get(key) === read) this.reads.delete(key)
      })
    this.reads.set(key, read)
    return read
  }

  /**
   * A background read through the capability's `usedElsewhere` reader: a
   * reading still fresh is returned without a request, a new one is kept
   * and told to listeners when it moved, and a failed one changes nothing
   * shown, since the full reader would have read further.
   */
  async readElsewhere(provider: AccountProvider, name: string, reader: (name: string) => Promise<AccountUsage>, hold?: CredentialHold): Promise<AccountUsage> {
    const key = `${provider}:${name}`
    const cached = this.cache.get(key)
    if (cached && Date.now() < cached.expiresAt) return cached.usage
    const pending = this.reads.get(key)
    if (pending) return pending
    return this.readThrough(provider, name, reader, hold, false)
  }

  /**
   * The account read again for someone looking at its usage (`UsageViewers`): a reading younger than `everyMs` (less
   * half a look's minute, so a look's own jitter never skips one) stands; an older one is read anew, through `cheaper`
   * where the harness has it (`usedElsewhere`) and the full reader otherwise. Listeners hear what was read whether it
   * moved or not, so the age a surface shows stays true; a failed cheaper read changes nothing shown.
   */
  async readShown(provider: AccountProvider, name: string, everyMs: number, cheaper?: (name: string) => Promise<AccountUsage>, hold?: CredentialHold): Promise<AccountUsage | undefined> {
    const key = `${provider}:${name}`
    const cached = this.cache.get(key)
    if (cached && Date.now() - cached.at < everyMs - SHOWN_SLACK_MS) return undefined
    const pending = this.reads.get(key)
    if (pending) return pending
    if (cheaper) return this.readThrough(provider, name, cheaper, hold, true)
    this.cache.delete(key)
    return this.read(provider, name)
  }

  /**
   * A read through a cheaper reader than the account's own: kept, and told to listeners when it moved (`always`:
   * whatever it read). A failed one is kept nowhere, since the full reader would have read further.
   */
  private async readThrough(provider: AccountProvider, name: string, reader: (name: string) => Promise<AccountUsage>, hold: CredentialHold | undefined, always: boolean): Promise<AccountUsage> {
    const key = `${provider}:${name}`
    const pending = this.background.get(key)
    if (pending) return pending
    const current = () => this.background.get(key) === read
    const read: Promise<AccountUsage> = this.readBackground(provider, name, reader, hold, always, current)
      .finally(() => { if (current()) this.background.delete(key) })
    this.background.set(key, read)
    return read
  }

  private async readBackground(provider: string, name: string, reader: (name: string) => Promise<AccountUsage>, hold: CredentialHold | undefined, always: boolean, current: () => boolean): Promise<AccountUsage> {
    const key = `${provider}:${name}`
    const capability = this.capabilities.get(provider)
    const slot = this.scoped.owner(key)
    let proof: string | undefined
    const check = () => capability?.credentialRevision(name, undefined, hold, slot && (value => { proof = value })).catch(() => undefined)
    const revision = await check()
    if (!current()) return superseded()
    const initial = proof
    if (revision === undefined || initial !== slot?.proof) this.scoped.drop(key)
    if (revision === undefined) return superseded()
    const result = await reader(name).catch(() => ({ status: "error" as const }))
    if (result.status !== "ok") {
      if (current()) this.scoped.drop(key)
      return result
    }
    proof = undefined
    const after = await check()
    if (!current()) return superseded()
    if (after !== revision) {
      this.scoped.drop(key)
      return superseded()
    }
    this.scoped.settle(key, slot, result, Date.now(), initial, proof)
    if (this.revisions.get(key) !== revision) {
      this.generations.set(key, Symbol())
      this.lastGood.delete(key)
      this.revisions.set(key, revision)
    }
    const before = this.lastGood.get(key)
    // A cheaper reader may not see the plan's name or its reset credits (Codex's are read only through its app-server):
    // those stand from the last full reading, as everything it does say replaces what that reading said.
    const usage: AccountUsage = {
      ...result,
      ...result.plan === undefined && before?.plan !== undefined && { plan: before.plan },
      ...result.resetCredits === undefined && before?.resetCredits && { resetCredits: before.resetCredits },
      readAt: Date.now(),
    }
    this.store(key, usage, Date.now())
    if (always || !sameReading(before, usage)) this.publish(provider, name, usage)
    return usage
  }

  /**
   * A live session reported its account's limits. Amends the cached reading
   * and tells listeners, so the meter moves without a request. With no whole
   * reading to amend, the account is read again instead.
   */
  observe(harness: string, name: string, amend: UsageAmendment, revision?: string): void {
    const key = `${harness}:${name}`
    // A still-running process may belong to the login that was replaced under this name.
    if (revision !== undefined && this.revisions.get(key) !== revision) {
      void this.read(harness, name)
      return
    }
    const now = Date.now()
    const usage = amend(this.cache.get(key)?.usage ?? this.lastGood.get(key))
    if (!usage) {
      void this.read(harness, name)
      return
    }
    this.expire(key)
    this.store(key, usage, now)
    this.publish(harness, name, usage)
  }

  private publish(harness: string, name: string, usage: AccountUsage): void {
    if (this.cache.get(`${harness}:${name}`)?.usage !== usage) return
    for (const listener of this.listeners) listener(harness, name, usage)
  }

  /**
   * Spend one reset credit (`credit`, a reading's option, or the provider's next). Whatever the answer, or none, the
   * reading taken before is no longer trusted, since a lost reply may still have spent it: the account is read again,
   * and every window hears it.
   */
  async useResetCredit(harness: AccountProvider, name: string, attempt: string, credit?: string): Promise<ResetCreditOutcome> {
    const capability = this.capabilities.get(harness)
    if (!capability?.useResetCredit || isApiKeyAccount(name))
      throw new Error(`${capability?.label ?? harness} has no reset credits to use`)
    try {
      return await capability.useResetCredit(name, attempt, credit)
    } finally {
      this.forget(harness, name)
      void this.read(harness, name)
    }
  }

  /**
   * The harness was just used — a turn ended in Mako, or its session store
   * changed from anywhere — so its readings are old. Drops them and says
   * whether windows should read again: at most once per `throttleMs` per
   * account (harness for unbound writes), so a busy session does not become a stream of requests. A use
   * inside the throttle isn't lost: with `later`, the readings are dropped
   * when it ends and `later` says so, once however many uses came between,
   * so the last turn of a run is read rather than left to the next one.
   */
  spent(harness: string, throttleMs = SPENT_THROTTLE_MS, later?: () => void, name?: string): boolean {
    if (!this.capabilities.get(harness)) return false
    const scope = name ? `${harness}:${name}` : harness
    const last = this.spentAt.get(scope) ?? 0
    const wait = last + throttleMs - Date.now()
    if (wait > 0) {
      if (later && !this.trailing.has(scope)) {
        const timer = setTimeout(() => {
          this.trailing.delete(scope)
          // A timer can fire a millisecond before `Date.now()` says the throttle ended; handing `later` on waits out
          // that millisecond, where without it the turn's read was lost.
          if (this.spent(harness, throttleMs, later, name)) later()
        }, wait)
        timer.unref?.()
        this.trailing.set(scope, timer)
      }
      return false
    }
    clearTimeout(this.trailing.get(scope))
    this.trailing.delete(scope)
    this.spentAt.set(scope, Date.now())
    if (name) this.expire(scope)
    else for (const key of new Set([...this.cache.keys(), ...this.reads.keys(), ...this.background.keys()]))
      if (key.startsWith(`${harness}:`)) this.expire(key)
    return true
  }

  /**
   * Every account's latest good reading, as the account's usage digest says them (`@mako/protocol/account-usage`):
   * each named as its sign-in was when the accounts were last listed.
   */
  held(): { harness: string; account: string; plan?: string; readAt: number; windows: UsageWindow[] }[] {
    return [...this.lastGood].flatMap(([key, usage]) => {
      const split = key.indexOf(":")
      const harness = key.slice(0, split)
      const name = key.slice(split + 1)
      if (!usage.windows.length) return []
      return [{
        harness,
        account: (this.identities.get(key)?.label || name).slice(0, 256),
        ...usage.plan && { plan: usage.plan.slice(0, 64) },
        readAt: Math.round(usage.readAt ?? Date.now()),
        windows: usage.windows.filter((window) => Number.isFinite(window.usedPercent)).slice(0, 16).map((window) => ({ usedPercent: Math.min(10_000, Math.max(0, window.usedPercent)), windowMinutes: Math.max(0, Math.round(window.windowMinutes)), resetsAt: window.resetsAt === null ? null : Math.max(0, Math.round(window.resetsAt)), ...window.scope && { scope: window.scope.slice(0, 64) } })),
      }]
    })
  }

  /** One account's latest good reading and who it was signed in as, from memory alone: never a read. */
  heldOf(harness: string, name: string): { usage: Extract<AccountUsage, { status: "ok" }>; identity?: string } | undefined {
    const key = `${harness}:${name}`
    const usage = this.lastGood.get(key)
    const identity = this.identities.get(key)?.label
    return usage && { usage, ...(identity && { identity }) }
  }

  /** The account's credentials changed: what was read for them no longer applies. */
  forget(harness: string, name: string): void {
    this.scoped.forget(`${harness}:${name}`)
    this.forgetKey(`${harness}:${name}`)
  }

  /** A different login under the same account name: its old reading belongs to someone else. */
  noteIdentities(accounts: readonly HarnessAccount[], harness?: string): void {
    this.scoped.catalog(accounts, harness)
    for (const account of accounts) {
      const key = `${account.harness}:${account.name}`
      const label = account.email ?? account.plan ?? ""
      const principal = account.portableIdentity ?? account.identity
      const known = this.identities.get(key)
      if (account.missing || (known && (known.label !== label || known.principal !== principal))) this.forgetKey(key)
      this.identities.set(key, { label, principal })
    }
  }

  private store(key: string, usage: AccountUsage, now: number, retry = usage.status !== "ok"): void {
    const expiresAt = Math.min(now + (retry ? USAGE_RETRY_MS : USAGE_FRESH_MS), nextReset(usage, now) ?? Infinity)
    this.cache.set(key, { usage, at: now, expiresAt })
    if (usage.status !== "ok" || retry) return
    this.lastGood.set(key, usage)
    const split = key.indexOf(":")
    for (const reader of this.readers) {
      try {
        reader(key.slice(0, split), key.slice(split + 1), usage)
      } catch {
        // A reader's own failure is its own: the reading stands.
      }
    }
  }

  private settle(key: string, result: AccountUsage): AccountUsage {
    const at = Date.now()
    const usage: AccountUsage = result.status === "ok" ? { ...result, readAt: at } : result
    const good = this.lastGood.get(key)
    const kept =
      usage.status === "error" &&
      good !== undefined &&
      !hasReset(good, at) &&
      at - (good.readAt ?? 0) < LAST_GOOD_MS
        ? good
        : undefined
    this.store(key, kept ?? usage, at, kept !== undefined || usage.status !== "ok")
    return kept ?? usage
  }

  private readNative(capability: ProviderAccountCapability | undefined, provider: string, name: string): Promise<AccountUsage> {
    if (!capability) return Promise.resolve({ status: "unavailable", detail: `Native usage is unavailable for ${provider}` })
    return capability.accountUsage(name).catch(() => ({
      status: "error" as const,
      detail: "The provider could not report usage.",
    }))
  }

  private expire(key: string): void {
    this.generations.set(key, Symbol())
    this.background.delete(key)
    this.cache.delete(key)
    this.reads.delete(key)
  }

  private forgetKey(key: string): void {
    this.scoped.drop(key)
    this.expire(key)
    this.lastGood.delete(key)
    this.revisions.delete(key)
  }
}

function superseded(): AccountUsage {
  return { status: "error", detail: "The account changed during the usage check." }
}

/** Age alone is quiet. Credits, overage, plan and scope can change without moving a percentage. */
function sameReading(before: AccountUsage | undefined, after: AccountUsage): boolean {
  if (before?.status !== "ok" || after.status !== "ok") return false
  return JSON.stringify({ ...before, readAt: undefined }) === JSON.stringify({ ...after, readAt: undefined })
}
