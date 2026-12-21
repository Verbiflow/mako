import { hostLog } from "../base/host-log.js"
import type { AgentMoved, AgentNotMoved, AgentsMoved, AgentsMoveInput, AgentsMoveResult } from "../contracts/agent-tools.js"
import { errorMessage } from "../base/error-message.js"
import { childAccess, childMode, FIN_WORD, type AgentCaller, type AgentRefused, type ThreadParent, edgeStopped } from "../contracts/agents.js"
import type { ContextTransfer } from "../contracts/conversation-control.js"
import type { LiveSnapshot } from "../contracts/live-conversations.js"
import { SessionIdSchema, ThreadIdSchema } from "../contracts/thread-identity.js"
import type { ThreadStore } from "../threads/index.js"
import { holdOf } from "../contracts/request-hold.js"
import { namedUuid } from "./cloud-moves.js"
import { settledWithin } from "./continue-on.js"
import type { AgentsDeps } from "./agent-deps.js"
import type { Apex } from "./queued-starts.js"
import { offered, refuse, unknownFin } from "./fin-words.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import type { FinRows } from "./fin-rows.js"
import { ACCEPT_HINT, type FinCallers, NOT_ACCEPTING_HERE } from "./fin-callers.js"
import type { FinRoom } from "./fin-room.js"
import type { FinModels } from "./fin-models.js"
import type { PlacedFins } from "./placed-fins.js"
import type { FinDeliveries } from "./fin-deliveries.js"
import type { FinReports } from "./fin-reports.js"

/** How long `agents_move` holds its answer for the switch to settle: within the door's window, and a failure later reports. */
const MOVE_WAIT_MS = 20_000

/** What `AgentMoves` is built on. */
interface AgentMovesParts {
  deps: Pick<AgentsDeps, "archived" | "continueOn" | "harnessLabel" | "harnesses" | "live" | "modes">
  store: () => ThreadStore | undefined
  now: () => number
  generation: number
  index: FinIndex
  states: FinStates
  rows: FinRows
  callers: FinCallers
  room: FinRoom
  models: FinModels
  placed: PlacedFins
  deliveries: FinDeliveries
  reports: FinReports
}

/** `agents_move`: a Fin going on under another harness, model, account or place, one move at a time each. */
export class AgentMoves {
  private readonly deps: AgentMovesParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly generation: number
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly rows: FinRows
  private readonly callers: FinCallers
  private readonly room: FinRoom
  private readonly models: FinModels
  private readonly placed: PlacedFins
  private readonly deliveries: FinDeliveries
  private readonly reports: FinReports
  /** Each move by its op: a repeat joins it, or answers what it became. */
  private readonly moveOps = new Map<string, Promise<AgentsMoveResult>>()

  constructor(parts: AgentMovesParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.generation = parts.generation
    this.index = parts.index
    this.states = parts.states
    this.rows = parts.rows
    this.callers = parts.callers
    this.room = parts.room
    this.models = parts.models
    this.placed = parts.placed
    this.deliveries = parts.deliveries
    this.reports = parts.reports
  }

  /**
   * `agents_move`: the same Thread goes on on another harness, through the one operation (`continueOn`), under the
   * rules a start of it there would meet. Nothing is asked of the harness it leaves. It carries the message that waits
   * for its harness, if one does; a Stop's holds stay, so a stopped Fin stays stopped and goes on there when resumed.
   */
  async move(caller: AgentCaller, input: AgentsMoveInput): Promise<AgentsMoveResult> {
    const apex = this.callers.apexOf(caller)
    if ("refused" in apex) return apex
    if (Boolean(input.all) === Boolean(input.child)) return { refused: "conflict", why: `Name one ${FIN_WORD} with child, or pass all: true.` }
    const op = `move:${apex.session}:${input.clientKey}`
    const kept = this.moveOps.get(op)
    if (kept) {
      const answer = await kept
      return "refused" in answer ? answer : { ...answer, deduped: true }
    }
    const moving = this.moveAll(apex, input, op)
    this.moveOps.set(op, moving)
    const answer = await moving
    if ("refused" in answer) this.moveOps.delete(op)
    return answer
  }

  private async moveAll(apex: Apex, input: AgentsMoveInput, op: string): Promise<AgentsMoveResult> {
    // A Fin placed elsewhere moves there, by that device's harnesses, accounts and rules (`moveAway`).
    const named = input.all ? undefined : this.callers.resolve(apex, input.child!, true)
    // A Fin in the cloud, or every Fin of a host that is a cloud machine, moves only to a harness that runs there.
    const keeps = this.room.cloudKept(input.harness)
    if (keeps && (named?.placed?.target.kind === "cloud" || !this.deps.harnesses().includes(input.harness))) {
      const nearest = await this.room.nearestCloud(input.harness)
      return refuse(op, "unknown-harness", this.room.cloudWords(input.harness, keeps, nearest, "leaving it on the harness it runs on"))
    }
    if (named?.placed) {
      const one = await this.moveAway(apex, named, input)
      return "refused" in one ? refuse(op, one.refused, one.why) : { moved: [one] }
    }
    if (!this.deps.harnesses().includes(input.harness))
      return refuse(op, "unknown-harness", `No harness named ${input.harness} runs here: ${this.deps.harnesses().join(", ")}.`)
    // Owned from here, before anything is waited for: a Stop, a stop of the Fin or a turn that comes meanwhile declines it.
    const edges = input.all ? this.store()!.edges().children(apex.thread) : [named].flatMap((edge) => edge ?? [])
    const intents = new Map(edges.map((edge) => [edge.child, this.intentOf(edge)]))
    const limit = await this.models.limitOf(input.harness)
    if (limit) {
      const instead = limit.instead ? ` ${limit.instead}, another ${this.deps.harnessLabel(input.harness)} account, has room: the person can switch to it in Settings › Accounts.` : ""
      return refuse(op, "limited", `${this.models.spentWords(input.harness, limit)}, so a ${FIN_WORD} moved there would stop at once.${instead} Name another harness, or move it after the reset.`)
    }
    if (!input.all) {
      const edge = edges[0]
      if (!edge) return unknownFin(input.child!)
      const one = await this.moveOne(apex, edge, input, op, intents.get(edge.child)!)
      return "refused" in one ? refuse(op, one.refused, one.why) : { moved: [one] }
    }
    const each = await Promise.all(edges.map(async (edge) => ({ edge, moved: await this.moveOne(apex, edge, input, op, intents.get(edge.child)!) })))
    const moved: AgentMoved[] = []
    const left: AgentNotMoved[] = []
    for (const one of each) {
      if ("refused" in one.moved) left.push({ name: one.edge.name, refused: one.moved.refused, why: one.moved.why })
      else moved.push(one.moved)
    }
    return { moved, ...(left.length && { left }) } satisfies AgentsMoved
  }

  /** What a move of `edge` is decided on, read as it's asked for: true while no Stop has come since and no turn runs. */
  private intentOf(edge: ThreadParent): () => boolean {
    const conversation = this.index.conversationOf(edge.child)
    const closed = edge.closedAt
    const mark = conversation ? this.deps.live.stopMark(conversation) : 0
    return () => {
      const now = this.index.conversationOf(edge.child)
      return this.store()!.edges().of(edge.child)?.closedAt === closed && (!conversation || this.deps.live.stopMark(conversation) === mark) && !(now && this.states.inTurn(now))
    }
  }

  /**
   * `agents_move` for a Fin placed elsewhere: its device moves it through its own `continueOn`, under the same key, and
   * this device's record of what it was asked follows once it's there.
   */
  private async moveAway(apex: Apex, edge: ThreadParent, input: AgentsMoveInput): Promise<AgentMoved | AgentRefused> {
    // An API run's tree moves a Fin only where a start of it could go now: a place its key names that accepts API runs.
    const unreachable = edge.placed ? await this.callers.apiRunRefusal(edge.child, edge.placed.target) : undefined
    if (unreachable) return { refused: "place-unavailable", why: `${edge.name} doesn't move: ${unreachable} It stays as it is; agents_stop stops it.` }
    const one = { ...input }
    delete one.all
    const answer = await this.placed.askPlace<AgentsMoved>(apex, edge, "mako:agents-move", { ...one, child: edge.child }, "move")
    if ("refused" in answer) return answer
    const left = answer.left?.[0]
    const moved = answer.moved[0]
    if (!moved) return left ? { refused: left.refused, why: left.why } : { refused: "unavailable", why: `${edge.name} didn't move: its device said nothing of it.` }
    if (moved.state !== "here") {
      const kept = this.store()!.moveEdge(edge.child, { harness: moved.harness, ...(edge.asked.access && { access: edge.asked.access }), ...(input.model && { model: input.model }), ...(input.reasoning && { reasoning: input.reasoning }), ...(input.fast !== undefined && { fast: input.fast }) }, undefined)
      this.rows.forget(edge.parent)
      this.rows.childMoved(kept ?? edge, false)
    }
    return moved
  }

  private async moveOne(apex: Apex, edge: ThreadParent, input: AgentsMoveInput, op: string, wanted: () => boolean): Promise<AgentMoved | AgentRefused> {
    const { name } = edge
    if (edge.placed) return this.moveAway(apex, edge, input)
    // A Fin of an API run's tree here, asked by its lead here or on another device: its key must still reach this device.
    const bound = this.callers.apiRunOf(edge.child)
    const here = bound && (await this.callers.apiRunRefusedHere(bound))
    if (bound && here) return { refused: "place-unavailable", why: `${name} doesn't move: ${here} now, so a ${FIN_WORD} of the API run (key "${bound.name}") goes on nowhere here.${here === NOT_ACCEPTING_HERE ? ACCEPT_HINT : ""} agents_stop stops it.` }
    if (edge.run && !edge.run.ended) return { refused: "conflict", why: `${name} runs in a process your shell started: agents_stop stops it, and then it can move.` }
    const taken = edge.run && !this.index.conversationOf(edge.child) ? await this.deliveries.takeOver(edge) : undefined
    if (taken && "refused" in taken) return taken
    const conversation = this.index.conversationOf(edge.child)
    const session = conversation ? this.deps.live.session(conversation) : undefined
    if (!conversation || !session) return { refused: "unavailable", why: `${name}'s conversation isn't on this device.` }
    if (this.deps.archived?.(conversation)) return { refused: "conflict", why: `${name} was archived, which ends its work for good: the person can restore it, and then it can move.` }
    const from = session.harness
    const label = this.deps.harnessLabel(input.harness)
    const retunes = input.model !== undefined || input.reasoning !== undefined || input.fast !== undefined
    if (from === input.harness && !retunes) return { child: edge.child, name, from, harness: from, state: "here", hears: `${name} is on ${label} already.` }
    if (from === input.harness) return this.retune(apex, edge, conversation, input, op, wanted)
    if (this.states.inTurn(conversation)) return { refused: "conflict", why: `${name} is at work on ${this.deps.harnessLabel(from)}: it can move once its turn ends, or agents_stop stops it now.` }
    const own = this.states.tierOf(apex)
    const allowed = childAccess(own, edge.asked.access) ?? own
    const asked = { harness: input.harness, ...(session.cwd && { cwd: session.cwd }) }
    const fit = await this.models.fitAccess(apex, input.harness, allowed, own, asked, undefined)
    if ("refused" in fit) return { refused: "access", why: fit.refused }
    const mode = childMode(this.deps.modes(input.harness), fit.tier)
    if (!mode) return { refused: "access", why: `${label} runs on ${offered(this.deps.modes(input.harness))}, each above ${fit.tier}, the most this ${FIN_WORD} may have. Move it to another harness.` }
    const decided = await this.models.tuningOf(apex, input.harness, { ...asked, ...(input.model && { model: input.model }), ...(input.reasoning && { reasoning: input.reasoning }), ...(input.fast !== undefined && { fast: input.fast }) })
    if ("refused" in decided) return { refused: "unknown-model", why: decided.refused }
    const moveId = namedUuid(`${op}\n${edge.child}`)
    const note = [fit.note, decided.note].filter(Boolean).join(" ")
    let snapshot: LiveSnapshot | undefined
    try {
      snapshot = await this.deps.continueOn(conversation, { kind: "move", move: { id: moveId, to: { harness: input.harness, modeId: mode.id, ...(decided.settings && { tuning: decided.settings }) } } }, { kind: "agent", session: SessionIdSchema.parse(apex.session) }, wanted)
    } catch (error) {
      return { refused: "unavailable", why: `${name} stayed on ${this.deps.harnessLabel(from)}: ${errorMessage({ error })}` }
    }
    if (!snapshot) return { refused: "conflict", why: `${name} stayed on ${this.deps.harnessLabel(from)}: a Stop or a turn came before it moved. Ask again to move it.` }
    const waiting = snapshot.requests.filter((request) => request.status === "queued" || holdOf(request)?.kind === "retry" || holdOf(request)?.kind === "sign-in").length
    const settled = this.deps.live.switchSettled(moveId)
    const landed = (at: ContextTransfer) => {
      if (at.state.kind !== "accepted") return
      const moved = this.store()!.moveEdge(edge.child, { harness: input.harness, access: mode.tier, ...(input.model && { model: input.model }), ...(input.reasoning && { reasoning: input.reasoning }), ...(input.fast !== undefined && { fast: input.fast }) }, { source: decided.source, ...(note && { note }) })
      hostLog("agents", "moved", { op, child: edge.child, from, to: input.harness })
      this.rows.forget(edge.parent)
      // Its Apex moved it on: it goes on there from the move's context, past what it asked here.
      this.reports.setAside(moved ?? edge, this.store()!.openReportAsks(edge.child), "moved", { after: moveId })
      this.rows.childMoved(moved ?? edge, false)
    }
    const outcome = await settledWithin(settled, MOVE_WAIT_MS)
    if (outcome?.state.kind === "failed" || outcome?.state.kind === "uncertain")
      return { refused: "unavailable", why: `${name} stayed on ${this.deps.harnessLabel(from)}: ${outcome.state.error}` }
    if (!outcome) void settled.then((late) => {
      if (late.state.kind === "accepted") return landed(late)
      this.reports.keepReport(edge, { id: `report:${edge.child}:move:${moveId}`, child: ThreadIdSchema.parse(edge.child), status: "failed", summary: `${name} didn't move to ${label}: ${late.state.kind === "failed" || late.state.kind === "uncertain" ? late.state.error : "its move ended before it went"}. It stays on ${this.deps.harnessLabel(from)}.`, implicit: true, ownerGeneration: this.generation, at: this.now() })
    })
    else landed(outcome)
    const stopped = edgeStopped(this.store()!.edges().of(edge.child))
    const hears = stopped ? `${name} stays stopped: nothing runs until you message it, and what its stop paused goes there then.`
      : waiting ? `${name} takes what waited for it there now, with its whole conversation.`
        : `${name} runs nothing until your next message, which goes there with its whole conversation.`
    const runsOn = decided.settings?.model
    return { child: edge.child, name, from, harness: input.harness, state: outcome ? "moved" : "moving", ...(runsOn && { runsOn }), ...(note && { note }), hears }
  }

  /**
   * `agents_move` to the harness a Fin is on, naming a model, reasoning or fast: it stays in its session there and runs
   * on that from its next turn (`LiveConversations.moveOn`'s retune), the choice held to the harness's catalog as a
   * start's is. Its edge says what it runs on now.
   */
  private async retune(apex: Apex, edge: ThreadParent, conversation: string, input: AgentsMoveInput, op: string, wanted: () => boolean): Promise<AgentMoved | AgentRefused> {
    const { name } = edge
    const harness = input.harness
    const label = this.deps.harnessLabel(harness)
    const cwd = this.deps.live.session(conversation)?.cwd
    const decided = await this.models.tuningOf(apex, harness, { ...(cwd && { cwd }), ...(input.model && { model: input.model }), ...(input.reasoning && { reasoning: input.reasoning }), ...(input.fast !== undefined && { fast: input.fast }) })
    if ("refused" in decided) return { refused: "unknown-model", why: decided.refused }
    if (!decided.settings) return { refused: "unknown-model", why: `${label} offers no model choice to change ${name} to.` }
    const moveId = namedUuid(`${op}\n${edge.child}`)
    try {
      const snapshot = await this.deps.continueOn(conversation, { kind: "move", move: { id: moveId, to: { harness, tuning: decided.settings } } }, { kind: "agent", session: SessionIdSchema.parse(apex.session) }, wanted)
      if (!snapshot) return { refused: "conflict", why: `${name} stays as it was: a Stop or a turn came before it changed. Ask again once its turn ends.` }
    } catch (error) {
      return { refused: "unavailable", why: `${name} stays as it was on ${label}: ${errorMessage({ error })}` }
    }
    const moved = this.store()!.moveEdge(edge.child, { harness, ...(edge.asked.access && { access: edge.asked.access }), ...(input.model && { model: input.model }), ...(input.reasoning && { reasoning: input.reasoning }), ...(input.fast !== undefined && { fast: input.fast }) }, { source: decided.source, ...(decided.note && { note: decided.note }) })
    hostLog("agents", "retuned", { op, child: edge.child, harness, model: decided.settings.model ?? "" })
    this.rows.forget(edge.parent)
    this.rows.childMoved(moved ?? edge, false)
    const runsOn = decided.settings.model
    return {
      child: edge.child, name, from: harness, harness, state: "moved", ...(runsOn && { runsOn }), ...(decided.note && { note: decided.note }),
      hears: `${name} stays in its ${label} session and runs on ${runsOn ?? "the new choice"} from its next turn.`,
    }
  }
}
