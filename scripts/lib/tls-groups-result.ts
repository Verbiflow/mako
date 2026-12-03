// What `tls-groups-probe.ts` prints and `test-tls-groups.ts` reads: one line of JSON per runtime.
import { z } from "zod"

const Outcome = z.enum(["set", "kept", "unsupported"])
export const ProbeResultSchema = z.object({
  version: z.string(),
  /** What the runtime negotiated on its own, with a server offering ML-KEM. */
  before: z.string(),
  outcome: Outcome,
  againOutcome: Outcome,
  defaultAfter: z.string(),
  hybrid: z.string(),
  classicalOnly: z.string(),
  chosenElsewhere: Outcome,
})
export type ProbeResult = z.infer<typeof ProbeResultSchema>
