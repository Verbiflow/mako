import { z } from "zod"
import { ProjectKeySchema } from "./account-rules.js"
import { ProjectChangeSchema, ProjectStateSchema } from "./project-coordination.js"

const scope = { project: ProjectKeySchema, session: z.uuid(), threadId: z.uuid(), generation: z.number().int().nonnegative() }

/** The account checks this placement against its listing before reading even a receipt. */
export const ProjectExchangeSchema = z.lazy(() => z.union([
  z.strictObject(scope),
  z.strictObject({ ...scope, op: z.uuid(), change: ProjectChangeSchema }),
]))
export type ProjectExchange = z.infer<typeof ProjectExchangeSchema>

/** A duplicate answers with the current state, even if the original edit has since been superseded. */
export const ProjectReplySchema = z.lazy(() => z.strictObject({ state: ProjectStateSchema, applied: z.boolean().optional() }))
export type ProjectReply = z.infer<typeof ProjectReplySchema>

export const projectAccountPath = (account: string) => `/v1/accounts/${encodeURIComponent(account)}/project-coordination`
export const projectMachinePath = (machine: string) => `/v1/machines/${encodeURIComponent(machine)}/project-coordination`
