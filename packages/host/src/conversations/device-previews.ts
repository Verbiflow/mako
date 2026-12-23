import { createServer as createHttpServer, request as httpRequest, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http"
import { request as httpsRequest } from "node:https"
import { createServer, type AddressInfo, type Server, type Socket } from "node:net"
import type { WebSocket, WebSocketServer } from "ws"
import { encodeClientFrame } from "@mako/protocol"
import { heavy } from "../base/heavy-packages.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { TunnelMux, type TunnelReadings } from "../transport/index.js"
import { HOP_BY_HOP, sendable } from "./cloud-previews.js"

/**
 * A Thread's app on another of the person's devices, served on this computer as a local Thread's is: each of its ports at
 * `<thread>.device.localhost:<port here>`, a name only this computer answers and whose cookies are its own. Each connection a
 * browser makes to it goes, as it is, through the device's port tunnel (`port-tunnel.ts` in `@mako/protocol`) when a
 * direct route reaches the device (its own network or the tailnet), so a page, a dev server's reload socket and a
 * stream behave as on that device. With no direct route, the connection is read here as HTTP and passed to the
 * gateway's preview of the port (`POST /v1/previews`), a WebSocket's upgrade included.
 */
type DevicePreviewsOptions = {
  /** A socket to the device's port tunnel on a direct route, or undefined while none reaches it. */
  tunnel(runtimeId: string): Promise<WebSocket | undefined>
  /** A connection token, to renew a tunnel's in its socket before the last one runs out. */
  token(): Promise<string | undefined>
  /** The gateway's address for the device's port, for when no direct route reaches it. */
  grant(deviceId: string, port: number): Promise<{ url: string; expiresAt: number }>
}

type Preview = { runtimeId: string; threadId: string; port: number; server: Server; address: { host: string; port: number } }
type Tunnel = { socket: WebSocket; mux: TunnelMux; timer: ReturnType<typeof setInterval>; idleSince: number | undefined }

/** A tunnel is opened within this long, or the connection goes through the gateway. */
const TUNNEL_OPEN_MS = 3_000
/** A tunnel renews its token this often: well inside a token's five minutes. */
const RENEW_MS = 60_000
/** A tunnel that has carried nothing for this long is closed; the next connection opens another. */
const TUNNEL_IDLE_MS = 2 * 60_000
/** A grant is used until this long before it ends. */
const GRANT_MARGIN_MS = 5 * 60_000

export type DevicePreviewReadings = { previews: number; tunnels: number; direct: number; relayed: number } & Omit<TunnelReadings, "streams">

export class DevicePreviews {
  readonly #options: DevicePreviewsOptions
  /** By `<thread>:<port>`, each its own local port, opened on first use. */
  readonly #open = new Map<string, Promise<Preview>>()
  /** By runtime: its tunnel, open or opening. */
  readonly #tunnels = new Map<string, Promise<Tunnel | undefined>>()
  /** By runtime: its tunnel once open, so only its own close forgets it. */
  readonly #live = new Map<string, Tunnel>()
  readonly #grants = new Map<string, { url: string; until: number }>()
  /** What each connection read as HTTP is for: its device and port. */
  readonly #relayed = new WeakMap<Socket, { runtimeId: string; port: number }>()
  readonly #counts = { direct: 0, relayed: 0, opened: 0, refused: 0, up: 0, down: 0 }
  #relay: { server: HttpServer; sockets: WebSocketServer } | undefined

  constructor(options: DevicePreviewsOptions) {
    this.#options = options
  }

  /** Where this computer serves a device Thread's port: a host and port for a window's link. Opened once; the same after. */
  async address(runtimeId: string, threadId: string, port: number): Promise<{ host: string; port: number }> {
    const key = `${threadId}:${port}`
    let opening = this.#open.get(key)
    if (!opening) {
      opening = this.#serve(runtimeId, threadId, port)
      this.#open.set(key, opening)
      opening.catch(() => this.#open.delete(key))
    }
    return (await opening).address
  }

  readings(): DevicePreviewReadings {
    return { previews: this.#open.size, tunnels: this.#tunnels.size, ...this.#counts }
  }

  /** Closes a Thread's previews, or all of them with every tunnel. */
  async close(threadId?: string): Promise<void> {
    const closing: Array<Promise<void>> = []
    for (const [key, opening] of this.#open) {
      if (threadId !== undefined && !key.startsWith(`${threadId}:`)) continue
      this.#open.delete(key)
      closing.push(opening.then((preview) => new Promise<void>((resolve) => preview.server.close(() => resolve()))).catch(() => undefined))
    }
    if (threadId === undefined) {
      for (const tunnel of this.#live.values()) tunnel.socket.close(1000, "closed")
      this.#live.clear()
      this.#tunnels.clear()
      this.#relay?.sockets.close()
      this.#relay?.server.close()
      this.#relay = undefined
    }
    await Promise.all(closing)
  }

  async #serve(runtimeId: string, threadId: string, port: number): Promise<Preview> {
    // Half-open both ways, as the tunnel carries a connection: a browser done writing still reads the answer.
    const server = createServer({ allowHalfOpen: true }, (socket) => void this.#connection(runtimeId, port, socket))
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => resolve())
    })
    // SAFETY: a server listening on a TCP port answers `address()` with its AddressInfo, never a pipe's name or null.
    const local = server.address() as AddressInfo
    hostLog("device-previews", "another device's Thread's port is served here", { runtimeId, threadId, port, local: local.port })
    return { runtimeId, threadId, port, server, address: { host: `${threadId}.device.localhost`, port: local.port } }
  }

  /** One browser connection: through the tunnel when a direct route reaches the device, else read as HTTP for the gateway. */
  async #connection(runtimeId: string, port: number, socket: Socket): Promise<void> {
    socket.on("error", () => socket.destroy())
    const tunnel = await this.#tunnel(runtimeId).catch(() => undefined)
    if (socket.destroyed) return
    if (tunnel) {
      this.#counts.direct += 1
      tunnel.idleSince = undefined
      return tunnel.mux.attach(socket, port)
    }
    this.#counts.relayed += 1
    this.#relayed.set(socket, { runtimeId, port })
    ;(await this.#relayServer()).emit("connection", socket)
  }

  #tunnel(runtimeId: string): Promise<Tunnel | undefined> {
    let opening = this.#tunnels.get(runtimeId)
    if (!opening) {
      opening = this.#openTunnel(runtimeId)
      this.#tunnels.set(runtimeId, opening)
      void opening.then((tunnel) => {
        if (!tunnel && this.#tunnels.get(runtimeId) === opening) this.#tunnels.delete(runtimeId)
      })
    }
    return opening
  }

  async #openTunnel(runtimeId: string): Promise<Tunnel | undefined> {
    const socket = await this.#options.tunnel(runtimeId).catch((error: Error) => {
      hostWarn("device-previews", "the port tunnel didn't start", { runtimeId, error: error.message })
      return undefined
    })
    if (!socket) return undefined
    const opened = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), TUNNEL_OPEN_MS)
      socket.once("open", () => {
        clearTimeout(timer)
        resolve(true)
      })
      socket.once("error", (error) => {
        clearTimeout(timer)
        hostWarn("device-previews", "the port tunnel didn't open", { runtimeId, error: error.message })
        resolve(false)
      })
    })
    if (!opened) {
      socket.terminate()
      return undefined
    }
    socket.binaryType = "nodebuffer"
    const mux = new TunnelMux((frame) => {
      if (socket.readyState !== socket.OPEN) return false
      socket.send(frame, { binary: true })
      return true
    })
    const tunnel: Tunnel = { socket, mux, idleSince: undefined, timer: setInterval(() => this.#tend(runtimeId, tunnel), RENEW_MS) }
    tunnel.timer.unref()
    socket.on("message", (data, binary) => {
      // Its text is the device's word on the token (`renewed`, `closing`); the close that follows a refusal ends it.
      if (!binary) return
      try {
        mux.receive(Array.isArray(data) ? Buffer.concat(data) : data instanceof ArrayBuffer ? new Uint8Array(data) : data)
      } catch {
        socket.close(1003, "not a tunnel frame")
      }
    })
    socket.on("close", (code) => {
      clearInterval(tunnel.timer)
      const reading = mux.readings()
      for (const name of ["opened", "refused", "up", "down"] as const) this.#counts[name] += reading[name]
      mux.close()
      if (this.#live.get(runtimeId) !== tunnel) return
      this.#live.delete(runtimeId)
      this.#tunnels.delete(runtimeId)
      hostLog("device-previews", "a port tunnel closed", { runtimeId, code, up: reading.up, down: reading.down })
    })
    socket.on("error", () => socket.terminate())
    this.#live.set(runtimeId, tunnel)
    hostLog("device-previews", "a port tunnel opened", { runtimeId })
    return tunnel
  }

  /** Each minute: renew the tunnel's token, or close it once it has carried nothing for a while. */
  #tend(runtimeId: string, tunnel: Tunnel): void {
    if (tunnel.mux.streams) tunnel.idleSince = undefined
    else tunnel.idleSince ??= Date.now()
    if (tunnel.idleSince !== undefined && Date.now() - tunnel.idleSince >= TUNNEL_IDLE_MS) {
      tunnel.socket.close(1000, "idle")
      return
    }
    void this.#options.token().then((token) => {
      if (token && tunnel.socket.readyState === tunnel.socket.OPEN) tunnel.socket.send(encodeClientFrame({ type: "renew", token }))
    }).catch((error: Error) => hostWarn("device-previews", "a port tunnel's token wasn't renewed", { runtimeId, error: error.message }))
  }

  /**
   * The HTTP server connections are read with when no direct route reaches their device: one for every preview, each
   * connection's device and port named by the socket it came on.
   */
  async #relayServer(): Promise<HttpServer> {
    if (!this.#relay) {
      const { WebSocketServer } = await heavy.ws.load("another device's Thread's preview")
      const sockets = new WebSocketServer({ noServer: true })
      const server = createHttpServer((request, response) => void this.#forward(request, response))
      server.on("upgrade", (request: IncomingMessage, socket: Socket, head: Buffer) => void this.#upgrade(sockets, request, socket, head))
      this.#relay = { server, sockets }
    }
    return this.#relay.server
  }

  async #target(request: IncomingMessage): Promise<URL | undefined> {
    const target = this.#relayed.get(request.socket)
    if (!target) return undefined
    const key = `${target.runtimeId}:${target.port}`
    let kept = this.#grants.get(key)
    if (!kept || kept.until <= Date.now()) {
      const granted = await this.#options.grant(target.runtimeId.replace(/^d-/, ""), target.port)
      kept = { url: granted.url, until: granted.expiresAt - GRANT_MARGIN_MS }
      this.#grants.set(key, kept)
    }
    return new URL(request.url ?? "/", kept.url)
  }

  async #forward(incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
    const target = await this.#target(incoming).catch((error: Error) => {
      hostWarn("device-previews", "the gateway didn't grant a preview", { error: error.message })
      return undefined
    })
    if (!target) {
      outgoing.writeHead(502, { "content-type": "text/plain; charset=utf-8" }).end("The other device's app couldn't be reached.")
      return
    }
    const headers: Record<string, string | string[]> = {}
    for (const [name, value] of Object.entries(incoming.headers)) if (value !== undefined && !HOP_BY_HOP.has(name)) headers[name] = value
    const send = target.protocol === "https:" ? httpsRequest : httpRequest
    const upstream = send(target, { method: incoming.method, headers }, (answer) => {
      const passed: Record<string, string | string[]> = {}
      for (const [name, value] of Object.entries(answer.headers)) if (value !== undefined && !HOP_BY_HOP.has(name)) passed[name] = value
      outgoing.writeHead(answer.statusCode ?? 502, passed)
      answer.pipe(outgoing)
    })
    upstream.on("error", (error) => {
      hostWarn("device-previews", "a preview request didn't reach the gateway", { error: error.message })
      if (!outgoing.headersSent) outgoing.writeHead(502, { "content-type": "text/plain; charset=utf-8" })
      outgoing.end("The other device's app couldn't be reached.")
    })
    incoming.pipe(upstream)
  }

  async #upgrade(sockets: WebSocketServer, incoming: IncomingMessage, socket: Socket, head: Buffer): Promise<void> {
    const target = await this.#target(incoming).catch(() => undefined)
    if (!target) return void socket.destroy()
    target.protocol = target.protocol === "https:" ? "wss:" : "ws:"
    const protocols = incoming.headers["sec-websocket-protocol"]?.split(",").map((value) => value.trim()).filter(Boolean)
    const { WebSocket } = await heavy.ws.load("another device's Thread's preview")
    const upstream = new WebSocket(target, protocols)
    upstream.once("error", (error) => {
      hostWarn("device-previews", "a preview's WebSocket didn't reach the gateway", { error: error.message })
      socket.destroy()
    })
    upstream.once("open", () => {
      sockets.handleUpgrade(incoming, socket, head, (local) => {
        local.on("message", (data, binary) => upstream.send(data, { binary }))
        upstream.on("message", (data, binary) => local.send(data, { binary }))
        local.on("close", (code, reason) => upstream.close(sendable(code), reason))
        upstream.on("close", (code, reason) => local.close(sendable(code), reason))
        local.on("error", () => upstream.terminate())
        upstream.on("error", () => local.terminate())
      })
    })
  }
}
