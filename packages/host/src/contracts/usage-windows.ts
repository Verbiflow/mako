/**
 * The windows Settings › Usage reads, a module of their own: the desk's preferences read which one the person chose as
 * its first paint loads, and `automations-usage-updates.ts`, whose schemas only the usage views read, was 2 KB of it.
 */

/** The windows Settings › Usage reads, shortest first; the ledger keeps the longest. */
export const USAGE_WINDOWS = ["day", "week", "month", "quarter"] as const
export type UsageWindowId = (typeof USAGE_WINDOWS)[number]
