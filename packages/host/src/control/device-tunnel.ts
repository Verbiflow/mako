import { randomUUID } from "node:crypto"
import { connect, createServer, type Server, type Socket } from "node:net"
import { z } from "zod"
import type { JsonObject, JsonValue } from "../contracts/json.js"

/*
 * TCP between a Thread and a device's network, over host calls (`control.device(name).forward`): the end that holds
 * the network (`TunnelEnds`) opens a connection for its caller and is read with a long poll and written in batches; the
 * end the Thread runs on listens on its own loopback (`Forwards`) and carries each connection it takes across. So a
 * cloud Thread reaches the Mac's localhost dev server, a host on its LAN or one only its VPN reaches, as if local. Each
 * connection is its caller's alone; one unread for `IDLE_MS` is closed.
 */

/** The most one read carries back, and the most a connection holds unread before its socket is paused. */
const HELD_BYTES = 4 * 1024 * 1024
/** How long a read waits for bytes before answering with none. */
const READ_WAIT_MS = 20_000
/** A connection neither read nor written this long is closed. */
const IDLE_MS = 5 * 60_000
/** The most connections one caller holds open at once. */
const PER_CALLER = 128

const NetOpenSchema = z.lazy(() => z.object({
  action: z.literal("net-open"),
  host: z.string().min(1).max(253).default("127.0.0.1"),
  port: z.number().int().min(1).max(65_535),
  /** Bytes to send once connected, base64: a request's first bytes go with the open. */
  data: z.string().max(HELD_BYTES * 2).optional(),
}).strict())
const NetReadSchema = z.lazy(() => z.object({ action: z.literal("net-read"), id: z.string().min(1).max(64), waitMs: z.number().int().min(0).max(READ_WAIT_MS).optional() }).strict())
const NetWriteSchema = z.lazy(() => z.object({ action: z.literal("net-write"), id: z.string().min(1).max(64), data: z.string().max(HELD_BYTES * 2), end: z.boolean().optional() }).strict())
const NetCloseSchema = z.lazy(() => z.object({ action: z.literal("net-close"), id: z.string().min(1).max(64) }).strict())

type Held = {
  id: string
  owner: string
  socket: Socket
  chunks: Buffer[]
  size: number
  ended: boolean
  error?: string
  waiters: Set<() => void>
  idle: NodeJS.Timeout
  up: number
  down: number
}

/** The network's end: connections opened for callers, each read and written by host calls. */
export class TunnelEnds {
  readonly #held = new Map<string, Held>()

  async open(owner: string, command: JsonObject): Promise<{ id: string }> {
    const asked = NetOpenSchema.parse(command)
    if ([...this.#held.values()].filter((each) => each.owner === owner).length >= PER_CALLER) throw new Error(`${PER_CALLER} connections of this Thread are open here; close some first.`)
    const socket = connect({ host: asked.host, port: asked.port })
    socket.setNoDelay(true)
    const held: Held = { id: randomUUID(), owner, socket, chunks: [], size: 0, ended: false, waiters: new Set(), idle: setTimeout(() => this.#close(held), IDLE_MS), up: 0, down: 0 }
    held.idle.unref()
    await new Promise<void>((done, fail) => {
      socket.once("connect", done)
      socket.once("error", (error) => fail(new Error(`Nothing took a connection at ${asked.host}:${asked.port} here: ${error.message}`)))
    })
    this.#held.set(held.id, held)
    socket.on("data", (chunk: Buffer) => {
      held.chunks.push(chunk)
      held.size += chunk.byteLength
      held.down += chunk.byteLength
      if (held.size >= HELD_BYTES) socket.pause()
      this.#wake(held)
    })
    socket.on("error", (error) => {
      held.error = error.message
    })
    socket.on("close", () => {
      held.ended = true
      this.#wake(held)
    })
    if (asked.data) this.#write(held, asked.data, false)
    return { id: held.id }
  }

  async read(owner: string, command: JsonObject, signal: AbortSignal): Promise<{ data: string; ended?: true; error?: string }> {
    const asked = NetReadSchema.parse(command)
    const held = this.#owned(owner, asked.id)
    this.#touch(held)
    if (!held.size && !held.ended && (asked.waitMs ?? READ_WAIT_MS) > 0) {
      await new Promise<void>((done) => {
        const finish = () => {
          clearTimeout(timer)
          held.waiters.delete(finish)
          signal.removeEventListener("abort", finish)
          done()
        }
        const wait = asked.waitMs ?? READ_WAIT_MS
        const timer = setTimeout(finish, wait <= READ_WAIT_MS ? wait : READ_WAIT_MS)
        held.waiters.add(finish)
        signal.addEventListener("abort", finish, { once: true })
      })
    }
    const data = Buffer.concat(held.chunks)
    held.chunks = []
    held.size = 0
    if (held.socket.isPaused()) held.socket.resume()
    const ended = held.ended && data.byteLength === 0
    if (ended) this.#close(held)
    return { data: data.toString("base64"), ...(ended && { ended: true as const }), ...(ended && held.error && { error: held.error }) }
  }

  write(owner: string, command: JsonObject) {
    const asked = NetWriteSchema.parse(command)
    const held = this.#owned(owner, asked.id)
    this.#touch(held)
    return { wrote: this.#write(held, asked.data, asked.end ?? false) }
  }

  shut(owner: string, command: JsonObject) {
    const asked = NetCloseSchema.parse(command)
    const held = this.#held.get(asked.id)
    if (!held || held.owner !== owner) return { closed: false }
    this.#close(held)
    return { closed: true }
  }

  #write(held: Held, data: string, end: boolean): number {
    const bytes = Buffer.from(data, "base64")
    held.up += bytes.byteLength
    if (end) held.socket.end(bytes)
    else if (bytes.byteLength) held.socket.write(bytes)
    return bytes.byteLength
  }

  #owned(owner: string, id: string): Held {
    const held = this.#held.get(id)
    if (!held || held.owner !== owner) throw new Error("That connection is closed here.")
    return held
  }

  #touch(held: Held): void {
    held.idle.refresh()
  }

  #wake(held: Held): void {
    for (const wake of held.waiters) wake()
  }

  #close(held: Held): void {
    clearTimeout(held.idle)
    this.#held.delete(held.id)
    held.socket.destroy()
    this.#wake(held)
  }

  closeOwner(owner: string): void {
    for (const held of this.#held.values()) if (held.owner === owner) this.#close(held)
  }

  close(): void {
    for (const held of this.#held.values()) this.#close(held)
  }
}

/** One host call on the far end of a forward: `net-open`, `net-read`, `net-write` or `net-close`, with its command. */
export type TunnelCall = (command: JsonObject, signal: AbortSignal) => Promise<JsonValue>

const OpenedSchema = z.lazy(() => z.object({ id: z.string() }))
/** Where a listener on the loopback took its port: a TCP server's address is always this shape once it listens. */
const ListeningSchema = z.lazy(() => z.object({ port: z.number().int() }))
const ReadSchema = z.lazy(() => z.object({ data: z.string(), ended: z.literal(true).optional(), error: z.string().optional() }))

type Forward = { key: string; owner: string; server: Server; to: { host: string; port: number }; listen: number; sockets: Set<Socket>; opened: number; up: number; down: number }

/** The Thread's end: loopback listeners whose connections are carried to the far end, one per forward. */
export class Forwards {
  readonly #forwards = new Map<string, Forward>()

  /**
   * Listens on this host's loopback (`listen`, or a free port) for `owner`, carrying each connection to `to` through
   * `call`. A forward of the same owner to the same place is the one there is.
   */
  async open(owner: string, label: string, to: { host: string; port: number }, listen: number | undefined, call: TunnelCall): Promise<{ local: string; port: number; to: string }> {
    const key = `${owner}\u0000${label}\u0000${to.host}:${to.port}`
    const kept = this.#forwards.get(key)
    if (kept) return { local: `127.0.0.1:${kept.listen}`, port: kept.listen, to: `${to.host}:${to.port}` }
    const forward: Forward = { key, owner, server: createServer(), to, listen: 0, sockets: new Set(), opened: 0, up: 0, down: 0 }
    forward.server.on("connection", (socket) => void this.#carry(forward, socket, call))
    await new Promise<void>((done, fail) => {
      forward.server.once("error", fail)
      forward.server.listen(listen ?? 0, "127.0.0.1", () => done())
    })
    // A forward never holds the host up as it stops.
    forward.server.unref()
    forward.listen = ListeningSchema.parse(forward.server.address()).port
    this.#forwards.set(key, forward)
    return { local: `127.0.0.1:${forward.listen}`, port: forward.listen, to: `${to.host}:${to.port}` }
  }

  list(owner: string): Array<{ local: string; to: string; connections: number; up: number; down: number }> {
    return [...this.#forwards.values()].filter((each) => each.owner === owner).map((each) => ({ local: `127.0.0.1:${each.listen}`, to: `${each.to.host}:${each.to.port}`, connections: each.opened, up: each.up, down: each.down }))
  }

  closeLocal(owner: string, port: number): boolean {
    const forward = [...this.#forwards.values()].find((each) => each.owner === owner && each.listen === port)
    if (!forward) return false
    this.#end(forward)
    return true
  }

  async #carry(forward: Forward, socket: Socket, call: TunnelCall): Promise<void> {
    forward.sockets.add(socket)
    forward.opened += 1
    socket.setNoDelay(true)
    const lifetime = new AbortController()
    const first: Buffer[] = []
    const early = (chunk: Buffer) => void first.push(chunk)
    socket.on("data", early)
    socket.pause()
    let id: string | undefined
    const done = () => {
      lifetime.abort()
      forward.sockets.delete(socket)
      socket.destroy()
      if (id) void call({ action: "net-close", id }, AbortSignal.timeout(10_000)).catch(() => undefined)
    }
    socket.once("close", done)
    socket.once("error", done)
    try {
      // What the client sent before the far end opened goes with the open: one round trip saved on every request.
      socket.resume()
      await new Promise((settle) => setImmediate(settle))
      socket.pause()
      const data = Buffer.concat(first.splice(0))
      id = OpenedSchema.parse(await call({ action: "net-open", host: forward.to.host, port: forward.to.port, ...(data.byteLength && { data: data.toString("base64") }) }, lifetime.signal)).id
      forward.up += data.byteLength
    } catch (error) {
      socket.destroy(error instanceof Error ? error : undefined)
      return
    }
    socket.off("data", early)
    const opened = id
    // Writes go in order, each batch what came while the one before was on its way.
    const pending: Buffer[] = []
    let writing: Promise<void> | undefined
    let ended = false
    const flush = (): Promise<void> => {
      writing ??= (async () => {
        while (pending.length || ended) {
          const batch = Buffer.concat(pending.splice(0))
          const end = ended && !pending.length
          if (end) ended = false
          forward.up += batch.byteLength
          await call({ action: "net-write", id: opened, data: batch.toString("base64"), ...(end && { end: true }) }, lifetime.signal)
          if (socket.isPaused() && !socket.destroyed) socket.resume()
          if (end) break
        }
      })().catch(() => void socket.destroy()).finally(() => {
        writing = undefined
      })
      return writing ?? Promise.resolve()
    }
    socket.on("data", (chunk: Buffer) => {
      pending.push(chunk)
      if (pending.reduce((sum, each) => sum + each.byteLength, 0) > HELD_BYTES) socket.pause()
      void flush()
    })
    socket.on("end", () => {
      ended = true
      void flush()
    })
    socket.resume()
    // Reads: one always waiting at the far end, so its bytes come as they're there.
    try {
      while (!lifetime.signal.aborted) {
        const read = ReadSchema.parse(await call({ action: "net-read", id: opened }, lifetime.signal))
        if (read.data) {
          const bytes = Buffer.from(read.data, "base64")
          forward.down += bytes.byteLength
          if (!socket.write(bytes)) await new Promise((drained) => socket.once("drain", drained))
        }
        if (read.ended) {
          id = undefined
          socket.end()
          return
        }
      }
    } catch {
      socket.destroy()
    }
  }

  #end(forward: Forward): void {
    this.#forwards.delete(forward.key)
    forward.server.close()
    for (const socket of forward.sockets) socket.destroy()
  }

  closeOwner(owner: string): void {
    for (const forward of this.#forwards.values()) if (forward.owner === owner) this.#end(forward)
  }

  close(): void {
    for (const forward of this.#forwards.values()) this.#end(forward)
  }
}
