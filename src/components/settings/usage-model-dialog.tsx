import { XIcon } from "lucide-react"
import { useMemo } from "react"
import type { UsageAmount, UsageTotals, UsageWindow } from "@mako/host/contracts/automations-usage-updates"
import { AnchoredPopover, AnchoredTitle, type Anchor } from "@/components/ui/anchored"
import { IconAction } from "@/components/ui/kit"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { formatTokens, formatUsd } from "@/lib/format"
import { formatShare, formatUsdRate } from "@mako/sessions/amount-shares"
import { ACCOUNT_SINCE } from "@/lib/account-usage-words"
import { UsageChart } from "./usage-chart"
import { TypeSplit } from "./usage-share-bar"
import type { UsageMetric, UsageSeries } from "./usage-figures"

/** A model's row of a window's breakdown, as the dialog reads it. */
export type UsageModelRow = UsageWindow["models"][number]

/**
 * One model of a window, opened from its row of the breakdown: what it cost and how much, its price per million
 * tokens and how much of its input the cache served, its own chart over the window, and its cost and tokens by type.
 * Loaded only once a row is opened or hovered, so Settings opens without it.
 */
export function UsageModelDialog({
  window,
  model,
  harness,
  metric,
  open,
  onOpenChange,
  anchor,
  onCloseAutoFocus,
}: {
  window: UsageWindow
  model: UsageModelRow
  harness: string | undefined
  metric: UsageMetric
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The row that opened it: it opens there. */
  anchor: Anchor
  /** Where the keyboard goes once it closes: the row that opened it. */
  onCloseAutoFocus: (event: Event) => void
}) {
  const key = `${model.source}\u0000${model.model}`
  const own = useMemo(() => modelWindow(window, model, key), [window, model, key])
  const tokens = model.input + model.output + model.cacheRead + model.cacheWrite
  const input = model.input + model.cacheRead + model.cacheWrite
  const estimated = (model.estimatedCost ?? 0) > 0
  const priced = model.cost > 0
  // A model nothing priced has no cost to chart: its tokens are.
  const measure: UsageMetric = priced ? metric : "tokens"
  const series: UsageSeries[] = [{ key, label: model.model, sources: [key], ink: "bg-foreground/62" }]
  const mark = estimated ? "≈ " : ""
  return (
    <AnchoredPopover open={open} onOpenChange={onOpenChange} anchor={anchor} className="max-h-[calc(100vh-48px)] w-[min(var(--container-content),calc(100vw-24px))]" data-usage-model-dialog={model.model} data-corners="square" onCloseAutoFocus={onCloseAutoFocus}>
      <div className="flex items-start gap-3 px-4 pt-3.5">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <AnchoredTitle className="flex min-w-0 items-center gap-2">
            {harness ? <HarnessIcon harness={harness} className="size-4" /> : null}
            <span className="min-w-0 truncate">{model.model}</span>
          </AnchoredTitle>
          <p className="text-ui text-muted-foreground tabular-nums">
            {model.source} · {priced ? `${formatShare(model.cost, window.total.cost)} of the cost` : `${formatShare(tokens, totalTokens(window.total))} of the tokens`} {ACCOUNT_SINCE[window.id]}
          </p>
        </div>
        <IconAction label="Close" size="sm" keys={["Esc"]} onClick={() => onOpenChange(false)}>
          <XIcon className="size-3.5" />
        </IconAction>
      </div>
      <div className="flex min-h-0 flex-col gap-6 overflow-y-auto px-4 pt-4 pb-4">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4" data-usage-model-figures>
          <Figure label={model.ownCost ? "Cost at your price" : "Cost"} value={priced ? `${mark}${formatUsd(model.cost)}` : "Unpriced"} faint={!priced} />
          <Figure label="Tokens" value={formatTokens(tokens)} />
          <Figure label="Per 1M tokens" value={priced && tokens ? `${mark}${formatUsdRate((model.cost / tokens) * 1_000_000)}` : "—"} faint={!priced} />
          <Figure label="Cache hit" value={input ? formatShare(model.cacheRead, input) : "—"} title="Of the input it read, the share served from the cache." />
        </dl>
        {model.periods ? <UsageChart window={own} metric={measure} series={series} focus={null} name="model" subject={`of ${model.model}`} /> : null}
        <TypeSplit totals={model} />
        <p className="text-label leading-relaxed text-faint" data-usage-model-basis>
          {priced && model.ownCost
            ? `At the price you set for ${model.model}, which no list names, marked ≈. The split by type is at your rates.`
            : priced
            ? estimated
              ? model.reportedCost
                ? `At API prices: ${model.source}'s own where it priced a call, Mako's estimate from list prices where it didn't, marked ≈. The split by type is Mako's.`
                : "At API prices: Mako's estimate from list prices, marked ≈. The split by type is Mako's too."
              : `At API prices, as ${model.source} priced it. The split by type is Mako's, from list prices.`
            : "No known price for this model, so its tokens are shown without a cost."}
        </p>
      </div>
    </AnchoredPopover>
  )
}

function Figure({ label, value, title, faint }: { label: string; value: string; title?: string; faint?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5" title={title}>
      <dt className="truncate text-label text-faint">{label}</dt>
      <dd className={faint ? "truncate text-ui text-faint tabular-nums" : "truncate text-title font-medium tabular-nums"}>{value}</dd>
    </div>
  )
}

function totalTokens(totals: UsageTotals): number {
  return totals.input + totals.output + totals.cacheRead + totals.cacheWrite
}

/** The window with only this model's spend in each period, for a chart of it alone. */
function modelWindow(window: UsageWindow, model: UsageModelRow, key: string): UsageWindow {
  const amounts = new Map<number, UsageAmount>((model.periods ?? []).map(([index, cost, estimatedCost, tokens]) => [index, { cost, estimatedCost, tokens }]))
  return {
    ...window,
    periods: window.periods.map((period, index) => {
      const amount = amounts.get(index)
      return { start: period.start, total: amount ?? { cost: 0, estimatedCost: 0, tokens: 0 }, sources: amount ? { [key]: amount } : {} }
    }),
  }
}
