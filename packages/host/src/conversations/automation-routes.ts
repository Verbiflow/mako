import { hostLog } from "../base/host-log.js"
import { BRIEF_OBJECTIVE_LIMIT, type AgentCaller } from "../contracts/agents.js"
import type { AgentsStartInput, AgentsStartResult } from "../contracts/agent-tools.js"
import type { ApexEntry } from "../contracts/apexes.js"
import { automationTaskHeader, automationTaskWords } from "../contracts/automation-task-words.js"
import type { QueuedPromptEdit } from "../contracts/live-queue.js"
import { namedUuid } from "./cloud-moves.js"
import type { AutomationCause, AutomationDefinition, AutomationRun } from "../contracts/automations.js"
import { ROUTED_TO_THREAD, ownerNow, type RouteAnswer, type RouteAsk, type RouteMove, type RouteMoved, type RouteSource, type RoutedSend, type RoutingRecord } from "../contracts/routing.js"
import type { RoutingRecords } from "./routing-records.js"

/** A run about to start, as `to` reads it: `AutomationLaunch`'s fields this needs. */
interface RunToRoute {
  project: string
  definition: AutomationDefinition
  run: AutomationRun
  /** The conversation the run's own Thread would be, and the message it would send. */
  conversationId: string
  requestId: string
  text: string
  branch?: string
  bindTurn?(turn: { conversation: string; request: string }, to: NonNullable<AutomationRun["to"]>): Promise<void>
}

/**
 * Where a run went. `apex`: into an Apex here (its own Thread, or a Fin of it), the run following `conversation`.
 * `own`: a Thread of its own, as before; `to` says why when the definition named an Apex or asked to route.
 */
type RunRouted =
  | { kind: "apex"; conversation: string; thread?: string; place?: string; to: NonNullable<AutomationRun["to"]> }
  | { kind: "own"; to?: NonNullable<AutomationRun["to"]> }

interface AutomationRoutesDeps {
  apexes(): {
    entries(): ApexEntry[]
    named(ref: string): ApexEntry | undefined
    deliver(thread: string, request: string, text: string): { conversation: string } | { refused: string }
    tell(conversation: string, key: string, text: string): void
  } | undefined
  /** The messages a conversation holds here, and a queued one taken back (`LiveConversations.editQueued`). */
  live: {
    held(id: string): { requests: readonly { id: string; text: string; status: string }[] } | undefined
    editQueued(id: string, input: QueuedPromptEdit): void
  }
  router(): { route(ask: RouteAsk): Promise<RouteAnswer> } | undefined
  records(): RoutingRecords | undefined
  /** A Fin started for an Apex as if it called `agents_start` (`Agents.start`). */
  startFin?(caller: AgentCaller, input: AgentsStartInput): Promise<AgentsStartResult>
  /** The Session an Apex's Thread speaks with, which a Fin started for it reports to. */
  sessionOf(thread: string): string | undefined
  now?(): number
}

function finTurn(session: string, key: string) {
  const operation = `start:${session}:${key}`
  return { conversation: namedUuid(operation), request: namedUuid(`${operation}\nbrief`) }
}

/** The source a run's cause routes as: an event's provider, else the automation itself (a schedule, a commit, Run now). */
function sourceOf(cause: AutomationCause): RouteSource {
  return cause.kind === "event" ? cause.source : "automation"
}

/** A run in a line, as its record and `recent` name it: the automation, and its event's summary when one started it. */
function titleOf(definition: AutomationDefinition, run: AutomationRun): string {
  const event = run.cause.kind === "event" ? `: ${run.cause.summary}` : ""
  return `${definition.name}${event}`.replace(/\s+/g, " ").slice(0, 200)
}

/** What the router reads of a run: what started it, then what it's asked to do. */
function routeText(definition: AutomationDefinition, run: AutomationRun): string {
  const event = run.cause.kind === "event" ? `${run.cause.source} ${run.cause.event}: ${run.cause.summary}\n\n` : ""
  return `${event}${definition.name}. ${definition.prompt.objective}`
}

/**
 * An automation's `to` (design §25), applied as a run starts: `new` leaves it a Thread of its own; `apex:<handle>`
 * gives it to that Apex, as a task in its own Thread (`thread: standing`) or a Fin Mako starts for it (`thread: new`);
 * `route` asks the router at receipt and gives it to the Apex it names `clear` or `likely`, else a Thread of its own.
 * Every routed run keeps a routing record under its client key, which `recent`, "why here" and clusters read; a repeat
 * of the run reaches the same Apex, message and Fin. The Apex must be on this device: one elsewhere, archived or gone
 * leaves the run a Thread of its own, saying why, so nothing is lost.
 */
export class AutomationRoutes {
  readonly #deps: AutomationRoutesDeps
  /**
   * The person's automations (`Automations`, set by composition): a moved run follows its new message, or starts as a
   * Thread of its own.
   */
  runs?: {
    follow(run: NonNullable<RoutingRecord["run"]>, landed: { conversation: string; request: string; to?: NonNullable<AutomationRun["to"]> }): Promise<void>
    own(run: NonNullable<RoutingRecord["run"]>, text: string): Promise<{ conversation: string; request: string } | { refused: string }>
  }

  constructor(deps: AutomationRoutesDeps) {
    this.#deps = deps
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  /** Bind the run before dispatch to the same operation and brief IDs a local Agents.start reserves. */
  externalTurn(owner: string, key: string): { conversation: string; request: string } | undefined {
    const session = this.#deps.sessionOf(owner)
    if (!session || !this.#deps.apexes()?.entries().some(each => each.thread === owner)) return
    return finTurn(session, key)
  }

  async route(launch: RunToRoute): Promise<RunRouted> {
    const { definition, run } = launch
    const to = definition.to
    if (run.external) {
      const owner = run.external.request.owner
      const apex = this.#deps.apexes()?.entries().find(each => each.thread === owner)
      const turn = this.externalTurn(owner, run.clientKey)
      if (!apex || !turn || turn.conversation !== launch.conversationId || turn.request !== launch.requestId || definition.thread !== "new") return { kind: "own" }
      return this.#give(launch, apex, { via: "named" })
    }
    if (to === "new") return { kind: "own" }
    const records = this.#deps.records()
    const kept = records?.get(run.clientKey)
    // A repeat of the run (a restart, a retry): where it went the first time.
    if (kept) return this.#again(launch, kept)
    if (to === "route") return this.#routed(launch)
    const ref = to.slice("apex:".length)
    const apex = this.#deps.apexes()?.named(ref)
    if (!apex) return { kind: "own", to: { via: "named", missed: `Its Apex ${ref} isn't on this device, so it ran as a Thread of its own.` } }
    return this.#give(launch, apex, { via: "named" })
  }

  /** The router's word on a run: an Apex it names clear or likely takes it; otherwise it's a Thread of its own. */
  async #routed(launch: RunToRoute): Promise<RunRouted> {
    const { definition, run, project } = launch
    const answer = await (this.#deps.router()?.route({ text: routeText(definition, run), folder: project, source: sourceOf(run.cause), sourceKey: `automation:${project}#${definition.id}` }) ?? Promise.resolve<RouteAnswer>({ level: "unsure", why: "no router on this host" }))
    const apexes = this.#deps.apexes()
    const base = { key: run.clientKey, at: this.#now(), source: sourceOf(run.cause), sourceKey: `automation:${project}#${definition.id}`, title: titleOf(definition, run), folder: project, level: answer.level, why: answer.why.slice(0, 200), ...(answer.cluster && { cluster: answer.cluster.slice(0, 60) }), run: { project, automation: definition.id, occurrence: run.occurrence } } as const
    if (answer.level === "clear" || answer.level === "likely") {
      const apex = apexes?.entries().find((each) => each.thread === answer.to)
      if (apex) {
        const also = answer.also ? apexes?.entries().find((each) => each.thread === answer.also) : undefined
        return this.#give(launch, apex, { via: "routed", level: answer.level, why: answer.why, ...(also && { also }) }, { ...base, ...(also && { also: [also.thread] }) })
      }
    }
    // Unsure or none: a Thread of its own, its record keeping what the router said (and, unsure, the two it could be)
    // for the line in its Thread that offers each.
    const could = answer.level === "unsure" ? (answer.could ?? []).filter((thread) => apexes?.entries().some((each) => each.thread === thread)).slice(0, 2) : []
    this.#deps.records()?.keep({ ...base, ...(could.length && { also: could }), owners: [{ to: ROUTED_TO_THREAD, at: this.#now(), by: "router" }], conversation: launch.conversationId, request: launch.requestId })
    return { kind: "own", to: { via: "routed", level: answer.level === "none" || answer.level === "unsure" ? undefined : answer.level, why: answer.why.slice(0, 200) } }
  }

  /** A run given to an Apex here: a task in its own Thread, or a Fin of it, kept in its record before it's sent. */
  async #give(launch: RunToRoute, apex: ApexEntry, how: { via: "named" | "routed"; level?: "clear" | "likely"; why?: string; also?: ApexEntry }, record?: Omit<RoutingRecord, "owners" | "conversation" | "request">): Promise<RunRouted> {
    const { definition, run } = launch
    const to = { apex: apex.thread, name: apex.name, via: how.via, ...(how.level && { level: how.level }), ...(how.why && { why: how.why.slice(0, 200) }) }
    const header = automationTaskHeader({ automation: definition.name, task: run.clientKey, via: how.via, ...(how.level && { level: how.level }), ...(how.why && { why: how.why }), ...(how.also && { also: how.also.name }) })
    const text = `${header}\n\n${launch.text}`
    if (definition.thread === "new" && how.via === "named") {
      return this.#fin(launch, apex, text, to)
    }
    const given = this.#deps.apexes()?.deliver(apex.thread, launch.requestId, text)
    if (!given || "refused" in given) return { kind: "own", to: { ...to, missed: `${apex.name} couldn't take it (${given?.refused ?? "no Apexes here"}), so it ran as a Thread of its own.` } }
    if (record) this.#deps.records()?.keep({ ...record, owners: [{ to: apex.thread, name: apex.name, at: this.#now(), by: "router" }], conversation: given.conversation, request: launch.requestId })
    hostLog("routing", "automation run given", { automation: definition.id, occurrence: run.occurrence, apex: apex.thread, via: how.via, ...(how.level && { level: how.level }) })
    return { kind: "apex", conversation: given.conversation, to }
  }

  /** A Fin Mako starts for the Apex from the run, as the Apex's own `agents_start` would, under the run's client key. */
  async #fin(launch: RunToRoute, apex: ApexEntry, text: string, to: NonNullable<AutomationRun["to"]>): Promise<RunRouted> {
    const session = this.#deps.sessionOf(apex.thread)
    const fallback = (reason: string) => ({ kind: "own" as const, to: { ...to, missed: `${apex.name} couldn't start a Fin for it (${reason}), so it ran as a Thread of its own.` } })
    if (!session || !this.#deps.startFin) return fallback("it has no Session here")
    const turn = finTurn(session, launch.run.clientKey)
    const destination = { ...to, fin: true as const }
    // Queue admission can outlive this host. Bind to the IDs the queue will launch, even if the reply is lost.
    if (!launch.run.external) {
      if (!launch.bindTurn) throw new Error("The automation cannot save its Fin before starting it.")
      await launch.bindTurn(turn, destination)
    }
    const { start } = launch.definition
    const started = await this.#deps.startFin({ kind: "agent", session }, {
      brief: { objective: text.slice(0, BRIEF_OBJECTIVE_LIMIT) },
      name: launch.definition.id.slice(0, 40),
      title: `${launch.definition.name} · ${launch.run.occurrence}`.slice(0, 120),
      ...(start.harness && { harness: start.harness }),
      ...(start.model && { model: start.model }),
      ...(start.reasoning && { reasoning: start.reasoning }),
      ...(start.rule !== undefined && { rule: start.rule }),
      access: start.access,
      place: start.place,
      ...(start.workspace && { workspace: { ...(launch.branch && { branch: launch.branch }), ...(start.workspace.base && { base: start.workspace.base }) } }),
      cwd: launch.project,
      clientKey: launch.run.clientKey,
    })
    if ("refused" in started) {
      // A conflict may describe an existing operation. An unavailable host may have lost its reply.
      if (!["budget", "place-unavailable", "access", "unknown-harness", "unknown-model", "unknown-rule", "limited", "overlap", "rate-limited", "no-parent", "unknown-apex"].includes(started.refused)) throw new Error(started.why)
      const own = fallback(started.why.slice(0, 200))
      if (!launch.run.external) await launch.bindTurn?.({ conversation: launch.conversationId, request: launch.requestId }, own.to)
      return own
    }
    if (launch.run.external && started.conversation !== launch.conversationId) throw new Error("The external Fin has no confirmed local turn.")
    hostLog("routing", "automation run given", { automation: launch.definition.id, occurrence: launch.run.occurrence, apex: apex.thread, state: started.state })
    return { kind: "apex", conversation: started.conversation ?? turn.conversation, to: destination, ...(started.child && { thread: started.child }), ...(started.place && { place: started.place }) }
  }

  /** A run seen before: the Apex and message it went to, sent again only if it never arrived. */
  async #again(launch: RunToRoute, kept: RoutingRecord): Promise<RunRouted> {
    const owner = kept.owners.at(-1)
    if (!owner || owner.to === ROUTED_TO_THREAD) return { kind: "own", to: { via: "routed", why: kept.why } }
    const apex = this.#deps.apexes()?.entries().find((each) => each.thread === owner.to)
    if (!apex) return { kind: "own", to: { via: "routed", missed: "The Apex it went to isn't on this device any more, so it ran as a Thread of its own." } }
    const level = kept.level === "clear" || kept.level === "likely" ? kept.level : undefined
    return this.#give(launch, apex, { via: "routed", ...(level && { level }), why: kept.why })
  }

  /**
   * The composer sent a draft the router placed, or the person took its chip off (`mako:routing-sent`): kept so the
   * line above it in the Apex's Thread says why, and so `recent` reads the person's correction next time.
   */
  sent(send: RoutedSend): RoutingRecord | undefined {
    const records = this.#deps.records()
    if (!records) return undefined
    const now = this.#now()
    const key = send.request ? `compose:${send.request}` : `compose:kept:${namedUuid(`${send.folder ?? ""}\n${send.text}`)}`
    const name = (thread: string | undefined) => (thread ? this.#deps.apexes()?.entries().find((each) => each.thread === thread)?.name : undefined)
    const routed = send.routed ?? send.to
    const owners: RoutingRecord["owners"] = [
      ...(routed && send.level !== "none" && send.level !== "unsure" ? [{ to: routed, ...(name(routed) && { name: name(routed)! }), at: now, by: "router" as const }] : [{ to: ROUTED_TO_THREAD, at: now, by: "router" as const }]),
      // Sent elsewhere than the router said, or kept a Thread: the person's correction.
      ...((send.to ?? ROUTED_TO_THREAD) !== (routed && send.level !== "none" && send.level !== "unsure" ? routed : ROUTED_TO_THREAD) ? [{ to: send.to ?? ROUTED_TO_THREAD, ...(name(send.to) && { name: name(send.to)! }), at: now, by: "person" as const }] : []),
    ]
    return records.keep({
      key,
      at: now,
      source: "composer",
      sourceKey: `composer:${send.folder ?? ""}`,
      title: send.text.replace(/\s+/g, " ").trim().slice(0, 200),
      ...(send.folder && { folder: send.folder }),
      level: send.level,
      why: send.why.slice(0, 200),
      ...(send.cluster && { cluster: send.cluster.slice(0, 60) }),
      ...(send.also && { also: [send.also] }),
      owners,
      ...(send.conversation && { conversation: send.conversation }),
      ...(send.request && { request: send.request }),
    })
  }

  /**
   * The person sends a routed task elsewhere (`mako:routing-move`): another Apex here, or a Thread of its own. A run's
   * message still queued where it was is taken back; one already taken is that Apex's to drop, told once. The record
   * keeps the move as the person's, which `recent` reads next time. A composer's message is the person's to move in
   * their composer: only the correction is kept.
   */
  async move(key: string, move: RouteMove): Promise<RouteMoved> {
    const records = this.#deps.records()
    const record = records?.get(key)
    if (!records || !record) return { refused: "Mako has no record of that task here." }
    const now = this.#now()
    const owner = ownerNow(record)
    if (owner?.to === move.to) return { record }
    const apexes = this.#deps.apexes()
    const target = move.to === ROUTED_TO_THREAD ? undefined : apexes?.entries().find((each) => each.thread === move.to)
    if (move.to !== ROUTED_TO_THREAD && (!target || !target.conversation)) return { refused: "That Apex isn't on this device." }
    if (!record.run) {
      const moved = records.moved(key, { to: move.to, ...(target && { name: target.name }), at: now, by: "person" }, {})
      return moved ? { record: moved } : { refused: "Mako has no record of that task here." }
    }
    const was = record.conversation ? this.#deps.live.held(record.conversation)?.requests.find((asked) => asked.id === record.request) : undefined
    const words = was ? automationTaskWords(was.text)?.body ?? was.text : undefined
    if (!words) return { refused: "Its message isn't on this device any more." }
    const request = namedUuid(`routing-move:${key}:${record.owners.length}`)
    const landed = await this.#land(record, record.run, target, request, words)
    if ("refused" in landed) return landed
    // Where it was: taken back while still queued, else that Apex is told once that it isn't its any more.
    if (was && record.conversation) {
      if (was.status === "queued") this.#deps.live.editQueued(record.conversation, { requestId: was.id, expectedText: was.text, change: { kind: "remove" } })
      else if (owner && owner.to !== ROUTED_TO_THREAD) apexes?.tell(record.conversation, `routing-move:${key}`, `The person moved the task ${key} ${target ? `to ${target.name}` : "to a Thread of its own"}. It isn't yours any more: stop work on it, and take it out of your plan.`)
    }
    const moved = records.moved(key, { to: move.to, ...(target && { name: target.name }), at: now, by: "person" }, landed)
    return moved ? { record: moved } : { refused: "Mako has no record of that task here." }
  }

  /** A moved run's new home: the other Apex's Thread, as the person's, or a Thread of its own; the run follows it. */
  async #land(record: RoutingRecord, run: NonNullable<RoutingRecord["run"]>, target: ApexEntry | undefined, request: string, words: string): Promise<{ conversation: string; request: string } | { refused: string }> {
    if (!target) {
      const own = await this.runs?.own(run, words)
      return own ?? { refused: "Automations aren't open on this host." }
    }
    const header = automationTaskHeader({ automation: run.automation, task: record.key, via: "routed", moved: true })
    const given = this.#deps.apexes()?.deliver(target.thread, request, `${header}\n\n${words}`)
    if (!given || "refused" in given) return { refused: `${target.name} couldn't take it: ${given?.refused ?? "no Apexes here"}.` }
    const landed = { conversation: given.conversation, request }
    await this.runs?.follow(run, { ...landed, to: { apex: target.thread, name: target.name, via: "routed", why: "sent here by the person" } })
    return landed
  }
}
