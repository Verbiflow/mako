import type { Agent } from "undici"

/** What undici takes off a server's keep-alive by default (`keepAliveTimeoutThreshold`): room for timers' slop. */
const KEEP_ALIVE_SLACK_MS = 2_000

/**
 * The connections this Mac keeps to the cloud between calls, never reused past the moment the cloud closes them.
 *
 * A server that says how long it keeps an idle connection (`Keep-Alive: timeout=5`) counts from when it sent its
 * answer. This end hears that answer half a round trip later, and a call it puts on the connection reaches the server
 * half a round trip after it's sent. So a kept connection is reusable here for what the server said less a whole round
 * trip, and on a path whose round trip is longer than that, not at all. undici takes off only a fixed margin; on a path
 * 3 s each way to a server that keeps connections 5 s, every call put on a kept connection arrived as the server closed
 * it, and failed. So each pool takes off its margin and the round trip it was made for: the shortest this end has seen
 * from a call going out to its answer, which is never less than the path's (the server's own time is in it too).
 *
 * The first pool is made before any round trip is known, so it's replaced by one made for the first measured, and the
 * measure starts over whenever it's shown wrong (a call on a kept connection heard nothing back: a slower path). The
 * cloud's own gateway says no keep-alive and keeps an idle connection minutes, so there undici's own few seconds stand
 * and this changes nothing; it holds a server that does say, however far off.
 */
export class CloudPool {
  #agent: Agent | undefined
  /** The round trip the pool's margin allows for; undefined for one made before any was measured. */
  #allowsFor: number | undefined
  /** The shortest round trip measured since the pool last started over. */
  #roundTrip: number | undefined

  /** The pool to send on now, made with `make` (undici, loaded when the first call goes) if there's none to keep. */
  dispatcher(make: new (options: { keepAliveTimeoutThreshold: number }) => Agent): Agent {
    if (this.#agent && this.#roundTrip !== undefined && (this.#allowsFor === undefined || this.#roundTrip > this.#allowsFor)) this.#retire()
    if (!this.#agent) {
      this.#allowsFor = this.#roundTrip
      this.#agent = new make({ keepAliveTimeoutThreshold: KEEP_ALIVE_SLACK_MS + (this.#roundTrip ?? 0) })
    }
    return this.#agent
  }

  /** A call was answered `ms` after it went out, on a connection of `agent`. */
  answered(agent: Agent, ms: number): void {
    if (agent !== this.#agent) return
    this.#roundTrip = Math.min(this.#roundTrip ?? ms, ms)
  }

  /**
   * A call went out on a kept connection of `agent` and heard nothing before it closed: the cloud had closed it first,
   * so the round trip this pool allowed for was too short (a slower path). It starts over, measuring again, and the
   * call sent again goes on a new connection.
   */
  closedUnder(agent: Agent): void {
    if (agent !== this.#agent) return
    this.#retire()
    this.#roundTrip = undefined
  }

  /** Every connection dropped at once (after a wake, when the network may have dropped them all), and the measure. */
  reset(): void {
    const stale = this.#agent
    this.#agent = undefined
    this.#allowsFor = this.#roundTrip = undefined
    void stale?.destroy().catch(() => undefined)
  }

  close(): Promise<void> {
    const agent = this.#agent
    this.#agent = undefined
    return agent?.close().catch(() => undefined) ?? Promise.resolve()
  }

  /** Whether any call has been made: a token refresh after a network change goes on a connection of its own then. */
  get used(): boolean {
    return this.#agent !== undefined
  }

  /** Calls already on the pool finish on it; new ones go on its replacement. */
  #retire(): void {
    void this.#agent?.close().catch(() => undefined)
    this.#agent = undefined
  }
}
