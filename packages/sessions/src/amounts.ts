/**
 * How every surface says a token count and a dollar amount: the composer's meter, Settings › Usage, a compaction's
 * marker, the Fins panel, the phone and the web alike, so one number reads the same wherever it shows. Each reads in
 * the person's own locale (`Intl`, the runtime's unless `locale` names one): a decimal comma, grouping by spaces or
 * dots, the dollar sign where their locale puts it. The words around the numbers stay English. Shares, rates and
 * counts are `./amount-shares`, which only the usage views load.
 */

/** A locale as `Intl` takes one; `undefined` is the runtime's own (the app's language in Electron and the browser). */
export type NumberLocale = string | undefined

const USD = { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol" } as const
const COMPACT = { notation: "compact", maximumSignificantDigits: 3, useGrouping: true } as const
const WHOLE = { maximumFractionDigits: 0 } as const
const CENTS = { ...USD, minimumFractionDigits: 2, maximumFractionDigits: 2 } as const
const DOLLARS = { ...USD, maximumFractionDigits: 0 } as const

/**
 * The runtime locale's format for each set of options, made on first use: an `Intl.NumberFormat` costs far more to
 * make than to use. Keyed weakly by the options, which are this module's constants, so the format is theirs, not state
 * a host holds (`check-host-module-state`).
 */
const made = new WeakMap<Intl.NumberFormatOptions, Intl.NumberFormat>()

/** `options`' format in `locale`: the runtime's own as made once, another locale's made for the call (a test's, a check's). */
export function numbers(locale: NumberLocale, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  if (locale !== undefined) return new Intl.NumberFormat(locale, options)
  let format = made.get(options)
  if (!format) made.set(options, (format = new Intl.NumberFormat(undefined, options)))
  return format
}

/**
 * A count of tokens in at most three significant figures, compact as the locale says it: 940, 1.24K, 12.4K, 124K,
 * 1.24M, 20.7B in English; "1,24 Mio." in German, "124 k" in French, "124万" in Japanese. A count that rounds up to
 * the next unit is said in it (999,960 is 1M, not 1000K). Where the locale has no short form for a size (German and
 * Japanese thousands) the count is said whole and grouped ("12.400"), never rounded without a unit to show it.
 */
export function formatTokens(count: number, locale?: NumberLocale): string {
  if (!Number.isFinite(count)) return "—"
  const value = Math.max(0, Math.round(count))
  const parts = numbers(locale, COMPACT).formatToParts(value)
  return parts.some((part) => part.type === "compact") ? parts.map((part) => part.value).join("") : numbers(locale, WHOLE).format(value)
}

/**
 * Dollars as a person reads a price, in their locale: cents below $10 ($0.42, "3,07 $"), whole dollars grouped from
 * there ($12, $1,294, "2 063 540 $"), and an amount that isn't zero but rounds to it as "<$0.01".
 */
export function formatUsd(amount: number, locale?: NumberLocale): string {
  const cents = numbers(locale, CENTS)
  if (!Number.isFinite(amount) || amount <= 0) return cents.format(0)
  if (amount < 0.005) return `<${cents.format(0.01)}`
  return amount < 9.995 ? cents.format(amount) : numbers(locale, DOLLARS).format(amount)
}

export { CENTS as USD_CENTS, WHOLE as WHOLE_NUMBER }
