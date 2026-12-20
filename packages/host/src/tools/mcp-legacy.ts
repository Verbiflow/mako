import { presentOnly } from "../base/present.js"
import { readFile, rm } from "node:fs/promises"
import { z } from "zod"
import { logOutcome } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import type { AuthoringEntry } from "../contracts/native-authoring.js"
import { PREFERENCE_SCHEMAS, type AccountMcpServer } from "../contracts/preferences.js"
import { deviceLocal, loopback } from "./mcp-local.js"
import type { NativeAuthoring } from "./native-authoring.js"

/**
 * The account's older MCP list (`mcp.servers`, 2026-11-29 to 2026-12-15) is retired. Builds of that time put each
 * harness's user-scope servers in it and installed what it held into every harness on every device, including servers
 * only one device can run (a command in one person's home, a server at the device's own address), so another device's
 * harnesses failed to start them every session, and nothing could take them out of the account. Mako's own list
 * (`mcp.list`, `McpListAccount`) replaced it, and since then builds only read it.
 *
 * Each device, once: keeps a copy of the list as it last heard it, clears it from the account (so no build serves it
 * again), and removes from its harnesses' user-scope files the copies an older build installed from it that can't run
 * here: one whose command is a path outside this device's home that doesn't exist here, and, where that proves the
 * list came from another device, one at "this device's own address" that is the same definition. A copy that may be
 * this device's own stays. Each removal goes through the harness's own authoring path, which keeps the file as it was
 * in Mako's backups. The copy goes once nothing is left to remove, with the older builds' `mcp-account.json`.
 */
export interface LegacyMcpDeps {
  /** The account's older list as this device last heard it; undefined once it's cleared. */
  read(): readonly AccountMcpServer[] | undefined
  /** Clears the older list from the account; false when the account didn't confirm it. */
  clear(): Promise<boolean>
  authoring: Pick<NativeAuthoring, "catalog" | "preview" | "apply">
  /** This device's home folder: what's outside it was written for another device. */
  home: string
  /** Where this device keeps its copy of the older list until its copies are gone. */
  file: string
  /** The older builds' record of the names they installed (`mcp-account.json`), which nothing reads. */
  oldFile: string
}

const KeptSchema = z.lazy(() => z.object({ version: z.literal(1), servers: PREFERENCE_SCHEMAS["mcp.servers"] }))

export interface LegacyMcpOutcome {
  cleared: boolean
  removed: string[]
  /** Copies left in place, each with why. */
  kept: string[]
}

export async function retireLegacyMcpServers(deps: LegacyMcpDeps): Promise<LegacyMcpOutcome> {
  const outcome: LegacyMcpOutcome = { cleared: false, removed: [], kept: [] }
  const live = deps.read() ?? []
  const kept = await readKept(deps.file)
  const servers = new Map([...kept, ...live].map((server) => [server.name, server]))
  if (live.length) {
    await publishFile(deps.file, JSON.stringify({ version: 1, servers: [...servers.values()] }), { mode: 0o600, dirMode: 0o700 })
    outcome.cleared = await deps.clear()
  }
  if (!servers.size) {
    await rm(deps.oldFile, { force: true })
    return outcome
  }
  // A command outside this home that isn't here proves the list was written on another device.
  const local = [...servers.values()].filter((server) => server.transport === "stdio" && deviceLocal(server, deps.home))
  const here = await presentOnly(local, (server) => server.command ?? "")
  const foreign = local.filter((server) => !here.includes(server))
  const elsewhere = foreign.length > 0
  const removable = new Map<string, AccountMcpServer>()
  for (const server of servers.values()) {
    if (foreign.includes(server) || (elsewhere && loopback(server.url))) removable.set(server.name, server)
    else if (deviceLocal(server, deps.home)) outcome.kept.push(`${server.name} (may be this device's own)`)
  }
  let failure: unknown
  for (let pass = 0; pass < 32 && removable.size; pass++) {
    const found = await nextCopy(deps, removable)
    if (!found) break
    try {
      const target = { provider: found.view.provider, family: "mcp" as const, cwd: deps.home }
      const plan = await deps.authoring.preview(deps.home, target, { kind: "remove", entryId: found.entry.id })
      if (plan.effect === "unchanged") throw new Error("its file wouldn't change")
      await deps.authoring.apply(deps.home, target, plan.change, plan.revision)
      outcome.removed.push(`${found.entry.name}@${found.view.provider}`)
    } catch (error) {
      failure ??= error
      outcome.kept.push(`${found.entry.name}@${found.view.provider} (not removed)`)
      removable.delete(found.entry.name)
    }
  }
  if (failure === undefined) {
    await rm(deps.file, { force: true })
    await rm(deps.oldFile, { force: true })
  }
  const fields = { cleared: outcome.cleared, removed: outcome.removed.join(",") || "none", kept: outcome.kept.join(",").slice(0, 400) || "none" }
  if (failure === undefined) logOutcome({ area: "mcp-sync", op: "retire older list", outcome: "ok", fields })
  else logOutcome({ area: "mcp-sync", op: "retire older list", outcome: "failed", reason: "remove-failed", fields, failure: { error: failure } })
  return outcome
}

/** The next user-scope copy of a removable server in any harness, as that harness's authoring view reads it now. */
async function nextCopy(deps: LegacyMcpDeps, removable: ReadonlyMap<string, AccountMcpServer>) {
  const catalog = await deps.authoring.catalog(deps.home)
  for (const view of catalog.views) {
    if (view.family !== "mcp" || !view.operations.remove.supported) continue
    const user = new Set(view.sources.filter((source) => source.scope === "user").map((source) => source.id))
    const entry = view.entries.find((each) => user.has(each.sourceId) && sameDefinition(each, removable.get(each.name)))
    if (entry) return { view, entry }
  }
  return undefined
}

/** An entry an older build installed from the list says exactly what the list said. */
function sameDefinition(entry: AuthoringEntry, server: AccountMcpServer | undefined): boolean {
  const mcp = entry.mcp
  if (!mcp || !server || mcp.transport !== server.transport) return false
  if (server.transport === "stdio") return mcp.command === server.command && JSON.stringify(mcp.args ?? []) === JSON.stringify(server.args ?? [])
  return mcp.url === server.url
}

async function readKept(file: string): Promise<AccountMcpServer[]> {
  try {
    return KeptSchema.safeParse(JSON.parse(await readFile(file, "utf8"))).data?.servers ?? []
  } catch {
    return []
  }
}
