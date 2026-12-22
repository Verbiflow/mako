import type { MachineSleep } from "@mako/host/base/machine-sleep"

/**
 * A machine whose time a test moves by hand, awake and asleep, in either of the two ways a host's clocks take a sleep:
 * - `stops`: the monotonic clock, and every timer with it, stops in a sleep (Linux): a timer set before one fires as
 *   long after the wake as it had left;
 * - `runs-on`: they run on through it (a Mac, Node 24): a timer that came due while asleep fires as the machine wakes.
 * The wall clock runs on through a sleep on both, and nothing fires while the machine sleeps. Only a Mac keeps a
 * record of its last sleep (`lastSleep`).
 */
export type SleepingClocks = "stops" | "runs-on"

interface Timer {
  due: number
  run: () => void
  every?: number
}

export class SleepingMachine {
  wall = 1_700_000_000_000
  /** What the machine's timers count: its monotonic clock. */
  monotonic = 0
  #record: MachineSleep | undefined
  readonly #timers = new Set<Timer>()

  constructor(readonly clocks: SleepingClocks) {}

  readonly now = (): number => this.wall

  /** A `setTimeout` on this machine; answers what cancels it. */
  readonly schedule = (ms: number, run: () => void): (() => void) => {
    const timer: Timer = { due: this.monotonic + ms, run }
    this.#timers.add(timer)
    return () => this.#timers.delete(timer)
  }

  /** A `setInterval` on this machine; answers what stops it. */
  readonly every = (ms: number, run: () => void): (() => void) => {
    const timer: Timer = { due: this.monotonic + ms, run, every: ms }
    this.#timers.add(timer)
    return () => this.#timers.delete(timer)
  }

  /** The system's record of its last sleep, as a Mac keeps it; none on the other. */
  readonly lastSleep = async (): Promise<MachineSleep | undefined> => (this.clocks === "runs-on" ? this.#record : undefined)

  /** Runs `ms` awake, firing each timer as it comes due. */
  awake(ms: number): void {
    const until = this.monotonic + ms
    for (let next = this.#next(); next && next.due <= until; next = this.#next()) {
      this.wall += next.due - this.monotonic
      this.monotonic = next.due
      this.#fire(next)
    }
    this.wall += until - this.monotonic
    this.monotonic = until
  }

  /** Sleeps `ms`, then wakes, where every timer that came due meanwhile fires (once, an interval too). */
  sleep(ms: number): void {
    this.#record = { sleptAt: this.wall, wokeAt: this.wall + ms }
    this.wall += ms
    if (this.clocks === "stops") return
    this.monotonic += ms
    for (const timer of [...this.#timers].filter((each) => each.due <= this.monotonic).sort((a, b) => a.due - b.due)) {
      if (!this.#timers.has(timer)) continue
      this.#fire(timer)
    }
  }

  #next(): Timer | undefined {
    let next: Timer | undefined
    for (const timer of this.#timers) if (!next || timer.due < next.due) next = timer
    return next
  }

  #fire(timer: Timer): void {
    if (timer.every === undefined) this.#timers.delete(timer)
    else timer.due = this.monotonic + timer.every
    timer.run()
  }
}
