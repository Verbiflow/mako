import { InstalledReadingSchema } from "./record-writers.js"
import { AsyncLocalStorage } from "node:async_hooks"
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises"
import { recordsOverHttp } from "@mako/protocol/records-http"
import type { LinkCredential } from "./link-credential.js"
import { GatewayHttpError, describeGatewayFailure } from "@mako/protocol/gateway-http"
import { CopyBindingSchema, CHUNK_HEADER_BYTES, RECORD_ASK_HASHES, currentVersions, type PackedChunk, type RecordHoldings, type RecordRemote } from "@mako/protocol/records"
import { z } from "zod"
import type { CapturedBytes, CaptureHeads, RecordStore } from "./record-store.js"
import { namedWork, type WorkUnderWay } from "./loop-watch.js"
import { PushMemory, RecordSync, RecordSyncConflictError, describeSync, refusedBy } from "./record-sync.js"
import { inSlices } from "./slices.js"
import type { UploadBudget } from "./upload-budget.js"

/**
 * How recently a Session's Thread was worked in, which sets when its turn comes: `now` while it works or waits, then
 * the last day, then the rest of the week, which is the whole sync window. The device's host decides it
 * (`syncTier`); here it only orders and counts.
 */
export const SyncTierSchema = z.enum(["now", "day", "week"])
export type SyncTier = z.infer<typeof SyncTierSchema>
export const SYNC_TIERS = SyncTierSchema.options

/** One Session of a scope: its native session, where the catalog reads it, its Thread, and its tier. */
export const SyncScopeSessionSchema = z.object({ display: CopyBindingSchema.optional(), harness: z.string().min(1), nativeId: z.string().min(1), path: z.string().min(1), thread: z.string().min(1), busy: z.boolean(), tier: SyncTierSchema })
/** At most this many Sessions in a scope. */
export const SYNC_SCOPE_MOST = 10_000

/**
 * The Sessions a device keeps in the account, the most wanted first, each by its native session, where the catalog
 * reads it, and its tier; and whether catching up waits (a low battery, Low Power Mode). One scope for both forms a
 * Session goes up in: its reading copy and its records.
 */
export const SyncScopeSchema = z.object({
  sessions: z.array(SyncScopeSessionSchema).max(SYNC_SCOPE_MOST),
  /** Catching up waits: only Sessions at work go meanwhile. */
  paused: z.boolean(),
  /**
   * Every other Session the store holds goes up too, after the scope's, paced (`ScopedUploads`' whole history): `on`,
   * or `paused` while it waits for power (on battery, Low Power Mode). Absent, only the scope's go: the host decides,
   * and gives a scope only while the account's plan has the cloud.
   */
  history: z.enum(["on", "paused"]).optional(),
  /** Only these exact native sessions may go to these two destinations, including background captures. */
  inventory: z.object({
    /** Older hosts omit the enrollment. They can still upload, but cannot retire local content. */
    enrollment: z.string().min(1).optional(),
    copies: z.string(), originals: z.string(), history: z.enum(["on", "paused"]),
    /** The owner's activity order. A late backfill says nothing about when the person worked. */
    keys: z.array(z.string()),
    /** Older copies require an explicit path in addition to a claim. Older hosts request none. */
    readings: z.array(z.object({ key: z.string().min(1), path: z.string().min(1) })).optional(),
  }).optional(),
})
export type SyncScope = z.infer<typeof SyncScopeSchema>

/**
 * How the whole history's upload stands (`ScopedUploads`): this Mac's Sessions the store captured, and of them those
 * the account holds whole through their last capture, which the store's own marks say (`RecordStore.notePushed`), so
 * a restart goes on where it stopped; the bytes their captures stored, once counted; what this process sent of it.
 */
const HistoryProgressSchema = z.lazy(() => z.object({
  sessions: z.number().int().nonnegative(),
  whole: z.number().int().nonnegative(),
  /** The bytes every captured Session's captures stored, and those of the Sessions held whole: absent until counted. */
  bytes: z.number().nonnegative().optional(),
  wholeBytes: z.number().nonnegative().optional(),
  /** Since this process started: the whole history's pushes that sent something, and the bytes they sent. */
  pushes: z.number().int().nonnegative(),
  sent: z.number().nonnegative(),
  /**
   * Why its next push waits now: `power` (on battery, Low Power Mode, or the scope's catching up paused), `load`
   * (other work keeps the Mac's cores busy), `account` (it answered busy or not at all: until `until`), `budget` (this
   * interval's Sessions went: until `until`), `window` (a Session of the window is catching up first).
   */
  waiting: z.enum(["power", "load", "account", "budget", "window"]).optional(),
  until: z.number().optional(),
}))
export type HistoryProgress = z.infer<typeof HistoryProgressSchema>

/** A Session to check the account for (`ScopedUploads.verify`). */
/**
 * `known`: the stamp a cold check answered last time (`ColdOutcome.stamp`); a Session whose inputs still make that stamp
 * is answered `unchanged` without being looked at again. A daemon that doesn't know the field ignores it.
 */
export const HeldQuerySchema = z.lazy(() => z.object({ harness: z.string().min(1), nativeId: z.string().min(1), beforeMs: z.number().int().positive().optional(), background: z.literal(true).optional(), installed: z.union([z.string(), InstalledReadingSchema]).nullable().optional(), known: z.string().max(64).optional() }))
export type HeldQuery = z.infer<typeof HeldQuerySchema>
/** At most this many Sessions in one check. */
export const HELD_QUERY_MOST = 1_000

/**
 * Whether the account holds a Session whole, verified by hash (`ScopedUploads.verify`): `held`, its newest capture
 * pushed, every unit at the version the store holds, every chunk of its content in the account's archive, and the
 * account's content naming the same chunks; `behind`, the store captured it since its last whole push, or the account
 * lacks a unit's version or a chunk, or names other ones (`why` says which); `unknown`, the account didn't answer
 * (or this device keeps no originals there), so nothing is known either way.
 */
const HeldStateSchema = z.enum(["held", "behind", "unknown"])
type HeldState = z.infer<typeof HeldStateSchema>
export const HeldVerdictSchema = z.lazy(() => z.object({ harness: z.string(), nativeId: z.string(), state: HeldStateSchema, why: z.string().optional() }))
export type HeldVerdict = z.infer<typeof HeldVerdictSchema>

/**
 * What cold records came to for a Session (`SessionCatalog.evictCold`): `ready`, it would go now (asked without
 * evicting); `evicted`, its records went from this Mac, the account holding them whole; `cold`, they went before;
 * `kept`, they stay, `why` saying why. `bytes`: what its captures stored here.
 */
export const ColdStateSchema = z.enum(["ready", "evicted", "cold", "kept"])
/**
 * `stamp`: on a Session kept for a lasting reason, a digest of what that reason was read from (its newest capture, what
 * the account holds of it, its listing, its activity, the backup owner); a check that sends it back (`HeldQuery.known`)
 * is answered `unchanged`, kept for the same reason, while it holds. A Session kept for a passing reason has none.
 */
export const ColdOutcomeSchema = z.lazy(() => z.object({ harness: z.string(), nativeId: z.string(), state: ColdStateSchema, bytes: z.number().nonnegative(), why: z.string().optional(), stamp: z.string().optional(), unchanged: z.literal(true).optional() }))
export type ColdOutcome = z.infer<typeof ColdOutcomeSchema>

/**
 * What kind of failure it is, for the words a person reads (the message is an operator's): `refused`, the account
 * answered and turned down what was sent; `unreachable`, no answer, or the account couldn't take it then (5xx, 429);
 * `conflict`, records that went on in two places; `unread`, this Mac couldn't read the Session into its records;
 * `failed`, anything else.
 */
export const SyncFailureKindSchema = z.enum(["refused", "unreachable", "conflict", "unread", "failed"])
export type SyncFailureKind = z.infer<typeof SyncFailureKindSchema>

/** A push that failed, said as the person and an operator need it: the gateway's words and its correlation ID. */
const SyncFailureSchema = z.lazy(() => z.object({
  at: z.number(),
  harness: z.string(),
  nativeId: z.string(),
  message: z.string(),
  correlationId: z.string().optional(),
  /** The account refused it as records that went on in two places: tried again only once something new is captured. */
  conflict: z.boolean().optional(),
  kind: SyncFailureKindSchema.optional(),
  /**
   * When the Session's pushes began failing, in a row: `at` moves with each try, this stays until one goes, whatever
   * each try's words, so a failure tried again is said once.
   */
  since: z.number().optional(),
}))
export type SyncFailure = z.infer<typeof SyncFailureSchema>

/** How one store's uploads go: what's in flight, what went, and what failed and wasn't pushed since. */
const UploadsStatusSchema = z.lazy(() => z.object({
  /** In flight now. */
  sending: z.array(z.object({ harness: z.string(), nativeId: z.string() })),
  paused: z.boolean(),
  /** Since this process started: whole pushes, the bytes they sent, and failed tries. */
  pushes: z.number().int().nonnegative(),
  bytes: z.number().nonnegative(),
  failed: z.number().int().nonnegative(),
  /** The last push that ended with the account holding the session whole, ever (`RecordStore.pushed`). */
  lastSuccessAt: z.number().optional(),
  /**
   * The Sessions not synced: each one's pushes failing for `LASTING_MS` or more and tried again since, the longest
   * failing first, and only while it's behind. A failure the next try heals is never here, nor one that got no answer
   * (`unreachable`): that's the account's, said once in `unreachable` while it lasts, never a Session's.
   */
  failures: z.array(SyncFailureSchema),
  /**
   * Sessions whose last push failed and goes again on its own: one that hasn't failed for long, or whose last try got
   * no answer. Never said as not synced.
   */
  retrying: z.number().int().nonnegative().optional(),
  /** The latest request the account answered, whatever it said: it was reachable then. */
  answeredAt: z.number().optional(),
  /** The whole history's upload, while the scope asks for it (`SyncScope.history`). */
  history: HistoryProgressSchema.optional(),
  /**
   * The account isn't answering: the latest request to it got no answer, none since did, and that has lasted
   * (`LASTING_MS`, tried at least twice). `since`: the first unanswered request since the last answer, or since this
   * Mac woke; `at`: the latest. Gone at the next answer.
   */
  unreachable: z.object({ since: z.number(), at: z.number() }).optional(),
}))
export type UploadsStatus = z.infer<typeof UploadsStatusSchema>

/**
 * Of the Sessions in one tier, and their Threads: how many; how many the account can show (`readable`: its copy there
 * and current); how many it holds whole (`whole`: its records there through their last capture, which the backfill
 * must have taken first: `held`); and how many it has both of (`inCloud`). A Thread is in the cloud once each of its
 * Sessions in the tier is.
 */
export const TierCountSchema = z.lazy(() => z.object({
  sessions: z.number().int().nonnegative(),
  threads: z.number().int().nonnegative(),
  readable: z.number().int().nonnegative(),
  held: z.number().int().nonnegative(),
  whole: z.number().int().nonnegative(),
  inCloud: z.number().int().nonnegative(),
  threadsInCloud: z.number().int().nonnegative(),
}))
export type TierCount = z.infer<typeof TierCountSchema>

/**
 * How a device's sync stands, as its catalog keeps it (`SessionCatalog.syncStatus`): each tier's counts, read from the
 * stores' own marks of what the account holds; how each form's uploads go (null for one not kept); and the Sessions
 * whose copy is older than they are, waiting for their turn (`stale`).
 */
export const CatalogSyncStatusSchema = z.object({
  paused: z.boolean(),
  tiers: z.object({ now: TierCountSchema, day: TierCountSchema, week: TierCountSchema }),
  stale: z.number().int().nonnegative(),
  copies: UploadsStatusSchema.nullable(),
  originals: UploadsStatusSchema.nullable(),
})
export type CatalogSyncStatus = z.infer<typeof CatalogSyncStatusSchema>

/** At most this many pushes at once, and of them at most one catching up: a Session at work never waits behind a backlog. */
const FLIGHTS = 2
/** The first wait after a failed push, doubling to the most. */
const RETRY_MS = 2_000
const RETRY_MOST_MS = 5 * 60_000
/**
 * The most a push that got no answer waits (a dropped connection, a timeout, a 5xx or 429), whatever its Session's
 * tier: what it carries is captured already, and the account answering again sends it at once anyway (`#heard`).
 */
const UNANSWERED_MOST_MS = 2 * 60_000
/**
 * Looks this far apart mean the process was suspended (the Mac slept): looks come every few seconds while it's awake
 * (`ORIGINALS_LOOK_MS`, `ReadingCopies`). A push that got no answer before goes again at once, its wait short again.
 */
export const SLEPT_MS = 60_000
/** A push that got no answer goes again this soon after it at its Session's next capture, however long its wait has grown. */
const CAPTURED_UNANSWERED_MS = 15_000
/**
 * The most a push the account refused waits: the same records sent again get the same answer, so a refusal is tried
 * about hourly once it has been tried a dozen times. A refused pack once went again every few seconds for hours.
 */
const REFUSED_MOST_MS = 60 * 60_000
/**
 * A Session is not synced once its pushes have failed this long in a row, tried at least twice: a refusal or a
 * dropped connection the next try heals is never said. The first retries go at 2, 4, 8… seconds, so a lasting failure
 * has been tried six times or more by then.
 */
export const LASTING_MS = 2 * 60_000
const LASTING_TRIES = 2
/** The most failures the status carries; the scope's Sessions are hundreds at most, and each is one line. */
export const FAILURES_SAID = 50
/**
 * How often what the account says it holds is set against what the store believes it holds, and at the first look
 * after a link is given. One list of the account's sessions, and each one it holds less of than believed is sent again.
 * Without it, an account that lost records (restored, reset, a push it recorded and dropped) stayed short for good,
 * the Mac counting the Session in the cloud.
 */
const RECONCILE_MS = 30 * 60_000

/** How long the comparison reads what's believed before it lets other work run. */
const RECONCILE_SLICE_MS = 10

/**
 * How the whole history goes up (`ScopedUploads`' `history`): at most `bytesPerSecond` on average (`pacedRemote`),
 * at most `sessions` Sessions started each `intervalMs`, one push at a time, and none while `busy` says other work keeps
 * the Mac busy (`otherWorkBusy`).
 */
type HistoryPace = { bytesPerSecond: number; sessions: number; intervalMs: number; busy?: () => boolean }
/**
 * 2 MiB a second and 20 Sessions a minute: on 2026-12-01 a Mac held 1,829 Sessions, 448 of them in the account, the
 * other 1,370 about 10 GB of stored chunks, some 80 minutes of sending at this pace while plugged in and quiet. A
 * turn's push and the window's catching up (1 MiB a second) go beside it, never behind it.
 */
export const HISTORY_PACE: HistoryPace = { bytesPerSecond: 2 * 1024 * 1024, sessions: 20, intervalMs: 60_000 }
/**
 * The whole history's first wait after the account answered busy or not at all, doubling to the most; never shorter
 * than its Retry-After (`GatewayHttpError.retryAfterMs`). A Session of the window goes at its own pace meanwhile.
 */
const HISTORY_WAIT_MS = 30_000
const HISTORY_WAIT_MOST_MS = 30 * 60_000
/** While the Mac is busy, the whole history looks again this soon, if nothing else looked meanwhile. */
const HISTORY_LOAD_WAIT_MS = 30_000
/** Captures whose stored bytes one read counts (`RecordStore.capturedBytes`), a few ms of the loop each. */
const BYTES_A_READ = 5_000

/** One background slot, interval and byte pace across both forms. Give the waiting form the next turn. */
export class HistoryLane {
  starts: number[] = []
  after = 0
  steps = 0
  freeAt = 0
  running = false
  readonly waiting = new Set<() => void>()
  readonly #window = new Set<() => void>()

  constructor(readonly pace: HistoryPace) {}

  /** Foreground copies and a running history upload take priority over automatic cleanup. */
  get busy(): boolean {
    return this.running || this.#window.size > 0 || !!this.pace.busy?.()
  }

  /** Older originals also wait for the window's copies, which may still be drawing their first transcript. */
  window(resume: () => void, pending: boolean): boolean {
    if (pending) this.#window.add(resume)
    else if (this.#window.delete(resume) && !this.#window.size && !this.running) {
      this.waiting.delete(resume)
      this.#resume()
    }
    return this.#window.size > 0
  }

  finish(): void {
    this.running = false
    if (!this.#window.size) this.#resume()
  }

  #resume(): void {
    const waiting = [...this.waiting]
    this.waiting.clear()
    for (const resume of waiting) resume()
  }
}

/** Recheck the flight after credential renewal and on every HTTP attempt, including a delayed retry. */
const sending = new AsyncLocalStorage<{ signal: AbortSignal; dispatch?: () => void }>()

function beforeSend(): void {
  const flight = sending.getStore()
  flight?.signal.throwIfAborted()
  flight?.dispatch?.()
}

export function uploadRemote(link: LinkCredential): RecordRemote {
  return recordsOverHttp({
    id: link.current.id, base: link.current.base,
    authorization: async () => {
      const authorization = await link.authorization()
      sending.getStore()?.signal.throwIfAborted()
      return authorization
    },
    renew: () => link.renew(),
    fetch: (url, init) => {
      const signal = sending.getStore()?.signal
      return fetch(url, signal ? { ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal } : init)
    },
  })
}

type PrepareCopy = (session: HeldQuery, path: string, signal: AbortSignal) => Promise<void>

type Wanted = SyncScope["sessions"][number]
/** A Session pushed: one of the scope's, or the whole history's (`tier` "history", never at work). */
type Pushing = { harness: string; nativeId: string; busy: boolean; tier: SyncTier | "history" }
/**
 * A Session's pushes failing in a row: how many, when the next may go, when the first of them failed (`failingSince`,
 * whatever each said), and the time and words of the first that said what the last did, which is logged once.
 * `refused`: the account answered and refused what was sent. `unanswered`: the last try got no answer, so the account
 * answering again, or this Mac waking, sends it at once (`rearmed`: the account's answer did once this streak, so a
 * Session whose own pushes keep going unanswered while others go isn't sent again at each of theirs). `steps`: the
 * failures its wait doubles over, which a wake or the account's answer starts again. `failedAt`: its last failure.
 */
type Retry = { failures: number; steps: number; after: number; failedAt: number; conflictAt?: number; refused?: boolean; unanswered?: boolean; rearmed?: boolean; failingSince: number; since: number; words: string }

/**
 * One record store kept in step with one remote for a device's scope, the most wanted Session first. What's in the
 * account is the store's own mark (`RecordStore.notePushed`: the capture a whole push took), so it holds across
 * restarts, and a Session is behind exactly when the store has captured it since. Captures are read from the store
 * (`captureHeads`), whichever process made them, so a capture by the backfill's process goes up as one made here does.
 *
 * At most two pushes go at once and only one of them catching up, so a Session at work goes in the seconds after its
 * capture; catching up is paced to `bytesPerSecond` and waits while the scope is paused. A failed push is tried again
 * later, waiting twice as long after each failure in a row, up to five minutes, an hour for one the account refused,
 * or two minutes for one that got no answer, whatever its tier; one that got no answer goes at once when the account
 * next answers anything or the Mac wakes. The next capture ends the wait after a single failure (a dropped
 * connection), never after a refusal or a second failure: a Session at work captures every few seconds, and each
 * capture once sent a refused push again.
 * Records that went on in two places wait for something new. A failure is logged once, when it starts or its words
 * change, and once more when the Session goes. Idempotent: a push sends only what the remote isn't known to hold, by
 * content-addressed chunks.
 *
 * While the scope asks for it (`SyncScope.history`), every other Session the store captured goes after the scope's,
 * in the owner's activity order, one at a time beside them at a pace of its own (`HistoryPace`): the whole history, which
 * the store's marks resume after a restart, and which `verify` answers for, Session by Session, by hash.
 */
export class ScopedUploads {
  readonly #store: RecordStore
  readonly #remote: RecordRemote
  readonly #urgent: RecordSync
  readonly #paced: RecordSync
  /** The whole history's pushes and pace, when it's kept; the scope says whether it goes (`SyncScope.history`). */
  readonly #history: { lane: HistoryLane; sync: RecordSync } | undefined
  readonly #prepare?: PrepareCopy
  readonly #windowReady?: () => boolean
  #readings = new Map<string, string>()
  readonly #stale = new Set<string>()
  #checked = 0
  readonly #resume = () => this.#pump()
  /** The scope's Sessions, by key: the whole history is every other. */
  #window = new Map<string, Wanted>()
  /** The whole history's Sessions, in the owner's order; worked out again once a capture or the scope moved. */
  #historyOrder: string[] | null = null
  #historyWaiting: { why: NonNullable<HistoryProgress["waiting"]>; until?: number } | undefined
  #historyPushes = 0
  #historySent = 0
  /** The bytes each Session's captures stored, counted through capture `#bytesThrough` (`#countBytes`); `#counted` once whole. */
  readonly #bytesOf = new Map<string, number>()
  #bytesThrough = 0
  #counted = false
  #counting: Promise<void> | undefined
  readonly #log: (level: "info" | "warn", message: string, fields: Record<string, string | number>) => void
  readonly #now: () => number
  #scope: SyncScope = { sessions: [], paused: false }
  #heads: Map<string, number> | null = null
  #through = 0
  #pushed: Map<string, { capture: number; at: number }> | null = null
  /** A live push gets the first request. Catch-up can run beside it once it has reached the remote. */
  readonly #opening = new Set<string>()
  /** Pushes under way, by Session: `busy` for a Session at work, `history` for the whole history's. */
  readonly #flights = new Map<string, { busy: boolean; history: boolean; path: string | undefined; done: Promise<void>; controller: AbortController }>()
  /**
   * Pushes ended, counted, and the count at each Session's last: a comparison passes over one whose push ended after it
   * asked the account its list, which the list may not hold while the store believes it pushed.
   */
  #landings = 0
  // A fresh capture of a Session that just went waits for the rest of this pass. Live work is exempt.
  #windowRound = 0
  #historyRound = 0
  readonly #landed = new Map<string, number>()
  readonly #retries = new Map<string, Retry>()
  /** Each Session's last failure, while its pushes fail in a row: gone once one goes. */
  readonly #failures = new Map<string, SyncFailure>()
  #pushes = 0
  #bytes = 0
  #failed = 0
  #stopped = false
  #wake: ReturnType<typeof setTimeout> | undefined
  /** When what the account holds was last set against what's believed (`#reconcile`); 0 before the first. */
  #reconciledAt = 0
  #reconciling: Promise<void> | undefined
  /** When the account last answered a request, whatever it said (`#heard`). */
  #answeredAt: number | undefined
  /** Requests to the account that got no answer since its last (or since a wake): the first, the latest, how many. */
  #unanswered: { since: number; at: number; tries: number } | undefined
  /** The last look, on this process's clock: one much later than it means the Mac slept in between (`SLEPT_MS`). */
  #lookedAt: number | undefined
  /** Names each push while it runs, for the watch on the process's loop. */
  readonly #work: WorkUnderWay | undefined
  /** What a push's name begins with: each store's uploads their own, so a hold says whose push ran, and since when. */
  readonly #pushName: string
  /** The bytes this process's uploads share (`UploadBudget`); while it sheds, no push starts. */
  readonly #budget: UploadBudget | undefined
  readonly #unhear: () => void

  constructor(
    store: RecordStore,
    remote: RecordRemote,
    log: (level: "info" | "warn", message: string, fields: Record<string, string | number>) => void,
    options: { now?: () => number; bytesPerSecond?: number; work?: WorkUnderWay; pushName?: string; budget?: UploadBudget; history?: HistoryPace | HistoryLane; prepare?: PrepareCopy; initialHeads?: CaptureHeads; windowReady?: () => boolean } = {}
  ) {
    this.#work = options.work
    this.#pushName = options.pushName ?? "push"
    this.#store = store
    this.#remote = remote
    this.#log = log
    this.#now = options.now ?? Date.now
    const budget = options.budget
    this.#budget = budget
    // A device's own records: only this store writes them, so a unit that went on in two places there goes on from
    // this store's content, never waiting on the person (`RecordSync`'s `soleWriter`).
    // One memory of the account's answers for every lane: a Session at work, caught up, or in the whole history.
    const own = { soleWriter: true, log, memory: new PushMemory() }
    this.#urgent = new RecordSync(store, pacedRemote(remote, 0), { ...own, ...budget && { budget } })
    // Paced, one pack in flight: more would only be held in memory waiting for the pace.
    this.#paced = options.bytesPerSecond ? new RecordSync(store, pacedRemote(remote, options.bytesPerSecond), { ...own, uploads: 1, ...budget && { budget } }) : this.#urgent
    // The whole history at a pace of its own, beside the window's: its bytes never slow a Session someone reaches for.
    const history = options.history
    const lane = history instanceof HistoryLane ? history : history && new HistoryLane(history)
    this.#prepare = options.prepare
    if (options.initialHeads) {
      this.#heads = options.initialHeads.heads
      this.#through = options.initialHeads.through
    }
    this.#windowReady = options.windowReady
    this.#history = lane && { lane, sync: new RecordSync(store, pacedRemote(remote, lane.pace.bytesPerSecond, Date.now, lane), { ...own, uploads: 1, ...budget && { budget } }) }
    // A budget that sheds holds back new pushes (`#pump`); they start once it stops.
    this.#unhear = budget?.onResumed(() => this.#pump()) ?? (() => {})
  }

  get remote(): string {
    return this.#remote.id
  }

  #allowed?: Set<string>

  /** The Sessions to keep in step, most wanted first; said again as they change. */
  scope(scope: SyncScope): void {
    const inventory = scope.inventory
    if (this.#prepare) this.#readings = new Map(inventory?.readings?.map(({ key, path }) => [key, path]))
    for (const key of this.#stale) if (!this.#readings.has(key)) this.#stale.delete(key)
    if (inventory) {
      const destination = this.#history && !this.#prepare ? inventory.originals : inventory.copies
      const allowed = new Set(destination === this.#remote.id ? inventory.keys : [])
      this.#allowed = allowed
      this.#scope = { ...scope, history: this.#prepare && !inventory.readings ? undefined : inventory.history, sessions: scope.sessions.filter(session => allowed.has(keyOf(session))) }
    } else {
      this.#allowed = undefined
      this.#scope = this.#prepare ? { ...scope, history: undefined } : scope
    }
    this.#window = new Map(this.#scope.sessions.map(session => [keyOf(session), session]))
    this.#historyOrder = null
    for (const [key, flight] of this.#flights) {
      const current = this.#window.get(key)
      // A promoted history read can finish on the same path. A changed path or revoked claim stops the old read.
      if (current) {
        if (flight.path && flight.path !== current.path) flight.controller.abort()
      } else if (!flight.history || !this.#canSendHistory(key) || flight.path !== this.#readings.get(key)) flight.controller.abort()
    }
    this.look()
  }

  /** A window copy uses the same destination and account check as its upload. */
  wanted(key: string): Wanted | undefined {
    const session = this.#window.get(key)
    return this.#scope.paused && !session?.busy ? undefined : session
  }

  /** A Session can age out before its last change was copied. Check a bounded part of the held copies per look. */
  async checkCopies(current: (session: HeldQuery, path: string) => Promise<boolean>): Promise<void> {
    const scope = this.#scope
    if (!this.#prepare || !this.#readings.size || scope.history !== "on" || scope.paused ||
        this.#budget?.shedding || this.#history?.lane.pace.busy?.()) return
    const keys = this.#historyKeys()
    for (let n = 0; n < Math.min(32, keys.length); n++) {
      if (scope !== this.#scope || this.#stopped) break
      const key = keys[this.#checked++ % keys.length]!
      const path = this.#readings.get(key)
      if (!path || !this.#heads?.has(key) || this.#behind(key) || this.#flights.has(key)) continue
      if (!await current(sessionOf(key), path) && scope === this.#scope) this.#stale.add(key)
    }
  }

  /** Reads what was captured since the last look, in any process, and starts the pushes due. */
  look(): void {
    if (this.#stopped) return
    const now = this.#now()
    if (this.#lookedAt !== undefined && now - this.#lookedAt >= SLEPT_MS) this.#woke()
    this.#lookedAt = now
    try {
      if (!this.#pushed) this.#pushed = this.#store.pushed(this.#remote.id)
      const read = this.#store.captureHeads(this.#heads ? this.#through : 0)
      if (read.heads.size) this.#historyOrder = null
      if (!this.#heads) this.#heads = read.heads
      else
        for (const [key, capture] of read.heads) {
          this.#heads.set(key, capture)
          // Something new is captured: records that went on in two places go again, as does a push that failed once,
          // and one that got no answer once `CAPTURED_UNANSWERED_MS` has passed since: a Session at work finds the
          // network back within seconds, and its push answered sends every other that waited (`#heard`).
          const retry = this.#retries.get(key)
          if (retry?.conflictAt !== undefined) delete retry.conflictAt
          else if (retry && !retry.refused && retry.failures === 1) retry.after = 0
          else if (retry?.unanswered) retry.after = Math.min(retry.after, retry.failedAt + CAPTURED_UNANSWERED_MS)
        }
      this.#through = Math.max(this.#through, read.through)
      // The bytes of what was captured since, once the first count is whole: a few captures a look.
      if (this.#history && !this.#prepare && this.#counted) this.#addBytes(this.#store.capturedBytes(this.#bytesThrough, BYTES_A_READ))
    } catch (error) {
      this.#log("warn", "uploads couldn't read the store", { remote: this.#remote.id, error: error instanceof Error ? error.message : String(error) })
      return
    }
    this.#pump()
    if (this.#history && !this.#prepare && this.#scope.history && !this.#counted && !this.#counting) this.#counting = this.#countBytes().finally(() => (this.#counting = undefined))
    if (!this.#reconciling && (this.#reconciledAt === 0 || this.#now() - this.#reconciledAt >= RECONCILE_MS)) this.#reconciling = this.#reconcile().finally(() => (this.#reconciling = undefined))
  }

  /**
   * Counts the bytes every capture stored, a read of `BYTES_A_READ` captures at a time between other work: 1.4 million
   * captures on a Mac with 1,829 Sessions, read whole in 1.1 s, past what the host waits for the daemon's answer.
   */
  async #countBytes(): Promise<void> {
    try {
      for (;;) {
        if (this.#stopped) return
        const read = this.#store.capturedBytes(this.#bytesThrough, BYTES_A_READ)
        this.#addBytes(read)
        if (read.through === null) break
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      this.#counted = true
    } catch (error) {
      this.#log("info", "couldn't count what the records take", { remote: this.#remote.id, error: error instanceof Error ? error.message : String(error) })
    }
  }

  #addBytes(read: CapturedBytes): void {
    for (const [key, bytes] of read.bytes) this.#bytesOf.set(key, (this.#bytesOf.get(key) ?? 0) + bytes)
    if (read.through !== null) this.#bytesThrough = Math.max(this.#bytesThrough, read.through)
  }

  /** Once the comparison with the account under way, if any, has ended and the pushes it started have settled. */
  async reconciled(): Promise<void> {
    await this.#reconciling
    await this.settled()
  }

  /**
   * Sets what the account says it holds of each Session in scope against what the store believes it holds, and sends
   * again what it lacks: its holdings, unit by unit, replace what was believed, so the next push carries only that.
   */
  async #reconcile(): Promise<void> {
    this.#reconciledAt = this.#now()
    let listed: Map<string, number>
    // A push that ends after this, its own versions taken or not when the account answered, isn't set against the list.
    const asked = this.#landings
    try {
      listed = new Map((await this.#remote.sessions()).map((session) => [keyOf(session), session.versions]))
      this.#heard(true)
    } catch (error) {
      const failed = error instanceof Error ? error : new Error(String(error))
      this.#heard(kindOf(failed) !== "unreachable")
      this.#log("info", "couldn't compare with the account", { remote: this.#remote.id, error: failed.message })
      this.#pump()
      return
    }
    this.#pump()
    let short = 0
    let since = performance.now()
    // The scope's Sessions, and while the whole history goes, every other it pushed: one the account lost goes again.
    const history = this.#history && this.#scope.history ? this.#historyKeys().map(sessionOf) : []
    for (const session of [...this.#scope.sessions, ...history]) {
      // What's believed, read a session at a time between other work: read for every session at once it held the
      // daemon's loop 1.4 to 2.2 s every half hour on a Mac with 2.4 million units held, past what the host waits for it.
      if (performance.now() - since >= RECONCILE_SLICE_MS) {
        await new Promise<void>((resolve) => setImmediate(resolve))
        since = performance.now()
      }
      if (this.#stopped) return
      const key = keyOf(session)
      const stillDue = () => !this.#stopped && !this.#flights.has(key) && (this.#landed.get(key) ?? 0) <= asked &&
        (this.#window.has(key) || this.#canSendHistory(key))
      if (!stillDue()) continue
      const thought = this.#store.remoteVersionCount(this.#remote.id, session.harness, session.nativeId)
      const holds = listed.get(key) ?? 0
      if (thought === 0 || holds >= thought) continue
      try {
        const holdings: RecordHoldings = {}
        for (let after = ""; ;) {
          const page = await this.#remote.holdings(session.harness, session.nativeId, after)
          if (!stillDue()) break
          Object.assign(holdings, page.holdings)
          if (page.next === null) break
          after = page.next
        }
        if (!stillDue()) continue
        await this.#store.remoteHolds(this.#remote.id, session.harness, session.nativeId, { holdings })
        await this.#store.forgetPushed(this.#remote.id, session.harness, session.nativeId)
        this.#pushed?.delete(key)
        short += 1
        this.#log("warn", "the account held less of a Session than this Mac believed; what it lacks goes again", { remote: this.#remote.id, harness: session.harness, nativeId: session.nativeId, believed: thought, held: holds })
      } catch (error) {
        this.#log("info", "couldn't compare a Session with the account", { remote: this.#remote.id, harness: session.harness, nativeId: session.nativeId, error: error instanceof Error ? error.message : String(error) })
      }
    }
    if (short) this.#pump()
  }

  /** Forget the local receipt with the copy. SQLite can reuse capture
   * numbers from the end of the table after the newest session goes. */
  droppedCopy(harness: string, nativeId: string): void {
    const key = keyOf({ harness, nativeId })
    this.#heads?.delete(key)
    this.#pushed?.delete(key)
    this.#retries.delete(key)
    this.#failures.delete(key)
    this.#stale.delete(key)
    this.#through = Math.min(this.#through, this.#store.captureThrough())
  }

  /** Whether the store holds the session at all (captured, or for originals taken by the backfill). */
  held(harness: string, nativeId: string): boolean {
    return this.#heads?.has(keyOf({ harness, nativeId })) ?? false
  }

  /** Whether the account holds the session as the store does, through its last capture. */
  inCloud(harness: string, nativeId: string): boolean {
    const key = keyOf({ harness, nativeId })
    return (this.#heads?.has(key) ?? false) && !this.#behind(key)
  }

  /**
   * Whether the account holds each Session whole, verified by hash, as cold storage asks before it lets a Session's
   * records go from the Mac (`HeldVerdict`). The store's mark first: its newest capture pushed whole. Then the account's
   * own word: its holdings, every page, against each unit's head as the store numbers it for the account; whether its
   * archive lacks any chunk of the content (`missing`), each chunk checked against its hash as it was taken; and, where
   * it answers one, its head (`/sessions/head`), each unit's content naming the same chunks in the same order. A version
   * count alone, as the half-hourly comparison reads, says nothing of which versions. A Session the account holds less
   * of than the store believed is sent again, as the comparison does. One at a time, each read between other work.
   */
  async verify(sessions: readonly HeldQuery[]): Promise<HeldVerdict[]> {
    if (!this.#stopped) this.look()
    const pushed = this.#store.pushed(this.#remote.id)
    const verdicts: HeldVerdict[] = []
    for (const session of sessions) verdicts.push(await this.#verifyOne(session, pushed))
    return verdicts
  }

  async #verifyOne(session: HeldQuery, pushed: ReadonlyMap<string, { capture: number }>): Promise<HeldVerdict> {
    const { harness, nativeId } = session
    const key = keyOf(session)
    const verdict = (state: HeldState, why?: string): HeldVerdict => ({ harness, nativeId, state, ...why !== undefined && { why } })
    if (this.#allowed && !this.#allowed.has(key)) return verdict("unknown", "this account has no verified claim to the Session")
    const head = this.#heads?.get(key)
    if (head === undefined) return verdict("behind", "the store holds no records of it")
    const mark = pushed.get(key)
    if (!mark || mark.capture < head) return verdict("behind", mark ? `captured since its last whole push (capture ${head}, pushed ${mark.capture})` : "never pushed whole")
    if (this.#flights.has(key)) return verdict("behind", "a push of it is under way")
    const local = await inSlices(this.#store.heldContentSteps(this.#remote.id, harness, nativeId))
    if (!local) return verdict("behind", "the store holds no records of it")
    try {
      const holdings: RecordHoldings = {}
      for (let after = ""; ;) {
        const page = await this.#remote.holdings(harness, nativeId, after)
        Object.assign(holdings, page.holdings)
        if (page.next === null) break
        after = page.next
      }
      this.#heard(true)
      const short = local.units.filter((unit) => (holdings[unit.key] ?? -1) < unit.head)
      const past = local.units.filter((unit) => (holdings[unit.key] ?? -1) > unit.head)
      if (short.length) {
        // What it lacks goes again: the store's marks set to what the account holds, as the comparison does.
        if (!this.#stopped && !this.#flights.has(key)) {
          await this.#store.remoteHolds(this.#remote.id, harness, nativeId, { holdings })
          await this.#store.forgetPushed(this.#remote.id, harness, nativeId)
          this.#pushed?.delete(key)
          this.#log("warn", "the account held less of a Session than this Mac believed; what it lacks goes again", { remote: this.#remote.id, harness, nativeId, units: short.length, checked: "verify" })
          this.#pump()
        }
        return verdict("behind", `the account lacks versions of ${short.length} of its ${local.units.length} units`)
      }
      if (past.length) return verdict("behind", `the account holds versions past the store's of ${past.length} units`)
      const hashes = [...new Set(local.units.flatMap((unit) => chunkHashes(unit.content)))]
      for (let at = 0; at < hashes.length; at += RECORD_ASK_HASHES) {
        const missing = await this.#remote.missing(hashes.slice(at, at + RECORD_ASK_HASHES))
        if (missing.length) return verdict("behind", `the account lacks ${missing.length} of its chunks, ${missing[0]?.slice(0, 12)} the first`)
      }
      const theirs = await this.#remote.head?.(harness, nativeId)
      if (theirs === null) return verdict("behind", "the account holds none of it")
      if (theirs) {
        const content = new Map(theirs.units.map((unit) => [unit.key, currentVersions(unit.versions).map((version) => version.chunks).join("")]))
        const differ = local.units.filter((unit) => (content.get(unit.key) ?? "") !== unit.content)
        if (differ.length) return verdict("behind", `the account's content differs in ${differ.length} units, ${differ[0]?.key} the first`)
      }
      return verdict("held")
    } catch (error) {
      const failed = error instanceof Error ? error : new Error(String(error))
      this.#heard(kindOf(failed) !== "unreachable")
      return verdict("unknown", describeGatewayFailure(failed))
    }
  }

  status(): UploadsStatus {
    let lastSuccessAt: number | undefined
    for (const pushed of this.#pushed?.values() ?? []) lastSuccessAt = Math.max(lastSuccessAt ?? 0, pushed.at)
    const status: UploadsStatus = {
      sending: [...this.#flights.keys()].map((key) => { const [harness = "", nativeId = ""] = key.split("\n"); return { harness, nativeId } }),
      paused: this.#scope.paused,
      pushes: this.#pushes,
      bytes: this.#bytes,
      failed: this.#failed,
      failures: [],
    }
    // Said only once lasting, and kept while behind: a Session the next try heals never shows, one failing stays until it
    // goes. One whose last try got no answer is never said as its own: the account not answering is said once, below.
    const now = this.#now()
    let retrying = 0
    for (const [key, failure] of this.#failures) {
      if (!this.#window.has(key) || !this.#behind(key)) continue
      const retry = this.#retries.get(key)
      // Records that went on in two places wait for something new, tried once: lasting by their time alone.
      const tried = retry !== undefined && (retry.failures >= LASTING_TRIES || retry.conflictAt !== undefined)
      if (retry && !retry.unanswered && tried && now - retry.failingSince >= LASTING_MS) status.failures.push(failure)
      else retrying += 1
    }
    status.failures.sort(longestFailing).splice(FAILURES_SAID)
    if (retrying) status.retrying = retrying
    if (lastSuccessAt !== undefined) status.lastSuccessAt = lastSuccessAt
    if (this.#answeredAt !== undefined) status.answeredAt = this.#answeredAt
    const unanswered = this.#unanswered
    if (unanswered && unanswered.tries >= LASTING_TRIES && now - unanswered.since >= LASTING_MS) status.unreachable = { since: unanswered.since, at: unanswered.at }
    if (this.#history && !this.#prepare && this.#scope.history) status.history = this.#progress()
    return status
  }

  /** The whole history's progress: every Session the store captured, the scope's among them, and why it waits. */
  #progress(): HistoryProgress {
    let sessions = 0
    let whole = 0
    let bytes = 0
    let wholeBytes = 0
    for (const [key, head] of this.#heads ?? []) {
      // Pulled from another machine, never captured here: not this Mac's to send.
      if (head === 0 || (this.#allowed && !this.#allowed.has(key))) continue
      const stored = this.#bytesOf.get(key) ?? 0
      sessions += 1
      bytes += stored
      if (this.#behind(key)) continue
      whole += 1
      wholeBytes += stored
    }
    const waiting = this.#historyWaiting
    return {
      sessions, whole, pushes: this.#historyPushes, sent: this.#historySent,
      ...this.#counted && { bytes, wholeBytes },
      ...waiting && { waiting: waiting.why, ...waiting.until !== undefined && { until: waiting.until } },
    }
  }

  /** The Session's push under way, settling once it has gone or failed; undefined when none is. */
  pushing(harness: string, nativeId: string): Promise<void> | undefined {
    return this.#flights.get(keyOf({ harness, nativeId }))?.done
  }

  /** Once the pushes due now have settled, the ones they let start included. */
  async settled(): Promise<void> {
    while (this.#flights.size) await Promise.all([...this.#flights.values()].map((flight) => flight.done))
  }

  stop(): void {
    this.#stopped = true
    for (const flight of this.#flights.values()) flight.controller.abort()
    this.#history?.lane.waiting.delete(this.#resume)
    this.#history?.lane.window(this.#resume, false)
    this.#unhear()
    if (this.#wake) clearTimeout(this.#wake)
  }

  /**
   * A request to the account ended: `answered` whatever the account said (refused or conflicting is an answer), or
   * with no answer (a dropped connection, a timeout, a 5xx or 429). The first answer after requests that got none sends
   * at once what waited on them, its wait short again: the network came back, and nothing captured waits out a backoff
   * built up while it was gone. The caller pumps.
   */
  #heard(answered: boolean): void {
    const now = this.#now()
    if (!answered) {
      const unanswered = (this.#unanswered ??= { since: now, at: now, tries: 0 })
      unanswered.at = now
      unanswered.tries += 1
      return
    }
    this.#answeredAt = now
    if (!this.#unanswered) return
    this.#unanswered = undefined
    for (const retry of this.#retries.values()) {
      if (!retry.unanswered || retry.rearmed || retry.conflictAt !== undefined) continue
      retry.rearmed = true
      retry.after = 0
      retry.steps = 0
    }
  }

  /**
   * The Mac slept (`SLEPT_MS`): what got no answer before goes again at once, its wait short again, as the network
   * comes back in the seconds after a wake; and what the account didn't answer before is a past episode, not this one.
   */
  #woke(): void {
    this.#unanswered = undefined
    for (const retry of this.#retries.values()) {
      if (!retry.unanswered || retry.conflictAt !== undefined) continue
      retry.after = 0
      retry.steps = 0
    }
  }

  #behind(key: string): boolean {
    const head = this.#heads?.get(key)
    if (head === undefined) return false
    const pushed = this.#pushed?.get(key)
    return !pushed || pushed.capture < head
  }

  /**
   * Starts the most wanted pushes due, within the flights: a Session at work has a flight of its own. Then the whole
   * history's next, once no Session of the scope is catching up or due to (`#pumpHistory`).
   */
  #pump(): void {
    if (this.#stopped || !this.#heads || this.#budget?.shedding) return
    const now = this.#now()
    let nextRetry = Number.POSITIVE_INFINITY
    // A Session of the scope, not at work, behind and due or on its way: the whole history waits for it.
    let windowWaits = false
    let repeated: Wanted | undefined
    // Count active window pushes once per pass, even when thousands of captures are waiting.
    const flying = [...this.#flights.values()].filter(each => !each.history)
    let active = flying.length
    let catchingUp = flying.some(each => !each.busy)
    for (const [key, session] of this.#window) {
      const flight = this.#flights.get(key)
      if (flight) {
        if (!flight.busy && !flight.history) windowWaits = true
        continue
      }
      if (!this.#behind(key)) continue
      const retry = this.#retries.get(key)
      if (retry?.conflictAt !== undefined) continue
      if (retry && retry.after > now) {
        nextRetry = Math.min(nextRetry, retry.after)
        continue
      }
      if (!session.busy && (this.#landed.get(key) ?? 0) > this.#windowRound) {
        repeated ??= session
        continue
      }
      if (!session.busy) windowWaits = true
      if (active >= FLIGHTS) continue
      if (!session.busy && (this.#scope.paused || catchingUp || this.#opening.size)) continue
      this.#start(session, key)
      active++
      if (!session.busy) catchingUp = true
    }
    if (!windowWaits && !this.#opening.size) {
      this.#windowRound = this.#landings
      if (repeated && !this.#scope.paused && active < FLIGHTS)
        this.#start(repeated, keyOf(repeated))
    }
    nextRetry = Math.min(nextRetry, this.#pumpHistory(now, windowWaits || this.#opening.size > 0))
    if (this.#wake) clearTimeout(this.#wake)
    this.#wake = undefined
    if (Number.isFinite(nextRetry)) {
      this.#wake = setTimeout(() => this.#pump(), Math.max(0, nextRetry - now))
      this.#wake.unref?.()
    }
  }

  /**
   * The whole history's next push, when the scope asks for it and nothing holds it back: one at a time, after the
   * window, within the interval's Sessions, and not while the Mac is busy or the account asked to wait. Says why it
   * waits (`#historyWaiting`), and returns when to look again; infinity when only a change will start it.
   */
  #pumpHistory(now: number, windowWaits: boolean): number {
    const history = this.#history
    this.#historyWaiting = undefined
    if (!history) return Number.POSITIVE_INFINITY
    const { lane } = history
    const enabled = this.#scope.history === "on" && !this.#scope.paused
    const waiting = lane.window(this.#resume, enabled && (windowWaits || this.#windowReady?.() === false))
    if (!this.#scope.history) return Number.POSITIVE_INFINITY
    if (this.#scope.history === "paused" || this.#scope.paused) {
      this.#historyWaiting = { why: "power" }
      return Number.POSITIVE_INFINITY
    }
    if ([...this.#flights.values()].some((flight) => flight.history)) return Number.POSITIVE_INFINITY
    if (lane.after > now) {
      this.#historyWaiting = { why: "account", until: lane.after }
      return lane.after
    }
    if (waiting) {
      lane.waiting.add(this.#resume)
      this.#historyWaiting = { why: "window" }
      return Number.POSITIVE_INFINITY
    }
    const { pace } = lane
    lane.starts = lane.starts.filter((at) => at > now - pace.intervalMs)
    const [first] = lane.starts
    if (first !== undefined && lane.starts.length >= pace.sessions) {
      this.#historyWaiting = { why: "budget", until: first + pace.intervalMs }
      return first + pace.intervalMs
    }
    let nextRetry = Number.POSITIVE_INFINITY
    let next: string | undefined
    for (const key of this.#historyKeys()) {
      const needsCopy = this.#prepare && (!this.#heads?.has(key) || this.#stale.has(key))
      if (this.#flights.has(key) || (!needsCopy && !this.#behind(key))) continue
      const retry = this.#retries.get(key)
      if (retry?.conflictAt !== undefined) continue
      if (retry && retry.after > now) {
        nextRetry = Math.min(nextRetry, retry.after)
        continue
      }
      next ??= key
      if ((this.#landed.get(key) ?? 0) > this.#historyRound) continue
      next = key
      break
    }
    if (!next) {
      this.#historyRound = this.#landings
      return nextRetry
    }
    if ((this.#landed.get(next) ?? 0) > this.#historyRound) this.#historyRound = this.#landings
    if (lane.running) {
      lane.waiting.add(this.#resume)
      return Number.POSITIVE_INFINITY
    }
    // Read only when there is work to start. The reading spans the time since the last one.
    if (pace.busy?.()) {
      this.#historyWaiting = { why: "load" }
      return now + HISTORY_LOAD_WAIT_MS
    }
    lane.running = true
    lane.starts.push(now)
    this.#start({ ...sessionOf(next), busy: false, tier: "history" }, next, true)
    return Number.POSITIVE_INFINITY
  }

  #canSendHistory(key: string): boolean {
    return this.#scope.history === "on" && !this.#scope.paused && (!this.#allowed || this.#allowed.has(key)) && (!this.#prepare || this.#readings.has(key))
  }

  /** The owner's order survives a restart. Only legacy scopes without an inventory use capture order. */
  #historyKeys(): string[] {
    if (this.#historyOrder) return this.#historyOrder
    const ordered = this.#allowed ?? [...(this.#heads ?? [])].sort((a, b) => b[1] - a[1]).map(([key]) => key)
    this.#historyOrder = [...ordered].filter(key => !this.#window.has(key) &&
      (this.#prepare ? this.#readings.has(key) : (this.#heads?.get(key) ?? 0) > 0))
    return this.#historyOrder
  }

  #start(session: Pushing, key: string, history = false): void {
    // The capture this push is sure to carry whole: whatever lands while it runs is behind it, and goes next.
    const head = this.#heads?.get(key) ?? 0
    const controller = new AbortController()
    if (session.busy) this.#opening.add(key)
    const dispatch = () => {
      if (this.#opening.delete(key)) queueMicrotask(this.#resume)
    }
    const push = () => this.#push(session, key, head, history, controller.signal)
    const done = namedWork(this.#work, `${this.#pushName} ${session.harness} ${session.nativeId.slice(0, 8)}`,
      () => sending.run({ signal: controller.signal, dispatch: session.busy ? dispatch : undefined }, push)).finally(() => {
      this.#opening.delete(key)
      this.#landed.set(key, ++this.#landings)
      this.#flights.delete(key)
      if (history) this.#history?.lane.finish()
      this.#pump()
    })
    const path = history ? this.#readings.get(key) : this.#prepare && this.#window.get(key)?.path
    this.#flights.set(key, { busy: session.busy, history, path, done, controller })
  }

  async #push(session: Pushing, key: string, head: number, history: boolean, signal: AbortSignal): Promise<void> {
    const started = this.#now()
    const lane = this.#history?.lane
    try {
      if (history && this.#prepare) {
        const path = this.#readings.get(key)
        if (!path) return
        await this.#prepare(session, path, signal)
        if (signal.aborted) return
        this.#stale.delete(key)
        this.look()
        head = this.#heads?.get(key) ?? 0
        if (!head) throw new Error("The reading copy is not available yet.")
      }
      const report = await (history && this.#history ? this.#history.sync : session.busy ? this.#urgent : this.#paced).push(session.harness, session.nativeId)
      // Timing-only captures leave the content already held. Without a
      // network wait their receipt writes can chain through a whole window.
      if (this.#prepare && !report.requests) await nextTurn()
      if (signal.aborted) return
      const at = this.#now()
      await this.#store.notePushed(this.#remote.id, session.harness, session.nativeId, head, at)
      this.#pushed?.set(key, { capture: Math.max(head, this.#pushed.get(key)?.capture ?? 0), at })
      const streak = this.#retries.get(key)
      this.#retries.delete(key)
      this.#failures.delete(key)
      this.#heard(true)
      if (streak) this.#log("info", "pushed after failing", { remote: this.#remote.id, harness: session.harness, nativeId: session.nativeId, failures: streak.failures, failingMs: at - streak.since })
      if (history && lane) {
        lane.steps = 0
        if (report.versions || report.chunks) {
          this.#historyPushes += 1
          this.#historySent += report.bytes
        }
      }
      if (report.versions || report.chunks) {
        this.#pushes += 1
        this.#bytes += report.bytes
        if (report.ms >= 1_000) this.#log("info", "pushed slowly", { remote: this.#remote.id, harness: session.harness, nativeId: session.nativeId, tier: session.tier, versions: report.versions, bytes: report.bytes, ms: Math.round(report.ms), calls: describeSync(report) })
      }
    } catch (error) {
      if (signal.aborted) return
      const failed = error instanceof Error ? error : new Error(String(error))
      const failure = failureOf(failed, session, started)
      const words = failureWords(failed)
      const before = this.#retries.get(key)
      const retry: Retry = before?.words === words ? before : { failures: before?.failures ?? 0, steps: before?.steps ?? 0, after: 0, failedAt: 0, failingSince: before?.failingSince ?? started, since: started, words, ...before?.rearmed && { rearmed: true } }
      retry.failures += 1
      retry.failedAt = this.#now()
      failure.since = retry.failingSince
      // However its Session's tier: the tier paces capturing it, never how soon what's captured goes again.
      retry.unanswered = failure.kind === "unreachable"
      if (failure.conflict) retry.conflictAt = started
      else {
        retry.refused = refusedBy(failed)
        retry.steps += 1
        const most = retry.refused ? REFUSED_MOST_MS : retry.unanswered ? UNANSWERED_MOST_MS : RETRY_MOST_MS
        retry.after = this.#now() + Math.min(most, RETRY_MS * 2 ** (retry.steps - 1))
      }
      this.#retries.set(key, retry)
      // The account busy or gone: the whole history waits, as long as it asked at least, longer each time in a row.
      if (retry.unanswered && lane) {
        const asked = failed instanceof GatewayHttpError ? (failed.retryAfterMs ?? 0) : 0
        if (history) lane.steps += 1
        const backoff = history ? Math.min(HISTORY_WAIT_MOST_MS, HISTORY_WAIT_MS * 2 ** (lane.steps - 1)) : 0
        lane.after = Math.max(lane.after, this.#now() + Math.max(asked, backoff))
      }
      this.#heard(!retry.unanswered)
      this.#failed += 1
      // The Session's newest failure stands for the ones before it.
      this.#failures.set(key, failure)
      if (retry !== before) this.#log("warn", failure.conflict ? "records went on in two places; the account's stand" : "push failed", {
        remote: this.#remote.id, harness: session.harness, nativeId: session.nativeId, tier: session.tier, failures: retry.failures, error: failure.message,
        ...retry.refused && { retryMostMs: REFUSED_MOST_MS },
        ...failure.correlationId && { correlationId: failure.correlationId },
      })
    }
  }
}

const keyOf = (session: { harness: string; nativeId: string }) => `${session.harness}\n${session.nativeId}`
const sessionOf = (key: string): HeldQuery => {
  const at = key.indexOf("\n")
  return { harness: key.slice(0, at), nativeId: key.slice(at + 1) }
}
/** A unit's content's chunk hashes, laid end to end as hex (`HeldContent`), one by one. */
const chunkHashes = (content: string): string[] => {
  const hashes: string[] = []
  for (let at = 0; at < content.length; at += 64) hashes.push(content.slice(at, at + 64))
  return hashes
}

/**
 * The order failures are said in, the same at every read: the longest failing first, then by Session. Newest first,
 * as before, moved a Session to the top at each of its tries, and the rail's first reason changed with it.
 */
export function longestFailing(left: SyncFailure, right: SyncFailure): number {
  return (left.since ?? left.at) - (right.since ?? right.at) || keyOf(left).localeCompare(keyOf(right))
}

/**
 * Counts a scope by tier from what each form says of each Session (`readable`, `held`, `whole`): one place reads the
 * stores' marks for the status, so the window, the log and the uploads never disagree about a Session.
 */
export function countTiers(scope: SyncScope, forms: { readable(session: Wanted): boolean; held(session: Wanted): boolean; whole(session: Wanted): boolean }): CatalogSyncStatus["tiers"] {
  const tiers = { now: emptyTier(), day: emptyTier(), week: emptyTier() }
  const threads = new Map<string, { tier: SyncTier; whole: boolean }>()
  for (const session of scope.sessions) {
    const tier = tiers[session.tier]
    tier.sessions += 1
    const readable = forms.readable(session)
    const held = forms.held(session)
    const whole = held && forms.whole(session)
    if (readable) tier.readable += 1
    if (held) tier.held += 1
    if (whole) tier.whole += 1
    if (readable && whole) tier.inCloud += 1
    // Count each Thread once, in its highest tier, even when a Fin and its parent go at different times.
    const thread = threads.get(session.thread)
    if (!thread) threads.set(session.thread, { tier: session.tier, whole: readable && whole })
    else thread.whole &&= readable && whole
  }
  for (const thread of threads.values()) {
    tiers[thread.tier].threads += 1
    if (thread.whole) tiers[thread.tier].threadsInCloud += 1
  }
  return tiers
}

export const emptyTier = (): TierCount => ({ sessions: 0, threads: 0, readable: 0, held: 0, whole: 0, inCloud: 0, threadsInCloud: 0 })

/** A failure's words without what changes with each try (its correlation ID, its tries): the same failure says the same. */
function failureWords(error: Error): string {
  return error instanceof GatewayHttpError ? `${error.status} ${error.message} ${error.call?.method ?? ""} ${error.call?.path ?? ""}` : error.message
}

function failureOf(error: Error, session: HeldQuery, at: number): SyncFailure {
  const failure: SyncFailure = { at, harness: session.harness, nativeId: session.nativeId, message: describeGatewayFailure(error), kind: kindOf(error) }
  if (error instanceof GatewayHttpError && error.call?.correlationId) failure.correlationId = error.call.correlationId
  if (error instanceof RecordSyncConflictError) failure.conflict = true
  return failure
}

function kindOf(error: Error): SyncFailureKind {
  if (error instanceof RecordSyncConflictError) return "conflict"
  if (refusedBy(error)) return "refused"
  if (error instanceof GatewayHttpError) return error.status >= 500 || error.status === 429 ? "unreachable" : "failed"
  // No answer: the network's error (a TypeError from fetch, its cause naming the code) or the call's timeout.
  return error instanceof TypeError || error.name === "TimeoutError" || error.name === "AbortError" ? "unreachable" : "failed"
}

/**
 * A remote whose uploads go at no more than `bytesPerSecond` on average: each one waits until the bytes before it
 * would have gone at that rate. Reads and small calls aren't paced.
 */
export function pacedRemote(remote: RecordRemote, bytesPerSecond: number, now: () => number = Date.now, clock = { freeAt: 0 }): RecordRemote {
  const pace = async (chunks: readonly PackedChunk[]) => {
    if (!bytesPerSecond) return
    const bytes = chunks.reduce((total, chunk) => total + CHUNK_HEADER_BYTES + chunk.body.length, 0)
    const start = Math.max(now(), clock.freeAt)
    clock.freeAt = start + (bytes / bytesPerSecond) * 1_000
    const wait = start - now()
    if (wait > 0) await delay(wait, undefined, { signal: sending.getStore()?.signal })
  }
  return {
    id: remote.id,
    missing: async (hashes, trace) => {
      beforeSend()
      return remote.missing(hashes, trace)
    },
    putChunks: async (pack, trace) => {
      await pace(pack)
      beforeSend()
      return remote.putChunks(pack, trace)
    },
    readChunks: (hashes, trace) => remote.readChunks(hashes, trace),
    push: async (bundle, trace) => {
      beforeSend()
      return remote.push(bundle, trace)
    },
    pushWith: async (bundle, chunks, trace) => {
      await pace(chunks)
      beforeSend()
      return remote.pushWith(bundle, chunks, trace)
    },
    holdings: (harness, nativeId, after, trace) => remote.holdings(harness, nativeId, after, trace),
    pull: (harness, nativeId, after, trace) => remote.pull(harness, nativeId, after, trace),
    head: (harness, nativeId, trace) => remote.head?.(harness, nativeId, trace) ?? Promise.resolve(undefined),
    sessions: () => remote.sessions(),
  }
}
