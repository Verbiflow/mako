import { z } from "zod"

export const IntegrationCommitSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
export const IntegrationKeySchema = z.string().min(1).max(200)
export const IntegrationChangeSchema = z.object({
  id: IntegrationKeySchema,
  head: IntegrationCommitSchema,
  dependencies: z.array(IntegrationKeySchema),
  core: z.boolean(),
  pull: z.number().int().positive().optional(),
})

export const IntegrationHistorySchema = z.object({
  attempts: z.array(z.object({
    batch: z.uuid(), base: IntegrationCommitSchema, ids: z.array(IntegrationKeySchema),
    candidate: IntegrationCommitSchema.optional(), result: z.enum(["pass", "fail", "conflict"]),
  })).default([]),
  changes: z.array(IntegrationChangeSchema.extend({
    status: z.enum(["queued", "landed", "failed", "interaction", "blocked"]), commit: IntegrationCommitSchema.optional(),
  })),
})

export const IntegrationActivitySchema = z.object({
  batch: z.uuid(), base: IntegrationCommitSchema, ids: z.array(IntegrationKeySchema),
  phase: z.enum(["testing", "dispatch", "platform"]), candidate: IntegrationCommitSchema.optional(),
})

/** Only the journal revision and observations can leave the authority. */
export const IntegrationProjectionSchema = z.lazy(() => IntegrationHistorySchema.extend({
  destination: IntegrationKeySchema, revision: IntegrationCommitSchema, active: IntegrationActivitySchema.optional(),
}))
export type IntegrationProjection = z.infer<typeof IntegrationProjectionSchema>
