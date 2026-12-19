import { join } from "node:path"
import { format } from "node:util"
import {
  formatLogLine,
  LOG_MAX_BYTES,
  openProcessLog,
  type ProcessLogOptions,
  type LogFields,
  type LogFieldValue,
  type LogLevel,
} from "@mako/sessions/process-log"
import { hostCorrelation } from "./host-client.js"
import { safeCorrelation } from "../contracts/correlation.js"
import { z } from "zod"
import { errorMessage, type FailureBoundary } from "./error-message.js"
import { LogBudget } from "./log-budget.js"
import { topic } from "./topic.js"
import { maskWritten } from "./written-mask.js"

export { scrubSecrets } from "@mako/sessions/process-log"

/**
 * The host's durable record of what it did.
 *
 * The shared host is spawned detached; its raw stdout and stderr go to
 * `host-output.log` beside this file, unstructured. Every provider start,
 * startup step, failure and exit is written here, one line each, so a thread
 * that reads "did not start" can be traced to the step that stalled and the
 * process that stalled it. Crash reports remain separate files; this log
 * mirrors their one-line summary so the timeline is in one place.
 *
 * The line format, the rotation into compressed files kept by days and the
 * secret scrub are `@mako/sessions/process-log`'s, shared with the sync
 * reader's own log (`daemon-main.ts`), which can't import the host. What is
 * kept is budgeted (`LogBudget`): a chatty info logger is summarized, and
 * every line, kept or not, stays in memory a while for `mako-host trace`.
 * `docs/tracing.md` has the convention for one line per outcome
 * (`logOutcome`, `traceOp`).
 *
 * Nothing secret belongs here. Callers pass explicit fields, never an
 * environment, a header list or a request body; provider stderr tails are
 * scrubbed of bearer tokens and `token=` query values before they are written,
 * and the person's variables the host holds are masked in every kept line
 * (`maskWritten`).
 */
export type HostLogLevel = LogLevel
export type HostLogFieldValue = LogFieldValue
export type HostLogFields = LogFields

export interface HostLog {
  readonly path: string
  write(level: HostLogLevel, scope: string, message: string, fields?: HostLogFields): void
  /** Resolves once every line written so far is on disk. */
  flush(): Promise<void>
}

export const HOST_LOG_MAX_BYTES = LOG_MAX_BYTES

export const formatHostLogLine = formatLogLine

export type HostLogOptions = ProcessLogOptions

/** Bounded by rotation and kept by days; writes are serialized and never throw: a logging failure must not fail the host. */
export function openHostLog(path: string, options: HostLogOptions = {}): HostLog {
  return openProcessLog(path, options)
}

/** Where a process with this data root keeps its log and what is kept beside it. */
export function logsRoot(dataRoot: string): string {
  return join(dataRoot, "logs")
}

export interface HostLogLine {
  level: HostLogLevel
  scope: string
  message: string
  fields?: HostLogFields
}

/**
 * Every line any module logs. Modules publish without knowing where lines
 * go; the process keeps them (`keepHostLog`), and nothing is formatted
 * while nobody does.
 */
const lines = topic<HostLogLine>("mako:host-log")

/**
 * Keep every line published from now on in `log`; returns what stops keeping them. With `budget` (the host's own log,
 * unless `MAKO_LOG_ALL=1`), chatty info loggers are summarized (`LogBudget`); without it, as in a test, every line is
 * written. A trace holds every line in memory a while (`RecentLines`), so one not written can still be followed here.
 */
export function keepHostLog(log: HostLog, options: { budget?: boolean; now?: () => number } = {}): () => void {
  const now = options.now ?? Date.now
  const budgeted = options.budget === true && process.env.MAKO_LOG_ALL !== "1"
  const budget = budgeted ? new LogBudget({ now }) : undefined
  const write = (line: HostLogLine) => log.write(line.level, line.scope, line.message, line.fields)
  const stop = lines.subscribe((said) => {
    const line = { ...said, message: maskWritten(said.message), ...said.fields && { fields: maskedFields(said.fields) } }
    const admitted = budget?.admit(line) ?? { write: true }
    if (admitted.before) write(admitted.before)
    if (admitted.write) write(line)
  })
  // A logger that went quiet still has its summary written once its window ends.
  const timer = budget && setInterval(() => budget.due().forEach(write), 60_000)
  timer?.unref?.()
  return () => {
    stop()
    if (timer) clearInterval(timer)
    budget?.due(true).forEach(write)
  }
}

/** A line's fields with the person's held variables masked in each text (`maskWritten`). */
function maskedFields(fields: HostLogFields): HostLogFields {
  let out: HostLogFields | undefined
  for (const [key, value] of Object.entries(fields)) {
    // Only text can hold a value: a number or flag is the same written out and comes back as it was.
    const written = String(value)
    const masked = maskWritten(written)
    if (masked === written) continue
    out ??= { ...fields }
    out[key] = masked
  }
  return out ?? fields
}

/** Hears every line published from now on, as published; returns what stops hearing them. */
export function followHostLog(listener: (line: HostLogLine) => void): () => void {
  return lines.subscribe(listener)
}

/** Whether anything keeps the log, so a report that would be lost goes to stderr instead. */
export function hostLogKept(): boolean {
  return lines.heard
}

/**
 * Publish `console.warn` and `console.error` as log lines as well, so the
 * one-line diagnostics scattered through the code are kept with the rest.
 * The console belongs to the process, which mirrors it once; returns what
 * puts the console back.
 */
export function mirrorConsole(): () => void {
  const { warn, error } = console
  console.warn = (...args: unknown[]) => {
    warn.apply(console, args)
    say("warn", "console", format(...args))
  }
  console.error = (...args: unknown[]) => {
    error.apply(console, args)
    say("error", "console", format(...args))
  }
  return () => {
    console.warn = warn
    console.error = error
  }
}

/** A process's log: opened at `path`, kept, and fed by the console. A process installs one. */
export function installHostLog(path: string, options: HostLogOptions & { budget?: boolean } = {}): HostLog {
  const { budget, ...opening } = options
  const log = openHostLog(path, opening)
  keepHostLog(log, { ...budget !== undefined && { budget } })
  mirrorConsole()
  return log
}

// Old clients can send free-form correlation values. Keep those on the wire only.
// An explicit ID belongs to a nested call, so never substitute the outer ID when it is invalid.
function requestFields(fields?: HostLogFields): HostLogFields | undefined {
  const explicit = fields?.correlationId
  const id = explicit === undefined ? hostCorrelation() : String(explicit)
  if (id === undefined) return fields
  if (safeCorrelation(id)) return explicit === undefined ? { ...fields, correlationId: id } : fields
  if (explicit === undefined) return fields
  const clean = { ...fields }
  delete clean.correlationId
  return clean
}

/** A line written while a call runs names that call, so one request's lines are found together. */
function say(level: HostLogLevel, scope: string, message: string, fields?: HostLogFields): void {
  if (!lines.heard) return
  lines.publish({ level, scope, message, fields: requestFields(fields) })
}

export function hostLog(scope: string, message: string, fields?: HostLogFields): void {
  say("info", scope, message, fields)
}

export function hostWarn(scope: string, message: string, fields?: HostLogFields): void {
  say("warn", scope, message, fields)
}

export function hostError(scope: string, message: string, fields?: HostLogFields): void {
  say("error", scope, message, fields)
}

/** A Node system error's code (`ECONNRESET`, `EBUSY`), which says why in a word. */
const ErrorCodeSchema = z.lazy(() => z.object({ code: z.string() }).loose())

/**
 * How a traced operation ended, the one word every area uses (`docs/tracing.md`):
 * - `ok`: it did what it was for.
 * - `skipped`: there was nothing to do, or it wasn't its turn (`reason` says which).
 * - `pending`: it started, or waits, and another line says how it ended.
 * - `held`: it can't go on until something else does (a sign-in, a device coming back).
 * - `refused`: something it asked said no.
 * - `failed`: it broke; written as a warning, and never summarized.
 */
export type TraceOutcome = "ok" | "skipped" | "pending" | "held" | "refused" | "failed"

/** The ids a line names, by their kind: what `mako-host trace` finds a Thread's or a device's lines by. */
export type TraceIds = Partial<Record<"thread" | "conversation" | "session" | "device" | "project" | "move" | "apex" | "fin", string>>

export interface TracedOutcome {
  /** The area, the line's scope: `settings-sync`, `cloud-history`, `quiet-sessions`. */
  area: string
  /** What it did, a short verb phrase that is the same every time: `publish inventory`. */
  op: string
  outcome: TraceOutcome
  /** Why, as a slug that is the same every time (`signed-out`, `no-changes`); never text a person or agent wrote. */
  reason?: string
  ids?: TraceIds
  durationMs?: number
  /** The request's, when it isn't the call this runs in (which is said by itself). */
  correlationId?: string
  /** Counts and other facts: numbers, flags and short words, never a value that could be a secret or a message. */
  fields?: HostLogFields
  /** What broke, for `failed`: its message is written scrubbed, its code as the reason when none is given. */
  failure?: FailureBoundary
}

/**
 * One line for how an operation ended, in the shape every area shares:
 * `<area> <op> outcome=… reason=… durationMs=… <ids> correlationId=… <fields>`. A failure is a warning.
 */
export function logOutcome(traced: TracedOutcome): void {
  const { area, op, outcome, reason, ids, durationMs, correlationId, fields, failure } = traced
  const code = failure && ErrorCodeSchema.safeParse(failure.error).data?.code
  say(outcome === "failed" ? "warn" : "info", area, op, {
    outcome,
    ...(reason ?? code) !== undefined && { reason: reason ?? code },
    ...durationMs !== undefined && { durationMs: Math.round(durationMs) },
    ...ids,
    ...correlationId !== undefined && { correlationId },
    ...fields,
    ...failure && { error: errorMessage(failure) },
  })
}

/** An operation being traced: started now, and ended once, by whichever of its outcomes comes. */
export interface TraceOp {
  ok(fields?: HostLogFields): void
  skipped(reason: string, fields?: HostLogFields): void
  held(reason: string, fields?: HostLogFields): void
  refused(reason: string, fields?: HostLogFields): void
  failed(failure: FailureBoundary, fields?: HostLogFields & { reason?: string }): void
}

/**
 * Times an operation and writes its one outcome line when it ends; a second ending is ignored, so a `finally` can
 * end it as failed without a check.
 *
 *   const op = traceOp("quiet-sessions", "publish inventory", { device })
 *   try { … op.ok({ rows: sent }) } catch (error) { op.failed({ error }) }
 */
export function traceOp(area: string, op: string, ids?: TraceIds, now: () => number = Date.now): TraceOp {
  const started = now()
  let ended = false
  const end = (outcome: TraceOutcome, reason: string | undefined, fields?: HostLogFields, failure?: FailureBoundary) => {
    if (ended) return
    ended = true
    logOutcome({ area, op, outcome, ...reason !== undefined && { reason }, ...ids && { ids }, durationMs: now() - started, ...fields && { fields }, ...failure && { failure } })
  }
  return {
    ok: (fields) => end("ok", undefined, fields),
    skipped: (reason, fields) => end("skipped", reason, fields),
    held: (reason, fields) => end("held", reason, fields),
    refused: (reason, fields) => end("refused", reason, fields),
    failed: (failure, fields) => {
      const { reason, ...rest } = fields ?? {}
      end("failed", reason === undefined || reason === null ? undefined : String(reason), rest, failure)
    },
  }
}
