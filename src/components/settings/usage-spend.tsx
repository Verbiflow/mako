import { ChevronRightIcon, RefreshCwIcon } from "lucide-react"
import { Spinner } from "@/components/ui/spinner"
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react"
import { heldUsageWindow, type UsageAmount, type UsageSummary, type UsageTotals, type UsageWindow, type UsageWindowId } from "@mako/host/contracts/automations-usage-updates"
import { BILLING_UNITS, PRICE_TABLES, type BillingUnit } from "@mako/host/contracts/usage-ledger"
import { Eyebrow, Field, IconAction, Segmented } from "@/components/ui/kit"
import { billedWithDollars, billedWords } from "@/lib/billed-units"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { Skeleton } from "@/components/ui/skeleton"
import { formatTokens, formatUsd } from "@/lib/format"
import { formatCount } from "@mako/sessions/amount-shares"
import { cn } from "@/lib/utils"
import { descriptorFor } from "@/state/descriptors"
import { setPref, usePrefs } from "@/state/prefs"
import { useThreads } from "@/state/threads"
import { loadUsage, refreshAccountUsage } from "@/state/usage"
import { UsageChart } from "./usage-chart"
import { TypeSplit } from "./usage-share-bar"
import { UsagePrices } from "./usage-prices"
import type { UsageModelRow } from "./usage-model-dialog"
import { cacheShare, periodLabel, share, shortPath, valueOf, type UsageMetric, type UsageSeries } from "./usage-figures"
import { localWords } from "@mako/protocol/computer-words"
import { ACCOUNT_SINCE } from "@/lib/account-usage-words"

const METRICS = [
  { value: "cost", label: "Cost" },
  { value: "tokens", label: "Tokens" },
] satisfies Array<{ value: UsageMetric; label: string }>

const WINDOWS = [
  { value: "day", label: "24 hours" },
  { value: "week", label: "7 days" },
  { value: "month", label: "30 days" },
  { value: "quarter", label: "90 days" },
] satisfies Array<{ value: UsageWindowId; label: string }>

const SINCE = ACCOUNT_SINCE satisfies Record<UsageWindowId, string>

/** Sources drawn apart in the chart, largest first, in steps of one ink; the rest share the dither. */
const INK = ["bg-foreground/80", "bg-foreground/58", "bg-foreground/42", "bg-foreground/30", "bg-foreground/20"]
const REST = "usage-dither"

type Breakdown = "model" | "period" | "project"

interface Read {
  summary?: UsageSummary | null
  error?: string
  reading: boolean
}

/**
 * What the harnesses on this machine spent, over the last day, week or
 * month: one number, a chart by source, every source, the token totals, and
 * a breakdown by model, period or project. Every figure is the host's, read
 * once for all three windows, so switching window or measure reads nothing.
 */
export function SpendOverview() {
  const metric = usePrefs((prefs) => prefs.usageMetric)
  const windowId = usePrefs((prefs) => prefs.usageWindow)
  const [read, setRead] = useState<Read>({ reading: true })
  const [generation, setGeneration] = useState(0)

  useEffect(() => {
    let current = true
    loadUsage().then(
      (summary) => current && setRead({ summary, reading: false }),
      (reason) => current && setRead((previous) => ({ ...previous, error: reason instanceof Error ? reason.message : String(reason), reading: false }))
    )
    return () => {
      current = false
    }
  }, [generation])

  const window = read.summary ? heldUsageWindow(read.summary, windowId) : undefined
  // A host from before the 90 days answers without them; its windows are the choices.
  const windows = read.summary ? WINDOWS.filter((option) => read.summary?.windows.some((held) => held.id === option.value)) : WINDOWS
  return (
    <section aria-labelledby="usage-local" className="flex flex-col gap-3" data-usage-spend>
      <div className="flex flex-wrap items-center gap-2">
        <Eyebrow id="usage-local" className="mr-auto px-0">
          Spend on this machine
        </Eyebrow>
        <Segmented label="Measure" value={metric} options={METRICS} onChange={(next) => setPref("usageMetric", next)} />
        <Segmented label="Window" value={window?.id ?? windowId} options={windows} onChange={(next) => setPref("usageWindow", next)} />
        <IconAction label="Read usage again" size="xs" disabled={read.reading} aria-busy={read.reading} onClick={() => {
            setRead((previous) => ({ summary: previous.summary, reading: true }))
            setGeneration((value) => value + 1)
            refreshAccountUsage()
          }}>
          <Spinner icon={RefreshCwIcon} turning={read.reading && Boolean(read.summary)} className="size-3.5" />
        </IconAction>
      </div>
      {read.error && !read.summary ? (
        <p className="bg-shell/55 px-3 py-4 text-ui text-faint" data-usage-error>
          {read.error}
        </p>
      ) : read.summary === null ? (
        <Empty>Usage appears here once a supported agent records a turn on this machine.</Empty>
      ) : !window || !read.summary ? (
        <SpendSkeleton />
      ) : (
        <>
          {read.error ? <p className="text-label text-faint" data-usage-error>Couldn&rsquo;t read usage again: {read.error} These are the figures read before.</p> : null}
          <WindowSpend window={window} metric={metric} truncated={read.summary.truncated} reread={() => setGeneration((value) => value + 1)} />
        </>
      )}
    </section>
  )
}

function WindowSpend({ window, metric, truncated, reread }: { window: UsageWindow; metric: UsageMetric; truncated: boolean; reread: () => void }) {
  const [focus, setFocus] = useState<string | null>(null)
  const descriptors = useThreads((state) => state.descriptors)
  if (!window.total.messages) return <Empty>Nothing spent {SINCE[window.id]}. Spend appears here as agents work on this machine.</Empty>

  const sources = [...window.sources].sort((left, right) => valueOf(amountOf(right), metric) - valueOf(amountOf(left), metric))
  const apart = sources.length > INK.length + 1 ? INK.length : sources.length
  const series: UsageSeries[] = sources.slice(0, apart).map((source, index) => ({ key: source.source, label: source.source, sources: [source.source], ink: INK[index] ?? REST }))
  const rest = sources.slice(apart)
  if (rest.length) series.push({ key: "rest", label: `${rest.length} more sources`, sources: rest.map((source) => source.source), ink: REST })
  const inkOf = new Map(series.flatMap((entry) => entry.sources.map((source) => [source, entry] as const)))
  const total = valueOf(amountOf(window.total), metric)
  const estimated = (window.total.estimatedCost ?? 0) > 0

  return (
    <div className="flex flex-col gap-3" data-usage-window={window.id}>
      <div className="flex flex-col gap-5 bg-shell/55 px-4 pt-4 pb-3">
        <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="tabular-nums text-title font-semibold" data-usage-total>
                {metric === "cost" ? cost(window.total) : `${formatTokens(meteredTokens(window.total))} tokens`}
              </span>
              <span className="text-ui text-faint">
                {metric === "cost" ? "at API prices" : "processed"} {SINCE[window.id]}
              </span>
            </div>
            <span className="text-label text-faint tabular-nums">
              {plural(window.sessions, "session")} · {metric === "cost" ? `${formatTokens(meteredTokens(window.total))} tokens` : `${cost(window.total)} at API prices`}
              {estimated && metric === "cost" ? " · partly Mako's estimate" : ""}
            </span>
          </div>
          <CacheSavings totals={window.total} />
        </div>
        <UsageChart window={window} metric={metric} series={series} focus={focus} />
        <ul className="-mx-1.5 flex flex-col pt-2" onMouseLeave={() => setFocus(null)} data-usage-sources>
          {sources.map((source) => {
            const entry = inkOf.get(source.source)
            const value = valueOf(amountOf(source), metric)
            const outside = source.harness ? descriptorFor({ descriptors }, source.harness)?.usage.outsideMako : undefined
            const unpriced = metric === "cost" && !source.cost && (source.unpricedTokens ?? 0) > 0
            const billed = billedWords(source.billed)
            return (
              <li
                key={source.source}
                onMouseEnter={() => setFocus(entry?.key ?? null)}
                title={[outside?.state === "absent" ? outside.reason : undefined, unpriced ? `${formatTokens(source.unpricedTokens ?? 0)} tokens have no known price` : undefined].filter(Boolean).join(" ") || undefined}
                className="flex items-center gap-2 px-1.5 py-1 transition-colors duration-100 hover:bg-fill-hover"
              >
                <span aria-hidden className={cn("size-2 shrink-0", entry?.ink)} />
                {source.harness ? <HarnessIcon harness={source.harness} className="size-3.5" /> : <span aria-hidden className="size-3.5 shrink-0" />}
                <span className="min-w-0 truncate text-ui">{source.source}</span>
                <span className="min-w-0 shrink-[4] truncate text-label text-faint tabular-nums">
                  {source.sessions ? plural(source.sessions, "session") : plural(source.messages, "call")}
                  {outside?.state === "absent" ? " · only what ran in Mako" : ""}
                  {billed && !unpriced ? ` · ${billed}` : ""}
                  {source.ownCost ? " · your price" : ""}
                </span>
                <span className="flex-1" />
                <span className="w-12 shrink-0 text-right text-label text-faint tabular-nums">{unpriced ? "" : share(value, total)}</span>
                <span className="w-24 shrink-0 text-right text-ui tabular-nums">
                  {unpriced ? <span className="text-label text-faint">{billed || "Unpriced"}</span> : metric === "cost" ? cost(source) : formatTokens(value)}
                </span>
              </li>
            )
          })}
        </ul>
      </div>

      <Totals window={window} />
      <Billed window={window} />
      <UsagePrices window={window} onChange={reread} />
      <Breakdowns window={window} metric={metric} />

      <p className="text-label leading-relaxed text-faint" data-estimate-policy>
        Read only from session files on this machine and Mako&rsquo;s own records, its commit drafts included. No figure here is a bill: each is what the tokens cost at API prices, a harness&rsquo;s own where it prices them and, where it prices none, Mako&rsquo;s estimate from API list prices
        {window.priceTables?.length ? ` read ${window.priceTables.join(", ")}` : ""}, marked ≈{window.total.ownCost ? ", or the price you set for a model with none" : ""}. A subscription is billed by its plan, whatever its tokens would cost at API prices; discounts and billing adjustments are not included. {localWords("Days start at midnight on this Mac’s clock.")}
        {truncated ? " Some session records could not be read, so these totals may be low; the host log names them." : ""}
        {window.incomplete?.length ? ` ${NAMES.format(window.incomplete)} recorded some of ${window.incomplete.length === 1 ? "its" : "their"} usage as incomplete, so these totals may be low.` : ""}
      </p>
    </div>
  )
}

/**
 * What reading the cache saved, a headline beside the total and quieter than it: each cache read at its model's input
 * rate less what it cost, at API prices, often more than the total itself, so it never reads as the figure that was
 * spent. Always Mako's estimate, so always "≈"; nothing from a host from before it.
 */
function CacheSavings({ totals }: { totals: UsageTotals }) {
  const saved = totals.cacheSavings ?? 0
  const measured = cacheShare(totals)
  if (!(saved > 0)) return null
  return (
    <div className="flex min-w-0 flex-col gap-0.5" data-usage-savings title="What these cache reads would have cost more as uncached input, at the API list price of each model; Mako's estimate.">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="tabular-nums text-ui font-medium" data-usage-savings-amount>≈ {formatUsd(saved)}</span>
        <span className="text-ui text-faint">saved by the cache</span>
      </div>
      <span className="text-label text-faint tabular-nums">{measured ?? "Reported reads at API prices"}</span>
    </div>
  )
}

/** Where the window's cost and tokens went by type, and how its cost was priced. */
function Totals({ window }: { window: UsageWindow }) {
  const { total } = window
  const own = total.ownCost ?? 0
  const estimated = Math.max(0, (total.estimatedCost ?? 0) - own)
  return (
    <div className="@container flex flex-col gap-5 bg-shell/55 px-4 pt-3.5 pb-4" data-usage-totals>
      <TypeSplit totals={total} />
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 @xl:auto-cols-fr @xl:grid-flow-col @xl:grid-cols-none" data-usage-priced>
        <Figure label="As harnesses priced it" value={formatUsd(total.reportedCost ?? 0)} />
        <Figure
          label="Cost at API list prices"
          value={estimated > 0 ? `≈ ${formatUsd(estimated)}` : formatUsd(0)}
          title={estimated > 0 ? estimateSource(window.priceTables ?? []) : undefined}
        />
        {own > 0 ? <Figure label="At your prices" value={`≈ ${formatUsd(own)}`} title="Models with no list price, at the price you set below." data-usage-own /> : null}
        {own > 0 && !total.unpricedTokens ? null : <Figure label="Without a known price" value={`${formatTokens(total.unpricedTokens ?? 0)} tokens`} />}
        <Figure label="Model calls" value={formatCount(total.messages)} />
      </dl>
    </div>
  )
}

/** Singular names of the units, for a price "per credit". */
const UNIT_ONE = { credits: "credit", ACUs: "ACU" } satisfies Record<BillingUnit, string>

/**
 * What harnesses billed in units of their own (Devin's credits), which no
 * dollar figure above holds, and the price per unit the person pays, at
 * which each is shown in dollars too. No price is read from the account: its
 * plan status names none.
 */
function Billed({ window }: { window: UsageWindow }) {
  const prices = usePrefs((prefs) => prefs.unitPrices)
  const sources = window.sources.filter((source) => billedWords(source.billed))
  const units = BILLING_UNITS.filter((unit) => window.total.billed?.[unit])
  if (!sources.length) return null
  return (
    <section aria-labelledby="usage-billed" className="flex flex-col gap-2" data-usage-billed>
      <Eyebrow id="usage-billed" className="px-0">
        Billed in {NAMES.format(units)}
      </Eyebrow>
      <ul className="flex flex-col">
        {sources.map((source) => (
          <li key={source.source} className="flex items-center gap-2 px-1.5 py-1 text-ui">
            {source.harness ? <HarnessIcon harness={source.harness} className="size-3.5" /> : <span aria-hidden className="size-3.5 shrink-0" />}
            <span className="min-w-0 truncate">{source.source}</span>
            <span className="flex-1" />
            <span className="tabular-nums" data-billed-source>{billedWithDollars(source.billed, prices)}</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-1.5">
        {units.map((unit) => (
          <label key={unit} className="flex items-center gap-2 text-label text-faint">
            Your price per {UNIT_ONE[unit]}, USD
            <Field
              aria-label={`Your price per ${UNIT_ONE[unit]} in USD`}
              className="w-20"
              type="number"
              min={0}
              step="any"
              placeholder="Not set"
              value={prices[unit] ?? ""}
              onChange={(event) => {
                const price = event.target.valueAsNumber
                setPref("unitPrices", { ...prices, [unit]: Number.isFinite(price) && price >= 0 ? price : undefined })
              }}
              data-unit-price={unit}
            />
          </label>
        ))}
      </div>
      <p className="text-label leading-relaxed text-faint">
        {NAMES.format(sources.map((source) => source.source))} {sources.length === 1 ? "bills" : "bill"} in {NAMES.format(units)}, not dollars, so {sources.length === 1 ? "these are" : "they are"} in no dollar figure above. They show in dollars only at the price you set from your plan.
      </p>
    </section>
  )
}

function Figure({ label, value, title, ...data }: { label: string; value: string; title?: string; "data-usage-own"?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5" title={title} {...data}>
      <dt className="truncate text-label text-faint">{label}</dt>
      <dd className="truncate text-ui tabular-nums">{value}</dd>
    </div>
  )
}

const loadModelDialog = () => import("./usage-model-dialog")
const UsageModelDialog = lazy(() => loadModelDialog().then((module) => ({ default: module.UsageModelDialog })))

/** The window by model, by period (newest first) or by project, sorted by the measure in use. */
function Breakdowns({ window, metric }: { window: UsageWindow; metric: UsageMetric }) {
  const [by, setBy] = useState<Breakdown>("model")
  // The model opened, kept once closed so the dialog leaves showing what it showed.
  const [opened, setOpened] = useState<{ key: string; open: boolean } | null>(null)
  // The row that opened it: the model's popover opens there, and the keyboard goes back here when it closes.
  const opener = useRef<HTMLElement | null>(null)
  const chosen = opened ? window.models.find((model) => modelKey(model) === opened.key) : undefined
  const harnessOf = new Map(window.sources.map((source) => [source.source, source.harness]))
  const total = valueOf(amountOf(window.total), metric)
  const byMetric = <T extends UsageTotals>(rows: readonly T[]) => [...rows].sort((left, right) => valueOf(amountOf(right), metric) - valueOf(amountOf(left), metric))
  const unit = window.resolution === "hour" ? "Hour" : "Day"
  return (
    <section aria-labelledby="usage-breakdown" className="flex flex-col gap-2" data-usage-breakdown={by}>
      <div className="flex items-center gap-2">
        <Eyebrow id="usage-breakdown" className="mr-auto px-0">
          Breakdown
        </Eyebrow>
        <Segmented
          label="Break down by"
          value={by}
          options={[
            { value: "model", label: "Model" },
            { value: "period", label: unit },
            { value: "project", label: "Project" },
          ]}
          onChange={setBy}
        />
      </div>
      <table className="w-full table-fixed text-ui">
        <colgroup>
          <col />
          <col className="w-24" />
          <col className="w-16" />
          <col className="w-24" />
        </colgroup>
        <thead>
          <tr className="border-b border-hairline text-left text-label text-faint">
            <th className="py-1.5 pl-1.5 font-normal">{by === "model" ? "Model" : by === "period" ? unit : "Project"}</th>
            <th className="py-1.5 text-right font-normal">Cost</th>
            <th className="py-1.5 text-right font-normal">Share</th>
            <th className="py-1.5 pr-1.5 text-right font-normal">Tokens</th>
          </tr>
        </thead>
        <tbody>
          {by === "model"
            ? byMetric(window.models).map((model) => (
                <BreakdownRow
                  key={modelKey(model)}
                  totals={model}
                  metric={metric}
                  total={total}
                  title={`${model.model} through ${model.source}`}
                  open={{ label: `${model.model} through ${model.source}`, onOpen: (button) => {
                      opener.current = button
                      setOpened({ key: modelKey(model), open: true })
                    } }}
                >
                  {harnessOf.get(model.source) ? <HarnessIcon harness={harnessOf.get(model.source) ?? ""} className="size-3.5" /> : <span aria-hidden className="size-3.5 shrink-0" />}
                  <span className="min-w-0 truncate">{model.model}</span>
                  <span className="min-w-0 shrink-[4] truncate text-label text-faint">{model.source}</span>
                  {model.ownCost ? <span className="min-w-0 shrink-[4] truncate text-label text-faint" data-usage-own-cost>· your price</span> : null}
                </BreakdownRow>
              ))
            : by === "period"
              ? window.periods.toReversed().map((period) => (
                  <BreakdownRow key={period.start} amount={period.total} metric={metric} total={total}>
                    <span className="min-w-0 truncate">{periodLabel(period.start, window.resolution)}</span>
                  </BreakdownRow>
                ))
              : [
                  ...byMetric(window.projects).map((project) => (
                    <BreakdownRow key={project.cwd} totals={project} metric={metric} total={total} title={project.cwd}>
                      <span className="min-w-0 truncate">{shortPath(project.cwd)}</span>
                    </BreakdownRow>
                  )),
                  window.otherProjects ? (
                    <BreakdownRow key="other" totals={window.otherProjects} metric={metric} total={total} faint>
                      <span className="min-w-0 truncate">{plural(window.otherProjects.count, "more project")}</span>
                    </BreakdownRow>
                  ) : null,
                ]}
        </tbody>
      </table>
      {chosen ? (
        <Suspense fallback={null}>
          <UsageModelDialog
            window={window}
            model={chosen}
            harness={harnessOf.get(chosen.source)}
            metric={metric}
            open={Boolean(opened?.open)}
            onOpenChange={(open) => setOpened((previous) => (previous ? { ...previous, open } : null))}
            anchor={opener}
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              if (opener.current?.isConnected) opener.current.focus()
            }}
          />
        </Suspense>
      ) : null}
    </section>
  )
}

function modelKey(model: Pick<UsageModelRow, "model" | "source">): string {
  return `${model.source}\u0000${model.model}`
}

function BreakdownRow({
  totals,
  amount = totals ? amountOf(totals) : undefined,
  metric,
  total,
  title,
  faint,
  open,
  children,
}: {
  totals?: UsageTotals
  amount?: UsageAmount
  metric: UsageMetric
  total: number
  title?: string
  faint?: boolean
  /** A row that opens a dialog of its own: the whole row is its button, reached by Tab, opened by Enter or Space. */
  open?: { label: string; onOpen: (button: HTMLButtonElement) => void }
  children: ReactNode
}) {
  const value = valueOf(amount, metric)
  const unpriced = totals && !totals.cost && (totals.unpricedTokens ?? 0) > 0
  const empty = !amount?.tokens && !amount?.cost
  return (
    <tr className={cn("group/row border-b border-hairline/60 transition-colors duration-100 hover:bg-fill-hover", open && "relative cursor-pointer", (faint || empty) && "text-faint")} title={title}>
      <td className="py-1.5 pl-1.5">
        {open ? (
          <button
            type="button"
            aria-haspopup="dialog"
            aria-label={open.label}
            onClick={(event) => open.onOpen(event.currentTarget)}
            onPointerEnter={() => void loadModelDialog()}
            onFocus={() => void loadModelDialog()}
            className="group/open flex w-full min-w-0 items-center gap-2 text-left outline-none after:absolute after:inset-0 focus-visible:after:ring-1 focus-visible:after:ring-ring focus-visible:after:ring-inset"
            data-usage-model-open
          >
            {children}
            <ChevronRightIcon aria-hidden className="ml-auto size-3 shrink-0 text-faint opacity-0 transition-opacity duration-100 group-hover/row:opacity-100 group-focus-visible/open:opacity-100" />
          </button>
        ) : (
          <span className="flex min-w-0 items-center gap-2">{children}</span>
        )}
      </td>
      <td className={cn("py-1.5 text-right tabular-nums", metric !== "cost" && "text-muted-foreground")}>
        {empty ? "—" : unpriced ? <span className="text-label text-faint">Unpriced</span> : `${(amount?.estimatedCost ?? 0) > 0 ? "≈ " : ""}${formatUsd(amount?.cost ?? 0)}`}
      </td>
      <td className="py-1.5 text-right text-label text-faint tabular-nums">{empty || (metric === "cost" && unpriced) ? "—" : share(value, total)}</td>
      <td className={cn("py-1.5 pr-1.5 text-right tabular-nums", metric !== "tokens" && "text-muted-foreground")}>{empty ? "—" : formatTokens(amount?.tokens ?? 0)}</td>
    </tr>
  )
}

function SpendSkeleton() {
  return (
    <div aria-busy className="flex flex-col gap-3" data-usage-loading>
      <div className="flex flex-col gap-5 bg-shell/55 px-4 pt-4 pb-3">
        <div className="flex flex-col gap-1.5">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-3.5 w-56" />
        </div>
        <Skeleton className="ml-14 h-44" />
        <div className="flex flex-col gap-2 pt-3">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      </div>
      <Skeleton className="h-36 w-full" />
    </div>
  )
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="bg-shell/55 px-3 py-4 text-center text-ui text-faint">{children}</p>
}

function amountOf(totals: UsageTotals): UsageAmount {
  return { cost: totals.cost, estimatedCost: totals.estimatedCost ?? 0, tokens: meteredTokens(totals) }
}

/** A total with any estimate in it is one, and says so. */
function cost(totals: UsageTotals): string {
  return `${(totals.estimatedCost ?? 0) > 0 ? "≈ " : ""}${formatUsd(totals.cost)}`
}

function meteredTokens(totals: UsageTotals): number {
  return totals.input + totals.output + totals.cacheRead + totals.cacheWrite
}

function plural(count: number, noun: string): string {
  return `${formatCount(count)} ${count === 1 ? noun : `${noun}s`}`
}

/** Where Mako's estimate came from: each table's day and its sources. */
function estimateSource(tables: readonly string[]): string {
  const sources = PRICE_TABLES.filter((entry) => tables.includes(entry.id)).flatMap((entry) => entry.sources)
  return `Estimated from API list prices read ${tables.join(", ") || "recently"}${sources.length ? ` (${sources.join(", ")})` : ""}, for tokens no harness priced.`
}

const NAMES = new Intl.ListFormat("en", { type: "conjunction" })
