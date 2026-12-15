import { z } from "zod"
import { SessionIdSchema } from "./thread-identity.js"

/** Where this attempt passed the host's send gate. No authority over the device or any file. */
export const DispatchOriginSchema = z.lazy(() => z.object({
  session: SessionIdSchema,
  kind: z.enum(["device", "cloud", "slot"]),
  system: z.enum(["macOS", "Windows", "Linux", "other"]),
  deviceRef: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}))
export type DispatchOrigin = z.infer<typeof DispatchOriginSchema>

/** Delivery evidence is independent of whether the native execution succeeded. */
export const PromptDeliveryEvidenceSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("prepared") }),
  z.object({
    kind: z.literal("submitted"),
    source: z.enum(["sdk-input", "transport-call"]),
    correlationId: z.string().optional(),
  }),
  z.object({
    kind: z.literal("accepted"),
    source: z.enum(["native-response", "native-echo"]),
    referenceId: z.string().optional(),
  }),
  z.object({
    kind: z.literal("not-accepted"),
    source: z.literal("preflight"),
    reason: z.string(),
  }),
  z.object({ kind: z.literal("uncertain"), reason: z.string() }),
]))
export type PromptDeliveryEvidence = z.infer<
  typeof PromptDeliveryEvidenceSchema
>
export const PromptDeliverySchema = z.lazy(() => z.object({
  attemptId: z.string().uuid(),
  bindingId: z.string(),
  ownerEpoch: z.string(),
  /**
   * The Session's execution generation when this attempt was dispatched
   * (track A2). Absent before the Thread store tracked ownership, or when a
   * host runs without it.
   */
  ownerGeneration: z.number().int().positive().optional(),
  /**
   * Sent by a build whose drivers hand a prompt over only once `submitted` is written (`handOff`): left `prepared`,
   * it never reached the harness. Absent in older journals, where `prepared` proves nothing.
   */
  gated: z.literal(true).optional(),
  origin: DispatchOriginSchema.optional().catch(undefined),
  evidence: PromptDeliveryEvidenceSchema,
}))
export type PromptDelivery = z.infer<typeof PromptDeliverySchema>

/** No persisted field means legacy/unknown, never implied native acceptance. */
export function advancePromptDelivery(
  previous: PromptDeliveryEvidence,
  next: PromptDeliveryEvidence
): PromptDeliveryEvidence {
  // A late transport failure cannot undo an authoritative receipt. Likewise,
  // a preflight refusal cannot later become a send within the same attempt.
  if (previous.kind === "accepted" || previous.kind === "not-accepted")
    return previous
  if (next.kind === "prepared") return previous
  if (previous.kind === "uncertain" && next.kind === "submitted")
    return previous
  if (previous.kind !== "prepared" && next.kind === "not-accepted")
    return previous
  return next
}
