import { z } from "zod"
import { ProviderFailureEvidenceSchema } from "./provider-failure-evidence.js"
import { PromptAttachmentSchema } from "./prompt-attachments.js"

export const LiveActionInputSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("steer"),
    id: z.string().uuid(),
    requestId: z.string().uuid(),
    text: z.string().min(1).max(1_000_000),
    displayText: z.string().max(1_000_000).optional(),
    attachments: z.array(PromptAttachmentSchema).max(100),
    /**
     * The person's "interrupt and send": the running turn stops and these words go as the next message, at once, rather
     * than into the turn at the agent's next step. Older hosts drop the field and steer it as any.
     */
    interrupt: z.literal(true).optional(),
  }),
  z.object({
    kind: z.literal("steer-queued"),
    id: z.string().uuid(),
    requestId: z.string().uuid(),
    queuedRequestId: z.string().uuid(),
    text: z.string().min(1).max(1_000_000),
    displayText: z.string().max(1_000_000).optional(),
    attachments: z.array(PromptAttachmentSchema).max(100),
  }),
  z.object({ kind: z.literal("compact"), id: z.string().uuid(), requestId: z.string().uuid().optional() }),
]))
export type LiveActionInput = z.infer<typeof LiveActionInputSchema>

/**
 * A steer's `requestId` for a turn its harness started by itself, which runs with no Mako message of its own: Claude
 * Code waking when a background command ends, Codex going on toward its goal. "Send now" on a queued message steers
 * into that turn as into any (`LiveActions.submit`).
 */
export const HARNESS_TURN = "00000000-0000-0000-0000-000000000000"
export const LiveActionResultSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("completed") }),
  z.object({ kind: z.literal("failed"), reason: z.string(), failureEvidence: ProviderFailureEvidenceSchema.optional(), cancelled: z.literal(true).optional() }),
  z.object({ kind: z.literal("uncertain"), reason: z.string() }),
]))
export type LiveActionResult = z.infer<typeof LiveActionResultSchema>
export const LiveActionSchema = z.lazy(() => z.object({
  input: LiveActionInputSchema,
  digest: z.string(),
  bindingId: z.string().uuid(),
  createdAt: z.number(),
  /** Who sent it, as the host knows it. Absent in receipts kept before it was. */
  sender: z.enum(["person", "native"]).optional(),
  /** A later Stop on the issuing host withdraws automated recovery, including a late result. */
  owner: z.object({ epoch: z.string(), stop: z.number().int().nonnegative() }).optional(),
  /** Host-owned queue state restored only after an authoritative refusal. */
  queueStatus: z.enum(["queued", "held"]).optional(),
  state: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("dispatching") }),
    z.object({ kind: z.literal("accepted") }),
    z.object({ kind: z.literal("completed") }),
    z.object({ kind: z.literal("failed"), reason: z.string(), failureEvidence: ProviderFailureEvidenceSchema.optional(), cancelled: z.literal(true).optional() }),
    z.object({ kind: z.literal("not-accepted"), reason: z.string() }),
    z.object({ kind: z.literal("uncertain"), reason: z.string() }),
    z.object({
      kind: z.literal("acknowledged"),
      // Older journals stored only the kind; never invent their lost outcome.
      receipt: z.object({
        at: z.number().finite(),
        outcome: z.object({ kind: z.literal("uncertain"), reason: z.string() }),
      }).optional(),
    }),
  ]),
}))
export type LiveAction = z.infer<typeof LiveActionSchema>
