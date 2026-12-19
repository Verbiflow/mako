import { HostFailureError, ProviderFailureError, providerTextEvidence } from "../contracts/provider-failure.js"
import { AsyncLocalStorage } from "node:async_hooks"
import type { EventEmitter } from "node:events"
import { stripVTControlCharacters } from "node:util"
import { killedForMemory, MEMORY_KILL } from "./provider-process.js"

/**
 * The deadline on a provider process's startup, measured the way a stall actually
 * shows itself: as silence.
 *
 * A fixed 20-second budget on `session/new` once killed a Grok that answered
 * `initialize` in 150 ms, created its native session, and then produced
 * nothing for 19 seconds while assembling its context; the same budget would
 * also cut off a provider that is visibly still connecting its MCP servers
 * one notification at a time. So the watch resets its deadline whenever the
 * process writes to stdout or stderr, and only a process that has said
 * nothing for `silenceMs` fails the step. A hard `totalMs` cap still bounds
 * a process that keeps chattering without ever answering, and a process that
 * exits fails the step at once with what its stderr said.
 *
 * The error names the step, how long the silence was, what the agent had
 * already finished, and whether the process is still alive, which is the
 * difference between "install is broken" and "retry".
 */
export interface StartupProcess extends EventEmitter {
  readonly exitCode: number | null
  readonly signalCode: NodeJS.Signals | null
  readonly stdout: EventEmitter
  readonly stderr: EventEmitter
}

export interface StartupWatchOptions {
  harness: string
  /** Fail a step once the process has produced nothing for this long. */
  silenceMs?: number
  /** Fail a step that has not finished after this long, whatever it produced. */
  totalMs?: number
  /** The retained stderr tail, for the exit message. */
  stderr?: () => string
  now?: () => number
  /** A clock that stops while the machine sleeps (`performance.now`); with `now` alone, sleep isn't told apart. */
  awake?: () => number
}

export interface StartupStepReport {
  name: string
  ms: number
  outcome: "done" | "silent" | "timed-out" | "exited" | "failed"
}

export const STARTUP_SILENCE_MS = 20_000
export const STARTUP_TOTAL_MS = 120_000

/** A clock a test advances, so a silence deadline fires without waiting it out. Absent, the watch uses the real one. */
export interface StartupClock {
  now(): number
  /** Time the machine was awake; absent, the same as `now`. */
  awake?(): number
  /** Arms a timer and returns what cancels it. The default is `setTimeout`. */
  schedule(ms: number, fn: () => void): () => void
  silenceMs?: number
  totalMs?: number
}

const startupClocks = new AsyncLocalStorage<StartupClock>()

/** Runs `work` where every startup watch takes its clock from `clock` unless the watch was given its own. */
export function withStartupClock<Value>(clock: StartupClock, work: () => Promise<Value>): Promise<Value> {
  return startupClocks.run(clock, work)
}

interface PendingStep {
  name: string
  startedAt: number
  /** `awake` as it began: its total is counted in time the machine was awake. */
  awakeAt: number
  silence: (() => void) | null
  total: (() => void) | null
  reject: (error: Error) => void
}

/** Structured tracing at INFO and below is narration, not a failure reason. */
const TRACE_LINE = /^\d{4}-\d\d-\d\dT\S+\s+(?:TRACE|DEBUG|INFO)\b/

export function stderrDetail(text: string): string {
  const lines = stripVTControlCharacters(text)
    .trim()
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !TRACE_LINE.test(line))
  return (lines[lines.length - 1] ?? "").trim().slice(0, 300)
}

export function exitDescription(code: number | null, signal: NodeJS.Signals | null): string {
  if (signal) return `exited on ${signal}`
  if (code !== null) return `exited with code ${code}`
  return "exited"
}

/**
 * More than this between how far the wall clock and the awake clock moved is a sleep, not a busy loop: both move
 * together however late a timer fires.
 */
const SLEEP_GAP_MS = 5_000

function seconds(ms: number): string {
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`
}

export class ProviderStartupWatch {
  readonly steps: StartupStepReport[] = []
  private readonly harness: string
  private readonly silenceMs: number
  private readonly totalMs: number
  private readonly now: () => number
  private readonly awake: () => number
  private readonly schedule: StartupClock["schedule"]
  private readonly stderrTail: () => string
  private readonly process: StartupProcess
  private lastOutputAt: number
  private lastOutputKind: "stdout" | "stderr" | null = null
  private exit: { code: number | null; signal: NodeJS.Signals | null } | null = null
  private pending: PendingStep | null = null
  private disposed = false

  private readonly onStdout = () => this.observe("stdout")
  private readonly onStderr = () => this.observe("stderr")
  private readonly onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    this.exit = { code, signal }
    const pending = this.pending
    if (!pending) return
    this.settle(pending, "exited")
    pending.reject(
      this.exitFailure(`${this.harness} ${exitDescription(code, signal)} during ${pending.name}${this.stderrLine()}`)
    )
  }

  /** Only the process's stderr tail is provider text; the watch's diagnostic is a host fact. */
  private exitFailure(message: string): Error {
    if (killedForMemory(this.process)) return new HostFailureError(MEMORY_KILL.evidence.kind, `${MEMORY_KILL.message}, ${message}`)
    const detail = stderrDetail(this.stderrTail())
    const evidence = providerTextEvidence(detail)
    return detail && evidence.kind !== "unknown" ? new ProviderFailureError(message, evidence) : new HostFailureError("launch-failed", message)
  }

  constructor(process: StartupProcess, options: StartupWatchOptions) {
    const clock = startupClocks.getStore()
    this.process = process
    this.harness = options.harness
    this.silenceMs = options.silenceMs ?? clock?.silenceMs ?? STARTUP_SILENCE_MS
    this.totalMs = options.totalMs ?? clock?.totalMs ?? STARTUP_TOTAL_MS
    this.now = options.now ?? clock?.now.bind(clock) ?? Date.now
    // A clock given without an awake one is a test's: its time is all awake.
    this.awake = options.awake ?? clock?.awake?.bind(clock) ?? (options.now || clock ? this.now : () => performance.now())
    this.schedule = clock?.schedule.bind(clock) ?? ((ms, fn) => {
      const timer = setTimeout(fn, ms)
      return () => clearTimeout(timer)
    })
    this.stderrTail = options.stderr ?? (() => "")
    this.lastOutputAt = this.now()
    process.stdout.on("data", this.onStdout)
    process.stderr.on("data", this.onStderr)
    process.on("exit", this.onExit)
    if (process.exitCode !== null || process.signalCode !== null)
      this.exit = { code: process.exitCode, signal: process.signalCode }
  }

  /** Run one startup request under the watch. Steps run one at a time. */
  async step<Value>(name: string, work: Promise<Value>): Promise<Value> {
    // A refused step still owns `work`; its rejection must not go unhandled.
    work.catch(() => undefined)
    if (this.pending) throw new HostFailureError("launch-failed", `${this.harness} startup step ${this.pending.name} is still pending`)
    if (this.disposed) throw new HostFailureError("launch-failed", `${this.harness} startup watch was disposed before ${name}`)
    if (this.exit)
      throw this.exitFailure(`${this.harness} ${exitDescription(this.exit.code, this.exit.signal)} before ${name}${this.stderrLine()}`)
    const startedAt = this.now()
    return new Promise<Value>((resolve, reject) => {
      const pending: PendingStep = { name, startedAt, awakeAt: this.awake(), silence: null, total: null, reject }
      this.pending = pending
      this.armSilence()
      const timeUp = () => {
        if (this.pending !== pending) return
        // A machine asleep for part of it gave the process none of that time: what's left of the total is waited still.
        const ran = this.awake() - pending.awakeAt
        if (ran < this.totalMs) {
          pending.total = this.schedule(this.totalMs - ran, timeUp)
          return
        }
        this.settle(pending, "timed-out")
        reject(
          new HostFailureError("launch-stalled",
            `${this.harness} did not finish ${name} within ${seconds(this.totalMs)}${this.describeOutput()}`
          )
        )
      }
      pending.total = this.schedule(this.totalMs, timeUp)
      work.then(
        (value) => {
          if (this.pending !== pending) return
          this.settle(pending, "done")
          resolve(value)
        },
        (error: Error) => {
          if (this.pending !== pending) return
          this.settle(pending, "failed")
          reject(error)
        }
      )
    })
  }

  /** The finished steps, for a log line. */
  summary(): string {
    return this.steps.map((step) => `${step.name} ${step.outcome} ${step.ms}ms`).join(", ")
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const pending = this.pending
    if (pending) {
      this.settle(pending, "failed")
      pending.reject(new HostFailureError("launch-failed", `${this.harness} startup was abandoned during ${pending.name}`))
    }
    this.process.stdout.off("data", this.onStdout)
    this.process.stderr.off("data", this.onStderr)
    this.process.off("exit", this.onExit)
  }

  private observe(kind: "stdout" | "stderr"): void {
    this.lastOutputAt = this.now()
    this.lastOutputKind = kind
    if (this.pending) this.armSilence()
  }

  private armSilence(): void {
    const pending = this.pending
    if (!pending) return
    if (pending.silence) pending.silence()
    const wall = this.now()
    const awake = this.awake()
    pending.silence = this.schedule(this.silenceMs, () => {
      if (this.pending !== pending) return
      // The machine slept inside the window (a Mac's lid closed mid-resume): the process had none of that time to speak,
      // so its silence is counted again from the wake. Counted across it, two Codex resumes failed as 957 s and 1,053 s
      // silent, and their messages waited to go again.
      if (this.now() - wall - (this.awake() - awake) > SLEEP_GAP_MS) {
        this.lastOutputAt = this.now()
        this.armSilence()
        return
      }
      const quiet = this.now() - this.lastOutputAt
      if (quiet < this.silenceMs) {
        this.armSilence()
        return
      }
      this.settle(pending, "silent")
      const finished = this.steps.filter((step) => step.outcome === "done").map((step) => step.name)
      const after = finished.length ? ` after finishing ${finished.join(" and ")}` : ""
      const alive = this.exit ? exitDescription(this.exit.code, this.exit.signal) : "process still running"
      pending.reject(
        new HostFailureError("launch-stalled",
          `${this.harness} produced no output for ${seconds(quiet)} during ${pending.name}${after} (${alive})`
        )
      )
    })
  }

  private settle(pending: PendingStep, outcome: StartupStepReport["outcome"]): void {
    if (pending.silence) pending.silence()
    if (pending.total) pending.total()
    pending.silence = null
    pending.total = null
    this.steps.push({ name: pending.name, ms: Math.max(0, this.now() - pending.startedAt), outcome })
    if (this.pending === pending) this.pending = null
  }

  private describeOutput(): string {
    if (!this.lastOutputKind) return " (it produced no output at all)"
    return ` (its last ${this.lastOutputKind} output was ${seconds(this.now() - this.lastOutputAt)} ago)`
  }

  private stderrLine(): string {
    const detail = stderrDetail(this.stderrTail())
    return detail ? `: ${detail}` : ""
  }
}
