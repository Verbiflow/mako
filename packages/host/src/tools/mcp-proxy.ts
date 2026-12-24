import { createHash } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"
import { Readable } from "node:stream"
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js"
import { errorMessage } from "../base/error-message.js"
import { heavy } from "../base/heavy-packages.js"
import { hostLog } from "../base/host-log.js"
import { conversationServer, isMakoExternal } from "../contracts/mcp-reach.js"
import type { McpListServer } from "../contracts/mcp-skills-integrations.js"
import { throughMako, type McpList } from "./mcp-list.js"
import { deviceTools } from "./device-mcp.js"
import type { McpOAuth } from "./mcp-oauth.js"
import { HostStdioTransport } from "./stdio-server.js"

/**
 * The servers on Mako's list that name secrets, served to every harness through the binding's own endpoint
 * (`conversation-mcp.ts`, `/servers/<name>`): the harness holds the endpoint's address and its grant's token, never the
 * server's command, URL or a value. An HTTP server's requests are forwarded with its headers filled; a stdio server is
 * started by the host as its grant is handed out, in the Thread's checkout, with only the default environment and its
 * own variables, and stops with the grant. Nothing here logs a value.
 */

/** The request headers an MCP client's request carries on to an HTTP server, and those its answer carries back. */
const FORWARDED = ["accept", "content-type", "mcp-session-id", "mcp-protocol-version", "last-event-id"] as const
const RETURNED = ["content-type", "mcp-session-id", "mcp-protocol-version"] as const

/** JSON-RPC's error for a request a stdio server is asked through Mako that it can't take (sampling, elicitation, roots). */
const NOT_THROUGH_MAKO = -32601

/** One list of servers a conversation reaches through Mako: Mako's own, or its Thread's (`ThreadServers`). */
type ServedList = Pick<McpList, "listed" | "served" | "values" | "signInKey"> & Partial<Pick<McpList, "enrollment" | "release">>

export interface McpProxyDeps {
  list: ServedList
  /** The Thread's own servers for a conversation (`mcp` tool, scope thread), which only its launches get. */
  threadList?(conversationId: string): (ServedList & Pick<McpList, "now">) | undefined
  /** The checkout a conversation's agent works in: where its stdio servers start. */
  cwd(conversationId: string): string | undefined
  fetch?: typeof fetch
  /** The sign-ins of servers that ask for one (`McpOAuth`), and the person's card when one isn't there (`McpTool.askSignIn`). */
  oauth?: Pick<McpOAuth, "token" | "unauthorized" | "callback"> & Partial<Pick<McpOAuth, "deviceToken" | "deviceLogin">>
  signInNeeded?(conversationId: string, server: string, thread: boolean): void
  /** A cloud machine's host: what a server waits on (a value, a sign-in) lives on the person's device, and a client hears so. */
  onMachine?: boolean
  /**
   * The PATH a stdio server starts on: the login shell's, so it finds the `node` or `uvx` a harness's launch would. An
   * app opened from the Finder has launchd's otherwise.
   */
  path?(): Promise<string | undefined>
}

/** One grant's running stdio server, and the requests it hasn't answered yet. */
interface Running {
  transport: HostStdioTransport
  answers: Map<string | number, (message: JSONRPCMessage) => void>
  /** It answered an `initialize`: another one is a client starting over. */
  initialized: boolean
}

export class McpProxy {
  readonly #deps: McpProxyDeps
  /** A running grant cannot follow a server name into a different account. */
  readonly #enrollments = new Map<string, ServedList["enrollment"]>()
  /** By grant, then server name. */
  readonly #running = new Map<string, Map<string, Promise<Running>>>()
  /** The conversation each open grant is for: the borrower its values were lent to. */
  readonly #conversations = new Map<string, string>()

  constructor(deps: McpProxyDeps) {
    this.#deps = deps
  }

  deviceTools() {
    return deviceTools(this.#deps)
  }

  /**
   * The names a launch under `grant` is handed, as last read: on, naming secrets, with every value saved. Each stdio
   * one starts now, as the harness launches: every harness connects to its servers as it starts, and one that doesn't
   * wait for a slow one (Grok) would leave it unconnected for the turn.
   */
  open(grant: string, conversationId: string): string[] {
    this.#enrollments.set(grant, this.#deps.list.enrollment)
    this.#conversations.set(grant, conversationId)
    // A Thread's own servers all go through here, with values or without: none is projected into a harness's config.
    const own = this.#deps.threadList?.(conversationId)
    // Mako's remote server for outside agents never reaches a Thread, under any name (`isMakoExternal`).
    const served = [...(own?.now().filter((server) => server.enabled).map((server) => ({ server, list: own })) ?? []), ...this.#deps.list.served(this.#deps.cwd(conversationId)).map((server) => ({ server, list: this.#deps.list }))]
      .filter(({ server }) => !conversationServer(server.name) && !isMakoExternal({ name: server.name, url: server.transport === "stdio" ? undefined : server.url }))
    for (const { server, list } of served) if (server.transport === "stdio") void this.#start(grant, conversationId, server, list).catch(() => undefined)
    return [...new Set(served.map(({ server }) => server.name))]
  }

  /** The server `name` a conversation reaches: its Thread's own first, then Mako's list's. */
  async #find(conversationId: string, name: string): Promise<{ server: McpListServer; list: ServedList } | undefined> {
    for (const list of [this.#deps.threadList?.(conversationId), this.#deps.list]) {
      const server = list && (await list.listed()).find((each) => each.name === name && each.enabled && (list !== this.#deps.list || throughMako(each)))
      if (list && server) return { server, list }
    }
    return undefined
  }

  /**
   * One request from a harness to `name` under `grant`: a POST's `message` as read from `body`, its text, or a DELETE
   * ending an HTTP server's session. Answers on `response` and never throws: an MCP client hears a JSON-RPC error, or a
   * status, for what didn't go.
   */
  async handle(grant: string, conversationId: string, name: string, request: IncomingMessage, response: ServerResponse, body: string, message: JSONRPCMessage | undefined, signal: AbortSignal): Promise<void> {
    const found = await this.#find(conversationId, name)
    if (!found || signal.aborted || conversationServer(name) || !this.#enrollments.has(grant) || (found.list === this.#deps.list && this.#enrollments.get(grant) !== found.list.enrollment)) {
      response.writeHead(404).end()
      return
    }
    const { server, list } = found
    try {
      if (server.transport === "stdio") await this.#stdio(grant, conversationId, server, list, response, message, signal)
      else await this.#http(grant, conversationId, server, list, request, response, body, message, signal)
    } catch (error) {
      hostLog("tools", "a server on Mako's list didn't answer", { server: name, problem: errorMessage({ error }).slice(0, 200) })
      if (!response.headersSent) response.writeHead(502, { "content-type": "text/plain" })
      response.end()
    }
  }

  /**
   * Stops every stdio server a grant started and releases the leases its values were lent under: nothing of the grant
   * uses them now, and released they no longer stand live in the device's borrowing state until they expire a day on.
   */
  close(grant: string): void {
    this.#enrollments.delete(grant)
    const conversationId = this.#conversations.get(grant)
    this.#conversations.delete(grant)
    const running = this.#running.get(grant)
    this.#running.delete(grant)
    const stopped = [...(running?.values() ?? [])].map((started) => started.then((each) => each.transport.close(), () => undefined))
    if (conversationId !== undefined) void Promise.all(stopped).then(() => this.#release(grant, conversationId))
  }

  /** Releases a grant's leases on each list its servers came from: Mako's and its Thread's own. */
  async #release(grant: string, conversationId: string): Promise<void> {
    const prefix = `${grantCorrelation(grant)}:`
    for (const list of new Set([this.#deps.list, this.#deps.threadList?.(conversationId)]))
      try {
        await list?.release?.(conversationId, prefix)
      } catch (error) {
        hostLog("tools", "a closed grant's leases weren't released", { problem: errorMessage({ error }).slice(0, 200) })
      }
  }

  /** A grant's values, lent under its lease; released again if it closed while they were lent, so none outlives it. */
  async #values(grant: string, conversationId: string, server: McpListServer, list: ServedList): ReturnType<ServedList["values"]> {
    const values = await list.values(server, leaseOf(grant, conversationId, server))
    if (!this.#enrollments.has(grant)) {
      await this.#release(grant, conversationId)
      throw new Error("The grant closed while its values were lent")
    }
    return values
  }

  async #http(grant: string, conversationId: string, server: Extract<McpListServer, { transport: "http" | "sse" }>, list: ServedList, request: IncomingMessage, response: ServerResponse, body: string, message: JSONRPCMessage | undefined, signal: AbortSignal): Promise<void> {
    const key = list.signInKey(server.name)
    const values = await this.#values(grant, conversationId, server, list)
    if ("missing" in values) {
      answerMissing(response, message, server.name, values.missing, this.#deps.onMachine)
      return
    }
    const headers = new Headers()
    for (const header of FORWARDED) {
      const value = request.headers[header]
      if (value !== undefined) headers.set(header, String(value))
    }
    for (const [header, value] of Object.entries(values.values)) headers.set(header, value)
    // A server that signs in: the host sets its token, refreshed as needed; without one the person is asked to sign in.
    const oauth = server.auth === "oauth" ? this.#deps.oauth : undefined
    const own = list !== this.#deps.list
    const sent = await oauth?.token(key)
    if (oauth) {
      if (!sent) return this.#needsSignIn(conversationId, server.name, own, response, message)
      headers.set("authorization", `Bearer ${sent.token}`)
    }
    const method = request.method === "DELETE" ? "DELETE" : "POST"
    const send = () => {
      signal.throwIfAborted()
      return (this.#deps.fetch ?? fetch)(server.url, { method, headers, ...(method === "POST" && { body }), signal, redirect: "error" })
    }
    let upstream = await send()
    if (oauth && sent && upstream.status === 401) {
      await upstream.body?.cancel().catch(() => undefined)
      const token = await oauth.unauthorized(key, server.url, sent)
      if (!token) return this.#needsSignIn(conversationId, server.name, own, response, message)
      headers.set("authorization", `Bearer ${token}`)
      upstream = await send()
    }
    const returned: Record<string, string> = {}
    for (const header of RETURNED) {
      const value = upstream.headers.get(header)
      if (value !== null) returned[header] = value
    }
    response.writeHead(upstream.status, returned)
    if (!upstream.body) {
      response.end()
      return
    }
    // SAFETY: the DOM and Node's ReadableStream types describe the same stream fetch returns here.
    await new Promise<void>((resolve, reject) => Readable.fromWeb(upstream.body as never).on("error", reject).pipe(response).on("finish", resolve).on("error", reject))
  }

  /** A server that isn't signed in: the client hears so, and the person is asked on its card. */
  #needsSignIn(conversationId: string, server: string, own: boolean, response: ServerResponse, message: JSONRPCMessage | undefined): void {
    this.#deps.signInNeeded?.(conversationId, server, own)
    const id = message && "id" in message && "method" in message ? message.id : undefined
    const text = this.#deps.onMachine ? `${server} needs the person's sign-in, which lives on their own device: a cloud machine doesn't hold its token.` : `${server} needs the person to sign in: Mako asked them on a card.`
    if (id === undefined) response.writeHead(202).end()
    else response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32002, message: text } }))
  }

  #endpoint: string | undefined

  /** Mako's loopback listener is up at `base` (`http://127.0.0.1:<port>`): where a sign-in's redirect comes back to. */
  listening(base: string): void {
    this.#endpoint = base
  }

  endpoint(): string | undefined {
    return this.#endpoint
  }

  /** The authorization server's redirect to Mako's loopback listener (`McpOAuth.callback`). */
  async callback(url: URL): Promise<{ status: number; body: string }> {
    return (await this.#deps.oauth?.callback(url)) ?? { status: 404, body: "" }
  }

  async #stdio(grant: string, conversationId: string, server: Extract<McpListServer, { transport: "stdio" }>, list: ServedList, response: ServerResponse, message: JSONRPCMessage | undefined, signal: AbortSignal): Promise<void> {
    if (!message) {
      response.writeHead(405).end()
      return
    }
    const initializing = "method" in message && message.method === "initialize"
    // A client that starts over (a second `initialize`) gets a new process: a server answers `initialize` once.
    if (initializing && (await this.#running.get(grant)?.get(server.name)?.catch(() => undefined))?.initialized) this.#stop(grant, server.name)
    signal.throwIfAborted()
    let running: Running
    try {
      running = await this.#start(grant, conversationId, server, list)
    } catch (error) {
      if (error instanceof MissingValues) {
        answerMissing(response, message, server.name, error.missing, this.#deps.onMachine)
        return
      }
      throw error
    }
    signal.throwIfAborted()
    if (!("method" in message) || !("id" in message)) {
      await running.transport.send(message)
      response.writeHead(202).end()
      return
    }
    const id = message.id
    const answered = new Promise<JSONRPCMessage>((resolve, reject) => {
      running.answers.set(id, resolve)
      signal.addEventListener("abort", () => {
        running.answers.delete(id)
        reject(signal.reason)
      }, { once: true })
    })
    await running.transport.send(message)
    const answer = await answered
    if (initializing) running.initialized = true
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer))
  }

  #start(grant: string, conversationId: string, server: Extract<McpListServer, { transport: "stdio" }>, list: ServedList): Promise<Running> {
    const servers = this.#running.get(grant) ?? new Map<string, Promise<Running>>()
    this.#running.set(grant, servers)
    const known = servers.get(server.name)
    if (known) return known
    const started = (async (): Promise<Running> => {
      const values = await this.#values(grant, conversationId, server, list)
      if ("missing" in values) throw new MissingValues(values.missing)
      const { getDefaultEnvironment } = await heavy.mcpStdioClient.load("a stdio server on Mako's list")
      const cwd = this.#deps.cwd(conversationId)
      const path = await this.#deps.path?.()
      const transport = new HostStdioTransport({ name: server.name, command: server.command, args: server.args, env: { ...getDefaultEnvironment(), ...(path && { PATH: path }), ...values.values }, ...(cwd && { cwd }) })
      const running: Running = { transport, answers: new Map(), initialized: false }
      transport.onmessage = (message) => {
        if ("id" in message && message.id !== undefined && !("method" in message)) {
          running.answers.get(message.id)?.(message)
          running.answers.delete(message.id)
        } else if ("id" in message && "method" in message) {
          // A request of the server's own (sampling, elicitation, roots): an HTTP client here can't be asked it.
          void transport.send({ jsonrpc: "2.0", id: message.id, error: { code: NOT_THROUGH_MAKO, message: "Not available through Mako's endpoint" } })
        }
      }
      transport.onclose = () => {
        if (servers.get(server.name) === started) servers.delete(server.name)
      }
      if (this.#running.get(grant) !== servers) throw new Error("This task grant is no longer active")
      await transport.start()
      hostLog("tools", "started a server on Mako's list", { server: server.name, conversation: conversationId })
      return running
    })()
    servers.set(server.name, started)
    started.catch(() => servers.delete(server.name))
    return started
  }

  #stop(grant: string, name: string): void {
    const started = this.#running.get(grant)?.get(name)
    if (!started) return
    this.#running.get(grant)?.delete(name)
    void started.then((each) => each.transport.close(), () => undefined)
  }
}

class MissingValues extends Error {
  readonly missing: string[]
  constructor(missing: string[]) {
    super(`Missing ${missing.join(", ")}`)
    this.missing = missing
  }
}

/** A JSON-RPC error naming what the person hasn't given yet, for the request it answers. */
function answerMissing(response: ServerResponse, message: JSONRPCMessage | undefined, server: string, missing: string[], onMachine = false): void {
  const id = message && "id" in message && "method" in message ? message.id : undefined
  const them = missing.length === 1 ? "it" : "them"
  const text = onMachine
    ? `${server} needs ${missing.join(", ")}, which ${missing.length === 1 ? "lives" : "live"} on the person's own device: a cloud machine doesn't get ${them}.`
    : `${server} needs ${missing.join(", ")}: the person gives ${them} on the card Mako showed them, or in Settings › Integrations › MCP servers.`
  if (id === undefined) response.writeHead(202).end()
  else response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32002, message: text } }))
}

/**
 * The lease a grant's requests to one server take its values under: the conversation, one lease per grant and server.
 * The grant is a bearer token, so the lease log names it by a digest.
 */
function leaseOf(grant: string, conversationId: string, server: McpListServer) {
  return { thread: conversationId, correlationId: `${grantCorrelation(grant)}:${server.name}` }
}

/** What every lease a grant takes is correlated by, before its server's name. */
function grantCorrelation(grant: string): string {
  return `mcp-proxy:${createHash("sha256").update(grant).digest("hex").slice(0, 16)}`
}
