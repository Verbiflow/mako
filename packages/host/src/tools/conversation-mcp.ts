import { AgentListPages } from "../base/agent-list-pages.js"
import type { ControlAgentOperation } from "@mako/control-runtime/mcp"
import type { JsonValue } from "@mako/control"
import type { ToolSteps } from "../contracts/tool-steps.js"
import { buildWaitOf } from "../contracts/build-gate.js"
import { randomBytes } from "node:crypto"
import { createServer, type IncomingMessage } from "node:http"
import { z } from "zod"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import type { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import { COMPUTER_MANIFEST } from "./computer-manifest.js"
import { part, runExcerpt, scrubRun } from "../base/diagnostic-output.js"
import { configuredListenPort } from "../base/listen-port.js"
import { heavy } from "../base/heavy-packages.js"
import { MAKO_SERVER_INSTRUCTIONS } from "../contracts/primer.js"
import { FIELD_WORDS_PARAM, INSTRUCTIONS_PARAM } from "../contracts/mcp-reach.js"
import { hostLog } from "../base/host-log.js"
import { compactToolLists } from "./compact-schema.js"
import { fitsReply, RETAINED, RETAINED_PREVIEW, retainLogLines, retainText, saveOutput } from "../base/retained-output.js"
import { retainMakoReply } from "./retained-json.js"
import type { HandedStdio, McpProxy } from "./mcp-proxy.js"
import { OAUTH_CALLBACK_PATH } from "./mcp-oauth.js"
import { fitTools, OverflowServers, registerOverflowTools, ToolListings, type HandedServer, type Launch } from "./tool-overflow.js"
import { heardToolCalls, type ToolCallHeard } from "../base/tool-refusals.js"

/** Whose agents call: it throws unless `bindingId` is the conversation's binding that is running now. */
interface AgentOwner {
  authorizeAgent(conversationId: string, bindingId: string): void
}

/**
 * Adds tools to the `mako` server; `conversationId` throws once the agent's grant no longer holds. `conversation` is the
 * grant's conversation, read without authorizing (a server built as its agent launches has no turn yet), to shape what
 * the server lists and never to act on; a warmed server has none.
 */
export type MakoTools = (server: McpServer, conversationId: () => string, conversation: string | undefined, pages?: AgentListPages) => void

/** A running agent's grant to Mako's servers, all opened with `token`; `makoUrl` when the host serves `mako`. */
export interface ToolGrant {
  token: string
  computerUrl: string
  makoUrl?: string
  /** The servers on Mako's list it reaches through this endpoint (`McpProxy`), by name. */
  servers?: Array<{ name: string; url: string }>
  /**
   * Serves a stdio server the harness would start itself (its own, or one projected from another harness's file) on
   * this endpoint instead, started on its agent's first call (`McpProxy.openStdio`): its address, which the harness is
   * handed under the same name with `token`, or undefined where the harness should start it itself.
   */
  stdio?: (server: HandedStdio) => Promise<string | undefined>
  /**
   * The same `mako` server built in this process, for an SDK that runs a
   * server instance beside its agent (Claude's `type: "sdk"`). Each call is
   * held to the grant as an HTTP call is.
   */
  makoServer?: () => Promise<McpServer>
  /**
   * For a harness that keeps only what fits a tool budget (`LayerCapabilities.toolBudget`): of the servers a launch
   * would hand it, those that fit (`fitTools`), Mako's own first. The rest are reached through `mako`'s `more_tools` and
   * `call_tool` for as long as the grant holds; a later fit replaces them.
   */
  fitTools?: (servers: readonly HandedServer[], budget: number, launch: Launch) => Promise<HandedServer[]>
  /** Whether `tool` is one the `mako` server listed to this grant's agent as read-only (`readOnlyHint`). */
  readOnlyTool?: (tool: string) => boolean
}

/** `conversationId` for a scope's calls, throwing once its grant no longer holds. */
function scopeAuthorizer(owner: AgentOwner, scope: Scope): () => string {
  return () => {
    if (scope.lifetime.signal.aborted) throw new Error("This task grant is no longer active")
    owner.authorizeAgent(scope.conversationId, scope.bindingId)
    return scope.conversationId
  }
}

interface Scope {
  pages: AgentListPages
  conversationId: string
  bindingId: string
  lifetime: AbortController
  /** Calls under way, by path and JSON-RPC id: each server's client numbers its own requests. */
  controlRequests: Map<string, AbortController>
  /** The person's servers its harness wasn't handed (`fitTools`), which `mako` reaches. */
  overflow?: OverflowServers
  /** The `mako` tools its agent was listed as read-only (`ToolGrant.readOnlyTool`). */
  readOnly: Set<string>
  /** Every `mako` tool its agent was last listed, and when: absent until its harness first asks for the list. */
  listed?: { names: ReadonlySet<string>; at: number }
  /** Its `mako` server registered once for each set of inputs its requests had (`MakoTemplate`), the newest last. */
  templates: Map<string, MakoTemplate>
}

/** A request handler as a server installs it: the request's schema and what answers it. */
type Installed = Parameters<McpServer["server"]["setRequestHandler"]>
/** What one of them answers. */
type Answered = Awaited<ReturnType<Installed[1]>>

/**
 * A grant's `mako` server with every tool registered from one set of inputs (`RegisteredFrom`): the request handlers it
 * installed, wrapped by every layer `registerMako` adds, and its listing once listed. Each HTTP request answers with a
 * bare server carrying these handlers, where it built and registered the whole server before (1.7 ms of registering
 * and 9 ms of listing each time, `npm run bench:mako-mcp`). Never connected; nothing to close.
 */
interface MakoTemplate {
  handlers: Installed[]
  listing?: Promise<Answered>
}

/** Sets of inputs a grant keeps a server for: a Thread switches between two or three as its turns start and end. */
const TEMPLATES_KEPT = 4

/**
 * What a conversation's tools are registered from, besides its grant's own (the URL's listing options and the servers
 * kept behind `more_tools`): its role, whether it's in an automation run, its access as a turn reads it, whether its
 * simulators are offered. Equal inputs register equal tools. Every registrar that reads something as it registers,
 * not only as a tool runs, must have it said here; a host without one builds every request's server whole.
 */
export type RegisteredFrom = (conversation: string, authorized: () => string) => string

/** What an agent reads about the `mako` server before calling any of its tools (`contracts/primer.ts`). */
export const MAKO_INSTRUCTIONS = MAKO_SERVER_INSTRUCTIONS

/**
 * The `mako` server's options for a request to `url`. `?instructions=0`
 * (`withoutInstructions`) serves it with none, for a harness that hears
 * them as Mako's `server` block instead: Codex repeats a server's
 * instructions on every one of its tools a lookup returns.
 */
function makoServerOptions(url: string | undefined): { instructions?: string } {
  const query = url?.split("?", 2)[1]
  return new URLSearchParams(query).get(INSTRUCTIONS_PARAM) === "0" ? {} : { instructions: MAKO_INSTRUCTIONS }
}

type Route = "computer" | "mako"

/**
 * A harness's command hook posting one tool call (`/calls/<pre|post|before>`):
 * what it prints back, decided for the grant's conversation and its provider
 * binding. A hook that gets no answer goes on, so a failure here never stops a
 * call. The answer may wait: the harness holds the tool until it comes, as a
 * turn's checkpoint holds its first write (`WriteHolds`), or a build its slot
 * (`BuildGate`): `waitMs`, from the hook's address (`buildWaitOf`), is how long
 * its hook lets a build wait.
 */
type CallGate = (conversationId: string, event: CallGateEvent, body: JsonValue, binding: string, waitMs: number) => JsonValue | undefined | Promise<JsonValue | undefined>

/**
 * `pre` and `post` hook a call before and after it runs; `before` is a harness that reads a note before the call as
 * well as a deny; `hook` is one command for every event, which names its event in what it posts (agy's), answered
 * with nothing (an empty body) where Mako has nothing to say.
 */
type CallGateEvent = "pre" | "post" | "before" | "hook"

const GATE_PATHS: ReadonlyMap<string, CallGateEvent> = new Map([["/calls/pre", "pre"], ["/calls/post", "post"], ["/calls/before", "before"], ["/calls/hook", "hook"]])

function gatePath(url: string | undefined): CallGateEvent | undefined {
  return GATE_PATHS.get(url?.split("?", 1)[0] ?? "")
}

const SERVERS_PATH = "/servers/"
/** What a client asks of a server on Mako's list to connect and see what it offers, which acts on nothing. */
const HANDSHAKE = /^(initialize|ping|notifications\/.+|(tools|prompts|resources|resources\/templates)\/list)$/

/** By path alone: OpenCode adds its own query (`?codemode=false`) to every server's address. */
function routeOf(url: string | undefined): Route | undefined {
  const path = url?.split("?", 1)[0]
  if (path === "/computer") return "computer"
  if (path === "/mako") return "mako"
  return undefined
}

/** The server on Mako's list a request is for (`/servers/<name>`), by path alone. */
function listedServerOf(url: string | undefined): string | undefined {
  const path = url?.split("?", 1)[0]
  return path?.startsWith(SERVERS_PATH) ? decodeURIComponent(path.slice(SERVERS_PATH.length)) : undefined
}

async function readBody(request: IncomingMessage, maxBytes: number) {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytes += buffer.length
    if (bytes > maxBytes)
      throw new Error("Request exceeds the control message limit")
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString("utf8")
}

/**
 * Mako's servers for a running agent, over MCP: `/computer` for browser and
 * computer use, `/mako` for the Thread's worktree, pull request, app and recipe, and `/servers/<name>` for each server
 * on Mako's list that names secrets (`proxy`), whose values only the host holds.
 * Loopback only, and handed to each agent in its launch, never written to an
 * agent app's own settings. Credentials are ephemeral and scoped to a
 * currently executing provider binding; one grant opens both. A provider can stay resident for days, including
 * between turns: its grant ends with explicit binding revocation or server closure, not elapsed wall time. Each
 * operation still checks the current binding and running turn through `authorizeAgent`.
 */
export async function startConversationMcp(
  owner: AgentOwner,
  control: (bindingId: string, operation: ControlAgentOperation, signal: AbortSignal, steps?: (steps: ToolSteps) => void) => Promise<JsonValue>,
  makoTools: readonly MakoTools[] = [],
  gate?: CallGate,
  /** Hears a conversation's running js call's steps as they change, and `null` once it answered. */
  stepsOf?: (conversationId: string, steps: ToolSteps | null) => void,
  /** Where a conversation's oversized answers are kept (`retainText`): its Thread's scratch folder, as it launched. */
  outputs?: (conversationId: string) => string | undefined,
  proxy?: Pick<McpProxy, "open" | "openStdio" | "handle" | "close" | "callback" | "listening"> & Partial<Pick<McpProxy, "listings">>,
  /** Hears each `mako` tool call a conversation's agent made and how it went (`ToolRefusals`), its harness read by `harnessOf`. */
  calls?: { heard(call: ToolCallHeard): void; harnessOf(conversationId: string): string | undefined },
  /** What a conversation's tools are registered from (`RegisteredFrom`): with it, each grant registers once for each. */
  registeredFrom?: RegisteredFrom
) {
  const scopes = new Map<string, Scope>()
  const retire = (token: string, scope: Scope, reason: "revoked" | "server-closed") => {
    scope.lifetime.abort()
    for (const pending of scope.controlRequests.values()) pending.abort()
    proxy?.close(token)
    void scope.overflow?.close()
    scopes.delete(token)
    hostLog("agent-tools", "retired a task grant", { conversation: scope.conversationId, binding: scope.bindingId, reason })
  }
  const serveMako = makoTools.length > 0
  /** The `mako` server's tools for a grant's conversation, each schema listed compact (`compactToolLists`). */
  const registerMako = (mako: McpServer, conversationId: () => string, conversation: string | undefined, url?: string, scope?: Scope, pages = scope?.pages) => {
    compactToolLists(mako, { fieldWords: new URLSearchParams(url?.split("?", 2)[1]).get(FIELD_WORDS_PARAM) !== "0" })
    guardToolCalls(mako, conversationId, () => conversation === undefined ? undefined : outputs?.(conversation))
    if (conversation !== undefined && calls) heardToolCalls(mako, (tool, code) => {
      const harness = calls.harnessOf(conversation)
      calls.heard({ door: "mcp", tool, conversation, ...(code !== undefined && { code }), ...(harness && { harness }) })
    })
    if (scope) noteListing(mako, scope)
    const overflow = scope?.overflow
    for (const register of makoTools) register(mako, conversationId, conversation, pages)
    if (overflow?.names.length) registerOverflowTools(mako, overflow, conversationId)
  }
  /**
   * The grant's server registered from what this request's tools are registered from (`MakoTemplate`), registering it
   * when no request of the grant had those inputs yet; undefined without `registeredFrom`.
   */
  const templateOf = (Server: typeof McpServer, scope: Scope, authorized: () => string, url: string | undefined): MakoTemplate | undefined => {
    if (!registeredFrom) return undefined
    const query = new URLSearchParams(url?.split("?", 2)[1])
    const key = JSON.stringify([query.get(FIELD_WORDS_PARAM), query.get(INSTRUCTIONS_PARAM), registeredFrom(scope.conversationId, authorized)])
    const kept = scope.templates.get(key)
    if (kept) {
      scope.templates.delete(key)
      scope.templates.set(key, kept)
      return kept
    }
    const template: MakoTemplate = { handlers: [] }
    const mako = new Server({ name: "mako", version: "1.0.0" })
    // Installed before `registerMako`'s layers, so each handler comes here with all of them around it.
    const set = mako.server.setRequestHandler.bind(mako.server)
    mako.server.setRequestHandler = (...installed: Installed) => {
      template.handlers.push(installed)
      return set(...installed)
    }
    registerMako(mako, authorized, scope.conversationId, url, undefined, scope.pages)
    scope.templates.set(key, template)
    for (const old of scope.templates.keys()) if (scope.templates.size > TEMPLATES_KEPT) scope.templates.delete(old)
    return template
  }
  /** A bare server for one request, answering with `template`'s handlers and its listing as first listed. */
  const fromTemplate = (Server: typeof McpServer, template: MakoTemplate, scope: Scope, url: string | undefined): McpServer => {
    const mako = new Server({ name: "mako", version: "1.0.0" }, makoServerOptions(url))
    // What McpServer registers with its first tool.
    mako.server.registerCapabilities({ tools: { listChanged: true } })
    for (const [schema, handler] of template.handlers)
      mako.server.setRequestHandler(schema, async (request, extra) => {
        if (request.method !== "tools/list") return handler(request, extra)
        const listing = template.listing ?? Promise.resolve(handler(request, extra))
        template.listing = listing
        // A listing that failed is asked again by the next request, not kept.
        listing.catch(() => {
          if (template.listing === listing) template.listing = undefined
        })
        const listed = await listing
        noteListed(scope, listed)
        return listed
      })
    return mako
  }
  /** This request's `mako` server: a bare one over the grant's template for its inputs, or else one built whole. */
  const makoFor = (Server: typeof McpServer, scope: Scope, authorized: () => string, url: string | undefined): McpServer => {
    const template = templateOf(Server, scope, authorized, url)
    if (template) return fromTemplate(Server, template, scope, url)
    const mako = new Server({ name: "mako", version: "1.0.0" }, makoServerOptions(url))
    registerMako(mako, authorized, scope.conversationId, url, scope)
    return mako
  }
  /** The person's servers' listings, for every grant's fit (`fitTools`). */
  const listings = new ToolListings(undefined, proxy?.listings)
  const server = createServer((request, response) => {
    void (async () => {
      // A sign-in's redirect from the person's browser: its exact path alone, on this loopback listener, carrying no
      // grant; `McpOAuth.callback` checks its state before anything else.
      const callback = proxy && request.method === "GET" && request.url ? new URL(request.url, "http://127.0.0.1") : undefined
      if (proxy && callback?.pathname === OAUTH_CALLBACK_PATH) {
        const answer = await proxy.callback(callback)
        response.writeHead(answer.status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" }).end(answer.body)
        return
      }
      const token = request.headers.authorization?.replace(/^Bearer /, "")
      const scope = token ? scopes.get(token) : undefined
      if (!token || !scope || scope.lifetime.signal.aborted) {
        response.writeHead(401).end()
        return
      }
      const authorized = scopeAuthorizer(owner, scope)
      const gated = gatePath(request.url)
      if (gated) {
        if (!gate || request.method !== "POST" || request.headers.origin) {
          response.writeHead(405).end()
          return
        }
        const body = z.json().parse(JSON.parse(await readBody(request, 1024 * 1024)))
        authorized()
        const answer = await gate(scope.conversationId, gated, body, scope.bindingId, buildWaitOf(request.url))
        if (answer === undefined) response.writeHead(200).end()
        else response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer))
        return
      }
      const route = routeOf(request.url)
      const listed = listedServerOf(request.url)
      if (request.headers.origin) {
        response.writeHead(403).end()
        return
      }
      if (listed !== undefined && proxy && (request.method === "POST" || request.method === "DELETE")) {
        const body = request.method === "POST" ? await readBody(request, 1024 * 1024) : ""
        const { JSONRPCMessageSchema } = await heavy.mcpTypes.load("a server on Mako's list")
        const message = request.method === "POST" ? JSONRPCMessageSchema.parse(JSON.parse(body)) : undefined
        // A harness connects to its servers as its session opens, before it has a turn: the handshake and the listing
        // go on the grant alone, as the `mako` server's do; what acts (a call, a read) needs the binding's turn.
        if (message && !(("method" in message) && HANDSHAKE.test(message.method))) authorized()
        const disconnected = new AbortController()
        response.once("close", () => {
          if (!response.writableFinished) disconnected.abort()
        })
        await proxy.handle(token, scope.conversationId, listed, request, response, body, message, AbortSignal.any([disconnected.signal, scope.lifetime.signal]))
        return
      }
      if (!route || (route === "mako" && !serveMako) || request.method !== "POST") {
        response.writeHead(405).end()
        return
      }
      const [{ McpServer, StreamableHTTPServerTransport }, { JSONRPCMessageSchema, ListToolsRequestSchema }] =
        await Promise.all([heavy.mcpServer.load("agent MCP request"), heavy.mcpTypes.load("agent MCP request")])
      const message = JSONRPCMessageSchema.parse(JSON.parse(await readBody(request, 1024 * 1024)))
      // HTTP requests use separate stateless MCP transports. Cancellation must
      // find the original call by its grant and JSON-RPC id, not a new server.
      if ("method" in message && message.method === "notifications/cancelled") {
        const cancellation = z.object({ requestId: z.union([z.string(), z.number()]) }).parse(message.params)
        scope.controlRequests.get(`${route}:${cancellation.requestId}`)?.abort()
        response.writeHead(202).end()
        return
      }
      const controlRequestId = "method" in message && message.method === "tools/call" && "id" in message ? `${route}:${message.id}` : undefined
      if (controlRequestId !== undefined && scope.controlRequests.has(controlRequestId)) {
        response.writeHead(409).end("This control request is already running; it was not replayed")
        return
      }
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      })
      const disconnected = new AbortController()
      if (controlRequestId !== undefined) scope.controlRequests.set(controlRequestId, disconnected)
      // Local Control's own server loads for a call to it. What it says of itself and lists is the same from the
      // manifest written from it: an agent's handshake, and its reading of the tools, load none of it.
      const mcp = route === "computer"
        ? controlRequestId === undefined ? listedComputerServer(McpServer, ListToolsRequestSchema) : (await heavy.controlMcp.load("an agent's computer call")).createControlMcpServer(async (operation, signal) => {
            authorized()
            const stepped = stepsOf && operation.method === "js" ? stepsOf : undefined
            try {
              const answer = await control(scope.bindingId, operation, AbortSignal.any([signal, disconnected.signal]),
                stepped && ((steps) => stepped(scope.conversationId, steps)))
              return await retainedAnswer(answer, outputs?.(scope.conversationId), operation.method)
            } finally {
              stepped?.(scope.conversationId, null)
            }
          })
        : makoFor(McpServer, scope, authorized, request.url)
      response.once("close", () => {
        if (controlRequestId !== undefined) scope.controlRequests.delete(controlRequestId)
        if (!response.writableFinished) disconnected.abort()
        void mcp.close()
      })
      await mcp.connect(transport)
      await transport.handleRequest(
        request,
        response,
        message
      )
    })().catch(() => {
      if (!response.headersSent) response.writeHead(400)
      response.end()
    })
  })
  server.requestTimeout = 15_000
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(configuredListenPort("MAKO_CONVERSATION_MCP_PORT"), "127.0.0.1", resolve)
  })
  const address = server.address()
  if (!address || Object.prototype.toString.call(address) === "[object String]")
    throw new Error("No control listener")
  const parsed = z.object({ port: z.number() }).parse(address)
  const base = `http://127.0.0.1:${parsed.port}`
  proxy?.listening(base)
  const computerUrl = `${base}/computer`
  const makoUrl = serveMako ? `${base}/mako` : undefined
  return {
    mint(bindingId: string, conversationId: string): ToolGrant {
      // The harness this grant is for asks the servers within a second or two of its start: the MCP SDK loads now,
      // beside that start, not in the first request, where a cold host spent 80 to 760 ms (Grok's turn went on
      // without Mako's tools, #1734). Loaded once; every later grant finds it in memory. A failure is the request's.
      void Promise.all([heavy.mcpServer.load("a harness's grant"), heavy.mcpTypes.load("a harness's grant")]).catch(() => undefined)
      const token = randomBytes(32).toString("base64url")
      const scope: Scope = {
        pages: new AgentListPages(() => outputs?.(conversationId)),
        bindingId,
        conversationId,
        lifetime: new AbortController,
        controlRequests: new Map(),
        readOnly: new Set(),
        templates: new Map(),
      }
      scopes.set(token, scope)
      hostLog("agent-tools", "issued a task grant", { conversation: conversationId, binding: bindingId })
      const grant: ToolGrant = { token, computerUrl, readOnlyTool: (tool) => scope.readOnly.has(tool) }
      const served = proxy?.open(token, conversationId)
      if (served?.length) grant.servers = served.map((name) => ({ name, url: `${base}${SERVERS_PATH}${encodeURIComponent(name)}` }))
      if (proxy) grant.stdio = async (server) => (await proxy.openStdio(token, conversationId, server)) ? `${base}${SERVERS_PATH}${encodeURIComponent(server.name)}` : undefined
      if (makoUrl) {
        grant.makoUrl = makoUrl
        grant.makoServer = async () => {
          const { McpServer } = await heavy.mcpServer.load("an agent's in-process mako server")
          const mako = new McpServer({ name: "mako", version: "1.0.0" }, { instructions: MAKO_INSTRUCTIONS })
          const authorized = scopeAuthorizer(owner, scope)
          registerMako(mako, authorized, scope.conversationId, undefined, scope)
          return mako
        }
      }
      grant.fitTools = async (servers, budget, launch) => {
        const fit = await fitTools(servers, budget, launch, listings)
        const previous = scope.overflow
        scope.overflow = fit.kept.length ? new OverflowServers(fit.kept, launch, listings) : undefined
        // more_tools and call_tool reach the servers they were registered with: registered again for the new ones.
        scope.templates.clear()
        void previous?.close()
        if (scope.lifetime.signal.aborted) void scope.overflow?.close()
        hostLog("agent-tools", "fit a harness's tool budget", { conversation: conversationId, bytes: fit.bytes, budget, handed: fit.handed.map((server) => server.name).join(","), kept: fit.kept.map(({ server }) => server.name).join(",") })
        return fit.handed
      }
      return grant
    },
    /**
     * The `mako` tools a conversation's agent was last listed, by any grant of its that still holds: what it has to
     * call. Undefined while none was listed, so Mako can't say it has any.
     */
    listed(conversationId: string): ReadonlySet<string> | undefined {
      let newest: Scope["listed"]
      for (const scope of scopes.values())
        if (scope.conversationId === conversationId && !scope.lifetime.signal.aborted && scope.listed && (!newest || scope.listed.at > newest.at)) newest = scope.listed
      return newest?.names
    },
    revoke(bindingId: string, conversationId: string): void {
      for (const [token, scope] of scopes)
        if (
          scope.bindingId === bindingId &&
          scope.conversationId === conversationId
        ) {
          retire(token, scope, "revoked")
        }
    },
    /**
     * Loads what the first request would, so a machine's first session doesn't wait on it: on a copy that request took
     * 190-200 ms (the MCP SDK and the control runtime loaded and built), each after it 2-5 ms (2026-10-21). Builds the
     * servers a request builds, answering nothing, and closes them.
     */
    async warm(): Promise<void> {
      const [{ McpServer }, { ListToolsRequestSchema }] = await Promise.all([heavy.mcpServer.load("Mako's MCP servers, warmed"), heavy.mcpTypes.load("Mako's MCP servers, warmed")])
      const unused = (): never => { throw new Error("A warmed server answers nothing") }
      const servers = [listedComputerServer(McpServer, ListToolsRequestSchema)]
      if (serveMako) {
        const mako = new McpServer({ name: "mako", version: "1.0.0" }, { instructions: MAKO_INSTRUCTIONS })
        registerMako(mako, unused, undefined)
        servers.push(mako)
      }
      await Promise.all(servers.map((each) => each.close()))
    },
    close() {
      for (const [token, scope] of scopes) retire(token, scope, "server-closed")
      server.closeAllConnections()
      server.close()
    },
  }
}

/** A tools/call result's content as JSON, and one text in it. */
const CallContent = z.object({ isError: z.boolean().optional(), content: z.array(z.json()) })
const CallAnswer = CallContent.catchall(z.json())
const TextContent = z.lazy(() => z.object({ type: z.literal("text"), text: z.string() }).catchall(z.json()))
const LogReceipt = z.lazy(() => z.object({ params: z.object({ arguments: z.object({ jsonl: z.literal(true) }) }) }))
const ToolCall = z.lazy(() => z.object({ method: z.literal("tools/call"), params: z.object({ name: z.string() }) }))

/** Images split a cell's printed text. Keep one copy of each large string and leave short notices in place. */
async function retainSplitPrints(content: readonly JsonValue[], texts: readonly (z.infer<typeof TextContent> | undefined)[], folder: string) {
  const indices = new Map<string, number>()
  for (const block of texts) {
    if (block && block.text.length > 2_048 && !indices.has(block.text)) indices.set(block.text, indices.size)
  }
  if (!indices.size) return undefined
  const saved = await saveOutput(JSON.stringify([...indices.keys()]), folder, "js")
  // Fall back to the original per-block handling if storage fails.
  if ("unkept" in saved) return undefined
  return content.map((block, index) => {
    const item = texts[index]
    if (!item || !indices.has(item.text)) return block
    const text = item.text
    const where = `Full text (${text.length} characters) at JSON array index ${indices.get(text)} in ${saved.file}`
    return { ...item, text: `${where}\n${part(text, 512)}\n${part(text, 512, true)}` }
  })
}

/**
 * A tools/call result's content with each text past `RETAINED` (32,000 characters) kept whole in `folder` and replaced
 * by a JSON receipt or a text excerpt with the file's path, so no answer of Mako's floods an agent's context or meets a
 * harness's own cap on a tool result, which cuts blindly. Run logs are scrubbed before retention, even when they fit.
 */
async function retainedContent(content: readonly JsonValue[], folder: string | undefined, tool: string, mako?: { failed: boolean; jsonl: boolean }): Promise<JsonValue[] | undefined> {
  const texts = content.map((block) => TextContent.safeParse(block).data)
  const run = ["app_logs", "app_check", "app_start", "recipe_publish"].includes(tool)
  if (!mako && tool === "js" && folder && texts.length > 1) {
    // Charge only the usual preview for blocks that would already go to disk.
    let inline = 0
    for (const item of texts) if (item) inline += fitsReply(item.text) ? item.text.length : RETAINED_PREVIEW
    if (inline > RETAINED.chars) {
      const split = await retainSplitPrints(content, texts, folder)
      if (split) return split
    }
  }
  if (!run && texts.every((text) => text === undefined || fitsReply(text.text))) return undefined
  return Promise.all(content.map(async (block, index) => {
    const text = texts[index]
    if (!text) return block
    if (mako?.jsonl && !mako.failed) return { ...text, text: await retainLogLines(scrubRun(text.text), folder, runExcerpt) }
    if (run) return { ...text, text: await retainText(scrubRun(text.text), folder, tool, { excerpt: runExcerpt }) }
    if (fitsReply(text.text)) return block
    return { ...text, text: mako ? await retainMakoReply(text.text, folder, tool, mako.failed) : await retainText(text.text, folder, tool) }
  }))
}

/** A computer call's answer with its long texts kept (`retainedContent`). */
export async function retainedAnswer(answer: JsonValue, folder: string | undefined, tool: string): Promise<JsonValue> {
  const parsed = CallAnswer.safeParse(answer)
  const content = parsed.success ? await retainedContent(parsed.data.content, folder, tool) : undefined
  return parsed.success && content ? { ...parsed.data, content } : answer
}

/**
 * Check the live grant even for a tool that never asks for its conversation id, including an SDK server retained
 * after revocation. Keep a long answer in `folder()` (`retainedContent`). Call before
 * registering any tool, as `compactToolLists`: the server installs its tools/call handler with its first tool.
 */
function guardToolCalls(server: McpServer, authorize: () => string, folder: () => string | undefined): void {
  const inner = server.server
  const set = inner.setRequestHandler.bind(inner)
  inner.setRequestHandler = (schema, handler) =>
    set(schema, async (request, extra) => {
      const call = ToolCall.safeParse(request)
      if (call.success) authorize()
      const result = await handler(request, extra)
      if (!call.success) return result
      const tool = call.data.params.name
      // A history or report grant can go away. A copy on disk cannot.
      const scoped = tool === "agents_read" || tool === "thread_read" || tool === "thread_search"
      const logs = tool === "app_logs"
      if (scoped || logs) authorize()
      const answer = CallContent.safeParse(result)
      const content = answer.success ? await retainedContent(answer.data.content, scoped ? undefined : folder(), tool,
        { failed: answer.data.isError === true, jsonl: logs && LogReceipt.safeParse(request).success }) : undefined
      if (content && (scoped || logs)) authorize()
      return content ? Object.assign(result, { content }) : result
    })
}

const ListedHints = z.lazy(() => z.object({ tools: z.array(z.object({ name: z.string(), annotations: z.object({ readOnlyHint: z.boolean().optional() }).optional() })) }))

/**
 * Keeps in `scope` the tools `server` lists: those listed read-only, and every name. A harness reads the list once and
 * Mako never says it changed, so this is what its agent can call, whatever its Thread became since. Call before
 * registering any tool, as `compactToolLists`.
 */
function noteListing(server: McpServer, scope: Scope): void {
  const inner = server.server
  const set = inner.setRequestHandler.bind(inner)
  inner.setRequestHandler = (schema, handler) =>
    set(schema, async (request, extra) => {
      const result = await handler(request, extra)
      if (request.method === "tools/list") noteListed(scope, result)
      return result
    })
}

/** What a tools/list `result` listed the grant's agent: its tools, those read-only, and when. */
function noteListed(scope: Scope, result: Answered): void {
  const listed = ListedHints.safeParse(result).data
  if (!listed) return
  scope.readOnly.clear()
  for (const tool of listed.tools) if (tool.annotations?.readOnlyHint === true) scope.readOnly.add(tool.name)
  scope.listed = { names: new Set(listed.tools.map((tool) => tool.name)), at: performance.now() }
}

/**
 * The `computer` server for every request but a tool's call: itself and its tools as Local Control's server gives
 * them (`COMPUTER_MANIFEST`, held to it byte for byte by `test:computer-manifest`), with nothing of that server loaded.
 */
export function listedComputerServer(Server: typeof McpServer, ListTools: typeof ListToolsRequestSchema): McpServer {
  const server = new Server(COMPUTER_MANIFEST.server, COMPUTER_MANIFEST.instructions === null ? undefined : { instructions: COMPUTER_MANIFEST.instructions })
  server.server.registerCapabilities(COMPUTER_MANIFEST.capabilities)
  server.server.setRequestHandler(ListTools, () => ({ tools: COMPUTER_MANIFEST.tools }))
  return server
}

/** The servers' listener, minting and revoking each agent's grant. */
export type ConversationMcp = Awaited<ReturnType<typeof startConversationMcp>>
