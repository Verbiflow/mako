import { z } from "zod"

export const QueuedPromptEditSchema = z.lazy(() => z.object({
  requestId: z.string().uuid(),
  expectedText: z.string().max(1_000_000),
  change: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("edit"), text: z.string().max(1_000_000) }),
    z.object({ kind: z.literal("remove") }),
    z.object({ kind: z.literal("pause") }),
    z.object({ kind: z.literal("resume") }),
    /** A message waiting on a limit goes at `at` instead: the person's "Wait" choice. Never before a reset it waits for. */
    z.object({ kind: z.literal("at"), at: z.number().int().nonnegative() }),
  ]),
}))
export type QueuedPromptEdit = z.infer<typeof QueuedPromptEditSchema>
