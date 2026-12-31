import { accountHarness } from "./agent-tools.js"
import { hostLog } from "../base/host-log.js"
import type { AgentMoved, AgentNotMoved, AgentsMoved, AgentsMoveInput, AgentsMoveResult } from "../contracts/agent-tools.js"
import { errorMessage } from "../base/error-message.js"
import { childAccess, childMode, FIN_WORD, type AgentCaller, type AgentRefused, type ThreadParent, edgeStopped } from "../contracts/agents.js"
import type { ContextTransfer } from "../contracts/conversation-control.js"
import type { LiveSnapshot } from "../contracts/live-conversations.js"
import { SessionIdSchema, ThreadIdSchema } from "../contracts/thread-identity.js"
import type { ThreadStore } from "../threads/index.js"
import { FIN_LOGIN_PREFIX } from "../contracts/fin-tuning.js"
import { signInPause } from "../contracts/sign-in-hold.js"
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
  private readonly accountMoves = new Map<string, Promise<AgentMoved | AgentRefused>>()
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
    const named = input.all ? undefined : this.callers.resolve(apex, input.child!, true)
    // Owned from here, before anything is waited for: a Stop, a stop of the Fin or a turn that comes meanwhile declines it.
    const edges = input.all ? this.store()!.edges().children(apex.thread).filter(edge => this.callers.visibleToParent(apex, edge)) : [named].flatMap((edge) => edge ?? [])
    const intents = new Map(edges.map((edge) => [edge.child, this.intentOf(edge)]))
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

  /** Capture the decision before the first wait and report what invalidated it at admission. */
  private intentOf(edge: ThreadParent): () => string | undefined {
    const conversation = this.index.conversationOf(edge.child)
    const closed = edge.closedAt
    const mark = conversation ? this.deps.live.stopMark(conversation) : 0
    return () => {
      const now = this.index.conversationOf(edge.child)
      if (conversation && this.deps.live.stopMark(conversation) !== mark) return "A Stop reached it before it moved."
      if (this.store()!.edges().of(edge.child)?.closedAt !== closed) return "Its stopped state changed before it moved."
      if (now && this.states.inTurn(now)) return "A turn started before it moved."
      return undefined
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
    const one = { ...input, harness: accountHarness(input.harness, input.account) }
    // Siblings on one host share their parent session. Give each forwarded request its own stable retry key.
    if (input.all) one.clientKey = namedUuid(JSON.stringify(["move", input.clientKey, edge.child]))
    delete one.all
    const answer = await this.placed.askPlace<AgentsMoved>(apex, edge, "mako:agents-move", { ...one, child: edge.child }, "move")
    if ("refused" in answer) return answer
    const left = answer.left?.[0]
    const moved = answer.moved[0]
    if (!moved) return left ? { refused: left.refused, why: left.why } : { refused: "unavailable", why: `${edge.name} didn't move: its device said nothing of it.` }
    if (input.model && !moved.runsOn) return { refused: "unavailable", why: "The destination did not confirm the model. Check the Fin before making another change." }
    if (moved.state !== "here") {
      const kept = this.store()!.moveEdge(edge.child, { harness: moved.harness, ...(edge.asked.access && { access: edge.asked.access }), ...(input.model && { model: input.model }), ...(input.reasoning && { reasoning: input.reasoning }), ...(input.fast !== undefined && { fast: input.fast }) }, undefined)
      this.rows.forget(edge.parent)
      this.rows.childMoved(kept ?? edge, false)
    }
    return moved
  }

  private async moveOne(apex: Apex, edge: ThreadParent, input: AgentsMoveInput, op: string, invalidated: () => string | undefined): Promise<AgentMoved | AgentRefused> {
    const conversation = this.index.conversationOf(edge.child)
    if (conversation && this.accountMoves.has(conversation))
      return { refused: "conflict", why: `${edge.name} is changing accounts. Wait for that move to finish first.` }
    const moving = this.applyMove(apex, edge, input, op, invalidated)
    if (!conversation || input.account === undefined) return moving
    // A send can arrive while the account and catalog are still being checked, before continueOn owns admission.
    this.accountMoves.set(conversation, moving)
    try {
      return await moving
    } finally {
      this.accountMoves.delete(conversation)
    }
  }

  pendingAccount(conversation: string) {
    return this.accountMoves.get(conversation)
  }

  private async applyMove(apex: Apex, edge: ThreadParent, input: AgentsMoveInput, op: string, invalidated: () => string | undefined): Promise<AgentMoved | AgentRefused> {
    const { name } = edge
    // Only the host running the Fin knows which harnesses are installed there.
    const local = this.deps.harnesses()
    const keeps = this.room.cloudKept(input.harness)
    if (keeps && (edge.placed ? edge.placed.target.kind === "cloud" : !local.includes(input.harness))) {
      const nearest = await this.room.nearestCloud(input.harness)
      return { refused: "unknown-harness", why: this.room.cloudWords(input.harness, keeps, nearest, "leaving it on the harness it runs on") }
    }
    if (edge.placed) return this.moveAway(apex, edge, input)
    if (!local.includes(input.harness))
      return { refused: "unknown-harness", why: `No harness named ${input.harness} runs here: ${local.join(", ")}.` }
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
    const same = from === input.harness
    const pinned = same ? this.deps.live.pinnedAccount(conversation, from) : undefined
    const control = pinned ? this.deps.live.snapshot(conversation)?.control : undefined
    const owner = control?.bindings.find(binding => binding.id === control.activeBindingId)?.approvedLogin
    const choice = input.account ?? owner ?? pinned
    const currentSettings = same && !retunes ? session.settings ?? this.states.settingsOf(conversation) : undefined
    const checkedModel = input.model ?? currentSettings?.model
    const chosen = choice === undefined ? undefined : await this.models.accountFor(input.harness, choice, checkedModel)
    if (chosen && "refused" in chosen) return chosen
    const account = chosen?.account
    const approvedLogin = input.account?.startsWith(FIN_LOGIN_PREFIX) ? input.account : undefined
    if (input.account === undefined && account !== pinned)
      return { refused: "unavailable", why: `The pinned login changed. ${await this.models.accountOptions(from, checkedModel)}` }
    const changing = input.account !== undefined && (account !== pinned || approvedLogin !== owner)
    if (same && !retunes && !changing) {
      const detail = input.account === undefined ? await this.models.accountOptions(from, checkedModel, pinned, edge.child) : ""
      return { child: edge.child, name, from, harness: from, state: "here", hears: `${name} is on ${label} already. ${pinned ? "Its account stays pinned." : "It follows the active account."} ${detail}`.trim() }
    }
    if (account === undefined) {
      const limit = await this.models.limitOf(input.harness)
      if (limit) {
        const instead = limit.instead ? ` ${limit.instead}, another ${this.deps.harnessLabel(input.harness)} account, has room: the person can switch to it in Settings › Accounts.` : ""
        return { refused: "limited", why: `${this.models.spentWords(input.harness, limit)}, so a ${FIN_WORD} moved there would stop at once.${instead} Name another harness, or move it after the reset.` }
      }
    }
    const needsReview = () => changing && signInPause(this.deps.live.snapshot(conversation)?.requests ?? [])?.cut?.outcome === "review"
    if (needsReview())
      return { refused: "conflict", why: `Ask the person to review the uncertain turn in ${name} before moving it.` }
    if (this.states.inTurn(conversation)) return { refused: "conflict", why: `${name} is at work on ${this.deps.harnessLabel(from)}: it can move once its turn ends, or agents_stop stops it now.` }
    const asked = { harness: input.harness, ...(session.cwd && { cwd: session.cwd }), ...(account && { account }) }
    const own = this.states.tierOf(apex)
    const allowed = childAccess(own, edge.asked.access) ?? own
    const fit = same ? { tier: allowed } : await this.models.fitAccess(apex, input.harness, allowed, own, asked, undefined)
    if ("refused" in fit) return { refused: "access", why: fit.refused }
    const mode = same ? undefined : childMode(this.deps.modes(input.harness), fit.tier)
    if (!same && !mode) return { refused: "access", why: `${label} runs on ${offered(this.deps.modes(input.harness))}, each above ${fit.tier}, the most this ${FIN_WORD} may have. Move it to another harness.` }
    const decided = same && !retunes
      ? { settings: currentSettings, source: edge.tuned?.source ?? "harness", note: undefined }
      : await this.models.tuningOf(apex, input.harness, { ...input, ...asked, requireCatalog: true })
    if ("refused" in decided) return { refused: "unknown-model", why: decided.refused }
    if (same && retunes && !decided.settings) return { refused: "unknown-model", why: `${label} offers no model choice to change ${name} to.` }
    if (choice !== undefined && decided.settings?.model && decided.settings.model !== checkedModel) {
      const resolved = await this.models.accountFor(input.harness, choice, decided.settings.model)
      if ("refused" in resolved) return resolved
      if (resolved.account !== account) return { refused: "unavailable", why: "The login changed. Choose the destination account again." }
    }
    const moveId = namedUuid(`${op}\n${edge.child}`)
    const note = ["note" in fit && fit.note, decided.note].filter(Boolean).join(" ")
    let conflict: string | undefined
    let snapshot: LiveSnapshot | undefined
    try {
      const recheck = async () => {
        if (!input.account) return false
        const current = await this.models.accountFor(input.harness, input.account, decided.settings?.model)
        return !("refused" in current) && current.account === account
      }
      const valid = () => {
        conflict = invalidated()
        if (conflict) return false
        if (same && this.deps.live.pinnedAccount(conversation, from, "move") !== pinned)
          conflict = "Its account changed. Check its logins before moving it."
        else if (needsReview())
          conflict = "Ask the person to review the uncertain turn before moving it."
        return !conflict
      }
      snapshot = await this.deps.continueOn(conversation, { kind: "move", move: {
        id: moveId,
        ...(changing && { recheck }),
        ...(changing && same && !retunes && {
          exactModel: checkedModel,
          modelMismatch: () => { conflict = "The destination resolved a different model. Choose an account that offers the same model." },
        }),
        to: { harness: input.harness, ...(mode && { modeId: mode.id }), ...(changing && { account, approvedLogin }), ...(decided.settings && { tuning: decided.settings }) },
      } }, { kind: "agent", session: SessionIdSchema.parse(apex.session) }, valid)
    } catch (error) {
      return { refused: "unavailable", why: `${name} stayed on ${this.deps.harnessLabel(from)}: ${errorMessage({ error })}` }
    }
    if (!snapshot) {
      const why = conflict ?? "A Stop reached it before it moved."
      return { refused: "conflict", why: `${name} stayed on ${this.deps.harnessLabel(from)}: ${why}` }
    }
    const waiting = snapshot.requests.filter((request) => request.status === "queued" || holdOf(request)?.kind === "retry" || holdOf(request)?.kind === "sign-in").length
    const landed = (at?: ContextTransfer) => {
      if (at && at.state.kind !== "accepted") return
      if (same && !retunes) {
        this.rows.forget(edge.parent)
        this.rows.childMoved(edge, false)
        return
      }
      const moved = this.store()!.moveEdge(edge.child, { harness: input.harness, access: mode?.tier ?? allowed, ...(input.model && { model: input.model }), ...(input.reasoning && { reasoning: input.reasoning }), ...(input.fast !== undefined && { fast: input.fast }) }, { source: decided.source, ...(note && { note }) })
      hostLog("agents", "moved", { op, child: edge.child, from, to: input.harness })
      this.rows.forget(edge.parent)
      // Its Apex moved it on: it goes on there from the move's context, past what it asked here.
      if (!same) this.reports.setAside(moved ?? edge, this.store()!.openReportAsks(edge.child), "moved", { after: moveId })
      this.rows.childMoved(moved ?? edge, false)
    }
    const runsOn = decided.settings?.model
    if (same && !snapshot.control?.transfers.some((transfer) => transfer.input.id === moveId)) {
      landed()
      return {
        child: edge.child, name, from, harness: from, state: "moved", ...(runsOn && { runsOn }), ...(note && { note }),
        hears: `${name} stays in its ${label} session and runs on ${runsOn ?? "the new choice"} from its next turn.`,
      }
    }
    const settled = this.deps.live.switchSettled(moveId)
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
    return { child: edge.child, name, from, harness: input.harness, state: outcome ? "moved" : "moving", ...(runsOn && { runsOn }), ...(note && { note }), hears }
  }
}
