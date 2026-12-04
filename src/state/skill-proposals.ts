import type { SkillProposal, SkillProposalReading } from "@mako/host/contracts/skill-tool"
import { getMako, hasBridge } from "@/lib/bridge"

/** An agent's skill proposal as its card shows it; null where there's no host, or it keeps no such proposal. */
export async function readSkillProposal(id: string): Promise<SkillProposalReading | null> {
  return hasBridge() ? getMako().skillProposal(id) : null
}

/** The person's decision on it, where its change is shown; null when it didn't land. */
export async function decideSkillProposal(id: string, approve: boolean): Promise<SkillProposal | null> {
  return getMako().decideSkillProposal(id, approve).catch(() => null)
}
