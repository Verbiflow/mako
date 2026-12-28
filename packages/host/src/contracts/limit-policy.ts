import { z } from "zod"

const Login = z.object({
  harness: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  login: z.string().regex(/^login:[a-f0-9]{64}$/),
}).strict()

/** A pool per harness, then an independent, forward-only itinerary for unattended Fins. */
export const LimitPolicySchema = z.object({
  interchangeable: z.array(Login).max(32),
  fins: z.array(Login.extend({ model: z.string().min(1).max(200).refine(value => value.trim() === value) })).max(16),
}).strict()
export type LimitPolicy = z.infer<typeof LimitPolicySchema>
export type LimitApproval = LimitPolicy & { revision: string }
export const noFallback: LimitApproval = { interchangeable: [], fins: [], revision: "" }
