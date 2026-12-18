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

export type Turn = "renewed" | "missed" | "head" | "ordinary"

export class PageAttempt {
  readonly attempt: number
  readonly started: number
  readonly correlationId: string | null
  readonly stats: SaveStats = {}
  stage: "dispatched" | "received" | "accepted" | "stored" = "dispatched"
  outcome: Outcome = "failed"
  reason?: Reason = "read"
  next?: "head" | "earlier" | "none"
  frames = 0
  bytes = 0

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
type Count = Outcome | Transition | "queuedHead" | "queuedEarlier" | "dispatchedHead" | "dispatchedEarlier" |
  "received" | "observed" | "suppressed" | "reset" | "unchanged" | "restore" | "renewed" | "missedDispatch" |
  "cancelled" | "acceptedEarlier" | "savedEarlier" | "replaced" | "revisionOnly" | "expiredAgain"
const MINUTE = 60_000

/** One set of counters per window. Keep room for a watched Thread and for failures even
 * during a large Fin restore. Never retain a job, an exception, or a transport value. */
export class ReadingDiagnostics {
  #since = Date.now()
  #counts: Partial<Record<Count, number>> = {}
  #lines = { active: 0, other: 0, problem: 0 }

  count(key: Count): void {
    if (Date.now() - this.#since >= MINUTE) this.flush()
    this.#counts[key] = (this.#counts[key] ?? 0) + 1
  }

  flush(): void {
    const now = Date.now()
    if (Object.keys(this.#counts).length) {
      hostLog("peer-reading", "Viewer totals", {
        correlationId: null, op: "peer-reading", stage: "window", elapsedMs: Math.max(0, now - this.#since), ...this.#counts,
      })
    }
    this.#since = now
    this.#counts = {}
    this.#lines = { active: 0, other: 0, problem: 0 }
  }

  #allow(job?: Tracked, problem = false): boolean {
    const group = problem ? "problem" : job && !job.row.parent && (job.row.busy || job.row.live) ? "active" : "other"
    if (++this.#lines[group] <= 24) return true
    this.count("suppressed")
    return false
  }

  transition(outcome: Transition, job?: Tracked, reason?: Reason, queueMs?: number): void {
    this.count(outcome)
    if (!this.#allow(job, outcome === "refusal" || outcome === "busy" || outcome === "gap")) return
    hostLog("peer-reading", "Viewer transition", {
      op: "peer-reading", stage: "queue", outcome, reason, queueMs,
      correlationId: null, trace: job && trace(job),
    })
  }

  dispatch(job: Tracked, page: PageAttempt, turn: Turn,
    queues: { heads: number; earlier: number; missed: number; renewed: number; headsRead: number }): void {
    this.count(turn === "head" ? "dispatchedHead" : "dispatchedEarlier")
    if (turn === "renewed") this.count("renewed")
    if (turn === "missed") this.count("missedDispatch")
    if (job.row.parent || !this.#allow(job)) return
    hostLog("peer-reading", "Viewer dispatch", {
      op: hostOperationName("mako:live-read"), stage: "dispatched", route: "gateway", turn, ...queues,
      trace: trace(job), correlationId: page.correlationId, attempt: page.attempt, page: page.page, queueMs: page.queueMs,
    })
  }

  finish(job: Tracked, page: PageAttempt): void {
    const { stage, outcome, reason, stats } = page
    this.count(outcome)
    if (stage !== "dispatched") this.count("received")
    if (stats.previousPages && stats.pages === 1 && !stats.reused) {
      this.count("replaced")
      if (stats.previousPages > 1) this.count("reset")
      if (stats.sameHead && stats.revisionChanged) this.count("revisionOnly")
    }
    if (outcome === "expired" && reason === "exhausted") this.count("expiredAgain")
    if (page.page === "earlier") {
      if (stage === "accepted" || stage === "stored") this.count("acceptedEarlier")
      if (outcome === "saved") this.count("savedEarlier")
    }
    if (!this.#allow(job, outcome === "failed" || outcome === "expired" || outcome === "refused" || outcome === "paused")) return
    hostLog("peer-reading", "Viewer page", {
      op: hostOperationName(page.foreground?.snapshot ? "mako:live-snapshot" : "mako:live-read"),
      stage, outcome, reason, trace: trace(job), correlationId: page.correlationId, attempt: page.attempt,
      page: page.page, next: page.next, queueMs: page.queueMs, elapsedMs: Math.max(0, Date.now() - page.started),
      frames: page.foreground ? undefined : page.frames, bytes: page.foreground ? undefined : page.bytes,
      ...stats,
    })
  }
}

function trace(job: Tracked): string {
  return job.trace ??= crypto.randomUUID().slice(0, 13).replace("-", "")
}
