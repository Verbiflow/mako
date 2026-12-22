import type { SessionSettings } from "@mako/sessions/settings"
import type { Report } from "../contracts/agents.js"
import type { AgentVerb } from "../contracts/agent-tools.js"
import type { LiveAction } from "../contracts/live-actions.js"
import type { LiveRequest, LiveSnapshot } from "../contracts/live-conversations.js"
import type { Actor } from "../contracts/thread-identity.js"
import { holdOf } from "../contracts/request-hold.js"
import { namedUuid } from "./cloud-moves.js"
import type { AgentsDeps } from "./agent-deps.js"

/** What a turn took: the request that began it and those steered into it, unless they were refused. */
export function inputsOf(request: string, actions: readonly LiveAction[] | undefined): string[] {
  const steered = (actions ?? []).flatMap(({ input, state }) => {
    if (input.kind === "compact" || input.requestId !== request || state.kind === "failed" || state.kind === "not-accepted") return []
    return [input.kind === "steer-queued" ? input.queuedRequestId : input.id]
  })
  return [request, ...steered]
}

/** The tool a Fin reports with. */
const REPORT_TOOL = "agents_report" satisfies `agents_${AgentVerb}`

/**
 * Whether a conversation's agent has `agents_report` to call: its harness was listed it (`AgentsDeps.toolsListed`).
 * A Thread that launched before it was gathered under an Apex wasn't, and its harness never hears its tools changed:
 * Mako never asks or reminds it to call a tool it hasn't got, and its turn's end is its report.
 */
export function hasReportTool(deps: Pick<AgentsDeps, "toolsListed">, conversation: string): boolean {
  return !deps.toolsListed || deps.toolsListed(conversation)?.has(REPORT_TOOL) === true
}

export const TURN_WAIT_ACTOR: Actor = { kind: "service", name: "turn-wait" }

export function isTurnWaitNote(request: Pick<LiveRequest, "actor">): boolean {
  return request.actor?.kind === "service" && request.actor.name === "turn-wait"
}

/** A steer the harness took, as `inputDelivered` reads it. */
export type SteerDelivered = Pick<LiveRequest, "id" | "text" | "actor"> & Partial<Pick<LiveRequest, "digest" | "continues" | "goal" | "preserveQuestions">>

/** A message Mako's exit or a crash paused, which the next host resumes for a Fin: never a Stop's, which waits for a deliberate resume. */
export function madePaused(request: LiveRequest): boolean {
  const hold = holdOf(request)
  return hold?.kind === "paused" && hold.by === "mako"
}

export function pausedForFin(request: LiveRequest): boolean {
  return madePaused(request) && (request.actor?.kind === "agent" || request.continues?.auto === true || makoSent(request))
}

/**
 * A message Mako itself sent (a service's: a wait that fired, an ask to report, a pull request's outcome, a moved base,
 * a goal's next step), which nobody but Mako would send on. Paused by an exit and left so, it held every message behind
 * it, the person's too, for good: a turn-wait note the host quit while handing over (2026-12-10).
 */
export function makoSent(request: Pick<LiveRequest, "actor">): boolean {
  return request.actor?.kind === "service"
}

/**
 * The brief/digest identity a cut turn still reconciles against its native transcript (`LiveDispatch`). Task briefs
 * remain retained context for a new continuation; digests keep their report payload, since an admitted but unheard
 * notification otherwise has no delivery left. Neither a Stop nor a native receipt is bypassed.
 */
export function cutBrief(op: string | undefined, cut: LiveRequest): string | undefined {
  const root = cut.continues?.brief ?? (cut.digest || (op !== undefined && cut.id === namedUuid(`${op}\nbrief`)) ? cut.id : undefined)
  return cut.nativeDelivery?.evidence.kind !== "accepted" ? root : undefined
}

/** Whether a harness took a request: `prepared` and `uncertain` say it may not have, and a refusal that it didn't. */
export function handedOver(request: LiveRequest): boolean {
  const evidence = request.nativeDelivery?.evidence.kind
  return request.status === "completed" || evidence === "submitted" || evidence === "accepted"
}

/** What answers whether a report settles a question its Apex asked (`answeredBy`): all of a report that asks. */
export type ReportMark = Pick<Report, "at" | "status" | "handoff" | "awaits" | "answers">

/**
 * What a conversation runs with now: the last model asked of its active binding, else what that binding's session says.
 * A request that ran on another binding says nothing of it: after a move it's the source's model, not this one.
 */
export function settingsIn(snapshot: Pick<LiveSnapshot, "requests"> & { session: Pick<LiveSnapshot["session"], "settings">; control?: Pick<NonNullable<LiveSnapshot["control"]>, "activeBindingId" | "bindings"> }): SessionSettings | undefined {
  const active = snapshot.control?.activeBindingId
  const here = (request: LiveRequest) => !active || (request.nativeRun?.bindingId ?? request.targetBindingId ?? active) === active
  const chosen = snapshot.requests.filter((request) => request.tuning?.model && here(request)).at(-1)?.tuning
  const binding = snapshot.control?.bindings.find((candidate) => candidate.id === active)
  return chosen ?? snapshot.session.settings ?? binding?.tuning
}

/**
 * Whether a Fin's reports since it took its Apex's question `request` at `at` answer it: any but progress, or progress
 * that hands work on, waits on someone else, or names it in `answers` (`docs/delivery-queue.md` rule 17).
 */
export function answeredBy(reports: readonly ReportMark[], request: string, at: number): boolean {
  return reports.some((report) => report.at >= at && (report.status !== "progress" || report.handoff || report.awaits || report.answers?.includes(request)))
}

/**
 * How many of a Fin's turns its model answered since it took a message (`taken`): the turn it went in and those after,
 * each `completed`. One a limit, a failure or a stop cut owes nothing it couldn't answer, so it doesn't count toward a
 * reminder or its Apex's line.
 */
export function answeredTurns(requests: readonly LiveRequest[], taken: { at: number; into: string }): number {
  return requests.filter((each) => each.status === "completed" && (each.id === taken.into || (each.dispatchedAt ?? -1) >= taken.at)).length
}

/**
 * When a Fin's harness took `request`, and the turn it went in: its own turn once handed over, the turn it was folded into
 * (`joinedInto`) once that was, or the running turn a steer of it reached (`steer-queued`, accepted). Undefined while
 * it hasn't been taken.
 */
export function takenAs(request: LiveRequest, requests: readonly LiveRequest[], actions: readonly LiveAction[]): { at: number; into: string } | undefined {
  if (request.status === "canceled") {
    if (request.joinedInto !== undefined) {
      const carrier = requests.find((each) => each.id === request.joinedInto)
      return carrier && handedOver(carrier) ? { at: carrier.dispatchedAt ?? carrier.createdAt ?? 0, into: carrier.id } : undefined
    }
    const steer = actions.find((action) => action.input.kind === "steer-queued" && action.input.queuedRequestId === request.id && action.state.kind === "accepted")
    return steer?.input.kind === "steer-queued" ? { at: steer.createdAt, into: steer.input.requestId } : undefined
  }
  return handedOver(request) ? { at: request.dispatchedAt ?? request.createdAt ?? 0, into: request.id } : undefined
}

/** The message a request ID went as: the one it was folded into when it went (`LiveRequest.joined`), else its own. */
export function sentAs(requests: readonly LiveRequest[], id: string): LiveRequest | undefined {
  return requests.find((request) => request.joined?.some((joined) => joined.id === id)) ?? requests.find((request) => request.id === id)
}
