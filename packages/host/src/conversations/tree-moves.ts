import { mapLimit } from "@mako/protocol/map-limit"
import { hostLog, hostWarn } from "../base/host-log.js"
import { errorMessage } from "../base/error-message.js"
import { z } from "zod"
import type { MoveTree, TreePlace } from "@mako/protocol/moves"
import { childAccess, ReportSchema, quietProgress, type Report, type FinDeparture, RemoteParentSchema, type ThreadParent, ThreadParentSchema } from "../contracts/agents.js"
import type { KeyedAdmission } from "../base/keyed-admission.js"
import { pendingWake } from "../contracts/background-work.js"
import { ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import type { ThreadStore } from "../threads/index.js"
import { cloudRuntimeOf } from "./cloud-moves.js"
import { TreeEdgeSchema } from "@mako/protocol/tree-notices"
import type { AgentsDeps } from "./agent-deps.js"
import type { StartRecord } from "./queued-starts.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import type { FinCallers } from "./fin-callers.js"
import type { StartQueue } from "./start-queue.js"
import type { PlacedFins } from "./placed-fins.js"

const CarriedQuestionsSchema = z.lazy(() => z.object({ questions: z.array(ReportSchema) }))

/** Whether a Fin reports to its Apex through the account, wherever the Apex runs: one in the cloud, or one elsewhere the account keeps a record of. */
function reportsThroughAccount(edge: ThreadParent): boolean {
  return edge.placed !== undefined && (edge.placed.target.kind === "cloud" || edge.placed.recorded === true)
}

/** What `TreeMoves` asks of the parts of the engine built on it. */
interface TreeMovesEngine {
  noticeOf(edge: ThreadParent, report: Report, wake?: string, read?: "in-order" | "off-the-call"): void
}

/** What `TreeMoves` is built on. */
interface TreeMovesParts {
  deps: Pick<AgentsDeps, "archived" | "away" | "live" | "tree">
  store: () => ThreadStore | undefined
  now: () => number
  stopped: () => boolean
  starts: KeyedAdmission<StartRecord>
  index: FinIndex
  states: FinStates
  callers: FinCallers
  queue: StartQueue
  placed: PlacedFins
  engine: TreeMovesEngine
}

/** An Apex moving to another device with its Fins: whether they can follow, what goes along, and taking them in where it arrives. */
export class TreeMoves {
  private readonly deps: TreeMovesParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly stopped: () => boolean
  private readonly starts: KeyedAdmission<StartRecord>
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly callers: FinCallers
  private readonly queue: StartQueue
  private readonly placed: PlacedFins
  private readonly engine: TreeMovesEngine
  /** By child: records of a moved Apex's Fins that came with it, waiting for its Thread to be in this store (`adoptTree`). */
  private readonly treeArriving = new Map<string, { edge: ThreadParent; questions: Report[] }>()

  constructor(parts: TreeMovesParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.stopped = parts.stopped
    this.starts = parts.starts
    this.index = parts.index
    this.states = parts.states
    this.callers = parts.callers
    this.queue = parts.queue
    this.placed = parts.placed
    this.engine = parts.engine
  }

  /**
   * Where a Thread stands in its tree, for the one rule every move of it asks (`treeCut`). A Fin by its edge, open or
   * closed: a stop or a finished close only pauses its delegation, the next message to it opens the edge again
   * (`reopen`), and nothing ever removes one, so its Apex still lists it, reads it and sends to it. Not one whose
   * Apex's Thread is archived here, every Session of it: nothing leads it any more, and it's the person's to drive as
   * any Thread. An Apex by the Fins its roster says, each as it stands, a start still held among them.
   */
  treePlace(thread: string, planning = false): TreePlace {
    const store = this.store()
    if (!store) return {}
    const edge = store.edges().of(thread)
    if (edge?.remote) return { apex: { away: true } }
    const led = edge ? this.index.conversationsOfThread(edge.parent).filter((conversation) => !this.deps.archived?.(conversation)) : []
    if (edge && led.length) {
      const front = this.index.frontOf(edge.parent, edge.parentSession)
      const title = (front ? this.deps.live.session(front)?.title : undefined) ?? store.thread(ThreadIdSchema.parse(edge.parent))?.title
      return { apex: { ...(title && { title }) } }
    }
    // A Fin elsewhere that the account keeps a record of, or one in the cloud, reports wherever its Apex runs.
    // A preview may omit candidates. It never says they already report through the account.
    const children = store.edges().children(thread)
    const starting = [...this.starts.values()].some((start) => start.thread === thread && !children.some((child) => child.op === start.op))
    return { fins: [
      ...(starting ? [{ state: { kind: "starting" } }] : []),
      ...children.filter((child) => !planning || !this.canRoute(child)).map((child) => ({
        state: this.states.stateOf(child), ...(reportsThroughAccount(child) && { reports: "account" as const }),
      })),
      ...this.queue.queuedOf(thread).map(() => ({ state: { kind: "queued" } })),
    ] }
  }

  /** Only the starts on this device are selectable. Recheck every ID before moving any work. */
  movableFins(thread: string): { child: ThreadId; conversation: string; name: string; op: string }[] {
    return this.placed.localFins(thread).flatMap((edge) => {
      const conversation = this.index.conversationOf(edge.child)
      if (!conversation || !this.canRoute(edge)) return []
      return [{ child: edge.child, conversation, name: edge.name, op: edge.op }]
    })
  }

  /** A child may follow only the parent whose exact start is already at the selected destination. */
  checkMovingFins(parent: string, selected: readonly { child: string; op: string }[], device: string, following: boolean): void {
    const store = this.store()
    const source = this.deps.tree?.source?.()
    const changed = "The selection or device access changed. Check the Thread and its Fins before moving them again."
    if (!store || !source || this.stopped()) throw new Error(changed)
    const edges = store.edges()
    const pending = store.pendingActionThreads()
    const waits = new Set(store.armedTurnWaits().map(wait => wait.thread))
    const starts = new Set([...this.starts.values()].map(start => start.thread))
    const reports = new Set<string>(store.undeliveredReports().filter(({ report }) => !quietProgress(report)).map(({ report }) => report.child))
    const work = new Map<string, string>()
    for (const { child, op } of selected) {
      const edge = edges.of(child)
      if (!edge || edge.parent !== parent || edge.op !== op || edge.closedAt !== undefined || edge.placed || edge.run || edge.origin !== "started") throw new Error(changed)
      if (device.startsWith("t-")) {
        const ceiling = following ? edge.remote?.access : this.states.tierOf(this.index.apexOfEdge(edge))
        const allowed = ceiling && childAccess(ceiling, edge.asked.access)
        for (const id of this.index.conversationsOfThread(child)) {
          const tier = this.states.tierOfConversation(id)
          if (!allowed || !tier || !childAccess(allowed, tier) || !childAccess(this.callers.placedCeiling(), tier))
            throw new Error("Check the access granted to " + edge.name + " before moving it.")
        }
      }
      if (following) {
        if (edge.remote?.source?.account !== source || edge.remote.device !== device || store.execution(edge.parentSession)?.state !== "elsewhere" ||
            !childAccess(this.callers.placedCeiling(), edge.remote.access)) throw new Error(changed)
      } else if (!this.canRoute(edge)) throw new Error(changed)
      if (edges.children(child).some((entry) => entry.closedAt === undefined) || this.queue.queuedOf(child).length || starts.has(child))
        throw new Error(`${edge.name} leads other Fins. Move only the parent while they work.`)
      if (store.openReportAsks(child).length || reports.has(child))
        throw new Error(`Finish the wait or answer the pending report for ${edge.name} before moving its work.`)
      if (!following) work.set(parent, edge.name)
      work.set(child, edge.name)
    }
    for (const [id, name] of work) {
      if (pending.has(id) || waits.has(id)) throw new Error(`Finish the wait or answer the pending report for ${name} before moving its work.`)
      for (const conversation of this.index.conversationsOfThread(id)) {
        const live = this.deps.live
        const held = live.held(conversation) ?? live.snapshot(conversation)
        if (!held || live.switching(conversation) || held.permissions.length || live.waitingOn(conversation) || live.pendingAsk(conversation) ||
            held.requests.some((request) => request.status === "queued" || request.status === "held") ||
            pendingWake({ ...held.session, status: "ready" }, held.nativeAgents, this.now()))
          throw new Error(`Finish approvals, queued messages and background work before moving ${name} with its parent.`)
      }
    }
  }

  private canRoute(edge: ThreadParent): boolean {
    const store = this.store()
    const tree = this.deps.tree
    if (edge.remote || edge.placed || edge.closedAt !== undefined) return false
    if (!store || !tree?.source?.() || !tree.open() || !tree.carries?.() || !this.deps.away || edge.origin !== "started" || edge.run) return false
    if (!edge.op.startsWith(`start:${edge.parentSession}:`) || store.sessionPlacement(edge.parentSession)?.thread !== edge.parent) return false
    const child = store.thread(edge.child)
    return !!child?.sessions.length && child.sessions.every((session) => store.execution(session)?.state === "here")
  }

  /**
   * Only an explicit departure, after the destination said it takes a tree. The account checks ownership of
   * every parent Session. Until all acknowledgements arrive, the children still report locally. The last check
   * and the switch of routes run in the transaction that gives up execution, including for a nonresident parent.
   */
  async prepareTree(thread: string, destination: string): Promise<FinDeparture> {
    const local = this.placed.localFins(thread)
    const tree = this.deps.tree
    const account = tree?.source?.()
    const ceiling = this.callers.placedCeiling()
    const tiers = new Map(local.map((edge) => [edge.op, this.states.tierOf(this.index.apexOfEdge(edge))]))
    const changed = "The Thread’s Fins changed during the move. Try moving it again."
    const valid = () => {
      if (this.stopped() || this.queue.queuedOf(thread).length || [...this.starts.values()].some((start) => start.thread === thread)) throw new Error(changed)
      const current = this.placed.localFins(thread)
      if (current.length !== local.length || current.some((edge, index) => edge.op !== local[index]?.op || edge.child !== local[index]?.child || !this.canRoute(edge))) throw new Error(changed)
      if (current.length && (tree?.source?.() !== account || this.callers.placedCeiling() !== ceiling ||
        current.some((edge) => tiers.get(edge.op) !== this.states.tierOf(this.index.apexOfEdge(edge))))) throw new Error(changed)
      const pending = current.length ? this.store()?.pendingActionThreads() : undefined
      if (pending && (pending.has(thread) || current.some((fin) => pending.has(fin.child)))) throw new Error("Resolve this Thread’s pending Fin actions before moving it.")
    }
    valid()
    if (!local.length) return () => { valid(); return [] }
    if (!account || !tree || !this.deps.away) throw new Error(changed)
    const [device, devices] = await Promise.all([this.deps.away.self(), this.deps.away.devices()])
    const name = devices.find((each) => each.id === device)?.name
    if (!device || !name || device === destination) throw new Error("Reconnect this device to Mako before moving the Thread with its Fins.")
    const source = { device, name: name.slice(0, 120), account }
    valid()
    const routes = await mapLimit(local, 8, async (edge) => {
      if (tree.source?.() !== account) throw new Error(changed)
      const record = TreeEdgeSchema.parse({ op: edge.op, apex: { thread, session: edge.parentSession }, child: edge.child, place: { kind: "device", device } })
      const answer = await tree.edge({ ask: "keep", edge: record }).catch(() => undefined)
      if (!answer || answer === "unserved" || !answer.ok)
        throw new Error("Mako couldn’t confirm delivery of the Fins’ reports. Reconnect this device and try moving the Thread again.")
      return { child: edge.child, op: edge.op, remote: RemoteParentSchema.parse({ device: destination, access: childAccess(ceiling, tiers.get(edge.op)) ?? ceiling, account: true, source }) }
    })
    valid()
    return () => { valid(); return routes }
  }

  /** Flush only this parent's unanswered notices once its release has a definite outcome. */
  resumeTree(thread: string): void {
    const store = this.store()
    if (!store?.edges().children(thread).length) return
    for (const { report, wake } of store.undeliveredReports()) {
      const edge = store.edges().of(report.child)
      if (edge?.parent === thread && !quietProgress(report)) this.engine.noticeOf(edge, report, wake, "off-the-call")
    }
  }

  /**
   * The records of the open Fins `thread` leads that report through the account, which a move of it carries
   * (`MoveTree`): kept where it arrives, so their reports, which the account brings to wherever it runs, are taken.
   */
  carriedTree(thread: string): MoveTree | undefined {
    const store = this.store()
    if (!store) return undefined
    const fins = store.edges().children(thread).flatMap((edge) => {
      if (edge.closedAt !== undefined) return []
      const { remote, ...child } = edge
      const source = remote?.source
      if (!source && !reportsThroughAccount(edge)) return []
      // The parent carries the route back to the Fin. Only the Fin keeps the route to its parent.
      const session = source && store.thread(edge.child)?.sessions.at(-1)
      const conversation = source && this.index.conversationOf(edge.child)
      const record = ThreadParentSchema.parse(source ? {
        ...child, asked: { ...edge.asked, place: `device:${source.name}` },
        placed: {
          target: { kind: "device", device: source.device, name: source.name }, recorded: true, routed: true,
          ...(session && { session }), ...(conversation && { conversation }), working: this.states.occupies(edge),
        },
      } : edge)
      // A question heard before release travels as history. A later one waits in the source outbox.
      const questions = store.openReportAsks(edge.child).filter((report) => store.reportDeliveredAt(report.id) !== undefined)
      return [{ ...record, ...(questions.length && { questions }) }]
    })
    return fins.length ? { fins } : undefined
  }

  /**
   * Whether a move of the Apex that leads `child` takes its record with it (`carriedTree`): an open Fin that reports
   * through the account, once the account carries trees. Such a Fin goes with its Apex whether or not it's at work; its
   * reports reach the Apex wherever it runs.
   */
  carried(child: string): boolean {
    const edge = this.store()?.edges().of(child)
    return edge !== undefined && !edge.closedAt && reportsThroughAccount(edge) && this.deps.tree?.carries?.() === true
  }

  /**
   * A moving Apex's Fins' records, carried in (`MoveTree`): each read again as an edge, and kept once its Apex's Thread
   * is in this store, which it may not be yet as its checkout arrives; until then they wait here and are kept as the
   * Thread comes, at the latest as a notice of one of them is taken. How many were kept now.
   */
  adoptTree(tree: MoveTree, parent?: string): number {
    for (const raw of tree.fins) {
      const edge = ThreadParentSchema.safeParse(raw).data
      if (!edge?.placed || edge.remote || edge.closedAt !== undefined || (parent && edge.parent !== parent)) {
        if (parent) throw new Error("A carried Fin does not belong to this Thread.")
        continue
      }
      const questions = CarriedQuestionsSchema.safeParse(raw).data?.questions ?? []
      this.treeArriving.set(edge.child, { edge, questions })
    }
    return this.adoptArriving(parent)
  }

  adoptArriving(claiming?: string): number {
    const store = this.store()
    if (!store?.writable || !this.treeArriving.size) return 0
    let kept = 0
    for (const [child, { edge, questions }] of this.treeArriving) {
      if (!store.thread(ThreadIdSchema.parse(edge.parent))) continue
      this.treeArriving.delete(child)
      try {
        // A Fin that runs here, its Apex come to it: the tree is whole on this device, and its Fin reports as one
        // started here. What it reported that no device took yet goes to the Apex here now.
        const previous = store.edges().of(child)
        // A returning parent rejoins its own children only in the transaction that claims execution.
        if (previous?.remote?.source && !claiming) continue
        const reunited = previous?.remote && !previous.remote.source ? store.keepReunited(child, edge.op, edge.parent) : undefined
        if (reunited) {
          hostLog("agents", "a moved Apex's Fin here is its own again", { child, parent: edge.parent })
          for (const { report, wake } of store.undeliveredReports())
            if (report.child === child && report.status !== "progress") this.engine.noticeOf(reunited, report, wake, "off-the-call")
        } else {
          const placed = previous?.remote?.source ? store.keepReturningFin(edge, cloudRuntimeOf) : store.keepEdge(edge)
          if (placed.op !== edge.op || placed.parent !== edge.parent || placed.child !== child)
            throw new Error("The carried Fin conflicts with one already here.")
          if (placed.placed) {
            for (const report of questions) {
              if (report.child !== child || !report.question || report.followUp) continue
              // Already heard. Restoring history must not wake the parent or meet a wait again.
              if ("stale" in store.keepReport(report)) throw new Error("The carried question belongs to an older owner.")
              store.markReportsDelivered([report.id], this.now())
            }
          }
        }
        kept += 1
      } catch (error) {
        if (claiming === edge.parent) throw error
        hostWarn("agents", "a carried Fin's record wasn't kept", { child, parent: edge.parent, error: errorMessage({ error }) })
      }
    }
    if (kept) hostLog("agents", "a moved Apex's Fins were kept", { kept, waiting: this.treeArriving.size })
    return kept
  }
}
