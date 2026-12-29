import { COPY_WATCH_LIMIT, encodeClientFrame, type CopyWatch } from "@mako/protocol"

type Watch = { binding: CopyWatch["binding"]; after(): number; changed(through: number): void }

/** The server offers watches on each socket separately. A replacement socket catches up
 * from what the reader has actually displayed, even if an earlier notification was lost. */
export class DisplayWatches {
  readonly #wanted = new Map<string, Watch>()
  readonly #waiting = new Map<string, Watch>()
  #socket?: WebSocket

  add(request: Watch): () => void {
    const watch = crypto.randomUUID()
    this.#waiting.set(watch, request)
    this.#admit()
    return () => {
      if (this.#waiting.delete(watch) || !this.#wanted.delete(watch)) return
      this.#send(watch)
      this.#admit()
    }
  }

  #admit(): void {
    if (this.#wanted.size >= COPY_WATCH_LIMIT) return
    const next = this.#waiting.entries().next()
    if (next.done) return
    const [watch, request] = next.value
    this.#waiting.delete(watch)
    this.#wanted.set(watch, request)
    this.#send(watch, request)
  }

  #send(watch: string, request?: Watch): void {
    const socket = this.#socket
    if (socket?.readyState !== WebSocket.OPEN) return
    socket.send(encodeClientFrame(request
      ? { type: "copy-watch", watch, binding: request.binding, after: request.after() }
      : { type: "copy-unwatch", watch }))
  }

  ready(socket: WebSocket): void {
    if (this.#socket === socket) return
    this.#socket = socket
    for (const [watch, request] of this.#wanted) this.#send(watch, request)
  }

  changed(socket: WebSocket, watch: string, through: number): void {
    if (this.#socket === socket) this.#wanted.get(watch)?.changed(through)
  }

  detach(socket: WebSocket): void {
    if (this.#socket === socket) this.#socket = undefined
  }

  clear(): void {
    this.#waiting.clear()
    this.#wanted.clear()
    this.#socket = undefined
  }
}
