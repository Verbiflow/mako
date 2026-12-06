import type { OwnPrice, OwnPrices } from "@mako/host/contracts/own-prices"
import { getMako } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

/**
 * The person's own prices for models no list names (the `usage.prices` preference that follows their account), as
 * this window shows them. The host applies them to Settings › Usage and the account's digests as it reads them; this
 * window applies them to a conversation's spend in the composer's popover, which it sums itself. Types alone from
 * `own-prices`: the account's preferences apply these as the desk's first paint loads, and the pricing is the
 * popover's, loaded with it.
 */
const prices = createStore<{ prices: OwnPrices }>({ prices: {} })
const usePrices = createHook(prices)

/** What the account says (`usage.prices`), as each read of the preferences says it. */
export function applyUsagePrices(next: OwnPrices | undefined): void {
  const value = next ?? {}
  if (JSON.stringify(value) !== JSON.stringify(prices.get().prices)) prices.set({ prices: value })
}

export function useOwnPrices(): OwnPrices {
  return usePrices((state) => state.prices)
}

/** Sets `model`'s price, or clears it (`null`): in effect here at once, and every device's once the account has it. */
export async function setOwnPrice(model: string, price: OwnPrice | null): Promise<void> {
  const before = prices.get().prices
  const next = { ...before }
  if (price) next[model] = price
  else delete next[model]
  prices.set({ prices: next })
  try {
    await getMako().setPreference("usage.prices", Object.keys(next).length ? next : null)
  } catch (error) {
    prices.set({ prices: before })
    throw error
  }
}
