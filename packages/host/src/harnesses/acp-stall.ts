/** How often a running turn is checked for a stall, at most: a stall is minutes, so a few seconds late is nothing. */
export const STALL_CHECK_MS = 5_000
/**
 * How late a check may come before the gap is read as the Mac asleep, not the model silent: a timer that fired this
 * much after it was due didn't run, and neither did the agent's process nor the model's stream it waits on.
 */
export const SLEEP_GAP_MS = 10_000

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
  private readonly every: number
  /** When the timer last fired, to tell a check that came late (the Mac slept) from one on time. */
  private ticked: number | undefined
  private disposed = false

  constructor(afterMs: number, hooks: AcpStallHooks) {
    this.afterMs = afterMs
    this.hooks = hooks
    this.clock = hooks.clock ?? Date.now
    this.last = this.clock()
    this.every = Math.min(STALL_CHECK_MS, Math.max(250, Math.floor(afterMs / 4)))
  }

  /** The turn is running: silence counts from now. */
  arm(): void {
    if (this.timer || this.disposed) return
    this.last = this.clock()
    this.ticked = this.last
    this.timer = setInterval(() => this.tick(), this.every)
    this.timer.unref()
  }

  /**
   * The timer fired. One that fired long after it was due slept with the Mac: the time asleep isn't silence, so a Mac
   * that wakes doesn't cancel and resend a turn whose model was never given the chance to answer (t3code 990f31cac2).
   */
  tick(): void {
    const now = this.clock()
    const slept = this.ticked === undefined ? 0 : now - this.ticked - this.every
    this.ticked = now
    if (slept > SLEEP_GAP_MS) this.last = Math.min(now, this.last + slept)
    this.check()
  }

  /** Something happened: an update, a file the agent wrote, a subagent's step, a message the person sent into the turn. */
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

  /** One look at the turn; the timer calls it through `tick`, and a test with its own clock. */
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
    this.ticked = undefined
  }
}
