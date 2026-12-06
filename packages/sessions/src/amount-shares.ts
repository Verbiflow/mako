import { formatUsd, numbers, USD_CENTS, WHOLE_NUMBER, type NumberLocale } from "./amounts.js"

/**
 * The usage views' other figures, in the person's locale as `./amounts` says tokens and dollars: a price per million
 * tokens, a whole count, a percent and a share. Apart from `./amounts` so the desk's first paint, which says only
 * tokens and dollars, doesn't load them.
 */

const SMALL = { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", maximumSignificantDigits: 2 } as const
const PERCENT = { style: "percent", maximumFractionDigits: 0 } as const
const TENTH = { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 } as const

/**
 * A price per million tokens: cents from a dime up ($0.67, $4.00, $15.00), and two significant figures below it
 * ($0.025), where cents would round a real rate to nothing.
 */
export function formatUsdRate(perMillion: number, locale?: NumberLocale): string {
  if (!Number.isFinite(perMillion) || perMillion <= 0) return formatUsd(0, locale)
  return numbers(locale, perMillion >= 0.1 ? USD_CENTS : SMALL).format(perMillion)
}

/** A whole count, grouped as the locale groups it: "1,167", "1.167", "1 167". */
export function formatCount(count: number, locale?: NumberLocale): string {
  return Number.isFinite(count) ? numbers(locale, WHOLE_NUMBER).format(Math.round(count)) : "—"
}

/** A whole percent, said as the locale says one: "42%", "42 %". `percent` is out of 100. */
export function formatPercent(percent: number, locale?: NumberLocale): string {
  return numbers(locale, PERCENT).format((Number.isFinite(percent) ? Math.round(percent) : 0) / 100)
}

/**
 * `part` as a share of `total`, as a person reads it: small shares keep a decimal (5.5%), larger ones are whole (38%),
 * and a share that isn't zero never reads as 0% ("<0.1%").
 */
export function formatShare(part: number, total: number, locale?: NumberLocale): string {
  const share = part / total
  if (!part || !total || !Number.isFinite(share)) return numbers(locale, PERCENT).format(0)
  if (share < 0.001) return `<${numbers(locale, TENTH).format(0.001)}`
  const percent = share * 100
  return numbers(locale, percent < 10 && Math.round(percent * 10) % 10 ? TENTH : PERCENT).format(share)
}
