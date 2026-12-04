import type { ConfigProposalView, ProposalKind } from "@mako/host/contracts/config-proposals"
import { getMako, hasBridge } from "@/lib/bridge"

type CardKind = Exclude<ProposalKind, "automation">

/** An agent's proposal as its Inbox card shows it; null where there's no host, or it keeps no such proposal. */
export async function readConfigProposal(of: CardKind, id: string): Promise<ConfigProposalView | null> {
  return hasBridge() ? getMako().configProposal(of, id) : null
}

/** The person's decision on it, where its change is shown; null when it didn't land. */
export async function decideConfigProposal(of: CardKind, id: string, approve: boolean): Promise<ConfigProposalView | null> {
  return getMako().decideConfigProposal(of, id, approve).catch(() => null)
}
