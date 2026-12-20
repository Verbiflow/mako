import { readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { z } from "zod"
import { hostWarn } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import type { Secrets } from "../base/secrets.js"
import { McpListServerSchema } from "../contracts/config-kinds.js"
import { MAKO_LIST_PROVIDER } from "../contracts/mcp-reach.js"
import type { McpListChange, McpListServer } from "../contracts/mcp-skills-integrations.js"
import { followsAccount } from "./mcp-local.js"
import { parseMcpDefinition, type McpDiscoveredDefinition } from "./mcp-registry.js"

/**
 * The MCP servers the person added to Mako itself (`mcp-servers.json`, docs/agent-abilities.md §3): each one
 * reaches every harness Mako launches, as origin provider `mako`. One with no secret goes through the same projection
 * as a server another harness's file holds (`projectedMcpServers`); one that names secrets is served through Mako's
 * own endpoint (`McpProxy`), which fills their values, so no harness's config, command line or environment holds one.
 * So is a stdio server that runs once for every Thread (`shares`), which one process serves for every launch.
 * The file is read once and kept in memory, and the names of the saved values on the first discovery that needs them;
 * only this module writes either, so a launch reads nothing more than it did.
 */

/** Whether a server on the list is reached through Mako's endpoint: it names values, or signs in with OAuth. */
export function throughMako(server: McpListServer): boolean {
  return server.secrets.length > 0 || (server.transport !== "stdio" && server.auth === "oauth")
}

/**
 * Whether a stdio server runs once for every Thread rather than once for each harness session (`McpProxy`): one of every
 * Thread that names no folder of its own. A project's server starts in a Thread's checkout and may keep state for the
 * one client it expects, and a relative command or argument is a path into that checkout.
 */
export function sharesByDefault(server: McpListServer): boolean {
  return server.transport === "stdio" && server.project === undefined && ![server.command, ...server.args].some(namesFolder)
}

/** A path relative to where it starts: `./x` or `../x`. */
function namesFolder(part: string): boolean {
  return /^\.\.?[\\/]/.test(part)
}

/** Where a value is kept: one record of the `mcp-secret` kind per server and name. */
function secretName(server: string, secret: string, prefix = ""): string {
  return `${prefix}${server}/${secret.toLowerCase()}`
}

/**
 * The file: its servers, and the person's choice for each stdio server that differs from `sharesByDefault` (`shared`).
 * The choice is about this device's processes, so it stays here and never goes into a server's definition, which follows
 * the account to builds that would pass over a server with a field they don't know.
 */
const FileSchema = z.lazy(() => z.object({ version: z.literal(1), servers: z.array(z.unknown()), shared: z.record(z.string(), z.boolean()).optional() }))

/** A file as read: its valid servers, and the person's sharing choices by server name. */
interface ListFile {
  servers: McpListServer[]
  sharing: ReadonlyMap<string, boolean>
}

export function mcpListPath(userRoot: string): string {
  return join(userRoot, "mcp-servers.json")
}

/**
 * A folder's project as a server's `project` names it, first the key a new server is kept under (its project's key, or
 * its own path without one), then the keys it was known by before that still reach it (`ProjectIdentities.keys`).
 */
export type McpProjectOf = (folder: string) => Promise<readonly string[]>

export class McpList {
  readonly #local: string
  #scope: { file: string; prefix: string }
  readonly #secrets: Pick<Secrets, "read" | "write" | "delete" | "list" | "lend">
  readonly #projectOf: McpProjectOf | undefined
  /** Each folder's project as last read, for what a launch's grant is handed without waiting: read once a folder. */
  readonly #projects = new Map<string, Promise<readonly string[]>>()
  readonly #projectsNow = new Map<string, readonly string[]>()
  #servers: Promise<McpListServer[]> | undefined
  /** The person's choice, by server name, where it differs from `sharesByDefault`: as last read with the servers. */
  #sharing: ReadonlyMap<string, boolean> = new Map()
  /** The list as last read, for what a launch's grant is handed without waiting. */
  #current: McpListServer[] = []
  /** The names of the values saved (`secretName`), read once a server needs them. */
  #saved: Promise<Set<string>> | undefined
  #savedNow: Set<string> | undefined
  /** After a server was put, switched or removed (never a value): what follows the list looks again (`McpListAccount`). */
  changed?: () => void
  /** A removed server's sign-in is forgotten and revoked (`McpOAuth.signOut`). */
  signOut?: (key: string) => Promise<void>
  /** Whether a server that signs in has been (`McpOAuth.signedIn`). */
  signedIn?: (key: string) => Promise<boolean>

  /** Each server on the list that signs in with OAuth, and whether the person has. */
  async signIns(): Promise<Map<string, "needed" | "signed-in">> {
    const scope = this.#scope
    const servers = (await this.listed().catch(() => [])).filter((server) => server.transport !== "stdio" && server.auth === "oauth")
    this.checkEnrollment(scope)
    return new Map(await Promise.all(servers.map(async (server) => [server.name, (await this.signedIn?.(this.signInKey(server.name))) ? "signed-in" as const : "needed" as const] as const)))
  }
  /** A stalled edit waits only on its own file. Another account can use its list immediately. */
  readonly #writing = new Map<string, Promise<void>>()

  constructor(file: string, secrets: Pick<Secrets, "read" | "write" | "delete" | "list" | "lend">, projectOf?: McpProjectOf, prefix = "") {
    this.#local = file
    this.#secrets = secrets
    this.#projectOf = projectOf
    this.#scope = { file, prefix }
  }

  /** The older list has no owner. Keep it and its values local, even on first sign-in. */
  bind(owner: string | undefined): void {
    this.#scope = owner
      ? { file: mcpListPath(join(dirname(this.#local), "preferences", owner)), prefix: `account/${owner}/` }
      : { file: this.#local, prefix: "" }
    this.#servers = undefined
    this.#current = []
    this.#sharing = new Map()
  }

  /** A new enrollment of the same person also retires earlier reads and queued changes. */
  get enrollment(): { readonly file: string } {
    return this.#scope
  }

  checkEnrollment(enrollment: { readonly file: string }): void {
    if (this.#scope !== enrollment) throw new Error("The MCP account changed.")
  }

  /** `folder`'s project, the key a server added for it is kept under: read once and kept. */
  async project(folder: string): Promise<string | undefined> {
    return (await this.#keys(folder))[0]
  }

  /** Every key that reaches `folder`'s project (`McpProjectOf`), read once and kept. */
  #keys(folder: string): Promise<readonly string[]> {
    let read = this.#projects.get(folder)
    if (!read) {
      read = (this.#projectOf?.(folder) ?? Promise.resolve([])).catch(() => []).then((keys) => {
        this.#projectsNow.set(folder, keys)
        return keys
      })
      this.#projects.set(folder, read)
    }
    return read
  }

  /**
   * Whether a server reaches Threads whose folder's project has `keys`: every server without a project, and a project's
   * own there, under its key or one it was known by before (a repository's own, before it filed under a project folder
   * of several). A server kept by a folder's path, as a project folder was before it had a portable identity, reaches
   * where that folder's project is now (its project read beforehand, `#readKeptPaths`).
   */
  #reaches(server: McpListServer, keys: readonly string[]): boolean {
    if (server.project === undefined || keys.includes(server.project)) return true
    return keys.length > 0 && keptByPath(server.project) && this.#projectsNow.get(server.project)?.[0] === keys[0]
  }

  /** The project of each folder a server is kept by, so `#reaches` can say whether it's the one a Thread's is now. */
  async #readKeptPaths(servers: readonly McpListServer[]): Promise<void> {
    await Promise.all(servers.flatMap((server) => server.project !== undefined && keptByPath(server.project) ? [this.#keys(server.project)] : []))
  }

  /** Where a server's sign-in is kept (`McpOAuth`): its name, under this list's own prefix. */
  signInKey(name: string): string {
    return `${this.#scope.prefix}${name}`
  }

  /**
   * On a cloud machine: the servers the person's account lists (`mcp.list`, read-only through the machine's link),
   * which its Threads get as a Mac's do, beside any the machine's own file holds (that one wins a name). Nothing of them
   * is written here, and their values never come: one that needs a value waits for it.
   */
  followed?: () => readonly McpListServer[]

  /** Every server this list serves: its file's, then the account's it follows by names the file doesn't hold. */
  #with(own: readonly McpListServer[]): McpListServer[] {
    const followed = this.followed?.() ?? []
    if (!followed.length) return [...own]
    const names = new Set(own.map((server) => server.name))
    return [...own, ...followed.filter((server) => !names.has(server.name))]
  }

  /** Every server this list serves, as `servers` reads its file, with those it follows (`followed`). */
  async listed(): Promise<McpListServer[]> {
    const scope = this.#scope
    const servers = await this.servers()
    this.checkEnrollment(scope)
    return this.#with(servers)
  }

  /** The server named `name`, as last read. */
  async server(name: string): Promise<McpListServer | undefined> {
    return (await this.listed()).find((server) => server.name === name)
  }

  /**
   * The servers, read from the file the first time and kept: a server the file holds that isn't valid is passed over.
   * A file that isn't JSON refuses, and is read again next time, so a write never replaces what it couldn't read.
   */
  servers(): Promise<McpListServer[]> {
    const scope = this.#scope
    this.#servers ??= readList(scope.file).then(({ servers, sharing }) => {
      this.checkEnrollment(scope)
      this.#current = servers
      this.#sharing = sharing
      return servers
    }, (error: Error) => {
      if (scope === this.#scope) this.#servers = undefined
      throw error
    })
    return this.#servers
  }

  /** The servers as last read, the file read now if it hasn't been: a Thread's own list at its launch, a small file. */
  now(): McpListServer[] {
    if (!this.#servers) {
      const { servers, sharing } = readListNow(this.#scope.file)
      this.#current = servers
      this.#sharing = sharing
      this.#servers = Promise.resolve(servers)
    }
    return this.#current
  }

  /**
   * The servers a launch in `cwd` reaches through Mako's endpoint: on, naming secrets, none of them known to be missing,
   * and for that folder's project where a server names one (as its discovery last read the folder's project).
   */
  served(cwd?: string): McpListServer[] {
    const keys = cwd === undefined ? [] : this.#projectsNow.get(cwd) ?? []
    return this.#with(this.#current).filter((server) => server.enabled && this.servedByMako(server) && this.#missingNow(server).length === 0 && this.#reaches(server, keys))
  }

  /**
   * The values of a server's secrets, by the names it gives them, or what's missing when one isn't saved. For a Thread
   * (`lease`) each value is lent under the device's grant (`GrantedSecrets.lend`), so the lease log records which
   * Thread took which value by name and version, never by value; one `correlationId` (a grant's server) is one lease.
   * A value the grant no longer lends (replaced or deleted since) reads as missing.
   */
  async values(server: McpListServer, lease?: { thread: string; correlationId: string }): Promise<{ values: Record<string, string> } | { missing: string[] }> {
    const scope = this.#scope
    const values: Record<string, string> = {}
    const missing: string[] = []
    for (const secret of server.secrets) {
      this.checkEnrollment(scope)
      const name = secretName(server.name, secret, scope.prefix)
      const lent = lease && this.#secrets.lend
        ? await this.#secrets.lend("mcp-secret", name, { thread: lease.thread }, `${server.name}'s ${secret} on Mako's MCP list`, `${lease.correlationId}:${secret}`)
        : undefined
      if (lent && "refusal" in lent) hostWarn("tools", "a value for a server on Mako's list wasn't lent", { server: server.name, refused: lent.refusal.refused })
      const record = lent ? ("record" in lent ? lent.record : null) : await this.#secrets.read("mcp-secret", name)
      if (record) values[secret] = record.value
      else missing.push(secret)
    }
    this.checkEnrollment(scope)
    return missing.length ? { missing } : { values }
  }

  /**
   * Whether launches reach a server through Mako's endpoint (`McpProxy`) rather than starting it from their own config:
   * it names values, signs in, or runs once for every Thread (`shares`).
   */
  servedByMako(server: McpListServer): boolean {
    return throughMako(server) || this.shares(server)
  }

  /** Whether a stdio server on the list runs once for every Thread: the person's choice, else `sharesByDefault`. */
  shares(server: McpListServer): boolean {
    return server.transport === "stdio" && (this.#sharing.get(server.name) ?? sharesByDefault(server))
  }

  /** Each server on the list that names secrets, with those whose values aren't saved. */
  async missing(): Promise<Map<string, string[]>> {
    const scope = this.#scope
    const servers = (await this.listed().catch(() => [])).filter((server) => server.secrets.length > 0)
    if (!servers.length) return new Map()
    const saved = await this.#savedNames()
    this.checkEnrollment(scope)
    return new Map(servers.map((server) => [server.name, server.secrets.filter((secret) => !saved.has(secretName(server.name, secret, this.#scope.prefix)))]))
  }

  #missingNow(server: McpListServer): string[] {
    const saved = this.#savedNow
    return saved ? server.secrets.filter((secret) => !saved.has(secretName(server.name, secret, this.#scope.prefix))) : []
  }

  #savedNames(): Promise<Set<string>> {
    this.#saved ??= this.#secrets.list("mcp-secret").then((records) => (this.#savedNow = new Set(records.map((record) => record.name))), (error: Error) => {
      this.#saved = undefined
      throw error
    })
    return this.#saved
  }

  /** Each server a Thread in `cwd` reaches, as the registry reads a harness's own, with this file as its origin. */
  async definitions(cwd?: string): Promise<McpDiscoveredDefinition[]> {
    const scope = this.#scope
    const servers = await this.listed().catch(() => {
      hostWarn("tools", "Mako's MCP server list wasn't read")
      return this.#with([])
    })
    const keys = cwd !== undefined && servers.some((server) => server.project !== undefined) ? await this.#keys(cwd) : []
    if (keys.length) await this.#readKeptPaths(servers)
    this.checkEnrollment(scope)
    return servers.filter((server) => cwd === undefined || this.#reaches(server, keys)).map((server) => ({
      definition: {
        name: server.name,
        transport: server.transport,
        // A server signed in with OAuth carries Mako's Authorization header, so it's served through Mako, never projected.
        ...(server.transport === "stdio" ? { command: server.command, args: server.args, envNames: [...server.secrets], headerNames: [] } : { url: server.url, envNames: [], headerNames: server.auth === "oauth" ? [...new Set([...server.secrets, "Authorization"])] : [...server.secrets] }),
        portable: true,
      },
      origin: {
        provider: MAKO_LIST_PROVIDER, account: MAKO_LIST_PROVIDER, scope: "user", provenance: this.#scope.file, enabled: server.enabled,
        // Signed in, a server that follows the account is on every device's list, and its removal reaches them all.
        ...(this.#scope.prefix && !this.followed && followsAccount(server, homedir()) && { everyDevice: true as const }),
        ...(server.transport === "stdio" && { shared: this.shares(server) }),
      },
    }))
  }

  /**
   * Applies one change; a server that carries a secret in its arguments or URL is refused with why. A value no server
   * names any more is forgotten with the change that stopped naming it.
   */
  change(change: McpListChange, guard?: (servers: readonly McpListServer[]) => void): Promise<void> {
    const scope = this.#scope
    const previous = this.#writing.get(scope.file) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(async () => {
      this.checkEnrollment(scope)
      const servers = await this.servers()
      this.checkEnrollment(scope)
      guard?.(servers)
      if (change.action === "secret") return this.#secret(servers, change)
      const updated = applyChange(servers, change)
      const sharing = sharingAfter(this.#sharing, updated, change)
      // Its sign-in goes with it, forgotten here before anything else is written.
      if (change.action === "remove") {
        const removed = servers.find((server) => server.name === change.name)
        if (removed && removed.transport !== "stdio" && removed.auth === "oauth") await this.signOut?.(this.signInKey(removed.name))
      }
      this.checkEnrollment(scope)
      await publishFile(scope.file, `${JSON.stringify({ version: 1, servers: updated, ...(sharing.size && { shared: Object.fromEntries(sharing) }) }, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 })
      this.checkEnrollment(scope)
      this.#servers = Promise.resolve(updated)
      this.#current = updated
      this.#sharing = sharing
      // A server's sharing is this device's alone: nothing that follows the account changed.
      if (change.action === "share") return
      // A value no server on the list names any more is forgotten: a removed server's, or a secret it no longer needs.
      const named = new Set(updated.flatMap((server) => server.secrets.map((secret) => secretName(server.name, secret, this.#scope.prefix))))
      for (const server of servers) {
        for (const secret of server.secrets) {
          const name = secretName(server.name, secret, scope.prefix)
          if (!named.has(name)) {
            this.checkEnrollment(scope)
            await this.#forget(name)
          }
        }
      }
      this.checkEnrollment(scope)
      this.changed?.()
    })
    this.#writing.set(scope.file, next)
    return next.finally(() => {
      if (this.#writing.get(scope.file) === next) this.#writing.delete(scope.file)
    })
  }

  async #secret(servers: McpListServer[], change: Extract<McpListChange, { action: "secret" }>): Promise<void> {
    const server = servers.find((each) => each.name === change.name)
    const secret = server?.secrets.find((each) => each.toLowerCase() === change.secret.toLowerCase())
    if (!server || !secret) throw new Error(`${change.name} on Mako's list names no secret ${change.secret}.`)
    const name = secretName(server.name, secret, this.#scope.prefix)
    if (change.value === null) return this.#forget(name)
    if (!change.value) throw new Error(`${secret} needs a value.`)
    await this.#secrets.write("mcp-secret", name, change.value)
    this.#savedNow?.add(name)
  }

  async #forget(name: string): Promise<void> {
    await this.#secrets.delete("mcp-secret", name)
    this.#savedNow?.delete(name)
  }
}

/** The list as `readList` reads it, at once; one that isn't there or doesn't read is none. */
function readListNow(file: string): ListFile {
  try {
    return listFile(readFileSync(file, "utf8"))
  } catch {
    return { servers: [], sharing: new Map() }
  }
}

async function readList(file: string): Promise<ListFile> {
  const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  return text === undefined ? { servers: [], sharing: new Map() } : listFile(text)
}

function listFile(text: string): ListFile {
  const file = FileSchema.parse(JSON.parse(text))
  const servers = file.servers.flatMap((entry) => McpListServerSchema.safeParse(entry).data ?? [])
  return { servers, sharing: new Map(Object.entries(file.shared ?? {})) }
}

/**
 * The person's sharing choices after a change: one switched is kept where it differs from the server's default, and
 * forgotten where it doesn't; a renamed server keeps its own; a removed one's goes.
 */
function sharingAfter(sharing: ReadonlyMap<string, boolean>, servers: readonly McpListServer[], change: Exclude<McpListChange, { action: "secret" }>): ReadonlyMap<string, boolean> {
  const next = new Map(sharing)
  if (change.action === "put" && change.replaces && change.replaces !== change.server.name && next.has(change.replaces)) {
    next.set(change.server.name, next.get(change.replaces)!)
    next.delete(change.replaces)
  }
  if (change.action === "share") next.set(change.name, change.shared)
  for (const [name, shared] of next) {
    const server = servers.find((each) => each.name === name)
    if (!server || server.transport !== "stdio" || shared === sharesByDefault(server)) next.delete(name)
  }
  return next
}

function applyChange(servers: McpListServer[], change: McpListChange): McpListServer[] {
  if (change.action === "remove") {
    if (!servers.some((server) => server.name === change.name)) throw new Error(`Mako's list has no server named ${change.name}.`)
    return servers.filter((server) => server.name !== change.name)
  }
  if (change.action === "secret") throw new Error("A secret's value isn't part of the list.")
  if (change.action === "share") {
    const server = servers.find((each) => each.name === change.name)
    if (!server) throw new Error(`Mako's list has no server named ${change.name}.`)
    if (server.transport !== "stdio") throw new Error(`${change.name} connects to a server that's already running: only a server Mako starts runs once for every Thread.`)
    return servers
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

/** A server's project given as a folder's path (`/…`, `C:\…`) rather than a portable key (`github.com/…`). */
function keptByPath(project: string): boolean {
  return project.startsWith("/") || /^[A-Za-z]:[\\/]/.test(project)
}
