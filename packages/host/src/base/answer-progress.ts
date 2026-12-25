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

/**
 * How the body of a timed answer stopped, after `received` bytes in `elapsedMs`: `silent`, nothing of it arrived for
 * `stallMs`; `slow`, its bytes came, but slower than the slowest a body is given (`AnswerTiming.slowest`).
 */
export type AnswerStall = { kind: "silent" | "slow"; received: number; elapsedMs: number; stallMs: number }

export type AnswerTiming<R extends TimedAnswer> = {
  /** Aborts the request until its headers arrive, and is not heard after. */
  headersBy: AbortSignal
  /** How long a body may go without a byte arriving while it's read. */
  stallMs: number
  /**
   * The slowest a body is read at: while it's read, its time waiting on the network may reach `graceMs` and as long
   * again as its bytes so far take at `bytesPerSecond`. A server trickling a byte at a time, each within `stallMs`,
   * fails within about `graceMs`; a slow link moving thousands of bytes a second earns more time than it uses.
   */
  slowest: { graceMs: number; bytesPerSecond: number }
  /** The same answer with `body` in place of its own, its status and headers kept. */
  rebuild: (body: ReadableStream<Uint8Array>, from: R) => R
  /** The error a stalled body's reader gets. */
  stalled: (stall: AnswerStall) => Error
  /** The error a body gets that nobody began to read within `stallMs` of its headers, let go so it holds no connection. */
  unread: () => Error
  /** Told once, as the body ends, how: read whole, stalled, let go unread, cancelled by its reader, or failed otherwise. */
  ended?: (end: AnswerEnd) => void
}

/** How a timed answer's body ended, after `received` bytes `elapsedMs` from its headers; a stall says its kind. */
export type AnswerEnd = { how: "done" | "unread" | "cancelled" | "failed"; received: number; elapsedMs: number } | { how: "stalled"; stall: AnswerStall["kind"]; received: number; elapsedMs: number }

/**
 * `send` called with the signal its request must use, and its answer with a body that fails only once it stalls or
 * falls below the slowest it's given. Both clocks run only while the body is being read and waits on the network, so
 * a reader slower than the network (writing to a busy disk) never trips them. A body nobody begins to read within
 * `stallMs` of its headers is let go: the reader holds the client's stream, so neither its collection of a dropped
 * answer nor its own body timeout (which waits while the connection is paused) would, and the connection stayed held
 * for as long as the process ran.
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
  let waited = 0
  let ended = false
  const end = (how: Exclude<AnswerEnd["how"], "stalled"> | AnswerStall["kind"]) => {
    if (ended) return
    ended = true
    const elapsedMs = Math.round(performance.now() - started)
    timing.ended?.(how === "silent" || how === "slow" ? { how: "stalled", stall: how, received, elapsedMs } : { how, received, elapsedMs })
  }
  const unread = setTimeout(() => {
    end("unread")
    cut.abort(timing.unread())
  }, timing.stallMs)
  unread.unref()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      clearTimeout(unread)
      const earned = timing.slowest.graceMs + (received * 1000) / timing.slowest.bytesPerSecond - waited
      const kind = earned < timing.stallMs ? "slow" : "silent"
      const stall = setTimeout(() => {
        end(kind)
        cut.abort(timing.stalled({ kind, received, elapsedMs: Math.round(performance.now() - started), stallMs: timing.stallMs }))
      }, Math.max(0, Math.min(timing.stallMs, earned)))
      const asked = performance.now()
      try {
        const next = await reader.read()
        if (next.done) {
          end("done")
          controller.close()
        } else {
          received += next.value.byteLength
          controller.enqueue(next.value)
        }
      } catch (error) {
        end("failed")
        throw error
      } finally {
        clearTimeout(stall)
        waited += performance.now() - asked
      }
    },
    cancel: (reason) => {
      clearTimeout(unread)
      end("cancelled")
      return reader.cancel(reason)
    },
  }, { highWaterMark: 0 })
  return timing.rebuild(body, answer)
}
