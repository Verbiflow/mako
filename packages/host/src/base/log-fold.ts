/** How long the same line is folded into one, its repeats counted. */
export const LOG_FOLD_MS = 60_000

/**
 * The same line said once a window at most, with how many times it came meanwhile: a failure that comes back at every
 * try (a call a window retries, a look at a daemon that doesn't answer) is one line a minute, not one a try.
 */
export class LogFold {
  readonly #seen = new Map<string, { at: number; repeats: number }>()
  readonly #windowMs: number
  readonly #now: () => number

  constructor(now: () => number = Date.now, windowMs = LOG_FOLD_MS) {
    this.#now = now
    this.#windowMs = windowMs
  }

  /**
   * Whether the line `key` names is said now, and the repeats folded into it since it was last said (0 the first
   * time); null when it's folded into the next.
   */
  say(key: string): { repeats: number } | null {
    const now = this.#now()
    const seen = this.#seen.get(key)
    if (seen && now - seen.at < this.#windowMs) {
      seen.repeats += 1
      return null
    }
    // Bounded: a host up for weeks meets a few hundred distinct lines at most.
    if (this.#seen.size > 500) this.#seen.clear()
    this.#seen.set(key, { at: now, repeats: 0 })
    return { repeats: seen?.repeats ?? 0 }
  }
}
