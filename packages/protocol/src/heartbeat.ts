/**
 * The heartbeat of every connection to a gateway, a runtime's or a client's, and the gateway's answer.
 * Both are fixed text, so a gateway can answer without reading the frame or waking whatever holds the
 * connection. Neither reaches a link's reader.
 */
export const PING = '{"type":"ping"}'
export const PONG = '{"type":"pong"}'

/**
 * How far a connection is from what answers it: the shortest round trip it has shown, its opening's and then each
 * ping's answer. A probe asking whether a connection is alive waits its own slack past this. The shortest measures the
 * path's length, not how busy the path or this host was at one moment, which the slack covers. Fixed deadlines sized
 * for a gateway tens of milliseconds away took a healthy connection on a path seconds long (a satellite, a phone on a
 * weak signal, a congested link) for a dead one, and every replacement cut off what was under way on it: a read that
 * needs a round trip or two never finished, and a watcher never opened a conversation.
 */
export class AnswerTime {
  #ms: number | undefined
  /** When each ping still out was sent, oldest first: a connection answers its pings in order. */
  readonly #pinged: number[] = []

  /** The connection opened `ms` after it was asked to: its first round trip, the most it can be until a ping's answer. */
  opened(ms: number): void {
    this.#least(ms)
  }

  /** A ping goes out now. */
  pinged(at = Date.now()): void {
    this.#pinged.push(at)
  }

  /** A pong arrived: it answers the oldest ping still out, and measures the round trip since that was sent. */
  answered(at = Date.now()): void {
    const sent = this.#pinged.shift()
    if (sent !== undefined) this.#least(at - sent)
  }

  /** How long a ping sent now has to be answered: `slackMs` past this connection's shortest round trip. */
  within(slackMs: number): number {
    return slackMs + (this.#ms ?? 0)
  }

  #least(ms: number): void {
    this.#ms = this.#ms === undefined ? ms : Math.min(this.#ms, ms)
  }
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
