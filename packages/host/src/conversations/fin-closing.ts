import type { JobDemand } from "../base/host-jobs.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { errorMessage } from "../base/error-message.js"
import { type ThreadParent, closedFinished, FINISHED_CLOSE } from "../contracts/agents.js"
import type { KeyedAdmission } from "../base/keyed-admission.js"
import { pendingWake } from "../contracts/background-work.js"
import type { PendingActionThreads, ThreadStore } from "../threads/index.js"
import type { AgentRuns } from "./agent-runs.js"
import type { AgentWakes } from "./agent-wakes.js"
import type { AgentsDeps } from "./agent-deps.js"
import { parseQueued, type StartRecord } from "./queued-starts.js"
import type { FinIndex } from "./fin-index.js"
import { FINISHED_CLOSE_MS, type FinStates } from "./fin-states.js"
import type { FinRows } from "./fin-rows.js"
import type { PlacedFins } from "./placed-fins.js"
import type { AwayStarts } from "./away-starts.js"
import type { FinStarts } from "./fin-starts.js"
import type { FinDeliveries } from "./fin-deliveries.js"
import type { FinReports } from "./fin-reports.js"
import type { FinQuestions } from "./fin-questions.js"
import type { FinOwed } from "./fin-owed.js"
import type { FinTurns } from "./fin-turns.js"
import type { CutTurns } from "./cut-turns.js"

/** How often finished Fins are looked at again while one is open (`FINISHED_SWEEP_JOB`): a close may come this late. */
export const FINISHED_SWEEP_MS = 15 * 60_000

/** The job that closes finished Fins once their time has come. */
export const FINISHED_SWEEP_JOB = "close finished Fins"

/** What a pass of `closeFinished` reads once: the store, its moment, and the Threads something is pending for. */
interface FinishedFacts {
  store: ThreadStore
  now: number
  /** Threads a pending follow-up action names, as its Fin or its owner. */
  actions: PendingActionThreads
  /** Fins with a report, an answer or a pull request's outcome kept and not delivered. */
  pending: ReadonlySet<string>
  /** Fins, and starts by their op, that a queued start or an armed wait names; an Apex with a start queued. */
  awaited: ReadonlySet<string>
  /** Trees with a queued start this build can't read. */
  unread: ReadonlySet<string>
}

/** What `FinClosing` is built on. */
interface FinClosingParts {
  deps: Pick<AgentsDeps, "archived" | "jobs" | "live" | "movePending">
  store: () => ThreadStore | undefined
  now: () => number
  stopped: () => boolean
  runs: AgentRuns
  wakes: AgentWakes
  starts: KeyedAdmission<StartRecord>
  index: FinIndex
  states: FinStates
  rows: FinRows
  placed: PlacedFins
  away: AwayStarts
  finStarts: FinStarts
  deliveries: FinDeliveries
  reports: FinReports
  questions: FinQuestions
  owed: FinOwed
  turns: FinTurns
  cuts: CutTurns
}

/** Closing Fins that finished `FINISHED_CLOSE_MS` ago with nothing left open, and what keeps each of the others open. */
export class FinClosing {
  private readonly deps: FinClosingParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly stopped: () => boolean
  private readonly runs: AgentRuns
  private readonly wakes: AgentWakes
  private readonly starts: KeyedAdmission<StartRecord>
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly rows: FinRows
  private readonly placed: PlacedFins
  private readonly away: AwayStarts
  private readonly finStarts: FinStarts
  private readonly deliveries: FinDeliveries
  private readonly reports: FinReports
  private readonly questions: FinQuestions
  private readonly owed: FinOwed
  private readonly turns: FinTurns
  private readonly cuts: CutTurns
  /** The pass that closes finished Fins while it runs: one at a time, since it reads journals in between its looks. */
  private closing: Promise<string[]> | undefined
  /**
   * Finished Fins whose own conversation kept them open (`conversationHolds`), by when: not read in again for it until
   * that conversation is written (`moved`) or `FINISHED_CLOSE_MS` passed, or each pass would read the same journals.
   */
  private readonly finishedHeld = new Map<string, number>()
  /** On while an open Fin's last report says it finished: only then is there anything for the sweep to come back for. */
  private readonly finishedDemand: JobDemand
  readonly stopFinishedSweep: () => void

  constructor(parts: FinClosingParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.stopped = parts.stopped
    this.runs = parts.runs
    this.wakes = parts.wakes
    this.starts = parts.starts
    this.index = parts.index
    this.states = parts.states
    this.rows = parts.rows
    this.placed = parts.placed
    this.away = parts.away
    this.finStarts = parts.finStarts
    this.deliveries = parts.deliveries
    this.reports = parts.reports
    this.questions = parts.questions
    this.owed = parts.owed
    this.turns = parts.turns
    this.cuts = parts.cuts
    // Only while an open Fin has finished: with none, the job holds no timer (`closeFinished` turns it off again).
    this.finishedDemand = this.deps.jobs.demand("open Fins that finished")
    this.stopFinishedSweep = this.deps.jobs.every(FINISHED_SWEEP_JOB, FINISHED_SWEEP_MS, async () => { await this.closeFinished() }, { needs: [this.finishedDemand] })
  }

  /**
   * Closes every Fin that finished `FINISHED_CLOSE_MS` ago with nothing left open, and answers the Fins it closed. Until
   * this, no edge was ever closed for being finished: on 2026-11-17 the person's store held 113 open Fins, 98 of them
   * done, 61 for over a week, each in every prompt's note, every list and every start's read of its journal. Closing
   * is bookkeeping alone. The edge takes `FINISHED_CLOSE` as its reason, the Fin still reads as done or failed
   * (`childState`), and nothing is cancelled, no process is stopped, no report is written and no worktree goes here. A
   * message to it, from anyone, opens it again in the same Session (`reopen`), as a stopped Fin's does.
   *
   * A closed edge is passed over by what looks for open questions and waits, so it closes only when there are none:
   * every condition is read (`keptOpen`, `conversationHolds`) in the same step as the write, with nothing awaited
   * between. A conversation that isn't in memory is read in first, a slice at a time: only its journal says whether a
   * message still waits there.
   */
  closeFinished(): Promise<string[]> {
    this.closing ??= this.closeFinishedNow().finally(() => {
      this.closing = undefined
    })
    return this.closing
  }

  /** A Fin's conversation was written, or it opened again: what kept it open is looked at anew. */
  finWritten(child: string): void {
    this.finishedHeld.delete(child)
  }

  /** An open Fin's report says it finished: the sweep has something to come back for. */
  watchFinished(): void {
    this.finishedDemand.set(true)
  }

  /** Closes what's finished, while an open Fin is. */
  sweepWatched(): void {
    if (this.finishedDemand.on) this.sweepFinished()
  }

  /** `closeFinished` where nobody waits for it: at a host's start and as a turn settles, while an open Fin has finished. */
  sweepFinished(): void {
    void this.closeFinished().catch((error: Error) => hostWarn("agents", "finished Fins couldn't be closed; the next pass looks again", { error: errorMessage({ error }) }))
  }

  private async closeFinishedNow(): Promise<string[]> {
    const closed: string[] = []
    const store = this.store()
    // Not before the last host's leftovers are taken up (`resume`): until then what's pending isn't all known.
    if (!store || this.stopped() || !this.starts.isRecovered || !store.writable) return closed
    this.index.sync()
    let facts = this.finishedFacts(store)
    let read = store.moved()
    /** What's pending as the store stands now, read again only once it moved; the moment is always now. */
    const current = () => {
      if (store.moved() === read) return void (facts = { ...facts, now: this.now() })
      this.index.sync()
      facts = this.finishedFacts(store)
      read = store.moved()
    }
    for (const listed of store.edges().all) {
      // What takes no read first: most Fins aren't finished, or not for long enough.
      const latest = this.index.latest.get(listed.child)
      if (listed.closedAt !== undefined || !latest || !this.states.finished(listed) || this.now() - (listed.placed ? this.states.placedLast(listed) : latest.at) < FINISHED_CLOSE_MS) continue
      const heldAt = this.finishedHeld.get(listed.child)
      if (heldAt !== undefined && this.now() - heldAt < FINISHED_CLOSE_MS) continue
      // One Fin a turn of the loop: looking at one may read its every report once, and a tree has many.
      await new Promise((resolve) => setImmediate(resolve))
      if (this.stopped()) break
      current()
      const standing = store.edges().of(listed.child)
      if (!standing || this.keptOpen(standing, facts)) continue
      const cold = this.index.conversationsOfThread(listed.child).filter((conversation) => this.deps.live.session(conversation) && !this.deps.live.held(conversation))
      if (cold.length) {
        if (!(await this.deps.live.readIn(cold, "read in a Thread's Fins")) || this.stopped()) break
        // Whatever came while they were read counts: the store and the engine are read again from here.
        current()
      }
      const edge = store.edges().of(listed.child)
      if (!edge || this.keptOpen(edge, facts)) continue
      if (this.conversationHolds(edge, facts.now)) {
        this.finishedHeld.set(edge.child, facts.now)
        continue
      }
      this.finishedHeld.delete(edge.child)
      const shut = store.keepEdge({ ...edge, closedAt: facts.now, closedReason: FINISHED_CLOSE })
      // Another host's stop came first: its reason stands.
      if (!closedFinished(shut)) continue
      closed.push(shut.child)
      hostLog("agents", "closed as finished", { op: shut.op, child: shut.child, finishedFor: facts.now - (this.index.latest.get(shut.child)?.at ?? facts.now) })
      this.rows.forget(shut.parent)
      this.rows.childMoved(shut, false)
      current()
    }
    // A placed Fin's record ends once it's idle past the close, whether or not its edge could close.
    for (const edge of store.edges().all) if (edge.placed?.recorded && edge.closedAt === undefined && this.placed.placedIdle(edge)) this.placed.recordPlaced(edge.child)
    // The job comes back only while an open Fin has finished, or will be found to have, or a placed Fin is on record.
    this.finishedDemand.set(!this.stopped() && store.edges().all.some((edge) => edge.closedAt === undefined && (this.states.finished(edge) || edge.placed?.recorded === true)))
    return closed
  }

  /**
   * Why a Fin's edge is open now, as the sweep reads it without reading anything in; undefined for one it would close,
   * or that isn't a Fin here. Only tests read it, to say why a Fin stayed open; nothing decides by it, since
   * `closeFinished` reads it all again as it closes.
   */
  keptOpenBy(child: string): string | undefined {
    const store = this.store()
    const edge = store?.edges().of(child)
    if (!store || !edge) return undefined
    this.index.sync()
    const facts = this.finishedFacts(store)
    return this.keptOpen(edge, facts) ?? this.conversationHolds(edge, facts.now)
  }

  /** What one pass reads of the store once for every Fin it looks at: who something still waits on, or for. */
  private finishedFacts(store: ThreadStore): FinishedFacts {
    const pending = new Set<string>()
    for (const { report } of store.undeliveredReports()) pending.add(report.child)
    for (const kept of store.undeliveredAnswers()) pending.add(kept.child)
    for (const kept of store.undeliveredPullWakes()) pending.add(kept.child)
    const awaited = new Set<string>()
    const unread = new Set<string>()
    for (const spawn of store.queuedSpawns()) {
      const queued = parseQueued(spawn)
      // A start this build can't read may name any Fin of its tree: none of them closes while it waits.
      if (!queued) {
        unread.add(spawn.tree)
        continue
      }
      awaited.add(queued.lead.thread)
      for (const ref of queued.after ?? []) {
        if (ref.gate) awaited.add(ref.gate.child)
        if (ref.child) awaited.add(ref.child)
        if (ref.op) awaited.add(ref.op)
      }
    }
    for (const wait of store.armedTurnWaits()) {
      awaited.add(wait.thread)
      for (const item of wait.items) if (item.kind === "fin") awaited.add(item.fin)
    }
    return { store, now: this.now(), actions: store.pendingActionThreads(), pending, awaited, unread }
  }

  /**
   * Why a Fin's edge stays open, or undefined when it finished `FINISHED_CLOSE_MS` ago and nothing waits on it or for
   * it, as far as the store and this engine say; its conversation's own queue is `conversationHolds`'s to say. Each
   * line is one thing a closed edge would hide or strand: a question, an action, an answer owed either way, a report
   * its Apex hasn't taken, a start that waits on it, Fins of its own, a wait Mako watches.
   */
  private keptOpen(edge: ThreadParent, facts: FinishedFacts): string | undefined {
    const { store, now } = facts
    const child = edge.child
    if (edge.closedAt !== undefined) return "closed already"
    // What a Fin placed here owes is its Apex's device's to know: that device closes it, and this one keeps its edge.
    if (edge.remote) return "its lead is on another device"
    // A Fin this device placed elsewhere closes here as one here does, by what its device said last: idle (`working`),
    // with no stop or start of it still owed to its device. Its record with the account ends with it
    // (`recordPlaced`), so a tree's open placed Fins, and their records, are what it started or heard from within
    // `FINISHED_CLOSE_MS` and what still works or asks. Whatever reaches it opens it again, its next report included.
    if (edge.placed && (edge.placed.working || edge.placed.stop || this.away.queuedAway(edge.op))) return "its device hasn't said it's idle"
    const latest = this.index.latest.get(child)
    if (!latest || !this.states.finished(edge)) return "not finished"
    // A placed Fin's by when this device took its report, never by its device's clock.
    if (now - (edge.placed ? this.states.placedLast(edge) : latest.at) < FINISHED_CLOSE_MS) return "finished too recently"
    // Opened again by a message: its time starts over, whatever its last report's age.
    if (edge.resumed && now - edge.resumed.at < FINISHED_CLOSE_MS) return "opened again too recently"
    // Named whether or not this host reads pull requests: a host that does must find the wait open.
    if (latest.status !== "failed" && latest.waitingOn?.some((item) => item.kind === "pull-request")) return "waits on a pull request"
    if (edge.run && (!edge.run.ended || this.runs.isTerminating(child) || this.runs.reading(child)?.working)) return "its run goes on"
    if (this.finStarts.isLaunching(edge.op) || this.starts.has(edge.op)) return "starting"
    const state = this.states.stateOf(edge)
    if (state.kind !== "ended" || state.decision || (state.outcome !== "done" && state.outcome !== "failed")) return "not finished as it reads now"
    if (store.openReportAsks(child).length) return "an open question"
    if (facts.actions.has(child)) return "an open action"
    if (facts.pending.has(child)) return "a report, an answer or a pull request's outcome undelivered"
    if (facts.awaited.has(child) || facts.awaited.has(edge.op) || facts.unread.has(this.index.rootOf(child))) return "a start or a wait names it"
    if (store.edges().children(child).some((own) => own.closedAt === undefined)) return "open Fins of its own"
    for (const start of this.starts.values()) if (start.thread === child) return "a start of its own under way"
    if (this.finStarts.isHeld(child)) return "a start holds for its result"
    if (this.turns.awaits(child) || this.deliveries.crossing(child) || this.questions.deciding(child) || this.cuts.continuesCut(child) || this.reports.releases(child))
      return "the engine waits on it"
    const answer = this.index.answersHeld.get(child)
    if (answer && !answer.delivered) return "an answer on its way"
    if (store.finTurn(child)) return "a move under way"
    if (store.limitNotice(this.index.rootOf(child))?.fin === child) return "a limit's notice stands on it"
    if (this.owed.owesApex(edge)) return "owes its lead an answer"
    // Its result in a digest its Apex hasn't taken, or a steer unanswered: heard by the store, not yet by the Apex.
    if (this.wakes.steered(`notice:${child}:${latest.id}`)) return "its lead hasn't taken its result"
    const apex = this.index.frontOf(edge.parent, edge.parentSession)
    if (apex && !this.deps.live.held(apex) && this.deps.live.leftUnsettled(apex)) return "its lead's queue isn't read in"
    const waiting = apex ? this.deps.live.held(apex)?.requests ?? [] : []
    if (waiting.some((request) => (request.status === "queued" || request.status === "held") && request.digest?.notices.some((notice) => notice.report.child === child)))
      return "its lead hasn't taken its result"
    return undefined
  }

  /**
   * Why a Fin's own conversations keep its edge open, or undefined when every one is in memory, idle and empty-handed:
   * no turn, no message queued, held or being sent, nothing asked, no work its harness left running, no cut turn, no
   * wait. One this host can't read keeps it open: what it can't see it doesn't close.
   */
  private conversationHolds(edge: ThreadParent, now: number): string | undefined {
    const store = this.store()
    const live = this.deps.live
    const conversations = this.index.conversationsOfThread(edge.child)
    // A run Mako never drove has no conversation here: its process's end, on this device, is all there is of it.
    // A Fin this device placed elsewhere has its conversation on its own device, which said it's idle (`keptOpen`).
    if (!conversations.length) return edge.placed || (edge.run?.ended && edge.run.device === store?.deviceId) ? undefined : "no conversation on this host"
    for (const conversation of conversations) {
      if (this.deps.archived?.(conversation)) return "archived"
      const held = live.session(conversation) ? live.held(conversation) : undefined
      if (!held) return "a conversation this host hasn't read in"
      if (live.atWork(conversation) || live.switching(conversation)) return "at work"
      if (held.requests.some((request) => request.status === "queued" || request.status === "held" || request.status === "dispatching")) return "a message waits in its queue"
      if (held.permissions.length || live.waitingOn(conversation) || live.pendingAsk(conversation)) return "it asks"
      if (pendingWake(held.session, held.nativeAgents, now)) return "work its harness left running"
      const last = held.requests.filter((request) => request.status !== "queued" && request.status !== "held" && request.status !== "canceled").at(-1)
      if (last && (last.status === "interrupted" || last.status === "uncertain")) return "a turn cut short"
      if (this.cuts.checksCut(conversation)) return "a cut turn being looked at"
      if (store?.armedTurnWaitOf(conversation)) return "an armed wait"
      if (this.deps.movePending?.(conversation)) return "a move into its worktree"
      // A question its Apex asked that no report of its has answered, whether or not its Apex was told yet (`owedOf`).
      if (held.requests.some((request) => request.expects === "answer") && this.owed.owedOf(edge, conversation).length) return "a question its lead asked, unanswered"
    }
    return undefined
  }
}
