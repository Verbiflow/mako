import { z } from "zod"
import { BorrowPushSchema, CapabilitySchema, LEASE_ENDS, LeaseSchema, ProgressSchema, SESSION_STREAMS_MAX, SlotsSchema, SourceAskSchema, StreamSchema } from "./borrow.js"
import {
  type Operation,
  OperationEnvelopeSchema,
  ProblemSchema,
  type Reply,
  ReplyEnvelopeSchema,
} from "./envelope.js"
import {
  CorrelationIdSchema,
  GenerationSchema,
  RuntimeIdSchema,
  SeqSchema,
  ThreadIdSchema,
} from "./ids.js"
import { MediaStreamIdSchema } from "./media.js"
import type { LiveForm } from "./live-form.js"
import { PortRequestSchema, PortSocketRequestSchema } from "./ports.js"
import { SessionsReportSchema } from "./thread-listing.js"
import type { Payload } from "./payload.js"
import { GRANTS_PUSH_LINK_VERSION, PROJECTLESS_BORROWER_LINK_VERSION, VersionRangeSchema } from "./version.js"

/**
 * One runtime's connection to the gateway. A runtime proposes events with its own counter
 * (`localSeq`, per Thread and generation); the Thread object gives each its place in the stream
 * and acknowledges it, so a runtime that reconnects resends what wasn't acknowledged and nothing
 * is recorded twice.
 *
 * These are the frames' envelopes; an event, a reply's value and an operation's input cross
 * after them, unread (`wire.ts`).
 */
/** A live form (`live-form.ts`) as a frame says it. */
export const LiveFormSchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]) satisfies z.ZodType<LiveForm>

export const RuntimeFrameEnvelopeSchema = z.lazy(() => z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("enroll"),
      runtimeId: RuntimeIdSchema,
      versions: VersionRangeSchema,
      /** The runtime's own build, for logs and for retiring old images. */
      build: z.string().min(1).max(120),
      /** The Threads it believes it runs. The gateway fences any it no longer does. */
      threads: z
        .array(
          z
            .object({ threadId: ThreadIdSchema, generation: GenerationSchema })
            .strict()
        )
        .max(1_000),
    })
    .strict(),
  /** The heartbeat, `PING` as it is; answered `PONG` before enrolment as after. */
  z.object({ type: z.literal("ping") }).strict(),
  /** A fresh token for this link, before its own runs out (`credential.ts`). A machine's credential doesn't. */
  z
    .object({ type: z.literal("renew"), token: z.string().min(1).max(8_192) })
    .strict(),
  z
    .object({
      type: z.literal("event"),
      threadId: ThreadIdSchema,
      generation: GenerationSchema,
      localSeq: SeqSchema,
      correlationId: CorrelationIdSchema.optional(),
      /** The live form the event is written in, when above 1 (version 13 on, `live-form.ts`); the gateway gives a reader of an older one the notice to read again. */
      form: LiveFormSchema.optional(),
    })
    .strict(),
  /**
   * A Thread's passing state (`PASSING_THREAD_VERSION`): an event its readers take in the moment, under the runtime's
   * generation for the Thread. Not numbered, acknowledged or sent again, and never in the Thread's log.
   */
  z
    .object({
      type: z.literal("passing"),
      threadId: ThreadIdSchema,
      generation: GenerationSchema,
      correlationId: CorrelationIdSchema.optional(),
    })
    .strict(),
  z.object({ type: z.literal("reply"), reply: ReplyEnvelopeSchema }).strict(),
  /**
   * Whether the runtime is working on the Thread (version 2 on): a turn, queued work or the harness's background
   * work, even when it streams nothing. Sent when it changes, and while busy at least every `ACTIVITY_HEARTBEAT_MS`,
   * so a gateway that hears nothing for a while takes it as idle. `work` names what's running, for people reading
   * logs; nothing decides on it.
   */
  z
    .object({
      type: z.literal("activity"),
      threadId: ThreadIdSchema,
      generation: GenerationSchema,
      busy: z.boolean(),
      work: z.array(z.string().min(1).max(120)).max(20),
    })
    .strict(),
  /**
   * Link version 4's listing, keyed by cloud Thread (2026-10-24): runtimes on that version send it, and a gateway
   * decodes it so their link holds, then drops it. `sessions` replaced it.
   */
  z
    .object({
      type: z.literal("listing"),
      threadId: ThreadIdSchema,
      generation: GenerationSchema,
      listing: z.object({ conversations: z.array(z.object({ id: z.string() }).loose()).max(50) }).strict(),
    })
    .strict(),
  /**
   * The runtime's Sessions, as the account's list shows them (version 5 on, `thread-listing.ts`): every one it owns on
   * each enrolment (`owned`), then what changes, never as a heartbeat. Where they run, the cloud knows from who sent it.
   */
  z.object({ type: z.literal("sessions"), report: SessionsReportSchema }).strict(),
  /**
   * One live update of a conversation someone watches (version 5 on, `sessionStream`), its event after the envelope as
   * the runtime encoded it. Not acknowledged. From version 9 it carries the runtime's own number for it (`n`, rising
   * across all its conversations), so a runtime that sends it again on a new link (`watch`'s `after` says what's
   * missing) has it relayed once; and a trace for the hops to log (`correlationId`), on the few that carry one. From
   * version 13, the live form it's written in when above 1 (`form`, `live-form.ts`).
   */
  z
    .object({
      type: z.literal("live"),
      conversation: z.string().min(1).max(128),
      n: SeqSchema.optional(),
      correlationId: CorrelationIdSchema.optional(),
      form: LiveFormSchema.optional(),
      /** Passing state, relayed and never kept (`EPHEMERAL_LIVE_VERSION`); it carries no `n`. */
      ephemeral: z.literal(true).optional(),
    })
    .strict(),
  /** The runtime ended a stream it served (version 3 on, `media.ts`); its viewer hears why. */
  z
    .object({
      type: z.literal("media-end"),
      stream: MediaStreamIdSchema,
      problem: ProblemSchema.optional(),
    })
    .strict(),
  /** The machine's SSH server took the connection `ssh-open` asked for (version 15 on, `ssh.ts`): its client may send. */
  z.object({ type: z.literal("ssh-opened"), stream: MediaStreamIdSchema }).strict(),
  /** Every byte of an SSH stream's client's messages the runtime has taken so far (version 15 on). */
  z
    .object({
      type: z.literal("media-ack"),
      stream: MediaStreamIdSchema,
      received: z.number().int().nonnegative(),
    })
    .strict(),
  /**
   * The runtime is going away on purpose, said before it goes (version 8 on): its Mac is going to sleep, Mako is
   * quitting, or the device is signing out. The gateway takes the link as down at once, and the device as quiet,
   * rather than waiting for it to miss its heartbeats; the runtime connects again when it's back.
   */
  z.object({ type: z.literal("going-quiet"), reason: z.enum(["sleep", "quit", "sign-out"]) }).strict(),
  /**
   * What a device's runtime can serve, as it probed it, and its room (version 23 on, `borrow.ts`): sent on enrolment,
   * on each change, and hourly. `slots.used` is its own work (its Fins); the account's broker counts what it lends.
   * `load` says the room in the person's words ("14 cores, 36 GB"). Capabilities are names and versions, never a value.
   */
  z
    .object({
      type: z.literal("advertise"),
      capabilities: z.array(CapabilitySchema).max(64),
      slots: SlotsSchema,
      load: z.string().max(200).optional(),
      at: z.number().int().nonnegative(),
    })
    .strict(),
  /**
   * A session this device serves under a lease is alive (version 24 on, `borrow.ts`'s `heartbeat`), with how far it
   * is when that changed (`progress`), and the streams it serves when they changed (`streams`). The gateway takes it only
   * from the lease's own device. Missed beats end the lease.
   */
  z.object({ type: z.literal("lease-beat"), lease: z.string().min(1).max(128), progress: ProgressSchema.optional(), streams: z.array(StreamSchema).max(SESSION_STREAMS_MAX).optional() }).strict(),
]))

/** What a device's runtime says it can serve, and its room (`advertise`). */
export type Advertisement = Omit<Extract<RuntimeFrameEnvelope, { type: "advertise" }>, "type">

/** Why a runtime says it's going quiet (`going-quiet`). */
export type GoingQuietReason = Extract<RuntimeFrameEnvelope, { type: "going-quiet" }>["reason"]

/** A busy runtime says so at least this often; a gateway takes three missed as idle. */
export const ACTIVITY_HEARTBEAT_MS = 60_000

export const GatewayFrameEnvelopeSchema = z.lazy(() => z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("enrolled"),
      version: z.number().int().positive(),
      /** Send a ping at least this often; the gateway treats twice this as gone. */
      heartbeatMs: z.number().int().positive(),
      /**
       * This gateway continues a Thread at the folders its device names on the machine (`CLOUD_PLACE_LINK_VERSION`): it
       * opens each Session at the folder its device names (`QuietSessionSchema`), or by its path from `projectFrom`, a
       * Windows one too, and refuses a continue whose Sessions the image it makes machines from can't open from another
       * folder (`foreignFolder` of `GET /v1/cloud/harnesses`).
       * Said by the code that does both, never by the version: a gateway built on this package can agree the version
       * without it. Only on a link that agreed that version; one before it refuses the field.
       */
      cloudPlace: z.literal(true).optional(),
    })
    .strict(),
  /**
   * The link is refused and closes after this frame: `unauthorized` when its credential ran out or a renewal was
   * refused (connect again with a fresh one), `forbidden` when its device was removed.
   */
  z.object({ type: z.literal("refused"), problem: ProblemSchema }).strict(),
  z.object({ type: z.literal("pong") }).strict(),
  /** The renewal was taken: the link's credential is good until `expiresAt`, in seconds since 1970. */
  z
    .object({
      type: z.literal("renewed"),
      expiresAt: z.number().int().positive(),
    })
    .strict(),
  /** Run this Thread from now on, under this generation. */
  z
    .object({
      type: z.literal("assign"),
      threadId: ThreadIdSchema,
      generation: GenerationSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("operation"),
      /** For a Thread operation: the generation it was admitted under. */
      generation: GenerationSchema.optional(),
      operation: OperationEnvelopeSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("ack"),
      threadId: ThreadIdSchema,
      generation: GenerationSchema,
      localSeq: SeqSchema,
      seq: SeqSchema,
    })
    .strict(),
  /** Stop acting for this Thread under any generation below `generation`, now. */
  z
    .object({
      type: z.literal("fence"),
      threadId: ThreadIdSchema,
      generation: GenerationSchema,
    })
    .strict(),
  /**
   * An event the Thread object didn't record, and why: `fenced` when the runtime no longer runs the Thread under
   * that generation; otherwise it wasn't taken, and neither was anything sent after it until it's sent again.
   */
  z
    .object({
      type: z.literal("rejected"),
      threadId: ThreadIdSchema,
      /** The event's generation, as the runtime sent it. */
      generation: GenerationSchema,
      localSeq: SeqSchema,
      problem: ProblemSchema,
    })
    .strict(),
  /**
   * A client watches a stream of a Thread this runtime runs (version 3 on, `media.ts`); the client's request crosses
   * after it, unread. Again for the same stream when the client changes its request.
   */
  z
    .object({
      type: z.literal("media-watch"),
      threadId: ThreadIdSchema,
      stream: MediaStreamIdSchema,
    })
    .strict(),
  /** Every byte of the stream's messages its viewer has taken so far. */
  z
    .object({
      type: z.literal("media-ack"),
      stream: MediaStreamIdSchema,
      received: z.number().int().nonnegative(),
    })
    .strict(),
  /** The stream's viewer stopped watching or left: send nothing more on it. */
  z.object({ type: z.literal("media-unwatch"), stream: MediaStreamIdSchema }).strict(),
  /**
   * A request to an app this runtime serves on one of its ports (version 7 on, `ports.ts`), answered on `stream` as
   * media: its head, then its body. `media-ack` and `media-unwatch` pace and stop it as they do a watch.
   */
  PortRequestSchema.extend({ type: z.literal("port-open"), stream: MediaStreamIdSchema }).strict(),
  /**
   * A WebSocket to an app this runtime serves on one of its ports (version 44 on, `ports.ts`), on `stream`: its head
   * comes back as a port request's does, then each side's messages as media. `media-ack` and `media-unwatch` pace and
   * end it as they do a watch.
   */
  PortSocketRequestSchema.extend({ type: z.literal("port-socket"), stream: MediaStreamIdSchema }).strict(),
  /**
   * A client asks for the SSH server of the machine that runs this Thread (version 15 on, `ssh.ts`), on `stream`: its
   * bytes follow as binary messages once the runtime says `ssh-opened`. `media-ack` and `media-unwatch` pace and end
   * it as they do a watch.
   */
  z.object({ type: z.literal("ssh-open"), threadId: ThreadIdSchema, stream: MediaStreamIdSchema }).strict(),
  /**
   * The conversations of this runtime someone watches now, the whole set, replacing the last (version 5 on): send their
   * live updates and no others'. A new link starts with none watched; this is said on enrolment when some are, and on
   * each change, so any one frame is the truth for its link.
   */
  z
    .object({
      type: z.literal("watch"),
      conversations: z.array(z.string().min(1).max(128)).max(1_000),
      /**
       * By conversation, the runtime's number (`live`'s `n`) of the last update the gateway relayed of it (version 9
       * on): on a new link the runtime sends what came after, which went into the old link's last moments or wasn't
       * sent while it was down. A conversation not named here sends nothing old.
       */
      after: z.record(z.string().min(1).max(128), SeqSchema).optional(),
      /**
       * By conversation, the live form every one of its watchers reads, where that's above 1 (version 13 on,
       * `live-form.ts`): its updates may be written so. A conversation not named here is written in form 1.
       */
      forms: z.record(z.string().min(1).max(128), LiveFormSchema).optional(),
    })
    .strict(),
  /**
   * The live form every reader of a Thread this runtime runs reads now (version 13 on, `live-form.ts`): its events may
   * be written so from the next one. Said when it changes, and on enrolment for each Thread read above form 1; a Thread
   * not said is written in form 1.
   */
  z.object({ type: z.literal("live-form"), threadId: ThreadIdSchema, form: LiveFormSchema }).strict(),
  /**
   * What a Thread this runtime runs borrows changed (version 21 on, `borrow.ts`): a lease decided after it waited, a
   * lease ended, or a newer version of a copy. `seq` is the Thread's push sequence, the one asking for its pushes
   * answers from, so a runtime that sees a gap asks from the last it had. Never a value.
   */
  z.object({ type: z.literal("borrow"), threadId: ThreadIdSchema, seq: SeqSchema, push: BorrowPushSchema }).strict(),
  /**
   * What this device is asked as a source (version 24 on, `borrow.ts`'s `SourceAsk`): it answers on the account's
   * routes, by itself or after its person. Said as the broker asks, and again on enrolment for any still waiting.
   */
  z.object({ type: z.literal("source-ask"), ask: SourceAskSchema }).strict(),
  /** A lease this device serves was issued (version 24 on): its session starts here, and it holds one of the device's slots. */
  z.object({ type: z.literal("lent"), lease: LeaseSchema }).strict(),
  /** A lease this device serves ended, and why (version 24 on): it stops the operation and frees its slot. */
  z.object({ type: z.literal("lent-ended"), lease: z.string().min(1).max(128), why: z.enum(LEASE_ENDS) }).strict(),
]))

export type RuntimeFrameEnvelope = z.infer<typeof RuntimeFrameEnvelopeSchema>
export type GatewayFrameEnvelope = z.infer<typeof GatewayFrameEnvelopeSchema>

export type RuntimeFrame =
  | Exclude<RuntimeFrameEnvelope, { type: "event" | "reply" | "live" | "passing" }>
  | (Extract<RuntimeFrameEnvelope, { type: "event" }> & { event: Payload })
  | (Extract<RuntimeFrameEnvelope, { type: "live" }> & { event: Payload })
  | (Extract<RuntimeFrameEnvelope, { type: "passing" }> & { event: Payload })
  | { type: "reply"; reply: Reply }
export type GatewayFrame =
  | Exclude<GatewayFrameEnvelope, { type: "operation" | "media-watch" }>
  | (Omit<Extract<GatewayFrameEnvelope, { type: "operation" }>, "operation"> & {
      operation: Operation
    })
  | (Extract<GatewayFrameEnvelope, { type: "media-watch" }> & { request: Payload })

/**
 * Whether a lending frame (`source-ask`, `lent`, `lent-ended`) can go on a link at `version`: one naming a borrower in
 * no project only from `PROJECTLESS_BORROWER_LINK_VERSION`, since a device before it can't parse that borrower. Such a
 * device is told nothing of it, as it was before those borrowers could borrow.
 */
export function lendableAt(version: number, frame: { type: "source-ask"; ask: { borrower: { repository?: string } } } | { type: "lent"; lease: { borrower: { repository?: string } } } | { type: "lent-ended" }): boolean {
  if (version >= PROJECTLESS_BORROWER_LINK_VERSION || frame.type === "lent-ended") return true
  return (frame.type === "source-ask" ? frame.ask.borrower : frame.lease.borrower).repository !== undefined
}

/**
 * Whether a `borrow` frame's push can go on a link at `version`: `grants` only from `GRANTS_PUSH_LINK_VERSION`, since
 * a runtime before it can't parse one. Its Thread reads it among its pushes when it next asks for them instead.
 */
export function pushableAt(version: number, push: { push: string }): boolean {
  return push.push !== "grants" || version >= GRANTS_PUSH_LINK_VERSION
}
