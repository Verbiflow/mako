import { z } from "zod"
import { UsageSummarySchema } from "../contracts/automations-usage-updates.js"
import { OwnPricesSchema } from "../contracts/own-prices.js"

/**
 * A summary as the worker answers it, with the longest window by the hour and source (by the day past
 * `USAGE_DIGEST_HOURS`), as this place's digest to the account says it (`@mako/protocol/account-usage`):
 * `[hour, index in hourSources, tokens, cost, estimated part, calls]`. The host's own; a window reads the summary
 * without them.
 */
export const HostUsageSummarySchema = z.lazy(() => UsageSummarySchema.and(z.object({
  hours: z.array(z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()])).optional(),
  hourSources: z.array(z.string()).optional(),
})))
export type HostUsageSummary = z.infer<typeof HostUsageSummarySchema>

export const UsageWorkerDataSchema = z.lazy(() => z.object({
  ledgerPath: z.string().min(1),
  /** The host's `NativeStores` mode: the fixture desk's worker opens every store strictly too. */
  strictStores: z.boolean(),
  /** `HostEnvironment.userRoot` (`usageSummary`). */
  userRoot: z.string().min(1),
  homeRoot: z.string().min(1),
  conversationsRoot: z.string().optional(),
  /** `helperRunsRoot(dataRoot)`: the model calls Mako made on its own behalf. */
  helperRuns: z.string().optional(),
  env: z.record(z.string(), z.string().optional()).optional(),
  now: z.number().optional(),
}))
export type UsageWorkerData = z.infer<typeof UsageWorkerDataSchema>

export const UsageWorkerReplySchema = z.lazy(() => z.discriminatedUnion("type", [
  z.object({ type: z.literal("summary"), summary: HostUsageSummarySchema }),
  z.object({ type: z.literal("error"), error: z.string() }),
]))
export type UsageWorkerReply = z.infer<typeof UsageWorkerReplySchema>

/** What the host asks of the worker: a summary, at the person's own prices for models no list names. */
export const UsageReadSchema = z.lazy(() => z.object({ type: z.literal("read"), prices: OwnPricesSchema.optional(), digestSince: z.number().optional() }))
export type UsageRead = z.infer<typeof UsageReadSchema>
