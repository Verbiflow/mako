/**
 * How every surface says a token count, a dollar amount, a share and a count: the composer's meter, Settings › Usage,
 * a compaction's marker, the Fins panel, the phone and the web alike, so one number reads the same wherever it shows.
 * Each reads in the person's own locale (`Intl`, the runtime's unless `locale` names one): a decimal comma, grouping
 * by spaces or dots, the dollar sign where their locale puts it. The words around the numbers stay English.
 */

/** A locale as `Intl` takes one; `undefined` is the runtime's own (the app's language in Electron and the browser). */
export type NumberLocale = string | undefined

/** One `Intl.NumberFormat` per locale and shape, made once: making one costs far more than using it. */
const made = new Map<string, Intl.NumberFormat>()

function numbers(locale: NumberLocale, shape: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale ?? ""}\u0000${shape}`
  let format = made.get(key)
  if (!format) {
    format = new Intl.NumberFormat(locale, options)
    made.set(key, format)
  }
  return format
}

const COMPACT: Intl.NumberFormatOptions = { notation: "compact", maximumSignificantDigits: 3, useGrouping: true }
const WHOLE: Intl.NumberFormatOptions = { maximumFractionDigits: 0 }

/**
 * A count of tokens in at most three significant figures, compact as the locale says it: 940, 1.24K, 12.4K, 124K,
 * 1.24M, 20.7B in English; "1,24 Mio." in German, "124 k" in French, "124万" in Japanese. A count that rounds up to
 * the next unit is said in it (999,960 is 1M, not 1000K). Where the locale has no short form for a size (German and
 * Japanese thousands) the count is said whole and grouped ("12.400"), never rounded without a unit to show it.
 */
export function formatTokens(count: number, locale?: NumberLocale): string {
  if (!Number.isFinite(count)) return "—"
  const value = Math.max(0, Math.round(count))
  const parts = numbers(locale, "compact", COMPACT).formatToParts(value)
  if (parts.some((part) => part.type === "compact")) return parts.map((part) => part.value).join("")
  return numbers(locale, "whole", WHOLE).format(value)
}

const USD = { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol" } as const

/**
 * Dollars as a person reads a price, in their locale: cents below $10 ($0.42, "3,07 $"), whole dollars grouped from
 * there ($12, $1,294, "2 063 540 $"), and an amount that isn't zero but rounds to it as "<$0.01".
 */
export function formatUsd(amount: number, locale?: NumberLocale): string {
  const cents = numbers(locale, "usd-cents", { ...USD, minimumFractionDigits: 2, maximumFractionDigits: 2 })
  if (!Number.isFinite(amount) || amount <= 0) return cents.format(0)
  if (amount < 0.005) return `<${cents.format(0.01)}`
  if (amount < 9.995) return cents.format(amount)
  return numbers(locale, "usd-whole", { ...USD, minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(amount)
}

/**
 * A price per million tokens: cents from a dime up ($0.67, $4.00, $15.00), and two significant figures below it
 * ($0.025), where cents would round a real rate to nothing.
 */
export function formatUsdRate(perMillion: number, locale?: NumberLocale): string {
  if (!Number.isFinite(perMillion) || perMillion <= 0) return formatUsd(0, locale)
  if (perMillion >= 0.1) return numbers(locale, "usd-cents", { ...USD, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(perMillion)
  return numbers(locale, "usd-small", { ...USD, maximumSignificantDigits: 2 }).format(perMillion)
}

/** A whole count, grouped as the locale groups it: "1,167", "1.167", "1 167". */
export function formatCount(count: number, locale?: NumberLocale): string {
  return Number.isFinite(count) ? numbers(locale, "whole", WHOLE).format(Math.round(count)) : "—"
}

/** A whole percent, said as the locale says one: "42%", "42 %". `percent` is out of 100. */
export function formatPercent(percent: number, locale?: NumberLocale): string {
  const value = Number.isFinite(percent) ? Math.round(percent) : 0
  return numbers(locale, "percent", { style: "percent", maximumFractionDigits: 0 }).format(value / 100)
}

/**
 * `part` as a share of `total`, as a person reads it: small shares keep a decimal (5.5%), larger ones are whole (38%),
 * and a share that isn't zero never reads as 0% ("<0.1%").
 */
export function formatShare(part: number, total: number, locale?: NumberLocale): string {
  const whole = numbers(locale, "percent", { style: "percent", maximumFractionDigits: 0 })
  if (!part || !total || !Number.isFinite(part / total)) return whole.format(0)
  const share = part / total
  const tenth = numbers(locale, "percent-tenth", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 })
  if (share < 0.001) return `<${tenth.format(0.001)}`
  const percent = share * 100
  return percent < 10 && Math.round(percent * 10) % 10 ? tenth.format(share) : whole.format(share)
}
