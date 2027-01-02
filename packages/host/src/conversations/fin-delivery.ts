import { pullKey, pullRef } from "../contracts/agents.js"
import { DeliveryRepositorySchema, type DeliveryPull, type FinDelivery, type PullObservation } from "../contracts/fin-delivery.js"
import { discussionTarget, pendingReportAction, type ReportAction } from "../contracts/report-actions.js"
import { landable } from "./pull-landings.js"

/** An action covers one revision. A newer head never inherits its predecessor's approval or queue entry. */
export function finDelivery(actions: readonly ReportAction[], observed: readonly PullObservation[], ownerName?: (id: string) => string | undefined): FinDelivery | undefined {
  const readings = new Map(observed.map(pull => [pullKey(pull), pull]))
  const pulls = new Map<string, DeliveryPull>()
  const dismissed = new Set<string>()
  let other = 0
  let discussion: FinDelivery["discussion"]
  let handoff: FinDelivery["handoff"]
  for (const action of actions) {
    const target = landable(action.target)
    const pull = !("why" in target) && valid(target.repository, action.target.ref) ? target : undefined
    const key = pull && pullKey(pull)
    const reading = key ? readings.get(key) : undefined
    // Closing the PR retires its linked work without changing any report's disposition.
    if (reading?.stage === "merged" || reading?.stage === "closed") continue
    if (!pendingReportAction(action)) {
      if (key && reading && reading.head === pull?.head &&
        (action.disposition.kind === "dismiss" || action.disposition.kind === "supersede")) dismissed.add(key)
      continue
    }
    if (!discussion && discussionTarget(action.target)) {
      const owner = action.owner === action.parent ? "This Thread" : ownerName?.(action.owner) ?? "Assigned Fin"
      discussion = { action: action.action.replace(/\s+/g, " ").trim(), owner }
    }
    const sent = !action.landing && !action.returned ? action.delivery?.state : undefined
    const unsettled = sent === "ready" || sent === "delivered" ? "unresolved" : sent
    if (unsettled && (!handoff || unsettled === "uncertain")) handoff = unsettled
    // Newest pending action supplies the link. Separate requests still count until explicitly superseded.
    if (!pull || !key || pulls.has(key)) {
      other++
      continue
    }
    const head = action.landing?.taken?.head ?? pull.head
    const landing = action.landing
    const newerQueue = reading?.queueKnown && landing && reading.at > landing.at
    const stage = unsettled ? "unknown"
      : reading && reading.head !== head ? "changed"
      : action.returned || landing?.phase === "returned" ? "returned"
      : newerQueue ? reading.stage
      : landing?.phase === "queued" ? "queued"
      : landing?.phase === "merging" ? "requested"
      : landing && (!reading || reading.stage === "open") ? "waiting" : reading?.stage ?? "unknown"
    const at = stage === "queued" && landing?.phase === "queued"
      ? Math.max(landing.at, reading?.stage === "queued" ? reading.at : 0)
      : stage === "returned" && action.returned ? action.updatedAt : reading?.at ?? landing?.at
    pulls.set(key, { repository: pull.repository, number: pull.number, stage, ...(at !== undefined && { at }) })
  }
  for (const [key, pull] of readings) {
    if (!pull.own || pulls.has(key) || dismissed.has(key) || pull.stage === "merged" || pull.stage === "closed") continue
    pulls.set(key, { repository: pull.repository, number: pull.number, stage: pull.stage, at: pull.at })
  }
  return pulls.size || other ? { pulls: [...pulls.values()], actions: other, ...(discussion && { discussion }), ...(handoff && { handoff }) } : undefined
}

function valid(repository: string, ref: string) {
  return DeliveryRepositorySchema.safeParse(repository).success &&
    (!ref.includes("://") || /^https:\/\/github\.com\//i.test(ref.trim()))
}

export function observedPull(url: string, head: string | undefined, stage: DeliveryPull["stage"], at: number, own: boolean, queueKnown = false): PullObservation | undefined {
  const ref = pullRef(url)
  if (!ref?.repository || !ref.url || !valid(ref.repository, url) || !head || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(head)) return
  return { repository: ref.repository, number: ref.number, head, stage, at, own, ...(queueKnown && { queueKnown }) }
}
