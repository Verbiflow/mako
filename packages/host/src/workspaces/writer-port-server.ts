import { createConnection, type Socket } from "node:net"
import { LineAssembler } from "@mako/sessions/line-assembler"
import { CALM_POLL_MS, SLOW_DELIVERY_MS, type DaemonSeen, type HistoryMark, type HistoryRead, type PortAddress, type Served, type WatcherReply, type WatcherRequest } from "../contracts/watcher-child.js"
import { PortRequestSchema, type PortReply, type PortRequest } from "../contracts/watcher-port.js"
import { parseTable } from "../base/process-table.js"
import { watchOutsideGitDir } from "./git-dir-watch.js"
import { watchTree } from "./tree-watcher.js"
import type { WatchBackend, WatchListener, WatchSubscription } from "./watch-backend.js"

type Subscribing = Extract<WatcherRequest, { t: "sub" | "unsub" }>

/** What the watcher child lends the writer's port: its own watches, its history where the Mac helper reads it, and its line to the host. */
interface WatcherChild {
  ask(request: Subscribing): void
  tell(message: Served): void
  history?: {
    mark(): Promise<HistoryMark>
    since(mark: HistoryMark, roots: readonly string[], ignore: readonly string[], exclude: readonly string[]): Promise<HistoryRead>
  }
  /** Every process, as `ps` prints it. */
  processes(): Promise<string>
}

/** Past this many paths in one delivery the host is told only how many, as `WatchedTrees` takes more for "anything under the root". */
const NAMED_PATHS = 64
/** How soon a connection the writer lost is made again. */
const REDIAL_MS = 250
/** A request is a few paths; one past this isn't the writer's. */
const MOST_REQUEST_BYTES = 4 * 1024 * 1024

interface LocalWatch {
  listener: WatchListener
  /** A tree's, which the host is told of; a Git folder's markers aren't. */
  tree: boolean
  pending?: { resolve(subscription: WatchSubscription): void; reject(error: Error): void }
}

/**
 * Watches kept in this child for the writer, as `childBackend` keeps the host's in it: the same requests, under ids
 * below zero, their replies taken here before the host is sent them. The canary's word goes to both.
 */
class LocalWatches {
  private readonly child: WatcherChild
  private readonly watches = new Map<number, LocalWatch>()
  private readonly polls = new Map<symbol, number>()
  private next = 0
  private muted = false
  private late = false

  constructor(child: WatcherChild) {
    this.child = child
  }

  readonly backend: WatchBackend & { paced(poll: symbol, spacingMs: number | undefined): void } = Object.assign(
    (root: string, ignore: readonly string[], listener: WatchListener, native?: Parameters<WatchBackend>[3]) =>
      new Promise<WatchSubscription>((resolve, reject) => {
        const id = --this.next
        this.watches.set(id, { listener, tree: !native, pending: { resolve, reject } })
        if (!native) this.child.tell({ t: "served", what: "opened", tree: id, root, ignore: [...ignore] })
        this.child.ask({ t: "sub", id, root, ignore: [...ignore], ...(native && { native }) })
      }),
    { paced: (poll: symbol, spacingMs: number | undefined) => this.paced(poll, spacingMs) },
  )

  took(message: WatcherReply): boolean {
    if (message.t === "delivery") {
      this.delivered(message.ok, message.lagMs)
      return false
    }
    if (!("id" in message) || message.id >= 0) return false
    const watch = this.watches.get(message.id)
    if (watch) this.heard(message.id, watch, message)
    return true
  }

  private heard(id: number, watch: LocalWatch, message: WatcherReply): void {
    switch (message.t) {
      case "ready":
        watch.pending?.resolve({ unsubscribe: async () => this.forget(id, true) })
        watch.pending = undefined
        if (this.muted) watch.listener.muted(true)
        if (this.late) watch.listener.late?.(true)
        return
      case "failed":
        this.forget(id, false)
        if (watch.pending) watch.pending.reject(new Error(message.message))
        else watch.listener.gone()
        return
      case "events": {
        const paths = message.events.length > NAMED_PATHS ? undefined : message.events.map((event) => event.path)
        if (watch.tree) this.child.tell({ t: "served", what: "heard", tree: id, count: message.events.length, ...(paths && { paths }) })
        watch.listener.events(message.events)
        return
      }
      case "dropped":
        if (watch.tree) this.child.tell({ t: "served", what: "dropped", tree: id, ...(message.reason && { reason: message.reason }) })
        watch.listener.dropped(message.reason)
    }
  }

  private forget(id: number, asked: boolean): void {
    const watch = this.watches.get(id)
    if (!this.watches.delete(id)) return
    if (asked) this.child.ask({ t: "unsub", id })
    if (watch?.tree) this.child.tell({ t: "served", what: "closed", tree: id })
  }

  private delivered(ok: boolean, lagMs: number | undefined): void {
    if (ok && lagMs !== undefined && lagMs > SLOW_DELIVERY_MS !== this.late) {
      this.late = !this.late
      for (const watch of this.watches.values()) if (!watch.pending) watch.listener.late?.(this.late)
    }
    if (this.muted !== ok) return
    this.muted = !ok
    for (const watch of this.watches.values()) if (!watch.pending) watch.listener.muted(this.muted)
  }

  private paced(poll: symbol, spacingMs: number | undefined): void {
    const id = this.polls.get(poll) ?? --this.next
    if (spacingMs === undefined) this.polls.delete(poll)
    else this.polls.set(poll, id)
    this.child.tell({ t: "served", what: "paced", poll: id, ...(spacingMs !== undefined && { spacingMs }) })
  }
}

/** When fseventsd last started over, as the host knew it and as this child sees since: a read across it may miss what the daemon held but hadn't written. */
class Daemon {
  private pid: number | undefined
  private readonly restarts: number[]
  private readonly processes: () => Promise<string>

  constructor(seen: DaemonSeen, processes: () => Promise<string>) {
    this.pid = seen.pid
    this.restarts = [...seen.restarts]
    this.processes = processes
  }

  async restartedSince(ms: number): Promise<boolean> {
    if (this.pid === undefined) await this.find()
    else if (!alive(this.pid)) {
      this.restarts.push(Date.now())
      await this.find()
    }
    return this.restarts.some((at) => at > ms)
  }

  private async find(): Promise<void> {
    this.pid = parseTable(await this.processes().catch(() => "")).find((row) => /(^|\/)fseventsd(\s|$)/.test(row.command))?.pid
  }
}

/** Whether a process runs, another user's too: only its absence says it's gone. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM"
  }
}

/** The child's end of the writer's port (`contracts/watcher-port.ts`), dialled when the host says where, and again whenever it closes, until the host takes it back. */
export class WriterPortServer {
  private readonly child: WatcherChild
  private readonly watches: LocalWatches
  private readonly served = new Map<number, () => void>()
  private readonly links = new Set<Link>()
  private lagMs = 0

  constructor(child: WatcherChild) {
    this.child = child
    this.watches = new LocalWatches(child)
  }

  serve(id: number, at: PortAddress, seen: DaemonSeen): void {
    this.unserve(id)
    const daemon = new Daemon(seen, this.child.processes)
    let stopped = false
    let redial: NodeJS.Timeout | undefined
    let link: Link | undefined
    const dial = () => {
      link = new Link(createConnection(at.address), at.token, { child: this.child, backend: this.watches.backend, daemon, lagMs: this.lagMs }, () => {
        if (link) this.links.delete(link)
        if (!stopped) redial = setTimeout(dial, REDIAL_MS)
      })
      this.links.add(link)
    }
    this.served.set(id, () => {
      stopped = true
      clearTimeout(redial)
      link?.close()
    })
    dial()
  }

  unserve(id: number): void {
    this.served.get(id)?.()
    this.served.delete(id)
  }

  /** Whether `message` was for a watch of the writer's. */
  took(message: WatcherReply): boolean {
    if (message.t === "delivery" && message.lagMs !== undefined) {
      this.lagMs = message.lagMs > SLOW_DELIVERY_MS ? Math.max(message.lagMs, CALM_POLL_MS) : message.lagMs
      for (const link of this.links) link.say({ t: "lag", lagMs: this.lagMs })
    }
    return this.watches.took(message)
  }
}

interface Lent {
  child: WatcherChild
  backend: LocalWatches["backend"]
  daemon: Daemon
  lagMs: number
}

/** One connection to the writer, and the watches it asked for, which end with it. */
class Link {
  private readonly socket: Socket
  private readonly lent: Lent
  private readonly open = new Map<number, () => void>()
  private readonly lines = new LineAssembler(MOST_REQUEST_BYTES)

  constructor(socket: Socket, token: string, lent: Lent, closed: () => void) {
    this.socket = socket
    this.lent = lent
    socket.once("connect", () => {
      this.say({ t: "hello", token, history: lent.child.history !== undefined })
      if (lent.lagMs) this.say({ t: "lag", lagMs: lent.lagMs })
    })
    socket.on("data", (chunk: Buffer) => {
      const lines = this.lines.push(chunk)
      if (!lines) return this.close()
      for (const line of lines) this.asked(line)
    })
    socket.on("error", () => {})
    socket.once("close", () => {
      for (const end of this.open.values()) end()
      this.open.clear()
      closed()
    })
  }

  say(reply: PortReply): void {
    if (this.socket.writable) this.socket.write(`${JSON.stringify(reply)}\n`)
  }

  close(): void {
    this.socket.destroy()
  }

  private asked(line: string): void {
    const request = PortRequestSchema.safeParse(JSON.parse(line))
    if (!request.success) return this.close()
    void this.answer(request.data).catch((error: Error) => this.say({ t: "failed", id: request.data.id, message: error.message }))
  }

  private async answer(asked: PortRequest): Promise<void> {
    const { id } = asked
    const { history } = this.lent.child
    switch (asked.t) {
      case "tree":
        return this.tree(id, asked.root)
      case "head": {
        const watching = watchOutsideGitDir(asked.root, () => this.say({ t: "moved", id }), this.lent.backend)
        this.open.set(id, () => void watching.close().catch(() => {}))
        await watching.ready
        return this.say({ t: "ready", id })
      }
      case "close": {
        const end = this.open.get(id)
        this.open.delete(id)
        end?.()
        return
      }
      case "mark":
        if (!history) throw new Error("No history here")
        return this.say({ t: "marked", id, mark: await history.mark() })
      case "since": {
        if (!history) throw new Error("No history here")
        const started = performance.now()
        const found = await history.since(asked.mark, asked.roots, asked.ignore, asked.exclude)
        const { caughtUpMs, readMs } = found
        this.lent.child.tell({ t: "served", what: "history", ms: performance.now() - started, paths: found.paths.length, ...(caughtUpMs !== undefined && { caughtUpMs }), ...(readMs !== undefined && { readMs }) })
        const crossed = await this.lent.daemon.restartedSince(Number(BigInt(asked.mark.at) / 1_000_000n))
        return this.say({ t: "history", id, ...found, ...(crossed && { lost: asked.roots }) })
      }
    }
  }

  /** Git answers only a poll, for a watch that hears nothing: it's loaded for the first tree, not with every child. */
  private async tree(id: number, root: string): Promise<void> {
    let ended = false
    this.open.set(id, () => { ended = true })
    const git = await pollingGit()
    if (ended) return
    const watching = watchTree(git, this.lent.backend, root,
      (paths) => this.say({ t: "changed", id, paths }),
      () => { this.open.delete(id); this.say({ t: "gone", id }) },
      (why) => this.say({ t: "dropped", id, why }))
    if (!watching) throw new Error(`${root} isn't watched`)
    this.open.set(id, () => watching.close())
    await watching.ready
    this.say({ t: "ready", id })
  }
}

let git: Promise<import("@mako/git").Git> | undefined
function pollingGit(): Promise<import("@mako/git").Git> {
  return git ??= import("@mako/git").then(({ Git }) => new Git())
}
