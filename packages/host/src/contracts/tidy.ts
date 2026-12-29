import type { TidyProposalSchema } from "@mako/protocol/thread-listing"
import { z } from "zod"

export { TIDY_REASONS } from "@mako/protocol/thread-listing"
export type TidyProposal = z.infer<typeof TidyProposalSchema>
export const TidyReviewSchema = z.lazy(() => z.object({
  id: z.string().uuid(),
  action: z.enum(["approve", "keep", "dismiss", "later", "undo"]),
}).strict())
export type TidyReview = z.infer<typeof TidyReviewSchema>

/** The stamp covers every Session. Only the latest conversation supplies evidence. */
export interface TidyCandidate {
  thread: string
  activity: number
  conversationId: string
  cwd: string
  stamp: string
}

export interface TidyDecisions {
  candidates(): TidyCandidate[]
  suggest(candidate: TidyCandidate, reason: string, notificationDelivery?: TidyProposal["notificationDelivery"]): TidyProposal | undefined
}
