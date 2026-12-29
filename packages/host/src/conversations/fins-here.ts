import { GlobalInstructionFilesSchema } from "../contracts/cloud-global-instructions.js"
import { SessionSettingsSchema } from "@mako/sessions/settings"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { AgentsListInput, AgentsListResult, AgentsReadInput, AgentsReadResult, AgentsAnswerInput, AgentsAnswerResult, AgentsSendInput, AgentsSendResult, AgentsStopInput, AgentsStopResult } from "../contracts/agent-tools.js"
import { errorMessage } from "../base/error-message.js"
import { z } from "zod"
import { childAccess, quietProgress, ACCOUNT_PLACEMENT_VERSION, ORCHESTRATION_VERSION, ReportSchema, type AgentsCancelInput, type AgentsCancelled, type AgentsNoticed, type AgentsNoticeCall, type AgentsNoticeFrom, type AgentsPlaced, type AgentsPlaceInput, PlacedRulesSchema, type PlacedRules, type ApexCaller, type ApexFinRelayed, type ApexCloudFinRelayed, STARTED_IT, FIN_WORD, type AgentCaller, type AgentRefused, type Report, type ThreadParent } from "../contracts/agents.js"
import { capitalized } from "../contracts/children.js"
import type { KeyedAdmission } from "../base/keyed-admission.js"
import { hostCallSchema } from "../contracts/host-call-inputs.js"
import { finTuningLine } from "../contracts/fin-tuning.js"
import { cloneableRemote, PlaceProjectSchema } from "../contracts/place-checkout.js"
import { PLACED_ACCOUNT_CHANGED, type ThreadStore } from "../threads/index.js"
import { namedUuid } from "./cloud-moves.js"
import { APEX_PREFIX } from "./apex-messages.js"
import type { AgentPlaces } from "./agent-places.js"
import { SHARED_CHARS } from "../contracts/shared-notes.js"
import { checkedFinSource } from "./fin-source.js"
import type { CommittedFinSource } from "../contracts/fin-source.js"
import { TreeNoticeDeliverySchema } from "@mako/protocol/tree-notices"
import { ApexCloudFinCallSchema, ApexFinCallSchema } from "@mako/protocol/apex-cloud"
import { ApiRunBoundSchema } from "@mako/protocol/device-runs"
import type { AgentsDeps } from "./agent-deps.js"
import type { StartRecord } from "./queued-starts.js"
import { refuse } from "./fin-words.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import { ACCEPT_HINT, type FinCallers, NOT_ACCEPTING_HERE, placingKey } from "./fin-callers.js"
import type { FinRoom } from "./fin-room.js"
import type { PlacedFins } from "./placed-fins.js"
import type { AwayStarts } from "./away-starts.js"
import type { AwayStops } from "./away-stops.js"
import type { FinStarts } from "./fin-starts.js"

/** A placement's rules as they arrived from another device: kept only when they read as `PlacedRules` and say something. */
function placedRules(input: AgentsPlaceInput["rules"]): PlacedRules | undefined {
  const rules = PlacedRulesSchema.safeParse(input).data
  return rules?.forFins?.trim() || rules?.apexFins?.trim() || rules?.roleRules?.length ? rules : undefined
}

/**
 * Why a notice isn't in a form this host takes from this caller, in words for the log; undefined when it is. `account`
 * is the Thread the account itself acts on in the call (`accountCall`): only its delivery says `from`, and its
 * delivery says nothing else.
 */
function noticeFormAmiss(input: AgentsNoticeCall, account: string | undefined): string | undefined {
  if (!input.from) {
    if (account !== undefined) return "the account delivers a notice that says who sent it"
    return input.op === undefined ? "a notice names its start, or who sent it" : undefined
  }
  if (account === undefined) return "only the account says who sent a notice"
  if (input.op !== undefined) return "a delivered notice names no op"
  if (account !== input.parent.thread) return "the account acted on another Thread than the notice's Apex's"
  if (!TreeNoticeDeliverySchema.safeParse(input).success) return "it isn't a delivery as the account makes one"
  if (input.from.place.kind === "cloud" && !input.from.op) return "a cloud delivery needs its original start"
  return undefined
}

/**
 * Why a notice the account delivered isn't the Fin's own, in words for the log; undefined when it is. `edge` is the
 * one the account's start names (`from.op`), or the child's for a device's notice with no start on record. It must be
 * a Fin this device placed, the very child the notice and its report name, under the notice's own ID, of the Apex the
 * notice names, and sent from where this device put it: the cloud Thread, or the device.
 */
function deliveredAmiss(edge: ThreadParent, input: AgentsNoticeCall, from: AgentsNoticeFrom): string | undefined {
  if (!edge.placed) return "that start's Fin wasn't placed elsewhere by this device"
  if (edge.child !== input.child || input.report.child !== input.child) return "that start made another Fin"
  if (input.id !== `notice:${edge.child}:${input.report.id}`) return "its ID isn't that report's of that Fin"
  if (edge.parent !== input.parent.thread || edge.parentSession !== input.parent.session) return "that Fin has another Apex"
  const target = edge.placed.target
  const there = target.kind === "cloud" ? from.place.kind === "cloud" && from.place.thread === target.thread : from.place.kind === "device" && from.place.device === target.device
  return there ? undefined : "it was sent from another place than the Fin's"
}

/** What `FinsHere` asks of the parts of the engine built on it. */
interface FinsHereEngine {
  adoptArriving(claiming?: string): number
  list(caller: AgentCaller, input: AgentsListInput): Promise<AgentsListResult>
  read(caller: AgentCaller, input: AgentsReadInput): Promise<AgentsReadResult>
  send(caller: AgentCaller, input: AgentsSendInput): Promise<AgentsSendResult>
  answer(caller: AgentCaller, input: AgentsAnswerInput): Promise<AgentsAnswerResult>
  stop(caller: AgentCaller, input: AgentsStopInput): Promise<AgentsStopResult>
  keepReport(reporting: ThreadParent, report: Report, heard?: boolean | "passing"): { report: Report; deduped: boolean } | AgentRefused
  noticeOf(edge: ThreadParent, report: Report, wake?: string, read?: "in-order" | "off-the-call"): void
  end(asked: ThreadParent, why: string): Promise<boolean>
  passPeerOn(from: ThreadParent, report: Report): Promise<boolean>
}

/** What `FinsHere` is built on. */
interface FinsHereParts {
  deps: Pick<AgentsDeps, "accountApexes" | "carryHome" | "checkoutOf" | "owner" | "projectCheckoutOf" | "relayedTrust" | "verifySource">
  store: () => ThreadStore | undefined
  now: () => number
  places: AgentPlaces | undefined
  starts: KeyedAdmission<StartRecord>
  index: FinIndex
  states: FinStates
  callers: FinCallers
  room: FinRoom
  placed: PlacedFins
  away: AwayStarts
  awayStops: AwayStops
  finStarts: FinStarts
  engine: FinsHereEngine
}

/** What another place asks of this host: a Fin placed here, its cancel, the notices of Fins elsewhere, and calls the account relays. */
export class FinsHere {
  private readonly deps: FinsHereParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly places: AgentPlaces | undefined
  private readonly starts: KeyedAdmission<StartRecord>
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly callers: FinCallers
  private readonly room: FinRoom
  private readonly placed: PlacedFins
  private readonly away: AwayStarts
  private readonly awayStops: AwayStops
  private readonly finStarts: FinStarts
  private readonly engine: FinsHereEngine

  constructor(parts: FinsHereParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.places = parts.places
    this.starts = parts.starts
    this.index = parts.index
    this.states = parts.states
    this.callers = parts.callers
    this.room = parts.room
    this.placed = parts.placed
    this.away = parts.away
    this.awayStops = parts.awayStops
    this.finStarts = parts.finStarts
    this.engine = parts.engine
  }

  /**
   * `mako:apex-fin-call`: one of an Apex's operations on a Fin it placed here, relayed by the account for an Apex that
   * runs in the cloud now (`@mako/protocol/apex-cloud`), which has no device's sign-in to call this device with. Only
   * the account relays one (`account`, read from how the call came, `accountCall`), for that Apex's own Thread, having
   * held it to a Fin its tree has on record here; this host holds it again to its own edges: the Fin's edge names that
   * Apex's Thread and Session (`resolve`). The operation is then the one a device's Apex makes, answered the same way.
   */
  async relayed(call: ApexFinRelayed, account?: string): Promise<object> {
    const read = ApexFinCallSchema.safeParse(call)
    if (account === undefined || !read.success || account !== read.data.caller.thread)
      return { refused: "access", why: `Only the account relays a lead's call for a ${FIN_WORD} here, for that lead's own Thread.` } satisfies AgentRefused
    const { channel, child } = read.data
    // Its Fin is the one the account held the call to, whatever else the input says.
    const input = channel === "mako:agents-list" ? read.data.input : { ...read.data.input, [channel === "mako:agents-send" || channel === "mako:agents-answer" ? "to" : "child"]: child }
    if (channel === "mako:agents-list" && input.scope !== undefined && input.scope !== "children")
      return { refused: "access", why: `A relayed list reads the ${FIN_WORD}s a lead placed here, and nothing else of this device.` } satisfies AgentRefused
    // Read as this host reads the same call on its own socket, by the call's own schema.
    const args = hostCallSchema(channel).safeParse([read.data.caller, input])
    if (!args.success) return { refused: "conflict", why: `That ${channel} isn't one this host reads: ${z.prettifyError(args.error)}` } satisfies AgentRefused
    const [caller, asked] = args.data
    if (caller.kind !== "apex") return { refused: "access", why: "A relayed call is a lead's." } satisfies AgentRefused
    // The grant this device gave that Apex: held under the person's protection mode before anything here moves.
    const named = this.deps.accountApexes?.().find((apex) => apex.thread === read.data.caller.thread)?.name
    const trusted = await this.deps.relayedTrust?.(read.data, named ? `${APEX_PREFIX}${named}` : "a Thread in the cloud")
    if (trusted && !trusted.run) return { refused: "access", why: `This device refused it (${trusted.refusal}): ${trusted.why}` } satisfies AgentRefused
    return this.relayedOperation(channel, caller, asked)
  }

  /**
   * `mako:apex-cloud-fin-call`: a cloud Apex's call on a Fin it placed on this cloud machine, or the start or cancel of
   * one, relayed by the account (`@mako/protocol/apex-cloud`'s `ApexCloudFinCall`), which held it to a Fin the Apex's
   * machine reserved here and stamped where the Apex runs. Only a cloud machine takes one, from the account alone
   * (`account`, read from how the call came), for that Apex's own Thread: a cloud machine hears a runtime's call from
   * the account and nobody else. A start's or a cancel's `parent` must be the caller; a list, a read, a message, an
   * answer and a stop are then held to this host's own edges, as a device's relayed call is.
   */
  async relayedCloud(call: ApexCloudFinRelayed, account?: string): Promise<object> {
    const read = ApexCloudFinCallSchema.safeParse(call)
    if (!this.places?.relays() || account === undefined || !read.success)
      return { refused: "access", why: `Only the account relays a cloud lead's call for a ${FIN_WORD} on a cloud machine.` } satisfies AgentRefused
    const { channel, child, caller: called } = read.data
    if (channel === "mako:agents-capabilities") return this.room.capabilities()
    if (!called || account !== called.thread) return { refused: "access", why: `The account relays a cloud lead's call for that lead's own Thread alone.` } satisfies AgentRefused
    if (channel === "mako:agents-place" || channel === "mako:agents-cancel") {
      const lead = (parent: { device: string; thread: string; session: string }) => parent.thread === called.thread && parent.session === called.session && parent.device === called.device
      const misnamed = { refused: "access", why: "A relayed start names its caller as its lead." } satisfies AgentRefused
      if (channel === "mako:agents-place") {
        const args = hostCallSchema("mako:agents-place").safeParse([read.data.input])
        if (!args.success) return { refused: "conflict", why: `That ${channel} isn't one this host reads: ${z.prettifyError(args.error)}` } satisfies AgentRefused
        const [input] = args.data
        return lead(input.parent) ? this.place(input, true) : misnamed
      }
      const args = hostCallSchema("mako:agents-cancel").safeParse([read.data.input])
      if (!args.success) return { refused: "conflict", why: `That ${channel} isn't one this host reads: ${z.prettifyError(args.error)}` } satisfies AgentRefused
      const [input] = args.data
      return lead(input.parent) ? this.cancel(input, true) : misnamed
    }
    // Its Fin is the one the account held the call to, whatever else the input says.
    const input = channel === "mako:agents-list" ? read.data.input : { ...read.data.input, [channel === "mako:agents-send" || channel === "mako:agents-answer" ? "to" : "child"]: child }
    if (channel === "mako:agents-list" && input.scope !== undefined && input.scope !== "children")
      return { refused: "access", why: `A relayed list reads the ${FIN_WORD}s a lead placed here, and nothing else of this machine.` } satisfies AgentRefused
    const args = hostCallSchema(channel).safeParse([called, input])
    if (!args.success) return { refused: "conflict", why: `That ${channel} isn't one this host reads: ${z.prettifyError(args.error)}` } satisfies AgentRefused
    const [caller, asked] = args.data
    if (caller.kind !== "apex") return { refused: "access", why: "A relayed call is a lead's." } satisfies AgentRefused
    return this.relayedOperation(channel, caller, asked)
  }

  /** A relayed call's operation, read by its own schema, as its caller's on this host's own socket. */
  private relayedOperation(channel: ApexFinRelayed["channel"], caller: ApexCaller, asked: AgentsListInput | AgentsReadInput | AgentsSendInput | AgentsAnswerInput | AgentsStopInput): Promise<object> {
    this.callers.fromAccount(caller)
    switch (channel) {
      case "mako:agents-list":
        // SAFETY: read by `mako:agents-list`'s own schema just above.
        return this.engine.list(caller, asked as AgentsListInput)
      case "mako:agents-read":
        if ("select" in asked) return Promise.resolve({ refused: "unsupported", why: "Select reports on the owning host." } satisfies AgentRefused)
        // SAFETY: read by `mako:agents-read`'s own schema just above.
        return this.engine.read(caller, asked as AgentsReadInput)
      case "mako:agents-send":
        // SAFETY: read by `mako:agents-send`'s own schema just above.
        return this.engine.send(caller, asked as AgentsSendInput)
      case "mako:agents-answer":
        // SAFETY: read by `mako:agents-answer`'s own schema just above.
        return this.engine.answer(caller, asked as AgentsAnswerInput)
      case "mako:agents-stop":
        // SAFETY: read by `mako:agents-stop`'s own schema just above.
        return this.engine.stop(caller, asked as AgentsStopInput)
    }
  }

  /**
   * `mako:agents-place`: a Fin started here for an Apex on another device, as this device starts its own. Its op is
   * the Apex's (`start:{apexSession}:{clientKey}`), so a repeat answers the same Fin. Its access is at most the
   * Apex's and this device's ceiling for such Fins; its folder is a worktree of this device's checkout of the
   * project's remote, cloned when it has none; and its edge names its Apex there (`ThreadParent.remote`), so its
   * reports go to that device's runtime, or to the account where its Apex's device keeps a record of it
   * (`RemoteParent.account`).
   */
  placing(): (input: AgentsPlaceInput) => Promise<AgentsPlaced | AgentRefused> {
    const admitted = { owner: this.deps.owner?.() }
    return (input) => this.place(input, false, admitted)
  }

  /** `admitted`: the account this device was signed in to as the call arrived (`placing`); now, without one. */
  async place(input: AgentsPlaceInput, relayed = false, admitted: { owner: string | undefined } = { owner: this.deps.owner?.() }): Promise<AgentsPlaced | AgentRefused> {
    const store = this.store()
    if (!store) return { refused: "unavailable", why: `${FIN_WORD}s need the Thread store, which didn't open on this device.` }
    if (input.version !== (input.account === undefined ? ORCHESTRATION_VERSION : ACCOUNT_PLACEMENT_VERSION))
      return { refused: "unsupported", why: `This device speaks version ${ORCHESTRATION_VERSION} of placing ${FIN_WORD}s and the caller version ${input.version}. Update Mako on ${input.version > ORCHESTRATION_VERSION ? "this device" : "the caller's"}.` }
    // The account this device was signed in to as the call arrived: the Fin is that account's, or doesn't start.
    const admittedUnder = admitted.owner
    if (this.deps.owner?.() !== admittedUnder) return refuse(input.op, "conflict", PLACED_ACCOUNT_CHANGED)
    const caller: ApexCaller = { kind: "apex", device: input.parent.device, thread: input.parent.thread, session: input.parent.session, ...(input.parent.conversation && { conversation: input.parent.conversation }), access: input.parent.access, ...(input.parent.records === true && { records: true as const }) }
    // A cloud Apex's start, relayed by the account (`relayedCloud`): its device is the account's word.
    if (relayed) this.callers.fromAccount(caller)
    const apex = this.callers.apexOf(caller)
    if ("refused" in apex) return apex
    if (input.op !== `start:${apex.session}:${input.clientKey}`) return { refused: "conflict", why: "A placed start's op is start:{its lead's Session}:{its clientKey}." }
    let source: CommittedFinSource | undefined
    if (input.workspace.source) {
      try { source = checkedFinSource(input.workspace.source) }
      catch { return refuse(input.op, "conflict", "The Fin's committed source manifest is invalid.") }
      if (!input.workspace.folder || input.workspace.remote !== undefined || input.workspace.branch !== undefined || input.workspace.base !== undefined)
        return refuse(input.op, "conflict", "Committed source requires its prepared folder, without another remote, branch or base.")
    }
    const kept = store.edges().byOp(input.op)
    if (kept) {
      if (kept.parent !== apex.thread || kept.parentSession !== apex.session || kept.remote?.device !== caller.device ||
          !this.callers.visibleToParent(apex, kept))
        return refuse(input.op, "conflict", "That placement belongs to another parent.")
      return kept.source?.sha256 === source?.sha256 ? this.placedAnswer(kept, true) : refuse(input.op, "conflict", "That placement already has a different source.")
    }
    // An older save can restore the journal without the incoming edge or the run's limits.
    // The journal proves the start was used. It cannot authorize another brief or a new parent.
    if (store.journalPlacement(namedUuid(input.op)))
      return refuse(input.op, "conflict", "The original start has a conversation here, but its parent record is missing. Check the reports already received by the parent.")
    // Its Apex stopped it before it got here (`cancel`): whenever it arrives, it doesn't run.
    const stopped = `${capitalized(STARTED_IT)} stopped this start before it reached this device, so it doesn't run here.`
    if (store.startCancelled(input.op)) return refuse(input.op, "conflict", stopped)
    // A Fin of an API run's tree: this device must be one its key names that accepts API runs, and the Fin is bound
    // before its harness runs (`launch`), so it and every Fin under it go only where the key allows. Its lead is the
    // person's own Thread on its device, which only that turn's work was bound for, so nothing is kept for it here.
    let ceiling = this.callers.placedCeiling()
    let runAccess: { key: string } | undefined
    if (input.bound !== undefined) {
      const claimed = ApiRunBoundSchema.safeParse(input.bound).data
      if (!claimed) return refuse(input.op, "conflict", "The API run's binding that came with this start can't be read, so it doesn't start here.")
      const checked = await this.callers.checkedBound(input.parent, claimed)
      if ("refused" in checked) return refuse(input.op, "place-unavailable", `${checked.refused}, so a ${FIN_WORD} of the API run (key "${claimed.name}") doesn't start here.`)
      const bound = checked.bound
      const here = await this.callers.apiRunRefusedHere(bound)
      if (here) return refuse(input.op, "place-unavailable", `${capitalized(here)}, so a ${FIN_WORD} of the API run (key "${bound.name}") doesn't start here.${here === NOT_ACCEPTING_HERE ? ACCEPT_HINT : ""}`)
      // Kept by the start's op, so a start that waits for room here, even past a restart, launches bound.
      store.keepApiRun(placingKey(input.op), bound)
      // The run's own access, as the account says it, in place of this device's ceiling for the person's own Fins.
      if (checked.access) {
        ceiling = checked.access
        runAccess = { key: bound.name }
        // Its lead places it at that access: `admitOnce` resolves the lead again (`apexAway`).
        this.callers.runsAt(caller, checked.access)
      }
    }
    // Its lead's model, held to this device's catalog when its model is decided (`tuningOf`).
    const lead = input.lead && SessionSettingsSchema.safeParse(input.lead.settings).data
    if (input.lead && lead?.model) this.callers.ledWith(caller, { harness: input.lead.harness, settings: lead })
    const asked = childAccess(input.parent.access, input.access)
    if (!asked) return refuse(input.op, "access", `A ${FIN_WORD} runs at most at its lead's access: its lead is on ${input.parent.access}, so ${input.access} is refused.`)
    const access = childAccess(ceiling, asked) ?? ceiling
    let folder = input.workspace.folder
    if (source) {
      if (!this.deps.verifySource) return refuse(input.op, "unsupported", "This host cannot verify committed Fin sources.")
      try { folder = await this.deps.verifySource(folder!, source) }
      catch { return refuse(input.op, "conflict", "The prepared checkout does not match the Fin's committed source.") }
    }
    const project = folder || input.workspace.remote ? undefined : PlaceProjectSchema.safeParse(input.workspace.project).data
    if (project) {
      if (!project.members.every((member) => cloneableRemote(member.remote)))
        return refuse(input.op, "place-unavailable", `A repository of ${project.name} has a remote that's a folder on another computer, so it can't be cloned here.`)
      const found = this.deps.projectCheckoutOf ? await this.deps.projectCheckoutOf(project).catch((error) => ({ refused: errorMessage({ error }) })) : { refused: "this device keeps no projects folder to clone it into" }
      if ("refused" in found) return refuse(input.op, "place-unavailable", `This device has no folder of ${project.name} and couldn't set one up: ${found.refused}`)
      folder = found.folder
    }
    if (!folder) {
      const remote = input.workspace.remote
      if (!remote) return refuse(input.op, "place-unavailable", `A ${FIN_WORD} placed here works in a checkout of its project, and its lead named no remote or project folder to clone.`)
      const found = this.deps.checkoutOf ? await this.deps.checkoutOf(remote).catch((error) => ({ refused: errorMessage({ error }) })) : { refused: "this device keeps no projects folder to clone it into" }
      if ("refused" in found) return refuse(input.op, "place-unavailable", `This device has no checkout of ${remote} and couldn't make one: ${found.refused}`)
      folder = found.folder
    }
    if (store.startCancelled(input.op)) return refuse(input.op, "conflict", stopped)
    // The person's own instruction files, on a cloud machine: under its home before the Fin's harness starts.
    const home = input.home && this.deps.carryHome ? GlobalInstructionFilesSchema.safeParse(input.home).data : undefined
    if (home?.length) await this.deps.carryHome!(home).catch((error) => hostWarn("agents", "a placed Fin's instruction files couldn't be written", { op: input.op, error: errorMessage({ error }) }))
    // A clone can take minutes: the person may have switched this device to another account since it was admitted.
    if (this.deps.owner?.() !== admittedUnder) return refuse(input.op, "conflict", PLACED_ACCOUNT_CHANGED)
    // Its mark is what says it was placed, and whose it is (`startFin`), never the shape of its edge: its Apex's account
    // as its Apex's device said it, which is this one's only when it's the account this device took it under.
    store.markPlacedStart(input.op, caller.device, admittedUnder, input.owner)
    const started = await this.finStarts.admitOnce(caller, {
      brief: input.brief,
      name: input.name,
      ...(input.title && { title: input.title }),
      ...(input.role && { role: input.role }),
      harness: input.harness,
      ...(input.account !== undefined && { account: input.account }),
      ...(input.model && { model: input.model }),
      ...(input.reasoning && { reasoning: input.reasoning }),
      ...(input.fast !== undefined && { fast: input.fast }),
      ...(input.touches?.length && { touches: input.touches }),
      access,
      // Its own worktree of this device's checkout, as a local Fin's; a folder made for it (a cloud Thread's clone) is its own already.
      ...(!input.workspace.folder && { workspace: { ...(input.workspace.branch && { branch: input.workspace.branch }), ...(input.workspace.base && { base: input.workspace.base }) } }),
      ...(input.mode && { mode: input.mode }),
      ...(input.wake && { wake: input.wake }),
      clientKey: input.clientKey,
      cwd: folder,
      // It waits in one line, on the device that asked, which hears when there's room here (`askRooms`).
      queue: false,
    }, source && input.workspace.folder ? { source, root: input.workspace.folder } : undefined, { rules: placedRules(input.rules), ...(input.shared && { shared: input.shared.slice(0, SHARED_CHARS) }), ...(input.files?.length && { files: input.files }) })
      // Its start has launched or been refused: the mark has done its work.
      .finally(() => store.forgetPlacedStart(input.op))
    if ("refused" in started) return started
    const edge = started.child ? store.edges().of(started.child) : undefined
    if (!edge) return { refused: "budget", why: started.why ?? "This device has no room for it now." }
    if (edge.source?.sha256 !== source?.sha256) return refuse(input.op, "conflict", "That placement already has a different source.")
    const lowered = access === asked ? undefined : runAccess ? `It runs on ${access} here: the API run (key "${runAccess.key}") runs at ${ceiling}.` : `It runs on ${access} here: this device holds ${FIN_WORD}s started from other devices to ${ceiling}.`
    return this.placedAnswer(edge, started.deduped === true, [lowered, started.note].filter(Boolean).join(" "))
  }

  private placedAnswer(edge: ThreadParent, deduped: boolean, note?: string): AgentsPlaced {
    const store = this.store()!
    const reading = this.states.childReading(edge)
    const conversation = this.index.conversationOf(edge.child)
    const session = store.thread(edge.child)?.sessions[0]
    const runsOn = reading.runsOn ? finTuningLine(reading.runsOn) : reading.model
    const said = note || edge.tuned?.note
    return {
      child: edge.child,
      name: edge.name,
      ...(session && { session }),
      ...(conversation && { conversation }),
      harness: this.index.harnessOf(edge),
      access: edge.asked.access ?? "ask",
      state: this.states.stateOf(edge).kind,
      ...(runsOn && { runsOn }),
      ...(reading.model && { model: reading.model }),
      ...(reading.runsOn && { words: reading.runsOn }),
      ...(said && { note: said }),
      ...(deduped && { deduped: true as const }),
      ...(edge.source && { sourceSha256: edge.source.sha256 }),
    }
  }

  /**
   * `mako:agents-cancel`: an Apex on another device stopped a start it sent here without knowing how it went. The
   * stop is kept first, by the start's op, so the start is refused whenever it arrives; then the Fin that start made,
   * if it made one, is stopped as any stop stops it, and answered. A start under way here ends without a Fin.
   */
  async cancel(input: AgentsCancelInput, relayed = false): Promise<AgentsCancelled> {
    const store = this.store()
    if (!store) return { refused: "unavailable", why: `${FIN_WORD}s need the Thread store, which didn't open on this device.` }
    if (input.version !== ORCHESTRATION_VERSION)
      return { refused: "unsupported", why: `This device speaks version ${ORCHESTRATION_VERSION} of placing ${FIN_WORD}s and the caller version ${input.version}. Update Mako on ${input.version > ORCHESTRATION_VERSION ? "this device" : "the caller's"}.` }
    const caller: ApexCaller = { kind: "apex", device: input.parent.device, thread: input.parent.thread, session: input.parent.session, ...(input.parent.conversation && { conversation: input.parent.conversation }), access: input.parent.access }
    if (relayed) this.callers.fromAccount(caller)
    const apex = this.callers.apexOf(caller)
    if ("refused" in apex) return apex
    if (!input.op.startsWith(`start:${apex.session}:`)) return { refused: "conflict", why: "A stop names its lead's own start: start:{its lead's Session}:{its clientKey}." }
    store.cancelStart(input.op, this.now())
    const why = input.reason ?? `${STARTED_IT} stopped it`
    const under = this.starts.get(input.op)
    if (under) {
      this.finStarts.cancelRecord(under)
      await under.answer.catch(() => undefined)
    }
    const edge = store.edges().byOp(input.op)
    if (!edge) {
      hostLog("agents", "start cancelled", { op: input.op, started: false })
      return { cancelled: true }
    }
    if (edge.parent !== apex.thread || edge.remote?.device !== caller.device) return { refused: "conflict", why: `That start made a ${FIN_WORD} here for another Thread.` }
    await this.engine.end(edge, why)
    hostLog("agents", "start cancelled", { op: input.op, child: edge.child, started: true })
    return { cancelled: true, fin: this.placedAnswer(store.edges().of(edge.child) ?? edge, true) }
  }

  /**
   * `mako:agents-notice`: a report of a Fin this device placed elsewhere, straight from the Fin's device or from the
   * account, which held it for the Apex's Session and says who sent it (`from`). It's kept once by its report's ID, so
   * a repeat is the same notice; one from an owner older than the newest heard is refused (`stale-owner`); and it
   * wakes its Apex through the same digest as a Fin's here (`noticeOf`).
   *
   * `account` is the Thread the account itself acts on in this call (`accountCall`), read from how the call reached
   * this host and never from the notice. `from` is the account's word only then: from any other caller it's what a
   * device, or anything that calls as one, wrote itself, so it's refused. What the account delivers is held to the
   * start that made the Fin before anything is kept or looked up by its report's ID (`deliveredAmiss`): one machine
   * can post another Fin's child and notice ID under its own start, and only this device knows which start made which
   * Fin. Taken by its ID first, the impostor's would be heard and the Fin's own, after it, a repeat.
   */
  async notice(input: AgentsNoticeCall, account?: string): Promise<AgentsNoticed> {
    const store = this.store()
    if (!store) return { refused: "unavailable", why: `${FIN_WORD}s need the Thread store, which didn't open on this device.` }
    // A moved Apex's Fins whose records came with it, kept once its Thread is here: before their reports are looked up.
    this.engine.adoptArriving()
    const from = input.from
    const amiss = noticeFormAmiss(input, account)
    if (amiss) {
      hostWarn("agents", "notice refused", { notice: input.id, child: input.child, why: amiss })
      return { refused: "conflict", why: "A notice comes from its Fin's device under its start's op, or from the account with who sent it, and never as both." }
    }
    // The start a notice is under: the sender's own word from its device, the account's word when it delivers.
    const op = from ? from.op : input.op
    const known = () => (from?.op !== undefined ? store.edges().byOp(from.op) : store.edges().of(input.child))
    // A Fin that reports at once can outrun its own start's answer: the notice waits for that start to settle here.
    // One whose start's answer never came (lost on the way, or this host died with it under way) is this device's
    // word that the Fin is there: its start is asked again now, under its op, and answers that Fin.
    if (op !== undefined && !known()) {
      // Its Apex stopped that start: its device plainly answers now, so the stop goes, and the Fin is kept as stopped.
      if (this.away.queuedAway(op)?.away?.stop) await this.awayStops.cancelAway(op)
      else if (!this.starts.has(op) && store.queuedSpawns().some((spawn) => spawn.away && spawn.op === op)) await this.room.askRooms()
      await this.starts.get(op)?.answer.catch(() => undefined)
    }
    let edge = known()
    if (edge?.placed?.moving && from?.place.kind === "cloud" && edge.placed.moving.thread === from.place.thread &&
        edge.child === input.child && edge.parentSession === input.parent.session && edge.parent === input.parent.thread)
      edge = store.keepPlaced(edge.child, { target: { kind: "cloud", thread: from.place.thread }, moving: undefined })
    const unknown: AgentsNoticed = { refused: "unknown-child", why: `This device placed no ${FIN_WORD} with that Thread under that lead: its start's answer may not have reached it yet.` }
    if (from) {
      // A start this device knows nothing of may yet answer. A child it knows under another start never will.
      if (!edge && !store.edges().of(input.child)) return unknown
      // A Fin here that posted while its Apex was on its way here (`keepReunited`): the report is this device's own,
      // and goes to the Apex here if nothing took it yet.
      if (edge && !edge.placed && !edge.remote && edge.child === input.child && edge.parent === input.parent.thread) {
        const id = ReportSchema.safeParse(input.report).data?.id
        const own = id === undefined ? undefined : store.undeliveredReports().find(({ report }) => report.child === edge.child && report.id === id)
        if (own && !quietProgress(own.report)) this.engine.noticeOf(edge, own.report, own.wake, "off-the-call")
        if (own || store.reportsOf(edge.child).some((report) => report.id === id)) return { heard: true, deduped: true }
      }
      const wrong = edge ? deliveredAmiss(edge, input, from) : "another start made that Fin"
      if (wrong) {
        hostWarn("agents", "notice refused", { notice: input.id, child: input.child, seq: from.seq, place: from.place.kind, why: wrong })
        return { refused: "conflict", why: `The account delivered a notice that isn't this ${FIN_WORD}'s own: ${wrong}.` }
      }
    }
    if (!edge?.placed || edge.parent !== input.parent.thread) return unknown
    const report = ReportSchema.safeParse(input.report)
    if (!report.success || report.data.child !== edge.child || input.id !== `notice:${edge.child}:${report.data.id}`)
      return { refused: "conflict", why: "A notice is notice:{child}:{reportId}, carrying that report of that child." }
    const passing = report.data.status === "progress" && report.data.handoff?.text !== undefined
    const kept = this.engine.keepReport(edge, report.data, passing ? "passing" : false)
    if ("refused" in kept) return kept
    if (passing && !kept.deduped) void this.engine.passPeerOn(edge, kept.report).catch(() => false).then((passed) => passed ? this.store()?.markReportsDelivered([kept.report.id], this.now()) : this.engine.noticeOf(edge, kept.report, undefined, "off-the-call"))
    // When it was last heard of, by this device's clock: what its idle time counts from, whatever its device's clock says.
    if (!kept.deduped) store.keepPlaced(edge.child, { heardAt: this.now() })
    // How it stands is its device's word as it sent this, never the report's: an earlier turn's report ends no later turn.
    this.placed.standingHeard(edge.child, input.standing, from?.place)
    hostLog("agents", "notice taken", { notice: input.id, child: edge.child, status: report.data.status, ownerGeneration: report.data.ownerGeneration, ...(kept.deduped && { deduped: true }), ...(from && { seq: from.seq }) })
    if (!from) this.placed.recordLost(edge.child)
    else this.placed.recordHeld(edge.child)
    // A Fin there reported, so its place may have room now: what waits for it asks.
    if (!kept.deduped) void this.room.askRooms()
    return { heard: true, ...(kept.deduped && { deduped: true as const }) }
  }
}
