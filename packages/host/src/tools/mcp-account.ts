import { readFile } from "node:fs/promises"
import { z } from "zod"
import { publishFile } from "../base/published-files.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { errorMessage } from "../base/error-message.js"
import { MAKO_LIST_PROVIDER } from "../contracts/mcp-reach.js"
import type { McpRegistrySnapshot, McpServerRecord, McpSyncTarget } from "../contracts/mcp-skills-integrations.js"
import type { AccountMcpServer } from "../contracts/preferences.js"
import type { McpSync } from "./mcp-sync.js"

/**
 * The MCP servers that follow the person's account (2026-11-29): each harness's user-scope server that carries no
 * secret (`portable`: no inline environment or header values, no credentials in its arguments or URL), by name. A Mac
 * adds what it has to the account's list, and installs what the list has that it lacks into each harness that takes
 * MCP writes, through the same preview and write as Settings' sync. A server removed on this Mac leaves the list; one
 * that carries a secret stays on its Mac, as does every value its environment names.
 */
export interface McpAccountDeps {
  sync: Pick<McpSync, "preview" | "apply">
  /** The harnesses whose MCP configuration Mako edits. */
  editable(provider: string): boolean
  /** The account's list, and writing it; undefined with no account to follow. */
  read(): AccountMcpServer[] | undefined
  write(servers: AccountMcpServer[]): Promise<void>
  /** Where the names this Mac last had are kept, so a removal here is told from a server it never had. */
  file: string
}

const SeenSchema = z.lazy(() => z.object({ version: z.literal(1), names: z.array(z.string()) }))

/** This Mac's servers that may follow: user scope in a harness's own file, portable, one definition. */
export function portableUserServers(snapshot: McpRegistrySnapshot): AccountMcpServer[] {
  return snapshot.servers
    .filter((server) => server.portable && !server.conflict && server.origins.some((origin) => origin.scope === "user" && origin.provider !== MAKO_LIST_PROVIDER))
    .map((server) => {
      const kept: AccountMcpServer = { name: server.name, transport: server.transport, envNames: [...server.envNames], headerNames: [...server.headerNames] }
      if (server.command !== undefined) kept.command = server.command
      if (server.args !== undefined) kept.args = [...server.args]
      if (server.url !== undefined) kept.url = server.url
      return kept
    })
    .sort((left, right) => left.name.localeCompare(right.name))
}

export class McpAccount {
  readonly #deps: McpAccountDeps

  constructor(deps: McpAccountDeps) {
    this.#deps = deps
  }

  /** One look: the account's list brought up to this Mac's, and what this Mac lacks installed. Names what it installed. */
  async follow(snapshot: McpRegistrySnapshot): Promise<string[]> {
    const account = this.#deps.read()
    if (!account) return []
    const here = portableUserServers(snapshot)
    const named = new Set(snapshot.servers.map((server) => server.name))
    const seen = await this.#seen()
    // Gone from this Mac since the last look: the person removed it here, so it leaves the account's list.
    const removed = new Set(seen.filter((name) => !named.has(name)))
    const list = new Map(account.filter((server) => !removed.has(server.name)).map((server) => [server.name, server]))
    // New on this Mac since the last look goes up; one it had already stays as the account says, so a removal made on
    // another Mac isn't undone by one that still has it.
    const before = new Set(seen)
    for (const server of here) if (!before.has(server.name) && !list.has(server.name)) list.set(server.name, server)
    const next = [...list.values()].sort((left, right) => left.name.localeCompare(right.name))
    if (JSON.stringify(next) !== JSON.stringify(account)) await this.#deps.write(next)
    const installed: string[] = []
    for (const server of next) {
      if (named.has(server.name)) continue
      if (await this.#install(snapshot, server)) installed.push(server.name)
    }
    await this.#keep([...named, ...installed])
    if (installed.length || removed.size) hostLog("tools", "MCP servers follow the account", { installed: installed.join(",") || "none", removed: [...removed].join(",") || "none" })
    return installed
  }

  /** Writes one account server into every harness here that takes MCP writes; true when any took it. */
  async #install(snapshot: McpRegistrySnapshot, server: AccountMcpServer): Promise<boolean> {
    const record: McpServerRecord = { ...server, id: `account:${server.name}`, origins: [], portable: true }
    const withAccount: McpRegistrySnapshot = { ...snapshot, servers: [...snapshot.servers, record] }
    let any = false
    for (const provider of snapshot.providers) {
      if (!provider.available || !this.#deps.editable(provider.id)) continue
      const target: McpSyncTarget = { provider: provider.id, account: provider.account, scope: "user" }
      try {
        const preview = await this.#deps.sync.preview(withAccount, record.id, target)
        if (preview.action !== "add" && preview.action !== "replace") continue
        await this.#deps.sync.apply(withAccount, record.id, target)
        any = true
      } catch (error) {
        hostWarn("tools", "an account MCP server wasn't installed", { server: server.name, harness: provider.id, problem: errorMessage({ error }).slice(0, 200) })
      }
    }
    return any
  }

  async #seen(): Promise<string[]> {
    const text = await readFile(this.#deps.file, "utf8").catch(() => null)
    if (text === null) return []
    try {
      const parsed = SeenSchema.safeParse(JSON.parse(text))
      return parsed.success ? parsed.data.names : []
    } catch {
      return []
    }
  }

  async #keep(names: string[]): Promise<void> {
    await publishFile(this.#deps.file, JSON.stringify({ version: 1, names: [...new Set(names)].sort() }), { mode: 0o600, dirMode: 0o700 })
  }
}
