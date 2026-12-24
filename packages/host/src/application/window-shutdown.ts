import { randomUUID } from "node:crypto"

interface PendingShutdown {
  id: string
  clients: Set<string>
  promise: Promise<void>
  complete(): void
}

/**
 * Asks every reader to save and close before the host stops, and waits only for the windows it names. Every reader
 * hears the request, so a desk from before windows said so (which reads as a follower) still saves and closes; its
 * word is taken without being waited for, as an older peer host's is (`shared-conversations.ts`).
 */
export class WindowShutdown {
  private pending: PendingShutdown | null = null
  private completedId: string | null = null
  private readonly timeoutMs: number
  constructor(timeoutMs = 15_000) {
    this.timeoutMs = timeoutMs
  }

  request(windows: string[], send: (id: string) => void): Promise<void> {
    if (this.pending) return this.pending.promise
    const id = randomUUID()
    if (!windows.length) {
      this.completedId = id
      send(id)
      return Promise.resolve()
    }
    let complete = () => {}
    const promise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null
        reject(
          new Error(
            "A Mako window could not save and close safely. Nothing was installed. Check the other windows and try again."
          )
        )
      }, this.timeoutMs)
      complete = () => {
        clearTimeout(timer)
        this.completedId = id
        this.pending = null
        resolve()
      }
    })
    this.pending = { id, clients: new Set(windows), promise, complete }
    send(id)
    return promise
  }

  /** False only for a request that isn't the current one; any reader's word for it is taken, a window's counted. */
  acknowledge(id: string, client: string): boolean {
    if (this.completedId === id) return true
    if (this.pending?.id !== id) return false
    this.pending.clients.delete(client)
    if (!this.pending.clients.size) this.pending.complete()
    return true
  }
}
