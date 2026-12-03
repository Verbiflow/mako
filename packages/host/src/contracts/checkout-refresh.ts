/**
 * The recipe's setup as a Thread's machine last ran it in its checkout (`mako:checkout-refresh`), for the machine's
 * controls: on a cloud machine, its refresh as the checkout opened or the machine woke, or as its person ran it again;
 * on this Mac, the same for the folder named. `recipe`: whether the recipe has refresh steps to run at all.
 */
export type CheckoutRefreshView = {
  recipe: boolean
  running: boolean
  last?: { at: number; why: string; ok: boolean; ms: number; failed?: string }
}
