import type { JsonObject } from "../contracts/json.js"
import { MAKO_LIST_PROVIDER } from "../contracts/mcp-reach.js"
import type { AccountMcpServer } from "../contracts/preferences.js"
import { parseMcpDefinition, type McpDiscoveredDefinition } from "./mcp-registry.js"

/**
 * Native harness files belong to the device. Neither a file nor an older mcp-account.json says which
 * Mako account made a change. Keep earlier account definitions available to launches without copying
 * them into a shared file or publishing a native file's contents under the next sign-in.
 */
export function accountMcpServers(servers: readonly AccountMcpServer[] | undefined): McpDiscoveredDefinition[] {
  const found: McpDiscoveredDefinition[] = []
  for (const server of servers ?? []) {
    // The older list holds no values. A definition that needs one cannot borrow a same-named local value.
    if (server.headerNames.length || server.envNames.length) continue
    const { name, command, args, url, transport } = server
    const source: JsonObject = transport === "stdio" ? { command: command ?? "", args: args ?? [] } : { type: transport, url: url ?? "" }
    const definition = parseMcpDefinition(name, source)
    if (!definition?.portable) continue
    found.push({ definition, origin: { provider: MAKO_LIST_PROVIDER, account: "account", scope: "user", provenance: "mcp.servers" } })
  }
  return found
}
