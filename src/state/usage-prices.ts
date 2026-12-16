import type { OwnPrice, OwnPrices } from "@mako/host/contracts/own-prices"
import { getMako } from "@/lib/bridge"
import { createPreference, preferenceScope } from "./preference"

/**
 * The person's own prices for models no list names (the `usage.prices` preference that follows their account), as
 * this window shows them. The host applies them to Settings › Usage and the account's digests as it reads them; this
 * window applies them to a conversation's spend in the composer's popover, which it sums itself. Types alone from
 * `own-prices`: the account's preferences apply these as the desk's first paint loads, and the pricing is the
 * popover's, loaded with it.
 */
const prices = createPreference<OwnPrices>({})
export const useOwnPrices = prices.useValue

export function applyUsagePrices(next: OwnPrices = {}): void {
  prices.apply(next)
}

/** Sets `model`'s price, or clears it (`null`): in effect here at once, and every device's once the account has it. */
export function setOwnPrice(model: string, price: OwnPrice | null, scope = preferenceScope.get()): Promise<void> {
  const next = { ...prices.get() }
  if (price) next[model] = price
  else delete next[model]
  return prices.save(next, scope, (owner) => getMako().setPreference("usage.prices", Object.keys(next).length ? next : null, owner))
}
