import type { AgentAsk } from "@mako/host/contracts/agent-asks"
import type { AskReview } from "@mako/host/contracts/config-proposals"
import { openInbox } from "@/components/inbox/open-inbox"
import type { ProposalWant } from "@/state/agent-asks"
import { automationView, automationsStore } from "@/state/automations"
import { openAutomations, showAutomation } from "@/state/automations-view"
import { agentAskInboxKey } from "@/state/inbox"
import { personNow } from "@/state/screen-origin"

/**
 * Where a Fin's proposal is reviewed, since its ask never approves it: an automation's page (or the list, for one not
 * yet in the file), and any other kind's card in the Inbox, which shows its change.
 */
export function reviewProposal({ of, project, target }: AskReview): void {
  if (of !== "automation") return openInbox()
  if (project && automationView(automationsStore.get(), project, target)) showAutomation(personNow(), project, target)
  else openAutomations(personNow(), { kind: "list" })
}

/**
 * Where an agent's own proposal is reviewed, from its card over the composer: an automation's page (or the list, for a
 * new one), and any other kind's row in the Inbox, selected so its change and Approve are open under it.
 */
export function reviewAgentProposal(conversation: string, ask: AgentAsk, { of, cwd, target, change }: ProposalWant): void {
  if (of !== "automation") openInbox(agentAskInboxKey(conversation, ask.id))
  else if (change === "create" || !cwd) openAutomations(personNow(), { kind: "list" })
  else showAutomation(personNow(), cwd, target)
}
