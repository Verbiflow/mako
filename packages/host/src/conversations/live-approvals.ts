import { randomUUID } from "node:crypto"
import { approvalAnswerDigest, approvalIntentDigest } from "../harnesses/index.js"
import { isDeepStrictEqual } from "node:util"
import { ANSWERED_DIFFERENTLY, ApprovalSubmissionSchema, NativeApprovalDecisionSchema, sameNativeApproval, type NativeApprovalDecision, type NativeApprovalIdentity, type ApprovalEndSource, type ApprovalOrigin, type ApprovalResponse, type ApprovalSubmission } from "../contracts/approval-response.js"
import type { LivePermissionRequest, LivePermissionResponse } from "../contracts/providers-acp.js"
import type { LiveAccess, Resident } from "./live-runtime.js"
import type { ConversationControl } from "../contracts/conversation-control.js"
import { stagedCall } from "../base/live-steps.js"

/** Recovery reads unresolved evidence first, but observers also need answered
 * identities to recognize callbacks replayed by a replacement connection. */
export function knownApprovalOccurrences(control: ConversationControl | undefined, bindingId: string): NativeApprovalIdentity[] {
  const observations = control?.approvalObservations?.filter(item => item.bindingId === bindingId) ?? []
  const receipts = control?.approvalResponses?.filter(item => item.origin.bindingId === bindingId) ?? []
  const known = new Map<string, NativeApprovalIdentity>()
  const add = (identity: NativeApprovalIdentity | undefined) => {
    if (identity) known.set(JSON.stringify([identity.scope, identity.sessionId, identity.requestId]), identity)
  }
  for (const receipt of receipts) if (!receipt.nativeDecision) add(receipt.origin.native)
  for (const item of observations) if (!item.decision) add(item.identity)
  for (const receipt of receipts) add(receipt.origin.native)
  for (const item of observations) add(item.identity)
  return [...known.values()]
}

interface SubmissionEvidence { state?: ApprovalSubmission }

/**
 * How long the harness may take to take an answer from Mako. Every harness hands it over in a moment (a callback, a
 * write, one local request); past this it's hung, and the answer is saved as uncertain so its card says so rather than
 * staying "sending" until the process dies.
 */
export const APPROVAL_DELIVERY_MS = 30_000

/** One durable answer intent per observed approval, independent of provider transport. */
export class LiveApprovals {
  private readonly epoch = randomUUID()
  private readonly host: LiveAccess
  constructor(host: LiveAccess) { this.host = host }

  private origin(resident: Resident, nativeRequestId: string, observationId?: string, native?: NativeApprovalIdentity): ApprovalOrigin {
    const bindingId = this.host.control(resident).activeBindingId
    const origin: ApprovalOrigin = {
      nativeRequestId, observationId, bindingId, epoch: this.epoch,
      generation: resident.generation,
      connectionGeneration: resident.bindingGenerations.get(bindingId) ?? 0,
      runId: resident.snapshot.requests.find(request => request.status === "dispatching")?.id
        ?? resident.snapshot.session.nativeRunId,
    }
    if (native) origin.native = native
    return origin
  }

  /**
   * Whether an approval is still pending on the connection that raised it,
   * in the same turn. One raised before a turn, as Grok asks to trust a
   * folder before its session opens, is answerable while it opens and once
   * the next turn starts.
   */
  private pendingHere(resident: Resident, origin: ApprovalOrigin): boolean {
    const current = this.origin(resident, origin.nativeRequestId, origin.observationId, origin.native)
    if (origin.runId === undefined) current.runId = undefined
    return isDeepStrictEqual(origin, current)
  }

  observe(resident: Resident, request: LivePermissionRequest): void {
    const origin = this.origin(resident, request.id, request.observationId, request.native)
    const control = this.host.control(resident)
    // Native occurrence identity survives callback/connection replacement. A new
    // callback is not permission to replay an answer with uncertain delivery.
    const sameOccurrence = (prior: ApprovalOrigin | undefined) =>
      prior?.bindingId === origin.bindingId && origin.native !== undefined
        ? sameNativeApproval(prior.native, origin.native)
        : isDeepStrictEqual(prior, origin)
    if (origin.native && control.approvalObservations?.some(item => item.decision && item.bindingId === origin.bindingId && sameNativeApproval(item.identity, origin.native))) return
    if (control.approvalResponses?.some(receipt => sameOccurrence(receipt.origin) &&
      (receipt.nativeDecision || receipt.state.kind !== "not-submitted" || !receipt.state.pending))) return
    const previous = resident.snapshot.permissions.find(item => sameOccurrence(item.origin))
    resident.snapshot = {
      ...resident.snapshot,
      control: origin.native && !(control.approvalObservations ?? []).some(item => item.bindingId === origin.bindingId && sameNativeApproval(item.identity, origin.native)) && (control.approvalObservations?.length ?? 0) < 2000
        ? { ...control, approvalObservations: [...(control.approvalObservations ?? []), { bindingId: origin.bindingId, identity: origin.native }] }
        : control,
      permissions: [
        ...resident.snapshot.permissions.filter(item => item !== previous),
        { ...request, id: previous?.id ?? randomUUID(), origin },
      ],
    }
  }

  /** Native evidence settles only its exact binding and native occurrence. */
  decision(resident: Resident, bindingId: string, raw: NativeApprovalDecision): void {
    const control = this.host.control(resident)
    const binding = control.bindings.find(item => item.id === bindingId)
    if (!binding || this.host.dependencies.driver(binding.provider)?.approvalEvidence.kind !== "native-decisions") return
    const decision = NativeApprovalDecisionSchema.parse(raw)
    const matches = control.approvalResponses?.filter(receipt => receipt.origin.bindingId === bindingId &&
      receipt.origin.native && sameNativeApproval(receipt.origin.native, decision.identity)) ?? []
    const observations = control.approvalObservations?.filter(item => item.bindingId === bindingId && sameNativeApproval(item.identity, decision.identity)) ?? []
    // Keep observed native questions after their transient UI row disappears.
    // Native output and decision observation can arrive in either order.
    if (observations.length > 1 || observations[0]?.decision || matches.length > 1 || (!observations.length && matches.length !== 1)) return
    resident.snapshot = { ...resident.snapshot,
      permissions: resident.snapshot.permissions.filter(request => request.origin?.bindingId !== bindingId || !sameNativeApproval(request.origin.native, decision.identity)),
      control: { ...control,
        approvalObservations: control.approvalObservations?.map(item => item === observations[0] ? { ...item, decision } : item),
        approvalResponses: control.approvalResponses?.map(receipt => receipt === matches[0] && !receipt.nativeDecision ? { ...receipt, nativeDecision: decision } : receipt),
      },
    }
  }

  /** Exact occurrence reconciliation. A bare native ID may name a newer request. */
  end(
    resident: Resident,
    bindingId: string,
    event: { requestId: string; observationId: string; source: ApprovalEndSource }
  ): void {
    const matches = (origin: ApprovalOrigin | undefined) =>
      origin?.observationId === event.observationId &&
      origin.nativeRequestId === event.requestId &&
      origin.bindingId === bindingId &&
      origin.epoch === this.epoch &&
      origin.generation === resident.generation &&
      origin.connectionGeneration === (resident.bindingGenerations.get(bindingId) ?? 0)
    const control = this.host.control(resident)
    resident.snapshot = {
      ...resident.snapshot,
      permissions: resident.snapshot.permissions.filter(request => !matches(request.origin)),
      control: {
        ...control,
        approvalResponses: control.approvalResponses?.map(receipt => {
          if (!matches(receipt.origin) || receipt.ended) return receipt
          return {
            ...receipt,
            ended: { source: event.source, observedAt: Date.now() },
            state: receipt.state.kind === "dispatching"
              ? { kind: "uncertain", reason: "The approval request ended before answer submission was confirmed." }
              : receipt.state,
          }
        }),
      },
    }
  }

  /** Ending a connection/turn is not evidence that its pending answer arrived. */
  settle(resident: Resident, bindingId: string): void {
    const control = this.host.control(resident)
    if (!control.approvalResponses?.some(receipt => receipt.origin.bindingId === bindingId && receipt.state.kind === "dispatching")) return
    resident.snapshot = { ...resident.snapshot, control: { ...control,
      approvalResponses: control.approvalResponses.map(receipt => receipt.origin.bindingId === bindingId && receipt.state.kind === "dispatching"
        ? { ...receipt, state: { kind: "uncertain", reason: "The connection or turn ended before answer submission was confirmed." } } : receipt),
    } }
  }

  private save(resident: Resident, receipt: ApprovalResponse): void {
    const previous = resident.snapshot
    const control = this.host.control(resident)
    resident.snapshot = {
      ...previous,
      permissions: receipt.nativeDecision || receipt.state.kind === "submitted" || (receipt.state.kind === "not-submitted" && !receipt.state.pending)
        ? previous.permissions.filter(request => request.id !== receipt.id)
        : receipt.state.kind === "not-submitted" && receipt.state.pending
          ? previous.permissions.map(request => request.id === receipt.id ? { ...request, id: randomUUID() } : request)
          : previous.permissions,
      control: { ...control, approvalResponses: [
        ...(control.approvalResponses ?? []).filter(item => item.id !== receipt.id), receipt,
      ] },
    }
    try { this.host.flush(resident) } catch (error) {
      resident.snapshot = previous
      this.host.storageFailed(resident, { error })
      throw error
    }
  }

  async respond(id: string, requestId: string, response: LivePermissionResponse): Promise<void> {
    const resident = this.host.require(id)
    const digest = approvalIntentDigest(response)
    const control = this.host.control(resident)
    const existing = control.approvalResponses?.find(item => item.id === requestId)
    if (existing) {
      if (existing.digest !== digest) throw new Error(`This approval ${ANSWERED_DIFFERENTLY}`)
      if (existing.nativeDecision || existing.state.kind === "submitted" || existing.state.kind === "not-submitted") return
      throw new Error("This approval answer was already saved. Delivery is unconfirmed; it will not be sent again.")
    }
    const request = resident.snapshot.permissions.find(item => item.id === requestId)
    const driver = resident.driver
    // An approval raised as the session opens (Grok's folder trust, asked before its session exists) is answered while
    // it's still opening: the start waits on that answer. `pendingHere` holds it to the connection that raised it.
    if (!request?.origin || !driver || resident.closing || resident.transferring || resident.storageFault ||
      !this.pendingHere(resident, request.origin))
      throw new Error("That approval is no longer pending on this connection")
    if (response.kind === "choice") {
      if (response.optionId !== null && !request.options.some(option => option.optionId === response.optionId))
        throw new Error("That approval option is unavailable")
      if (response.feedback !== undefined && (response.optionId === null || response.optionId !== request.feedbackOption))
        throw new Error("That answer can't carry a message")
    } else if (!request.questions || Object.keys(response.answers).some(key => !request.questions?.some(question => question.id === key))) {
      throw new Error("Those answers do not belong to this approval")
    }
    if ((control.approvalResponses?.length ?? 0) >= 2000)
      throw new Error("This conversation has reached its saved approval limit. Continue in a new fork.")
    const receipt: ApprovalResponse = {
      id: request.id, origin: request.origin, digest, createdAt: Date.now(), state: { kind: "dispatching" },
    }
    // A harness's record of the answer names the decision alone: words hashed into `digest` must not make it a mismatch.
    const nativeAnswerDigest = driver.approvalAnswerDigest?.(request, response) ??
      (digest !== approvalAnswerDigest(response) ? approvalAnswerDigest(response) : undefined)
    if (nativeAnswerDigest !== undefined) receipt.nativeAnswerDigest = nativeAnswerDigest
    this.save(resident, receipt)
    const evidence: SubmissionEvidence = {}
    const delivered = stagedCall(id, "driver.permission", () => driver.permission(request.origin!.bindingId, request.origin!.nativeRequestId, response, {
      report: result => {
        if (!evidence.state) evidence.state = ApprovalSubmissionSchema.parse(result)
      },
      assertCurrent: () => {
        if (resident.driver !== driver || resident.closing || resident.storageFault ||
          !resident.snapshot.permissions.some(item => item.id === requestId) ||
          !this.pendingHere(resident, receipt.origin)) {
          // Nothing was sent: the request ended before the driver could hand the answer over.
          evidence.state ??= { kind: "not-submitted", pending: false, reason: "request-ended" }
          throw new Error("That approval is no longer pending on this connection")
        }
      },
    })).then(() => "handed" as const, () => "handed" as const) // Provider errors can contain answers; keep them out of the receipt.
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<"late">(resolve => {
      timer = setTimeout(() => resolve("late"), this.host.dependencies.approvalDeliveryMs ?? APPROVAL_DELIVERY_MS)
    })
    const outcome = await Promise.race([delivered, late])
    clearTimeout(timer)
    const state = evidence.state ?? { kind: "uncertain", reason: outcome === "late"
      ? "The agent didn't take this approval answer in time. It will not be sent again automatically."
      : "The connection did not confirm submission of this approval answer. It will not be sent again automatically." }
    if (resident.generation !== receipt.origin.generation ||
      (resident.bindingGenerations.get(receipt.origin.bindingId) ?? 0) !== receipt.origin.connectionGeneration ||
      this.host.control(resident).activeBindingId !== receipt.origin.bindingId)
      throw new Error("The approval owner changed. Its saved answer will not be sent again.")
    const latest = this.host.control(resident).approvalResponses?.find(item => item.id === receipt.id)
    const settled = { ...receipt, ended: latest?.ended, state }
    if (latest?.nativeDecision) settled.nativeDecision = latest.nativeDecision
    // Recorded before the approval leaves the snapshot, so no window sees it unanswered and unbuilt.
    if (state.kind === "submitted" && request.implementsPlan && response.kind === "choice" && response.optionId === request.implementsPlan.approve)
      this.host.dependencies.planBuilt?.(request.implementsPlan.plan, { at: Date.now(), conversation: id })
    this.save(resident, settled)
    if (state.kind === "uncertain" && !latest?.nativeDecision) throw new Error(state.reason)
  }
}
