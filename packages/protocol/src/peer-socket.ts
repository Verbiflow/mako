import type { MessageSocket } from "./socket.js"

/** One ordered, reliable SCTP stream. The first byte of each piece marks the last piece of a text frame. */
const PIECE = 16 * 1024
const BUFFER_LIMIT = 8 * 1024 * 1024
const encoder = new TextEncoder()

export interface OrderedChannel {
  readonly bufferedAmount: number
  readonly readyState: string
  send(data: ArrayBuffer): void
  close(): void
  addEventListener(type: "open" | "close" | "error", callback: () => void): void
  addEventListener(type: "message", callback: (event: { data: unknown }) => void): void
}

/** Keep the same client messages and heartbeat on either transport. No queued sends survive a disconnect. */
export class PeerSocket implements MessageSocket {
  readonly #channel: OrderedChannel
  readonly #dispose: () => void
  readonly #messages = new Set<(event: { data: string }) => void>()
  readonly #closed = new Set<() => void>()
  readonly #opened = new Set<() => void>()
  #ended = false

  constructor(channel: OrderedChannel, dispose: () => void, receiveLimit: number) {
    this.#channel = channel
    this.#dispose = dispose
    channel.addEventListener("open", () => {
      if (!this.#ended) for (const opened of this.#opened) opened()
    })
    channel.addEventListener("error", () => this.close())
    channel.addEventListener("close", () => this.close())
    let size = 0
    let pieces: Uint8Array[] = []
    const decoder = new TextDecoder("utf-8", { fatal: true })
    channel.addEventListener("message", ({ data }) => {
      if (this.#ended) return
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data instanceof Uint8Array ? data : undefined
      if (!bytes || bytes.length < 2 || bytes.length > PIECE || bytes[0]! > 1 ||
          (bytes[0] === 0 && bytes.length !== PIECE)) return this.close()
      size += bytes.length - 1
      if (size > receiveLimit) return this.close()
      pieces.push(bytes.subarray(1))
      if (!bytes[0]) return
      const frame = pieces.length === 1 ? pieces[0]! : new Uint8Array(size)
      if (pieces.length > 1) {
        let offset = 0
        for (const piece of pieces) {
          frame.set(piece, offset)
          offset += piece.length
        }
      }
      size = 0
      pieces = []
      let text: string
      try {
        text = decoder.decode(frame)
      } catch {
        return this.close()
      }
      for (const receive of this.#messages) receive({ data: text })
    })
  }

  get bufferedAmount() { return this.#channel.bufferedAmount }
  get readyState() { return this.#ended ? 3 : this.#channel.readyState === "open" ? 1 : 0 }

  addEventListener(type: "message", receive: (event: { data: string }) => void): void
  addEventListener(type: "close" | "error" | "open", receive: () => void): void
  addEventListener(...args: ["message", (event: { data: string }) => void] | ["close" | "error" | "open", () => void]) {
    if (args[0] === "message") this.#messages.add(args[1])
    else if (args[0] === "open") this.#opened.add(args[1])
    else if (args[0] === "close") this.#closed.add(args[1])
  }

  send(text: string | Uint8Array): void {
    if (this.readyState !== 1 || text instanceof Uint8Array || !text) return this.close()
    const data = encoder.encode(text)
    if (this.bufferedAmount + data.length > BUFFER_LIMIT) return this.close()
    try {
      for (let at = 0; at < data.length; at += PIECE - 1) {
        const part = data.subarray(at, at + PIECE - 1)
        const bytes = new Uint8Array(part.length + 1)
        bytes[0] = Number(at + part.length === data.length)
        bytes.set(part, 1)
        this.#channel.send(bytes.buffer)
      }
    } catch {
      this.close()
    }
  }

  close(): void {
    if (this.#ended) return
    this.#ended = true
    this.#channel.close()
    this.#dispose()
    for (const closed of this.#closed) closed()
    this.#messages.clear()
    this.#opened.clear()
    this.#closed.clear()
  }
}
