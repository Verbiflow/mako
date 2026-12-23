import { connect, type Socket } from "node:net"
import {
  TUNNEL_ACK_EVERY_BYTES,
  TUNNEL_CHUNK_BYTES,
  TUNNEL_STREAMS_MOST,
  TUNNEL_WINDOW_BYTES,
  WireError,
  decodeTunnelFrame,
  encodeTunnelFrame,
  type TunnelFrame,
} from "@mako/protocol"

/**
 * Both ends of a port tunnel (`port-tunnel.ts` in `@mako/protocol`), each TCP connection a stream on one socket: the
 * desk's side hands it the connections a browser made to its stand-in for the app (`attach`), the device's side opens
 * each on its own loopback (`TunnelOpener`). Bytes are passed on as they come, each way paced by the other side's
 * acknowledgements, so neither a slow page nor a slow app makes anything in between hold more than a window a stream.
 */

/** How the device's side connects a stream: a socket to the port, or why not, in a sentence. */
export type TunnelOpener = (port: number) => Promise<Socket>

type Bridge = {
  id: number
  port: number
  /** Undefined on the device's side until the port took the connection. */
  socket: Socket | undefined
  /** What arrived for the socket before it opened, and the other side's half-close among it (`finish`). */
  early: Array<Uint8Array | "finish">
  sent: number
  acked: number
  written: number
  ackedOut: number
  ended: boolean
  up: number
  down: number
}

export type TunnelReadings = { streams: number; opened: number; refused: number; up: number; down: number }

export class TunnelMux {
  readonly #send: (frame: Uint8Array) => boolean
  readonly #opener: TunnelOpener | undefined
  readonly #bridges = new Map<number, Bridge>()
  readonly #readings = { opened: 0, refused: 0, up: 0, down: 0 }
  #next = 1
  #closed = false

  /** `send` puts one frame on the socket, false once it can't. `opener`: this is the device's side, which opens ports. */
  constructor(send: (frame: Uint8Array) => boolean, opener?: TunnelOpener) {
    this.#send = send
    this.#opener = opener
  }

  get streams(): number {
    return this.#bridges.size
  }

  /** The ports its streams reach now. */
  ports(): Set<number> {
    return new Set([...this.#bridges.values()].map((bridge) => bridge.port))
  }

  readings(): TunnelReadings {
    return { streams: this.#bridges.size, ...this.#readings }
  }

  /** The desk's side: a connection to pass to `port` on the device, as a new stream. Its bytes go at once. */
  attach(socket: Socket, port: number): void {
    if (this.#closed || this.#bridges.size >= TUNNEL_STREAMS_MOST) return void socket.destroy()
    const id = this.#next
    this.#next = this.#next >= 0xffff_fffe ? 1 : this.#next + 1
    const bridge = this.#bridge(id, port)
    this.#frame({ kind: "open", stream: id, port })
    this.#connect(bridge, socket)
  }

  /** A binary message from the other side. Throws `WireError` for one that isn't a frame: the socket is the other side's to close. */
  receive(bytes: Uint8Array): void {
    const frame = decodeTunnelFrame(bytes)
    if (frame.kind === "open") return this.#opened(frame.stream, frame.port)
    const bridge = this.#bridges.get(frame.stream)
    if (!bridge) {
      // A stream this side ended already: what was in flight for it is dropped, and it's told once more in case.
      if (frame.kind !== "end") this.#frame({ kind: "end", stream: frame.stream })
      return
    }
    switch (frame.kind) {
      case "opened":
        return
      case "data":
        return this.#data(bridge, frame.data)
      case "ack":
        bridge.acked = Math.max(bridge.acked, Math.min(frame.taken, bridge.sent))
        if (bridge.socket?.isPaused() && bridge.sent - bridge.acked <= TUNNEL_WINDOW_BYTES) bridge.socket.resume()
        return
      case "finish":
        if (bridge.socket) bridge.socket.end()
        else bridge.early.push("finish")
        return
      case "end":
        // After the other side's half-close, what it sent is still being written out here: the socket ends by itself.
        return this.#drop(bridge, false, bridge.socket?.writableEnded === true && !frame.reason)
    }
  }

  /** Ends every stream on `port`: it isn't shared any more. */
  endPort(port: number, reason: string): number {
    let ended = 0
    for (const bridge of this.#bridges.values()) {
      if (bridge.port !== port) continue
      this.#frame({ kind: "end", stream: bridge.id, reason })
      this.#drop(bridge, false)
      ended += 1
    }
    return ended
  }

  /** The socket closed: every stream ends with it. */
  close(): void {
    this.#closed = true
    for (const bridge of this.#bridges.values()) this.#drop(bridge, false)
  }

  #bridge(id: number, port: number): Bridge {
    const bridge: Bridge = { id, port, socket: undefined, early: [], sent: 0, acked: 0, written: 0, ackedOut: 0, ended: false, up: 0, down: 0 }
    this.#bridges.set(id, bridge)
    return bridge
  }

  #opened(id: number, port: number): void {
    if (!this.#opener || this.#bridges.has(id) || this.#bridges.size >= TUNNEL_STREAMS_MOST) {
      this.#readings.refused += 1
      this.#frame({ kind: "end", stream: id, reason: this.#opener ? "Too many connections, or a name in use" : "This side opens nothing" })
      return
    }
    const bridge = this.#bridge(id, port)
    this.#opener(port).then(
      (socket) => {
        if (bridge.ended || this.#closed) return void socket.destroy()
        this.#readings.opened += 1
        this.#frame({ kind: "opened", stream: id })
        this.#connect(bridge, socket)
      },
      (error: Error) => {
        this.#readings.refused += 1
        if (bridge.ended) return
        this.#frame({ kind: "end", stream: id, reason: error.message })
        this.#drop(bridge, false)
      }
    )
  }

  #connect(bridge: Bridge, socket: Socket): void {
    bridge.socket = socket
    socket.setNoDelay(true)
    socket.on("data", (chunk: Buffer) => {
      for (let at = 0; at < chunk.byteLength; at += TUNNEL_CHUNK_BYTES) {
        const piece = chunk.subarray(at, at + TUNNEL_CHUNK_BYTES)
        if (!this.#frame({ kind: "data", stream: bridge.id, data: piece })) return this.#drop(bridge, true)
        bridge.sent += piece.byteLength
        bridge.up += piece.byteLength
        this.#readings.up += piece.byteLength
      }
      // The other side writes no faster than its end takes the bytes: this side reads no faster than that.
      if (bridge.sent - bridge.acked > TUNNEL_WINDOW_BYTES) socket.pause()
    })
    // Half-open both ways: a side that's done writing still reads the answer. The socket closes once both are done.
    socket.on("end", () => {
      this.#frame({ kind: "finish", stream: bridge.id })
    })
    socket.on("error", () => this.#drop(bridge, true))
    socket.on("close", () => this.#drop(bridge, true))
    const early = bridge.early.splice(0)
    for (const piece of early) {
      if (piece === "finish") socket.end()
      else this.#write(bridge, piece)
    }
  }

  #data(bridge: Bridge, data: Uint8Array): void {
    bridge.down += data.byteLength
    this.#readings.down += data.byteLength
    // A frame's data is a view of the socket's message: copied, since the socket may write it out later.
    const copy = Buffer.from(data)
    if (!bridge.socket) {
      bridge.early.push(copy)
      return
    }
    this.#write(bridge, copy)
  }

  #write(bridge: Bridge, data: Uint8Array): void {
    const socket = bridge.socket!
    if (socket.destroyed || socket.writableEnded) return
    socket.write(data, (error) => {
      if (error || bridge.ended) return
      bridge.written += data.byteLength
      if (bridge.written - bridge.ackedOut < TUNNEL_ACK_EVERY_BYTES) return
      bridge.ackedOut = bridge.written
      this.#frame({ kind: "ack", stream: bridge.id, taken: bridge.written })
    })
  }

  /**
   * Ends a stream here, telling the other side when it's this side that ended it (`tell`). `flush`: the socket ended
   * its writing already and is left to write out what it holds.
   */
  #drop(bridge: Bridge, tell: boolean, flush = false): void {
    if (bridge.ended) return
    bridge.ended = true
    this.#bridges.delete(bridge.id)
    if (tell && !this.#closed) this.#frame({ kind: "end", stream: bridge.id })
    if (!flush) bridge.socket?.destroy()
    bridge.early.length = 0
  }

  #frame(frame: TunnelFrame): boolean {
    if (this.#closed) return false
    try {
      return this.#send(encodeTunnelFrame(frame))
    } catch (error) {
      if (error instanceof WireError) return false
      throw error
    }
  }
}

/**
 * The device's side: a connection to `port` on its own loopback, IPv4 first and then IPv6, since a dev server bound to
 * `localhost` listens on one or the other depending on the system. Nothing but the loopback is ever reached.
 */
export function loopbackOpener(allowed: (port: number) => Promise<boolean>, timeoutMs = 5_000): TunnelOpener {
  return async (port) => {
    if (!(await allowed(port))) throw new Error(`Port ${port} isn't shared by a Thread here`)
    try {
      return await reach("127.0.0.1", port, timeoutMs)
    } catch (first) {
      try {
        return await reach("::1", port, timeoutMs)
      } catch {
        throw first instanceof Error ? first : new Error(String(first))
      }
    }
  }
}

function reach(host: string, port: number, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port, allowHalfOpen: true })
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error(`Nothing answered on port ${port}`))
    }, timeoutMs)
    socket.once("connect", () => {
      clearTimeout(timer)
      socket.removeAllListeners("error")
      resolve(socket)
    })
    socket.once("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      reject(new Error(error.code === "ECONNREFUSED" ? `Nothing listens on port ${port}` : error.message))
    })
  })
}
