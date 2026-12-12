import { z } from "zod"
import { MERGES_MAX } from "./memory.js"
import { PROPOSAL_FIELDS } from "./config-proposals.js"

/*
 * A merge proposal of the person's lessons as its file keeps it. Apart from the other kinds' (`config-kinds.ts`)
 * because only `conversations/memory-proposals.ts` reads it, which loads at a merge's first use, not as a host starts.
 */

/** A lesson as a merge proposal keeps it: what the card shows of it, before and after. */
const ProposedLessonSchema = z.lazy(() => z.object({
  id: z.string().min(1).max(80),
  topic: z.string().max(80),
  lesson: z.string().max(600),
}))

/**
 * An agent's merge of the person's lessons (`memory_save` with `merges`): the lesson it would keep, and the lessons it
 * folds in, each kept and marked replaced by it once the person approves (`supersededBy`), never removed. `base` is
 * the fingerprint of those lessons as proposed: one edited, forgotten or replaced since makes it stale.
 */
export const MemoryProposalSchema = z.lazy(() => z.object({
  ...PROPOSAL_FIELDS,
  scope: z.enum(["project", "you"]),
  /** The lesson's own scope, as `memory_save` names it. */
  memoryScope: z.enum(["you", "you-folder", "folder"]),
  /** The folder a folder scope's lesson is kept for. */
  folder: z.string().min(1).max(4096).optional(),
  /** The Thread whose agent proposed it: the lesson's `by`. */
  thread: z.string().max(200).optional(),
  topic: z.string().min(1).max(80),
  lesson: z.string().min(1).max(600),
  kind: z.enum(["lesson", "decision"]).optional(),
  quote: z.string().max(400).optional(),
  // The named lessons plus the one already kept under the destination topic.
  merges: z.array(ProposedLessonSchema).min(1).max(MERGES_MAX + 1),
}))
export type MemoryProposal = z.infer<typeof MemoryProposalSchema>
