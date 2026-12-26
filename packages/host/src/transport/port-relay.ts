import type { RawData, WebSocket } from "ws"
import { stoppingSignal } from "../base/host-stopping.js"
import {
  decodePortSocketMessage,
  encodePortHead,
  encodePortSocketMessage,
  MEDIA_MESSAGE_LIMIT,
  PORT_SOCKET_WINDOW_BYTES,
  problem,
  type MediaSender,
  type MediaStreamId,
  type PortHandler,
  type PortRequest,
  type PortSocketRequest,
} from "@mako/protocol"
import { hostLog, hostWarn } from "../base/host-log.js"
import { errorMessage } from "../base/error-message.js"

/** At most this much of an answer is in flight unacknowledged: a slow phone slows the Mac's reading of it. */
const WINDOW_BYTES = 2 * 1024 * 1024
/** A body crosses in messages this big at most, well inside a media message's limit. */
const CHUNK_BYTES = 256 * 1024
/**
 * Headers that belong to one hop, not the request: never passed on. The body arrives decoded (Node's fetch takes the
 * app's compression off), so its encoding and length go too, and the gateway's answer gets its own.
 */
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer", "host", "content-length", "content-encoding"])

type Serving = { abort: AbortController; sent: number; acked: number; wake: (() => void) | undefined }
/** A phone's WebSocket to an app here: the app's side of it, and what went each way. */
type Socketed = { socket: WebSocket | undefined; sender: MediaSender; sent: number; acked: number; up: number; correlationId: string; started: number; ended: boolean }

/** A WebSocket's own handshake headers: the socket made here makes its own. */
const HANDSHAKE = new Set(["sec-websocket-key", "sec-websocket-version", "sec-websocket-extensions", "sec-websocket-protocol", "sec-websocket-accept"])
/** A stream name and its header fit in what a media message holds beside the message itself. */
const SOCKET_MESSAGE_BYTES = MEDIA_MESSAGE_LIMIT - 128

/** The only files the link reads: a signed URL's path, `mako-file://asset/…` as the gateway sends it. */
const SIGNED_FILE_PREFIX = "/file/asset/"

/**
 * Requests to the apps this host's Threads run, and for the files it signed, from the account's other devices through
 * the host's own link (`ports.ts` in `@mako/protocol`): how a phone opens the website a Thread serves on a Mac or a
 * cloud machine, and the screenshots and recordings its transcript shows, with no tunnel and nothing listening on the
 * Mac's network. Only a port one of its Threads' apps serves on is reached, on the loopback, and only a file whose
 * signed URL this host issued; nothing else on the computer is. The answer goes back as its head, then its body in
 * pieces, paced by what the gateway has passed on, and stops when the phone goes away. Whatever goes wrong, the stream
 * ends: with a problem when nothing was answered.
 */
export class PortRelay implements PortHandler {
  readonly #allowed: () => Promise<ReadonlySet<number>>
  readonly #signedFiles: ((request: Request) => Promise<Response>) | undefined
  readonly #webSockets: () => Promise<{ WebSocket: typeof WebSocket }>
  readonly #serving = new Map<MediaStreamId, Serving>()
  readonly #sockets = new Map<MediaStreamId, Socketed>()

  /**
   * `allowed`: the ports this host's Threads' apps serve on now. `signedFiles`: `readSignedFile`, which serves only a
   * URL its host signed for one file (`mako-file://asset/…`), never the window's reader, which also opens any path in
   * a workspace. The relay itself passes on nothing but `/file/asset/…` too. `webSockets`: `ws`, loaded for the first
   * phone's WebSocket (`heavy.ws`). It's given rather than imported here: this module is in the transport barrel, which
   * the update's startup probe bundles, and the host's lazy packages would bring their native addons into that bundle.
   */
  constructor(options: { allowed: () => Promise<ReadonlySet<number>>; signedFiles: ((request: Request) => Promise<Response>) | undefined; webSockets: () => Promise<{ WebSocket: typeof WebSocket }> }) {
    this.#allowed = options.allowed
    this.#signedFiles = options.signedFiles
    this.#webSockets = options.webSockets
  }

  open(stream: MediaStreamId, request: PortRequest, sender: MediaSender): void {
    this.closed(stream)
    const serving: Serving = { abort: new AbortController(), sent: 0, acked: 0, wake: undefined }
    this.#serving.set(stream, serving)
    void this.#answer(request, sender, serving).finally(() => {
      if (this.#serving.get(stream) === serving) this.#serving.delete(stream)
    })
  }

  /**
   * A phone's WebSocket to an app's port: opened on the loopback, only to a shared port, its head said once it opened,
   * then each of the app's messages sent whole, at most a window ahead of what the gateway passed on.
   */
  socket(stream: MediaStreamId, request: PortSocketRequest, sender: MediaSender): void {
    this.closed(stream)
    const socketed: Socketed = { socket: undefined, sender, sent: 0, acked: 0, up: 0, correlationId: crypto.randomUUID(), started: performance.now(), ended: false }
    this.#sockets.set(stream, socketed)
    void this.#connect(stream, request, socketed).catch((error) => this.#endSocket(stream, socketed, problem("unavailable", `The app on port ${request.port} didn't take a WebSocket`, socketed.correlationId, "not-applied", { status: 502, detail: errorMessage({ error }) })))
  }

  message(stream: MediaStreamId, data: Uint8Array): void {
    const socketed = this.#sockets.get(stream)
    if (!socketed?.socket || socketed.ended) return
    const message = decodePortSocketMessage(data)
    socketed.up += message.data.byteLength
    socketed.socket.send(message.data, { binary: !message.text })
  }

  acked(stream: MediaStreamId, received: number): void {
    const socketed = this.#sockets.get(stream)
    if (socketed) {
      socketed.acked = Math.max(socketed.acked, received)
      if (socketed.socket?.isPaused && socketed.sent - socketed.acked <= PORT_SOCKET_WINDOW_BYTES) socketed.socket.resume()
      return
    }
    const serving = this.#serving.get(stream)
    if (!serving) return
    serving.acked = Math.max(serving.acked, received)
    serving.wake?.()
  }

  closed(stream: MediaStreamId): void {
    const socketed = this.#sockets.get(stream)
    if (socketed) {
      this.#sockets.delete(stream)
      socketed.ended = true
      socketed.socket?.close(1000)
      this.#logSocket(stream, socketed, "the phone closed it")
      return
    }
    const serving = this.#serving.get(stream)
    if (!serving) return
    this.#serving.delete(stream)
    serving.abort.abort()
    serving.wake?.()
  }

  /**
   * Answers one request, and always ends its stream: a request or an answer the link can't carry (a header no fetch
   * takes, a head past the protocol's limits), or an app that failed mid-answer, ends it with a problem rather than
   * leaving the phone waiting and the rejection loose in the host.
   */
  async #answer(request: PortRequest, sender: MediaSender, serving: Serving): Promise<void> {
    const correlationId = crypto.randomUUID()
    const what = request.to.kind === "files" ? "its files" : `port ${request.to.port}`
    try {
      await this.#serve(request, sender, serving, correlationId, what)
    } catch (error) {
      if (serving.abort.signal.aborted) return
      const detail = error instanceof Error ? error.message : String(error)
      hostWarn("gateway", "a port request failed", { to: what, correlationId, error: detail })
      sender.end(problem("unavailable", `The answer from ${what} couldn't be passed on`, correlationId, "unknown", { status: 502, detail }))
    }
  }

  async #serve(request: PortRequest, sender: MediaSender, serving: Serving, correlationId: string, what: string): Promise<void> {
    const started = performance.now()
    const headers = new Headers()
    for (const [name, value] of request.headers) if (!HOP_BY_HOP.has(name.toLowerCase())) headers.append(name, value)
    let response: Response
    try {
      if (request.to.kind === "files") {
        if (!this.#signedFiles || request.method !== "GET" || !request.path.startsWith(SIGNED_FILE_PREFIX))
          return sender.end(problem("not-found", "No such file here", correlationId, "not-applied", { status: 404 }))
        response = await this.#signedFiles(new Request(`mako-file://${request.path.slice("/file/".length)}`, { headers, signal: serving.abort.signal }))
      } else {
        if (!(await this.#shared(correlationId)).has(request.to.port))
          return sender.end(problem("not-found", "No Thread's app serves that port here", correlationId, "not-applied", { status: 404 }))
        const init: RequestInit = { method: request.method, headers, redirect: "manual", signal: serving.abort.signal }
        if (request.body !== undefined) init.body = Buffer.from(request.body, "base64")
        // On this computer, where hostFetch's sealed check never applies.
        response = await fetch(`http://127.0.0.1:${request.to.port}${request.path}`, { ...init, signal: stoppingSignal(serving.abort.signal) })
      }
    } catch (error) {
      if (serving.abort.signal.aborted) return
      hostWarn("gateway", "a port request wasn't answered", { to: what, correlationId, error: error instanceof Error ? error.message : String(error) })
      return sender.end(problem("unavailable", `The app on ${what} didn't answer`, correlationId, "not-applied", { status: 502 }))
    }
    const answered = [...response.headers].filter(([name]) => !HOP_BY_HOP.has(name.toLowerCase()))
    let head: Uint8Array
    try {
      head = encodePortHead({ status: response.status, headers: answered })
    } catch (error) {
      void response.body?.cancel().catch(() => undefined)
      throw error
    }
    if (!sender.send(head)) return
    if (response.body)
      for await (const chunk of response.body) {
        for (let at = 0; at < chunk.byteLength; at += CHUNK_BYTES) {
          const piece = chunk.subarray(at, at + CHUNK_BYTES)
          while (serving.sent - serving.acked > WINDOW_BYTES && !serving.abort.signal.aborted) await new Promise<void>((resolve) => (serving.wake = resolve))
          serving.wake = undefined
          if (serving.abort.signal.aborted || !sender.send(piece)) return
          serving.sent += piece.byteLength
        }
      }
    sender.end()
    const ms = Math.round(performance.now() - started)
    // Every answer that failed or was slow is logged; a page's thirty quick assets aren't.
    if (response.status >= 400 || ms >= 1_000) hostLog("gateway", "a port request answered", { to: what, status: response.status, bytes: serving.sent, ms })
  }

  /** The ports shared now; none when they can't be read, which the log says, since every port is then refused. */
  async #shared(correlationId: string): Promise<ReadonlySet<number>> {
    try {
      return await this.#allowed()
    } catch (error) {
      hostWarn("gateway", "the shared ports couldn't be read for a port request", { correlationId, error: errorMessage({ error }) })
      return new Set()
    }
  }

  async #connect(stream: MediaStreamId, request: PortSocketRequest, socketed: Socketed): Promise<void> {
    const { correlationId, sender } = socketed
    if (!(await this.#shared(correlationId)).has(request.port))
      return this.#endSocket(stream, socketed, problem("not-found", "No Thread's app serves that port here", correlationId, "not-applied", { status: 404 }))
    const { WebSocket: WebSocketClient } = await this.#webSockets()
    if (socketed.ended) return
    const headers: Record<string, string> = {}
    for (const [name, value] of request.headers) if (!HOP_BY_HOP.has(name.toLowerCase()) && !HANDSHAKE.has(name.toLowerCase())) headers[name] = value
    // Compression is left to the hops that cross a network; this one is the loopback.
    const socket = new WebSocketClient(`ws://127.0.0.1:${request.port}${request.path}`, request.protocols, { headers, perMessageDeflate: false, handshakeTimeout: 10_000, maxPayload: SOCKET_MESSAGE_BYTES })
    socketed.socket = socket
    socket.once("open", () => {
      if (socketed.ended) return socket.close(1000)
      if (!sender.send(encodePortHead({ status: 101, headers: socket.protocol ? [["sec-websocket-protocol", socket.protocol]] : [] }))) return this.closed(stream)
      hostLog("gateway", "a port WebSocket opened", { port: request.port, correlationId, ms: Math.round(performance.now() - socketed.started) })
    })
    socket.on("message", (data: RawData, isBinary: boolean) => {
      if (socketed.ended) return
      const bytes = Array.isArray(data) ? Buffer.concat(data) : data instanceof ArrayBuffer ? new Uint8Array(data) : data
      if (!sender.send(encodePortSocketMessage({ text: !isBinary, data: bytes }))) return this.closed(stream)
      socketed.sent += bytes.byteLength + 1
      // The phone takes the app's messages at its own pace: the app is read no faster.
      if (socketed.sent - socketed.acked > PORT_SOCKET_WINDOW_BYTES) socket.pause()
    })
    socket.once("unexpected-response", (_request, response) => {
      response.resume()
      this.#endSocket(stream, socketed, problem("unavailable", `The app on port ${request.port} answered ${response.statusCode ?? "nothing"} to a WebSocket`, correlationId, "not-applied", { status: response.statusCode && response.statusCode >= 400 ? response.statusCode : 502 }))
    })
    socket.once("error", (error) => this.#endSocket(stream, socketed, problem("unavailable", `The WebSocket to port ${request.port} failed`, correlationId, "unknown", { status: 502, detail: error.message })))
    socket.once("close", (code) => this.#endSocket(stream, socketed, code === 1000 || code === 1001 || code === 1005 ? undefined : problem("unavailable", `The app closed its WebSocket (${code})`, correlationId, "unknown", { status: 502 })))
  }

  #endSocket(stream: MediaStreamId, socketed: Socketed, reason: ReturnType<typeof problem> | undefined): void {
    if (socketed.ended) return
    socketed.ended = true
    if (this.#sockets.get(stream) === socketed) this.#sockets.delete(stream)
    socketed.socket?.terminate()
    socketed.sender.end(reason)
    this.#logSocket(stream, socketed, reason ? reason.title : "the app closed it")
  }

  #logSocket(stream: MediaStreamId, socketed: Socketed, why: string): void {
    hostLog("gateway", "a port WebSocket ended", { stream, correlationId: socketed.correlationId, why, up: socketed.up, down: socketed.sent, ms: Math.round(performance.now() - socketed.started) })
  }
}
