import type { RecordsLink } from "./record-sync.js"

/** How long a call waits for the host to answer a link it asked to renew; past it the call goes with what it holds. */
export const LINK_RENEWED_WITHIN_MS = 10_000

/**
 * A records link as the catalog's process holds it, renewed in place. Its token is the host's, which only the host
 * can renew: a call asks for its header here (`authorization`), and a link due by the `renewAt` the host measured
 * (`renewAtMs`) is asked of the host again (`ask`, which the daemon says as a `link-due` event) and waited for. A call
 * the gateway refused with a 401 asks once more (`renew`) and goes again with what comes. Before, the daemon pushed
 * with whatever token the host last gave it: a host too busy to send the next one left six Fins' Sessions "not synced"
 * on "The connection token has expired".
 */
export class LinkCredential {
  #current: RecordsLink
  readonly #ask: (() => void) | undefined
  readonly #now: () => number
  readonly #withinMs: number
  /** Calls waiting for a renewed link, and when the ask they wait on was made. */
  #waiting: { since: number; done: Promise<void>; resolve: () => void } | undefined

  /** `withinMs`: how long a call waits for the host's answer, `LINK_RENEWED_WITHIN_MS` but in a test. */
  constructor(link: RecordsLink, ask?: () => void, now: () => number = Date.now, withinMs = LINK_RENEWED_WITHIN_MS) {
    this.#current = link
    this.#ask = ask
    this.#now = now
    this.#withinMs = withinMs
  }

  get current(): RecordsLink {
    return this.#current
  }

  /** The host's link, renewed or not: a new token answers whoever waits for one. */
  set current(link: RecordsLink) {
    const renewed = link.authorization !== this.#current.authorization
    this.#current = link
    if (renewed) this.#answered()
  }

  /** The header a call carries: the link's own, once a renewal it's due for has come or been waited out. */
  async authorization(): Promise<string> {
    const { renewAt } = this.#current
    if (renewAt !== undefined && renewAt <= this.#now()) await this.#renewal()
    return this.#current.authorization
  }

  /** The gateway refused the link's token: asks the host for another and waits for it. */
  async renew(): Promise<void> {
    await this.#renewal()
  }

  /**
   * The wait for the host's next link. One older than `withinMs` by the clock is over, whether or not its
   * timer has fired: its calls go on with what they hold, and the call that found it asks again. Each timer ends only
   * its own wait. Before, the next call's wait took the old one's place unanswered, and the old timer answered the new
   * one: a push that asked just before the Mac slept, the first call on waking coming from a look before that timer,
   * waited forever, and its Session's reading copy stayed hours behind (2026-12-02).
   */
  #renewal(): Promise<void> {
    if (!this.#ask) return Promise.resolve()
    const now = this.#now()
    const before = this.#waiting
    if (before && now - before.since < this.#withinMs) return before.done
    before?.resolve()
    let settle = () => {}
    const done = new Promise<void>((resolve) => (settle = resolve))
    const waiting = { since: now, done, resolve: () => {
      clearTimeout(timer)
      if (this.#waiting === waiting) this.#waiting = undefined
      settle()
    } }
    const timer = setTimeout(waiting.resolve, this.#withinMs)
    timer.unref?.()
    this.#waiting = waiting
    this.#ask()
    return done
  }

  #answered(): void {
    this.#waiting?.resolve()
  }
}
