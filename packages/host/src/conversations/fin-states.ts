import type { SessionSettings } from "@mako/sessions/settings"
import { personWaiting } from "./session-report.js"
import type { Waiting } from "../contracts/notifications.js"
import { sessionAccessTier, type AccessTier } from "../contracts/access.js"
import { asideWords, reportAsk, childState, childSince, idleFor, reportRoute, STARTED_IT, FIN_WORD, type ChildJournal, type ChildState, type ChildThread, type Report, type ThreadParent, turnFailedAt, closedFinished, edgeStopped } from "../contracts/agents.js"
import { sharingWords } from "../contracts/children.js"
import { resetWords } from "../contracts/account-usage.js"
import { signInPause, signInResuming } from "../contracts/sign-in-hold.js"
import { finTuningWords } from "../contracts/fin-tuning.js"
import { SET_ASIDE_LIMIT, type FinAsk, type SetAsideAsk } from "../contracts/native-agents.js"
import { backgroundWorkText, pendingWake } from "../contracts/background-work.js"
import type { PendingAsk } from "../contracts/live-questions.js"
import type { LiveRequest, LiveSnapshot } from "../contracts/live-conversations.js"
import { SessionIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import { takesWork, workTakenAt } from "../contracts/turn-continuation.js"
import type { ThreadStore } from "../threads/index.js"
import { type AgentRuns, lastStep } from "./agent-runs.js"
import { holdOf, keepsLine, nextInLine } from "../contracts/request-hold.js"
import type { AgentWakes, Notice, ParentReady } from "./agent-wakes.js"
import { namedUuid } from "./cloud-moves.js"
import type { QuietWatch } from "./fin-quiet.js"
import type { FinCollisions } from "./fin-collisions.js"
import { turnWaitDescription, turnWaitItemKey } from "../contracts/turn-waits.js"
import { placeName } from "./agent-places.js"
import type { AgentsDeps } from "./agent-deps.js"
import type { Apex } from "./queued-starts.js"
import { inputsOf, settingsIn, takenAs } from "./fin-requests.js"
import { cutOf, nativeAsk, passedId, personOnly, theirsLine } from "./fin-asks.js"
import { closed } from "./fin-words.js"
import type { FinIndex } from "./fin-index.js"

/** A Fin's own Fins in these states are work it still waits on. */
const WAITED_ON: ReadonlySet<ChildState["kind"]> = new Set(["queued", "starting", "working", "blocked"])

/**
 * How long a Fin stays open after it finished with nothing left open, before Mako closes its edge (`closeFinished`).
 * Six hours is the person's decision of 2026-11-17: long enough that an Apex still at the same piece of work finds its
 * Fins where it left them, short enough that a day's finished Fins don't ride every prompt, list and start after it. It
 * is also `HELD_WORK_CEILING_MS`, past which Mako no longer counts on work a harness left running.
 */
export const FINISHED_CLOSE_MS = 6 * 60 * 60_000

/** What `FinStates` asks of the parts of the engine built on it. */
interface FinStatesEngine {
  isLaunching(op: string): boolean
  escalatedAsk(child: string): { line: string; why: string } | undefined
  quietStepOf(child: string): { since: number; step?: string; running?: true } | undefined
}

/** What `FinStates` is built on. */
interface FinStatesParts {
  deps: Pick<AgentsDeps, "catalogOf" | "harnessLabel" | "live" | "movePending">
  store: () => ThreadStore | undefined
  now: () => number
  generation: number
  runs: AgentRuns
  wakes: AgentWakes
  quiet: QuietWatch
  collisions: FinCollisions
  index: FinIndex
  engine: FinStatesEngine
}

/** A Fin's newest matching request is usually at the end of a long history. */
export function lastRequest(requests: readonly LiveRequest[] | undefined, matches: (request: LiveRequest) => boolean): LiveRequest | undefined {
  if (!requests) return undefined
  for (let i = requests.length - 1; i >= 0; i--) {
    const request = requests[i]
    if (matches(request)) return request
  }
}

export interface FinSnapshot {
  reading: ChildThread
  state: ChildState
}

/**
 * What each Fin is doing now, computed from its live conversation, its followed run or its device's word, and never
 * saved: its reading, its state, what it waits on, and whether it holds a place.
 */
export class FinStates {
  private readonly deps: FinStatesParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly generation: number
  private readonly runs: AgentRuns
  private readonly wakes: AgentWakes
  private readonly quiet: QuietWatch
  private readonly collisions: FinCollisions
  private readonly index: FinIndex
  private readonly engine: FinStatesEngine

  constructor(parts: FinStatesParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.generation = parts.generation
    this.runs = parts.runs
    this.wakes = parts.wakes
    this.quiet = parts.quiet
    this.collisions = parts.collisions
    this.index = parts.index
    this.engine = parts.engine
  }

  /** A digest never says a Fin ended, or was cut short, while its Session shows it at work: the end the host inferred for its run is past. */
  current(notice: Pick<Notice, "report" | "quiet" | "collision">): boolean {
    const { report } = notice
    // A quiet Fin that did something since, or stopped working, isn't quiet: its notice leaves any digest still unsent.
    if (notice.quiet) return this.quiet.stillQuiet(report.child, notice.quiet.since)
    // Nor do two collide once either was stopped or closed: there's nothing left to keep apart.
    if (notice.collision) return this.sharedApex(report.child, notice.collision.mate) !== undefined
    if (this.store()?.edges().internalRuns.some((edge) => edge.child === report.child)) return false
    if (report.retainsQuestion && !this.store()?.openReportAsks(report.child).some((open) => open.id === report.id)) return false
    // Nor a question a message answered before this digest went.
    if (this.index.answersHeld.get(report.child)?.ask === reportAsk(report).id) return false
    // What a Fin placed elsewhere reported is its device's word: nothing here reads its conversation to say otherwise.
    if (this.store()?.edges().of(report.child)?.placed) return true
    // Nor that a turn was cut that something picked up since, or a run its session shows at work again.
    const cut = cutOf(report.child, report.id)
    if (cut) {
      const edge = this.store()?.edges().of(report.child)
      if (!edge || edge.closedAt !== undefined) return false
      if (cut.startsWith("run:")) {
        const reading = this.childReading(edge)
        return !(reading.source === "followed" && reading.working)
      }
      const conversation = this.index.conversationOf(report.child)
      return conversation !== undefined && this.deps.live.strandedRequest(conversation) === cut
    }
    // Nor that it waits on an ask it no longer does: answered by the person, say, while its Apex's turn ran on.
    if (report.implicit && report.status === "blocked") {
      const conversation = this.index.conversationOf(report.child)
      const waiting = conversation ? this.deps.live.waitingOn(conversation) : undefined
      return waiting !== undefined && report.id.endsWith(namedUuid(waiting.line))
    }
    // Nor that its held work ended without waking it, once the work did wake it after all (a notification later than the
    // driver's grace): it's at work on it, or said where it stands since. Its Apex hears one outcome, not two.
    if (report.implicit && report.id.endsWith(":work-ended") && report.unfinished) {
      const conversation = this.index.conversationOf(report.child)
      if (conversation && this.deps.live.atWork(conversation)) return false
      return this.store()?.reportsOf(report.child).at(-1)?.id === report.id
    }
    if (!report.implicit || (report.status !== "done" && report.status !== "failed")) return true
    const edge = this.store()?.edges().of(report.child)
    if (!edge?.run || edge.closedAt !== undefined) return true
    const reading = this.childReading(edge)
    return !(reading.source === "followed" && reading.working)
  }

  /**
   * What a Thread whose turn ended still waits on, in words, as a Fin's is read (`waitsOn`): a wait it armed, its own
   * Fins at work, their reports on their way to it, or work its harness left running. An automation's run in it isn't
   * over while any holds: its turn's end was a pause, and the next turn carries the run on.
   */
  waitingOn(conversation: string): string | undefined {
    const store = this.store()
    const thread = store?.journalPlacement(conversation)?.thread
    if (!store || !thread) return undefined
    const armed = store.armedTurnWaitOf(conversation)
    if (armed) return `its wait (${turnWaitDescription(armed)})`
    this.index.sync()
    return this.waitsOn(thread, conversation)
  }

  /** Uses the same current-state reading as the Shiver, never just its last done report. */
  finishedThreadAt(thread: ThreadId): number | undefined {
    this.index.sync()
    const edge = this.store()?.edges().of(thread)
    if (!edge) return undefined
    const reading = this.childReading(edge)
    const journal = this.journalOf(thread)
    const state = childState(edge, reading, journal)
    return state.kind === "ended" ? childSince(edge, reading, journal, state) : undefined
  }

  /**
   * The last this device saw of a Fin it placed elsewhere, by its own clock alone: its start, its last report taken
   * (`Placed.heardAt`) and its last opening. A report's own time is its device's clock and counts for nothing here.
   */
  placedLast(edge: ThreadParent): number {
    return Math.max(edge.createdAt, edge.placed?.heardAt ?? 0, edge.resumed?.at ?? 0)
  }

  /** The model a conversation runs on now: the person's last choice in it, else what its harness reported, else what it started with. */
  settingsOf(conversation: string): SessionSettings | undefined {
    const snapshot = this.deps.live.snapshot(conversation)
    return snapshot ? settingsIn(snapshot) : undefined
  }

  /**
   * What a Fin whose turn ended still waits on, in words: its own Fins at
   * work or waiting, their reports still on their way to it, or the move into
   * its worktree it asked for, after which it carries on there. Its turn's end
   * isn't its result while any holds.
   */
  waitsOn(thread: ThreadId, conversation: string): string | undefined {
    const own = this.store()!.edges().children(thread).filter((child) => !child.closedAt && WAITED_ON.has(this.stateOf(child).kind))
    const parts: string[] = []
    if (own.length === 1) parts.push(`its ${FIN_WORD} ${own[0].name}`)
    else if (own.length) parts.push(`its ${own.length} ${FIN_WORD}s (${own.map((child) => child.name).join(", ")})`)
    if (!own.length && this.wakes.waits(conversation)) parts.push(`what its ${FIN_WORD}s reported, which comes to it next`)
    if (this.deps.movePending?.(conversation)) parts.push("its move into its own worktree")
    const work = this.heldWork(conversation)
    if (work) parts.push(work)
    return parts.length ? parts.join(" and ") : undefined
  }

  /**
   * What a Fin's harness still holds that wakes it when it settles (`pendingWake`): "a monitor it left running", "2
   * commands it left running". Its harness starts the Fin's next turn then, as Claude Code does for a background command
   * or a Monitor's event, so a turn that ended on it hasn't finished.
   */
  heldWork(conversation: string): string | undefined {
    const held = this.deps.live.held(conversation)
    const work = held ? pendingWake(held.session, held.nativeAgents, this.now()) : null
    return work ? `${backgroundWorkText(work)} it left running` : undefined
  }

  /** Whether a Fin's last report says it finished: done, or failed asking nothing. Its edge closes on nothing less. */
  finished(edge: ThreadParent): boolean {
    const latest = this.index.latest.get(edge.child)
    return latest !== undefined && (latest.status === "done" || (latest.status === "failed" && !latest.question?.trim()))
  }

  /** A Fin's reading, with the quiet stretch `QuietWatch` holds now, while it holds, and the file it shares with another (`FinCollisions`). */
  childReading(edge: ThreadParent): ChildThread {
    const read = this.liveReading(edge)
    // Its Thread's own name (the title it was started under, or the person's) whatever runs it, and whether or not its
    // conversation is loaded yet: a host's start reads its Fins before it opens their conversations.
    const named = this.store()?.thread(edge.child)?.title
    const reading = named && named !== read.title ? { ...read, title: named } : read
    const since = reading.working ? this.quiet.quietSince(edge.child) : undefined
    const told = since === undefined ? undefined : this.engine.quietStepOf(edge.child)
    const sharing = this.sharingOf(edge)
    if (since === undefined && !sharing) return reading
    return {
      ...reading,
      ...(since !== undefined && { quiet: { since, ...(told?.since === since && told.step && { step: told.step }), ...(told?.since === since && told.running && { running: true as const }) } }),
      ...(sharing && { sharing }),
    }
  }

  /** When a Fin last took up work, as a turn or steered into one, or was sent some that still waits: from memory, else from its journal's summary. */
  private workTaken(conversation: string, held: LiveSnapshot | undefined): number | undefined {
    if (!held) return this.deps.live.tookWorkAt(conversation)
    const actions = held.control?.actions ?? []
    const steered = actions.some(({ input }) => input.kind === "steer-queued")
      ? held.requests.flatMap((request) => request.status === "canceled" && takesWork(request) ? takenAs(request, held.requests, actions)?.at ?? [] : []) : []
    const taken = workTakenAt(held.requests)
    return steered.length ? Math.max(taken ?? 0, ...steered) : taken
  }

  /** What the Fin's Thread shows now, from whatever runs its current turn: one source at a time. */
  private liveReading(edge: ThreadParent): ChildThread {
    if (edge.placed) return this.placedReading(edge)
    const run = edge.run
    const conversation = this.askingConversation(edge.child)
    // A run Mako stopped is read from its process until that has exited (`AgentRuns.isTerminating`), whatever reads after it.
    if (run && (!run.ended || !conversation || this.runs.isTerminating(edge.child))) return this.runs.reading(edge.child) ?? { source: "followed", harness: run.harness }
    if (!conversation) return { source: "live", ...(this.engine.isLaunching(edge.op) && { starting: "launching" as const }) }
    const live = this.deps.live
    const session = live.session(conversation)
    if (!session) return { source: "live" }
    const held = live.held(conversation)
    // A request sent and not yet answered is work, before its harness says it runs; one nothing will send isn't.
    const busy = live.atWork(conversation)
    const messageHold = !busy && this.messageHold(conversation)
    const waiting = this.personWaiting(conversation) ?? (messageHold ? { for: "needs-you" as const, line: messageHold } : undefined)
    const last = lastRequest(held?.requests, (request) => request.status !== "queued" && request.status !== "held")
    // A provider reset keeps logical work pending without taking an execution place.
    const reset = !busy && !waiting ? held?.requests.find(request => request.status === "held" && request.pause !== "stop" && request.retry?.cause === "rate-limited" && request.continues?.auto) : undefined
    const resetWait = reset?.retry && `${this.deps.harnessLabel(session.harness)}'s usage limit to reset at ${resetWords(reset.retry.until ?? reset.retry.at, this.now())}`
    const signedInWait = !busy && !waiting && held && signInResuming(signInPause(held.requests), held.requests)
      ? `${this.deps.harnessLabel(session.harness)} to resume after sign-in when an execution place opens` : undefined
    // A turn that ended on its own Fins' work or its move is still at work, on that.
    const ownerWait = !busy && !waiting && held && nextInLine(held.requests, session.status === "failed")?.ownerCheck
      ? "your account" : undefined
    // A command Mako runs outlives the provider turn. Its parent keeps checking in until the command wakes
    // the Fin. Read the durable wait even for a released conversation, without loading its journal.
    const armed = !busy && !waiting && !ownerWait && !resetWait && !signedInWait && edge.closedAt === undefined && (held?.turnWait || this.index.latest.get(edge.child)?.status === "progress")
      ? this.store()?.armedTurnWaitOf(conversation) : undefined
    const command = armed?.items.some(item => item.kind === "process" && !armed.met[turnWaitItemKey(item)])
      ? armed.description : undefined
    const waits = ownerWait || resetWait || signedInWait || command || (!busy && !waiting && last?.status === "completed" ? this.waitsOn(edge.child, conversation) : undefined)
    const working = busy || waits !== undefined
    const workSince = command ? armed?.createdAt : waits ? held?.activityAt : last && (last.dispatchedAt ?? last.createdAt)
    const tookWorkAt = this.workTaken(conversation, held)
    const thread = this.store()?.thread(edge.child)
    const title = thread?.title ?? session.title
    // A reading is taken of every Fin there is, on every look: it holds to what memory has, and never reads a journal in.
    const settings = held ? settingsIn(held) : session.settings
    const model = settings?.model
    const catalog = this.deps.catalogOf?.(session.harness)
    // The catalog held newest may be another folder's, which doesn't list a model only this Fin's project does: its
    // words as its own folder's catalog said them when its model was decided stand in while it runs on that model.
    const runsOn = (catalog && finTuningWords(catalog, settings)) || (model && edge.tuned?.model === model ? edge.tuned.words : undefined)
    return {
      source: "live",
      conversation,
      // The newest Session or an older one with a question can own this journal. Both arrays use membership order.
      session: thread?.sessions[this.index.sessionsOf(edge.child).findIndex((journals) => journals.includes(conversation))],
      ...(session.nativeId && { nativeId: session.nativeId }),
      ...(session.nativePath && { path: session.nativePath }),
      ...(title && { title }),
      harness: session.harness,
      ...(model && { model }),
      ...(runsOn && { runsOn }),
      ...((session.status === "starting" || this.engine.isLaunching(edge.op)) && { starting: "launching" as const }),
      ...(working && { working }),
      ...(working && workSince !== undefined && { workSince }),
      ...(working && last && { workInputs: inputsOf(last.id, held?.control?.actions) }),
      ...(waits ? { step: ownerWait ? "Waiting to hear from your account" : command ?? `Waiting for ${waits}`, awaiting: waits } : working && held && { step: lastStep(held.blocks.slice(-24), session.harness) }),
      ...(waiting && { waiting: this.waitingOf(edge, waiting.line, live.pendingAsk(conversation)) }),
      ...(!working && last?.status === "failed" && { ended: { outcome: "failed" as const, ...(last.error && { reason: last.error }), at: turnFailedAt(last, held?.activityAt, edge.createdAt) } }),
      ...(!working && last?.status === "interrupted" && last.interruption?.reason === "stopped" && { ended: { outcome: "stopped" as const, at: last.interruption.at } }),
      ...(tookWorkAt !== undefined && { tookWorkAt }),
      startedAt: edge.createdAt,
      ...(held?.activityAt && { updatedAt: held.activityAt }),
    }
  }

  /**
   * A Fin placed elsewhere, read from what this device keeps of it (`Placed.working`): at work from its start, and
   * from each message and answer of its Apex's that reached it, until its device says it isn't. Its device's word
   * comes with each notice and whenever it's asked (`agents_list`, `agents_read`, an admission, this device's return).
   */
  private placedReading(edge: ThreadParent): ChildThread {
    const latest = this.index.latest.get(edge.child)
    const working = edge.closedAt === undefined && edge.placed?.working === true
    const session = SessionIdSchema.safeParse(edge.placed?.session)
    // What it runs on as its place answered, else what its Apex asked: a record from before kept only the ask.
    const model = edge.placed?.model ?? edge.asked.model
    return {
      source: "placed",
      ...(session.success && { session: session.data }),
      ...(edge.asked.harness && { harness: edge.asked.harness }),
      ...(model && { model }),
      ...(edge.placed?.runsOn && { runsOn: edge.placed.runsOn }),
      ...(working && { working, step: `On ${edge.placed ? placeName(edge.placed.target) : "another device"}` }),
      startedAt: edge.createdAt,
      ...(latest && { updatedAt: latest.at }),
    }
  }

  /** What a Fin's harness waits on, as its state says it: whose it is (the line says why when it's the person's) and what answers it. */
  private waitingOf(edge: ThreadParent, line: string, pending: PendingAsk | undefined): NonNullable<ChildThread["waiting"]> {
    const ask = pending ? nativeAsk(pending) : undefined
    const why = this.personsBecause(edge, ask, line)
    // What waits on the person for something no answer of its Apex's gives (needs-you: its subagent waiting on them,
    // say) is theirs.
    const on = !ask ? "person" : !why ? "lead" : ask.kind === "approval" ? "approval" : "person"
    return { question: why ? `${closed(line)} ${theirsLine(ask, why)}` : line, on, ...(ask && { ask }) }
  }

  /**
   * Why a Fin's ask `line` is the person's, or undefined when it's its Apex's
   * alone: an Apex answers within its own access (a question on any, an
   * approval on full access), unless its spawn asked to hear only its result,
   * it left the ask to the person, or it hasn't answered in time.
   */
  personsBecause(edge: ThreadParent, ask: FinAsk | undefined, line: string): string | undefined {
    if (personOnly(ask)) return "only the person gives it"
    if (reportRoute(edge.asked, "blocked") !== "apex") return `${STARTED_IT} hears only ${edge.asked.wake === "never" ? "what it reads" : "its result"}`
    if (this.passed(edge, ask)) return `${STARTED_IT} left it to you`
    if (this.belowFull(edge, ask)) return `${STARTED_IT} isn't on full access`
    const escalated = this.engine.escalatedAsk(edge.child)
    return escalated?.line === line ? escalated.why : undefined
  }

  passed(edge: ThreadParent, ask: FinAsk | undefined): boolean {
    return Boolean(ask && this.index.latest.get(edge.child)?.id === passedId(edge.child, ask.id))
  }

  /** The Apex's tier when `ask` is an approval and the Apex isn't on full access, so can't answer it. */
  belowFull(edge: ThreadParent, ask: FinAsk | undefined): AccessTier | undefined {
    if (ask?.kind !== "approval") return undefined
    const parent = this.index.frontOf(edge.parent, edge.parentSession)
    // An Apex on another device answers at the access it placed the Fin with, as this device bounded it.
    const tier = edge.remote?.access ?? (parent ? this.tierOfConversation(parent) : undefined) ?? "ask"
    return tier === "full" ? undefined : tier
  }

  snapshot(edge: ThreadParent): FinSnapshot {
    this.index.sync()
    const reading = this.childReading(edge)
    return { reading, state: childState(edge, reading, this.journalOf(edge.child)) }
  }

  /** Point the parent at the destination's own account list without probing a provider during status or delivery. */
  accountRecovery(edge: ThreadParent, conversation: string): string | undefined {
    if (edge.placed || edgeStopped(edge)) return undefined
    const live = this.deps.live
    const session = live.session(conversation)
    if (session?.status !== "failed") return undefined
    const failure = session.failureEvidence?.kind ?? lastRequest(live.held(conversation)?.requests, request => request.status !== "held" && request.status !== "queued")?.failure
    if (failure !== "plan" && failure !== "permission" && failure !== "auth" && failure !== "wrong-account") return undefined
    const harness = session.harness
    // A same-harness move can leave the failed session connected until the next message.
    const pinned = live.pinnedAccount(conversation, harness)
    const ran = session.executionContext?.account
    if (!pinned || (ran?.kind === "configured" && ran.name !== pinned)) return undefined
    const check = JSON.stringify({ child: edge.child, harness })
    return `A turn failed on the pinned login. Check with agents_move ${check}. Add only account with the exact login the person chooses in this Thread. Keep the model and never replay a turn.`
  }

  stateOf(edge: ThreadParent): ChildState {
    return this.snapshot(edge).state
  }

  /** A notice of a harness ask speaks only while the ask does: the digest, state and current report share that rule. */
  latestOf(child: string): Report | undefined {
    const report = this.index.latest.get(child)
    return report?.implicit && report.status === "blocked" && !this.current({ report }) ? undefined : report
  }

  journalOf(child: string): ChildJournal {
    const latest = this.latestOf(child)
    const store = this.store()
    const kept = (latest ? store?.answerOf(latest.id) : undefined) ?? this.index.answersHeld.get(child)
    const aside = latest ? store?.asideOf(latest.id) : undefined
    const asides = store?.asidesOf(child).filter((each) => each.person).slice(-SET_ASIDE_LIMIT)
      .map((each): SetAsideAsk => ({ question: each.question, words: asideWords(each.why), at: each.at, ask: each.asked }))
    return { ...(latest && { latest }), ...(kept && { answered: { by: kept.by, answer: kept.answer, ask: kept.ask, request: kept.request, at: kept.at, ...(kept.op === kept.request && { routine: true as const }), ...(kept.delivered && { delivered: true as const }) } }), ...(aside && { aside }), ...(asides?.length && { asides }) }
  }

  /** The owner, active binding and dispatched turn fence work that can cross a replacement. Queuing a note changes none of them. */
  attemptOf(edge: ThreadParent): string {
    const conversation = this.index.conversationOf(edge.child)
    const held = conversation && this.deps.live.held(conversation)
    let turn: string | undefined
    if (held) {
      for (let i = held.requests.length - 1; i >= 0; i--) {
        const request = held.requests[i]
        if (request.status === "queued" || request.status === "held" || request.status === "canceled") continue
        turn = request.id
        break
      }
    }
    return namedUuid(JSON.stringify([this.generation, edge.op, edge.createdAt, edge.child, edge.parent, edge.parentSession, edge.placed?.epoch, edge.resumed?.at,
      conversation, conversation && this.deps.live.stopMark(conversation), held && held.control?.activeBindingId, turn]))
  }

  /**
   * Whether a Fin's quiet means anything: it reads as working on Mako's live driver, by the same `atWork` its row reads,
   * and waits on nothing that explains a pause (the person's answer, its own Fins, its move, a usage limit). A Fin
   * placed elsewhere or run by a process Mako follows is its own host's or process's to watch.
   */
  quietWorking(child: string): boolean {
    const edge = this.store()?.edges().of(child)
    if (!edge || edge.closedAt !== undefined || edge.placed || (edge.run && !edge.run.ended)) return false
    const conversation = this.askingConversation(child)
    if (!conversation || !this.deps.live.atWork(conversation)) return false
    if (this.personWaiting(conversation) !== undefined || this.messageHold(conversation)) return false
    const reading = this.childReading(edge)
    // One whose last word handed its Apex a wait on someone else is waiting, not quiet.
    return reading.working === true && reading.awaiting === undefined && reading.waiting === undefined && !this.index.latest.get(child)?.awaits
  }

  /**
   * The Apex two colliding Threads share while both are open, and which of them are its Fins: the one that leads the
   * other (`fin` alone), or the parent of both. Undefined once either Fin was stopped or closed.
   */
  sharedApex(a: string, b: string): { apex: string; fin: ThreadParent; other?: ThreadParent } | undefined {
    const edges = this.store()?.edges()
    const [one, other] = [edges?.of(a), edges?.of(b)]
    const open = (edge: ThreadParent) => edge.closedAt === undefined
    if (one?.parent === b) return open(one) ? { apex: b, fin: one } : undefined
    if (other?.parent === a) return open(other) ? { apex: a, fin: other } : undefined
    return one && other && one.parent === other.parent && open(one) && open(other) ? { apex: one.parent, fin: one, other } : undefined
  }

  /** What a Fin's row says of the newest pair it's in whose other Thread is still open (`sharingWords`). */
  private sharingOf(edge: ThreadParent): string | undefined {
    const pairs = this.collisions.of(edge.child)
    for (let index = pairs.length - 1; index >= 0; index -= 1) {
      const pair = pairs[index]
      const mate = pair.a === edge.child ? pair.b : pair.a
      if (!this.sharedApex(edge.child, mate)) continue
      const named = mate === edge.parent ? undefined : this.store()?.edges().of(mate)?.name
      return sharingWords({ ...(named && { with: named }), files: pair.files.slice(-1), more: pair.files.length - 1 })
    }
    return undefined
  }

  /** Seconds since a Fin last did anything (`idleFor`): its transcript's last activity, else its last report or end. */
  idleOf(edge: ThreadParent, state: ChildState, reading: ChildThread): number | undefined {
    const at = reading.updatedAt ?? this.index.latest.get(edge.child)?.at ?? reading.ended?.at ?? edge.closedAt ?? edge.createdAt
    return idleFor(state, at, this.now())
  }

  tierOf(apex: Apex): AccessTier {
    if (apex.away) return apex.away.access
    return (apex.conversation ? this.tierOfConversation(apex.conversation) : undefined) ?? "ask"
  }

  tierOfConversation(conversation: string): AccessTier | undefined {
    return sessionAccessTier(this.deps.live.session(conversation))
  }

  /** Whether a turn runs in it, or a message is on its way to its harness: nothing moves under either. */
  inTurn(conversation: string): boolean {
    const status = this.deps.live.session(conversation)?.status
    return status === "running" || status === "starting" || Boolean(this.deps.live.held(conversation)?.requests.some((request) => request.status === "dispatching"))
  }

  /**
   * Whether a Fin holds a place: by its run's own life, never by how it reads. From its launch until its harness has
   * finished, or finished cancelling, it holds one; a Fin shown stopped whose turn is still being cancelled still does.
   * One only waiting for its own Fins or its move, or on a question, holds none, or its Fins would wait for it.
   */
  occupies(edge: ThreadParent): boolean {
    if (this.engine.isLaunching(edge.op)) return true
    // Closed as finished, it holds no place: nothing ran there as it closed, and what next reaches it opens it first.
    if (closedFinished(edge)) return false
    // The same answer `childReading` gives, without building what a Fin shows: the room watch, every admission and
    // every report ask it of each edge there is (260 on the person's Mac on 2026-11-12), and building each one's step,
    // model and title held the host's loop for hundreds of milliseconds at a time.
    if (edge.placed) return this.placedReading(edge).working === true
    const run = edge.run
    const conversation = this.askingConversation(edge.child)
    if (run && (!run.ended || !conversation || this.runs.isTerminating(edge.child))) {
      const reading = this.runs.reading(edge.child)
      return Boolean(reading?.starting) || (reading?.working === true && reading.awaiting === undefined && reading.waiting === undefined)
    }
    if (!conversation) return false
    const session = this.deps.live.session(conversation)
    if (!session) return false
    if (session.status === "starting") return true
    // Not at work, it reads as working only while it waits on its own Fins or its move, which holds no place.
    return this.deps.live.atWork(conversation) && this.personWaiting(conversation) === undefined
  }

  ready(conversation: string): ParentReady {
    const session = this.deps.live.session(conversation)
    if (!session) return "gone"
    // A stopped Fin hears its own Fins' news once it's resumed (`reopen`), not as turns of a Fin its Apex paused.
    const child = this.index.childOfConversation(conversation)
    // One closed as finished isn't paused: news of its own Fins goes to it, and opens it again as its harness takes it.
    if (child && edgeStopped(this.store()?.edges().of(child))) return "paused"
    if (!this.deps.live.atWork(conversation)) return "idle"
    return this.deps.live.steersAtStep(conversation) ? "steer" : "queue"
  }

  /**
   * The conversation a Fin's standing is read from: of its Thread's Sessions, the newest one whose harness asks (an
   * approval or a question, which an answer reaches), else the newest otherwise waiting on the person (needs-you, by
   * `personWaiting`), else its newest (`conversationOf`). A Fin read its newest Session alone, so an approval in an older
   * tab, beside a newer one left idle, was never its Apex's or the person's to see. What waits is held in memory
   * (`waitingOn`, `workOf`), so nothing is read in to find it.
   */
  askingConversation(thread: string): string | undefined {
    return this.answeringConversation(thread) ?? this.index.newestOf(thread, (conversation) => this.personWaiting(conversation) !== undefined) ?? this.index.conversationOf(thread)
  }

  /**
   * The conversation a Fin's harness's own ask waits in for its answer (`request`, or any): the newest of its Thread's
   * Sessions holding one. What only waits on the person (needs-you) holds none, so it never hides an older one's ask.
   */
  answeringConversation(thread: string, request?: string): string | undefined {
    return this.index.newestOf(thread, (conversation) => {
      const pending = this.deps.live.pendingAsk(conversation)
      return pending !== undefined && (request === undefined || pending.request === request)
    })
  }

  /** What a conversation waits on the person for, by the rule its row says it with (`personWaiting`). */
  personWaiting(conversation: string): Waiting | undefined {
    return personWaiting(this.deps.live.waitingOn(conversation), this.deps.live.workOf(conversation)?.status)
  }

  /** A person's hold ahead of unsent work: a saved message is not a turn, nor the Fin's old completed task. */
  messageHold(conversation: string): string | undefined {
    const requests = this.deps.live.held(conversation)?.requests ?? []
    const signIn = signInPause(requests)
    const resuming = signInResuming(signIn, requests)
    // The accepted cut itself is pending work even when no later message was queued.
    if (signIn && !resuming) {
      if (signIn.hold.ready) return "its work is paused. Resume it in its Thread when you want it to continue."
      return signIn.hold.verification !== undefined && !requests.some(request => request.signIn && request.pause === "stop")
        ? "its account is signed out. Sign in once in Settings; held work resumes automatically."
        : "its account is signed out. Sign in and Resume in its Thread."
    }
    for (const request of requests) {
      if (request.status === "queued") return undefined
      const hold = holdOf(request)
      if (!hold || !keepsLine(hold)) continue
      if (hold.kind === "edit") return "a message is paused for editing. Resume it in its Thread."
      if (hold.kind === "sign-in" && resuming) return undefined
      if (hold.kind === "paused") return "a message is paused. Resume it in its Thread."
      return undefined
    }
    return undefined
  }
}
