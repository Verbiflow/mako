import {
  type Operation,
  type Problem,
  type Reply,
  problem,
} from "./envelope.js"
import { type ConnectionCredential, renewal } from "./credential.js"
import type { RuntimeLink } from "./gateway.js"
import { type LiveForm, WHOLE_LIVE_FORM, linkLiveForm } from "./live-form.js"
import { type MediaHandler, type MediaSender, type MediaStreamId, decodeMediaMessage, encodeMediaMessage } from "./media.js"
import type { Payload } from "./payload.js"
import type { PortHandler, PortRequest } from "./ports.js"
import type { Lease, LeaseEnd, Progress, SourceAsk, Stream } from "./borrow.js"
import type { Advertisement, GatewayFrame, GoingQuietReason, RuntimeFrame } from "./runtime-frames.js"
import { RuntimeThreads, type ThreadClaim } from "./runtime-outbox.js"
import { type SshHandler, type SshSender, SshIncoming } from "./ssh.js"
import type { SessionsReport } from "./thread-listing.js"
import { ACTIVITY_VERSION, ADVERTISE_LINK_VERSION, COMPACT_LIVE_VERSION, EPHEMERAL_LIVE_VERSION, LEND_LINK_VERSION, MEDIA_VERSION, NUMBERED_LIVE_VERSION, PORT_SOCKET_LINK_VERSION, PORTS_VERSION, PROTOCOL_VERSION, QUIET_VERSION, SESSIONS_VERSION, SSH_VERSION, SUPPORTED_VERSIONS } from "./version.js"
import { WireError } from "./wire-error.js"

export class RuntimeRefusedError extends Error {
  readonly problem: Problem
  constructor(refusal: Problem) {
    super(refusal.detail ?? refusal.title)
    this.name = "RuntimeRefusedError"
    this.problem = refusal
  }
}

export type OperationHandler = (
  operation: Operation,
  generation: number | undefined
) => Promise<Reply>

export type RuntimeOptions = {
  runtimeId: string
  /** The runtime's own build, for the gateway's logs. */
  build: string
  versions?: { min: number; max: number }
  /**
   * The Threads this runtime believes it runs. A `RuntimeThreads` outlives the link: it's claimed at enrolment,
   * kept current by the gateway's assignments and fences, and resends the events still owed on this link.
   */
  threads?: ThreadClaim[] | RuntimeThreads
  handle: OperationHandler
  /** Sees every frame after enrolment, before the runtime acts on it. */
  onFrame?: (frame: GatewayFrame) => void
  /** Renews the link's token in the link before it's due; a machine's credential doesn't need it. */
  credential?: ConnectionCredential
  /** Serves the live streams clients watch (`media.ts`); without it, every watch ends at once. */
  media?: MediaHandler
  /** Makes requests to the apps this runtime serves on its ports (`ports.ts`); without it, every request ends at once. */
  ports?: PortHandler
  /** Connects clients to its machine's SSH server (`ssh.ts`); without it, every SSH stream ends at once. */
  ssh?: SshHandler
  /**
   * The conversations another device watches now, the whole set, for this link alone (version 5 on): send their live
   * updates with `live`, and no others'. A new link starts with none watched. From version 9, `after` says by
   * conversation the runtime's number (`live`'s `n`) of the last update the gateway relayed of it: what came after it
   * is sent on this link. From version 13, `forms` says by conversation the live form every one of its watchers reads,
   * where that's above 1 (`live-form.ts`).
   */
  watch?: (conversations: readonly string[], after?: Readonly<Record<string, number>>, forms?: Readonly<Record<string, LiveForm>>) => void
  /**
   * What this device lends (version 24 on, `borrow.ts`): what it's asked as a source, and the leases it serves as
   * they're issued and end. Without it, those frames are dropped.
   */
  lending?: {
    asked(ask: SourceAsk): void
    lent(lease: Lease): void
    ended(lease: string, why: LeaseEnd): void
  }
}

export type ServedRuntime = {
  version: number
  /** Whether the gateway continues a Thread at the folders its device names on the machine (`enrolled`'s `cloudPlace`). */
  cloudPlace: boolean
  /** The generation this runtime runs a Thread under, or undefined once it's fenced. */
  generation(threadId: string): number | undefined
  /** Every Thread it runs, and under which generation: what it claims when it enrols again on a new link. */
  claims(): ThreadClaim[]
  /**
   * Sends one of the Thread's events, kept until acknowledged; undefined when the runtime doesn't run the Thread.
   * `compact`, the same event in the compact live form, goes in its place while the gateway says the Thread's readers
   * read it (`RuntimeThreads`).
   */
  emit(threadId: string, event: Payload, correlationId?: string, compact?: Payload): number | undefined
  /** The live form every reader of the Thread reads, as the gateway last said (`live-form`); 1 on an older one. */
  form(threadId: string): LiveForm
  /**
   * Says whether it's working, for every Thread it runs, on a gateway that speaks version 2 or later (false on an
   * older one, which never hears it). Not kept: a link that drops loses it, and the runtime says it again on the next.
   */
  activity(busy: boolean, work: string[]): boolean
  /**
   * Reports the Sessions this runtime owns, as the account's list shows them, on a gateway that speaks version 5 or
   * later (false on an older one, or once the link closed). Not kept: the first report on each new link says them all.
   */
  sessions(report: SessionsReport): boolean
  /**
   * One live update of a watched conversation, as its event's line; false on a gateway older than version 5 or a closed
   * link. On version 9 and later it goes with the runtime's number for it (`n`) and its trace, if any; before, without.
   * One in a live form above 1 (`form`) goes only on version 13 and later, where `watch` said its watchers read it.
   */
  live(conversation: string, event: Payload, numbered?: { n: number; correlationId?: string; form?: LiveForm }): boolean
  /**
   * A watched conversation's passing state (a running call's steps), which the gateway relays to its watchers that read
   * such frames and keeps nothing of (`EPHEMERAL_LIVE_VERSION`); false, and nothing sent, on an older gateway or a
   * closed link.
   */
  ephemeral(conversation: string, event: Payload): boolean
  /**
   * Says the runtime is going away on purpose, before it goes (`going-quiet`, version 8 on): the gateway takes its link
   * as down at once. False on an older gateway, which finds out from the missed heartbeats, or on a closed link.
   */
  goingQuiet(reason: GoingQuietReason): boolean
  /**
   * Says what this device can serve and its room (`advertise`, version 23 on). False on an older gateway, which routes
   * nothing to it by capability, or on a closed link. Not kept: each new link is told again.
   */
  advertise(advertisement: Advertisement): boolean
  /**
   * Says a session this device serves is alive, with its progress when that changed (`lease-beat`, version 24 on).
   * False on an older gateway, which lends nothing through this device, or on a closed link.
   */
  beat(lease: string, progress?: Progress, streams?: Stream[]): boolean
  /** Settles when the link closes. */
  done: Promise<void>
  /** Why the link ended: the gateway's refusal, or undefined when the connection just closed. */
  ended: Promise<Problem | undefined>
  close(): void
}

/**
 * Enrols on `link` and answers operations until it closes. Operations run concurrently and each
 * gets exactly one reply; a handler that throws is answered as `internal` with an unknown
 * outcome, since it may have done part of its work.
 */
export async function serveRuntime(
  link: RuntimeLink,
  options: RuntimeOptions
): Promise<ServedRuntime> {
  const threads = options.threads instanceof RuntimeThreads ? options.threads : new RuntimeThreads({ claims: options.threads ?? [] })
  link.send({
    type: "enroll",
    runtimeId: options.runtimeId,
    versions: options.versions ?? SUPPORTED_VERSIONS,
    build: options.build,
    threads: threads.claims(),
  })
  const first = await link.next()
  if (first.type !== "enrolled") {
    link.close()
    if (first.type === "refused") throw new RuntimeRefusedError(first.problem)
    throw new Error(`The gateway answered enrolment with ${first.type}`)
  }
  const heartbeat = setInterval(
    () => link.send({ type: "ping" }),
    first.heartbeatMs
  )
  heartbeat.unref?.()
  const renewing =
    options.credential &&
    renewal(options.credential, (token) => {
      if (!link.closed) link.send({ type: "renew", token })
    })
  const send = (frame: RuntimeFrame) => link.send(frame)
  threads.attach(send, first.version)

  const answer = async (
    operation: Operation,
    generation: number | undefined
  ) => {
    let reply: Reply
    const current =
      operation.target.kind === "thread"
        ? threads.generation(operation.target.threadId)
        : undefined
    if (operation.target.kind === "thread" && current !== generation)
      reply = refusal(
        operation,
        problem(
          "fenced",
          "This runtime doesn't run the Thread under that generation",
          operation.correlationId,
          "not-applied",
          { status: 409, generation: current ?? 0 }
        )
      )
    else
      try {
        reply = await options.handle(operation, generation)
      } catch (error) {
        reply = refusal(
          operation,
          problem(
            "internal",
            "The runtime failed while running the operation",
            operation.correlationId,
            "unknown",
            {
              status: 500,
              detail: error instanceof Error ? error.message : String(error),
            }
          )
        )
      }
    if (!link.closed) link.send({ type: "reply", reply })
  }

  /**
   * The streams this link serves, each until its viewer leaves, the runtime ends it, or the link closes: a Thread's
   * media, a port request's answer, a WebSocket to a port, or an SSH connection to the machine's server.
   */
  const streams = new Map<MediaStreamId, MediaSender & ({ kind: "media"; threadId: string } | { kind: "port" } | { kind: "socket" } | { kind: "ssh"; threadId: string })>()
  const released = (stream: MediaStreamId, sender: { kind: "media" | "port" | "socket" | "ssh" }) =>
    sender.kind === "port" || sender.kind === "socket" ? options.ports?.closed(stream) : sender.kind === "ssh" ? options.ssh?.closed(stream) : options.media?.unwatched(stream)
  const sending = (stream: MediaStreamId, current: () => MediaSender | undefined): MediaSender => ({
    send: (data) => {
      if (current() === undefined || link.closed) return false
      link.sendMedia(encodeMediaMessage(stream, data))
      return true
    },
    end: (reason) => {
      if (current() === undefined || link.closed) return
      streams.delete(stream)
      endStream(stream, reason)
    },
  })
  const endStream = (stream: MediaStreamId, reason?: Problem) => {
    if (!link.closed) link.send(reason ? { type: "media-end", stream, problem: reason } : { type: "media-end", stream })
  }
  const watched = (frame: Extract<GatewayFrame, { type: "media-watch" }>) => {
    const handler = options.media
    if (!handler || first.version < MEDIA_VERSION)
      return endStream(frame.stream, problem("unsupported-version", "This runtime serves no media", crypto.randomUUID(), "not-applied", { status: 501 }))
    if (threads.generation(frame.threadId) === undefined)
      return endStream(frame.stream, problem("fenced", "This runtime doesn't run the Thread", crypto.randomUUID(), "not-applied", { status: 409 }))
    let sender = streams.get(frame.stream)
    if (sender && (sender.kind !== "media" || sender.threadId !== frame.threadId)) {
      streams.delete(frame.stream)
      released(frame.stream, sender)
      sender = undefined
    }
    if (!sender) {
      const { stream, threadId } = frame
      const made: MediaSender & { kind: "media"; threadId: string } = { kind: "media", threadId, ...sending(stream, () => (streams.get(stream) === made ? made : undefined)) }
      sender = made
      streams.set(stream, made)
    }
    handler.watch(frame.stream, frame.threadId, frame.request, sender)
  }

  const opened = (frame: Extract<GatewayFrame, { type: "port-open" }>) => {
    const handler = options.ports
    if (!handler || first.version < PORTS_VERSION)
      return endStream(frame.stream, problem("unsupported-version", "This runtime serves no ports", crypto.randomUUID(), "not-applied", { status: 501 }))
    const { stream, to, method, path, headers, body } = frame
    const request: PortRequest = body === undefined ? { to, method, path, headers } : { to, method, path, headers, body }
    const before = streams.get(stream)
    if (before) {
      streams.delete(stream)
      released(stream, before)
    }
    const made: MediaSender & { kind: "port" } = { kind: "port", ...sending(stream, () => (streams.get(stream) === made ? made : undefined)) }
    streams.set(stream, made)
    handler.open(stream, request, made)
  }

  const socketHandler = first.version >= PORT_SOCKET_LINK_VERSION ? options.ports : undefined
  const socketOpened = (frame: Extract<GatewayFrame, { type: "port-socket" }>) => {
    if (!socketHandler?.socket)
      return endStream(frame.stream, problem("unsupported-version", "This runtime opens no WebSockets to its ports", crypto.randomUUID(), "not-applied", { status: 501 }))
    const { stream, port, path, headers, protocols } = frame
    const before = streams.get(stream)
    if (before) {
      streams.delete(stream)
      released(stream, before)
    }
    const made: MediaSender & { kind: "socket" } = { kind: "socket", ...sending(stream, () => (streams.get(stream) === made ? made : undefined)) }
    streams.set(stream, made)
    socketHandler.socket(stream, { port, path, headers, protocols }, made)
  }

  const sshHandler = first.version >= SSH_VERSION ? options.ssh : undefined
  const sshOpened = (frame: Extract<GatewayFrame, { type: "ssh-open" }>) => {
    if (!sshHandler)
      return endStream(frame.stream, problem("unsupported-version", "This runtime serves no SSH", crypto.randomUUID(), "not-applied", { status: 501 }))
    if (threads.generation(frame.threadId) === undefined)
      return endStream(frame.stream, problem("fenced", "This runtime doesn't run the Thread", crypto.randomUUID(), "not-applied", { status: 409 }))
    const { stream, threadId } = frame
    const before = streams.get(stream)
    if (before) {
      streams.delete(stream)
      released(stream, before)
    }
    const current = () => (streams.get(stream) === made ? made : undefined)
    const taken = new SshIncoming((received) => {
      if (current() && !link.closed) link.send({ type: "media-ack", stream, received })
    })
    const made: MediaSender & SshSender & { kind: "ssh"; threadId: string } = {
      kind: "ssh",
      threadId,
      ...sending(stream, current),
      opened: () => {
        if (current() && !link.closed) link.send({ type: "ssh-opened", stream })
      },
      took: (bytes) => taken.took(bytes),
    }
    streams.set(stream, made)
    sshHandler.open(stream, threadId, made)
  }
  // A client's bytes come only after `ssh-opened`, and a phone's socket messages only after its head, so the stream
  // they name is already open here.
  if (sshHandler || socketHandler?.message)
    link.receiveMedia?.((message) => {
      let decoded: ReturnType<typeof decodeMediaMessage>
      try {
        decoded = decodeMediaMessage(message)
      } catch (error) {
        if (!(error instanceof WireError)) throw error
        return link.close()
      }
      const sender = streams.get(decoded.stream)
      if (sender?.kind === "ssh" && sshHandler) sshHandler.data(decoded.stream, decoded.data)
      else if (sender?.kind === "socket" && socketHandler?.message) socketHandler.message(decoded.stream, decoded.data)
      else endStream(decoded.stream)
    })

  let ending: Problem | undefined
  const done = (async () => {
    for await (const frame of link.frames()) {
      options.onFrame?.(frame)
      if (frame.type === "refused") ending = frame.problem
      else if (frame.type === "renewed") renewing?.renewed()
      else if (frame.type === "operation")
        void answer(frame.operation, frame.generation)
      else if (frame.type === "media-watch") watched(frame)
      else if (frame.type === "port-open") opened(frame)
      else if (frame.type === "port-socket") socketOpened(frame)
      else if (frame.type === "ssh-open") sshOpened(frame)
      else if (frame.type === "watch") options.watch?.(frame.conversations, frame.after, frame.forms)
      else if (frame.type === "source-ask") options.lending?.asked(frame.ask)
      else if (frame.type === "lent") options.lending?.lent(frame.lease)
      else if (frame.type === "lent-ended") options.lending?.ended(frame.lease, frame.why)
      else if (frame.type === "media-ack") {
        const sender = streams.get(frame.stream)
        if (sender?.kind === "port" || sender?.kind === "socket") options.ports?.acked(frame.stream, frame.received)
        else if (sender?.kind === "ssh") options.ssh?.acked(frame.stream, frame.received)
        else if (sender) options.media?.acked(frame.stream, frame.received)
      } else if (frame.type === "media-unwatch") {
        const sender = streams.get(frame.stream)
        if (sender && streams.delete(frame.stream)) released(frame.stream, sender)
      } else {
        threads.receive(frame)
        // A Thread taken from this runtime takes its streams with it.
        if (frame.type === "fence")
          for (const [stream, sender] of streams)
            if (sender.kind !== "port" && sender.kind !== "socket" && sender.threadId === frame.threadId && threads.generation(frame.threadId) === undefined) {
              streams.delete(stream)
              released(stream, sender)
            }
      }
    }
  })().finally(() => {
    threads.detach(send)
    clearInterval(heartbeat)
    renewing?.stop()
    const left = [...streams]
    streams.clear()
    for (const [stream, sender] of left) released(stream, sender)
  })

  return {
    version: first.version,
    cloudPlace: first.cloudPlace === true,
    generation: (threadId) => threads.generation(threadId),
    claims: () => threads.claims(),
    emit: (threadId, event, correlationId, compact) => threads.emit(threadId, event, correlationId, compact),
    form: (threadId) => threads.form(threadId),
    activity: (busy, work) => {
      if (first.version < ACTIVITY_VERSION || link.closed) return false
      for (const { threadId, generation } of threads.claims()) link.send({ type: "activity", threadId, generation, busy, work: work.slice(0, 20).map((item) => item.slice(0, 120)) })
      return true
    },
    sessions: (report) => {
      if (first.version < SESSIONS_VERSION || link.closed) return false
      if (first.version >= NUMBERED_LIVE_VERSION) link.send({ type: "sessions", report })
      else {
        // Before version 9 a gateway refuses when a report went and when a row changed.
        const { reportedAt: _reportedAt, ...older } = report
        link.send({ type: "sessions", report: { ...older, listed: older.listed.map(({ changedAt: _changedAt, ...row }) => row) } })
      }
      return true
    },
    live: (conversation, event, numbered) => {
      if (first.version < SESSIONS_VERSION || link.closed) return false
      const form = numbered?.form ?? WHOLE_LIVE_FORM
      if (form !== WHOLE_LIVE_FORM && first.version < COMPACT_LIVE_VERSION) return false
      // A gateway from before forms 3 and 4 refuses a frame in one; it never says its readers read them.
      if (linkLiveForm(form, first.version) !== form) return false
      if (numbered && first.version >= NUMBERED_LIVE_VERSION) link.send({ type: "live", conversation, event, n: numbered.n, ...(numbered.correlationId && { correlationId: numbered.correlationId }), ...(form !== WHOLE_LIVE_FORM && { form }) })
      else link.send({ type: "live", conversation, event })
      return true
    },
    ephemeral: (conversation, event) => {
      if (first.version < EPHEMERAL_LIVE_VERSION || link.closed) return false
      link.send({ type: "live", conversation, event, ephemeral: true })
      return true
    },
    goingQuiet: (reason) => {
      if (first.version < QUIET_VERSION || link.closed) return false
      link.send({ type: "going-quiet", reason })
      return true
    },
    advertise: (advertisement) => {
      if (first.version < ADVERTISE_LINK_VERSION || link.closed) return false
      link.send({ type: "advertise", ...advertisement })
      return true
    },
    beat: (lease, progress, streams) => {
      if (first.version < LEND_LINK_VERSION || link.closed) return false
      link.send({ type: "lease-beat", lease, ...(progress && { progress }), ...(streams && { streams }) })
      return true
    },
    done,
    ended: done.then(() => ending),
    close: () => link.close(),
  }
}

function refusal(operation: Operation, reason: Problem): Reply {
  return { v: PROTOCOL_VERSION, id: operation.id, ok: false, problem: reason }
}
