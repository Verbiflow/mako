import { hostLog, hostWarn } from "../base/host-log.js"
import type { AgentStrip, AgentsListInput, AgentsListResult } from "../contracts/agent-tools.js"
import { errorMessage } from "../base/error-message.js"
import { type AgentsNoticeFrom, type AgentsNoticeInput, type Placed, FIN_WORD, quietProgress, type Report, type ThreadParent, edgeStopped } from "../contracts/agents.js"
import { ChildStateSchema } from "../contracts/native-agents.js"
import type { ThreadStore } from "../threads/index.js"
import type { Notice } from "./agent-wakes.js"
import { namedUuid } from "./cloud-moves.js"
import type { ApexMessages } from "./apex-messages.js"
import type { AgentPlaces, AwayRefused, OutboxNotice, PlacedAsk } from "./agent-places.js"
import type { ReturnFence } from "@mako/protocol/moves"
import { createHash } from "node:crypto"
import { TreeEvidenceAskSchema, sameTreeEdge, noticeIdOf, treeNoticeIdentity, TreeEdgeSchema, treeEdgeRefusalText, type TreeEdgeAsk } from "@mako/protocol/tree-notices"
import type { AgentsDeps } from "./agent-deps.js"
import { type Apex, placeOf } from "./queued-starts.js"
import type { FinIndex } from "./fin-index.js"
import { FINISHED_CLOSE_MS, type FinStates } from "./fin-states.js"
import type { FinRows } from "./fin-rows.js"
import type { FinCallers } from "./fin-callers.js"
import type { StartQueue } from "./start-queue.js"

/** How soon an ask of the account's records that wasn't done is made again when its Fin is next heard of (`PlacedFins.recordPlaced`). */
const RECORD_RETRY_MS = 60_000

/** How long a move waits at most for the account's word on the records of Fins its Thread just started (`Agents.treeSettled`). */
const RECORD_SETTLE_MS = 10_000

/**
 * How soon a Fin on record that's heard from its own device again has its record asked for again (`PlacedFins.recordLost`):
 * a day. The account lets a record lapse only once its Apex's device was away for `TREE_EDGE_LEASE_MS` (30 days), so
 * the first day back finds it, and a Fin's device whose every notice comes itself (a build from before the account
 * held them) costs one ask a day.
 */
const RECORD_REASK_MS = 24 * 60 * 60_000

/** A device lists its Fins together. Each cloud Thread has a separate owner, even under the same parent. */
export function placedTargets(edges: readonly ThreadParent[]): ThreadParent[] {
  const targets = new Map<string, ThreadParent>()
  for (const edge of edges) {
    if (!edge.placed) continue
    const { target, moving } = edge.placed
    if ((moving || target.kind === "cloud") && edge.closedAt !== undefined) continue
    const key = moving?.thread ?? (target.kind === "device" ? target.device : target.thread)
    targets.set(`${edge.parentSession}\n${key}`, edge)
  }
  return [...targets.values()]
}

/** A device's word on a Fin's standing, as every device orders them: the host that said it, by its generation, and its count of sayings (`Placed.said`). */
type SaidMark = NonNullable<Placed["said"]>

/** Whether `next` is a newer word of a Fin's device than `said`, the mark kept on the edge: by the host's generation, then its count. */
function newerSaid(said: SaidMark | undefined, next: SaidMark): boolean {
  return !said || next.owner > said.owner || (next.owner === said.owner && next.seq > said.seq)
}

/** What `PlacedFins` asks of the parts of the engine built on it. */
interface PlacedFinsEngine {
  retryStops(now?: boolean): void
  stopHeard(edge: ThreadParent): void
  noticeFor(edge: ThreadParent, report: Report, wake?: string): Notice | undefined
}

/** What `PlacedFins` is built on. */
interface PlacedFinsParts {
  deps: Pick<AgentsDeps, "tree">
  store: () => ThreadStore | undefined
  now: () => number
  generation: number
  stopped: () => boolean
  messages: ApexMessages
  places: AgentPlaces | undefined
  index: FinIndex
  states: FinStates
  rows: FinRows
  callers: FinCallers
  queue: StartQueue
  engine: PlacedFinsEngine
}

/** A place's word on a Fin that didn't come: why, and whether a passive look found its cloud machine asleep. */
export type MissedStanding = { unconfirmed: string; asleep?: true }

/**
 * This device's record of its Fins on other devices and in the cloud: how each stands by its device's last word, the
 * account's records of them, and the notices held here for Apexes elsewhere.
 */
export class PlacedFins {
  private readonly deps: PlacedFinsParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly generation: number
  private readonly stopped: () => boolean
  private readonly messages: ApexMessages
  private readonly places: AgentPlaces | undefined
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly rows: FinRows
  private readonly callers: FinCallers
  private readonly queue: StartQueue
  private readonly engine: PlacedFinsEngine
  /**
   * A failed check qualifies the cached reading until that Fin speaks again or a new turn supersedes it. `asleep`: the
   * check was a passive look that found its machine asleep, so it's asked again once its Thread is heard awake.
   */
  readonly unconfirmedCloud = new Map<string, { epoch: number; why: string; asleep?: true }>()
  /** Cloud Threads whose Fins found asleep are being asked again after a wake: one ask at a time each (`heardAwake`). */
  private readonly askingAwake = new Set<string>()
  /** By cloud Thread: the wakes this host heard of it, so a look that was out across one knows its answer is older. */
  private readonly wakesHeard = new Map<string, number>()
  /** Fins placed elsewhere with a message, an answer or a stop of their Apex's on its way to them: what their device says meanwhile may be from before it (`placedStands`). */
  private readonly placedSending = new Map<string, number>()
  /** Those whose device said how they stand while one was on its way: asked again once it has settled (`touchPlaced`). */
  private readonly placedMissed = new Set<string>()
  /** Asks of the account's records under way, by the Fin's start: one at a time each (`recordPlaced`). */
  private readonly recording = new Map<string, Promise<void>>()
  /** By start: when the account was last asked for a record it hasn't answered as done. */
  private readonly recordAsked = new Map<string, number>()
  /** By a Fin's start: when its record was last asked again for its notice coming from its device (`recordLost`). */
  private readonly recordReasked = new Map<string, number>()
  /** How each Fin here whose Apex is elsewhere stood when its device last said so, and this host's count of sayings (`standingOf`). */
  private readonly standingSaid = new Map<string, boolean>()
  private standingSeq = 0

  constructor(parts: PlacedFinsParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.generation = parts.generation
    this.stopped = parts.stopped
    this.messages = parts.messages
    this.places = parts.places
    this.index = parts.index
    this.states = parts.states
    this.rows = parts.rows
    this.callers = parts.callers
    this.queue = parts.queue
    this.engine = parts.engine
  }

  /**
   * Waits, at most `RECORD_SETTLE_MS`, for the account's word on each open Fin `thread` leads elsewhere that isn't on
   * record yet (`recordPlaced`), so a move weighs its tree (`treePlace`) as it will stand and not as it stood a moment
   * after a start. A Fin placed on another device is on record only once the account answered, which takes a round
   * trip after its start answered: an Apex moved in between was refused as if its Fin's reports reached it only here.
   * An ask already under way is waited for; one that wasn't done is made again now, whenever the last was. A Fin the
   * account refuses, or can't be asked about, stays off record, and keeps its Apex here as before.
   */
  async treeSettled(thread: string): Promise<void> {
    const store = this.store()
    if (!store || !this.deps.tree?.open()) return
    if (this.localFins(thread).length) await this.deps.tree.loadConsent?.()
    const pending = store.edges().children(thread).flatMap((edge) => {
      if (!edge.placed || edge.placed.recorded || edge.closedAt !== undefined) return []
      this.recordPlaced(edge.child, "now")
      const asked = this.recording.get(edge.op)
      return asked ? [asked] : []
    })
    if (!pending.length) return
    const began = performance.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<"late">((done) => { timer = setTimeout(() => done("late"), RECORD_SETTLE_MS) })
    try {
      const settled = await Promise.race([Promise.all(pending).then(() => "settled" as const), late])
      hostLog("agents", "a move waited for its Fins' records", { thread, fins: pending.length, settled, ms: Math.round(performance.now() - began) })
    } finally {
      clearTimeout(timer)
    }
  }

  /** Only starts whose running child and parent Session we own can acquire an account route. */
  localFins(thread: string): ThreadParent[] {
    const store = this.store()
    if (!store) return []
    return store.edges().children(thread).filter((edge) => !edge.remote && !edge.placed && edge.closedAt === undefined)
  }

  /**
   * Fins placed elsewhere, asked of their places how they stand: one call for each Apex and place, which also tells
   * that place this device hears again. A start asks, so work this device didn't send a Fin (the person writing to it
   * there) is known; only one that goes to the cloud waits for the answer, of the Fins there. A place that can't be asked leaves what this device keeps.
   * All cloud checks are passive, including admission and reconciliation after a message.
   */
  async reconcilePlaced(edges: readonly ThreadParent[], reconnect = false): Promise<void> {
    const asked = placedTargets(edges)
    const missed = (await Promise.all(asked.map(async edge => {
      const result = await this.listAway(this.index.apexOfEdge(edge), edge, {})
      if (!("unconfirmed" in result)) return []
      if (reconnect && edge.placed?.working && edge.placed.said) await this.savedEvidence(edge)
      return [edge]
    }))).flat()
    // One line for the sweep: a cloud Fin's machine asleep answers none of them, for as long as it stays open.
    if (missed.length) hostLog("agents", "Fins in other places couldn't be confirmed; what they last said stands", { asked: asked.length, missed: missed.length, places: [...new Set(missed.map((edge) => placeOf(edge.asked.place)))].join(" ") })
  }

  /**
   * A place's own word on the Fins one Apex placed there (`mako:agents-list`), kept: each Fin's work as that place
   * says it, unless this device set it to work meanwhile. A failed lookup says why the cached row stands.
   */
  async listAway(apex: Apex, edge: ThreadParent, input: AgentsListInput): Promise<{ children: AgentStrip[] } | MissedStanding> {
    const target = edge.placed?.target
    const cloud = target?.kind === "cloud" || edge.placed?.moving !== undefined
    const before = new Map<string, number>()
    if (cloud) before.set(edge.child, edge.placed?.epoch ?? 1)
    else if (target?.kind === "device") {
      for (const { child, placed } of this.store()!.edges().children(apex.thread)) {
        if (placed?.target.kind === "device" && placed.target.device === target.device && !placed.moving) before.set(child, placed.epoch ?? 1)
      }
    }
    const thread = target?.kind === "cloud" ? target.thread : undefined
    const wakes = thread ? this.wakesHeard.get(thread) ?? 0 : 0
    const listed = await this.askPlace<Extract<AgentsListResult, { children: AgentStrip[] }>>(apex, edge, "mako:agents-list", cloud ? { ...input, ended: true } : input, "list")
    if ("refused" in listed) {
      const missed = this.missedStanding(edge, listed.why, listed.asleep)
      // Its machine was heard awake after this look left: the look's "asleep" is older than that, so it's asked again.
      if (missed.asleep && thread && (this.wakesHeard.get(thread) ?? 0) !== wakes) void this.reconcilePlaced([this.store()?.edges().of(edge.child) ?? edge])
      return missed
    }
    if (!Array.isArray(listed.children) || listed.children.some(strip => !strip?.child))
      return this.missedStanding(edge, "The owner returned no usable list.")
    if (cloud) {
      const rows = listed.children.filter(strip => strip.child === edge.child)
      const row = rows[0]
      if (rows.length !== 1 || !row?.said || row.under !== undefined || row.unconfirmed !== undefined ||
          !Number.isSafeInteger(row.said.owner) || !Number.isSafeInteger(row.said.seq) ||
          !ChildStateSchema.safeParse(row.state).success || row.state.kind === "queued")
        return this.missedStanding(edge, `The cloud owner could not confirm this Fin under its parent. Use agents_read with child ${edge.child} and view saved for the parent’s records.`)
      const current = this.store()?.edges().of(edge.child)
      // The machine is up and holds this Fin: a stop kept for it can be answered now.
      if (current?.placed?.stop && current.op === edge.op) this.engine.stopHeard(current)
      if (!current?.placed || current.op !== edge.op || current.closedAt !== undefined || current.placed.stop ||
          (current.placed.epoch ?? 1) !== before.get(edge.child) || this.placedSending.has(edge.child) ||
          !newerSaid(current.placed.said, row.said))
        return this.missedStanding(edge, "The Fin changed during the check. List it again for its current status.")
    }
    for (const strip of listed.children) {
      const epoch = before.get(strip.child)
      if (epoch !== undefined) this.placedStands(strip.child, strip.state.kind === "working" || strip.state.kind === "starting", epoch, strip.said)
    }
    return { children: listed.children.filter(strip => strip.under || before.has(strip.child)) }
  }

  missedStanding(edge: ThreadParent, why: string, asleep?: true): MissedStanding {
    // Only a Fin at work is in doubt while its machine sleeps: one idle or finished there is as it last said.
    const sleeping = asleep && edge.placed?.working ? asleep : undefined
    // A late failure cannot qualify a newer notice or a turn sent while the check was in flight. An edge closed by now,
    // as a fence closes it before its list returns here, has nothing left to confirm.
    if (edge.placed?.target.kind === "cloud") {
      const store = this.store()
      const kept = store?.edges().of(edge.child)
      const current = kept?.placed
      if (store && kept?.op === edge.op && kept.closedAt === undefined && current?.target.kind === "cloud" && current.target.thread === edge.placed.target.thread &&
          current.epoch === edge.placed.epoch && current.said?.owner === edge.placed.said?.owner && current.said?.seq === edge.placed.said?.seq) {
        const epoch = current.epoch ?? 1
        this.unconfirmedCloud.set(edge.child, { epoch, why, ...(sleeping && current.working && { asleep: sleeping }) })
        if (current.working && current.unconfirmedAt !== epoch) store.keepPlaced(edge.child, { unconfirmedAt: epoch })
      }
    }
    return { unconfirmed: why, ...(sleeping && { asleep: sleeping }) }
  }

  /**
   * A cloud Thread this host heard awake (a call answered there, or its events came): each Fin of this host's Apexes
   * whose machine a passive look last found asleep there is asked how it stands now, as a relink asks, since nothing
   * else tells this host its machine woke unless the Fin itself says something.
   */
  heardAwake(thread: string): void {
    this.wakesHeard.set(thread, (this.wakesHeard.get(thread) ?? 0) + 1)
    const store = this.store()
    if (!store) return
    const woke: ThreadParent[] = []
    for (const [child, missed] of this.unconfirmedCloud) {
      const edge = store.edges().of(child)
      const placed = edge?.placed
      if (!missed.asleep || !edge || edge.closedAt !== undefined || placed?.target.kind !== "cloud" || placed.target.thread !== thread ||
          (placed.epoch ?? 1) !== missed.epoch || placed.moving) continue
      woke.push(edge)
    }
    if (!woke.length || this.askingAwake.has(thread)) return
    this.askingAwake.add(thread)
    void this.reconcilePlaced(woke).finally(() => this.askingAwake.delete(thread))
  }

  /**
   * A placed Fin's work as its device said it, kept on its edge, so its tree's budget counts it after a restart too.
   * `epoch` is this device's count for the Fin when that word was asked for: one it set to work since, or is sending
   * to now, keeps what this device knows, which is newer.
   */
  private placedStands(child: string, working: boolean, epoch: number, said?: SaidMark, machine?: Placed["machine"], passive = false): void {
    const store = this.store()!
    const edge = store.edges().of(child)
    if (!edge?.placed || (edge.placed.epoch ?? 1) !== epoch) return
    if (this.placedSending.get(child)) return void this.placedMissed.add(child)
    // Only the newest word of its device, by the mark kept with `working`: an older one, replayed or late, changes nothing.
    if (said && !newerSaid(edge.placed.said, said)) return
    this.unconfirmedCloud.delete(child)
    // At work there with its delegation closed here: someone on its device sent it on, so it's open here too.
    const reopened = working && edge.closedAt !== undefined ? store.reopenEdge(child, this.now()) : undefined
    const changed = (edge.placed.working ?? false) !== working || reopened !== undefined
    if (!changed && !said) return
    // The mark and the work are one write, so a restart never finds one without the other.
    const kept = store.keepPlaced(child, { ...(changed && { working }), ...(said && { said }), ...(machine && { machine }), unconfirmedAt: undefined }) ?? reopened ?? edge
    if (!changed) return
    hostLog("agents", "placed Fin stands", { child, working, place: edge.asked.place ?? "", ...(said && { owner: said.owner, seq: said.seq }) })
    this.rows.forget(edge.parent)
    // Reading saved context must not launch queued work, send a brief or change a delegation.
    if (passive) return
    this.rows.childMoved(kept, false)
    if (!working) void this.queue.drain()
  }

  /**
   * How a placed Fin stood as its device sent a notice. It's taken when that device had heard everything this one sent
   * the Fin. One from before a message reached it says nothing of the turn that message started, so its device is
   * asked instead.
   */
  standingHeard(child: string, standing: AgentsNoticeInput["standing"], place?: AgentsNoticeFrom["place"]): void {
    const edge = this.store()!.edges().of(child)
    if (!standing || !edge?.placed) return
    const epoch = edge.placed.epoch ?? 1
    this.engine.stopHeard(edge)
    // A queued cloud update can outlive a stop or a new message. It must describe this exact turn. One from before a
    // message reached its machine is no word on the turn that message started, but it's no reason to stop asking either:
    // its machine is asked below, as a device is. Dropped, a message whose answer was lost and that never arrived left
    // the Fin at work here for good once its machine slept, so its edge never closed as finished. The kept-stop check
    // is the backstop: today `stopHeard` above resends the stop first, and that send in flight sets the notice aside.
    if (edge.placed.target.kind === "cloud" && (standing.heard > epoch || edge.placed.stop || edge.closedAt !== undefined)) return
    const machine = place?.kind === "cloud" ? { name: place.machine, generation: place.generation } : undefined
    const last = edge.placed.machine
    if (last && machine && (last.name !== machine.name || machine.generation < last.generation)) return
    if (standing.heard < epoch) {
      if (!this.placedSending.get(child)) void this.reconcilePlaced([edge])
      return
    }
    // Only the newest said, by the mark on the edge (`Placed.said`): a notice replayed, or on its way while the Fin's
    // standing changed, arrives after the word that says so and changes nothing, after a restart too.
    this.placedStands(child, standing.working, epoch, { owner: standing.owner, seq: standing.seq }, machine)
  }

  /**
   * One of an Apex's calls that changes what a Fin it placed does: a message, an answer or a stop. It goes with the
   * count this device will keep once it has reached the Fin (`Placed.epoch`), and while it's on its way what the
   * Fin's device says of it is set aside, since that may be from before the call arrived.
   */
  async touchPlaced<Answer extends object>(apex: Apex, edge: ThreadParent, channel: string, input: PlacedAsk, what: string, forwards?: string): Promise<{ answer: Answer | AwayRefused; epoch: number }> {
    const epoch = (edge.placed?.epoch ?? 1) + 1
    this.placedSending.set(edge.child, (this.placedSending.get(edge.child) ?? 0) + 1)
    try {
      const answer = await this.askPlace<Answer>(apex, edge, channel, input, what, forwards, epoch)
      // The place answered that it doesn't hold this Fin by the ID this device sent: say so by its name and place,
      // not as "No Fin of this Thread is named <an ID the caller never wrote>".
      if ("refused" in answer && answer.refused === "unknown-child") {
        const cloud = edge.placed?.target.kind === "cloud"
        const place = cloud ? "the cloud" : placeOf(edge.asked.place).replace(/^device:/, "")
        return { answer: { ...answer, why: `${edge.name} runs ${cloud ? "in" : "on"} ${place}, and ${place} doesn't hold it for this Thread now: it may have ended or moved there. agents_list shows where each ${FIN_WORD} is.` }, epoch }
      }
      return { answer, epoch }
    } finally {
      const left = (this.placedSending.get(edge.child) ?? 1) - 1
      if (left > 0) this.placedSending.set(edge.child, left)
      else {
        this.placedSending.delete(edge.child)
        if (this.placedMissed.delete(edge.child)) void this.reconcilePlaced([edge])
      }
    }
  }

  /** A save proves identity only. An upgrade can also leave an idle update which neither side
   * alone can use. Compare the report already held here, the original turn and both marks. */
  async savedEvidence(edge: ThreadParent): Promise<string | undefined> {
    const placed = edge.placed
    const tree = this.deps.tree
    const store = this.store()
    const execution = store?.execution(edge.parentSession)
    if (!store || !tree?.evidence || !tree.open() || !placed?.recorded || placed.target.kind !== "cloud" ||
        placed.moving || placed.stop || edge.closedAt !== undefined || !placed.session ||
        placed.conversation !== namedUuid(edge.op) || execution?.state !== "here" ||
        store.apiRun(edge.parent) || this.placedSending.has(edge.child)) return
    const apex = { thread: edge.parent, session: edge.parentSession }
    const report = store.reportsOf(edge.child).at(-1)
    const reportSha256 = report && createHash("sha256").update(treeNoticeIdentity({
      id: noticeIdOf(edge.child, report.id), parent: apex, child: edge.child, report,
    })).digest("hex")
    const ask = TreeEvidenceAskSchema.safeParse({
      edge: { op: edge.op, apex, child: edge.child, place: placed.target }, session: placed.session, reportSha256,
    }).data
    if (!ask) return
    const proof = await tree.evidence(ask).catch(() => null)
    if (!proof || !sameTreeEdge(ask.edge, proof.ask.edge) || proof.ask.session !== ask.session ||
        proof.ask.reportSha256 !== reportSha256 || this.stopped() || this.store() !== store || !tree.open()) return
    const current = store.edges().of(edge.child)
    const now = current?.placed
    const owner = store.execution(edge.parentSession)
    if (!current || current.op !== edge.op || current.parent !== edge.parent || current.parentSession !== edge.parentSession ||
        current.closedAt !== undefined || !now?.recorded || now.moving || now.stop || now.target.kind !== "cloud" ||
        now.target.thread !== placed.target.thread || now.session !== placed.session || now.conversation !== placed.conversation ||
        now.epoch !== placed.epoch || owner?.state !== "here" || owner.generation !== execution.generation || store.apiRun(edge.parent) ||
        this.placedSending.has(edge.child) || store.reportsOf(edge.child).at(-1)?.id !== report?.id ||
        (now.machine && (now.machine.name !== proof.machine || now.machine.generation > proof.generation))) return
    const standing = proof.standing
    const epoch = now.epoch ?? 1
    // A passive list can advance this writer's mark after the report was taken.
    // Idle must still be newer than every mark the parent saw on this turn.
    if (standing && reportSha256 && !standing.working && now.working && standing.heard === epoch &&
        now.said?.owner === standing.before.owner && now.said.seq >= standing.before.seq &&
        standing.owner === standing.before.owner && newerSaid(now.said, standing) && (now.machine?.generation ?? 1) === proof.generation) {
      this.placedStands(edge.child, false, epoch, { owner: standing.owner, seq: standing.seq },
        { name: proof.machine, generation: proof.generation }, true)
    }
    if (proof.release) return `The account verified the original journal in Session ${ask.session} at release ${proof.release}, machine generation ${proof.generation}. This does not restore control.`
  }

  /**
   * This device is back on its account (its link opened, or its host started): each place holding Fins it placed is
   * asked once how they stand, which is kept (`listAway`). What a Fin posted to the account while this device was off
   * comes by itself, as this device's link says it takes notices; the ask is still made of every place, since how a
   * Fin stands with nothing to report is in no notice, and a place from before the account held notices, or whose Fin
   * the account has no record of, sends what it kept only once it hears this device again. A cloud Thread's machine
   * asleep isn't woken to be asked. The stops this device kept for places it couldn't reach go too, each Fin it placed
   * is put on record with the account or taken off it as its edge stands (`recordPlaced`), and what Fins here kept for
   * the account goes.
   */
  knock(): void {
    const store = this.store()
    this.messages.flush()
    if (!store || !this.places || this.stopped()) return
    this.places.linked()
    if (store.edges().all.some((edge) => edge.remote?.source)) void this.deps.tree?.loadConsent?.().then(() => this.places?.linked())
    this.engine.retryStops(true)
    const placed = store.edges().all.filter((edge) => edge.placed)
    for (const edge of placed) this.recordPlaced(edge.child, "now")
    void this.reconcilePlaced(placed, true)
  }

  /**
   * The account's record of a Fin this device placed elsewhere follows the Fin's edge here: kept while its delegation
   * is open, and ended once it's closed: stopped, by its Apex, the person or an archive, or closed as finished
   * (`closeFinished`). A Fin opened again (sent on, or heard from) is put on record again. The edge says whether the account has it (`Placed.recorded`),
   * written once the account answered, so a host that restarts asks only for what's still owed. An ask not done (this
   * device isn't listed as the owner of its Apex's Session yet, the account can't be reached, or it keeps no records)
   * is made again when this device is back on its account and when the Fin is next heard of, no sooner than
   * `RECORD_RETRY_MS` after the last; until it's done the Fin's notices come from its device itself.
   */
  recordPlaced(child: string, when?: "now"): void {
    const tree = this.deps.tree
    const store = this.store()
    const edge = store?.edges().of(child)
    if (!tree || !store || !edge?.placed || this.stopped() || !tree.open()) return
    // Kept while its delegation is open and the Fin has been at work within `FINISHED_CLOSE_MS`; ended once it's
    // closed (stopped, or closed as finished) or idle that long (`placedIdle`).
    const keep = edge.closedAt === undefined && !this.placedIdle(edge)
    const op = edge.op
    if (keep === (edge.placed.recorded === true) || this.recording.has(op)) return
    if (when !== "now" && this.now() - (this.recordAsked.get(op) ?? -Infinity) < RECORD_RETRY_MS) return
    const target = edge.placed.target
    const record = TreeEdgeSchema.safeParse({ op, apex: { thread: edge.parent, session: edge.parentSession }, child, place: target.kind === "device" ? { kind: "device", device: target.device } : { kind: "cloud", thread: target.thread } })
    // A start with no start's form (an edge from before starts had one) names no Session the account could hold it to.
    if (!record.success) return
    // A record ended because its Fin was stopped is one its Fin's next post never brings back; one that finished is.
    const ask: TreeEdgeAsk = keep ? { ask: "keep", edge: record.data } : { ask: "end", op, why: edgeStopped(edge) ? "stopped" : "finished" }
    this.recordAsked.set(op, this.now())
    const asked = tree.edge(ask).then(
      (answer) => {
        if (answer === "unserved") return hostLog("agents", "Fin's record not asked", { op, child, ask: ask.ask, why: "the account keeps no records of Fins" })
        if (!answer.ok) return hostWarn("agents", "Fin's record refused", { op, child, ask: ask.ask, refused: answer.reason, why: treeEdgeRefusalText(answer.reason) })
        this.recordAsked.delete(op)
        store.keepPlaced(child, { recorded: keep ? true : undefined })
        hostLog("agents", keep ? "Fin on record with the account" : "Fin's record ended", { op, child, place: edge.asked.place ?? "" })
      },
      (error: Error) => hostLog("agents", "Fin's record not asked", { op, child, ask: ask.ask, why: errorMessage({ error }) }),
    ).finally(() => {
      this.recording.delete(op)
      // Its edge may have closed or opened while the account was asked.
      this.recordPlaced(child)
    })
    this.recording.set(op, asked)
  }

  /**
   * A Fin this device has on record with the account sent a notice from its own device: its device found no record
   * there (it lapsed while this device was away, `TREE_EDGE_LEASE_MS`), or it's a build that never posts to the
   * account. Either way the record is asked for again, at most once a `RECORD_REASK_MS`, so the Fin's next notices go
   * through the account and the two devices needn't be on at once again.
   */
  recordLost(child: string): void {
    const edge = this.store()?.edges().of(child)
    if (!edge?.placed?.recorded || edge.closedAt !== undefined || !this.deps.tree?.open()) return
    if (this.now() - (this.recordReasked.get(edge.op) ?? -Infinity) < RECORD_REASK_MS) return
    this.recordReasked.set(edge.op, this.now())
    hostLog("agents", "Fin's record asked for again", { op: edge.op, child, why: "its notice came from its device, not the account" })
    this.store()?.keepPlaced(child, { recorded: undefined })
    this.recordPlaced(child, "now")
  }

  /**
   * Whether a Fin this device placed elsewhere is idle past `FINISHED_CLOSE_MS`, as far as this device knows: its device
   * said it isn't at work, and nothing this device saw of it is newer than that (`placedLast`). Its
   * record ends then, whatever it still asks, since it reports again only once something sets it to work, which keeps
   * it again: its Apex's message or answer here, or its next notice (`recordHeld`, `recordLost`). So a tree keeps
   * records only for the Fins it started or heard from within that time, and those still at work.
   */
  placedIdle(edge: ThreadParent): boolean {
    if (!edge.placed || edge.placed.working) return false
    return this.now() - this.states.placedLast(edge) >= FINISHED_CLOSE_MS
  }

  /**
   * The account delivered a notice of a Fin: it may have brought the Fin's record back itself, from the Fin's own post
   * after the record ended as finished or lapsed (`TreeNotices.revive`), with neither device asking this one; or it
   * may be delivering what was held under a record that's ending. Which, this device can't tell from the delivery, so
   * it says nothing of the record and asks again as the edge stands now (`recordPlaced`): a report opens a Fin closed as
   * finished and is news of it, which keeps the record; one this device would end has nothing kept for it, and a
   * record brought back for it lapses in its time.
   */
  recordHeld(child: string): void {
    const edge = this.store()?.edges().of(child)
    if (!edge?.placed || edge.placed.recorded) return
    this.recordPlaced(child, "now")
  }

  /**
   * The notices of Fins here whose Apex is on another device that no such device has taken yet, oldest first
   * (`AgentPlaces`). One the account refused for good is out of it, and stays unheard (`ThreadStore.refuseNotice`).
   */
  outbox(): OutboxNotice[] {
    const store = this.store()
    if (!store) return []
    const edges = store.edges()
    const waiting = store.undeliveredReports()
    const refused = waiting.length ? store.refusedNotices() : undefined
    return waiting.flatMap(({ report }) => {
      const edge = edges.of(report.child)
      if (edge?.remote?.source && store.execution(edge.parentSession)?.state !== "elsewhere") return []
      return edge?.remote && !quietProgress(report) && !refused?.has(report.id) && this.engine.noticeFor(edge, report) ? [{ edge, report }] : []
    })
  }

  /** Whether a notice of a Fin here is on its way to the account: work this machine stays up for (`AgentPlaces.posting`). */
  posting(): boolean {
    return this.places?.posting() ?? false
  }

  /** This machine's link to the account is up, or its credential renewed: the notices it kept go now (`AgentPlaces.renewed`). */
  accountLinked(): void {
    this.places?.renewed()
    this.messages.flush()
    // On the cloud machine an Apex moved to, the account relays its calls for its Fins on devices: a stop or a record's
    // ask that waited for it goes now.
    const store = this.store()
    if (!store || !this.places?.relays() || this.stopped()) return
    this.engine.retryStops(true)
    for (const edge of store.edges().all) if (edge.placed) this.recordPlaced(edge.child, "now")
  }

  /** How a Fin here whose Apex is elsewhere stood when its device last said so. */
  standingLastSaid(child: string): boolean | undefined {
    return this.standingSaid.get(child)
  }

  /**
   * How a Fin here stands as its device sends a notice of `report`: whether it holds a place, and the newest of its
   * Apex's messages it has heard. One that asks through its harness waits on the answer, whatever its turn shows as
   * the ask is made.
   */
  standingOf(edge: ThreadParent, report: Report): NonNullable<AgentsNoticeInput["standing"]> {
    const asks = report.implicit === true && (report.status === "blocked" || report.status === "needs-input")
    const working = !asks && this.states.occupies(edge)
    this.standingSaid.set(edge.child, working)
    return { heard: edge.remote?.heard ?? 1, working, ...this.saidNow() }
  }

  /**
   * This host's next word on a Fin here, in the order every device sorts its words by: its generation, which a host
   * that restarts takes afresh and higher, then its count of sayings in this life.
   */
  saidNow(): SaidMark {
    this.standingSeq += 1
    return { owner: this.generation, seq: this.standingSeq }
  }

  /** An Apex on another device sets its Fin here to work, or stops it: its device knows that from its own call, so it isn't said back (`restate`). */
  toldBy(apex: Apex, edge: ThreadParent, working: boolean): void {
    if (apex.away && edge.remote) this.standingSaid.set(edge.child, working)
  }

  /** A Fin here stands otherwise than its Apex's device last heard: its last report goes again, saying how (`AgentPlaces.restate`). */
  restate(edge: ThreadParent): void {
    const report = this.index.latest.get(edge.child)
    if (report && !quietProgress(report) && !this.store()?.refusedNotices().has(report.id) && this.engine.noticeFor(edge, report)) this.places?.restate({ edge, report })
  }

  /** A message, an answer or a stop of an Apex on another device reached its Fin here: the count it came with is the newest this Fin heard (`RemoteParent.heard`). */
  heardFrom(apex: Apex, edge: ThreadParent): void {
    if (apex.away?.epoch !== undefined && edge.remote) this.store()!.keepHeard(edge.child, apex.away.epoch)
  }

  /** One of this Apex's operations on a Fin it placed, answered by the Fin's device (`AgentPlaces.ask`). */
  async askPlace<Answer extends object>(apex: Apex, edge: ThreadParent, channel: string, input: PlacedAsk, what: string, forwards?: string, epoch?: number): Promise<Answer | AwayRefused> {
    const caller = await this.callers.callerOf(edge.placed?.routed ? { ...apex, session: edge.parentSession } : apex, forwards, epoch)
    if ("refused" in caller) return caller
    if (!this.places || !edge.placed) return { refused: "unavailable", why: `${edge.name} isn't placed anywhere this device can reach.` }
    let target = edge.placed.target
    if (edge.placed.moving) {
      const route = { ...edge.placed.moving, child: edge.child, op: edge.op }
      const location = await this.deps.tree?.location?.(route)
      if (!location || location === "pending") return { refused: "unavailable", why: "Mako is confirming where " + edge.name + " runs. Check its status again before sending work." }
      const store = this.store()
      const current = store?.edges().of(edge.child)
      if (!current?.placed || current.op !== edge.op || current.closedAt !== edge.closedAt)
        return { refused: "unavailable", why: "The Fin changed while it was moving. Check its status again." }
      if (location === "cloud" && current.placed.moving?.move === route.move)
        store?.keepPlaced(edge.child, { target: { kind: "cloud", thread: route.thread }, moving: undefined })
      target = location === "cloud" ? { kind: "cloud", thread: route.thread } : current.placed.target
    }
    const passive = target.kind === "cloud" && (channel === "mako:agents-list" || channel === "mako:agents-read")
    const answer = await this.places.ask<Answer>(target, channel, caller, input, what, passive, edge.child)
    if ("refused" in answer && answer.fence && target.kind === "cloud") this.fencedOff(edge, target.thread, answer.fence, answer.why)
    return answer
  }

  /**
   * A return ended a Fin's cloud Thread for good: it went back to a device, or was archived (`finalReturnFence`).
   * The gateway refuses every call for it from then, so its edge closes here, saying why, and no relink asks that
   * Thread again (`placedTargets`); its record with the account ends with it. Left open, each
   * relink asked it again and the Fin read as unconfirmed for good. The refusal doesn't name the device a returned
   * Thread went to, so the edge can't follow it there.
   */
  private fencedOff(edge: ThreadParent, thread: string, fence: ReturnFence, why: string): void {
    const store = this.store()
    const current = store?.edges().of(edge.child)
    const placed = current?.placed
    if (!store || !current || !placed || current.op !== edge.op || current.closedAt !== undefined || placed.moving ||
        placed.target.kind !== "cloud" || placed.target.thread !== thread) return
    if (store.keepEdge({ ...current, closedAt: this.now(), closedReason: why }).closedAt === undefined) return
    // It holds no place in the cloud now, nothing there is left to confirm, and a stop kept for it can't be delivered.
    const shut = store.keepPlaced(edge.child, { working: false, unconfirmedAt: undefined, stop: undefined })
    if (!shut) return
    this.unconfirmedCloud.delete(edge.child)
    hostLog("agents", "placed Fin closed: its cloud Thread ended there", { op: edge.op, child: edge.child, fence })
    // As any placed Fin's edge that moves: its entry in its Apex's roster and what its conversations hear follow it,
    // its record with the account ends (`recordPlaced`), and the place it held at work goes to a start waiting for one.
    this.rows.childMoved(shut, false)
  }
}
