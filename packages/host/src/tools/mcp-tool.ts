import { join } from "node:path"
import { PROPOSED_NEXT, type RemovalHold } from "../base/config-proposals.js"
import type { MethodTable } from "../base/methods.js"
import type { Secrets } from "../base/secrets.js"
import type { AgentAsk, AgentAskWant, VariablesWant } from "../contracts/agent-asks.js"
import { namesWords } from "../contracts/agent-asks.js"
import type { AgentCaller } from "../contracts/agents.js"
import { McpListServerSchema, McpServerNameSchema } from "../contracts/config-kinds.js"
import type { ProposalChange } from "../contracts/config-proposals.js"
import type { GuardedChange, GuardVerdict } from "../contracts/prose-guard.js"
import { onMakoList } from "../contracts/mcp-reach.js"
import type { McpListServer, McpRegistrySnapshot } from "../contracts/mcp-skills-integrations.js"
import type { McpActInput, McpActResult, McpListed, McpToolScope } from "../contracts/mcp-tool.js"
import { McpList } from "./mcp-list.js"
import type { McpOAuth } from "./mcp-oauth.js"
import { sameServer, serverFingerprint, type McpProposals } from "./mcp-proposals.js"
import { parseMcpDefinition } from "./mcp-registry.js"
import type { NativeAuthoring } from "./native-authoring.js"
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

  /** A removed server's sign-in is forgotten and revoked (`McpOAuth.signOut`). */
  signOut?: (key: string) => Promise<void>

  constructor(folder: (thread: string) => string, secrets: Pick<Secrets, "read" | "write" | "delete" | "list" | "lend">) {
    this.#folder = folder
    this.#secrets = secrets
  }

  /** A Thread's own list, made once a host life. */
  of(thread: string): McpList {
    let list = this.#lists.get(thread)
    if (!list) {
      list = new McpList(join(this.#folder(thread), "mcp-servers.json"), this.#secrets, undefined, `thread/${thread}/`)
      if (this.signOut) list.signOut = this.signOut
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
  /** The harnesses' own servers for every folder, as their files say them now, read in this device's home: what `move` proposes. */
  authoring?: Pick<NativeAuthoring, "catalog">
  home?: string
  /** Sign-ins of the servers that ask for one (`McpOAuth`). */
  oauth?: Pick<McpOAuth, "needsSignIn" | "signedIn" | "begin" | "signOut">
  /**
   * A cloud machine's host: a server's values and sign-ins live on the person's devices and never come here, so no card
   * asks for one; a server that needs one says it waits on the person's device.
   */
  onMachine?: boolean
  /** Whether the person lets agents add servers without asking (`agents.addServers`). */
  addServers(): boolean
  removals: RemovalHold
  /** The person's ask (`AgentAskGate.ask`), once: `same` finds one already open. */
  ask(conversation: string, want: AgentAskWant, same: (open: AgentAskWant) => boolean): AgentAsk
  /** Mako's note to the agent, once under `key`. */
  tell(conversation: string, key: string, text: string): Promise<void>
  /** Whether a change made at once is the person's, not stored words' (`ProseGuard.check`). */
  guard?(conversation: string, change: GuardedChange): Promise<GuardVerdict>
}

/** How many servers `list` names. */
const LISTED = 40

const ASKED = "The person is asked for its values on a secure card; you never see them, and Mako tells you once they're given."
/** What a cloud machine's agent hears of a server that needs a value or a sign-in. */
export const ON_THE_DEVICE = "Values and sign-ins for Mako's MCP servers live on the person's own device, and a cloud machine doesn't get them: a server that needs one waits here."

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
    const enrollment = this.#deps.list.enrollment
    const own = this.#deps.threads.of(thread)
    const project = await this.#deps.list.project(cwd)
    const inThread = await own.server(name)
    const listed = await this.#deps.list.server(name)
    this.#deps.list.checkEnrollment(enrollment)
    const reachable = listed && (listed.project === undefined || listed.project === project) ? listed : undefined
    if (input.action === "move") return this.#move(conversation, input, name, Boolean(listed || inThread))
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
   * that aren't saved yet, on the secure card, once; and a remote server that answers 401 to an unauthenticated request
   * is marked as signing in (`auth: "oauth"`), which only routes it through Mako's endpoint and raises its card. Answers
   * what was asked: value names, or the server's name for a sign-in.
   */
  async askValues(conversation: string, cwd: string, server: McpListServer, thread?: string): Promise<string[]> {
    const list = thread ? this.#deps.threads.of(thread) : this.#deps.list
    const enrollment = list.enrollment
    let placed = server
    if (placed.transport !== "stdio" && placed.auth === undefined && (await this.#deps.oauth?.needsSignIn(placed.url))) {
      list.checkEnrollment(enrollment)
      placed = { ...placed, auth: "oauth" }
      await list.change({ action: "put", server: placed })
    }
    const missing = (await list.missing()).get(placed.name) ?? []
    list.checkEnrollment(enrollment)
    // On a cloud machine nothing asks: the value or the sign-in lives on the person's device.
    if (this.#deps.onMachine) return [...missing, ...(placed.transport !== "stdio" && placed.auth === "oauth" ? ["a sign-in"] : [])]
    if (missing.length) {
      const want: VariablesWant = { kind: "variables", names: missing, why: `For the MCP server ${placed.name}.`, scope: thread ? "thread" : "project", cwd, ...(thread && { thread }), server: placed.name }
      this.#deps.ask(conversation, want, (open) => open.kind === "variables" && open.server === placed.name && !open.signIn && open.thread === want.thread && sameNames(open.names, missing))
    }
    const signIn = placed.transport !== "stdio" && placed.auth === "oauth" && !(await this.#deps.oauth?.signedIn(list.signInKey(placed.name)))
    if (signIn) this.askSignIn(conversation, cwd, placed.name, thread)
    return [...missing, ...(signIn ? ["a sign-in"] : [])]
  }

  /** The person's card to sign in to a server: the agent can raise it, never start the sign-in. */
  askSignIn(conversation: string, cwd: string, server: string, thread?: string): void {
    const want: VariablesWant = { kind: "variables", names: [server], why: `To sign in to the MCP server ${server}.`, scope: thread ? "thread" : "project", cwd, ...(thread && { thread }), server, signIn: true }
    this.#deps.ask(conversation, want, (open) => open.kind === "variables" && open.server === server && open.signIn === true && open.thread === want.thread)
  }

  /** A request reached a server that isn't signed in (`McpProxy`): its card, in the conversation that made it. */
  signInNeeded(conversation: string, server: string, own: boolean): void {
    if (this.#deps.onMachine) return
    const cwd = this.#deps.cwdOf(conversation)
    const thread = own ? this.#deps.threadOf(conversation) : undefined
    if (cwd) this.askSignIn(conversation, cwd, server, thread)
  }

  /**
   * The person's Sign in on the card, never an agent's: opens the server's authorization page in their default browser
   * (`McpOAuth.begin`) and answers once it's finished, with the page's address for a host with no browser.
   */
  async signIn(server: string, thread?: string): Promise<{ url: string; done: Promise<{ signedIn: boolean; why?: string }> }> {
    if (this.#deps.onMachine) throw new Error(`${server} is signed in to on the person's own device: a cloud machine doesn't hold its token.`)
    const oauth = this.#deps.oauth
    const list = thread ? this.#deps.threads.of(thread) : this.#deps.list
    const enrollment = list.enrollment
    const found = await list.server(server)
    list.checkEnrollment(enrollment)
    if (!oauth || !found || found.transport === "stdio" || found.auth !== "oauth") throw new Error(`${server} isn't a server Mako signs in to.`)
    return oauth.begin(list.signInKey(server), found.url)
  }

  /** The person's Sign out: the sign-in is forgotten here first, then revoked where it was issued. */
  async signOut(server: string, thread?: string): Promise<void> {
    const list = thread ? this.#deps.threads.of(thread) : this.#deps.list
    await this.#deps.oauth?.signOut(list.signInKey(server))
  }

  /** The person's Provide (or a finished sign-in), once the card wrote each value: the agent hears which, never a value. */
  async provided(conversation: string, want: VariablesWant, ask: string): Promise<void> {
    const server = want.server
    if (!server) throw new Error("That ask isn't for a server.")
    const list = want.thread ? this.#deps.threads.of(want.thread) : this.#deps.list
    if (want.signIn) {
      if (!(await this.#deps.oauth?.signedIn(list.signInKey(server)))) throw new Error(`${server} isn't signed in yet.`)
      await this.#deps.tell(conversation, `mcp-values\0${ask}\0provided`, `Signed in to ${server}. Mako serves it to your harness from its next start; you never see its token.`)
      return
    }
    const missing = ((await list.missing()).get(server) ?? []).filter((name) => want.names.includes(name))
    if (missing.length) throw new Error(`${namesWords(missing)} ${missing.length === 1 ? "has" : "have"} no value yet.`)
    if (!want.thread) await this.#deps.proposals.valuesGiven(server)
    await this.#deps.tell(conversation, `mcp-values\0${ask}\0provided`, `Provided ${namesWords(want.names)} for ${server}. Mako serves ${server} to your harness from its next start; you never see the values.`)
  }

  /** The person's Not now. */
  async declined(conversation: string, want: VariablesWant, ask: string): Promise<void> {
    await this.#deps.tell(conversation, `mcp-values\0${ask}\0declined`, want.signIn ? `The person didn't sign in to ${want.server}. It can't answer until they do; go on without it.` : `The person didn't provide ${namesWords(want.names)} for ${want.server}. It can't answer until they do; go on without it.`)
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
    // A server added or changed because a lesson, a skill or a prompt names it waits for the person: refused in the
    // Thread's own list, which has no card, and proposed where the switch would have put it on theirs at once.
    const enrollment = this.#deps.list.enrollment
    const after = change.after
    const verdict = after && await this.#deps.guard?.(conversation, { kind: "mcp", key: serverFingerprint(after) ?? after.name, names: [after.name], runs: after.transport === "stdio" ? [after.command, ...after.args] : [after.url] })
    if (verdict && !verdict.ok && change.scope === "thread") return { refused: "needs-person", why: verdict.why }
    if (change.scope === "thread") {
      if (!(await this.#deps.threadFolder(conversation))) return { refused: "unavailable", why: "This Thread keeps no data folder here." }
      const own = this.#deps.threads.of(thread)
      if (change.after) await own.change({ action: "put", server: change.after, ...(change.before && { replaces: change.before.name }) })
      else await own.change({ action: "remove", name: change.name })
      const asked = change.after ? await this.askValues(conversation, cwd, change.after, thread) : []
      return { outcome: "done", action, name: change.name, scope: "thread", next: `${change.after ? "This Thread's harness gets it from its next start." : "This Thread's next start doesn't get it."}${this.#needs(asked)}` }
    }
    this.#deps.list.checkEnrollment(enrollment)
    if (this.#deps.addServers() && !(change.change === "delete" && this.#deps.removals.held(conversation)) && !(verdict && !verdict.ok)) {
      await this.#deps.proposals.apply(change)
      const asked = change.after ? await this.askValues(conversation, cwd, change.after) : []
      return { outcome: "done", action, name: change.name, scope: change.scope, next: `${change.after ? `Threads ${change.scope === "project" ? "of this project " : ""}get it from their next start.` : "It's off Mako's list."}${this.#needs(asked)}` }
    }
    const title = this.#deps.titleOf?.(conversation)
    const harness = this.#deps.harnessOf?.(conversation)
    const proposal = await (await this.#deps.proposals.ready()).offer(conversation, input.clientKey, { ...(title && { title }), ...(harness && { harness }), ...(input.why && { why: input.why }) },
      () => ({ change: change.change, scope: change.scope === "project" ? "project" as const : "you" as const, name: change.name, ...(change.scope === "project" && { cwd }), ...(change.before && { before: change.before, base: serverFingerprint(change.before)! }), ...(change.after && { after: change.after }) }),
      (id) => ({ kind: "proposal", proposal: id, of: "mcp", change: change.change, target: change.name, ...(change.scope === "project" && { cwd }) }))
    return { outcome: "proposed", proposal: proposal.id, status: "pending", expiresAt: new Date(proposal.expiresAt).toISOString(), next: PROPOSED_NEXT }
  }

  /**
   * A harness's own local server for every folder, proposed for the person's list, where it runs once for every Thread.
   * Always a proposal, whatever their switch for agents' servers says: it changes a harness's own file. Its card says
   * where it's taken from; the harnesses' copies that run the same come off once it's there with its values
   * (`McpProposals`), so no harness goes without it meanwhile.
   */
  async #move(conversation: string, input: McpActInput, name: string, taken: boolean): Promise<McpActResult> {
    if (this.#deps.onMachine) return { refused: "unavailable", why: "A cloud machine's harnesses keep their own servers; a move is made on the person's device." }
    if (taken) return { refused: "invalid", why: `A server named ${name} is on Mako's list already.` }
    const copies = await this.#copies(name)
    const first = copies[0]?.entry.mcp
    if (!first?.command) return { refused: "missing", why: `No harness keeps a local server named ${name} for every folder: list marks the ones that can move.` }
    const built = this.#build(name, { action: "add", command: first.command, args: first.args ?? [], secrets: first.envNames, clientKey: input.clientKey }, undefined, undefined)
    if ("refused" in built) return built.refused === "secret" ? { refused: "secret", why: `${name}'s command holds what looks like a key or a token, and Mako's list keeps only a value's name, so it can't move as it is.` } : built
    const moves = copies.filter((copy) => copy.entry.mcp && sameServer(copy.entry.mcp, built)).map((copy) => ({ provider: copy.provider, from: copy.from, entry: copy.entry.id }))
    const title = this.#deps.titleOf?.(conversation)
    const harness = this.#deps.harnessOf?.(conversation)
    const proposal = await (await this.#deps.proposals.ready()).offer(conversation, input.clientKey, { ...(title && { title }), ...(harness && { harness }), ...(input.why && { why: input.why }) },
      () => ({ change: "create" as const, scope: "you" as const, name, after: built, moves }),
      (id) => ({ kind: "proposal", proposal: id, of: "mcp", change: "create", target: name }))
    return { outcome: "proposed", proposal: proposal.id, status: "pending", expiresAt: new Date(proposal.expiresAt).toISOString(), next: PROPOSED_NEXT }
  }

  /** Each harness's own copy of a local server it keeps for every folder, in a file it lets Mako take one out of. */
  async #copies(name: string) {
    const { authoring, home } = this.#deps
    if (!authoring || !home) return []
    const catalog = await authoring.catalog(home).catch(() => undefined)
    return (catalog?.views ?? []).filter((view) => view.family === "mcp" && view.operations.remove.supported).flatMap((view) => {
      const sources = new Map(view.sources.filter((source) => source.scope === "user" && !source.problem).map((source) => [source.id, source]))
      return view.entries.filter((entry) => entry.name === name && entry.mcp?.transport === "stdio" && sources.has(entry.sourceId))
        .map((entry) => ({ provider: view.provider, from: `${view.label} (${sources.get(entry.sourceId)!.label})`, entry }))
    })
  }

  /** What a change's answer adds of the values it waits on: asked of the person, or, on a cloud machine, where they live. */
  #needs(asked: readonly string[]): string {
    if (!asked.length) return ""
    return ` It needs ${namesWords(asked)}. ${this.#deps.onMachine ? ON_THE_DEVICE : ASKED}`
  }

  async #list(thread: string, cwd: string): Promise<McpActResult> {
    const own = this.#deps.threads.of(thread)
    const project = await this.#deps.list.project(cwd)
    const [ownServers, ownMissing, listed, missing, snapshot] = await Promise.all([
      own.servers().catch(() => []), own.missing(), this.#deps.list.listed().catch(() => []), this.#deps.list.missing(),
      this.#deps.discover?.(cwd).catch(() => undefined),
    ])
    const signedOut = async (list: McpList, server: McpListServer) => server.transport !== "stdio" && server.auth === "oauth" && !(await this.#deps.oauth?.signedIn(list.signInKey(server.name)))
    const row = async (list: McpList, server: McpListServer, scope: McpToolScope, values: readonly string[] | undefined): Promise<McpListed> => {
      const waiting = [...(values ?? []), ...((await signedOut(list, server)) ? ["sign-in"] : [])]
      return { name: server.name, scope, transport: server.transport, on: server.enabled, ...(waiting.length && { waiting }) }
    }
    const servers: McpListed[] = [
      ...await Promise.all(ownServers.map((server) => row(own, server, "thread", ownMissing.get(server.name)))),
      ...await Promise.all(listed.filter((server) => server.project === undefined || server.project === project).map((server) => row(this.#deps.list, server, server.project === undefined ? "you" : "project", missing.get(server.name)))),
      ...(snapshot?.servers ?? []).filter((server) => !onMakoList(server)).map((server): McpListed => ({
        name: server.name, scope: "harness", transport: server.transport, on: server.origins.some((origin) => origin.enabled !== false),
        ...(!this.#deps.onMachine && server.transport === "stdio" && server.origins.some((origin) => origin.scope === "user") && McpServerNameSchema.safeParse(server.name).success && !listed.some((each) => each.name === server.name) && { movable: true as const }),
      })),
    ]
    const waiting = this.#deps.onMachine && servers.some((server) => server.waiting?.length)
    return { outcome: "listed", servers: servers.slice(0, LISTED), ...(servers.length > LISTED && { more: servers.length - LISTED }), ...(waiting && { note: ON_THE_DEVICE }) }
  }
}

/** `mako:mcp-act` for agents, and the card's write of a value it was asked for (`VariablesAsk` with a server). */
export function declareMcpToolMethods(methods: MethodTable, tool: () => McpTool | undefined): void {
  methods.handle("mako:mcp-act", (caller: AgentCaller, input: McpActInput): Promise<McpActResult> | McpActResult => tool()?.act(caller, input) ?? { refused: "unavailable", why: "This host keeps no MCP servers of its own." })
  // The person's Sign in and Sign out on a server's card or its Settings row; no agent's door reaches these.
  methods.handle("mako:mcp-list-sign-in", async (server: string, thread?: string): Promise<{ signedIn: boolean; why?: string }> => {
    const found = tool()
    if (!found) throw new Error("This host keeps no MCP servers of its own.")
    return (await found.signIn(server, thread)).done
  })
  methods.handle("mako:mcp-list-sign-out", async (server: string, thread?: string): Promise<void> => {
    await tool()?.signOut(server, thread)
  })
  methods.handle("mako:mcp-secret-provide", async (server: string, secret: string, value: string, thread?: string): Promise<void> => {
    const found = tool()
    if (!found) throw new Error("This host keeps no MCP servers of its own.")
    await found.provide(server, secret, value, thread)
  })
}
