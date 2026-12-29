import { hostLog, hostWarn } from "../base/host-log.js"
import { baseStanding, branchSince, checkoutSince } from "../base/checkout-since.js"
import { WAIT_LIMIT_MS, type AgentMoved } from "../contracts/agent-tools.js"
import { finResumedText, worktreeRemadeText, worktreeRemadeWords } from "../contracts/resume-account.js"
import type { WorktreeRestored } from "../contracts/thread-worktrees.js"
import { errorMessage } from "../base/error-message.js"
import { childMode, FIN_WORD, type AgentRefused, type FinDeliver, type ThreadParent, closedFinished, edgeStopped } from "../contracts/agents.js"
import { HANDED_OVER_NOTE } from "../contracts/children.js"
import type { PromptAttachment } from "../contracts/providers-acp.js"
import type { Actor, SessionId } from "../contracts/thread-identity.js"
import type { ThreadStore } from "../threads/index.js"
import type { AgentRuns } from "./agent-runs.js"
import { holdOf } from "../contracts/request-hold.js"
import type { AgentWakes, ParentReady } from "./agent-wakes.js"
import { namedUuid } from "./cloud-moves.js"
import { placeName } from "./agent-places.js"
import type { AgentsDeps, Delivered } from "./agent-deps.js"
import { makoSent, sentAs, TURN_WAIT_ACTOR } from "./fin-requests.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import type { FinRows } from "./fin-rows.js"
import type { ThreadReach } from "./thread-reach.js"
import type { StartQueue } from "./start-queue.js"

/** How long a message waits for a Fin's session to finish reopening before it's refused: half a door's wait. */
const SWITCH_WAIT_MS = WAIT_LIMIT_MS / 2

/** Who tells a stacked Fin its base branch moved (`FinDeliveries.baseMoved`): Mako, as it tells an Apex of its Shiver, drawn as its line. */
const BASE_WATCH_ACTOR: Actor = { kind: "service", name: "apex" }

/** What a message into a Fin's Thread attaches: what `reachOf` passed, or with `passedOn` what the person's own message granted. */
interface Attaching {
  closes?: readonly string[]
  refs?: readonly string[]
  passedOn?: string[]
  notification?: true
  preserveQuestions?: true
  directFrom?: { session: SessionId; generation: number }
  expects?: "answer"
}

/** How long a steer waits for its child's turn to start, and then for its harness's answer, before the call answers without it. */
const STEER_WAIT_MS = 3_000

const STEER_ANSWER_MS = 2_000

/** A message on its way to a Fin, and whether a Stop came meanwhile; `worktree`, what became of a worktree Mako had retired from under it, for its sender's receipt. */
interface Crossing {
  stopped: boolean
  worktree?: string
}

function unconfirmedDelivery(name: string): Delivered {
  return { delivery: "queued", continuity: "uncertain", hears: `Delivery to ${name} is unconfirmed. Check its report. Mako will not send it again.` }
}

/** What `FinDeliveries` asks of the parts of the engine built on it. */
interface FinDeliveriesEngine {
  finWritten(child: string): void
  pendingAccount(conversation: string): Promise<AgentMoved | AgentRefused> | undefined
}

/** What `FinDeliveries` is built on. */
interface FinDeliveriesParts {
  deps: Pick<AgentsDeps, "archived" | "catalog" | "harnessLabel" | "harnesses" | "live" | "modes" | "restoreWorktree" | "startLive">
  store: () => ThreadStore | undefined
  now: () => number
  stopped: () => boolean
  runs: AgentRuns
  wakes: AgentWakes
  index: FinIndex
  states: FinStates
  rows: FinRows
  reach: ThreadReach
  queue: StartQueue
  engine: FinDeliveriesEngine
}

/**
 * Getting words into a Fin's conversation, whatever state it's in: as a turn, a steer or a queued message, with its
 * session opened again, its worktree made again or its followed run taken over first.
 */
export class FinDeliveries {
  private readonly deps: FinDeliveriesParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly stopped: () => boolean
  private readonly runs: AgentRuns
  private readonly wakes: AgentWakes
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly rows: FinRows
  private readonly reach: ThreadReach
  private readonly queue: StartQueue
  private readonly engine: FinDeliveriesEngine
  /** Messages whose senders wait to hear whether their Fin's session opened (`reopening`): a failure is their answer, not a report. */
  private readonly reopeningFor = new Set<string>()
  /** Messages on their way to each Fin (`deliver`), which a Stop marks: one may open a session before it has a queue to wait in. */
  private readonly crossings = new Map<string, Set<Crossing>>()
  /** The digests being steered into a running turn, by the steer's ID: Mako's own input, known by where it came from, never its words. */
  private readonly digestSteers = new Set<string>()
  /** The questions each `agents_send` said it closes, by its request, until the Fin takes it (`asideByMessage`). */
  private readonly closesSent = new Map<string, readonly string[]>()
  /** Each stacked Fin's base tip it was last told of (`baseMoved`): told once a tip. */
  private readonly baseTold = new Map<string, string>()

  constructor(parts: FinDeliveriesParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.stopped = parts.stopped
    this.runs = parts.runs
    this.wakes = parts.wakes
    this.index = parts.index
    this.states = parts.states
    this.rows = parts.rows
    this.reach = parts.reach
    this.queue = parts.queue
    this.engine = parts.engine
  }

  /**
   * A Fin's turn ended, and with it maybe its branch moved: each open Fin stacked on that branch (`workspace.base`) whose
   * branch no longer holds the branch's tip hears it once a tip, queued after its turn, with what moved and whether the
   * base was rewritten. Read from Git's refs alone: a worktree's branches are every checkout's, so nothing is fetched.
   */
  async baseMoved(edge: ThreadParent): Promise<void> {
    const store = this.store()
    if (!store) return
    const worktrees = store.worktrees()
    const tree = worktrees.find((worktree) => worktree.thread === edge.child)
    const branch = tree?.branch ?? edge.asked.workspace?.branch
    if (!tree || !branch) return
    for (const other of store.edges().all) {
      if (other.child === edge.child || other.closedAt !== undefined || other.placed || other.asked.workspace?.base !== branch) continue
      const head = worktrees.find((worktree) => worktree.thread === other.child)?.branch ?? other.asked.workspace?.branch
      if (!head) continue
      const standing = await baseStanding(tree.path, branch, head)
      if (!standing || this.baseTold.get(other.child) === standing.tip) continue
      this.baseTold.set(other.child, standing.tip)
      const moved = standing.rewritten ? `was rewritten (rebased or force-pushed)${standing.ahead ? ` and has ${standing.ahead} commit${standing.ahead === 1 ? "" : "s"} yours doesn't` : ""}` : `has ${standing.ahead} new commit${standing.ahead === 1 ? "" : "s"}`
      const text = `[mako · your base moved] ${branch}, the branch fin:${edge.name} works on and you started from, ${moved}. Bring it into yours with worktree_update before you go on or report, and check your work still holds on it.`
      const sent = await this.deliver(other, namedUuid(`base:${other.child}:${standing.tip}`), text, [], BASE_WATCH_ACTOR, "queue", true).catch((error: Error) => ({ refused: "unavailable" as const, why: error.message }))
      hostLog("agents", "base moved", { op: other.op, base: branch, ahead: standing.ahead, rewritten: standing.rewritten, ...("refused" in sent ? { refused: sent.refused } : { delivery: sent.delivery }) })
    }
  }

  /**
   * Mako's note to an agent, once under `request`, as a turn wait's goes: a Fin's through its delivery (queued after
   * its turn, never steered), any other Thread's as its next message. Throws when it can't go now, to be tried again.
   */
  async noteFromMako(conversation: string, request: string, text: string): Promise<void> {
    const child = this.index.childOfConversation(conversation)
    const edge = child ? this.store()?.edges().of(child) : undefined
    if (edge) {
      const sent = await this.deliver(edge, request, text, [], TURN_WAIT_ACTOR, "queue", true)
      if ("refused" in sent) throw new Error(sent.why)
      return
    }
    const live = this.deps.live
    if (!live.session(conversation) || this.deps.archived?.(conversation)) throw new Error("That conversation isn't open on this host.")
    if (live.held(conversation)?.requests.some((each) => each.id === request)) return
    live.submit(conversation, request, text, [], undefined, undefined, undefined, TURN_WAIT_ACTOR)
  }

  /** A queued digest itself into the Apex's running turn (`steer-queued`): taken from the queue once, or left where it was. */
  steerQueuedDigest(conversation: string, id: string, request: string, text: string): Promise<boolean> | false {
    const running = this.deps.live.held(conversation)?.requests.find((asked) => asked.status === "dispatching")
    if (!running) return false
    this.digestSteers.add(id)
    return this.deps.live.act(conversation, { kind: "steer-queued", id, requestId: running.id, queuedRequestId: request, text, attachments: [] }, "native").then(
      (action) => action.state.kind === "accepted" || action.state.kind === "completed",
      (error) => {
        hostWarn("agents", "a digest could not join the running turn", { conversation, error: errorMessage({ error }) })
        return false
      }).finally(() => this.digestSteers.delete(id))
  }

  /** Whether a steer carries a digest: Mako's own input, whatever its words. */
  steersDigest(id: string): boolean {
    return this.digestSteers.has(id)
  }

  steer(conversation: string, id: string, text: string): Promise<boolean> | false {
    const running = this.deps.live.held(conversation)?.requests.find((request) => request.status === "dispatching")
    if (!running) return false
    this.digestSteers.add(id)
    return this.deps.live.act(conversation, { kind: "steer", id, requestId: running.id, text, attachments: [] }, "native").then(
      (action) => {
        const took = action.state.kind === "accepted" || action.state.kind === "completed"
        if (!took) hostWarn("agents", "a digest wasn't taken by the running turn", { conversation, state: action.state.kind })
        return took
      },
      (error) => {
        hostWarn("agents", "a digest could not join the running turn", { conversation, error: errorMessage({ error }) })
        return false
      }).finally(() => this.digestSteers.delete(id))
  }

  /** Whether a message is on its way to a Fin. */
  crossing(child: string): boolean {
    return this.crossings.has(child)
  }

  /** A Stop came for the messages on their way to a Fin. */
  stopCrossings(child: string): void {
    for (const crossing of this.crossings.get(child) ?? []) crossing.stopped = true
  }

  /**
   * A message into a child's Thread: an idle one takes it as its next turn, and a working one as `want` says, after its
   * turn, into it, or by stopping it first. The same Thread whether it's at work, idle or done, so a finished child
   * takes a follow-up where its work is. `hears` says when the child hears it, as the child's own harness takes a
   * message, whatever harness the sender runs on.
   */
  async deliver(stopped: ThreadParent, request: string, text: string, attachments: PromptAttachment[], actor: Actor | undefined, want: FinDeliver, automatic = false, attaching: Attaching = {}): Promise<Delivered | AgentRefused> {
    if (stopped.placed)
      return { refused: "unavailable", why: `${stopped.name} runs on ${placeName(stopped.placed.target)}: its lead reaches it with agents_send and agents_answer, and the person writes to it in its own Thread there.` }
    const conversation = this.index.conversationOf(stopped.child)
    const warm = conversation && this.deps.live.session(conversation)?.connection === "connected"
    const crossing: Crossing = { stopped: false }
    const crossings = this.crossings.get(stopped.child) ?? new Set()
    this.crossings.set(stopped.child, crossings.add(crossing))
    try {
      const moving = conversation && this.engine.pendingAccount(conversation)
      if (moving) {
        const result = await moving
        if ("refused" in result) return result
      }
      const sent = await this.sendInto(stopped, request, text, attachments, actor, want, crossing, automatic, attaching)
      if ("refused" in sent) return sent
      const transfer = conversation ? this.deps.live.held(conversation)?.control?.transfers.find(item => item.input.id === request) : undefined
      const fresh = transfer?.state.kind === "accepted" && transfer.state.manifest.includesBase
      const continuity = sent.continuity ?? (fresh ? "fresh" : sent.deduped ? undefined : sent.delivery === "queued" && !warm ? "pending" : warm ? "reuse" : "reopen")
      const hears = fresh ? `A fresh session received the transcript and message for ${stopped.name}.` : sent.hears
      return { ...sent, ...(continuity && { continuity }), hears: hears + (crossing.worktree ? ` ${crossing.worktree}` : "") }
    } finally {
      crossings.delete(crossing)
      if (!crossings.size) this.crossings.delete(stopped.child)
    }
  }

  private async sendInto(stopped: ThreadParent, request: string, text: string, attachments: PromptAttachment[], actor: Actor | undefined, want: FinDeliver, crossing: Crossing, automatic: boolean, attaching: Attaching): Promise<Delivered | AgentRefused> {
    const before = this.index.conversationOf(stopped.child)
    const repeat = before && this.deliveryReceipt(before, stopped.name, request)
    if (repeat) return repeat
    const binding = before && this.deps.live.held(before)?.control?.activeBindingId
    if (before && this.deps.archived?.(before))
      return { refused: "conflict", why: `${stopped.name} was archived, which ends its work for good: start a new ${FIN_WORD} with agents_start, or the person can restore it, after which a message resumes it.` }
    // What Mako sends by itself never undoes a stop, nor stops a run to get in: it goes only to a Fin Mako drives now.
    // One closed as finished wasn't stopped by anyone: Mako's own note opens it again, as any message does.
    if (automatic && (edgeStopped(stopped) || (stopped.run && (!stopped.run.ended || !before))))
      return { refused: "unavailable", why: `${stopped.name} is stopped or runs outside Mako.` }
    // From here the message goes as a Fin at rest's next turn unless something below refuses it: a provider that
    // sleeps wakes while its words are gathered (the checkout's account, attached Threads). A run that must be taken
    // over first, a Stop that crossed, a Fin at work, a hold ahead of the message and a folder that's gone (its
    // worktree is made again below, and the message says how that went) wake nothing.
    const wokeAhead = before !== undefined && !crossing.stopped && !(stopped.run && !stopped.run.ended) && !this.deps.live.atWork(before) && !this.states.messageHold(before) &&
      this.deps.live.expect?.(before) === "waking"
    const resumed = automatic ? undefined : await this.resumeAccount(stopped)
    const edge = automatic && !closedFinished(stopped) ? stopped : this.reopen(stopped, "a message")
    const taken = !automatic && edge.run && (!edge.run.ended || !this.index.conversationOf(edge.child)) ? await this.takeOver(edge) : undefined
    if (taken && "refused" in taken) return taken
    // Its worktree, retired once it had finished, is made again before anything is queued for it, so its session
    // resumes where it began, on its branch. It reads how that went beneath the message, and its sender in the receipt:
    // one that couldn't be made again never holds a message back.
    const remade = before ? await this.remadeWorktree(before, edge) : undefined
    if (remade) crossing.worktree = worktreeRemadeWords(edge.name, remade)
    const words = [text, resumed, taken?.cut ? HANDED_OVER_NOTE : undefined, remade && worktreeRemadeText(remade)].filter(Boolean).join("\n\n")
    // What an agent writes is its words: only what `reachOf` passed goes as an item. A person's words are the window's.
    const written = actor?.kind === "agent" && !attaching.passedOn ? await this.reach.withContext(words, attaching.refs ?? []) : { text: words, ...(attaching.passedOn?.length && { grants: attaching.passedOn }) }
    const message = written.text
    const marks = { ...(attaching.preserveQuestions && { preserveQuestions: true as const }), ...(written.grants && { grants: written.grants }), ...(attaching.notification && { notification: attaching.notification }), ...(attaching.expects && { expects: attaching.expects }) }
    const conversation = this.index.conversationOf(edge.child)
    // A Fin reopening its session, as the next host relaunches one an exit cut, takes a message once that settles.
    if (conversation && !(await this.switchSettled(conversation)))
      return { refused: "unavailable", why: `${edge.name} is still reopening its session; send it again in a moment.` }
    const stands = conversation ? this.states.ready(conversation) : "gone"
    // The wake begun above reads as a session starting, which is work to every other reader. It is this message's own
    // way in, not a turn ahead of it: with nothing sent or queued there meanwhile, the Fin is at rest as it was.
    const ready = wokeAhead && conversation === before && (stands === "steer" || stands === "queue") &&
      !(this.deps.live.held(conversation)?.requests ?? []).some((asked) => asked.status === "dispatching" || asked.status === "queued")
      ? "idle" : stands
    if (!conversation || ready === "gone") return { refused: "unavailable", why: `${edge.name}'s conversation isn't on this device.` }
    const name = edge.name
    const held = this.deliveryReceipt(conversation, name, request)
    if (held) return held
    const current = this.store()?.edges().of(edge.child)
    if (!current || current.op !== edge.op || current.parent !== edge.parent ||
      (!taken && before && (conversation !== before || (binding && binding !== this.deps.live.held(conversation)?.control?.activeBindingId))))
      return { refused: "conflict", why: "This Fin moved while preparing the message. Check its current state before sending." }
    // Preparing the Fin may have yielded while the parent changed hands. Only its original owner can enqueue this note.
    if (attaching.directFrom) {
      const owner = this.store()?.execution(attaching.directFrom.session)
      if (owner?.state !== "here" || owner.generation !== attaching.directFrom.generation)
        return { refused: "conflict", why: "The Thread moved. Check the Fin before writing again." }
    }
    if (attaching.closes?.length) this.closesSent.set(request, attaching.closes)
    const queue = (why?: string): Delivered => {
      this.deps.live.submit(conversation, request, message, attachments, undefined, undefined, undefined, actor, marks)
      // A Stop's pause is the person's or the Apex's to lift, never Mako's own message's.
      if (!automatic) this.resumeFin(conversation, request)
      return this.queuedDelivery(conversation, name, ready, why)
    }
    // A Stop that came while this was on its way, before there was a queue to reach, holds it as it holds any message.
    if (crossing.stopped) {
      this.deps.live.submit(conversation, request, message, attachments, undefined, undefined, undefined, actor, { ...marks, pause: "stop" })
      return { delivery: "queued", hears: `${name} was stopped as this reached it: it waits, held, and goes when ${name} is resumed.` }
    }
    if (taken) {
      const queued = queue()
      if (this.states.messageHold(conversation) || !this.deps.live.atWork(conversation)) return queued
      return { delivery: "turn", hears: `${taken.cut ? `Mako stopped ${name}'s run and resumed` : "Mako resumed"} its session here; ${name} takes it as its next turn.` }
    }
    if (ready === "idle") return this.reopening(conversation, name, request, queue())
    if (want === "interrupt") {
      if (!this.deps.live.interrupt(conversation, request, message, attachments, actor, written.grants, attaching.notification))
        return queue(`it had no turn running to stop, and something was already queued ahead of this.`)
      this.resumeFin(conversation, request)
      return { delivery: "interrupt", hears: `Mako stopped ${name}'s turn; this message starts its next one, ahead of anything queued for it.` }
    }
    if (want === "queue") return this.reopening(conversation, name, request, queue())
    const queued = queue()
    const steered = await this.steerInto(conversation, name, request, message, attachments)
    return "why" in steered ? { ...queued, hears: `${name} hears it when its current turn ends, as its next message: ${steered.why}` } : steered
  }

  /** The questions a message's receipt said it closes, taken once as its Fin takes the message. */
  takeCloses(request: string): readonly string[] | undefined {
    const closes = this.closesSent.get(request)
    this.closesSent.delete(request)
    return closes
  }

  /** A transfer may have been recorded before a turn exists. Never submit it a second time. */
  private deliveryReceipt(conversation: string, name: string, request: string): Delivered | AgentRefused | undefined {
    const snapshot = this.deps.live.held(conversation) ?? this.deps.live.snapshot(conversation)
    const turn = sentAs(snapshot?.requests ?? [], request)
    const transfer = snapshot?.control?.transfers.find(item => item.input.id === request)
    // Steering cancels the queue row when it takes ownership. Its own receipt is authoritative.
    const steer = snapshot?.control?.actions?.find(item => item.input.kind === "steer-queued" && item.input.queuedRequestId === request)
    if (steer?.state.kind === "accepted" || steer?.state.kind === "completed")
      return { delivery: "steer", continuity: "reuse", hears: `${name} already took it in a running turn.`, deduped: true }
    if (steer && steer.state.kind !== "not-accepted" && steer.state.kind !== "failed")
      return { ...unconfirmedDelivery(name), delivery: "steer", deduped: true }
    if (!turn && !transfer) return undefined
    if (turn?.status === "uncertain" || transfer?.state.kind === "uncertain")
      return { ...unconfirmedDelivery(name), deduped: true }
    if (turn?.status === "failed" || transfer?.state.kind === "failed" || turn?.status === "canceled")
      return { refused: "unavailable", why: `The previous message to ${name} failed or was canceled. Check its report before starting a new request.` }
    if (!turn || turn.status === "queued" || turn.status === "held")
      return { ...this.queuedDelivery(conversation, name, this.states.ready(conversation)), delivery: "queued", continuity: "pending", deduped: true }
    return { delivery: "turn", hears: `${name} already has it.`, deduped: true }
  }

  /** Whether a message's sender waits to hear if its Fin's session opened: a failure is their answer. */
  reopensFor(request: string): boolean {
    return this.reopeningFor.has(request)
  }

  /**
   * A message to a Fin with no session open here reopens it: a wake of its native session, or a transfer that resumes
   * it or hands a new one the conversation (`LiveConversations.submit`). It's taken only once that session opens and
   * the message goes, so the answer waits for that, at most `SWITCH_WAIT_MS`: one whose session couldn't open is
   * refused with why, and one still opening says so. Neither is ever said as taken. A Fin whose session is open
   * answers at once, as it did.
   */
  private async reopening(conversation: string, name: string, request: string, delivered: Delivered): Promise<Delivered | AgentRefused> {
    const transferOf = () => this.deps.live.held(conversation)?.control?.transfers.find((each) => each.input.id === request)
    const requestOf = () => this.deps.live.held(conversation)?.requests.find((each) => each.id === request)
    const opening = () => {
      const transfer = transferOf()
      if (transfer) return transfer.state.kind === "queued" || transfer.state.kind === "preparing"
      const session = this.deps.live.session(conversation)
      return requestOf()?.status === "queued" && (session?.status === "starting" || session?.connection === "starting" || session?.connection === "hibernated")
    }
    if (!opening() && !transferOf() && requestOf()?.status !== "uncertain") return delivered
    const deadline = Date.now() + SWITCH_WAIT_MS
    this.reopeningFor.add(request)
    try {
      while (opening() && Date.now() < deadline && !this.stopped()) await new Promise((resolve) => setTimeout(resolve, 25))
    } finally {
      this.reopeningFor.delete(request)
    }
    const transfer = transferOf()
    const asked = requestOf()
    if (transfer?.state.kind === "uncertain" || asked?.status === "uncertain")
      return unconfirmedDelivery(name)
    const failed = transfer?.state.kind === "failed" ? transfer.state.error
      : !transfer && asked?.status === "failed" ? asked.error ?? this.deps.live.session(conversation)?.error ?? "its session didn't open."
        : undefined
    if (failed !== undefined) {
      hostWarn("agents", "a message didn't reach its Fin: its session couldn't be opened", { conversation, request, error: failed })
      return { refused: "unavailable", why: `${name} didn't get this: Mako couldn't open its session. ${failed}` }
    }
    if (opening())
      return { delivery: "queued", hears: `Mako is still opening ${name}'s session: ${name} takes this as its next turn once it opens. agents_read says whether it did.` }
    // A cause that clears by itself (`transientCause`): the message waits, saved, and goes again at its time.
    const retry = transfer?.retry ?? asked?.retry
    if (retry && (transfer ? transfer.state.kind === "queued" : asked?.status === "held"))
      return { delivery: "queued", hears: `Mako couldn't open ${name}'s session yet (${retry.reason}). This is saved and goes again by itself at ${new Date(retry.at).toISOString()}; agents_read says whether it did.` }
    if (transfer?.state.kind === "accepted" || (asked && asked.status !== "queued" && asked.status !== "held"))
      return { delivery: "turn", hears: `Mako opened ${name}'s session again; ${name} takes it as its next turn.` }
    return this.queuedDelivery(conversation, name, this.states.ready(conversation))
  }

  /** What became of the worktree Mako had retired from under a Fin, made again now for a message to it; undefined when it had none retired. */
  private async remadeWorktree(conversation: string, edge: ThreadParent): Promise<WorktreeRestored | undefined> {
    try {
      return await this.deps.restoreWorktree?.(conversation)
    } catch (error) {
      hostWarn("agents", "a Fin's retired worktree couldn't be looked at; its message goes on", { op: edge.op, error: errorMessage({ error }) })
      return undefined
    }
  }

  /** Waits, at most `SWITCH_WAIT_MS`, for a conversation's provider switch or reopening to settle; false if it hasn't. */
  private async switchSettled(conversation: string): Promise<boolean> {
    const deadline = Date.now() + SWITCH_WAIT_MS
    while (this.deps.live.switching(conversation)) {
      if (Date.now() > deadline || this.stopped()) return false
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    return true
  }

  /**
   * What a stopped or failed Fin reads beneath the message that resumes it
   * (`finResumedText`): when and why it stopped, and what moved in its
   * checkout and on the branch it goes into since. Undefined for a Fin that
   * didn't end that way.
   */
  private async resumeAccount(edge: ThreadParent): Promise<string | undefined> {
    const state = this.states.stateOf(edge)
    if (state.kind !== "ended" || (state.outcome !== "stopped" && state.outcome !== "failed")) return undefined
    const reading = this.states.childReading(edge)
    const at = (state.outcome === "stopped" ? edge.closedAt : this.index.latest.get(edge.child)?.at) ?? reading.ended?.at ?? edge.closedAt ?? edge.createdAt
    const conversation = this.index.conversationOf(edge.child)
    const path = reading.path ?? (edge.run?.nativeId ? this.deps.catalog.nativePath({ harness: edge.run.harness, nativeId: edge.run.nativeId }) : undefined)
    const cwd = (conversation ? this.deps.live.session(conversation)?.cwd : undefined) ?? (path ? this.deps.catalog.ref(path)?.cwd : undefined)
    const [checkout, branches] = cwd ? await Promise.all([checkoutSince(cwd, at), branchSince(cwd, at)]) : [[], []]
    return finResumedText({ how: state.outcome, at, ...(state.reason && { reason: state.reason }), now: this.now(), checkout, branches })
  }

  /**
   * Stopping a Fin pauses it: whatever next reaches it (`why`) opens its
   * delegation again, in the same Session, so its turns report and wake its
   * Apex as before. The edge as it stands after.
   */
  reopen(edge: ThreadParent, why: string): ThreadParent {
    if (edge.closedAt === undefined) return edge
    const store = this.store()!
    const open = store.reopenEdge(edge.child, this.now()) ?? edge
    hostLog("agents", closedFinished(edge) ? "opened again after it finished" : "resumed after stop", { op: edge.op, child: edge.child, by: why, stoppedFor: this.now() - edge.closedAt })
    this.engine.finWritten(edge.child)
    this.rows.forget(edge.parent)
    // An open Fin never stands under one closed as finished: its Apex, a Fin too, is open while any of its Fins is, as
    // it was before either closed, so it hears their reports and reads as waiting on them.
    const above = store.edges().of(edge.parent)
    if (above && closedFinished(above)) this.reopen(above, `its ${FIN_WORD} ${edge.name} opened again`)
    this.rows.childMoved(open, false)
    // Its own queued Fins waited for it.
    this.queue.queueRefresh()
    void this.queue.drain()
    return open
  }

  /**
   * A message reached a Fin (`first`): what its stop or an exit paused goes
   * on behind it, its Apex's messages and its own Fins' digests, since
   * nobody presses Resume on a Fin's queue; a paused one first in line would
   * hold every message behind it. Then the digests that waited for a stopped
   * Fin to resume (`ready`).
   */
  resumeFin(conversation: string, first: string): void {
    const paused = (this.deps.live.held(conversation)?.requests ?? []).filter((request) =>
      holdOf(request)?.kind === "paused" && (request.actor?.kind === "agent" || makoSent(request)))
    if (paused.length) {
      try {
        this.deps.live.resumeHeld(conversation, paused.map((request) => request.id), first)
        hostLog("agents", "resumed", { conversation, first, requests: paused.length })
      } catch (error) {
        hostWarn("agents", "a Fin's paused messages wait for Resume", { conversation, error: errorMessage({ error }) })
      }
    }
    this.wakes.settled(conversation)
  }

  /**
   * A Fin whose turns a process Mako didn't start runs, or ran: a message goes
   * on in its own Session on Mako's live driver, which drives it from then on.
   * A run still going is stopped first, since a headless run takes nothing
   * until it exits; its last step may be cut short (`cut`), which the message
   * tells it. Later messages steer or queue as any Fin's do.
   */
  async takeOver(edge: ThreadParent): Promise<{ cut: boolean } | AgentRefused> {
    const run = edge.run!
    const store = this.store()!
    const path = run.nativeId ? this.deps.catalog.nativePath({ harness: run.harness, nativeId: run.nativeId }) : undefined
    const ref = path ? this.deps.catalog.ref(path) : undefined
    if (!run.nativeId || !path || !ref?.cwd) return { refused: "unavailable", why: `${edge.name}'s session isn't on this device yet, so no message can reach it.` }
    if (!this.deps.harnesses().includes(run.harness))
      return { refused: "unavailable", why: `${this.deps.harnessLabel(run.harness)} has no live driver here to resume ${edge.name}'s session with a message: its report reaches you when it ends.` }
    if (run.ended && this.runs.reading(edge.child)?.working)
      return { refused: "unavailable", why: `${edge.name}'s session is being written by a process Mako lost track of, so it can't be resumed here: link that process with agents_link, or try again once it's quiet.` }
    let cut = false
    if (!run.ended) {
      if (run.device !== store.deviceId || !run.process) return { refused: "unavailable", why: `${edge.name} runs in a process on another device, which takes no message until it exits.` }
      if (!(await this.runs.handOver(edge.child))) return { refused: "unavailable", why: `${edge.name}'s process didn't stop, so its session can't take a message yet.` }
      cut = true
    }
    const conversationId = namedUuid(`resume:${edge.child}:${run.nativeId}`)
    const apex = this.index.frontOf(edge.parent, edge.parentSession)
    const mode = childMode(this.deps.modes(run.harness), (apex ? this.states.tierOfConversation(apex) : undefined) ?? "ask")
    try {
      await this.deps.startLive(run.harness, ref.cwd, { conversationId, resume: run.nativeId, threadPath: path, ...(mode && { modeId: mode.id }) })
    } catch (error) {
      return { refused: "unavailable", why: `${edge.name}'s session didn't open here${cut ? " after its run was stopped" : ""}: ${errorMessage({ error })}` }
    }
    this.index.bindConversation(edge.child, conversationId)
    hostLog("agents", "run taken over", { op: edge.op, child: edge.child, harness: run.harness, cut, conversation: conversationId })
    return { cut }
  }

  /**
   * Steers a message already queued for a working child (`steer-queued`, as the window steers a queued message) into
   * its running turn. Refused, then or later, it stays where it was queued, so what was sent after it still comes
   * after; taken, it leaves the queue; never confirmed, it isn't sent again. A harness can hold a steer until what runs
   * returns (Cursor, its subagent): the call answers after `STEER_WAIT_MS` and `STEER_ANSWER_MS` at most, before that.
   * `why` when it never went into the turn, so it waits for the turn's end.
   */
  async steerInto(conversation: string, name: string, request: string, text: string, attachments: PromptAttachment[]): Promise<Delivered | { why: string }> {
    const steering = this.deps.live.steering(conversation)
    const harness = this.deps.harnessLabel(this.deps.live.session(conversation)?.harness ?? "unknown")
    if (!steering) return { why: `${harness} takes no message into a running turn.` }
    const deadline = Date.now() + STEER_WAIT_MS
    const turn = () => this.deps.live.held(conversation)?.requests.find((asked) => asked.status === "dispatching" && asked.nativeRun)
    // A turn just handed to its harness has no run yet while its session still reads ready: wait for it too, rather than
    // queue a steer that arrived as the turn began (land-2's 911d68d2, 2026-11-16).
    const starting = () => this.deps.live.session(conversation)?.status !== "ready" || Boolean(this.deps.live.held(conversation)?.requests.some((asked) => asked.status === "dispatching"))
    while (!turn() && Date.now() < deadline && starting()) await new Promise((resolve) => setTimeout(resolve, 50))
    const running = turn()
    // Its own message went with the turn that just began, folded into the one before it (`foldQueued`): it's heard.
    const wentWith = (): Delivered | undefined => {
      const carrier = sentAs(this.deps.live.held(conversation)?.requests ?? [], request)
      return carrier && carrier.id !== request && carrier.status !== "queued" && carrier.status !== "held"
        ? { delivery: "turn", hears: `${name} takes it in the turn that just began, with the message before it.` }
        : undefined
    }
    if (!running) return wentWith() ?? { why: "its turn hadn't started yet." }
    const already = wentWith()
    if (already) return already
    const action = Promise.resolve().then(() => this.deps.live.act(conversation, { kind: "steer-queued", id: namedUuid(`steer:${request}`), requestId: running.id, queuedRequestId: request, text, attachments }, "native"))
    const answered = await Promise.race([
      action.then((taken) => taken.state, (error) => ({ kind: "refused" as const, reason: errorMessage({ error }) })),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), Math.max(0, deadline - Date.now()) + STEER_ANSWER_MS)),
    ])
    const unconfirmed = (reason: string): Delivered => ({ delivery: "steer", continuity: "uncertain", hears: `${harness} didn't confirm ${name} took it (${reason}); Mako won't send it again, so look for it in ${name}'s next report before sending it once more.` })
    if (!answered)
      return { delivery: "steer", hears: `${harness} holds it until what ${name} is running now returns, then ${name} hears it${steering.answersOnEnd ? "; if its turn ends first, it goes as its next message" : ""}.` }
    if (answered.kind === "refused") {
      const folded = wentWith()
      if (folded) return folded
      // Refused before its harness heard it, it's still queued; one whose action took it from the queue has an unknown outcome.
      const status = this.deps.live.held(conversation)?.requests.find((asked) => asked.id === request)?.status
      return status === "queued" || status === "held" ? { why: `it couldn't go into its running turn (${answered.reason})` } : unconfirmed(answered.reason)
    }
    if (answered.kind === "not-accepted")
      return { delivery: "queued", hears: `${harness} didn't take it into ${name}'s running turn, so ${name} hears it when that turn ends, as its next message.` }
    if (answered.kind === "uncertain" || answered.kind === "failed") return wentWith() ?? unconfirmed(answered.reason)
    return { delivery: "steer", hears: `${name} hears it ${steering.hears} (${harness}).` }
  }

  /** Saving a request confirms its place in the queue; only the live owner says whether a turn can go. */
  queuedDelivery(conversation: string, name: string, ready: ParentReady, why?: string): Delivered {
    const held = this.states.messageHold(conversation)
    if (held) return { delivery: "queued", hears: `${name}'s message is saved, but ${held}` }
    if (!this.deps.live.atWork(conversation))
      return { delivery: "queued", hears: `${name}'s message is saved; its session hasn't started the next turn.${why ? ` ${why}` : ""}` }
    return ready === "idle"
      ? { delivery: "turn", hears: `${name} takes it now, as its next turn.` }
      : { delivery: "queued", hears: `${name} hears it when its current turn ends, as its next message${why ? `: ${why}` : "."}` }
  }
}
