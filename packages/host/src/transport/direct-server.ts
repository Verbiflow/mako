import type { IncomingMessage } from "node:http"
import type { Duplex } from "node:stream"
import type { RawData, WebSocket, WebSocketServer } from "ws"
import {
  CLOSE_CODES,
  COMPACT_LIVE_FORM,
  LIVE_FORM,
  PING,
  PONG,
  PROTOCOL_VERSION,
  Payload,
  SUBPROTOCOL,
  WireError,
  answerUnreadable,
  declaredEphemeral,
  declaredNumbered,
  LIVE_FORM_PARAM,
  decodeClientFrame,
  encodeGatewayClientFrame,
  encodeMediaMessage,
  offeredCredential,
  problem,
  sessionStream,
  streamConversation,
  portTunnelPath,
  readersForm,
  saidLiveForm,
  type GatewayClientFrame,
  type MediaStreamId,
  type LiveForm,
  type Operation,
  type Problem,
  type Reply,
  type RuntimeMediaHandler,
} from "@mako/protocol"
import { ConnectionTokenError, type ConnectionPrincipal } from "@mako/protocol/connection-token"
import { peerReads, type PeerOffer } from "../contracts/direct-peer.js"
import { answerPeer, type PeerAuthority, type PeerGrant } from "./direct-peer.js"
import { DIRECT_FRAME_BYTES, DIRECT_SEQ_BASE, PeerSocket } from "@mako/protocol/direct-routes"
import { LINGER_MS, streamNoticeText } from "@mako/protocol/live-tail"
import type { DirectTail } from "../contracts/direct-routes.js"
import { operationFields, replyFields } from "../contracts/gateway-host-calls.js"
import { OperationLog } from "./operation-log.js"
import { fitsBytes, writtenFor, type LiveLines, type WrittenLine } from "./gateway.js"
import type { KeptUpdates } from "./kept-updates.js"
import { TunnelMux, type TunnelOpener, type TunnelReadings } from "./port-tunnel.js"

/**
 * A device's direct listener's protocol (`direct-routes.ts`): a client on the same network connects to the device's
 * runtime here as it would through the gateway, with the same frames, and this host answers as the gateway would, for
 * itself alone. Every connection offers a connection token the gateway signed for this account (`verify`), renews it
 * in the socket, and acts only as its own device; anything without one is turned away before the WebSocket opens.
 *
 * Its live streams are this host's own watched conversations (`DirectWatchers`): each numbered by its owner's numbers
 * above `DIRECT_SEQ_BASE`, and resumed from what the owner keeps of it for both routes, so a watcher whose connection
 * dropped picks up where it was. Media watches and SSH are the gateway's alone: refused here, and a routed client never sends
 * them this way.
 */

/** At most this many direct connections at once: a person's own devices, a few windows each. */
const DIRECT_CONNECTIONS_MOST = 64
export { DIRECT_FRAME_BYTES }
/** A socket whose buffered sends pass this is a client too slow to follow; it's closed, and follows again. */
const BUFFERED_MOST = 8 * 1024 * 1024

export type DirectServerOptions = {
  peer?(): PeerAuthority | undefined
  runtimeId: string
  /** The account this device is signed in to: a token for any other is refused. */
  account(): string | undefined
  /** Checks a connection token as the gateway would; throws `ConnectionTokenError` for one it doesn't take. */
  verify(token: string): Promise<ConnectionPrincipal>
  /** Whether a device was removed from the account: its tokens are refused, though they haven't run out (`revoke`). */
  removed(deviceId: string): boolean
  /** Runs one of this host's calls, by operation, as the gateway's link does, once per operation ID. */
  handle(operation: Operation, current?: () => boolean): Promise<Reply>
  /** The device's own live streams, such as its screen, which only a direct connection watches; none refuses a watch. */
  media?: RuntimeMediaHandler
  /**
   * The ports this device's Threads share, and how a stream reaches one (`port-tunnel.ts`): without it, the port
   * tunnel's path is refused as any other unknown route is.
   */
  ports?: { open: TunnelOpener; shared(): Promise<ReadonlySet<number>> }
  /** `ws`'s server class, loaded when direct routes start (`heavy.ws`). */
  WebSocketServer: typeof WebSocketServer
  now?: () => number
}

type Connection = {
  socket: WebSocket | PeerSocket
  grant?: PeerGrant
  principal: Pick<ConnectionPrincipal, "deviceId" | "userId" | "expiresAt">
  ephemeral: boolean
  /** The live form its URL says it reads: another host's says the rosters' one (`DIRECT_LIVE_FORM`). */
  form: LiveForm
  /** Its URL says it reads the owner's numbers (`NUMBERED_PARAM`). */
  numbered: boolean
  expiry: ReturnType<typeof setTimeout> | undefined
  conversations: Set<string>
  /** Its media streams, by the name it gave each, and the name the handler knows each by: unique across connections. */
  media: Map<MediaStreamId, MediaStreamId>
  /** A port tunnel's connection carries its streams, and nothing else but its token's renewal. */
  tunnel?: TunnelMux
  /** When it opened, for how long it lasted (`#forget`). */
  opened: number
}

/** Why a direct connection ended, for its log line: this device's own reason, or the code its client closed with. */
type Ending = { by: "device"; code: number; reason: string } | { by: "client"; code: number }

/**
 * Messages on a direct connection are deflated when the client offers it in its handshake, as a host's client and
 * every browser do; one that doesn't is answered plain, and a listener from before this accepted no offer. Measured
 * between two desktops on a local network, a history page's 14.4 MB over 60 reads crossed in 4.1 MB, for about 2 ms
 * of the device's time a page, and a packed one gave back most of its base64. The windows are 8 KiB, not 32: each
 * connection keeps about 100 KB of zlib state rather than 300, for a few percent of the ratio. Small messages (a ping,
 * an acknowledgement) go as they are.
 */
export const DIRECT_DEFLATE = { threshold: 1024, serverMaxWindowBits: 13, clientMaxWindowBits: 13, zlibDeflateOptions: { memLevel: 7 } } as const

/** Readings for Diagnostics and tests: what the listener took and refused, and what it carries now. */
export type DirectReadings = { connections: number; accepted: number; refused: number; calls: number; watched: number; watching: number; updates: number; tunnels: TunnelReadings }

/** While a tunnel carries a stream, its ports are checked this often: one no Thread shares any more is closed. */
const SHARED_CHECK_MS = 5_000

export class DirectServer {
  readonly #log = new OperationLog("direct")
  readonly #options: DirectServerOptions
  readonly #wss: WebSocketServer
  readonly #pending = new Map<PeerSocket, string>()
  readonly #connections = new Set<Connection>()
  readonly watchers: DirectWatchers<Connection>
  readonly #readings = { accepted: 0, refused: 0, calls: 0 }
  /** What tunnels that ended carried, so the readings count every one. */
  readonly #tunnelled = { opened: 0, refused: 0, up: 0, down: 0 }
  #sharedCheck: ReturnType<typeof setInterval> | undefined
  #closed = false

  constructor(options: DirectServerOptions) {
    this.#options = options
    this.#wss = new options.WebSocketServer({ noServer: true, maxPayload: DIRECT_FRAME_BYTES, perMessageDeflate: DIRECT_DEFLATE, handleProtocols: (offered) => (offered.has(SUBPROTOCOL) ? SUBPROTOCOL : false) })
    this.watchers = new DirectWatchers(options.runtimeId, (watcher, frame, ephemeral) => this.#deliver(watcher, frame, ephemeral), (watcher) => watcher, options.now)
  }

  get runtimeId(): string {
    return this.#options.runtimeId
  }

  readings(): DirectReadings {
    const tunnels: TunnelReadings = { streams: 0, ...this.#tunnelled }
    for (const { tunnel } of this.#connections) {
      if (!tunnel) continue
      const reading = tunnel.readings()
      tunnels.streams += reading.streams
      tunnels.opened += reading.opened
      tunnels.refused += reading.refused
      tunnels.up += reading.up
      tunnels.down += reading.down
    }
    return { connections: this.#connections.size, ...this.#readings, ...this.watchers.readings(), tunnels }
  }

  /** A gateway-authenticated browser offers a fresh DTLS fingerprint for this one grant. */
  offer(device: string, request: PeerOffer, account: string, expiresAt: number) {
    const authority = this.#options.peer?.()
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null
    const current = () => !this.#closed && this.#options.account() === account && !this.#options.removed(device)
    if (!authority || !account || !current() || request.scope.runtimeId !== this.runtimeId ||
        this.#pending.size >= 4 || this.#connections.size >= DIRECT_CONNECTIONS_MOST) return null
    return answerPeer(authority, account, device, request, expiresAt, current, this.#pending, (socket, grant) => {
      if (this.#connections.size >= DIRECT_CONNECTIONS_MOST) return false
      this.#readings.accepted++
      // Only the authenticated signaling call establishes identity. The peer never receives a bearer token.
      this.#serve(socket, { userId: account, deviceId: device, expiresAt: grant.expiresAt / 1000 }, true, LIVE_FORM, true, grant)
      return true
    }).catch(() => null)
  }

  /** An HTTP upgrade on any of the device's direct listeners: taken as the runtime's client connection, or turned away. */
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const refuse = (status: 401 | 403 | 404 | 503, why: string) => {
      this.#readings.refused += 1
      this.#log.info("turned a connection away", { stage: "connect", route: "direct", status, outcome: "refused", reason: why })
      socket.end(`HTTP/1.1 ${status} ${STATUS_WORDS[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    }
    if (this.#closed) return refuse(503, "closing")
    const url = new URL(request.url ?? "/", "https://direct")
    const tunnel = this.#options.ports !== undefined && url.pathname === portTunnelPath(this.#options.runtimeId)
    if (!tunnel && url.pathname !== `/v1/runtimes/${encodeURIComponent(this.#options.runtimeId)}/clients`) return refuse(404, "wrong-route")
    const token = offeredCredential(request.headers["sec-websocket-protocol"])
    if (!token) return refuse(401, "missing-credential")
    if (this.#connections.size >= DIRECT_CONNECTIONS_MOST) return refuse(503, "capacity")
    void this.#options.verify(token).then((principal) => {
      if (principal.userId !== this.#options.account()) return refuse(403, "account-mismatch")
      if (this.#options.removed(principal.deviceId)) return refuse(403, "removed")
      this.#readings.accepted += 1
      this.#wss.handleUpgrade(request, socket, head, (ws) => (tunnel ? this.#serveTunnel(ws, principal) : this.#serve(ws, principal, declaredEphemeral(url), saidLiveForm(url.searchParams.get(LIVE_FORM_PARAM)), declaredNumbered(url))))
    }, (error) => refuse(401, error instanceof ConnectionTokenError ? error.reason : "unverified"))
  }

  /**
   * A device removed from the account: each of its connections is told so and closed now, as the gateway closes its
   * own, rather than when its token runs out. `removed` refuses it from then on.
   */
  revoke(deviceId: string): number {
    this.#options.peer?.()?.readers.invalidate(deviceId)
    for (const [socket, device] of this.#pending) if (device === deviceId) socket.close()
    let ended = 0
    for (const connection of this.#connections) {
      if (connection.principal.deviceId !== deviceId) continue
      this.#send(connection, { type: "closing", problem: problem("forbidden", "This device was removed", crypto.randomUUID(), "not-applied", { status: 403 }) })
      this.#end(connection, CLOSE_CODES.credentialRevoked, "device removed")
      ended += 1
    }
    return ended
  }

  /** Ends every connection, saying why first: their clients go on through the gateway. */
  close(): void {
    this.#closed = true
    this.#options.peer?.()?.readers.invalidate()
    for (const socket of this.#pending.keys()) socket.close()
    clearInterval(this.#sharedCheck)
    for (const connection of this.#connections) this.#end(connection, 1001, "the device stopped its direct route")
    this.#wss.close()
  }

  #serve(socket: WebSocket | PeerSocket, principal: Connection["principal"], ephemeral: boolean, form: LiveForm, numbered: boolean, grant?: PeerGrant): void {
    const connection: Connection = { socket, grant, principal, ephemeral, form, numbered, expiry: undefined, conversations: new Set(), media: new Map(), opened: performance.now() }
    this.#connections.add(connection)
    this.#expireAt(connection)
    this.#log.info("a device connected directly", { stage: "connect", route: "direct", outcome: "ok", connections: this.#connections.size })
    if (socket instanceof PeerSocket) {
      socket.addEventListener("message", ({ data }) => {
        if (this.#valid(connection)) void this.#frame(connection, data)
      })
      socket.addEventListener("close", () => this.#forget(connection, { by: "client", code: 1000 }))
      return
    }
    socket.on("message", (data, binary) => {
      if (binary) return this.#end(connection, 1003, "frames are text")
      const text = String(data)
      if (text === PING) return this.#sendText(connection, PONG)
      void this.#frame(connection, text)
    })
    socket.on("close", (code) => this.#forget(connection, { by: "client", code }))
    socket.on("error", () => this.#forget(connection, { by: "client", code: 1006 }))
  }

  /**
   * A port tunnel (`port-tunnel.ts`): its binary messages are its streams' frames, each opened only to a port this
   * device's Threads share; its text messages renew its token. It lasts as the token does, as any connection here.
   */
  #serveTunnel(socket: WebSocket, principal: ConnectionPrincipal): void {
    const ports = this.#options.ports!
    const tunnel = new TunnelMux((frame) => {
      if (socket.readyState !== socket.OPEN) return false
      socket.send(frame, { binary: true })
      return true
    }, ports.open)
    const connection: Connection = { socket, principal, ephemeral: true, form: COMPACT_LIVE_FORM, numbered: false, expiry: undefined, conversations: new Set(), media: new Map(), tunnel, opened: performance.now() }
    this.#connections.add(connection)
    this.#expireAt(connection)
    this.#watchShared()
    this.#log.info("a device opened a port tunnel", { stage: "connect", route: "direct", outcome: "ok", connections: this.#connections.size })
    socket.on("message", (data, binary) => {
      if (!binary) {
        const text = String(data)
        if (text === PING) return this.#sendText(connection, PONG)
        let frame
        try {
          frame = decodeClientFrame(text)
        } catch {
          return this.#end(connection, 1003, "unreadable")
        }
        if (frame.type === "renew") return void this.#renew(connection, frame.token)
        if (frame.type === "ping") return this.#sendText(connection, PONG)
        return this.#end(connection, 1003, "a tunnel carries only its streams")
      }
      try {
        tunnel.receive(bytesOf(data))
      } catch (error) {
        if (!(error instanceof WireError)) throw error
        this.#end(connection, 1003, "not a tunnel frame")
      }
    })
    socket.on("close", (code) => this.#forget(connection, { by: "client", code }))
    socket.on("error", () => this.#forget(connection, { by: "client", code: 1006 }))
  }

  /** While any tunnel carries a stream, a port no Thread shares any more has its streams closed. */
  #watchShared(): void {
    if (this.#sharedCheck) return
    this.#sharedCheck = setInterval(() => void this.#checkShared(), SHARED_CHECK_MS)
    this.#sharedCheck.unref()
  }

  async #checkShared(): Promise<void> {
    const tunnels = [...this.#connections].flatMap((connection) => (connection.tunnel ? [connection.tunnel] : []))
    if (!tunnels.length) {
      clearInterval(this.#sharedCheck)
      this.#sharedCheck = undefined
      return
    }
    if (!tunnels.some((tunnel) => tunnel.streams)) return
    const shared = await this.#options.ports!.shared().catch(() => undefined)
    if (!shared) return
    for (const tunnel of tunnels)
      for (const port of tunnel.ports()) {
        if (shared.has(port)) continue
        const ended = tunnel.endPort(port, "The Thread stopped sharing this port")
        this.#log.info("closed a port that isn't shared any more", { stage: "tunnel", route: "direct", outcome: "closed", port, ended })
      }
  }

  async #frame(connection: Connection, text: string): Promise<void> {
    let frame
    try {
      frame = decodeClientFrame(text)
    } catch (error) {
      if (!(error instanceof WireError)) throw error
      return this.#send(connection, answerUnreadable(text, error.message))
    }
    const grant = connection.grant
    if (grant && !(frame.type === "ping" ||
        (frame.type === "call" && peerReads(grant.scope, frame.operation)) ||
        ((frame.type === "subscribe" || frame.type === "unsubscribe") && frame.stream === sessionStream(this.runtimeId, grant.scope.conversation))))
      return this.#end(connection, 1008, "outside reading grant")
    switch (frame.type) {
      case "ping":
        return this.#sendText(connection, PONG)
      case "renew":
        return this.#renew(connection, frame.token)
      case "call":
        return this.#call(connection, frame.operation)
      case "subscribe": {
        const conversation = streamConversation(frame.stream)
        if (!conversation || conversation.runtimeId !== this.#options.runtimeId)
          return this.#send(connection, { type: "refused", stream: frame.stream, problem: problem("not-found", "This route carries only this device's conversations", crypto.randomUUID(), "not-applied", { status: 404 }) })
        connection.conversations.add(conversation.conversation)
        for (const opening of this.watchers.watch(conversation.conversation, connection, frame.after)) this.#send(connection, opening)
        return
      }
      case "unsubscribe": {
        const conversation = streamConversation(frame.stream)
        if (!conversation) return
        connection.conversations.delete(conversation.conversation)
        this.watchers.unwatch(conversation.conversation, connection)
        return
      }
      case "media-watch":
        return this.#watchMedia(connection, frame.stream, frame.request)
      case "media-ack": {
        const served = connection.media.get(frame.stream)
        if (served) this.#options.media?.acked(served, frame.received)
        return
      }
      case "media-unwatch":
        return this.#unwatchMedia(connection, frame.stream)
      case "ssh-open":
        return this.#send(connection, { type: "media-ended", stream: frame.stream, problem: problem("unavailable", "Opened through the gateway, not a direct route", crypto.randomUUID(), "not-applied", { status: 503 }) })
    }
  }

  /**
   * A device's own stream (`RuntimeMediaWatchRequest`), watched by this connection, or watched again with a new request.
   * Its messages go out as binary, in the media format, under the name the client gave it.
   */
  #watchMedia(connection: Connection, stream: MediaStreamId, request: Payload): void {
    const media = this.#options.media
    if (!media) return this.#send(connection, { type: "media-ended", stream, problem: problem("not-found", "This device serves no live stream", crypto.randomUUID(), "not-applied", { status: 404 }) })
    let served = connection.media.get(stream)
    if (!served) {
      served = crypto.randomUUID().replaceAll("-", "")
      connection.media.set(stream, served)
    }
    const own = served
    const current = () => this.#connections.has(connection) && connection.media.get(stream) === own
    media.watch(own, request, {
      send: (data) => {
        const socket = connection.socket
        if (socket instanceof PeerSocket || !current() || socket.readyState !== socket.OPEN) return false
        if (socket.bufferedAmount > BUFFERED_MOST) {
          this.#end(connection, 1013, "too slow")
          return false
        }
        socket.send(encodeMediaMessage(stream, data))
        return true
      },
      end: (why?: Problem) => {
        if (!current()) return
        connection.media.delete(stream)
        this.#send(connection, { type: "media-ended", stream, ...(why && { problem: why }) })
      },
    }, connection.principal.deviceId)
  }

  #unwatchMedia(connection: Connection, stream: MediaStreamId): void {
    const served = connection.media.get(stream)
    if (!served) return
    connection.media.delete(stream)
    this.#options.media?.unwatched(served)
  }

  async #call(connection: Connection, operation: Operation): Promise<void> {
    const refuse = (made: ReturnType<typeof problem>) => {
      const reply: Reply = { v: PROTOCOL_VERSION, id: operation.id, ok: false, problem: made }
      this.#log.warn("refused operation", { ...operationFields(operation), route: "direct", stage: "receive", ...replyFields(reply) })
      this.#send(connection, { type: "reply", reply })
    }
    if (operation.target.kind !== "runtime" || operation.target.runtimeId !== this.#options.runtimeId)
      return refuse(problem("bad-request", `This connection is for runtime ${this.#options.runtimeId}`, operation.correlationId, "not-applied", { status: 400 }))
    // As the gateway holds it: a connection acts only as its own device, never as a runtime or the gateway itself.
    if (operation.actor.kind !== "client" || operation.actor.deviceId !== connection.principal.deviceId)
      return refuse(problem("forbidden", "A connection acts only for its own device", operation.correlationId, "not-applied", { status: 403 }))
    if (operation.op === "host.direct-peer")
      return refuse(problem("forbidden", "Only the gateway can signal a peer", operation.correlationId, "not-applied", { status: 403 }))
    this.#readings.calls += 1
    const reply = await this.#options.handle(operation, connection.grant?.current)
    this.#send(connection, { type: "reply", reply })
  }

  async #renew(connection: Connection, token: string): Promise<void> {
    try {
      const principal = await this.#options.verify(token)
      const was = connection.principal
      if (principal.userId !== was.userId || principal.deviceId !== was.deviceId) throw new ConnectionTokenError("invalid", "A renewal speaks for someone else")
      if (this.#options.removed(principal.deviceId)) throw new ConnectionTokenError("invalid", "A removed device's renewal")
      connection.principal = principal
      this.#expireAt(connection)
      this.#send(connection, { type: "renewed", expiresAt: principal.expiresAt })
    } catch {
      this.#log.warn("a renewal was refused", { stage: "renew", route: "direct", outcome: "refused" })
      this.#closing(connection)
    }
  }

  /** The token runs out: the connection ends then unless renewed, saying why first, as the gateway does. */
  #expireAt(connection: Connection): void {
    clearTimeout(connection.expiry)
    const ms = Math.max(0, connection.principal.expiresAt * 1000 - (this.#options.now ?? Date.now)())
    connection.expiry = setTimeout(() => this.#closing(connection), Math.min(ms, 2 ** 31 - 1))
    connection.expiry.unref()
  }

  #closing(connection: Connection): void {
    this.#send(connection, { type: "closing", problem: problem("unauthorized", "The connection's token ran out", crypto.randomUUID(), "not-applied", { status: 401 }) })
    this.#end(connection, CLOSE_CODES.credentialExpired, "token expired")
  }

  #end(connection: Connection, code: number, reason: string): void {
    // How much was waiting to go when this device ended it: a client too slow to follow ends with more than it can take.
    const buffered = connection.socket.bufferedAmount
    try {
      if (connection.socket instanceof PeerSocket) connection.socket.close()
      else connection.socket.close(code, reason)
    } catch {
      if (!(connection.socket instanceof PeerSocket)) connection.socket.terminate()
    }
    this.#forget(connection, { by: "device", code, reason }, buffered)
  }

  #forget(connection: Connection, ending: Ending, buffered?: number): void {
    if (!this.#connections.delete(connection)) return
    clearTimeout(connection.expiry)
    if (connection.tunnel) {
      const reading = connection.tunnel.readings()
      this.#tunnelled.opened += reading.opened
      this.#tunnelled.refused += reading.refused
      this.#tunnelled.up += reading.up
      this.#tunnelled.down += reading.down
      connection.tunnel.close()
    }
    for (const conversation of connection.conversations) this.watchers.unwatch(conversation, connection)
    for (const stream of connection.media.keys()) this.#unwatchMedia(connection, stream)
    // Who ended it and why: the device (a client too slow, a token run out) or its client, by the code it closed with.
    this.#log.info("a direct connection ended", { stage: "connect", route: "direct", outcome: "closed", connections: this.#connections.size,
      by: ending.by, code: ending.code, ...ending.by === "device" && { reason: ending.reason.replaceAll(" ", "-") },
      ageMs: Math.round(performance.now() - connection.opened), ...buffered !== undefined && { buffered } })
  }

  #send(connection: Connection, frame: GatewayClientFrame): void {
    this.#sendText(connection, encodeGatewayClientFrame(frame))
  }

  #valid(connection: Connection): boolean {
    if (!this.#connections.has(connection)) return false
    if (!connection.grant || (connection.grant.current() && connection.principal.expiresAt * 1000 > (this.#options.now ?? Date.now)())) return true
    this.#end(connection, 1008, "reading ended")
    return false
  }

  #sendText(connection: Connection, text: string): void {
    const socket = connection.socket
    if (socket.readyState !== 1 || !this.#valid(connection)) return
    if (socket.bufferedAmount > BUFFERED_MOST) return this.#end(connection, 1013, "too slow")
    socket.send(text)
  }

  /** Sends to one watcher, one of this server's connections; passing state only to one that said it reads it. */
  #deliver(watcher: Connection, frame: GatewayClientFrame, ephemeral = false): void {
    if (!this.#connections.has(watcher) || (ephemeral && !watcher.ephemeral)) return
    this.#send(watcher, frame)
  }
}

const STATUS_WORDS = { 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 503: "Service Unavailable" } as const

/**
 * What the host's Session publisher sends a direct watcher (`SessionPublisher.direct`): whether anyone here watches a
 * conversation, and each of its updates and passing states. The publisher numbers each update (`n`) once, for the
 * gateway and here alike, and keeps the last few for both.
 */
export interface DirectSink {
  watches(conversation: string): boolean
  /** Where the updates its watchers resume from are kept: the publisher's own (`KeptUpdates`). */
  from(source: DirectSource | undefined): void
  /**
   * `compact`: the update in the compact live form, where it has one; `rostered`, in the rosters' form, where its roster
   * goes as what changed; `patched`, in the page patches' form, where its history page does. Each goes so to watchers
   * that all read it. The line written, in the newest form they all read (or the last to leave, while it lingers), or
   * none where it isn't watched here.
   */
  live(conversation: string, text: string, options: LiveForms): WrittenLine | undefined
  ephemeral(conversation: string, text: string): void
}

/** A conversation's watchers here, and the newest form they all read, kept from the last to leave while it lingers. */
type Watched<W> = { watchers: Set<W>; linger: ReturnType<typeof setTimeout> | undefined; reads: LiveForm }

/**
 * What a device's direct watchers resume from: its owner's numbering of each conversation's updates and the last few of
 * each, kept for both routes alike (`KeptUpdates`, which the host's Session publisher holds).
 */
export type DirectSource = Pick<KeptUpdates, "head" | "open" | "since"> & {
  /** No direct watcher has `conversation` any more, its linger over: what's kept of it for them may go. */
  unwatched(conversation: string): void
}

/** A source that has nothing: the numbering starts at 0 and no watcher is resumed, until the publisher gives its own. */
const NO_SOURCE: DirectSource = { head: () => 0, open: () => 0, since: (_conversation, after) => (after === 0 ? [] : undefined), unwatched: () => {} }

/**
 * The most a direct tail answer carries, in UTF-8 bytes as encoded: a quarter below the 1 MiB a gateway message may
 * carry, which leaves the reply's envelope room. A tail that would weigh more is read again instead: one kept update
 * can be 768 KiB.
 */
export const DIRECT_TAIL_BYTES = 768 * 1024

/** An update's number on its runtime, its trace, and the forms it has besides whole. */
type LiveForms = LiveLines & { n: number; correlationId?: string }

/** How a direct watcher reads: the live form it reads, and whether it reads the owner's numbers (`NUMBERED_PARAM`). */
export type DirectReader = { form: LiveForm; numbered: boolean }

/**
 * Each conversation watched directly, numbered by its owner's numbers (`DIRECT_SEQ_BASE + n`, so a direct number is
 * always above a gateway's) and resumed from what the owner keeps of it (`DirectSource`), the same updates its gateway
 * watchers are resent from. A follower is resumed at the last number it had, however long it was away and whichever
 * route brought it. A conversation stays watched `LINGER_MS` after its last watcher leaves, so what goes by meanwhile
 * is kept for one whose connection dropped.
 */
export class DirectWatchers<W> implements DirectSink {
  readonly #log = new OperationLog("direct")
  readonly #runtimeId: string
  readonly #now: () => number
  readonly #watched = new Map<string, Watched<W>>()
  readonly #deliver: (watcher: W, frame: GatewayClientFrame, ephemeral?: boolean) => void
  readonly #readerOf: (watcher: W) => DirectReader
  #source: DirectSource = NO_SOURCE
  #updates = 0

  /** `deliver`: where each watcher's frames go, and whether it's passing state. `readerOf`: how a watcher reads. */
  constructor(runtimeId: string, deliver: (watcher: W, frame: GatewayClientFrame, ephemeral?: boolean) => void, readerOf: (watcher: W) => DirectReader, now: () => number = Date.now) {
    this.#runtimeId = runtimeId
    this.#deliver = deliver
    this.#readerOf = readerOf
    this.#now = now
  }

  /** `watched` counts a conversation through its linger, `watching` only while a watcher has it. */
  readings() {
    let watching = 0
    for (const watched of this.#watched.values()) if (watched.watchers.size) watching += 1
    return { watched: this.#watched.size, watching, updates: this.#updates }
  }

  from(source: DirectSource | undefined): void {
    this.#source = source ?? NO_SOURCE
  }

  watches(conversation: string): boolean {
    return this.#watched.has(conversation)
  }

  /**
   * A watcher subscribes after `after`: the frames its subscription opens with. The `head` notice, then the updates
   * after `after` (none for a new watcher, 0), or the `reread` notice alone when they're not all kept.
   */
  watch(conversation: string, watcher: W, after: number): GatewayClientFrame[] {
    let watched = this.#watched.get(conversation)
    if (!watched) {
      watched = { watchers: new Set(), linger: undefined, reads: LIVE_FORM }
      this.#watched.set(conversation, watched)
      this.#log.info("a conversation is watched directly", { route: "direct", stage: "watch", outcome: "opened" })
    }
    const lingered = watched.linger !== undefined
    clearTimeout(watched.linger)
    watched.linger = undefined
    watched.watchers.add(watcher)
    watched.reads = this.#reads(watched)
    const stream = sessionStream(this.#runtimeId, conversation)
    const at = new Date(this.#now()).toISOString()
    const reader = this.#readerOf(watcher)
    const headN = this.#source.open(conversation)
    const head = DIRECT_SEQ_BASE + headN
    const updates = after === 0 ? [] : after > DIRECT_SEQ_BASE ? this.#source.since(conversation, after - DIRECT_SEQ_BASE, reader.form) : undefined
    const notice = streamNoticeText({ streamNotice: updates ? "head" : "reread", head, ...(reader.numbered && headN > 0 && { n: headN }) })
    // Each watcher's place and what it was told, so a reread after a route move can be put in order with the watcher's.
    this.#log.info("a watcher joined a conversation watched directly", { route: "direct", stage: "watch", outcome: "joined", reason: after === 0 ? "new" : updates ? "resumed" : "reread",
      after, head, updates: updates?.length ?? 0, watchers: watched.watchers.size, lingered: lingered ? 1 : 0 })
    const frame = (seq: number, text: string, n?: number, correlationId?: string): GatewayClientFrame =>
      ({ type: "event", event: { v: PROTOCOL_VERSION, stream, seq, at, ...(correlationId && { correlationId }), ...(n !== undefined && reader.numbered && { n }), event: Payload.encoded(text) } })
    return [frame(head, notice), ...(updates ?? []).map((update) => frame(DIRECT_SEQ_BASE + update.n, update.line, update.n, update.correlationId))]
  }

  /**
   * A watcher that left the direct route for the gateway asks, through the gateway, what it missed here after `after`
   * (`mako:direct-tail`): the lines a reader of `reads` is sent, and the number of the last; undefined when they're not
   * all kept, or `after` is no number of this route's.
   */
  tail(conversation: string, after: number, reads: LiveForm): DirectTail | undefined {
    const updates = after > DIRECT_SEQ_BASE ? this.#source.since(conversation, after - DIRECT_SEQ_BASE, reads) : undefined
    if (!updates) return undefined
    const tail = { head: updates.length ? DIRECT_SEQ_BASE + updates.at(-1)!.n : after, lines: updates.map((update) => update.line) }
    // Its lines are escaped again in the call's answer, and that again in the frame around it.
    return fitsBytes(JSON.stringify(JSON.stringify(tail)), DIRECT_TAIL_BYTES) ? tail : undefined
  }

  unwatch(conversation: string, watcher: W): void {
    const watched = this.#watched.get(conversation)
    if (!watched?.watchers.has(watcher)) return
    watched.watchers.delete(watcher)
    if (watched.watchers.size) watched.reads = this.#reads(watched)
    const head = DIRECT_SEQ_BASE + this.#source.head(conversation)
    this.#log.info("a watcher left a conversation watched directly", { route: "direct", stage: "watch", outcome: "left", head, watchers: watched.watchers.size })
    if (watched.watchers.size) return
    watched.linger = setTimeout(() => {
      if (this.#watched.get(conversation) !== watched || watched.watchers.size) return
      this.#watched.delete(conversation)
      this.#source.unwatched(conversation)
      this.#log.info("a conversation watched directly went, its linger over", { route: "direct", stage: "watch", outcome: "closed", head: DIRECT_SEQ_BASE + this.#source.head(conversation) })
    }, LINGER_MS)
    watched.linger.unref()
  }

  live(conversation: string, text: string, options: LiveForms): WrittenLine | undefined {
    const watched = this.#watched.get(conversation)
    if (!watched) return undefined
    // In the newest form every watcher reads, as the gateway asks its runtime.
    const written = writtenFor(text, options, watched.reads)
    if (!watched.watchers.size) return written
    this.#updates += 1
    const stream = sessionStream(this.#runtimeId, conversation)
    const at = new Date(this.#now()).toISOString()
    for (const watcher of watched.watchers)
      this.#deliver(watcher, { type: "event", event: { v: PROTOCOL_VERSION, stream, seq: DIRECT_SEQ_BASE + options.n, at, ...(options.correlationId && { correlationId: options.correlationId }),
        ...(this.#readerOf(watcher).numbered && { n: options.n }), event: Payload.encoded(written.line) } })
    return written
  }

  /** The newest form every one of `watched`'s watchers reads. */
  #reads(watched: Watched<W>): LiveForm {
    return readersForm([...watched.watchers].map((watcher) => this.#readerOf(watcher).form)).form
  }

  ephemeral(conversation: string, text: string): void {
    const watched = this.#watched.get(conversation)
    if (!watched) return
    const sent: GatewayClientFrame = { type: "ephemeral", event: { v: PROTOCOL_VERSION, stream: sessionStream(this.#runtimeId, conversation), at: new Date(this.#now()).toISOString(), event: Payload.encoded(text) } }
    for (const watcher of watched.watchers) this.#deliver(watcher, sent, true)
  }

  close(): void {
    for (const [id, watched] of this.#watched) {
      clearTimeout(watched.linger)
      this.#watched.delete(id)
    }
  }
}

/** A binary message as one view of its bytes, however `ws` handed it over. */
function bytesOf(data: RawData): Uint8Array {
  if (Array.isArray(data)) return Buffer.concat(data)
  return data instanceof ArrayBuffer ? new Uint8Array(data) : data
}
