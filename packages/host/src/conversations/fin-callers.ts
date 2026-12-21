import { hostWarn } from "../base/host-log.js"
import type { AgentsReportInput } from "../contracts/agent-tools.js"
import { errorMessage } from "../base/error-message.js"
import { z } from "zod"
import type { AccessTier } from "../contracts/access.js"
import { childAccess, type AgentsPlaceInput, type ApexCaller, type PlaceTarget, FIN_WORD, type AgentCaller, type AgentRefused, type ThreadParent, edgeStopped } from "../contracts/agents.js"
import { finName } from "../contracts/children.js"
import { SessionIdSchema, ThreadIdSchema } from "../contracts/thread-identity.js"
import type { ThreadStore } from "../threads/index.js"
import type { AgentPlaces } from "./agent-places.js"
import { apiRunUnreachable, type ApiRunBound } from "@mako/protocol/device-runs"
import { boundTreeOf, turnKey } from "./api-runs.js"
import type { AgentsDeps } from "./agent-deps.js"
import type { Apex, LeadTuning } from "./queued-starts.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"

/** Why a device takes no Fin of an API run's tree when its switch is off, and the one action that changes it. */
export const NOT_ACCEPTING_HERE = "this device doesn't accept API runs"

/** Where a start placed here keeps the API run binding it carried until its Fin is launched (`ThreadStore.keepApiRun`). */
export const placingKey = (op: string) => `placing:${op}`

export const ACCEPT_HINT = " The person turns Accept API runs on for it in Settings › Devices."

/**
 * The most access a Fin started from another device runs at on a device: the person's decision of 2026-11-06 (B2, "Auto
 * edits, Full by choice"). Full by choice comes with the per-device ceiling's Settings, a later slice, which replaces
 * this constant; until then no placed Fin of the person's own Threads runs on full on a device, so an Apex on another
 * device never grants a Fin's approvals there: the person does, in the Fin's own Thread. Two Fins are not held to it
 * (decided 2026-12-08): one on a cloud machine the account made for it alone, which nothing else of the person's shares,
 * runs at its lead's access; and an API run's, on a device that accepts API runs, at the run's own access as the
 * account says it (`AgentsDeps.apiRunBound`), at most its lead's.
 */
const PLACED_CEILING: AccessTier = "auto"

/** What `FinCallers` asks of the parts of the engine built on it. */
interface FinCallersEngine {
  adoptArriving(claiming?: string): number
}

/** What `FinCallers` is built on. */
interface FinCallersParts {
  deps: Pick<AgentsDeps, "apiRunBound" | "apiRunHere" | "away" | "live" | "placedCeiling" | "tree">
  store: () => ThreadStore | undefined
  places: AgentPlaces | undefined
  index: FinIndex
  states: FinStates
  engine: FinCallersEngine
}

/**
 * Who calls, and for which Fin: the Apex behind a call from this host, another device or the account, the Fin a
 * reference names, and what bounds a caller's Fins (its access, this device's ceiling, an API run's key).
 */
export class FinCallers {
  private readonly deps: FinCallersParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly places: AgentPlaces | undefined
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly engine: FinCallersEngine
  /**
   * The callers of the calls the account relayed for an Apex in the cloud (`relayed`), made here, never read from a
   * call: only these resolve their Fins by their Apex's Thread and Session alone, whatever device the Fin's edge names.
   */
  private readonly relayedCallers = new WeakSet<ApexCaller>()
  /**
   * A placed start's lead of an API run's tree, at the run's own access as the account says it (`checkedBound`): it
   * places its Fin at that access, in place of this device's ceiling for the person's own leads.
   */
  private readonly boundCallers = new WeakMap<ApexCaller, AccessTier>()
  /** A placed start's lead's harness and model where it runs (`AgentsPlaceInput.lead`), for its Fin's model here. */
  private readonly leadTunings = new WeakMap<ApexCaller, LeadTuning>()

  constructor(parts: FinCallersParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.places = parts.places
    this.index = parts.index
    this.states = parts.states
    this.engine = parts.engine
  }

  /** A routed Fin still belongs to the same Session, under the same device grant. */
  visibleToParent(apex: Apex, edge: ThreadParent): boolean {
    if (!apex.away) return true
    if (edge.remote?.source) {
      const store = this.store()
      if (!store?.thread(edge.child)?.sessions.every((session) => store.execution(session)?.state === "here")) return false
      const execution = store.execution(edge.parentSession)
      if (this.deps.tree?.source?.() !== edge.remote.source.account || edge.parentSession !== apex.session || execution?.state !== "elsewhere") return false
      // A direct move names the account device separately from its store. After a cloud take, movedOn
      // records the account device itself, at a newer generation than the machine that ran the parent.
      if (edge.remote.device.startsWith("t-") && execution.owner.kind === "device")
        return !apex.away.relayed && execution.owner.device === apex.away.device
      return edge.remote.device === apex.away.device
    }
    return apex.away.relayed ? edge.parentSession === apex.session : edge.remote?.device === apex.away.device
  }

  apexOf(caller: AgentCaller): Apex | AgentRefused {
    const store = this.store()
    if (!store) return { refused: "unavailable", why: `${FIN_WORD}s need the Thread store, which didn't open.` }
    // A moved Apex's Fins whose records came before its Thread did: kept now it's here, before its first call finds none.
    this.engine.adoptArriving()
    if (caller.kind === "apex") return this.apexAway(caller)
    if (caller.kind !== "agent")
      return { refused: "no-parent", why: `Only a Thread's agent leads ${FIN_WORD}s: call it from a Thread's mako tools, or from its shell, where MAKO_SESSION_ID names it.` }
    const session = SessionIdSchema.safeParse(caller.session)
    const placed = session.success ? store.sessionPlacement(session.data) : undefined
    if (!placed) return { refused: "no-parent", why: "No Thread has that Session." }
    if (store.execution(placed.session)?.state !== "here")
      return { refused: "conflict", why: "This Thread is moving. Manage its Fins where the Thread arrives." }
    const conversation = this.index.conversationOfSession(placed.session)
    return { session: placed.session, thread: placed.thread, ...(conversation && { conversation }) }
  }

  /** The account relayed this caller's call: its word says where the lead runs. */
  fromAccount(caller: ApexCaller): void {
    this.relayedCallers.add(caller)
  }

  /** This caller's Fins run at an API run's own access. */
  runsAt(caller: ApexCaller, access: AccessTier): void {
    this.boundCallers.set(caller, access)
  }

  /** What this caller's lead runs on where it is. */
  ledWith(caller: ApexCaller, tuning: LeadTuning): void {
    this.leadTunings.set(caller, tuning)
  }

  /**
   * An Apex on another device, calling for the Fins it placed here: its access is at most this device's ceiling for
   * such Fins, and hearing from it says its device is back, so the notices that waited for it go now.
   */
  private apexAway(caller: ApexCaller): Apex | AgentRefused {
    const thread = ThreadIdSchema.safeParse(caller.thread)
    const session = SessionIdSchema.safeParse(caller.session)
    // Relayed by the account for an Apex in the cloud: its device is where the account says it called from, not one of
    // the account's devices, and its notices go through the account already.
    const relayed = this.relayedCallers.has(caller)
    if (!thread.success || !session.success || (!relayed && !z.string().uuid().safeParse(caller.device).success))
      return { refused: "no-parent", why: `A lead on another device names its device, Thread and Session by their IDs.` }
    const ceiling = this.boundCallers.get(caller) ?? this.placedCeiling()
    const lead = this.leadTunings.get(caller)
    if (!relayed) this.places?.heard(caller.device)
    return {
      session: session.data,
      thread: thread.data,
      away: { device: caller.device, access: childAccess(ceiling, caller.access) ?? ceiling, ...(caller.conversation && { conversation: caller.conversation }), ...(caller.forwards !== undefined && { forwards: caller.forwards }), ...(caller.epoch !== undefined && { epoch: caller.epoch }), ...(caller.records && { records: true as const }), ...(relayed && { relayed: true as const }), ...(lead && { lead }) },
    }
  }

  leadToPlace(apex: Apex): Pick<AgentsPlaceInput, "lead"> {
    const lead = this.leadTuning(apex)
    return lead ? { lead } : {}
  }

  /** An Apex's harness and model now: its live conversation's here, or what its placed start said of it elsewhere. */
  leadTuning(apex: Apex): LeadTuning | undefined {
    if (apex.away) return apex.away.lead
    const harness = apex.conversation ? this.deps.live.session(apex.conversation)?.harness : undefined
    const settings = harness && apex.conversation ? this.states.settingsOf(apex.conversation) : undefined
    return harness && settings?.model ? { harness, settings } : undefined
  }

  /** This Apex as another place hears it call for a Fin it placed there (`ApexCaller`). */
  async callerOf(apex: Apex, forwards?: string, epoch?: number): Promise<ApexCaller | AgentRefused> {
    // A cloud machine has no device of its own: the account relays its calls, and says where they came from itself.
    const device = this.places?.relays() ? "" : await this.places?.self()
    if (device === undefined) return { refused: "unavailable", why: `This device isn't signed in to Mako now, so it can't reach the ${FIN_WORD}s it placed elsewhere.` }
    return { kind: "apex", device, thread: apex.thread, session: apex.session, ...(apex.conversation && { conversation: apex.conversation }), access: this.states.tierOf(apex), ...(forwards !== undefined && { forwards }), ...(epoch !== undefined && { epoch }) }
  }

  /** Another Fin of the caller's Apex: Fins of one Shiver message each other directly. */
  siblingIn(caller: Apex, to: string): { own: ThreadParent; edge: ThreadParent } | undefined {
    const store = this.store()!
    const own = store.edges().of(caller.thread)
    if (!own) return undefined
    const edge = store.edges().children(own.parent).find((each) => each.child !== caller.thread && (each.child === to || each.name === finName(to)))
    return edge ? { own, edge } : undefined
  }

  /** Another open Fin of `edge`'s Apex, by its name, `fin:<name>` or its Thread. */
  siblingOf(edge: ThreadParent, ref: string): ThreadParent | undefined {
    const name = finName(ref)
    return this.store()!.edges().children(edge.parent).find((other) => other.child !== edge.child && !edgeStopped(other) && (other.child === ref || other.name === name))
  }

  /**
   * Another Fin of `edge`'s Apex a report hands work to in its words: only as `fin:<name>`, the explicit form. A bare
   * name or a Thread is a mention ("waiting on loop-holds' PR"), not a handoff, and so is one it says it waits for:
   * "waiting for fin:giver to message me" woke the lead, who told giver to do again what it was doing.
   */
  siblingNamed(edge: ThreadParent, text: string, waitingOn: AgentsReportInput["waitingOn"]): ThreadParent | undefined {
    const words = text.toLowerCase()
    const waits = (waitingOn ?? []).flatMap((item) => item.kind === "other" ? [item.text.toLowerCase()] : [])
    return this.store()!.edges().children(edge.parent).find((other) => {
      if (other.child === edge.child || edgeStopped(other)) return false
      const name = `${other.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9_-])`
      if (!new RegExp(`(^|[^a-z0-9_-])fin:${name}`).test(words)) return false
      const awaited = new RegExp(`(^|[^a-z0-9_-])${name}`)
      return !waits.some((said) => awaited.test(said)) && !new RegExp(`\\b(?:wait(?:s|ing)?|blocked) (?:for|on) (?:[^.,;\\n]*[^a-z0-9_.,;\\n-])?${name}`).test(words)
    })
  }

  /** A Fin by its name, `fin:<name>` (`child:<name>` before the names) or its Thread: the Apex's own, or with `deep` a descendant's. */
  resolve(apex: Apex, ref: string, deep: boolean): ThreadParent | undefined {
    const store = this.store()!
    const name = finName(ref)
    const look = (parent: string, depth: number): ThreadParent | undefined => {
      // An Apex on another device has only the Fins that device placed here; one in the cloud, relayed by the account,
      // those its Session placed, wherever it ran then.
      const children = store.edges().children(parent).filter((edge) => depth > 0 || this.visibleToParent(apex, edge))
      const found = children.find((edge) => edge.child === name || edge.name === name)
      if (found || !deep || depth > 64) return found
      for (const edge of children) {
        const below = look(edge.child, depth + 1)
        if (below) return below
      }
      return undefined
    }
    return look(apex.thread, 0)
  }

  /**
   * What binds a Thread's tree to a public API run's key (`@mako/protocol/device-runs`): the binding of the Thread or of
   * the nearest of its leads, here or the Apex on another device a Fin placed here came from (`ThreadStore.apiRun`).
   * Undefined for a tree that's the person's own, which their own consent on each place governs.
   */
  apiRunOf(thread: string): ApiRunBound | undefined {
    const store = this.store()
    return store ? boundTreeOf(store, thread) : undefined
  }

  /**
   * Why an API run's tree may not put a Fin at `target`, in words; undefined where it may, or for any other tree. A
   * device's word on "Accept API runs" is read fresh from the account's list: one it can't read is refused.
   */
  async apiRunRefusal(thread: string, target: PlaceTarget): Promise<string | undefined> {
    return this.apiRunRefusalFor(this.apiRunOf(thread), target)
  }

  async apiRunRefusalFor(bound: ApiRunBound | undefined, target: PlaceTarget | { kind: "device"; device: string; name: string } | { kind: "cloud" }): Promise<string | undefined> {
    if (!bound) return undefined
    if (target.kind === "cloud") return apiRunUnreachable(bound, { kind: "cloud" })
    const device = (await this.deps.away?.devices().catch(() => undefined))?.find((each) => each.id === target.device)
    // Named as the account lists the device: an Apex elsewhere comes with its own name, not its device's.
    return apiRunUnreachable(bound, { kind: "device", id: target.device, name: device?.name ?? target.name, ...(device?.apiRuns !== undefined && { apiRuns: device.apiRuns }) })
  }

  /**
   * The most access a Fin started here from elsewhere may have: on a cloud machine (whose calls for its Fins the account
   * relays), its lead's, for the account made the machine for that Fin alone; on a device, its ceiling (`PLACED_CEILING`).
   */
  placedCeiling(): AccessTier {
    return this.deps.placedCeiling?.() ?? (this.places?.relays() ? "full" : PLACED_CEILING)
  }

  /**
   * The binding a placed Fin's start brought, as this host holds it to: on a device, what the account's runs say binds
   * its lead's tree, with the run's own access, whatever the start claimed; elsewhere (a cloud machine, which only the
   * account reaches), the binding as it came, with no access of its own. A clause where it can't be held to one.
   */
  async checkedBound(lead: { device: string; thread: string }, claimed: ApiRunBound): Promise<{ bound: ApiRunBound; access?: AccessTier } | { refused: string }> {
    if (!this.deps.apiRunBound) return { bound: claimed }
    let held: { bound: ApiRunBound; access: AccessTier } | null | undefined
    try {
      // A lead outside any run's tree whose turn answers work a run handed it (the person's Apex) names that run.
      held = await this.deps.apiRunBound({ device: lead.device, thread: lead.thread, ...(claimed.handed && { handed: { key: claimed.key, mail: claimed.handed } }) })
    } catch (error) {
      hostWarn("agents", "a placed Fin's API run binding couldn't be checked with the account", { error: errorMessage({ error }) })
      return { refused: "This device couldn't check the API run with the account" }
    }
    if (held === null) return { refused: "The account has no API run with that lead" }
    // A gateway from before the check raises nothing: the binding as it came, at this device's ceiling.
    return held ?? { bound: claimed }
  }

  /**
   * Why work an API run's tree hands to another Thread on this device doesn't go: the key doesn't name this device, or
   * it doesn't accept API runs now. Undefined where it goes.
   */
  async apiRunHandRefusal(bound: ApiRunBound, name: string): Promise<string | undefined> {
    const here = await this.apiRunRefusedHere(bound)
    return here && `${name} runs on this device, and ${here}.${here === NOT_ACCEPTING_HERE ? ACCEPT_HINT : ""}`
  }

  /** Why this device takes no Fin of `bound`'s tree, as a clause; undefined where it does, or where this host isn't a device. */
  async apiRunRefusedHere(bound: ApiRunBound): Promise<string | undefined> {
    if (!this.deps.apiRunHere) return undefined
    const here = await this.deps.apiRunHere().catch(() => undefined)
    if (!here) return "this device couldn't read its own record in the account"
    if (!bound.places.includes(`device:${here.id}`)) return "this device isn't one the API run's key names"
    return here.apiRuns === true ? undefined : NOT_ACCEPTING_HERE
  }

  /** What an API run's tree carries with a Fin it places elsewhere (`AgentsPlaceInput.bound`): its own binding. */
  boundToPlace(apex: Apex, op: string): { bound?: ApiRunBound } {
    const bound = this.store()?.apiRun(placingKey(op)) ?? this.bindingOf(apex)
    return bound ? { bound } : {}
  }

  /**
   * The binding a lead's starts are held to: its tree's (`apiRunOf`); else, while its turn answers a message an API
   * run's tree sent it (`ApexMessage.bound`), that run's, so the work it hands on lands only where the key allows and
   * carries the binding; else, for a start another device placed here for such a tree, the binding that came with it.
   * Undefined for the person's own work.
   */
  bindingOf(apex: Apex): ApiRunBound | undefined {
    const own = this.apiRunOf(apex.thread)
    if (own || apex.away || !apex.conversation) return own
    const store = this.store()
    if (!store) return undefined
    for (const request of this.deps.live.held(apex.conversation)?.requests ?? []) {
      if (request.status !== "dispatching") continue
      // A turn a key asked of this Thread (`mako:api-run-continue`): held to the key by its own request.
      const asked = store.apiRun(turnKey(request.id))
      if (asked) return { ...asked, handed: request.id }
      const ask = store.apexMessagesAnsweredBy(request.id).find((each) => each.bound)
      // Marked handed by its message: a device asked to start one of its Fins asks the account by the run's key and that
      // message (`checkedBound`), which the account ties to this turn alone.
      if (ask?.bound) return { ...ask.bound, handed: ask.mail?.id ?? ask.request }
    }
    return undefined
  }
}
