/** How often a running turn is checked for a stall, at most: a stall is minutes, so a few seconds late is nothing. */
export const STALL_CHECK_MS = 5_000

export interface AcpStallHooks {
  /** The turn is open and Mako isn't already recovering it. */
  running(): boolean
  /** Something the turn waits on is under way: a call, a background task, a subagent, a question for the person. */
  busy(): boolean
  /** Nothing happened for `afterMs` while nothing was under way. */
  stalled(silentMs: number): void
  clock?: () => number
}

/**
 * Watches a running turn for a model that stopped answering (`AcpStallRecovery`): the time since the last thing that
 * happened, counted only while nothing the turn waits on is under way, so a ten-minute command or a subagent's work
 * never reads as silence. Armed as a turn runs, and idle otherwise.
 */
export class AcpStallWatch {
  private readonly afterMs: number
  private readonly hooks: AcpStallHooks
  private readonly clock: () => number
  private last: number
  /** A wait the agent announced (a retry it waits out), counted as under way until it's due. */
  private until = 0
  private timer: ReturnType<typeof setInterval> | undefined
  private disposed = false

  constructor(afterMs: number, hooks: AcpStallHooks) {
    this.afterMs = afterMs
    this.hooks = hooks
    this.clock = hooks.clock ?? Date.now
    this.last = this.clock()
  }

  /** The turn is running: silence counts from now. */
  arm(): void {
    if (this.timer || this.disposed) return
    this.last = this.clock()
    this.timer = setInterval(() => this.check(), Math.min(STALL_CHECK_MS, Math.max(250, Math.floor(this.afterMs / 4))))
    this.timer.unref()
  }

  /** Something happened: an update, a file the agent wrote, a subagent's step. */
  progress(): void {
    this.last = this.clock()
  }

  /** The agent said it waits until `at` (host epoch ms) before it asks the model again. */
  waitUntil(at: number): void {
    this.until = Math.max(this.until, at)
  }

  dispose(): void {
    this.disposed = true
    this.stop()
  }

  /** One look at the turn; the timer calls it, and a test with its own clock. */
  check(): void {
    if (!this.hooks.running()) {
      this.stop()
      return
    }
    const now = this.clock()
    // Silence counts from when the last wait ended, not through it.
    if (this.hooks.busy() || now < this.until) {
      this.last = now
      return
    }
    const silent = now - this.last
    if (silent < this.afterMs) return
    this.last = now
    this.hooks.stalled(silent)
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }
}
