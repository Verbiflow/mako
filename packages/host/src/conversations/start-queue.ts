import { hostLog, hostWarn } from "../base/host-log.js"
import { afterStart, type AgentsStarted, type AgentsStartResult } from "../contracts/agent-tools.js"
import { errorMessage } from "../base/error-message.js"
import { inServiceOrder, NOW_MS, personWroteAt, priorityOf, type PriorityClass } from "../contracts/leases.js"
import type { FinRequirement } from "../contracts/fin-requirements.js"
import { bindGates, evidence, type MergeChecks } from "./fin-requirements.js"
import { childEntry, FIN_WORD, type AgentRefused, type QueueReason, type Report, type ThreadParent } from "../contracts/agents.js"
import { capitalized, finName } from "../contracts/children.js"
import type { KeyedAdmission } from "../base/keyed-admission.js"
import type { FinRestarts } from "./fin-restarts.js"
import { placeFull } from "../contracts/fin-tuning.js"
import type { NativeAgent } from "../contracts/native-agents.js"
import { SessionIdSchema, ThreadIdSchema } from "../contracts/thread-identity.js"
import type { QueuedSpawn, ThreadStore } from "../threads/index.js"
import type { AgentWakes } from "./agent-wakes.js"
import { namedUuid } from "./cloud-moves.js"
import { type AgentPlaces, placeName } from "./agent-places.js"
import type { AgentsDeps } from "./agent-deps.js"
import { type AfterRef, type Apex, HERE, parseQueued, placeOf, queuedLead, type QueuedStart, type StartRecord } from "./queued-starts.js"
import { unknownFin } from "./fin-words.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import type { FinRows } from "./fin-rows.js"
import type { FinCallers } from "./fin-callers.js"
import type { FinRoom } from "./fin-room.js"

/** Fins a host left at work come back over this many looks, so what each batch takes is read before the next; a few come back at once, whatever the number. */
const RESTART_LOOKS = 4

const RESTART_BATCH_LEAST = 4

/** How a spawn's `after` stands: the names still to finish, and the first that won't, which holds it. */
interface AfterStand {
  evidence?: string
  refused?: string
  pending: string[]
  held?: { name: string; outcome: "failed" | "stopped"; reason?: string; session?: string }
}

/** A queued start for another device found that device full as it started there, or got no answer from it: it stays queued (`drain`). */
const FILLED = "\0filled"

/**
 * A queued cloud start the account didn't answer is asked again at once the first time, then after `LOST_FIRST_MS`,
 * doubling to `LOST_MOST_MS`. A device's lost start waits for that device to say what it offers again; the cloud has no
 * such word, so every drain asked it again: one start the account kept failing was asked 665 times in 7 minutes, about
 * twice a second, each a call to the account and a write of the queue (2026-12-22).
 */
const LOST_FIRST_MS = 2_000
const LOST_MOST_MS = 60_000

/** A queued spawn's notice that a Fin it was to start after didn't finish: `after:<op>`; once its Apex heard it, it's dropped. */
export const HELD_PREFIX = "after:"

/** What `StartQueue` asks of the parts of the engine built on it. */
interface StartQueueEngine {
  record(op: string, thread: string, name?: string): StartRecord
  retire(record: StartRecord): void
  placingLost(op: string): boolean
  queuedAway(op: string): QueuedStart | undefined
  launch(op: string, queued: QueuedStart, start: StartRecord): Promise<AgentsStartResult>
}

/** What `StartQueue` is built on. */
interface StartQueueParts {
  deps: Pick<AgentsDeps, "archived" | "exiting" | "harnessLabel" | "live" | "readPull">
  store: () => ThreadStore | undefined
  now: () => number
  generation: number
  stopped: () => boolean
  wakes: AgentWakes
  places: AgentPlaces | undefined
  starts: KeyedAdmission<StartRecord>
  restarts: FinRestarts
  merges: MergeChecks
  index: FinIndex
  states: FinStates
  rows: FinRows
  callers: FinCallers
  room: FinRoom
  engine: StartQueueEngine
}

/**
 * The starts that wait, for room or for the Fins they start after: their order, what holds each, and `drain`, which
 * starts what can go. Turns a restart cut wait here for room too.
 */
export class StartQueue {
  private readonly deps: StartQueueParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly generation: number
  private readonly stopped: () => boolean
  private readonly wakes: AgentWakes
  private readonly places: AgentPlaces | undefined
  private readonly starts: KeyedAdmission<StartRecord>
  private readonly restarts: FinRestarts
  private readonly merges: MergeChecks
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly rows: FinRows
  private readonly callers: FinCallers
  private readonly room: FinRoom
  private readonly engine: StartQueueEngine
  private draining = false
  private drainAgain = false
  /** What each Apex's conversations last heard of its waiting Fins (`queueRefresh`), by its Thread. */
  private readonly queueHeard = new Map<string, string>()
  /** Fins' conversations whose cut turn's time came with no room (`mayWake`). */
  private readonly wakingForRoom = new Set<string>()
  /** Fins the person said to do first (`first`), by Thread, or by queued start's op: Now until their work ends. */
  private readonly firsts = new Set<string>()
  /** Queued cloud starts the account didn't answer, by op: how many times in a row, and when each is asked again (`LOST_FIRST_MS`). */
  private readonly lost = new Map<string, { times: number; at: number; timer?: ReturnType<typeof setTimeout> }>()

  constructor(parts: StartQueueParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.generation = parts.generation
    this.stopped = parts.stopped
    this.wakes = parts.wakes
    this.places = parts.places
    this.starts = parts.starts
    this.restarts = parts.restarts
    this.merges = parts.merges
    this.index = parts.index
    this.states = parts.states
    this.rows = parts.rows
    this.callers = parts.callers
    this.room = parts.room
    this.engine = parts.engine
  }

  /** Its edge is its entry now, written as its start goes on: the row it was is out of the line, and every Apex behind it hears its place move at once. */
  edgeWritten(): void {
    this.queueRefresh()
  }

  /**
   * The Fins a start names in `after`, the Apex's own or its spawns queued: those not finished yet, each once. One
   * that ended without finishing refuses the start now, so its Apex decides while it can.
   */
  afterOf(apex: Apex, refs: readonly string[], needs?: FinRequirement[]): AfterRef[] | AgentRefused {
    const found = new Map<string, AfterRef>()
    for (const ref of refs) {
      const edge = this.callers.resolve(apex, ref, false)
      if (edge) {
        const state = this.states.stateOf(edge)
        if (state.kind === "ended" && state.outcome !== "done")
          return { refused: "conflict", why: `${FIN_WORD} ${edge.name} ${state.outcome === "stopped" ? "was stopped" : "failed"}, so nothing starts after it: leave it out of after, or start it again first.` }
        if (state.kind !== "ended") found.set(edge.child, { name: edge.name, child: edge.child })
        continue
      }
      const name = finName(ref)
      const spawn = this.queuedOfApex(apex).find(({ spawn, queued }) => namedUuid(spawn.op) === ref || (queued.input.name ?? queued.input.title) === name)
      if (!spawn) return unknownFin(ref)
      found.set(spawn.spawn.op, { name: spawn.queued.input.name ?? spawn.queued.input.title ?? name, op: spawn.spawn.op })
    }
    if (!needs) return [...found.values()]
    const gates = bindGates(needs, name => this.callers.resolve(apex, name, false), this.store()!, Boolean(this.deps.readPull))
    if ("refused" in gates) return gates
    for (const ref of gates) if (ref.gate.need.kind !== "test-run") found.delete(ref.gate.child)
    return [...gates, ...found.values()]
  }

  /** This Apex's spawns that wait, oldest first. */
  queuedOfApex(apex: Pick<Apex, "thread">): { spawn: ReturnType<ThreadStore["queuedSpawns"]>[number]; queued: QueuedStart }[] {
    return (this.store()?.queuedSpawns() ?? []).flatMap((spawn) => {
      const queued = parseQueued(spawn)
      return queued?.lead.thread === apex.thread ? [{ spawn, queued }] : []
    })
  }

  /**
   * How a spawn's `after` stands now: a Fin done is finished; one failed or stopped, or a spawn of them that was
   * dropped or refused before it started, holds it; the rest it waits for, one that ended without a result included.
   */
  afterStand(queued: QueuedStart): AfterStand {
    const store = this.store()!
    const pending: string[] = []
    const missing: string[] = []
    for (const ref of queued.after ?? []) {
      const id = ref.gate?.child ?? ref.child
      const edge = id ? store.edges().of(id) : ref.op ? store.edges().byOp(ref.op) : undefined
      if (!edge) {
        if (ref.op && store.queuedSpawns().some((spawn) => spawn.op === ref.op)) pending.push(ref.name)
        else return { pending, held: { name: ref.name, outcome: "stopped", reason: "it never started" } }
        continue
      }
      const state = this.states.stateOf(edge)
      if (ref.gate) {
        if (edge.parent !== queued.lead.thread || edge.placed || edge.remote) return { pending, refused: "The prerequisite is no longer a local Fin of this Thread." }
        if (ref.gate.need.kind === "merge" && !this.deps.readPull) return { pending, refused: "The pull request reader is unavailable. Restore access first." }
        const check = evidence(ref.gate, store, this.states.latestOf(edge.child), state.kind === "ended" && state.outcome === "done", this.merges)
        if (check && "refused" in check) return { pending, refused: `${edge.name} · ${check.refused}` }
        if (!check && ref.gate.need.kind === "test-run" && state.kind !== "ended") continue
        if (check) {
          if (!pending.includes(edge.name)) pending.push(edge.name)
          missing.push(`${edge.name} · ${check.waiting}`)
        }
      }
      // One that ended without a result isn't finished, nor failed: what waits for it waits on, until its Apex sends it
      // on and it finishes, takes its reply as its result, or stops it.
      if (state.kind === "ended" && state.outcome === "failed" && state.unfinished) {
        if (!pending.includes(edge.name)) pending.push(edge.name)
        continue
      }
      if (state.kind === "ended" && state.outcome !== "done") {
        const session = store.thread(edge.child)?.sessions[0]
        return { pending, held: { name: edge.name, outcome: state.outcome, ...(state.reason && { reason: state.reason }), ...(session && { session }) } }
      }
      if (state.kind !== "ended" && !pending.includes(edge.name)) pending.push(edge.name)
    }
    return { pending, ...(missing.length && { evidence: missing.join(" · ") }) }
  }

  /**
   * A spawn a Fin it was to start after didn't finish for: its Apex is told, to decide, and the spawn is dropped once
   * it heard (`AgentWakes`'s `delivered`). Told again by each host until then, under one id.
   */
  private tellHeld(op: string, queued: QueuedStart, held: NonNullable<AfterStand["held"]> | { refused: string }): void {
    const summary = "refused" in held
      ? `It didn't start: ${held.refused.replace(/^It didn't start: /, "")} Start it again with agents_start if it should still run.`
      : `It didn't start: it was to start after ${held.name}, which ${held.outcome === "stopped" ? "was stopped" : "failed"}${held.reason ? ` (${held.reason})` : ""}. Start it again with agents_start, without after or after another ${FIN_WORD}, if it should still run.`
    this.tellUnstarted(op, { lead: queued.lead, name: queued.input.name ?? queued.input.title ?? "queued", harness: queued.harness, wake: queued.wake }, summary, ("session" in held && held.session) || queued.lead.session)
  }

  /**
   * A queued start whose record this Mako can't read whole, such as one an older Mako wrote: it can't start, so its
   * Apex is told as for one refused, and it's dropped once it heard. One that doesn't say whose it is has nobody to
   * tell, and goes with a warning.
   */
  private tellUnreadable(op: string, record: string): void {
    const read = queuedLead(record)
    if (!read) {
      hostWarn("agents", "a queued start's record can't be read, nor whose it is; it's dropped", { op })
      return this.unqueued(op)
    }
    const name = read.input?.name ?? read.input?.title ?? "queued"
    this.tellUnstarted(op, { lead: read.lead, name, harness: read.harness ?? "unknown", wake: read.wake }, `It didn't start: Mako couldn't read what was queued for it, as an older version of Mako may have written it. Start it again with agents_start if it should still run.`, read.lead.session)
  }

  /** Tells an Apex one of its queued starts won't start, under one id each host repeats until it heard (`dropHeld`). */
  private tellUnstarted(op: string, start: { lead: QueuedStart["lead"]; name: string; harness: string; wake: string | undefined }, summary: string, from: string): void {
    const conversation = this.index.frontOf(start.lead.thread, start.lead.session)
    if (!conversation) return
    const report: Report = {
      id: `${HELD_PREFIX}${op}`,
      child: ThreadIdSchema.parse(namedUuid(op)),
      status: "failed",
      summary,
      implicit: true,
      ownerGeneration: this.generation,
      at: this.now(),
    }
    this.wakes.notice(conversation, { id: `notice:${report.id}`, report, ...(start.wake && { wake: start.wake }), label: `"${start.name}" (${this.deps.harnessLabel(start.harness)})`, fin: { name: start.name, harness: start.harness }, from })
  }

  /** Same-state updates (a second result, an exact answer, a supersession) need no slot change to release or reject a gate. */
  recheckEvidence(child: string): void {
    if (this.gatedStarts().some(queued => queued.after?.some(ref => ref.gate?.child === child))) void this.drain()
  }

  gatedStarts(): QueuedStart[] {
    return (this.store()?.queuedSpawns() ?? []).flatMap(spawn => {
      const queued = parseQueued(spawn)
      return queued?.input.requires && !queued.refused ? [queued] : []
    })
  }

  /**
   * Starts what waits, oldest first: each once the Fins it starts after finished, while its place has room. One a Fin it was to start after didn't finish for is its Apex's to decide (`tellHeld`).
   */
  async drain(): Promise<void> {
    const store = this.store()
    // Nothing waiting goes until the places the last host left are counted (`resume`), nor as this one goes: each Fin it
    // closes frees a place, and a start taken then was cut before its brief, or lost its line as refused.
    if (!store || this.stopped() || !this.starts.isRecovered || this.deps.exiting?.()) return
    // An end during a drain is looked at by another, after it: a Fin that was to start after it doesn't wait for the watch.
    if (this.draining) return void (this.drainAgain = true)
    this.draining = true
    try {
      // A cut turn whose time came has waited longest for a place: it goes ahead of what's queued, if there's room yet.
      if (this.wakingForRoom.size) {
        this.wakingForRoom.clear()
        this.deps.live.wakeDue()
      }
      // One resumed may count at work at once or only once its turn is up: it takes one place either way.
      const before = this.room.working(HERE)
      this.restarts.drain((released) => this.room.full(HERE, Math.max(0, before + released - this.room.working(HERE))) === undefined, () => this.room.working(HERE) > 0, Math.max(RESTART_BATCH_LEAST, Math.ceil(this.room.deviceLimit().atOnce / RESTART_LOOKS)))
      // Each place's own room: a device's count, or the cloud's plan and spend.
      // Counted once as the drain begins, plus what it starts: a Fin it launched isn't counted again as it comes up.
      // Those the last host left at work here and still to come back have their places kept, ahead of any start.
      const filled = new Map<string, number>([[HERE, this.restarts.size]])
      const working = new Map<string, number>()
      for (const spawn of this.servedSpawns(store.queuedSpawns())) {
        if (this.starts.has(spawn.op)) continue
        // Its Fin started, and a host that died before taking it off the queue left it: it holds no place, and whether
        // this build can read the row, there's nothing to say of it. Its edge is the start.
        if (store.edges().byOp(spawn.op)) {
          this.changeQueue((held) => held.unqueueSpawn(spawn.op))
          continue
        }
        const queued = parseQueued(spawn)
        if (!queued) {
          this.tellUnreadable(spawn.op, spawn.record)
          continue
        }
        if (queued.refused) {
          this.tellHeld(spawn.op, queued, { refused: queued.refused })
          continue
        }
        // Its Apex stopped it, and the stop waits for its place to answer (`cancelAway`): it never starts.
        if (queued.away?.stop) continue
        // A stopped Fin's own Fins wait for it to resume (`reopen`): a stop doesn't go on starting work under it.
        if (this.index.apexStopped(queued.lead.thread)) continue
        if (queued.after?.length) {
          const stand = this.afterStand(queued)
          // Once a gated start has failed, a resumed producer cannot revive it while the notice is still in flight.
          const refused = stand.refused ?? (queued.input.requires && stand.held ? `${stand.held.name} ${stand.held.outcome}. Review its result and retry with a fresh key.` : undefined)
          if (refused) {
            this.changeQueue(held => held.keepQueuedSpawn(spawn.op, JSON.stringify({ ...queued, refused } satisfies QueuedStart)))
            this.tellHeld(spawn.op, queued, { refused })
            continue
          }
          if (stand.held) this.tellHeld(spawn.op, queued, stand.held)
          if (stand.held || stand.pending.length) continue
        }
        // First come, first started: once a place is full, a later spawn of another tree doesn't go ahead of this one there.
        const where = placeOf(queued.input.place)
        const started = filled.get(where) ?? 0
        if (!working.has(where)) working.set(where, this.room.working(where))
        // Another device's room is its own word: one not asked since this host started waits until it is (`askRooms`).
        if (queued.away && queued.away.target.kind !== "cloud" && !this.places?.room(where)) continue
        // Paced by the wall clock, which a test's stands-still clock doesn't stop.
        if ((this.lost.get(spawn.op)?.at ?? 0) > performance.now()) continue
        if (this.room.awayFull(where, started) ?? (queued.away ? undefined : placeFull(this.room.placeLimit(where), working.get(where)! + started))) continue
        filled.set(where, started + 1)
        hostLog("agents", "start released", { op: spawn.op, waitedMs: this.now() - spawn.at, ...(queued.after?.length && { after: queued.after.map((ref) => ref.name).join(" ") }) })
        // Each starts on its own record: one whose harness is slow to come up holds its place, never the queue behind it.
        const start = this.engine.record(spawn.op, queued.lead.thread, queued.input.name ?? queued.input.title)
        start.requires = queued.input.requires
        start.launching = { where, tree: spawn.tree }
        start.answer = this.engine.launch(spawn.op, queued, start)
        void start.answer
          .then((answer) => {
            if (!("refused" in answer)) return undefined
            if (!queued.away) return answer.why
            const lost = this.engine.placingLost(spawn.op)
            if (lost && queued.away.target.kind === "cloud") this.lostAgain(spawn.op)
            return lost || answer.refused === "budget" ? FILLED : answer.why
          }, (error: Error) => `It didn't start: ${errorMessage({ error })}`)
          .then((refused) => {
            if (refused !== FILLED) this.answered(spawn.op)
            // A host shutting down leaves the row as it stands: the next host takes it from the store.
            if (this.stopped()) return void this.engine.retire(start)
            // Its place filled between that device's word and its start there, or that device didn't answer: it waits on
            // as it was, until that device says it has room.
            if (refused === FILLED) return void this.engine.retire(start)
            // Stopped with its start on its way: its row is the stop's now, and goes with its place's answer.
            if (this.engine.queuedAway(spawn.op)?.away?.stop) return void this.engine.retire(start)
            // One its Apex stopped is gone; one that couldn't start stays, saying why, until its Apex has heard (`tellHeld`).
            if (refused && !start.cancelled && store.queuedSpawns().some((each) => each.op === spawn.op)) {
              hostWarn("agents", "a queued start couldn't start; its Apex is told", { op: spawn.op, why: refused })
              this.changeQueue((held) => held.keepQueuedSpawn(spawn.op, JSON.stringify({ ...queued, refused: refused.slice(0, 2000) } satisfies QueuedStart)))
            } else this.changeQueue((held) => held.unqueueSpawn(spawn.op))
            // Its Apex hears it start or say why it couldn't; those still held moved up the line, their places, not their kind.
            // Its row is settled first, so the drain its place wakes sees it as it now stands.
            this.engine.retire(start)
          })
      }
    } catch (error) {
      hostWarn("agents", "queued starts could not be released; they wait for the next end", { error: errorMessage({ error }) })
    } finally {
      this.draining = false
      this.queueRefresh()
      if (this.drainAgain) {
        this.drainAgain = false
        void this.drain()
      }
    }
  }

  /**
   * Queued starts in the order they're served (`inServiceOrder`): Now first (the person wrote to that Apex within
   * `NOW_MS`), then what a Now start waits on (lifted to Soon, one way), then the rest; fairly across Apexes within a
   * class, and by age within an Apex. Nothing an agent says changes a class.
   */
  private servedSpawns(spawns: readonly QueuedSpawn[]): QueuedSpawn[] {
    const now = this.now()
    const read = new Map(spawns.map((spawn) => [spawn.op, parseQueued(spawn)] as const))
    const classes = new Map<string, PriorityClass>()
    for (const spawn of spawns) {
      const queued = read.get(spawn.op)
      const conversation = queued ? this.index.conversationOf(queued.lead.thread) : undefined
      classes.set(spawn.op, priorityOf({ personAt: conversation ? personWroteAt(this.deps.live.held(conversation)?.requests) : undefined, first: this.firsts.has(spawn.op) }, now))
    }
    for (const spawn of spawns) {
      if (classes.get(spawn.op) !== "now") continue
      for (const ref of read.get(spawn.op)?.after ?? []) if (ref.op && classes.get(ref.op) === "background") classes.set(ref.op, "soon")
    }
    return inServiceOrder(spawns, (spawn) => ({ priority: classes.get(spawn.op) ?? "background", group: spawn.tree, at: spawn.at }))
  }

  /**
   * A conversation's class and the Apex it serves, for a shared thing it waits on (`contracts/leases.ts`): Now while
   * the person wrote to it within `NOW_MS`, Soon for a Fin whose Apex is Now, else Background; its group is its tree.
   */
  leaseOf(conversation: string): { priority: PriorityClass; group: string } | undefined {
    const store = this.store()
    const thread = store?.journalPlacement(conversation)?.thread
    if (!store || !thread) return undefined
    const now = this.now()
    const edge = store.edges().of(thread)
    const apex = edge ? this.index.conversationOf(edge.parent) : undefined
    const apexAt = apex ? personWroteAt(this.deps.live.held(apex)?.requests) : undefined
    return { priority: priorityOf({ personAt: personWroteAt(this.deps.live.held(conversation)?.requests), lifted: apexAt !== undefined && now - apexAt <= NOW_MS, first: this.firsts.has(thread) }, now), group: this.index.rootOf(thread) }
  }

  /** A Fin's work ended, so it's no longer first. */
  firstOver(child: string): void {
    this.firsts.delete(child)
  }

  /**
   * "Do this first", the person's alone (design §21): a Fin of `conversation`'s roster, queued or at work, is served
   * as Now (its start before every other waiting one, and the next build slot or land) until its work ends. No agent
   * reaches this: there's no tool for it. False when the row is no Fin of that Apex's here.
   */
  first(conversation: string, nativeId: string): boolean {
    const store = this.store()
    const agent = this.rows.roster(conversation).find((each) => each.nativeId === nativeId)
    const child = agent?.child
    if (!store || !child) return false
    const edge = store.edges().of(child.thread)
    const apex = store.journalPlacement(conversation)?.thread
    // A queued one is its start's op: its row's Thread is a placeholder until it starts.
    const key = edge ? edge.child : apex ? this.heldFor(apex).find((held) => held.placeholder.child === child.thread)?.op : undefined
    if (!key) return false
    this.firsts.add(key)
    hostLog("agents", "do this first", { conversation, key, queued: !edge })
    void this.drain()
    return true
  }

  queuedAnswer(op: string, apex: Apex, deduped: boolean): AgentsStarted {
    const store = this.store()!
    const tree = this.index.rootOf(apex.thread)
    const served = this.servedSpawns(store.queuedSpawns())
    const queued = parseQueued(served.find((spawn) => spawn.op === op))
    const counts = this.room.treeCounts(tree)
    const where = placeOf(queued?.input.place)
    const line = served.filter((spawn) => spawn.op === op || this.waitsForRoom(spawn, where))
    const ahead = Math.max(0, line.findIndex((spawn) => spawn.op === op))
    const stand = queued?.after?.length ? this.afterStand(queued) : undefined
    const pending = stand?.pending ?? []
    return {
      name: queued?.input.name ?? queued?.input.title ?? "queued",
      state: "queued",
      why: queued?.refused ?? stand?.refused ?? stand?.evidence ?? (stand?.held
        ? `It won't start: ${stand.held.name} ${stand.held.outcome === "stopped" ? "was stopped" : "failed"}, and you're told to decide.`
        : pending.length
          ? `It starts once ${pending.join(", ")} ${pending.length === 1 ? "finishes" : "finish"}; if one fails or is stopped it doesn't start, and you're woken to decide.`
          : queued?.away && !queued.why && !queued.after?.length
            ? `${placeName(queued.away.target)} hasn't answered its start yet: it's asked again under the same key once it does, and never started twice.`
            : `${capitalized(this.room.full(where, 0, tree) ?? "There's room now")}; it starts by itself as soon as there's room (${ahead} ahead).`),
      ...(pending.length && { after: pending }),
      tree: this.room.treeAnswer(counts),
      ...this.room.placeWords(tree),
      ...(deduped && { deduped: true as const }),
      next: afterStart(queued?.input.wake ?? "decisions"),
    }
  }

  /** A place has more room: its capacity or the cloud's limits rose. What waits goes now. */
  capacityChanged(): void {
    void this.drain()
  }

  /** Let ordinary Threads resume immediately. A Fin here must reacquire its place, even after a host exit. */
  deferRestart(conversation: string, resume: () => void, kind: "turn" | "paused" = "turn"): boolean {
    const child = this.index.childOfConversation(conversation)
    const edge = child && this.store()?.edges().of(child)
    if (!edge || edge.placed || placeOf(edge.asked.place) !== HERE) return false
    const { child: thread, op } = edge
    const mark = this.deps.live.stopMark(conversation)
    const current = () => {
      const held = this.store()?.edges().of(thread)
      return !this.stopped() && held?.op === op && held.closedAt === undefined && !held.placed &&
        this.deps.live.stopMark(conversation) === mark && !this.deps.archived?.(conversation)
    }
    this.restarts.hold(conversation, current, kind, resume)
    this.room.watchRoom()
    return true
  }

  /**
   * Whether a Fin's turn a usage limit cut may go on: its place went while it waited, so it takes one again by the same
   * limits as a start. With no room it stays held, and the next place to free is its (`drain`).
   */
  mayWake(conversation: string): boolean {
    const child = this.index.childOfConversation(conversation)
    const edge = child ? this.store()?.edges().of(child) : undefined
    if (!edge) return true
    const room = this.room.full(placeOf(edge.asked.place)) === undefined
    if (!room) this.wakingForRoom.add(conversation)
    return room
  }

  waitsForRoom(spawn: QueuedSpawn, where: string): boolean {
    const queued = parseQueued(spawn)
    if (!queued || placeOf(queued.input.place) !== where || queued.refused || queued.away?.stop) return false
    // One launching now is counted at work, and one that never reached its device waits on that device's answer.
    if (this.starts.has(spawn.op) || (!queued.why && !queued.after?.length) || this.index.apexStopped(queued.lead.thread)) return false
    if (!queued.after?.length) return true
    const stand = this.afterStand(queued)
    return !stand.refused && !stand.held && !stand.pending.length
  }

  /**
   * Whether a Fin of the Apex `conversation` other than `but` is working, starting, or queued and able to start: the
   * ones an all-wait's result is held for (`AgentWakes`). A start that waits on a Fin that failed never goes.
   */
  finsAtWork(conversation: string, but?: string): boolean {
    const store = this.store()
    const thread = store?.journalPlacement(conversation)?.thread
    if (!store || !thread) return false
    if (store.edges().children(thread).some((edge) => {
      if (edge.child === but || edge.closedAt !== undefined) return false
      const kind = this.states.stateOf(edge).kind
      if (kind === "working" || kind === "starting") return true
      // One whose turn was cut short, by Mako's own exit too, isn't through: Mako continues it, or its Apex is asked
      // (`watchCut`). Read as at rest, the host's exit would send what its Apex's queue holds for it.
      const own = kind === "idle" ? this.index.conversationOf(edge.child) : undefined
      return own !== undefined && this.deps.live.turnCut(own)
    })) return true
    return this.heldFor(thread).some(({ queued }) => !queued.held && !queued.refused)
  }

  /** The digest's last line, for the parent `conversation`. */
  counts(conversation: string): string {
    const thread = this.store()?.journalPlacement(conversation)?.thread
    return thread ? this.childCounts(thread) : ""
  }

  private childCounts(thread: string): string {
    const store = this.store()
    if (!store) return ""
    const tally = new Map<string, number>()
    for (const edge of store.edges().children(thread)) {
      const kind = this.states.stateOf(edge).kind
      tally.set(kind, (tally.get(kind) ?? 0) + 1)
    }
    const queued = this.queuedOf(thread).length
    const parts = [`${tally.get("working") ?? 0} working`]
    if (tally.get("starting")) parts.push(`${tally.get("starting")} starting`)
    if (queued) parts.push(`${queued} queued`)
    if (tally.get("blocked")) parts.push(`${tally.get("blocked")} blocked`)
    if (tally.get("idle")) parts.push(`${tally.get("idle")} idle`)
    parts.push(`${tally.get("ended") ?? 0} ended`)
    return `${parts.join(", ")}.`
  }

  /** Spawns held for a parent, as roster entries that say why. */
  queuedOf(thread: string): NativeAgent[] {
    return this.heldFor(thread).map(({ placeholder, queued }) => {
      const entry = childEntry(placeholder, { source: "live", queued }, {})
      if (entry.child) entry.child.stopId = this.states.attemptOf(placeholder)
      return entry
    })
  }

  /**
   * Spawns held for a parent, with why each waits and how many wait ahead of it. One projection, by op: a row is a
   * Fin's entry until its edge is written, then the edge is, so a Fin never shows twice while its launch answers. The
   * placeholder's `child` is the waiting entry's own ID, for agents_read and agents_stop; the Fin's Thread gets its own
   * ID once it starts.
   */
  heldFor(thread: string): Array<{ op: string; placeholder: ThreadParent; queued: { reason: QueueReason; ahead: number; after?: string[]; evidence?: string; held?: string; refused?: string; apexStopped?: true } }> {
    const store = this.store()
    if (!store) return []
    const waiting = store.queuedSpawns().filter((spawn) => !store.edges().byOp(spawn.op))
    // In the order they're served, so "N ahead" counts what really goes first.
    const spawns = waiting.length > 1 ? this.servedSpawns(waiting) : waiting
    return spawns.flatMap((spawn, at) => {
      const queued = parseQueued(spawn)
      if (queued?.lead.thread !== thread) return []
      // A start for another device with nothing to wait for but that device's answer is on its way there.
      // One its Apex stopped waits only for its device to answer the stop.
      const reason: QueueReason = queued.away?.stop ? "device-offline" : queued.why ?? (queued.away && !queued.after?.length ? "device-offline" : "place-full")
      const ahead = spawns.slice(0, at).filter((other) => this.waitsForRoom(other, placeOf(queued.input.place))).length
      const stand = queued.after?.length ? this.afterStand(queued) : undefined
      const placeholder: ThreadParent = {
        child: ThreadIdSchema.parse(namedUuid(spawn.op)),
        parent: ThreadIdSchema.parse(thread),
        parentSession: SessionIdSchema.parse(queued.lead.session),
        name: queued.input.name ?? queued.input.title ?? "queued",
        role: queued.input.role ?? "worker",
        origin: "started",
        asked: { brief: queued.input.brief, harness: queued.harness },
        op: spawn.op,
        startedBy: { kind: "agent", session: SessionIdSchema.parse(queued.lead.session) },
        createdAt: spawn.at,
      }
      const apexStopped = this.index.apexStopped(thread)
      return [{ op: spawn.op, placeholder, queued: { reason, ahead, ...(stand?.pending.length && { after: stand.pending }), ...(stand?.evidence && { evidence: stand.evidence }), ...(stand?.held && { held: stand.held.name }), ...(queued.refused && { refused: queued.refused }), ...(apexStopped && { apexStopped }) } }]
    })
  }

  /** A held spawn of the Apex's, by name or by its waiting entry's ID (`heldFor`). */
  heldNamed(apex: Apex, ref: string): { op: string; placeholder: ThreadParent; queued: { reason: QueueReason; ahead: number; after?: string[]; evidence?: string; held?: string; refused?: string; apexStopped?: true } } | undefined {
    const name = finName(ref)
    return this.heldFor(apex.thread).find(({ placeholder }) => placeholder.child === ref || placeholder.name === name)
  }

  /**
   * Every change to the queue goes through here: a spawn held, rewritten or dropped. It's applied, then every Apex
   * whose waiting Fins moved hears it (`queueRefresh`), so no path can leave another Apex's line stale.
   */
  changeQueue(change: (store: ThreadStore) => void): void {
    const store = this.store()
    if (!store) return
    change(store)
    this.queueRefresh()
  }

  /**
   * Each Apex's waiting Fins as they stand now (`heldFor`), against what its conversations last heard: one whose
   * entries changed (one joined or left, or its place in line moved) has its roster read again and its conversations
   * told, as they are when an edge moves. Also after an edge is written, which takes its row out of the projection.
   */
  queueRefresh(): void {
    if (this.stopped()) return
    const now = new Map<string, string>()
    for (const thread of new Set([...this.holdingThreads(), ...this.queueHeard.keys()]))
      now.set(thread, JSON.stringify(this.heldFor(thread).map(({ op, queued }) => [op, queued])))
    for (const [thread, entries] of now) {
      if (this.queueHeard.get(thread) === entries) continue
      const kinds = (text: string | undefined) => (text ? JSON.parse(text).length : 0)
      // Only places in line moved: the same Fins wait, so it's progress, not a change of kind.
      const progressOnly = this.queueHeard.has(thread) && kinds(this.queueHeard.get(thread)) === kinds(entries)
      if (entries === "[]") this.queueHeard.delete(thread)
      else this.queueHeard.set(thread, entries)
      this.rows.forget(thread)
      for (const conversation of this.index.finReaders(thread)) this.deps.live.childrenChanged(conversation, progressOnly)
    }
  }

  /** Every parent with a spawn held now. */
  private holdingThreads(): string[] {
    return (this.store()?.queuedSpawns() ?? []).flatMap((spawn) => parseQueued(spawn)?.lead.thread ?? [])
  }

  /** A spawn left the queue without starting: its Apex's roster drops it. */
  private unqueued(op: string): void {
    this.answered(op)
    this.changeQueue((store) => store.unqueueSpawn(op))
  }

  /** The account didn't answer a queued cloud start again: it's asked again once its wait is up (`LOST_FIRST_MS`). */
  private lostAgain(op: string): void {
    const was = this.lost.get(op)
    if (was?.timer) clearTimeout(was.timer)
    const times = (was?.times ?? 0) + 1
    const waitMs = times < 2 ? 0 : Math.min(LOST_MOST_MS, LOST_FIRST_MS * 2 ** (times - 2))
    const timer = waitMs ? setTimeout(() => {
      const now = this.lost.get(op)
      if (now) now.timer = undefined
      void this.drain()
    }, waitMs) : undefined
    timer?.unref?.()
    this.lost.set(op, { times, at: performance.now() + waitMs, ...(timer && { timer }) })
    if (waitMs) hostLog("agents", "a cloud start the account didn't answer waits", { op, times, waitMs })
  }

  /** A queued start's place answered, or it left the queue: it's asked again as any. */
  private answered(op: string): void {
    const was = this.lost.get(op)
    if (!was) return
    if (was.timer) clearTimeout(was.timer)
    this.lost.delete(op)
  }

  /**
   * Names the request that will tell an Apex of this queued start, on its row, before it's sent: a notice has no report
   * row to keep that, and a host that dies before `dropHeld` must find the same request, not tell it again in a new one.
   */
  heldIn(op: string, request: string): void {
    const store = this.store()
    const spawn = store?.queuedSpawns().find((queued) => queued.op === op)
    if (spawn) store?.keepQueuedSpawn(op, JSON.stringify({ ...JSON.parse(spawn.record), wake: request }))
  }

  /** Its Apex heard that a Fin it was to start after didn't finish (`tellHeld`): it's the Apex's to start again. */
  dropHeld(op: string): void {
    const spawn = this.store()?.queuedSpawns().find((queued) => queued.op === op)
    if (!spawn) return
    const queued = parseQueued(spawn)
    hostLog("agents", "end", { op, outcome: "stopped", queued: true, why: !queued ? "its record couldn't be read" : queued.refused ? "it couldn't start" : "a Fin it was to start after didn't finish" })
    this.unqueued(op)
  }
}
