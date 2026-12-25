import type { JobDemand } from "../base/host-jobs.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { AgentsStopResult } from "../contracts/agent-tools.js"
import { errorMessage } from "../base/error-message.js"
import { ORCHESTRATION_VERSION, type Placed, type PlaceTarget, type AgentRefused, type ThreadParent } from "../contracts/agents.js"
import type { ThreadStore } from "../threads/index.js"
import { namedUuid } from "./cloud-moves.js"
import { type AgentPlaces, placeName } from "./agent-places.js"
import type { AgentsDeps } from "./agent-deps.js"
import { type Apex, parseQueued, type StartRecord } from "./queued-starts.js"
import { stopReason } from "./fin-words.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import type { FinRows } from "./fin-rows.js"
import type { StartQueue } from "./start-queue.js"
import type { PlacedFins } from "./placed-fins.js"
import type { AwayStarts, StopOutcome } from "./away-starts.js"

/** The job that sends kept stops again (`retryStops`), only while one waits. */
export const STOPS_JOB = "send kept stops again"

/** How soon a stop its place didn't answer goes again: each miss doubles the wait, and the job looks this often. */
export const STOP_AGAIN_MS = 30_000

/** The longest wait between two sends to a device: one that's off costs a refused call, and the stop goes soon after it's back. */
const STOP_AGAIN_DEVICE_MS = 60_000

/** The longest wait between two sends to the cloud, where each may wake a machine. */
const STOP_AGAIN_CLOUD_MS = 60 * 60_000

/**
 * How long a cloud Fin's stop is sent again before Mako gives up on its machine and says so (`Placed.stop.unanswered`):
 * a machine that wakes answers within a minute or two, and an hour outlasts a deploy or a short outage. At least
 * `STOP_TRIES` sends by this host go unanswered first, so a device that slept through the hour still tries. One stop
 * was sent every ten seconds for a week to a machine that never came back (2026-12-21).
 */
export const STOP_ANSWER_BY_MS = 60 * 60_000

const STOP_TRIES = 4

/** What's known of a cloud Fin whose stop its machine never answered, as its Apex reads it. */
function stopUnansweredWords(edge: ThreadParent, stop: NonNullable<Placed["stop"]>): string {
  return `You stopped it at ${new Date(stop.at).toISOString().slice(0, 16).replace("T", " ")} UTC, and its machine in the cloud (${edge.placed?.target.kind === "cloud" ? edge.placed.target.thread : ""}) hasn't answered since, so whether it still runs there isn't known.`
}

/** What `AwayStops` asks of the parts of the engine built on it. */
interface AwayStopsEngine {
  cancelRecord(record: StartRecord): void
  noteFromMako(conversation: string, request: string, text: string): Promise<void>
}

/** What `AwayStops` is built on. */
interface AwayStopsParts {
  deps: Pick<AgentsDeps, "cloudFins" | "jobs" | "live">
  store: () => ThreadStore | undefined
  now: () => number
  stopped: () => boolean
  places: AgentPlaces | undefined
  index: FinIndex
  states: FinStates
  rows: FinRows
  queue: StartQueue
  placed: PlacedFins
  away: AwayStarts
  engine: AwayStopsEngine
}

/** A stop for a Fin or a start on another device or in the cloud, kept and sent again until that place answers or never will. */
export class AwayStops {
  private readonly deps: AwayStopsParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly stopped: () => boolean
  private readonly places: AgentPlaces | undefined
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly rows: FinRows
  private readonly queue: StartQueue
  private readonly placed: PlacedFins
  private readonly away: AwayStarts
  private readonly engine: AwayStopsEngine
  /** Stops being sent to other places now, by the start's op: one at a time each (`cancelAway`, `retryStops`). */
  private readonly stopping = new Map<string, Promise<StopOutcome>>()
  /** By start: how many sends of its kept stop went unanswered since this host started, and when the next is due (`missedStop`). */
  private readonly stopMisses = new Map<string, { tries: number; next: number }>()
  /** Fins whose Apex is being told their stop went unanswered (`tellStopUnanswered`). */
  private readonly stopTelling = new Set<string>()
  /** On while a stop is kept for a place that hasn't answered it, or an Apex hasn't heard one never was. */
  private readonly stopDemand: JobDemand
  readonly stopStopsWatch: () => void

  constructor(parts: AwayStopsParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.stopped = parts.stopped
    this.places = parts.places
    this.index = parts.index
    this.states = parts.states
    this.rows = parts.rows
    this.queue = parts.queue
    this.placed = parts.placed
    this.away = parts.away
    this.engine = parts.engine
    this.stopDemand = this.deps.jobs.demand("stops other places haven't answered")
    this.stopStopsWatch = this.deps.jobs.every(STOPS_JOB, STOP_AGAIN_MS, () => this.retryStops(), { needs: [this.stopDemand] })
  }

  /**
   * Stops a start that has no Fin on this device yet: one under way, or its queue row. A start for another place that
   * already left for it may have made a Fin there, whatever became of its answer, so its stop is kept with its row
   * and sent to that place (`cancelAway`). True once the start is known not to run; else why that isn't known yet.
   */
  async stopUnstarted(op: string, under: StartRecord | undefined, why: string): Promise<true | string> {
    // One under way writes no edge, or ends at once if it wrote one: a stop is never undone by its start.
    if (under) this.engine.cancelRecord(under)
    const away = this.away.queuedAway(op)?.away
    if (away && (away.sent !== undefined || away.stop)) {
      if (!away.stop) this.away.keepAway(op, (kept) => ({ ...kept, stop: { at: this.now(), why: why.slice(0, 2_000) } }))
      hostLog("agents", "stop kept", { op, place: placeName(away.target), ...(under && { underWay: true }) })
      const outcome = await this.cancelAway(op)
      return "pending" in outcome ? outcome.pending : true
    }
    // Its Apex's conversations hear it go, and every other Apex's held Fins move up the line.
    this.queue.changeQueue((held) => held.unqueueSpawn(op))
    hostLog("agents", "end", { op, outcome: "stopped", queued: true, ...(under && { underWay: true }) })
    return true
  }

  /**
   * A kept stop, sent to its place: one call at a time for a start. Whoever asks while one is on its way asks again
   * if it ends without that place's answer, since the place may have come back since that call left.
   */
  private sendStop(op: string, send: () => Promise<StopOutcome>): Promise<StopOutcome> {
    const running = this.stopping.get(op)
    if (running) return running.then((outcome) => ("pending" in outcome && !this.stopped() ? this.sendStop(op, send) : outcome))
    const run = send().finally(() => this.stopping.delete(op))
    this.stopping.set(op, run)
    return run
  }

  /** The stop of a placed start, sent to its place (`sendCancel`). */
  cancelAway(op: string): Promise<StopOutcome> {
    return this.sendStop(op, () => this.sendCancel(op))
  }

  /**
   * A placed start its Apex stopped while how it went wasn't known (`mako:agents-cancel`). Its place ends the Fin if
   * the start made one, and keeps the stop if it didn't, so the start never runs there; only that answer retires the
   * start's record here. A place that can't be reached leaves the record and its stop, to be sent again
   * (`retryStops`).
   */
  private async sendCancel(op: string): Promise<StopOutcome> {
    const store = this.store()!
    const queued = this.away.queuedAway(op)
    const stop = queued?.away?.stop
    // Settled already: its record went with its place's answer.
    if (!queued?.away || !stop) return { stopped: true }
    const { lead: apex, away } = queued
    const name = placeName(away.target)
    const fin = queued.input.name ?? queued.input.title ?? "it"
    const kept = (why: string) => {
      this.missedStop(op, away.target)
      return { pending: `${name} can't be reached now, so whether ${fin} started there isn't known and it isn't stopped yet. The stop is kept: it goes once ${name} answers, and a start that arrives after it won't run. ${why}` }
    }
    // A cloud start is the account's first: a reservation it closes before any machine was made ran nothing, and its
    // stop is settled; one made into a machine is stopped there too, as a device's is. A reservation the account says is
    // settled has no machine any more, so nothing of it can run and there's nobody left to answer.
    if (away.cloud) {
      const cancelled = await this.deps.cloudFins?.cancel(away.cloud.start).catch((error) => ({ error: errorMessage({ error }) }))
      if (!cancelled || "error" in cancelled) return kept(`The account didn't answer the stop${cancelled && "error" in cancelled ? `: ${cancelled.error}` : ""}.`)
      if (cancelled.ok && (cancelled.reservation.phase === "cancelled" || cancelled.reservation.phase === "settled")) {
        this.queue.changeQueue((held) => held.unqueueSpawn(op))
        this.away.lostPlacings.delete(op)
        this.stopMisses.delete(op)
        hostLog("agents", "end", { op, outcome: "stopped", place: name, ...(cancelled.reservation.phase === "settled" ? { machine: "retired" } : { started: false }) })
        this.rows.forget(apex.thread)
        void this.queue.drain()
        return { stopped: true }
      }
    }
    const self = this.places?.relays() ? "" : await this.places?.self()
    if (!this.places || self === undefined) return kept("This device isn't signed in to Mako now.")
    const answer = await this.places.cancel(away.target, {
      version: ORCHESTRATION_VERSION,
      op,
      parent: { device: self, thread: apex.thread, session: apex.session, ...(apex.conversation && { conversation: apex.conversation }), access: this.states.tierOf(apex) },
      reason: stop.why,
    })
    if ("refused" in answer) {
      hostLog("agents", "stop waits", { op, place: name, refused: answer.refused, why: answer.why })
      return kept(answer.why)
    }
    // That place had started it and has stopped it now: this device keeps the Fin as it keeps any it placed, stopped.
    const written = store.edges().byOp(op)
    const edge = written
      ? written.closedAt === undefined ? store.keepEdge({ ...written, closedAt: this.now(), closedReason: stopReason(stop.why) }) : written
      : answer.fin && this.away.keepPlacedEdge(op, queued, answer.fin, { at: this.now(), why: stop.why })
    if (written?.placed) store.keepPlaced(written.child, { working: false, stop: undefined })
    this.stopMisses.delete(op)
    this.queue.changeQueue((held) => held.unqueueSpawn(op))
    this.away.lostPlacings.delete(op)
    hostLog("agents", "end", { op, outcome: "stopped", place: name, ...(edge ? { child: edge.child } : { started: false }) })
    this.rows.forget(apex.thread)
    if (edge) this.rows.childMoved(store.edges().of(edge.child) ?? edge, false)
    void this.queue.drain()
    return { stopped: true }
  }

  /**
   * Stops kept for places that couldn't be reached, sent again once each is due: a placed start's (`cancelAway`), and a
   * placed Fin's (`stopAway`). `now`: this device can reach the others again, so what waits goes at once. One its machine
   * never answered (`unanswered`) isn't sent by the clock any more: only once that machine is heard from (`stopHeard`).
   */
  retryStops(now = false): void {
    const store = this.store()
    if (!store || !this.places || this.stopped()) return
    const at = this.now()
    const due = (op: string) => now || (this.stopMisses.get(op)?.next ?? 0) <= at
    let waiting = false
    for (const spawn of store.queuedSpawns()) {
      if (!spawn.away || !parseQueued(spawn)?.away?.stop) continue
      waiting = true
      if (due(spawn.op)) void this.cancelAway(spawn.op)
    }
    for (const edge of store.edges().all) {
      const stop = edge.placed?.stop
      if (!stop || stop.told) continue
      waiting = true
      if (!due(edge.op)) continue
      if (stop.unanswered === undefined) void this.sendKeptStop(edge)
      else void this.tellStopUnanswered(edge)
    }
    this.stopDemand.set(waiting)
  }

  /** The stop kept on a placed Fin's edge, sent to its place. */
  private sendKeptStop(edge: ThreadParent): Promise<StopOutcome> {
    return this.sendStop(edge.op, async () => {
      const store = this.store()!
      const current = store.edges().of(edge.child)
      const stop = current?.op === edge.op ? current.placed?.stop : undefined
      if (!current || !stop) return { stopped: true }
      const ended = await this.stopAway(this.index.apexOfEdge(current), current, stop.why)
      if ("pending" in ended) return ended
      // Its place answered that it won't: the stop has nothing left to wait for.
      if ("refused" in ended) {
        store.keepPlaced(edge.child, { stop: undefined })
        this.stopMisses.delete(edge.op)
      }
      return { stopped: true }
    })
  }

  /** A placed Fin's place was heard from while a stop is kept for it: that place can answer now, so the stop goes. */
  stopHeard(edge: ThreadParent): void {
    if (edge.closedAt !== undefined || !edge.placed?.stop || this.stopping.has(edge.op)) return
    void this.sendKeptStop(edge)
  }

  /** A kept stop its place didn't answer: when it goes again. Whether it has gone unanswered often enough to give up on a machine. */
  private missedStop(op: string, target: PlaceTarget): boolean {
    const tries = (this.stopMisses.get(op)?.tries ?? 0) + 1
    const longest = target.kind === "cloud" ? STOP_AGAIN_CLOUD_MS : STOP_AGAIN_DEVICE_MS
    this.stopMisses.set(op, { tries, next: this.now() + Math.min(longest, STOP_AGAIN_MS * 2 ** (tries - 1)) })
    this.stopDemand.set(true)
    return target.kind === "cloud" && tries >= STOP_TRIES
  }

  /** An Apex stops a Fin whose machine never answered its last stop: that's a new stop, sent and waited for as the first was. */
  stopAnew(edge: ThreadParent, why: string): ThreadParent {
    if (edge.placed?.stop?.unanswered === undefined) return edge
    this.stopMisses.delete(edge.op)
    return this.store()!.keepPlaced(edge.child, { stop: { at: this.now(), why: why.slice(0, 2_000) } }) ?? edge
  }

  /**
   * Tells the Apex of a cloud Fin that its machine never confirmed the stop, once: a note under one request, kept on the
   * edge as told once its conversation took it, so one that can't take it now hears it later. Its Fin isn't said to have
   * stopped, here or anywhere, since nobody knows.
   */
  private async tellStopUnanswered(edge: ThreadParent): Promise<void> {
    const stop = edge.placed?.stop
    if (!edge.placed || stop?.unanswered === undefined || stop.told || this.stopTelling.has(edge.op)) return
    this.stopTelling.add(edge.op)
    try {
      // An Apex that was itself stopped takes no notes; agents_status still says it.
      if (!this.index.apexStopped(edge.parent)) {
        const conversation = this.index.frontOf(edge.parent, edge.parentSession)
        if (!conversation) throw new Error("its Apex has no conversation here")
        if (!this.deps.live.held(conversation) && !(await this.deps.live.readIn([conversation], "read in an Apex whose Fin's stop went unanswered"))) return
        await this.engine.noteFromMako(conversation, namedUuid(`stop-unanswered:${edge.op}:${stop.at}`),
          `Mako: fin:${edge.name} was never confirmed stopped. ${stopUnansweredWords(edge, stop)} It holds none of the cloud's places here meanwhile. Mako sends the stop again if that machine is heard from; agents_stop sends it again now.`)
      }
      const store = this.store()
      const current = store?.edges().of(edge.child)?.placed?.stop
      if (store && current?.at === stop.at) store.keepPlaced(edge.child, { stop: { ...current, told: true } })
      this.stopMisses.delete(edge.op)
    } catch (error) {
      this.missedStop(edge.op, edge.placed.target)
      hostLog("agents", "stop unanswered, its lead not told yet", { op: edge.op, why: errorMessage({ error }) })
    } finally {
      this.stopTelling.delete(edge.op)
    }
  }

  /** Why a placed Fin its Apex stopped may still run: its machine never answered, so nobody knows. */
  unansweredStop(edge: ThreadParent): string | undefined {
    const stop = this.store()?.edges().of(edge.child)?.placed?.stop
    return stop?.unanswered === undefined ? undefined : stopUnansweredWords(edge, stop)
  }

  /**
   * Stops a Fin placed elsewhere, where it runs (`mako:agents-stop`): once its device says it stopped, the delegation
   * closes here too, with why. A device that can't be reached is said, and nothing closes: the stop is kept on the
   * Fin's edge and sent once that device answers (`retryStops`), unless its Apex sends the Fin on first. A cloud
   * machine that hasn't answered within `STOP_ANSWER_BY_MS` is given up on, and its Apex told.
   */
  async stopAway(apex: Apex, edge: ThreadParent, why: string): Promise<{ stopped: boolean } | { pending: string } | AgentRefused> {
    const { answer, epoch } = await this.placed.touchPlaced<Exclude<AgentsStopResult, AgentRefused>>(apex, edge, "mako:agents-stop", { child: edge.child, reason: why }, "stop")
    const store = this.store()!
    if ("refused" in answer) {
      // A return ended its cloud Thread: its edge closed on that answer, with any stop kept for it (`PlacedFins.fencedOff`),
      // since none could be delivered there. Archived, it runs nowhere, so it's stopped; gone back to a device, it may
      // run there, where this stop can't reach it.
      if (answer.fence) {
        this.stopMisses.delete(edge.op)
        return answer.fence === "archived" ? { stopped: true } : { refused: answer.refused, why: `${answer.why} This stop can't reach it there.` }
      }
      // Its device answered that it won't: there's nothing to keep.
      if (answer.refused !== "place-unavailable" && answer.refused !== "unavailable") return { refused: answer.refused, why: answer.why }
      const name = edge.placed ? placeName(edge.placed.target) : "its device"
      const kept = store.edges().of(edge.child)?.placed?.stop
      const cloud = edge.placed?.target.kind === "cloud"
      // Named mid-sentence, the cloud is "the cloud"; a device keeps its name.
      const pending = { pending: `${name} can't be reached now, so ${edge.name} isn't stopped yet and may be at work there. The stop is kept: it goes once ${cloud ? "the cloud" : name} answers${cloud ? ", and if nobody there does within the hour you're told" : ""}. ${answer.why}` }
      // Its Apex sent it on while this was on its way: the stop is over.
      if (edge.placed?.stop && !kept) return pending
      const stop = kept ?? { at: this.now(), why: why.slice(0, 2_000) }
      // A retry while the owner is away must not rewrite the same edge and invalidate the Session inventory.
      if (!kept) {
        store.keepPlaced(edge.child, { stop })
        hostLog("agents", "stop kept", { op: edge.op, child: edge.child, place: edge.asked.place ?? "", refused: answer.refused })
      }
      const missed = edge.placed && this.missedStop(edge.op, edge.placed.target)
      if (missed && stop.unanswered === undefined && this.now() - stop.at >= STOP_ANSWER_BY_MS) {
        const given = store.keepPlaced(edge.child, { stop: { ...stop, unanswered: this.now() } })
        hostWarn("agents", "a cloud machine never answered a stop; it isn't sent again until that machine is heard from", { op: edge.op, child: edge.child, asked: new Date(stop.at).toISOString(), refused: answer.refused })
        this.stopMisses.delete(edge.op)
        this.rows.forget(edge.parent)
        if (given) {
          this.rows.childMoved(given, false)
          void this.tellStopUnanswered(given)
        }
        // The place it held in the cloud is free.
        void this.queue.drain()
      }
      return pending
    }
    const shut = edge.closedAt === undefined ? store.keepEdge({ ...edge, closedAt: this.now(), closedReason: stopReason(why) }) : edge
    const closed = store.keepPlaced(edge.child, { working: false, epoch, stop: undefined }) ?? shut
    this.stopMisses.delete(edge.op)
    hostLog("agents", "end", { op: edge.op, child: edge.child, outcome: "stopped", why, place: edge.asked.place ?? "" })
    this.rows.forget(edge.parent)
    this.rows.childMoved(closed, false)
    void this.queue.drain()
    return { stopped: answer.stopped.length > 0 || edge.closedAt === undefined }
  }
}
