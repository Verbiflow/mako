import { z } from "zod"
import { PromptAttachmentSchema } from "./prompt-attachments.js"

export const QueuedPromptEditSchema = z.lazy(() => z.object({
  requestId: z.string().uuid(),
  expectedText: z.string().max(1_000_000),
  change: z.discriminatedUnion("kind", [
    /**
     * The person's new words. `attachments`, when given, are the files it carries now, as the composer it was edited
     * in sends them; without it the message keeps the files it had.
     */
    z.object({ kind: z.literal("edit"), text: z.string().max(1_000_000), attachments: z.array(PromptAttachmentSchema).max(100).optional() }),
    z.object({ kind: z.literal("remove") }),
    z.object({ kind: z.literal("pause") }),
    z.object({ kind: z.literal("resume") }),
    /** A message waiting on a limit goes at `at` instead: the person's "Wait" choice. Never before a reset it waits for. */
    z.object({ kind: z.literal("at"), at: z.number().int().nonnegative() }),
  ]),
}))
export type QueuedPromptEdit = z.infer<typeof QueuedPromptEditSchema>
