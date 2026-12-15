import { hostCommand } from "../base/host-command.js"
import { hostWarn } from "../base/host-log.js"
import { createHash } from "node:crypto"
import { readFile, stat } from "node:fs/promises"
import { z } from "zod"
import { cliListingCache, type CliListingCache } from "./mcp-cli-cache.js"
import { mcpListingStore, type CliListing } from "./mcp-listing-store.js"
import type { McpList } from "./mcp-list.js"
import type { McpReadFormat, ProviderMcpSource } from "./mcp-source.js"
import type { ToolHarnesses } from "./harnesses.js"
import { environmentForExecutable, findExecutable } from "../base/executable.js"
import type { JsonObject, JsonValue } from "../contracts/json.js"
import { onMakoList, projectedMcpServers, servedThroughMako } from "../contracts/mcp-reach.js"
import { parseJsonc, parseTomlText } from "./authoring-text.js"
import {
  migrateRetiredMakoMcpFile,
  retiredMakoMcp,
} from "./retired-mcp.js"
import type { McpProvider, McpRegistryProviderStatus, McpRegistrySnapshot, McpServerDefinition, McpServerOrigin, McpServerRecord, McpTransport } from "../contracts/mcp-skills-integrations.js"

const run = hostCommand
const SECRET_KEY =
  /(?:authorization|api[-_]?key|access[-_]?token|bearer|credential|oauth|password|secret|token)/i
const MAX_CLI_OUTPUT = 4 * 1024 * 1024

const StringMapSchema = z.lazy(() => z.record(z.string(), z.string()).catch({}))
/** A TOML document or one of its tables, by key. */
const TableSchema = z.lazy(() => z.record(z.string(), z.unknown()))
const OptionalStringSchema = z
  .string()
  .min(1)
  .nullish()
  .transform((value) => value ?? undefined)
const RawTransportSchema = z
  .object({
    type: OptionalStringSchema,
    command: OptionalStringSchema,
    args: z.array(z.string()).catch([]),
    url: OptionalStringSchema,
    serverUrl: OptionalStringSchema,
    env: StringMapSchema,
    headers: StringMapSchema,
    http_headers: StringMapSchema,
    env_http_headers: StringMapSchema,
    env_vars: z.array(z.string()).catch([]),
    bearer_token_env_var: OptionalStringSchema,
  })
  .passthrough()
const RawDefinitionSchema = RawTransportSchema.extend({
  name: OptionalStringSchema,
  auth_status: OptionalStringSchema,
  transport: RawTransportSchema.optional(),
  enabled: z.boolean().optional(),
  disabled: z.boolean().optional(),
})
const JsonMapSchema = z.lazy(() => z.record(z.string(), z.json()))
const NamedRootSchema = z.lazy(() => z
  .object({
    mcpServers: JsonMapSchema.optional(),
    mcp_servers: JsonMapSchema.optional(),
    mcp: JsonMapSchema.optional(),
    servers: JsonMapSchema.optional(),
  })
  .catchall(z.json()))
/** One OpenCode server: `mcp.servers.<name>` in 2.x (`disabled`), or 1.x's `mcp.<name>` (`enabled`). */
const OpenCodeServerSchema = z.lazy(() => z
  .object({
    type: OptionalStringSchema,
    command: z.array(z.string()).optional(),
    url: OptionalStringSchema,
    env: StringMapSchema.optional(),
    environment: StringMapSchema.optional(),
    headers: StringMapSchema.optional(),
    enabled: z.boolean().optional(),
    disabled: z.boolean().optional(),
  })
  .passthrough())
/** Keys of OpenCode's `mcp` that aren't servers. */
const OPENCODE_MCP_KEYS = new Set(["servers", "timeout"])

interface CleanUrlResult {
  url: string
  inlineSecret: boolean
}

export interface McpInternalDefinition extends McpServerDefinition {
  enabled?: boolean
  env?: Record<string, string>
  headers?: Record<string, string>
  bearerTokenEnvVar?: string
}

export interface McpDiscoveredDefinition {
  definition: McpInternalDefinition
  origin: McpServerOrigin
}

export interface McpDiscoveryRoute {
  provider: McpProvider
  account: string
  cwd: string
  env: NodeJS.ProcessEnv
  command: string | null
  /** The files `<command> mcp list --json` reads, when the harness's CLI is its reader. */
  cliInputs: string[] | null
  /** Where those files declare servers, and which is the person's own (`ProviderMcpSource.cliList.declared`). */
  cliDeclared?: { table: string; user: string }
  readFormat: McpReadFormat
  write: ProviderMcpSource["write"]
  userFiles: string[]
  workspaceFiles: string[]
}

function cleanUrl(value: string): CleanUrlResult {
  try {
    const url = new URL(value)
    let inlineSecret = Boolean(url.username || url.password)
    url.username = ""
    url.password = ""
    for (const key of url.searchParams.keys()) {
      if (!SECRET_KEY.test(key)) continue
      url.searchParams.delete(key)
      inlineSecret = true
    }
    return { url: url.toString(), inlineSecret }
  } catch {
    return { url: value, inlineSecret: SECRET_KEY.test(value) }
  }
}

function transportValue(
  value: string | undefined,
  fallback: McpTransport
): McpTransport {
  if (value === "stdio") return "stdio"
  if (value === "sse") return "sse"
  if (
    value === "http" ||
    value === "streamable_http" ||
    value === "streamable-http"
  )
    return "http"
  return fallback
}

export function parseMcpDefinition(
  name: string,
  value: JsonValue
): McpInternalDefinition | null {
  const parsed = RawDefinitionSchema.safeParse(value)
  if (!parsed.success) return null
  const root = parsed.data
  const source = root.transport ?? root
  const command = source.command
  const rawUrl = source.url ?? source.serverUrl
  if (!command && !rawUrl) return null
  let redactNextArgument = false
  const args = source.args.map((argument) => {
    if (redactNextArgument) {
      redactNextArgument = false
      return "[redacted]"
    }
    if (!SECRET_KEY.test(argument)) return argument
    redactNextArgument = !argument.includes("=")
    return "[redacted]"
  })
  const env = source.env
  const headers = { ...source.headers, ...source.http_headers }
  const envNames = new Set([
    ...Object.keys(env),
    ...source.env_vars,
    ...Object.values(source.env_http_headers),
  ])
  const headerNames = new Set([
    ...Object.keys(headers),
    ...Object.keys(source.env_http_headers),
  ])
  const bearerTokenEnvVar = source.bearer_token_env_var
  if (bearerTokenEnvVar) envNames.add(bearerTokenEnvVar)
  const cleaned = rawUrl ? cleanUrl(rawUrl) : undefined
  const blockReasons: string[] = []
  if (Object.keys(env).length > 0)
    blockReasons.push("contains inline environment values")
  if (Object.keys(headers).length > 0)
    blockReasons.push("contains inline header values")
  if (bearerTokenEnvVar)
    blockReasons.push("uses a provider-owned bearer-token environment mapping")
  if (Object.keys(source.env_http_headers).length > 0)
    blockReasons.push("uses provider-owned environment header mappings")
  if (args.some((argument) => argument === "[redacted]"))
    blockReasons.push("contains credentials in command arguments")
  if (cleaned?.inlineSecret)
    blockReasons.push("contains credentials in its URL")
  const fallback: McpTransport = command ? "stdio" : "http"
  const result: McpInternalDefinition = {
    name,
    transport: transportValue(source.type ?? root.type, fallback),
    envNames: [...envNames].sort(),
    headerNames: [...headerNames].sort(),
    portable: blockReasons.length === 0,
  }
  if (command) {
    result.command = command
    result.args = args
  }
  if (cleaned) result.url = cleaned.url
  if (blockReasons.length > 0) result.blockReason = blockReasons.join("; ")
  if (Object.keys(env).length > 0) result.env = env
  if (Object.keys(headers).length > 0) result.headers = headers
  if (bearerTokenEnvVar) result.bearerTokenEnvVar = bearerTokenEnvVar
  if (root.enabled !== undefined) result.enabled = root.enabled
  else if (root.disabled !== undefined) result.enabled = !root.disabled
  return result
}

function parseNamedMap(value: JsonValue): McpInternalDefinition[] {
  const parsedRoot = NamedRootSchema.safeParse(value)
  if (!parsedRoot.success) return []
  const root = parsedRoot.data
  const servers =
    root.mcpServers ?? root.mcp_servers ?? root.mcp ?? root.servers ?? root
  const parsed: McpInternalDefinition[] = []
  for (const [name, definition] of Object.entries(servers)) {
    const item = parseMcpDefinition(name, definition)
    if (item) parsed.push(item)
  }
  return parsed
}

export function parseProviderJson(
  format: McpReadFormat,
  contents: string
): McpInternalDefinition[] {
  const value = parseJsonc(contents, "the MCP config")
  if (format === "command-array-map") {
    const mcp = JsonMapSchema.safeParse(JsonMapSchema.safeParse(value).data?.mcp).data ?? {}
    const servers = [
      ...Object.entries(JsonMapSchema.safeParse(mcp.servers).data ?? {}),
      ...Object.entries(mcp).filter(([name]) => !OPENCODE_MCP_KEYS.has(name)),
    ]
    return servers.flatMap(([name, entry]) => {
      const parsed = OpenCodeServerSchema.safeParse(entry)
      if (!parsed.success) return []
      const definition = parsed.data
      const normalized: JsonObject = {
        args: definition.command?.slice(1) ?? [],
        env: definition.environment ?? definition.env ?? {},
      }
      const command = definition.command?.[0]
      if (command) normalized.command = command
      if (definition.type) normalized.type = definition.type
      if (definition.url) normalized.url = definition.url
      if (definition.headers) normalized.headers = definition.headers
      const enabled = definition.disabled !== undefined ? !definition.disabled : definition.enabled
      if (enabled !== undefined) normalized.enabled = enabled
      const item = parseMcpDefinition(name, normalized)
      return item ? [item] : []
    })
  }
  if (format === "named-map-or-list" && Array.isArray(value)) {
    return value.flatMap((entry) => {
      const parsed = RawDefinitionSchema.safeParse(entry)
      if (!parsed.success || !parsed.data.name) return []
      const definition = parseMcpDefinition(parsed.data.name, entry)
      return definition ? [definition] : []
    })
  }
  return parseNamedMap(value)
}

function safeDefinition(
  definition: McpInternalDefinition
): McpServerDefinition {
  const safe: McpServerDefinition = {
    name: definition.name,
    transport: definition.transport,
    envNames: [...definition.envNames],
    headerNames: [...definition.headerNames],
    portable: definition.portable,
  }
  if (definition.command) safe.command = definition.command
  if (definition.args) safe.args = [...definition.args]
  if (definition.url) safe.url = definition.url
  if (definition.blockReason) safe.blockReason = definition.blockReason
  return safe
}

function bodyKey(definition: McpServerDefinition): string {
  return JSON.stringify({
    transport: definition.transport,
    command: definition.command ?? null,
    args: definition.args ?? [],
    url: definition.url ?? null,
    envNames: definition.envNames,
    headerNames: definition.headerNames,
  })
}

/** A source that failed setup can still reserve a conflicting name. No definition or credential is kept here. */
type ServerIdentities = Map<McpProvider, Pick<McpServerRecord, "name" | "id">[]>

export function mergeMcpDefinitions(
  definitions: McpDiscoveredDefinition[],
  identities?: ServerIdentities
): McpServerRecord[] {
  const grouped = new Map<string, McpServerRecord>()
  const namesById = new Map<string, Set<string>>()
  const idsByName = new Map<string, Set<string>>()
  function reserve(name: string, id: string) {
    namesById.set(id, (namesById.get(id) ?? new Set()).add(name))
    idsByName.set(name, (idsByName.get(name) ?? new Set()).add(id))
  }
  // Only unavailable sources still have entries. Fill in the rest from this read as we compute their IDs.
  for (const known of identities?.values() ?? [])
    for (const { name, id } of known) reserve(name, id)
  for (const item of definitions) {
    if (
      retiredMakoMcp(item.definition.name, item.definition)
    )
      continue
    const safe = safeDefinition(item.definition)
    const origin = item.definition.enabled === undefined ? item.origin : { ...item.origin, enabled: item.definition.enabled }
    const body = bodyKey(safe)
    const existing = grouped.get(body)
    const id = existing?.id ?? createHash("sha256").update(body).digest("hex").slice(0, 16)
    reserve(safe.name, id)
    identities?.get(origin.provider)?.push({ name: safe.name, id })
    if (existing) {
      const previous = existing.origins.findIndex((candidate) => sameOrigin(candidate, origin))
      if (previous === -1) existing.origins.push(origin)
      else existing.origins[previous] = origin
      continue
    }
    grouped.set(body, {
      ...safe,
      id,
      origins: [origin],
    })
  }
  const records = [...grouped.values()]
  for (const record of records) {
    if ((idsByName.get(record.name)?.size ?? 0) > 1)
      record.conflict = "drift"
    else if ((namesById.get(record.id)?.size ?? 0) > 1) record.conflict = "name"
  }
  return records.sort(
    (left, right) =>
      left.name.localeCompare(right.name) || left.id.localeCompare(right.id)
  )
}

function sameOrigin(left: McpServerOrigin, right: McpServerOrigin): boolean {
  return (
    left.provider === right.provider &&
    left.account === right.account &&
    left.scope === right.scope &&
    left.provenance === right.provenance
  )
}


async function canExecute(
  command: string,
  env: NodeJS.ProcessEnv
): Promise<boolean> {
  return (await findExecutable(command, env)) !== null
}

async function readJsonDefinitions(
  route: McpDiscoveryRoute
): Promise<McpDiscoveredDefinition[]> {
  const definitions: McpDiscoveredDefinition[] = []
  for (const [scope, files] of [
    ["user", route.userFiles],
    ["workspace", route.workspaceFiles],
  ] as const) {
    for (const file of files) {
      try {
        const parsed = parseProviderJson(
          route.readFormat,
          await readFile(file, "utf8")
        )
        if (
          parsed.some((definition) =>
            retiredMakoMcp(definition.name, definition)
          )
        )
          await migrateRetiredMakoMcpFile(file).catch(() => false)
        for (const definition of parsed) {
          if (retiredMakoMcp(definition.name, definition))
            continue
          definitions.push({
            definition,
            origin: {
              provider: route.provider,
              account: route.account,
              scope,
              provenance: file,
            },
          })
        }
      } catch {
        continue
      }
    }
  }
  return definitions
}

/**
 * Which servers a CLI's config files declare, read with its listing so both are kept under one stamp: those under
 * `table` in the person's own file and in no other input are user scope, those in another input (a project's, which
 * wins over the person's) workspace. A file that's missing or can't be read declares nothing.
 */
async function declaredScopes(inputs: readonly string[], declared: McpDiscoveryRoute["cliDeclared"]): Promise<Omit<CliListing, "listing">> {
  if (!declared) return { user: [], workspace: [] }
  const names = await Promise.all(inputs.map(async (file) => {
    try {
      const table = TableSchema.safeParse(TableSchema.safeParse(parseTomlText(await readFile(file, "utf8"), file)).data?.[declared.table]).data
      return table ? Object.keys(table) : []
    } catch {
      return []
    }
  }))
  const workspace = new Set(inputs.flatMap((file, index) => file === declared.user ? [] : names[index] ?? []))
  const user = inputs.flatMap((file, index) => file === declared.user ? names[index] ?? [] : []).filter((name) => !workspace.has(name))
  return { user, workspace: [...workspace] }
}

/**
 * How a harness's CLI listing is read: `now`, as it is (`CliListingCache.read`); `behind`, as kept, listed again behind
 * the answer (`CliListingCache.peek`), for a harness that isn't the one starting, given what says two folders are
 * checkouts of one repository where that can be told; `unchanged`, as kept until a file it reads changes
 * (`CliListingCache.unchanged`), and never run where none of those files is there, for work nobody waits on.
 */
type CliRead =
  | { kind: "now" }
  | { kind: "behind"; sameRepository?: (folder: string, other: string) => boolean }
  | { kind: "unchanged" }

/** Whether any of `files` is there: a harness with none of them declares no server of the person's or a project's. */
async function anyThere(files: readonly string[]): Promise<boolean> {
  const found = await Promise.all(files.map((file) => stat(file).then(() => true, () => false)))
  return found.includes(true)
}

async function readCliDefinitions(
  cliListings: CliListingCache<CliListing>,
  route: McpDiscoveryRoute,
  how: CliRead
): Promise<McpDiscoveredDefinition[]> {
  if (!route.cliInputs || !route.command) return []
  // No file the CLI reads its servers from: it would list none of the person's, so there's nothing to run it for.
  if (how.kind === "unchanged" && !(await anyThere(route.cliInputs))) return []
  const command = route.command
  const executable = await findExecutable(command, route.env)
  if (!executable) return []
  try {
    const key = [route.provider, route.account, route.cwd, executable].join("\0")
    const inputs = [executable, ...route.cliInputs]
    const list = async (): Promise<CliListing> => {
      const { stdout } = await run(executable, ["mcp", "list", "--json"], {
        cwd: route.cwd,
        env: environmentForExecutable(executable, route.env),
        timeout: 8_000,
        maxBuffer: MAX_CLI_OUTPUT,
        windowsHide: true,
      })
      return { listing: stdout, ...(await declaredScopes(route.cliInputs ?? [], route.cliDeclared)) }
    }
    const sameRepository = how.kind === "behind" ? how.sameRepository : undefined
    // Another checkout's listing stands in only for the same harness, account and CLI, in the same repository.
    const sibling = sameRepository && ((other: string) => {
      const [provider, account, folder, cli] = other.split("\0")
      return provider === route.provider && account === route.account && cli === executable && folder !== undefined && folder !== route.cwd && sameRepository(route.cwd, folder)
    })
    const listed = how.kind === "behind" ? await cliListings.peek(key, inputs, list, sibling)
      : how.kind === "unchanged" ? await cliListings.unchanged(key, inputs, list)
      : await cliListings.read(key, inputs, list)
    const user = new Set(listed.user)
    const workspace = new Set(listed.workspace)
    return parseProviderJson(route.readFormat, listed.listing)
      .filter((definition) => !retiredMakoMcp(definition.name, definition))
      .map((definition) => ({
        definition,
        origin: {
          provider: route.provider,
          account: route.account,
          scope: workspace.has(definition.name) ? "workspace" : user.has(definition.name) ? "user" : "effective",
          provenance: `${command} mcp list --json`,
        },
      }))
  } catch {
    return []
  }
}

/** Every harness's MCP servers, as its own config and CLI list them. */
export interface McpRegistry {
  /**
   * `starting`: the harness a start in `cwd` waits on this for. That harness's own CLI listing is always read as it
   * is now. Another harness's is taken as kept for this folder, or for another checkout of its repository that would
   * list the same, and read again behind the start; with neither kept, it is waited for too, so a start never goes
   * without a server another harness lists. Only a start can skip another harness whose account setup failed.
   */
  discover(cwd: string, starting?: McpProvider): Promise<McpRegistrySnapshot>
  /**
   * As `discover`, for work nobody waits on and an idle host does (the account's follow every ten minutes): a harness's
   * CLI runs only when a file it reads its servers from changed since it was listed, or with no listing kept, and not
   * where none of those files is there. What changes elsewhere (a file the CLI reads that Mako doesn't name, a server's
   * sign-in) is read when the person opens Tools or a harness starts.
   */
  discoverKept(cwd: string): Promise<McpRegistrySnapshot>
  /** Where `provider` reads and writes its servers for `cwd`, as its selected account. */
  route(provider: McpProvider, cwd: string): Promise<McpDiscoveryRoute>
}

/**
 * A harness's CLI listing is kept until a file it reads changes, or for five minutes; `idle` resolves when no start is
 * waiting, which a listing read again only for its age waits for. With `kept.listings` (`mcpListingsPath`) they are
 * kept in that file too, so a host's first start finds what the last host read; without it, in memory alone.
 * `kept.repository` names the repository a folder is a checkout of (Git's common directory): with it, a folder never
 * listed borrows another checkout's listing for the harnesses a start doesn't wait for. `kept.list` is Mako's own
 * list, whose servers every harness gets.
 */
export function mcpRegistry(harnesses: ToolHarnesses, idle?: () => Promise<void>, kept: { listings?: string; repository?: (folder: string) => string; list?: Pick<McpList, "definitions" | "missing" | "signIns"> & Partial<Pick<McpList, "enrollment" | "accountServers">> } = {}): McpRegistry {
  const cliListings = cliListingCache<CliListing>({ refreshAfterMs: 5 * 60_000, limit: 64, idle, ...kept.listings !== undefined && { store: mcpListingStore(kept.listings) } })
  /** Each folder's repository as last read: a kept listing's folder is asked about on every start in a new one. */
  const repositories = new Map<string, string>()
  const repositoryOf = (folder: string, read: (folder: string) => string): string => {
    const known = repositories.get(folder)
    if (known !== undefined) return known
    const found = read(folder)
    if (repositories.size >= 256) repositories.clear()
    repositories.set(folder, found)
    return found
  }
  const repository = kept.repository
  const sameRepository = repository && ((folder: string, other: string) => repositoryOf(folder, repository) === repositoryOf(other, repository))

  async function route(provider: McpProvider, cwd: string): Promise<McpDiscoveryRoute> {
    const source = harnesses.mcpSources.get(provider)
    if (!source)
      throw new Error(`Provider ${provider} has no MCP discovery source`)
    const { env, account } = await harnesses.account(provider)
    return {
      provider,
      account: account.name,
      cwd,
      env,
      command: source.command(env),
      cliInputs: source.cliList?.inputs(env, cwd) ?? null,
      ...source.cliList?.declared && { cliDeclared: { table: source.cliList.declared.table, user: source.cliList.declared.user(env) } },
      readFormat: source.readFormat,
      write: source.write,
      userFiles: source.userFiles(account),
      workspaceFiles: source.workspaceFiles(cwd),
    }
  }

  /** Only a start can use a partial snapshot. Account sync would take an absent server for a removal. */
  async function resolveSource(provider: McpProvider, cwd: string, how: CliRead): Promise<McpDiscoveryRoute | McpRegistryProviderStatus> {
    try {
      return await route(provider, cwd)
    } catch (error) {
      if (how.kind !== "behind") throw error
      // Setup errors can contain account paths or credentials. Never try the default account or a kept listing.
      const denied = error instanceof Error && "code" in error && (error.code === "EPERM" || error.code === "EACCES")
      const detail = denied ? "Permission denied during MCP setup" : "MCP setup failed"
      hostWarn("mcp", "skipped a harness during startup discovery", { harness: provider, detail })
      return { id: provider, label: harnesses.label(provider), account: "", available: false, source: "", detail }
    }
  }

  const identities = new Map<string, ServerIdentities>()

  async function snapshot(cwd: string, how: (provider: McpProvider) => CliRead, starting?: McpProvider): Promise<McpRegistrySnapshot> {
    const enrollment = kept.list?.enrollment
    const routes = await Promise.all(
      harnesses.mcpSources.list().map(({ provider }) => resolveSource(provider, cwd, how(provider)))
    )
    const [providers, groups, listed, missing] = await Promise.all([
      Promise.all(routes.map(async (entry): Promise<McpRegistryProviderStatus> => {
        if ("id" in entry) return entry
        return {
          id: entry.provider,
          label: harnesses.label(entry.provider),
          account: entry.account,
          available: entry.command ? await canExecute(entry.command, entry.env) : false,
          source: entry.userFiles[0] ?? `${entry.provider} mcp list --json`,
        }
      })),
      Promise.all(routes.map(async (entry) => "id" in entry ? [] : [
        ...(await readJsonDefinitions(entry)),
        ...(await readCliDefinitions(cliListings, entry, how(entry.provider))),
      ])),
      kept.list?.definitions(cwd) ?? [],
      kept.list?.missing().catch(() => undefined),
    ])
    const known: ServerIdentities = new Map()
    for (const entry of routes) {
      if ("id" in entry) known.set(entry.id, identities.get(cwd)?.get(entry.id) ?? [])
      else known.set(entry.provider, [])
    }
    const definitions = [...groups.flat(), ...listed]
    const account = kept.list?.accountServers
    if (starting && account?.length && harnesses.mcpEditing.get(starting)?.imports &&
        providers.some((entry) => entry.id === starting && entry.available) &&
        routes.some((entry) => !("id" in entry) && entry.provider === starting && entry.write.kind !== "none")) {
      // A native, project or Mako definition always reserves its name, even when disabled.
      const reserved = new Set(definitions.map((entry) => entry.definition.name))
      for (const entry of account) if (!reserved.has(entry.definition.name)) definitions.push(entry)
    }
    const servers = mergeMcpDefinitions(definitions, known)
    identities.delete(cwd)
    const oldest = identities.size >= 64 ? identities.keys().next().value : undefined
    if (oldest !== undefined) identities.delete(oldest)
    identities.set(cwd, known)
    const signIns = kept.list ? await kept.list.signIns().catch(() => undefined) : undefined
    for (const server of servers) {
      const names = missing?.get(server.name)
      if (names?.length && servedThroughMako(server)) server.missing = names
      const signIn = onMakoList(server) ? signIns?.get(server.name) : undefined
      if (signIn) server.signIn = signIn
    }
    await Promise.all(
      servers.map(async (server) => {
        if (server.transport === "stdio" && server.command) {
          server.availability = (await canExecute(server.command, process.env))
            ? "available"
            : "unavailable"
          return
        }
        server.availability = "unknown"
      })
    )
    if (enrollment !== kept.list?.enrollment) throw new Error("The MCP account changed.")
    return {
      cwd,
      generatedAt: Date.now(),
      servers,
      providers,
    }
  }

  return {
    discover: (cwd, starting) => snapshot(cwd, (provider) => starting !== undefined && provider !== starting ? { kind: "behind", sameRepository } : { kind: "now" }, starting),
    discoverKept: (cwd) => snapshot(cwd, () => ({ kind: "unchanged" })),
    route,
  }
}

export function projectRuntimeDefinitions(
  snapshot: McpRegistrySnapshot,
  provider: McpProvider,
  transports: readonly McpTransport[]
): McpServerDefinition[] {
  return projectedMcpServers(snapshot, provider, transports).map(safeDefinition)
}
