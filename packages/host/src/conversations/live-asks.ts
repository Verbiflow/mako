import { isDeepStrictEqual } from "node:util"
import { createHash } from "node:crypto"
import { optionAccepts, type SessionModel } from "@mako/sessions/settings"
import type { ConversationControl } from "../contracts/conversation-control.js"
import type { LiveRequest } from "../contracts/live-conversations.js"
import type { ThreadActResult } from "../contracts/thread-tools.js"
import type { AgentAskGate } from "./agent-ask-gate.js"
import { AGENT_ASK_ALLOW, AGENT_ASK_KEEP, PROPOSAL_ELSEWHERE, personOnlyAsk, type AgentAsk, type ModelProposal } from "../contracts/agent-asks.js"
import { agentAskWords } from "../contracts/agent-ask-words.js"
import type { PendingAsk } from "../contracts/live-questions.js"
import type { LivePermissionResponse } from "../contracts/providers-acp.js"
import type { LiveAccess, Resident } from "./live-runtime.js"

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

  /** Only exact, available choices on the current harness. An empty catalog grants nothing. */
  models?: (id: string, harness: string) => readonly SessionModel[]

  private choice(resident: Resident, model: string): ModelProposal | undefined {
    const { session, requests } = resident.snapshot
    const control = this.host.control(resident)
    const binding = control.bindings.find(item => item.id === control.activeBindingId)
    const source = requests.at(-1)
    if (!binding || !source || source.pause || !["dispatching", "completed"].includes(source.status)) return undefined
    if (requests.some(item => item.status === "held" || item.status === "queued" || item.status === "uncertain")) return undefined
    const current = session.settings ?? binding.tuning
    if (current?.model === model || !model || model.length > 300) return undefined
    const target = this.models?.(session.id, session.harness).find(item => item.id === model)
    if (!target || target.unavailable || target.variants?.length || (target.launchId && target.launchId !== model)) return undefined
    for (const [id, value] of Object.entries(current?.options ?? {})) {
      const option = target.options.find(item => item.id === id)
      if (!option || option.disabledReason || option.change === "launch" || !optionAccepts(option, value)) return undefined
    }
    const scope = createHash("sha256").update(JSON.stringify([session.id, session.harness, binding.account, binding.approvedLogin, session.executionContext?.account, session.currentMode, current, binding.tuning])).digest("hex")
    return { kind: "model", request: source.id, binding: binding.id, model, scope }
  }

  proposeModel(id: string, model: string, gate: AgentAskGate): ThreadActResult {
    const resident = this.host.require(id)
    const want = this.choice(resident, model)
    if (!want || resident.snapshot.requests.at(-1)?.status !== "dispatching" || resident.stopping)
      return { refused: "unavailable", why: "Propose an available model on this harness during a running turn with no waiting messages." }
    const control = this.host.control(resident)
    const open = control.asks?.find(item => item.want.kind === "model")
    if (control.modelDecision || (open && !isDeepStrictEqual(open.want, want)))
      return { refused: "failed", why: "This turn already proposed a model. Leave the choice to the person." }
    const ask = gate.ask(id, want)
    return { outcome: "asked", ask: ask.id, next: "Only the person can approve this. Finish your turn normally. Approval starts no work." }
  }

  /** The account, access mode and current settings must still be the ones the person saw. */
  modelSettings(id: string, proposal: ModelProposal) {
    const resident = this.host.require(id)
    if (!isDeepStrictEqual(this.choice(resident, proposal.model), proposal)) return undefined
    const binding = this.host.control(resident).bindings.find(item => item.id === proposal.binding)
    return { ...(resident.snapshot.session.settings ?? binding?.tuning), model: proposal.model }
  }

  /** Consume with admission, after fingerprinting the caller's original input so a retry still finds its receipt. */
  takeModel(resident: Resident, control: ConversationControl, request?: LiveRequest): ConversationControl {
    const decision = control.modelDecision
    if (!decision && !control.asks?.some(item => item.want.kind === "model")) return control
    const next = decision?.allow ? decision.proposal : undefined
    if (next && request?.status === "queued" && !request.tuning && !request.pause && !request.continues && !request.review && !request.wake &&
        resident.snapshot.requests.at(-1)?.status === "completed") {
      request.tuning = this.modelSettings(resident.snapshot.session.id, next)
    }
    const asks = control.asks?.filter(item => item.want.kind !== "model")
    return { ...control, modelDecision: undefined, asks: asks?.length ? asks : undefined }
  }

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
  settle(id: string, ask: string, allow = false): AgentAsk | undefined {
    const resident = this.host.load(id)
    if (!resident) return undefined
    const control = this.host.control(resident)
    const found = control.asks?.find((item) => item.id === ask)
    if (!found) return undefined
    const asks = control.asks?.filter((item) => item !== found)
    const previous = resident.snapshot
    const modelDecision = found.want.kind === "model" ? { proposal: found.want, allow } : control.modelDecision
    resident.snapshot = { ...previous, control: { ...control, modelDecision, asks: asks?.length ? asks : undefined } }
    try {
      this.host.flush(resident)
    } catch (error) {
      resident.snapshot = previous
      throw error
    }
    return found
  }
}
