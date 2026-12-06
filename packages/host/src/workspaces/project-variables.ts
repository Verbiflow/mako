import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import type { Git } from "@mako/git"
import { variableNameProblem, variableValueProblem, VARIABLE_PRECEDENCE, type VariableListing, type VariablePut, type VariableScope, type VariablesAnswer, type VariablesTaken } from "@mako/protocol/variables"
import { hostWarn } from "../base/host-log.js"
import { localWords } from "@mako/protocol/computer-words"
import type { MethodTable } from "../base/methods.js"
import { placedVariableNames, type VariableValues } from "../base/variable-values.js"
import { namesWords, VARIABLES_ASKED_MAX, type AgentAsk, type VariablesWant } from "../contracts/agent-asks.js"
import type { ProjectVariableRemove, ProjectVariableRow, ProjectVariablesView, ProjectVariableWrite } from "../contracts/project-variables.js"
import { projectRoot } from "./thread-recipe.js"

/**
 * A project's environment variables, as this Mac reaches them in the account (`@mako/protocol/variables`): Settings
 * lists them by name, writes and deletes them, and turns the project on here, which gives this Mac's own Threads of it
 * the project's and the person's variables. A value is sent up once and never comes back to anything a person, a
 * window or an agent reads; the one way one reaches this Mac is `prepare`, for a Thread's processes, into memory.
 */

/** Which project's or Thread's variable a removal names, beside its scope. */
export type VariableWhere = { repository?: string; thread?: string }

/** The account's side, as this Mac's device reaches it (`CloudAccount.variables`). */
export interface VariablesStore {
  list(repository: string | undefined, thread?: string): Promise<VariablesAnswer | undefined>
  put(put: VariablePut): Promise<VariableListing>
  remove(name: string, scope: VariableScope, where: VariableWhere): Promise<boolean>
  here(repository: string, on: boolean): Promise<string[]>
  take(repository: string, thread?: string): Promise<VariablesTaken>
}

export type ProjectVariablesOptions = {
  git: Git
  /** What this host holds of the values: each Thread's, for its processes and to hide them in what's recorded. */
  values: VariableValues
  /** The account's store and this device's ID, or why there's none now. */
  account(): Promise<{ store: VariablesStore; device: string | undefined } | { blocked: "signed-out" | "no-cloud" }>
  /** The project's GitHub repository, which the account knows it by; throws for a folder it can't. */
  repositoryOf(folder: string): Promise<string>
  now?(): number
}

/** A Thread's values are taken again no sooner than this: a start and its processes in a burst ask once. */
const TAKE_FRESH_MS = 5_000
/** How long a start waits on the account for them: past it, the Thread starts with what was held. */
const TAKE_WAIT_MS = 3_000

export class ProjectVariables {
  readonly #options: ProjectVariablesOptions
  readonly #now: () => number
  /** Each project's word for this Mac, as the account last said it, by repository. */
  readonly #here = new Map<string, boolean>()
  /** When each Thread's values were last taken. */
  readonly #taken = new Map<string, number>()

  constructor(options: ProjectVariablesOptions) {
    this.#options = options
    this.#now = options.now ?? Date.now
  }

  /** The project's variables (the person's, the project's and its Threads'), never a value. */
  async view(folder: string): Promise<ProjectVariablesView> {
    const project = await projectRoot(this.#options.git, folder)
    const repository = await this.#options.repositoryOf(project).catch(() => null)
    const base: ProjectVariablesView = { project, repository, state: "ready", variables: [], here: false }
    const account = await this.#options.account()
    if ("blocked" in account) return { ...base, state: account.blocked }
    let answer: VariablesAnswer | undefined
    try {
      answer = await account.store.list(repository ?? undefined, "*")
    } catch (error) {
      return { ...base, state: "ready", problem: error instanceof Error ? error.message : String(error) }
    }
    if (!answer) return { ...base, state: "unavailable" }
    const here = repository !== null && account.device !== undefined && (answer.local?.devices.includes(account.device) ?? false)
    if (repository) this.#here.set(repository, here)
    return { ...base, state: repository ? "ready" : "no-repository", variables: rows(answer.variables), here }
  }

  /** Writes a variable; its value goes to the account and is kept nowhere here. */
  async write(folder: string, write: ProjectVariableWrite): Promise<ProjectVariablesView> {
    const problem = variableNameProblem(write.name) ?? variableValueProblem(write.value)
    if (problem) throw new Error(problem)
    const { store, repository } = await this.#ready(folder, write.scope)
    // Hidden from now on wherever this Mac records a session, before the account has it.
    await this.#options.values.saw(write.name, write.value)
    const put: VariablePut = { name: write.name, scope: write.scope, value: write.value }
    if (write.scope === "project") put.repository = repository
    if (write.scope === "thread") put.thread = write.thread
    await store.put(put)
    this.#taken.clear()
    return this.view(folder)
  }

  /**
   * Writes a variable an agent asked for, from its card, by the repository or Thread the ask named rather than a folder
   * here: a cloud Thread's card names its machine's folder, which this Mac doesn't have. As `write`, the value goes to
   * the account and is kept nowhere here.
   */
  async put(put: VariablePut): Promise<void> {
    const problem = variableNameProblem(put.name) ?? variableValueProblem(put.value)
    if (problem) throw new Error(problem)
    if (put.scope === "project" && !put.repository) throw new Error("A project's variable names its repository.")
    if (put.scope === "thread" && !put.thread) throw new Error("A Thread's variable names its Thread.")
    const account = await this.#options.account()
    if ("blocked" in account) throw new Error(account.blocked === "signed-out" ? "Sign in to Mako first." : "This account's plan doesn't include the cloud.")
    await this.#options.values.saw(put.name, put.value)
    await account.store.put(put)
    this.#taken.clear()
  }

  async remove(folder: string, remove: ProjectVariableRemove): Promise<ProjectVariablesView> {
    const { store, repository } = await this.#ready(folder, remove.scope)
    const where: VariableWhere = {}
    if (remove.scope === "project") where.repository = repository
    if (remove.scope === "thread") where.thread = remove.thread
    await store.remove(remove.name, remove.scope, where)
    this.#taken.clear()
    return this.view(folder)
  }

  /** Turns the project on (or off) for this Mac's own Threads of it. */
  async setHere(folder: string, on: boolean): Promise<ProjectVariablesView> {
    const project = await projectRoot(this.#options.git, folder)
    const repository = await this.#options.repositoryOf(project).catch(() => {
      throw new Error("This project has no GitHub repository, so the account keeps no variables for it.")
    })
    const account = await this.#options.account()
    if ("blocked" in account) throw new Error(account.blocked === "signed-out" ? "Sign in to Mako first." : "This account's plan doesn't include the cloud.")
    await account.store.here(repository, on)
    this.#here.set(repository, on)
    this.#taken.clear()
    return this.view(folder)
  }

  /**
   * A Thread's values for its processes when its project is on here, held in this host's memory (`VariableValues`);
   * off, none. Never throws: a Thread whose values can't be taken now starts with what was held, and the log says why,
   * never with a value.
   */
  async prepare(checkout: string, thread: string): Promise<Record<string, string>> {
    const values = this.#options.values
    const none = async () => {
      values.hold(thread, {})
      await values.settled()
      return {}
    }
    try {
      const project = await projectRoot(this.#options.git, checkout)
      const repository = await this.#options.repositoryOf(project).catch(() => undefined)
      if (!repository) return none()
      const known = this.#here.get(repository)
      if (known === false) return none()
      if (this.#now() - (this.#taken.get(thread) ?? -Infinity) < TAKE_FRESH_MS) return values.of(thread)
      const account = await this.#options.account()
      if ("blocked" in account) return none()
      if (known === undefined) {
        const answer = await withDeadline(account.store.list(repository), TAKE_WAIT_MS)
        const here = account.device !== undefined && (answer?.local?.devices.includes(account.device) ?? false)
        this.#here.set(repository, here)
        if (!here) return none()
      }
      const taken = await withDeadline(account.store.take(repository, thread), TAKE_WAIT_MS)
      this.#taken.set(thread, this.#now())
      values.hold(thread, taken.variables)
      // The processes start once their values' prints are kept: what they write is hidden from its first capture.
      await values.settled()
      return values.of(thread)
    } catch (error) {
      hostWarn("variables", "a Thread's variables weren't taken; it starts with what this host held", { thread, error: error instanceof Error ? error.message : String(error) })
      return values.of(thread)
    }
  }

  /** The names an agent may know of: its project's and the person's own, with their scope, never a value. */
  async names(folder: string): Promise<Array<{ name: string; scope: VariableScope }>> {
    const view = await this.view(folder)
    return view.variables.filter((row) => !row.overridden).map(({ name, scope }) => ({ name, scope }))
  }

  async #ready(folder: string, scope: VariableScope): Promise<{ store: VariablesStore; repository: string | undefined }> {
    const project = await projectRoot(this.#options.git, folder)
    const repository = await this.#options.repositoryOf(project).catch(() => undefined)
    if (scope === "project" && !repository) throw new Error("This project has no GitHub repository, so it can only have your own variables.")
    const account = await this.#options.account()
    if ("blocked" in account) throw new Error(account.blocked === "signed-out" ? "Sign in to Mako first." : "This account's plan doesn't include the cloud.")
    return { store: account.store, repository }
  }
}

/** Whether a listed variable is the one an ask named: its scope, and for a Thread's, that Thread. */
function isAsked(row: ProjectVariableRow, want: Pick<VariablesWant, "scope" | "thread">): boolean {
  return row.scope === want.scope && (want.scope !== "thread" || row.thread === want.thread)
}

export interface VariableAsksDeps {
  variables: ProjectVariables
  /** Raises the person's ask (`AgentAskGate.ask`), once: `same` finds one already open. */
  ask(conversationId: string, want: VariablesWant, same: (open: AgentAsk["want"]) => boolean): AgentAsk
  /** Tells the agent in Mako's note; `key` names the note, so a repeat is the same one. */
  tell(conversationId: string, key: string, text: string): Promise<void>
  /**
   * The values changed for the conversation's processes: its harness starts again on them before its next message
   * (`LiveConversations.refreshEnvironment`), or only at its next start, when it can't reopen its session now.
   */
  refresh?(conversationId: string): "next-message" | "next-start"
}

/** What answers an agent's `environment_variables` `request`, on a Mac (`VariableAsks`) or a cloud machine (`MachineVariableAsks`). */
export interface VariableAsking {
  request(conversationId: string, where: { cwd: string; thread: string | undefined }, input: { names: readonly string[]; why: string; scope: "thread" | "project" }): Promise<string>
  provided(conversationId: string, want: VariablesWant, askId: string): Promise<void>
  declined(conversationId: string, want: VariablesWant, askId: string): Promise<void>
}

/** The names a request asks for, each one a variable can have, or what the agent hears instead. */
function askedNames(names: readonly string[]): { names: string[] } | { refused: string } {
  const asked = [...new Set(names.map((name) => name.trim()))]
  if (!asked.length) return { refused: "Name the variables you need in `names`." }
  if (asked.length > VARIABLES_ASKED_MAX) return { refused: `Ask for at most ${VARIABLES_ASKED_MAX} at once.` }
  for (const name of asked) {
    const problem = variableNameProblem(name)
    if (problem) return { refused: `${name}: ${problem}` }
  }
  return { names: asked }
}

/** What the agent hears of the names it asked for that are already set. */
function alreadyWords(already: readonly string[]): string {
  return already.length ? `${namesWords(already)} ${already.length === 1 ? "is" : "are"} already set; read ${already.length === 1 ? "it" : "them"} as $NAME.` : ""
}

function askedWords(already: readonly string[], pending: readonly string[]): string {
  const them = pending.length === 1 ? "it" : "them"
  return [alreadyWords(already), `Asked the person for ${namesWords(pending)}. Mako tells you when they provide ${them} or decline; go on with what doesn't need ${them}, or end your turn.`].filter(Boolean).join(" ")
}

/** The person's Not now, as the agent hears it: plainly, so it neither asks again nor stops. */
function declinedWords(names: readonly string[]): string {
  const one = names.length === 1
  return `The person declined to provide ${namesWords(names)}. Don't ask for ${one ? "it" : "them"} again, in chat or any other way: go on without ${one ? "it" : "them"}, and say in your reply what ${one ? "it" : "they"} would have unblocked.`
}

/**
 * An agent's request for variables only the person can give (`environment_variables` `request`): one person-only ask
 * per set of names, whose card takes each value and writes it as Settings does (`ProjectVariables.write`, which hides
 * it from then on). The agent never sees a value: it hears the names it asked for, provided or declined.
 */
export class VariableAsks implements VariableAsking {
  readonly #deps: VariableAsksDeps

  constructor(deps: VariableAsksDeps) {
    this.#deps = deps
  }

  /** Asks the person for the names not already set; answers the agent's words. */
  async request(conversationId: string, where: { cwd: string; thread: string | undefined }, input: { names: readonly string[]; why: string; scope: "thread" | "project" }): Promise<string> {
    const checked = askedNames(input.names)
    if ("refused" in checked) return checked.refused
    const asked = checked.names
    if (input.scope === "thread" && !where.thread) return "This conversation has no Thread to keep a variable for; ask with scope project."
    const view = await this.#deps.variables.view(where.cwd)
    if (view.state === "signed-out" || view.state === "no-cloud") return localWords("The account keeps variables, and this Mac isn't signed in to one with the cloud, so nothing can be provided now.")
    if (view.state === "unavailable" || view.problem) return localWords("The account's variables can't be read from this Mac now; ask again later.")
    if (view.state === "no-repository") return "This folder has no GitHub repository, which the account keeps variables by, so it can't have any."
    const want = { scope: input.scope, ...(input.scope === "thread" && where.thread && { thread: where.thread }), ...(view.repository && { repository: view.repository }) }
    const set = new Set(view.variables.filter((row) => !row.overridden && (row.scope !== "thread" || row.thread === where.thread)).map((row) => row.name))
    const known = asked.filter((name) => set.has(name))
    const missing = asked.filter((name) => !set.has(name))
    if (!missing.length) return alreadyWords(known)
    const ask = this.#deps.ask(
      conversationId,
      { kind: "variables", names: missing, why: input.why.trim().slice(0, 300), cwd: view.project, ...want },
      (open) => open.kind === "variables" && open.scope === input.scope && open.cwd === view.project && sameNames(open.names, missing)
    )
    return askedWords(known, ask.want.kind === "variables" ? ask.want.names : missing)
  }

  /**
   * The person's allow, once the card wrote each value: every name must be set, then this Mac's Threads of the project
   * are turned on to them if they weren't (the person gave them for this Thread), and the agent hears which.
   */
  async provided(conversationId: string, want: VariablesWant, askId: string): Promise<void> {
    let view = await this.#deps.variables.view(want.cwd)
    const set = new Set(view.variables.filter((row) => isAsked(row, want)).map((row) => row.name))
    const missing = want.names.filter((name) => !set.has(name))
    if (missing.length) throw new Error(`${namesWords(missing)} ${missing.length === 1 ? "has" : "have"} no value yet.`)
    if (!view.here && view.repository) view = await this.#deps.variables.setHere(want.cwd, true)
    const them = want.names.length === 1 ? "it" : "them"
    const reach = !view.here
      ? localWords(`${want.names.length === 1 ? "It reaches" : "They reach"} this project's cloud Threads; this Mac's Threads get ${them} once the person turns the project on here in Settings.`)
      : this.#deps.refresh?.(conversationId) === "next-message"
        ? `Your shell has ${them} from this message on: read ${them} as $NAME, and never print ${them}.`
        : `Apps you start from now on have ${them}; your own shell gets ${them} when this Thread's harness next starts. Read ${them} as $NAME, never print ${them}.`
    await this.#deps.tell(conversationId, `variables\0${askId}\0provided`, `Provided ${namesWords(want.names)}. ${reach}`)
  }

  /** The person's Not now: the agent hears it, and goes on without them. */
  async declined(conversationId: string, want: VariablesWant, askId: string): Promise<void> {
    await this.#deps.tell(conversationId, `variables\0${askId}\0declined`, declinedWords(want.names))
  }
}

export interface MachineVariableAsksDeps {
  ask: VariableAsksDeps["ask"]
  tell: VariableAsksDeps["tell"]
  /** The project's GitHub repository, which the account keeps its variables by; throws for a folder it can't. */
  repositoryOf(folder: string): Promise<string>
  /** The names placed on this machine now (`placedVariableNames`). */
  placed?(): Promise<string[]>
  /** How long an allow waits for the values to reach this machine. */
  waitMs?: number
}

/** How long a cloud machine's allow waits for the account to place what the card wrote: it takes them within seconds. */
const PLACED_WAIT_MS = 20_000
const PLACED_STEP_MS = 500

/**
 * A cloud machine's agent's request: the same person-only ask, its card on whichever surface the person answers it,
 * which writes each value to the account by the project's repository (sealed there, as Settings' are). The account
 * places them on the machine (`/run/mako/secrets/borrow/vars`), where every new shell exports them, and the allow waits
 * until they're there before the agent hears so. A machine keeps no Thread's own variables apart: what it asks for is
 * the project's.
 */
export class MachineVariableAsks implements VariableAsking {
  readonly #deps: MachineVariableAsksDeps

  constructor(deps: MachineVariableAsksDeps) {
    this.#deps = deps
  }

  #placed(): Promise<string[]> {
    return this.#deps.placed?.() ?? placedVariableNames()
  }

  async request(conversationId: string, where: { cwd: string; thread: string | undefined }, input: { names: readonly string[]; why: string; scope: "thread" | "project" }): Promise<string> {
    const checked = askedNames(input.names)
    if ("refused" in checked) return checked.refused
    const asked = checked.names
    const repository = await this.#deps.repositoryOf(where.cwd).catch(() => undefined)
    if (!repository) return "This folder has no GitHub repository, which the account keeps variables by, so it can't have any."
    const set = new Set(await this.#placed())
    const known = asked.filter((name) => set.has(name))
    const missing = asked.filter((name) => !set.has(name))
    if (!missing.length) return alreadyWords(known)
    const ask = this.#deps.ask(
      conversationId,
      { kind: "variables", names: missing, why: input.why.trim().slice(0, 300), scope: "project", cwd: where.cwd, repository, machine: true },
      (open) => open.kind === "variables" && open.machine === true && open.cwd === where.cwd && sameNames(open.names, missing)
    )
    const words = askedWords(known, ask.want.kind === "variables" ? ask.want.names : missing)
    return input.scope === "thread" ? `${words} On a cloud machine they're kept as the project's.` : words
  }

  async provided(conversationId: string, want: VariablesWant, askId: string): Promise<void> {
    const until = Date.now() + (this.#deps.waitMs ?? PLACED_WAIT_MS)
    const unplaced = async () => {
      const placed = new Set(await this.#placed())
      return want.names.filter((name) => !placed.has(name))
    }
    let missing = await unplaced()
    while (missing.length && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, PLACED_STEP_MS))
      missing = await unplaced()
    }
    if (missing.length) throw new Error(`${namesWords(missing)} ${missing.length === 1 ? "hasn't" : "haven't"} reached this machine yet. Try again in a moment.`)
    const them = want.names.length === 1 ? "it" : "them"
    await this.#deps.tell(conversationId, `variables\0${askId}\0provided`, `Provided ${namesWords(want.names)}. Every new shell on this machine has ${them}: read ${them} as $NAME, and never print ${them}.`)
  }

  async declined(conversationId: string, want: VariablesWant, askId: string): Promise<void> {
    await this.#deps.tell(conversationId, `variables\0${askId}\0declined`, declinedWords(want.names))
  }
}

function sameNames(left: readonly string[], right: readonly string[]): boolean {
  const sorted = [...right].sort()
  return left.length === right.length && [...left].sort().every((name, index) => name === sorted[index])
}

/** Each listing with what wins its name for the project's Threads: a project's over the person's, a Thread's over both for that Thread. */
function rows(listings: readonly VariableListing[]): ProjectVariableRow[] {
  const project = new Set(listings.filter((row) => row.scope === "project").map((row) => row.name))
  return [...listings]
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : VARIABLE_PRECEDENCE[left.scope] - VARIABLE_PRECEDENCE[right.scope]))
    .map((row) => (row.scope === "personal" && project.has(row.name) ? { ...row, overridden: "project" as const } : row))
}

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([
    work.finally(() => clearTimeout(timer)),
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`the account didn't answer within ${ms} ms`)), ms)
    }),
  ])
}

/** What the window asks of a project's variables. Nothing here answers a value. */
export function declareProjectVariablesMethods(methods: MethodTable, variables: ProjectVariables | undefined) {
  const unavailable = () => Promise.reject(new Error("This Mako can't keep a project's variables."))
  methods.handle("mako:project-variables", (folder: string): Promise<ProjectVariablesView> => variables?.view(folder) ?? unavailable())
  methods.handle("mako:project-variables-write", (folder: string, write: ProjectVariableWrite): Promise<ProjectVariablesView> => variables?.write(folder, WriteSchema.parse(write)) ?? unavailable())
  methods.handle("mako:variables-put", (put: VariablePut): Promise<void> => variables?.put(PutSchema.parse(put)) ?? unavailable())
  methods.handle("mako:project-variables-remove", (folder: string, remove: ProjectVariableRemove): Promise<ProjectVariablesView> => variables?.remove(folder, RemoveSchema.parse(remove)) ?? unavailable())
  methods.handle("mako:project-variables-here", (folder: string, on: boolean): Promise<ProjectVariablesView> => variables?.setHere(folder, on === true) ?? unavailable())
}

const ScopeSchema = z.enum(["thread", "project", "personal"])
const WriteSchema = z.lazy(() => z.object({ name: z.string().max(64), scope: ScopeSchema, value: z.string().max(4_096), thread: z.string().max(128).optional() }).strict())
const PutSchema = z.lazy(() => z.object({ name: z.string().max(64), scope: ScopeSchema, value: z.string().max(4_096), repository: z.string().max(300).optional(), thread: z.string().max(128).optional() }).strict())
const RemoveSchema = z.lazy(() => z.object({ name: z.string().max(64), scope: ScopeSchema, thread: z.string().max(128).optional() }).strict())

/**
 * The `mako` server's tool for them: the variables a Thread's processes get, by name and scope, never a value, and a
 * request for ones only the person can give (`VariableAsks`, a cloud machine's `MachineVariableAsks`). On a cloud
 * machine, the names its agent placed; on a Mac, the project's and the person's, and whether this Mac gives them. Its
 * words send the agent to find a secret itself first: most it needs are already in reach.
 */
export function registerVariableTools(
  server: McpServer,
  deps: { onMachine: boolean; cwd(conversationId: string): string | undefined; thread(conversationId: string): string | undefined; variables: ProjectVariables | undefined; asks: VariableAsking | undefined },
  conversationId: () => string
): void {
  server.registerTool(
    "environment_variables",
    {
      description:
        "List the person's variables for this project (names and scopes, never values), or request a key, token or password. Look for it yourself first: your environment, this list, .env files and config you may read, signed-in CLIs (gh auth token, aws, gcloud, op), the keychain. Request only when none has it, never in chat. Read one as $NAME; never print it or write it to a file, a commit or your reply.",
      inputSchema: z.object({
        action: z.enum(["list", "request"]).optional().describe("list (the default) or request: the person types each value on a secure card; you never see it, and Mako tells you once it's provided or declined."),
        names: z.array(z.string().max(64)).max(VARIABLES_ASKED_MAX).optional().describe(`request: the names, up to ${VARIABLES_ASKED_MAX}.`),
        why: z.string().max(300).optional().describe("request: one sentence the person reads, what it's for."),
        scope: z.enum(["project", "thread"]).optional().describe("request: project (every Thread of it, the default) or thread (this Thread only)."),
      }).strict(),
      annotations: { readOnlyHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        if (input.action === "request") {
          const cwd = deps.cwd(conversationId())
          if (!cwd || !deps.asks) return text("This Mako keeps no project variables.")
          if (!input.why?.trim()) return text("Say in `why` what the values are for: the person reads it on the card.")
          return text(await deps.asks.request(conversationId(), { cwd, thread: deps.thread(conversationId()) }, { names: input.names ?? [], why: input.why, scope: input.scope ?? "project" }))
        }
        if (deps.onMachine) {
          const names = await placedVariableNames()
          return text(names.length ? `In this machine's environment for new shells: ${names.join(", ")}.` : "No variables are set for this Thread. Ask for what you need with request.")
        }
        const cwd = deps.cwd(conversationId())
        if (!cwd || !deps.variables) return text("This Mako keeps no project variables.")
        const view = await deps.variables.view(cwd)
        if (view.state !== "ready" && view.state !== "no-repository") return text(localWords("The account's variables can't be read from this Mac now."))
        const listed = view.variables.filter((row) => !row.overridden && (row.scope !== "thread")).map((row) => `${row.name} (${row.scope === "personal" ? "the person's own" : "this project's"})`)
        if (!listed.length) return text("No variables are set for this project. Ask for what you need with request.")
        return text(`${listed.join(", ")}. ${localWords(view.here ? "Every new process of this Thread on this Mac has them." : "They reach this project's cloud Threads; this Mac's Threads get them once the person turns the project on here in Settings.")}`)
      } catch (error) {
        return text(`The variables couldn't be ${input.action === "request" ? "asked for" : "listed"}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  )
}

function text(words: string) {
  return { content: [{ type: "text" as const, text: words }] }
}
