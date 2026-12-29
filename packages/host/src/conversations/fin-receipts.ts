import type { LiveSnapshot } from "../contracts/live-conversations.js"
import type { Report } from "../contracts/agents.js"
import { sentAs } from "./fin-requests.js"

/** The queue row reads canceled while the harness owns it. Only its action says why. */
export function queuedSteer(snapshot: LiveSnapshot | null | undefined, request: string) {
  return snapshot?.control?.actions?.find(item => item.input.kind === "steer-queued" && item.input.queuedRequestId === request)
}

/** Read just the sender's receipt. The carrier can contain someone else's work. */
export function finReceipt(snapshot: LiveSnapshot, session: string, request: string, now: number, reports?: () => readonly Report[]): string | undefined {
  const row = snapshot.requests.find(item => item.id === request)
  if (row?.actor?.kind !== "agent" || row.actor.session !== session) return undefined
  const action = queuedSteer(snapshot, request)
  const steer = action?.state.kind
  const accepted = steer === "accepted" || steer === "completed"
  const pending = steer === "dispatching"
  const fallback = steer === "not-accepted"
  const target = action?.input.kind === "steer-queued" ? action.input.requestId : undefined
  const carrier = accepted && target
    ? snapshot.requests.find(item => item.id === target)
    : sentAs(snapshot.requests, request)
  const age = row.createdAt === undefined ? undefined : Math.max(0, now - row.createdAt)
  const waiting = !accepted && !pending && (carrier?.status === "queued" || carrier?.status === "held")
  const answer = reports?.().find(report => report.at >= (row.createdAt ?? 0) && report.answers?.includes(request))
  const evidence = carrier?.nativeDelivery?.evidence.kind
  const provider = accepted ? "accepted" : pending ? "pending" : action && !fallback ? "unknown"
    : waiting ? "waiting" : evidence === "uncertain" ? "unknown" : evidence ?? "unknown"
  return JSON.stringify({
    request, ageMs: age,
    ...(waiting && { queueAgeMs: age }),
    ...(action && { steer: pending ? "pending" : steer, steerStartedAt: action.createdAt }),
    ...(fallback && { fallback: "queue" }),
    ...((accepted || !action || fallback) && {
      turn: carrier?.status,
      ...(row.joinedInto && { folded: true }),
      ...(!accepted && { dispatchedAt: carrier?.dispatchedAt }),
    }),
    provider,
    reply: answer ? "answered" : row.notification ? "none requested" : row.expects === "answer" ? "no linked answer" : "unknown",
    ...(answer && { report: answer.id }),
  })
}
