import { AGENT_ASK_ALLOW, AGENT_ASK_KEEP, PROPOSAL_ELSEWHERE, personOnlyAsk, type AgentAsk } from "../contracts/agent-asks.js"
import { agentAskWords } from "../contracts/agent-ask-words.js"
import type { PendingAsk } from "../contracts/live-questions.js"
import type { LivePermissionResponse } from "../contracts/providers-acp.js"
import type { LiveAccess } from "./live-runtime.js"

/** An agent's asks of the person, kept in its conversation's control: saved before the agent hears `asked`, gone once answered. */
export class LiveAsks {
  private readonly host: LiveAccess
  /**
   * What answers an ask, whoever answers it: the person's card, or the Fin's path (`agents_answer`, the person from its
   * Apex's row), which reaches it through `LiveConversations.permission` as a harness's approval does. Set once the
   * host's tools exist (`AgentAskGate.answer`).
   */
  answering: ((conversationId: string, ask: string, allow: boolean) => Promise<void>) | undefined
  constructor(host: LiveAccess) { this.host = host }

  /** An answer to the ask, as an approval's choice names it: `allow` lets it go. */
  async answer(id: string, ask: string, response: LivePermissionResponse): Promise<void> {
    if (!this.answering) throw new Error("This host can't answer an agent's ask yet.")
    const allow = response.kind === "choice" && response.optionId === AGENT_ASK_ALLOW
    // A proposal is approved where its change is shown, never through its ask: an allow here applies nothing.
    if (allow && this.open(id).find((each) => each.id === ask)?.want.kind === "proposal") throw new Error(PROPOSAL_ELSEWHERE)
    await this.answering(id, ask, allow)
  }

  /** The ask as a harness's approval reads to a Fin's Apex and the person: the card's two answers. */
  pending(id: string): PendingAsk | undefined {
    const ask = this.open(id)[0]
    if (!ask) return undefined
    const words = agentAskWords(ask.want, "")
    // A proposal only declines here; it's approved where its change is shown: its Inbox card, or where its kind lives.
    if (ask.want.kind === "proposal")
      return { request: ask.id, kind: "approval", options: [{ optionId: AGENT_ASK_KEEP, name: words.keep, kind: "reject_once" }], questions: [], named: true, personOnly: true, review: { of: ask.want.of, target: ask.want.target, proposal: ask.want.proposal, ...(ask.want.cwd && { project: ask.want.cwd }) } }
    return {
      request: ask.id,
      kind: "approval",
      options: [{ optionId: AGENT_ASK_ALLOW, name: words.allow, kind: "allow_once" }, { optionId: AGENT_ASK_KEEP, name: words.keep, kind: "reject_once" }],
      questions: [],
      named: true,
      ...(personOnlyAsk(ask.want) && { personOnly: true as const }),
      ...(ask.want.kind === "variables" && { provide: { names: ask.want.names, scope: ask.want.scope, cwd: ask.want.cwd, ...(ask.want.thread && { thread: ask.want.thread }), ...(ask.want.server && { server: ask.want.server }), ...(ask.want.signIn && { signIn: true as const }), ...(ask.want.repository && { repository: ask.want.repository }), ...(ask.want.machine && { machine: true as const }) } }),
    }
  }

  open(id: string): readonly AgentAsk[] {
    const resident = this.host.load(id)
    return resident ? this.host.control(resident).asks ?? [] : []
  }

  raise(id: string, ask: AgentAsk): void {
    const resident = this.host.require(id)
    const control = this.host.control(resident)
    if (control.asks?.some((item) => item.id === ask.id)) return
    resident.snapshot = { ...resident.snapshot, control: { ...control, asks: [...(control.asks ?? []), ask] } }
    this.host.flush(resident)
  }

  /** Takes the ask out, once: a repeat of an answer finds nothing. */
  settle(id: string, ask: string): AgentAsk | undefined {
    const resident = this.host.load(id)
    if (!resident) return undefined
    const control = this.host.control(resident)
    const found = control.asks?.find((item) => item.id === ask)
    if (!found) return undefined
    const asks = control.asks?.filter((item) => item !== found)
    resident.snapshot = { ...resident.snapshot, control: { ...control, asks: asks?.length ? asks : undefined } }
    this.host.flush(resident)
    return found
  }
}
