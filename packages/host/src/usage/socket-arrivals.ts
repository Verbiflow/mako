import { subscribe, unsubscribe, type ChannelListener } from "node:diagnostics_channel"
import { Socket } from "node:net"
import { z } from "zod"
import type { ConnectionArrivals, MessageSocket } from "@mako/protocol"

/**
 * How many bytes have reached a WebSocket's own connection, read from the connection rather than from the WebSocket's
 * messages. A message can be delivered long after its bytes arrived: the cloud's frames come compressed, and the
 * WebSocket inflates each on the threadpool, a pool trip for each write and one for the flush, before it delivers it. So
 * a link asked whether it's alive answers by what reached its connection, which is the connection's doing, not by
 * when this process got round to decoding it, which is the process's (`CloudLink`).
 *
 * The HTTP client's documented diagnostics channels join the two: `undici:client:connected` names each connection it
 * opens, and `undici:websocket:open` names each WebSocket and the local end of the connection it opened on. A WebSocket
 * is joined only to the one live connection at that end: none, or more than one (a proxy's tunnel and the connection
 * inside it share an end), leaves it unjoined, and its link judges by messages, as it always did. Nothing here holds
 * a connection or a WebSocket alive: connections are held weakly until they close, WebSockets only as keys.
 * `CloudAccounts` makes one for the host's links and its gateway sessions, so its listeners are one pair per host,
 * never one per link.
 */

/** What reaches each of this host's WebSocket connections: made once per host, by what opens its cloud links. */
export class SocketArrivals implements ConnectionArrivals {
  /** Each live connection the HTTP client opened, by its local end, until it closes. */
  readonly #connections = new Map<string, Set<WeakRef<Socket>>>()
  /** Each WebSocket's own connection, where it's known for certain. */
  readonly #joined = new WeakMap<MessageSocket, Socket>()
  readonly #listeners: Array<[string, ChannelListener]>

  /**
   * Listens on the HTTP client's channels from now on, so every connection a WebSocket opens later is seen. The
   * channels are the process's and others may listen too: `close` takes off only these listeners.
   */
  constructor() {
    this.#listeners = [
      ["undici:client:connected", (message) => {
        const parsed = ConnectedSchema.safeParse(message)
        if (parsed.success) this.#connected(parsed.data.socket)
      }],
      ["undici:websocket:open", (message) => {
        const parsed = OpenedSchema.safeParse(message)
        if (parsed.success) this.#opened(parsed.data.websocket, endOf(parsed.data.address))
      }],
    ]
    for (const [name, listener] of this.#listeners) subscribe(name, listener)
  }

  /** The bytes that have reached `socket`'s own connection so far, or undefined where that can't be seen. */
  bytesArrived(socket: MessageSocket): number | undefined {
    const connection = this.#joined.get(socket)
    return connection && !connection.destroyed ? connection.bytesRead : undefined
  }

  /**
   * Runs `run` after the loop's next I/O turn: what reached a connection during a hold of this process has been read
   * off it then, so `bytesArrived` counts it, though its frames wait on the threadpool to be delivered.
   */
  afterIO(run: () => void): void {
    setImmediate(run)
  }

  /** How many connections it watches now: each from when the HTTP client opened it until it closed. */
  get watched(): number {
    let count = 0
    for (const at of this.#connections.values()) count += at.size
    return count
  }

  close(): void {
    for (const [name, listener] of this.#listeners) unsubscribe(name, listener)
  }

  #connected(socket: Socket): void {
    const end = localEnd(socket)
    if (end === undefined) return
    const ref = new WeakRef(socket)
    const at = this.#connections.get(end) ?? new Set()
    at.add(ref)
    this.#connections.set(end, at)
    socket.once("close", () => {
      at.delete(ref)
      if (at.size === 0 && this.#connections.get(end) === at) this.#connections.delete(end)
    })
  }

  #opened(websocket: WebSocket, end: string): void {
    const live = new Set<Socket>()
    for (const ref of this.#connections.get(end) ?? []) {
      const socket = ref.deref()
      if (socket && !socket.destroyed && localEnd(socket) === end) live.add(socket)
    }
    const [only] = live
    if (live.size === 1 && only) this.#joined.set(websocket, only)
  }
}

function localEnd(socket: Socket): string | undefined {
  const parsed = AddressSchema.safeParse(socket.address())
  return parsed.success ? endOf(parsed.data) : undefined
}

function endOf({ family, address, port }: z.infer<typeof AddressSchema>): string {
  return `${family} ${address} ${port}`
}

/** A TCP connection's end; a pipe's is a path, and isn't one. */
const AddressSchema = z.lazy(() => z.object({ address: z.string(), family: z.string(), port: z.number() }))
const ConnectedSchema = z.lazy(() => z.object({ socket: z.instanceof(Socket) }))
/** The WebSocket is this runtime's own; one from anywhere else isn't joined, and its link judges by messages. */
const OpenedSchema = z.lazy(() => z.object({ address: AddressSchema, websocket: z.instanceof(WebSocket) }))
