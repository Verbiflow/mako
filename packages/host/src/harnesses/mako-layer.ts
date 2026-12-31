import { onWindows } from "../base/platform.js"
import type { ToolDelivery } from "./tool-delivery.js"
import { applyControlEnvironment } from "../base/control-launch.js"
import { hostLog } from "../base/host-log.js"
import { NO_REACH } from "../contracts/instruction-reach.js"
import { TOOL_FAMILIES, replacement, type LayerServer, type MakoLayer, type Replacement, type ToolFamily } from "../contracts/mako-layer.js"
import { applyThreadEnvironment } from "../workspaces/index.js"
import { conversationServers, launchBlocks, type ProviderStartOptions } from "./live-driver.js"

/**
 * The layer for one launch, from what the host already decides for it: its
 * servers and their grant, its instructions, and what native routing takes
 * from the harness. Read where a driver reads its launch options. A Thread
 * with `agents_start` takes out the harness's own spawning and agent teams,
 * whatever its role: its delegation is Mako's Fins.
 */
export function layerOf(options: Pick<ProviderStartOptions, "conversationTools" | "nativeRouting" | "primer" | "nativeCalls" | "threadEnvironment" | "projectInstructions">, delivery?: ToolDelivery): MakoLayer {
  const thread = options.nativeRouting?.()
  const tools = options.conversationTools
  const replaces: Replacement[] = []
  const reach = options.projectInstructions ?? NO_REACH
  if (thread) replaces.push(
    { native: "spawn-subagent", strength: "remove" },
    { native: "agent-team", strength: "remove" },
    { native: "schedule-work", strength: "remove" },
    { native: "worktree", strength: "remove" },
  )
  return {
    role: thread?.role ?? "thread",
    instructions: [...launchBlocks(options, delivery), ...reach.block ? [reach.block] : []],
    servers: tools ? conversationServers(tools).filter(({ name }) => !delivery || delivery.offered(name)).map(({ name, url }) => ({ name, url, token: tools.token, families: familiesOf(name) })) : [],
    replaces,
    projectFiles: { fallbackNames: reach.fallbackNames, paths: reach.paths },
    keepsPersonSetup: true,
  }
}

function familiesOf(server: string): ToolFamily[] {
  // SAFETY: TOOL_FAMILIES is a const object literal, so its own keys are exactly ToolFamily.
  return (Object.keys(TOOL_FAMILIES) as ToolFamily[]).filter((family) => TOOL_FAMILIES[family].server === server)
}

/**
 * Whether the launch takes the harness's own spawning out, each switch
 * logged: `via` names the harness's switch.
 */
export function spawnsRemoved(layer: MakoLayer, harness: string, via: string, conversation: string): boolean {
  if (replacement(layer, "spawn-subagent") !== "remove") return false
  hostLog("routing", "native spawns off", { harness, via, conversation })
  return true
}

/** Mako's servers as an HTTP MCP client takes them, the grant as a bearer header. */
export function bearerServers(layer: MakoLayer): Array<LayerServer & { authorization: string }> {
  return layer.servers.map((server) => ({ ...server, authorization: `Bearer ${server.token}` }))
}

/**
 * The layer's environment on the process a driver starts, which every command the agent runs inherits: Local
 * Control's CLI on `PATH` and its session, and the Thread's values with the attribution hooks Git reads from
 * `GIT_CONFIG_*`. Each clears what a Mako that started this host from a Thread left there.
 */
export function applyLayerEnvironment(env: NodeJS.ProcessEnv, options: Pick<ProviderStartOptions, "conversationTools" | "threadEnvironment">, protectedNames: readonly string[] = []): void {
  // Setup can supply a key for the app. Keep the agent on its selected account even when it uses no key.
  const held = protectedNames.map(name => [name, env[name]] as const)
  applyControlEnvironment(env, options.conversationTools?.control)
  applyThreadEnvironment(env, options.threadEnvironment)
  if (held.length && onWindows()) {
    // Windows folds names when spawning, even though this environment is a plain object.
    const names = new Set(protectedNames.map(name => name.toUpperCase()))
    for (const name of Object.keys(env)) if (names.has(name.toUpperCase())) delete env[name]
  }
  for (const [name, value] of held) {
    if (value === undefined) delete env[name]
    else env[name] = value
  }
}
