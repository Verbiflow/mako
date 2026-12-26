import {
  PROTOCOL_VERSION,
  Payload,
  problem,
  problemType,
  type Actor,
  type Operation,
  type Problem,
  type Reply,
  type Target,
} from "@mako/protocol"
import { z } from "zod"
import { FIXTURE_REFUSED_CODE } from "./fixture-desk-policy.js"
import { hostChannels, type HostChannel } from "./host-call-inputs.js"
import { isHostScreenCall, socketCalls } from "./client-calls.js"
import { GATEWAY_ALLOWED, MACHINE_REFUSED, runtimeAllows } from "./gateway-allowed.js"
import { hostCallReplay, type HostCallReplay } from "./host-call-policy.js"
import { HOST_CLOSED_CODE, HOST_RESTARTING_CODE, ThreadFencedError } from "./host-connection.js"
import { RuntimeArgsSchema, decodeRuntimeArgs, runtimeArgs, runtimeFailureError, type RuntimeFailure } from "./runtime.js"
import type { EncodedValue } from "./runtime-value.js"
import { exactReadable } from "./provider-failure-evidence.js"
import { localWords } from "@mako/protocol/computer-words"

/**
 * Every host call is a `runtime` operation named `host.<channel>`: the gateway forwards it to the
 * runtime the caller names without reading it, and the host checks its arguments with the same
 * generated schemas as on its socket. Adding a host call needs no gateway change.
 */
const PREFIX = "host."

export type { HostChannel }
type HostOperation = { channel: HostChannel; replay: HostCallReplay }

export function hostOperationName(channel: string): string {
  return PREFIX + channel.slice("mako:".length)
}

/**
 * What a host answers through the gateway: only what another device's client sends (`GATEWAY_ALLOWED`), never what
 * acts on its screen. Every other call is its own windows', on its socket. Here, beside the operations it names,
 * not in `client-calls.ts`, which Electron's main process loads at start: the gateway's list never runs there.
 */
export function gatewayCalls<Channel extends string>(channels: readonly Channel[]): Channel[] {
  return socketCalls(channels).filter((channel) => !isHostScreenCall(channel) && GATEWAY_ALLOWED.has(channel))
}

/** The host calls, by operation name, with what a client may do when one's answer is lost. Client calls and host-screen calls aren't operations: no client reaches another machine's screen. */
export const hostOperations: ReadonlyMap<string, HostOperation> = new Map(
  gatewayCalls(hostChannels)
    .map((channel) => [hostOperationName(channel), { channel, replay: hostCallReplay(channel) }])
)

/** Every call this host declares, gateway's or not: what tells a call kept to its own socket from one it doesn't have. */
const ownCalls: ReadonlySet<string> = new Set(hostChannels)

/** Why another device's call to one of this host's own was refused. */
export const GATEWAY_REFUSED = localWords("Only this Mac's own windows make this call")

/** A host call's input: its arguments as the socket carries them, and whether the caller pages history. */
const HostInputSchema = z.lazy(() => z.object({
  args: RuntimeArgsSchema,
  history: z.boolean().optional(),
}).strict())

/**
 * A host call's input, encoded once for every attempt of the call; a BigInt or a cycle among the
 * arguments throws here, before anything is sent.
 */
export function hostCallInput(args: readonly unknown[], history: boolean): Payload {
  return Payload.encoded(JSON.stringify(history ? { args: runtimeArgs(args), history } : { args: runtimeArgs(args) }))
}

/**
 * A call whose repeat reaches the same end (`read` or `replay` in the host's policy) says so as `repeatable`, so the
 * gateway may send it on before its admission is on disk; a `never` call (a commit, a push) waits for the disk.
 */
export function toHostOperation(channel: string, input: Payload, options: {
  id: string
  target: Target
  actor: Actor
  correlationId: string
  attempt: number
}): Operation {
  const operation: Operation = {
    v: PROTOCOL_VERSION,
    id: options.id,
    op: hostOperationName(channel),
    target: options.target,
    input,
    correlationId: options.correlationId,
    actor: options.actor,
    attempt: options.attempt,
  }
  if (hostCallReplay(channel) !== "never") operation.repeatable = true
  return operation
}

type HostCallRequest = { kind: "call"; channel: HostChannel; args: unknown[]; history: boolean }
type HostCallRefusal = { kind: "refused"; problem: Problem }

/** The call an operation asks for, its input decoded once; the call's own schema checks its arguments. */
export function fromHostOperation(operation: Operation): HostCallRequest | HostCallRefusal {
  const known = hostOperations.get(operation.op)
  // A call this host answers only on its own socket: refused to another device by name, unrun (`GATEWAY_ALLOWED`).
  if (!known && operation.op.startsWith(PREFIX) && ownCalls.has(`mako:${operation.op.slice(PREFIX.length)}`))
    return { kind: "refused", problem: problem("forbidden", GATEWAY_REFUSED, operation.correlationId, "not-applied", { status: 403, detail: `${GATEWAY_REFUSED} (${operation.op})` }) }
  if (!known)
    return { kind: "refused", problem: problem("not-found", "This host has no such call", operation.correlationId, "not-applied", { status: 404, detail: operation.op }) }
  // A machine's call that is the person's: refused unrun, however the machine words its payload (`MACHINE_ALLOWED`).
  if (operation.actor.kind === "runtime" && !runtimeAllows(known.channel, operation.actor.runtimeId))
    return { kind: "refused", problem: problem("forbidden", MACHINE_REFUSED, operation.correlationId, "not-applied", { status: 403, detail: `${MACHINE_REFUSED} (${operation.op})` }) }
  const malformed = (detail: string): HostCallRefusal =>
    ({ kind: "refused", problem: problem("bad-request", "A host call's input is its arguments", operation.correlationId, "not-applied", { status: 400, detail }) })
  let decoded: unknown
  try {
    decoded = operation.input.decode()
  } catch (error) {
    return malformed(error instanceof Error ? error.message : "The input isn't JSON")
  }
  const input = HostInputSchema.safeParse(decoded)
  if (!input.success) return malformed(z.prettifyError(input.error))
  return { kind: "call", channel: known.channel, args: decodeRuntimeArgs(input.data.args), history: input.data.history ?? false }
}

/** The host's value as a reply, carrying the host's own encoding unread. */
export function hostSuccess(id: string, value: EncodedValue): Reply {
  return value === undefined
    ? { v: PROTOCOL_VERSION, id, ok: true }
    : { v: PROTOCOL_VERSION, id, ok: true, value: Payload.encoded(value) }
}

/** The host's failure as a reply; `detail` keeps the host's own sentence, which the caller shows. */
export function hostFailure(id: string, correlationId: string, reply: RuntimeFailure): Reply {
  const failed = (made: Problem): Reply => ({ v: PROTOCOL_VERSION, id, ok: false, problem: made })
  const detail = reply.error
  switch (reply.code) {
    case HOST_RESTARTING_CODE:
      return failed(problem("restarting", "The host restarted while running the call", correlationId, "unknown", { status: 503, detail, conversationId: reply.conversationId }))
    case HOST_CLOSED_CODE:
      return failed(problem("unavailable", "The host was closing and didn't run the call", correlationId, "not-applied", { status: 503, detail, conversationId: reply.conversationId }))
    case "owner-unavailable":
      return failed(problem("owner-unavailable", "The host running that conversation is unavailable", correlationId, reply.unconfirmed === false ? "not-applied" : "unknown", { status: reply.status ?? 503, detail, conversationId: reply.conversationId }))
    case FIXTURE_REFUSED_CODE:
      return failed(problem("forbidden", "A fixture host refuses this call", correlationId, "not-applied", { status: 403, detail }))
    case undefined:
      return failed(problem("failed", "The host call failed", correlationId, reply.unconfirmed === false ? "not-applied" : "unknown", { detail }))
  }
}

/**
 * What the socket would have given the caller: the host's encoded value, or the same error and
 * delivery state.
 */
export function hostReplyValue(reply: Reply): EncodedValue {
  // A kind the answering host sent for older readers is taken back here, where every reader of this build decodes it.
  if (reply.ok) return exactReadable(reply.value?.text)
  // Said as itself, so a caller can tell a Thread a return ended from a failure that passes (`AgentPlaces.ask`).
  // It crosses a socket as the plain error it always was (`runtimeFailure`).
  if (problemType(reply.problem) === "fenced") throw new ThreadFencedError(reply.problem.title, reply.problem.detail)
  throw runtimeFailureError(toRuntimeFailure(reply))
}

/** Only this conflict needs explicit recovery. A temporary owner outage still permits another read. */
export function isRecoveryProblem(reason: Problem): boolean {
  return reason.status === 409 && problemType(reason) === "owner-unavailable"
}

/**
 * A failed reply as the host's own failure. A problem the gateway raised itself becomes the
 * matching disconnect when it's an outage, confirmed or not by its outcome, and an error naming
 * it otherwise.
 */
export function toRuntimeFailure(reply: Extract<Reply, { ok: false }>): RuntimeFailure {
  const { problem: reason } = reply
  const error = reason.detail ?? reason.title
  switch (problemType(reason)) {
    case "failed":
      return reason.outcome === "not-applied" ? { ok: false, error, unconfirmed: false } : { ok: false, error }
    case "restarting":
    case "unavailable":
      return reason.outcome === "unknown"
        ? { ok: false, error, code: HOST_RESTARTING_CODE, unconfirmed: true, conversationId: reason.conversationId }
        : { ok: false, error, code: HOST_CLOSED_CODE, unconfirmed: false, conversationId: reason.conversationId }
    case "owner-unavailable": {
      const lost: RuntimeFailure = { ok: false, error, code: "owner-unavailable", unconfirmed: reason.outcome === "unknown" }
      if (isRecoveryProblem(reason)) lost.status = 409
      if (reason.conversationId !== undefined) lost.conversationId = reason.conversationId
      return lost
    }
    case "forbidden":
      return { ok: false, error, code: FIXTURE_REFUSED_CODE }
    default:
      return { ok: false, error: reason.detail ? `${reason.title}: ${reason.detail}` : reason.title }
  }
}
