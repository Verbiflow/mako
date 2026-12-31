import { z } from "zod"

const Login = z.object({
  harness: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  login: z.string().regex(/^login:[a-f0-9]{64}$/),
}).strict()

/** A pool per harness, then an independent, forward-only itinerary for unattended Fins. */
export const LimitPolicySchema = z.object({
  accountRouting: z.boolean().optional(),
  modelRouting: z.boolean().optional(),
  interchangeable: z.array(Login).max(32),
  fins: z.array(Login.extend({ model: z.string().min(1).max(200).refine(value => value.trim() === value) })).max(16),
}).strict()
export type LimitPolicy = z.infer<typeof LimitPolicySchema>
export type LimitApproval = LimitPolicy & { revision: string }
export const noFallback: LimitApproval = { interchangeable: [], fins: [], revision: "" }

/** Older approvals had lists only. A complete itinerary already granted permission to change models. */
export function routingSettings(policy: LimitPolicy) {
  return {
    accountRouting: policy.accountRouting ?? true,
    modelRouting: policy.modelRouting ?? policy.fins.length > 1,
  }
}

/** A click belongs to one signed-out turn and the exact replacement shown beside it. */
export interface LoginRecovery {
  hold?: string
  at: number
  harness: string
  model: string
  login: string
}
