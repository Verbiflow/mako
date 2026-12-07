// Ninety days of usage for the fixture pages and the mock bridge, in the shape the
// host's summary has: every window's periods, sources, models and projects
// summed from one set of hourly amounts, so the chart, the lists and the
// totals agree as they do on a real host. Deterministic for a given `now`.
import { USAGE_WINDOWS, type UsageAmount, type UsageSummary, type UsageTotals, type UsageWindow } from "@mako/host/contracts/automations-usage-updates"
import { CURRENT_PRICE_TABLE } from "@mako/host/contracts/usage-ledger"
import { ownPrice, type OwnPrices } from "@mako/host/contracts/own-prices"

interface FixtureSource {
  source: string
  harness?: string
  /** Each model's share of the source's tokens. */
  models: Array<[model: string, share: number]>
  /** Dollars per million tokens; absent for a source no table prices. */
  price?: number
  /** The harness priced its own calls; otherwise the cost is Mako's estimate. */
  reported: boolean
  /** How busy the source is against the busiest. */
  weight: number
  /** Credits the harness billed per million tokens, for one that bills in credits (Devin). */
  credits?: number
  /** The harness prices a model no list price names (Cursor's Composer, Grok's): no split by type, no cache savings. */
  unlisted?: boolean
  /** Priced at the person's own price: what each type of a million tokens of its mix costs. */
  own?: { input: number; cacheRead: number; cacheWrite: number; output: number; saved: number }
}

const BASE_SOURCES: FixtureSource[] = [
  { source: "Codex", harness: "codex", models: [["gpt-6.1-sol", 0.82], ["gpt-6.1-sol-mini", 0.18]], price: 0.3, reported: false, weight: 1 },
  { source: "Claude Code", harness: "claude", models: [["claude-opus-5-5", 0.7], ["claude-haiku-5-5", 0.3]], price: 0.34, reported: true, weight: 0.8 },
  { source: "Cursor", harness: "cursor", models: [["composer-2", 1]], price: 0.46, reported: true, weight: 0.35, unlisted: true },
  { source: "Devin", harness: "devin", models: [["swe-1.6", 1]], reported: false, weight: 0.18, credits: 4.3 },
  { source: "Grok", harness: "grok", models: [["grok-build", 1]], price: 0.4, reported: true, weight: 0.12, unlisted: true },
  { source: "OpenCode", harness: "opencode", models: [["anthropic/claude-haiku-4-5", 1]], price: 0.5, reported: false, weight: 0.06 },
  { source: "Mako: Commit messages", models: [["gemini-3.8-flash", 1]], price: 0.2, reported: false, weight: 0.02 },
]

const PROJECTS: Array<[cwd: string, share: number]> = [
  ["/Users/fixture/projects/billing", 0.34],
  ["/Users/fixture/projects/billing-api", 0.21],
  ["/Users/fixture/projects/web", 0.12],
  ["/Users/fixture/notes", 0.08],
  ...Array.from({ length: 12 }, (_, index): [string, number] => [`/Users/fixture/projects/spike-${index + 1}`, 0.25 / 12]),
]

const HOUR = 3_600_000
const DAYS = { week: 7, month: 30, quarter: 90 } as const

/** A small seeded generator, so every screenshot draws the same month. */
function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296
  }
}

/**
 * The share of a source's tokens each type is, in every hour: no two the same, so a figure drawn under the wrong type
 * stands out.
 */
const MIX = { input: 0.04, cacheRead: 0.9, cacheWrite: 0.022, output: 0.038 }

/** A source no table prices, at the person's own price for its model when they set one. */
function ownPriced(source: FixtureSource, prices: OwnPrices | undefined): FixtureSource {
  const price = source.price === undefined ? ownPrice(source.models[0]?.[0], prices) : null
  if (!price) return source
  const own = { input: MIX.input * price.input, cacheRead: MIX.cacheRead * price.cacheRead, cacheWrite: MIX.cacheWrite * price.cacheWrite, output: MIX.output * price.output, saved: MIX.cacheRead * Math.max(0, price.input - price.cacheRead) }
  return { ...source, price: own.input + own.cacheRead + own.cacheWrite + own.output, reported: false, own }
}

/** Ninety days of every source's spend; a model no table prices costs the person's own price for it, where `prices` names one. */
export function fixtureUsageSummary(now = Date.now(), prices?: OwnPrices): UsageSummary {
  const fixtureSources = BASE_SOURCES.map((source) => ownPriced(source, prices))
  const top = new Date(now)
  top.setMinutes(0, 0, 0)
  const first = new Date(now)
  first.setHours(0, 0, 0, 0)
  first.setDate(first.getDate() - (DAYS.quarter - 1))
  const next = random(20_261_026)
  // Tokens each source spent in each hour of the month: busy in working hours, quiet at night and at weekends.
  const hours: Array<{ start: number; tokens: number[] }> = []
  for (let start = first.getTime(); start <= top.getTime(); start += HOUR) {
    const at = new Date(start)
    const working = at.getHours() >= 9 && at.getHours() < 19 ? 1 : at.getHours() >= 7 && at.getHours() < 23 ? 0.35 : 0.04
    const weekday = at.getDay() === 0 || at.getDay() === 6 ? 0.3 : 1
    const burst = next() < 0.06 ? 3 : 1
    hours.push({ start, tokens: fixtureSources.map((source) => Math.round(source.weight * working * weekday * burst * next() * 60_000_000)) })
  }

  const windows = USAGE_WINDOWS.map((id): UsageWindow => {
    const since = id === "day" ? top.getTime() - 23 * HOUR : localDays(now, DAYS[id])
    const starts = id === "day"
      ? Array.from({ length: 24 }, (_, index) => since + index * HOUR)
      : Array.from({ length: DAYS[id] }, (_, index) => {
          const day = new Date(since)
          day.setDate(day.getDate() + index)
          return day.getTime()
        })
    const inWindow = hours.filter((hour) => hour.start >= since)
    const bySource = fixtureSources.map((_, index) => inWindow.reduce((sum, hour) => sum + (hour.tokens[index] ?? 0), 0))
    const sources = fixtureSources.map((source, index) => ({ source, totals: totalsOf(source, bySource[index] ?? 0) }))
    const total = sumTotals(sources.map(({ totals }) => totals))
    const credits = sources.reduce((sum, { totals }) => sum + (totals.billed?.credits ?? 0), 0)
    if (credits) total.billed = { credits }
    const projectRows = PROJECTS.map(([cwd, share]) => ({ cwd, ...sumTotals(sources.map(({ totals }) => scaled(totals, share))) }))
    const daily = starts.map((start, index) => {
      const end = starts[index + 1] ?? Infinity
      return fixtureSources.map((source, sourceIndex) => amountOf(source, inWindow.filter((hour) => hour.start >= start && hour.start < end).reduce((sum, hour) => sum + (hour.tokens[sourceIndex] ?? 0), 0)))
    })
    return {
      id,
      since,
      until: now,
      resolution: id === "day" ? "hour" : "day",
      total,
      sessions: sources.reduce((sum, { totals }) => sum + Math.ceil(totals.messages / 60), 0),
      periods: starts.map((start, index) => {
        const parts = fixtureSources.map((source, sourceIndex) => [source.source, daily[index]?.[sourceIndex] ?? amountOf(source, 0)] as const).filter(([, amount]) => amount.tokens > 0)
        return {
          start,
          total: parts.reduce((sum, [, amount]) => ({ cost: sum.cost + amount.cost, estimatedCost: sum.estimatedCost + amount.estimatedCost, tokens: sum.tokens + amount.tokens }), { cost: 0, estimatedCost: 0, tokens: 0 }),
          sources: Object.fromEntries(parts),
        }
      }),
      sources: sources
        .filter(({ totals }) => totals.messages > 0)
        .sort((left, right) => right.totals.cost - left.totals.cost)
        .map(({ source, totals }) => ({ source: source.source, ...source.harness && { harness: source.harness }, sessions: source.harness ? Math.ceil(totals.messages / 60) : 0, ...totals })),
      models: sources
        .flatMap(({ source, totals }, sourceIndex) => source.models.map(([model, share]) => ({
          model,
          source: source.source,
          ...scaled(totals, share),
          periods: daily.flatMap((amounts, index): Array<[number, number, number, number]> => {
            const amount = amounts[sourceIndex]
            return amount && amount.tokens > 0 ? [[index, amount.cost * share, amount.estimatedCost * share, Math.round(amount.tokens * share)]] : []
          }),
        })))
        .filter((model) => model.messages > 0)
        .sort((left, right) => right.cost - left.cost),
      projects: projectRows.slice(0, 12),
      otherProjects: { count: projectRows.length - 12, ...sumTotals(projectRows.slice(12)) },
      priceTables: [CURRENT_PRICE_TABLE.id],
    }
  })
  return { windows, truncated: false }
}

function localDays(now: number, days: number): number {
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  day.setDate(day.getDate() - (days - 1))
  return day.getTime()
}

function amountOf(source: FixtureSource, tokens: number): UsageAmount {
  const cost = source.price === undefined ? 0 : (tokens / 1_000_000) * source.price
  return { cost, estimatedCost: source.reported ? 0 : cost, tokens }
}

/**
 * Each type's part of a list-priced source's cost, from its blended price: cache reads at a tenth of input, cache
 * writes at 1.25x, output at 5x, in the shares of tokens below.
 */
const TYPE_WEIGHT = { input: MIX.input, cacheRead: MIX.cacheRead * 0.1, cacheWrite: MIX.cacheWrite * 1.25, output: MIX.output * 5 }
const WEIGHT = TYPE_WEIGHT.input + TYPE_WEIGHT.cacheRead + TYPE_WEIGHT.cacheWrite + TYPE_WEIGHT.output

function totalsOf(source: FixtureSource, tokens: number): UsageTotals {
  const { cost, estimatedCost } = amountOf(source, tokens)
  const priced = source.price !== undefined
  const listed = priced && !source.unlisted
  // A million tokens' input at the source's rates, then what its cache reads would have cost more uncached.
  const inputRate = listed ? (source.price ?? 0) / WEIGHT : 0
  const own = source.own
  const millions = tokens / 1_000_000
  return {
    cacheSavings: own ? millions * own.saved : listed ? (Math.round(tokens * MIX.cacheRead) / 1_000_000) * inputRate * 0.9 : 0,
    typeCost: own
      ? { input: millions * own.input, cacheRead: millions * own.cacheRead, cacheWrite: millions * own.cacheWrite, output: millions * own.output }
      : {
          input: listed ? cost * (TYPE_WEIGHT.input / WEIGHT) : 0,
          cacheRead: listed ? cost * (TYPE_WEIGHT.cacheRead / WEIGHT) : 0,
          cacheWrite: listed ? cost * (TYPE_WEIGHT.cacheWrite / WEIGHT) : 0,
          output: listed ? cost * (TYPE_WEIGHT.output / WEIGHT) : 0,
        },
    ...own && cost > 0 && { ownCost: cost },
    cost,
    reportedCost: cost - estimatedCost,
    estimatedCost,
    input: Math.round(tokens * MIX.input),
    cacheRead: Math.round(tokens * MIX.cacheRead),
    cacheWrite: Math.round(tokens * MIX.cacheWrite),
    output: tokens - Math.round(tokens * MIX.input) - Math.round(tokens * MIX.cacheRead) - Math.round(tokens * MIX.cacheWrite),
    messages: Math.round(tokens / 350_000),
    pricedTokens: priced ? tokens : 0,
    unpricedTokens: priced ? 0 : tokens,
    ...source.credits !== undefined && tokens > 0 && { billed: { credits: Math.round((tokens / 1_000_000) * source.credits * 100) / 100 } },
  }
}

const FIELDS = ["cost", "reportedCost", "estimatedCost", "input", "output", "cacheRead", "cacheWrite", "messages", "pricedTokens", "unpricedTokens"] as const

function scaled(totals: UsageTotals, share: number): UsageTotals {
  return combine([totals], (value, key) => (key === "messages" ? Math.round(value * share) : value * share))
}

function sumTotals(rows: readonly UsageTotals[]): UsageTotals {
  return combine(rows, (value) => value)
}

/** Each field summed over `rows`, then mapped. */
function combine(rows: readonly UsageTotals[], map: (value: number, key: (typeof FIELDS)[number]) => number): UsageTotals {
  const field = (key: (typeof FIELDS)[number]) => map(rows.reduce((sum, row) => sum + (row[key] ?? 0), 0), key)
  const part = (type: keyof NonNullable<UsageTotals["typeCost"]>) => map(rows.reduce((sum, row) => sum + (row.typeCost?.[type] ?? 0), 0), "cost")
  const own = rows.reduce((sum, row) => sum + (row.ownCost ?? 0), 0)
  return {
    ...own > 0 && { ownCost: map(own, "cost") },
    cacheSavings: map(rows.reduce((sum, row) => sum + (row.cacheSavings ?? 0), 0), "cost"),
    typeCost: { input: part("input"), cacheRead: part("cacheRead"), cacheWrite: part("cacheWrite"), output: part("output") },
    cost: field("cost"),
    reportedCost: field("reportedCost"),
    estimatedCost: field("estimatedCost"),
    input: field("input"),
    output: field("output"),
    cacheRead: field("cacheRead"),
    cacheWrite: field("cacheWrite"),
    messages: field("messages"),
    pricedTokens: field("pricedTokens"),
    unpricedTokens: field("unpricedTokens"),
  }
}
