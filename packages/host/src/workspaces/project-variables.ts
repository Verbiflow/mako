import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import type { Git } from "@mako/git"
import { variableNameProblem, variableValueProblem, VARIABLE_PRECEDENCE, type VariableListing, type VariablePut, type VariableScope, type VariablesAnswer, type VariablesTaken } from "@mako/protocol/variables"
import { hostWarn } from "../base/host-log.js"
import { localWords } from "@mako/protocol/computer-words"
import type { MethodTable } from "../base/methods.js"
import { placedVariableNames, type VariableValues } from "../base/variable-values.js"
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
  methods.handle("mako:project-variables-remove", (folder: string, remove: ProjectVariableRemove): Promise<ProjectVariablesView> => variables?.remove(folder, RemoveSchema.parse(remove)) ?? unavailable())
  methods.handle("mako:project-variables-here", (folder: string, on: boolean): Promise<ProjectVariablesView> => variables?.setHere(folder, on === true) ?? unavailable())
}

const ScopeSchema = z.enum(["thread", "project", "personal"])
const WriteSchema = z.object({ name: z.string().max(64), scope: ScopeSchema, value: z.string().max(4_096), thread: z.string().max(128).optional() }).strict()
const RemoveSchema = z.object({ name: z.string().max(64), scope: ScopeSchema, thread: z.string().max(128).optional() }).strict()

/**
 * The `mako` server's tool for them: the variables a Thread's processes get, by name and scope, never a value. On a
 * cloud machine, the names its agent placed; on a Mac, the project's and the person's, and whether this Mac gives them.
 */
export function registerVariableTools(server: McpServer, deps: { onMachine: boolean; cwd(conversationId: string): string | undefined; variables: ProjectVariables | undefined }, conversationId: () => string): void {
  server.registerTool(
    "environment_variables",
    {
      description:
        "List the environment variables the person set for this project (names and where each comes from, never values), when you need a secret or setting such as an API key, before asking the person for it or hard-coding one. They're already in every new shell's environment where this Thread runs; read one as $NAME in a command, and never print, echo or write a value into a file, a commit or your reply. To add or change one, ask the person: they set them in Settings › Projects › Environment.",
      inputSchema: z.object({}).strict(),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        if (deps.onMachine) {
          const names = await placedVariableNames()
          return text(names.length ? `In this machine's environment for new shells: ${names.join(", ")}.` : "No variables are set for this Thread. The person adds them in Settings › Projects › Environment.")
        }
        const cwd = deps.cwd(conversationId())
        if (!cwd || !deps.variables) return text("This Mako keeps no project variables.")
        const view = await deps.variables.view(cwd)
        if (view.state !== "ready" && view.state !== "no-repository") return text(localWords("The account's variables can't be read from this Mac now."))
        const listed = view.variables.filter((row) => !row.overridden && (row.scope !== "thread")).map((row) => `${row.name} (${row.scope === "personal" ? "the person's own" : "this project's"})`)
        if (!listed.length) return text("No variables are set for this project. The person adds them in Settings › Projects › Environment.")
        return text(`${listed.join(", ")}. ${localWords(view.here ? "Every new process of this Thread on this Mac has them." : "They reach this project's cloud Threads; this Mac's Threads get them once the person turns the project on here in Settings.")}`)
      } catch (error) {
        return text(`The variables couldn't be listed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  )
}

function text(words: string) {
  return { content: [{ type: "text" as const, text: words }] }
}
