import { z } from "zod"

export const DeliveryRepositorySchema = z.string().max(256).regex(/^[\w-][\w.-]*\/[\w-][\w.-]*$/)

/** Only structured stages and scoped pull identifiers cross into the roster. */
export const DeliveryPullSchema = z.object({
  repository: DeliveryRepositorySchema,
  number: z.number().int().positive(),
  at: z.number().min(0).max(8.64e15).optional(),
  stage: z.enum(["draft", "open", "checks", "failed", "review", "changes", "queued", "requested", "waiting", "returned", "changed", "unknown", "closed", "merged"]),
})
export type DeliveryPull = z.infer<typeof DeliveryPullSchema>

export const PullObservationSchema = z.lazy(() => DeliveryPullSchema.extend({
  head: z.string().min(1).max(128),
  at: z.number().min(0).max(8.64e15),
  queueKnown: z.boolean().optional(),
  own: z.boolean(),
}))
export type PullObservation = z.infer<typeof PullObservationSchema>

export const FinDeliverySchema = z.lazy(() => z.object({
  pulls: z.array(DeliveryPullSchema),
  actions: z.number().int().nonnegative(),
  discussion: z.object({ action: z.string().max(400), owner: z.string() }).optional(),
  /** Only the outstanding state crosses into the card. Delivery details stay in the action. */
  handoff: z.enum(["sending", "uncertain", "blocked", "unresolved"]).optional(),
}))
export type FinDelivery = z.infer<typeof FinDeliverySchema>
