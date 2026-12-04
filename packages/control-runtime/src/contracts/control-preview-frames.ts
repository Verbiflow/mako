/**
 * A preview's frames as the host's frame server (`preview-frames-worker.ts`) takes them from where they're made and
 * gives them to a window, apart from the host's thread: what each side writes and reads.
 *
 * - In: a producer (the Mako Browser extension's native host) posts to `/in/<stream>`, with the stream's in key, a body
 *   of records, each `FRAME_RECORD_HEADER` bytes (its length after the header, then when it was captured, epoch ms)
 *   followed by the JPEG.
 * - Out: a window's desktop reads `/out/<stream>?after=<index>` with the stream's out key, and is answered with the
 *   newest frame once its index (a count of frames published) is past `after`, or `204` after `FRAME_READ_WAIT_MS`, or
 *   `410` once the stream ended. The answer is `FRAME_PACKET_HEADER` bytes (magic, index, sequence, captured and
 *   published, epoch ms) and the JPEG. The sequence counts 60 fps slots of the source, as the shown rate reads it.
 */

export const FRAME_KEY_HEADER = "x-mako-frames-key"
/** How long a read waits for a frame newer than its viewer's before it answers that there's none yet. */
export const FRAME_READ_WAIT_MS = 1_000
/** The largest frame either side takes, as the preview's own image limit. */
export const FRAME_IMAGE_LIMIT = 2 * 1024 * 1024
export const FRAME_RECORD_HEADER = 12
export const FRAME_PACKET_HEADER = 28
const MAGIC = 0x4d4b4631 // MKF1

/** One record of a producer's body: its header and the JPEG. */
export function encodeFrameRecord(capturedAt: number, jpeg: Uint8Array): Uint8Array<ArrayBuffer> {
  if (!jpeg.byteLength || jpeg.byteLength > FRAME_IMAGE_LIMIT) throw new Error("A preview frame must be 1 byte to 2 MiB")
  const record = new Uint8Array(FRAME_RECORD_HEADER + jpeg.byteLength)
  const view = new DataView(record.buffer)
  view.setUint32(0, jpeg.byteLength)
  view.setFloat64(4, capturedAt)
  record.set(jpeg, FRAME_RECORD_HEADER)
  return record
}

/** Reads records out of a producer's body as its chunks come, in order; a malformed one throws. */
export class FrameRecordReader {
  #pending: Uint8Array[] = []
  #length = 0

  push(chunk: Uint8Array): Array<{ capturedAt: number; jpeg: Uint8Array<ArrayBuffer> }> {
    this.#pending.push(chunk)
    this.#length += chunk.byteLength
    const records: Array<{ capturedAt: number; jpeg: Uint8Array<ArrayBuffer> }> = []
    for (;;) {
      if (this.#length < FRAME_RECORD_HEADER) return records
      const head = this.#peek(FRAME_RECORD_HEADER)
      const view = new DataView(head.buffer, head.byteOffset, FRAME_RECORD_HEADER)
      const size = view.getUint32(0)
      const capturedAt = view.getFloat64(4)
      if (!size || size > FRAME_IMAGE_LIMIT || !Number.isFinite(capturedAt)) throw new Error("A malformed preview frame record")
      if (this.#length < FRAME_RECORD_HEADER + size) return records
      const whole = this.#take(FRAME_RECORD_HEADER + size)
      records.push({ capturedAt, jpeg: whole.slice(FRAME_RECORD_HEADER) })
    }
  }

  #peek(count: number): Uint8Array {
    const first = this.#pending[0]!
    if (first.byteLength >= count) return first.subarray(0, count)
    const joined = concat(this.#pending, this.#length)
    this.#pending = [joined]
    return joined.subarray(0, count)
  }

  #take(count: number): Uint8Array<ArrayBuffer> {
    const joined = this.#pending.length === 1 ? this.#pending[0]! : concat(this.#pending, this.#length)
    const taken = joined.slice(0, count)
    const rest = joined.subarray(count)
    this.#pending = rest.byteLength ? [rest] : []
    this.#length -= count
    return taken
  }
}

function concat(parts: Uint8Array[], length: number): Uint8Array {
  const joined = new Uint8Array(length)
  let at = 0
  for (const part of parts) {
    joined.set(part, at)
    at += part.byteLength
  }
  return joined
}

export interface PreviewFramePacket {
  /** Frames the stream has published, this one included: what a read waits to pass. */
  index: number
  sequence: number
  capturedAt: number
  publishedAt: number
  jpeg: Uint8Array<ArrayBuffer>
}

export function encodeFramePacket(frame: PreviewFramePacket): Uint8Array<ArrayBuffer> {
  const packet = new Uint8Array(FRAME_PACKET_HEADER + frame.jpeg.byteLength)
  const view = new DataView(packet.buffer)
  view.setUint32(0, MAGIC)
  view.setUint32(4, frame.index)
  view.setUint32(8, frame.sequence)
  view.setFloat64(12, frame.capturedAt)
  view.setFloat64(20, frame.publishedAt)
  packet.set(frame.jpeg, FRAME_PACKET_HEADER)
  return packet
}

/** The packet's JPEG is a view into `packet`, not a copy. */
export function decodeFramePacket(packet: Uint8Array<ArrayBuffer>): PreviewFramePacket {
  if (packet.byteLength <= FRAME_PACKET_HEADER || packet.byteLength > FRAME_PACKET_HEADER + FRAME_IMAGE_LIMIT)
    throw new Error("Invalid preview frame packet size")
  const view = new DataView(packet.buffer, packet.byteOffset, FRAME_PACKET_HEADER)
  if (view.getUint32(0) !== MAGIC) throw new Error("Not a preview frame packet")
  const capturedAt = view.getFloat64(12), publishedAt = view.getFloat64(20)
  if (!Number.isFinite(capturedAt) || !Number.isFinite(publishedAt)) throw new Error("Invalid preview frame packet times")
  return { index: view.getUint32(4), sequence: view.getUint32(8), capturedAt, publishedAt, jpeg: packet.subarray(FRAME_PACKET_HEADER) }
}

/**
 * Whether the frame server may reach a browser at `endpoint` with a screencast of its own: a DevTools WebSocket on
 * this machine's loopback only, as Mako's own connections are (`BrowserConnection.connect`).
 */
export function loopbackEndpoint(endpoint: string): boolean {
  if (!URL.canParse(endpoint)) return false
  const url = new URL(endpoint)
  return url.protocol === "ws:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) && !url.username && !url.password
}
