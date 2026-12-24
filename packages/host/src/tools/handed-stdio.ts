import { readFile } from "node:fs/promises"
import type { McpServer as AcpMcpServer } from "@agentclientprotocol/sdk"
import { conversationServer } from "../contracts/mcp-reach.js"
import type { McpProvider, McpRegistrySnapshot, McpServerRecord } from "../contracts/mcp-skills-integrations.js"
import type { ToolGrant } from "./conversation-mcp.js"
import type { HandedStdio } from "./mcp-proxy.js"
import { parseProviderJson } from "./mcp-registry.js"
import type { McpReadFormat } from "./mcp-source.js"

/**
 * A harness's own stdio servers, from the person's own file for it, that Mako can start in its place on the agent's
 * first call (`McpProxy.openStdio`), and those of its own the harness must be kept from starting.
 *
 * Handed: a server in the person's file (user scope) that's on, not waiting after failed starts, defined one way, and
 * written out whole: a command, arguments or a value that names a variable (`${HOME}`) is the harness's to expand, so
 * it stays the harness's. Its values are read from that file as it starts, and nowhere else: never into the snapshot.
 *
 * Kept from starting: a server Mako's list of them shows off (`disabled: true` in a file whose harness doesn't read
 * that field, as Claude Code's doesn't), or one waiting after failed starts.
 */
export interface OwnStdio {
  handed: Array<Omit<HandedStdio, "env">>
  off: string[]
}

/** The origin of `server` in `provider`'s own user file: where its definition is read from. */
function userOrigin(server: McpServerRecord, provider: McpProvider) {
  const own = server.origins.filter((origin) => origin.provider === provider)
  // A project's or another scope's definition of the same name decides for the harness: it isn't taken over.
  return own.length === 1 && own[0]!.scope === "user" ? own[0] : undefined
}

/** Whether a harness's own definition is on, as Mako reads it. */
function on(server: McpServerRecord, provider: McpProvider): boolean {
  const own = server.origins.filter((origin) => origin.provider === provider)
  return own.length > 0 && own.every((origin) => origin.enabled !== false)
}

const NAMES_A_VARIABLE = /\$\{|\$[A-Za-z_]/

/** `name`'s definition as `file` holds it now, values included, if it's still `server`'s command and arguments. */
async function definitionIn(file: string, format: McpReadFormat, server: Pick<McpServerRecord, "name" | "command" | "args">) {
  const found = parseProviderJson(format, await readFile(file, "utf8")).find((each) => each.name === server.name)
  if (!found || found.transport !== "stdio" || found.command !== server.command || JSON.stringify(found.args ?? []) !== JSON.stringify(server.args ?? [])) return undefined
  return found
}

export async function ownStdioServers(snapshot: McpRegistrySnapshot, provider: McpProvider, format: McpReadFormat): Promise<OwnStdio> {
  const handed: OwnStdio["handed"] = []
  const off: string[] = []
  for (const server of snapshot.servers) {
    if (!server.origins.some((origin) => origin.provider === provider) || conversationServer(server.name)) continue
    if (server.transport === "stdio" && server.waiting) {
      off.push(server.name)
      continue
    }
    if (!on(server, provider)) {
      off.push(server.name)
      continue
    }
    const origin = userOrigin(server, provider)
    if (server.transport !== "stdio" || !server.command || server.conflict || !origin) continue
    const now = await definitionIn(origin.provenance, format, server).catch(() => undefined)
    if (!now || [now.command ?? "", ...now.args ?? [], ...Object.values(now.env ?? {})].some((each) => NAMES_A_VARIABLE.test(each))) continue
    handed.push({
      name: server.name,
      command: server.command,
      args: server.args ?? [],
      envNames: Object.keys(now.env ?? {}).sort(),
      values: async () => {
        const read = await definitionIn(origin.provenance, format, server)
        if (!read) throw new Error(`${server.name} changed in its harness's file since this launch`)
        return read.env ?? {}
      },
    })
  }
  return { handed, off }
}

/**
 * `servers` as a launch hands them over ACP, each stdio one served on Mako's endpoint instead where the grant takes it
 * (`ToolGrant.stdio`): under the same name, started on the agent's first call, in `env`, the environment its harness
 * would have started it in. For a harness that takes HTTP servers; one the grant leaves to the harness stays as it was.
 */
export async function throughMakoEndpoint(servers: readonly AcpMcpServer[], tools: Pick<ToolGrant, "stdio" | "token"> | undefined, env: NodeJS.ProcessEnv): Promise<AcpMcpServer[]> {
  const stdio = tools?.stdio
  if (!stdio) return [...servers]
  return Promise.all(servers.map(async (server): Promise<AcpMcpServer> => {
    if (!("command" in server)) return server
    const values = Object.fromEntries(server.env.map(({ name, value }) => [name, value]))
    const url = await stdio({ name: server.name, command: server.command, args: server.args, envNames: Object.keys(values).sort(), values: async () => values, env })
    return url ? { type: "http", name: server.name, url, headers: [{ name: "Authorization", value: `Bearer ${tools.token}` }] } : server
  }))
}
