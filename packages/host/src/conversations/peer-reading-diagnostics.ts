import { z } from "zod"
import { hostLog } from "../base/host-log.js"
import { hostOperationName } from "../contracts/host-operations.js"
import type { SaveStats } from "./peer-reading-store.js"

interface Tracked {
  trace?: string
  attempts?: number
  row: { parent?: unknown; busy?: boolean; live?: unknown }
}

export interface ForegroundRead {
  correlationId: string | null
  started: number
  snapshot: boolean
}

// hostLog normally inherits the enclosing call. Use an explicit null on unrelated or
// invalid calls so that a timer cannot attach an arbitrary caller value to this page.
const Correlation = z.lazy(() => z.uuidv4())

export function foregroundRead(id: string | undefined, snapshot: boolean): ForegroundRead {
  return {
    correlationId: id ? Correlation.safeParse(id).data ?? null : null,
    started: Date.now(), snapshot,
  }
}

type Outcome = "saved" | "reused" | "accepted" | "superseded" | "failed" | "refused" | "skipped" | "expired" | "paused"
export type Retirement = "account" | "close" | "scope" | "removed" | "suspended" | "revoked" | "aged"
type Reason = Retirement | "refresh" | "offline" | "foreground" | "gap" | "retired" | "refusal" | "older" | "order" |
  "roster" | "invalid" | "read" | "write" | "disconnected" | "recheck" | "exhausted" | "overtaken" |
  "capacity" | NonNullable<SaveStats["skipped"]>

export type Turn = "priority" | "renewed" | "missed" | "head" | "ordinary"

export class PageAttempt {
  readonly attempt: number
  readonly started: number
  readonly correlationId: string | null
  readonly stats: SaveStats = {}
  stage: "dispatched" | "received" | "accepted" | "stored" = "dispatched"
  outcome: Outcome = "failed"
  reason?: Reason = "read"
  next?: "head" | "earlier" | "none"
  renewal = false
  priorAsked = false
  priorReturned = false
  priorCovered = false
  frames = 0
  bytes = 0
  byteMs = 0

  readonly page: "head" | "earlier" | "foreground"
  readonly queueMs: number
  readonly foreground?: ForegroundRead

  constructor(job: Tracked, page: PageAttempt["page"], queueMs: number, foreground?: ForegroundRead) {
    this.page = page
    this.queueMs = queueMs
    this.foreground = foreground
    this.attempt = job.attempts = (job.attempts ?? 0) + 1
    this.started = foreground?.started ?? Date.now()
    this.correlationId = foreground ? foreground.correlationId : crypto.randomUUID()
  }

  stored(overtaken = false): void {
    if (this.stats.skipped) return this.result("skipped", this.stats.skipped)
    this.stage = "stored"
    this.result(this.stats.reused ? "reused" : "saved", overtaken ? "overtaken" : undefined)
  }

  result(outcome: Outcome, reason?: Reason): void {
    this.outcome = outcome
    this.reason = reason
  }
}

type Transition = "missed" | "gap" | "reconnect" | "retired" | "refusal" | "restored" | "recheck" | "deferred" | "dropped" | "busy"
type NativeDecision = NonNullable<SaveStats["nativeDecision"]>
type Count = "restoredWait" | Reset | NativeDecision | "resetFin" | "resetRenewal" | "resetForeground" | "expiredView" | "expiredRead" |
  "expiredOther" | "maxExpiredWaitMs" | "expiredFin" | "renewalAdvanced" | "diskBlocked" | "diskResumed" |
  "maxBusyHeadWaitMs" | "maxRenewedWaitMs" | "maxFinWaitMs" | "completed" | "arrivalHeads" | "overdueHeads" | "finHeads" | "priorityDispatch" |
  "bytes" | "byteMs" | "serviceMs" | "frames" | "maxHeadWaitMs" | "maxEarlierWaitMs" |
  Outcome | Transition | "queuedHead" | "queuedEarlier" | "dispatchedHead" | "dispatchedEarlier" |
  "received" | "observed" | "suppressed" | "reset" | "unchanged" | "restore" | "renewed" | "missedDispatch" |
  "cancelled" | "acceptedEarlier" | "savedEarlier" | "replaced" | "revisionOnly" | "expiredAgain" |
  "priorAsked" | "priorCovered" | "priorCoveredFin"
const MINUTE = 60_000
const PROGRESS_LINES = 6
const RESET_LINES = 4

export type TurnDecision = "ordinaryTurn" | "noProof" | "selected"
type Reset = "resetUnrequested" | "resetUnconfirmed" | "resetViewer" | "resetStore"
type TurnEvent = "shareWait" | "continued" | TurnDecision | "overtakenHead" | "selectedLive" | "priorityDispatch" | "normalSelection" | "selectionLost" | "headBehindSelection" |
  "selectionBlocked" | "lostListing" | "lostHead" | "lostForeground" | "beforeBudget" | "pendingForeground" |
  "afterOtherHead" | "followupHeld" | "headYield"

// Keep counts across suppressed details. The keys are random local traces.
function progress() {
  const events: Partial<Record<TurnEvent | Reset | NativeDecision, number>> & Pick<SaveStats, "complete" | "bounded"> = {}
  return {
    ...events, decisions: 0, liveDecisions: 0,
    bytes: 0, byteMs: 0, serviceMs: 0, maxHeadWaitMs: 0, maxEarlierWaitMs: 0,
    streamSeen: false, dispatchedHead: 0, queuedEarlier: 0, missed: 0, dispatchedEarlier: 0,
    savedEarlier: 0, finishedEarlier: 0, supersededEarlier: 0, supersededHead: 0, expired: 0, reset: 0,
    replaced: 0, priorAsked: 0, priorCovered: 0, peakPages: 0, pages: 0, entries: 0,
  }
}

/** One set of counters per window. Keep room for a watched Thread and for failures even
 * during a large Fin restore. Never retain a job, an exception, or a transport value. */
export class ReadingDiagnostics {
  readonly #backlog?: (now: number) => Record<string, number>
  constructor(backlog?: (now: number) => Record<string, number>) {
    this.#backlog = backlog
  }

  readonly #copies = new Map<string, ReturnType<typeof progress>>()
  #since = Date.now()
  #counts: Partial<Record<Count, number>> = {}
  #lines = { active: 0, other: 0, problem: 0, reset: 0 }

  count(key: Count): void {
    if (Date.now() - this.#since >= MINUTE) this.flush()
    this.#counts[key] = (this.#counts[key] ?? 0) + 1
  }

  flush(): void {
    const now = Date.now()
    for (const [trace, counts] of this.#copies)
      hostLog("peer-reading", "Viewer progress", {
        correlationId: null, op: "peer-reading", stage: "progress", trace, elapsedMs: Math.max(0, now - this.#since), ...counts,
      })
    this.#copies.clear()
    if (Object.keys(this.#counts).length) {
      hostLog("peer-reading", "Viewer totals", {
        correlationId: null, op: "peer-reading", stage: "window", elapsedMs: Math.max(0, now - this.#since), ...this.#counts, ...this.#backlog?.(now),
      })
    }
    this.#since = now
    this.#counts = {}
    this.#lines = { active: 0, other: 0, problem: 0, reset: 0 }
  }

  #copy(job: Tracked) {
    if (job.row.parent) return
    let counts = job.trace && this.#copies.get(job.trace)
    if (!counts) {
      if (!job.row.busy || this.#copies.size >= PROGRESS_LINES) return
      counts = progress()
      this.#copies.set(trace(job), counts)
    }
    counts.streamSeen ||= !!job.row.live
    return counts
  }

  // Count decisions and exits, never scans of a job waiting for its slot.
  turn(job: Tracked, event: TurnEvent): void {
    const copy = this.#copy(job)
    if (copy) copy[event] = (copy[event] ?? 0) + 1
  }

  decision(job: Tracked, reason: TurnDecision): void {
    const copy = this.#copy(job)
    if (!copy) return
    copy.decisions++
    if (job.row.live) {
      copy.liveDecisions++
      if (reason === "selected") copy.selectedLive = (copy.selectedLive ?? 0) + 1
    }
    copy[reason] = (copy[reason] ?? 0) + 1
  }

  queuedEarlier(job: Tracked): void {
    this.count("queuedEarlier")
    const copy = this.#copy(job)
    if (copy) copy.queuedEarlier++
  }

  #allow(job?: Tracked, problem = false, reset?: Reset): boolean {
    if (reset && ++this.#lines.reset <= RESET_LINES) return true
    const group = problem ? "problem" : job && !job.row.parent && (job.row.busy || job.row.live) ? "active" : "other"
    if (++this.#lines[group] <= (group === "active" ? 24 - PROGRESS_LINES - RESET_LINES : 24)) return true
    this.count("suppressed")
    return false
  }

  transition(outcome: Transition, job?: Tracked, reason?: Reason, queueMs?: number): void {
    this.count(outcome)
    if (outcome === "missed" && job) {
      const copy = this.#copy(job)
      if (copy) copy.missed++
    }
    if (!this.#allow(job, outcome === "refusal" || outcome === "busy" || outcome === "gap")) return
    hostLog("peer-reading", "Viewer transition", {
      op: "peer-reading", stage: "queue", outcome, reason, queueMs,
      correlationId: null, trace: job && trace(job),
    })
  }

  dispatch(job: Tracked, page: PageAttempt, turn: Turn,
    queues: { heads: number; earlier: number; missed: number; renewed: number; headsRead: number }): void {
    this.count(turn === "head" ? "dispatchedHead" : "dispatchedEarlier")
    const copy = this.#copy(job)
    const wait = turn === "head" ? "maxHeadWaitMs" : "maxEarlierWaitMs"
    this.#counts[wait] = Math.max(this.#counts[wait] ?? 0, page.queueMs)
    if (copy) {
      copy[turn === "head" ? "dispatchedHead" : "dispatchedEarlier"]++
      copy[wait] = Math.max(copy[wait], page.queueMs)
    }
    if (turn === "head" && job.row.busy)
      this.#counts.maxBusyHeadWaitMs = Math.max(this.#counts.maxBusyHeadWaitMs ?? 0, page.queueMs)
    if (job.row.parent) this.#counts.maxFinWaitMs = Math.max(this.#counts.maxFinWaitMs ?? 0, page.queueMs)
    if (turn === "renewed") this.#counts.maxRenewedWaitMs = Math.max(this.#counts.maxRenewedWaitMs ?? 0, page.queueMs)
    if (turn === "priority") this.count("priorityDispatch")
    if (turn === "head" && job.row.parent) this.count("finHeads")
    if (turn === "renewed") this.count("renewed")
    if (turn === "missed") this.count("missedDispatch")
    if (job.row.parent || !this.#allow(job)) return
    // The window hands the page to the reader, which picks a direct link or the
    // gateway later. That choice is on the reader's operation line, under the same
    // correlationId. Claiming one here sent people looking at the wrong route.
    hostLog("peer-reading", "Viewer dispatch", {
      op: hostOperationName("mako:live-read"), stage: "dispatched", turn, ...queues,
      trace: trace(job), correlationId: page.correlationId, attempt: page.attempt, page: page.page, queueMs: page.queueMs,
    })
  }

  finish(job: Tracked, page: PageAttempt): void {
    const { stage, outcome, reason, stats } = page
    this.count(outcome)
    const copy = this.#copy(job)
    if (stats.nativeDecision) {
      const decision = stats.nativeDecision
      this.count(decision)
      if (copy) copy[decision] = (copy[decision] ?? 0) + 1
    }
    if (!page.foreground) {
      const serviceMs = Math.max(0, Date.now() - page.started)
      const totals = this.#counts
      totals.bytes = (totals.bytes ?? 0) + page.bytes
      totals.byteMs = (totals.byteMs ?? 0) + page.byteMs
      totals.frames = (totals.frames ?? 0) + page.frames
      totals.serviceMs = (totals.serviceMs ?? 0) + serviceMs
      if (copy) {
        copy.bytes += page.bytes
        copy.byteMs += page.byteMs
        copy.serviceMs += serviceMs
      }
    }
    if (copy) {
      if (page.priorAsked) copy.priorAsked++
      if (page.priorCovered) copy.priorCovered++
      if (outcome === "expired") copy.expired++
      if (outcome === "superseded" && page.page === "head") copy.supersededHead++
      if (outcome === "superseded" && page.page === "earlier") copy.supersededEarlier++
      if (outcome === "saved" && page.page === "earlier") {
        copy.savedEarlier++
        if (reason === "overtaken") copy.finishedEarlier++
      }
      if (stats.skipped === "limit" && page.page === "earlier") copy.bounded = true
      if (stats.pages) {
        copy.complete = stats.complete
        copy.bounded = stats.bounded
        copy.pages = stats.pages
        copy.entries = stats.entries ?? 0
        copy.peakPages = Math.max(copy.peakPages, stats.pages)
      }
    }
    if (page.priorAsked) this.count("priorAsked")
    if (page.priorCovered) {
      this.count("priorCovered")
      if (job.row.parent) this.count("priorCoveredFin")
    }
    if (stage !== "dispatched") this.count("received")
    let reset: Reset | undefined
    if (stats.previousPages && stats.pages === 1 && !stats.reused) {
      this.count("replaced")
      if (copy) copy.replaced++
      if (stats.previousPages > 1) {
        this.count("reset")
        reset = page.priorCovered ? "resetStore" : page.priorReturned ? "resetViewer" :
          page.priorAsked ? "resetUnconfirmed" : "resetUnrequested"
        this.count(reset)
        if (job.row.parent) this.count("resetFin")
        if (page.renewal) this.count("resetRenewal")
        if (page.foreground) this.count("resetForeground")
        if (copy) {
          copy.reset++
          copy[reset] = (copy[reset] ?? 0) + 1
        }
      }
      if (stats.sameHead && stats.revisionChanged) this.count("revisionOnly")
    }
    if (outcome === "expired") {
      if (reason === "exhausted") this.count("expiredAgain")
      if (job.row.parent) this.count("expiredFin")
      this.#counts.maxExpiredWaitMs = Math.max(this.#counts.maxExpiredWaitMs ?? 0, page.queueMs)
    }
    if (stats.complete && !stats.reused) this.count("completed")
    if (page.page === "earlier") {
      if (stage === "accepted" || stage === "stored") this.count("acceptedEarlier")
      if (outcome === "saved") this.count("savedEarlier")
    }
    if (!this.#allow(job, outcome === "failed" || outcome === "expired" || outcome === "refused" || outcome === "paused", reset)) return
    hostLog("peer-reading", "Viewer page", {
      op: hostOperationName(page.foreground?.snapshot ? "mako:live-snapshot" : "mako:live-read"),
      stage, outcome, reason, trace: trace(job), correlationId: page.correlationId, attempt: page.attempt,
      page: page.page, next: page.next, queueMs: page.queueMs, elapsedMs: Math.max(0, Date.now() - page.started),
      frames: page.foreground ? undefined : page.frames, bytes: page.foreground ? undefined : page.bytes,
      ...stats, resetCause: reset, renewal: page.renewal || undefined,
    })
  }
}

function trace(job: Tracked): string {
  return job.trace ??= crypto.randomUUID().slice(0, 13).replace("-", "")
}
