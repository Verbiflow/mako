import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { hostWarn } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import { MAKO_COMPUTER_SERVER, MAKO_LIST_PROVIDER, MAKO_THREAD_SERVER } from "../contracts/mcp-reach.js"
import type { McpListChange, McpListServer } from "../contracts/mcp-skills-integrations.js"
import { parseMcpDefinition, type McpDiscoveredDefinition } from "./mcp-registry.js"

/**
 * The MCP servers the person added to Mako itself (`<userRoot>/mcp-servers.json`, docs/agent-abilities.md §3): each one
 * reaches every harness Mako launches, as origin provider `mako`, through the same projection as a server another
 * harness's file holds (`projectedMcpServers`). The file is read once and kept in memory; only this module writes it,
 * so a launch reads nothing more than it did.
 */

/** A server's name as every harness's config can hold it. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/
const RESERVED = new Set([MAKO_THREAD_SERVER, MAKO_COMPUTER_SERVER])

const NameSchema = z.string().regex(NAME, "A name is letters, digits, `_`, `.` and `-`, up to 64").refine((name) => !RESERVED.has(name), "That name is Mako's own")

const McpListServerSchema: z.ZodType<McpListServer> = z.discriminatedUnion("transport", [
  z.object({ name: NameSchema, enabled: z.boolean(), transport: z.literal("stdio"), command: z.string().trim().min(1).max(1024), args: z.array(z.string().max(4096)).max(64) }).strict(),
  z.object({ name: NameSchema, enabled: z.boolean(), transport: z.enum(["http", "sse"]), url: z.url({ protocol: /^https?$/ }).max(2048) }).strict(),
])

const FileSchema = z.object({ version: z.literal(1), servers: z.array(z.unknown()) })

export function mcpListPath(userRoot: string): string {
  return join(userRoot, "mcp-servers.json")
}

export class McpList {
  readonly #file: string
  #servers: Promise<McpListServer[]> | undefined
  /** Writes queue behind each other, each on the list the last one left. */
  #writing: Promise<unknown> = Promise.resolve()

  constructor(file: string) {
    this.#file = file
  }

  /**
   * The servers, read from the file the first time and kept: a server the file holds that isn't valid is passed over.
   * A file that isn't JSON refuses, and is read again next time, so a write never replaces what it couldn't read.
   */
  servers(): Promise<McpListServer[]> {
    this.#servers ??= readList(this.#file).catch((error: Error) => {
      this.#servers = undefined
      throw error
    })
    return this.#servers
  }

  /** Each server as the registry reads a harness's own, with this file as its origin. */
  async definitions(): Promise<McpDiscoveredDefinition[]> {
    const servers = await this.servers().catch((error: Error) => {
      hostWarn("tools", "Mako's MCP server list wasn't read", { problem: errorMessage({ error }).slice(0, 200) })
      return []
    })
    return servers.flatMap((server) => {
      const definition = parseMcpDefinition(server.name, server.transport === "stdio" ? { type: "stdio", command: server.command, args: server.args } : { type: server.transport, url: server.url })
      return definition ? [{ definition, origin: { provider: MAKO_LIST_PROVIDER, account: MAKO_LIST_PROVIDER, scope: "user", provenance: this.#file, enabled: server.enabled } }] : []
    })
  }

  /** Applies one change; a server that carries a secret in its arguments or URL is refused with why. */
  change(change: McpListChange): Promise<void> {
    const next = this.#writing.then(async () => {
      const servers = await this.servers()
      const updated = applyChange(servers, change)
      await publishFile(this.#file, `${JSON.stringify({ version: 1, servers: updated }, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 })
      this.#servers = Promise.resolve(updated)
    })
    this.#writing = next.catch(() => undefined)
    return next
  }
}

async function readList(file: string): Promise<McpListServer[]> {
  const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  if (text === undefined) return []
  const servers = FileSchema.parse(JSON.parse(text)).servers
  return servers.flatMap((entry) => McpListServerSchema.safeParse(entry).data ?? [])
}

function applyChange(servers: McpListServer[], change: McpListChange): McpListServer[] {
  if (change.action === "remove") {
    if (!servers.some((server) => server.name === change.name)) throw new Error(`Mako's list has no server named ${change.name}.`)
    return servers.filter((server) => server.name !== change.name)
  }
  if (change.action === "enable") {
    if (!servers.some((server) => server.name === change.name)) throw new Error(`Mako's list has no server named ${change.name}.`)
    return servers.map((server) => (server.name === change.name ? { ...server, enabled: change.enabled } : server))
  }
  const server = McpListServerSchema.parse(change.server)
  const definition = parseMcpDefinition(server.name, server.transport === "stdio" ? { command: server.command, args: server.args } : { url: server.url })
  if (definition?.blockReason) throw new Error(`${server.name} ${definition.blockReason}: Mako's list keeps no secret.`)
  const replaced = change.replaces ?? server.name
  if (server.name !== replaced && servers.some((each) => each.name === server.name)) throw new Error(`Mako's list has a server named ${server.name} already.`)
  const at = servers.findIndex((each) => each.name === replaced)
  return at < 0 ? [...servers, server].sort((left, right) => left.name.localeCompare(right.name)) : servers.map((each, index) => (index === at ? server : each))
}
