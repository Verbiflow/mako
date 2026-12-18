import { THREAD_WATCHED_LEASE_MS } from "../contracts/children.js"

/** A bound on the looks held, so callers naming new clients or conversations can't grow it without end. */
const MAX_LOOKS = 256

/**
 * Who is looking at which Thread now: a window of any client (the desk, the desk in a browser, the phone) that shows a
 * conversation, visible and focused, says so as it starts and again each minute (`THREAD_WATCHED_MS`), and says it
 * stopped when it moves off, blurs or hides. What it said lapses after `THREAD_WATCHED_LEASE_MS`, so a window gone
 * without a word stops counting within that. The same shape as a usage surface's look (`UsageViewers`).
 *
 * An Apex's results that ask nothing go to it at once while someone watches its Thread (`AgentWakes`): the person is
 * waiting there, and holding them for the Fins still at work would make them wait too.
 */
export class ThreadViewers {
  /** Each look, by client and conversation: until when it holds. */
  readonly #looks = new Map<string, { conversation: string; until: number }>()
  readonly #now: () => number
  readonly #started: (conversation: string) => void

  /** `started`: someone began looking at a conversation nobody looked at before. */
  constructor(started: (conversation: string) => void, now: () => number = Date.now) {
    this.#started = started
    this.#now = now
  }

  /** `client`'s window shows `conversation`, visible and focused, or no longer does. */
  set(client: string, conversation: string, watched: boolean): void {
    const key = `${client}\0${conversation}`
    if (!watched) {
      this.#looks.delete(key)
      return
    }
    if (!this.#looks.has(key) && this.#looks.size >= MAX_LOOKS) return
    const was = this.watched(conversation)
    this.#looks.set(key, { conversation, until: this.#now() + THREAD_WATCHED_LEASE_MS })
    if (!was) this.#started(conversation)
  }

  /** Whether anyone looks at `conversation` now, once lapsed looks are let go. */
  watched(conversation: string): boolean {
    return this.until(conversation) !== undefined
  }

  /** The last look's expiry, so the provider's existing idle timer can cover a window lost without a goodbye. */
  until(conversation: string): number | undefined {
    const now = this.#now()
    let until: number | undefined
    for (const [key, look] of this.#looks) {
      if (now >= look.until) this.#looks.delete(key)
      else if (look.conversation === conversation) until = Math.max(until ?? 0, look.until)
    }
    return until
  }
}
