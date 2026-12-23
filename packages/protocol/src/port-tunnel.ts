import { WireError } from "./wire-error.js"

/**
 * A device's ports, reached by another of the person's devices over a direct route (`direct-routes.ts`): how a Mac's
 * desk opens a web app a Thread serves on the person's other computer, WebSockets included, at the speed of their own
 * network. Each TCP connection the desk makes to its local stand-in for the app becomes a stream on one WebSocket to
 * the device's direct listener, at `portTunnelPath`, and the device connects that stream to the port on its own
 * loopback. Bytes cross as they are, unread: HTTP, a dev server's reload socket and anything else the app speaks.
 *
 * - The socket asks for what the device's runtime route asks for: the gateway-signed connection token in the same
 *   subprotocol, for this device's account, from a device that wasn't removed. The device also opens only a port its
 *   Threads share (`SharedPort`), and closes a stream once its port isn't shared any more.
 * - Every message is binary, a frame: its kind (one byte), its stream (four bytes, big-endian), then its payload. A
 *   stream is named by the side that opens it (the client), each name used once per socket.
 *   - `open`: the port (two bytes). The client may send the stream's data at once, before the device says `opened`,
 *     so a request costs no extra round trip; the device holds it until its connection opens, or drops it with `end`.
 *   - `opened`: the port took the connection.
 *   - `data`: bytes, at most `TUNNEL_CHUNK_BYTES`.
 *   - `ack`: how many of the other side's data bytes this side has written out in all (eight bytes, a float).
 *   - `finish`: this side's connection ended its writing (a TCP half-close); the other ends its own writing in turn.
 *   - `end`: the stream is over, with why as text when it failed. Nothing more is sent on it.
 * - Each side sends at most `TUNNEL_WINDOW_BYTES` of a stream that the other hasn't acknowledged, so a slow reader
 *   slows its writer and nothing in between holds more than a window a stream.
 * - The token is renewed in the socket: a text message `{"type":"renew","token":…}`, before the last one runs out.
 *   One that runs out unrenewed closes the socket (4001), and a removed device's at once (4003).
 */

/** The path of a device's port tunnel on its direct listener. */
export function portTunnelPath(runtimeId: string): string {
  return `/v1/runtimes/${encodeURIComponent(runtimeId)}/ports`
}

export const TUNNEL_FRAME = { open: 1, opened: 2, data: 3, ack: 4, finish: 5, end: 6 } as const
export type TunnelFrameKind = keyof typeof TUNNEL_FRAME

/** The most a stream has in flight that the other side hasn't said it wrote out. */
export const TUNNEL_WINDOW_BYTES = 2 * 1024 * 1024
/** The most one `data` frame carries. */
export const TUNNEL_CHUNK_BYTES = 128 * 1024
/** A side acknowledges once it has written this much more: a keystroke's bytes aren't acknowledged one by one. */
export const TUNNEL_ACK_EVERY_BYTES = TUNNEL_WINDOW_BYTES / 4
/** The largest frame either side sends: a full `data` frame and its header. */
export const TUNNEL_FRAME_BYTES = TUNNEL_CHUNK_BYTES + 5
/** The most streams one socket carries at once: a browser's six connections a host, many times over. */
export const TUNNEL_STREAMS_MOST = 256

export type TunnelFrame =
  | { kind: "open"; stream: number; port: number }
  | { kind: "opened"; stream: number }
  | { kind: "data"; stream: number; data: Uint8Array }
  | { kind: "ack"; stream: number; taken: number }
  | { kind: "finish"; stream: number }
  | { kind: "end"; stream: number; reason?: string }

const KINDS: ReadonlyMap<number, TunnelFrameKind> = new Map([[1, "open"], [2, "opened"], [3, "data"], [4, "ack"], [5, "finish"], [6, "end"]] satisfies Array<[(typeof TUNNEL_FRAME)[TunnelFrameKind], TunnelFrameKind]>)
const REASON_MOST = 512

/** A frame of `payload` bytes after its header, the header written. */
function header(kind: TunnelFrameKind, stream: number, payload: number): Uint8Array {
  const frame = new Uint8Array(5 + payload)
  const view = new DataView(frame.buffer)
  view.setUint8(0, TUNNEL_FRAME[kind])
  view.setUint32(1, stream)
  return frame
}

function viewOf(frame: Uint8Array): DataView {
  return new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
}

export function encodeTunnelFrame(frame: TunnelFrame): Uint8Array {
  switch (frame.kind) {
    case "open": {
      const bytes = header("open", frame.stream, 2)
      viewOf(bytes).setUint16(5, frame.port)
      return bytes
    }
    case "data": {
      if (frame.data.byteLength > TUNNEL_CHUNK_BYTES) throw new WireError(`A tunnel's data frame carries at most ${TUNNEL_CHUNK_BYTES} bytes`)
      const bytes = header("data", frame.stream, frame.data.byteLength)
      bytes.set(frame.data, 5)
      return bytes
    }
    case "ack": {
      const bytes = header("ack", frame.stream, 8)
      viewOf(bytes).setFloat64(5, frame.taken)
      return bytes
    }
    case "end": {
      const reason = frame.reason ? new TextEncoder().encode(frame.reason.slice(0, REASON_MOST)) : new Uint8Array()
      const bytes = header("end", frame.stream, reason.byteLength)
      bytes.set(reason, 5)
      return bytes
    }
    default:
      return header(frame.kind, frame.stream, 0)
  }
}

/** A frame as it arrived; `data` is a view of `bytes`, not a copy. Throws `WireError` for one that isn't a frame. */
export function decodeTunnelFrame(bytes: Uint8Array): TunnelFrame {
  if (bytes.byteLength < 5) throw new WireError("A tunnel frame is shorter than its header")
  const view = viewOf(bytes)
  const kind = KINDS.get(view.getUint8(0))
  const stream = view.getUint32(1)
  const payload = bytes.byteLength - 5
  switch (kind) {
    case "open": {
      if (payload !== 2) break
      const port = view.getUint16(5)
      if (port < 1) break
      return { kind, stream, port }
    }
    case "data":
      if (payload > TUNNEL_CHUNK_BYTES) break
      return { kind, stream, data: bytes.subarray(5) }
    case "ack": {
      if (payload !== 8) break
      const taken = view.getFloat64(5)
      if (!Number.isSafeInteger(taken) || taken < 0) break
      return { kind, stream, taken }
    }
    case "end":
      if (payload > REASON_MOST * 4) break
      return payload ? { kind, stream, reason: new TextDecoder().decode(bytes.subarray(5)) } : { kind, stream }
    case "opened":
    case "finish":
      if (payload) break
      return { kind, stream }
    default:
  }
  throw new WireError(`Not a tunnel frame (kind ${view.getUint8(0)}, ${payload} bytes)`)
}

/** A port a device's Threads share with the account's other devices: what its listener opens, and nothing else. */
export interface SharedPort {
  port: number
  /** The conversation whose processes listen on it, when Mako knows. */
  conversation?: string
  /** What listens, as the person reads it: the recipe's process name, or the program. */
  name: string
  /** How Mako knows it's the Thread's: its app's recipe, a server its agent left running, or a process its agent started. */
  source: "app" | "kept" | "agent"
}
