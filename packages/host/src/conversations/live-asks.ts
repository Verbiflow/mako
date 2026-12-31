import { isDeepStrictEqual } from "node:util"
import { createHash, randomUUID } from "node:crypto"
import { optionAccepts, type SessionModel, type SessionSettings } from "@mako/sessions/settings"
import { ModelGrantSchema, type ConversationControl, type ModelGrant } from "../contracts/conversation-control.js"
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

  /** The same device, owner and verified login must still be in use before every delegated send. */
  delegation?: {
    owner(): string
    login(id: string): Promise<string>
    validate(id: string, settings: SessionSettings): Promise<void>
  }

  private grantScope(resident: Resident): string {
    const { session } = resident.snapshot
    const control = this.host.control(resident)
    const binding = control.bindings.find(item => item.id === control.activeBindingId)
    return createHash("sha256").update(JSON.stringify([
      this.delegation?.owner(), session.id, session.harness, binding?.id, binding?.account, binding?.approvedLogin,
      session.executionContext?.account, session.executionContext?.identity, session.currentMode, session.launchMode, (session.settings ?? binding?.tuning)?.options,
    ])).digest("hex")
  }

  private offered(resident: Resident, model: string, current?: SessionSettings): boolean {
    const target = this.models?.(resident.snapshot.session.id, resident.snapshot.session.harness).find(item => item.id === model)
    if (!target || target.unavailable || target.variants?.length || (target.launchId && target.launchId !== model)) return false
    for (const [id, value] of Object.entries(current?.options ?? {})) {
      const option = target.options.find(item => item.id === id)
      if (!option || option.disabledReason || option.change === "launch" || !optionAccepts(option, value)) return false
    }
    return true
  }

  private write(resident: Resident, control: ConversationControl): void {
    const previous = resident.snapshot
    resident.snapshot = { ...previous, control }
    try {
      this.host.flush(resident)
    } catch (error) {
      resident.snapshot = previous
      throw error
    }
  }

  /** Stop and a manual send also cancel a picker edit still waiting for its login check. */
  private readonly edits = new WeakMap<Resident, symbol>()

  async delegate(id: string, owner: string, binding: string, previous: string | null, models: string[]): Promise<void> {
    const resident = this.host.require(id)
    const policy = this.delegation
    const session = resident.snapshot.session
    const scope = this.grantScope(resident)
    const check = () => {
      const control = this.host.control(resident)
      if (!policy || !owner || policy.owner() !== owner || control.activeBindingId !== binding ||
          (control.modelGrant?.id ?? null) !== previous || this.grantScope(resident) !== scope || this.host.require(id) !== resident)
        throw new Error("The Thread changed. Reopen its model picker.")
      return control
    }
    const before = check()
    if (!models.length) {
      this.edits.delete(resident)
      this.write(resident, { ...before, modelGrant: undefined })
      return
    }
    const current = session.settings ?? before.bindings.find(item => item.id === binding)?.tuning
    if (!policy || owner === "local" || before.modelDecision || before.asks?.some(ask => ask.want.kind === "model") ||
        !models.every(model => this.offered(resident, model, current)))
      throw new Error("Resolve pending model choices and select available models on this harness.")
    const edit = Symbol()
    this.edits.set(resident, edit)
    const login = await policy.login(id)
    if (resident.stopping || this.edits.get(resident) !== edit) throw new Error("Reopen the picker to allow model choices.")
    this.edits.delete(resident)
    const grant = ModelGrantSchema.parse({ id: randomUUID(), scope, login, models: [...new Set(models)] })
    const latest = check()
    if (latest.modelDecision || latest.asks?.some(ask => ask.want.kind === "model"))
      throw new Error("Resolve the new model request first.")
    this.write(resident, { ...latest, modelGrant: grant })
  }

  /** Checked again at the synchronous handoff before a message or its mail can be consumed. */
  authorized(resident: Resident, grant: ModelGrant): boolean {
    const current = this.host.control(resident).modelGrant
    return Boolean(this.delegation && current?.id === grant.id && current.pending?.request === grant.pending?.request &&
      current.pending?.model === grant.pending?.model && this.grantScope(resident) === grant.scope)
  }

  async preflight(resident: Resident, grant: ModelGrant): Promise<SessionSettings | undefined> {
    const id = resident.snapshot.session.id
    const control = this.host.control(resident)
    const current = resident.snapshot.session.settings ?? control.bindings.find(item => item.id === control.activeBindingId)?.tuning
    const model = grant.pending?.model
    if (!model || !grant.models.includes(model) || !this.delegation || !this.authorized(resident, grant) ||
        !this.offered(resident, model, current)) return undefined
    if (await this.delegation.login(id) !== grant.login || !this.authorized(resident, grant)) return undefined
    const settings = { ...current, model }
    await this.delegation.validate(id, settings)
    return await this.delegation.login(id) === grant.login && this.authorized(resident, grant) ? settings : undefined
  }

  private choice(resident: Resident, model: string): ModelProposal | undefined {
    const { session, requests } = resident.snapshot
    const control = this.host.control(resident)
    const binding = control.bindings.find(item => item.id === control.activeBindingId)
    const source = requests.at(-1)
    if (!binding || !source || source.pause || !["dispatching", "completed"].includes(source.status)) return undefined
    if (requests.some(item => item.status === "held" || item.status === "queued" || item.status === "uncertain")) return undefined
    const current = session.settings ?? binding.tuning
    if (current?.model === model || !model || model.length > 300) return undefined
    if (!this.offered(resident, model, current)) return undefined
    const scope = createHash("sha256").update(JSON.stringify([session.id, session.harness, binding.account, binding.approvedLogin, session.executionContext?.account, session.currentMode, current, binding.tuning])).digest("hex")
    return { kind: "model", request: source.id, binding: binding.id, model, scope }
  }

  proposeModel(id: string, model: string, gate: AgentAskGate): ThreadActResult {
    const resident = this.host.require(id)
    const control = this.host.control(resident)
    const grant = control.modelGrant
    const valid = grant && this.authorized(resident, grant)
    if (!model) return { outcome: "choices", models: valid ? grant.models : [] }
    const want = this.choice(resident, model)
    if (!want || resident.snapshot.requests.at(-1)?.status !== "dispatching" || resident.stopping)
      return { refused: "unavailable", why: "Propose an available model on this harness during a running turn with no waiting messages." }
    const open = control.asks?.find(item => item.want.kind === "model")
    if (control.modelDecision || (open && !isDeepStrictEqual(open.want, want)))
      return { refused: "failed", why: "This turn already proposed a model. Leave the choice to the person." }
    if (grant) {
      if (!valid || !grant.models.includes(model) || grant.picked && !isDeepStrictEqual(grant.picked, want))
        return { refused: "unavailable", why: "Choose within the current delegation, once per turn. Omit model to read the choices." }
      if (!grant.picked) this.write(resident, { ...control, modelGrant: { ...grant, picked: want } })
      return { outcome: "selected", model, next: "Finish normally. The next message can use this model if the grant still applies." }
    }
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
    if (!request || request.tuning) this.edits.delete(resident)
    const grant = control.modelGrant
    if (grant) {
      if (!request || request.tuning || !this.authorized(resident, grant)) return { ...control, modelGrant: undefined }
      const picked = grant.picked
      if (!picked) return control
      const eligible = request.status === "queued" && !request.pause && !request.continues && !request.review && !request.wake &&
        resident.snapshot.requests.at(-1)?.status === "completed" && this.modelSettings(resident.snapshot.session.id, picked)
      return { ...control, modelGrant: { ...grant, picked: undefined, pending: eligible ? { request: request.id, model: picked.model } : undefined } }
    }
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
    const modelDecision = found.want.kind === "model" ? { proposal: found.want, allow } : control.modelDecision
    this.write(resident, { ...control, modelDecision, asks: asks?.length ? asks : undefined })
    return found
  }
}
