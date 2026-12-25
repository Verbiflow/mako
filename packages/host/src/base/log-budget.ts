import type { LogFields, LogLevel } from "@mako/sessions/process-log"

/** How long one summarized logger's window lasts: its first line in it is written whole, the rest counted. */
const LOG_BUDGET_WINDOW_MS = 5 * 60_000

/**
 * The loggers (a scope and a message) that are periodic totals, not steps of a request: the only lines ever summarized.
 * Each repeats the same counters every few seconds or once a minute and names no request, Thread or Session. Anything
 * not on this list is written whole, so a trace never misses a hop. Add a logger here only when its lines are counters
 * that say nothing a summary doesn't.
 */
export const SUMMARIZED_LOGGERS: readonly string[] = [
  "peer-reading Viewer totals",
  "peer-reading Viewer progress",
  "cloud-conversations the account's list changed what's listed here",
  "cloud-conversations workspace read skipped",
  "cloud-conversations workspace listing checked",
  "attribution journaled",
  "borrowing advertised",
  // Tried again on every start of a Claude session while its folder can't be written.
  "claude couldn't put the SDK's build back",
]

/** Fields that name a request, a Thread, a conversation or a Session: a line carrying one is always written whole. */
const NAMING_FIELDS = [
  "correlationId",
  "thread",
  "threadId",
  "conversation",
  "conversationId",
  "session",
  "sessionId",
] as const

/** Outcomes a summarized logger's line is still written whole for: what went wrong stays whole. */
const KEPT_OUTCOMES: ReadonlySet<string> = new Set(["failed", "refused", "error", "timeout", "lost", "gave-up"])

/** Fields a summary reports the largest of, so a slow one among those not written still shows. */
const DURATIONS = ["durationMs", "elapsedMs", "ms"] as const

interface BudgetLine {
  level: LogLevel
  scope: string
  message: string
  fields?: LogFields
}

/** Whether a line is written now, and a summary that came due for its logger, written first. */
export interface Admission {
  write: boolean
  before?: BudgetLine
}

type Window = { from: number; written: number; summarized: number; maxMs?: number }

/** Whether a line is one the budget may count instead of writing. */
function summarizable(line: BudgetLine, loggers: readonly string[]): boolean {
  if (line.level !== "info" || !loggers.includes(`${line.scope} ${line.message}`)) return false
  const fields = line.fields ?? {}
  if (KEPT_OUTCOMES.has(String(fields.outcome))) return false
  return NAMING_FIELDS.every((name) => fields[name] === undefined || fields[name] === null)
}

/**
 * What keeps periodic totals from burying the rest: each logger on `SUMMARIZED_LOGGERS` writes its first line a window
 * whole and counts the rest, written as one line when the window ends. Every other line is written whole: warnings,
 * errors, outcomes and anything naming a request, Thread, conversation or Session, so a trace on any device has every
 * hop.
 */
export class LogBudget {
  readonly #windows = new Map<string, Window>()
  readonly #now: () => number
  readonly #windowMs: number
  readonly #loggers: readonly string[]

  constructor(options: { now?: () => number; windowMs?: number; loggers?: readonly string[] } = {}) {
    this.#now = options.now ?? Date.now
    this.#windowMs = options.windowMs ?? LOG_BUDGET_WINDOW_MS
    this.#loggers = options.loggers ?? SUMMARIZED_LOGGERS
  }

  /** Whether `line` is written now; a summary that came due for its logger comes first, in `before`. */
  admit(line: BudgetLine): Admission {
    if (!summarizable(line, this.#loggers)) return { write: true }
    const key = `${line.scope}\u0000${line.message}`
    const now = this.#now()
    let window = this.#windows.get(key)
    let before: BudgetLine | undefined
    if (!window || now - window.from >= this.#windowMs) {
      if (window) before = this.#summary(line.scope, line.message, window)
      window = { from: now, written: 0, summarized: 0 }
      this.#windows.set(key, window)
    }
    if (window.written === 0) {
      window.written = 1
      return { write: true, ...before && { before } }
    }
    window.summarized += 1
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
    return {
      level: "info",
      scope,
      message,
      fields: {
        summarized: window.summarized,
        written: window.written,
        windowMs: this.#windowMs,
        ...(window.maxMs !== undefined && { maxMs: window.maxMs }),
      },
    }
  }
}
