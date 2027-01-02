import { problemType, type Actor, type ClientSession, type DiscoveryTiming, type Operation, type Payload, type Problem, type Reply } from "@mako/protocol"
import { safeCorrelation } from "./correlation.js"
import { deferredWhenAsleep, hostCallReplay, receiptOnlyOnLoss } from "./host-call-policy.js"
import { hostCallInput, hostOperationName, hostOperations, hostReplyValue, isRecoveryProblem, toHostOperation } from "./host-operations.js"
import { CloudRecoveryError, CLOUD_CALL_UNCONFIRMED_MESSAGE, CLOUD_RECONNECTING_MESSAGE, HostCallTimeoutError, OwnerUnavailableError, RuntimeDisconnectedError } from "./host-connection.js"
import type { EncodedValue } from "./runtime-value.js"

export type GatewayHostCallsOptions = (
  /** The runtime whose host serves these calls, such as the laptop's. */
  | { runtimeId: string }
  /** The Thread whose runtime serves them, whichever that is now, such as a cloud Thread's machine. */
  | { threadId: string }
) & {
  actor: Actor
  timing?: DiscoveryTiming
  history?: boolean
  /** Log every call. Host sessions normally fold similar calls together. */
  trace?: boolean
  /** Made ahead of a person's message, as their harness started on a Thread made ahead (`OperationEnvelope.ahead`). */
  ahead?: boolean
  /** A window's own look, polled: it never wakes a sleeping machine, nor counts as a person (`OperationEnvelope.passive`). */
  passive?: boolean
  /** Refused at once if the Thread's machine can't start, never queued (`OperationEnvelope.whenUnstarted`). */
  refuseUnstarted?: boolean
  /** Where its lines go: a host's log, a browser's console. Nothing is said without one. */
  log?: GatewayCallLog
}

/**
 * A lost or refused call uses `warn`. A send, reply or repeat uses `info`. A call's
 * `outcome` is `ok`, `deferred`, or the refusal's problem type in the gateway's own word (`owner-unavailable`,
 * `unavailable`, `not-found`, …), which a caller can match as it is.
 */
export type GatewayCallLog = {
  /** A host session reports the actual route chosen for this attempt, including sticky retries. */
  route?(operation: Operation): "gateway" | "direct"
  warn(message: string, fields: Record<string, string | number>): void
  info(message: string, fields: Record<string, string | number>): void
}

/** Never echo an unknown operation, even in a refusal. */
export function operationFields(operation: Operation) {
  const correlationId = safeCorrelation(operation.correlationId)
  return {
    op: hostOperations.has(operation.op) ? operation.op : "unknown",
    ...(correlationId && { correlationId }),
    attempt: operation.attempt,
    target: operation.target.kind === "thread" ? "cloud" : "device",
    ...(operation.passive && { passive: 1 }),
  }
}

export function replyFields(reply: Reply) {
  const outcome = reply.ok ? (reply.deferred ? "deferred" : "ok") : problemType(reply.problem)
  return {
    outcome,
    ...(!reply.ok && {
      reason: isRecoveryProblem(reply.problem) ? "recovery" : outcome,
      delivery: reply.problem.outcome === "unknown" ? "unconfirmed" : "not-applied",
    }),
  }
}

type SendAttempt = (attempt: number, signal?: AbortSignal) => Promise<EncodedValue>

export type GatewayHostCalls = {
  /**
   * One host call, ready for `invokeWithRecovery`: every attempt is the same operation, with one
   * id, one correlation ID and one encoding of its arguments, so the gateway answers a repeat
   * with the first answer and the host's log shows the repeat beside the first try. Its value
   * comes as the host encoded it, for the caller to decode or forward. A forward can carry the
   * original correlation ID while starting a separate operation. `operationId` continues one a host that stopped
   * was sending, which its owner settles by that id.
   */
  call(channel: string, args: readonly unknown[], correlationId?: string, operationId?: string): SendAttempt
}

/**
 * Host calls through a gateway, with what the socket gives a caller: the same values, the same
 * errors, and the same delivery state on an outage, so `invokeWithRecovery` retries by the same
 * rules on either path. A Mac's host and a browser call another host's conversations with this one piece.
 */
export function gatewayHostCalls(session: ClientSession & { operationLog?: GatewayCallLog }, options: GatewayHostCallsOptions): GatewayHostCalls {
  const log = options.log ?? session.operationLog
  const target = "threadId" in options
    ? { kind: "thread" as const, threadId: options.threadId }
    : { kind: "runtime" as const, runtimeId: options.runtimeId }
  return {
    call(channel, args, inherited, operationId) {
      const id = operationId ?? crypto.randomUUID()
      const correlationId = safeCorrelation(inherited) ?? crypto.randomUUID()
      let input: Payload | undefined
      return async (attempt, signal) => {
        const started = Date.now()
        input ??= hostCallInput(args, options.history ?? false)
        const operation = toHostOperation(channel, input, { id, target, actor: options.actor, correlationId, attempt })
        // A close needn't wake a cloud Thread's paused machine: it waits there for the machine's next wake.
        if (deferredWhenAsleep.has(channel)) operation.whenAsleep = "defer"
        if (options.ahead) operation.ahead = true
        if (options.passive) operation.passive = true
        if (options.refuseUnstarted) operation.whenUnstarted = "refuse"
        const call = operationFields(operation)
        let reply: Reply
        try {
          const pending = session.call(operation, signal, options.timing)
          if (log?.route) log.info("sending operation", { ...call, route: log.route(operation), stage: "send", outcome: "pending" })
          reply = await pending
        } catch {
          const elapsedMs = Date.now() - started
          const route = log?.route?.(operation) ?? "gateway"
          // Its caller let it go (a newer read took its place): nothing was lost, so it's no warning.
          if (signal?.aborted && !deadlinePassed(signal)) {
            log?.info("read cancelled", { ...call, stage: "reply", route, outcome: "skipped", reason: "cancelled", elapsedMs })
            throw new HostCallTimeoutError(false)
          }
          const timeout = signal?.aborted
          log?.warn(timeout ? "read timed out" : "operation lost", { ...call, stage: "reply", route,
            outcome: "lost", reason: timeout ? "timeout" : "disconnected", delivery: "unconfirmed", elapsedMs })
          if (timeout) throw new HostCallTimeoutError(false)
          throw new RuntimeDisconnectedError(true)
        }
        const fields = { ...call, ...replyFields(reply), stage: "reply", route: log?.route?.(operation) ?? "gateway", elapsedMs: Date.now() - started }
        // A passive look the gateway didn't apply because nothing runs the Thread is its answer by design (its machine
        // sleeps), not a failure: its caller says what it means once, as it changes. Every other refusal is a warning.
        if (!reply.ok && !(options.passive && passedOver(reply.problem))) log?.warn("operation failed", fields)
        else if (log?.route || options.trace || attempt > 1) log?.info("operation", fields)
        // A failed Stop or delivery can also have an unknown outcome. A definite refusal keeps the
        // gateway's own explanation. Never let a missing answer turn into a refusal at the next hop.
        if (!reply.ok && reply.problem.outcome === "unknown" && problemType(reply.problem) === "failed" &&
            (receiptOnlyOnLoss.has(channel) || channel === "mako:live-cancel" || channel === "mako:live-cancel-request" || channel === "mako:live-stop-agent"))
          throw new RuntimeDisconnectedError(true)
        return hostReplyValue(reply)
      }
    },
  }
}

/** Whether an aborted call's signal ended at a deadline (`readBefore`, `AbortSignal.timeout`) rather than by its caller. */
function deadlinePassed(signal: AbortSignal): boolean {
  return signal.reason instanceof DOMException && signal.reason.name === "TimeoutError"
}

/** A passive call's expected refusal: unapplied, as nothing runs its target now. */
function passedOver(problem: Problem): boolean {
  return problemType(problem) === "owner-unavailable" && !isRecoveryProblem(problem) && problem.outcome === "not-applied"
}

/** How long a call that didn't reach its Thread is repeated before the window hears of it: a wake takes seconds. */
export const CLOUD_REPEAT_MS = 60_000
const CLOUD_REPEAT_BACKOFF_MS = [250, 500, 1_000, 2_000, 5_000, 10_000] as const

/**
 * The tries of one call to another host's conversation, through the gateway. A call the gateway lost on the way (its
 * machine's link changed under it) or still holds while the machine wakes is repeated, under its one id, for as long
 * as `CLOUD_REPEAT_MS`, when a repeat can't do it twice (a read, or a call the host settles by its id): the gateway
 * answers a repeat with the first answer. A device's runtime found off before the call was applied is said at once,
 * as itself (`OwnerUnavailableError`): a call doesn't wake a Mac as it does a cloud Thread's machine. Anything else
 * lost is said as a reconnect the window settles by its own ids, never by repeating here.
 */
export async function sendWithRepeats(channel: string, send: SendAttempt, how: { correlationId?: string; threadId?: string; conversationId?: string; runtime?: string | undefined; passive?: boolean; log?: GatewayCallLog }): Promise<EncodedValue> {
  const policy = hostCallReplay(channel)
  const op = hostOperationName(channel)
  const correlationId = safeCorrelation(how.correlationId)
  const call = { op: hostOperations.has(op) ? op : "unknown", ...(correlationId && { correlationId }), target: how.runtime ? "device" : "cloud" }
  // An active read can cross a single reconnect. A passive look has its own next tick. Neither needs the
  // full delivery retry schedule of a durable, ID-settled command.
  const attempts = how.passive || policy === "never" ? 1 : policy === "read" ? 2 : 8
  let uncertain = false
  const began = performance.now()
  for (let attempt = 1; ; attempt++) {
    try {
      return await (policy === "read" ? readBefore(send, attempt, began + CLOUD_REPEAT_MS) : send(attempt))
    } catch (error) {
      // A later refusal says nothing about an earlier attempt. In particular it cannot authorize a second delivery
      // through the account's offline copy of a device.
      if (uncertain || error instanceof CloudRecoveryError) {
        how.log?.warn("operation needs confirmation", { ...call, stage: "settle", attempt,
          outcome: uncertain || (error instanceof CloudRecoveryError && error.unconfirmed) ? "unconfirmed" : "not-applied",
          reason: error instanceof CloudRecoveryError ? "recovery" : "earlier-loss", elapsedMs: Math.round(performance.now() - began) })
      }
      if (error instanceof CloudRecoveryError)
        throw new CloudRecoveryError(uncertain || error.unconfirmed, how.conversationId ?? error.conversationId)
      if (!(error instanceof RuntimeDisconnectedError)) {
        if (uncertain) throw new RuntimeDisconnectedError(true, how.conversationId, CLOUD_CALL_UNCONFIRMED_MESSAGE)
        throw error
      }
      const offline = how.runtime && error instanceof OwnerUnavailableError && !error.unconfirmed
      if ((offline || how.passive && error instanceof OwnerUnavailableError && !error.unconfirmed) && !uncertain) throw error
      uncertain ||= policy !== "read" && error.unconfirmed
      const waitMs = CLOUD_REPEAT_BACKOFF_MS[Math.min(attempt - 1, CLOUD_REPEAT_BACKOFF_MS.length - 1)]!
      if (!offline && !(uncertain && receiptOnlyOnLoss.has(channel)) && attempt < attempts && performance.now() - began + waitMs < CLOUD_REPEAT_MS) {
        how.log?.info("repeating operation", { ...call, stage: "retry", attempt, outcome: uncertain ? "unconfirmed" : "waiting", waitMs })
        await new Promise((resolve) => setTimeout(resolve, waitMs))
        continue
      }
      const unconfirmed = uncertain || error.unconfirmed
      throw new RuntimeDisconnectedError(unconfirmed, how.conversationId, unconfirmed ? CLOUD_CALL_UNCONFIRMED_MESSAGE : CLOUD_RECONNECTING_MESSAGE)
    }
  }
}

/** The gateway can keep answering pings while one reply is lost. Stop waiting for that read alone, even
 * during connection setup. Every attempt shares the same deadline, including the time between attempts. */
async function readBefore(send: SendAttempt, attempt: number, deadline: number): Promise<EncodedValue> {
  const remaining = deadline - performance.now()
  if (remaining <= 0) throw new HostCallTimeoutError(false)
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new HostCallTimeoutError(false))
      controller.abort(new DOMException("The read's deadline passed", "TimeoutError"))
    }, remaining)
  })
  try {
    return await Promise.race([send(attempt, controller.signal), expired])
  } finally {
    clearTimeout(timer)
  }
}
