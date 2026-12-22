/**
 * Time the machine was awake, told apart from time it slept.
 *
 * The host's monotonic clock doesn't stop in a sleep on a Mac: measured on Node 24 and on the app's own runtime, after
 * eighteen hours asleep since boot, `process.hrtime` still read the wall time since boot to within seconds. A
 * `setTimeout` therefore counts sleep too. A Mac asleep on battery wakes for a few seconds every quarter hour
 * (DarkWake), so a twenty-minute limit set as one timer fired after well under a minute of real work: four automatic
 * update builds in a row failed as "a step took longer than its limit" that way.
 *
 * Timers don't fire while the machine sleeps, so a clock that ticks reads a sleep as a gap between two ticks far longer
 * than a tick: that stretch counts as asleep, and the rest as awake. A process paused (SIGSTOP) or an event loop held
 * longer than `gapMs` reads as asleep too; in either case the work being timed couldn't be told to stop meanwhile.
 */

export interface AwakeClockOptions {
  /** How often it ticks. */
  tickMs?: number
  /** A gap between two ticks this much longer than a tick is a sleep. */
  gapMs?: number
  /** The wall clock; a test's moves by hand. */
  now?: () => number
  /** Calls `tick` every `ms` and answers what stops it; the default is an unref'd `setInterval`. */
  every?: (ms: number, tick: () => void) => () => void
}

export const AWAKE_TICK_MS = 1_000
/** The same gap the host's wake watch reads as a sleep (`watchWake`). */
export const SLEEP_GAP_MS = 30_000

const interval = (ms: number, tick: () => void): (() => void) => {
  const timer = setInterval(tick, ms)
  timer.unref()
  return () => clearInterval(timer)
}

export class AwakeClock {
  readonly #tickMs: number
  readonly #gapMs: number
  readonly #now: () => number
  readonly #stopTicking: () => void
  #last: number
  #awake = 0
  #slept = 0
  #woke = 0
  #due: { ms: number; fire: () => void } | null = null
  #stopped = false

  constructor({ tickMs = AWAKE_TICK_MS, gapMs = SLEEP_GAP_MS, now = Date.now, every = interval }: AwakeClockOptions = {}) {
    this.#tickMs = tickMs
    this.#gapMs = gapMs
    this.#now = now
    this.#last = now()
    this.#stopTicking = every(tickMs, () => this.#tick())
  }

  /** How long the machine has been awake since the clock started. */
  get awakeMs(): number {
    this.#advance()
    return this.#awake
  }

  /** How long it slept since the clock started. */
  get sleptMs(): number {
    this.#advance()
    return this.#slept
  }

  /** `awakeMs` as the machine last woke from a sleep it noticed; 0 while it hasn't slept. */
  get wokeAtMs(): number {
    this.#advance()
    return this.#woke
  }

  /** Calls `fire` once, when the machine has been awake `ms` since the clock started. */
  after(ms: number, fire: () => void): void {
    this.#due = { ms, fire }
    this.#tick()
  }

  stop(): void {
    this.#stopped = true
    this.#due = null
    this.#stopTicking()
  }

  #advance(): void {
    const at = this.#now()
    const gap = at - this.#last
    this.#last = at
    if (gap <= 0) return
    if (gap > this.#tickMs + this.#gapMs) {
      // A tick's worth of it was awake: the one that was due before the machine slept.
      this.#awake += this.#tickMs
      this.#slept += gap - this.#tickMs
      this.#woke = this.#awake
    } else this.#awake += gap
  }

  #tick(): void {
    if (this.#stopped) return
    this.#advance()
    const due = this.#due
    if (!due || this.#awake < due.ms) return
    this.#due = null
    due.fire()
  }
}

/**
 * Calls `fire` once the machine has been awake `ms`; answers what stops it. A command's limit of a minute or more
 * counts this way (`hostExecFile`): an install or a setup step given minutes was stopped as the Mac woke, having
 * barely run. A shorter limit stays a plain timer, as a sleep rarely lands inside one and every probe would tick.
 */
export function afterAwake(ms: number, fire: () => void, options?: AwakeClockOptions): () => void {
  const clock = new AwakeClock(options)
  clock.after(ms, fire)
  return () => clock.stop()
}
