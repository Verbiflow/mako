import { randomBytes, randomUUID } from "node:crypto"
import type { WebSocket, WebSocketServer } from "ws"
import { z } from "zod"
import { configuredListenPort } from "../base/listen-port.js"
import { DESK_OUTSIDE_ORIGIN, type LocalBrowser } from "@mako/control-runtime/desktop"
import type { JsonObject } from "../contracts/json.js"
import { heavy } from "../base/heavy-packages.js"
import type { HostJobs } from "../base/host-jobs.js"

/**
 * One hidden window of Mako's own interface, driven through Chrome's protocol.
 * The Electron adapter wraps a BrowserWindow; tests supply an in-memory page.
 */
export interface DeskPage {
  readonly id: string
  url(): string
  title(): string
  send(method: string, params: JsonObject): Promise<JsonObject>
  onMessage(listener: (method: string, params: JsonObject) => void): () => void
  onDestroyed(listener: () => void): () => void
  destroy(): void
}
export interface DeskBrowserOptions {
  /** Create a hidden desk window for the given preview id. */
  createPage: (previewId: string) => Promise<DeskPage>
  /** Whether a navigation target stays inside Mako's own interface. */
  allowsUrl: (url: string) => boolean
  maxPages?: number
  /** Close a window nobody has driven for this long; an agent's use holds a profile host up for as long (a quiet open
   * connection is not use). Default 5 minutes. */
  idleMs?: number
  /** How long a page may take to come (the agent views app starting, the desk loading). Default 60 seconds. */
  createMs?: number
  name?: string
  /** The host refuses every call outside the fixture allowlist. */
  fixture?: boolean
  /** Reaps idle windows while the bridge runs. */
  jobs: HostJobs
}

const commandSchema = z.lazy(() => z.object({
  id: z.number().int(),
  method: z.string().max(200),
  params: z.record(z.string(), z.json()).default({}),
  sessionId: z.string().optional(),
}))
const targetIdParam = z.lazy(() => z.object({ targetId: z.string() }))
const sessionIdParam = z.lazy(() => z.object({ sessionId: z.string() }))
const createParams = z.lazy(() => z.object({ url: z.string().optional() }))
const navigateParams = z.lazy(() => z.object({ url: z.string() }))
const DEFAULT_MAX_PAGES = 4
/**
 * A hidden 1600×1000 desk window costs about 400 MB, most of it the GPU process's tiles and buffers for its picture
 * (`npm run audit:desk -- --phases layers`), so one an agent left behind goes after five minutes, not thirty.
 */
const DEFAULT_IDLE_MS = 5 * 60_000
const REAP_INTERVAL_MS = 60_000
const DEFAULT_CREATE_MS = 60_000

interface Session {
  targetId: string
  socket: WebSocket
}

/**
 * Mako as a browser target. Agents open hidden windows of the desk itself and
 * observe, screenshot and drive them through the same browser tools they use
 * for Chrome, without touching the window the user is working in and without
 * the native driver's limits on Electron windows. The bridge speaks the
 * Target domain itself and forwards everything else to the window's debugger.
 */
export class DeskBrowser {
  readonly id = "mako"
  readonly definition: LocalBrowser
  private readonly options: DeskBrowserOptions
  /**
   * Open windows by the target id agents know them by. A window handed from one agent to the next gets a new id, so
   * the first agent's id ends with its use ("The exact tab closed") instead of reaching the next agent's desk.
   */
  private readonly pages = new Map<string, DeskPage>()
  /** Windows every agent has detached from, ready for the next agent that opens one. */
  private readonly vacated = new Set<string>()
  private readonly lastActivity = new Map<string, number>()
  private stopReaping: (() => void) | undefined
  private readonly sessions = new Map<string, Session>()
  private readonly sockets = new Set<WebSocket>()
  /** Pages asked for and not yet made: the agent views app can take seconds to start and load the desk. */
  private creating = 0
  /** When an agent last used the desk browser: connected, or sent anything. */
  private lastUse = Number.NEGATIVE_INFINITY
  private readonly token = randomBytes(24).toString("base64url")
  private server: WebSocketServer | undefined
  private endpoint: string | undefined
  private starting: Promise<string> | undefined
  private generation = 0

  constructor(options: DeskBrowserOptions) {
    this.options = options
    const definition: LocalBrowser = {
      id: this.id,
      name: options.name ?? "Mako (this app)",
      kind: "desk",
      requiresApproval: false,
      endpoint: async () => {
        if (!this.endpoint) await this.start()
        if (!this.endpoint)
          throw new Error("Mako's desk browser is not running")
        return this.endpoint
      },
    }
    if (options.fixture) definition.fixture = true
    this.definition = definition
  }

  async start(): Promise<string> {
    if (this.endpoint) return this.endpoint
    if (this.starting) return this.starting
    const operation = this.open(this.generation)
    this.starting = operation
    try {
      return await operation
    } finally {
      if (this.starting === operation) this.starting = undefined
    }
  }

  private async open(generation: number): Promise<string> {
    const { WebSocketServer } = await heavy.ws.load("desk browser")
    const server = new WebSocketServer({ host: "127.0.0.1", port: configuredListenPort("MAKO_DESK_BROWSER_PORT") })
    await new Promise<void>((resolve, reject) => {
      server.once("listening", resolve)
      server.once("error", reject)
    })
    if (generation !== this.generation) {
      server.close()
      throw new Error("Mako's desk browser closed while it was starting")
    }
    const address = z.object({ port: z.number() }).parse(server.address())
    this.server = server
    this.endpoint = `ws://127.0.0.1:${address.port}/devtools/browser/${this.token}`
    // A task that dies mid-run leaves its window behind; reap it once idle so
    // hidden windows never accumulate for the life of the host.
    this.stopReaping?.()
    this.stopReaping = this.options.jobs.every("reap idle desk browser windows", REAP_INTERVAL_MS, () => this.reapIdle())
    server.on("connection", (socket, request) => {
      if (request.url !== `/devtools/browser/${this.token}`) {
        socket.terminate()
        return
      }
      this.sockets.add(socket)
      this.used()
      socket.on("message", (raw) => {
        this.used()
        void this.handle(socket, raw.toString())
      })
      socket.once("close", () => {
        this.sockets.delete(socket)
        for (const [sessionId, session] of this.sessions)
          if (session.socket === socket) this.detach(sessionId)
      })
    })
    return this.endpoint
  }

  /** Hidden desk windows currently open for agents. */
  get openPages(): number {
    return this.pages.size
  }

  /** The id the window's maker knows `tab` by, when it is one of its windows. */
  pageId(tab: string): string | undefined {
    return this.pages.get(tab)?.id
  }

  /**
   * Whether an agent is using the desk browser: waiting for a page, or having used it within `idleMs`. A profile host
   * that stops when idle stays up meanwhile (a fixture host stopped 10 s into a page its agent was waiting for), but
   * only meanwhile: a connection the browser service keeps open for its whole session, quiet, holds nothing.
   */
  busy(now = Date.now()): boolean {
    return this.creating > 0 || now - this.lastUse < (this.options.idleMs ?? DEFAULT_IDLE_MS)
  }

  reapIdle(now = Date.now()): void {
    const idleMs = this.options.idleMs ?? DEFAULT_IDLE_MS
    for (const [id, page] of this.pages)
      if (now - (this.lastActivity.get(id) ?? now) >= idleMs) page.destroy()
  }

  private used(now = Date.now()): void {
    this.lastUse = now
  }

  private reply(socket: WebSocket, id: number, result: JsonObject): void {
    if (socket.readyState === socket.OPEN)
      socket.send(JSON.stringify({ id, result }))
  }
  private fail(socket: WebSocket, id: number, message: string): void {
    if (socket.readyState === socket.OPEN)
      socket.send(JSON.stringify({ id, error: { code: -32000, message } }))
  }
  private emit(method: string, params: JsonObject, sessionId?: string): void {
    const frame = JSON.stringify({ method, params, sessionId })
    for (const socket of this.sockets)
      if (socket.readyState === socket.OPEN) socket.send(frame)
  }

  private targetInfo(targetId: string, page: DeskPage): JsonObject {
    return {
      targetId,
      type: "page",
      title: page.title(),
      url: page.url(),
      attached: [...this.sessions.values()].some(
        (session) => session.targetId === targetId
      ),
    }
  }

  private targetOf(page: DeskPage): string | undefined {
    for (const [targetId, open] of this.pages) if (open === page) return targetId
    return undefined
  }

  private detach(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    this.sessions.delete(sessionId)
    if (this.pages.has(session.targetId) && ![...this.sessions.values()].some((other) => other.targetId === session.targetId))
      this.vacated.add(session.targetId)
  }

  /**
   * Hands a window every agent has left to the next as a fresh desk under a preview of its own (none of the last
   * agent's drafts), and under a new target id. A hidden 1600×1000 desk window costs about 400 MB, so a second agent
   * within the idle time takes the first one's rather than opening another.
   */
  private async reuse(): Promise<string | undefined> {
    for (const targetId of this.vacated) {
      this.vacated.delete(targetId)
      const page = this.pages.get(targetId)
      if (!page) continue
      const fresh = new URL(page.url())
      fresh.searchParams.set("preview", randomUUID())
      if (!this.options.allowsUrl(fresh.href)) continue
      const next = randomUUID()
      this.pages.delete(targetId)
      this.lastActivity.delete(targetId)
      this.emit("Target.targetDestroyed", { targetId })
      this.pages.set(next, page)
      this.lastActivity.set(next, Date.now())
      await page.send("Page.navigate", { url: fresh.href })
      this.emit("Target.targetCreated", { targetInfo: this.targetInfo(next, page) })
      return next
    }
    return undefined
  }

  private async handle(socket: WebSocket, raw: string): Promise<void> {
    let command: z.infer<typeof commandSchema>
    try {
      command = commandSchema.parse(JSON.parse(raw))
    } catch {
      return
    }
    const { id, method, params } = command
    try {
      if (command.sessionId !== undefined) {
        const session = this.sessions.get(command.sessionId)
        const page = session ? this.pages.get(session.targetId) : undefined
        if (!session || !page) {
          this.fail(socket, id, "Session with given id not found")
          return
        }
        this.lastActivity.set(session.targetId, Date.now())
        if (method === "Page.navigate") {
          const url = navigateParams.parse(params).url
          if (!this.options.allowsUrl(url)) {
            this.fail(socket, id, DESK_OUTSIDE_ORIGIN)
            return
          }
        }
        this.reply(socket, id, await page.send(method, params))
        return
      }
      switch (method) {
        case "Target.setDiscoverTargets":
          this.reply(socket, id, {})
          return
        case "Target.getTargets":
          this.reply(socket, id, {
            targetInfos: [...this.pages].map(([targetId, page]) =>
              this.targetInfo(targetId, page)
            ),
          })
          return
        case "Target.getTargetInfo": {
          const targetId = targetIdParam.parse(params).targetId
          const page = this.pages.get(targetId)
          if (!page) this.fail(socket, id, "No target with given id")
          else this.reply(socket, id, { targetInfo: this.targetInfo(targetId, page) })
          return
        }
        case "Target.createTarget": {
          const url = createParams.parse(params).url
          if (url && url !== "about:blank" && !this.options.allowsUrl(url)) {
            this.fail(socket, id, DESK_OUTSIDE_ORIGIN)
            return
          }
          const reused = await this.reuse()
          if (reused) {
            this.reply(socket, id, { targetId: reused })
            return
          }
          if (this.pages.size >= (this.options.maxPages ?? DEFAULT_MAX_PAGES)) {
            this.fail(
              socket,
              id,
              `Mako already has ${this.pages.size} hidden desk windows open for agents. Close one before opening another.`
            )
            return
          }
          this.creating += 1
          const making = this.options.createPage(randomUUID())
          const createMs = this.options.createMs ?? DEFAULT_CREATE_MS
          let gaveUp: ReturnType<typeof setTimeout> | undefined
          const page = await Promise.race([
            making,
            new Promise<never>((_, reject) => {
              gaveUp = setTimeout(() => reject(new Error(`The desk window didn't open within ${Math.round(createMs / 1000)} seconds.`)), createMs)
            }),
          ]).catch((error: Error) => {
            // A window that comes after the wait gave up is no one's: it's closed as it arrives.
            void making.then((late) => late.destroy(), () => {})
            throw error
          }).finally(() => {
            clearTimeout(gaveUp)
            this.creating -= 1
          })
          this.pages.set(page.id, page)
          this.lastActivity.set(page.id, Date.now())
          page.onMessage((eventMethod, eventParams) => {
            const targetId = this.targetOf(page)
            for (const [sessionId, session] of this.sessions)
              if (session.targetId === targetId)
                this.send(session.socket, {
                  method: eventMethod,
                  params: eventParams,
                  sessionId,
                })
          })
          page.onDestroyed(() => {
            const targetId = this.targetOf(page)
            if (targetId === undefined) return
            this.lastActivity.delete(targetId)
            this.vacated.delete(targetId)
            this.pages.delete(targetId)
            this.emit("Target.targetDestroyed", { targetId })
            for (const [sessionId, session] of this.sessions)
              if (session.targetId === targetId) this.sessions.delete(sessionId)
          })
          this.emit("Target.targetCreated", {
            targetInfo: this.targetInfo(page.id, page),
          })
          this.reply(socket, id, { targetId: page.id })
          return
        }
        case "Target.attachToTarget": {
          const targetId = targetIdParam.parse(params).targetId
          if (!this.pages.has(targetId)) {
            this.fail(socket, id, "No target with given id")
            return
          }
          const sessionId = randomUUID()
          this.vacated.delete(targetId)
          this.sessions.set(sessionId, { targetId, socket })
          this.reply(socket, id, { sessionId })
          return
        }
        case "Target.detachFromTarget":
          this.detach(sessionIdParam.parse(params).sessionId)
          this.reply(socket, id, {})
          return
        case "Target.closeTarget": {
          const targetId = targetIdParam.parse(params).targetId
          const page = this.pages.get(targetId)
          if (!page) {
            this.fail(socket, id, "No target with given id")
            return
          }
          page.destroy()
          this.reply(socket, id, { success: true })
          return
        }
        case "Target.activateTarget":
          this.reply(socket, id, {})
          return
        default:
          this.fail(
            socket,
            id,
            `${method} is not available at the browser level of Mako's desk browser; send page commands through a tab session.`
          )
      }
    } catch (error) {
      this.fail(
        socket,
        id,
        error instanceof Error ? error.message : "Desk browser command failed"
      )
    }
  }

  private send(socket: WebSocket, frame: JsonObject): void {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(frame))
  }

  close(): void {
    this.generation += 1
    this.stopReaping?.()
    this.stopReaping = undefined
    for (const page of this.pages.values()) page.destroy()
    this.pages.clear()
    this.vacated.clear()
    this.lastActivity.clear()
    this.sessions.clear()
    for (const socket of this.sockets) socket.terminate()
    this.server?.close()
    this.server = undefined
    this.endpoint = undefined
  }
}
