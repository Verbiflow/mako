import { z } from "zod"
import type { ClientFrame } from "./client-frames.js"
import { type ConnectionCredential, type Renewal, renewal } from "./credential.js"
import {
  type Actor,
  type Operation,
  type Problem,
  type Reply,
  problem,
} from "./envelope.js"
import type { EventFrame, StreamId, Subscribe } from "./events.js"
import {
  type ClientConnection,
  type ClientSession,
  type GatewayUnderTest,
  Inbox,
  type RuntimeLink,
  type Subscription,
} from "./gateway.js"
import { type AnswerTime, PING, PONG, answerTime, openingWithin, sendPing } from "./heartbeat.js"
import { EPHEMERAL_PARAM, type LiveForm, WHOLE_LIVE_FORM, readingLiveForm } from "./live-form.js"
import {
  BinaryMessageSchema,
  type MediaDelivery,
  type MediaMessage,
  type MediaStreamId,
  MediaStreamIdSchema,
  type MediaWatch,
  type MediaWatchRequest,
  type RuntimeMediaWatchRequest,
  decodeMediaMessage,
  encodeMediaMessage,
} from "./media.js"
import type { Payload } from "./payload.js"
import type { GatewayFrame } from "./runtime-frames.js"
import {
  type SshClient,
  SshIncoming,
  type SshOpenRequest,
  SshOutgoing,
  SshRefusedError,
  type SshStream,
} from "./ssh.js"
import { PROTOCOL_VERSION } from "./version.js"
import {
  WireError,
  decodeGatewayClientFrame,
  decodeGatewayFrame,
  encodeClientFrame,
  encodeRuntimeFrame,
} from "./wire.js"

/** What every WebSocket offers: the browser's, Node's (24 and later) and workerd's. */
export interface MessageSocket {
  readonly readyState: number
  /** Set to `arraybuffer` where a runtime has it, so a binary message arrives as bytes rather than a Blob. */
  binaryType?: string
  send(data: string | Uint8Array<ArrayBuffer>): void
  close(code?: number, reason?: string): void
  addEventListener(
    type: "message",
    listener: (event: { data: unknown }) => void
  ): void
  addEventListener(type: "close" | "error", listener: () => void): void
  addEventListener(type: "open", listener: () => void): void
}

const OPEN = 1

/**
 * Every frame is text; a binary message isn't one (close code 1003, unsupported data), except media to a client
 * (`media.ts`), which only comes for a stream it watches.
 */
const TextMessageSchema = z.string()
/** Where a client's connection goes: one socket per Thread, runtime or account it talks to. */
export type ClientEndpoint =
  | { kind: "thread"; threadId: string }
  | { kind: "runtime"; runtimeId: string }
  | { kind: "account"; accountId: string }

export function endpointOfTarget(target: Operation["target"]): ClientEndpoint {
  return target.kind === "thread"
    ? { kind: "thread", threadId: target.threadId }
    : { kind: "runtime", runtimeId: target.runtimeId }
}

/**
 * A client says it reads the owner's number of each update of a watched conversation (`n` on an event frame and on a
 * stream's notices, `live-tail.ts`) with this on its connection's URL, set to 1. Nothing sends `n` to any other
 * connection: an older client refuses a frame with a field it doesn't know, and one that ignores the parameter sends
 * none. Here, not in `live-form.ts`, which Electron's main process loads at start and never reads it.
 */
export const NUMBERED_PARAM = "numbered"

/** Whether a client connection's URL says it reads the owner's numbers (`NUMBERED_PARAM`). */
export function declaredNumbered(url: URL): boolean {
  return url.searchParams.get(NUMBERED_PARAM) === "1"
}

/**
 * The gateway's route a client's connection to `endpoint` opens, saying the live form its client reads (`live-form.ts`):
 * every subscription of that connection is sent in it. A client that reads only form 1 says nothing. `ephemeral` and
 * `numbered` say it reads passing state (`EPHEMERAL_PARAM`) and the owner's numbers (`NUMBERED_PARAM`).
 */
export function clientEndpointPath(endpoint: ClientEndpoint, form: LiveForm = WHOLE_LIVE_FORM, reads: { ephemeral?: boolean; numbered?: boolean } = {}): string {
  const path =
    endpoint.kind === "thread"
      ? `/v1/threads/${encodeURIComponent(endpoint.threadId)}/connect`
      : endpoint.kind === "runtime"
        ? `/v1/runtimes/${encodeURIComponent(endpoint.runtimeId)}/clients`
        : `/v1/accounts/${encodeURIComponent(endpoint.accountId)}/connect`
  const said = [...(reads.ephemeral ? [`${EPHEMERAL_PARAM}=1`] : []), ...(reads.numbered ? [`${NUMBERED_PARAM}=1`] : [])]
  const reading = readingLiveForm(path, form)
  return said.length ? `${reading}${reading.includes("?") ? "&" : "?"}${said.join("&")}` : reading
}

export function endpointOfStream(stream: StreamId): ClientEndpoint {
  const [kind, ...rest] = stream.split(":")
  const id = rest.join(":")
  if (kind === "thread") return { kind: "thread", threadId: id }
  // `session:<runtime>:<conversation>`: one conversation's live updates, on its runtime's connection.
  if (kind === "session") return { kind: "runtime", runtimeId: rest[0] ?? "" }
  return { kind: "account", accountId: id }
}

/**
 * The live updates of one conversation a runtime runs, while someone watches it (link version 5 on): the runtime sends
 * them only then, and its object relays them and keeps none. A watcher that misses one sees the gap and asks the
 * runtime for a snapshot.
 */
export function sessionStream(runtimeId: string, conversation: string): StreamId {
  return `session:${runtimeId}:${conversation}`
}

/** The conversation a session stream carries, or undefined for another stream. */
export function streamConversation(stream: StreamId): { runtimeId: string; conversation: string } | undefined {
  const [kind, runtimeId, ...rest] = stream.split(":")
  return kind === "session" && runtimeId && rest.length ? { runtimeId, conversation: rest.join(":") } : undefined
}

const endpointKey = (endpoint: ClientEndpoint) =>
  endpoint.kind === "thread"
    ? `thread:${endpoint.threadId}`
    : endpoint.kind === "runtime"
      ? `runtime:${endpoint.runtimeId}`
      : `account:${endpoint.accountId}`

/**
 * A runtime's link over a WebSocket: the frames it sends and the gateway's, as wire text. A frame
 * from the gateway that isn't one closes the link, since nothing after it can be trusted, and a
 * refusal ends it. Pongs aren't passed on.
 */
export function runtimeLinkOverSocket(socket: MessageSocket): RuntimeLink {
  const inbox = new Inbox<GatewayFrame>()
  let closed = false
  let media: ((message: Uint8Array) => void) | undefined
  const end = () => {
    closed = true
    inbox.close()
  }
  socket.addEventListener("message", (event) => {
    const text = TextMessageSchema.safeParse(event.data)
    if (!text.success) {
      const bytes = media ? BinaryMessageSchema.safeParse(event.data) : undefined
      if (bytes?.success) return media?.(bytes.data)
      socket.close(1003, "frames are text")
      return end()
    }
    let frame: GatewayFrame
    try {
      frame = decodeGatewayFrame(text.data)
    } catch (error) {
      if (!(error instanceof WireError)) throw error
      socket.close(1002, "not a gateway frame")
      return end()
    }
    if (frame.type === "pong") return
    inbox.push(frame)
    // A refusal ends the link: nothing the gateway sends after it can be read, and the close follows.
    if (frame.type === "refused") end()
  })
  socket.addEventListener("close", end)
  socket.addEventListener("error", end)
  const send = (data: string | Uint8Array<ArrayBuffer>) => {
    if (!closed && socket.readyState === OPEN) socket.send(data)
  }
  return {
    send: (frame) => {
      if (frame.type !== "ping") return send(encodeRuntimeFrame(frame))
      // Counted on the socket, which the link that keeps the connection pings too (`answerTime`).
      if (!closed && socket.readyState === OPEN) sendPing(socket)
    },
    sendUnchecked: send,
    sendMedia: send,
    receiveMedia: (listener) => {
      socket.binaryType = "arraybuffer"
      media = listener
    },
    next: (timeoutMs) => inbox.next(timeoutMs),
    frames: () => inbox,
    close: () => {
      if (closed) return
      socket.close(1000, "done")
      end()
    },
    get closed() {
      return closed
    },
  }
}

/** A frame that crossed a client's connection, for whoever counts them (`ClientSessionOptions.carried`). */
export type CarriedFrame = {
  way: "sent" | "received"
  /** The operation a call or its reply is for, or `live` for a conversation's stream. */
  kind: string
  /** The call only looked, for no one waiting: a background read or a route lookup. */
  passive: boolean
  /** As it was on the wire, before any compression. To measure, never to keep. */
  data: string
}

/** How many calls' kinds are remembered for replies that haven't come. A reply past them is counted as `other`. */
const ASKED_MOST = 1_024

type Connection = {
  /** The socket as soon as it's made, open or not: what a drop or a close ends, even while it's opening. */
  made: Promise<MessageSocket>
  /** The socket once it's open. */
  socket: Promise<MessageSocket>
  /** The socket once it opened, which everything is written to (`write`): one that never opened sent nothing. */
  ready: MessageSocket | undefined
  /** When anything last came from the gateway on it, a pong included. */
  heard: number
  /** Its socket's answer time once it's made, past which each check's answer time runs (`answerTime`). */
  answer?: AnswerTime
  /** Ends it now: its calls are answered unknown and its subscriptions end, for their readers to follow again. */
  drop(): void
  calls: Map<string, Array<(reply: Reply) => void>>
  correlations: Map<string, string>
  /** What each call asked, kept until its reply though its caller gave up, and only while frames are counted. */
  asked: Map<string, Pick<CarriedFrame, "kind" | "passive">>
  streams: Map<StreamId, Inbox<EventFrame>>
  media: Map<MediaStreamId, Inbox<MediaDelivery>>
  /** SSH streams, whose bytes arrive in `media` too: their sending, and how each hears it opened or ended. */
  sshes: Map<MediaStreamId, { outgoing: SshOutgoing; open(): void; refuse(reason?: Problem): void }>
  heartbeat: ReturnType<typeof setInterval> | undefined
  /** Looks every `quietCheckMs` for a connection gone quiet, and probes it (`quietProbeMs`). */
  quiet: ReturnType<typeof setInterval> | undefined
  /**
   * Every follower on this socket waits for the same sign of life. A call made meanwhile waits with them (`held`): sent
   * once the socket is heard, or, if it's dropped, answered as never sent unless a frame of its id already went
   * (`written`), so a write is never left uncertain in a socket already under suspicion.
   */
  check?: { deadline: number; timer: ReturnType<typeof setTimeout>; sent?: number; onPong?: (ms: number) => void; held?: Array<() => void>; arrived?: number }
  /** What reaches its socket's connection below its messages, where it can be seen (`ClientSessionOptions.arrivals`). */
  arrivals?: ConnectionArrivals
  /**
   * The calls with a frame written, by id: a drop answers any other `not-applied`, for its caller to repeat. One id can
   * have several waiters, a call and its repeats, so a call is never sent only if none of its frames was written: held by
   * a check, refused by `write` as the connection ends, or on a socket that never opened. Not capped, as forgetting an
   * id would answer a written call `not-applied`: an id leaves with its reply, and the set with its connection, which a
   * reconnect replaces.
   */
  written: Set<string>
  discoveryRtt?: number
  stopping: boolean
  renewal: Renewal | undefined
}

function clearCheck(connection: Connection): void {
  if (!connection.check) return
  clearTimeout(connection.check.timer)
  connection.check = undefined
}

/**
 * Writes a frame to a connection's socket, the one way anything is written to it, a ping included (`sendPing`, so its
 * answer is timed). Nothing once the connection is stopping, though its socket opens after it was given up, nor while
 * the socket isn't open. Says whether it was written.
 */
function write(connection: Connection, data: string | Uint8Array<ArrayBuffer>): boolean {
  const socket = connection.ready
  if (connection.stopping || socket?.readyState !== OPEN) return false
  if (data === PING) sendPing(socket)
  else socket.send(data)
  return true
}

function stopChecks(connection: Connection): void {
  connection.stopping = true
  clearCheck(connection)
  clearInterval(connection.heartbeat)
  clearInterval(connection.quiet)
  connection.renewal?.stop()
}

/**
 * A shorter wait tightens the deadline without sending another ping or moving a previous deadline later. `slackMs` runs
 * past the connection's own round trip, so a healthy one on a slow path answers in time. A connection still opening
 * isn't asked: nothing has been waited on it yet, and its opening is the answer. Asked before it opened, it was given
 * the slack alone from before its dial finished, so on a slow path every new connection was dropped before its answer
 * could arrive. It is dropped once it has been opening longer than a dial takes at `shown`, the round trip the other
 * connections to the same gateway have shown: a socket whose path died before the upgrade was answered stays opening
 * for minutes.
 */
function checkConnection(connection: Connection, slackMs: number, shown: () => number | undefined, onPong?: (ms: number) => void): void {
  if (connection.stopping || !connection.answer) return
  const openingMs = connection.answer.opening()
  if (openingMs !== undefined) {
    if (openingMs > openingWithin(slackMs, shown())) connection.drop()
    return
  }
  const answerMs = connection.answer.within(slackMs)
  const deadline = Date.now() + answerMs
  const pending = connection.check
  if (pending && pending.deadline <= deadline) return
  const timer = setTimeout(() => unanswered(connection), answerMs)
  timer.unref?.()
  if (pending) {
    clearTimeout(pending.timer)
    pending.deadline = deadline
    pending.timer = timer
    return
  }
  const check: Connection["check"] = { deadline, timer, onPong }
  connection.check = check
  void connection.socket.then((socket) => {
    if (connection.check !== check) return
    // Only what reaches the connection after this ping answers it.
    check.arrived = connection.arrivals?.bytesArrived(socket)
    if (write(connection, PING) && onPong) check.sent = Date.now()
  }, () => undefined)
}

/**
 * A check's deadline passed with no frame delivered. Where what reaches its connection can be seen (`arrivals`), it's
 * decided once what came in by now has been read off the connection, and bytes that reached it after the ping answer
 * it, as any frame after a ping does, though not delivered yet: a frame can wait long after its bytes came in, behind a
 * hold of this process's loop or its threadpool (the gateway's frames come compressed, and are inflated there), and a
 * connection that answered isn't ended for that. What the check held goes then. A connection whose bytes are never
 * delivered is still ended once nothing has been heard for `silentMs`, by the heartbeat, which counts only what's
 * delivered. Where they can't be seen, the deadline ends the connection, as it always did.
 */
function unanswered(connection: Connection): void {
  const check = connection.check
  const arrivals = connection.arrivals
  if (!check || !arrivals) return connection.drop()
  arrivals.afterIO(() => {
    if (connection.check !== check || connection.stopping) return
    const now = connection.ready && arrivals.bytesArrived(connection.ready)
    if (check.arrived === undefined || now === undefined || now <= check.arrived) return connection.drop()
    clearCheck(connection)
    for (const send of check.held ?? []) send()
  })
}

export type ClientSessionOverSockets = ClientSession & SshClient & {
  /**
   * Watches a device's own live stream on its runtime endpoint (`RuntimeMediaWatchRequest`), as `watch` a Thread's.
   * Absent from a session that can't reach a device's own listener.
   */
  watchRuntime?(request: RuntimeMediaWatchRequest): MediaWatch
  close(): void
  /**
   * After a sleep or a network change: a connection not heard from within a heartbeat ends now, and one heard just
   * before is pinged and ends unless the gateway answers soon, rather than when its socket finally fails, which on a
   * network the wake didn't keep can take minutes. `answerMs`: how soon it must answer, shorter than `wakeProbeMs` after
   * a long absence, where a socket a phone left asleep is more likely dead than slow, and one ended early costs only a
   * new connection whose subscriptions resume after their last number.
   */
  wake(onPong?: (ms: number) => void, answerMs?: number): void
  /**
   * Whether the gateway is heard within `answerMs` on a connection open now: each is pinged, unless it already waits on
   * an answer, and anything that comes on one after the ask says so. None is ended for staying silent, as a wake's are:
   * this only asks whether this computer's network is up (`directRoutedSession`, judging a direct connection that ended).
   */
  heard?(answerMs: number): Promise<boolean>
  /**
   * Calls `heard` each time anything comes from the gateway on a connection, one opened later included; returns what
   * stops it. Waiting on it costs nothing while the network is down: a route lookup that couldn't be made is asked again
   * when the gateway is heard again (`directRoutedSession`), not on a timer.
   */
  onHeard?(heard: () => void): () => void
  /** The passive route lookup reaches the device itself. A gateway ping stops at the gateway. */
  discoveryRtt?(runtimeId: string): number | undefined
  /**
   * Asks the connection that carries `stream` whether it's alive, as a follower does when a conversation at work goes
   * silent: a ping that isn't answered within `answerMs` (anything heard counts) ends the connection, so its
   * subscriptions end and their readers follow again on a new one. Nothing happens without such a connection.
   */
  probe(stream: StreamId, answerMs?: number): void
  /**
   * Calls `heard` once, the next time anything comes on the connection that carries `stream` now (its heartbeat's answer
   * among it) that leaves the stream open there; returns what stops it. A follower whose subscription is still open when
   * it's called knows its link is sound, not only that it opened; a frame that ends the stream says nothing of the kind.
   * Nothing happens without such a connection carrying the stream.
   */
  heardOn?(stream: StreamId, heard: () => void): () => void
}

/**
 * What reaches a connection below its messages, where this runtime can see it (the host's `SocketArrivals`): the
 * bytes its connection has read, which come in before its frames are delivered, and the turn after which what came in
 * by now has been read off every connection.
 */
export interface ConnectionArrivals {
  /** The bytes that have reached `socket`'s own connection so far, or undefined where that can't be seen. */
  bytesArrived(socket: MessageSocket): number | undefined
  /** Runs `run` once what has come in by now has been read off this runtime's connections: an I/O turn in Node. */
  afterIO(run: () => void): void
}

export type ClientSessionOptions = {
  /** Release a failed route before a proxy finishes the socket close handshake. */
  onDrop?: () => void
  heartbeatMs?: number
  /**
   * Nothing heard on a connection for this long and it's presumed dead, as after a laptop sleeps: the gateway answers
   * every ping, so a live one is never this quiet. Two heartbeats and ten seconds unless given.
   */
  silentMs?: number
  /** After a wake, how long a connection heard just before the sleep has to answer a ping before it's ended. */
  wakeProbeMs?: number
  /**
   * How often a connection is looked at for having gone quiet: nothing heard for a heartbeat and five seconds, though
   * the gateway answers every ping. A quiet one is pinged at once, as a wake pings, and ended only if that goes
   * unanswered for `quietProbeMs`. A slow link answers, late, and stays; a half-open one, which closes nothing and says
   * nothing, is ended about half a minute after it was last heard instead of `silentMs`. Five seconds unless given.
   */
  quietCheckMs?: number
  /** Nothing heard for this long and a connection is quiet: a heartbeat and five seconds unless given. */
  quietMs?: number
  /** How long a quiet connection has to answer its probe: a phone's network can take seconds. Five unless given. */
  quietProbeMs?: number
  /**
   * A round trip to the gateway measured outside this session (a request to the same address for a connection's
   * token, or another link to it), if any: how long a connection is given to open when none of this session's has
   * shown one yet, rather than the most a round trip is taken to be.
   */
  roundTrip?: () => number | undefined
  /** Renews each connection's token in the socket before it's due, so it's never torn down to renew. */
  credential?: ConnectionCredential
  /**
   * The gateway closed a connection and said why (`closing`): `unauthorized` to connect again with a fresh
   * credential, which the next call or subscription does; `forbidden` when the device was removed.
   */
  onClosing?: (endpoint: ClientEndpoint, reason: Problem) => void
  /**
   * Told of each call sent, each reply and each live update that arrives, to count them. Pings, subscriptions and
   * renewals are too small to matter and aren't said. It must not throw.
   */
  carried?: (endpoint: ClientEndpoint, frame: CarriedFrame) => void
  /**
   * What reaches each connection below its messages: a check whose ping's answer reached the connection but isn't
   * delivered yet keeps it (`unanswered`). Without it, a check is answered by delivered frames alone.
   */
  arrivals?: ConnectionArrivals
}

/** A media watch on a connection: a Thread's, or a device's own on its runtime endpoint. */
function watchOn(connection: Connection, stream: MediaStreamId, request: Payload): MediaWatch {
  MediaStreamIdSchema.parse(stream)
  const inbox = new Inbox<MediaDelivery>()
  connection.media.get(stream)?.close()
  connection.media.set(stream, inbox)
  const current = () => connection.media.get(stream) === inbox
  const send = (frame: ClientFrame) => void connection.socket.then(() => write(connection, encodeClientFrame(frame)), () => undefined)
  const ask = (asked: Payload) => send({ type: "media-watch", stream, request: asked })
  ask(request)
  return {
    next: (timeoutMs) => inbox.next(timeoutMs),
    update: (asked) => {
      if (current()) ask(asked)
    },
    ack: (received) => {
      if (current()) send({ type: "media-ack", stream, received })
    },
    close: () => {
      inbox.close()
      if (!current()) return
      connection.media.delete(stream)
      send({ type: "media-unwatch", stream })
    },
  }
}

/**
 * A client's session over WebSockets, one per endpoint, opened when first needed. A call whose
 * connection closes before its reply is answered `unavailable` with an unknown outcome, since the
 * gateway may have taken it; the caller repeats it under the same id, which the gateway answers once.
 * A subscription whose connection closes ends, and the reader resubscribes after its last number.
 * With a credential, each connection renews its token in the socket before it's due.
 */
export function clientSessionOverSockets(
  open: (endpoint: ClientEndpoint) => MessageSocket | Promise<MessageSocket>,
  options: ClientSessionOptions = {}
): ClientSessionOverSockets {
  const connections = new Map<string, Connection>()
  /** Who waits to hear the gateway on one of the connections (`heard`). */
  const hearing = new Set<(connection: Connection) => void>()
  const heartbeatMs = options.heartbeatMs
  const silentMs = options.silentMs ?? (heartbeatMs ? heartbeatMs * 2 + 10_000 : undefined)
  const quietMs = options.quietMs ?? (heartbeatMs ? heartbeatMs + 5_000 : undefined)
  const quietCheckMs = options.quietCheckMs ?? 5_000
  const quietProbeMs = options.quietProbeMs ?? 5_000

  /**
   * The round trip to this gateway as it stands: the longest its connections show for the path now (not one a wake
   * restarted, nor one measured two heartbeats ago), and one measured outside the session.
   */
  const shown = (): number | undefined => {
    let most = options.roundTrip?.()
    for (const connection of connections.values()) {
      const ms = connection.answer?.current()
      if (ms !== undefined && (most === undefined || ms > most)) most = ms
    }
    return most
  }

  const connect = (endpoint: ClientEndpoint): Connection => {
    const key = endpointKey(endpoint)
    const found = connections.get(key)
    if (found) return found
    const made = Promise.resolve(open(endpoint))
    const connection: Connection = {
      made,
      socket: made.then((socket) => {
        const answer = answerTime(socket)
        // A socket handed over open (a direct route's, probed already) has its round trips measured on it.
        if (socket.readyState !== OPEN) answer.dialed()
        connection.answer = answer
        return opened(socket).then((ready) => {
          answer.opened()
          connection.ready = ready
          return ready
        })
      }),
      ready: undefined,
      heard: Date.now(),
      ...(options.arrivals && { arrivals: options.arrivals }),
      drop: () => {
        // Closed at once, even while it's opening: a socket left to open after it was given up holds its dial.
        void connection.made.then((socket) => socket.close(4000, "silent"), () => undefined)
        lost()
        options.onDrop?.()
      },
      calls: new Map(),
      correlations: new Map(),
      asked: new Map(),
      written: new Set(),
      streams: new Map(),
      media: new Map(),
      sshes: new Map(),
      heartbeat: undefined,
      quiet: undefined,
      stopping: false,
      renewal: undefined,
    }
    connections.set(key, connection)
    // `silentMs` is the backstop; a connection quiet past a heartbeat is asked at once whether it's alive. Looked at from
    // its dial: one still opening is asked whether it has taken longer than a dial can, though no follower or wake asks,
    // so an idle conversation's reads don't wait on, and come back to, a socket whose upgrade never came.
    if (quietMs !== undefined)
      connection.quiet = setInterval(() => {
        const opening = connection.answer?.opening() !== undefined
        if (opening || (connection.answer && Date.now() - connection.heard > quietMs)) checkConnection(connection, quietProbeMs, shown)
      }, quietCheckMs)
    const lost = () => {
      if (connections.get(key) !== connection) return
      connections.delete(key)
      stopChecks(connection)
      for (const [id, waiting] of connection.calls) {
        // No frame of it was written (`written`): its caller can repeat it.
        const unsent = !connection.written.has(id)
        const reply: Reply = {
          v: PROTOCOL_VERSION,
          id,
          ok: false,
          problem: problem(
            "unavailable",
            unsent ? "The connection to the gateway closed before the call was sent" : "The connection to the gateway closed before the reply",
            connection.correlations.get(id) ?? crypto.randomUUID(),
            unsent ? "not-applied" : "unknown",
            { status: 503 }
          ),
        }
        for (const resolve of waiting) resolve(reply)
      }
      for (const stream of connection.streams.values()) stream.close()
      const gone = problem("unavailable", "The connection to the gateway closed", crypto.randomUUID(), "not-applied", { status: 503 })
      for (const ssh of connection.sshes.values()) {
        ssh.outgoing.close()
        ssh.refuse(gone)
      }
      connection.sshes.clear()
      for (const watch of connection.media.values()) {
        watch.push({ kind: "ended", problem: gone })
        watch.close()
      }
      connection.media.clear()
    }
    connection.socket.then(
      (socket) => {
        socket.binaryType = "arraybuffer"
        socket.addEventListener("close", lost)
        socket.addEventListener("error", lost)
        socket.addEventListener("message", (event) => {
          if (connection.stopping) return
          connection.heard = Date.now()
          for (const hear of hearing) hear(connection)
          const check = connection.check
          clearCheck(connection)
          if (check?.sent !== undefined && event.data === PONG) check.onPong?.(connection.heard - check.sent)
          for (const send of check?.held ?? []) send()
          const text = TextMessageSchema.safeParse(event.data)
          if (!text.success) {
            const bytes = BinaryMessageSchema.safeParse(event.data)
            let message: MediaMessage | undefined
            try {
              message = bytes.success ? decodeMediaMessage(bytes.data) : undefined
            } catch (error) {
              if (!(error instanceof WireError)) throw error
            }
            if (!message) {
              socket.close(1003, "frames are text")
              return lost()
            }
            // Media for a stream this client stopped watching may still be on its way; it's dropped.
            connection.media.get(message.stream)?.push({ kind: "data", data: message.data })
            return
          }
          let frame
          try {
            frame = decodeGatewayClientFrame(text.data)
          } catch (error) {
            if (!(error instanceof WireError)) throw error
            socket.close(1002, "not a gateway frame")
            return lost()
          }
          if (options.carried) {
            if (frame.type === "reply") {
              const asked = connection.asked.get(frame.reply.id) ?? { kind: "other", passive: false }
              connection.asked.delete(frame.reply.id)
              options.carried(endpoint, { way: "received", ...asked, data: text.data })
            } else if (frame.type === "event" || frame.type === "ephemeral")
              options.carried(endpoint, { way: "received", kind: "live", passive: false, data: text.data })
          }
          if (frame.type === "reply") {
            const waiting = connection.calls.get(frame.reply.id) ?? []
            connection.calls.delete(frame.reply.id)
            connection.correlations.delete(frame.reply.id)
            connection.written.delete(frame.reply.id)
            for (const resolve of waiting) resolve(frame.reply)
          } else if (frame.type === "event")
            connection.streams.get(frame.event.stream)?.push(frame.event)
          // Passing state, no place in the stream: its subscription hands it on marked, so no cursor counts it.
          else if (frame.type === "ephemeral")
            connection.streams.get(frame.event.stream)?.push({ ...frame.event, seq: 0, ephemeral: true })
          else if (frame.type === "refused" && frame.stream) {
            connection.streams.get(frame.stream)?.close()
            connection.streams.delete(frame.stream)
          } else if (frame.type === "media-ended") {
            const watch = connection.media.get(frame.stream)
            const ssh = connection.sshes.get(frame.stream)
            connection.media.delete(frame.stream)
            connection.sshes.delete(frame.stream)
            ssh?.outgoing.close()
            ssh?.refuse(frame.problem)
            watch?.push(frame.problem ? { kind: "ended", problem: frame.problem } : { kind: "ended" })
            watch?.close()
          } else if (frame.type === "ssh-opened") connection.sshes.get(frame.stream)?.open()
          else if (frame.type === "media-ack") connection.sshes.get(frame.stream)?.outgoing.acked(frame.received)
          else if (frame.type === "renewed") connection.renewal?.renewed()
          else if (frame.type === "closing") {
            // Ended now, not when the close arrives, which a proxy can hold back.
            lost()
            options.onClosing?.(endpoint, frame.problem)
          }
        })
        // Closing while the socket opened already stopped its timers.
        if (connection.stopping) return
        if (options.credential)
          connection.renewal = renewal(options.credential, (token) => void write(connection, encodeClientFrame({ type: "renew", token })))
        if (heartbeatMs)
          connection.heartbeat = setInterval(() => {
            // Timers stop while the machine sleeps and the wall clock doesn't: the first beat after a wake finds it.
            if (silentMs !== undefined && Date.now() - connection.heard > silentMs) return connection.drop()
            if (!connection.check) write(connection, PING)
          }, heartbeatMs)
      },
      () => lost()
    )
    return connection
  }

  return {
    async call(operation, signal) {
      signal?.throwIfAborted()
      const endpoint = endpointOfTarget(operation.target)
      const connection = connect(endpoint)
      const { id } = operation
      const waiting = connection.calls.get(id) ?? []
      return new Promise<Reply>((resolve, reject) => {
        let sent: number | undefined
        const answer = (value: Reply) => {
          if (sent !== undefined && value.ok) connection.discoveryRtt = Date.now() - sent
          signal?.removeEventListener("abort", abort)
          resolve(value)
        }
        const stop = (error: Error) => {
          signal?.removeEventListener("abort", abort)
          // Repeats can wait for the same answer. Leave the others and the socket's subscriptions alone.
          const index = waiting.indexOf(answer)
          if (index !== -1) waiting.splice(index, 1)
          if (!waiting.length && connection.calls.get(id) === waiting) {
            connection.calls.delete(id)
            connection.correlations.delete(id)
            // Kept in `written` till its reply: a repeat refused after a caller gave up still went once.
          }
          reject(error)
        }
        const abort = () => stop(signal?.reason)
        signal?.addEventListener("abort", abort, { once: true })
        waiting.push(answer)
        connection.calls.set(id, waiting)
        connection.correlations.set(id, operation.correlationId)
        // A late open mustn't dispatch a call the reader already gave up on, nor one on a connection given up (`write`).
        void connection.socket.then(() => {
          if (signal?.aborted) return
          const frame = encodeClientFrame({ type: "call", operation })
          const send = () => {
            if (signal?.aborted) return
            // Exclude opening and shared credential refresh even on the first lookup.
            if (operation.passive && operation.op === "host.direct-routes") sent = Date.now()
            // Refused, the connection is ending (`write`): its end answers the call as never sent, unless a frame of it went.
            if (!write(connection, frame)) return
            connection.written.add(id)
            if (!options.carried) return
            const asked = { kind: operation.op, passive: operation.passive === true }
            connection.asked.set(id, asked)
            if (connection.asked.size > ASKED_MOST) connection.asked.delete(connection.asked.keys().next().value!)
            options.carried(endpoint, { way: "sent", ...asked, data: frame })
          }
          if (!connection.check) return send()
          ;(connection.check.held ??= []).push(send)
        }).catch(stop)
      })
    },
    subscribe(request: Subscribe): Subscription {
      const connection = connect(endpointOfStream(request.stream))
      const inbox = new Inbox<EventFrame>()
      connection.streams.get(request.stream)?.close()
      connection.streams.set(request.stream, inbox)
      void connection.socket
        .then(() => write(connection, encodeClientFrame({ type: "subscribe", stream: request.stream, after: request.after })))
        .catch(() => inbox.close())
      return {
        next: (timeoutMs) => inbox.next(timeoutMs),
        close: () => {
          inbox.close()
          if (connection.streams.get(request.stream) !== inbox) return
          connection.streams.delete(request.stream)
          // A failed opening already runs lost(). There is no peer to unsubscribe from in that case.
          void connection.socket.then(() => write(connection, encodeClientFrame({ type: "unsubscribe", stream: request.stream })), () => undefined)
        },
      }
    },
    watch({ threadId, stream, request }: MediaWatchRequest): MediaWatch {
      return watchOn(connect({ kind: "thread", threadId }), stream, request)
    },
    watchRuntime({ runtimeId, stream, request }: RuntimeMediaWatchRequest): MediaWatch {
      return watchOn(connect({ kind: "runtime", runtimeId }), stream, request)
    },
    ssh({ threadId, stream }: SshOpenRequest): SshStream {
      MediaStreamIdSchema.parse(stream)
      const connection = connect({ kind: "thread", threadId })
      connection.media.get(stream)?.close()
      connection.sshes.get(stream)?.outgoing.close()
      const inbox = new Inbox<MediaDelivery>()
      const current = () => connection.media.get(stream) === inbox
      let open = () => {}
      let refuse = (_reason?: Problem) => {}
      const opened = new Promise<void>((resolve, reject) => {
        open = resolve
        refuse = (reason) => reject(new SshRefusedError(reason))
      })
      // Read by whoever waits for it; a stream nobody waited on ends without an unhandled rejection.
      opened.catch(() => undefined)
      const outgoing = new SshOutgoing((piece) => current() && write(connection, encodeMediaMessage(stream, piece)))
      const send = (frame: ClientFrame) => void connection.socket.then(() => write(connection, encodeClientFrame(frame)), () => undefined)
      const taken = new SshIncoming((received) => {
        if (current()) send({ type: "media-ack", stream, received })
      })
      connection.media.set(stream, inbox)
      connection.sshes.set(stream, {
        outgoing,
        open: () => {
          open()
          outgoing.release()
        },
        refuse,
      })
      send({ type: "ssh-open", stream })
      return {
        opened,
        next: (timeoutMs) => inbox.next(timeoutMs),
        send: (data) => outgoing.write(data),
        drained: () => outgoing.drained(),
        took: (bytes) => taken.took(bytes),
        close: () => {
          inbox.close()
          outgoing.close()
          if (!current()) return
          connection.media.delete(stream)
          connection.sshes.delete(stream)
          refuse()
          send({ type: "media-unwatch", stream })
        },
      }
    },
    close() {
      for (const connection of connections.values()) {
        if (connection.stopping) continue
        stopChecks(connection)
        void connection.made.then((socket) => socket.close(1000, "done"), () => undefined)
      }
    },
    probe(stream, answerMs = 1_500) {
      const connection = connections.get(endpointKey(endpointOfStream(stream)))
      if (connection) checkConnection(connection, answerMs, shown)
    },
    discoveryRtt(runtimeId) {
      return connections.get(endpointKey({ kind: "runtime", runtimeId }))?.discoveryRtt
    },
    heardOn(stream, heard) {
      const key = endpointKey(endpointOfStream(stream))
      const carrying = connections.get(key)
      const open = carrying?.streams.get(stream)
      if (!carrying || !open) return () => {}
      let stopped = false
      // Judged once what came is handled: a frame that ends the stream (`closing`, or `refused` for it) isn't a sound link.
      const sound = () => !stopped && !carrying.stopping && connections.get(key) === carrying && carrying.streams.get(stream) === open
      const hear = (connection: Connection) => {
        if (connection !== carrying) return
        queueMicrotask(() => {
          if (!sound() || !hearing.has(hear)) return
          hearing.delete(hear)
          heard()
        })
      }
      hearing.add(hear)
      return () => {
        stopped = true
        hearing.delete(hear)
      }
    },
    onHeard(heard) {
      const hear = () => heard()
      hearing.add(hear)
      return () => void hearing.delete(hear)
    },
    heard(answerMs) {
      const open = new Set([...connections.values()].filter((connection) => !connection.stopping))
      if (!open.size) return Promise.resolve(false)
      return new Promise<boolean>((resolve) => {
        const done = (heard: boolean) => {
          clearTimeout(timer)
          hearing.delete(hear)
          resolve(heard)
        }
        const hear = (connection: Connection) => void (open.has(connection) && done(true))
        const timer = setTimeout(() => done(false), answerMs)
        timer.unref?.()
        hearing.add(hear)
        for (const connection of open)
          // Through `write`, as every ping is: counted, so its pong isn't taken for another's.
          void connection.socket.then(() => {
            if (!connection.check) write(connection, PING)
          }, () => undefined)
      })
    },
    wake(onPong, answerMs) {
      const asked = Date.now()
      const quietMs = (heartbeatMs ?? 25_000) + 5_000
      for (const connection of connections.values()) {
        if (connection.stopping) continue
        if (asked - connection.heard > quietMs) {
          connection.drop()
          continue
        }
        // The network may have changed under it: its next answer measures its round trip afresh.
        connection.answer?.restart()
        checkConnection(connection, answerMs ?? options.wakeProbeMs ?? 3_000, shown, onPong)
      }
    },
  }
}

/**
 * A gateway served over sockets, as the conformance suite drives it: how a runtime's socket and a
 * client's per-endpoint socket are opened, and how a Thread is assigned (an operator's call).
 */
export function gatewayOverSockets(options: {
  runtime(): MessageSocket | Promise<MessageSocket>
  /** `connection` says how the client connects: the live form it reads, said on its connection's route (`clientEndpointPath`). */
  client(
    actor: Actor,
    endpoint: ClientEndpoint,
    connection: ClientConnection
  ): MessageSocket | Promise<MessageSocket>
  assign(threadId: string, runtimeId: string): Promise<number>
  close?(): Promise<void>
}): GatewayUnderTest {
  const links: RuntimeLink[] = []
  const sessions: ClientSessionOverSockets[] = []
  return {
    async connectRuntime() {
      const link = runtimeLinkOverSocket(await opened(await options.runtime()))
      links.push(link)
      return link
    },
    async connectClient(actor, connection = {}) {
      const session = clientSessionOverSockets((endpoint) =>
        options.client(actor, endpoint, connection)
      )
      sessions.push(session)
      return session
    },
    assign: (threadId, runtimeId) => options.assign(threadId, runtimeId),
    async close() {
      for (const link of links) link.close()
      for (const session of sessions) session.close()
      await options.close?.()
    },
  }
}

/** Resolves once the socket is open, or rejects if it closes first. */
function opened(socket: MessageSocket): Promise<MessageSocket> {
  if (socket.readyState === OPEN) return Promise.resolve(socket)
  return new Promise((resolve, reject) => {
    socket.addEventListener("open", () => resolve(socket))
    socket.addEventListener("close", () =>
      reject(new Error("The connection closed before it opened"))
    )
    socket.addEventListener("error", () =>
      reject(new Error("The connection failed before it opened"))
    )
  })
}
