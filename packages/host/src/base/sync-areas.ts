import type { SyncAreaFix, SyncAreaReading, SyncAreasReading } from "../contracts/sync-areas.js"
import { errorMessage, type FailureBoundary } from "./error-message.js"
import { logOutcome, scrubSecrets, type HostLogFields, type TraceIds, type TraceOutcome } from "./host-log.js"
import { topic } from "./topic.js"
import { maskWritten } from "./written-mask.js"

/** What an area reports as an operation ends: its log line's parts, and what waits now. */
export interface SyncOutcome {
  op: string
  outcome: TraceOutcome
  reason?: string
  ids?: TraceIds
  durationMs?: number
  /** How many things wait to go after this. */
  pending?: number
  /** Counts written to the line, and kept as the area's facts. */
  fields?: HostLogFields
  failure?: FailureBoundary
  /**
   * Where it stands in the area's own words, for Diagnostics (`SyncAreaReading.said`); never written to the line. For a
   * failure, what it means, said while it fails (`failing.said`).
   */
  said?: string
  /** A failure's one fix, where it doesn't fix itself (`failing.fix`). */
  fix?: SyncAreaFix
}

type SyncFacts = Record<string, number | string | boolean>

/**
 * One report, as an area publishes it: an operation's outcome (always a line), a followed status (a line when it
 * changes), or a stream's frame (no line).
 */
type SyncReport = { area: string; label: string } & (
  | { kind: "outcome"; outcome: SyncOutcome }
  | { kind: "stands"; outcome: SyncOutcome }
  | { kind: "heard"; facts?: SyncFacts }
)

/**
 * Every sync area's reports, published across the process (`docs/tracing.md`): an area says what happened without a
 * handle on anything, and the host keeps where each stands (`SyncAreas`), as it keeps the log.
 */
const reports = topic<SyncReport>("mako:sync-areas")

/** An operation an area times: it ends once, by its first outcome. */
interface SyncOp {
  end(outcome: Omit<SyncOutcome, "op" | "ids" | "durationMs">): void
}

/** What an area reports through. It holds nothing: each report goes to whoever keeps the areas. */
export interface SyncAreaReporter {
  /** How an operation ended: one line, and where the area stands. */
  outcome(outcome: SyncOutcome): void
  /**
   * Where a status the area follows stands now (a queue's counts, a link's state): kept each time, written as a line
   * only when its outcome or reason changes, so a count that moves every second is a line a change of state.
   */
  stands(outcome: SyncOutcome): void
  /** A stream's frame or a poll that found nothing new: kept as done, with no line. */
  heard(facts?: SyncFacts): void
  /** Times an operation, then reports how it ended, once. */
  op(op: string, ids?: TraceIds, now?: () => number): SyncOp
}

/** The area `area`, which the person knows as `label`. */
export function syncArea(area: string, label: string): SyncAreaReporter {
  const outcome = (reported: SyncOutcome) => reports.publish({ area, label, kind: "outcome", outcome: reported })
  return {
    outcome,
    stands: (reported) => reports.publish({ area, label, kind: "stands", outcome: reported }),
    heard: (facts) => reports.publish({ area, label, kind: "heard", ...facts && { facts } }),
    op(op, ids, now = Date.now) {
      const started = now()
      let ended = false
      return {
        end(ending) {
          if (ended) return
          ended = true
          outcome({ ...ending, op, ...ids && { ids }, durationMs: now() - started })
        },
      }
    },
  }
}

const FACTS_KEPT = 8

/** Where one area stands, from what it reported. */
class AreaState {
  readonly #reading: SyncAreaReading

  constructor(area: string, label: string) {
    this.#reading = { area, label, state: "idle" }
  }

  reading(): SyncAreaReading {
    return { ...this.#reading, ...this.#reading.facts && { facts: { ...this.#reading.facts } } }
  }

  /** Whether `outcome` says what the area last said: a followed status that only moved its counts. */
  same(outcome: SyncOutcome): boolean {
    const last = this.#reading.last
    return last?.op === outcome.op && last.outcome === outcome.outcome && last.reason === outcome.reason
  }

  heard(at: number, facts?: SyncFacts): void {
    this.#reading.lastAt = at
    // A frame heard while the area's work fails isn't that work done: "last done" stays at the last time it was.
    if (this.#reading.state === "failing") return
    this.#reading.lastOkAt = at
    if (facts) this.#reading.facts = { ...facts }
    if (this.#reading.state === "idle") this.#reading.state = "ok"
  }

  record(at: number, { op, outcome, reason, pending, fields, failure, said, fix }: SyncOutcome): void {
    const reading = this.#reading
    reading.lastAt = at
    const failed = outcome === "failed" || outcome === "refused"
    if (said !== undefined && !failed) reading.said = said
    reading.last = { op, outcome, ...reason !== undefined && { reason } }
    if (pending !== undefined) reading.pending = pending
    const facts = Object.entries(fields ?? {}).filter((entry): entry is [string, number | string | boolean] => entry[1] !== undefined && entry[1] !== null)
    if (facts.length) reading.facts = Object.fromEntries(facts.slice(0, FACTS_KEPT))
    if (failed) {
      const failing = reading.failing
      const error = failure ? maskWritten(scrubSecrets(errorMessage(failure))).slice(0, 300) : failing?.error
      reading.failing = { since: failing?.since ?? at, count: (failing?.count ?? 0) + 1, ...reason !== undefined && { reason }, ...error !== undefined && { error },
        ...said !== undefined && { said }, ...fix !== undefined && { fix } }
      reading.state = "failing"
      return
    }
    if (outcome === "held") {
      reading.held = { reason: reason ?? "waiting", since: reading.held?.since ?? at }
      reading.state = "held"
      return
    }
    delete reading.held
    if (outcome === "ok") {
      reading.lastOkAt = at
      delete reading.failing
    }
    // Skipped changes nothing about a failure: a pass with nothing to do doesn't say the last one's fault went away.
    if (reading.failing) return
    reading.state = outcome === "pending" || (reading.pending ?? 0) > 0 ? "pending" : "ok"
  }
}

/**
 * Where each sync area of this host stands, from what the areas report (`syncArea`), and the line each outcome writes:
 * the log and Settings › Diagnostics can't disagree. The host makes one and keeps it while it runs.
 */
export class SyncAreas {
  readonly #areas = new Map<string, AreaState>()
  readonly #now: () => number

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  /** Keeps every report from now on; returns what stops keeping them. */
  follow(): () => void {
    return reports.subscribe((report) => this.#heard(report))
  }

  readings(): SyncAreasReading {
    return { at: this.#now(), areas: [...this.#areas.values()].map((area) => area.reading()).sort((left, right) => left.label.localeCompare(right.label)) }
  }

  #heard(report: SyncReport): void {
    let area = this.#areas.get(report.area)
    if (!area) {
      area = new AreaState(report.area, report.label)
      this.#areas.set(report.area, area)
    }
    const at = this.#now()
    if (report.kind === "heard") return area.heard(at, report.facts)
    const { outcome } = report
    if (report.kind === "outcome" || !area.same(outcome)) {
      // `said` is for Diagnostics only: the line carries the counts it was made from.
      const { op, outcome: result, reason, ids, durationMs, failure, pending, fields } = outcome
      const line = { op, outcome: result, ...reason !== undefined && { reason }, ...ids && { ids }, ...durationMs !== undefined && { durationMs } }
      logOutcome({ area: report.area, ...line, ...failure && { failure }, ...(fields || pending !== undefined) && { fields: { ...fields, ...pending !== undefined && { pending } } } })
    }
    area.record(at, outcome)
  }
}
