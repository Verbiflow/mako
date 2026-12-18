import { realpath } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { OPENCODE_CALL_PLUGIN_ID } from "./call-plugin.js"
import type { JsonValue } from "../../contracts/json.js"

/** What OpenCode's server says for the launch's folder, read here as it's parsed; a request it fails throws. */
export interface OpenCodeAsk {
  /** `plugin.list`: every plugin it loaded, built-ins and Mako's own included. */
  plugins(): Promise<object>
  /** `mcp.list`: every MCP server it runs for the folder. */
  servers(): Promise<object>
  /** `config.get`: the config documents it read for the folder. */
  config(): Promise<object>
}

const PluginList = z.lazy(() => z.object({
  data: z.array(z.object({
    id: z.string().optional(),
    source: z.union([
      z.object({ type: z.literal("builtin") }).loose(),
      z.object({ type: z.literal("local"), path: z.string() }).loose(),
      z.object({ type: z.enum(["package", "sdk"]) }).loose(),
    ]),
    state: z.object({ status: z.string() }).loose(),
  }).loose()),
}).loose())
const ServerList = z.lazy(() => z.object({ data: z.array(z.object({ name: z.string() }).loose()) }).loose())
/**
 * Its config, as documents and the folders they came from. OpenCode 1 ran shell commands a config named under
 * `experimental.hook` (`file_edited`, `session_completed`); OpenCode 2's schema has no such key, but one a config still
 * carries counts, in case a build honours it.
 */
const ConfigEntries = z.lazy(() => z.array(z.union([
  z.object({ type: z.literal("document"), info: z.object({ experimental: z.object({ hook: z.json().optional() }).loose().optional() }).loose() }).loose(),
  z.object({ type: z.literal("directory") }).loose(),
])))

/** What Mako itself gave this launch: its plugin folder, and the MCP servers it added, by name, each a process or not. */
export interface OpenCodeLaunch {
  pluginFolder: string
  servers: readonly { name: string; process: boolean }[]
}

const HookTable = z.lazy(() => z.record(z.string(), z.json()))
const HookList = z.lazy(() => z.array(z.json()))

/** Whether a config's `experimental.hook` names any command: anything but nothing, or an empty table or list. */
function hasHooks(hook: JsonValue | undefined): boolean {
  if (hook === undefined || hook === null) return false
  const table = HookTable.safeParse(hook)
  if (table.success) return Object.values(table.data).some((value) => hasHooks(value))
  const list = HookList.safeParse(hook)
  return list.success ? list.data.length > 0 : true
}

/**
 * Whether the person's own code may run in an OpenCode session beside Mako's plugin, so a write could go before a
 * turn's checkpoint holds the workspace, as OpenCode itself says once its plugins are active: any plugin it loaded
 * that's neither built in nor Mako's own, or one that failed to load; an MCP server of the launch's that runs as a
 * process; an MCP server it runs that Mako didn't add (from the person's own config, of a kind Mako can't tell). A
 * config's `experimental.hook` naming a command (`config.get`). A request that fails, or an answer Mako can't read,
 * counts too. A launch where this is true holds no writes; its message still goes at once, and its first reported
 * tool decides whether the checkpoint was in time (`LiveCheckpoints.begin`).
 */
export async function openCodePersonCodeRuns(ask: OpenCodeAsk, launch: OpenCodeLaunch): Promise<boolean> {
  try {
    const plugins = PluginList.parse(await ask.plugins())
    let found = false
    for (const plugin of plugins.data) {
      if (plugin.state.status !== "active") return true
      if (plugin.source.type === "builtin") continue
      if (found || plugin.source.type !== "local" || plugin.id !== OPENCODE_CALL_PLUGIN_ID) return true
      // OpenCode 2.5.1 names the folder, older builds its server.js. Accept only this launch's exact
      // paths, including the resolved spelling (on macOS /var is /private/var).
      const folders = [launch.pluginFolder, await realpath(launch.pluginFolder)]
      const { path } = plugin.source
      if (!folders.some(folder => path === folder || path === join(folder, "server.js"))) return true
      found = true
    }
    if (!found) return true
    const config = ConfigEntries.parse(await ask.config())
    if (config.some((entry) => entry.type === "document" && hasHooks(entry.info.experimental?.hook))) return true
    if (launch.servers.some((server) => server.process)) return true
    const added = new Set(launch.servers.map((server) => server.name))
    return ServerList.parse(await ask.servers()).data.some((server) => !added.has(server.name))
  } catch {
    return true
  }
}
