import { preferenceScope, usePreferenceScope, type PreferenceScope } from "@/state/preference"
import { useEffect, useId, useRef, useState } from "react"
import type { UsageWindow } from "@mako/host/contracts/automations-usage-updates"
import { listedModels } from "@mako/host/contracts/model-prices"
import type { OwnPrice } from "@mako/host/contracts/own-prices"
import { Action, Eyebrow, Field, Segmented, Select } from "@/components/ui/kit"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { formatTokens, formatUsd } from "@/lib/format"
import { formatUsdRate } from "@mako/sessions/amount-shares"
import { setOwnPrice, useOwnPrices } from "@/state/usage-prices"

/** A model the person can price: one with tokens no list prices, or one they priced already. */
interface Priceable {
  model: string
  source: string
  harness: string | undefined
  /** Its tokens in the window that have no price at all. */
  unpriced: number
  /** What its calls cost at the person's price, in the window. */
  own: number
}

/**
 * Settings › Usage › Your prices: a price for each model no list names, so its tokens have a cost (a model the person
 * prices is in every total, the account's digests and the composer's popover, marked "your price"). Its own rates per
 * million tokens, or the price of a model the list does name. Shown only while there's a model to price.
 */
export function UsagePrices({ window, onChange }: { window: UsageWindow; onChange: () => void }) {
  const scope = usePreferenceScope()
  const own = useOwnPrices()
  const rows = priceable(window, Object.keys(own))
  const [editing, setEditing] = useState<string | null>(null)
  // The row whose editor just closed: the keyboard goes back to its button, not to the page's start.
  const closed = useRef<string | null>(null)
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    if (editing !== null || closed.current === null) return
    const model = closed.current
    closed.current = null
    ;[...(list.current?.querySelectorAll<HTMLElement>("[data-usage-price]") ?? [])].find((row) => row.dataset.usagePrice === model)?.querySelector<HTMLElement>("[data-usage-price-edit]")?.focus()
  }, [editing])
  if (!rows.length) return null
  return (
    <section aria-labelledby="usage-prices" className="flex flex-col gap-2" data-usage-prices>
      <Eyebrow id="usage-prices" className="px-0">
        Your prices
      </Eyebrow>
      <ul ref={list} className="flex flex-col bg-shell/55 px-4 py-1.5">
        {rows.map((row) => (
          <li key={row.model} className="flex flex-col py-1.5" data-usage-price={row.model}>
            <div className="flex min-h-7 items-center gap-2">
              {row.harness ? <HarnessIcon harness={row.harness} className="size-3.5" /> : <span aria-hidden className="size-3.5 shrink-0" />}
              <span className="min-w-0 truncate text-ui">{row.model}</span>
              <span className="min-w-0 shrink-[4] truncate text-label text-faint tabular-nums">
                {row.source}
                {own[row.model] ? ` · ${priceWords(own[row.model])}` : ""}
              </span>
              <span className="flex-1" />
              <span className="shrink-0 text-label text-faint tabular-nums">
                {row.own > 0 ? `≈ ${formatUsd(row.own)} at your price` : row.unpriced > 0 ? `${formatTokens(row.unpriced)} tokens unpriced` : ""}
              </span>
              {editing !== row.model ? (
                <Action size="xs" tone="ghost" onClick={() => setEditing(row.model)} aria-label={`${own[row.model] ? "Change" : "Set"} the price of ${row.model}`} data-usage-price-edit>
                  {own[row.model] ? "Change" : "Set price"}
                </Action>
              ) : null}
            </div>
            {editing === row.model ? (
              <PriceEditor
                key={scope.generation}
                scope={scope}
                model={row.model}
                price={own[row.model]}
                onDone={(changed) => {
                  closed.current = row.model
                  setEditing(null)
                  if (changed) onChange()
                }}
              />
            ) : null}
          </li>
        ))}
      </ul>
      <p className="text-label leading-relaxed text-faint">
        For models with no list price. Mako counts their tokens at the price you set, marks those figures as your price, and uses it on every device signed in to your account.
      </p>
    </section>
  )
}

const LISTED_MODELS = listedModels()

type Kind = "rates" | "as"
const KINDS = [
  { value: "rates", label: "Its own rates" },
  { value: "as", label: "Same as a listed model" },
] satisfies Array<{ value: Kind; label: string }>

/** A price's fields, as typed: kept as text so a half-typed "0." stays as the person left it. */
interface Draft {
  kind: Kind
  input: string
  output: string
  cacheRead: string
  as: string
}

function draftOf(price: OwnPrice | undefined): Draft {
  if (price && "as" in price) return { kind: "as", input: "", output: "", cacheRead: "", as: price.as }
  return {
    kind: "rates",
    input: price ? String(price.input) : "",
    output: price ? String(price.output) : "",
    cacheRead: price?.cacheRead !== undefined ? String(price.cacheRead) : "",
    as: LISTED_MODELS[0] ?? "",
  }
}

/** A rate as typed, or undefined for none or one that isn't a price. */
function rate(text: string): number | undefined {
  if (!text.trim()) return undefined
  const value = Number(text.replace(",", "."))
  return Number.isFinite(value) && value >= 0 && value <= 10_000 ? value : undefined
}

function priceOfDraft(draft: Draft): OwnPrice | undefined {
  if (draft.kind === "as") return LISTED_MODELS.includes(draft.as) ? { as: draft.as } : undefined
  const input = rate(draft.input)
  const output = rate(draft.output)
  const cacheRead = rate(draft.cacheRead)
  if (input === undefined || output === undefined) return undefined
  return { input, output, ...(cacheRead !== undefined && { cacheRead }) }
}

function PriceEditor({ scope, model, price, onDone }: { scope: PreferenceScope; model: string; price: OwnPrice | undefined; onDone: (changed: boolean) => void }) {
  const [draft, setDraft] = useState(() => draftOf(price))
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const id = useId()
  const next = priceOfDraft(draft)
  const save = async (value: OwnPrice | null) => {
    setSaving(true)
    setError(undefined)
    try {
      await setOwnPrice(model, value, scope)
      if (scope === preferenceScope.get()) onDone(true)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      setSaving(false)
    }
  }
  const field = (key: "input" | "output" | "cacheRead", label: string, placeholder: string, first = false) => (
    <label className="flex min-w-0 flex-col gap-1 text-label text-faint">
      {label}
      <Field
        inputMode="decimal"
        autoFocus={first}
        className="w-full tabular-nums"
        placeholder={placeholder}
        value={draft[key]}
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
        aria-invalid={draft[key].trim() !== "" && rate(draft[key]) === undefined}
        data-usage-price-field={key}
      />
    </label>
  )
  return (
    <form
      className="flex flex-col gap-3 pt-2 pb-1 pl-5.5"
      aria-labelledby={id}
      onSubmit={(event) => {
        event.preventDefault()
        if (next && !saving) void save(next)
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation()
          onDone(false)
        }
      }}
      data-usage-price-editor
    >
      <span id={id} className="sr-only">
        Price of {model}
      </span>
      <Segmented label="How it's priced" value={draft.kind} options={KINDS} onChange={(kind) => setDraft({ ...draft, kind })} />
      {draft.kind === "rates" ? (
        <div className="grid grid-cols-3 gap-2" data-usage-price-rates>
          {field("input", "Input, $ per 1M", "3.00", true)}
          {field("output", "Output, $ per 1M", "15.00")}
          {field("cacheRead", "Cache read, $ per 1M", "As input")}
        </div>
      ) : (
        <label className="flex min-w-0 flex-col gap-1 text-label text-faint">
          Priced as
          <Select className="w-full" value={draft.as} onChange={(event) => setDraft({ ...draft, as: event.target.value })} data-usage-price-as>
            {LISTED_MODELS.map((listed) => (
              <option key={listed} value={listed}>
                {listed}
              </option>
            ))}
          </Select>
        </label>
      )}
      {error ? <p className="text-label text-negative">{error}</p> : null}
      <div className="flex items-center gap-1.5">
        <Action type="submit" size="xs" tone="solid" disabled={!next || saving} data-usage-price-save>
          Save
        </Action>
        <Action size="xs" tone="ghost" onClick={() => onDone(false)}>
          Cancel
        </Action>
        <span className="flex-1" />
        {price ? (
          <Action size="xs" tone="danger" disabled={saving} onClick={() => void save(null)} data-usage-price-clear>
            Remove price
          </Action>
        ) : null}
      </div>
    </form>
  )
}

/** A price in a few words: "$3.00 in, $15.00 out per 1M" or "priced as claude-sonnet-5". */
function priceWords(price: OwnPrice): string {
  if ("as" in price) return `priced as ${price.as}`
  return `${formatUsdRate(price.input)} in, ${formatUsdRate(price.output)} out per 1M`
}

/** The window's models with no list price, by tokens, and the ones the person priced that it doesn't hold. */
function priceable(window: UsageWindow, priced: readonly string[]): Priceable[] {
  const rows = new Map<string, Priceable>()
  const harnessOf = new Map(window.sources.map((source) => [source.source, source.harness]))
  for (const model of window.models) {
    const unpriced = model.unpricedTokens ?? 0
    const own = model.ownCost ?? 0
    if (!(unpriced > 0) && !(own > 0) && !priced.includes(model.model)) continue
    const row = rows.get(model.model)
    if (row) {
      row.unpriced += unpriced
      row.own += own
    } else rows.set(model.model, { model: model.model, source: model.source, harness: harnessOf.get(model.source), unpriced, own })
  }
  for (const model of priced) if (!rows.has(model)) rows.set(model, { model, source: "Not used in this window", harness: undefined, unpriced: 0, own: 0 })
  return [...rows.values()].sort((a, b) => b.unpriced - a.unpriced || b.own - a.own || a.model.localeCompare(b.model))
}
