/**
 * The heartbeat of every connection to a gateway, a runtime's or a client's, and the gateway's answer.
 * Both are fixed text, so a gateway can answer without reading the frame or waking whatever holds the
 * connection. Neither reaches a link's reader.
 */
export const PING = '{"type":"ping"}'
export const PONG = '{"type":"pong"}'

/**
 * The most a connection's round trip is taken to be. A probe exists to find a dead connection in seconds, rather than
 * at the minute a silent one is given, so it never waits more than this past its slack, whatever one sample said. A
 * ping answered later than this measured a pause (the process stalled, or a platform's clock counted a sleep), not the
 * path, and counts for nothing. It is past the slowest path anything here must work over, a round trip of several
 * seconds.
 */
const ROUND_TRIP_MOST_MS = 10_000

/**
 * The round trips a dial takes: one each for TCP, TLS and the upgrade. A connection still opening has had nothing
 * asked of it, and its opening is its answer, but one not open after these, `DIAL_EXTRA_MS` and its slack won't open: a
 * path that died between TLS and the upgrade's answer leaves a socket opening for minutes. Measured through a proxy
 * that delays each way, a dial took 223 ms at a 50 ms round trip, 4.5 s at 1.5 s and 9.0 s at 3 s.
 */
const DIAL_ROUND_TRIPS = 3

/**
 * What a dial can cost besides its round trips, which no pong pays: a lost SYN or TLS record waits TCP's first
 * retransmission timeout, a second (RFC 6298); a name looked up afresh after a network change waits on the resolver,
 * which retries after about a second; and the gateway's own work for the upgrade (its credential, the hop to the
 * object that serves the endpoint) can take most of a second when that object starts cold.
 */
const DIAL_EXTRA_MS = 3_000

/** A connection's round trip last measured longer ago than this, two missed heartbeats, may describe another path. */
const SHOWN_FRESH_MS = 60_000

/**
 * Whether a round trip this long measured the path, not a pause: one at `ROUND_TRIP_MOST_MS` or past it counts for
 * nothing. Shared with what else times a round trip to the same place (a desktop's token requests).
 */
export function measuresPath(ms: number): boolean {
  return ms < ROUND_TRIP_MOST_MS
}

/** Whether a measure taken at `at` still stands for the path at `now`: for two heartbeats (`SHOWN_FRESH_MS`). */
export function standsAt(at: number, now: number): boolean {
  return now - at <= SHOWN_FRESH_MS
}

/**
 * How far a connection is from what answers it, and how much that varies: until its first pong, the time it took to
 * open (a dial takes a round trip or more, so it bounds one); from then on, a smoothed round trip and its variation
 * over each ping's answer, the way TCP times its retransmissions (RFC 6298). A probe asking whether a connection is
 * alive waits its own slack past this. It follows the path as it gets slower or faster: a phone moving to a weak
 * signal keeps its connection and its later pongs come later. Fixed deadlines sized for a gateway tens of milliseconds
 * away took a healthy connection on a path seconds long for a dead one, and every replacement cut off what was under
 * way on it: a read that needs a round trip or two never finished, and a watcher never opened a conversation. Times
 * are read from a monotonic clock, so a wall clock set back never measures a round trip below nothing.
 */
export class AnswerTime {
  readonly #now: () => number
  #dialed: number | undefined
  #opening: number | undefined
  #smoothed: number | undefined
  #variation = 0
  /** When the round trip was last measured: the opening, or an answer. */
  #measured: number | undefined
  /** When the path may have changed, until an answer to a ping sent since then measures it. */
  #restarted: number | undefined
  /** When each ping still out was sent, oldest first: a connection answers its pings in order. */
  readonly #pinged: number[] = []

  constructor(now: () => number = () => performance.now()) {
    this.#now = now
  }

  /** The connection is being opened now. */
  dialed(): void {
    this.#dialed = this.#now()
  }

  /** The connection opened: how long that took bounds its round trip until a ping's answer measures it. */
  opened(): void {
    if (this.#dialed === undefined) return
    this.#opening = this.#now() - this.#dialed
    this.#measured = this.#now()
    this.#dialed = undefined
  }

  /** How long the connection has been opening, while it still is. */
  opening(): number | undefined {
    return this.#dialed === undefined ? undefined : this.#now() - this.#dialed
  }

  /**
   * The network changed or the machine woke: what was measured may describe a path this connection no longer takes.
   * The answer to the next ping sent from now measures the round trip afresh; until then, deadlines run past the last
   * estimate. An answer to a ping sent before measures the old path, or the pause, and counts for nothing.
   */
  restart(): void {
    this.#restarted = this.#now()
  }

  /** A ping goes out now. */
  pinged(): void {
    this.#pinged.push(this.#now())
  }

  /** A pong arrived: it answers the oldest ping still out, and measures the round trip since that was sent. */
  answered(): void {
    const sent = this.#pinged.shift()
    if (sent === undefined) return
    const ms = this.#now() - sent
    if (!measuresPath(ms)) return
    if (this.#restarted !== undefined && sent < this.#restarted) return
    this.#measured = this.#now()
    if (this.#smoothed === undefined || this.#restarted !== undefined) {
      this.#restarted = undefined
      this.#smoothed = ms
      this.#variation = ms / 2
      return
    }
    this.#variation = 0.75 * this.#variation + 0.25 * Math.abs(this.#smoothed - ms)
    this.#smoothed = 0.875 * this.#smoothed + 0.125 * ms
  }

  /** The connection's round trip and its variation, as far as it has shown them. */
  roundTrip(): number | undefined {
    const ms = this.#smoothed === undefined ? this.#opening : this.#smoothed + 4 * this.#variation
    return ms === undefined ? undefined : Math.min(ms, ROUND_TRIP_MOST_MS)
  }

  /**
   * The round trip as it stands for the path now, for timing another connection's dial to the same place: none while a
   * restart waits for its answer, once the last measure is two heartbeats old, or when it was taken before `since` (on
   * this clock), as a dial that outlasted what it gave says it no longer describes the path.
   */
  current(since?: number): number | undefined {
    if (this.#restarted !== undefined || this.#measured === undefined || !standsAt(this.#measured, this.#now())) return undefined
    if (since !== undefined && this.#measured < since) return undefined
    return this.roundTrip()
  }

  /** How long a ping sent now has to be answered: `slackMs` past this connection's round trip and its variation. */
  within(slackMs: number): number {
    return slackMs + (this.roundTrip() ?? 0)
  }
}

/** The longest any connection's `within(slackMs)` can be: `slackMs` past the most a round trip is taken to be. */
export function mostWithin(slackMs: number): number {
  return slackMs + ROUND_TRIP_MOST_MS
}

/**
 * How long a connection may take to open: `slackMs` and what a dial costs besides past its round trips, each
 * `roundTripMs` (what another connection or request to the same place has shown), or the most a round trip is taken to
 * be when nothing there has shown one.
 */
export function openingWithin(slackMs: number, roundTripMs: number | undefined): number {
  return slackMs + DIAL_EXTRA_MS + DIAL_ROUND_TRIPS * Math.min(roundTripMs ?? ROUND_TRIP_MOST_MS, ROUND_TRIP_MOST_MS)
}

/**
 * How long a connection to the same place may take to be ready for a request: TCP's and TLS's round trips, each
 * `roundTripMs` (or the most a round trip is taken to be when nothing has shown one), and what a dial costs besides.
 * An HTTP request's wait for its answer starts once it went out on a connection, so a new one on a slow path isn't
 * charged for its handshakes.
 */
export function connectingWithin(roundTripMs: number | undefined): number {
  return DIAL_EXTRA_MS + (DIAL_ROUND_TRIPS - 1) * Math.min(roundTripMs ?? ROUND_TRIP_MOST_MS, ROUND_TRIP_MOST_MS)
}

/** What a heartbeat needs of a socket: to send on it, and to hear what comes back. */
export interface HeartbeatSocket {
  send(data: string): void
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void
}

const answerTimes = new WeakMap<HeartbeatSocket, AnswerTime>()

/**
 * `socket`'s answer time, kept with the socket rather than with any one of its users: a runtime's link and the link
 * that keeps its connection both ping it, and the gateway answers every ping in order. Made at the first ask, it hears
 * each pong from then on.
 */
export function answerTime(socket: HeartbeatSocket): AnswerTime {
  const kept = answerTimes.get(socket)
  if (kept) return kept
  const made = new AnswerTime()
  socket.addEventListener("message", (event) => {
    if (event.data === PONG) made.answered()
  })
  answerTimes.set(socket, made)
  return made
}

/** A ping on `socket`, counted so the pong that answers it measures its round trip. Every ping goes out here. */
export function sendPing(socket: HeartbeatSocket): void {
  answerTime(socket).pinged()
  socket.send(PING)
}
