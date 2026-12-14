import { USAGE_DIGEST_DAYS, USAGE_DIGEST_ROWS, UsageDigestSchema, type UsageDigest, type UsageLimitReading } from "@mako/protocol/account-usage"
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

  /**
   * A round of readings made for another device's look just ended (`HarnessAccounts.onShownRound`): sent at once, not
   * at `soon`'s settle or half minute, so the screen's read 6 s after its word finds it. Rounds come at most each
   * minute and as a look begins, so this never floods. A send under way is followed by this one, which reads the
   * limits it missed.
   */
  fresh(): void {
    if (this.#closed) return
    if (this.#now() - this.#unservedAt < 60 * 60_000) return
    clearTimeout(this.#timer)
    this.#timer = undefined
    const sending = this.#sending
    void (sending ? sending.then(() => this.sendNow()) : this.sendNow())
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

/**
 * A summary's hours as the account keeps them: the last `USAGE_DIGEST_DAYS`, by the hour for the last
 * `USAGE_DIGEST_HOURS` and by the day before (the summary sums them so). Past `USAGE_DIGEST_ROWS`, the oldest hours
 * are summed by the day as well (`fitted`), so a busy place's 90 days still fit.
 */
export function digestOf(summary: UsageSummary, limits: UsageLimitReading[], name: string, now: number): UsageDigest {
  const from = Math.floor(now / HOUR) - USAGE_DIGEST_DAYS * 24
  const hours = fitted((summary.hours ?? []).filter(([hour]) => hour >= from), USAGE_DIGEST_ROWS)
  const round = (usd: number) => Math.round(usd * 1e6) / 1e6
  return UsageDigestSchema.parse({
    name: name.slice(0, 128) || "This computer",
    at: now,
    sources: (summary.hourSources ?? []).map((source) => source.slice(0, 64)),
    hours: hours.map(([hour, source, tokens, cost, estimated, calls]) => [hour, source, Math.round(tokens), round(cost), round(Math.min(estimated, cost)), calls]),
    limits: limits.slice(0, 32),
  })
}

const HOUR = 3_600_000
type HourRow = NonNullable<UsageSummary["hours"]>[number]

/** The hour a row's local day begins at, on this machine's clock: where a day row stands. */
function dayOf(hour: number): number {
  const day = new Date(hour * HOUR)
  day.setHours(0, 0, 0, 0)
  return Math.floor(day.getTime() / HOUR)
}

/**
 * `rows` (oldest first) in at most `cap`: the oldest days' hours summed into one row a source a day, a day at a time,
 * until the rest fit; every token and dollar stays in. Seven sources busy every hour of a month were 5,208 hour rows,
 * past the cap, and cutting the oldest dropped the 90 days' first two months. Only with more days than even day rows
 * fit (64 sources every day) are the oldest dropped.
 */
export function fitted(rows: readonly HourRow[], cap: number): HourRow[] {
  if (rows.length <= cap) return [...rows]
  const days = new Map<string, HourRow>()
  let count = rows.length
  let index = 0
  while (count > cap && index < rows.length) {
    const day = dayOf(rows[index]![0])
    for (; index < rows.length && dayOf(rows[index]![0]) === day; index += 1) {
      const [, source, tokens, cost, estimated, calls] = rows[index]!
      const key = `${day}:${source}`
      const held = days.get(key)
      if (!held) {
        days.set(key, [day, source, tokens, cost, estimated, calls])
        continue
      }
      held[2] += tokens
      held[3] += cost
      held[4] += estimated
      held[5] += calls
      count -= 1
    }
  }
  return [...days.values(), ...rows.slice(index)].slice(-cap)
}

/**
 * How a place's digest follows its readings, on a host: a change while another device looks reaches the account
 * within seconds (`soon`), else at a spend's pace (`spent`); another device's look is answered with what's held
 * (`soon`); and a round read for such a look goes at once (`fresh`).
 */
export function digestFollowsReadings(
  upload: Pick<UsageDigestUpload, "spent" | "soon" | "fresh">,
  readings: { onChange(listener: () => void): void; onShownRound(listener: () => void): void },
  viewers: { remote(): boolean; onRemoteLook(listener: () => void): void },
): void {
  readings.onChange(() => (viewers.remote() ? upload.soon() : upload.spent()))
  readings.onShownRound(() => {
    if (viewers.remote()) upload.fresh()
  })
  viewers.onRemoteLook(() => upload.soon())
}
