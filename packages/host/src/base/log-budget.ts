import { createHash } from "node:crypto"
import type { LogFields, LogLevel } from "@mako/sessions/process-log"

/** How long one logger's budget lasts before it starts again. */
export const LOG_BUDGET_WINDOW_MS = 5 * 60_000
/** How many info lines one logger (a scope and a message) writes whole in a window. */
export const LOG_BUDGET_LINES = 6
/** One correlation id in this many is kept whole past every budget, on every device alike. */
export const LOG_SAMPLE_ONE_IN = 16

/** Outcomes a line is never summarized for, at any level: what went wrong stays whole. */
const KEPT_OUTCOMES: ReadonlySet<string> = new Set(["failed", "refused", "error", "timeout", "lost", "gave-up"])

/** Fields a summary reports the largest of, so a slow one among those not written still shows. */
const DURATIONS = ["durationMs", "elapsedMs", "ms"] as const

export interface BudgetLine {
  level: LogLevel
  scope: string
  message: string
  fields?: LogFields
}

/**
 * Whether a correlation id is among those every device keeps whole: decided by its hash alone, so the Mac, the PC and
 * the gateway keep the same requests' lines without telling each other.
 */
export function sampledCorrelation(id: string): boolean {
  return createHash("sha256").update(id).digest().readUInt32BE(0) % LOG_SAMPLE_ONE_IN === 0
}

/** Whether a line is written now, and a summary that came due for its logger, written first. */
export interface Admission {
  write: boolean
  before?: BudgetLine
}

type Window = { from: number; written: number; summarized: number; maxMs?: number; lastFields?: LogFields }

/**
 * What keeps chatty info loggers from burying the rest: each logger (its scope and message) writes its first
 * `LOG_BUDGET_LINES` lines a window whole, then only lines of sampled correlation ids; the rest are counted, and the
 * count is written as one line when the window ends. Warnings, errors and any line whose outcome is a failure are
 * always written whole.
 *
 * On 2026-12-18 a Mac's 6.5 hours of log were 8 MB, a third of it three peer-reading lines per live read and a call
 * line for every usage reading; the busy loggers now cost a line every few minutes, and nothing that went wrong is lost.
 */
export class LogBudget {
  readonly #windows = new Map<string, Window>()
  readonly #now: () => number
  readonly #lines: number
  readonly #windowMs: number

  constructor(options: { now?: () => number; lines?: number; windowMs?: number } = {}) {
    this.#now = options.now ?? Date.now
    this.#lines = options.lines ?? LOG_BUDGET_LINES
    this.#windowMs = options.windowMs ?? LOG_BUDGET_WINDOW_MS
  }

  /** Whether `line` is written now; a summary that came due for its logger comes first, in `before`. */
  admit(line: BudgetLine): Admission {
    if (line.level !== "info" || KEPT_OUTCOMES.has(String(line.fields?.outcome))) return { write: true }
    const key = `${line.scope}\u0000${line.message}`
    const now = this.#now()
    let window = this.#windows.get(key)
    let before: BudgetLine | undefined
    if (!window || now - window.from >= this.#windowMs) {
      if (window) before = this.#summary(line.scope, line.message, window)
      // Bounded: a host up for weeks meets a few hundred distinct loggers; a flood of distinct messages starts over.
      if (this.#windows.size > 2_000) this.#windows.clear()
      window = { from: now, written: 0, summarized: 0 }
      this.#windows.set(key, window)
    }
    const correlation = line.fields?.correlationId
    if (window.written < this.#lines || (correlation !== undefined && correlation !== null && sampledCorrelation(String(correlation)))) {
      window.written += 1
      return { write: true, ...before && { before } }
    }
    window.summarized += 1
    window.lastFields = line.fields
    for (const name of DURATIONS) {
      const value = Number(line.fields?.[name] ?? Number.NaN)
      if (Number.isFinite(value)) window.maxMs = Math.max(window.maxMs ?? 0, value)
    }
    return { write: false, ...before && { before } }
  }

  /**
   * The summaries of every window that has ended, for a timer to write while its loggers are quiet; with `all`, of every
   * window, as the log stops being kept.
   */
  due(all = false): BudgetLine[] {
    const now = this.#now()
    const out: BudgetLine[] = []
    for (const [key, window] of this.#windows) {
      if (!all && now - window.from < this.#windowMs) continue
      this.#windows.delete(key)
      const [scope = "", message = ""] = key.split("\u0000")
      const summary = this.#summary(scope, message, window)
      if (summary) out.push(summary)
    }
    return out
  }

  #summary(scope: string, message: string, window: Window): BudgetLine | undefined {
    if (!window.summarized) return undefined
    // The last unwritten line's op and outcome say what kind of line was counted; never its ids, which name one request.
    const { op, outcome } = window.lastFields ?? {}
    return {
      level: "info",
      scope,
      message,
      fields: {
        summarized: window.summarized,
        written: window.written,
        windowMs: this.#windowMs,
        ...(window.maxMs !== undefined && { maxMs: window.maxMs }),
        ...op !== undefined && { op },
        ...outcome !== undefined && { outcome },
      },
    }
  }
}
