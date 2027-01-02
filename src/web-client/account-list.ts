import { AccountEventSchema, accountStream } from "@mako/protocol/account-events"
import type { Preferences } from "@mako/protocol/preferences"
import { WakeFactsSchema, type WakeFacts } from "@mako/protocol/wake-facts"
import { AccountSessions, isAccountListEvent } from "@mako/protocol/account-sessions"
import { quietDevice, QuietWhySchema, SessionListingsSchema, type ArchivedThread, type ListedSession, type QuietDevice, type QuietWhy, type SessionListings } from "@mako/protocol/thread-listing"
import type { WaitingMessage } from "@mako/protocol/waiting"
import { followAgainInMs, type Subscription } from "@mako/protocol"
import { errorMessage, type FailureBoundary } from "@mako/host/contracts/error-message"
import type { JoinedDevice } from "@mako/host/contracts/account-devices"
import { z } from "zod"
import { createHook, createStore, type StorePatch } from "@/state/store"
import { GatewayError, SignedOutError, type Gateway } from "./gateway"
import { webSync } from "./sync-readings"

/** One of the account's devices as a list names it. */
export interface WebDevice {
  id: string
  kind: string
  name: string
  platform: string
  /** The Mako it runs, as it said when it last signed in; for Diagnostics. */
  appVersion?: string | null
  /** When the cloud last took its sign-in (a few minutes coarse): not whether it's connected now. */
  lastSeenAt?: string
  /** When, how and from where it joined the account, as Settings › Devices & sync › Devices says of each (`DeviceRecord`). */
  createdAt?: string
  enrolledBy?: "browser" | "device-code"
  enrolledFrom?: { city: string | null; region: string | null; country: string | null } | null
  /**
   * Its runtime link as the account holds it; `threads`: on a machine that runs cloud Threads, whether that's on;
   * `why`: down, why it said it went.
   */
  link?: { up: boolean; at: string; quiet: boolean; threads?: "on" | "off"; why?: QuietWhy }
  /** How it could be woken from another of the account's devices, as it last said while awake (`@mako/protocol/wake`). */
  wake?: WakeFacts | null
  /** "Accept API runs" on a device that runs Mako's host, as its cloud says; absent where it can't be set. */
  apiRuns?: boolean
}

const WebDeviceSchema = z.object({
  id: z.string(),
  kind: z.string(),
  name: z.string(),
  platform: z.string(),
  appVersion: z.string().nullable().optional(),
  lastSeenAt: z.string().optional(),
  createdAt: z.string().optional(),
  enrolledBy: z.enum(["browser", "device-code"]).optional(),
  enrolledFrom: z.object({ city: z.string().nullable(), region: z.string().nullable(), country: z.string().nullable() }).nullable().optional(),
  link: z.object({ up: z.boolean(), at: z.string(), quiet: z.boolean(), threads: z.enum(["on", "off"]).optional().catch(undefined), why: QuietWhySchema }).optional().catch(undefined),
  wake: WakeFactsSchema.nullish().catch(undefined),
  apiRuns: z.boolean().optional().catch(undefined),
}) satisfies z.ZodType<WebDevice>
/** The account's devices, as `GET /v1/devices` answers. */
const DevicesSchema = z.object({ devices: z.array(WebDeviceSchema) })

/** The last thing that went wrong following the list, and the correlation ID its gateway logs carry. */
interface ListFailure {
  message: string
  at: number
  correlationId?: string
}

/**
 * The account's list as this browser holds it. `cached`: painted from this browser's storage, not yet confirmed by the
 * gateway; `live`: read and followed; `reconnecting`: the stream ended and is being followed again, the rows as last
 * heard (`asOf`).
 */
export interface AccountListState {
  accountId?: string
  /** In-memory only. A reply requested before a change cannot describe current usage access. */
  usageEpoch?: symbol
  phase: "starting" | "cached" | "live" | "reconnecting" | "signed-out"
  rows: readonly ListedSession[]
  waiting: ReadonlyMap<string, readonly WaitingMessage[]>
  quiet: ReadonlyMap<string, string>
  /** Why each quiet device went quiet, where it said (`QuietDevice.why`): asleep, Mako quit, signed out. */
  quietWhy: ReadonlyMap<string, QuietWhy>
  /** The quiet devices whose Mako takes a Thread continued in the cloud back (`QuietDevice.continues`). */
  continues: ReadonlySet<string>
  archived: readonly ArchivedThread[]
  devices: ReadonlyMap<string, WebDevice>
  /** The device that last joined the account, as its stream said it while this browser followed: what Add a machine waits for. */
  joined?: JoinedDevice
  /** The account stream's number the rows stand at. */
  seq?: number
  /** When the rows were last known to be current, in ms since the epoch. */
  asOf?: number
  /** The last thing that went wrong following the list, for Diagnostics. */
  failure?: ListFailure
}

const emptyList = (): AccountListState => ({
  phase: "starting",
  rows: [],
  waiting: new Map(),
  quiet: new Map(),
  quietWhy: new Map(),
  continues: new Set(),
  archived: [],
  devices: new Map(),
})
export const accountListStore = createStore(emptyList())
webSync.listFrom(() => accountListStore.get().rows)
export const useAccountList = createHook(accountListStore)

/** A device joined the account, as its stream says it: kept as the newest to join, for whoever waits on one (Add a machine). */
function heardDeviceJoined(device: Omit<JoinedDevice, "at">): void {
  accountListStore.set({ joined: { ...device, at: Date.now() } })
}

/** What a list paints from before the gateway answers: the last one this browser saw, and when. */
type Cached = { at: number; listings: SessionListings; devices: WebDevice[] }
const CachedSchema = z.object({ at: z.number(), listings: SessionListingsSchema, devices: z.array(WebDeviceSchema) }) satisfies z.ZodType<Cached>

/** A number its object may have given out but never kept, which it says in its place. */
const LostSchema = z.object({ type: z.literal("lost") }).loose()
/** Kept to storage at most this often: a busy account changes its list several times a second. */
const SAVE_MS = 5_000

/**
 * Follows the account's list for this browser: `GET /v1/sessions`, then the account's stream after its number, held by
 * the same `AccountSessions` a Mac's host holds, so a browser and a Mac can't list the account differently. Followed
 * again from a fresh read whenever the stream ends; a wake (the page shown again, the network back) cuts the wait
 * short. While the page is hidden the stream is let go (`park`): nothing is followed or applied until it's shown again,
 * when the list is read and followed as at any start. Nothing here wakes a machine or a Mac.
 */
export class AccountList {
  readonly #gateway: Gateway
  readonly #accountId: string
  readonly #list = new AccountSessions()
  // Device IDs retire permanently. A delayed listing must not restore an explicitly removed owner.
  readonly #removedDevices = new Set<string>()
  readonly #storageKey: string
  #subscription: Subscription | undefined
  #stopped = false
  #wake: (() => void) | undefined
  /** Hidden: the stream is let go and nothing is applied until the page is shown again (`park`). */
  #parked = false
  /** The subscription `park` closed: its end is ours, not a failure, even once shown again. */
  #letGo: Subscription | undefined
  #unpark: (() => void) | undefined
  /** The preferences that follow the account, read as the list is and told what its stream says of them. */
  #preferences: { heard(answer: { preferences: Preferences; revision: number }): void; sync(): Promise<void> } | undefined
  /** The list's read under way, which a follow and a refresh asked at once share. */
  #reading: Promise<SessionListings> | undefined
  #saveTimer: ReturnType<typeof setTimeout> | undefined
  /** Whether this visit kept the list once already. */
  #saved = false
  /** Signed out: nothing is kept from now. */
  #forgotten = false
  #devicesAsked = 0
  #deviceRead = 0
  /** Devices rows named before the list did, each asked about once. */
  readonly #namedAsked = new Set<string>()

  readonly #withdraw?: (device: string, sessions: readonly ListedSession[]) => void

  constructor(gateway: Gateway, accountId: string, withdraw?: (device: string, sessions: readonly ListedSession[]) => void) {
    this.#withdraw = withdraw
    this.#gateway = gateway
    this.#accountId = accountId
    this.#storageKey = `mako:web:list:${accountId}`
    accountListStore.set({ ...emptyList(), accountId, asOf: undefined, seq: undefined, joined: undefined, failure: undefined })
    this.#paintCached()
  }

  start(): void {
    void this.#run()
  }

  /**
   * The account's preferences are read whenever the list is read (a first follow, a show, a gap) and told what the
   * stream says changed, so they're never staler than the list.
   */
  followPreferences(preferences: { heard(answer: { preferences: Preferences; revision: number }): void; sync(): Promise<void> }): void {
    this.#preferences = preferences
  }

  /** Follow again now: the page came back into view, or the network did. */
  wake(): void {
    this.#wake?.()
  }

  /**
   * The page is hidden: the account's stream is let go, so nothing arrives or is applied while nobody sees the list.
   */
  park(): void {
    if (this.#parked || this.#stopped) return
    this.#parked = true
    accountListStore.set({ usageEpoch: Symbol() })
    this.#letGo = this.#subscription
    this.#subscription?.close()
  }

  /** Shown again: the list is read and followed again, as any follow starts. Whether it was parked. */
  unpark(): boolean {
    if (!this.#parked) return false
    this.#parked = false
    this.#unpark?.()
    this.#wake?.()
    return true
  }

  stop(): void {
    if (!this.#stopped && accountListStore.get().accountId === this.#accountId) accountListStore.set({ accountId: undefined })
    this.#stopped = true
    this.#subscription?.close()
    this.#wake?.()
    this.#unpark?.()
    clearTimeout(this.#saveTimer)
  }

  /** Drops the list this browser kept to paint its next visit: signed out, it isn't this browser's to show. */
  forget(): void {
    this.#forgotten = true
    clearTimeout(this.#saveTimer)
    this.#saveTimer = undefined
    localStorage.removeItem(this.#storageKey)
  }

  /** Every listed Session, as the list stands now. */
  rows(): ListedSession[] {
    const rows = [...this.#list.sessions().values()]
    return this.#removedDevices.size ? rows.filter(row => this.#visible(row)) : rows
  }

  #visible(row: ListedSession): boolean {
    return row.runsOn.kind !== "device" || !this.#removedDevices.has(row.runsOn.deviceId)
  }

  /** A listed Session by its conversation, as the list stands now. */
  byConversation(conversation: string): ListedSession | undefined {
    for (const row of this.#list.sessions().values()) if (row.conversation === conversation && this.#visible(row)) return row
    for (const archived of this.#list.archived().values()) for (const row of archived.sessions) if (row.conversation === conversation && this.#visible(row)) return row
    // Until the gateway answers, the rows painted from this browser's last list: a conversation on screen is asked about
    // as it's shown, its Mac's copy read at once if that Mac was off.
    return accountListStore.get().phase === "cached" ? accountListStore.get().rows.find((row) => row.conversation === conversation) : undefined
  }

  /**
   * The list read again now, as a pull to refresh asks: the same read a follow starts with. A later event
   * can cover only part of this snapshot. AccountSessions keeps that change while applying the rest.
   */
  async refresh(): Promise<void> {
    this.#gateway.wake()
    const listings = await this.#read()
    if (this.#stopped) return
    this.#list.listed(listings)
    await this.refreshDevices().catch((error) => this.#failed({ error }))
    if (!this.#stopped) this.#publish("live")
  }

  /** The account's devices, read again: a device that joined is named once a row names it. */
  async refreshDevices(current: () => boolean = () => true): Promise<void> {
    const read = ++this.#deviceRead
    this.#devicesAsked = Date.now()
    const { devices } = DevicesSchema.parse(await this.#gateway.rest("GET", "/v1/devices"))
    if (this.#stopped || read !== this.#deviceRead || !current()) return
    accountListStore.set({ devices: new Map(devices.filter(device => !this.#removedDevices.has(device.id)).map((device) => [device.id, device])) })
    // Whether each is quiet is said of every Mac the account has, one just named included.
    const { phase } = accountListStore.get()
    if (phase === "live" || phase === "reconnecting") this.#publish(phase)
  }

  /** A successful removal and the account event both withdraw the owner immediately. */
  async removeDevice(id: string): Promise<void> {
    await this.#gateway.rest("DELETE", `/v1/devices/${encodeURIComponent(id)}`)
    this.#removed(id)
  }

  #removed(id: string): void {
    const state = accountListStore.get()
    if (this.#stopped || state.accountId !== this.#accountId || this.#removedDevices.has(id)) return
    this.#removedDevices.add(id)
    this.#deviceRead++
    const devices = new Map(state.devices)
    devices.delete(id)
    const leaving = state.rows.filter(row => !this.#visible(row))
    const waiting = new Map(state.waiting)
    for (const row of leaving) waiting.delete(row.session)
    const quiet = new Map(state.quiet)
    const quietWhy = new Map(state.quietWhy)
    const continues = new Set(state.continues)
    quiet.delete(id)
    quietWhy.delete(id)
    continues.delete(id)
    accountListStore.set({ usageEpoch: Symbol(), devices, rows: state.rows.filter(row => this.#visible(row)), waiting, quiet, quietWhy, continues })
    this.#gateway.session.removed(`d-${id}`)
    this.#withdraw?.(id, leaving)
    // Discard even a cached first paint, or a failed replacement could restore the old owner on reload.
    try {
      localStorage.removeItem(this.#storageKey)
    } catch {
      // Storage may be unavailable. The visible list has already dropped this device.
    }
    this.save()
  }

  async #run(): Promise<void> {
    let failures = 0
    while (!this.#stopped) {
      // Hidden: nothing is followed until the page is shown again.
      if (this.#parked) {
        await new Promise<void>((resolve) => (this.#unpark = resolve))
        continue
      }
      try {
        // The devices are asked beside the list on its first read, not after it: the list paints once both are here, a
        // round trip sooner on a phone's network.
        const devices = this.#devicesAsked ? undefined : this.refreshDevices().catch((error) => this.#failed({ error }))
        const listings = await this.#read()
        if (this.#stopped) return
        this.#list.listed(listings)
        void this.#preferences?.sync()
        if (devices) await devices
        else if (this.#unnamedDevice()) await this.refreshDevices().catch((error) => this.#failed({ error }))
        if (this.#stopped) return
        this.#publish("live")
        failures = 0
        // Hidden while it was read: read again once shown.
        if (this.#parked) continue
        const subscription = this.#gateway.session.subscribe({ stream: accountStream(this.#accountId), after: listings.seq })
        this.#subscription = subscription
        // The stream is numbered with no gaps: one skipped, or said lost, means the list may be wrong, and it's read
        // whole again at once.
        let last = listings.seq
        for (;;) {
          const frame = await subscription.next()
          if (this.#stopped) return
          if (frame.seq <= last) continue
          const skipped = frame.seq > last + 1
          const decoded = frame.event.decode()
          const lost = LostSchema.safeParse(decoded).success
          if (skipped || lost) webSync.listGap({ after: last, seq: frame.seq, why: skipped ? "skipped" : "lost" })
          last = frame.seq
          webSync.listHeard(frame.seq)
          const parsed = AccountEventSchema.safeParse(decoded)
          if (parsed.success && parsed.data.type === "device-removed") this.#removed(parsed.data.deviceId)
          if (skipped || lost || (parsed.success && (parsed.data.type === "sign-ins-changed" || parsed.data.type === "device-trust-changed"))) {
            accountListStore.set({ usageEpoch: Symbol() })
          }
          if (skipped || lost) break
          // A device joining or leaving the account: its name, and whether it's a Mac, are read again at once, so a Mac
          // signing in for the first time shows up as it does.
          if (parsed.success && (parsed.data.type === "device-joined" || parsed.data.type === "device-removed")) {
            if (parsed.data.type === "device-joined") heardDeviceJoined(parsed.data.device)
            void this.refreshDevices().catch((error) => this.#failed({ error }))
            continue
          }
          if (parsed.success && parsed.data.type === "preferences-changed") {
            this.#preferences?.heard({ preferences: parsed.data.preferences, revision: parsed.data.revision })
            continue
          }
          // A kind of event this build doesn't know is passed over, never refused.
          if (!parsed.success || !isAccountListEvent(parsed.data)) continue
          if (parsed.data.type === "sessions-listed") for (const row of parsed.data.sessions) if (row.changedAt) webSync.listChanged(row.changedAt)
          if (!this.#list.heard({ seq: frame.seq, event: parsed.data })) continue
          // A device a row names that this list hasn't named yet is asked about once: its name, not "another computer".
          const unnamed = this.#unnamedDevice()
          if (unnamed && !this.#namedAsked.has(unnamed)) {
            this.#namedAsked.add(unnamed)
            void this.refreshDevices().catch((error) => this.#failed({ error }))
          }
          this.#publish("live")
        }
        subscription.close()
        continue
      } catch (error) {
        if (this.#stopped) return
        // Let go by `park`: not a failure; the list is read again once shown.
        if (this.#parked || (this.#letGo && this.#letGo === this.#subscription)) {
          this.#letGo = undefined
          continue
        }
        if (error instanceof SignedOutError) {
          accountListStore.set({ phase: "signed-out" })
          return
        }
        this.#failed({ error })
        if (accountListStore.get().phase === "live") accountListStore.set({ phase: "reconnecting", usageEpoch: Symbol() })
      }
      await this.#pause(followAgainInMs(failures++))
    }
  }

  /**
   * `GET /v1/sessions`, shared while under way: shown again after a while, the follow reads the list as it starts and
   * the return's refresh asks for it too, and one read answers both.
   */
  #read(): Promise<SessionListings> {
    this.#reading ??= this.#gateway
      .rest("GET", "/v1/sessions")
      .then((answer) => SessionListingsSchema.parse(answer))
      .finally(() => {
        this.#reading = undefined
      })
    return this.#reading
  }

  /** A device a listed row runs on that the list hasn't named, if any. */
  #unnamedDevice(): string | undefined {
    const { devices } = accountListStore.get()
    for (const row of this.#list.sessions().values()) if (row.runsOn.kind === "device" && this.#visible(row) && !devices.has(row.runsOn.deviceId)) return row.runsOn.deviceId
    return undefined
  }

  #pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms)
      function done() {
        clearTimeout(timer)
        resolve()
      }
      this.#wake = done
    })
  }

  #failed({ error }: FailureBoundary): void {
    if (this.#stopped) return
    const failure: ListFailure = { message: errorMessage({ error }), at: Date.now() }
    // Only the gateway's refusals carry a correlation ID; a stream that ended has none to quote.
    if (error instanceof GatewayError && error.correlationId) failure.correlationId = error.correlationId
    accountListStore.set({ failure })
  }

  #publish(phase: AccountListState["phase"]): void {
    if (this.#stopped) return
    const waiting = new Map<string, readonly WaitingMessage[]>()
    for (const [session, messages] of this.#list.allWaiting()) waiting.set(session, messages)
    const quiet = new Map<string, string>()
    const rows: ListedSession[] = []
    for (const row of this.#list.sessions().values()) {
      if (!this.#visible(row)) {
        waiting.delete(row.session)
        continue
      }
      rows.push(row)
      if (row.runsOn.kind !== "device") continue
      const since = this.#list.quietSince(row.runsOn.deviceId)
      if (since) quiet.set(row.runsOn.deviceId, since)
    }
    // A Mac with nothing listed is quiet or not all the same: New and the diagnosis say so of it.
    for (const device of accountListStore.get().devices.keys()) {
      const since = this.#list.quietSince(device)
      if (since) quiet.set(device, since)
    }
    const places = this.#list.quiet().filter(device => !this.#removedDevices.has(device.deviceId))
    const next: StorePatch<AccountListState> = {
      phase,
      rows,
      waiting,
      quiet,
      quietWhy: quietReasons(places),
      continues: new Set(places.flatMap((device) => (device.continues ? [device.deviceId] : []))),
      archived: [...this.#list.archived().values()].sort((left, right) => Date.parse(right.archivedAt) - Date.parse(left.archivedAt)),
      asOf: Date.now(),
    }
    if (this.#list.seq !== undefined) next.seq = this.#list.seq
    accountListStore.set(next)
    this.#saveSoon()
  }

  /**
   * Keeps the list for the next visit: the first one heard at once (a phone opened for a glance is often closed within
   * seconds), then at most every `SAVE_MS`, and whatever is pending as the page goes away.
   */
  #saveSoon(): void {
    if (this.#saveTimer) return
    if (!this.#saved) return this.save()
    this.#saveTimer = setTimeout(() => this.save(), SAVE_MS)
  }

  /** Keeps the list as it stands now, for the next visit to paint before the gateway answers. */
  save(): void {
    clearTimeout(this.#saveTimer)
    this.#saveTimer = undefined
    const state = accountListStore.get()
    if (this.#stopped || this.#forgotten || (state.phase !== "live" && state.phase !== "reconnecting")) return
    const cached: Cached = {
      at: state.asOf ?? Date.now(),
      listings: { sessions: [...state.rows], seq: state.seq ?? 0, waiting: [...state.waiting.values()].flat(), quiet: [...state.quiet].map(([deviceId, since]) => quietDevice(deviceId, since, state.continues.has(deviceId), state.quietWhy.get(deviceId))), archived: [...state.archived] },
      devices: [...state.devices.values()],
    }
    try {
      localStorage.setItem(this.#storageKey, JSON.stringify(cached))
      this.#saved = true
    } catch {
      // Storage full or refused: the next visit paints once the gateway answers instead.
    }
  }

  /** The last list this browser saw, painted at once and marked as not yet current. */
  #paintCached(): void {
    let cached: Cached | undefined
    try {
      const text = localStorage.getItem(this.#storageKey)
      cached = text ? CachedSchema.safeParse(JSON.parse(text)).data : undefined
    } catch {
      cached = undefined
    }
    if (!cached) return
    const list = new AccountSessions()
    list.listed(cached.listings)
    const quiet = new Map((cached.listings.quiet ?? []).map(({ deviceId, since }) => [deviceId, since]))
    accountListStore.set({
      phase: "cached",
      rows: [...list.sessions().values()],
      waiting: new Map(list.allWaiting()),
      quiet,
      quietWhy: quietReasons(list.quiet()),
      continues: new Set(list.quiet().flatMap((device) => (device.continues ? [device.deviceId] : []))),
      archived: cached.listings.archived ?? [],
      devices: new Map(cached.devices.map((device) => [device.id, device])),
      asOf: cached.at,
    })
  }
}

/** Why each quiet device went quiet, by device, where it said. */
function quietReasons(quiet: readonly QuietDevice[]): ReadonlyMap<string, QuietWhy> {
  return new Map(quiet.flatMap((device) => (device.why ? [[device.deviceId, device.why] as const] : [])))
}
