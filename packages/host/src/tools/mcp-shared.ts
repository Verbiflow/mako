import { randomUUID } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"
import type { Client } from "@modelcontextprotocol/sdk/client/index.js"
import type { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import type { Server } from "@modelcontextprotocol/sdk/server/index.js"
import type { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js"
import type { ClientCapabilities, JSONRPCMessage, JSONRPCRequest, Notification, Result, ServerCapabilities, ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js"
import { heavy } from "../base/heavy-packages.js"
import { hostLog } from "../base/host-log.js"

/**
 * Stdio servers the host runs once for many grants (`McpProxy`). One upstream process per key, which the proxy makes
 * from the server's definition, its values and the folder it starts in, so grants that would start the same process
 * share one. Each harness session reaches it over Streamable HTTP through a front of its own: an MCP `Server` that
 * answers `initialize` itself and forwards every other request to the upstream `Client`. The upstream sees ordinary
 * requests with its own ids, so nothing rewrites ids or shares a stdin stream between sessions.
 *
 * What the server asks back (sampling, elicitation, `roots/list`) goes to the session whose call is in flight, on that
 * call's own stream; a list that changed is told to every session. Nothing here logs a value or a request's arguments.
 */

type Sdk = Awaited<ReturnType<typeof heavy.mcpShared.load>>
type CallExtra = RequestHandlerExtra<ServerRequest, ServerNotification>

/** What to start: the server's command, the values its variables take, and the folder it starts in. */
export interface StdioSpec {
  /** The server's name on the list, for the log. */
  name: string
  command: string
  args: readonly string[]
  /** Its own variables, beside the default environment and nothing else of the host's. */
  values: Readonly<Record<string, string>>
  /** The `PATH` it finds its command on: the person's login shell's, as a harness's launch has it. */
  path?: string
  cwd: string
  /** How long it outlives its last grant: a launch soon after joins it instead of starting it again. 0 for a grant's own. */
  linger: number
}

/** A request through the upstream has no deadline of the host's: the harness that asked keeps its own. */
const NO_DEADLINE = 2 ** 31 - 1
/** A request the server makes with no call in flight, to a session's own stream, which might not be open. */
const UNTIED_DEADLINE = 60_000
/** Sessions one grant keeps open to one server: a harness that starts over leaves its old one behind. */
const FRONTS_PER_GRANT = 8

/** The client capability a request the server makes needs of the harness it goes to. */
function needs(request: ServerRequest): keyof ClientCapabilities | undefined {
  switch (request.method) {
    case "sampling/createMessage":
      return "sampling"
    case "elicitation/create":
      return "elicitation"
    case "roots/list":
      return "roots"
    default:
      return undefined
  }
}

/** One harness session's front: its own `Server` and transport, and its calls in flight, oldest first. */
interface Front {
  grant: string
  server: Server
  transport: StreamableHTTPServerTransport
  calls: CallExtra[]
}

class Upstream {
  readonly #sdk: Sdk
  readonly spec: StdioSpec
  readonly holders = new Set<string>()
  /** By session id, in the order they opened. */
  readonly fronts = new Map<string, Front>()
  #connected: Promise<{ client: Client; transport: StdioClientTransport }> | undefined
  /** The client of the process now running: one that closes after another started is forgotten alone. */
  #client: Client | undefined
  linger: ReturnType<typeof setTimeout> | undefined

  constructor(sdk: Sdk, spec: StdioSpec) {
    this.#sdk = sdk
    this.spec = spec
  }

  /** The upstream client, starting the process if it isn't running (first use, or it exited). */
  connected(): Promise<{ client: Client; transport: StdioClientTransport }> {
    this.#connected ??= this.#connect()
    return this.#connected
  }

  get pid(): number | undefined {
    return this.#pid
  }

  #pid: number | undefined

  async #connect(): Promise<{ client: Client; transport: StdioClientTransport }> {
    const { Client, StdioClientTransport, getDefaultEnvironment } = this.#sdk
    const transport = new StdioClientTransport({ command: this.spec.command, args: [...this.spec.args], env: { ...getDefaultEnvironment(), ...(this.spec.path && { PATH: this.spec.path }), ...this.spec.values }, cwd: this.spec.cwd, stderr: "ignore" })
    // It may ask back what a harness answers: each request goes to the session whose call is in flight (`#ask`).
    const client = new Client({ name: "mako", version: "1.0.0" }, { capabilities: { sampling: {}, elicitation: {}, roots: {} } })
    client.fallbackRequestHandler = (request, extra) => this.#ask(request, extra.signal)
    client.fallbackNotificationHandler = (notification) => this.#tell(notification)
    this.#client = client
    client.onclose = () => {
      if (this.#client !== client) return
      this.#client = undefined
      this.#connected = undefined
    }
    try {
      await client.connect(transport)
    } catch (error) {
      if (this.#client === client) {
        this.#client = undefined
        this.#connected = undefined
      }
      await client.close().catch(() => undefined)
      throw error
    }
    this.#pid = transport.pid ?? undefined
    hostLog("tools", "started a server on Mako's list", { server: this.spec.name, grants: this.holders.size })
    return { client, transport }
  }

  /** A new session of `grant`'s harness: a `Server` that answers `initialize` as the upstream did, and forwards the rest. */
  async open(grant: string): Promise<Front> {
    const { Server, StreamableHTTPServerTransport, ResultSchema } = this.#sdk
    const { client } = await this.connected()
    const instructions = client.getInstructions()
    const server = new Server(client.getServerVersion() ?? { name: this.spec.name, version: "0" }, { capabilities: frontCapabilities(client.getServerCapabilities()), ...(instructions && { instructions }) })
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        this.fronts.set(id, front)
        this.#trim(grant)
      },
    })
    const front: Front = { grant, server, transport, calls: [] }
    transport.onclose = () => {
      if (transport.sessionId && this.fronts.get(transport.sessionId) === front) this.fronts.delete(transport.sessionId)
    }
    server.fallbackRequestHandler = async (request, extra) => {
      front.calls.push(extra)
      try {
        const { client: upstream } = await this.connected()
        const progressToken = request.params?._meta?.progressToken
        return await upstream.request({ method: request.method, ...(request.params && { params: request.params }) }, ResultSchema, {
          signal: extra.signal,
          timeout: NO_DEADLINE,
          // Its progress comes back under the harness's own token.
          ...(progressToken !== undefined && { onprogress: (progress) => void extra.sendNotification({ method: "notifications/progress", params: { ...progress, progressToken } }).catch(() => undefined) }),
        })
      } finally {
        front.calls.splice(front.calls.indexOf(extra), 1)
      }
    }
    await server.connect(transport)
    return front
  }

  /** Each grant keeps its latest few sessions: a harness that started over doesn't hold every earlier one open. */
  #trim(grant: string): void {
    const own = [...this.fronts.entries()].filter(([, front]) => front.grant === grant)
    for (const [id, front] of own.slice(0, Math.max(0, own.length - FRONTS_PER_GRANT))) {
      this.fronts.delete(id)
      void front.server.close().catch(() => undefined)
    }
  }

  /**
   * A request the server makes of its client. Stdio doesn't say which call it's for, so it goes where that's certain:
   * to the one grant with calls in flight, on its oldest call's stream; with no call in flight, to a session when only
   * one grant holds the server. When calls of two grants are in flight it's refused rather than guessed, since the
   * other Thread's harness would read what it asks; `roots/list` then names no folder.
   */
  async #ask(request: JSONRPCRequest, signal: AbortSignal): Promise<Result> {
    const { ResultSchema, McpError, ErrorCode, ServerRequestSchema } = this.#sdk
    const asked = ServerRequestSchema.safeParse({ method: request.method, ...(request.params && { params: request.params }) }).data
    if (!asked) throw new McpError(ErrorCode.MethodNotFound, `${request.method} isn't a request a harness takes`)
    const fronts = [...this.fronts.values()]
    const calling = fronts.filter((front) => front.calls.length > 0)
    const grants = new Set((calling.length ? calling : fronts).map((front) => front.grant))
    const target = grants.size === 1 ? (calling[0] ?? fronts.at(-1)) : undefined
    const needed = needs(asked)
    if (!target || (needed && !target.server.getClientCapabilities()?.[needed])) {
      if (request.method === "roots/list") return { roots: [] }
      throw new McpError(ErrorCode.MethodNotFound, `${request.method} can't go through Mako now: ${target ? "the harness doesn't take it" : "more than one Thread is calling this server"}`)
    }
    if (target.calls[0]) return target.calls[0].sendRequest(asked, ResultSchema, { signal, timeout: NO_DEADLINE })
    return target.server.request(asked, ResultSchema, { signal, timeout: UNTIED_DEADLINE })
  }

  /** A notification of the server's own (a list that changed, a log line): every session hears it. */
  async #tell(notification: Notification): Promise<void> {
    const told = this.#sdk.ServerNotificationSchema.safeParse(notification).data
    if (told) await Promise.all([...this.fronts.values()].map((front) => front.server.notification(told).catch(() => undefined)))
  }

  /** Closes `grant`'s sessions. */
  forget(grant: string): void {
    for (const [id, front] of this.fronts) {
      if (front.grant !== grant) continue
      this.fronts.delete(id)
      void front.server.close().catch(() => undefined)
    }
  }

  async close(): Promise<void> {
    for (const front of this.fronts.values()) void front.server.close().catch(() => undefined)
    this.fronts.clear()
    const connected = this.#connected
    this.#connected = undefined
    this.#client = undefined
    if (connected) await connected.then(({ client }) => client.close(), () => undefined)
  }
}

/** What a front says it serves: the upstream's own capabilities, but tasks, which a front doesn't keep. */
function frontCapabilities(capabilities: ServerCapabilities | undefined): ServerCapabilities {
  const { tools, resources, prompts, logging, completions, experimental } = capabilities ?? {}
  return { ...(tools && { tools }), ...(resources && { resources }), ...(prompts && { prompts }), ...(logging && { logging }), ...(completions && { completions }), ...(experimental && { experimental }) }
}

export interface SharedServerStatus {
  name: string
  pid: number | undefined
  grants: number
  sessions: number
}

export class SharedStdioServers {
  /** By key. */
  readonly #upstreams = new Map<string, Upstream>()
  #sdk: Promise<Sdk> | undefined

  #load(): Promise<Sdk> {
    this.#sdk ??= heavy.mcpShared.load("a stdio server on Mako's list")
    return this.#sdk
  }

  /** `grant` holds the server under `key`, started now if nothing runs it. Rejects when it couldn't start. */
  async hold(key: string, grant: string, spec: StdioSpec): Promise<void> {
    const sdk = await this.#load()
    let upstream = this.#upstreams.get(key)
    if (!upstream) {
      upstream = new Upstream(sdk, spec)
      this.#upstreams.set(key, upstream)
    }
    clearTimeout(upstream.linger)
    upstream.linger = undefined
    upstream.holders.add(grant)
    await upstream.connected()
  }

  /**
   * One HTTP request of `grant`'s harness to the server under `key`: a session's `initialize` opens a front, and every
   * later request names that session. Answers on `response`.
   */
  async serve(key: string, grant: string, request: IncomingMessage, response: ServerResponse, message: JSONRPCMessage | undefined): Promise<void> {
    const upstream = this.#upstreams.get(key)
    const session = request.headers["mcp-session-id"]
    const id = Array.isArray(session) ? session[0] : session
    if (!upstream?.holders.has(grant)) {
      response.writeHead(404).end()
      return
    }
    let front = id === undefined ? undefined : upstream.fronts.get(id)
    if (id !== undefined && front?.grant !== grant) {
      answerError(response, message, 404, -32001, "Session not found")
      return
    }
    if (!front) {
      if (!message || !("method" in message) || message.method !== "initialize") {
        answerError(response, message, 400, -32000, "Bad Request: no session; start with initialize")
        return
      }
      front = await upstream.open(grant)
    }
    await front.transport.handleRequest(request, response, message)
  }

  /** `grant` lets go of everything it held; a server nobody holds stops, after its linger. */
  release(grant: string): void {
    for (const [key, upstream] of this.#upstreams) {
      if (!upstream.holders.delete(grant)) continue
      upstream.forget(grant)
      if (upstream.holders.size) continue
      const stop = () => {
        if (upstream.holders.size || this.#upstreams.get(key) !== upstream) return
        this.#upstreams.delete(key)
        void upstream.close().catch(() => hostLog("tools", "a server on Mako's list didn't stop", { server: upstream.spec.name }))
      }
      if (upstream.spec.linger > 0) upstream.linger = setTimeout(stop, upstream.spec.linger).unref()
      else stop()
    }
  }

  /** What runs now: each server's process, how many grants hold it and how many sessions reach it. */
  status(): SharedServerStatus[] {
    return [...this.#upstreams.values()].map((upstream) => ({ name: upstream.spec.name, pid: upstream.pid, grants: upstream.holders.size, sessions: upstream.fronts.size }))
  }

  /** Stops every server, held or not. */
  async close(): Promise<void> {
    const upstreams = [...this.#upstreams.values()]
    this.#upstreams.clear()
    await Promise.all(upstreams.map((upstream) => {
      clearTimeout(upstream.linger)
      return upstream.close()
    }))
  }
}

/** A JSON-RPC error with an HTTP status, for a request no session takes. */
function answerError(response: ServerResponse, message: JSONRPCMessage | undefined, status: number, code: number, text: string): void {
  const id = message && "id" in message && "method" in message ? message.id : null
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message: text } }))
}

