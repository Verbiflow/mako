import { rosterStanding } from "@/lib/agent-groups"
import { callEntryId } from "@/lib/entry-messages"
import { normalizeToolOutput, pairTools, parseToolExecutionOutput, subagentStanding } from "@/lib/tools"
import { Shimmer } from "@/components/ui/shimmer"
import type { WorkKit } from "./background-work"
import { Ending, Output, Status } from "./tool-row"

let kit: WorkKit | undefined

/**
 * What the background work code (`background-work.ts`) is handed of the transcript, so it imports none of it: the
 * rows' pieces, the roster's words and the pairing of calls. Made on first use: the rows it names import this module.
 */
export function workKit(): WorkKit {
  kit ??= { pairTools, callEntryId, rosterStanding, subagentStanding, scriptOutput: parseToolExecutionOutput, printed: normalizeToolOutput, Status, Output, Ending, Shimmer }
  return kit
}
