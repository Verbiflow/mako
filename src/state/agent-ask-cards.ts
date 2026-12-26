import { toast } from "sonner"
import { AgentAskAnswerSchema, AgentAskWantSchema, agentAskLine, type AgentAsk } from "@mako/host/contracts/agent-asks"
import { agentAskWords } from "@mako/host/contracts/agent-ask-words"
import type { AskCard } from "@/lib/ask-card"
import type { ThreadReturnOptions } from "@mako/host/contracts/cloud-threads"
import { getMako, hasBridge } from "@/lib/bridge"
import type { ProposalWant } from "@/state/agent-asks"
import { localWords } from "@mako/protocol/computer-words"

/*
 * An agent's ask as its card draws it, and the person's answer: read with the surfaces that draw an ask's card (the
 * composer's, once a Thread has one; the Inbox; the web app's dock), never before a window's first paint. A row's line
 * is `agentAskDetail`'s.
 */

/**
 * What its agent asked, as every surface draws an ask (`AskCard`, shared with Setup's): who asked, what it wants, why,
 * and its two answers, which say whether they landed so a card can be answered again when one didn't.
 *
 * `pressBack`: how this surface brings a Thread back once the person allows its agent's ask to come back, or sends it to
 * the device the ask names (`to`). A surface without one (the Inbox) can't answer that ask, so its card says where to.
 */
export function agentAskCard(conversationId: string, ask: AgentAsk, harness: string, pressBack?: (conversationId: string, options?: ThreadReturnOptions) => void, review?: (want: ProposalWant) => void): AskCard {
  const words = agentAskWords(ask.want, harness)
  const line = agentAskLine(ask.want)
  const said = { who: harness, want: line.charAt(0).toLowerCase() + line.slice(1), description: words.description, detail: words.detail }
  if (ask.want.kind === "back" && !pressBack) return { ...said, note: "Bring it back from its Thread", choices: [] }
  // A proposal is approved only where what it changes is shown (its card in the Inbox, or an automation's in
  // Automations): this card leads there in one press, and declines from here, but never approves unseen. A surface
  // with no way there (the Inbox, which shows the change itself; the web app) says where.
  if (ask.want.kind === "proposal") {
    const want = ask.want
    const decline = { answer: "keep" as const, label: words.keep, choose: () => answerAgentAsk(conversationId, ask, false) }
    if (!review) return { ...said, note: want.of === "automation" ? localWords("Approve it where its change is shown: the Inbox or Automations on the Mac") : "Approve it in the Inbox, where its change is shown", choices: [decline] }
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
    if (answered && ask.want.kind === "back") pressBack?.(conversationId, ask.want.to && { to: ask.want.to })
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
