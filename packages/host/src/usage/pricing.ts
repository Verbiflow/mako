import { CURRENT_PRICE_TABLE, type CostEstimate } from "../contracts/usage-ledger.js"
import { fastModel, listPrice, type Rates } from "../contracts/model-prices.js"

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
  const amount = estimateUsageCost(model, usage, at)
  return amount === null ? null : { amount, currency: "USD", table: CURRENT_PRICE_TABLE.id }
}

export function estimateUsageCost(
  model: string | undefined,
  usage: UsageTokenCounts,
  at = Date.now()
): number | null {
  const price = listPrice(model, at)
  if (!price) return null
  const fast = usage.fast || fastModel(model)
  if (fast && !price.fast) return null

  const contextTokens = usage.input + usage.cacheRead + usage.cacheWrite
  const active: Rates =
    price.longContext && !usage.summed && contextTokens > price.longContext.threshold
      ? price.longContext
      : price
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

