import { BILLING_UNITS, unitDollars, type BilledUnits, type BillingUnit, type UnitPrices } from "@mako/host/contracts/usage-ledger"
import { formatUsd } from "@/lib/format"

/** Devin shows credits to the hundredth and ACUs to four places (`/session-stats`). */
const DIGITS = { credits: 2, ACUs: 4 } satisfies Record<BillingUnit, number>

/** One unit's amount as the harness shows it: "1.50 credits", "0.2500 ACUs". */
export function unitWords(amount: number, unit: BillingUnit): string {
  const digits = DIGITS[unit]
  const words = amount.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  return `${words} ${unit === "credits" && amount === 1 ? "credit" : unit === "ACUs" && amount === 1 ? "ACU" : unit}`
}

/** Every unit billed, in the harness's own words: "4.50 credits". Empty when nothing was billed. */
export function billedWords(billed: BilledUnits | undefined): string {
  return BILLING_UNITS.flatMap((unit) => (billed?.[unit] ? [unitWords(billed[unit], unit)] : [])).join(" · ")
}

/** What was billed, in its units and, where the person set a price for each, in dollars at it. */
export function billedWithDollars(billed: BilledUnits | undefined, prices: UnitPrices): string {
  const words = billedWords(billed)
  const dollars = unitDollars(billed, prices)
  return dollars === undefined || !words ? words : `${words} · ${formatUsd(dollars)} at your price`
}
