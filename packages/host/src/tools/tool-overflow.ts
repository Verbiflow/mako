import type { McpServer as AcpMcpServer } from "@agentclientprotocol/sdk"
import type { Client } from "@modelcontextprotocol/sdk/client/index.js"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js"
import { z } from "zod"
import { HostStdioTransport } from "./stdio-server.js"
import { errorMessage } from "../base/error-message.js"
import { heavy } from "../base/heavy-packages.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { JsonObject } from "../contracts/json.js"
import { MAKO_COMPUTER_SERVER, MAKO_THREAD_SERVER } from "../contracts/mcp-reach.js"
import { StdioListings, stdioKey } from "./stdio-listings.js"

/**
 * A harness that offers its model only as much of its MCP servers' tool listings as fits a budget, and leaves out the
 * rest without naming them (agy 1.5.22: about 56 KB, smallest tools first across every server handed to it over ACP,
 * `LayerCapabilities.toolBudget`), is handed a set of servers that fits, every time:
 *
 * 1. Mako's own (`mako`, `mako-computer`) always, and room for the two tools below.
 * 2. The person's other servers by priority (`fitTools`'s order: those added to Mako, then those from other harnesses'
 *    files), each whole where its listing fits what's left, measured by listing it here first.
 * 3. Every other one stays out of the harness's hands and is reached through `mako`: `more_tools` finds its tools by
 *    words or name and gives each one's description and input schema, `call_tool` runs one. Mako runs these servers
 *    itself for the launch, as the harness would have: a process in the launch's folder with its environment, a URL as
 *    given.
 *
 * Servers in agy's own `mcp_config.json` are listed to its model by name only ("Lazy", read with its `call_mcp_tool`) and
 * never count against its budget; agy reads that list only from the person's own files, so Mako never adds to it.
 */

/** What the two tools that reach the rest may list, at most: `test-tool-overflow` holds their listing under it. */
export const OVERFLOW_RESERVE = 1_800

/** How long a launch waits for a server's listing before it goes behind `more_tools`. A listing that comes later is kept. */
const MEASURE_WAIT_MS = 4_000
/** How long a listing is used without asking again; one past it is used only where a new one doesn't come in time. */
const FRESH_MS = 10 * 60_000
/**
 * How long a stdio server's listing, kept by its definition across hosts (`StdioListings`), is used without starting
 * the server to ask: agy starts its own copy as it launches, and a copy started only to measure was a second one.
 * Every start through Mako's endpoint lists it again.
 */
const STDIO_FRESH_MS = 24 * 60 * 60_000
/** How long Mako waits for a server it reaches for the agent to connect and list. */
const CONNECT_MS = 30_000
/** The tools' names `more_tools`'s description gives, at most, in JSON bytes: past it, each server's count. */
const NAMES_CAP = 850
/** How long a call may run, as long as a harness lets one of Mako's own (`MAKO_TOOL_TIMEOUT_MS`). */
const CALL_MS = 15 * 60_000
const PAGE_SIZE = 24

/** A server as a harness is handed it over ACP. */
export type HandedServer = AcpMcpServer

/** What a launch runs a process server with, as the harness would: its folder and environment. */
export interface Launch {
  cwd: string
  env: NodeJS.ProcessEnv
}

export interface Listing {
  tools: Tool[]
  /** As the budget counts it: each tool's name, description and input schema (`listedBytes`). */
  bytes: number
  at: number
}

/** A listing's size as a harness's budget counts it: each tool's name, description and input schema as JSON. */
export function listedBytes(tools: readonly Pick<Tool, "name" | "description" | "inputSchema">[]): number {
  return tools.reduce((sum, tool) => sum + Buffer.byteLength(JSON.stringify({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })), 0)
}

/** One open connection to a server, as Mako's own client. */
interface Link {
  client: Client
  close(): Promise<void>
}

/** Opens `server` as an MCP client, as the harness would reach it. */
async function openLink(server: HandedServer, launch: Launch): Promise<Link> {
  const { Client, StreamableHTTPClientTransport, SSEClientTransport } = await heavy.mcpClients.load("a server reached for a harness with a tool budget")
  const client = new Client({ name: "mako", version: "1.0.0" })
  if ("command" in server) {
    const { getDefaultEnvironment } = await heavy.mcpStdioClient.load("a server reached for a harness with a tool budget")
    const env: Record<string, string> = {}
    for (const [name, value] of Object.entries(launch.env)) if (value !== undefined) env[name] = value
    for (const each of server.env) env[each.name] = each.value
    await client.connect(new HostStdioTransport({ name: server.name, command: server.command, args: server.args, env: { ...getDefaultEnvironment(), ...env }, cwd: launch.cwd }))
  } else if (server.type === "http" || server.type === "sse") {
    const headers = Object.fromEntries(server.headers.map((header) => [header.name, header.value]))
    const url = new URL(server.url)
    await client.connect(server.type === "http" ? new StreamableHTTPClientTransport(url, { requestInit: { headers } }) : new SSEClientTransport(url, { requestInit: { headers } }))
  } else {
    throw new Error(`${server.name} is an ACP server, which Mako doesn't reach itself`)
  }
  return { client, close: () => client.close() }
}

/** Every tool a client's server lists, page by page. */
async function listAll(client: Client): Promise<Tool[]> {
  const tools: Tool[] = []
  let cursor: string | undefined
  do {
    const page = await client.listTools(cursor === undefined ? undefined : { cursor })
    tools.push(...page.tools)
    cursor = page.nextCursor
  } while (cursor !== undefined)
  return tools
}

function within<Value>(promise: Promise<Value>, ms: number, what: string): Promise<Value> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} didn't answer in ${Math.round(ms / 1000)} s`)), ms)
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

/** A stdio server handed over ACP as `StdioListings` keys it: its variables by name alone. */
function stdioOf(server: Extract<HandedServer, { command: string }>) {
  return { command: server.command, args: server.args, envNames: server.env.map((each) => each.name) }
}

/** A server's identity across launches: what it runs or where it is, never a header's value. */
function serverKey(server: HandedServer): string {
  if ("command" in server) return JSON.stringify(["stdio", server.command, server.args, server.env.map((each) => each.name)])
  return JSON.stringify(server.type === "acp" ? ["acp", server.name] : [server.type, server.url])
}

/**
 * The person's servers' listings, kept for the host's life by what each server is (`serverKey`): a launch asks again
 * once one is older than `FRESH_MS`, and uses the older one only when the new one doesn't come in time. A listing that
 * comes after its launch went on is kept for the next.
 */
export class ToolListings {
  readonly #kept = new Map<string, Listing>()
  readonly #asking = new Map<string, Promise<Listing>>()
  readonly #open: typeof openLink
  readonly #stdio: StdioListings

  constructor(open: typeof openLink = openLink, stdio = new StdioListings()) {
    this.#open = open
    this.#stdio = stdio
  }

  /** `server`'s listing now: asked of it, or kept; undefined if neither comes within `wait`. */
  async listing(server: HandedServer, launch: Launch, wait = MEASURE_WAIT_MS): Promise<Listing | undefined> {
    // A proxy URL can serve multiple grants. Neither a kept listing nor an in-flight request
    // belongs to another caller just because the URL matches.
    if (!("command" in server) && server.type !== "acp" && server.headers.length) {
      return within(this.#ask(server, launch), wait, server.name).catch(() => undefined)
    }
    const key = serverKey(server)
    const kept = this.#kept.get(key) ?? await this.#stdioListing(server)
    if (kept && Date.now() - kept.at < ("command" in server ? STDIO_FRESH_MS : FRESH_MS)) return kept
    let asking = this.#asking.get(key)
    if (!asking) {
      asking = this.#ask(server, launch).then((listing) => {
        this.#kept.set(key, listing)
        return listing
      }).finally(() => this.#asking.delete(key))
      this.#asking.set(key, asking)
      asking.catch((error: Error) => hostLog("tools", "a server's tools couldn't be listed", { server: server.name, problem: errorMessage({ error }).slice(0, 200) }))
    }
    return within(asking, wait, server.name).catch(() => kept)
  }

  /** A stdio server's tools as it last listed them whole, by its definition: none for a listing of several pages. */
  async #stdioListing(server: HandedServer): Promise<Listing | undefined> {
    if (!("command" in server)) return undefined
    const kept = await this.#stdio.get(stdioKey(stdioOf(server)))
    if (!kept?.lists["tools/list"]) return undefined
    const { ListToolsResultSchema } = await heavy.mcpTypes.load("a kept listing measured for a tool budget")
    const page = ListToolsResultSchema.safeParse(kept.lists["tools/list"])
    if (!page.success || page.data.nextCursor !== undefined) return undefined
    return { tools: page.data.tools, bytes: listedBytes(page.data.tools), at: kept.at }
  }

  /** Lists a server once, over a connection of its own that closes after; a stdio server's listing is kept by its definition. */
  async #ask(server: HandedServer, launch: Launch): Promise<Listing> {
    const link = await within(this.#open(server, launch), CONNECT_MS, server.name)
    try {
      const tools = await within(listAll(link.client), CONNECT_MS, server.name)
      if ("command" in server) await this.#stdio.update(stdioKey(stdioOf(server)), (kept) => ({ ...kept, lists: { ...kept.lists, "tools/list": { tools } } }))
      return { tools, bytes: listedBytes(tools), at: Date.now() }
    } finally {
      await link.close().catch(() => undefined)
    }
  }

  /** Mako's own servers, listed each launch: what `mako` lists follows the Thread's role. */
  async own(server: HandedServer, launch: Launch): Promise<Listing> {
    return this.#ask(server, launch)
  }

  open(server: HandedServer, launch: Launch): Promise<Link> {
    return this.#open(server, launch)
  }
}

/** One server behind `more_tools`, and Mako's own connection to it once the agent reaches for it. */
interface Kept {
  server: HandedServer
  listing?: Listing
  link?: Promise<Link>
}

/** The servers of one launch that its harness wasn't handed, which `more_tools` and `call_tool` reach. */
export class OverflowServers {
  readonly #servers = new Map<string, Kept>()
  readonly #launch: Launch
  readonly #listings: ToolListings

  constructor(servers: ReadonlyArray<{ server: HandedServer; listing?: Listing }>, launch: Launch, listings: ToolListings) {
    for (const each of servers) this.#servers.set(each.server.name, { ...each })
    this.#launch = launch
    this.#listings = listings
  }

  get names(): string[] {
    return [...this.#servers.keys()]
  }

  /** The servers and their tools' names as last listed, for `more_tools`'s description: at most `NAMES_CAP` JSON bytes of names. */
  summary(): string {
    const full = [...this.#servers.values()].map(({ server, listing }) => listing ? `${server.name} (${listing.tools.map((tool) => tool.name).join(", ")})` : server.name).join("; ")
    if (Buffer.byteLength(JSON.stringify(full)) <= NAMES_CAP) return full
    const counted = [...this.#servers.values()].map(({ server, listing }) => listing ? `${server.name} (${listing.tools.length} tools)` : server.name)
    let summary = ""
    for (const [index, each] of counted.entries()) {
      const more = `; and ${counted.length - index} more`
      const next = summary ? `${summary}; ${each}` : each
      if (Buffer.byteLength(JSON.stringify(next + more)) > NAMES_CAP) return summary ? summary + more : `${counted.length} servers`
      summary = next
    }
    return summary
  }

  #link(kept: Kept): Promise<Link> {
    if (!kept.link) {
      const link = within(this.#listings.open(kept.server, this.#launch), CONNECT_MS, kept.server.name)
      kept.link = link
      link.catch(() => {
        if (kept.link === link) kept.link = undefined
      })
    }
    return kept.link
  }

  /** Each server's tools, listed now over Mako's connection where none was; a server that can't be reached says why. */
  async tools(only?: string): Promise<Array<{ server: string; tools: Tool[]; problem?: string }>> {
    const servers = [...this.#servers.values()].filter((kept) => only === undefined || kept.server.name === only)
    return Promise.all(servers.map(async (kept) => {
      if (kept.listing) return { server: kept.server.name, tools: kept.listing.tools }
      try {
        const { client } = await this.#link(kept)
        const tools = await within(listAll(client), CONNECT_MS, kept.server.name)
        kept.listing = { tools, bytes: listedBytes(tools), at: Date.now() }
        return { server: kept.server.name, tools }
      } catch (error) {
        return { server: kept.server.name, tools: [], problem: errorMessage({ error }).slice(0, 300) }
      }
    }))
  }

  /** Runs `tool` of `server` with `args`, as the server answers it. */
  async call(server: string, tool: string, args: JsonObject, signal: AbortSignal): Promise<CallToolResult> {
    const kept = this.#servers.get(server)
    if (!kept) throw new Error(`No server named ${server} is reached through more_tools here: ${this.names.join(", ") || "none"}.`)
    const { client } = await this.#link(kept)
    // SAFETY: a tools/call result is a CallToolResult; the SDK types it wider for older servers' `toolResult`.
    return await client.callTool({ name: tool, arguments: args }, undefined, { signal, timeout: CALL_MS, resetTimeoutOnProgress: true }) as CallToolResult
  }

  async close(): Promise<void> {
    const links = [...this.#servers.values()].flatMap((kept) => (kept.link ? [kept.link] : []))
    this.#servers.clear()
    await Promise.all(links.map((link) => link.then((each) => each.close(), () => undefined).catch(() => undefined)))
  }
}

/**
 * The servers to hand a harness whose listing must fit `budget` bytes (`toolBudget`), and those to keep behind
 * `more_tools`. Mako's own are handed first; then each of the person's, in `servers`' order, where its listing fits
 * what's left. A server whose listing doesn't come in time, or can't be read, isn't handed: its size is unknown.
 */
export async function fitTools(servers: readonly HandedServer[], budget: number, launch: Launch, listings: ToolListings): Promise<{ handed: HandedServer[]; kept: Array<{ server: HandedServer; listing?: Listing }>; bytes: number }> {
  const own = (server: HandedServer) => server.name === MAKO_THREAD_SERVER || server.name === MAKO_COMPUTER_SERVER
  const mine = servers.filter(own)
  const theirs = servers.filter((server) => !own(server) && ("command" in server || server.type === "http" || server.type === "sse"))
  const passed = servers.filter((server) => !own(server) && !theirs.includes(server))
  const handed = new Set<HandedServer>([...mine, ...passed])
  const sizes = await Promise.all(mine.map((server) => listings.own(server, launch))).catch(() => undefined)
  if (!sizes) {
    // An unknown listing consumes all remaining room. Discovery lists the others on demand.
    hostWarn("tools", "Could not measure a built-in listing. External tools stay behind more_tools.")
    return { handed: servers.filter((server) => handed.has(server)), kept: theirs.map((server) => ({ server })), bytes: budget }
  }
  const ownBytes = sizes.reduce((sum, listing) => sum + listing.bytes, 0)
  const measured = await Promise.all(theirs.map(async (server) => ({ server, listing: await listings.listing(server, launch) })))
  let left = budget - ownBytes - (theirs.length ? OVERFLOW_RESERVE : 0)
  const kept: Array<{ server: HandedServer; listing?: Listing }> = []
  for (const { server, listing } of measured) {
    if (listing && listing.bytes <= left) {
      handed.add(server)
      left -= listing.bytes
    } else kept.push({ server, ...listing && { listing } })
  }
  if (ownBytes > budget) hostWarn("tools", "Mako's own tools alone are past the harness's tool budget", { bytes: ownBytes, budget })
  return { handed: servers.filter((server) => handed.has(server)), kept, bytes: budget - left }
}

const MoreInput = {
  words: z.string().optional().describe("Search names and descriptions. Omit to browse."),
  server: z.string().optional(),
  cursor: z.number().int().nonnegative().optional(),
}
/** A call's arguments as JSON, which the listing gives as any object. */
const Arguments = z.lazy(() => z.record(z.string(), z.json()))
const CallInput = {
  server: z.string(),
  tool: z.string(),
  arguments: z.looseObject({}).optional().describe("As the tool's input schema says."),
}

/** A tool as `more_tools` gives it: whole, or named with its first sentence. */
function described(server: string, tool: Tool, whole: boolean): string {
  const words = tool.description ?? ""
  if (!whole) return `- ${server} ${tool.name}: ${words.slice(0, 160).split(/(?<=\.)\s/, 1)[0]}`
  return `## ${server} ${tool.name}\n${words}\ninput: ${JSON.stringify(tool.inputSchema)}`
}

/** The tools of `all` that match `words`: an exact name first, then those with every word, then those with most. */
function matching(all: Array<{ server: string; tool: Tool }>, words: string) {
  if (!words) return all
  const exact = all.filter(({ tool }) => tool.name === words)
  if (exact.length) return exact
  const terms = words.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  const scored = all.map((each) => {
    const text = `${each.server} ${each.tool.name} ${each.tool.description ?? ""}`.toLowerCase()
    return { ...each, score: terms.filter((term) => text.includes(term)).length }
  }).filter((each) => each.score > 0)
  return scored.sort((a, b) => b.score - a.score).map(({ server, tool }) => ({ server, tool }))
}

/**
 * `more_tools` and `call_tool` on the `mako` server, for a launch whose harness wasn't handed every server
 * (`OverflowServers`): each lists the servers it reaches, so the model knows to look there.
 */
export function registerOverflowTools(server: McpServer, overflow: OverflowServers, conversationId: () => string): void {
  server.registerTool("more_tools", {
    description: `Other MCP tools: ${overflow.summary()}. Browse or search. Pass an exact tool name as words for its schema, then use call_tool. Continue with the same filters and returned cursor.`,
    inputSchema: MoreInput,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (input) => {
    conversationId()
    const found = await overflow.tools(input.server)
    const words = input.words?.trim()
    const all = found.flatMap(({ server: name, tools }) => tools.map((tool) => ({ server: name, tool })))
    const matches = matching(all, words ?? "")
    const start = input.cursor ?? 0
    const page = matches.slice(start, start + PAGE_SIZE)
    const end = start + page.length
    const lines: string[] = []
    if (!found.length && input.server !== undefined) {
      lines.push(`Unknown server. Try: ${overflow.names.slice(0, 4).join(", ")}. Omit server to browse.`)
    } else if (!matches.length && words) {
      const prefix = words.slice(0, 3).toLowerCase()
      const close = all.filter(({ tool }) => tool.name.toLowerCase().includes(prefix))
      const suggestions = (close.length ? close : all).slice(0, 3).map(({ server: name, tool }) => `${name} ${tool.name}`)
      lines.push(`No tool matches. ${suggestions.length ? `Try: ${suggestions.join(", ")}. ` : ""}Omit words to browse.`)
    } else if (!page.length) {
      lines.push(matches.length ? `${matches.length} total. Omit cursor to start over.` : "No tools.")
    } else {
      if (matches.length > 1 || start) lines.push(`${matches.length} total${end < matches.length ? `, next cursor=${end}` : ""}`)
      for (const [index, { server: name, tool }] of page.entries()) {
        const row = described(name, tool, Boolean(words) && index === 0)
        // Keep a large schema intact for an exact lookup without filling a broad search with it.
        lines.push(row.length > 2048 && words !== tool.name ? described(name, tool, false) : row)
      }
    }
    const problems = found.filter((each) => each.problem)
    for (const each of problems.slice(0, 3)) lines.push(`${each.server} couldn't be reached: ${each.problem}`)
    if (problems.length > 3) lines.push(`${problems.length - 3} more unreachable. Specify server for details.`)
    return { content: [{ type: "text" as const, text: lines.join("\n") }] }
  })
  server.registerTool("call_tool", {
    description: "Runs one of the tools more_tools finds: its server, its name and its arguments.",
    inputSchema: CallInput,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  }, async (input, extra) => {
    conversationId()
    try {
      return await overflow.call(input.server, input.tool, Arguments.parse(input.arguments ?? {}), extra.signal)
    } catch (error) {
      return { isError: true, content: [{ type: "text" as const, text: errorMessage({ error }) }] }
    }
  })
}
