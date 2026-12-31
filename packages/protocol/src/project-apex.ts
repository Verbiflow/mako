import { z } from "zod"
import { ProjectKeySchema } from "./account-rules.js"

const generation = z.int().nonnegative()
const project = ProjectKeySchema.refine(key => {
  const parts = key.split("/")
  return parts.every((part, i) => part && part !== "." && (part !== ".." || i === 3 && parts.length === 4) && !/[\\\p{Cc}]/u.test(part))
})
const placement = { threadId: z.uuid(), session: z.uuid(), placement: generation }
const edit = { project, generation, op: z.uuid(), conversationId: z.uuid() }

/** Reserve before starting the first conversation. Confirm only after its Session is listed.
 * Adopt an existing local Apex only at generation zero. Transfer follows a Thread move. */
export const ProjectApexRequestSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.strictObject({ project, kind: z.literal("read") }),
  z.strictObject({ ...edit, kind: z.enum(["reserve", "release"]) }),
  z.strictObject({ ...edit, kind: z.enum(["confirm", "adopt", "transfer"]), ...placement }),
]))
export type ProjectApexRequest = z.infer<typeof ProjectApexRequestSchema>

const reservation = { generation, deviceId: z.uuid(), conversationId: z.uuid() }
export const ProjectApexStateSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.strictObject({ generation: z.literal(0), kind: z.literal("empty") }),
  z.strictObject({ generation: generation.positive(), kind: z.literal("released") }),
  z.strictObject({ ...reservation, kind: z.literal("reserved") }),
  z.strictObject({
    ...reservation, kind: z.literal("confirmed"), ...placement,
    // A lost confirmation can be recovered after a move by matching the original device and release.
    replacement: z.strictObject({ deviceId: z.uuid(), generation: generation.positive() }).optional(),
  }),
]))
export type ProjectApexState = z.infer<typeof ProjectApexStateSchema>

/** The receipt identifies one device's operation at one project generation. State is always
 * current. An absent receipt on a write means unknown, never permission to launch again. */
export const ProjectApexReplySchema = z.lazy(() => z.strictObject({
  state: ProjectApexStateSchema, applied: z.boolean().optional(),
}))
export type ProjectApexReply = z.infer<typeof ProjectApexReplySchema>
export const projectApexPath = (account: string) => `/v1/accounts/${encodeURIComponent(account)}/project-apex`
