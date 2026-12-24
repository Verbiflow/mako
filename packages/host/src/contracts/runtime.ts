import { z } from "zod"
import type { Json } from "@mako/protocol"
import type { RuntimeEvent, RuntimeEventRouting } from "./runtime-value.js"
import { AdmissionRefusedError, CloudRecoveryError, CLOUD_RECONNECTING_MESSAGE, interruptionWords, HOST_CLOSED_CODE, HOST_RESTARTING_CODE, OwnerUnavailableError, RuntimeDisconnectedError } from "./host-connection.js"
import { FIXTURE_REFUSED_CODE, FixtureDeskRefusedError } from "./fixture-desk-policy.js"

/**
 * A value inside wire text JSON.parse just decoded, which is JSON by
 * construction, so it isn't walked a second time; its shape is checked by
 * whoever consumes it. These schemas only ever read freshly parsed text.
 */
const ParsedJson = z.custom<Json>()

export const RuntimeArgsSchema = z.lazy(() => z.array(z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("absent") }),
  z.object({ kind: z.literal("value"), value: ParsedJson }),
])).max(32))
export const RuntimeCallSchema = z.lazy(() => z.object({
  channel: z.string().regex(/^mako:[a-z0-9-]+$/),
  args: RuntimeArgsSchema,
  /** 2 when a client re-issues a call the host dropped; the host records the replay. Absent on a first attempt. */
  attempt: z.number().int().min(1).max(8).optional(),
}).strict())
type RuntimeCall = z.infer<typeof RuntimeCallSchema>
export const RUNTIME_PROTOCOL = 1
/**
 * One of the host's domains as it loads. `reason` is why it loaded: after
 * the socket listened, at start for `MAKO_HOST_LOAD=all`, or the first
 * method that needed it. Times are milliseconds since the process started.
 */
const HostDomainSchema = z.lazy(() => z.object({
  name: z.string(),
  /** The domains of packages/host/src it builds. */
  covers: z.array(z.string()),
  load: z.enum(["after-listen", "on-demand"]),
  state: z.enum(["unloaded", "loading", "ready", "failed"]),
  reason: z.string().optional(),
  startedAt: z.number().optional(),
  loadMs: z.number().optional(),
  /** Modules that first loaded while it loaded, and their source bytes. */
  modules: z.number().int().optional(),
  sourceBytes: z.number().int().optional(),
  error: z.string().optional(),
}))
export type HostDomain = z.infer<typeof HostDomainSchema>
/** One of the host's recurring jobs and how it has gone. */
const HostJobSchema = z.lazy(() => z.object({
  name: z.string(),
  everyMs: z.number(),
  runs: z.number().int(),
  failures: z.number().int(),
  lastError: z.string().optional(),
  /** The demands it runs for; with none of them on, it's paused and holds no timer. */
  needs: z.array(z.string()).optional(),
  paused: z.boolean(),
}))
export type HostJob = z.infer<typeof HostJobSchema>
/** A stretch the event loop was held, and the work named as running then; `at` is milliseconds since the epoch. */
const LoopHoldSchema = z.lazy(() => z.object({
  at: z.number(),
  ms: z.number(),
  during: z.array(z.string()),
}))
export type LoopHold = z.infer<typeof LoopHoldSchema>
/**
 * The event loop, as the host watches it while it works: the delay of each
 * check (every `resolutionMs`), holds of `heldMs` or more, and how much of
 * the time since the process started it was busy.
 */
const EventLoopSchema = z.lazy(() => z.object({
  watching: z.boolean(),
  resolutionMs: z.number(),
  heldMs: z.number(),
  delayMs: z.object({ checks: z.number().int(), p50: z.number(), p99: z.number(), max: z.number() }),
  utilization: z.number(),
  holds: z.object({ count: z.number().int(), longest: LoopHoldSchema.optional(), recent: z.array(LoopHoldSchema) }),
}))
export type EventLoop = z.infer<typeof EventLoopSchema>
export const RuntimeInfoSchema = z.lazy(() => z.object({
  protocol: z.literal(RUNTIME_PROTOCOL),
  instanceId: z.string().uuid(),
  /** Stable local host identity for browser pending-message storage. */
  storageScope: z.string().optional(),
  pid: z.number().int().positive(),
  version: z.string(),
  /** Executable content loaded by a development host; absent on older/packaged hosts. */
  devBuild: z.string().optional(),
  /** A fixture desk host: every client is limited to the fixture allowlist. */
  fixture: z.literal(true).optional(),
  /** Preview reads accept the viewers' device-pixel box; older hosts refuse a fourth argument. */
  previewSizing: z.literal(true).optional(),
  /**
   * Preview reads take the frame the viewer holds and wait for a newer one, so a streaming preview costs no event per
   * frame; older hosts refuse a fifth argument.
   */
  previewHeld: z.literal(true).optional(),
  /**
   * A desktop reads a tapped tab's frames from the host's frame server (`previewFramesSocket` beside this socket), off
   * the host's thread, with `mako:control-preview-frame`; older hosts have none.
   */
  previewFrames: z.literal(true).optional(),
  /**
   * A preview of a page of Mako's desk browser names it (`page`), and a desktop that made that page paints it from its
   * own capture (`mako:control-preview-page`), saying so in its reads' sixth argument; older hosts refuse a sixth.
   */
  previewPages: z.literal(true).optional(),
  methods: z.array(z.string()),
  /** Each domain's state, in `/health` only; a call to one still loading waits for it. */
  domains: z.array(HostDomainSchema).optional(),
  /** Its recurring jobs, in `/health` only. */
  jobs: z.array(HostJobSchema).optional(),
  /** Its event loop, in `/health` only. */
  eventLoop: EventLoopSchema.optional(),
}))
export type RuntimeInfo = z.infer<typeof RuntimeInfoSchema>
/** `/packages`: each heavy package the host declares, as `@mako/lazy` records its load. */
export const RuntimePackagesSchema = z.lazy(() => z.array(z.object({
  name: z.string(),
  state: z.enum(["unloaded", "loading", "ready", "failed"]),
  reason: z.string().optional(),
  ms: z.number().optional(),
  error: z.string().optional(),
})))
/** The first line on `/events`, which says what host this is. */
export const RuntimeReadySchema = z.lazy(() => z.object({ channel: z.literal("ready"), runtime: RuntimeInfoSchema.optional() }))
/**
 * An event line's header (`splitRuntimeEventLine`); its payload is read by whoever the event is for. A line of another
 * channel, such as the `terminal` an earlier build sent, is passed over before this reads it (`readRuntimePacket`).
 */
export const RuntimeEventHeadSchema = z.lazy(() => z.object({
  channel: z.literal("event"),
  type: z.string().optional(),
  conversation: z.string().optional(),
}))
/** A packet on `/events`, its event's payload still as its producer encoded it. */
export type RuntimePacket = z.infer<typeof RuntimeReadySchema> | (z.infer<typeof RuntimeEventHeadSchema> & { payload: string })
const EventRoutingSchema = z.lazy(() => z.object({ type: z.string(), batch: z.object({ id: z.string() }).optional() }))

/**
 * What an event is routed by: its header's, or, from a build that didn't name
 * them there, its payload's. Main, a relaying host and the host itself route
 * the same way, and decode an event only when its header says nothing.
 */
export function runtimeEventRouting(event: RuntimeEvent): RuntimeEventRouting {
  if (event.type !== undefined) return event
  const routing = EventRoutingSchema.safeParse(JSON.parse(event.payload))
  if (!routing.success) return {}
  return { type: routing.data.type, conversation: routing.data.type === "live-batch" ? routing.data.batch?.id : undefined }
}
export const RuntimeFailureSchema = z.lazy(() => z.object({ ok: z.literal(false), error: z.string(), code: z.enum([HOST_RESTARTING_CODE, HOST_CLOSED_CODE, "owner-unavailable", FIXTURE_REFUSED_CODE]).optional(), unconfirmed: z.boolean().optional(), conversationId: z.string().optional(), status: z.literal(409).optional() }))
/** A success's body is exactly `runtimeSuccessBody` (`runtime-value.ts`), so a reader can take its value without decoding it. */
export const RuntimeReplySchema = z.lazy(() => z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: ParsedJson.optional() }),
  RuntimeFailureSchema,
]))
type RuntimeReply = z.infer<typeof RuntimeReplySchema>
export type RuntimeFailure = z.infer<typeof RuntimeFailureSchema>
export type RuntimeValue = Extract<RuntimeReply, { ok: true }>["value"]

/** One call's identity through every hop: the client, the gateway, the runtime and the host's log lines. */
export { CORRELATION_HEADER } from "@mako/protocol/gateway-http"

/** A command's Session proof (`SESSION_PROOF_VARIABLE`), sent beside the Session its call names: never logged. */
export const SESSION_PROOF_HEADER = "x-mako-session-proof"
/** The live form (`@mako/protocol/live-form`) an `/events` subscriber reads; one that sends none reads form 1. */
export const LIVE_FORM_HEADER = "x-mako-live"
/** "1" from a desk window, the one stream that saves drafts as the host stops (docs/updates-and-exit.md). */
export const WINDOW_STREAM_HEADER = "x-mako-window-stream"
export const CorrelationIdSchema = z.string().regex(/^[\w=-]{1,128}$/)

/**
 * A call's arguments as they cross: a top-level `undefined` is an absent slot. Encoding them
 * goes through JSON, so `undefined` inside a value is dropped and a BigInt or a cycle throws
 * before anything is sent.
 */
export function runtimeArgs(args: readonly unknown[]): Array<{ kind: "absent" } | { kind: "value"; value: unknown }> {
  return args.map((value) => value === undefined ? { kind: "absent" } : { kind: "value", value })
}

/**
 * Where a host on `socket` serves its previews' frames (`PreviewFrames`): a socket beside its own, in the folder only
 * its user opens. None for a host on a Windows pipe, whose namespace any account shares: there frames stay on the
 * host's own reads.
 */
export function previewFramesSocket(socket: string): string | undefined {
  return socket.startsWith("\\\\.\\pipe\\") ? undefined : `${socket}.frames`
}

/** A call as the socket carries it, encoded once; the host checks it with `RuntimeCallSchema`. */
export function encodeRuntimeCall(channel: string, args: readonly unknown[], attempt = 1): string {
  return JSON.stringify({ channel, args: runtimeArgs(args), attempt: attempt > 1 ? attempt : undefined })
}

export function decodeRuntimeArgs(args: RuntimeCall["args"]): unknown[] {
  return args.map((arg) => arg.kind === "absent" ? undefined : arg.value)
}

/** What a call's caller sees: the value, or the same typed error whichever transport carried it. */
export function runtimeReplyValue(reply: RuntimeReply): RuntimeValue {
  if (reply.ok) return reply.value
  throw runtimeFailureError(reply)
}

export function runtimeFailureError(failure: RuntimeFailure): Error {
  if (failure.code === "owner-unavailable" && failure.status === 409)
    return new CloudRecoveryError(failure.unconfirmed ?? true, failure.conversationId)
  const cloud = failure.error.startsWith(CLOUD_RECONNECTING_MESSAGE)
  // Older forwarding hosts used owner-unavailable for every conversation disconnect, even a cloud wake.
  if (failure.code === "owner-unavailable" && !cloud) return new OwnerUnavailableError(failure.unconfirmed ?? true, failure.conversationId)
  if (failure.code === HOST_RESTARTING_CODE || failure.code === HOST_CLOSED_CODE || failure.code === "owner-unavailable") {
    const unconfirmed = failure.unconfirmed ?? failure.code !== HOST_CLOSED_CODE
    return new RuntimeDisconnectedError(unconfirmed, failure.conversationId, cloud ? interruptionWords({ interruption: "cloud", unconfirmed }) : undefined)
  }
  if (!failure.code && failure.unconfirmed === false) return new AdmissionRefusedError(failure.error)
  return new Error(failure.error)
}

/** The reply for a call whose handler threw, keeping whether it was delivered. */
export function runtimeFailure(cause: unknown): RuntimeFailure {
  const reply: RuntimeFailure = { ok: false, error: cause instanceof Error ? cause.message : "Mako host request failed" }
  if (cause instanceof AdmissionRefusedError) return { ...reply, unconfirmed: false }
  if (cause instanceof CloudRecoveryError)
    return { ...reply, code: "owner-unavailable", status: 409, unconfirmed: cause.unconfirmed, conversationId: cause.conversationId }
  if (cause instanceof RuntimeDisconnectedError) {
    reply.code = cause instanceof OwnerUnavailableError ? "owner-unavailable" : cause.unconfirmed ? HOST_RESTARTING_CODE : HOST_CLOSED_CODE
    reply.unconfirmed = cause.unconfirmed
    reply.conversationId = cause.conversationId
  }
  if (cause instanceof FixtureDeskRefusedError) reply.code = FIXTURE_REFUSED_CODE
  return reply
}
