import { z } from "zod"

/** Where a project's instruction file was seen: in the model's first request, after the agent touched its folder, named for it to read, or nowhere. */
export const InstructionResult = z.enum(["start", "touched", "named", "-"])
export type InstructionResult = z.infer<typeof InstructionResult>

/**
 * What `npm run harness:instructions` recorded for one harness (`scripts/fixtures/instructions/<harness>.json`): each
 * file of each case, as the harness loads it alone (`native`) and with what Mako hands over (`mako`), and the reason
 * where one is declared absent.
 */
export const InstructionsEvidence = z.object({
  harness: z.string(),
  version: z.string(),
  /** What the harness's processes ran from, each as its path in Mako's folder of copies, as `ps` saw them. */
  ran: z.array(z.string()).optional(),
  rows: z.array(z.object({
    case: z.string(), cell: z.string(), native: InstructionResult, mako: InstructionResult,
    /** Handed over though the harness loads it itself. */
    twice: z.literal(true).optional(),
    absent: z.string().optional(),
  })),
})
export type InstructionsEvidence = z.infer<typeof InstructionsEvidence>
