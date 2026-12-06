import { USAGE_DIGEST_HOURS, USAGE_DIGEST_ROWS, UsageDigestSchema, type UsageDigest, type UsageLimitReading } from "@mako/protocol/account-usage"
import type { HostUsageSummary as UsageSummary } from "./worker-contract.js"

/** A spend is said at most this often: the account's figures are a glance, not a meter. */
export const DIGEST_EVERY_MS = 10 * 60_000
/** How long after a spend the digest waits, so a run of turns sends once. */
export const DIGEST_SETTLE_MS = 60_000
/** While another device shows the account's usage: how long a change waits, so a round of readings sends once. */
export const LOOKED_SETTLE_MS = 3_000
/** And how often it's said then at most: about each round of the host's minute of readings. */
export const LOOKED_EVERY_MS = 30_000

export interface UsageDigestDeps {
  /** This place's usage summary, from the worker's ledger (`mako:usage`'s reader). */
  read(): Promise<UsageSummary>
  /** The plan limits this place last read, per harness account. */
  limits(): UsageLimitReading[]
  /** What the person calls this place. */
  name(): Promise<string>
  /** Sends it; `unserved` from a cloud without the route, or with no account to send to. */
  send(digest: UsageDigest): Promise<"sent" | "unserved">
  log?(message: string, fields?: { error: string }): void
  now?(): number
}

/**
 * Tells the account what this place spent (`@mako/protocol/account-usage`), so every device shows every place's
 * figures: once after a spend settles, at most every `DIGEST_EVERY_MS`, and never while nothing was spent. A cloud
 * that doesn't keep them is asked again only after the next spend an hour on.
 */
export class UsageDigestUpload {
  readonly #deps: UsageDigestDeps
  #timer: ReturnType<typeof setTimeout> | undefined
  /** When the pending send is due. */
  #due = 0
  #sentAt = 0
  #unservedAt = -Infinity
  #sending: Promise<void> | undefined
  #closed = false

  constructor(deps: UsageDigestDeps) {
    this.#deps = deps
  }

  /** This place spent (a turn ended, or its limits moved): the account hears of it once things settle. */
  spent(): void {
    if (this.#closed || this.#timer) return
    const now = this.#now()
    if (now - this.#unservedAt < 60 * 60_000) return
    const wait = Math.max(DIGEST_SETTLE_MS, this.#sentAt + DIGEST_EVERY_MS - now)
    this.#due = now + wait
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      void this.sendNow()
    }, wait)
    this.#timer.unref?.()
  }

  /**
   * Another device shows the account's usage (`UsageViewers.remote`): its limits, read again each minute while it
   * looks, reach the account within seconds, not at the next spend's ten minutes.
   */
  soon(): void {
    if (this.#closed) return
    const now = this.#now()
    if (now - this.#unservedAt < 60 * 60_000) return
    const wait = Math.max(LOOKED_SETTLE_MS, this.#sentAt + LOOKED_EVERY_MS - now)
    if (this.#timer && this.#due <= now + wait) return
    clearTimeout(this.#timer)
    this.#due = now + wait
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      void this.sendNow()
    }, wait)
    this.#timer.unref?.()
  }

  /** Reads and sends at once; one at a time. */
  sendNow(): Promise<void> {
    this.#sending ??= this.#send().finally(() => { this.#sending = undefined })
    return this.#sending
  }

  close(): void {
    this.#closed = true
    clearTimeout(this.#timer)
  }

  async #send(): Promise<void> {
    try {
      const digest = digestOf(await this.#deps.read(), this.#deps.limits(), await this.#deps.name(), this.#now())
      const sent = await this.#deps.send(digest)
      this.#sentAt = this.#now()
      if (sent === "unserved") this.#unservedAt = this.#now()
    } catch (error) {
      this.#deps.log?.("this place's usage wasn't told to the account", { error: error instanceof Error ? error.message : String(error) })
    }
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }
}

/** A summary's hours as the account keeps them: the last `USAGE_DIGEST_HOURS`, newest kept when there are too many. */
export function digestOf(summary: UsageSummary, limits: UsageLimitReading[], name: string, now: number): UsageDigest {
  const from = Math.floor(now / 3_600_000) - USAGE_DIGEST_HOURS
  const hours = (summary.hours ?? []).filter(([hour]) => hour >= from).slice(-USAGE_DIGEST_ROWS)
  const round = (usd: number) => Math.round(usd * 1e6) / 1e6
  return UsageDigestSchema.parse({
    name: name.slice(0, 128) || "This computer",
    at: now,
    sources: (summary.hourSources ?? []).map((source) => source.slice(0, 64)),
    hours: hours.map(([hour, source, tokens, cost, estimated, calls]) => [hour, source, Math.round(tokens), round(cost), round(Math.min(estimated, cost)), calls]),
    limits: limits.slice(0, 32),
  })
}
