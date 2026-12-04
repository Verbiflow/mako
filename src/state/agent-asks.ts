import { agentAskLine, type AgentAsk, type AgentAskWant } from "@mako/host/contracts/agent-asks"
import type { LiveAcpConversation } from "@/state/acp-state"

/** A proposal's ask: what its card's Review leads to. */
export type ProposalWant = Extract<AgentAskWant, { kind: "proposal" }>

/** What the agent of a conversation asks the person through Mako's tools, first asked first. */
export function agentAskOf(conversation: Pick<LiveAcpConversation, "control"> | undefined): AgentAsk | undefined {
  return conversation?.control?.asks?.[0]
}

/** That ask in a line, for a row. */
export function agentAskDetail(conversation: Pick<LiveAcpConversation, "control">): string | undefined {
  const ask = agentAskOf(conversation)
  return ask && agentAskLine(ask.want)
}
