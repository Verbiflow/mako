import { z } from "zod"
import {
  problem,
  type Operation,
  OperationEnvelopeSchema,
  ProblemSchema,
  type Reply,
  ReplyEnvelopeSchema,
} from "./envelope.js"
import {
  type EphemeralFrame,
  EphemeralFrameEnvelopeSchema,
  type EventFrame,
  EventFrameEnvelopeSchema,
  StreamIdSchema,
} from "./events.js"
import { CorrelationIdSchema } from "./ids.js"
import { MediaStreamIdSchema } from "./media.js"
import type { Payload } from "./payload.js"
import { CopyBindingSchema } from "./records.js"
import { PROTOCOL_VERSION } from "./version.js"

/** On an account connection only. The client offers this query parameter and waits for
 * copy-ready before sending anything. Neither side sends a new frame to an older build. */
export const COPY_WATCH_PARAM = "copyWatch"
export const COPY_WATCH_VERSION = 1
export const COPY_WATCH_LIMIT = 4
export const CopyWatchSchema = z.object({
  watch: z.uuid(), binding: CopyBindingSchema, after: z.number().int().nonnegative(),
}).strict()
export type CopyWatch = z.infer<typeof CopyWatchSchema>

/**
 * A client's connection to the gateway: its calls and their replies, its subscriptions and their
 * events, multiplexed on one socket. A client may hold one connection per endpoint (a Thread, a
 * runtime, its account), and each carries the same frames.
 *
 * These are the frames' envelopes; an operation's input, a reply's value and an event cross after
 * them, unread (`wire.ts`).
 */
export const ClientFrameEnvelopeSchema = z.lazy(() => z.discriminatedUnion("type", [
  CopyWatchSchema.extend({ type: z.literal("copy-watch") }),
  z.object({ type: z.literal("copy-unwatch"), watch: z.uuid() }).strict(),
  /** An operation; its reply comes back as a `reply` frame with its id, in any order. */
  z
    .object({ type: z.literal("call"), operation: OperationEnvelopeSchema })
    .strict(),
  /** Every event of `stream` after `after`, then the live ones, each as an `event` frame. */
  z
    .object({
      type: z.literal("subscribe"),
      stream: StreamIdSchema,
      after: z.number().int().nonnegative(),
    })
    .strict(),
  z.object({ type: z.literal("unsubscribe"), stream: StreamIdSchema }).strict(),
  /** Keeps an idle connection open: `PING` as it is, answered `PONG` (`heartbeat.ts`). */
  z.object({ type: z.literal("ping") }).strict(),
  /** A fresh token for this connection, before its own runs out (`credential.ts`). */
  z
    .object({ type: z.literal("renew"), token: z.string().min(1).max(8_192) })
    .strict(),
  /**
   * Watch a live stream of the Thread's runtime (`media.ts`); its request for the runtime crosses after it, unread.
   * Sent again for the same stream, it changes the request.
   */
  z.object({ type: z.literal("media-watch"), stream: MediaStreamIdSchema }).strict(),
  /** Every byte of the stream's messages this client has taken so far. */
  z
    .object({
      type: z.literal("media-ack"),
      stream: MediaStreamIdSchema,
      received: z.number().int().nonnegative(),
    })
    .strict(),
  z.object({ type: z.literal("media-unwatch"), stream: MediaStreamIdSchema }).strict(),
  /**
   * SSH to the machine that runs this Thread (`ssh.ts`), on `stream`: once the gateway says `ssh-opened`, the client's
   * bytes follow as binary messages. `media-ack` and `media-unwatch` pace and end it as they do a watch.
   */
  z.object({ type: z.literal("ssh-open"), stream: MediaStreamIdSchema }).strict(),
]))

export const GatewayClientFrameEnvelopeSchema = z.lazy(() => z.discriminatedUnion("type", [
  z.object({ type: z.literal("copy-ready"), version: z.literal(COPY_WATCH_VERSION) }).strict(),
  z.object({ type: z.literal("copy-changed"), watch: z.uuid(), through: z.number().int().positive() }).strict(),
  z.object({ type: z.literal("reply"), reply: ReplyEnvelopeSchema }).strict(),
  z
    .object({ type: z.literal("event"), event: EventFrameEnvelopeSchema })
    .strict(),
  /**
   * A watched conversation's passing state (`EPHEMERAL_LIVE_VERSION`), sent only on a connection that said it reads
   * such frames (`EPHEMERAL_PARAM`): an older client closes on a frame it doesn't know.
   */
  z
    .object({ type: z.literal("ephemeral"), event: EphemeralFrameEnvelopeSchema })
    .strict(),
  /**
   * A frame the gateway couldn't read, or a subscription it won't serve, and why. A call it couldn't
   * read is answered as a `reply` with its id where it has one.
   */
  z
    .object({
      type: z.literal("refused"),
      problem: ProblemSchema,
      stream: StreamIdSchema.optional(),
    })
    .strict(),
  z.object({ type: z.literal("pong") }).strict(),
  /** The renewal was taken: the connection's credential is good until `expiresAt`, in seconds since 1970. */
  z
    .object({
      type: z.literal("renewed"),
      expiresAt: z.number().int().positive(),
    })
    .strict(),
  /**
   * The gateway is closing the connection, and why: `unauthorized` when its credential ran out or a renewal was
   * refused (connect again with a fresh one), `forbidden` when its device was removed. The close follows.
   */
  z.object({ type: z.literal("closing"), problem: ProblemSchema }).strict(),
  /**
   * A watched stream ended and nothing more of it comes: the runtime ended it, its runtime left, or it couldn't be
   * watched at all (`unavailable` when nothing runs the Thread now, `unsupported-version` for a runtime too old).
   */
  z
    .object({
      type: z.literal("media-ended"),
      stream: MediaStreamIdSchema,
      problem: ProblemSchema.optional(),
    })
    .strict(),
  /** The machine's SSH server took the connection an `ssh-open` asked for: the client may send. */
  z.object({ type: z.literal("ssh-opened"), stream: MediaStreamIdSchema }).strict(),
  /** Every byte of an SSH stream's client's messages the machine has taken so far. */
  z
    .object({
      type: z.literal("media-ack"),
      stream: MediaStreamIdSchema,
      received: z.number().int().nonnegative(),
    })
    .strict(),
]))

export type ClientFrameEnvelope = z.infer<typeof ClientFrameEnvelopeSchema>
export type GatewayClientFrameEnvelope = z.infer<
  typeof GatewayClientFrameEnvelopeSchema
>

export type ClientFrame =
  | Exclude<ClientFrameEnvelope, { type: "call" | "media-watch" }>
  | { type: "call"; operation: Operation }
  | (Extract<ClientFrameEnvelope, { type: "media-watch" }> & { request: Payload })
export type GatewayClientFrame =
  | Exclude<GatewayClientFrameEnvelope, { type: "reply" | "event" | "ephemeral" }>
  | { type: "reply"; reply: Reply }
  | { type: "event"; event: EventFrame }
  | { type: "ephemeral"; event: EphemeralFrame }

/**
 * What a gateway answers to client text it couldn't read: a call is answered as a `bad-request` reply
 * under the id and correlation ID its envelope carries, where it has them, so its caller hears; anything
 * else is refused. Neither was applied.
 */
export function answerUnreadable(
  text: string,
  detail: string
): GatewayClientFrame {
  const end = text.indexOf("\n")
  let head: unknown
  try {
    head = JSON.parse(end === -1 ? text : text.slice(0, end))
  } catch {
    // Not JSON: there is nothing to echo.
  }
  const call = z
    .object({
      type: z.literal("call"),
      operation: z
        .object({ id: z.uuid(), correlationId: CorrelationIdSchema.optional() })
        .loose(),
    })
    .loose()
    .safeParse(head)
  const correlationId =
    call.data?.operation.correlationId ?? crypto.randomUUID()
  const reason = problem(
    "bad-request",
    call.success ? "Not a valid operation" : "Not a client frame",
    correlationId,
    "not-applied",
    {
      status: 400,
      detail,
    }
  )
  if (call.success)
    return {
      type: "reply",
      reply: {
        v: PROTOCOL_VERSION,
        id: call.data.operation.id,
        ok: false,
        problem: reason,
      },
    }
  return { type: "refused", problem: reason }
}
