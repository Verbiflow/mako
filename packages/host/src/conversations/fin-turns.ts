import { hostLog } from "../base/host-log.js"
import { othersOnly, type Report, type ThreadParent, edgeStopped } from "../contracts/agents.js"
import { capitalized, isBrief, FIN_REPORT_ASK, FIN_STOP_ASK } from "../contracts/children.js"
import type { FinRestarts } from "./fin-restarts.js"
import { HELD_WORK_CEILING_MS, pendingWake, providerHolds, staleWork, WAKE_GRACE_MS } from "../contracts/background-work.js"
import type { LiveRequest } from "../contracts/live-conversations.js"
import { ThreadIdSchema } from "../contracts/thread-identity.js"
import { takesWork } from "../contracts/turn-continuation.js"
import type { ThreadStore } from "../threads/index.js"
import type { RunEnd } from "./agent-runs.js"
import type { AgentWakes } from "./agent-wakes.js"
import { namedUuid } from "./cloud-moves.js"
import type { TurnReply } from "./live-goals.js"
import { waitedPull } from "./agent-pull-waits.js"
import type { LimitMoves } from "./limit-moves.js"
import type { AgentsDeps } from "./agent-deps.js"
import { hasReportTool, isTurnWaitNote, takenAs, TURN_WAIT_ACTOR } from "./fin-requests.js"
import { CUT_OPTIONS, cutReportId } from "./fin-asks.js"
import { firstLine } from "./fin-words.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import type { FinRows } from "./fin-rows.js"
import type { StartQueue } from "./start-queue.js"
import type { FinDeliveries } from "./fin-deliveries.js"
import type { FinReports } from "./fin-reports.js"
import type { FinQuestions } from "./fin-questions.js"

function unfinishedSummary(words: string): string {
  const last = firstLine(words).slice(0, 240)
  const head = `Nothing it waits on will wake it.${last ? ` Its last words: "${last}"` : ""}`
  return (words.trim() && words.trim() !== last ? `${head}\n\n${words.trim()}` : head).slice(0, 16_000)
}

/** The ID of Mako's ask to report after the turn `request` began (`askToReport`): one per turn, the same after a restart. */
function reportAskId(request: string): string {
  return namedUuid(`report-ask\n${request}`)
}

/** What `FinTurns` asks of the parts of the engine built on it. */
interface FinTurnsEngine {
  watchCut(conversation: string): void
}

/** What `FinTurns` is built on. */
interface FinTurnsParts {
  deps: Pick<AgentsDeps, "archived" | "harnessLabel" | "live" | "movePending" | "readPull" | "reportAsks" | "toolsListed" | "wakeGraceMs">
  store: () => ThreadStore | undefined
  now: () => number
  later: (ms: number, run: () => void) => () => void
  generation: number
  wakes: AgentWakes
  limitMoves: LimitMoves
  restarts: FinRestarts
  index: FinIndex
  states: FinStates
  rows: FinRows
  queue: StartQueue
  deliveries: FinDeliveries
  reports: FinReports
  questions: FinQuestions
  engine: FinTurnsEngine
}

/** What a Fin's turn ending means: its reply is its report, or it waits on work that goes on, or it's asked for one. */
export class FinTurns {
  private readonly deps: FinTurnsParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly later: (ms: number, run: () => void) => () => void
  private readonly generation: number
  private readonly wakes: AgentWakes
  private readonly limitMoves: LimitMoves
  private readonly restarts: FinRestarts
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly rows: FinRows
  private readonly queue: StartQueue
  private readonly deliveries: FinDeliveries
  private readonly reports: FinReports
  private readonly questions: FinQuestions
  private readonly engine: FinTurnsEngine
  /**
   * Fins whose turn ended while their own work went on, with that turn: its reply is their report once nothing is left.
   * `work` names what their harness held then (`pendingWake`), so a process that ends with it still pending is said;
   * `woke`, that its harness started a turn of its own since, on that work; `quiet`, when that work was first seen
   * ended with no such turn yet (`WAKE_GRACE_MS`). `move` is who waited on its move into its worktree, if one was to go.
   */
  private readonly awaiting = new Map<string, { conversation: string; request: string; work?: string; woke?: true; quiet?: number; move?: "agent" | "person" }>()
  /** By Fin, what cancels the timer that looks again once its held work's end has had `WAKE_GRACE_MS` to wake it. */
  private readonly graces = new Map<string, () => void>()
  /** The turns whose harness asked its Fin to report before they ended (`finStop`): their end is the report, never asked again. */
  private readonly stopAsked = new Set<string>()
  /** By Fin, what cancels the timer that looks at its held work's end again past `HELD_WORK_CEILING_MS`: one at a time. */
  private readonly ceilings = new Map<string, () => void>()

  constructor(parts: FinTurnsParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.later = parts.later
    this.generation = parts.generation
    this.wakes = parts.wakes
    this.limitMoves = parts.limitMoves
    this.restarts = parts.restarts
    this.index = parts.index
    this.states = parts.states
    this.rows = parts.rows
    this.queue = parts.queue
    this.deliveries = parts.deliveries
    this.reports = parts.reports
    this.questions = parts.questions
    this.engine = parts.engine
  }

  /** A Fin no longer waits on what its turn ended on: its entry goes, and the timer that would look at it again. */
  private stopAwaiting(child: string): void {
    this.awaiting.delete(child)
    this.ceilings.get(child)?.()
    this.ceilings.delete(child)
    this.graces.get(child)?.()
    this.graces.delete(child)
  }

  /**
   * A Fin whose last turn ended under a host that stopped before its Apex heard so: what it waited on (its own Fins, its
   * move, a command it left running) was in that host's memory. That end is read again: it waits on what still goes on,
   * else it's reported, by its reply alone, as a start asks nobody for a turn.
   */
  endUnsaid(edge: ThreadParent, conversation: string, last: Report | undefined): void {
    // A progress report can come after dispatch and before the host loses the work that held this turn open.
    // Read that turn again. turnReported checks whether its wait survived and respects explicit results.
    const since = Math.max(last?.status === "progress" && !last.implicit ? 0 : last?.at ?? 0, edge.createdAt)
    const held = this.deps.live.held(conversation)
    const requests = (held ?? ((this.deps.live.tookWorkAt(conversation) ?? 0) > since ? this.deps.live.snapshot(conversation) : undefined))?.requests
    if (!requests || this.restarts.has(conversation) || this.deps.live.atWork(conversation) || this.deps.archived?.(conversation)) return
    // An informational turn can finish while the preceding turn's background work is still pending.
    const newest = requests.filter(request => request.status !== "canceled" && !(request.notification && request.status === "completed")).at(-1)
    if (!newest || (newest.status !== "completed" && newest.status !== "failed") || newest.signIn || !takesWork(newest)) return
    if ((newest.dispatchedAt ?? newest.createdAt ?? 0) <= since) return
    // A later message its harness never took was refused where it was sent, and its last report still stands.
    if (last && newest.status === "failed" && newest.dispatchedAt === undefined) return
    // Stop waiting deliberately left this turn without a result. Only a later turn can resume it.
    if (last?.status === "progress" && this.store()?.stoppedWaitingFrom(conversation, newest.id)) return
    this.stopAsked.add(newest.id)
    this.turnEnded(edge, conversation, newest.id)
  }

  /**
   * A Fin whose harness couldn't start, for its brief or a message already queued: the message fails before any turn
   * began, so no turn's end says so (`settled`), and its Apex would hear nothing. That failure is its end. One that goes
   * again by itself, or waits for a sign-in or its folder, isn't failed, and one whose sender waits on the reopening is
   * refused there instead (`reopening`). Reported once, under the message's own ID.
   */
  startFailed(edge: ThreadParent, conversation: string): void {
    if (edge.placed || this.deps.live.session(conversation)?.status !== "failed" || this.deps.live.atWork(conversation) || this.deps.live.switching(conversation)) return
    const newest = this.deps.live.held(conversation)?.requests.filter((request) => request.status !== "canceled").at(-1)
    if (newest?.status !== "failed" || newest.nativeDelivery?.evidence.kind !== "not-accepted" || this.deliveries.reopensFor(newest.id)) return
    // From before it was a Fin (a Thread taken since), or already behind a later report.
    if (!isBrief(newest.text) && (newest.createdAt ?? 0) < edge.createdAt) return
    if ((this.index.latest.get(edge.child)?.at ?? -1) >= (newest.createdAt ?? 0)) return
    this.turnEnded(edge, conversation, newest.id)
  }

  /** A Fin's turn ended: its end, once, as its last report, unless it reported since the turn began or it goes on elsewhere. */
  turnEnded(edge: ThreadParent, conversation: string, request: string): void {
    const reply = this.deps.live.turnReply(conversation, request)
    const ended = reply?.request
    if (!ended || (ended.status !== "completed" && ended.status !== "failed" && ended.status !== "interrupted")) return
    // A turn cut short continues, by Mako's continuation or the next host's (`LeftTurn.always`), or its Apex hears it didn't.
    if (ended.signIn) {
      this.stopAwaiting(edge.child)
      return this.rows.childMoved(edge, false)
    }
    if (ended.status === "interrupted" && ended.interruption?.reason !== "stopped") return this.engine.watchCut(conversation)
    this.limitMoves.limitMove(edge, conversation, ended)
    if (this.deps.live.snapshot(conversation)?.requests.some(request => request.status === "held" && request.retry?.cause === "rate-limited" && request.continues?.auto && request.continues.requestId === ended.id)) {
      this.stopAwaiting(edge.child)
      return this.rows.childMoved(edge, false)
    }
    if (ended.status === "completed" && this.store()!.finTurn(edge.child)) this.store()!.clearFinTurn(edge.child)
    this.turnReported(edge, conversation, request, ended, reply)
  }

  /** A queued message continues the work only if the host can dispatch it. */
  private followUp(conversation: string, ended: string): "running" | "queued" | "held" | undefined {
    const requests = this.deps.live.snapshot(conversation)?.requests ?? []
    const after = requests.findIndex(({ id }) => id === ended)
    if (after < 0) return undefined
    // A no-reply notification has no result of its own, so it cannot take over unfinished work.
    const next = requests.slice(after + 1).find(request =>
      !request.notification && (request.status === "dispatching" || request.status === "queued" || request.status === "held"))
    if (!next) return undefined
    if (next.status === "held" || next.pause !== undefined) return "held"
    return next.status === "dispatching" || this.deps.live.atWork(conversation) ? "running" : "queued"
  }

  /** The end of a Fin's turn as its report: what `turnEnded` writes once nothing more goes on in it. */
  private turnReported(edge: ThreadParent, conversation: string, request: string, ended: LiveRequest, reply: TurnReply, ask = true): void {
    const store = this.store()!
    // A turn Mako's ask to report started is read with the turn it asked about: what either said counts, and that turn's
    // words are its reply (`reportAskOf`). Its end is the report: nobody asks twice.
    const asked = this.reportAskOf(conversation, ended)
    const from = asked ?? ended
    if (this.stopAsked.delete(ended.id)) ask = false
    // What it said this turn stands, unless its last word was progress on nothing that will wake it: then the turn's end
    // is said, and its Apex hears it. A Fin that said "ready for your review" as progress and ended its turn woke nobody
    // (loop-holds on #810, 2026-11-15).
    const said = this.saidIn(edge, conversation, from)
    // A turn that armed a wake paused here. Its text may be a promise or empty. Neither is a result for
    // dependents, even if the wake fired and queued its note before the turn ended.
    const wait = ended.status === "completed" && (!said || said.status === "progress") ? store.turnWaitFrom(conversation, request) : undefined
    if (wait) {
      if (said) return this.rows.childMoved(edge, false)
      return void this.reports.keepReport(edge, {
        id: `report:${edge.child}:${request}`,
        child: ThreadIdSchema.parse(edge.child),
        status: "progress",
        summary: wait.description,
        implicit: true,
        ownerGeneration: this.generation,
        at: this.now(),
      })
    }
    // Acknowledging a direct note or a single answer does not finish the work behind a timer or
    // another unanswered blocking question. An explicit result still stands.
    if (ended.status === "completed" && !said && from.preserveQuestions) {
      const waiting = store.armedTurnWaitOf(conversation)?.originRequest || this.questions.pendingReports(edge).some(report => report.status === "blocked" || report.status === "needs-input")
      if (waiting) return this.rows.childMoved(edge, false)
    }
    // A result or a question said this turn stands. So does progress on what will wake it.
    if (said && !this.progressLeftUnwatched(said, conversation)) return this.rows.childMoved(edge, false)
    const waits = ended.status === "completed" ? this.states.waitsOn(edge.child, conversation) : undefined
    if (waits) {
      const work = this.states.heldWork(conversation)
      const move = this.deps.movePending?.(conversation)
      this.awaiting.set(edge.child, { conversation, request, ...(work && { work }), ...(move && { move }) })
      // Work nothing says the end of is believed for `HELD_WORK_CEILING_MS`: past it, its end is looked at again.
      this.ceilings.get(edge.child)?.()
      this.ceilings.delete(edge.child)
      if (work) this.ceilings.set(edge.child, this.later(HELD_WORK_CEILING_MS + 1_000, () => {
        this.ceilings.delete(edge.child)
        const now = this.store()?.edges().of(edge.child)
        if (now && this.awaiting.get(edge.child)?.request === request) this.checkAwaiting(now)
      }))
      hostLog("agents", "turn ended waiting", { op: edge.op, child: edge.child, on: waits })
      return this.rows.childMoved(edge, false)
    }
    this.stopAwaiting(edge.child)
    // Its word on where it stands: what it said this turn, else, for a turn Mako's own note started (a pull request's
    // outcome, a wait that fired), the progress it said before that and hasn't followed with a result. fin-models, woken
    // by #868's failed check, pushed a fix and ended its turn saying it would report when CI settled (2026-11-16): the
    // wait had fired, nothing watched the new run, and its end was written "done".
    const latest = store.reportsOf(edge.child).at(-1)
    const woken = from.actor?.kind === "service"
    const word = said ?? (woken && latest && !latest.implicit && latest.status === "progress" ? latest : undefined)
    // The turn it was asked about leads: a turn that only answered the ask adds nothing its Apex needs.
    const text = (asked ? this.deps.live.turnReply(conversation, asked.id)?.text.trim() ?? "" : "") || reply.text.trim() || (said && ended.status === "completed" ? said.summary.trim() : "")
    if (ended.status === "completed" && ended.notification) return this.rows.childMoved(edge, false)
    // A follow-up takes over even when this turn gave only a reply. Announcing an end in between
    // can prompt the sender to start the same work again.
    const followUp = ended.status === "failed" ? undefined : this.followUp(conversation, ended.id)
    if (followUp === "running") return this.rows.childMoved(edge, false)
    // Before its end is written for it, the Fin is asked once to report: its harness asked already where it asks before
    // a turn ends (`finStop`), else Mako's note does, as its next turn.
    if (ask && this.deps.reportAsks !== false && ended.status === "completed" && !asked && this.askToReport(edge, conversation, ended)) return
    // A started Fin owes a report even if the tool wasn't listed. Threads brought into the
    // Shiver can still answer the person directly or run without reporting tools. Keep the
    // reply-only contract for callers that explicitly disabled report requests.
    const expectsReport = this.deps.reportAsks !== false && (edge.origin === "started" || this.asksReport(edge, conversation, from))
    const progress = word?.status === "progress" && (said !== undefined || reply.text.trim() !== "")
    if (ended.status === "completed" && (progress || (expectsReport && text))) {
      const reason = followUp ? `A follow-up is ${followUp}. Check its delivery before sending more work.` : "No report. Completion unconfirmed. Check existing work before resuming."
      return void this.reports.keepReport(edge, {
        id: `report:${edge.child}:${request}`,
        child: ThreadIdSchema.parse(edge.child),
        status: "failed",
        unfinished: true,
        summary: progress && !followUp ? unfinishedSummary(text || word.summary) : `${reason}\n\n${text}`.slice(0, 16_000),
        ...(word?.artifacts?.length && { artifacts: word.artifacts }),
        implicit: true,
        ownerGeneration: this.generation,
        at: this.now(),
      })
    }
    const done = ended.status === "completed" && text.length > 0
    this.reports.keepReport(edge, {
      id: `report:${edge.child}:${request}`,
      child: ThreadIdSchema.parse(edge.child),
      status: done ? "done" : "failed",
      summary: (ended.error || text || (ended.status === "completed" ? "Its turn ended without reporting a result." : "Its turn ended before it finished.")).slice(0, 16_000),
      // What its progress said it waits on that nothing here watches (the person, other words) is why it stopped.
      ...(said?.waitingOn?.length && { waitingOn: said.waitingOn }),
      ...(said?.artifacts?.length && { artifacts: said.artifacts }),
      implicit: true,
      ownerGeneration: this.generation,
      at: this.now(),
    })
  }

  /**
   * The Fin's own last report on what a turn took up: made since the turn began, not since its message was sent, which
   * may have waited behind a turn that ended on an earlier result, and since the last message steered into it.
   */
  private saidIn(edge: ThreadParent, conversation: string, turn: LiveRequest): Report | undefined {
    const snapshot = this.deps.live.held(conversation) ?? this.deps.live.snapshot(conversation)
    const steered = (snapshot?.requests ?? []).flatMap((request) => {
      if (request.status !== "canceled" || !takesWork(request)) return []
      const taken = takenAs(request, snapshot!.requests, snapshot!.control?.actions ?? [])
      return taken?.into === turn.id ? [taken.at] : []
    })
    const since = Math.max(turn.dispatchedAt ?? turn.createdAt ?? 0, ...steered)
    return this.store()!.reportsOf(edge.child, since - 1).filter((report) => !report.implicit).at(-1)
  }

  /**
   * Whether `request` is Mako's ask to report (`askToReport`) and the Fin has since said a result or a question (from a
   * shell, or while the ask waited): an ask held across a restart, or behind other work, is moot then, and its handoff
   * drops it. Progress answers nothing: the ask was made because the progress it had said was all it said.
   */
  reportAskAnswered(conversation: string, request: Pick<LiveRequest, "id" | "actor">): boolean {
    const child = this.index.childOfConversation(conversation)
    if (!child || !this.reportAskOf(conversation, request)) return false
    const asked = ((this.deps.live.held(conversation) ?? this.deps.live.snapshot(conversation))?.requests ?? []).find((each) => each.id === request.id)
    if (asked?.createdAt === undefined) return false
    return (this.store()?.reportsOf(child, asked.createdAt - 1) ?? []).some((report) => !report.implicit && report.status !== "progress")
  }

  /**
   * Asks a Fin whose completed turn left no report that stands, and nothing that wakes it, to report: Mako's note
   * (`FIN_REPORT_ASK`), once, under an ID of that turn's own (`reportAskId`), queued as its next turn in the same step
   * as the turn's end, so it never reads as finished between them, a restart keeps it and a repeat joins it. Its end is
   * the report then. False when it isn't asked, and its end is written now: a wait the turn armed, which wakes it, a
   * message already waiting to be its next turn, or a conversation archived or gone from this host.
   */
  private askToReport(edge: ThreadParent, conversation: string, ended: LiveRequest): boolean {
    if (!this.asksReport(edge, conversation, ended)) return false
    if (this.store()!.armedTurnWaits().some((wait) => wait.conversation === conversation)) return false
    // A message already waiting for it is its next turn, which has its own end: an ask would only queue behind it.
    if ((this.deps.live.held(conversation)?.requests ?? []).some((each) => each.status === "queued" || each.status === "held")) return false
    const id = reportAskId(ended.id)
    if (this.deps.live.held(conversation)?.requests.some((each) => each.id === id)) return true
    if (this.deps.archived?.(conversation) || !this.deps.live.session(conversation)) return false
    // Queued here, in the same step as the turn's end, so the Fin never reads as finished between the two.
    this.deps.live.submit(conversation, id, FIN_REPORT_ASK, [], undefined, undefined, undefined, TURN_WAIT_ACTOR)
    hostLog("agents", "fin asked to report", { op: edge.op, child: edge.child, request: ended.id, by: "note" })
    this.rows.childMoved(edge, false)
    return true
  }

  /**
   * Whether a Fin's turn may be asked to report: its agent has `agents_report` to call (`hasReportTool`), and the turn
   * isn't the person's own in a Thread that was theirs before it joined its Apex (gathered, linked or opened beside a
   * Fin): that turn answers the person. Unasked, the turn's end is its report, and its Apex hears it as it hears any.
   */
  private asksReport(edge: ThreadParent, conversation: string, turn: LiveRequest): boolean {
    if (!hasReportTool(this.deps, conversation)) return false
    return !(turn.actor?.kind === "person" && (edge.origin === "attached" || edge.origin === "linked"))
  }

  /** The turn a turn of Mako's ask to report asked about (`askToReport`), or undefined for any other turn. */
  private reportAskOf(conversation: string, ended: Pick<LiveRequest, "id" | "actor">): LiveRequest | undefined {
    if (!isTurnWaitNote(ended)) return undefined
    const requests = (this.deps.live.held(conversation) ?? this.deps.live.snapshot(conversation))?.requests ?? []
    return requests.find((each) => each.id !== ended.id && reportAskId(each.id) === ended.id)
  }

  /**
   * A Fin's harness asks before its turn ends whether it may (Claude Code's Stop hook): the words that send it back to
   * report (`FIN_STOP_ASK`), once a turn, when the turn so far holds no report that stands and nothing wakes it, as
   * `turnReported` reads them. Undefined lets the turn end: not a Fin, stopped, placed, a turn of a notification, one
   * asked already, one never to be asked (`asksReport`), a report that stands, or work, a wait or a digest that wakes
   * it. Its end is then its report, never asked again by Mako's note.
   */
  finStop(conversation: string): string | undefined {
    const store = this.store()
    const child = this.index.childOfConversation(conversation)
    const edge = child ? store?.edges().of(child) : undefined
    if (this.deps.reportAsks === false || !store || !edge || edgeStopped(edge) || edge.placed) return undefined
    const running = ((this.deps.live.held(conversation) ?? this.deps.live.snapshot(conversation))?.requests ?? []).filter((request) => request.status === "dispatching").at(-1)
    if (!running || running.notification || this.stopAsked.has(running.id) || this.reportAskOf(conversation, running) || !this.asksReport(edge, conversation, running)) return undefined
    const said = this.saidIn(edge, conversation, running)
    if (said && !this.progressLeftUnwatched(said, conversation)) return undefined
    if (this.states.waitsOn(edge.child, conversation) || store.turnWaitFrom(conversation, running.id) || store.armedTurnWaitOf(conversation)) return undefined
    // Asked as its turn ends, the session still reads as running: what its harness holds is read as at the turn's end.
    const held = this.deps.live.held(conversation)
    if (held && pendingWake({ ...held.session, status: "ready" }, held.nativeAgents, this.now())) return undefined
    this.stopAsked.add(running.id)
    hostLog("agents", "fin asked to report", { op: edge.op, child: edge.child, request: running.id, by: "stop" })
    return FIN_STOP_ASK
  }

  /**
   * Whether a report made in a turn leaves its end unheard: progress that hands nothing on and names no wait something
   * will end. A pull request the watch reads, a wait the turn armed (`turn_waits`) or a Fin of its own at work wakes it
   * again, so that progress stays quiet; a wait on the person or in other words wakes nothing, so its Apex hears it.
   */
  private progressLeftUnwatched(report: Report, conversation: string): boolean {
    // One that handed work on or first named a wait on someone else woke its Apex already: its turn's end says nothing new.
    if (report.status !== "progress" || report.handoff || report.awaits) return false
    // Nor does one naming again, in other words or later, a wait on someone else that an earlier progress since the last
    // result or question woke its Apex for (`awaits`), when it names nothing new.
    const reports = this.store()!.reportsOf(report.child)
    let from = reports.length
    while (from > 0 && reports[from - 1].status === "progress") from -= 1
    const since = reports.slice(from)
    if (since.some((each) => each.awaits) && othersOnly(since.filter((each) => each.id !== report.id).flatMap((each) => each.waitingOn ?? []), report.waitingOn)) return false
    if (this.deps.readPull && report.waitingOn?.some((item) => waitedPull(item) !== undefined)) return false
    return !this.store()!.armedTurnWaits().some((wait) => wait.conversation === conversation)
  }

  /** Whether a Fin's end waits on work of its own that goes on. */
  awaits(child: string): boolean {
    return this.awaiting.has(child)
  }

  /** The snapshot of a Fin whose turn ended on its harness's background work moved: its harness may have started a turn on it, and its end is looked at again. */
  heldWorkMoved(edge: ThreadParent, conversation: string): void {
    const awaiting = this.awaiting.get(edge.child)
    if (!awaiting?.work) return
    if (this.deps.live.held(conversation)?.session.status === "running") awaiting.woke = true
    this.checkAwaiting(edge)
  }

  /**
   * A Fin whose turn ended waiting: once it waits on nothing, isn't at work
   * and has no digest coming, that turn's reply is its result. One its Fins'
   * reports wake reports when that turn ends instead.
   */
  checkAwaiting(edge: ThreadParent): void {
    const held = this.awaiting.get(edge.child)
    if (!held || edge.closedAt !== undefined) return
    if (this.states.ready(held.conversation) !== "idle" || this.wakes.waits(held.conversation) || this.states.waitsOn(edge.child, held.conversation)) {
      // Its work is back, or a turn runs: the wait for a wake counts again from the next end it's seen with none.
      delete held.quiet
      this.graces.get(edge.child)?.()
      this.graces.delete(edge.child)
      return
    }
    const snapshot = this.deps.live.held(held.conversation)
    const newest = snapshot?.requests.filter((request) => request.status !== "queued" && request.status !== "held" && request.status !== "canceled").at(-1)
    // Its harness says the work ended before it starts the turn that work wakes (`WAKE_GRACE_MS`): while that turn may
    // still come, with the process there to start it and nothing past the ceiling, nothing is said yet.
    if (held.work && !held.woke && newest?.id === held.request && providerHolds(snapshot?.session) && !staleWork(snapshot?.nativeAgents, this.now()).length) {
      const grace = this.deps.wakeGraceMs ?? WAKE_GRACE_MS
      held.quiet ??= this.now()
      const left = held.quiet + grace - this.now()
      if (left > 0) {
        if (!this.graces.has(edge.child)) this.graces.set(edge.child, this.later(left, () => {
          this.graces.delete(edge.child)
          const now = this.store()?.edges().of(edge.child)
          if (now && this.awaiting.get(edge.child) === held) this.checkAwaiting(now)
        }))
        return
      }
    }
    this.stopAwaiting(edge.child)
    if (held.work && newest?.id !== held.request) {
      // A turn its harness started on that work (a Monitor's event, a command settling) came after it: that turn's end
      // is its word, as `turnEnded` reads it.
      if (newest && (newest.status === "completed" || newest.status === "failed" || newest.status === "interrupted")) this.turnEnded(edge, held.conversation, newest.id)
      return
    }
    // Its harness's process ended while what it waited on still ran: that work ended with it, and nothing wakes it now.
    if (held.work && !providerHolds(snapshot?.session) && snapshot?.session.connection !== "hibernated") {
      const why = snapshot?.session.error
      this.reports.keepReport(edge, {
        id: `report:${edge.child}:${held.request}:work-ended`,
        child: ThreadIdSchema.parse(edge.child),
        status: "failed",
        summary: `Its ${this.deps.harnessLabel(snapshot!.session.harness)} process ended while it waited on ${held.work}${why ? ` (${why})` : ""}, so that work ended with it and nothing will wake it. A message resumes it.`,
        implicit: true,
        ownerGeneration: this.generation,
        at: this.now(),
      })
      return
    }
    // That work ended without its harness starting a turn on it (Claude dropped a Monitor that timed out, or one TaskStop
    // ended, saying nothing), or nothing was heard of it past the ceiling: nothing will wake it. It ended without a result.
    if (held.work && !held.woke) {
      const stale = staleWork(snapshot?.nativeAgents, this.now()).length > 0
      const why = stale
        ? `Nothing was heard of ${held.work} in ${HELD_WORK_CEILING_MS / 3_600_000} hours, so Mako no longer counts on it.`
        : `${capitalized(held.work)} ended without waking it.`
      const said = this.deps.live.turnReply(held.conversation, held.request)?.text ?? ""
      this.reports.keepReport(edge, {
        id: `report:${edge.child}:${held.request}:work-ended`,
        child: ThreadIdSchema.parse(edge.child),
        status: "failed",
        unfinished: true,
        summary: `${why} ${unfinishedSummary(said)}`.slice(0, 16_000),
        implicit: true,
        ownerGeneration: this.generation,
        at: this.now(),
      })
      return
    }
    if (held.move) return this.moveOver(edge, held)
    this.turnEnded(edge, held.conversation, held.request)
  }

  /** A move into a worktree ended, or a new one waits: a Fin whose turn ended on one that's over is looked at again. */
  moveSettled(): void {
    for (const [child, { conversation, move }] of Array.from(this.awaiting)) {
      const edge = move && !this.deps.movePending?.(conversation) ? this.store()?.edges().of(child) : undefined
      if (edge) this.checkAwaiting(edge)
    }
  }

  /**
   * A Fin whose turn ended on a move that's over now. Mako's word of how it went, or anything else sent since, is its
   * next turn, with an end of its own. With none, that turn's end is its last: its reply is its result, unless its agent
   * had asked to move and so stopped short of one. Nothing continued it then, and its Apex hears that.
   */
  private moveOver(edge: ThreadParent, held: { conversation: string; request: string; move?: "agent" | "person" }): void {
    const reply = this.deps.live.turnReply(held.conversation, held.request)
    const current = this.index.conversationOf(edge.child) ?? held.conversation
    const sent = reply?.request?.createdAt ?? 0
    const after = this.deps.live.snapshot(current)?.requests.some((request) => request.id !== held.request && request.status !== "canceled" && (request.createdAt ?? 0) > sent)
    if (after) return
    const actor = reply?.request?.actor
    const told = actor?.kind === "service" && actor.name === "workspace"
    if (held.move !== "agent" || told) return this.turnEnded(edge, held.conversation, held.request)
    this.reports.keepReport(edge, {
      id: `report:${edge.child}:${held.request}:move-ended`,
      child: ThreadIdSchema.parse(edge.child),
      status: "failed",
      unfinished: true,
      summary: `Its move into its own worktree ended and nothing sent it on; a message does. ${unfinishedSummary(reply?.text ?? "")}`.slice(0, 16_000),
      implicit: true,
      ownerGeneration: this.generation,
      at: this.now(),
    })
  }

  /** A run Mako stopped outlived its kill: its Fin's row says so (`stuckWords`), and it keeps its place. */
  runStuck(edge: ThreadParent): void {
    this.rows.childMoved(this.store()?.edges().of(edge.child) ?? edge, false)
  }

  /** A followed run ended: its end is its last report, unless it reported while it ran; held notices go to its next turn. */
  runEnded(edge: ThreadParent, ended: RunEnd): void {
    hostLog("agents", "end", { op: edge.op, child: edge.child, outcome: ended.kind })
    const run = edge.run!
    const store = this.store()
    const reported = store?.reportsOf(edge.child, run.startedAt - 1).some((report) => !report.implicit) ?? true
    // A run that ended without saying how, as one a quit, a crash or a shutdown ended does, is cut short: its Apex decides.
    if (store && !reported && ended.kind === "unknown")
      this.reports.keepReport(edge, {
        id: cutReportId(edge.child, `run:${run.startedAt}`),
        child: ThreadIdSchema.parse(edge.child),
        status: "blocked",
        summary: `Its run was cut short: ${ended.detail ?? "its process ended without saying how it went."} Mako doesn't start it again on its own; continuing it resumes its session here.`,
        question: "Its run was cut short. Continue it, give it other words, or stop it?",
        options: [...CUT_OPTIONS],
        recommended: 0,
        action: "Decide whether its cut run goes on.",
        implicit: true,
        ownerGeneration: this.generation,
        at: ended.at,
      })
    else if (store && ended.kind !== "stopped" && !reported)
      this.reports.keepReport(edge, {
        id: `report:${edge.child}:run:${run.startedAt}`,
        child: ThreadIdSchema.parse(edge.child),
        status: ended.kind === "done" ? "done" : "failed",
        summary: ended.detail ?? (ended.kind === "done" ? "It finished." : "It ended without saying how it went."),
        implicit: true,
        ownerGeneration: this.generation,
        at: ended.at,
      })
    void this.reports.release(edge)
    void this.queue.drain()
  }
}
