import { join } from "node:path"
import { PROPOSED_NEXT, type RemovalHold } from "../base/config-proposals.js"
import type { MethodTable } from "../base/methods.js"
import type { Secrets } from "../base/secrets.js"
import type { AgentAsk, AgentAskWant, VariablesWant } from "../contracts/agent-asks.js"
import { namesWords } from "../contracts/agent-asks.js"
import type { AgentCaller } from "../contracts/agents.js"
import { McpListServerSchema, McpServerNameSchema } from "../contracts/config-kinds.js"
import type { ProposalChange } from "../contracts/config-proposals.js"
import { onMakoList } from "../contracts/mcp-reach.js"
import type { McpListServer, McpRegistrySnapshot } from "../contracts/mcp-skills-integrations.js"
import type { McpActInput, McpActResult, McpListed, McpToolScope } from "../contracts/mcp-tool.js"
import { McpList } from "./mcp-list.js"
import { serverFingerprint, type McpProposals } from "./mcp-proposals.js"
import { parseMcpDefinition } from "./mcp-registry.js"
import { CREDENTIAL_TEXT } from "./skill-folder.js"

/**
 * The MCP servers a Thread adds for itself (`mcp` tool, scope thread): Mako's list's shape, one file in the Thread's
 * data folder, gone with it. Only that Thread's launches get them, every one through Mako's endpoint (`McpProxy`), so
 * none is written into a harness's config; their values are kept in `Secrets` under the Thread's own names.
 */
export class ThreadServers {
  readonly #folder: (thread: string) => string
  readonly #secrets: Pick<Secrets, "read" | "write" | "delete" | "list" | "lend">
  readonly #lists = new Map<string, McpList>()

  constructor(folder: (thread: string) => string, secrets: Pick<Secrets, "read" | "write" | "delete" | "list" | "lend">) {
    this.#folder = folder
    this.#secrets = secrets
  }

  /** A Thread's own list, made once a host life. */
  of(thread: string): McpList {
    let list = this.#lists.get(thread)
    if (!list) {
      list = new McpList(join(this.#folder(thread), "mcp-servers.json"), this.#secrets, undefined, `thread/${thread}/`)
      this.#lists.set(thread, list)
    }
    return list
  }
}

export interface McpToolDeps {
  conversationOf(session: string): string | undefined
  cwdOf(conversation: string): string | undefined
  titleOf?(conversation: string): string | undefined
  harnessOf?(conversation: string): string | undefined
  /** The Thread a conversation is of, and its data folder, made if it isn't there. */
  threadOf(conversation: string): string | undefined
  threadFolder(conversation: string): Promise<string | undefined>
  threads: ThreadServers
  /** Mako's list, and its proposals. */
  list: McpList
  proposals: McpProposals
  /** The harnesses' own servers for a folder, as last listed (`McpRegistry.discoverKept`). */
  discover?(cwd: string): Promise<McpRegistrySnapshot>
  /** Whether the person lets agents add servers without asking (`agents.addServers`). */
  addServers(): boolean
  removals: RemovalHold
  /** The person's ask (`AgentAskGate.ask`), once: `same` finds one already open. */
  ask(conversation: string, want: AgentAskWant, same: (open: AgentAskWant) => boolean): AgentAsk
  /** Mako's note to the agent, once under `key`. */
  tell(conversation: string, key: string, text: string): Promise<void>
}

/** How many servers `list` names. */
const LISTED = 40

const ASKED = "The person is asked for its values on a secure card; you never see them, and Mako tells you once they're given."

function sameNames(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && [...left].sort().join() === [...right].sort().join()
}

/** Agents' look at the MCP servers their Thread reaches, and their changes to the ones Mako serves. */
export class McpTool {
  readonly #deps: McpToolDeps

  constructor(deps: McpToolDeps) {
    this.#deps = deps
  }

  async act(caller: AgentCaller, input: McpActInput): Promise<McpActResult> {
    const conversation = caller.kind === "agent" ? this.#deps.conversationOf(caller.session) : undefined
    if (!conversation) return { refused: "no-thread", why: "Call it from a Thread's mako tools." }
    const cwd = this.#deps.cwdOf(conversation)
    const thread = this.#deps.threadOf(conversation)
    if (!cwd || !thread) return { refused: "no-thread", why: "This Thread has no folder here." }
    if (input.action === "list") return this.#list(thread, cwd)
    const name = McpServerNameSchema.safeParse(input.name).data
    if (!name) return { refused: "invalid", why: "Name the server: lowercase letters, digits, `_`, `.` and `-`, up to 64; not mako." }
    const own = this.#deps.threads.of(thread)
    const project = await this.#deps.list.project(cwd)
    const inThread = await own.server(name)
    const listed = await this.#deps.list.server(name)
    const reachable = listed && (listed.project === undefined || listed.project === project) ? listed : undefined
    if (input.action === "add") {
      if (inThread || listed) return { refused: "invalid", why: `A server named ${name} is there already${listed && !reachable ? ", for another project" : ""}: edit it, or pick another name.` }
      const scope = input.scope ?? "thread"
      const built = this.#build(name, input, undefined, scope === "project" ? project : undefined)
      if ("refused" in built) return built
      return this.#change(conversation, cwd, thread, input, { scope, change: "create", name, after: built })
    }
    const before = inThread ?? reachable
    if (!before) return { refused: "missing", why: `No server named ${name} that Mako serves this Thread: list names them. A harness's own servers are changed in its settings.` }
    const scope: McpToolScope = inThread ? "thread" : before.project !== undefined ? "project" : "you"
    if (input.action === "remove") return this.#change(conversation, cwd, thread, input, { scope, change: "delete", name, before })
    const built = this.#build(name, input, before, before.project)
    if ("refused" in built) return built
    if (serverFingerprint(built) === serverFingerprint(before)) return { refused: "invalid", why: "That changes nothing." }
    return this.#change(conversation, cwd, thread, input, { scope, change: "update", name, before, after: built })
  }

  /**
   * After a server is in place (at once, or once the person approved it): the person is asked for the values it names
   * that aren't saved yet, on the secure card, once.
   */
  async askValues(conversation: string, cwd: string, server: McpListServer, thread?: string): Promise<string[]> {
    const list = thread ? this.#deps.threads.of(thread) : this.#deps.list
    const missing = (await list.missing()).get(server.name) ?? []
    if (!missing.length) return []
    const want: VariablesWant = { kind: "variables", names: missing, why: `For the MCP server ${server.name}.`, scope: thread ? "thread" : "project", cwd, ...(thread && { thread }), server: server.name }
    this.#deps.ask(conversation, want, (open) => open.kind === "variables" && open.server === server.name && open.thread === want.thread && sameNames(open.names, missing))
    return missing
  }

  /** The person's Provide, once the card wrote each value: every name must be saved, then the agent hears which. */
  async provided(conversation: string, want: VariablesWant, ask: string): Promise<void> {
    const server = want.server
    if (!server) throw new Error("That ask isn't for a server.")
    const list = want.thread ? this.#deps.threads.of(want.thread) : this.#deps.list
    const missing = ((await list.missing()).get(server) ?? []).filter((name) => want.names.includes(name))
    if (missing.length) throw new Error(`${namesWords(missing)} ${missing.length === 1 ? "has" : "have"} no value yet.`)
    await this.#deps.tell(conversation, `mcp-values\0${ask}\0provided`, `Provided ${namesWords(want.names)} for ${server}. Mako serves ${server} to your harness from its next start; you never see the values.`)
  }

  /** The person's Not now. */
  async declined(conversation: string, want: VariablesWant, ask: string): Promise<void> {
    await this.#deps.tell(conversation, `mcp-values\0${ask}\0declined`, `The person didn't provide ${namesWords(want.names)} for ${want.server}. It can't answer until they do; go on without it.`)
  }

  /** A value the card wrote for a server, kept for it alone: on the Thread's own list with `thread`, else Mako's. */
  async provide(server: string, secret: string, value: string, thread?: string): Promise<void> {
    await (thread ? this.#deps.threads.of(thread) : this.#deps.list).change({ action: "secret", name: server, secret, value })
  }

  /** The server as it would be, or why not: its definition must hold no value, only the names of its secrets. */
  #build(name: string, input: McpActInput, was: McpListServer | undefined, project: string | undefined): McpListServer | { refused: "invalid" | "secret"; why: string } {
    const url = input.url ?? (input.command === undefined && was?.transport !== "stdio" ? was?.url : undefined)
    const command = input.command ?? (url === undefined && was?.transport === "stdio" ? was.command : undefined)
    const base = { name, enabled: was?.enabled ?? true, secrets: input.secrets ?? was?.secrets ?? [], ...(project !== undefined && { project }) }
    const candidate = url !== undefined ? { ...base, transport: "http", url } : { ...base, transport: "stdio", command, args: input.args ?? (was?.transport === "stdio" ? was.args : []) }
    if (url === undefined && command === undefined) return { refused: "invalid", why: "Give its command (and args) for a local server, or its url for a remote one." }
    if (CREDENTIAL_TEXT.test(JSON.stringify(candidate))) return { refused: "secret", why: "It holds what looks like a key or a token. Name it in secrets instead: the person gives its value on a secure card." }
    const parsed = McpListServerSchema.safeParse(candidate)
    if (!parsed.success) return { refused: "invalid", why: parsed.error.issues.map((issue) => `${issue.path.join(".") || "server"}: ${issue.message}`).join("; ").slice(0, 400) }
    const server = parsed.data
    const definition = parseMcpDefinition(name, server.transport === "stdio" ? { command: server.command, args: server.args } : { url: server.url })
    if (definition?.blockReason) return { refused: "secret", why: `${name} ${definition.blockReason}. Name the value in secrets instead: the person gives it on a secure card.` }
    return server
  }

  async #change(conversation: string, cwd: string, thread: string, input: McpActInput, change: { scope: McpToolScope; change: ProposalChange; name: string; before?: McpListServer; after?: McpListServer }): Promise<McpActResult> {
    const action = change.change === "create" ? "add" : change.change === "delete" ? "remove" : "edit"
    if (change.scope === "thread") {
      if (!(await this.#deps.threadFolder(conversation))) return { refused: "unavailable", why: "This Thread keeps no data folder here." }
      const own = this.#deps.threads.of(thread)
      if (change.after) await own.change({ action: "put", server: change.after, ...(change.before && { replaces: change.before.name }) })
      else await own.change({ action: "remove", name: change.name })
      const asked = change.after ? await this.askValues(conversation, cwd, change.after, thread) : []
      return { outcome: "done", action, name: change.name, scope: "thread", next: `${change.after ? "This Thread's harness gets it from its next start." : "This Thread's next start doesn't get it."}${asked.length ? ` It needs ${namesWords(asked)}. ${ASKED}` : ""}` }
    }
    if (this.#deps.addServers() && !(change.change === "delete" && this.#deps.removals.held(conversation))) {
      await this.#deps.proposals.apply(change)
      const asked = change.after ? await this.askValues(conversation, cwd, change.after) : []
      return { outcome: "done", action, name: change.name, scope: change.scope, next: `${change.after ? `Threads ${change.scope === "project" ? "of this project " : ""}get it from their next start.` : "It's off Mako's list."}${asked.length ? ` It needs ${namesWords(asked)}. ${ASKED}` : ""}` }
    }
    const title = this.#deps.titleOf?.(conversation)
    const harness = this.#deps.harnessOf?.(conversation)
    const proposal = await (await this.#deps.proposals.ready()).offer(conversation, input.clientKey, { ...(title && { title }), ...(harness && { harness }), ...(input.why && { why: input.why }) },
      () => ({ change: change.change, scope: change.scope === "project" ? "project" as const : "you" as const, name: change.name, ...(change.scope === "project" && { cwd }), ...(change.before && { before: change.before, base: serverFingerprint(change.before)! }), ...(change.after && { after: change.after }) }),
      (id) => ({ kind: "proposal", proposal: id, of: "mcp", change: change.change, target: change.name, ...(change.scope === "project" && { cwd }) }))
    return { outcome: "proposed", proposal: proposal.id, status: "pending", expiresAt: new Date(proposal.expiresAt).toISOString(), next: PROPOSED_NEXT }
  }

  async #list(thread: string, cwd: string): Promise<McpActResult> {
    const own = this.#deps.threads.of(thread)
    const project = await this.#deps.list.project(cwd)
    const [ownServers, ownMissing, listed, missing, snapshot] = await Promise.all([
      own.servers().catch(() => []), own.missing(), this.#deps.list.servers().catch(() => []), this.#deps.list.missing(),
      this.#deps.discover?.(cwd).catch(() => undefined),
    ])
    const row = (server: McpListServer, scope: McpToolScope, waiting: readonly string[] | undefined): McpListed => ({ name: server.name, scope, transport: server.transport, on: server.enabled, ...(waiting?.length && { waiting: [...waiting] }) })
    const servers: McpListed[] = [
      ...ownServers.map((server) => row(server, "thread", ownMissing.get(server.name))),
      ...listed.filter((server) => server.project === undefined || server.project === project).map((server) => row(server, server.project === undefined ? "you" : "project", missing.get(server.name))),
      ...(snapshot?.servers ?? []).filter((server) => !onMakoList(server)).map((server): McpListed => ({ name: server.name, scope: "harness", transport: server.transport, on: server.origins.some((origin) => origin.enabled !== false) })),
    ]
    return { outcome: "listed", servers: servers.slice(0, LISTED), ...(servers.length > LISTED && { more: servers.length - LISTED }) }
  }
}

/** `mako:mcp-act` for agents, and the card's write of a value it was asked for (`VariablesAsk` with a server). */
export function declareMcpToolMethods(methods: MethodTable, tool: () => McpTool | undefined): void {
  methods.handle("mako:mcp-act", (caller: AgentCaller, input: McpActInput): Promise<McpActResult> | McpActResult => tool()?.act(caller, input) ?? { refused: "unavailable", why: "This host keeps no MCP servers of its own." })
  methods.handle("mako:mcp-secret-provide", async (server: string, secret: string, value: string, thread?: string): Promise<void> => {
    const found = tool()
    if (!found) throw new Error("This host keeps no MCP servers of its own.")
    await found.provide(server, secret, value, thread)
  })
}
