import type {
  McpProvider,
  McpRegistrySnapshot,
  McpServerDefinition,
  McpServerRecord,
  McpTransport,
} from "./mcp-skills-integrations.js"
import type { HarnessProfile } from "./providers-acp.js"

/** The per-conversation server for browser and computer use. */
export const MAKO_COMPUTER_SERVER = "mako-computer"
/** The per-conversation server for the Thread's worktree, app and recipe. */
export const MAKO_THREAD_SERVER = "mako"

/** These names belong only to a binding's grant, including on launches where one is missing. */
export function conversationServer(name: string): boolean {
  return name === MAKO_THREAD_SERVER || name === MAKO_COMPUTER_SERVER
}

/**
 * Mako's remote server for agents outside Mako (Claude Code, Cursor, Codex, ChatGPT and others), which start and
 * follow runs in Mako from there. Inside a Thread, `agents_start` on `mako` does that, so no launch is handed it.
 */
export const MAKO_EXTERNAL_SERVER = "mako-external"
/** Where `MAKO_EXTERNAL_SERVER` is served: a server at this address is it, whatever the person named it. */
const MAKO_EXTERNAL_URL = /^https:\/\/api\.runmako\.co\/mcp\/?(?:[?#].*)?$/i

/**
 * Whether a server is Mako's own remote one for outside agents (`MAKO_EXTERNAL_SERVER`), by its name or its address.
 * A person who added it to a harness's config, so that harness can start Mako runs outside Mako, never has it copied
 * into a Thread: an agent there would start a second, unrelated run instead of a Fin it leads.
 */
export function isMakoExternal(server: Pick<McpServerDefinition, "name" | "url">): boolean {
  return server.name === MAKO_EXTERNAL_SERVER || (server.url !== undefined && MAKO_EXTERNAL_URL.test(server.url.trim()))
}
/** The query parameter of the `mako` server's URL that, as `0`, serves it without instructions (`withoutInstructions`). */
export const INSTRUCTIONS_PARAM = "instructions"

/** `url` asking for the `mako` server without its instructions, for a harness that hears them in Mako's own blocks. */
export function withoutInstructions(url: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}${INSTRUCTIONS_PARAM}=0`
}

/** The query parameter of the `mako` server's URL that, as `0`, lists its tools without their fields' descriptions (`withoutFieldWords`). */
export const FIELD_WORDS_PARAM = "fields"

/**
 * `url` asking for the `mako` server's tools without their fields' descriptions, for a harness that keeps only as much
 * of its servers' tool listings as fits a budget (`LayerCapabilities.toolBudget`): each tool's own description stays,
 * and every field keeps its name, type and values.
 */
export function withoutFieldWords(url: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}${FIELD_WORDS_PARAM}=0`
}

/**
 * The `mako` tools an agent must never have to look up to use: starting a Fin, reporting, sending the person's message
 * on, and waiting to be woken. Claude Code defers MCP tools behind its tool search; an agent that hadn't loaded these
 * ran an agent CLI, a background subagent or a sleep instead. Tagged `anthropic/alwaysLoad`, they're in its prompt
 * from the first turn; other harnesses ignore the tag.
 */
export const ALWAYS_LOADED_TOOLS: ReadonlySet<string> = new Set(["agents_start", "agents_report", "agents_send", "wait"])

/** The `_meta` a tool's listing carries when it's one of `ALWAYS_LOADED_TOOLS`. */
export function toolMeta(name: string): { _meta?: { "anthropic/alwaysLoad": true } } {
  return ALWAYS_LOADED_TOOLS.has(name) ? { _meta: { "anthropic/alwaysLoad": true } } : {}
}

const ALL_TRANSPORTS: readonly McpTransport[] = ["stdio", "http", "sse"]
const LOCAL_AND_HTTP: readonly McpTransport[] = ["stdio", "http"]

/**
 * The MCP transports a provider can open, by how Mako drives it. ACP launches
 * pass every transport through; Codex's app-server and Claude's SDK accept
 * stdio and streamable HTTP. Unknown or remote drivers are read permissively
 * so a menu never hides a server the provider might well have.
 */
export function mcpTransportsFor(
  transport: HarnessProfile["transport"] | undefined
): readonly McpTransport[] {
  return transport === "app-server" || transport === "sdk"
    ? LOCAL_AND_HTTP
    : ALL_TRANSPORTS
}

/** The origin of a server on Mako's own list (`tools/mcp-list.ts`), which reaches every harness. */
export const MAKO_LIST_PROVIDER = "mako"

export function onMakoList(server: McpServerRecord): boolean {
  return server.origins.some((origin) => origin.provider === MAKO_LIST_PROVIDER)
}

/**
 * A server on Mako's list that names secrets, or a stdio one that runs once for every Thread: no launch is handed its
 * command or URL. Every harness reaches it through Mako's endpoint (`tools/mcp-proxy.ts`), which fills the values once
 * they're all saved, and starts a shared server once for all of them.
 */
export function servedThroughMako(server: McpServerRecord): boolean {
  return onMakoList(server) && (server.envNames.length + server.headerNames.length > 0 || server.origins.some((origin) => origin.provider === MAKO_LIST_PROVIDER && origin.shared === true))
}

const SCOPE_ORDER = { user: 0, workspace: 1, effective: 2 } as const

/** The most specific native source decides; disabled definitions still reserve their name. */
function ownServerEnabled(server: McpServerRecord, provider: McpProvider): boolean {
  let selected: McpServerRecord["origins"][number] | undefined
  for (const origin of server.origins) {
    if (origin.provider !== provider) continue
    if (!selected || SCOPE_ORDER[origin.scope] >= SCOPE_ORDER[selected.scope]) selected = origin
  }
  return selected !== undefined && selected.enabled !== false
}

function enabledSomewhere(server: McpServerRecord): boolean {
  return server.origins.some((origin) => ownServerEnabled(server, origin.provider))
}

function ownServerNames(
  snapshot: McpRegistrySnapshot,
  provider: McpProvider
): Set<string> {
  return new Set(
    snapshot.servers
      .filter(
        (server) =>
          server.origins.some((origin) => origin.provider === provider)
      )
      .map((server) => server.name)
  )
}

/**
 * Servers the host adds to a launch beyond the provider's own configuration.
 *
 * A provider loads its own configuration natively. On top of that the host
 * projects portable definitions from other providers, and every server on
 * Mako's own list, into every launch (`acpMcpServers`, `codexMcpConfig`,
 * Claude's SDK options). The composer's `/` and `$` menu lists the union, so
 * both the launch and the menu read this one predicate. Conflicts and servers
 * observed unavailable are never projected.
 */
export function projectedMcpServers(
  snapshot: McpRegistrySnapshot,
  provider: McpProvider,
  transports: readonly McpTransport[]
): McpServerRecord[] {
  const own = ownServerNames(snapshot, provider)
  return snapshot.servers.filter((server) => {
    return (
      server.portable &&
      !server.conflict &&
      server.availability !== "unavailable" &&
      enabledSomewhere(server) &&
      transports.includes(server.transport) &&
      !own.has(server.name) &&
      !servedThroughMako(server) &&
      !conversationServer(server.name) &&
      !isMakoExternal(server)
    )
  })
}

/** The provider's own servers plus everything the host projects, in snapshot order. */
export function reachableMcpServers(
  snapshot: McpRegistrySnapshot,
  provider: McpProvider,
  transports: readonly McpTransport[]
): McpServerRecord[] {
  const projected = new Set(
    projectedMcpServers(snapshot, provider, transports).map(
      (server) => server.name
    )
  )
  return snapshot.servers.filter(
    (server) =>
      (server.availability !== "unavailable" && ownServerEnabled(server, provider)) ||
      projected.has(server.name) ||
      (servedThroughMako(server) && !conversationServer(server.name) && enabledSomewhere(server) && !server.missing?.length && !isMakoExternal(server))
  )
}
