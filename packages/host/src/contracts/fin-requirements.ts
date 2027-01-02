import { z } from "zod"

const fin = z.string().min(1).max(200)
const revision = z.string().regex(/^[\da-f]{40}$/)
const url = z.string().max(300).regex(/^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/pull\/[1-9]\d{0,14}$/)

/** Each condition except a named test run also waits for the named Fin to finish successfully. */
export const FinRequirementSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("test-run"), fin, clientKey: z.string().min(1).max(200), ref: z.string().min(1).max(512) }),
  z.strictObject({ kind: z.literal("decision"), fin, report: z.string().min(1).max(600), option: z.string().min(1).max(200), by: z.enum(["person", "apex"]) }),
  z.strictObject({ kind: z.literal("file"), fin, ref: z.string().min(1).max(4096), sha256: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ kind: z.literal("commit"), fin, revision }),
  z.strictObject({ kind: z.literal("merge"), fin, url, head: revision }),
]))
export const FinRequirementsSchema = z.lazy(() => z.array(FinRequirementSchema).min(1).max(8))
export type FinRequirement = z.infer<typeof FinRequirementSchema>
