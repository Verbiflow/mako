import { hostLog, hostWarn } from "../base/host-log.js"
import type { AgentAskWant } from "../contracts/agent-asks.js"
import type { ForwardedOutcome, ProposalCore } from "../contracts/config-proposals.js"
import { localWords } from "@mako/protocol/computer-words"

/** Where a kind keeps its proposals: pending ones and the newest decided. */
export interface ProposalStore<P extends ProposalCore> {
  proposal(id: string): P | undefined
  proposals(): readonly P[]
  putProposal(proposal: P): void
  /** Resolves once this and every earlier change is on disk. */
  save(): Promise<void>
}

/** What one kind of proposal supplies; the lifecycle is `ConfigProposals`'. */
export interface ProposalKindApi<P extends ProposalCore> {
  /** Its name, in the log. */
  name: string
  /** The fingerprint of what it changes, as it is now; undefined where there's none (a create's target, a delete's after). */
  current(proposal: P): Promise<string | undefined>
  /** Writes what the person approved; throws when its target changed as it was written, which makes it stale. */
  apply(proposal: P): Promise<void>
  /** What its agent hears of the decision. */
  note(proposal: P): string
  /** What a stale one's note says: approving it would undo a change made since. */
  staleNote: string
  /** After its status changed, for what reads it (a project's automations, their cloud registration). */
  changed?(proposal: P): Promise<void>
}

export interface ConfigProposalsDeps {
  /** The agent asks that carry proposals to the person (`AgentAskGate`). */
  asks: { raise(conversation: string, want: AgentAskWant): string; settle(conversation: string, ask: string): void }
  /** Mako's note to an agent's conversation, once, under `request`. */
  tell(conversation: string, request: string, text: string): Promise<void>
  /** A name's UUID, the same each time. */
  uuid(name: string): string
  /**
   * A cloud machine's host: what its agents propose is the person's Mac's to apply, never this copy's. A decision here
   * (the ask's card in its Thread) waits for the Mac (`relay: "awaiting"`), which reads them (`forwarded`) and says how
   * each went (`settleForwarded`); only then is the agent told.
   */
  relays?: boolean
  /** The person's Mac: tells a cloud Thread's host how a proposal forwarded from it went. */
  forward?(): { settle(thread: string, proposal: string, outcome: ForwardedOutcome): Promise<void> } | undefined
  now(): number
}

/**
 * One kind's proposals through their life: raised with an ask, decided by the person where the change is shown (or
 * declined through the ask), stale where what it changes changed since, expired unanswered, and its agent told once,
 * again at the next tick when it couldn't be.
 */
export class ConfigProposals<P extends ProposalCore> {
  readonly #kind: ProposalKindApi<P>
  readonly #store: ProposalStore<P>
  readonly #deps: ConfigProposalsDeps

  constructor(kind: ProposalKindApi<P>, store: ProposalStore<P>, deps: ConfigProposalsDeps) {
    this.#kind = kind
    this.#store = store
    this.#deps = deps
  }

  /** A proposal's id from its agent's call: a repeat of the same call (`clientKey`) is the same proposal. */
  id(conversation: string, clientKey: string): string {
    return this.#deps.uuid(`proposal\0${conversation}\0${clientKey}`)
  }

  proposal(id: string): P | undefined {
    return this.#store.proposal(id)
  }

  /** Saves a new proposal pending and carries it to the person by `want`, an ask in its agent's Thread. */
  async raise(proposal: P, want: AgentAskWant): Promise<P> {
    const raised = { ...proposal, ask: this.#deps.asks.raise(proposal.by.conversation, want) }
    this.#store.putProposal(raised)
    hostLog("proposals", "proposal made", { kind: this.#kind.name, proposal: proposal.id, change: proposal.change })
    await this.#kind.changed?.(raised)
    return raised
  }

  /**
   * The person's decision, from the ask's card (`via: "ask"`, which settles that ask itself) or where its change is
   * shown. Approving applies it, unless what it changes changed since it was proposed (`stale`). Its agent hears either way.
   */
  async decide(id: string, approve: boolean, via: "ask" | "view" = "view"): Promise<P> {
    const proposal = this.#store.proposal(id)
    if (!proposal) throw new Error("Mako has no such proposal.")
    if (proposal.status !== "pending") return proposal
    const settle = () => {
      if (via === "view" && proposal.ask) this.#deps.asks.settle(proposal.by.conversation, proposal.ask)
    }
    const now = this.#deps.now()
    if (this.#deps.relays) {
      // Decided in the cloud Thread: the person's Mac applies it, and its agent hears once the Mac says how it went.
      const relayed: P = { ...proposal, status: approve ? "approved" : "declined", decidedAt: now, relay: "awaiting" }
      settle()
      this.#store.putProposal(relayed)
      hostLog("proposals", "proposal decided; its Mac applies it", { kind: this.#kind.name, proposal: id, status: relayed.status })
      await this.#kind.changed?.(relayed)
      return relayed
    }
    let decided: P = { ...proposal, status: approve ? "approved" : "declined", decidedAt: now }
    if (approve) {
      const current = await this.#kind.current(proposal)
      const stale = proposal.change === "create" ? current !== undefined : current === undefined || proposal.base === undefined || current !== proposal.base
      if (stale) decided = { ...decided, status: "stale", note: this.#kind.staleNote }
      else {
        // Bound to what its card showed: a target that changes between this check and the write is refused there, and
        // the proposal goes stale.
        try {
          await this.#kind.apply(proposal)
        } catch (error) {
          hostWarn("proposals", "an approved proposal wasn't applied: what it changes changed as it was", { kind: this.#kind.name, proposal: id, error: error instanceof Error ? error.message : String(error) })
          decided = { ...decided, status: "stale", note: this.#kind.staleNote }
        }
      }
    }
    settle()
    this.#store.putProposal(decided)
    hostLog("proposals", "proposal decided", { kind: this.#kind.name, proposal: id, status: decided.status })
    await this.#kind.changed?.(decided)
    await this.tell(decided)
    return this.#store.proposal(id) ?? decided
  }

  /** Each pending one past its time expires, its agent told; one whose agent couldn't be told is told again. */
  async expire(now: number): Promise<void> {
    for (const proposal of this.#store.proposals()) {
      if (proposal.status === "pending" && proposal.expiresAt <= now) {
        const expired: P = { ...proposal, status: "expired", decidedAt: now }
        if (proposal.ask) this.#deps.asks.settle(proposal.by.conversation, proposal.ask)
        this.#store.putProposal(expired)
        await this.#kind.changed?.(expired)
        await this.tell(expired)
      } else if (proposal.status !== "pending" && proposal.told === false) await this.tell(proposal)
    }
  }

  /** On a cloud machine's host: its agents' proposals the person's Mac hasn't settled, pending or decided here. */
  forwarded(): P[] {
    return this.#store.proposals().filter((proposal) => proposal.status === "pending" || proposal.relay === "awaiting")
  }

  /**
   * On a cloud machine's host: how a proposal went on the person's Mac, its agent told once. A repeat (an answer the Mac
   * lost) finds it settled and answers the same.
   */
  async settleForwarded(id: string, outcome: ForwardedOutcome): Promise<P> {
    const proposal = this.#store.proposal(id)
    if (!proposal) throw new Error("Mako has no such proposal.")
    if (proposal.relay === "settled") return proposal
    if (proposal.ask && proposal.status === "pending") this.#deps.asks.settle(proposal.by.conversation, proposal.ask)
    const settled: P = { ...proposal, status: outcome.status, decidedAt: proposal.decidedAt ?? this.#deps.now(), relay: "settled", ...(outcome.note && { note: outcome.note.slice(0, 1000) }) }
    this.#store.putProposal(settled)
    hostLog("proposals", "a proposal settled on its Mac", { kind: this.#kind.name, proposal: id, status: settled.status })
    await this.#kind.changed?.(settled)
    await this.tell(settled)
    return this.#store.proposal(id) ?? settled
  }

  /** Its agent hears the decision as Mako's note, once: a note that couldn't go is tried again at the next tick. */
  async tell(proposal: P): Promise<void> {
    try {
      if (proposal.from) {
        // Its agent is in a cloud Thread: that Thread's host hears how it went, and tells it.
        const forward = this.#deps.forward?.()
        if (!forward) throw new Error(localWords("this Mac can't reach the cloud Thread that proposed it now"))
        if (proposal.status === "pending") return
        await forward.settle(proposal.from.thread, proposal.id, { status: proposal.status, ...(proposal.note && { note: proposal.note }) })
      } else await this.#deps.tell(proposal.by.conversation, this.#deps.uuid(`proposal\0${proposal.id}\0decided`), this.#kind.note(proposal))
      this.#store.putProposal({ ...proposal, told: true })
    } catch (error) {
      hostWarn("proposals", "a proposal's agent couldn't be told", { kind: this.#kind.name, proposal: proposal.id, error: error instanceof Error ? error.message : String(error) })
      this.#store.putProposal({ ...proposal, told: false })
    }
    await this.#store.save()
  }
}
