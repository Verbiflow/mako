import { OfflineRenewals, Receipts } from "./offline-renewals.js"
import { deviceAccounts, type DeviceAccounts } from "./device-accounts.js"
import { DeviceSignInSync } from "./device-sign-in-sync.js"
import type { DeviceSignInsRead, DeviceSignInsWrite } from "@mako/protocol/device-sign-ins"
import { createHash, randomUUID } from "node:crypto"
import { isApiKeyAccount } from "./api-key-accounts.js"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { childProcessEnv } from "../base/child-environment.js"
import { publishFile } from "../base/published-files.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { withCorrelation } from "../base/host-client.js"
import {
  CloudSignInHarnessSchema,
  CloudSignInSchema,
  type CloudKeptSignIn,
  type CloudShareOutcome,
  type CloudSharedChain,
  type CloudSignIn,
  type CloudSignInChain,
  type CloudSignInHarness,
  type CloudSignInInstall,
  type CloudSignInListing,
  type CloudSignInRow,
  type CloudSignInsState,
  type CloudAccountListing,
  type CloudWantedAccount,
  type TakenKey,
} from "../contracts/cloud-sign-ins.js"
import type { ProviderAccountCapability } from "./account-capability.js"
import type { HarnessAccounts } from "./accounts.js"
import { credentialFingerprint } from "./accounts-common.js"
import { chainFingerprint, SignInStoreNotMade, type CloudSignInCapability, type CloudSignInMirror, type CloudSignInPlace } from "./cloud-sign-in.js"
import type { ProviderRegistry } from "./registry.js"
import { localWords } from "@mako/protocol/computer-words"

/**
 * How often this Mac reads every harness's sign-in while it has somewhere to send them (signed in to an account with
 * the cloud, sharing on): a harness refreshes in place and says nothing of it, and Mako Cloud follows within this.
 */
const CHECK_MS = 60_000
/** A sign-in this close to lapsing is refreshed by its harness, as running it would, before it's sent. */
const RENEW_BEFORE_MS = 10 * 60_000
/** A harness asked to refresh isn't asked again sooner: a refresh it refused stays refused. */
const RENEW_GAP_MS = 5 * 60_000
/** While nothing checks on a timer, a state older than this is read again when asked for. */
const FRESH_MS = 30_000
/**
 * After a wake the network may not be back: checks follow at these waits until the cloud answers, closely at first,
 * since a harness may want to refresh as soon as it can reach its provider. A check with no network fails at once.
 */
const WAKE_RETRY_MS = [500, 500, 1_000, 1_000, 1_000, 2_000, 2_000, 4_000, 4_000, 8_000, 16_000, 32_000, 32_000]
/**
 * After a wake, each shared harness's own refresh lock is held until a check reached the cloud and wrote its pair,
 * or this long: past it the cloud is unreachable and the harness may need to refresh by itself.
 */
const WAKE_HOLD_MS = 15_000
/** How long a wake waits for a harness that's refreshing right now to let go of its lock. */
const WAKE_HOLD_WAIT_MS = 2_000
/** The longest a harness's launch waits for the check after a wake, so it starts on the cloud's newest pair. */
const LAUNCH_WAIT_MS = 5_000
/** A harness whose store refused a write is tried again this often, not every check. */
const UNWRITABLE_RETRY_MS = 10 * 60_000
/** While this Mac is behind the cloud and couldn't write its pair, it checks again this soon, up to `HURRY_TRIES` times. */
const HURRY_MS = 5_000
const HURRY_TRIES = 12

/**
 * Writes each sign-in a cloud machine is given where its harness reads it,
 * through that harness's own adapter. One that fails leaves the others.
 */
export async function installCloudSignIns(
  capabilities: ProviderRegistry<ProviderAccountCapability>,
  signIns: readonly CloudSignIn[],
  place: CloudSignInPlace,
): Promise<CloudSignInInstall[]> {
  const at = () => new Date().toISOString()
  const given = new Set(signIns.map((signIn) => signIn.harness))
  const installed = signIns.map(async (signIn): Promise<CloudSignInInstall> => {
    const adapter = capabilities.get(signIn.harness)?.cloudSignIn
    if (!adapter) return { harness: signIn.harness, status: "failed", at: at(), reason: "This host has no such harness" }
    try {
      await adapter.install(signIn.payload, place)
      return { harness: signIn.harness, status: "installed", at: at(), expiresAt: signIn.expiresAt }
    } catch (error) {
      return { harness: signIn.harness, status: "failed", at: at(), reason: problemOf(error) }
    }
  })
  // The set is the account's whole: a harness missing from it is signed out here too, not left to lapse.
  const removed = capabilities.list().flatMap((capability) => {
    const harness = CloudSignInHarnessSchema.safeParse(capability.provider)
    if (!harness.success || given.has(harness.data) || !capability.cloudSignIn) return []
    const adapter = capability.cloudSignIn
    return [
      adapter.remove(place).then(
        (had): CloudSignInInstall | undefined => (had ? { harness: harness.data, status: "removed", at: at() } : undefined),
        (cause: unknown): CloudSignInInstall => ({ harness: harness.data, status: "failed", at: at(), reason: problemOf(cause) }),
      ),
    ]
  })
  return [...(await Promise.all(installed)), ...(await Promise.all(removed)).filter((install) => install !== undefined)]
}

/** A failure in words that can be logged and shown: a parse error quotes what it couldn't parse, which may be a token. */
function problemOf(cause: unknown): string {
  if (cause instanceof SyntaxError) return "The harness's sign-in isn't in a shape Mako reads"
  return cause instanceof Error ? cause.message : String(cause)
}

/**
 * `accounts` and `wanted`, from a cloud that keeps a device's other accounts for machines: what this account's devices
 * sent by name, and what machines whose Thread is pinned to one of them ask for. `pinned`: the accounts the account's
 * cloud Threads are pinned to, as the person's own devices started or moved them there (never as a machine says).
 */
type CloudSignInsListed = { signIns: CloudSignInListing[]; kept: CloudKeptSignIn[]; revision?: number; accounts?: CloudAccountListing[]; wanted?: CloudWantedAccount[]; pinned?: CloudWantedAccount[] }

/**
 * A list from a cloud that says its changes is read again on that word (`heard`), at a wake, after this Mac changed
 * something there, or when the person asks; past those, this often, should a word be lost without a gap to say so.
 */
const LISTED_SAFETY_MS = 60 * 60_000

/** Where this Mac's sign-ins go: the account's store in Mako Cloud, through this Mac's device sign-in. */
export interface CloudSignInStore {
  deviceSignIns?(known?: string, needOrigins?: boolean): Promise<DeviceSignInsRead | undefined>
  publishDeviceSignIns?(write: DeviceSignInsWrite): Promise<void>
  usageOwner?(): string | undefined
  scope?(): string | undefined
  /** Stable across permission changes, specific to this account and device enrollment. */
  enrollment?(): string | undefined
  /** Why nothing can be sent now, or undefined when it can. */
  blocked(): Promise<CloudSignInsState["blocked"]>
  /**
   * What devices shared, and the sign-ins the cloud keeps and refreshes; `revision` from a cloud that says each change
   * to them on the account's stream (`sign-ins-changed`).
   */
  list(): Promise<CloudSignInsListed>
  put(signIn: CloudSignIn): Promise<void>
  remove(harness: CloudSignInHarness): Promise<void>
  /** One of this Mac's accounts of a harness, by its name here, for the machines whose Thread is pinned to it: access alone. */
  putAccount(harness: CloudSignInHarness, account: string, signIn: CloudSignIn): Promise<void>
  removeAccount(harness: CloudSignInHarness, account: string): Promise<void>
  /** Hands the cloud this Mac's whole sign-in, for it to refresh for both: it takes it, has it, or has a newer one. */
  share(harness: CloudSignInHarness, chain: CloudSignInChain): Promise<CloudShareOutcome>
  /** The whole pair of a sign-in this Mac shares, as the cloud last refreshed it; null when it holds none for this Mac. */
  pull(harness: CloudSignInHarness): Promise<CloudSharedChain | null>
  /** Asks for a shared sign-in's due refresh, and gets the new pair back; null when it holds none for this Mac. */
  refresh(harness: CloudSignInHarness): Promise<CloudSharedChain | null>
  /**
   * Takes the sign-in another device of the account shares, for this Mac's harness to run on instead of signing in
   * again: from then on it's this Mac's too (`mine`). Null when the account shares none this Mac can take.
   */
  join(harness: CloudSignInHarness): Promise<CloudSharedChain | null>
  /**
   * The saved API key another device of the account gave its machines, for this Mac to keep as a key account of its
   * own; null when the account keeps none for the harness.
   */
  takeKey(harness: CloudSignInHarness): Promise<TakenKey | null>
  /** This Mac no longer keeps the sign-in; the account's other devices that hold it keep it. */
  disconnect(harness: CloudSignInHarness): Promise<void>
}

/**
 * The person's choice, and for each sign-in this Mac shares the refresh token both sides last had, by fingerprint:
 * what tells a sign-in signed out here apart from one a stale refresh cleared while this Mac was behind.
 */
const ChoiceSchema = z.lazy(() => z.union([
  z.object({
    version: z.literal(2),
    sharing: z.boolean().optional(),
    machineEnrollment: z.string().optional(),
    deviceEnrollment: z.string().optional(),
    offline: Receipts.optional(),
    ownershipTracked: z.literal(true).optional(),
    offered: z.record(z.string(), z.string()).optional(),
    /** Enrollments still owed a fresh ownership check after sharing was turned off. */
    withdrawing: z.array(z.string()).optional(),
    releasing: z.array(z.object({ enrollment: z.string(), harness: z.string(), token: z.string() })).optional(),
    /**
     * A cloud this Mac doesn't keep in step with (a proof's own, gone when it ends) is sent each sign-in's access alone,
     * never a chain it would keep and refresh: a refresh there rotates the token this Mac and Mako Cloud hold, and
     * nothing would mirror it back. Machines run on the access while it lasts; refreshing it stays this Mac's.
     */
    accessOnly: z.boolean().optional(),
    inStep: z.record(z.string(), z.object({ token: z.string(), at: z.string() })).default({}),
    /**
     * Harnesses the person signed out of on this Mac while the account kept their sign-in: this Mac doesn't take the
     * account's back by itself, until the harness is signed in here again or the person asks for it (`take`).
     */
    declined: z.array(z.string()).optional(),
    /** Harnesses whose key this Mac took from the account: one gone here since was removed by the person. */
    keysTaken: z.array(z.string()).optional(),
    /**
     * For the enrollment that sent them: each sign-in this device sent, by fingerprint, and since when each harness has
     * had the sign-in it has here. A restart sends nothing that didn't change, and another device's sign-in shared
     * after this one appeared here is newer, so it stays.
     */
    shared: z.object({
      enrollment: z.string(),
      sent: z.record(z.string(), z.object({ fingerprint: z.string(), at: z.string() })).default({}),
      since: z.record(z.string(), z.object({ fingerprint: z.string(), at: z.string() })).default({}),
    }).optional(),
  }),
  // Earlier choices never authorize sending additional accounts.
  z.object({ version: z.literal(1), sharing: z.boolean() }).transform(({ sharing }) => ({ version: 2 as const, sharing, inStep: {} })),
]))
type InStep = { token: string; at: string }

type Sent = { fingerprint: string; at: string }
type Shared = { enrollment: string; sent: Record<string, Sent>; since: Record<string, Sent> }

/**
 * An enrollment shares added accounts only after the person opts in. For accounts with compute,
 * a separate path keeps the sign-in each harness uses on a machine up to date:
 *
 * - A sign-in that rotates (Claude Code, Codex, Grok) is one sign-in for this Mac and the cloud, which refreshes it
 *   for both. This Mac's seeds it; each refresh the cloud makes is written into the harness's own store before the
 *   harness would refresh by itself; a refresh the harness made anyway is sent up. Every harness reads its store
 *   again before it refreshes and runs on a newer pair it finds, as for another of its own processes.
 * - Any other sign-in (a key) is sent as it is, and a harness whose sign-in is about to lapse is asked to refresh it.
 *
 * A harness signed out here is signed out there. Values go between the store and the cloud and nowhere else:
 * Settings and the log see names, times, fingerprints and problems.
 */
export class CloudSignInSync {
  readonly #accounts: HarnessAccounts
  readonly #capabilities: ProviderRegistry<ProviderAccountCapability>
  readonly #store: CloudSignInStore
  readonly #choicePath: string
  readonly #onChange: (state: CloudSignInsState) => void
  readonly #currentScope: () => string | undefined
  readonly #enrollment: () => string | undefined
  readonly #makeDevices?: (scope: string) => DeviceSignInSync
  #devices?: DeviceSignInSync
  #checkedScope: string | undefined
  #checkedEnrollment: string | undefined
  #withdrawing = new Set<string>()
  #releasing: { enrollment: string; harness: string; token: string }[] = []
  #deviceWithdrawal?: string
  #choice = 0
  #checkedChoice = 0
  #saving = Promise.resolve()
  #sharing: boolean | undefined
  #machineEnrollment?: string
  #deviceEnrollment?: string
  readonly #localStore: boolean
  #accessOnly = false
  #inStep: Record<string, InStep> = {}
  #declined = new Set<string>()
  #keysTaken = new Set<string>()
  #state: CloudSignInsState = { sharing: true, harnesses: [] }
  readonly #sent = new Map<CloudSignInHarness, Sent>()
  /** Since when each harness has had the sign-in it has here, by fingerprint: what tells a newer sign-in from an older one. */
  readonly #since = new Map<CloudSignInHarness, Sent>()
  /** What the choice file kept of `#sent` and `#since`, taken up by the first check of the same enrollment. */
  #savedShared: Shared | undefined
  /** When the cloud's list this check uses was read: a sign-in sent after it isn't gone from it. */
  #listedNowAt = 0
  /** Each harness's sign-in work, one at a time: two reads of one harness never both send. */
  readonly #harnessTurns = new Map<CloudSignInHarness, Promise<unknown>>()
  /** Another device's newer sign-in kept for each harness, by when it was shared: said once in the log, not every minute. */
  readonly #keptElsewhere = new Map<CloudSignInHarness, string>()
  /** What was last sent of each account a machine asked for, by `harness:account`. */
  readonly #accountsSent = new Map<string, string>()
  /** By harness, or by `harness:account` for an account a machine asked for. */
  readonly #renewedAt = new Map<string, number>()
  #timer: NodeJS.Timeout | undefined
  #checking: Promise<CloudSignInsState> | undefined
  #next: Promise<CloudSignInsState> | undefined
  /** A person, or the account's own change, asked for the check to come: it reads the harnesses even with nowhere to send. */
  #asked = false
  #stopped = false
  #loaded: Promise<void>
  /** Whether the last check reached the cloud. */
  #reached = false
  /** The checks after a wake, until one reaches the cloud. */
  #waking: Promise<void> | undefined
  /** Harnesses whose store this run has written back whole: the proof the cloud may move their sign-in. */
  readonly #writable = new Set<CloudSignInHarness>()
  /** Harnesses whose store refused a write, with why and when, so the refusal is shown and retried sparingly. */
  readonly #unwritable = new Map<CloudSignInHarness, { problem: string; at: number }>()
  readonly #offline = new OfflineRenewals()
  #ownershipTracked = false
  #ownershipReady = false
  readonly #offered = new Map<string, string>()
  /** A failed write left the harness behind the cloud. */
  #behind = false
  #hurried = 0
  readonly #wakeRetryMs: readonly number[]
  readonly #checkMs: number
  readonly #wakeHoldMs: number
  /** Harnesses whose refresh lock a wake holds now: a write to them doesn't take it again. */
  readonly #held = new Set<CloudSignInHarness>()
  /** Pairs taken from the cloud, counted for what a wake reports. */
  #taken = 0
  /** Told of each sign-in written here from another device (`arrived`). */
  readonly #arrived: (harness: CloudSignInHarness) => void
  /** Harnesses whose sign-in waits for the store the harness makes as it first runs (`SignInStoreNotMade`), logged once. */
  readonly #storeless = new Set<CloudSignInHarness>()
  /** The cloud's list as last read, when its cloud says its changes; `stale` once something may have changed it. */
  #listedHeld: { listed: CloudSignInsListed; at: number; stale: boolean } | undefined
  /** Counts what made the list stale, so a word heard during a read isn't lost to it. */
  #listedAsked = 0
  /** The cloud's list as this check read it, if it did: a key sent before and missing there now is sent again. */
  #listedNow: CloudSignInsListed | undefined

  constructor(options: {
    accounts: HarnessAccounts
    capabilities: ProviderRegistry<ProviderAccountCapability>
    store: CloudSignInStore
    deviceAccounts?: (scope: string, current: () => boolean) => DeviceAccounts
    /** Where the person's choice is kept. */
    dataRoot: string
    onChange: (state: CloudSignInsState) => void
    /**
     * Another device's sign-in or key was written here. The models its harness lists can change with it (a harness
     * that serves several providers gains one), while what its model list is cached by stays the same.
     */
    arrived?: (harness: CloudSignInHarness) => void
    /** How often the harnesses are read while there's somewhere to send; shorter in tests. */
    checkMs?: number
    /** The waits between checks after a wake; shorter in tests. */
    wakeRetryMs?: readonly number[]
    /** The longest a wake holds the harnesses' refresh locks; shorter in tests. */
    wakeHoldMs?: number
  }) {
    this.#wakeRetryMs = options.wakeRetryMs ?? WAKE_RETRY_MS
    this.#checkMs = options.checkMs ?? CHECK_MS
    this.#wakeHoldMs = options.wakeHoldMs ?? WAKE_HOLD_MS
    this.#accounts = options.accounts
    this.#capabilities = options.capabilities
    const store = options.store
    this.#localStore = !store.scope && !store.enrollment && !store.deviceSignIns
    this.#currentScope = () => store.scope?.()
    this.#enrollment = () => {
      const owner = store.enrollment ? store.enrollment() : store.scope ? store.scope() : "local"
      return owner && createHash("sha256").update(owner).digest("hex")
    }
    // Check before dispatch and before consuming the reply. Even two removals from one list
    // can straddle a change of account, enrollment or sharing choice.
    const guarded = <Args extends unknown[], Result>(call: (...args: Args) => Promise<Result>, changes = true) => async (...args: Args): Promise<Result> => {
      if (!this.#sameCheck()) throw new Error("The sign-in or sharing choice changed.")
      try {
        const result = await call(...args)
        if (!this.#sameCheck()) throw new Error("The sign-in or sharing choice changed.")
        return result
      } finally {
        if (changes) this.#listedStale()
      }
    }
    this.#store = {
      usageOwner: store.usageOwner,
      blocked: () => store.blocked(),
      deviceSignIns: store.deviceSignIns && guarded(store.deviceSignIns.bind(store), false),
      publishDeviceSignIns: store.publishDeviceSignIns && guarded(store.publishDeviceSignIns.bind(store), false),
      list: guarded(store.list.bind(store), false),
      put: guarded(store.put.bind(store)),
      remove: guarded(store.remove.bind(store)),
      putAccount: guarded(store.putAccount.bind(store)),
      removeAccount: guarded(store.removeAccount.bind(store)),
      share: guarded(store.share.bind(store)),
      pull: guarded(store.pull.bind(store), false),
      refresh: guarded(store.refresh.bind(store)),
      join: guarded(store.join.bind(store)),
      takeKey: guarded(store.takeKey.bind(store), false),
      disconnect: guarded(store.disconnect.bind(store)),
    }
    const { deviceSignIns, publishDeviceSignIns } = this.#store
    if (deviceSignIns && publishDeviceSignIns) {
      const local = options.deviceAccounts ?? ((scope, current) => deviceAccounts(this.#accounts, this.#capabilities, scope, current))
      this.#makeDevices = (scope) => new DeviceSignInSync(
        local(scope, () => !this.#stopped && this.#sameCheck()),
        { deviceSignIns, publishDeviceSignIns },
        () => {
          for (const capability of this.#capabilities.list()) this.#arrived(capability.provider)
        },
      )
    }
    for (const { provider, usageProbes } of this.#capabilities.list()) {
      if (usageProbes) usageProbes.mayRefresh = fingerprint => this.#mayRefresh(provider, fingerprint)
    }
    this.#choicePath = join(options.dataRoot, "cloud", "sign-ins.json")
    this.#onChange = options.onChange
    this.#arrived = options.arrived ?? (() => {})
    this.#loaded = readFile(this.#choicePath, "utf8").then(
      (text) => {
        const choice = ChoiceSchema.parse(JSON.parse(text))
        if ("offline" in choice) this.#offline.receipts = choice.offline ?? []
        if ("offered" in choice) for (const [harness, token] of Object.entries(choice.offered ?? {})) this.#offered.set(harness, token)
        this.#sharing = choice.sharing
        if ("machineEnrollment" in choice) this.#machineEnrollment = choice.machineEnrollment
        if ("deviceEnrollment" in choice) this.#deviceEnrollment = choice.deviceEnrollment
        if ("shared" in choice) this.#machineEnrollment ??= choice.shared?.enrollment
        if ("releasing" in choice) this.#releasing = choice.releasing ?? []
        if ("withdrawing" in choice) this.#withdrawing = new Set(choice.withdrawing)
        this.#accessOnly = "accessOnly" in choice && choice.accessOnly === true
        this.#inStep = choice.inStep
        this.#declined = new Set("declined" in choice ? (choice.declined ?? []) : [])
        this.#keysTaken = new Set("keysTaken" in choice ? (choice.keysTaken ?? []) : [])
        if ("shared" in choice) this.#savedShared = choice.shared
        this.#ownershipTracked = ("ownershipTracked" in choice && choice.ownershipTracked === true) || (!this.#machineEnrollment && !Object.keys(this.#inStep).length)
        this.#ownershipReady = this.#ownershipTracked
      },
      (cause: unknown) => {
        if (!(cause instanceof Error && "code" in cause && cause.code === "ENOENT")) throw new Error("Cannot read sign-in ownership")
        this.#ownershipReady = this.#ownershipTracked = true
      },
    )
  }

  #mayRefresh(harness: string, fingerprint: string): boolean {
    return !this.#offline.owns(harness, fingerprint) && this.#available(harness, fingerprint)
  }

  #available(harness: string, fingerprint: string): boolean {
    if (!this.#ownershipReady || this.#held.has(harness) || this.#offered.get(harness) === fingerprint || this.#inStep[harness]?.token === fingerprint) return false
    if (this.#releasing.some(row => row.harness === harness && row.token === fingerprint)) return false
    const kept = this.#listedNow?.kept.find(row => row.harness === harness && row.source === "shared")
    return !kept || (!!kept.token && kept.token !== fingerprint)
  }

  /** A selection can change while the previous account is still shared or pinned. */
  async #mayRenew(harness: string, account: string): Promise<boolean> {
    if (!this.#ownershipReady || this.#held.has(harness)) return false
    if (this.#offline.receipts.some(row => row.harness === harness && row.account === account)) return false
    if (!this.#releasing.some(row => row.harness === harness) && !this.#offered.has(harness) && !this.#inStep[harness] && !this.#listedNow?.kept.some(row => row.harness === harness && row.source === "shared")) return true
    const capability = this.#capabilities.get(harness)
    const adapter = capability?.cloudSignIn
    if (!capability || !adapter?.chain || !adapter.mirror) return false
    const env = await capability.accountEnv(account === "default" ? null : account, childProcessEnv(process.env))
    const chain = await adapter.chain(env)
    const token = chain && adapter.mirror.token(chain.payload)
    return !!token && this.#mayRefresh(harness, chainFingerprint(token))
  }

  #sameCheck(): boolean {
    return this.#checkedChoice === this.#choice && this.#checkedScope === this.#currentScope() && this.#checkedEnrollment === this.#enrollment()
  }

  /** A legacy receipt proves machine sharing only for the enrollment that sent it. */
  get #shares(): boolean {
    return this.#sharing !== false && (this.#localStore || (!!this.#machineEnrollment && this.#machineEnrollment === this.#enrollment()))
  }

  #consent(): Pick<CloudSignInsState, "sharing" | "deviceSharing" | "enrollment" | "offlineRenewals"> {
    const enrollment = this.#enrollment()
    const sharing = this.#shares
    if (this.#localStore || !enrollment) return { sharing }
    const deviceSharing = sharing && this.#deviceEnrollment === enrollment
    const offlineRenewals = deviceSharing ? this.#offline.rows(enrollment) : []
    return { sharing, enrollment, deviceSharing, ...(offlineRenewals.length && { offlineRenewals }) }
  }

  /**
   * Signed out, only remove old imports. An enrolled computer shares named accounts even without compute.
   */
  start(): void {
    void this.#loaded.then(() => {
      if (this.#shares || this.#withdrawing.size || this.#makeDevices) void this.#look()
    })
  }

  usageViewer() {
    return this.#accounts.usage.scoped.viewer()
  }

  invalidateUsage(): void {
    this.#accounts.usage.scoped.invalidate()
    this.#onChange(this.#sameCheck() ? { ...this.#state, ...this.#consent() } : { ...this.#consent(), harnesses: [] })
  }

  /** The host is stopping: no check starts the timer again. */
  stop(): void {
    this.#stopped = true
    this.#accounts.usage.scoped.invalidate()
    this.#rest()
  }

  #rest(): void {
    clearInterval(this.#timer)
    this.#timer = undefined
  }

  /**
   * The machine woke. While it slept the cloud may have refreshed a sign-in this Mac shares (for machines that ran),
   * or holds one that lapsed and refreshes it as this Mac reads (`returned` in the gateway). A harness whose token
   * lapsed meanwhile refreshes as soon as it can reach its provider, and on the pair this Mac still holds it would
   * present a token the cloud moved past. So this Mac first takes each shared harness's own refresh lock, as another
   * of its processes would, then checks now and closely after while the network comes back, writes the cloud's pair,
   * and lets go: a harness waiting on the lock reads the store again and runs on that pair.
   */
  wake(): void {
    this.#listedStale()
    const woke = performance.now()
    const taken = this.#taken
    const waking = (async () => {
      const release = await this.#holdRefreshes()
      const heldMs = Math.round(performance.now() - woke)
      let checks = 0
      try {
        checks += 1
        await this.#look()
        for (const wait of this.#wakeRetryMs) {
          if (this.#reached || !this.#shares) break
          await new Promise((resolve) => setTimeout(resolve, wait).unref())
          if (performance.now() - woke > this.#wakeHoldMs) release.now()
          checks += 1
          await this.#look()
        }
      } finally {
        release.now()
      }
      // How long taking the locks took, and how many checks it took to reach the cloud: what a slow wake is read by.
      const fields = { ms: Math.round(performance.now() - woke), heldMs, checks, held: release.harnesses.join(",") || "none", took: this.#taken - taken }
      if (this.#reached) hostLog("cloud", "in step with Mako Cloud after waking", fields)
      else hostWarn("cloud", "Mako Cloud wasn't reached after waking; the minute's check goes on", fields)
    })()
    const settled = waking.catch(() => undefined).finally(() => {
      if (this.#waking === settled) this.#waking = undefined
    })
    this.#waking = settled
  }

  /**
   * Takes the refresh lock of every harness this Mac shares that refreshes under one, each held until `now()` or the
   * hold's limit. Resolves once each is held or found busy; the harnesses held are named for the log.
   */
  async #holdRefreshes(): Promise<{ harnesses: CloudSignInHarness[]; now(): void }> {
    await this.#loaded
    let letGo = () => {}
    const released = new Promise<void>((resolve) => {
      letGo = resolve
      // `wake` lets go between checks; this is only the bound should a check itself never end.
      setTimeout(resolve, this.#wakeHoldMs * 2).unref()
    })
    const harnesses: CloudSignInHarness[] = []
    if (this.#shares)
      await Promise.all(
        this.#capabilities.list().map(async (capability) => {
          const harness = CloudSignInHarnessSchema.safeParse(capability.provider)
          const hold = capability.cloudSignIn?.mirror?.hold?.bind(capability.cloudSignIn.mirror)
          if (!harness.success || !hold || !this.#inStep[harness.data]) return
          const launch = await this.#accounts.launch(harness.data, childProcessEnv(process.env), { trackCredential: false }).catch(() => undefined)
          if (!launch || isApiKeyAccount(launch.account.name)) return
          const env = launch.env
          await new Promise<void>((held) => {
            const holding = async () => {
              try {
                await hold(env, async () => {
                  this.#held.add(harness.data)
                  harnesses.push(harness.data)
                  held()
                  await released
                  this.#held.delete(harness.data)
                }, WAKE_HOLD_WAIT_MS)
              } catch (error) {
                hostWarn("cloud", "a harness's refresh lock wasn't held after waking", { harness: harness.data, problem: problemOf(error) })
              } finally {
                held()
              }
            }
            void holding()
          })
        }),
      )
    return { harnesses, now: () => letGo() }
  }

  /**
   * Resolves once a harness may start on its sign-in: at once, or after a wake when the check has taken the cloud's
   * newest pair, waiting at most `LAUNCH_WAIT_MS`. A harness started on the pair before that would refresh it itself.
   */
  async inStep(): Promise<void> {
    const waking = this.#waking
    if (!waking) return
    let timer: NodeJS.Timeout | undefined
    await Promise.race([waking, new Promise((resolve) => { timer = setTimeout(resolve, LAUNCH_WAIT_MS) })])
    clearTimeout(timer)
  }

  /**
   * The last check as it stands, never a new one: what something that only says where the sign-ins stand reads (the
   * line turning the cloud on), hearing of each new check through `onChange`. It reads no harness's store and nothing
   * of the cloud. With sharing off there's no check to follow: the person keeps the sign-ins on this Mac.
   */
  async current(): Promise<CloudSignInsState> {
    await this.#loaded
    if (!this.#shares) return { ...this.#consent(), harnesses: [] }
    return this.#sameCheck() ? { ...this.#state, ...this.#consent() } : { ...this.#consent(), harnesses: [] }
  }

  /** The last check, or a new one when there's none or it's stale: for Settings, which a person opened to see them. */
  async state(): Promise<CloudSignInsState> {
    await this.#loaded
    const checkedAt = this.#state.checkedAt ? Date.parse(this.#state.checkedAt) : 0
    if (!this.#sameCheck() || !this.#state.harnesses.length || (!this.#timer && Date.now() - checkedAt > FRESH_MS)) return this.check()
    return this.#state
  }

  async setOfflineRenewal(approval: string, enabled: boolean): Promise<CloudSignInsState> {
    await this.#loaded
    const enrollment = this.#enrollment()
    if (!enrollment || enrollment !== this.#deviceEnrollment || !this.#shares || !this.#sameCheck() || !this.#offline.choose(enrollment, approval, enabled)) return this.current()
    this.#choice++
    this.invalidateUsage()
    await this.#save()
    return this.check()
  }

  /** The person's choice. Turning it off takes back from Mako Cloud every sign-in this Mac gave it. */
  async share(sharing: boolean, approvedEnrollment?: string): Promise<CloudSignInsState> {
    const enrollment = this.#enrollment()
    await this.#loaded
    if (approvedEnrollment !== undefined && (!enrollment || approvedEnrollment !== enrollment || enrollment !== this.#enrollment())) return this.current()
    if (sharing && (!enrollment || enrollment !== this.#enrollment())) return this.current()
    const choice = ++this.#choice
    this.#sharing = sharing
    this.invalidateUsage()
    this.#deviceWithdrawal = undefined
    if (sharing && enrollment) {
      this.#machineEnrollment = enrollment
      if (this.#deviceEnrollment !== enrollment) this.#deviceEnrollment = approvedEnrollment
      this.#withdrawing.delete(enrollment)
    } else {
      this.#machineEnrollment = undefined
      this.#deviceEnrollment = undefined
      for (const receipt of this.#offline.receipts) if (receipt.enrollment === enrollment) receipt.withdrawing = true
      this.#offline.reset()
      this.#rest()
      if (enrollment) {
        this.#withdrawing.add(enrollment)
        // Turning sharing off is intent. An offline withdrawal must survive restart and
        // another enrollment's successful listing without releasing this grant.
        const reserve = (harness: string, token: string) => {
          if (!this.#releasing.some(row => row.enrollment === enrollment && row.harness === harness && row.token === token))
            this.#releasing.push({ enrollment, harness, token })
        }
        for (const [harness, step] of Object.entries(this.#inStep)) reserve(harness, step.token)
        for (const [harness, token] of this.#offered) reserve(harness, token)
        for (const kept of this.#listedNow?.kept ?? []) if (kept.source === "shared" && kept.token) reserve(kept.harness, kept.token)
      }
      this.#inStep = {}
      this.#sent.clear()
      this.#accountsSent.clear()
    }
    // Commit intent before contacting the account. The next check runs after any outstanding
    // publication and only withdraws from the enrollment that made this choice.
    await this.#save()
    if (choice !== this.#choice || enrollment !== this.#enrollment()) return this.current()
    hostLog("cloud", sharing ? "sharing sign-ins with Mako Cloud" : "no longer sharing sign-ins")
    const result = await this.check()
    if (choice === this.#choice && enrollment && enrollment === this.#enrollment() && this.#withdrawing.has(enrollment) && !(result.blocked === "no-cloud" && this.#deviceWithdrawal === enrollment))
      throw new Error("Sharing is off here. Reconnect this device to its account to finish removing its shared sign-ins.")
    return result
  }

  #stillShared(enrollment: string | undefined, kept: CloudKeptSignIn[]) {
    return this.#releasing.filter(row => row.enrollment !== enrollment || kept.some(entry =>
      entry.source === "shared" && entry.harness === row.harness && (!entry.token || entry.token === row.token)))
  }

  /** A lost reply can mean that a withdrawal succeeded. Always read ownership again before resuming. */
  async #withdraw(enrollment: string, devicesOnly: boolean): Promise<void> {
    try {
      await this.#saving
      if (this.#devices && this.#deviceWithdrawal !== enrollment) {
        await this.#devices.withdraw(this.#offline.receipts.some(row => row.enrollment === enrollment))
        if (!this.#sameCheck()) return
        if (this.#offline.confirmed(enrollment, [])) await this.#save()
        this.#deviceWithdrawal = enrollment
      }
      // A revoked compute grant cannot prevent a device withdrawal. Keep the machine work pending for a later grant.
      if (devicesOnly) return
      const listed = await this.#store.list()
      for (const listing of listed.signIns) if (listing.mine) await this.#store.remove(listing.harness)
      for (const listing of listed.accounts ?? []) if (listing.mine) await this.#store.removeAccount(listing.harness, listing.account)
      const leaving = listed.kept.filter(kept => kept.source === "shared" && kept.mine)
      for (const kept of leaving) await this.#store.disconnect(kept.harness)
      if (!this.#sameCheck()) return
      // Leaving a shared login can leave another device holding the same grant. A lost
      // disconnect reply also comes through here, with that peer already the sole holder.
      const remaining = leaving.length ? (await this.#store.list()).kept : listed.kept
      if (!this.#sameCheck()) return
      this.#withdrawing.delete(enrollment)
      this.#releasing = this.#stillShared(enrollment, remaining)
      this.#listedNow = undefined
      this.#offered.clear()
      await this.#save()
    } catch {
      hostWarn("cloud", "withdrawing shared sign-ins will resume from the account’s next ownership report")
    }
  }

  /**
   * Reads every harness now and sends what changed; one check at a time. A call during one gets the check after
   * it, which every call meanwhile shares, so what it's told was read after it asked.
   */
  check(): Promise<CloudSignInsState> {
    this.#asked = true
    this.#listedStale()
    return this.#look()
  }

  /**
   * The account's stream said its sign-ins changed (`sign-ins-changed`), or may have said so unheard (a gap, a new
   * link): a check reads them again now, unless the list held is already at `revision`. A refresh the cloud waits for
   * this Mac to ask for is heard this way, as it was by the minute's read.
   */
  heard(revision?: number): void {
    // While off, only reconnects (no revision) need to resume unfinished withdrawals.
    if (!this.#shares && (revision !== undefined || !this.#withdrawing.size)) return
    const held = this.#listedHeld?.listed.revision
    if (held !== undefined && revision !== undefined && revision <= held) return
    this.#listedStale()
    void this.#look()
  }

  #listedStale(): void {
    this.#listedAsked += 1
    if (this.#listedHeld) this.#listedHeld.stale = true
  }

  /** A check nobody asked for (the timer's, a start's, a wake's): with nowhere to send, it reads no harness's store. */
  #look(): Promise<CloudSignInsState> {
    if (this.#checking)
      return (this.#next ??= this.#checking.then(
        () => undefined,
        () => undefined,
      ).then(() => {
        this.#next = undefined
        return this.#look()
      }))
    this.#checking = this.#check().finally(() => {
      this.#checking = undefined
    })
    return this.#checking
  }

  #schedule(): void {
    if (this.#timer || this.#stopped) return
    this.#timer = setInterval(() => void this.#look(), this.#checkMs)
    this.#timer.unref()
  }

  async #save(): Promise<void> {
    const choice: z.input<typeof ChoiceSchema> = { version: 2, inStep: this.#inStep }
    if (this.#ownershipTracked) choice.ownershipTracked = true
    if (this.#offline.receipts.length) choice.offline = this.#offline.receipts
    if (this.#offered.size) choice.offered = Object.fromEntries(this.#offered)
    if (this.#sharing !== undefined) choice.sharing = this.#sharing
    if (this.#machineEnrollment) choice.machineEnrollment = this.#machineEnrollment
    if (this.#deviceEnrollment) choice.deviceEnrollment = this.#deviceEnrollment
    if (this.#releasing.length) choice.releasing = this.#releasing
    if (this.#withdrawing.size) choice.withdrawing = [...this.#withdrawing]
    if (this.#accessOnly) choice.accessOnly = true
    if (this.#declined.size) choice.declined = [...this.#declined].sort()
    if (this.#keysTaken.size) choice.keysTaken = [...this.#keysTaken].sort()
    const enrollment = this.#checkedEnrollment
    if (enrollment && (this.#sent.size || this.#since.size))
      choice.shared = { enrollment, sent: Object.fromEntries(this.#sent), since: Object.fromEntries(this.#since) }
    const text = JSON.stringify(choice)
    // A slow earlier write must never undo a newer choice on restart.
    this.#saving = this.#saving.catch(() => undefined).then(() => publishFile(this.#choicePath, text, { mode: 0o600, dirMode: 0o700 }))
    await this.#saving
  }

  async #check(): Promise<CloudSignInsState> {
    await this.#loaded
    const asked = this.#asked
    this.#asked = false
    // On cold start the account finishes restoring this device while blocked() waits for it.
    this.#checkedChoice = this.#choice
    const before = this.#currentScope()
    const blocked = await this.#store.blocked().catch(() => "signed-out" as const)
    const scope = this.#currentScope()
    if (this.#checkedChoice !== this.#choice || (before !== undefined && before !== scope)) return this.current()
    const enrollment = this.#enrollment()
    // A new device enrollment or account has its own revisions and approvals. Never borrow the previous report.
    if (this.#checkedScope !== scope || this.#checkedEnrollment !== enrollment) {
      this.#ownershipReady = this.#ownershipTracked
      this.#offline.reset()
      this.#accounts.usage.scoped.invalidate()
      this.#devices = undefined
      this.#checkedEnrollment = enrollment
      this.#checkedScope = scope
      this.#state = { ...this.#consent(), harnesses: [] }
      this.#listedHeld = undefined
      this.#listedNow = undefined
      this.#sent.clear()
      this.#since.clear()
      // A restart of the same enrollment takes up what it sent: an unchanged sign-in isn't sent again.
      const saved = this.#savedShared
      this.#savedShared = undefined
      if (saved && enrollment && saved.enrollment === enrollment) {
        for (const [name, sent] of Object.entries(saved.sent)) {
          const harness = CloudSignInHarnessSchema.safeParse(name)
          if (harness.success) this.#sent.set(harness.data, sent)
        }
        for (const [name, since] of Object.entries(saved.since)) {
          const harness = CloudSignInHarnessSchema.safeParse(name)
          if (harness.success) this.#since.set(harness.data, since)
        }
      }
      this.#accountsSent.clear()
      this.#renewedAt.clear()
    }
    // Older rotating-only installs saved no enrollment. A matching pair still held for
    // this device proves the earlier machine relationship without sending anything.
    const legacy = !blocked && enrollment && !this.#machineEnrollment && this.#sharing !== false && Object.keys(this.#inStep).length > 0
    const listed = !blocked && (this.#shares || legacy) ? await this.#listed() : undefined
    if (!this.#sameCheck()) return this.current()
    if (legacy && listed?.kept.some(row => row.mine && row.source === "shared" && row.token && this.#inStep[row.harness]?.token === row.token)) {
      this.#machineEnrollment = enrollment
      await this.#save()
    }
    const send = this.#shares && !blocked && !!listed
    if (!this.#sameCheck()) return this.current()
    this.#ownershipReady = this.#ownershipTracked || !this.#shares || !!blocked || !!listed
    if (listed) {
      this.#ownershipTracked = true
      this.#listedNow = listed
      this.#offered.clear()
      // Re-enabled before withdrawal finished. Only this enrollment can confirm release.
      const remaining = this.#stillShared(enrollment, listed.kept)
      if (remaining.length !== this.#releasing.length) {
        this.#releasing = remaining
        await this.#save()
      }
    }
    const connected = enrollment && blocked !== "signed-out"
    const devices = this.#devices ??= this.#makeDevices?.(enrollment ?? "signed-out")
    let retry = false
    if (devices) {
      try {
        if (!connected || !this.#shares || this.#deviceEnrollment !== enrollment) {
          this.#accounts.usage.scoped.invalidate()
          await devices.clear()
        } else {
          const confirm = this.#accounts.usage.scoped.begin()
          const owner = this.#store.usageOwner?.()
          const slots = await devices.check(({ harness, account }) => this.#mayRenew(harness, account), this.#accessOnly ? undefined : (local, held) =>
            this.#offline.prepare(enrollment, local, held, this.#accounts, this.#capabilities,
              (harness, fingerprint) => this.#available(harness, fingerprint), () => this.#sameCheck() && !this.#stopped, () => this.#save()),
            async renewals => {
              if (this.#sameCheck() && this.#offline.confirmed(enrollment, renewals)) await this.#save()
            }, owner)
          confirm(slots, () => !!owner && owner === this.#store.usageOwner?.() && !this.#stopped && this.#sameCheck()
            && this.#shares && this.#deviceEnrollment === enrollment && this.#checkedEnrollment === enrollment)
        }
      } catch {
        this.#accounts.usage.scoped.invalidate()
        retry = true
        hostWarn("cloud", "device accounts will be checked again")
      }
      if (!this.#sameCheck()) return this.current()
    }
    if (!this.#shares && connected && (!blocked || devices) && this.#withdrawing.has(enrollment)) {
      await this.#withdraw(enrollment, blocked === "no-cloud")
      if (!this.#sameCheck()) return this.current()
    }
    // The timer runs only while there's somewhere to send; what unblocks it is the account's change, which checks.
    const withdrawing = enrollment && this.#withdrawing.has(enrollment) && this.#deviceWithdrawal !== enrollment
    if ((this.#shares && !blocked) || retry || (devices && connected && ((this.#shares && this.#deviceEnrollment === enrollment) || withdrawing))) this.#schedule()
    else this.#rest()
    if ((!this.#shares || blocked) && !asked) {
      // No machine sign-ins to send. Keep the previous report until someone asks for another.
      this.#reached = true
      const same = this.#state.blocked === blocked && this.#state.sharing === this.#shares
      const state: CloudSignInsState = { ...this.#consent(), checkedAt: new Date().toISOString(), harnesses: same ? this.#state.harnesses : [] }
      if (blocked) state.blocked = blocked
      this.#state = state
      this.#onChange(this.#state)
      return this.#state
    }
    this.#reached = blocked !== undefined || listed !== undefined
    // What this Mac sent before it last started, so a harness signed out meanwhile is removed there too.
    const mine = new Set<CloudSignInHarness>(send && !this.#sent.size ? (listed?.signIns ?? []).filter((listing) => listing.mine).map((listing) => listing.harness) : [])
    const kept = new Map((listed?.kept ?? []).map((signIn) => [signIn.harness, signIn]))
    const choiceNow = () => JSON.stringify([this.#inStep, [...this.#declined].sort(), [...this.#keysTaken].sort(), [...this.#sent], [...this.#since]])
    const inStepBefore = choiceNow()
    this.#behind = false
    const harnesses = await Promise.all(
      this.#capabilities.list().flatMap((capability) => {
        const harness = CloudSignInHarnessSchema.safeParse(capability.provider)
        const adapter = capability.cloudSignIn
        if (!harness.success || !adapter) return []
        const read = adapter.mirror && adapter.chain && !this.#accessOnly
          ? () => this.#mirror(harness.data, { chain: adapter.chain!.bind(adapter), mirror: adapter.mirror! }, send, kept.get(harness.data), mine.has(harness.data))
          : () => this.#sync(harness.data, send, mine.has(harness.data))
        return [this.#inTurn(harness.data, read)]
      }),
    )
    if (!this.#sameCheck()) return this.current()
    if (send && listed) await this.#accountSignIns(listed, harnesses)
    if (!this.#sameCheck()) return this.current()
    if (choiceNow() !== inStepBefore)
      try {
        await this.#save()
      } catch (error) {
        hostWarn("cloud", "the sign-ins' state wasn't saved", { problem: problemOf(error) })
      }
    if (this.#behind && this.#hurried < HURRY_TRIES) {
      this.#hurried += 1
      setTimeout(() => {
        this.#listedStale()
        void this.#look()
      }, HURRY_MS).unref()
    } else if (!this.#behind) this.#hurried = 0
    if (!this.#sameCheck()) return this.current()
    const state: CloudSignInsState = { ...this.#consent(), checkedAt: new Date().toISOString(), harnesses }
    if (blocked) state.blocked = blocked
    this.#state = state
    this.#onChange(this.#state)
    return this.#state
  }

  /** Runs one harness's sign-in work after any still under way for it. */
  #inTurn<Result>(harness: CloudSignInHarness, work: () => Promise<Result>): Promise<Result> {
    const turn = (this.#harnessTurns.get(harness) ?? Promise.resolve()).catch(() => undefined).then(work)
    this.#harnessTurns.set(harness, turn)
    void turn.finally(() => {
      if (this.#harnessTurns.get(harness) === turn) this.#harnessTurns.delete(harness)
    }).catch(() => undefined)
    return turn
  }

  /**
   * What the cloud holds; a read that fails leaves the rows without it rather than failing them. A cloud that says each
   * change to it is read again only once one may have come (`heard`, `#listedStale`) or past `LISTED_SAFETY_MS`; any
   * other is read at every check, as it always was.
   */
  async #listed(): Promise<CloudSignInsListed | undefined> {
    const held = this.#listedHeld
    if (held && !held.stale && Date.now() - held.at < LISTED_SAFETY_MS) {
      this.#listedNowAt = held.at
      return held.listed
    }
    const asked = this.#listedAsked
    try {
      const at = Date.now()
      const listed = await this.#store.list()
      this.#listedNowAt = at
      // A word heard while the read was on its way may be of a change after it was answered: read again next time.
      this.#listedHeld = listed.revision === undefined ? undefined : { listed, at: Date.now(), stale: this.#listedAsked !== asked }
      return listed
    } catch (error) {
      hostWarn("cloud", "Mako Cloud's sign-ins weren't read", { problem: problemOf(error) })
      return undefined
    }
  }

  /**
   * One rotating sign-in, kept the same here and in the cloud. Which side moved is read from the fingerprint both
   * last had (`inStep`): the cloud refreshed (written here), the harness refreshed or signed in again here (sent
   * up; the cloud says if it's behind), a refresh the harness made on a token the cloud had moved past cleared it
   * here (written back), or the person signed out here (taken back from the cloud).
   */
  async #mirror(
    harness: CloudSignInHarness,
    adapter: { chain: NonNullable<CloudSignInCapability["chain"]>; mirror: CloudSignInMirror },
    send: boolean,
    kept: CloudKeptSignIn | undefined,
    sentBefore: boolean,
  ): Promise<CloudSignInRow> {
    try {
      const launch = await this.#accounts.launch(harness, childProcessEnv(process.env), { trackCredential: false })
      if (await this.#devices?.local.isImported(harness, launch.account.name))
        return { harness, status: "waiting", label: null, expiresAt: null }
      if (isApiKeyAccount(launch.account.name)) {
        // A key account is selected: its key goes as it is, and a chain the cloud kept for this Mac's sign-in before
        // goes, or machines would run on it rather than the key.
        if (send && kept?.source === "shared" && kept.mine) {
          await this.#store.disconnect(harness)
          delete this.#inStep[harness]
          hostLog("cloud", "a key account is selected; Mako Cloud no longer keeps this Mac's sign-in", { harness, token: kept.token ?? null })
        }
        return await this.#sync(harness, send, sentBefore)
      }
      const env = launch.env
      // A read that fails (a locked keychain, a file mid-write) is a problem to show, never a sign-out to pass on.
      const local = await adapter.chain(env)
      const held = local ? adapter.mirror.token(local.payload) : null
      const here = held ? chainFingerprint(held) : null
      const label = local?.label ?? (await this.#email(harness, launch.account.name))
      const row = (shown: CloudKeptSignIn | undefined, status: CloudSignInRow["status"] = here ? "sent" : "signed-out"): CloudSignInRow => {
        const result: CloudSignInRow = { harness, status, label: shown?.label ?? label, expiresAt: shown?.expiresAt ?? null, rotates: true }
        if (shown) result.kept = shown
        const step = this.#inStep[harness]
        if (step && shown?.token === step.token) result.inStepAt = step.at
        return result
      }
      if (!send) return row(kept?.source === "shared" && kept.mine ? kept : undefined, here ? "waiting" : "signed-out")
      // A valid local login can have no refresh token. Only an empty store can take another device's login.
      if (local && !here && kept?.source === "shared") return row(kept, "waiting")
      // What an earlier build sent of it, access alone, goes: the cloud now has the whole of it.
      if (sentBefore || this.#sent.has(harness)) {
        await this.#store.remove(harness)
        this.#sent.delete(harness)
      }
      const ours = kept?.source === "shared" && kept.mine ? kept : undefined
      // Before the cloud may move a sign-in, this Mac proves it can follow, once a run: it writes back what the store
      // holds. A store that refuses isn't shared, or is taken back from the cloud, and goes as access alone; its
      // harness keeps refreshing it, so the cloud never moves a pair this Mac can't write.
      const refused = this.#unwritable.get(harness)
      if (local && here && !this.#writable.has(harness) && !(kept?.source === "shared" && !kept.mine && kept.state !== "needs-reconnect")) {
        if (!refused || Date.now() - refused.at >= UNWRITABLE_RETRY_MS) {
          try {
            if (!(await adapter.mirror.write(env, local, here, this.#held.has(harness)))) return row(ours)
            this.#writable.add(harness)
            this.#unwritable.delete(harness)
          } catch (error) {
            const problem = problemOf(error)
            if (refused?.problem !== problem) hostWarn("cloud", "a harness's sign-in can't be written on this Mac, so Mako Cloud doesn't refresh it", { harness, problem })
            this.#unwritable.set(harness, { problem, at: Date.now() })
          }
        }
        const stillRefused = this.#unwritable.get(harness)
        if (stillRefused) {
          if (ours) {
            await this.#store.disconnect(harness)
            delete this.#inStep[harness]
          }
          const sent = await this.#sync(harness, send, sentBefore)
          return { ...sent, rotates: true, status: "failed", problem: localWords(`Mako can't update this sign-in on this Mac (${stillRefused.problem}), so Mako Cloud doesn't refresh it; it's sent as it is`) }
        }
      }
      if (!ours) {
        if (kept?.source === "shared" && !kept.mine && kept.state !== "needs-reconnect") {
          // Another device's, still working, and nothing here: this Mac takes it, so its harness is signed in already
          // and the person never signs in twice. A sign-in of this Mac's own stays this Mac's.
          if (!here && !this.#declined.has(harness) && !this.#devices?.hasPeer(harness)) {
            const taken = await this.#join(harness, adapter, env)
            if (taken) return row(taken, "sent")
          }
          return row(kept, here ? "waiting" : "offered")
        }
        if (!local || !here) return row(undefined)
        this.#declined.delete(harness)
        return row(await this.#send(harness, adapter, env, local, here))
      }
      const cloud = ours.token ?? null
      if (here && here === cloud) {
        this.#agree(harness, here)
        // Some providers keep the grant when they replace access. A lost reply
        // must be recoverable from the next listing, including after restart.
        if (ours.state === "connected" && ours.refreshedAt && await this.#newerAccess(harness, env, ours.expiresAt))
          return row(await this.#take(harness, adapter, env, here, "took newer access for the same grant") ?? ours)
        // Due: this Mac asks for it, holding the harness's own refresh lock (a provider may retire the access token).
        if (ours.refreshDue) return row((await this.#refreshHeld(harness, adapter, env, here)) ?? ours)
        return row(ours)
      }
      const step = this.#inStep[harness]
      if (!here) {
        if (step?.token === cloud || ours.state === "needs-reconnect") {
          // In step, and gone here: the person signed out on this Mac, and the cloud's copy goes with it.
          if (step?.token === cloud) {
            // Signed out here: this Mac leaves the sign-in, which the account's other devices keep if they have it,
            // and doesn't take it back by itself.
            await this.#store.disconnect(harness)
            delete this.#inStep[harness]
            this.#declined.add(harness)
            hostLog("cloud", "signed out on this Mac; it no longer keeps the account's sign-in", { harness, token: cloud })
            return row(undefined)
          }
          return row(ours, "signed-out")
        }
        // Behind, and cleared: the harness refreshed on a token the cloud had moved past. The cloud's goes back.
        const restored = await this.#take(harness, adapter, env, null, "restored a sign-in a stale refresh had cleared")
        return restored ? row(restored, "sent") : row(ours, "signed-out")
      }
      // Unchanged here since both last agreed: the cloud refreshed, and this Mac takes its pair.
      if (step?.token === here) return row(await this.#take(harness, adapter, env, here, "took Mako Cloud's refresh") ?? ours)
      // Changed here: the harness refreshed or signed in again. The cloud takes it, or says it's behind.
      return row(await this.#send(harness, adapter, env, local!, here))
    } catch (error) {
      const problem = problemOf(error)
      if (error instanceof SignInStoreNotMade) {
        // Each minute's check tries again, and the first after the harness has run writes it.
        if (!this.#storeless.has(harness)) hostLog("cloud", "a sign-in waits for its harness to make its store", { harness, problem })
        this.#storeless.add(harness)
        const waiting: CloudSignInRow = { harness, status: "waiting", label: kept?.label ?? null, expiresAt: kept?.expiresAt ?? null, rotates: true }
        if (kept) waiting.kept = kept
        return waiting
      }
      hostWarn("cloud", "a sign-in wasn't kept in step with Mako Cloud", { harness, problem })
      // Behind the cloud and unwritten, the harness holds a pair the cloud moved past: try again in seconds.
      if (kept?.source === "shared" && kept.mine && this.#inStep[harness]?.token !== kept.token) this.#behind = true
      const failed: CloudSignInRow = { harness, status: "failed", label: null, expiresAt: kept?.expiresAt ?? null, problem, rotates: true }
      if (kept) failed.kept = kept
      return failed
    }
  }

  /** A sign-in from another device written here: no longer waiting on a store, and its harness's models read again. */
  #landed(harness: CloudSignInHarness): void {
    if (this.#storeless.delete(harness)) hostLog("cloud", "a sign-in that waited for its harness's store was written", { harness })
    this.#accounts.catalogChanged(harness)
    this.#arrived(harness)
  }

  /** Sends this Mac's sign-in; one the cloud has moved past is replaced here by the cloud's. */
  async #send(
    harness: CloudSignInHarness,
    adapter: { mirror: CloudSignInMirror },
    env: NodeJS.ProcessEnv,
    local: CloudSignInChain,
    here: string,
  ): Promise<CloudKeptSignIn | undefined> {
    // A lost reply can mean the cloud already owns this pair. Keep it reserved until the next list.
    const probes = this.#capabilities.get(harness)?.usageProbes
    if (await probes?.held(here) || probes?.refreshing(here) || !this.#sameCheck() || this.#offline.owns(harness, here)) return undefined
    await this.#reserve(harness, here)
    // A probe may have finished between our first receipt read and reservation.
    const latest = await this.#capabilities.get(harness)?.cloudSignIn?.chain?.(env)
    if (!latest || adapter.mirror.token(latest.payload) !== adapter.mirror.token(local.payload)) return undefined
    if (await probes?.held(here) || probes?.refreshing(here) || !this.#sameCheck() || this.#offline.owns(harness, here)) return undefined
    const shared = await this.#store.share(harness, latest)
    hostLog("cloud", "shared a sign-in with Mako Cloud", { harness, outcome: shared.outcome, token: here, cloud: shared.signIn.token ?? null })
    if (shared.outcome !== "stale") {
      this.#agree(harness, shared.signIn.token ?? here)
      return shared.signIn
    }
    return (await this.#take(harness, adapter, env, here, "took Mako Cloud's newer sign-in")) ?? shared.signIn
  }

  /**
   * Takes the account's sign-in for this Mac: written where the harness reads it, only while it still has none, so a
   * sign-in made here meanwhile is kept. From then on this Mac mirrors it as the device it came from does.
   */
  async #join(harness: CloudSignInHarness, adapter: { mirror: CloudSignInMirror }, env: NodeJS.ProcessEnv): Promise<CloudKeptSignIn | undefined> {
    const taken = await this.#store.join(harness)
    if (!taken) return undefined
    await this.#reserve(harness, taken.token)
    const written = await adapter.mirror.write(env, { label: taken.label, payload: taken.payload }, null, this.#held.has(harness))
    if (!written) {
      hostLog("cloud", "the harness signed in here while Mako took the account's sign-in; read again next check", { harness, to: taken.token })
      return undefined
    }
    this.#writable.add(harness)
    this.#taken += 1
    this.#agree(harness, taken.token)
    this.#landed(harness)
    hostLog("cloud", "took the account's sign-in on this Mac", { harness, token: taken.token })
    return (await this.#listed())?.kept.find((signIn) => signIn.harness === harness)
  }

  /**
   * The person asks for the account's sign-in of `harness` on this Mac, after signing out of it here: it's taken now,
   * as for a Mac that never had one.
   */
  async take(harness: CloudSignInHarness): Promise<CloudSignInsState> {
    await this.#loaded
    if (this.#declined.delete(harness)) await this.#save()
    return this.check()
  }

  async #newerAccess(harness: string, env: NodeJS.ProcessEnv, expiresAt: string | null): Promise<boolean> {
    if (!expiresAt || !(Date.parse(expiresAt) > Date.now())) return false
    const local = await this.#capabilities.get(harness)?.cloudSignIn?.export(env)
    return !!local?.expiresAt && Date.parse(expiresAt) > Date.parse(local.expiresAt)
  }

  /** Writes the cloud's pair into the harness's store, if the store still holds `expected`. */
  async #take(
    harness: CloudSignInHarness,
    adapter: { mirror: CloudSignInMirror },
    env: NodeJS.ProcessEnv,
    expected: string | null,
    why: string,
  ): Promise<CloudKeptSignIn | undefined> {
    const pulled = await this.#store.pull(harness)
    if (!pulled) return undefined
    await this.#reserve(harness, pulled.token)
    if (pulled.token === expected && !await this.#newerAccess(harness, env, pulled.expiresAt)) return undefined
    if (!this.#sameCheck()) return undefined
    const written = await adapter.mirror.write(env, { label: pulled.label, payload: pulled.payload }, expected, this.#held.has(harness))
    if (!written) {
      hostLog("cloud", "the harness's sign-in moved while Mako wrote it; read again next check", { harness, from: expected, to: pulled.token })
      return undefined
    }
    this.#taken += 1
    this.#agree(harness, pulled.token)
    this.#landed(harness)
    const listed = (await this.#listed())?.kept.find((signIn) => signIn.harness === harness)
    // Why the cloud refreshed it, and since when it held it for this Mac: what tells a sleep's catch-up apart.
    hostLog("cloud", why, { harness, from: expected, to: pulled.token, because: listed?.refreshedBecause ?? null, waitedFrom: listed?.waitedFrom ?? null, held: this.#held.has(harness) })
    return listed
  }

  /**
   * Asks the cloud for this sign-in's due refresh while holding the harness's own refresh lock, and writes the new pair
   * before letting go. A provider may retire the access token a refresh replaces (Anthropic does): a harness process
   * that meets the retired one goes to refresh, waits on the lock, and then reads and runs on the new pair, instead of
   * refreshing the old one, being refused, and clearing its store. A harness with no lock gets the pair as soon as the
   * cloud answers. Undefined when the harness holds its lock itself (it's refreshing) or its store moved meanwhile.
   */
  async #refreshHeld(
    harness: CloudSignInHarness,
    adapter: { mirror: CloudSignInMirror },
    env: NodeJS.ProcessEnv,
    here: string,
  ): Promise<CloudKeptSignIn | undefined> {
    const began = performance.now()
    const refresh = async (held: boolean) => {
      const pulled = await this.#store.refresh(harness)
      if (!pulled) return undefined
      await this.#reserve(harness, pulled.token)
      if (pulled.token === here && !await this.#newerAccess(harness, env, pulled.expiresAt)) return pulled.token
      if (!this.#sameCheck()) return undefined
      const written = await adapter.mirror.write(env, { label: pulled.label, payload: pulled.payload }, here, held)
      const fields = { harness, from: here, to: pulled.token, ms: Math.round(performance.now() - began), held }
      if (!written) {
        hostLog("cloud", "the harness's sign-in moved while Mako wrote it; read again next check", fields)
        return undefined
      }
      hostLog("cloud", "refreshed with Mako Cloud", fields)
      this.#taken += 1
      this.#agree(harness, pulled.token)
      return pulled.token
    }
    const hold = adapter.mirror.hold?.bind(adapter.mirror)
    const token = this.#held.has(harness) || !hold
      ? await refresh(this.#held.has(harness))
      : await hold(env, () => refresh(true), WAKE_HOLD_WAIT_MS)
    if (!token) return undefined
    return (await this.#listed())?.kept.find((signIn) => signIn.harness === harness)
  }

  // Persist before a transfer in either direction. A restart without a network must still
  // distinguish other local grants from this one, even after an ambiguous response.
  async #reserve(harness: string, token: string): Promise<void> {
    this.#offered.set(harness, token)
    await this.#save()
    if (!this.#sameCheck()) throw new Error("Sharing changed")
  }

  #agree(harness: CloudSignInHarness, token: string): void {
    if (this.#inStep[harness]?.token === token) return
    this.#inStep[harness] = { token, at: new Date().toISOString() }
  }

  async #sync(harness: CloudSignInHarness, send: boolean, sentBefore: boolean): Promise<CloudSignInRow> {
    const capability = this.#capabilities.get(harness)
    const adapter = capability?.cloudSignIn
    if (!capability || !adapter) return { harness, status: "failed", label: null, expiresAt: null, problem: "This harness can't share its sign-in" }
    try {
      const read = async () => {
        const launch = await this.#accounts.launch(harness, childProcessEnv(process.env), { trackCredential: false })
        const name = launch.account.name
        if (await this.#devices?.local.isImported(harness, name)) return { name, exported: null }
        // A key account's key, the way every key-taking harness shares; one whose harness keeps it in its own store
        // (Codex's auth.json in the account's home) is read there, as any of its sign-ins.
        const exported = isApiKeyAccount(name) && adapter.keySignIn ? await adapter.keySignIn(name) : await adapter.export(launch.env)
        if (exported || isApiKeyAccount(name) || !adapter.keySignIn || capability.mode !== "selectable" || capability.keyRequiresSelection) return { name, exported }
        // The harness's own sign-in can't go to the cloud (Antigravity's Google sign-in) or there's none: a key account
        // kept here can, so the account's machines run signed in on it rather than not at all.
        for (const key of await capability.listAccounts(null)) {
          if (isApiKeyAccount(key.name) && !(await this.#devices?.local.isImported(harness, key.name)))
            return { name: key.name, exported: await adapter.keySignIn(key.name) }
        }
        return { name, exported: null }
      }
      // A read that fails (a locked keychain, a file mid-write) is a problem to show, never a sign-out to pass on.
      let { name, exported } = await read()
      const lapses = exported?.expiresAt ? Date.parse(exported.expiresAt) : Infinity
      if (send && lapses - Date.now() < RENEW_BEFORE_MS && Date.now() - (this.#renewedAt.get(harness) ?? 0) > RENEW_GAP_MS && await this.#mayRenew(harness, name)) {
        this.#renewedAt.set(harness, Date.now())
        hostLog("cloud", "asking a harness to refresh its sign-in before sharing it", { harness })
        await capability.accountUsage(name).catch(() => undefined)
        ;({ name, exported } = await read())
      }
      if (!exported && send && !this.#devices?.hasPeer(harness) && (adapter.keySignIn || adapter.adopt) && capability.mode === "selectable" && !capability.keyRequiresSelection) {
        // Nothing here, and another device gave the account a key for this harness: this Mac keeps it as a key account
        // of its own, so the agent runs here without the key pasted again. One the person removed here stays removed.
        if (this.#keysTaken.delete(harness)) this.#declined.add(harness)
        const theirs = this.#listedNow?.signIns.find((listing) => listing.harness === harness && !listing.mine)
        if (theirs && !this.#declined.has(harness)) {
          const taken = await this.#store.takeKey(harness)
          const kept = !taken
            ? false
            : taken.kind === "saved"
              ? await this.#accounts.addApiKey(harness, taken.key).then(() => true)
              : adapter.adopt
                ? await adapter.adopt(taken.payload, (await this.#accounts.launch(harness, childProcessEnv(process.env), { trackCredential: false })).env)
                : false
          if (kept) {
            this.#keysTaken.add(harness)
            hostLog("cloud", "took the account's key on this Mac", { harness, kind: taken?.kind ?? null })
            this.#landed(harness)
            ;({ name, exported } = await read())
          }
        }
        if (!exported && theirs && this.#declined.has(harness))
          return { harness, status: "offered", label: theirs.label, expiresAt: theirs.expiresAt }
      }
      if (!exported) {
        if (send && (this.#sent.has(harness) || sentBefore)) {
          await this.#store.remove(harness)
          this.#sent.delete(harness)
        }
        const out: CloudSignInRow = { harness, status: "signed-out", label: null, expiresAt: null }
        if (adapter.unshared) out.note = adapter.unshared
        return out
      }
      const label = exported.label ?? (await this.#email(harness, name)) ?? (isApiKeyAccount(name) ? "API key" : null)
      const signIn = CloudSignInSchema.parse({ harness, ...exported, label })
      const row: CloudSignInRow = { harness, status: send ? "sent" : "waiting", label, expiresAt: signIn.expiresAt }
      if (!send) return row
      const fingerprint = credentialFingerprint([JSON.stringify(signIn)])
      const seen = this.#since.get(harness)
      const since = seen?.fingerprint === fingerprint ? seen : { fingerprint, at: new Date().toISOString() }
      this.#since.set(harness, since)
      let sent = this.#sent.get(harness)
      const listing = this.#listedNow?.signIns.find((each) => each.harness === harness)
      // The account keeps one sign-in per harness. Another device's, shared after this one appeared here, is the newer:
      // the account's machines keep running on it, and this device's older one never replaces it at a restart.
      if (listing && !listing.mine && Date.parse(listing.savedAt) >= Date.parse(since.at)) {
        if (sent) this.#sent.delete(harness)
        if (this.#keptElsewhere.get(harness) !== listing.savedAt) hostLog("cloud", "kept another device's newer sign-in", { op: "sign-in-share", harness, outcome: "skipped", reason: "newer-elsewhere",
          fingerprint: fingerprint.slice(0, 8), since: since.at, theirs: listing.savedAt })
        this.#keptElsewhere.set(harness, listing.savedAt)
        return { ...row, elsewhere: listing.savedAt }
      }
      this.#keptElsewhere.delete(harness)
      // Gone from the cloud though this device sent it (the device that saved it last was removed, or signed out of
      // Mako): sent again, so the account's machines never wait for a sign-in a device of the account still has. Only
      // a list read after the send can say so.
      const gone = this.#listedNow !== undefined && !listing && (!sent || this.#listedNowAt > Date.parse(sent.at))
      if (sent?.fingerprint !== fingerprint || gone) {
        const correlationId = randomUUID()
        await withCorrelation(correlationId, () => this.#store.put(signIn))
        sent = { fingerprint, at: new Date().toISOString() }
        this.#sent.set(harness, sent)
        hostLog("cloud", "shared a sign-in", { op: "sign-in-share", harness, outcome: "ok", reason: gone ? "gone" : listing?.mine ? "changed" : listing ? "newer-here" : "first",
          fingerprint: fingerprint.slice(0, 8), since: since.at, lapses: signIn.expiresAt ?? "never", correlationId })
      }
      return { ...row, sentAt: sent.at }
    } catch (error) {
      const problem = problemOf(error)
      hostWarn("cloud", "a sign-in wasn't shared", { harness, problem })
      return { harness, status: "failed", label: null, expiresAt: null, problem }
    }
  }

  /**
   * The accounts of this Mac's that machines ask for by name (a cloud Thread pinned to `work`): each one's sign-in,
   * access alone, read from that account's own store, asked to refresh first when it's about to lapse, and sent again
   * when it changes. Only an account a cloud Thread of the person's is pinned to (the account's `pinned`, which the
   * person's own devices set as they start or move a Thread there) is ever sent, whatever a machine asks: a machine
   * asking for another account by name gets nothing from this Mac. One no machine asks for, or no Thread is pinned to
   * any more, is taken back. An account this Mac doesn't have is another device's to send. A cloud that says nothing of
   * `wanted`, or nothing of `pinned`, is sent nothing.
   */
  async #accountSignIns(listed: CloudSignInsListed, rows: CloudSignInRow[]): Promise<void> {
    const pinned = new Set((listed.pinned ?? []).map(({ harness, account }) => `${harness}:${account}`))
    const asked = listed.wanted
    if (!asked) return
    const wanted = new Map<string, CloudWantedAccount>()
    for (const request of asked) {
      const { harness, account } = request
      const key = `${harness}:${account}`
      if (pinned.has(key)) wanted.set(key, request)
      else hostWarn("cloud", "a machine asked for an account's sign-in no cloud Thread is pinned to; not sent", { harness, account })
    }
    const published = new Map((listed.accounts ?? []).map((listing) => [`${listing.harness}:${listing.account}`, listing]))
    for (const [key, { harness, account }] of wanted) {
      // Reclaiming a peer's slot on every event makes the two devices upload forever.
      // Only a missing or expired entry needs another device to export its credentials.
      const held = published.get(key)
      const capability = this.#capabilities.get(harness)
      const adapter = capability?.cloudSignIn
      if (!capability || !adapter || capability.mode !== "selectable") continue
      try {
        const here = (await capability.listAccounts(null)).find((listing) => listing.name === account && !listing.missing && !listing.removing)
        if (!here || await this.#devices?.local.isImported(harness, account)) continue
        if (held && !held.mine) {
          // The name is local to a device. A conflicting principal is never a reason to
          // replace a peer’s sign-in or report the shared slot as this machine’s own.
          if (here.email && held.label && here.email.toLowerCase() !== held.label.toLowerCase()) {
            const row = rows.find((entry) => entry.harness === harness)
            if (row) {
              row.status = "failed"
              row.problem = `Another device uses a different sign-in for ${account}. Choose a distinct account name before continuing.`
            }
            continue
          }
          if (!held.expiresAt || Date.parse(held.expiresAt) > Date.now()) continue
        }
        const read = async () => {
          if (isApiKeyAccount(account)) return adapter.keySignIn ? adapter.keySignIn(account) : null
          const launch = await this.#accounts.launch(harness, childProcessEnv(process.env), { trackCredential: false, account })
          return adapter.export(launch.env)
        }
        let exported = await read()
        const lapses = exported?.expiresAt ? Date.parse(exported.expiresAt) : Infinity
        if (lapses - Date.now() < RENEW_BEFORE_MS && Date.now() - (this.#renewedAt.get(key) ?? 0) > RENEW_GAP_MS && await this.#mayRenew(harness, account)) {
          this.#renewedAt.set(key, Date.now())
          hostLog("cloud", "asking a harness to refresh an account's sign-in before sending it", { harness, account })
          await capability.accountUsage(account).catch(() => undefined)
          exported = await read()
        }
        if (!exported) continue
        const signIn = CloudSignInSchema.parse({ harness, ...exported, label: exported.label ?? here.email ?? null })
        const fingerprint = credentialFingerprint([JSON.stringify(signIn)])
        if (held?.mine && this.#accountsSent.get(key) === fingerprint) continue
        if (signIn.expiresAt && Date.parse(signIn.expiresAt) <= Date.now()) continue
        await this.#store.putAccount(harness, account, signIn)
        this.#accountsSent.set(key, fingerprint)
        hostLog("cloud", "sent the sign-in of an account a cloud Thread is pinned to", { harness, account, lapses: signIn.expiresAt ?? "never" })
      } catch (error) {
        hostWarn("cloud", "an account's sign-in a machine asked for wasn't sent", { harness, account, problem: problemOf(error) })
      }
    }
    for (const [key, listing] of published) {
      if (!listing.mine || wanted.has(key)) continue
      try {
        await this.#store.removeAccount(listing.harness, listing.account)
        this.#accountsSent.delete(key)
      } catch (error) {
        hostWarn("cloud", "an account's sign-in no machine asks for wasn't taken back", { harness: listing.harness, account: listing.account, problem: problemOf(error) })
      }
    }
  }

  async #email(harness: string, name: string): Promise<string | null> {
    return (await this.#accounts.principal(harness, name)) ?? null
  }
}
