import { z } from "zod"
import type { CostEstimate } from "./usage-ledger.js"
import { fastModel, listedPrice, listPrice, pricingKey, type ModelPrice, type Rates } from "./model-prices.js"

/**
 * The person's own prices for models no list names, and the arithmetic every estimate shares. Apart from
 * `model-prices.ts`, which the desk's first paint reads for the model picker's price tiers: only the usage views and
 * the host read these.
 */

/**
 * What an estimate made at the person's own price names as its table (`CostEstimate.table`): every figure in it says
 * "your price", never Mako's list. Never kept in a record: an own price is applied where a figure is read, so a price
 * changed later reprices every call of its model.
 */
export const OWN_PRICE_TABLE = "your price"

const UsdPerMillion = z.number().nonnegative().max(10_000)

/**
 * The person's price for a model no list names (Settings › Usage, the `usage.prices` preference that follows their
 * account): its own rates in USD per million tokens (a cache read or write without one is priced as input), or a
 * listed model (`listedModels`) whose price it takes.
 */
export const OwnPriceSchema = z.lazy(() => z.union([
  z.object({ as: z.string().min(1).max(64) }).strict(),
  z.object({ input: UsdPerMillion, output: UsdPerMillion, cacheRead: UsdPerMillion.optional(), cacheWrite: UsdPerMillion.optional() }).strict(),
]))
export type OwnPrice = z.infer<typeof OwnPriceSchema>

/** The person's prices by model id, as the harness records name the model. */
export const OwnPricesSchema = z.lazy(() => z.record(z.string().min(1).max(200), OwnPriceSchema).refine((prices) => Object.keys(prices).length <= 200, "At most 200 models have a price of your own"))
export type OwnPrices = z.infer<typeof OwnPricesSchema>

/**
 * `model`'s price as the person set it, or `null` for none (or one naming a model the table doesn't list). Rates of
 * their own are what every call costs, fast or not; a listed model's price is its own, fast mode and all.
 */
export function ownPrice(model: string | undefined, prices: OwnPrices | undefined, at = Date.now()): ModelPrice | null {
  const own = model ? prices?.[model] : undefined
  if (!own) return null
  if ("as" in own) return listPrice(own.as, at)
  return { input: own.input, output: own.output, cacheRead: own.cacheRead ?? own.input, cacheWrite: own.cacheWrite ?? own.input, fast: 1 }
}

/** Token counts as a price reads them: a call's, or a turn's summed. */
export interface UsageTokenCounts {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  /** The part of `cacheWrite` written to a one-hour cache, which Anthropic prices apart. */
  cacheWrite1h?: number
  /** Summed over a turn's calls, so a per-call long-context price can't be told from them and isn't applied. */
  summed?: boolean
  /** Made in the provider's fast mode (Claude's `speed: "fast"`, Codex's fast service tier), which costs a multiple of the list price. */
  fast?: boolean
}

/** What `usage` costs at `price`, in USD: long context past its line, a one-hour cache write, fast mode; `null` for a fast call with no fast price. */
export function costOf(price: ModelPrice, model: string | undefined, usage: UsageTokenCounts): number | null {
  const fast = usage.fast || fastModel(model)
  if (fast && !price.fast) return null
  const contextTokens = usage.input + usage.cacheRead + usage.cacheWrite
  const active: Rates = price.longContext && !usage.summed && contextTokens > price.longContext.threshold ? price.longContext : price
  const hour = Math.min(usage.cacheWrite1h ?? 0, usage.cacheWrite)
  const cost =
    (usage.input * active.input +
      usage.output * active.output +
      usage.cacheRead * active.cacheRead +
      (usage.cacheWrite - hour) * active.cacheWrite +
      hour * (active.cacheWrite1h ?? active.cacheWrite)) /
    1_000_000
  return fast ? cost * (price.fast ?? 1) : cost
}

/**
 * What a turn or call of a model no list names costs at the person's own price (`OWN_PRICE_TABLE`), or undefined for
 * a listed model (its estimate is Mako's, kept with the record) and one they haven't priced.
 */
export function ownEstimate(model: string | undefined, usage: UsageTokenCounts, prices: OwnPrices | undefined, at = Date.now()): CostEstimate | undefined {
  if (!prices || listPrice(model, at)) return undefined
  const price = ownPrice(model, prices, at)
  const amount = price ? costOf(price, model, usage) : null
  return amount === null ? undefined : { amount, currency: "USD", table: OWN_PRICE_TABLE }
}

/**
 * `model`'s price for an estimate: its list price, else the person's own (`own`), else `null`. A listed model always
 * takes its list price: the person prices only what no list names.
 */
export function priceOf(model: string | undefined, prices: OwnPrices | undefined, at = Date.now(), key = pricingKey(model)): { price: ModelPrice; own: boolean } | null {
  const listed = listedPrice(key, at)
  if (listed) return { price: listed, own: false }
  const own = ownPrice(model, prices, at)
  return own ? { price: own, own: true } : null
}
