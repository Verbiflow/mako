import { randomBytes, timingSafeEqual } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer, type Server, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LineAssembler } from "@mako/sessions/line-assembler"
import type { PortAddress } from "../contracts/watcher-child.js"
import { PortReplySchema, type PortReply, type PortRequest } from "../contracts/watcher-port.js"
import type { SystemHistory } from "./ports.js"

/** How long the watcher child may take to connect, or to connect again after it started over, before the host is asked instead. */
const LINK_MS = 30_000
/** A read of history is stuck past this, not slow. */
const READ_MS = 60_000
/** A read of history may name every path of a busy day. */
const MOST_REPLY_BYTES = 256 * 1024 * 1024

export interface TreeHeard {
  changed(paths: string[]): void
  gone(): void
  dropped(why: "dropped" | "polling" | "listening"): void
}

interface Watch {
  asked: Extract<PortRequest, { t: "tree" | "head" }>
  heard: Partial<TreeHeard> & { moved?(): void }
  /** Set until it's first heard; from then on a "ready" follows the child starting over. */
  pending?: { resolve(): void; reject(error: Error): void }
  /** It was heard, and the child won't answer any more: whoever asked finds another way. */
  lost(): void
}
interface Asked {
  resolve(reply: PortReply): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

type OwnWatch = { readonly ready: Promise<void>; close(): void }

/**
 * The writer's own line to the watcher child (`contracts/watcher-port.ts`): the writer listens, the host tells each
 * child it starts where, and from then on watches and reads of history go between the two without the host's thread. A
 * child that starts over connects again; every watch is asked of it again and hears `dropped`, since events were missed
 * in between. One that doesn't come back within `LINK_MS` loses every watch (`lost`).
 */
export class WatcherPort {
  readonly at: PortAddress
  private readonly server: Server
  private readonly folder: string
  private readonly watches = new Map<number, Watch>()
  private readonly asked = new Map<number, Asked>()
  private readonly linkMs: number
  private link: { socket: Socket; history: boolean } | undefined
  private waiting: NodeJS.Timeout | undefined
  private lag = 0
  private next = 0
  private closed = false

  private constructor(server: Server, folder: string, at: PortAddress, linkMs: number) {
    this.server = server
    this.folder = folder
    this.at = at
    this.linkMs = linkMs
    server.on("connection", (socket) => this.greeted(socket))
    server.on("error", () => this.abandon())
    this.awaitLink()
  }

  static async open(linkMs = LINK_MS): Promise<WatcherPort> {
    const folder = mkdtempSync(join(tmpdir(), "mako-writer-"))
    const address = join(folder, "port")
    const server = createServer()
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject)
        server.listen(address, resolve)
      })
    } catch (error) {
      rmSync(folder, { recursive: true, force: true })
      throw error
    }
    server.removeAllListeners("error")
    return new WatcherPort(server, folder, { address, token: randomBytes(32).toString("hex") }, linkMs)
  }

  /** How late events come, as the child's canary measures it; undefined while no child is connected. */
  lagMs(): number | undefined {
    return this.link && this.lag
  }

  /** The system's history through the child, where it's connected and can read it. */
  history(): SystemHistory | undefined {
    if (!this.link?.history) return undefined
    return {
      mark: async () => {
        const reply = await this.ask({ t: "mark", id: ++this.next })
        if (reply.t !== "marked") throw new Error("The watcher answered something else.")
        return reply.mark
      },
      since: async (mark, roots, options) => {
        const reply = await this.ask({ t: "since", id: ++this.next, mark, roots: [...roots], ignore: [...(options?.ignore ?? [])], exclude: [...(options?.exclude ?? [])] })
        if (reply.t !== "history") throw new Error("The watcher answered something else.")
        return reply
      },
    }
  }

  tree(root: string, heard: TreeHeard, lost: () => void): OwnWatch {
    return this.watch({ t: "tree", id: ++this.next, root }, heard, lost)
  }

  head(root: string, moved: () => void, lost: () => void): OwnWatch {
    return this.watch({ t: "head", id: ++this.next, root }, { moved }, lost)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.waiting)
    this.link?.socket.destroy()
    this.link = undefined
    this.fail(new Error("The record of changes is closing."))
    this.watches.clear()
    this.server.close()
    rmSync(this.folder, { recursive: true, force: true })
  }

  private watch(asked: Watch["asked"], heard: Watch["heard"], lost: () => void): OwnWatch {
    if (this.closed) return { ready: Promise.reject(new Error("The watcher's port is closed.")), close: () => {} }
    const ready = new Promise<void>((resolve, reject) => {
      this.watches.set(asked.id, { asked, heard, pending: { resolve, reject }, lost })
    })
    this.send(asked)
    return {
      ready,
      close: () => {
        const watch = this.watches.get(asked.id)
        if (!this.watches.delete(asked.id)) return
        watch?.pending?.reject(new Error("The watch closed before it began."))
        this.send({ t: "close", id: asked.id })
      },
    }
  }

  private ask(request: PortRequest): Promise<PortReply> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.asked.delete(request.id)
        reject(new Error(`The watcher took longer than ${READ_MS / 1000} s to answer.`))
      }, READ_MS)
      timer.unref()
      this.asked.set(request.id, { resolve, reject, timer })
      this.send(request)
    })
  }

  private send(request: PortRequest): void {
    if (this.link?.socket.writable) this.link.socket.write(`${JSON.stringify(request)}\n`)
  }

  /** A connection says who it is first; anything else is dropped. The child started last takes the place of any before. */
  private greeted(socket: Socket): void {
    const lines = new LineAssembler(MOST_REPLY_BYTES)
    let known = false
    const stranger = setTimeout(() => socket.destroy(), this.linkMs)
    stranger.unref()
    socket.on("error", () => {})
    socket.once("close", () => {
      clearTimeout(stranger)
      if (this.link?.socket !== socket) return
      this.link = undefined
      // What was asked of that child is answered by nobody; the watches wait for the next.
      this.fail(new Error("The watcher started over."))
      if (!this.closed) this.awaitLink()
    })
    socket.on("data", (chunk: Buffer) => {
      for (const line of lines.push(chunk) ?? []) {
        const reply = PortReplySchema.safeParse(JSON.parse(line)).data
        if (known) {
          if (reply && this.link?.socket === socket) this.heard(reply)
          continue
        }
        if (reply?.t !== "hello" || !same(reply.token, this.at.token)) return void socket.destroy()
        known = true
        clearTimeout(stranger)
        clearTimeout(this.waiting)
        const before = this.link?.socket
        this.link = { socket, history: reply.history }
        before?.destroy()
        for (const watch of this.watches.values()) this.send(watch.asked)
      }
    })
  }

  private heard(reply: PortReply): void {
    if (reply.t === "lag") {
      this.lag = reply.lagMs
      return
    }
    if (reply.t === "hello") return
    const asked = this.asked.get(reply.id)
    if (asked) {
      this.asked.delete(reply.id)
      clearTimeout(asked.timer)
      if (reply.t === "failed") asked.reject(new Error(reply.message))
      else asked.resolve(reply)
      return
    }
    const watch = this.watches.get(reply.id)
    if (!watch) return
    switch (reply.t) {
      case "ready": {
        const pending = watch.pending
        watch.pending = undefined
        if (pending) return pending.resolve()
        watch.heard.dropped?.("dropped")
        // A Git folder that moved while nothing listened is looked at once.
        return watch.heard.moved?.()
      }
      case "failed":
        this.watches.delete(reply.id)
        if (watch.pending) return watch.pending.reject(new Error(reply.message))
        return watch.lost()
      case "gone":
        this.watches.delete(reply.id)
        return watch.heard.gone?.()
      case "changed":
        return watch.heard.changed?.(reply.paths)
      case "dropped":
        return watch.heard.dropped?.(reply.why)
      case "moved":
        return watch.heard.moved?.()
    }
  }

  private awaitLink(): void {
    clearTimeout(this.waiting)
    this.waiting = setTimeout(() => this.abandon(), this.linkMs)
    this.waiting.unref()
  }

  /** No child came: every watch is told, and one asked for from here on waits for a child again. */
  private abandon(): void {
    const left = [...this.watches.values()]
    this.watches.clear()
    for (const watch of left) {
      if (watch.pending) watch.pending.reject(new Error("The watcher didn't connect."))
      else watch.lost()
    }
    if (!this.closed) this.awaitLink()
  }

  private fail(error: Error): void {
    for (const asked of this.asked.values()) {
      clearTimeout(asked.timer)
      asked.reject(error)
    }
    this.asked.clear()
  }
}

function same(said: string, expected: string): boolean {
  const [left, right] = [Buffer.from(said), Buffer.from(expected)]
  return left.byteLength === right.byteLength && timingSafeEqual(left, right)
}
