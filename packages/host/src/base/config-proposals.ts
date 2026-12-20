import { hostLog, hostWarn } from "./host-log.js"
import type { AgentAskWant } from "../contracts/agent-asks.js"
import { PROPOSAL_TTL_MS, type ConfigProposalView, type ProposalFormField, type ForwardedOutcome, type ProposalCore, type ProposalKind } from "../contracts/config-proposals.js"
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
  /**
   * Whether what it changes changed since it was proposed, from `current`. By default a create is stale once its target
   * exists, anything else once its target's fingerprint isn't `base`; a kind whose target is a file it edits within
   * (a hook) says otherwise.
   */
  stale?(proposal: P, current: string | undefined): boolean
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

  /**
   * An agent's change as a proposal, once per its call's key: a repeat answers the proposal it made, a new one is saved
   * pending with who made it, three days to live, and carried to the person by `want`.
   */
  async offer(conversation: string, clientKey: string, who: { title?: string; harness?: string; why?: string }, fields: (id: string) => Omit<P, keyof ProposalCore> & Partial<ProposalCore>, want: (id: string) => AgentAskWant): Promise<P> {
    const id = this.id(conversation, clientKey)
    const kept = this.#store.proposal(id)
    if (kept) return kept
    const now = this.#deps.now()
    const why = who.why?.trim()
    // SAFETY: a kind's fields and the lifecycle's together are its proposal; its store parses it as it's put.
    const proposal = {
      ...fields(id),
      id,
      ...(why && { why: why.slice(0, 2000) }),
      by: { conversation, ...(who.title && { title: who.title.slice(0, 200) }), ...(who.harness && { harness: who.harness }) },
      at: now,
      expiresAt: now + PROPOSAL_TTL_MS,
      status: "pending",
    } as P
    return this.raise(proposal, want(id))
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
      const stale = this.#kind.stale ? this.#kind.stale(proposal, current) : proposal.change === "create" ? current !== undefined : current === undefined || proposal.base === undefined || current !== proposal.base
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

  /**
   * A pending one that what it asks for already happened by another way (an automation turned on as its card showed):
   * settled with nothing more applied, its ask cleared, and its agent told why, in `note`. Recorded as approved, since
   * what it asked for is what holds now. Not on a cloud machine's host, whose copy the person's Mac decides for.
   */
  async done(id: string, note: string): Promise<P | undefined> {
    const proposal = this.#store.proposal(id)
    if (!proposal || proposal.status !== "pending" || this.#deps.relays) return proposal
    if (proposal.ask) this.#deps.asks.settle(proposal.by.conversation, proposal.ask)
    const settled: P = { ...proposal, status: "approved", decidedAt: this.#deps.now(), note: note.slice(0, 1000) }
    this.#store.putProposal(settled)
    hostLog("proposals", "a proposal settled itself: what it asks for holds already", { kind: this.#kind.name, proposal: id })
    await this.#kind.changed?.(settled)
    await this.tell(settled)
    return this.#store.proposal(id) ?? settled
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
    // Marked on the copy kept now, which keeps what its kind's `changed` recorded after the decision.
    const kept = () => this.#store.proposal(proposal.id) ?? proposal
    try {
      if (proposal.from) {
        // Its agent is in a cloud Thread: that Thread's host hears how it went, and tells it.
        const forward = this.#deps.forward?.()
        if (!forward) throw new Error(localWords("this Mac can't reach the cloud Thread that proposed it now"))
        if (proposal.status === "pending") return
        await forward.settle(proposal.from.thread, proposal.id, { status: proposal.status, ...(proposal.note && { note: proposal.note }) })
      } else await this.#deps.tell(proposal.by.conversation, this.#deps.uuid(`proposal\0${proposal.id}\0decided`), this.#kind.note(proposal))
      this.#store.putProposal({ ...kept(), told: true })
    } catch (error) {
      hostWarn("proposals", "a proposal's agent couldn't be told", { kind: this.#kind.name, proposal: proposal.id, error: error instanceof Error ? error.message : String(error) })
      this.#store.putProposal({ ...kept(), told: false })
    }
    await this.#store.save()
  }
}

/** What an agent's change answers once it's a proposal: it goes on, and hears the decision. */
export const PROPOSED_NEXT = "Go on with your work: the person decides from the Inbox, and you hear the decision as Mako's note. Don't wait or ask again."

/** An agent's third removal in this long is held for the person, whatever their switch says. */
const REMOVALS_WINDOW_MS = 10 * 60_000
const REMOVALS_HELD_AT = 3

/**
 * Each conversation's recent removals beyond its own Thread, of every kind together (`docs/agent-abilities.md`, "Mass
 * deletions are held"): its third in ten minutes is a proposal whatever the person's switch says.
 */
export class RemovalHold {
  readonly #removals = new Map<string, number[]>()
  readonly #now: () => number

  constructor(now: () => number) {
    this.#now = now
  }

  /** Counts this removal; true when it's the third within the window. */
  held(conversation: string): boolean {
    const now = this.#now()
    const recent = [...(this.#removals.get(conversation) ?? []).filter((at) => at > now - REMOVALS_WINDOW_MS), now]
    this.#removals.set(conversation, recent)
    return recent.length >= REMOVALS_HELD_AT
  }
}

/** One kind's proposals as the Inbox's card reads and decides them. */
export interface ProposalCardKind<P extends ProposalCore> {
  /** Its proposals, read from their file. */
  ready(): Promise<ConfigProposals<P>>
  /** What its card shows. */
  view(proposal: P): Promise<ConfigProposalView> | ConfigProposalView
  /** Whether it may hold a pending one; false skips its expiry, for a kind that loads at its first use. */
  pending?(): boolean
}

export type CardKind = Exclude<ProposalKind, "automation">

/** What the Inbox's card does with one kind's proposals. */
interface CardActions {
  read(id: string): Promise<ConfigProposalView | null>
  decide(id: string, approve: boolean, via: "ask" | "view"): Promise<ConfigProposalView | null>
  expire(now: number): Promise<void>
}

/** Every kind's proposals but automations', by kind: what `mako:config-proposal` reads and decides. */
export class ProposalCards {
  readonly #kinds = new Map<CardKind, CardActions>()

  add<P extends ProposalCore>(of: CardKind, kind: ProposalCardKind<P>): void {
    this.#kinds.set(of, {
      read: async (id) => {
        const proposal = (await kind.ready()).proposal(id)
        return proposal ? kind.view(proposal) : null
      },
      decide: async (id, approve, via) => {
        const proposals = await kind.ready()
        return proposals.proposal(id) ? kind.view(await proposals.decide(id, approve, via)) : null
      },
      expire: async (now) => {
        if (kind.pending?.() !== false) await (await kind.ready()).expire(now)
      },
    })
  }

  async read(of: CardKind, id: string): Promise<ConfigProposalView | null> {
    return (await this.#kinds.get(of)?.read(id)) ?? null
  }

  /** The person's decision where the change is shown (`view`), or a decline through the ask (`ask`). */
  async decide(of: CardKind, id: string, approve: boolean, via: "ask" | "view" = "view"): Promise<ConfigProposalView | null> {
    return (await this.#kinds.get(of)?.decide(id, approve, via)) ?? null
  }

  /** Each kind's pending ones past their time expire; one whose agent couldn't be told is told again. */
  async expire(now: number): Promise<void> {
    for (const kind of this.#kinds.values()) await kind.expire(now)
  }
}

/** A kind's settings by label as its card's form shows them, in order; `code` for a command or an address. */
export type FormValues = Map<string, { value: string; code?: true }>

/** Each setting as it was and as it would be, labels in the order the new one gives them and then those it drops. */
export function compareFormValues(before: FormValues, after: FormValues): ProposalFormField[] {
  return [...new Set([...after.keys(), ...before.keys()])].map((label) => {
    const old = before.get(label)
    const value = after.get(label)
    return { label, ...(old && { before: old.value }), ...(value && { after: value.value }), ...((old?.code || value?.code) && { code: true }) }
  })
}
