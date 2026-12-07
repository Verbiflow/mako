import { CURRENT_PRICE_TABLE, type CostEstimate } from "../contracts/usage-ledger.js"
import { fastModel, listedPrice, pricingKey, type ModelPrice, type Rates } from "../contracts/model-prices.js"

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

/** Mako's price for a call or turn from the current table, as of `at` (epoch ms), naming it; `null` for a model the table doesn't list. */
export function priceEstimate(model: string | undefined, usage: UsageTokenCounts, at = Date.now()): CostEstimate | null {
  return estimateAt(listedPrice(pricingKey(model), at), model, usage)
}

export function estimateUsageCost(
  model: string | undefined,
  usage: UsageTokenCounts,
  at = Date.now()
): number | null {
  const price = listedPrice(pricingKey(model), at)
  return price ? costOf(price, model, usage) : null
}

/** What `usage` costs at `price`, in USD: long context past its line, a one-hour cache write, fast mode; `null` for a fast call with no fast price. */
function costOf(price: ModelPrice, model: string | undefined, usage: UsageTokenCounts): number | null {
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

function estimateAt(price: ModelPrice | null, model: string | undefined, usage: UsageTokenCounts): CostEstimate | null {
  const amount = price ? costOf(price, model, usage) : null
  return amount !== null ? { amount, currency: "USD", table: CURRENT_PRICE_TABLE.id } : null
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
 * share of a cost each type of token is and what the cache saved; `null` for a model the table doesn't list.
 */
export function priceParts(model: string | undefined, usage: UsageTokenCounts, at = Date.now()): PriceParts | null {
  return partsAt(listedPrice(pricingKey(model), at), model, usage)
}

function partsAt(price: ModelPrice | null, model: string | undefined, usage: UsageTokenCounts): PriceParts | null {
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
 * each model's is worked out once. Made for one read and kept by nothing after it.
 */
export class CallPricer {
  readonly #keys = new Map<string, string | null>()

  estimate(model: string | undefined, usage: UsageTokenCounts, at: number): CostEstimate | null {
    return estimateAt(this.#price(model, at), model, usage)
  }

  parts(model: string | undefined, usage: UsageTokenCounts, at: number): PriceParts | null {
    return partsAt(this.#price(model, at), model, usage)
  }

  #price(model: string | undefined, at: number): ModelPrice | null {
    if (!model) return null
    let key = this.#keys.get(model)
    if (key === undefined) {
      key = pricingKey(model)
      this.#keys.set(model, key)
    }
    return listedPrice(key, at)
  }
}
