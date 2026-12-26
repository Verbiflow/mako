import type { Json } from "@mako/protocol"
import { writtenMaskVersion, type WrittenMask } from "../base/written-mask.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { COPY_PAGE, copySnapshot, copyThreadPage, type CopyCapture, type CopyConversation, type CopySource } from "../contracts/copy-history.js"
import { peerReadRefusal, type PeerRefusal, RuntimeDisconnectedError } from "../contracts/host-connection.js"
import { HISTORY_READ_EXPIRED } from "../contracts/history-pages.js"
import { HISTORY_VIEW_EXPIRED, isHistoryExpired, olderLiveVersion, LiveHistoryChunkSchema, type LiveHistoryChunk, type LiveHistoryRead } from "../contracts/live-history.js"
import { maskReadingEntries, peerPage, peerSnapshot, type Earlier, type PeerLocation, type PeerPage, type PeerSnapshot, type PeerReadingKey, type PeerReadingRow, type PeerView } from "./peer-reading-page.js"
import { foregroundRead, PageAttempt, ReadingDiagnostics, type Retirement, type Turn, type TurnDecision } from "./peer-reading-diagnostics.js"
import { SYNC_WINDOW_MS } from "./sync-window.js"
import { PeerReadingStore, copyListed, holdRefusal, SqliteCode, StoreRefusal, readingId, readingRevision, sameBoundary, type SavedPrefix } from "./peer-reading-store.js"

export type { PeerLocation, PeerReadingKey, PeerReadingRow } from "./peer-reading-page.js"

export interface PeerCapture extends CopyCapture {
  journal: { epoch: string | null; revision: number }
}

// The owner includes the last millisecond of the week (syncTier).
function expiresAt(activity: number): number {
  return activity + SYNC_WINDOW_MS + 1
}

// The owner certifies a passive head only on a direct read. A listed Thread
// needs a display revision, which an older owner omits. A same-device Fin is
// read by its own conversation too, but its listing never carries a display
// revision. Its own head still has to be newer within the same epoch, and a
// nested Fin goes through its parent, which the owner can't certify.
function certifiable(row: PeerReadingRow): boolean {
  return !row.finPath && !row.rosterOnly && (!!row.parent || row.displayRevision !== undefined)
}

// A repair of this desktop's listing counts as a change for what is read now, as the owner's own revision does.
function sameRevision(left: PeerReadingRow, right: PeerReadingRow): boolean {
  return left.revision === right.revision && left.repair === right.repair
}

// These exceptions last only as long as the owner index reports them. Neither moves the disk clock.
function due(row: PeerReadingRow): number {
  return row.busy || row.rosterOnly ? Infinity : expiresAt(row.activity)
}

const ROWS = 8192
const REFRESH_MS = 10_000
/**
 * A Session at work changes its head with each update, and each read of it again parsed and stored a page of 130–200 KB:
 * on one desktop, 943 pages and 151 MB in half an hour, its heap swinging 530 to 1,271 MB. Its head goes again a minute
 * after the last while it works, and within `REFRESH_MS` once its turn ends, so the copy is whole when it's quiet.
 */
const BUSY_REFRESH_MS = 60_000

const PAGE_INTERVAL = 250
const ROTATION = 32
// A fresh view after expiry gets up to one second of service at the
// existing page and byte rates. It does not own the rest of the download.
const RENEWAL_PAGES = 4
// One unit is a sixth of a page. Busy heads earn a third of a page,
// overdue ones a sixth, and other work earns a whole page.
const SHARE = 6
const BYTES_PER_SECOND = 512 * 1024

interface Stamp { epoch?: string; revision: number; read?: number }

interface Observation {
  observation: PageAttempt
  snapshot: PeerSnapshot
  read?: number
}

export interface PeerReadingOptions {
  folder: string
  enrollment?(): string | undefined
  /** Only a passive live-read on the named personal device. Never route through a window or wake a machine. */
  read(key: PeerReadingKey, input: LiveHistoryRead, signal: AbortSignal, correlationId?: string): Promise<LiveHistoryChunk | Json | undefined>
  /** Consult the current account, trust, opt-outs, placement and (for Fins) parent proof on every read. */
  authorized(key: PeerReadingKey): boolean
  /**
   * Whether an owner's refusal of `key` is kept: as `authorized`, and also where that's held back only for a while (the
   * desktop's listing being repaired), since a refusal only hides what it names. `authorized` unless given.
   */
  refusable?(key: PeerReadingKey): boolean
  accessChanged?(key: PeerReadingKey, refusal: PeerRefusal | null): void
  /** Only a complete, current owner answer can replace the index's same-device Fin routes. */
  roster?(key: PeerReadingKey, locations: readonly PeerLocation[], stamp: Stamp): void
  /** How long a busy Session's next head waits after its last: `BUSY_REFRESH_MS` unless given. */
  busyRefreshMs?: number
}

type PrefixProof = NonNullable<LiveHistoryChunk["prefix"]> & { displaced?: number; resident?: LiveHistoryChunk["resident"] }

interface Job {
  id: string
  row: PeerReadingRow
  running?: AbortController
  trace?: string
  attempts?: number
  active?: PageAttempt
  headQueued?: number
  olderQueued?: number
  headsAtQueue?: number
  readyAtQueue?: number
  opened?: boolean
  headRead?: number
  pendingHeads?: number
  since: number
  started?: number
  missedTurn?: number
  interruptedHeads?: number
  earlier?: { input: Earlier; stamp: string; turn: number; renewalMs?: number; epoch?: string; finishing?: boolean }
  failed?: "read" | "expiredEarlier"
  recheck?: boolean
  // Reopen once. Only extending the exact same stored span earns another
  // recovery. A replacement head cannot keep restarting the same work.
  reopened?: { stamp: string } | "spent"
  prefix?: SavedPrefix & { epoch: string; token: string; mask: WrittenMask; enrollment: string }
  latest?: Stamp
  rosterRevision?: string
  // The owner view the saved head came from, while the disk still holds that head.
  // Memory only: after a restart the first head is read in full.
  view?: PeerView & { stamp: string }
}

/**
 * The owner index feeds deltas. Only a change of scope retires existing pages synchronously.
 * A reader can open yesterday's pages while the owner's newest revision is still on the wire.
 */
export class PeerReadingWindow {
  readonly #options: PeerReadingOptions
  readonly #store: PeerReadingStore
  #viewerMask: WrittenMask | undefined = "unmasked"
  #projection = ""
  readonly diagnostics = new ReadingDiagnostics(now => {
    let oldestHeadMs = 0, oldestEarlierMs = 0
    for (const job of this.#heads) oldestHeadMs = Math.max(oldestHeadMs, now - (job.headQueued ?? now))
    for (const queue of [this.#older, this.#missed, this.#resuming])
      for (const job of queue) oldestEarlierMs = Math.max(oldestEarlierMs, now - (job.olderQueued ?? now))
    return { oldestHeadMs, oldestEarlierMs, pendingHeads: this.#heads.size,
      pendingEarlier: this.#older.size + this.#missed.size + this.#resuming.size,
      pendingRenewed: this.#resuming.size, waitingDisk: this.#disk.reduce((total, group) => total + group.waiting.size, 0) }
  })
  readonly #jobs = new Map<string, Job>()
  // The owner cursor alone grants nothing. Keep it off every queue until a fresh
  // roster restores the same idle Fin. A restart always reacquires the newest page.
  readonly #suspended = new Map<string, {
    device: string; revision: string; earlier?: Job["earlier"]; reopened?: Job["reopened"]; headQueued?: number
  }>()
  #heads = new Set<Job>()
  #arrival = new Set<Job>()
  #rankArrival = false
  #rankHeads = false
  #older = new Set<Job>()
  // Each refresh can replace its cursor before it reaches the front. Give a
  // missed turn another chance, alternating with ordinary backfill under load.
  #missed = new Set<Job>()
  // A verified active cursor stays in normal rotation too. Only jumping
  // the queue incurs debt. Never bank credit while the lane is unused.
  readonly #opportunity = new Set<Job>()
  #debt = 0
  #rankMissed = false
  #preferOrdinary = false
  #renewed = 0
  // Pruning can make disk space available without a listing event. Remember
  // only which jobs were blocked, never an owner cursor to send later.
  readonly #disk = [false, true].map(earlier => ({ earlier, waiting: new Map<Job, number>(), freedThrough: 0 }))
  #turn = 0
  #rankOlder = false
  // A renewed cursor cannot survive another lap of the same backlog. Rotate renewed
  // copies together on older turns, still under the page, byte and per-copy limits.
  #resuming = new Set<Job>()
  readonly #foreground = new Map<Job, Observation>()
  readonly #held = new Set<string>()
  readonly #working = new Set<string>()
  readonly #activity = new Map<string, number>()
  readonly #paused = new Set<string>()
  /** How many times the account said each device linked again (`linked`), so a read knows if it did while it was out. */
  readonly #linked = new Map<string, number>()
  readonly #busy = new Set<string>()
  #account?: string
  #closed = false
  #issued = 0
  #next = 0
  #bytesAt = 0
  #headsRead = 0
  #headStarts = 0
  #expiry = Infinity
  #prune = Infinity
  #blocked = 0
  #resume = 0
  #timer?: ReturnType<typeof setTimeout>
  #due = Infinity

  /**
   * A store that can't open (the first open after an upgrade needs to write it) leaves the window closed from the
   * start, reading nothing this launch, rather than failing: the desktop's own membership and grant stay with it. A
   * refusal kept beside it that it can't record yet doesn't keep it closed: that copy alone is never read.
   */
  constructor(options: PeerReadingOptions) {
    this.#options = options
    try { this.#store = new PeerReadingStore(options.folder) }
    catch (error) {
      const parsed = StoreRefusal.safeParse(error)
      if (!parsed.success) throw error
      const failure = parsed.data
      const log = failure.outcome === "held" ? hostLog : hostWarn
      // Never log a database error that might include conversation text.
      log("peer-reading", `Could not open the local reading cache: its store is ${failure.why}.`, {
        correlationId: null, op: "peer-reading", stage: "open", outcome: failure.outcome, code: failure.code, why: failure.why,
      })
      this.#store = new PeerReadingStore()
      this.close()
    }
  }

  /** Undefined means confirmed sign-out. A network outage never changes the account. */
  account(account: string | undefined): void {
    if (this.#closed || (account && account === this.#account)) return
    this.#clear()
    this.#stored("account", () => this.#store.account(account), undefined)
    if (this.#closed) return
    this.#account = account
    this.#prune = 0
    this.#schedule()
  }

  /** Only after a complete, authoritative restore. A partial listing must never imply withdrawal. */
  retain(keys: Iterable<PeerReadingKey>, suspended: Iterable<PeerReadingKey> = []): void {
    const account = this.#account
    if (this.#closed || !account) return
    const missing = new Map(this.#jobs)
    function* retained() {
      for (const key of keys) {
        if (key.account !== account) continue
        const id = readingId(key)
        missing.delete(id)
        yield id
      }
      // Keep only the disk hashes. An uncertain membership cannot preserve a job or a reader.
      for (const key of suspended) if (key.account === account) yield readingId(key)
    }
    this.#stored("retain", () => this.#store.retain(retained()), undefined)
    if (this.#closed) return
    this.#suspended.clear()
    for (const job of missing.values()) this.#forget(job, "removed")
    this.#prune = 0
    this.#schedule()
  }

  update(row: PeerReadingRow): void {
    if (this.#closed || !this.#account || row.account !== this.#account || !Number.isSafeInteger(row.activity)) return
    const id = readingId(row)
    const now = Date.now()
    const existing = this.#jobs.get(id)
    const live = existing?.row.live
    if (live && row.live && olderLiveVersion(row.live, live)) return
    if (due(row) <= now && !this.#held.has(id)) {
      if (existing) this.#forget(existing, "aged")
      this.#prune = 0
      if (this.#activity.size < ROWS) this.#activity.set(id, row.activity)
      return this.#schedule()
    }
    if (!existing && this.#jobs.size >= ROWS) return this.diagnostics.count("dropped")
    const changedScope = existing && existing.row.rosterOnly !== row.rosterOnly
    if (existing && !changedScope && existing.row.busy === row.busy && existing.row.online === row.online &&
        existing.row.activity === row.activity && readingRevision(existing.row) === readingRevision(row)) return
    // An old reader or a delayed foreground answer must not cross a change of scope.
    if (changedScope) {
      this.#forget(existing, "scope")
      this.#stored("retire", () => this.#store.retire(id), undefined)
      if (this.#closed) return
      this.#prune = 0
    }
    const job: Job = existing && !changedScope ? existing :
      { id, row, since: this.#issued, latest: existing?.latest, started: existing?.started, recheck: row.branch }
    if (row.busy && !row.rosterOnly) this.#working.add(id)
    else if (this.#working.delete(id)) this.#prune = 0
    if ((!existing || existing.row.activity !== row.activity) && this.#activity.size < ROWS) {
      this.#activity.set(id, row.activity)
      if (row.rosterOnly) this.#prune = 0
    }
    this.#expiry = Math.min(this.#expiry, due(row))
    // One queued or running page can still extend its own immutable view during
    // the head cooldown. Only a dispatched frame can outlast a progress report.
    const streaming = row.online && row.live && (!live || live.epoch === row.live.epoch) &&
      sameRevision(job.row, row) && job.row.activity === row.activity && job.row.busy === row.busy
    if (!streaming || job.earlier && job.earlier.epoch !== row.live?.epoch) {
      if (job.earlier && this.#canFinish(job, row)) job.earlier.finishing = true
      else {
        this.#abort(job, row.online ? "refresh" : "offline")
        this.#dequeueOlder(job, row.online ? "lostListing" : undefined)
      }
    }
    job.reopened = undefined
    job.pendingHeads = undefined
    // The first stream frame can arrive after several passive pages. Keep
    // their proof for the next owner check only within the same epoch. It
    // outlasts a turn that ends and a listing that moved without new text:
    // the owner decides on the next head whether it still holds.
    const epochChanged = live ? live.epoch !== row.live?.epoch : row.live && row.live.epoch !== job.prefix?.epoch
    if (!row.online || row.conversation !== job.row.conversation || epochChanged || !certifiable(row) ||
        !sameRevision(job.row, row) && row.displayRevision !== undefined &&
        row.displayRevision < (job.row.displayRevision ?? Infinity)) job.prefix = undefined
    const previous = job.row
    job.row = row
    this.#jobs.set(id, job)
    this.#dropObserved(job)
    const paused = this.#suspended.get(id)
    this.#suspended.delete(id)
    if (row.online && paused && row.proof && !row.branch && !row.busy && paused.revision === readingRevision(row)) {
      if (paused.earlier) {
        job.earlier = paused.earlier
        job.reopened = paused.reopened
        this.#rankOlder = true
        this.#queueOlder(job)
      } else {
        this.#queueHead(job)
        job.headQueued = paused.headQueued
        this.#rankArrival = true
        this.diagnostics.count("restoredWait")
      }
    } else if (row.online) this.#queueHead(job, previous)
    else this.#dequeueHead(job)
    this.#schedule()
  }

  // A single listing may catch up to progress the owner has already
  // confirmed. Never start a new read on that evidence or extend a Fin.
  #canFinish(job: Job, next: PeerReadingRow): boolean {
    const { row, active, earlier, latest, prefix } = job
    if (active?.page !== "earlier" || active.stage !== "dispatched" || !earlier?.epoch || earlier.finishing ||
        !row.busy || !next.busy || !next.online || row.conversation !== next.conversation ||
        row.parent || next.parent || row.finPath || next.finPath ||
        row.displayRevision === undefined || next.displayRevision === undefined || next.displayRevision <= row.displayRevision) return false
    const watched = row.live?.epoch === earlier.epoch && next.live?.epoch === earlier.epoch &&
      next.displayRevision === row.live.revision && next.displayRevision === next.live.revision
    // Without a stream, the direct passive head itself must have proved
    // this exact revision, epoch and saved cursor before the report arrived.
    const captured = !row.live && !next.live && latest?.epoch === earlier.epoch && latest.revision === next.displayRevision &&
      prefix?.stamp === earlier.stamp && prefix.token === earlier.input.token &&
      prefix.enrollment === this.#options.enrollment?.() && prefix.mask === writtenMaskVersion()
    return (watched || captured) && this.#allowed(job) && this.#options.authorized(next)
  }

  /** Reserve before starting a newest-page request. Arrival order cannot prove a roster is newer. */
  beginRead(): number {
    return ++this.#issued
  }

  /** Yield the copy's pending turn to a real foreground read, including one arriving between pages. */
  deferHead(key: PeerReadingKey): (() => void) | undefined {
    const job = this.#jobs.get(readingId(key))
    if (!job || !this.#heads.has(job) && !job.running && !job.earlier) return
    const { row } = job
    this.diagnostics.count("deferred")
    job.pendingHeads = (job.pendingHeads ?? 0) + 1
    return () => {
      if (job.row !== row || !job.pendingHeads) return
      job.pendingHeads--
      if (!job.pendingHeads && (this.#heads.has(job) || job.earlier)) this.#schedule()
    }
  }

  /** A decoded newest page already obtained by a foreground read. Keep at most two pending references. */
  observe(row: PeerReadingRow, snapshot: PeerSnapshot, read?: number, foreground = foregroundRead(undefined, false)): void {
    const id = readingId(row)
    const job = this.#jobs.get(id)
    if (!job) {
      // An expired or over-budget Session can still be read live. A new foreground head
      // proves access independently of whether we can keep the body.
      if (read && row.online && !this.#closed && this.#account === row.account && this.#options.authorized(row) &&
          this.#store.refusal(row) && peerSnapshot(row, snapshot)?.identity) this.confirmAccess(row)
      return
    }
    this.diagnostics.count("observed")
    const observation = new PageAttempt(job, "foreground", 0, foreground)
    observation.stage = "received"
    const pending = this.#foreground.get(job)
    if (!job.row.online || job.row.rosterOnly !== row.rosterOnly || job.row.busy !== row.busy || readingRevision(row) !== readingRevision(job.row) ||
        read !== undefined && (!Number.isSafeInteger(read) || read <= job.since || read > this.#issued) ||
        read !== undefined && job.latest?.read !== undefined && read <= job.latest.read ||
        pending && (read === undefined || pending.read === undefined || read <= pending.read) ||
        job.headRead !== undefined && (read === undefined || read <= job.headRead)) {
      observation.result("superseded", "order")
      return this.diagnostics.finish(job, observation)
    }
    if (pending) {
      pending.observation.result("superseded", "order")
      this.diagnostics.finish(job, pending.observation)
    }
    this.#foreground.set(job, { snapshot, read, observation })
    if (this.#foreground.size > 2) {
      const dropped = this.#foreground.keys().next().value!
      this.#dropObserved(dropped, "capacity")
      // Keep existing work. Only an idle copy needs a replacement for the missed observation.
      if (!dropped.running && !this.#older.has(dropped) && !this.#missed.has(dropped) && !this.#resuming.has(dropped) && !this.#heads.has(dropped)) {
        dropped.recheck = true
        this.#queueHead(dropped)
      }
    }
    this.#schedule()
  }

  /** Whether reads from `device` wait for a sign it's back, the last one having failed as its link dropped. */
  paused(device: string): boolean {
    return this.#paused.has(device)
  }

  /**
   * The account said `device` linked again. A read out to it as it did is left to finish, but one that then fails as its
   * link dropped lost the link before, so it's read again at once rather than paused for a word that came already.
   */
  linked(device: string): void {
    this.#linked.set(device, (this.#linked.get(device) ?? 0) + 1)
  }

  /** A new link or a repaired gap retries interrupted work, without rereading every completed Session. */
  reconnect(device?: string): void {
    this.diagnostics.transition("reconnect")
    if (device) this.#paused.delete(device)
    else this.#paused.clear()
    for (const job of this.#jobs.values()) {
      if (!job.row.online || (device && job.row.device !== device)) continue
      job.prefix = undefined
      if (job.failed || job.running || job.earlier) {
        job.reopened = undefined
        this.#abort(job, "gap")
        this.#dequeueOlder(job)
        this.#queueHead(job)
      }
    }
    this.#schedule()
  }

  /** An authorized head can restore access even when the quiet listing pauses cache work. */
  confirmAccess(row: PeerReadingRow): void {
    if (!this.#closed && this.#stored("confirm", () => this.#store.confirmed(readingId(row)), false)) {
      this.diagnostics.transition("restored", this.#jobs.get(readingId(row)))
      this.#options.accessChanged?.(row, null)
    }
  }

  /** Only the listing's marks read these: a file another connection holds a moment leaves them off until the next. */
  refusals(ids: readonly string[]): Map<string, PeerRefusal> {
    return this.#closed ? new Map() : this.#stored("refusals", () => this.#store.refusals(ids), new Map(), true)
  }

  refusal(key: PeerReadingKey) {
    return this.#closed ? undefined : this.#stored("refusal", () => this.#store.refusal(key), undefined)
  }

  /** The owner refused this identity. Retire its bytes and pre-refusal reads, but let a new
   * grant for the same listing repopulate it on a later read or reconnect. */
  refused(key: PeerReadingKey, reason: PeerRefusal): void {
    if (!(this.#options.refusable?.(key) ?? this.#options.authorized(key)) || (!this.#closed && key.account !== this.#account)) return
    let refused = false
    if (!this.#closed) {
      try { refused = this.#stored("refuse", () => this.#store.refuse(key, reason), false) }
      catch (error) {
        // A fault in the withdrawal fails closed too: the copy must not open again, so the cache closes, the refusal is
        // kept beside it, and the fault is logged here rather than thrown into whichever read the owner refused.
        hostWarn("peer-reading", "Disabled the local reading cache: a refusal's withdrawal failed.", {
          correlationId: null, op: "peer-reading", stage: "refuse", outcome: "failed", why: "fault", code: SqliteCode.safeParse(error).data ?? null,
        })
        this.close()
      }
    }
    // Neither file took it, or the cache is closed: it's kept beside them, so no later launch reads the copy, and the
    // views are told now.
    if (this.#closed) {
      if (this.#hold(key, reason)) this.#options.accessChanged?.(key, reason)
      return
    }
    if (refused) this.#options.accessChanged?.(key, reason)
    const job = this.#jobs.get(readingId(key))
    this.diagnostics.transition("refusal", job)
    if (!job) return
    job.prefix = undefined
    this.#abort(job, "refusal")
    job.since = this.#issued
    job.failed = "read"
    this.#dropObserved(job, "refusal")
    this.#dequeueOlder(job)
    this.#dequeueHead(job)
    this.#held.delete(job.id)
    this.#prune = 0
    this.#schedule()
  }

  suspend(key: PeerReadingKey): void {
    if (this.#closed || key.account !== this.#account) return
    const id = readingId(key)
    const job = this.#jobs.get(id)
    // A cursor overtaken by live progress belongs to the old revision.
    if (job && !job.failed && !job.row.branch && !job.row.busy && job.row.proof && this.#suspended.size < ROWS) {
      const device = key.device
      const revision = readingRevision(job.row)
      if (this.#heads.has(job)) {
        // The complete roster may take many turns to return. Keep only
        // the original wait time. Rejoining still requires fresh authority.
        this.#suspended.set(id, { device, revision, headQueued: job.headQueued })
      } else if (job.earlier) {
        this.#suspended.set(id, { device, revision, earlier: job.earlier, reopened: job.reopened })
      }
    }
    this.#withdraw(id, "suspended")
  }

  remove(key: PeerReadingKey): void {
    if (this.#closed || key.account !== this.#account) return
    const id = readingId(key)
    this.#suspended.delete(id)
    this.#withdraw(id, "removed")
    this.#stored("remove", () => this.#store.remove(id), undefined)
  }

  #withdraw(id: string, reason: "removed" | "suspended"): void {
    const job = this.#jobs.get(id)
    if (job) this.#forget(job, reason)
    this.#prune = 0
    this.#schedule()
  }

  revoke(device: string): void {
    if (this.#closed) return
    for (const job of this.#jobs.values()) if (job.row.device === device) this.#forget(job, "revoked")
    this.#paused.delete(device)
    for (const [id, saved] of this.#suspended) if (saved.device === device) this.#suspended.delete(id)
    this.#stored("revoke", () => this.#store.revoke(device), undefined)
    if (this.#closed) return
    this.#prune = 0
    this.#schedule()
  }

  /** A withdrawn producer cannot validate an old reply by rejoining with the same IDs. */
  producer(row: PeerReadingRow, id: string, read?: number) {
    const child = this.#jobs.get(id)
    if (!child || read !== undefined && read <= child.since || !this.#allowed(child) || child.row.rosterOnly ||
        child.row.device !== row.device || child.row.parent?.conversation !== row.conversation ||
        child.row.parent.session !== row.session || child.row.parent.thread !== row.thread) return
    return child.row
  }

  output(row: PeerReadingRow, enrollment: string, path: string, current: (id: string) => PeerReadingRow | undefined, value?: string, preview = false) {
    const job = this.#jobs.get(readingId(row))
    if (!job || job.row.rosterOnly || !this.#allowed(job) || readingRevision(row) !== readingRevision(job.row)) return
    const producer = (id: string) => this.producer(row, id)
    if (value) {
      if (job.running) job.opened = true
      this.#prune = Math.min(this.#prune, expiresAt(Date.now()))
      this.#schedule(this.#prune)
    }
    try { return this.#store.output(row, enrollment, path, { current, producer }, value, preview) }
    catch { /* A missing or full local store must never fail a foreground open. */ }
  }

  /** A newer passive answer can overtake a live one even before its listing arrives. */
  current(row: PeerReadingRow, page: { epoch: string; revision: number }): boolean {
    const job = this.#jobs.get(readingId(row))
    if (!job || !job.row.online || job.recheck || job.failed || due(job.row) <= Date.now() ||
        readingRevision(job.row) !== readingRevision(row)) return false
    return !job.latest || olderLiveVersion(page, job.latest) === false
  }

  /** Only contiguous saved pages are advertised. Never consult a transport, including on a miss. */
  async capture(key: PeerReadingKey, conversation: CopyConversation, preview = false): Promise<PeerCapture | null> {
    const id = readingId(key)
    const job = this.#jobs.get(id)
    if (!job || job.row.rosterOnly || !this.#allowed(job) || conversation.conversationId !== key.conversation || conversation.harness !== key.harness) return null
    const head = this.#store.head(id)
    if (!head) return null
    if (preview && (!job.row.online || !head.epoch || !head.total || due(job.row) <= Date.now() ||
        head.revision !== readingRevision(job.row) || job.failed === "read" || job.recheck ||
        (job.row.displayRevision !== undefined && head.version !== job.row.displayRevision) ||
        (job.latest && (head.epoch !== job.latest.epoch || head.version !== job.latest.revision)))) return null
    // Older pages can predate variables held by this viewer. Mask only
    // the requested entries, including reads from a previously opened view.
    const page = (before: number, limit: number) => {
      const saved = this.#store.page(id, key, head, before, limit,
        copyListed(head, job.row) ? this.#options.enrollment?.() : undefined)
      if (saved) maskReadingEntries(saved.entries)
      return saved
    }
    const first = page(head.total, COPY_PAGE)
    if (!first) return null
    const source: CopySource = {
      page: async (before, limit) => this.#allowed(job) ? page(before ?? head.total, limit) : null,
    }
    const snapshot = copySnapshot(conversation, copyThreadPage(first, `copy:${key.conversation}`))
    // The scheduler can finish at a budget limit while the owner's cursor still points farther back.
    if (head.blocks > 0 || head.base > 0) snapshot.copy = { at: head.at, partial: true }
    // CopyHistory caches the newest page by epoch even on an offline refresh.
    const mask = writtenMaskVersion()
    if (!mask || mask !== this.#viewerMask) {
      this.#viewerMask = mask
      this.#projection = mask === "unmasked" ? "" : `-${crypto.randomUUID()}`
    }
    snapshot.epoch = `peer-${head.stamp}-${head.total}${this.#projection}`
    if (!preview && !this.#held.has(id)) {
      this.#held.add(id)
      if (this.#heads.has(job)) this.#rankHeads = true
    }
    return { source, snapshot, journal: { epoch: head.epoch, revision: head.version } }
  }

  release(key: PeerReadingKey): void {
    if (!this.#held.delete(readingId(key))) return
    this.#rankHeads = true
    this.#expiry = this.#prune = 0
    this.#schedule()
  }

  /**
   * Runs `use` on the store, or answers `fallback` if it couldn't. A store that refuses even the withdrawals kept beside it (a damaged
   * page, or neither file writable) closes the cache, as a maintenance failure does: what asked (the account's listing,
   * a refusal) goes on as if there were none, and nothing is read from it again this launch. Anything but the store's
   * refusal is a fault here and thrown.
   */
  #stored<Result>(stage: string, use: () => Result, fallback: Result, whileHeld = false): Result {
    try { return use() }
    catch (error) {
      const parsed = StoreRefusal.safeParse(error)
      if (!parsed.success) throw error
      const failure = parsed.data
      if (whileHeld && failure.outcome === "held") return fallback
      // Never log a database error that might include conversation text.
      hostWarn("peer-reading", `Disabled the local reading cache: its store is ${failure.why}.`, {
        correlationId: null, op: "peer-reading", stage, outcome: "failed", code: failure.code, why: failure.why,
      })
      this.close()
      return fallback
    }
  }

  /** Keeps an owner's refusal for the next open (`holdRefusal`), saying whether it's new. */
  #hold(key: PeerReadingKey, reason: PeerRefusal): boolean {
    try { return holdRefusal(this.#options.folder, key, reason) }
    catch {
      hostWarn("peer-reading", "Could not keep an owner's refusal for the next launch.", {
        correlationId: null, op: "peer-reading", stage: "refuse", outcome: "failed",
      })
      return true
    }
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    clearTimeout(this.#timer)
    this.#clear()
    this.diagnostics.flush()
    this.#store.close()
  }

  #clear(): void {
    for (const job of this.#jobs.values()) this.#forget(job, this.#closed ? "close" : "account")
    this.#paused.clear()
    this.#debt = this.#renewed = 0
    for (const group of this.#disk) group.freedThrough = 0
    this.#suspended.clear()
    this.#activity.clear()
    this.#expiry = Infinity
  }

  #forget(job: Job, reason: Retirement): void {
    this.#jobs.delete(job.id)
    this.#dequeueHead(job)
    this.#dequeueOlder(job)
    this.#held.delete(job.id)
    this.#working.delete(job.id)
    this.#dropObserved(job, "retired")
    this.#activity.delete(job.id)
    this.#abort(job, "retired")
    this.diagnostics.transition("retired", job, reason)
  }

  #abort(job: Job, reason: "refresh" | "offline" | "gap" | "retired" | "refusal" | "foreground"): void {
    if (job.running && !job.running.signal.aborted) {
      this.diagnostics.count("cancelled")
      job.active?.result(reason === "refusal" ? "refused" : "superseded", reason)
      job.running.abort()
    }
  }

  #dropObserved(job: Job, reason: "refresh" | "capacity" | "retired" | "refusal" = "refresh"): void {
    const pending = this.#foreground.get(job)
    if (!pending) return
    this.#foreground.delete(job)
    pending.observation.result("superseded", reason)
    this.diagnostics.finish(job, pending.observation)
  }

  #allowed(job: Job): boolean {
    return this.#jobs.get(job.id) === job && (due(job.row) > Date.now() || this.#held.has(job.id)) &&
      this.#options.authorized(job.row)
  }

  #schedule(at = 0): void {
    if (this.#closed || this.#due <= at) return
    clearTimeout(this.#timer)
    this.#due = at
    this.#timer = setTimeout(() => {
      this.#due = Infinity
      try { this.#tick() }
      catch (error) {
        // Another connection holding the file, or a file this desktop can't write to: the cache keeps serving what it
        // holds, withdrawals go to the file beside it, and maintenance waits for the file.
        if (StoreRefusal.safeParse(error).data?.outcome === "held") {
          this.diagnostics.transition("busy")
          // Only retry local maintenance. After a sustained lock, wait for new cache work.
          if (this.#blocked < 5) {
            this.#resume = Date.now() + PAGE_INTERVAL * 2 ** this.#blocked++
            this.#schedule(this.#resume)
          }
          return
        }
        // Never log a database error that might include conversation text.
        hostWarn("peer-reading", "Disabled the local reading cache after a maintenance failure.", {
          correlationId: null, op: "peer-reading", stage: "maintenance", outcome: "failed",
        })
        this.close()
      }
    }, Math.max(0, Math.min(SYNC_WINDOW_MS + 1, at - Date.now())))
    this.#timer.unref()
  }

  #queueOlder(job: Job): void {
    job.olderQueued = Date.now()
    job.headsAtQueue = this.#headStarts
    job.readyAtQueue = this.#next
    this.diagnostics.queuedEarlier(job)
    if (job.earlier?.renewalMs) this.#resuming.add(job)
    else if (job.missedTurn !== undefined) {
      if (this.#missed.size) this.#rankMissed = true
      this.#missed.add(job)
    } else this.#older.add(job)
  }

  // Only a waiting turn can follow a refresh. Discard its token and stamp.
  #dequeueOlder(job: Job, reason?: "lostListing" | "lostHead" | "lostForeground"): void {
    for (const group of this.#disk) group.waiting.delete(job)
    if (this.#opportunity.delete(job)) this.diagnostics.turn(job, "selectionLost")
    if (!reason) {
      job.missedTurn = undefined
      job.interruptedHeads = undefined
    } else if (job.earlier && (this.#older.has(job) || this.#missed.has(job))) {
      job.missedTurn = job.earlier.turn
      const now = Date.now()
      this.diagnostics.transition("missed", job, "refresh", job.olderQueued === undefined ? undefined : Math.max(0, now - job.olderQueued))
      this.diagnostics.turn(job, reason)
      if (job.readyAtQueue && now < job.readyAtQueue) this.diagnostics.turn(job, "beforeBudget")
      if (job.pendingHeads) this.diagnostics.turn(job, "pendingForeground")
      if (job.headsAtQueue !== this.#headStarts) this.diagnostics.turn(job, "afterOtherHead")
    }
    job.earlier = undefined
    this.#missed.delete(job)
    this.#resuming.delete(job)
    this.#older.delete(job)
  }

  #park(job: Job, earlier: boolean): void {
    if (this.#heads.has(job)) return
    this.#dequeueOlder(job)
    for (const group of this.#disk) if (group.earlier === earlier) group.waiting.set(job, ++this.#turn)
    this.diagnostics.count("diskBlocked")
  }

  #resumeDisk(): void {
    for (const group of this.#disk) {
      if (!group.freedThrough) continue
      // A full file blocks the whole class. Otherwise check each copy's
      // current reserve. A large copy must not strand smaller ones behind it.
      if (group.earlier && group.waiting.size > 1 && !this.#store.room(true)) {
        group.freedThrough = 0
        continue
      }
      let examined = 0
      for (const [job, turn] of group.waiting) {
        if (turn > group.freedThrough) break
        if (this.#store.room(group.earlier, this.#store.head(job.id))) {
          this.#queueHead(job)
          this.diagnostics.count("diskResumed")
          this.#schedule()
          return
        }
        if (!group.earlier) break
        // Rotate a blocked copy beyond this prune's watermark. Bound
        // SQLite work per turn even if an entire roster is waiting.
        group.waiting.delete(job)
        group.waiting.set(job, ++this.#turn)
        if (++examined === 8) return this.#schedule()
      }
      group.freedThrough = 0
    }
  }

  #queueHead(job: Job, previous?: PeerReadingRow): void {
    for (const group of this.#disk) group.waiting.delete(job)
    if (!previous || !this.#heads.has(job) || previous.activity !== job.row.activity || previous.busy !== job.row.busy)
      this.#rankHeads = true
    if (!this.#heads.has(job)) {
      if (this.#opportunity.has(job)) this.diagnostics.turn(job, "headBehindSelection")
      job.headQueued = Date.now()
      this.diagnostics.count("queuedHead")
    }
    this.#heads.add(job)
    this.#arrival.add(job)
  }

  #dequeueHead(job: Job): void {
    this.#heads.delete(job)
    this.#arrival.delete(job)
  }

  #tick(): void {
    const now = Date.now()
    if (now < this.#resume) return this.#schedule(this.#resume)
    if (this.#store.recover()) return this.#schedule()
    if (this.#activity.size) {
      const batch = new Map<string, number>()
      for (const [id, activity] of this.#activity) {
        batch.set(id, activity)
        if (batch.size === 64) break
      }
      this.#store.touch(batch)
      for (const id of batch.keys()) this.#activity.delete(id)
      if (this.#activity.size) this.#schedule()
    }
    if (now >= this.#expiry) {
      this.#expiry = Infinity
      for (const job of this.#jobs.values()) {
        const expires = due(job.row)
        if (expires > now) this.#expiry = Math.min(this.#expiry, expires)
        else if (!this.#held.has(job.id)) this.#forget(job, "aged")
        else this.#dequeueHead(job)
      }
      this.#prune = 0
    }
    if (now >= this.#prune && !this.#activity.size) {
      const first = this.#store.prune(now - SYNC_WINDOW_MS, this.#held, this.#working)
      if (first === 0) for (const group of this.#disk) if (group.waiting.size) group.freedThrough = this.#turn
      this.#prune = first === undefined ? Infinity : first === 0 ? 0 : expiresAt(first)
    }
    this.#blocked = 0
    this.#schedule(Math.min(this.#expiry, this.#prune))
    const observed = this.#foreground.keys().next().value
    if (observed) {
      this.#schedule()
      return this.#consume(observed)
    }
    if (this.#busy.size >= 2) return
    if (this.#next > now) return this.#schedule(this.#next)
    this.#resumeDisk()
    // Listing order can reflect an old restore. Rank once per dispatch after a batch of
    // changes, keeping equal priorities in their existing order and older cursors fair.
    if (this.#rankHeads) {
      if (this.#heads.size > 1) this.#heads = new Set([...this.#heads].sort((a, b) =>
        Number(this.#held.has(b.id)) - Number(this.#held.has(a.id)) ||
        Number(!!b.row.busy) - Number(!!a.row.busy) || b.row.activity - a.row.activity))
      this.#rankHeads = false
    }
    // Restoring in roster order would give the first few Fins every turn on frequent relists.
    if (this.#rankOlder || this.#rankMissed) {
      const byTurn = (a: Job, b: Job) => a.earlier!.turn - b.earlier!.turn
      // Streaming refreshes must not sort the entire idle backlog.
      if (this.#rankMissed && this.#missed.size > 1) this.#missed = new Set([...this.#missed].sort(byTurn))
      if (this.#rankOlder && this.#older.size > 1) this.#older = new Set([...this.#older].sort(byTurn))
      if (this.#rankOlder && this.#resuming.size > 1) this.#resuming = new Set([...this.#resuming].sort(byTurn))
      this.#rankMissed = false
      this.#rankOlder = false
    }
    // Each turn examines only a slice of a restored backlog, even when every revision is already on disk.
    let examined = 0
    // Even a constantly changing list eventually lets a pinned older cursor advance.
    const older = this.#preferOrdinary ? [this.#older, this.#missed] : [this.#missed, this.#older]
    // A constant flow of busy heads must not prevent a quieter Fin from
    // getting its first page. Rank the other starts by current activity.
    // Check halfway through a rotation when first pages are already a
    // refresh behind. Rebuild FIFO order only after restoring a waiter.
    const checkAge = (this.#headStarts + 1) % (ROTATION / 2) === 0
    if (checkAge && this.#rankArrival) {
      this.#arrival = new Set([...this.#arrival].sort((a, b) => a.headQueued! - b.headQueued!))
      this.#rankArrival = false
    }
    const overdueHead = checkAge && now - (this.#arrival.values().next().value?.headQueued ?? now) >= REFRESH_MS
    const heads = overdueHead || (this.#headStarts + 1) % ROTATION === 0 ? this.#arrival : this.#heads
    if (this.#renewed >= RENEWAL_PAGES) older.push(this.#resuming)
    else older.unshift(this.#resuming)
    const queues = this.#headsRead >= ROTATION ? [...older, heads] : [heads, ...older]
    if (this.#opportunity.size && !this.#debt && this.#headsRead < ROTATION) queues.unshift(this.#opportunity)
    let deferred: Job | undefined
    for (const queue of queues) {
      for (const job of queue) {
        const { device } = job.row
        if (job.pendingHeads || job.running || this.#busy.has(device) || this.#paused.has(device)) continue
        const head = queue === heads || job === deferred
        // A stream frame can queue a head while the same pinned earlier
        // turn is waiting. The head wins as soon as it can actually run.
        if (this.#heads.has(job)) {
          const ready = (job.started ?? -Infinity) + this.#refreshAfter(job.row)
          if (head && ready > now) {
            this.#schedule(ready)
            continue
          }
          if (!head && ready <= now) continue
        }
        // Repeated listings can interrupt the head at the same point on every
        // pass. Let one other ready page go first, or continue now if none can.
        if (head && !deferred && job.interruptedHeads === 2 && job.row.busy && !job.earlier) {
          job.interruptedHeads = undefined
          this.diagnostics.turn(job, "headYield")
          deferred = job
          queues.push(new Set([job]))
          continue
        }
        if (++examined > 32) return this.#schedule()
        if (head) this.#dequeueHead(job)
        else queue.delete(job)
        const preferred = queue === this.#opportunity
        const selected = preferred || !head && this.#opportunity.delete(job)
        if (preferred) {
          this.#missed.delete(job)
          this.#older.delete(job)
        }
        if (selected && (!job.prefix || job.prefix.mask !== writtenMaskVersion() || job.prefix.enrollment !== this.#options.enrollment?.())) {
          this.diagnostics.turn(job, "selectionBlocked")
          this.#dequeueOlder(job)
          continue
        }
        if (!this.#allowed(job) || due(job.row) <= now) {
          if (selected) this.diagnostics.turn(job, "selectionBlocked")
          this.diagnostics.transition("dropped", job, "scope")
          continue
        }
        if (head && job.earlier) this.#dequeueOlder(job, "lostHead")
        if (job.row.rosterOnly) {
          if (!this.#options.roster || (job.row.parent && !job.row.branch) || job.rosterRevision === readingRevision(job.row)) continue
        } else {
          const held = this.#store.head(job.id)
          if (job.earlier && !sameBoundary(held, job.earlier)) {
            if (selected) this.diagnostics.turn(job, "selectionBlocked")
            this.diagnostics.transition("recheck", job, "stamp")
            job.earlier = undefined
            this.#queueHead(job)
            this.#schedule()
            continue
          }
          if (!job.earlier && !job.recheck && held && (held.complete || held.bounded) && held.revision === readingRevision(job.row)) continue
          if ((job.earlier || !this.#options.roster || job.row.parent) && !this.#store.room(!!job.earlier, held)) {
            if (selected) this.diagnostics.turn(job, "selectionBlocked")
            this.#park(job, !!job.earlier)
            this.diagnostics.transition("dropped", job, "disk")
            continue
          }
        }
        if (head) this.#headStarts++
        if (preferred) this.diagnostics.turn(job, "priorityDispatch")
        else if (selected) this.diagnostics.turn(job, "normalSelection")
        const headsRead = this.#headsRead
        if (queue === this.#older || queue === this.#missed) this.#preferOrdinary = queue === this.#missed
        if (queue === this.#resuming) this.#renewed = Math.min(this.#renewed + 1, RENEWAL_PAGES)
        else if (!head && !preferred) this.#renewed = 0
        const overdue = head && job.row.busy && now - (job.headQueued ?? now) >= REFRESH_MS
        if (overdue) this.diagnostics.count("overdueHeads")
        if (head && heads === this.#arrival) this.diagnostics.count("arrivalHeads")
        const weight = preferred ? SHARE : !head || !job.row.busy ? -SHARE : overdue ? -1 : -2
        this.#charge(weight, PAGE_INTERVAL)
        // Do not spend the regular older turn owed after 32 heads.
        if (!preferred) this.#headsRead = job.earlier ? 0 : this.#headsRead + 1
        this.#busy.add(device)
        this.#next = now + PAGE_INTERVAL
        this.#schedule(this.#next)
        const turn = preferred ? "priority" : queue === this.#resuming ? "renewed" :
          queue === this.#missed ? "missed" : head ? "head" : "ordinary"
        void this.#read(job, turn, headsRead, weight)
        return
      }
    }
  }

  /** How long after its last head a Thread's next one goes out. */
  #refreshAfter(row: PeerReadingRow): number {
    return row.busy && !row.rosterOnly ? this.#options.busyRefreshMs ?? BUSY_REFRESH_MS : REFRESH_MS
  }

  #charge(weight: number, cost: number): void {
    this.#debt = Math.max(0, this.#debt + weight * cost)
  }

  async #read(job: Job, turn: Turn, headsRead: number, weight: number): Promise<void> {
    const { row, earlier } = job
    const queued = earlier ? job.olderQueued : job.headQueued
    const attempt = new PageAttempt(job, earlier ? "earlier" : "head", queued === undefined ? 0 : Math.max(0, Date.now() - queued))
    job.active = attempt
    attempt.renewal = !!job.reopened || turn === "renewed"
    this.diagnostics.dispatch(job, attempt, turn, {
      heads: this.#heads.size, earlier: this.#older.size, missed: this.#missed.size, renewed: this.#resuming.size, headsRead,
    })
    if (job.recheck || job.reopened && !earlier) this.diagnostics.count("recheck")
    const named = earlier || job.recheck ? undefined : this.#unchangedFrom(job)
    const controller = new AbortController()
    job.running = controller
    const linked = this.#linked.get(row.device)
    if (!earlier) {
      job.recheck = false
      job.started = Date.now()
      job.opened = false
      job.headRead = this.beginRead()
    }
    const enrollment = this.#options.enrollment?.()
    const mask = certifiable(row) && enrollment && !job.recheck && job.reopened !== "spent" ? writtenMaskVersion() : undefined
    const prior = job.prefix
    if (prior && (prior.mask !== mask || prior.enrollment !== enrollment)) job.prefix = undefined
    let proof: PrefixProof | undefined
    let shift: LiveHistoryChunk["shift"]
    let resident: LiveHistoryChunk["resident"]
    let multipart = false
    const admitted = () => {
      if (controller.signal.aborted) return false
      if (this.#allowed(job)) return true
      attempt.result("superseded", "scope")
      return false
    }
    try {
      const page = await peerPage(row, earlier?.input, async (input) => {
        if (earlier?.finishing && input.kind === "part") this.#abort(job, "refresh")
        if (!admitted()) throw new Error("Peer no longer available")
        if (input.kind === "part") multipart = true
        if (mask && input.kind === "snapshot") {
          attempt.priorAsked = !!job.prefix
          input = { ...input, prefix: job.prefix?.token ?? true }
        }
        const reply = await this.#options.read(row, input, controller.signal, multipart ? undefined : attempt.correlationId ?? undefined)
        attempt.stage = "received"
        const frame = LiveHistoryChunkSchema.parse(reply)
        if (input.kind === "snapshot" && input.prefix && frame.next === null) {
          attempt.priorReturned = attempt.priorAsked && !!(frame.prefix?.prior || frame.shift || frame.prefix?.token === input.prefix)
          resident = frame.resident
          if (!frame.shift) proof = frame.prefix
          else if (!frame.prefix && frame.shift[0] === input.prefix) shift = frame.shift
        }
        const extra = (frame.outputs ? Buffer.byteLength(JSON.stringify(frame.outputs)) : 0) +
          (proof || shift ? Buffer.byteLength(JSON.stringify(proof ?? shift)) : 0)
        const bytes = Buffer.byteLength(frame.data) + extra + (resident ? Buffer.byteLength(JSON.stringify(resident)) : 0)
        attempt.frames++
        attempt.bytes += bytes
        const charge = Math.ceil(bytes * 1000 / BYTES_PER_SECOND)
        const paid = Math.max(PAGE_INTERVAL, attempt.byteMs)
        attempt.byteMs += charge
        if (attempt.byteMs > paid) this.#charge(weight, attempt.byteMs - paid)
        // The start interval and byte budget run concurrently. Credit at
        // most one start interval of transfer, never accumulated idle time.
        this.#bytesAt = Math.max(this.#bytesAt, attempt.started, Date.now() - PAGE_INTERVAL) + charge
        this.#next = Math.max(this.#next, this.#bytesAt)
        return frame
      }, this.#store.requestOutputs(row, enrollment), mask && row.busy ? undefined : named)
      if (!admitted()) return
      if (shift && page?.identity && page.next && page.next.token !== shift[0])
        proof = { token: page.next.token, prior: shift[0], displaced: shift[1] }
      if (proof?.prior && resident) proof = { ...proof, resident }
      if (!mask || mask !== writtenMaskVersion() || !enrollment || enrollment !== this.#options.enrollment?.()) {
        job.prefix = undefined
        proof = undefined
      }
      if (!earlier && job.row !== row) {
        // A stream faster than the round trip would otherwise prevent every save.
        // Keep only verified display text under the original revision. Never confirm
        // access or publish a roster from an overtaken page.
        attempt.result("superseded", "refresh")
        const live = job.row.live
        if (!row.rosterOnly && live && page?.identity?.epoch === live.epoch &&
            page.identity.revision <= live.revision && (!job.latest || olderLiveVersion(job.latest, page.identity)) &&
            !this.#store.refusal(row)) {
          const held = this.#store.head(job.id)
          if (!held || held.epoch && olderLiveVersion({ epoch: held.epoch, revision: held.version }, page.identity)) {
            attempt.stage = "accepted"
            attempt.result("failed", "write")
            this.#backfill(job, this.#save(job, row, page, attempt, proof), attempt, live.epoch)
            if (job.earlier) this.diagnostics.turn(job, "overtakenHead")
            attempt.stored(true)
          }
        }
        return
      }
      if (this.#foreground.has(job)) {
        this.#consume(job, page)
        if (!admitted()) return
      }
      if (earlier?.finishing && (!this.#options.authorized(row) || this.#store.refusal(row) ||
          !row.live && (!prior || job.prefix !== prior)))
        return attempt.result("superseded", "scope")
      if (page?.unchanged) this.#unchanged(job, page.unchanged, attempt, job.headRead)
      else if (page) this.#accept(job, page, attempt, job.headRead, false, proof)
      else {
        attempt.result("failed", "invalid")
        job.failed = "read"
      }
    } catch (error) {
      if (admitted()) {
        // A stream update can supersede a head, never an explicit withdrawal.
        const refusal = error instanceof Error && peerReadRefusal(error.message)
        if (!refusal && !earlier && job.row !== row) {
          if (attempt.stage !== "accepted") attempt.result("superseded", "refresh")
          return
        }
        job.failed = "read"
        if (refusal) {
          // A newer foreground answer may already be waiting for its scheduler turn.
          // Validate it before accepting a late refusal from this older read.
          if (this.#foreground.has(job)) this.#consume(job)
          if (admitted()) this.refused(job.row, refusal)
        } else if (error instanceof RuntimeDisconnectedError && this.#linked.get(row.device) !== linked) {
          attempt.result("failed", "disconnected")
          this.#queueHead(job)
        } else if (error instanceof RuntimeDisconnectedError) {
          attempt.result("paused", "disconnected")
          this.#paused.add(row.device)
        }
        // A backlog can outlive the owner's view. Reacquire once, without restarting an operation.
        else if ((earlier || multipart) && error instanceof Error && isHistoryExpired(error)) {
          // Losing an older part does not invalidate the saved newest page. It can still
          // preview while the live read confirms it, never answer an unchanged check.
          if (earlier && (error.message === HISTORY_VIEW_EXPIRED || error.message === HISTORY_READ_EXPIRED)) job.failed = "expiredEarlier"
          this.diagnostics.count(error.message === HISTORY_VIEW_EXPIRED ? "expiredView" :
            error.message === HISTORY_READ_EXPIRED ? "expiredRead" : "expiredOther")
          attempt.result("expired", job.reopened ? "exhausted" : "recheck")
          if (job.reopened) return
          job.reopened = earlier ? { stamp: earlier.stamp } : "spent"
          job.earlier = undefined
          this.#queueHead(job)
        }
      }
    } finally {
      if (!earlier) {
        const interrupted = controller.signal.aborted && attempt.reason === "refresh" &&
          row.busy && !row.parent && !row.finPath && !row.rosterOnly && job.row.online
        job.interruptedHeads = interrupted ? Math.min(2, (job.interruptedHeads ?? 0) + 1) : undefined
      }
      // An expired view can no longer supply a page. Its opaque mark can
      // still ask the owner to prove an unchanged span on the fresh head.
      if (job.failed && job.failed !== "expiredEarlier") job.prefix = undefined
      if (earlier?.finishing && job.earlier === earlier) job.earlier = undefined
      this.#finish(job, attempt)
      job.active = undefined
      job.running = undefined
      job.headRead = undefined
      this.#busy.delete(row.device)
      this.#schedule()
    }
  }

  #finish(job: Job, attempt: PageAttempt): void {
    const earlier = this.#older.has(job) || this.#missed.has(job) || this.#resuming.has(job)
    attempt.next = this.#heads.has(job) ? "head" : earlier ? "earlier" : "none"
    this.diagnostics.finish(job, attempt)
  }

  /** Only a validated foreground answer supersedes the pending read. The reference alone proves nothing. */
  #consume(job: Job, background?: PeerPage): void {
    const observed = this.#foreground.get(job)
    this.#foreground.delete(job)
    if (!observed) return
    const attempt = observed.observation
    try {
      if (!this.#allowed(job)) return attempt.result("superseded", "scope")
      let page: PeerPage | undefined
      try { page = peerSnapshot(job.row, observed.snapshot) }
      catch { return attempt.result("skipped", "invalid") }
      if (!page?.identity) return attempt.result("skipped", "invalid")
      const pending = background?.identity
      if (pending && olderLiveVersion(page.identity, pending)) return attempt.result("superseded", "older")
      this.#accept(job, page, attempt, observed.read, true)
    } finally {
      this.#finish(job, attempt)
    }
  }

  #accept(job: Job, page: PeerPage, attempt: PageAttempt, read?: number, foreground = false, proof?: PrefixProof): void {
    const { id, row } = job
    if (page.identity) {
      const { epoch, revision } = page.identity
      // Saving an older roster as the new listing would also skip its next proof after restart.
      if (page.roster && !row.parent && row.displayRevision !== undefined && revision < row.displayRevision) {
        if (!foreground) job.failed = "read"
        return attempt.result("superseded", "roster")
      }
      const held = job.latest ? undefined : this.#store.head(id)
      const prior = job.latest ?? (held && { epoch: held.epoch ?? undefined, revision: held.version })
      if (prior && ((prior.epoch && !epoch) || olderLiveVersion(page.identity, prior))) return attempt.result("superseded", "older")
      // The owner's roster can change without advancing the transcript revision. An unordered
      // equal answer cannot replace a withdrawal, even when it arrives last.
      if (job.latest && job.latest.epoch === epoch && job.latest.revision === revision &&
          (read === undefined || job.latest.read === undefined || read <= job.latest.read)) return attempt.result("superseded", "order")
      if (!page.rosterOnly) this.confirmAccess(row)
      job.latest = { epoch, revision, read }
      if (foreground) {
        // A foreground Fin snapshot proves its own contents only. Preserve a pending
        // path check so opening the ancestor cannot cancel discovery of its children.
        job.recheck = !!row.branch && (this.#heads.has(job) || !!job.running)
        this.#abort(job, "foreground")
        if (job.recheck) this.#queueHead(job)
        else this.#dequeueHead(job)
        this.#dequeueOlder(job, "lostForeground")
      }
      // Owner evidence stands independently of the disk budget or a failed write. Reconciliation
      // may itself withdraw this route, so check it once more before touching its display pages.
      if (page.roster && (!row.parent || row.branch && !foreground)) this.#options.roster?.(row, page.roster, job.latest)
      if (job.row !== row || !this.#allowed(job)) return attempt.result("superseded", "scope")
    }
    attempt.stage = "accepted"
    job.failed = undefined
    if (row.rosterOnly) {
      job.rosterRevision = readingRevision(row)
      return attempt.result("accepted", "roster")
    }
    let saved
    try {
      saved = this.#save(job, row, page, attempt, proof)
      if (saved && !page.identity && job.reopened && job.reopened !== "spent") {
        job.reopened = saved.stamp === job.reopened.stamp ? undefined : "spent"
        if (!job.reopened) this.diagnostics.count("renewalAdvanced")
      }
      if (attempt.stats.skipped === "disk") this.#park(job, !page.identity)
      attempt.stored(job.earlier?.finishing)
    }
    catch {
      // A failed body transaction leaves the prior generation and future roster reads available.
      job.failed = "read"
      return attempt.result("failed", "write")
    }
    // Once overtaken, finish just this turn. Never loop over a moving tail.
    if (this.#heads.has(job)) {
      if (saved?.next) this.diagnostics.turn(job, "followupHeld")
      job.earlier = undefined
    } else {
      this.#backfill(job, saved, attempt, page.identity?.epoch ?? job.earlier?.epoch)
    }
  }

  // Only a leaf Fin's unchanged head can skip its body. A Thread's or a branch's head
  // also carries the roster the index confirms on each listing, which "unchanged" omits.
  // A busy head asks for prefix evidence alone: an owner from before both could be
  // asked gives no evidence for a changed head when the same request names a view.
  #unchangedFrom(job: Job): PeerView | undefined {
    const { row, view } = job
    if (!view || !row.parent || row.branch || row.finPath || row.rosterOnly) return
    if (row.live && olderLiveVersion(view, row.live) !== false) return
    const held = this.#store.head(job.id)
    if (held?.stamp === view.stamp && held.epoch === view.epoch && held.version === view.revision) return view
    job.view = undefined
  }

  #unchanged(job: Job, view: PeerView, attempt: PageAttempt, read?: number): void {
    const { id, row } = job
    const latest = job.latest
    if (latest && (olderLiveVersion(view, latest) || latest.epoch === view.epoch && latest.revision === view.revision &&
        read !== undefined && latest.read !== undefined && read <= latest.read)) return attempt.result("superseded", "order")
    this.confirmAccess(row)
    job.latest = { epoch: view.epoch, revision: view.revision, read }
    attempt.stage = "accepted"
    job.failed = undefined
    let saved
    try { saved = job.view && this.#store.unchanged(id, row, job.view.stamp, view, attempt.stats) }
    catch {
      job.failed = "read"
      return attempt.result("failed", "write")
    }
    if (!saved) {
      // Another writer moved the saved head. Read it again in full.
      job.view = undefined
      this.#queueHead(job)
      return attempt.result("skipped", "stamp")
    }
    this.diagnostics.count("unchanged")
    attempt.stored()
    if (this.#heads.has(job)) job.earlier = undefined
    else this.#backfill(job, saved, attempt, view.epoch)
  }

  // A live stamp alone proves nothing. Only promote a fresh owner-confirmed
  // continuation, or the next cursor from a successful page in that same view.
  #offer(job: Job, attempt: PageAttempt): TurnDecision {
    if (!job.row.busy || job.row.parent || !job.earlier || job.reopened || job.earlier.renewalMs ||
        !job.prefix && !attempt.priorAsked) return "ordinaryTurn"
    if ((attempt.page !== "earlier" && attempt.stats.previousPages && !attempt.priorCovered) || !job.prefix ||
        job.prefix.stamp !== job.earlier.stamp || job.prefix.token !== job.earlier.input.token) return "noProof"
    if (this.#debt) this.diagnostics.turn(job, "shareWait")
    this.#opportunity.add(job)
    return "selected"
  }

  #save(job: Job, row: PeerReadingRow, page: PeerPage, attempt: PageAttempt, proof?: PrefixProof) {
    const enrollment = this.#options.enrollment?.()
    const prior = job.prefix
    const mask = writtenMaskVersion()
    const token = page.next?.token
    const identity = page.identity
    const epoch = identity?.epoch
    const confirmed = proof && token && proof.token === token && epoch &&
      identity.revision >= (row.displayRevision ?? 0) && enrollment && mask && this.#options.authorized(row) && !this.#store.refusal(row)
    const prefix = confirmed && prior && proof.prior === prior.token && prior.mask === mask && prior.enrollment === enrollment
      ? { stamp: prior.stamp, pages: prior.pages, headBytes: prior.headBytes, native: prior.native,
        resident: proof.resident, displaced: proof.displaced, cursor: prior.cursor } : undefined
    attempt.priorCovered = !!prefix
    job.prefix = undefined
    const outputs = job.row === row && !job.opened && page.outputs?.length ? enrollment : undefined
    const saved = this.#store.save(job.id, row, page, Date.now(), job.earlier, outputs, attempt.stats, page.identity ? prefix : prior)
    if (saved?.reclaim) this.#prune = 0
    if (page.identity) job.view = saved && page.view ? { ...page.view, stamp: saved.stamp } : undefined
    if (confirmed && saved?.headBytes)
      job.prefix = { epoch, stamp: saved.stamp, token, pages: saved.pages, headBytes: saved.headBytes, native: saved.native, mask, enrollment,
        cursor: page.next?.before }
    // A listing can catch up to a revision we have already saved. Keep our
    // own proof only if the owner returned that exact token again, or names it
    // as the one a changed roster replaced, and no other writer advanced the
    // saved span. Never adopt one from disk.
    else if (confirmed && saved && prior && (prior.token === token || proof.prior === prior.token) && prior.mask === mask && prior.enrollment === enrollment &&
        saved.stamp === prior.stamp && saved.pages === prior.pages)
      job.prefix = { ...prior, token }
    else if (saved && prior && job.earlier?.input.token === prior.token && saved.pages === prior.pages + 1 && saved.stamp === prior.stamp)
      job.prefix = { ...prior, pages: saved.pages, native: saved.native }
    return saved
  }

  #backfill(job: Job, saved: ReturnType<PeerReadingStore["save"]>, attempt: PageAttempt, epoch?: string): void {
    if (saved?.next && !job.recheck) {
      const renewalMs = job.earlier ? Math.max(0, (job.earlier.renewalMs ?? 0) - Math.max(attempt.byteMs, PAGE_INTERVAL))
        : job.reopened && job.reopened !== "spent" ? RENEWAL_PAGES * PAGE_INTERVAL : 0
      job.earlier = { input: saved.next, stamp: saved.stamp, renewalMs, turn: job.missedTurn ?? ++this.#turn, epoch }
      this.#queueOlder(job)
      const decision = this.#offer(job, attempt)
      if (attempt.page !== "earlier") this.diagnostics.decision(job, decision)
      else if (decision === "selected") this.diagnostics.turn(job, "continued")
    } else job.earlier = undefined
    job.missedTurn = undefined
  }
}
