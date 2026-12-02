import { bindingWindow, windowsAt } from "@mako/host/contracts/account-usage"
import { LIST_PRICE_TABLE, listPrice, priceTier, type PriceTier } from "@mako/host/contracts/model-prices"
import { formatUsd } from "@mako/sessions/amounts"
import type { AccountUsage, UsageWindow } from "@/lib/types"
import { usageWindowName } from "@/lib/usage-window"

/*
 * What a row of the model picker says beside a model's name: how much of its plan's limit is left for it, and how dear
 * it is. Both are readings Mako already has (the account's usage windows, the price table), never asked for here.
 */

/** How much room a model has on its harness's account in use: what's left of the window that stops it first. */
export type ModelQuota =
  | { kind: "left"; percent: number; window: UsageWindow }
  | { kind: "out"; until: number | null; window: UsageWindow }

/** Whether a window that covers one family of models ("Opus", "Auto") covers this one, by its name or its id. */
function covers(scope: string, model: { id: string; label: string }): boolean {
  const word = scope.toLowerCase()
  return model.label.toLowerCase().includes(word) || model.id.toLowerCase().includes(word)
}

/**
 * The room `model` has on an account's reading at `now`: every window that applies to it (the account's own, and a
 * scoped one that names it), the fullest of them binding. A scoped window for other models leaves it alone. Nothing
 * when the reading isn't one, or it reports no limits.
 */
export function modelQuota(usage: AccountUsage | undefined, model: { id: string; label: string }, now: number): ModelQuota | undefined {
  if (usage?.status !== "ok") return undefined
  const applies = windowsAt(usage.windows, now).filter((window) => window.scope === undefined || covers(window.scope, model))
  const window = bindingWindow(applies)
  if (!window) return undefined
  if (window.usedPercent >= 100) return { kind: "out", until: window.resetsAt, window }
  return { kind: "left", percent: Math.max(0, Math.round(100 - window.usedPercent)), window }
}

/** The room the account has for any of its models: what's left of its fullest window that covers them all. */
export function accountQuota(usage: AccountUsage | undefined, now: number): ModelQuota | undefined {
  if (usage?.status !== "ok") return undefined
  const window = bindingWindow(windowsAt(usage.windows, now).filter((each) => each.scope === undefined))
  if (!window) return undefined
  if (window.usedPercent >= 100) return { kind: "out", until: window.resetsAt, window }
  return { kind: "left", percent: Math.max(0, Math.round(100 - window.usedPercent)), window }
}

/** "3:10 PM", or "Wed 3:10 PM" past today: when a spent window gives its room back, short enough for a row. */
function untilWords(until: number, now: number): string {
  const time = new Date(until).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
  if (new Date(until).toDateString() === new Date(now).toDateString()) return time
  return `${new Date(until).toLocaleDateString(undefined, { weekday: "short" })} ${time}`
}

/** A quota as a row says it, and its tip. */
export interface QuotaWords {
  /** "62% left", "out until 3:10 PM". */
  text: string
  /** Which limit it is: "62% of the 5-hour limit left". */
  title: string
}

/** The quota as a row says it, and which limit it is. */
export function quotaWords(quota: ModelQuota, now: number): QuotaWords {
  const name = usageWindowName(quota.window)
  if (quota.kind === "out") {
    const until = quota.until !== null && quota.until > now ? untilWords(quota.until, now) : undefined
    return { text: until ? `out until ${until}` : "out", title: `${name} reached${until ? `, resets ${until}` : ""}` }
  }
  return { text: `${quota.percent}% left`, title: `${quota.percent}% of the ${name.toLowerCase()} left` }
}

/** Whether a quota is low enough to say so in the warning hue: spent, or a tenth or less left. */
export function quotaLow(quota: ModelQuota): boolean {
  return quota.kind === "out" || quota.percent <= 10
}

/** A model's list price as the picker draws it: its tier of four, and the rates it comes from, with their table. */
export interface ModelPriceReading {
  tier: PriceTier
  title: string
}

/** The list price of `model` on the tier scale, or nothing for a model the price table doesn't know. */
export function modelPrice(model: string): ModelPriceReading | undefined {
  const price = listPrice(model)
  if (!price) return undefined
  return {
    tier: priceTier(price),
    title: `At API prices: ${formatUsd(price.input)} input, ${formatUsd(price.output)} output per million tokens (prices of ${LIST_PRICE_TABLE})`,
  }
}
