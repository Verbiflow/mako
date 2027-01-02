import { finDelivery } from "./fin-delivery.js"
import type { FinDelivery } from "../contracts/fin-delivery.js"
import { childEntry, sameChildEntry, childState, LEAD_ROLE, type ChildJournal, type ChildState, type ChildThread, type ThreadParent, closedFinished } from "../contracts/agents.js"
import { childGroup, childStateOf, openAsk, type OpenAsk } from "../contracts/children.js"
import type { NativeAgent } from "../contracts/native-agents.js"
import type { ThreadStore } from "../threads/index.js"
import type { AgentWakes } from "./agent-wakes.js"
import type { PullLandings } from "./pull-landings.js"
import type { LimitMoves } from "./limit-moves.js"
import type { AgentsDeps } from "./agent-deps.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"

const NONE: readonly NativeAgent[] = []

/** A request waiting out a limit, which a move can take over: a Stop's latch leaves it where it is. */
type RosterLimitNotice = NonNullable<NativeAgent["child"]>["limitNotice"]

function sameLimitNotice(left: RosterLimitNotice, right: RosterLimitNotice): boolean {
  return left?.id === right?.id && left?.waiting?.version === right?.waiting?.version && left?.waiting?.count === right?.waiting?.count && left?.waiting?.at === right?.waiting?.at && left?.waiting?.resets === right?.waiting?.resets
}

/** What `FinRows` asks of the parts of the engine built on it. */
interface FinRowsEngine {
  checkInsPast(thread: string): void
  askKey(edge: ThreadParent, state?: ChildState): string
  asksMoved(edge: ThreadParent | undefined): void
  decisionRoute(edge: ThreadParent): ThreadParent
  otherPersonQuestions(edge: ThreadParent, current: OpenAsk | undefined): NonNullable<NonNullable<NativeAgent["child"]>["questions"]>
  recordPlaced(child: string, when?: "now"): void
  drain(): Promise<void>
  checkAwaiting(edge: ThreadParent): void
  checkHolds(child: string): void
  askApex(edge: ThreadParent): void
  watchDecision(edge: ThreadParent): void
  standingLastSaid(child: string): boolean | undefined
  restate(edge: ThreadParent): void
  watchRoom(): void
  queuedOf(thread: string): NativeAgent[]
}

/** What `FinRows` is built on. */
interface FinRowsParts {
  deps: Pick<AgentsDeps, "live">
  store: () => ThreadStore | undefined
  stopped: () => boolean
  wakes: AgentWakes
  limitMoves: LimitMoves
  landings: PullLandings
  index: FinIndex
  states: FinStates
  engine: FinRowsEngine
}

/**
 * Each Fin's entry in its Apex's roster, and who hears it move. `childMoved` is the one way a Fin's change goes out: it
 * works the entry out again and, when it says something else, tells its Apex's conversations and whatever waited on it.
 */
export class FinRows {
  private readonly deps: FinRowsParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly stopped: () => boolean
  private readonly wakes: AgentWakes
  private readonly limitMoves: LimitMoves
  private readonly landings: PullLandings
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly engine: FinRowsEngine
  private readonly deliveries = new Map<string, { parent: string; delivery?: FinDelivery }>()

  deliveryChanged(edge: ThreadParent): void {
    this.deliveries.delete(edge.child)
    this.childMoved(edge, false)
  }

  private ownerName(parent: string, id: string) {
    const edge = this.store()?.edges().of(id)
    return edge?.parent === parent ? edge.name : undefined
  }

  private delivery(edge: ThreadParent) {
    if (edge.remote || edge.placed) return
    if (this.deliveries.get(edge.child)?.parent !== edge.parent) {
      const facts = this.store()?.finDeliveryOf(edge.parent, edge.child).get(edge.child)
      this.deliveries.set(edge.child, { parent: edge.parent, delivery: facts && finDelivery(facts.actions, facts.pulls, id => this.ownerName(edge.parent, id)) })
    }
    return this.deliveries.get(edge.child)?.delivery
  }

  private readonly entries = new Map<string, NativeAgent>()
  /**
   * Each Fin's entry as its Apex's conversations last heard it (`childMoved`). Apart from `entries`, which whoever
   * reads a roster fills again: a report's notice wakes an idle Apex at once, that turn's start reads the roster, and
   * the entry held was then already the new one when `childMoved` compared it, so nothing had moved and nobody was
   * told. An Apex's snapshot kept its Fin idle, or at work, long after it had ended.
   */
  private readonly told = new Map<string, NativeAgent>()
  /**
   * Each Thread's roster as last built, with the entries that wear a limit's notice (`noticed`): those alone can go
   * stale with no commit (the notice's reset passes, a wait behind it moves), so a held roster is checked by them
   * and not by every entry it has.
   */
  private readonly rosters = new Map<string, { agents: readonly NativeAgent[]; noticed: readonly NativeAgent[] }>()
  /** What each Fin asked when it last moved (`askKey`): a move that asks the same drops no walk. */
  private readonly askKeys = new Map<string, string>()
  /** Fins holding a place now (`occupies`): one that lets go frees it for what waits, at once. */
  private readonly occupying = new Set<string>()

  constructor(parts: FinRowsParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.stopped = parts.stopped
    this.wakes = parts.wakes
    this.limitMoves = parts.limitMoves
    this.landings = parts.landings
    this.index = parts.index
    this.states = parts.states
    this.engine = parts.engine
  }

  roster(conversation: string): readonly NativeAgent[] {
    const store = this.store()
    if (!store) return NONE
    this.index.sync()
    const thread = store.journalPlacement(conversation)?.thread
    if (!thread) return NONE
    const held = this.rosters.get(thread)
    if (held && !held.noticed.some(agent => {
      if (!agent.child?.limitNotice) return false
      const edge = this.store()?.edges().of(agent.child.thread)
      return !edge || !sameLimitNotice(agent.child.limitNotice, this.limitMoves.noticeOn(edge))
    })) return held.agents
    const children = store.edges().children(thread)
    const queued = this.engine.queuedOf(thread)
    if (!children.length && !queued.length) return NONE
    if (children.filter(edge => this.deliveries.get(edge.child)?.parent !== edge.parent).length > 1) {
      const deliveries = store.finDeliveryOf(thread)
      for (const edge of children) {
        const facts = deliveries.get(edge.child)
        this.deliveries.set(edge.child, { parent: edge.parent, delivery: facts && finDelivery(facts.actions, facts.pulls, id => this.ownerName(edge.parent, id)) })
      }
    }
    const agents = [...children.map((edge) => this.entryOf(edge)), ...queued]
    this.rosters.set(thread, { agents, noticed: agents.filter((agent) => agent.child?.limitNotice) })
    return agents
  }

  /**
   * Whether a conversation's Thread leads Fins: any in its roster, ended ones and a held start included, or it was
   * started as a lead. That's mechanics any Thread has (starting, reports, digests, waits); being an Apex isn't
   * (`isMadeApex`).
   */
  leadsFins(conversation: string): boolean {
    if (this.roster(conversation).length) return true
    const thread = this.store()?.journalPlacement(conversation)?.thread
    return thread !== undefined && this.store()?.edges().of(thread)?.role === LEAD_ROLE
  }

  private entryOf(edge: ThreadParent, read?: { reading: ChildThread; journal: ChildJournal }): NativeAgent {
    this.index.sync()
    const held = this.entries.get(edge.child)
    // A notice past its reset leaves what's held whatever's next to say so: the Inbox and a phone read it from here.
    if (held && (!held.child?.limitNotice || sameLimitNotice(held.child.limitNotice, this.limitMoves.noticeOn(edge)))) return held
    const journal = read?.journal ?? this.states.journalOf(edge.child)
    // Only the roster projects this decision into Needs you. The report and its original authority stay intact.
    const latest = journal.latest
    const inbox = latest?.retainsQuestion && this.engine.decisionRoute(edge) !== edge
      ? { ...journal, latest: { ...latest, for: "person" as const } } : journal
    const made = childEntry(edge, read?.reading ?? this.states.childReading(edge), inbox)
    if (made.stoppable && made.child) made.child.stopId = this.states.attemptOf(edge)
    const notice = this.limitMoves.noticeOn(edge)
    // Only the owning host can answer retained reports. A placed Fin is opened on its own device.
    const questions = edge.placed || closedFinished(edge) ? [] : this.engine.otherPersonQuestions(edge, openAsk(childStateOf(made)))
    const landing = this.landings.of(edge.child)
    const delivery = this.delivery(edge)
    const entry = made.child && (notice || questions.length || landing || delivery)
      ? { ...made, child: { ...made.child, ...(notice && { limitNotice: notice }), ...(questions.length && { questions }), ...(landing && { landing }), ...(delivery && { delivery }) } }
      : made
    this.entries.set(edge.child, entry)
    return entry
  }

  /** A Fin's entry moved: its Apex's conversations hear it, and a decision it waits on reaches its Apex once. */
  childMoved(edge: ThreadParent, progressOnly: boolean): void {
    if (this.stopped()) return
    this.index.sync()
    if (edge.placed) this.engine.recordPlaced(edge.child)
    // Every batch of a working Fin comes here, so the Fin is read once for what it asks and for its entry. Only a batch
    // that changes what it asks drops its Apexes' kept walks.
    const moved = { reading: this.states.childReading(edge), journal: this.states.journalOf(edge.child) }
    const asks = this.engine.askKey(edge, childState(edge, moved.reading, moved.journal))
    if (this.askKeys.get(edge.child) !== asks) {
      this.askKeys.set(edge.child, asks)
      this.engine.asksMoved(edge)
    }
    if (this.store()?.edges().internalRuns.some((internal) => internal.child === edge.child)) {
      this.occupying.delete(edge.child)
      for (const conversation of this.index.conversationsOfThread(edge.parent)) {
        this.wakes.refresh(conversation)
        this.deps.live.childrenChanged(conversation, false)
      }
      void this.engine.drain()
      return
    }
    // A place it let go of is the next waiting Fin's at once, whether or not how it reads changed: a Fin shown stopped
    // lets go only when its harness or its process has actually stopped (`occupies`).
    const holds = this.states.occupies(edge)
    const held = this.occupying.has(edge.child)
    // A Fin taking a place, here or elsewhere, is a reason to read the room: its next look turns it off once none is.
    if (holds) this.engine.watchRoom()
    if (holds) this.occupying.add(edge.child)
    else this.occupying.delete(edge.child)
    const released = held && !holds
    // Its Apex is on another device, and it stands otherwise than that device last heard, with nothing new to report
    // (its turn ended after a report it made itself, or someone here sent it on): its last report says so again.
    if (edge.remote && (!edge.remote.source || this.store()?.execution(edge.parentSession)?.state === "elsewhere") && holds !== held && this.engine.standingLastSaid(edge.child) !== holds) this.engine.restate(edge)
    const kept = this.entries.get(edge.child)
    // Against what its Apex's conversations last heard (`told`), never what's held, which a reader since may have made.
    const before = this.told.get(edge.child) ?? kept
    this.entries.delete(edge.child)
    const made = this.entryOf(edge, moved)
    // The entry held stands while it says the same: the roster holds that very one.
    const entry = kept && sameChildEntry(kept, made) ? kept : made
    this.entries.set(edge.child, entry)
    if (entry !== kept) {
      // Its one entry takes its place in the roster held, whose other entries stand as they were: read again, each of
      // an Apex's 226 was looked up for every step of any one of them.
      const roster = this.rosters.get(edge.parent)
      const at = roster && kept ? roster.agents.indexOf(kept) : -1
      if (roster && at >= 0) {
        const agents = roster.agents.slice()
        agents[at] = entry
        this.rosters.set(edge.parent, { agents, noticed: kept?.child?.limitNotice || entry.child?.limitNotice ? agents.filter((agent) => agent.child?.limitNotice) : roster.noticed })
      } else this.rosters.delete(edge.parent)
    }
    if (before && sameChildEntry(before, entry)) {
      if (released) void this.engine.drain()
      return
    }
    this.told.set(edge.child, entry)
    const kindChanged = !before || before.state.kind !== entry.state.kind || before.stoppable !== entry.stoppable
    for (const conversation of this.index.finReaders(edge.parent)) this.deps.live.childrenChanged(conversation, progressOnly && !kindChanged)
    // A digest still unsent is in memory, whose queue keeps it there: one only on disk holds none, and isn't read in.
    if (kindChanged) for (const conversation of this.index.conversationsOfThread(edge.parent)) if (this.deps.live.held(conversation)) this.wakes.refresh(conversation)
    this.engine.askApex(edge)
    this.engine.watchDecision(edge)
    // Done with the person's decision, then set aside or answered, is "ended" throughout: its group says it's done.
    if (kindChanged || !before || childGroup(childStateOf(before)) !== childGroup(childStateOf(entry))) this.engine.checkInsPast(edge.parent)
    if (kindChanged) {
      this.engine.checkHolds(edge.child)
      // A Fin waiting on its own Fins reads from them: its entry follows, and its result may be in.
      const above = this.store()?.edges().of(edge.parent)
      if (above) {
        this.childMoved(above, false)
        this.engine.checkAwaiting(above)
      }
    }
    // A result can arrive while the Fin is idle or blocked. It releases no slot, but a queued
    // dependent can start now, even if the result wakes nobody.
    const completed = entry.state.kind === "completed" && before?.state.kind !== "completed"
    if (released || completed || (before && before.state.kind === "working" && entry.state.kind !== "working")) void this.engine.drain()
  }

  /** The edges changed, or what moved can't be told: every entry and roster is read again. */
  entriesCleared(): void {
    this.entries.clear()
    this.rosters.clear()
  }

  /** What the store holds of these Fins moved: their entries are read again, and the rosters above them. */
  entriesMoved(edges: ReturnType<ThreadStore["edges"]>, changed: ReadonlySet<string>): void {
    for (const child of changed) {
      this.deliveries.delete(child)
      this.entries.delete(child)
      for (let edge = edges.of(child), hops = 0; edge && hops < 64; edge = edges.of(edge.parent), hops += 1) {
        this.rosters.delete(edge.parent)
        this.entries.delete(edge.parent)
      }
    }
  }

  /** The places these Fins hold as a host starts: each that lets go of one later wakes what waits (`childMoved`). */
  resumePlaces(edges: readonly ThreadParent[]): void {
    for (const edge of edges) if (this.states.occupies(edge)) this.occupying.add(edge.child)
  }

  /** A Fin's entry is read again the next time it's asked for. */
  entryStale(child: string): void {
    this.entries.delete(child)
  }

  forget(thread: string): void {
    this.rosters.delete(thread)
  }
}
