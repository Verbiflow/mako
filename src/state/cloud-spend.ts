import { CLOUD_SPEND_MAX_CENTS } from "@mako/host/contracts/fin-tuning"
import { getMako } from "@/lib/bridge"
import { createPreference, preferenceScope } from "./preference"

/**
 * The person's ceiling on a day's cloud spend, in cents (the `cloud.dailySpendCents` preference that follows their
 * account), as this window shows it: undefined while they never set one, which the account reads as
 * `CLOUD_SPEND_DEFAULT_CENTS`. The account reads it at each cloud start, so a change here holds the next one.
 */
const spend = createPreference<number | undefined>(undefined, Object.is)
export const applyCloudSpend = spend.apply
export const useCloudSpend = spend.useValue

/** A cleared ceiling uses the account default. */
export function setCloudSpend(cents: number | null, scope = preferenceScope.get()): Promise<void> {
  return spend.save(cents ?? undefined, scope, (owner) => getMako().setPreference("cloud.dailySpendCents", cents, owner))
}

/** A ceiling in cents as Settings › Models' field shows it, in dollars: "20", or "12.50". */
export function spendDollars(cents: number): string {
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2)
}

/** Dollars as typed ("35.5", "$12,50"), in cents, or undefined for what isn't a ceiling (marked, never kept). */
export function spendCents(text: string): number | undefined {
  const trimmed = text.trim().replace(/^\$\s*/, "").replace(/,/g, ".")
  if (!trimmed) return undefined
  const cents = Math.round(Number(trimmed) * 100)
  return Number.isSafeInteger(cents) && cents >= 0 && cents <= CLOUD_SPEND_MAX_CENTS ? cents : undefined
}

/**
 * What leaving the field or pressing Return keeps of `draft`, given the ceiling `kept` now: its cents when it's a
 * ceiling and another than kept, else nothing, and the field shows what's kept again.
 */
export function spendToSave(draft: string, kept: number): number | undefined {
  const next = spendCents(draft)
  return next === undefined || next === kept ? undefined : next
}
