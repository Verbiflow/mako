import { harnessCloudRefusal, cloudUnavailableLine, nearestCloudHarness, runsInCloud, type CloudPlacement } from "../contracts/cloud-placement.js"
import type { JobDemand } from "../base/host-jobs.js"
import { hostWarn } from "../base/host-log.js"
import type { AgentsStarted, AgentsStartInput } from "../contracts/agent-tools.js"
import { errorMessage } from "../base/error-message.js"
import { ORCHESTRATION_VERSION, type AgentsCapabilities, type PlaceTarget, FIN_WORD, TREE_BUDGET, startRateWords, type ThreadParent, type TreeBudget } from "../contracts/agents.js"
import { capitalized, childGroup } from "../contracts/children.js"
import type { KeyedAdmission } from "../base/keyed-admission.js"
import type { FinRestarts } from "./fin-restarts.js"
import type { FinAtWork } from "./fin-cost-sampler.js"
import { resetWords } from "../contracts/account-usage.js"
import { deviceRoomWhy, placeFull, type DeviceParts, type DeviceRoom, type FinPlaceLimit } from "../contracts/fin-tuning.js"
import { cloneableMembers, unclonableLine, type FolderSource } from "../contracts/place-checkout.js"
import type { QueuedSpawn, ThreadStore } from "../threads/index.js"
import { DEVICE_CEILING } from "./fin-capacity.js"
import { macLoad, type MacLoad } from "./mac-capacity.js"
import { waitsOnLimit } from "./limit-moves.js"
import { HOUR_MS } from "./apex-messages.js"
import type { AgentPlaces } from "./agent-places.js"
import { apiRunUnreachable } from "@mako/protocol/device-runs"
import { localWords } from "@mako/protocol/computer-words"
import type { AgentsDeps } from "./agent-deps.js"
import { type Apex, HERE, parseQueued, placeOf, type StartRecord } from "./queued-starts.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import type { FinCallers } from "./fin-callers.js"

/** How often what waits looks again, for a limit the person raised or a Fin that ended unseen. */
const ROOM_EVERY_MS = 10_000

/** The job that looks every `ROOM_EVERY_MS`. */
export const ROOM_WATCH_JOB = "read this device's capacity"

/**
 * What the tree runs now, and what it started within its short window and within the hour: each `frees` is when enough
 * of those leave their window for one more start.
 */
type TreeCounts = { running: number; started: number; frees?: number; startedHour: number; freesHour?: number }

/** Why the cloud takes no Fin now, as a placement's facts say it (`CloudFinLimits.unavailable`). */
const CLOUD_CLOSED = {
  "no-cloud": "this account has no cloud plan",
  policy: "closed to Fins by the account",
  usage: "today's cloud spend is used up",
  price: "no price for a Fin there yet",
  unresolved: "its room couldn't be read",
  unavailable: "its room couldn't be read",
} as const

/** What `FinRoom` asks of the parts of the engine built on it. */
interface FinRoomEngine {
  drain(): Promise<void>
  waitsForRoom(spawn: QueuedSpawn, where: string): boolean
}

/** What `FinRoom` is built on. */
interface FinRoomParts {
  deps: Pick<AgentsDeps, "away" | "budget" | "capacity" | "cloud" | "cloudFins" | "cloudLimits" | "deviceMoves" | "finLimit" | "finLowered" | "folderSource" | "harnessLabel" | "harnessOrder" | "harnesses" | "jobs" | "lent" | "live" | "observeCapacity" | "places" | "projectCheckoutOf" | "remoteOf" | "verifySource">
  store: () => ThreadStore | undefined
  now: () => number
  stopped: () => boolean
  places: AgentPlaces | undefined
  starts: KeyedAdmission<StartRecord>
  restarts: FinRestarts
  index: FinIndex
  states: FinStates
  callers: FinCallers
  engine: FinRoomEngine
}

/**
 * How many Fins run at once, here, on each device and in the cloud: who holds a place, what's full and why, the tree's
 * starting rate, and the watch that reads the machine while something needs a place.
 */
export class FinRoom {
  private readonly deps: FinRoomParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly stopped: () => boolean
  private readonly places: AgentPlaces | undefined
  private readonly starts: KeyedAdmission<StartRecord>
  private readonly restarts: FinRestarts
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly callers: FinCallers
  private readonly engine: FinRoomEngine
  readonly budget: TreeBudget
  readonly stopRoomWatch: () => void
  /** On while the room watch has something to read the room for (`roomNeeded`). */
  private readonly roomDemand: JobDemand
  /** This Mac's load as a start last read it, which every answer carries while it's busy. */
  private mac: MacLoad | undefined

  constructor(parts: FinRoomParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.stopped = parts.stopped
    this.places = parts.places
    this.starts = parts.starts
    this.restarts = parts.restarts
    this.index = parts.index
    this.states = parts.states
    this.callers = parts.callers
    this.engine = parts.engine
    this.budget = { ...TREE_BUDGET, ...this.deps.budget }
    // Only while there's something to read the room for: a Fin here holding a place, or a start waiting for one
    // (`roomNeeded`). With neither, the job holds no timer, and an idle host reads no load and no process table.
    this.roomDemand = this.deps.jobs.demand("Fins at work or starts waiting here")
    this.stopRoomWatch = this.deps.jobs.every(ROOM_WATCH_JOB, ROOM_EVERY_MS, () => this.observe(true), { needs: [this.roomDemand] })
  }

  /** What a working Fin waits on when its turn only waits out its harness's usage limit: nothing of it runs till the reset. */
  limitWaitOf(conversation: string | undefined, harness: string, now: number): string | undefined {
    if (!conversation || this.deps.live.atWork(conversation)) return undefined
    const reset = this.deps.live.held(conversation)?.requests.find((request) => waitsOnLimit(request))
    const until = reset?.retry?.until ?? reset?.retry?.at
    return reset ? `${this.deps.harnessLabel(harness)}'s usage limit${until ? ` resets ${resetWords(until, now)}` : ""}` : undefined
  }

  /**
   * `mako:agents-capabilities`: what this device offers as a place for Fins, so a caller checks before it places one.
   * A stand-in for the runtime link's `advertise` frame, whose `slots` these are (`AgentsCapabilities`): once that
   * lands, the probe carries the harnesses and the version too, room is read from it alone, and this call goes.
   */
  capabilities(): AgentsCapabilities {
    const of = this.deviceLimit().atOnce
    const used = this.full(HERE) ? of : Math.min(of, this.working(HERE) + this.waitingForRoom(HERE))
    const cloud = this.cloudStanding()
    return { orchestration: { version: ORCHESTRATION_VERSION }, slots: { used, of }, harnesses: [...this.deps.harnesses()], ...(cloud && { cloud }), ...(this.deps.verifySource && { committedSource: 1 as const, projectSource: 1 as const }), ...(this.deps.projectCheckoutOf && { projectCheckout: 1 as const }), peers: 1 as const, files: 1 as const, longBriefs: 1 as const, ...(this.deps.deviceMoves && { moves: this.deps.deviceMoves }) }
  }

  /** Why a cloud machine doesn't run `harness`, as its definition declares; undefined when one does, or nothing declares it. */
  cloudKept(harness: string): Extract<CloudPlacement, { kind: "unavailable" }> | undefined {
    const placement = this.deps.cloud?.(harness)
    return placement?.kind === "unavailable" ? placement : undefined
  }

  /** The person's harness nearest `from` that runs in the cloud and is here (and among `offered`, when the cloud says what it runs). */
  async nearestCloud(from: string, offered?: readonly string[]): Promise<string | undefined> {
    const live = this.deps.harnesses()
    const order = [...((await this.deps.harnessOrder?.().catch(() => undefined)) ?? []), ...live]
    return nearestCloudHarness(order, (harness) => this.deps.cloud?.(harness), from, (harness) => live.includes(harness) && (!offered || offered.includes(harness)))
  }

  /** The refusal of `harness` for the cloud: why, then the nearest that runs there, or a device. */
  cloudWords(harness: string, keeps: Extract<CloudPlacement, { kind: "unavailable" }>, nearest: string | undefined, device?: string): string {
    return harnessCloudRefusal(this.deps.harnessLabel(harness), keeps, nearest ? { harness: nearest, label: this.deps.harnessLabel(nearest) } : undefined, device)
  }

  /** The harnesses here a cloud machine runs, and those it doesn't: what `agents_status` and `mako:agents-capabilities` say. */
  cloudStanding(): { runs: string[]; not?: string[] } | undefined {
    if (!this.deps.cloud) return undefined
    const live = this.deps.harnesses()
    const runs = live.filter((harness) => runsInCloud(this.deps.cloud!(harness)))
    const not = live.filter((harness) => !runs.includes(harness))
    return { runs, ...(not.length && { not }) }
  }

  /** This device's Fins at work against its number as `tree` reads them, and its load while it's busy, as every start's answer carries them. */
  placeWords(tree: string): Pick<AgentsStarted, "atOnce" | "mac"> {
    return {
      atOnce: this.deviceRoom(tree),
      ...this.mac?.busy && { mac: localWords(`This Mac is busy (${this.mac.why}): it starts anyway, so run builds and test suites one at a time.`) },
    }
  }

  /** This Mac's load now, every tree's working Fins counted; undefined without a reading of it. */
  async readMac(): Promise<MacLoad | undefined> {
    const reading = await this.deps.capacity?.read().catch((error: Error) => {
      hostWarn("agents", "this Mac's load couldn't be read; a start says nothing of it", { error: errorMessage({ error }) })
      return undefined
    })
    this.mac = reading ? macLoad(reading, this.working(HERE)) : undefined
    return this.mac
  }

  /**
   * The person's Fins at work in one place, every tree's, with the queued starts launching there; on this device, with
   * the operations it lends too, so its own Fins and another place's borrowed work share one pool.
   */
  working(where: string): number {
    return this.finsWorking(where) + (where === HERE ? (this.deps.lent?.() ?? 0) : 0)
  }

  /**
   * In the cloud, the account's own count of its machines running is the word, with those of this device's Fins it
   * hasn't counted yet. A cloud Fin whose machine could no longer confirm it, or never answered its stop, isn't one of them: five whose machines had
   * long been asleep held five of a plan's eight places here for a week (2026-12-20).
   */
  private finsWorking(where: string): number {
    const cloud = where === "cloud"
    const at = (this.store()?.edges().all ?? []).filter((edge) => placeOf(edge.asked.place) === where && this.states.occupies(edge) &&
      !(cloud && edge.placed && (edge.placed.unconfirmedAt === (edge.placed.epoch ?? 1) || edge.placed.stop?.unanswered !== undefined))).length
    return Math.max(at, cloud ? this.deps.cloudLimits?.().running ?? 0 : 0) + this.unwritten((launch) => launch.where === where)
  }

  /** This device's own Fins at work, without what it lends: what its advertisement says its own work holds. */
  workingHere(): number {
    return this.finsWorking(HERE)
  }

  /** Queued starts launching that have no edge yet, so nothing else counts them. */
  private unwritten(which: (launch: { where: string; tree: string }) => boolean): number {
    const edges = this.store()?.edges()
    let count = 0
    for (const start of this.starts.values()) if (start.launching && which(start.launching) && !edges?.byOp(start.op)) count += 1
    return count
  }

  /** What a place's Fins at once are held to: a device's own count, or the cloud's plan and spend (`placeFull`). */
  placeLimit(where: string): FinPlaceLimit {
    return where === "cloud" ? { place: "cloud", ...this.deps.cloudLimits?.() } : this.deviceLimit()
  }

  /** This device's number of Fins at once as it stands now, read once for an answer: it moves between reads (`FinCapacity`). */
  deviceLimit(): Extract<FinPlaceLimit, { place: "device" }> {
    const lowered = this.deps.finLowered?.()
    return { place: "device", atOnce: this.deps.finLimit?.() ?? DEVICE_CEILING, ...(lowered && { lowered }) }
  }

  /**
   * This device's Fins at work against its number (`DeviceRoom`), read once for an answer: `agents_status`, a start's
   * answer and a refused or queued start's words all say this, so what they say at one moment agrees. `tree`: the
   * asker's, whose own Fins here aren't counted as other Threads'.
   */
  deviceRoom(tree?: string, limit: Extract<FinPlaceLimit, { place: "device" }> = this.deviceLimit()): DeviceRoom {
    const parts = this.deviceParts(tree)
    const working = this.working(HERE)
    const why = deviceRoomWhy(working, limit, parts)
    return { working, of: limit.atOnce, ...parts, ...(why && { why }) }
  }

  /** Of this device's Fins at work: those outside `tree`, and what it runs for another place. */
  private deviceParts(tree: string | undefined): DeviceParts {
    const lent = this.deps.lent?.() ?? 0
    const others = tree === undefined ? 0 : (this.store()?.edges().all ?? []).filter((edge) => placeOf(edge.asked.place) === HERE && this.states.occupies(edge) && this.index.rootOf(edge.parent) !== tree).length +
      this.unwritten((launch) => launch.where === HERE && launch.tree !== tree)
    return { ...(others && { others }), ...(lent && { lent }) }
  }

  /** Why a place takes no more now, with `more` already starting there; undefined while it has room. `tree`: the asker's, for its words. */
  full(where: string, more: number = 0, tree?: string): string | undefined {
    return this.awayFull(where, more) ?? (this.places?.room(where) ? undefined
      : placeFull(this.placeLimit(where), this.working(where) + more, where === HERE ? this.deviceParts(tree) : {}))
  }

  /**
   * Why another device takes no more now, by what it last said of itself (`AgentsCapabilities.slots`): its own Fins
   * and other Apexes' count there, which this device can't see, so its word is the count. What this device is placing
   * there now, and `more`, come off it. Undefined while it has room, and for a place that was never asked.
   */
  awayFull(where: string, more: number = 0): string | undefined {
    const room = where === HERE ? undefined : this.places?.room(where)
    if (!room) return undefined
    const free = room.slots.of - room.slots.used - this.unwritten((launch) => launch.where === where) - more
    return free > 0 ? undefined : `the ${room.slots.of} ${FIN_WORD}s ${where.slice("device:".length)} runs at once are at work`
  }

  /** The places queued starts wait for room in, asked again what they have: one that gained room starts what waits. */
  async askRooms(): Promise<void> {
    const places = this.places
    if (!places) return
    const waiting = new Map<string, PlaceTarget>()
    for (const spawn of this.store()?.queuedSpawns() ?? []) {
      const queued = parseQueued(spawn)
      // What waits for room there, and what was on its way there when its device, or this host, stopped answering.
      if (queued?.away && !queued.away.stop && !queued.refused && !this.starts.has(spawn.op)) waiting.set(placeOf(queued.input.place), queued.away.target)
    }
    // The cloud's room is the account's reading, which the look's own drain reads (`observe`).
    for (const [where, target] of waiting) if (target.kind === "cloud") waiting.delete(where)
    if (!waiting.size) return
    const had = new Set([...waiting.keys()].filter((where) => places.room(where) && this.awayFull(where) === undefined))
    await Promise.all([...waiting].map(([where, target]) => places.capabilities(target, where)))
    if ([...waiting.keys()].some((where) => !had.has(where) && places.room(where) && this.awayFull(where) === undefined)) void this.engine.drain()
  }

  /**
   * Where a start that named no place goes when this device has no room for it: the first place, by facts and in this
   * order, that has the harness and room and is online. Here first, while it has room; then another of the person's
   * devices, the one with the most room first, as each says of itself (`mako:agents-capabilities`, which also says it's
   * online); then the cloud, once cloud Fins are open. This is scheduling, not judgment, so code decides it: the Apex
   * names a place only for a need. Undefined while here has room; `facts` when nothing else fits, for the refusal.
   *
   * `dip`: here had room for it within the last two minutes, and lost it to a shortage that may be over in seconds. It
   * stays here: another device may lack what its work needs, which only its brief says (one that was to test every
   * harness went to a device with one, 2026-12-21). `passing`: it moves while here is short for now, which its answer
   * says, with how to have it wait here instead.
   */
  async placeByFacts(apex: Apex, input: AgentsStartInput): Promise<{ place: string; because: string; passing?: string } | { facts: string } | { dip: string } | undefined> {
    const full = this.full(HERE)
    const queued = this.waitingForRoom(HERE)
    if (!full && queued === 0) return undefined
    const lowered = this.deviceLimit().lowered
    const taken = this.working(HERE) + queued
    if (lowered?.lately !== undefined && taken < lowered.lately)
      return { dip: `This device had room for it within the last two minutes and is short only for the moment (${lowered.why}).` }
    const passing = lowered && taken < lowered.normal
      ? `It went there only because this device is short for now (${lowered.why}); usually it takes ${lowered.normal} at once. If its work needs this device, stop it and start it again with place: here, where it waits for room.`
      : undefined
    // A host that reaches no other place has nothing to weigh: its refusal says only what's here.
    if (!this.deps.away && !this.deps.cloudFins) return undefined
    const places = this.places
    const harness = input.harness ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.harness : undefined)
    const facts: string[] = []
    const fits: Array<{ place: string; free: number; name: string }> = []
    const self = places ? await places.self().catch(() => undefined) : undefined
    // Another device works in its own checkout of the project's Git remote, or, for a project folder of several
    // repositories with no origin of its own, in its own folder of that project if it sets those up (`awayCheckout`).
    // With neither, no device fits, whatever its room: Mako never chooses a place only to refuse it as unavailable.
    const cwd = input.cwd ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.cwd : undefined)
    const remote = cwd ? await this.deps.remoteOf?.(cwd).catch(() => undefined) : undefined
    const weighs = Boolean(places && self && this.deps.away)
    const source: FolderSource | undefined = weighs && !remote && cwd ? await this.deps.folderSource?.(cwd).catch(() => undefined) ?? { kind: "none", why: "no-remote" } : undefined
    const project = source?.kind === "project" && cloneableMembers(source) !== undefined
    const devices = weighs && (remote || project) ? await this.deps.away!.devices().catch(() => []) : []
    if (weighs && !remote && !project) {
      const line = source && unclonableLine("another device", source)
      facts.push(`other devices: ${line ? line.charAt(0).toLowerCase() + line.slice(1, -1) : "this project has no Git remote (origin) for them to check out"}`)
    }
    // An API run's tree weighs only the places its key allows that accept API runs: it's never put anywhere else.
    const bound = this.callers.bindingOf(apex)
    await Promise.all(devices.filter((device) => device.id !== self).map(async (device) => {
      const where = `device:${device.name}`
      if (bound && apiRunUnreachable(bound, { kind: "device", id: device.id, name: device.name, ...(device.apiRuns !== undefined && { apiRuns: device.apiRuns }) })) return void facts.push(`${device.name}: not one of this API run's places`)
      const read = await places!.capabilities({ kind: "device", device: device.id, name: device.name }, where).catch(() => undefined)
      if (!read || "refused" in read) return void facts.push(`${device.name}: offline`)
      if (!remote && read.projectCheckout !== 1) return void facts.push(`${device.name}: needs Mako's update to work in a project folder of several repositories`)
      const free = read.slots.of - read.slots.used - this.unwritten((launch) => launch.where === where)
      if (harness && !read.harnesses.includes(harness)) return void facts.push(`${device.name}: no ${this.deps.harnessLabel(harness)} signed in`)
      if (free <= 0 || this.full(where)) return void facts.push(`${device.name}: full (${read.slots.used} of ${read.slots.of})`)
      fits.push({ place: where, free, name: device.name })
    }))
    fits.sort((a, b) => b.free - a.free || a.name.localeCompare(b.name))
    const best = fits[0]
    if (best) return { place: best.place, because: `on ${best.name}: here is full (${full ?? "others wait for room"}), and ${best.name} had room for ${best.free} more`, ...(passing && { passing }) }
    // The cloud only for a harness that runs there: one that doesn't is never sent there by the facts.
    const keeps = harness ? this.cloudKept(harness) : undefined
    const cloudBound = bound ? apiRunUnreachable(bound, { kind: "cloud" }) : undefined
    if (cloudBound) facts.push("cloud: not one of this API run's places")
    if (this.deps.cloudFins && !keeps && !cloudBound && !this.full("cloud")) return { place: "cloud", because: `in the cloud: here is full (${full ?? "others wait for room"}) and no other device of the person's had room`, ...(passing && { passing }) }
    const cloud = this.deps.cloudFins ? this.deps.cloudLimits?.() : undefined
    if (!cloudBound) facts.push(!this.deps.cloudFins ? "cloud: not open to Fins here" : keeps && harness ? `cloud: ${cloudUnavailableLine(this.deps.harnessLabel(harness))}` : cloud?.unavailable ? `cloud: ${CLOUD_CLOSED[cloud.unavailable]}` : "cloud: full")
    return { facts: facts.join("; ") }
  }

  /** The places a start may name that have room now, as a refused start offers them: " The cloud has room: pass place: cloud." */
  elsewhere(where: string): string {
    const open = (this.deps.places?.() ?? [HERE]).filter((place) => place !== where && !this.full(place))
    if (!open.length) return ""
    const named = open.map((place) => (place === HERE ? "this device" : place === "cloud" ? "the cloud" : place.slice("device:".length)))
    return ` ${capitalized(named.join(" and "))} ${open.length === 1 ? "has" : "have"} room: pass place: ${open.join(" or ")}.`
  }

  /** Something holds a place here, or waits for one: the room is read until its next look finds neither. */
  watchRoom(): void {
    this.roomDemand.set(true)
  }

  /** Whether a host that comes back with these Fins reads the room from now, as the last one did. */
  resumeRoom(edges: readonly ThreadParent[]): void {
    this.roomDemand.set(this.roomNeeded(edges.some((edge) => placeOf(edge.asked.place) === HERE && this.states.occupies(edge))))
  }

  /**
   * Whether the room watch has anything to read the room for: a Fin here at work (`atWork`), a start launching
   * without its edge yet, or one queued for a place. A Fin taking a place turns it on (`childMoved`), as does a start.
   */
  private roomNeeded(atWork: boolean): boolean {
    return atWork || this.restarts.size > 0 || this.unwritten(() => true) > 0 || (this.store()?.queuedSpawns().length ?? 0) > 0
  }

  /**
   * This device's Fins at work and their harnesses, for its capacity; with `sample`, each by its conversation too, so
   * what they cost is read. Only the periodic look samples: a start reads the machine, not every Fin's processes.
   */
  async observe(sample = false): Promise<void> {
    if (sample) void this.askRooms()
    const mix: Record<string, number> = {}
    const fins: FinAtWork[] = []
    for (const edge of this.store()?.edges().all ?? []) {
      if (placeOf(edge.asked.place) !== HERE || !this.states.occupies(edge)) continue
      const conversation = this.index.conversationOf(edge.child)
      const at = conversation ? this.bindingAtWork(conversation, this.index.harnessOf(edge)) : undefined
      const harness = at?.harness ?? this.index.harnessOf(edge)
      mix[harness] = (mix[harness] ?? 0) + 1
      if (at) fins.push(at)
    }
    const working = Object.values(mix).reduce((sum, count) => sum + count, 0)
    // The look that finds nothing at work and nothing waiting is the last until something is: its reading of none
    // still goes to the capacity below, so the mix isn't left at the last Fin's.
    this.roomDemand.set(this.roomNeeded(working > 0))
    if (this.deps.observeCapacity) await this.deps.observeCapacity(working, mix, sample ? fins : undefined).catch((error: Error) =>
      hostWarn("agents", "this device's capacity couldn't be read; it keeps its last", { error: errorMessage({ error }) }))
    // Every end and every rise in a place's room starts what waits at once; each look goes over the line again, so one
    // no event reached waits seconds, never for good.
    if (sample && !this.stopped() && (this.restarts.size || this.store()?.queuedSpawns().length)) {
      this.restarts.observed()
      void this.engine.drain()
    }
  }

  /**
   * Whose processes a Fin's conversation runs on now: its active binding, by the ID its harness's processes are owned
   * by, on that binding's harness. A switch of harness moves both, so a Fin is measured as the harness it runs on now.
   */
  private bindingAtWork(conversation: string, harness: string): FinAtWork {
    const control = this.deps.live.snapshot(conversation)?.control
    const binding = control?.bindings.find((each) => each.id === control.activeBindingId)
    return { conversation: binding?.id ?? conversation, harness: binding?.provider ?? harness }
  }

  /**
   * Starts ahead of a new one for room in a place, every tree's, with those the last host left at work here and still to
   * come back. Only what could go now: one that waits on another Fin, on its Apex's answer or on its device's holds
   * nobody up, however long it stays.
   */
  waitingForRoom(where: string): number {
    const queued = this.store()?.queuedSpawns().filter((spawn) => this.engine.waitsForRoom(spawn, where)).length ?? 0
    return queued + (where === HERE ? this.restarts.size : 0)
  }

  /**
   * A tree's Threads at work now, and those it started against its start rate, each start counted once
   * whether it's a written edge, a queue row, or a record under way between them (`StartRecord`).
   */
  treeCounts(root: string): TreeCounts {
    const store = this.store()
    if (!store) return { running: 0, started: 0, startedHour: 0 }
    let running = 0
    // Each start once, at the first time it was asked for: queued, then given its edge, or launching now.
    const started = new Map<string, number>()
    const at = (op: string, time: number) => started.set(op, Math.min(started.get(op) ?? time, time))
    const now = this.now()
    const visit = (parent: string, depth: number) => {
      if (depth > 10_000) return
      for (const edge of store.edges().children(parent)) {
        at(edge.op, edge.createdAt)
        if (this.states.occupies(edge)) running += 1
        visit(edge.child, depth + 1)
      }
    }
    visit(root, 0)
    for (const spawn of store.queuedSpawns()) if (spawn.tree === root) at(spawn.op, spawn.at)
    for (const start of this.starts.values()) if (start.launching?.tree === root) at(start.op, now)
    // A spawn still waiting holds its place in the window, however long it waits: it hasn't started yet.
    const waiting = new Set(store.queuedSpawns().filter((spawn) => spawn.tree === root && !store.edges().byOp(spawn.op)).map((spawn) => spawn.op))
    const within = (windowMs: number, limit: number) => {
      const recent = [...started].filter(([op, time]) => time > now - windowMs || waiting.has(op))
      // One more fits once all but limit - 1 of them have left: the start that many places from the oldest frees it.
      const aging = recent.filter(([op]) => !waiting.has(op)).map(([, time]) => time).sort((left, right) => left - right)
      const freeing = aging[recent.length - limit]
      return { count: recent.length, ...(freeing !== undefined && { frees: freeing + windowMs }) }
    }
    const short = within(this.budget.windowMs, this.budget.started)
    const hour = within(HOUR_MS, this.budget.hourly)
    return {
      running: running + this.unwritten((launch) => launch.tree === root),
      started: short.count,
      ...(short.frees !== undefined && { frees: short.frees }),
      startedHour: hour.count,
      ...(hour.frees !== undefined && { freesHour: hour.frees }),
    }
  }

  /**
   * A tree's Fins at any depth that show as working with no turn running, so they hold no place (`occupies`): a lead
   * waiting on its own Fins, a Fin waiting on a wait it armed, a command it left running, its move, or a question to
   * its lead. They're alive and not at work, so a status counts them apart from `running` rather than leaving them
   * unsaid. One waiting out a usage limit's reset isn't among them: a status counts it queued, as it waits to run.
   */
  treeWaiting(root: string): number {
    const store = this.store()
    if (!store) return 0
    const now = this.now()
    let waiting = 0
    const visit = (parent: string, depth: number) => {
      if (depth > 10_000) return
      for (const edge of store.edges().children(parent)) {
        if (!this.states.occupies(edge) && childGroup(this.states.stateOf(edge)) === "working" && !this.limitWaitOf(this.index.conversationOf(edge.child), this.index.harnessOf(edge), now)) waiting += 1
        visit(edge.child, depth + 1)
      }
    }
    visit(root, 0)
    return waiting
  }

  /** A tree's counts as an answer says them, against its start rate. */
  treeAnswer(counts: TreeCounts): AgentsStarted["tree"] {
    return { running: counts.running, started: counts.started, startedHour: counts.startedHour, of: { ...this.budget } }
  }

  /** The words refusing a start for its tree's start rate, of whichever window is full and frees last; undefined while both have room. */
  rateRefusal(counts: TreeCounts): string | undefined {
    const full = [
      ...(counts.startedHour >= this.budget.hourly ? [{ windowMs: HOUR_MS, started: counts.startedHour, frees: counts.freesHour }] : []),
      ...(counts.started >= this.budget.started ? [{ windowMs: this.budget.windowMs, started: counts.started, frees: counts.frees }] : []),
    ].sort((left, right) => (right.frees ?? Infinity) - (left.frees ?? Infinity)).at(0)
    return full && startRateWords(full, full.started, full.frees, this.now())
  }
}
