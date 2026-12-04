import { toast } from "sonner"
import { AgentAskAnswerSchema, AgentAskWantSchema, agentAskLine, agentAskWords, type AgentAsk, type AgentAskWant } from "@mako/host/contracts/agent-asks"
import type { AskCard } from "@/lib/ask-card"
import { getMako, hasBridge } from "@/lib/bridge"
import type { LiveAcpConversation } from "@/state/acp-state"
import { localWords } from "@mako/protocol/computer-words"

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

/** Where values an agent asked for are typed, said by a surface that can't take them. */
export const VARIABLES_ON_MAC = localWords("Type the values on your Mac: its Inbox or this Thread")

/**
 * What its agent asked, as every surface draws an ask (`AskCard`, shared with Setup's): who asked, what it wants, why,
 * and its two answers, which say whether they landed so a card can be answered again when one didn't.
 *
 * `pressBack`: how this surface brings a Thread back once the person allows its agent's ask to come back. A surface
 * without one (the Inbox) can't answer that ask, so its card says where to.
 */
export function agentAskCard(conversationId: string, ask: AgentAsk, harness: string, pressBack?: (conversationId: string) => void, review?: (want: ProposalWant) => void): AskCard {
  const words = agentAskWords(ask.want, harness)
  const line = agentAskLine(ask.want)
  const said = { who: harness, want: line.charAt(0).toLowerCase() + line.slice(1), description: words.description, detail: words.detail }
  if (ask.want.kind === "back" && !pressBack) return { ...said, note: "Bring it back from its Thread", choices: [] }
  // Values are typed where they're written: a surface with its fields draws them (`VariablesAsk`); here, Not now.
  if (ask.want.kind === "variables")
    return { ...said, note: VARIABLES_ON_MAC, choices: [{ answer: "keep", label: words.keep, choose: () => answerAgentAsk(conversationId, ask, false) }] }
  // A proposal is approved only where what it changes is shown (its card in the Inbox or Automations): this card leads
  // there, and declines from here, but never approves unseen.
  if (ask.want.kind === "proposal") {
    const want = ask.want
    const decline = { answer: "keep" as const, label: words.keep, choose: () => answerAgentAsk(conversationId, ask, false) }
    if (want.of !== "automation") return { ...said, note: "Approve it in the Inbox, where its change is shown", choices: [decline] }
    if (!review) return { ...said, note: localWords("Approve it where its change is shown: the Inbox or Automations on the Mac"), choices: [decline] }
    return {
      ...said,
      choices: [
        { answer: "allow", label: "Review the change", primary: true, choose: async () => (review(want), false) },
        decline,
      ],
    }
  }
  const allow = async () => {
    const answered = await answerAgentAsk(conversationId, ask, true)
    if (answered && ask.want.kind === "back") pressBack?.(conversationId)
    return answered
  }
  return {
    ...said,
    choices: [
      { answer: "allow", label: words.allow, primary: true, choose: allow },
      { answer: "keep", label: words.keep, choose: () => answerAgentAsk(conversationId, ask, false) },
    ],
  }
}

export async function answerAgentAsk(conversationId: string, ask: AgentAsk, allow: boolean): Promise<boolean> {
  if (!hasBridge()) return false
  // Ask selectors also load while threads initialize; recovery is an action dependency, loaded before the RPC.
  const { readBackLive } = await import("@/state/live-recovery")
  let failure: unknown
  let result: unknown
  try { result = await getMako().answerAgentAsk(conversationId, ask.id, allow) } catch (error) { failure = error }
  // The accepted answer may arrive without its event. Read it through the same lifecycle as an approval's receipt;
  // never replay an answer whose outcome is unknown.
  await readBackLive(conversationId)
  if (!failure) {
    const answer = AgentAskAnswerSchema.safeParse(result).data
    const want = AgentAskWantSchema.safeParse(ask.want).data
    if (answer?.outcome === "answered" && answer.ask === ask.id && answer.allow === allow && want && JSON.stringify(answer.want) === JSON.stringify(want)) return true
    if (allow && ask.want.kind === "back" && answer?.outcome !== "joined") toast.error("Mako couldn't confirm that return request", { description: answer?.outcome === "missing" ? "The ask is no longer waiting. Open the Thread's menu to bring it back." : "The host didn't confirm that choice. Open the Thread's menu to bring it back." })
    return false
  }
  toast.error("Mako couldn't record that answer", { description: failure instanceof Error ? failure.message : String(failure) })
  return false
}
