/** Answers kept at once; a person typing makes one per pause, and the oldest go first. */
const MAX_ENTRIES = 64

interface Entry<TValue> {
  /** When the answer settled; undefined while it is in flight, which every caller shares. */
  settledAt?: number
  value: Promise<TValue>
}

/**
 * A search's answers by key, each kept for `ttlMs` after it settled and shared while in flight. A failure is never
 * kept. Nothing here polls: an entry expires when it is next read. The `#` menu's pull request and issue searches each
 * keep one.
 */
export class AnswerCache<TValue> {
  readonly #entries = new Map<string, Entry<TValue>>()
  readonly #now: () => number

  constructor(now: () => number) {
    this.#now = now
  }

  get(key: string, ttlMs: number, load: () => Promise<TValue>): Promise<TValue> {
    const now = this.#now()
    for (const [held, entry] of this.#entries) {
      if (entry.settledAt !== undefined && now - entry.settledAt >= ttlMs) this.#entries.delete(held)
    }
    const held = this.#entries.get(key)
    if (held) return held.value
    const entry: Entry<TValue> = {
      value: load().then(
        (value) => {
          entry.settledAt = this.#now()
          return value
        },
        (cause: unknown) => {
          if (this.#entries.get(key) === entry) this.#entries.delete(key)
          throw cause
        }
      ),
    }
    this.#entries.set(key, entry)
    while (this.#entries.size > MAX_ENTRIES) {
      const oldest = this.#entries.keys().next().value
      if (oldest === undefined) break
      this.#entries.delete(oldest)
    }
    return entry.value
  }
}
