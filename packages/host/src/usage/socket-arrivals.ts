import { subscribe } from "node:diagnostics_channel"
import { Socket } from "node:net"
import { z } from "zod"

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
 */

/** Each live connection the HTTP client opened, by its local end, until it closes. */
const connections = new Map<string, Set<WeakRef<Socket>>>()
/** Each WebSocket's own connection, where it's known for certain. */
const joined = new WeakMap<WebSocket, Socket>()
let listening = false

/**
 * Listens on the HTTP client's channels, once for this process: called before a WebSocket is opened, so the connection
 * it opens on is seen. The channels are the process's and others may listen too; these listeners stay.
 */
export function watchArrivals(): void {
  if (listening) return
  listening = true
  subscribe("undici:client:connected", (message) => {
    const parsed = ConnectedSchema.safeParse(message)
    if (parsed.success) connected(parsed.data.socket)
  })
  subscribe("undici:websocket:open", (message) => {
    const parsed = OpenedSchema.safeParse(message)
    if (parsed.success) opened(parsed.data.websocket, endOf(parsed.data.address))
  })
}

/** The bytes that have reached `socket`'s own connection so far, or undefined where that can't be seen. */
export function bytesArrived(socket: WebSocket): number | undefined {
  const connection = joined.get(socket)
  return connection && !connection.destroyed ? connection.bytesRead : undefined
}

function connected(socket: Socket): void {
  const end = localEnd(socket)
  if (end === undefined) return
  const ref = new WeakRef(socket)
  const at = connections.get(end) ?? new Set()
  at.add(ref)
  connections.set(end, at)
  socket.once("close", () => {
    at.delete(ref)
    if (at.size === 0 && connections.get(end) === at) connections.delete(end)
  })
}

function opened(websocket: WebSocket, end: string): void {
  const live = new Set<Socket>()
  for (const ref of connections.get(end) ?? []) {
    const socket = ref.deref()
    if (socket && !socket.destroyed && localEnd(socket) === end) live.add(socket)
  }
  const [only] = live
  if (live.size === 1 && only) joined.set(websocket, only)
}

function localEnd(socket: Socket): string | undefined {
  const parsed = AddressSchema.safeParse(socket.address())
  return parsed.success ? endOf(parsed.data) : undefined
}

function endOf({ family, address, port }: z.infer<typeof AddressSchema>): string {
  return `${family} ${address} ${port}`
}

/** A TCP connection's end; a pipe's is a path, and isn't one. */
const AddressSchema = z.object({ address: z.string(), family: z.string(), port: z.number() })
const ConnectedSchema = z.object({ socket: z.instanceof(Socket) })
/** The WebSocket is this runtime's own; one from anywhere else isn't joined, and its link judges by messages. */
const OpenedSchema = z.object({ address: AddressSchema, websocket: z.instanceof(WebSocket) })
