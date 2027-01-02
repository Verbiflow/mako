import { hostLog, hostWarn } from "../base/host-log.js"
import type { AgentsStopInput, AgentsStopResult } from "../contracts/agent-tools.js"
import { errorMessage } from "../base/error-message.js"
import { STARTED_IT, type AgentCaller, type ThreadParent, closedFinished, edgeStopped } from "../contracts/agents.js"
import { finName, membershipLine } from "../contracts/children.js"
import type { KeyedAdmission } from "../base/keyed-admission.js"
import type { ThreadStore } from "../threads/index.js"
import type { AgentRuns } from "./agent-runs.js"
import { namedUuid } from "./cloud-moves.js"
import type { PullWatch } from "./pull-watch.js"
import type { AgentsDeps } from "./agent-deps.js"
import type { StartRecord } from "./queued-starts.js"
import { stopReason, unknownFin } from "./fin-words.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import type { FinRows } from "./fin-rows.js"
import type { FinCallers } from "./fin-callers.js"
import type { StartQueue } from "./start-queue.js"
import type { PlacedFins } from "./placed-fins.js"
import type { AwayStops } from "./away-stops.js"
import type { FinDeliveries } from "./fin-deliveries.js"
import type { FinReports } from "./fin-reports.js"
import type { FinWaits } from "./fin-waits.js"

/** What `FinEnds` asks of the parts of the engine built on it. */
interface FinEndsEngine {
  forgetUnwaited(conversation: string): void
}

/** What `FinEnds` is built on. */
interface FinEndsParts {
  deps: Pick<AgentsDeps, "archived" | "leftServers" | "live">
  store: () => ThreadStore | undefined
  now: () => number
  runs: AgentRuns
  pulls: PullWatch
  starts: KeyedAdmission<StartRecord>
  index: FinIndex
  states: FinStates
  rows: FinRows
  callers: FinCallers
  queue: StartQueue
  placed: PlacedFins
  awayStops: AwayStops
  deliveries: FinDeliveries
  reports: FinReports
  finWaits: FinWaits
  engine: FinEndsEngine
}

/** Ending a Fin's work: a stop by its Apex or the person, or its Thread archived, on whatever runs it. */
export class FinEnds {
  private readonly deps: FinEndsParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly runs: AgentRuns
  private readonly pulls: PullWatch
  private readonly starts: KeyedAdmission<StartRecord>
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly rows: FinRows
  private readonly callers: FinCallers
  private readonly queue: StartQueue
  private readonly placed: PlacedFins
  private readonly awayStops: AwayStops
  private readonly deliveries: FinDeliveries
  private readonly reports: FinReports
  private readonly finWaits: FinWaits
  private readonly engine: FinEndsEngine

  constructor(parts: FinEndsParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.runs = parts.runs
    this.pulls = parts.pulls
    this.starts = parts.starts
    this.index = parts.index
    this.states = parts.states
    this.rows = parts.rows
    this.callers = parts.callers
    this.queue = parts.queue
    this.placed = parts.placed
    this.awayStops = parts.awayStops
    this.deliveries = parts.deliveries
    this.reports = parts.reports
    this.finWaits = parts.finWaits
    this.engine = parts.engine
  }

  /**
   * A conversation was archived. Once that leaves its Thread with no Session
   * the person hasn't archived, the person archived the Thread: a Fin's work
   * ends there, once. One at work is stopped as a stop would, in those words;
   * one stopped already keeps its stop. A message to it is refused until it's
   * restored. A Session archived while another of the Thread goes on (the one
   * a move into its worktree forked from, or one the person archived alone)
   * ends nothing: on 2026-11-18 four Fins' own `worktree_move` forks ended
   * them "the person archived it".
   */
  async archived(conversation: string): Promise<boolean> {
    // Its own wait ends with it, a Fin's or not.
    this.finWaits.endWaits(conversation, "archive")
    this.engine.forgetUnwaited(conversation)
    this.apexArchived(conversation)
    const thread = this.store()?.journalPlacement(conversation)?.thread
    if (thread && !this.goesOnBeside(conversation, thread)) void this.deps.leftServers?.end({ thread }, "its Thread was archived")
    const child = this.index.childOfConversation(conversation)
    const edge = child ? this.store()?.edges().of(child) : undefined
    if (!edge) return false
    const goesOn = this.goesOnBeside(conversation, edge.child)
    if (goesOn) {
      hostLog("agents", "a Session of a Fin's Thread was archived; another goes on", { op: edge.op, child: edge.child, archived: conversation, goesOn })
      return false
    }
    return this.end(edge, "the person archived it")
  }

  /** Another conversation of the Thread that isn't archived. */
  private goesOnBeside(conversation: string, thread: string): string | undefined {
    return this.index.conversationsOfThread(thread).find((other) => other !== conversation && !this.deps.archived?.(other))
  }

  /** The person closed a conversation: the servers its agent left running end with it. */
  closed(conversation: string): void {
    const session = this.store()?.journalPlacement(conversation)?.session
    if (session) void this.deps.leftServers?.end({ session }, "its Thread was closed")
  }

  /** The person archived a Thread, every Session of it: what it sent other Apexes and what they sent it is owed no reply. */
  private apexArchived(conversation: string): void {
    const store = this.store()
    const thread = store?.journalPlacement(conversation)?.thread
    if (!store?.writable || !thread || this.goesOnBeside(conversation, thread)) return
    store.dropApexMessagesOf(thread)
  }

  async stopChild(conversation: string, child: string, stopId?: string): Promise<boolean> {
    const store = this.store()
    const thread = store?.journalPlacement(conversation)?.thread
    const edge = store?.edges().of(child)
    if (!edge && thread && stopId) {
      const queued = this.queue.heldFor(thread).find(item => item.placeholder.child === child)
      if (!queued || this.states.attemptOf(queued.placeholder) !== stopId) return false
      return await this.awayStops.stopUnstarted(queued.op, this.starts.get(queued.op), "the person stopped it") === true
    }
    if (!edge || edge.parent !== thread || (stopId !== undefined && this.states.attemptOf(edge) !== stopId)) return false
    const open = !edgeStopped(edge)
    const ended = await this.end(edge, "the person stopped it")
    // Said where the person stopped it, in its Apex's conversation: the Apex's own stops are its tool rows.
    if (ended && open) {
      const line = membershipLine({ kind: "stopped", fin: store?.thread(edge.child)?.title ?? edge.name })
      this.deps.live.recordNote(conversation, line.label, line.detail, true)
    }
    return ended
  }

  async stop(caller: AgentCaller, input: AgentsStopInput): Promise<AgentsStopResult> {
    const apex = this.callers.apexOf(caller)
    if ("refused" in apex) return apex
    const store = this.store()!
    const why = input.reason ?? `${STARTED_IT} stopped it`
    const one = input.child === "all" ? undefined : this.callers.resolve(apex, input.child, false)
    if (input.child !== "all" && !one) {
      const name = finName(input.child)
      const under = [...this.starts.values()].find((start) => start.thread === apex.thread && (start.name === name || (!start.name && start.asked === name) || namedUuid(start.op) === input.child))
      const waiting = this.queue.queuedOfApex(apex).find(({ spawn, queued }) => namedUuid(spawn.op) === input.child || (queued.input.name ?? queued.input.title) === name || spawn.op === under?.op)
      if (!waiting && !under) return unknownFin(input.child)
      const shown = under?.name ?? under?.asked ?? waiting?.queued.input.name ?? waiting?.queued.input.title ?? name
      const outcome = await this.awayStops.stopUnstarted(waiting?.spawn.op ?? under!.op, under, why)
      // What was to start after it is its Apex's to decide now.
      void this.queue.drain()
      return outcome === true ? { stopped: [shown] } : { stopped: [], pending: [{ name: shown, why: outcome }] }
    }
    if (one?.placed) {
      const ended = await this.awayStops.stopAway(apex, this.awayStops.stopAnew(one, why), why)
      if ("refused" in ended) return ended
      return "pending" in ended ? { stopped: [], pending: [{ name: one.name, why: ended.pending }] } : { stopped: ended.stopped ? [one.name] : [] }
    }
    const targets = one ? [one] : store.edges().children(apex.thread)
    const stopped = new Set<string>()
    const pending: { name: string; why: string }[] = []
    // What waits and what's under way go first, so an end below doesn't start it.
    if (input.child === "all") {
      const unstarted = new Map<string, { name: string; under?: StartRecord }>()
      const rows = new Map(this.queue.queuedOfApex(apex).map(({ spawn, queued }) => [spawn.op, queued]))
      for (const start of this.starts.values()) if (start.thread === apex.thread) unstarted.set(start.op, { name: start.name ?? start.asked ?? start.op, under: start })
      for (const [op, queued] of rows) if (!unstarted.has(op)) unstarted.set(op, { name: queued.input.name ?? queued.input.title ?? op })
      // Each is stopped, or its stop kept, before anything is awaited: what a place answers comes after.
      const outcomes = [...unstarted].map(async ([op, { name, under }]) => ({ name, outcome: await this.awayStops.stopUnstarted(op, under, why) }))
      for (const { name, outcome } of await Promise.all(outcomes)) {
        if (outcome === true) stopped.add(name)
        else pending.push({ name, why: outcome })
      }
    }
    for (const edge of targets) {
      if (edge.placed) {
        const ended = await this.awayStops.stopAway(apex, this.awayStops.stopAnew(edge, why), why)
        if ("pending" in ended) pending.push({ name: edge.name, why: ended.pending })
        else if ("refused" in ended) hostWarn("agents", "a Fin placed elsewhere wouldn't stop; it goes on there", { op: edge.op, refused: ended.refused, why: ended.why })
        else if (ended.stopped) stopped.add(edge.name)
        continue
      }
      this.placed.toldBy(apex, edge, false)
      if (await this.end(edge, why)) stopped.add(edge.name)
      this.placed.heardFrom(apex, edge)
    }
    this.rows.forget(apex.thread)
    return { stopped: [...stopped], ...(pending.length && { pending }) }
  }

  /**
   * Stops a Fin, once: its running turn, or its process group. The delegation
   * closes first, with why, so the turn the stop cuts short ends as stopped
   * rather than as a failure that wakes the Apex, which asked for it.
   */
  async end(asked: ThreadParent, why: string): Promise<boolean> {
    // One closed as finished wasn't stopped: a stop or an archive closes it in its own words, as it closes an open Fin
    // that finished, so it reads as stopped and nothing Mako sends by itself opens it.
    const edge = closedFinished(asked) ? this.store()?.reopenEdge(asked.child, this.now()) ?? asked : asked
    if (edge.placed) {
      const ended = await this.awayStops.stopAway(this.index.apexOfEdge(edge), edge, why)
      if ("refused" in ended) hostWarn("agents", "a Fin placed elsewhere couldn't be stopped; it goes on there", { op: edge.op, refused: ended.refused, why: ended.why })
      return "stopped" in ended && ended.stopped
    }
    this.deliveries.stopCrossings(edge.child)
    // What it asked waits on nobody once its work there ends: kept in its history, answerable there, out of Needs you.
    this.reports.setAside(edge, this.store()!.openReportAsks(edge.child), why === "the person archived it" ? "archived" : "stopped")
    const conversation = this.index.conversationOf(edge.child)
    // Stopped already: a turn or a message still going there is what a stop now ends.
    if (edge.closedAt) {
      if (!conversation || !(await this.halt(edge, conversation))) return false
      hostLog("agents", "end", { op: edge.op, child: edge.child, outcome: "stopped", why, again: true })
      this.rows.childMoved(edge, false)
      void this.queue.drain()
      return true
    }
    const store = this.store()!
    const closed = store.keepEdge({ ...edge, closedAt: this.now(), closedReason: stopReason(why) })
    // What waits looks again now; a Fin whose turn is still being cancelled holds its place until that's done (`occupies`).
    void this.queue.drain()
    this.runs.stop(edge.child, why.slice(0, 2000))
    if (conversation) await this.halt(edge, conversation)
    hostLog("agents", "end", { op: edge.op, child: edge.child, outcome: "stopped", why })
    this.finWaits.finMet(edge.child, { words: `stopped: ${why}` })
    // The Fin's own wait ends with its work.
    if (conversation) this.finWaits.endWaits(conversation, why === "the person archived it" ? "archive" : "stop")
    void this.deps.leftServers?.end({ thread: edge.child }, "its Fin was stopped")
    this.rows.childMoved(closed, false)
    // Its own queued Fins now wait for it to resume.
    this.queue.queueRefresh()
    this.pulls.refresh()
    void this.queue.drain()
    return true
  }

  /** A stopped Fin's turn stops and its waiting messages pause, as the person's Stop pauses them; whether either was there. */
  private async halt(edge: ThreadParent, conversation: string): Promise<boolean> {
    const status = this.deps.live.session(conversation)?.status
    const turn = status === "running" || status === "starting" || Boolean(this.deps.live.held(conversation)?.requests.some((request) => request.status === "dispatching"))
    if (turn) await this.deps.live.cancel(conversation).catch((error) => hostWarn("agents", "a Fin's turn could not be stopped", { op: edge.op, error: errorMessage({ error }) }))
    let paused = 0
    try {
      paused = this.deps.live.stopHolds(conversation)
    } catch (error) {
      hostWarn("agents", "a stopped Fin's messages couldn't be paused", { op: edge.op, error: errorMessage({ error }) })
    }
    return turn || paused > 0
  }
}
