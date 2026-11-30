import { GatewayHttpError, describeGatewayFailure } from "@mako/protocol/gateway-http"
import { CHUNK_HEADER_BYTES, type PackedChunk, type RecordHoldings, type RecordRemote } from "@mako/protocol/records"
import { z } from "zod"
import type { RecordStore } from "./record-store.js"
import { namedWork, type WorkUnderWay } from "./loop-watch.js"
import { RecordSync, RecordSyncConflictError, describeSync, refusedBy } from "./record-sync.js"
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
export const SyncScopeSessionSchema = z.object({ harness: z.string().min(1), nativeId: z.string().min(1), path: z.string().min(1), thread: z.string().min(1), busy: z.boolean(), tier: SyncTierSchema })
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
})
export type SyncScope = z.infer<typeof SyncScopeSchema>

/**
 * What kind of failure it is, for the words a person reads (the message is an operator's): `refused`, the account
 * answered and turned down what was sent; `unreachable`, no answer, or the account couldn't take it then (5xx, 429);
 * `conflict`, records that went on in two places; `unread`, this Mac couldn't read the Session into its records;
 * `failed`, anything else.
 */
export const SyncFailureKindSchema = z.enum(["refused", "unreachable", "conflict", "unread", "failed"])
export type SyncFailureKind = z.infer<typeof SyncFailureKindSchema>

/** A push that failed, said as the person and an operator need it: the gateway's words and its correlation ID. */
export const SyncFailureSchema = z.lazy(() => z.object({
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
export const UploadsStatusSchema = z.lazy(() => z.object({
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

type Wanted = SyncScope["sessions"][number]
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
 */
export class ScopedUploads {
  readonly #store: RecordStore
  readonly #remote: RecordRemote
  readonly #urgent: RecordSync
  readonly #paced: RecordSync
  readonly #log: (level: "info" | "warn", message: string, fields: Record<string, string | number>) => void
  readonly #now: () => number
  #scope: SyncScope = { sessions: [], paused: false }
  #heads: Map<string, number> | null = null
  #through = 0
  #pushed: Map<string, { capture: number; at: number }> | null = null
  readonly #flights = new Map<string, { busy: boolean; done: Promise<void> }>()
  /**
   * Pushes ended, counted, and the count at each Session's last: a comparison passes over one whose push ended after it
   * asked the account its list, which the list may not hold while the store believes it pushed.
   */
  #landings = 0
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
  /** The bytes this process's uploads share (`UploadBudget`); while it sheds, no push starts. */
  readonly #budget: UploadBudget | undefined
  readonly #unhear: () => void

  constructor(
    store: RecordStore,
    remote: RecordRemote,
    log: (level: "info" | "warn", message: string, fields: Record<string, string | number>) => void,
    options: { now?: () => number; bytesPerSecond?: number; work?: WorkUnderWay; budget?: UploadBudget } = {}
  ) {
    this.#work = options.work
    this.#store = store
    this.#remote = remote
    this.#log = log
    this.#now = options.now ?? Date.now
    const budget = options.budget
    this.#budget = budget
    // A device's own records: only this store writes them, so a unit that went on in two places there goes on from
    // this store's content, never waiting on the person (`RecordSync`'s `soleWriter`).
    const own = { soleWriter: true, log }
    this.#urgent = new RecordSync(store, remote, { ...own, ...budget && { budget } })
    // Paced, one pack in flight: more would only be held in memory waiting for the pace.
    this.#paced = options.bytesPerSecond ? new RecordSync(store, pacedRemote(remote, options.bytesPerSecond), { ...own, uploads: 1, ...budget && { budget } }) : this.#urgent
    // A budget that sheds holds back new pushes (`#pump`); they start once it stops.
    this.#unhear = budget?.onResumed(() => this.#pump()) ?? (() => {})
  }

  get remote(): string {
    return this.#remote.id
  }

  /** The Sessions to keep in step, most wanted first; said again as they change. */
  scope(scope: SyncScope): void {
    this.#scope = scope
    this.look()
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
    } catch (error) {
      this.#log("warn", "uploads couldn't read the store", { remote: this.#remote.id, error: error instanceof Error ? error.message : String(error) })
      return
    }
    this.#pump()
    if (!this.#reconciling && (this.#reconciledAt === 0 || this.#now() - this.#reconciledAt >= RECONCILE_MS)) this.#reconciling = this.#reconcile().finally(() => (this.#reconciling = undefined))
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
    for (const session of this.#scope.sessions) {
      // What's believed, read a session at a time between other work: read for every session at once it held the
      // daemon's loop 1.4 to 2.2 s every half hour on a Mac with 2.4 million units held, past what the host waits for it.
      if (performance.now() - since >= RECONCILE_SLICE_MS) {
        await new Promise<void>((resolve) => setImmediate(resolve))
        since = performance.now()
      }
      if (this.#stopped) return
      const key = keyOf(session)
      const thought = this.#store.remoteVersionCount(this.#remote.id, session.harness, session.nativeId)
      const holds = listed.get(key) ?? 0
      if (this.#stopped || thought === 0 || holds >= thought || this.#flights.has(key) || (this.#landed.get(key) ?? 0) > asked) continue
      try {
        const holdings: RecordHoldings = {}
        for (let after = ""; ;) {
          const page = await this.#remote.holdings(session.harness, session.nativeId, after)
          Object.assign(holdings, page.holdings)
          if (page.next === null) break
          after = page.next
        }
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

  /** Whether the store holds the session at all (captured, or for originals taken by the backfill). */
  held(harness: string, nativeId: string): boolean {
    return this.#heads?.has(keyOf({ harness, nativeId })) ?? false
  }

  /** Whether the account holds the session as the store does, through its last capture. */
  inCloud(harness: string, nativeId: string): boolean {
    const key = keyOf({ harness, nativeId })
    return (this.#heads?.has(key) ?? false) && !this.#behind(key)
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
    const inScope = new Set(this.#scope.sessions.map(keyOf))
    let retrying = 0
    for (const [key, failure] of this.#failures) {
      if (!inScope.has(key) || !this.#behind(key)) continue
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
    return status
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

  /** Starts the most wanted pushes due, within the flights: a Session at work has a flight of its own. */
  #pump(): void {
    if (this.#stopped || !this.#heads || this.#budget?.shedding) return
    const now = this.#now()
    let nextRetry = Number.POSITIVE_INFINITY
    for (const session of this.#scope.sessions) {
      if (this.#flights.size >= FLIGHTS) break
      const key = keyOf(session)
      if (this.#flights.has(key) || !this.#behind(key)) continue
      const retry = this.#retries.get(key)
      if (retry?.conflictAt !== undefined) continue
      if (retry && retry.after > now) {
        nextRetry = Math.min(nextRetry, retry.after)
        continue
      }
      const catchingUp = [...this.#flights.values()].some((flight) => !flight.busy)
      if (!session.busy && (this.#scope.paused || catchingUp)) continue
      this.#start(session, key)
    }
    if (this.#wake) clearTimeout(this.#wake)
    this.#wake = undefined
    if (Number.isFinite(nextRetry)) {
      this.#wake = setTimeout(() => this.#pump(), Math.max(0, nextRetry - now))
      this.#wake.unref?.()
    }
  }

  #start(session: Wanted, key: string): void {
    // The capture this push is sure to carry whole: whatever lands while it runs is behind it, and goes next.
    const head = this.#heads?.get(key) ?? 0
    const done = namedWork(this.#work, `push ${session.harness} ${session.nativeId.slice(0, 8)}`, () => this.#push(session, key, head)).finally(() => {
      this.#landed.set(key, ++this.#landings)
      this.#flights.delete(key)
      this.#pump()
    })
    this.#flights.set(key, { busy: session.busy, done })
  }

  async #push(session: Wanted, key: string, head: number): Promise<void> {
    const started = this.#now()
    try {
      const report = await (session.busy ? this.#urgent : this.#paced).push(session.harness, session.nativeId)
      if (this.#stopped) return
      const at = this.#now()
      await this.#store.notePushed(this.#remote.id, session.harness, session.nativeId, head, at)
      this.#pushed?.set(key, { capture: Math.max(head, this.#pushed.get(key)?.capture ?? 0), at })
      const streak = this.#retries.get(key)
      this.#retries.delete(key)
      this.#failures.delete(key)
      this.#heard(true)
      if (streak) this.#log("info", "pushed after failing", { remote: this.#remote.id, harness: session.harness, nativeId: session.nativeId, failures: streak.failures, failingMs: at - streak.since })
      if (report.versions || report.chunks) {
        this.#pushes += 1
        this.#bytes += report.bytes
        if (report.ms >= 1_000) this.#log("info", "pushed slowly", { remote: this.#remote.id, harness: session.harness, nativeId: session.nativeId, tier: session.tier, versions: report.versions, bytes: report.bytes, ms: Math.round(report.ms), calls: describeSync(report) })
      }
    } catch (error) {
      if (this.#stopped) return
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
    // A Thread counts in the tier of its first Session in the scope's order: the order puts a Thread's Sessions together.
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

function failureOf(error: Error, session: Wanted, at: number): SyncFailure {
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
export function pacedRemote(remote: RecordRemote, bytesPerSecond: number, now: () => number = Date.now): RecordRemote {
  let freeAt = 0
  const pace = async (chunks: readonly PackedChunk[]) => {
    const bytes = chunks.reduce((total, chunk) => total + CHUNK_HEADER_BYTES + chunk.body.length, 0)
    const start = Math.max(now(), freeAt)
    freeAt = start + (bytes / bytesPerSecond) * 1_000
    const wait = start - now()
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
  }
  return {
    id: remote.id,
    missing: (hashes, trace) => remote.missing(hashes, trace),
    putChunks: async (pack, trace) => {
      await pace(pack)
      return remote.putChunks(pack, trace)
    },
    readChunks: (hashes, trace) => remote.readChunks(hashes, trace),
    push: (bundle, trace) => remote.push(bundle, trace),
    pushWith: async (bundle, chunks, trace) => {
      await pace(chunks)
      return remote.pushWith(bundle, chunks, trace)
    },
    holdings: (harness, nativeId, after, trace) => remote.holdings(harness, nativeId, after, trace),
    pull: (harness, nativeId, after, trace) => remote.pull(harness, nativeId, after, trace),
    head: (harness, nativeId, trace) => remote.head?.(harness, nativeId, trace) ?? Promise.resolve(undefined),
    sessions: () => remote.sessions(),
  }
}
