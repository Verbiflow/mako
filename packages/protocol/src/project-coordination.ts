import { z } from "zod"

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const version = z.number().int().nonnegative()
const path = z.string().max(1024).refine(value =>
  !/[\\:\p{Cc}]/u.test(value) && value.split("/").every(part => part && part !== "." && part !== ".."))
const summary = z.string().trim().min(1).max(1024)
const stamp = { id, ownerThreadId: z.uuid(), updatedAt: version }
const evidence = { summary, source: z.string().trim().min(1).max(512), revision: z.string().trim().min(1).max(128), path: path.optional() }
const decision = { summary, evidenceIds: z.array(id).max(32) }
const change = { id, expectedVersion: version }

export const ProjectChangeSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.strictObject({ ...change, kind: z.literal("claim"), path }),
  z.strictObject({ ...change, kind: z.literal("release") }),
  z.strictObject({ ...change, kind: z.literal("evidence"), ...evidence }),
  z.strictObject({ ...change, kind: z.literal("decide"), ...decision }),
]))
export type ProjectChange = z.infer<typeof ProjectChangeSchema>

const member = z.lazy(() => z.strictObject({ threadId: z.uuid(), parentThreadId: z.uuid().optional(), title: z.string() }))
export const ProjectStateSchema = z.strictObject({
  version,
  claims: z.array(z.strictObject({ ...stamp, path })).max(1024),
  evidence: z.array(z.strictObject({ ...stamp, ...evidence })).max(1024),
  decisions: z.array(z.strictObject({ ...stamp, ...decision, version })).max(512),
})
// Project the authority's public result only. Its policy and dispatch ownership stay there.
export const IntegrationCommitSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
export const IntegrationKeySchema = z.string().min(1).max(200)
export const IntegrationChangeSchema = z.object({
  id: IntegrationKeySchema,
  head: IntegrationCommitSchema,
  dependencies: z.array(IntegrationKeySchema),
  core: z.boolean(),
  pull: z.number().int().positive().optional(),
})

const IntegrationRowSchema = IntegrationChangeSchema.extend({
  status: z.enum(["queued", "landed", "failed", "interaction", "blocked"]),
  commit: IntegrationCommitSchema.optional(),
})

export const IntegrationHistorySchema = z.object({
  attempts: z.array(z.object({
    batch: z.uuid(), base: IntegrationCommitSchema, ids: z.array(IntegrationKeySchema),
    candidate: IntegrationCommitSchema.optional(), result: z.enum(["pass", "fail", "conflict"]),
  })).default([]),
  changes: z.array(IntegrationRowSchema),
})

export const IntegrationActivitySchema = z.object({
  batch: z.uuid(), base: IntegrationCommitSchema, ids: z.array(IntegrationKeySchema),
  phase: z.enum(["testing", "dispatch", "platform"]), candidate: IntegrationCommitSchema.optional(),
})

export const ProjectQueueSchema = IntegrationHistorySchema.extend({
  changes: z.array(IntegrationRowSchema.omit({ dependencies: true, core: true })),
  destination: IntegrationKeySchema,
  revision: IntegrationCommitSchema,
  active: IntegrationActivitySchema.omit({ batch: true }).optional(),
})
export type ProjectQueue = z.infer<typeof ProjectQueueSchema>

export const ProjectCoordinationSchema = ProjectStateSchema.extend({
  projectId: z.string().min(1),
  threads: z.array(member),
  queue: ProjectQueueSchema.optional(),
})
export type ProjectState = z.infer<typeof ProjectStateSchema>
export type ProjectCoordination = z.infer<typeof ProjectCoordinationSchema>
export type ProjectMember = z.infer<typeof member>
export type ProjectClaim = ProjectState["claims"][number]
export type ProjectEvidence = ProjectState["evidence"][number]
export type ProjectDecision = ProjectState["decisions"][number]

/** One advisory claim must protect a checkout on a case-insensitive device too. */
function claimPrefix(path: string) {
  return path.toUpperCase().normalize("NFC") + "/"
}

/** The host supplies the acting Thread. A decision can cite only immutable evidence in this project. */
export function applyProjectChange(state: ProjectState, threadId: string, change: ProjectChange, now: number): ProjectState {
  const input = ProjectChangeSchema.parse(change)
  if (input.expectedVersion !== state.version) throw new Error("The project changed. Read it again before editing.")
  const row = { id: input.id, ownerThreadId: threadId, updatedAt: now }
  const next = { ...state, version: state.version + 1 }
  switch (input.kind) {
    case "claim": {
      const requested = claimPrefix(input.path)
      for (const item of state.claims) {
        const held = claimPrefix(item.path)
        if (item.id === input.id || held.startsWith(requested) || requested.startsWith(held))
          throw new Error("Already claimed. Check the owner before editing.")
      }
      next.claims = [...state.claims, { ...row, path: input.path }]
      break
    }
    case "release":
      if (!state.claims.some(item => item.id === input.id && item.ownerThreadId === threadId))
        throw new Error("Only the owner can release this claim.")
      next.claims = state.claims.filter(item => item.id !== input.id)
      break
    case "evidence":
      if (state.evidence.some(item => item.id === input.id)) throw new Error("Choose a new evidence ID.")
      next.evidence = [...state.evidence, { ...row, summary: input.summary, source: input.source, revision: input.revision, path: input.path }]
      break
    case "decide": {
      const previous = state.decisions.find(item => item.id === input.id)
      if (previous && previous.ownerThreadId !== threadId) throw new Error("Only the owner can revise this decision.")
      if (input.evidenceIds.some(key => !state.evidence.some(item => item.id === key)))
        throw new Error("Choose evidence from this project.")
      next.decisions = [...state.decisions.filter(item => item !== previous),
        { ...row, summary: input.summary, evidenceIds: input.evidenceIds, version: (previous?.version ?? 0) + 1 }]
      break
    }
  }
  return ProjectStateSchema.parse(next)
}
