import { createHash } from "node:crypto"
import { z } from "zod"
import { safeCorrelation } from "../contracts/correlation.js"
import { hostWarn } from "../base/host-log.js"

/** A call about one thing names it first, and a read says its kind second. */
const NamedCall = z.lazy(() => z.tuple([z.string()]).rest(z.unknown()))
const ReadKind = z.lazy(() => z.object({ kind: z.string() }))

/**
 * A client making the same call, arguments and all, over and over: a window stuck rereading one conversation is named
 * here by method and count, instead of showing only as its effects in other scopes' lines. Reading one page
 * after another is no repeat, since each names its own cursor. Said once a minute while it lasts.
 */
export class RepeatedCalls {
  readonly #calls = new Map<string, { count: number; since: number; said: number }>()
  readonly #window: number
  readonly #limit: number

  constructor(options: { windowMs?: number; limit?: number } = {}) {
    this.#window = options.windowMs ?? 10_000
    this.#limit = options.limit ?? 40
  }

  note(client: string, channel: string, args: readonly unknown[], correlationId?: string, now = Date.now()): void {
    const named = NamedCall.safeParse(args)
    if (!named.success || channel === "mako:live-read" && ReadKind.safeParse(named.data[1]).data?.kind === "part") return
    const key = `${client}\n${channel}\n${createHash("sha256").update(JSON.stringify(args)).digest("base64")}`
    const held = this.#calls.get(key)
    const calls = held && now - held.since <= this.#window ? held : { count: 0, since: now, said: held?.said ?? -Infinity }
    calls.count++
    this.#calls.delete(key)
    this.#calls.set(key, calls)
    if (calls.count === this.#limit && now - calls.said >= 60_000) {
      calls.said = now
      hostWarn("rpc", "a client keeps making the same call", {
        channel, calls: calls.count, seconds: Math.max(1, Math.round((now - calls.since) / 1000)),
        ...safeCorrelation(correlationId) && { correlationId },
      })
    }
    if (this.#calls.size > 512) this.#calls.delete(this.#calls.keys().next().value!)
  }
}
