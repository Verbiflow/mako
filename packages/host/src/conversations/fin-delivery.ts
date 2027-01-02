import { pullKey, pullRef } from "../contracts/agents.js"
import { DeliveryRepositorySchema, type DeliveryPull, type FinDelivery, type PullObservation } from "../contracts/fin-delivery.js"
import { pendingReportAction, type ReportAction } from "../contracts/report-actions.js"
import { landable } from "./pull-landings.js"

/** An action covers one revision. A newer head never inherits its predecessor's approval or queue entry. */
export function finDelivery(actions: readonly ReportAction[], observed: readonly PullObservation[]): FinDelivery | undefined {
  const readings = new Map(observed.map(pull => [pullKey(pull), pull]))
  const pulls = new Map<string, DeliveryPull>()
  const seen = new Set<string>()
  let other = 0
  for (const action of actions) {
    const target = landable(action.target)
    if ("why" in target || !valid(target.repository, action.target.ref)) {
      if (pendingReportAction(action)) other++
      continue
    }
    const key = pullKey(target)
    if (seen.has(key)) continue
    seen.add(key)
    const reading = readings.get(key)
    const head = action.landing?.taken?.head ?? target.head
    if (!pendingReportAction(action)) {
      if (reading?.head === head) readings.delete(key)
      continue
    }
    readings.delete(key)
    if (reading?.head === head && (reading.stage === "merged" || reading.stage === "closed")) continue
    const landing = action.landing
    const newerQueue = reading?.queueKnown && landing && reading.at > landing.at
    const stage = reading && reading.head !== head ? "changed"
      : action.returned || landing?.phase === "returned" ? "returned"
      : newerQueue ? reading.stage
      : landing?.phase === "queued" ? "queued"
      : landing?.phase === "merging" ? "requested"
      : landing && (!reading || reading.stage === "open") ? "waiting" : reading?.stage ?? "unknown"
    const at = stage === "queued" && landing?.phase === "queued"
      ? Math.max(landing.at, reading?.stage === "queued" ? reading.at : 0)
      : stage === "returned" && action.returned ? action.updatedAt : reading?.at ?? landing?.at
    pulls.set(key, { repository: target.repository, number: target.number, stage, ...(at !== undefined && { at }) })
  }
  for (const [key, pull] of readings) {
    if (!pull.own || pull.stage === "merged" || pull.stage === "closed") continue
    pulls.set(key, { repository: pull.repository, number: pull.number, stage: pull.stage, at: pull.at })
  }
  return pulls.size || other ? { pulls: [...pulls.values()], actions: other } : undefined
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
