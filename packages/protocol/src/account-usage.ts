import { z } from "zod"

/**
 * What every place of the account spent, and how full its plans are, as each place last said (`/v1/usage`): a Mac or
 * PC of the person's, and each cloud machine a Thread ran on. Each place sends a digest of its own records when its
 * agents spend (a device with its connection, a machine with its credential, `machineUsagePath`), and any device reads
 * them all, so the desk's Settings › Usage and the phone show the same figures for every place.
 *
 * A digest is hours, not days: every viewer cuts them into its own days (`placeTotals`), so a day is the day the
 * viewer lived wherever the place's clock was. Nothing here is a bill: a cost is the harness's own price, or an
 * estimate from list prices (`estimated`, the part of `cost` that is one).
 */

export const ACCOUNT_USAGE_PATH = "/v1/usage"
/** Where a cloud machine sends its digest, on its credential. */
export const machineUsagePath = (machine: string): string => `/v1/machines/${encodeURIComponent(machine)}/usage`

/**
 * How far back a digest says what was spent by the hour: the 30-day window a viewer shows, a day to spare. Before
 * that, back to `USAGE_DIGEST_DAYS`, a day's hours of one source are one row at the first hour of the place's own day
 * (its local midnight), so the 90-day window costs a row a source a day, not twenty-four. A viewer counts a row where
 * it begins, so a day row falls in the viewer's day as an hour row does; a build from before day rows reads them as
 * hours, and its windows of 30 days and less never reach them.
 */
export const USAGE_DIGEST_HOURS = 31 * 24
/** The days a digest covers back from its `at`: the 90-day window, two days to spare for zones and the day begun. */
export const USAGE_DIGEST_DAYS = 92
export const USAGE_DIGEST_ROWS = 4_000
const HOUR_MS = 3_600_000

const Count = z.number().int().nonnegative().safe()
const Usd = z.number().nonnegative().finite()

/** One hour's spend by one source: [the hour (epoch ms / 3,600,000), index in `sources`, tokens, cost USD, the estimated part of it USD, calls]. */
export const UsageHourSchema = z.lazy(() => z.tuple([Count, Count, Count, Usd, Usd, Count]))
export type UsageHour = z.infer<typeof UsageHourSchema>

export const UsageLimitWindowSchema = z.lazy(() => z.object({
  usedPercent: z.number().finite().min(0).max(10_000),
  windowMinutes: Count,
  resetsAt: Count.nullable(),
  scope: z.string().max(64).optional(),
}))

/** A harness account's plan limits as the place last read them. `account` is its sign-in as Settings names it. */
export const UsageLimitReadingSchema = z.lazy(() => z.object({
  harness: z.string().min(1).max(64),
  account: z.string().min(1).max(256),
  plan: z.string().max(64).optional(),
  readAt: Count,
  windows: z.array(UsageLimitWindowSchema).max(16),
}))
export type UsageLimitReading = z.infer<typeof UsageLimitReadingSchema>

/** A position in an existing device publication, valid only in this account's current sharing generation.
 * Only devices that already exchanged that entry can resolve it. It never authorizes a sign-in. */
export const UsageBindingSchema = z.lazy(() => z.strictObject({
  owner: z.string().min(1).max(128),
  publication: z.uuid(),
  index: z.int().min(0).max(127),
  generation: z.uuid(),
}))
export type UsageBinding = z.infer<typeof UsageBindingSchema>

/** No display label or credential identifier travels with a bound observation. */
export const ScopedLimitSchema = z.lazy(() => UsageLimitReadingSchema.unwrap().omit({ account: true }).extend({
  binding: UsageBindingSchema,
  /** Set only on delivery. The account replaces any sender value with the earliest authorization deadline. */
  validUntil: Count.optional(),
}))
export type ScopedLimit = z.infer<typeof ScopedLimitSchema>

/** Only the receiving host supplies the login after checking the local import. Never accepted from a digest. */
export type VerifiedUsageLimit = Omit<ScopedLimit, "binding" | "validUntil"> & {
  portableIdentity: string
  source: string
  validUntil: number
}

/** What one place sends of itself. */
export const UsageDigestSchema = z.lazy(() => z.object({
  /** The place as the person knows it: the device's name, or the cloud machine's Thread. */
  name: z.string().min(1).max(128),
  at: Count,
  /** The sources the hours name, by index: harnesses as Settings labels them, and Mako's own calls. */
  sources: z.array(z.string().min(1).max(64)).max(64),
  hours: z.array(UsageHourSchema).max(USAGE_DIGEST_ROWS),
  limits: z.array(UsageLimitReadingSchema).max(32),
  scopedLimits: z.array(ScopedLimitSchema).max(32).optional(),
}).refine((digest) => digest.hours.every(([, source]) => source < digest.sources.length), "An hour names a source the digest lists"))
export type UsageDigest = z.infer<typeof UsageDigestSchema>

export const UsagePlaceSchema = z.lazy(() => z.object({
  /** The device's ID, or `machine:` and the machine's name. */
  id: z.string().min(1).max(128),
  kind: z.enum(["device", "machine"]),
  digest: UsageDigestSchema,
}))
export type UsagePlace = z.infer<typeof UsagePlaceSchema>

export const AccountUsageAnswerSchema = z.lazy(() => z.object({ places: z.array(UsagePlaceSchema) }))
export type AccountUsageAnswer = z.infer<typeof AccountUsageAnswerSchema> & { verifiedLimits?: VerifiedUsageLimit[] }

/** A place's spend over a span, as a row the desk and the phone both show. */
export interface PlaceTotal {
  id: string
  kind: UsagePlace["kind"]
  name: string
  tokens: number
  cost: number
  estimated: number
  calls: number
  /** By source, most spent first. */
  sources: { source: string; tokens: number; cost: number }[]
  /** When the place last said what it spent. */
  at: number
}

/** Each place's spend in `[since, until)`, those that spent anything, most first; every cloud machine summed as one row named `machines`. */
export function placeTotals(answer: AccountUsageAnswer, since: number, until: number, machines = "Cloud machines"): PlaceTotal[] {
  const rows = new Map<string, PlaceTotal>()
  for (const place of answer.places) {
    const key = place.kind === "machine" ? "machine:" : place.id
    const row = rows.get(key) ?? { id: key, kind: place.kind, name: place.kind === "machine" ? machines : place.digest.name, tokens: 0, cost: 0, estimated: 0, calls: 0, sources: [], at: 0 }
    const bySource = new Map(row.sources.map((entry) => [entry.source, entry]))
    for (const [hour, index, tokens, cost, estimated, calls] of place.digest.hours) {
      const at = hour * HOUR_MS
      // An hour counts where it began: in a zone off the hour, the half hour at a day's edge goes to the day before.
      if (at < since || at >= until) continue
      row.tokens += tokens
      row.cost += cost
      row.estimated += estimated
      row.calls += calls
      const source = place.digest.sources[index] ?? "Other"
      const entry = bySource.get(source) ?? { source, tokens: 0, cost: 0 }
      entry.tokens += tokens
      entry.cost += cost
      bySource.set(source, entry)
    }
    row.sources = [...bySource.values()].sort((a, b) => b.cost - a.cost || b.tokens - a.tokens)
    row.at = Math.max(row.at, place.digest.at)
    rows.set(key, row)
  }
  return [...rows.values()].filter((row) => row.calls > 0).sort((a, b) => b.cost - a.cost || b.tokens - a.tokens)
}

/** Each harness account's latest reading among the places, most recently read first per harness. */
export function latestLimits(answer: AccountUsageAnswer): UsageLimitReading[] {
  const latest = new Map<string, UsageLimitReading>()
  for (const place of answer.places)
    for (const reading of place.digest.limits) {
      const key = `${reading.harness}\u0000${reading.account}`
      const held = latest.get(key)
      if (!held || reading.readAt > held.readAt) latest.set(key, reading)
    }
  return [...latest.values()].sort((a, b) => a.harness.localeCompare(b.harness) || b.readAt - a.readAt)
}

/** An hour's number for `at`, as a digest keys it. */
export function usageHour(at: number): number {
  return Math.floor(at / HOUR_MS)
}

/** The windows a viewer shows, shortest first. */
export const ACCOUNT_USAGE_WINDOWS = ["day", "week", "month", "quarter"] as const
export type AccountUsageWindow = (typeof ACCOUNT_USAGE_WINDOWS)[number]

/** The days each window of days covers. */
export const ACCOUNT_WINDOW_DAYS = { week: 7, month: 30, quarter: 90 } as const satisfies Record<Exclude<AccountUsageWindow, "day">, number>

/**
 * Where a window starts on this viewer's clock, as Settings › Usage starts its own: the last 24 hours from the top of
 * the hour, and the last 7, 30 or 90 days from local midnight.
 */
export function usageWindowSince(window: AccountUsageWindow, now: number): number {
  const at = new Date(now)
  if (window === "day") {
    at.setMinutes(0, 0, 0)
    return at.getTime() - 23 * HOUR_MS
  }
  at.setHours(0, 0, 0, 0)
  at.setDate(at.getDate() - (ACCOUNT_WINDOW_DAYS[window] - 1))
  return at.getTime()
}

/** What a period of a viewer's chart spent, whole and by source, as the desk's own chart reads its periods. */
export interface PlaceAmount {
  cost: number
  estimatedCost: number
  tokens: number
}

export interface PlacePeriod {
  /** An hour, or midnight of a day on the viewer's clock. */
  start: number
  total: PlaceAmount
  sources: Record<string, PlaceAmount>
}

/** A viewer's chart of a window: its periods, each an hour or a day. */
export interface PlaceChart {
  id: AccountUsageWindow
  resolution: "hour" | "day"
  periods: PlacePeriod[]
}

/**
 * Every place's spend over a window, period by period and by source, oldest first and the empty periods included: the
 * last 24 hours by the hour, the last 7 or 30 days by the viewer's own days (`usageWindowSince`). The phone draws its
 * chart from it with every Mac asleep.
 */
export function placePeriods(answer: AccountUsageAnswer, window: AccountUsageWindow, now: number): PlaceChart {
  const since = usageWindowSince(window, now)
  const resolution = window === "day" ? "hour" : "day"
  const starts: number[] = []
  for (let at = since, index = 0; at <= now; index++) {
    starts.push(at)
    if (resolution === "hour") at += HOUR_MS
    else {
      // A day is the viewer's, so a change of clocks makes one 23 or 25 hours long.
      const next = new Date(since)
      next.setDate(next.getDate() + index + 1)
      at = next.getTime()
    }
  }
  const periods: PlacePeriod[] = starts.map((start) => ({ start, total: { cost: 0, estimatedCost: 0, tokens: 0 }, sources: {} }))
  const add = (into: PlaceAmount, cost: number, estimated: number, tokens: number) => {
    into.cost += cost
    into.estimatedCost += estimated
    into.tokens += tokens
  }
  for (const place of answer.places)
    for (const [hour, index, tokens, cost, estimated] of place.digest.hours) {
      const at = hour * HOUR_MS
      if (at < since || at > now) continue
      // The last period that started at or before the hour.
      let slot = periods.length - 1
      while (slot > 0 && periods[slot]!.start > at) slot--
      const period = periods[slot]!
      const source = place.digest.sources[index] ?? "Other"
      add(period.total, cost, estimated, tokens)
      add((period.sources[source] ??= { cost: 0, estimatedCost: 0, tokens: 0 }), cost, estimated, tokens)
    }
  return { id: window, resolution, periods }
}
