import type { RequestPermissionRequest } from "@agentclientprotocol/sdk"
import { DEVIN_PLAN_APPROVE, DevinExitPlanMetaSchema, DevinPlanUpdates } from "@mako/sessions"
import type { AcpPlanApproval, AcpPlanDecoder } from "../acp-source.js"
import type { AccessTier } from "../../contracts/access.js"

/** Devin's build options that go on at a tier of Mako's ladder: what it calls bypass and accept-edits. */
function buildAt(tier: AccessTier | undefined): string | undefined {
  return tier === "full" ? "plan_bypass" : tier === "edits" ? "plan_accept_edits" : undefined
}

/**
 * Devin's plan handover over ACP: the proposed plans its saved history reads
 * too (`DevinPlanUpdates`), and the `exit_plan_mode` permission request whose
 * approval builds one. Mako's Build keeps the level Plan replaced where Devin
 * has a build option for it (Full access goes on at `plan_bypass`, Edits at
 * `plan_accept_edits`); from any other level, or with none known, it takes
 * accept-edits, the level a Devin session runs at by default, since building
 * needs edits and Devin offers no build that goes on at Smart or Ask.
 */
export class DevinPlans extends DevinPlanUpdates implements AcpPlanDecoder {
  approval(request: RequestPermissionRequest, planReturn?: AccessTier): AcpPlanApproval | undefined {
    const meta = DevinExitPlanMetaSchema.safeParse(request.toolCall._meta).data
    const plan = this.tracker.building(request.toolCall.toolCallId, meta?.["cognition.ai/planFilePath"])
    const offered = (id: string | undefined) => id !== undefined && request.options.some((option) => option.optionId === id)
    const kept = buildAt(planReturn)
    const approve = offered(kept) ? kept : DEVIN_PLAN_APPROVE.find(offered)
    return plan && approve ? { plan, approve } : undefined
  }
}
