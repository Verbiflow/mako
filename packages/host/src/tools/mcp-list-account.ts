import { readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { z } from "zod"
import { publishFile } from "../base/published-files.js"
import { syncArea } from "../base/sync-areas.js"
import type { McpListServer } from "../contracts/mcp-skills-integrations.js"
import type { AccountMcpList } from "../contracts/preferences.js"
import { PREFERENCE_VALUE_BYTES } from "@mako/protocol/preferences"
import type { McpList } from "./mcp-list.js"
import { followsAccount as follows } from "./mcp-local.js"
import { serverFingerprint } from "./mcp-proposals.js"

/**
 * Mako's own MCP list follows the person's account (`mcp.list`, `docs/agent-abilities.md` §3), as their rules do: each
 * server by its name, the later edit winning, a removal kept as one. Definitions only: a server's values stay on the
 * device that was given them, and a device that lacks one shows it waiting, never a harness without it. A server of a
 * project with a GitHub remote follows by the repository's key; one of a folder without one stays on its device, as
 * does one only this device can reach (`deviceLocal`: its own address, or a command outside its home), and one another
 * device sent that only that device can reach is left in the account and not put here.
 *
 * Each look compares the list here, the account's and what the two last agreed on (`file`): a server changed only here
 * goes up, one changed only in the account comes down, and where both changed the account's stands. Never on a turn's
 * path: the ten-minute look with skills and rules, and a look soon after the list changes here.
 */
export interface McpListAccountDeps {
  list: Pick<McpList, "servers" | "change">
  /** The account's list, and writing it; undefined with no account to follow. */
  read(): AccountMcpList | undefined
  /** False when the preference is staged but its account has not confirmed this edit. */
  write(list: AccountMcpList): Promise<void | boolean>
  /** Where what this device and the account last agreed on is kept, by name: each server's fingerprint, or null. */
  file: string
  /** This device's home folder, which says what only this device can reach (`deviceLocal`). */
  home?: string
  now?(): number
}

/** A removal is kept this long, for devices that were away, then forgotten. */
const REMOVAL_KEPT_MS = 30 * 24 * 60 * 60_000
/** The most servers the account keeps, removals included (`mcp.list`). */
const KEPT = 64

const AgreedSchema = z.lazy(() => z.object({ version: z.literal(1), servers: z.record(z.string(), z.string().nullable()) }))

/**
 * The servers a device or cloud machine at `home` serves from its person's account (`McpList.followed`): each one the
 * account keeps that may follow there, as the account says it, read-only. A removal (`null`) serves nothing.
 */
export function followedServers(list: AccountMcpList | undefined, home?: string): McpListServer[] {
  return Object.values(list ?? {}).flatMap((entry) => (entry.server && follows(entry.server, home) ? [entry.server] : []))
}

type Changes = { here: string[]; account: string[] }
/** One look: what it changed, whether both ends now agree, and, when they don't, why as a slug (`docs/tracing.md`). */
type Look = { changes: Changes; complete: boolean; reason?: string }

function incomplete(reason: string): Look {
  return { changes: { here: [], account: [] }, complete: false, reason }
}

/** Where following the account's MCP list stands, in Settings › Diagnostics and as one `mcp-sync look` line a look. */
const mcpSync = syncArea("mcp-sync", "Your MCP servers")

export class McpListAccount {
  readonly #deps: McpListAccountDeps
  #following: Promise<Look> | undefined

  /** A list and its agreement change owners together. A returning owner gets a new enrollment. */
  static bind(list: McpList, account?: Pick<McpListAccountDeps, "read" | "write" | "home"> & { owner: string }): McpListAccount | undefined {
    list.bind(account?.owner)
    if (!account) return undefined
    const enrollment = list.enrollment
    return new McpListAccount({
      list,
      read: () => enrollment === list.enrollment ? account.read() : undefined,
      write: account.write,
      ...(account.home !== undefined && { home: account.home }),
      file: join(dirname(enrollment.file), "mcp-list-account.json"),
    })
  }

  constructor(deps: McpListAccountDeps) {
    this.#deps = deps
  }

  /** One look; answers the names it changed here and in the account. A look asked for while one runs joins it. */
  async follow(): Promise<Changes> {
    return (await this.#follow()).changes
  }

  /** Both ends must compare against the fresh answer. A joined repair must also have succeeded. */
  async followForMove(refresh: () => Promise<void>): Promise<void> {
    try {
      const joined = this.#following
      await refresh()
      const { complete } = await (joined ?? this.#follow())
      if (complete) {
        const local = (await this.#deps.list.servers()).filter((server) => follows(server, this.#deps.home))
        const account = this.#deps.read()
        if (account && local.length === followedServers(account, this.#deps.home).length &&
          local.every((server) => serverFingerprint(server) === serverFingerprint(account[server.name]?.server ?? undefined))) return
      }
    } catch {
      // A storage or validation error may contain a definition. Only the move refusal leaves this boundary.
    }
    throw new Error("Couldn’t refresh MCP definitions.")
  }

  #follow(): Promise<Look> {
    this.#following ??= this.#traced().finally(() => (this.#following = undefined))
    return this.#following
  }

  async #traced(): Promise<Look> {
    const pass = mcpSync.op("look")
    try {
      const look = await this.#look()
      const fields = { here: look.changes.here.length, account: look.changes.account.length }
      // A look that met a change mid-way, or an account not read yet, tries again at the next; one whose edits didn't land failed.
      if (look.complete) pass.end({ outcome: "ok", fields })
      else pass.end({ outcome: look.reason === "list-changed" || look.reason === "no-account" ? "skipped" : "failed", reason: look.reason ?? "incomplete", fields })
      return look
    } catch (error) {
      // Only the reason: a storage or validation error may hold a server's definition.
      pass.end({ outcome: "failed", reason: "look-failed" })
      throw error
    }
  }

  async #look(): Promise<Look> {
    const account = this.#deps.read()
    if (!account) return incomplete("no-account")
    let complete = true
    let reason: string | undefined
    const home = this.#deps.home
    const servers = await this.#deps.list.servers()
    const local = new Map(servers.filter((server) => follows(server, home)).map((server) => [server.name, server]))
    const privateNames = new Set(servers.filter((server) => !follows(server, home)).map((server) => server.name))
    // Another device's server only it can reach stays in the account for it, and isn't put here.
    const theirsOnly = new Set(Object.entries(account).flatMap(([name, entry]) => (entry.server && !follows(entry.server, home) ? [name] : [])))
    const agreed = await this.#agreed()
    const current = () => isDeepStrictEqual(account, this.#deps.read())
    if (!current()) return incomplete("list-changed")
    const next: AccountMcpList = { ...account }
    const now = Math.max(this.#deps.now?.() ?? Date.now(), ...Object.values(account).map((entry) => entry.at + 1))
    let changedHere: string[] = []
    const changedThere: string[] = []
    const settled: Record<string, string | null> = {}
    for (const name of new Set([...local.keys(), ...Object.keys(account), ...Object.keys(agreed)])) {
      // A folder-only entry with the same name never becomes an account edit or a replacement target.
      if (privateNames.has(name)) {
        settled[name] = agreed[name] ?? null
        if (account[name]?.server && !theirsOnly.has(name)) {
          complete = false
          reason ??= "name-taken-here"
        }
        continue
      }
      if (theirsOnly.has(name) && !local.has(name)) {
        settled[name] = agreed[name] ?? null
        continue
      }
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
      if (!current()) return incomplete("list-changed")
      // The person's queued edit may have run since the look began.
      const guard = (latest: readonly McpListServer[]) => {
        if (!current() || (serverFingerprint(latest.find((entry) => entry.name === name)) ?? null) !== mineAt)
          throw new Error("The MCP list changed during sync.")
      }
      try {
        if (theirs) await this.#deps.list.change({ action: "put", server: theirs }, guard)
        else if (mine) await this.#deps.list.change({ action: "remove", name }, guard)
        changedHere.push(name)
        settled[name] = theirsAt
      } catch {
        complete = false
        reason ??= "apply-failed"
        settled[name] = last
      }
    }
    if (changedHere.length) {
      // A change reported as applied must also be visible. Otherwise the next look could publish its absence as a removal.
      const applied = new Map((await this.#deps.list.servers()).filter((server) => follows(server, home)).map((server) => [server.name, server]))
      changedHere = changedHere.filter((name) => {
        if ((serverFingerprint(applied.get(name)) ?? null) === settled[name]) return true
        complete = false
        reason ??= "apply-unseen"
        settled[name] = agreed[name] ?? null
        return false
      })
    }
    // Removals every device has had a month to see go, then the oldest past what the account keeps.
    for (const [name, entry] of Object.entries(next)) if (entry.server === null && entry.at < now - REMOVAL_KEPT_MS) delete next[name]
    if (changedThere.length) {
      // Only old removals may make room. Trimming an active server would remove it here on the next look.
      const edits = new Set(changedThere)
      const required = Object.entries(next).filter(([name, entry]) => entry.server || edits.has(name))
      const removals = Object.entries(next).filter(([name, entry]) => !entry.server && !edits.has(name))
      removals.sort(([, left], [, right]) => right.at - left.at)
      const trimmed: AccountMcpList = Object.fromEntries([...required, ...removals].slice(0, KEPT))
      const fits = required.length <= KEPT && Buffer.byteLength(JSON.stringify(trimmed)) <= PREFERENCE_VALUE_BYTES
      if (!fits || !current() || await this.#deps.write(trimmed) === false) {
        // Edits here stay pending for the next look.
        complete = false
        reason ??= "write-unconfirmed"
        for (const name of changedThere) settled[name] = agreed[name] ?? null
        changedThere.length = 0
      }
    }
    if (!this.#deps.read()) return incomplete("no-account")
    if (!isDeepStrictEqual(agreed, settled)) await publishFile(this.#deps.file, JSON.stringify({ version: 1, servers: settled }), { mode: 0o600, dirMode: 0o700 })
    return { changes: { here: changedHere, account: changedThere }, complete, ...(reason && { reason }) }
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
