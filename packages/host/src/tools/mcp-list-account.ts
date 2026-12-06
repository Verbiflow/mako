import { readFile } from "node:fs/promises"
import { z } from "zod"
import { hostLog } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import type { McpListServer } from "../contracts/mcp-skills-integrations.js"
import type { AccountMcpList } from "../contracts/preferences.js"
import { PREFERENCE_VALUE_BYTES } from "@mako/protocol/preferences"
import type { McpList } from "./mcp-list.js"
import { serverFingerprint } from "./mcp-proposals.js"

/**
 * Mako's own MCP list follows the person's account (`mcp.list`, `docs/agent-abilities.md` §3), as their rules do: each
 * server by its name, the later edit winning, a removal kept as one. Definitions only: a server's values stay on the
 * device that was given them, and a device that lacks one shows it waiting, never a harness without it. A server of a
 * project with a GitHub remote follows by the repository's key; one of a folder without one stays on its device.
 *
 * Each look compares the list here, the account's and what the two last agreed on (`file`): a server changed only here
 * goes up, one changed only in the account comes down, and where both changed the account's stands. Never on a turn's
 * path: the ten-minute look with skills and rules, and a look soon after the list changes here.
 */
export interface McpListAccountDeps {
  list: Pick<McpList, "servers" | "change">
  /** The account's list, and writing it; undefined with no account to follow. */
  read(): AccountMcpList | undefined
  write(list: AccountMcpList): Promise<void>
  /** Where what this device and the account last agreed on is kept, by name: each server's fingerprint, or null. */
  file: string
  now?(): number
}

/** A removal is kept this long, for devices that were away, then forgotten. */
const REMOVAL_KEPT_MS = 30 * 24 * 60 * 60_000
/** The most servers the account keeps, removals included (`mcp.list`). */
const KEPT = 64

const AgreedSchema = z.lazy(() => z.object({ version: z.literal(1), servers: z.record(z.string(), z.string().nullable()) }))

/** A server that may follow: everyone's, or a project's named by its repository (a local folder's path isn't). */
function follows(server: McpListServer): boolean {
  return server.project === undefined || server.project.startsWith("github.com/")
}

/**
 * The servers a cloud machine serves from its person's account (`McpList.followed`): each one the account keeps that may
 * follow, as the account says it, read-only. A removal (`null`) serves nothing.
 */
export function followedServers(list: AccountMcpList | undefined): McpListServer[] {
  return Object.values(list ?? {}).flatMap((entry) => (entry.server && follows(entry.server) ? [entry.server] : []))
}

export class McpListAccount {
  readonly #deps: McpListAccountDeps
  #following: Promise<{ here: string[]; account: string[] }> | undefined

  constructor(deps: McpListAccountDeps) {
    this.#deps = deps
  }

  /** One look; answers the names it changed here and in the account. A look asked for while one runs joins it. */
  follow(): Promise<{ here: string[]; account: string[] }> {
    this.#following ??= this.#look().finally(() => (this.#following = undefined))
    return this.#following
  }

  async #look(): Promise<{ here: string[]; account: string[] }> {
    const account = this.#deps.read()
    if (!account) return { here: [], account: [] }
    const local = new Map((await this.#deps.list.servers()).filter(follows).map((server) => [server.name, server]))
    const agreed = await this.#agreed()
    const next: AccountMcpList = { ...account }
    const now = Math.max(this.#deps.now?.() ?? Date.now(), ...Object.values(account).map((entry) => entry.at + 1))
    const changedHere: string[] = []
    const changedThere: string[] = []
    const settled: Record<string, string | null> = {}
    for (const name of new Set([...local.keys(), ...Object.keys(account), ...Object.keys(agreed)])) {
      const mine = local.get(name)
      const theirs = account[name]?.server ?? undefined
      const mineAt = serverFingerprint(mine) ?? null
      const theirsAt = serverFingerprint(theirs) ?? null
      const last = agreed[name] ?? null
      if (mineAt === theirsAt) {
        settled[name] = mineAt
        continue
      }
      if (mineAt !== last && theirsAt === last) {
        // Changed here only: the account takes it (a removal as null).
        next[name] = { server: mine ?? null, at: now }
        changedThere.push(name)
        settled[name] = mineAt
        continue
      }
      // Changed in the account (or on both sides, where the account's stands): this list takes it.
      try {
        if (theirs) await this.#deps.list.change({ action: "put", server: theirs })
        else if (mine) await this.#deps.list.change({ action: "remove", name })
        changedHere.push(name)
        settled[name] = theirsAt
      } catch (error) {
        hostLog("tools", "a server from the account wasn't put on Mako's list", { server: name, problem: error instanceof Error ? error.message.slice(0, 200) : String(error) })
        settled[name] = last
      }
    }
    // Removals every device has had a month to see go, then the oldest past what the account keeps.
    for (const [name, entry] of Object.entries(next)) if (entry.server === null && entry.at < now - REMOVAL_KEPT_MS) delete next[name]
    const kept = Object.entries(next).sort(([, left], [, right]) => right.at - left.at).slice(0, KEPT)
    const trimmed: AccountMcpList = Object.fromEntries(kept)
    if (changedThere.length && new TextEncoder().encode(JSON.stringify(trimmed)).byteLength > PREFERENCE_VALUE_BYTES) {
      hostLog("tools", "Mako's MCP list is too large to follow the account; it stays on this device", { servers: kept.length })
      return { here: changedHere, account: [] }
    }
    if (changedThere.length) await this.#deps.write(trimmed)
    await publishFile(this.#deps.file, JSON.stringify({ version: 1, servers: settled }), { mode: 0o600, dirMode: 0o700 })
    if (changedHere.length || changedThere.length) hostLog("tools", "Mako's MCP list follows the account", { here: changedHere.join(",") || "none", account: changedThere.join(",") || "none" })
    return { here: changedHere, account: changedThere }
  }

  async #agreed(): Promise<Record<string, string | null>> {
    const text = await readFile(this.#deps.file, "utf8").catch(() => undefined)
    if (text === undefined) return {}
    try {
      return AgreedSchema.safeParse(JSON.parse(text)).data?.servers ?? {}
    } catch {
      return {}
    }
  }
}
