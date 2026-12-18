import type { UsageTotals } from "@mako/host/contracts/automations-usage-updates"
import { formatTokens, formatUsd } from "@/lib/format"
import { formatCount, formatShare } from "@mako/sessions/amount-shares"
import { cacheShare } from "./usage-figures"
import { cn } from "@/lib/utils"

/** One part of a whole: its name, its size, how it reads, and its swatch. */
export interface ShareSegment {
  key: string
  label: string
  value: number
  /** How its amount reads in the legend: "≈ $263", "22B". */
  words: string
  ink: string
  /** More about it, for the legend's tip. */
  title?: string
}

/**
 * A whole split into its parts: one slim bar, each part a step of the text colour in order, and a legend saying each
 * part's amount and share. The bar is a picture of the legend, which says everything in words, so a screen reader
 * reads the legend alone. Sized by its container, so the desk's Settings and a phone draw the same thing.
 */
export function ShareBar({ label, segments, className }: { label: string; segments: readonly ShareSegment[]; className?: string }) {
  const total = segments.reduce((sum, segment) => sum + Math.max(0, segment.value), 0)
  const shown = segments.filter((segment) => segment.value > 0)
  return (
    <figure className={cn("flex min-w-0 flex-col gap-2", className)} data-share-bar={label}>
      <figcaption className="text-label text-faint">{label}</figcaption>
      {/* As tall as the legend's swatch, so each segment is its swatch drawn wide. */}
      <div aria-hidden className="flex h-2 gap-px">
        {total > 0 ? (
          shown.map((segment) => (
            <span key={segment.key} className={cn("h-full min-w-0.5", segment.ink)} style={{ flex: `${segment.value} 1 0` }} data-share-segment={segment.key} />
          ))
        ) : (
          <span className="h-full flex-1 bg-foreground/8" />
        )}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {shown.map((segment) => (
          <li key={segment.key} className="inline-flex min-w-0 items-baseline gap-1.5 text-label tabular-nums" title={segment.title} data-share-legend={segment.key}>
            <span aria-hidden className={cn("size-2 shrink-0 self-center", segment.ink)} />
            <span className="text-muted-foreground">{segment.label}</span>
            <span>{segment.words}</span>
            <span className="text-faint">{formatShare(segment.value, total)}</span>
          </li>
        ))}
      </ul>
    </figure>
  )
}

/**
 * Each type of token's swatch, the same in every bar: a step of the share ramp (`--share-*`, faint to full) in the
 * bar's order, so each part is a clear step from the one beside it and a cost that isn't split, dithered, follows.
 */
const TYPE_INK = {
  input: "bg-share-1",
  cacheRead: "bg-share-2",
  cacheWrite: "bg-share-3",
  output: "bg-share-4",
} as const

const TYPE_LABEL = { input: "Input", cacheRead: "Cache read", cacheWrite: "Cache write", output: "Output" } as const
const TYPES = ["input", "cacheRead", "cacheWrite", "output"] as const

function CacheCoverage({ totals }: { totals: UsageTotals }) {
  const coverage = totals.cacheCoverage
  if (!totals.messages) return null
  const share = cacheShare(totals)
  const count = (n: number) => `${formatCount(n)} of ${formatCount(totals.messages)}`
  return (
    <p className="mt-2 text-label text-faint tabular-nums" data-cache-coverage>
      {!coverage ? "Cache reporting coverage unknown" : <>
        {share ?? (coverage.reads ? "No measured input" : "Cache reads unreported")}
        {coverage.reads > 0 && coverage.reads < totals.messages ? ` · ${count(coverage.reads)} records reported reads` : null}
        {!coverage.writes ? " · Writes unreported" : coverage.writes < totals.messages ? ` · ${count(coverage.writes)} records reported writes` : !totals.cacheWrite ? " · 0 writes" : null}
      </>}
    </p>
  )
}

/**
 * A total's cost and tokens by type of token, side by side where there's room and one above the other where there
 * isn't. The cost's split is Mako's (each call's cost shared out by its types' list prices), so its parts are marked
 * "≈"; a cost no list price splits (a model the table doesn't list) is its own part, never spread over the rest. An
 * older host's summary has no split, and only the tokens are drawn.
 */
export function TypeSplit({ totals, className }: { totals: UsageTotals; className?: string }) {
  const split = totals.typeCost
  const unsplit = split ? Math.max(0, totals.cost - TYPES.reduce((sum, type) => sum + split[type], 0)) : 0
  const cost: ShareSegment[] = split
    ? [
        ...TYPES.map((type) => ({ key: type, label: TYPE_LABEL[type], value: split[type], words: `≈ ${formatUsd(split[type])}`, ink: TYPE_INK[type] })),
        // Below a cent in a thousand dollars, a rounding's leftover, not a part.
        ...(unsplit > Math.max(0.005, totals.cost * 0.001)
          ? [{ key: "unsplit", label: "Not split", value: unsplit, words: formatUsd(unsplit), ink: "usage-dither", title: "A cost a harness priced for a model with no known list price, which Mako can't split by type." }]
          : []),
      ]
    : []
  const share = cacheShare(totals)
  const tokens: ShareSegment[] = TYPES.map((type) => ({
    key: type,
    label: TYPE_LABEL[type],
    value: totals[type],
    words: formatTokens(totals[type]),
    ink: TYPE_INK[type],
    ...(type === "cacheRead" && share && { title: share }),
  }))
  return (
    <div className={cn("@container", className)} data-type-split>
      <div className="grid gap-x-8 gap-y-4 @xl:grid-cols-2">
        {cost.length ? <ShareBar label="Cost by type" segments={cost} /> : null}
        <div>
          <ShareBar label="Tokens by type" segments={tokens} />
          <CacheCoverage totals={totals} />
        </div>
      </div>
    </div>
  )
}
