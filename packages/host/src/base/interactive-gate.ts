import { AsyncLocalStorage } from "node:async_hooks"

/**
 * A call younger than this holds background work back. One open longer (a call that waits on an agent, a stream) is no
 * longer a person waiting on the loop for an answer, and background work goes on beside it.
 */
const CALL_FIRST_MS = 1_000
/**
 * The longest one wait lets a person's calls go first: past it background work runs a slice whatever is open, so a
 * stream of calls slows it but never stops it.
 */
const WAIT_MAX_MS = 1_000

/** What runs as background work (`asBackground`), through every await and whatever it starts. */
const backgroundWork = new AsyncLocalStorage<true>()

/**
 * Runs `work` as background work: the host's jobs, and the sweeps that keep timers of their own. Between two of its
 * slices (`inSlices`, `sliceTurn`) it waits for a person's calls (`InteractiveGate.turn`).
 */
export function asBackground<Result>(work: () => Result): Result {
  return backgroundWork.run(true, work)
}

/** Whether the running code is background work's (`asBackground`). */
export function inBackground(): boolean {
  return backgroundWork.getStore() === true
}

/**
 * Calls a person waits on (a window's live read, any other desk call, an agent's tool call) go before the host's
 * background work. A background job, once running, had nothing make it yield: its slices (`inSlices`) took a turn of
 * the loop each, the same as a live read's, and on 2026-12-20 an hourly job ran 95% of the host's thread for two
 * minutes while windows' reads queued behind it. Background work is what runs inside `asBackground`; between two of its
 * slices it waits (`turn`) while a call is open, so the call's reads and replies run in between without sharing the
 * thread with it.
 */
export class InteractiveGate {
  readonly #open = new Map<symbol, number>()
  #waiters: Array<() => void> = []
  #expiry: ReturnType<typeof setTimeout> | undefined

  /**
   * A person's call, from when it arrives until it's answered: the returned function ends it. A call that background
   * work makes for itself is background work, and holds nothing back.
   */
  enter(): () => void {
    if (inBackground()) return () => {}
    const key = Symbol("call")
    this.#open.set(key, performance.now())
    this.#armExpiry()
    return () => {
      if (this.#open.delete(key)) this.#settle()
    }
  }

  /** Whether a call younger than `CALL_FIRST_MS` is open. */
  get busy(): boolean {
    return this.#oldestYoung() !== undefined
  }

  /**
   * For background work between two slices: resolves once no young call is open, or after `WAIT_MAX_MS`; undefined
   * (go on now) for work that isn't background or when nothing is open.
   */
  turn(): Promise<void> | undefined {
    if (!inBackground() || !this.busy) return undefined
    return new Promise<void>((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(cap)
        resolve()
      }
      const cap = setTimeout(finish, WAIT_MAX_MS)
      cap.unref()
      this.#waiters.push(finish)
    })
  }

  /** The time the oldest call still young opened; undefined when none is. */
  #oldestYoung(): number | undefined {
    const now = performance.now()
    let oldest: number | undefined
    for (const since of this.#open.values()) if (now - since < CALL_FIRST_MS && (oldest === undefined || since < oldest)) oldest = since
    return oldest
  }

  /** A call ended or grew old: background work waiting goes on once no young call is open. */
  #settle(): void {
    if (this.busy) return this.#armExpiry()
    clearTimeout(this.#expiry)
    this.#expiry = undefined
    // Calls open past their youth hold nothing: forgetting them keeps the map to what's young.
    for (const [key, since] of this.#open) if (performance.now() - since >= CALL_FIRST_MS) this.#open.delete(key)
    const waiters = this.#waiters
    this.#waiters = []
    for (const resume of waiters) resume()
  }

  /** Wakes `#settle` when the oldest young call grows old, as no call ending would. */
  #armExpiry(): void {
    const oldest = this.#oldestYoung()
    clearTimeout(this.#expiry)
    this.#expiry = undefined
    if (oldest === undefined) return
    this.#expiry = setTimeout(() => this.#settle(), Math.max(1, oldest + CALL_FIRST_MS - performance.now()))
    this.#expiry.unref()
  }
}
