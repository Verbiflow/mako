/**
 * A fetch's answer timed in two parts: its headers by a deadline, its body by its progress. One deadline over both
 * failed every read of a large answer on a slow link however steadily its bytes came: a list of a few hundred rows takes
 * longer than any fixed deadline at 64 kbit/s or with seconds of latency, and the same read failed each time it was
 * tried. A body is given as long as it keeps arriving, and fails once nothing of it has come for `stallMs`.
 */
import { ReadableStream } from "node:stream/web"

/** The part of a fetch's response this reads and replaces, as undici gives it. */
export type TimedAnswer = {
  readonly body: ReadableStream | null
}

/** How the body of a timed answer stopped: nothing of it arrived for `stallMs`, after `received` bytes in `elapsedMs`. */
export type AnswerStall = { received: number; elapsedMs: number; stallMs: number }

export type AnswerTiming<R extends TimedAnswer> = {
  /** Aborts the request until its headers arrive, and is not heard after. */
  headersBy: AbortSignal
  /** How long a body may go without a byte arriving while it's read. */
  stallMs: number
  /** The same answer with `body` in place of its own, its status and headers kept. */
  rebuild: (body: ReadableStream<Uint8Array>, from: R) => R
  /** The error a stalled body's reader gets. */
  stalled: (stall: AnswerStall) => Error
  /** The error a body gets that nobody began to read within `stallMs` of its headers, let go so it holds no connection. */
  unread: () => Error
}

/**
 * `send` called with the signal its request must use, and its answer with a body that fails only once it stalls. The
 * stall clock runs only while the body is being read and waits on the network, so a reader slower than the network
 * (writing to a busy disk) never trips it. A body nobody begins to read within `stallMs` of its headers is let go: the
 * reader holds the client's stream, so neither its collection of a dropped answer nor its own body timeout (which
 * waits while the connection is paused) would, and the connection stayed held for as long as the process ran.
 */
export async function timedByProgress<R extends TimedAnswer>(send: (signal: AbortSignal) => Promise<R>, timing: AnswerTiming<R>): Promise<R> {
  const cut = new AbortController()
  const late = () => cut.abort(timing.headersBy.reason)
  if (timing.headersBy.aborted) late()
  else timing.headersBy.addEventListener("abort", late, { once: true })
  let answer: R
  try {
    answer = await send(cut.signal)
  } finally {
    timing.headersBy.removeEventListener("abort", late)
  }
  const source = answer.body
  if (!source) return answer
  const reader = source.getReader()
  const started = performance.now()
  let received = 0
  const unread = setTimeout(() => cut.abort(timing.unread()), timing.stallMs)
  unread.unref()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      clearTimeout(unread)
      const stall = setTimeout(() => cut.abort(timing.stalled({ received, elapsedMs: Math.round(performance.now() - started), stallMs: timing.stallMs })), timing.stallMs)
      try {
        const next = await reader.read()
        if (next.done) controller.close()
        else {
          received += next.value.byteLength
          controller.enqueue(next.value)
        }
      } finally {
        clearTimeout(stall)
      }
    },
    cancel: (reason) => {
      clearTimeout(unread)
      return reader.cancel(reason)
    },
  }, { highWaterMark: 0 })
  return timing.rebuild(body, answer)
}
