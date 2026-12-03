import { AGY_COMPACT, AGY_STEP } from "@mako/sessions"
import { providerTextEvidence } from "../../contracts/provider-failure.js"
import type { AcpCompactionSpec } from "../acp-compaction.js"
import { agyLastStep, agyStepFailure, agyStepsAfter } from "./store-steps.js"

/**
 * agy's `/compact`, settled from its store. agy 1.5.22 sends nothing over ACP for it but the prompt's reply, and writes
 * its outcome to the conversation's store as a step after the `/compact` prompt's own (14), about 10 ms after that
 * reply (`scripts/prove-antigravity-compaction-live.ts`, against a scripted Gemini endpoint in a scratch home):
 * - a checkpoint (23): the summary call ran and the conversation goes on from it, the compaction pair's step;
 * - an error (17): the summary call failed, its message the error's;
 * - a reply (15): there was nothing to compact, so agy sent `/compact` to the model as a message and answered it.
 * Mako sends no other prompt while a compaction it asked for runs, so the first of these after the steps it saw
 * before the command is the command's.
 */
export const antigravityCompaction: AcpCompactionSpec = {
  kind: "supported",
  command: AGY_COMPACT,
  completion: {
    kind: "store",
    watch(locate) {
      const before = agyLastStep(locate())?.idx ?? -1
      return () => {
        for (const step of agyStepsAfter(locate(), before)) {
          if (step.step_type === AGY_STEP.checkpoint || step.step_type === AGY_STEP.plannerResponse) return { kind: "completed" }
          if (step.step_type !== AGY_STEP.errorMessage) continue
          const reason = agyStepFailure(step.payload)
          return { kind: "failed", reason, failureEvidence: providerTextEvidence(reason) }
        }
        return undefined
      }
    },
  },
}
