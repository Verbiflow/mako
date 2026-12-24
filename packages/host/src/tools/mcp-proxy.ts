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
import type { McpFailures } from "./mcp-failures.js"
import { LazyStdio } from "./lazy-stdio.js"
import { HostStdioTransport } from "./stdio-server.js"
import { StdioListings, stdioKey, type StdioDefinition } from "./stdio-listings.js"

/**
 * The servers on Mako's list that name secrets, served to every harness through the binding's own endpoint
 * (`conversation-mcp.ts`, `/servers/<name>`): the harness holds the endpoint's address and its grant's token, never the
 * server's command, URL or a value. An HTTP server's requests are forwarded with its headers filled; a stdio server is
 * started by the host in the Thread's checkout, with only the default environment and its own variables, when its
 * agent first needs it (`LazyStdio`), and stops with the grant. A harness's own stdio servers, and those projected from
 * another harness's file, can be served here too (`openStdio`), started the same way in the environment the harness
 * would have given them. Nothing here logs a value.
 */

/** The request headers an MCP client's request carries on to an HTTP server, and those its answer carries back. */
const FORWARDED = ["accept", "content-type", "mcp-session-id", "mcp-protocol-version", "last-event-id"] as const
const RETURNED = ["content-type", "mcp-session-id", "mcp-protocol-version"] as const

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
  /** What stdio servers answered as they started, which a launch's handshake and listings are answered from. */
  listings?: StdioListings
  /** Stdio servers that failed to start, which launches leave out until their wait is over. */
  failures?: McpFailures
}

/**
 * A stdio server a harness would have started itself, which Mako starts for a grant in its place, on its first call:
 * one of the harness's own, or one projected from another harness's file. Its values are read as it starts.
 */
export interface HandedStdio {
  name: string
  command: string
  args: readonly string[]
  /** The names of the variables its definition sets, whose values `values` reads. */
  envNames: readonly string[]
  values(): Promise<Record<string, string>>
  /** The environment its harness would have started it in. */
  env: NodeJS.ProcessEnv
}

export class McpProxy {
  readonly #deps: McpProxyDeps
  /** A running grant cannot follow a server name into a different account. */
  readonly #enrollments = new Map<string, ServedList["enrollment"]>()
  /** By grant, then server name. */
  readonly #running = new Map<string, Map<string, LazyStdio>>()
  /** The harnesses' own stdio servers each grant reaches here (`openStdio`), by grant, then name. */
  readonly #handed = new Map<string, Map<string, HandedStdio>>()
  readonly #listings: StdioListings
  /** The conversation each open grant is for: the borrower its values were lent to. */
  readonly #conversations = new Map<string, string>()

  constructor(deps: McpProxyDeps) {
    this.#deps = deps
    this.#listings = deps.listings ?? new StdioListings()
  }

  deviceTools() {
    return deviceTools(this.#deps)
  }

  /** What stdio servers answered as they started: a harness's tool budget measures listings from here (`ToolListings`). */
  get listings(): StdioListings {
    return this.#listings
  }

  /**
   * The names a launch under `grant` is handed, as last read: on, naming secrets, with every value saved, and not
   * waiting after failed starts (`McpFailures`). A stdio one whose handshake isn't kept yet starts now, as the harness
   * launches: every harness connects to its servers as it starts, and one that doesn't wait for a slow one (Grok)
   * would leave it unconnected for the turn. One whose handshake is kept starts on its first call.
   */
  open(grant: string, conversationId: string): string[] {
    this.#enrollments.set(grant, this.#deps.list.enrollment)
    this.#conversations.set(grant, conversationId)
    // A Thread's own servers all go through here, with values or without: none is projected into a harness's config.
    const own = this.#deps.threadList?.(conversationId)
    // Mako's remote server for outside agents never reaches a Thread, under any name (`isMakoExternal`).
    const served = [...(own?.now().filter((server) => server.enabled).map((server) => ({ server, list: own })) ?? []), ...this.#deps.list.served(this.#deps.cwd(conversationId)).map((server) => ({ server, list: this.#deps.list }))]
      .filter(({ server }) => !conversationServer(server.name) && !isMakoExternal({ name: server.name, url: server.transport === "stdio" ? undefined : server.url }))
      .filter(({ server }) => server.transport !== "stdio" || !this.#deps.failures?.backoffNow(stdioKey(listedDefinition(server))))
    for (const { server, list } of served) if (server.transport === "stdio") void this.#listed(grant, conversationId, server, list).warm()
    return [...new Set(served.map(({ server }) => server.name))]
  }

  /**
   * Serves `server`, a stdio server its harness would have started, to `grant` on Mako's endpoint, as `/servers/<name>`
   * is: the harness is handed that address in its place. False where it's better left to the harness: it waits after
   * failed starts, or it asks its client things Mako's endpoint can't pass on (`StdioListings.asks`).
   */
  async openStdio(grant: string, conversationId: string, server: HandedStdio): Promise<boolean> {
    if (!this.#enrollments.has(grant) || conversationServer(server.name)) return false
    const key = stdioKey(server)
    if ((await this.#listings.get(key))?.asks || (await this.#deps.failures?.backoff(key))) return false
    if (!this.#enrollments.has(grant)) return false
    const handed = this.#handed.get(grant) ?? new Map<string, HandedStdio>()
    this.#handed.set(grant, handed)
    handed.set(server.name, server)
    void this.#session(grant, conversationId, server.name, server, () => this.#spawnHanded(conversationId, server)).warm()
    return true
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
    const handed = this.#handed.get(grant)?.get(name)
    if (handed) {
      try {
        await this.#answer(this.#session(grant, conversationId, name, handed, () => this.#spawnHanded(conversationId, handed)), response, message, signal)
      } catch (error) {
        hostLog("tools", "a harness's stdio server didn't answer through Mako", { server: name, problem: errorMessage({ error }).slice(0, 200) })
        if (!response.headersSent) response.writeHead(502, { "content-type": "text/plain" })
        response.end()
      }
      return
    }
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
    this.#handed.delete(grant)
    const stopped = [...(running?.values() ?? [])].map((session) => session.close().catch(() => undefined))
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
    try {
      await this.#answer(this.#listed(grant, conversationId, server, list), response, message, signal)
    } catch (error) {
      if (!(error instanceof MissingValues)) throw error
      answerMissing(response, message, server.name, error.missing, this.#deps.onMachine)
    }
  }

  /** One message to a grant's stdio server, answered on `response`: a request with its answer, a notification with 202. */
  async #answer(session: LazyStdio, response: ServerResponse, message: JSONRPCMessage | undefined, signal: AbortSignal): Promise<void> {
    if (!message) {
      response.writeHead(405).end()
      return
    }
    const answer = await session.handle(message, signal)
    if (answer === undefined) response.writeHead(202).end()
    else response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer))
  }

  /** A grant's session with one of the servers on a list, its values lent as it starts. */
  #listed(grant: string, conversationId: string, server: Extract<McpListServer, { transport: "stdio" }>, list: ServedList): LazyStdio {
    return this.#session(grant, conversationId, server.name, listedDefinition(server), async () => {
      const values = await this.#values(grant, conversationId, server, list)
      if ("missing" in values) throw new MissingValues(values.missing)
      const { getDefaultEnvironment } = await heavy.mcpStdioClient.load("a stdio server on Mako's list")
      const cwd = this.#deps.cwd(conversationId)
      const path = await this.#deps.path?.()
      return new HostStdioTransport({ name: server.name, command: server.command, args: server.args, env: { ...getDefaultEnvironment(), ...(path && { PATH: path }), ...values.values }, ...(cwd && { cwd }) })
    })
  }

  /** A harness's own server's process, in the environment and folder its harness would have started it in. */
  async #spawnHanded(conversationId: string, server: HandedStdio): Promise<HostStdioTransport> {
    const cwd = this.#deps.cwd(conversationId)
    const values = await server.values()
    return new HostStdioTransport({ name: server.name, command: server.command, args: server.args, env: { ...server.env, ...values }, ...(cwd && { cwd }) })
  }

  #session(grant: string, conversationId: string, name: string, definition: StdioDefinition, spawn: () => Promise<HostStdioTransport>): LazyStdio {
    const sessions = this.#running.get(grant) ?? new Map<string, LazyStdio>()
    this.#running.set(grant, sessions)
    const known = sessions.get(name)
    if (known) return known
    const cwd = this.#deps.cwd(conversationId)
    const session = new LazyStdio(name, definition, async () => {
      if (this.#running.get(grant) !== sessions) throw new Error("This task grant is no longer active")
      const transport = await spawn()
      hostLog("tools", "starting a stdio server for a conversation", { server: name, conversation: conversationId })
      return transport
    }, { listings: this.#listings, ...this.#deps.failures && { failures: this.#deps.failures }, ...cwd && { cwd } })
    sessions.set(name, session)
    return session
  }
}

/** A server on a list as Mako starts it: its variables are the secrets it names. */
function listedDefinition(server: Extract<McpListServer, { transport: "stdio" }>): StdioDefinition {
  return { command: server.command, args: server.args, envNames: server.secrets }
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
