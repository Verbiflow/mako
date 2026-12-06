import { CURRENT_PRICE_TABLE, type CostEstimate } from "../contracts/usage-ledger.js"
import { fastModel, pricingKey, type ModelPrice, type Rates } from "../contracts/model-prices.js"
import { costOf, OWN_PRICE_TABLE, priceOf, type OwnPrices, type UsageTokenCounts } from "../contracts/own-prices.js"

export type { UsageTokenCounts } from "../contracts/own-prices.js"

/** A model's price for an estimate, and whether it's the person's own (`priceOf`). */
type Priced = ReturnType<typeof priceOf>

/**
 * Mako's price for a call or turn from the current table, as of `at` (epoch ms), naming it; for a model the table
 * doesn't list, the person's own price (`prices`) naming `OWN_PRICE_TABLE`; `null` for a model with neither. A record
 * keeps only a list price's estimate: an own price is passed where a figure is read, never where one is kept.
 */
export function priceEstimate(model: string | undefined, usage: UsageTokenCounts, at = Date.now(), prices?: OwnPrices): CostEstimate | null {
  return estimateAt(priceOf(model, prices, at), model, usage)
}

export function estimateUsageCost(
  model: string | undefined,
  usage: UsageTokenCounts,
  at = Date.now(),
  prices?: OwnPrices
): number | null {
  const priced = priceOf(model, prices, at)
  return priced ? costOf(priced.price, model, usage) : null
}

function estimateAt(priced: Priced, model: string | undefined, usage: UsageTokenCounts): CostEstimate | null {
  const amount = priced ? costOf(priced.price, model, usage) : null
  return priced && amount !== null ? { amount, currency: "USD", table: priced.own ? OWN_PRICE_TABLE : CURRENT_PRICE_TABLE.id } : null
}

/** What a call's tokens cost at list prices, by type, and what its cache reads saved against reading the same input uncached. */
export interface PriceParts {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  /** Its cache reads at the input rate, less what they cost: what the cache saved, at API prices. */
  saved: number
}

/**
 * `estimateUsageCost`'s amount by type, at the same rates (long context, a one-hour cache write, fast mode), for the
 * share of a cost each type of token is and what the cache saved; `null` for a model with no price.
 */
export function priceParts(model: string | undefined, usage: UsageTokenCounts, at = Date.now(), prices?: OwnPrices): PriceParts | null {
  return partsAt(priceOf(model, prices, at)?.price, model, usage)
}

function partsAt(price: ModelPrice | undefined, model: string | undefined, usage: UsageTokenCounts): PriceParts | null {
  if (!price) return null
  const fast = usage.fast || fastModel(model)
  if (fast && !price.fast) return null
  const contextTokens = usage.input + usage.cacheRead + usage.cacheWrite
  const active: Rates = price.longContext && !usage.summed && contextTokens > price.longContext.threshold ? price.longContext : price
  const hour = Math.min(usage.cacheWrite1h ?? 0, usage.cacheWrite)
  const scale = (fast ? price.fast ?? 1 : 1) / 1_000_000
  return {
    input: usage.input * active.input * scale,
    output: usage.output * active.output * scale,
    cacheRead: usage.cacheRead * active.cacheRead * scale,
    cacheWrite: ((usage.cacheWrite - hour) * active.cacheWrite + hour * (active.cacheWrite1h ?? active.cacheWrite)) * scale,
    saved: usage.cacheRead * Math.max(0, active.input - active.cacheRead) * scale,
  }
}

/**
 * Prices one read's calls, as `priceEstimate` and `priceParts` do: a summary prices every call in the ledger, tens of
 * thousands over 90 days, by a few dozen models, and working a model's table key out is a run of string tests, so
 * each model's is worked out once. Made for one read, at the person's own prices then, and kept by nothing after it.
 */
export class CallPricer {
  readonly #keys = new Map<string, string | null>()
  readonly #prices: OwnPrices | undefined

  constructor(prices?: OwnPrices) {
    this.#prices = prices
  }

  estimate(model: string | undefined, usage: UsageTokenCounts, at: number): CostEstimate | null {
    return estimateAt(this.#priced(model, at), model, usage)
  }

  parts(model: string | undefined, usage: UsageTokenCounts, at: number): PriceParts | null {
    return partsAt(this.#priced(model, at)?.price, model, usage)
  }

  #priced(model: string | undefined, at: number): Priced {
    if (!model) return null
    let key = this.#keys.get(model)
    if (key === undefined) {
      key = pricingKey(model)
      this.#keys.set(model, key)
    }
    return priceOf(model, this.#prices, at, key)
  }
}
