import { basename } from "node:path"
import { sameFolder } from "../base/real-folders.js"
import type { JsonSchema } from "@mako/git"
import { z } from "zod"
import { hostLog } from "../base/host-log.js"
import type { ApexEntry } from "../contracts/apexes.js"
import type { TokenCounts } from "../contracts/providers-acp.js"
import {
  DESCRIBE_INSTRUCTIONS,
  DESCRIBE_JSON_SCHEMA,
  ROUTE_MIN_WORDS,
  ROUTE_TIMEOUT_MS,
  ROUTE_VERDICT_JSON_SCHEMA,
  ROUTER_INSTRUCTIONS,
  RouteVerdictSchema,
  routePrompt,
  unrouted,
  type RouteAnswer,
  type RouteApex,
  type RouteAsk,
} from "../contracts/routing.js"
import type { HelperRun } from "../contracts/usage-ledger.js"
import type { RoutingRecords } from "./routing-records.js"

/** The person's utility model, as the router asks it: one short, structured completion (`UtilityWork.resolve`). */
export interface RouterModel {
  id: string
  label: string
  complete(request: { instructions: string; prompt: string; schema: JsonSchema; maxOutputTokens: number; reasoning: "low" }, signal: AbortSignal): Promise<string>
}

/** An Apex as the router reads it: a deliberate one (`ApexEntry`), or a Thread that leads Fins, named by its title. */
export type RoutableApex = Pick<ApexEntry, "thread" | "handle" | "name" | "description" | "folder" | "conversation">

export interface ApexRouterDeps {
  /** The person's deliberate Apexes here, with their descriptions and folders (`Apexes.list`). */
  apexes(): readonly RoutableApex[]
  /**
   * The Threads here that lead Fins without a profile, which the work their Fins took describes: offered to the router
   * only where a Thread of its own is placed (`ApexBelonging`), never a draft, whose composer addresses deliberate ones.
   */
  ledApexes?(): readonly RoutableApex[]
  /** The titles of the last few pieces of work an Apex took: its Fins, newest first. */
  recent(thread: string): string[]
  /** Whether an Apex's conversation has a turn running now. */
  working(conversation: string): boolean
  /** The person's utility model, `onUsage` hearing each call's tokens; undefined when they connected none. */
  model(onUsage: (tokens: TokenCounts | undefined) => void): Promise<RouterModel | undefined>
  /** Where a routing call's spend goes: Settings › Usage, as "Mako: Routing". */
  record?(run: HelperRun): void
  /** How similar tasks went lately (`RoutingRecords.recent`): the router reads them as `recent`. */
  records?(): Pick<RoutingRecords, "recent"> | undefined
  now?(): number
}

/** How long a description's draft is waited for: the person is looking at the field. */
const DESCRIBE_TIMEOUT_MS = 8_000
const DraftSchema = z.lazy(() => z.object({ description: z.string() }))

/** How long an answer for the same words in the same folder stands. */
const CACHE_MS = 10 * 60_000
const CACHE_KEPT = 200

/**
 * Which Apex a draft belongs to (`contracts/routing.ts`): guards in code, the judgement in one utility-model call.
 * Code rules out what's plainly not a fit (a draft too short to say, Apexes with no description or in another
 * folder, none left), keeps an answer for the same words ten minutes, and treats a slow or malformed answer, or a
 * handle it didn't offer, as no answer. Nothing it does wakes an Apex.
 */
export class ApexRouter {
  readonly #deps: ApexRouterDeps
  readonly #answers = new Map<string, { at: number; answer: RouteAnswer }>()

  constructor(deps: ApexRouterDeps) {
    this.#deps = deps
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  /**
   * `minWords`: fewer for a Thread's name, which says in a few words what a draft takes six to; `led`: the Apexes that
   * lead Fins without a profile too (`ApexBelonging`).
   */
  async route(ask: RouteAsk, options: { minWords?: number; led?: boolean } = {}): Promise<RouteAnswer> {
    const task = ask.text.trim()
    if (task.split(/\s+/).filter(Boolean).length < (options.minWords ?? ROUTE_MIN_WORDS)) return unrouted("too few words to place")
    const offered = options.led ? [...this.#deps.apexes(), ...(this.#deps.ledApexes?.() ?? [])] : this.#deps.apexes()
    // An Apex says what it handles in its description, or in the work its Fins took; one that says neither is no fit.
    const candidates = offered.filter((apex) => apex.conversation && (apex.description || this.#deps.recent(apex.thread).length) && (!ask.folder || !apex.folder || sameFolder(apex.folder, ask.folder)))
    if (!candidates.length) return { level: "none", why: "no Apex in this folder says what it handles" }
    const source = ask.source ?? "composer"
    const sourceKey = ask.sourceKey ?? `composer:${ask.folder ?? ""}`
    const key = `${options.led ? "led\n" : ""}${source}\n${ask.folder ?? ""}\n${task.toLowerCase().replace(/\s+/g, " ")}`
    const kept = this.#answers.get(key)
    if (kept && this.#now() - kept.at < CACHE_MS) return kept.answer
    const started = this.#now()
    let tokens: TokenCounts | undefined
    let calls = 0
    const model = await this.#deps.model((counted) => {
      calls += 1
      if (counted) tokens = counted
    }).catch(() => undefined)
    if (!model) return unrouted("no utility model connected")
    const byHandle = new Map<string, RoutableApex>(candidates.map((apex) => [apex.handle.toLowerCase(), apex]))
    const apexes: RouteApex[] = candidates.map((apex) => ({
      handle: apex.handle,
      name: apex.name,
      ...(apex.description && { description: apex.description }),
      ...(apex.folder && { folder: basename(apex.folder) }),
      working: apex.conversation ? this.#deps.working(apex.conversation) : false,
      recent: this.#deps.recent(apex.thread).slice(0, 3),
    }))
    // How tasks from the same source went: where each is now, a correction by the person included.
    const recent = this.#deps.records?.()?.recent(sourceKey, (thread) => candidates.find((apex) => apex.thread === thread)?.handle) ?? []
    let answer: RouteAnswer
    let outcome: HelperRun["outcome"] = "completed"
    try {
      const reply = await model.complete({
        instructions: ROUTER_INSTRUCTIONS,
        prompt: routePrompt({ task, source, ...(ask.folder && { folder: basename(ask.folder) }), apexes, ...(recent.length && { recent }) }),
        schema: ROUTE_VERDICT_JSON_SCHEMA,
        maxOutputTokens: 200,
        reasoning: "low",
      }, AbortSignal.timeout(ROUTE_TIMEOUT_MS))
      answer = this.#answerOf(reply, byHandle)
    } catch (error) {
      outcome = "failed"
      answer = unrouted(error instanceof Error && error.name === "TimeoutError" ? "the model took too long" : "the model didn't answer")
    }
    this.#deps.record?.({ id: crypto.randomUUID(), at: started, durationMs: this.#now() - started, calls: Math.max(calls, 1), purpose: "routing", trigger: sourceKey.startsWith("belongs:") ? "A Thread's Apex" : source === "composer" ? "A new Thread's draft" : "An automation's run", connection: model.id, ...(ask.folder && { cwd: ask.folder }), outcome, ...(tokens && { tokens }) })
    hostLog("routing", "routed", { source, level: answer.level, ...("to" in answer && { to: answer.to }), why: answer.why, apexes: candidates.length, recent: recent.length, ms: this.#now() - started })
    if (outcome === "completed") this.#keep(key, answer)
    return answer
  }

  /** The model's reply as an answer: its handles back to Threads, one it wasn't offered read as none. */
  #answerOf(reply: string, byHandle: ReadonlyMap<string, RoutableApex>): RouteAnswer {
    let parsed: unknown
    try {
      parsed = JSON.parse(reply)
    } catch {
      return unrouted("the model didn't answer in the shape asked")
    }
    const verdict = RouteVerdictSchema.safeParse(parsed).data
    if (!verdict) return unrouted("the model didn't answer in the shape asked")
    const why = verdict.why.trim().slice(0, 120)
    const cluster = verdict.cluster.trim().slice(0, 60) || undefined
    if (verdict.level === "none") return { level: "none", why, ...(cluster && { cluster }) }
    if (verdict.level === "unsure") {
      const could = [verdict.to, verdict.also].flatMap((handle) => (handle ? byHandle.get(handle.trim().replace(/^apex:/, "").toLowerCase())?.thread ?? [] : []))
      return { level: "unsure", why, ...(cluster && { cluster }), ...(new Set(could).size === 2 && { could: [...new Set(could)] }) }
    }
    const to = verdict.to ? byHandle.get(verdict.to.trim().replace(/^apex:/, "").toLowerCase()) : undefined
    if (!to) return { level: "none", why: "the model named no Apex it was offered", ...(cluster && { cluster }) }
    const also = verdict.also ? byHandle.get(verdict.also.trim().replace(/^apex:/, "").toLowerCase()) : undefined
    return { level: verdict.level, to: to.thread, ...(also && also.thread !== to.thread && { also: also.thread }), why, ...(cluster && { cluster }) }
  }

  /**
   * A description drafted for a Thread the person is making an Apex: from its title and the work its Fins took, in the
   * field's own shape. Undefined when there's no utility model, or it doesn't answer in time; the field stays empty.
   */
  async draftDescription(work: { title: string; recent: readonly string[]; folder?: string }): Promise<string | undefined> {
    const started = this.#now()
    let tokens: TokenCounts | undefined
    const model = await this.#deps.model((counted) => {
      if (counted) tokens = counted
    }).catch(() => undefined)
    if (!model) return undefined
    let drafted: string | undefined
    try {
      const reply = await model.complete({
        instructions: DESCRIBE_INSTRUCTIONS,
        prompt: JSON.stringify({ title: work.title.slice(0, 200), ...(work.folder && { folder: basename(work.folder) }), work: work.recent.slice(0, 8).map((each) => each.slice(0, 200)) }),
        schema: DESCRIBE_JSON_SCHEMA,
        maxOutputTokens: 300,
        reasoning: "low",
      }, AbortSignal.timeout(DESCRIBE_TIMEOUT_MS))
      drafted = DraftSchema.safeParse(JSON.parse(reply)).data?.description.trim()
    } catch {
      drafted = undefined
    }
    this.#deps.record?.({ id: crypto.randomUUID(), at: started, durationMs: this.#now() - started, calls: 1, purpose: "routing", trigger: "Make this an Apex", connection: model.id, ...(work.folder && { cwd: work.folder }), outcome: drafted ? "completed" : "failed", ...(tokens && { tokens }) })
    return drafted || undefined
  }

  #keep(key: string, answer: RouteAnswer): void {
    this.#answers.delete(key)
    this.#answers.set(key, { at: this.#now(), answer })
    while (this.#answers.size > CACHE_KEPT) this.#answers.delete(this.#answers.keys().next().value!)
  }
}
