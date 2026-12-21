import type { Capability } from "./harness-capabilities.js"

/**
 * What a harness reports about usage, one field for each thing the window
 * shows. The composer's meter, Settings › Usage and the account rows read
 * these instead of reacting to whatever data arrives, so "Cursor doesn't
 * report how full its context is" is Cursor's declaration, not an empty
 * reading. Each is a `Capability`:
 * - `implemented`: the harness reports it; `via` names where.
 * - `default` (compaction only): the harness says nothing about what a
 *   compaction left, so the meter shows no fill, only what the context held
 *   before, until the next reply measures again (`compactedFrom`).
 * - `absent`: the harness reports none (`by: "harness"`), or reports one
 *   Mako doesn't read yet (`by: "mako"`, a gap), with the reason the window
 *   shows.
 *
 * `test-usage-declarations.ts` replays every recording through its
 * harness's decoder and fails on a reading the declaration rules out, or a
 * declared one no recording shows.
 */
export interface HarnessUsage {
  /** How full the context is: the harness's own reading, or the main agent's last call. */
  context: Capability
  /** The window the fill is measured against. */
  window: Capability
  /** Tokens the session spent, by kind. */
  tokens: Capability
  /** What the session cost, as the harness prices it: in USD, or in the unit it bills in (Devin's credits). */
  cost: Capability
  /** The harness says when a report left calls out, so its totals are a floor. */
  missedCalls: Capability
  /** What the meter reads after a compaction: what is left, or nothing until the next reply. */
  compaction: Capability
  /** An itemized account of the context; the live driver's `contextBreakdown`. */
  contextBreakdown: Capability
  /** Settings › Usage counts sessions run outside Mako, read from the harness's own store; its `usageHistory`. */
  outsideMako: Capability
  /** Early resets of the account's plan limits, spent from its row; its accounts' `useResetCredit`. */
  resetCredits: Capability
  /** Credit or money left on the account beyond its plan, on the account's row; its accounts' usage readings. */
  balance: Capability
  /**
   * Another of its accounts offered when the one in use nears its plan limit
   * or is refused on it (`AccountLimitOffer`): its accounts must be
   * selectable, each with its own limits reading.
   */
  limitSwitch: Capability
  /** Spend put down to one tool call, skill or MCP server, which no harness reports today; what they hold in the context is `contextBreakdown`. */
  toolSpend: Capability
}
export type HarnessUsageKey = keyof HarnessUsage

/** What a harness definition declares; the rest is read from the families that implement it. */
export type UsageDeclaration = Omit<HarnessUsage, "contextBreakdown" | "outsideMako">

/** The order the window, the audit and the checklist list them in. */
export const HARNESS_USAGE_KEYS: readonly HarnessUsageKey[] = [
  "context", "window", "compaction", "contextBreakdown", "tokens", "cost", "missedCalls", "toolSpend", "outsideMako", "resetCredits", "balance", "limitSwitch",
]

export const HARNESS_USAGE_LABELS = {
  context: "Context fill",
  window: "Window size",
  compaction: "After compaction",
  contextBreakdown: "Context breakdown",
  tokens: "Tokens spent",
  cost: "Cost",
  missedCalls: "Missed calls",
  outsideMako: "Spend outside Mako",
  resetCredits: "Reset credits",
  balance: "Balance",
  limitSwitch: "Switching at a limit",
  toolSpend: "Spend by tool",
} satisfies Record<HarnessUsageKey, string>
