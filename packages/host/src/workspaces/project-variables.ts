import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import type { Git } from "@mako/git"
import { realpath } from "node:fs/promises"
import { recipeRepositoryKey } from "@mako/protocol/recipes"
import { variablesInEffect, variableNameProblem, variableValueProblem, VARIABLE_PRECEDENCE, type VariableListing, type VariablePut, type VariableScope, type VariablesAnswer, type VariablesTaken } from "@mako/protocol/variables"
import { hostWarn } from "../base/host-log.js"
import { onWindows } from "../base/platform.js"
import { localWords } from "@mako/protocol/computer-words"
import type { MethodTable } from "../base/methods.js"
import { placedVariableNames, type VariableValues } from "../base/variable-values.js"
import { namesWords, VARIABLES_ASKED_MAX, type AgentAsk, type VariablesWant } from "../contracts/agent-asks.js"
import type { ProjectVariableRemove, ProjectVariableRow, ProjectVariablesView, ProjectVariableWrite } from "../contracts/project-variables.js"
import { projectRoot } from "./thread-recipe.js"
import { recipeProjectKey } from "./recipe-approvals.js"

/**
 * A project's environment variables, as this Mac reaches them in the account (`@mako/protocol/variables`): Settings
 * lists them by name, writes and deletes them, and turns the project on here, which gives this Mac's own Threads of it
 * the project's and the person's variables. A value is sent up once and never comes back to anything a person, a
 * window or an agent reads. A launch takes values into memory for an agent or an approved app process.
 */

/** Which project's or Thread's variable a removal names, beside its scope. */
export type VariableWhere = { repository?: string; thread?: string }

/** The account's side, as this Mac's device reaches it (`CloudAccount.variables`). */
export interface VariablesStore {
  accountId?(): string | undefined
  list(repository: string | undefined, thread?: string): Promise<VariablesAnswer | undefined>
  put(put: VariablePut): Promise<VariableListing>
  remove(name: string, scope: VariableScope, where: VariableWhere): Promise<boolean>
  here(repository: string, on: boolean): Promise<string[]>
  take(repository: string, thread?: string): Promise<VariablesTaken>
}

type VariableAccount = { store: VariablesStore; device: string | undefined; account?: string | undefined }

function sameAccount(left: VariableAccount, right: VariableAccount | { blocked: string }): boolean {
  return "store" in right && left.store === right.store && left.device === right.device && left.account === right.account
}

export type ProjectVariablesOptions = {
  git: Git
  /** What this host holds of the values: each Thread's, for its processes and to hide them in what's recorded. */
  values: VariableValues
  /** The account's store and this device's ID, or why there's none now. */
  account(): Promise<VariableAccount | { blocked: "signed-out" | "no-cloud" }>
  /** The project's GitHub repository, which the account knows it by; throws for a folder it can't. */
  repositoryOf(folder: string): Promise<string>
}

/** How long a start waits for an answer before proceeding without account variables. */
const TAKE_WAIT_MS = 3_000

/** Personal changes can cancel an app read even while Git is still resolving its repository. */
type AppRead = { repository?: string }

type LaunchRead = {
  scope: VariableAccount
  repository: string
  ready: Promise<void>
  /** Only calls begun before the account answered may share its authorization, even if Git answered them later. */
  through?: number
  latest: number
  approved: boolean
}

export class ProjectVariables {
  readonly #options: ProjectVariablesOptions
  readonly #taken = new Map<string, LaunchRead>()
  readonly #appReads = new Set<AppRead>()
  #sequence = 0

  constructor(options: ProjectVariablesOptions) {
    this.#options = options
  }

  /** One store can outlive the signed-in account. Bind a read to its current identity. */
  async #account() {
    const scope = await this.#options.account()
    if ("blocked" in scope || !scope.store.accountId) return scope
    const account = scope.store.accountId()
    return account ? { ...scope, account } : { blocked: "signed-out" as const }
  }

  /** The project's variables (the person's, the project's and its Threads'), never a value. */
  async view(folder: string, thread = "*"): Promise<ProjectVariablesView> {
    const project = await projectRoot(this.#options.git, folder)
    const repository = await this.#options.repositoryOf(project).catch(() => null)
    const base: ProjectVariablesView = { project, repository, state: "ready", variables: [], here: false }
    const account = await this.#account()
    if ("blocked" in account) return { ...base, state: account.blocked }
    let answer: VariablesAnswer | undefined
    try {
      answer = await account.store.list(repository ?? undefined, thread)
    } catch {
      return { ...base, problem: "Couldn’t check variables. Reconnect and try again." }
    }
    if (!answer) return { ...base, state: "unavailable" }
    if ((repository && await this.#options.repositoryOf(project).catch(() => undefined) !== repository) || !sameAccount(account, await this.#account()))
      return { ...base, problem: "The project or account changed. Check again." }
    const here = repository !== null && account.device !== undefined && (answer.local?.devices.includes(account.device) ?? false)
    if (repository && !here) this.#forget(repository)
    return { ...base, state: repository ? "ready" : "no-repository", variables: rows(answer.variables), here, devices: answer.local?.devices }
  }

  /** Writes a variable; its value goes to the account and is kept nowhere here. */
  async write(folder: string, write: ProjectVariableWrite): Promise<ProjectVariablesView> {
    const problem = variableNameProblem(write.name) ?? variableValueProblem(write.value)
    if (problem) throw new Error(problem)
    const { account, repository } = await this.#ready(folder, write.scope)
    // Hidden from now on wherever this Mac records a session, before the account has it.
    await this.#options.values.saw(write.name, write.value)
    const put: VariablePut = { name: write.name, scope: write.scope, value: write.value }
    if (write.scope === "project") put.repository = repository
    if (write.scope === "thread") put.thread = write.thread
    if (!sameAccount(account, await this.#account())) throw new Error("The account changed. Check the project before saving.")
    await account.store.put(put)
    this.#forget(put.repository, put.thread)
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
    const account = await this.#account()
    if ("blocked" in account) throw new Error(account.blocked === "signed-out" ? "Sign in to Mako first." : "This account's plan doesn't include the cloud.")
    await this.#options.values.saw(put.name, put.value)
    if (!sameAccount(account, await this.#account())) throw new Error("The account changed. Check the project before saving.")
    await account.store.put(put)
    this.#forget(put.repository, put.thread)
  }

  async remove(folder: string, remove: ProjectVariableRemove): Promise<ProjectVariablesView> {
    const { account, repository } = await this.#ready(folder, remove.scope)
    const where: VariableWhere = {}
    if (remove.scope === "project") where.repository = repository
    if (remove.scope === "thread") where.thread = remove.thread
    await account.store.remove(remove.name, remove.scope, where)
    this.#forget(where.repository, where.thread)
    return this.view(folder)
  }

  /** Turns the project on (or off) for this Mac's own Threads of it. */
  async setHere(folder: string, on: boolean): Promise<ProjectVariablesView> {
    const project = await projectRoot(this.#options.git, folder)
    const repository = await this.#options.repositoryOf(project).catch(() => {
      throw new Error("This project has no GitHub repository, so the account keeps no variables for it.")
    })
    const account = await this.#account()
    if ("blocked" in account) throw new Error(account.blocked === "signed-out" ? "Sign in to Mako first." : "This account's plan doesn't include the cloud.")
    await account.store.here(repository, on)
    this.#forget(repository)
    return this.view(folder)
  }

  #forget(repository?: string, onlyThread?: string): void {
    // Apps never take Thread values. A personal change affects every app, a project change only its own.
    if (!onlyThread) {
      for (const read of this.#appReads) {
        if (!repository || read.repository === repository) this.#appReads.delete(read)
      }
    }
    for (const [thread, entry] of this.#taken) {
      if ((repository && entry.repository !== repository) || (onlyThread && thread !== onlyThread)) continue
      this.#taken.delete(thread)
      this.#options.values.hold(thread, {})
    }
  }

  /** An app can outlive its caller and be shared. Take only the device's personal and project grants, without a Thread. */
  async prepareApp(checkout: string, cwd: string, approved: () => Promise<boolean>): Promise<Record<string, string>> {
    const { git, repositoryOf, values } = this.#options
    const read: AppRead = {}
    this.#appReads.add(read)
    try {
      const scope = await this.#account()
      if ("blocked" in scope || !scope.device || !scope.account) return {}
      const current = async () => sameAccount(scope, await this.#account()) && this.#appReads.has(read)
      // A mirrored parent can point at any project. Require the process itself to be in the approved Git checkout,
      // even after setup or a change to a link, nested repository, or worktree-specific origin.
      const resolve = async () => {
        if (await realpath(cwd) !== cwd || await realpath(checkout) !== checkout) return
        const root = await git.output(cwd, ["rev-parse", "--show-toplevel"])
        if (!root || await realpath(root) !== checkout) return
        const repository = await repositoryOf(cwd)
        if (await recipeProjectKey(git, checkout) === recipeRepositoryKey(repository)) return repository
      }
      const repository = await resolve()
      read.repository = repository
      if (!repository || !await current()) return {}
      const listing = await withDeadline(scope.store.list(repository), TAKE_WAIT_MS)
      if (!listing?.local?.devices.includes(scope.device) || !await current()) return {}
      const taken = await withDeadline(scope.store.take(repository), TAKE_WAIT_MS)
      const names = new Set(listing.variables.filter((row) => row.scope !== "thread").map((row) => row.name))
      const entries = Object.entries(taken.variables).filter(([name, value]) =>
        names.has(name) && !variableNameProblem(onWindows() ? name.toUpperCase() : name) && !variableValueProblem(value))
      if (!entries.length || !await current()) return {}
      await values.remember(entries.map(([name, value]) => ({ name, value })))
      if (!await approved() || await resolve() !== repository || !await current()) return {}
      return Object.fromEntries(entries)
    } catch {
      // A missing origin, sign-out or refused lease leaves this launch without account values.
      return {}
    } finally {
      this.#appReads.delete(read)
    }
  }

  /** Git and the account may answer concurrent starts out of order. An older lookup cannot evict a newer one. */
  async prepare(checkout: string, thread: string): Promise<Record<string, string>> {
    const started = ++this.#sequence
    const { values, git, repositoryOf } = this.#options
    try {
      const scope = await this.#account()
      if ("blocked" in scope || !scope.device) return this.#clear(thread, started)
      const repository = await repositoryOf(await projectRoot(git, checkout))
      if (!sameAccount(scope, await this.#account())) return this.#clear(thread, started)
      const previous = this.#taken.get(thread)
      const same = previous && sameAccount(previous.scope, scope) && previous.repository === repository
      if (same && (previous.through === undefined || started <= previous.through)) {
        previous.latest = Math.max(previous.latest, started)
        await previous.ready
        return this.#taken.get(thread) === previous ? values.of(thread) : {}
      }
      if (previous && started < previous.latest) return {}
      const entry: LaunchRead = { scope, repository, ready: Promise.resolve(), latest: started, approved: false }
      this.#taken.set(thread, entry)
      entry.ready = this.#read(entry, thread, checkout, Boolean(same && previous.approved))
      await entry.ready
      return this.#taken.get(thread) === entry ? values.of(thread) : {}
    } catch {
      return this.#clear(thread, started)
    }
  }

  #clear(thread: string, started: number) {
    if ((this.#taken.get(thread)?.latest ?? 0) <= started) {
      this.#taken.delete(thread)
      this.#options.values.hold(thread, {})
    }
    return {}
  }

  async #read(entry: LaunchRead, thread: string, checkout: string, previouslyApproved: boolean): Promise<void> {
    const { scope, repository } = entry
    const { values, git, repositoryOf } = this.#options
    const current = () => this.#taken.get(thread) === entry
    // Close at the account reply, before Git and print persistence. An answer after a timeout cannot reopen it.
    const close = () => { entry.through ??= this.#sequence }
    try {
      // The account enforces device approval on every take. A previous success saves only the listing trip.
      const allowed = previouslyApproved || (scope.device && (await withDeadline(scope.store.list(repository), TAKE_WAIT_MS))?.local?.devices.includes(scope.device))
      if (!current()) return
      if (!allowed || !sameAccount(scope, await this.#account())) {
        if (current()) values.hold(thread, {})
        return
      }
      if (!current()) return
      const taken = await withDeadline(scope.store.take(repository, thread).finally(close), TAKE_WAIT_MS)
      if (!current()) return
      entry.approved = true
      const project = await projectRoot(git, checkout)
      const matches = await repositoryOf(project) === repository && sameAccount(scope, await this.#account())
      if (!current()) return
      values.hold(thread, matches ? taken.variables : {})
      await values.settled()
      if (current() && !sameAccount(scope, await this.#account())) {
        if (current()) values.hold(thread, {})
        return
      }
    } catch {
      if (current()) values.hold(thread, {})
      hostWarn("variables", "couldn't confirm this Thread's variables for its next process", { thread })
    } finally {
      close()
    }
  }

  /** The names an agent may know of: its project's and the person's own, with their scope, never a value. */
  async names(folder: string): Promise<Array<{ name: string; scope: VariableScope }>> {
    const view = await this.view(folder, "")
    return view.variables.filter((row) => !row.overridden && row.scope !== "thread").map(({ name, scope }) => ({ name, scope }))
  }

  async #ready(folder: string, scope: VariableScope): Promise<{ account: VariableAccount; repository: string | undefined }> {
    const project = await projectRoot(this.#options.git, folder)
    const repository = await this.#options.repositoryOf(project).catch(() => undefined)
    if (scope === "project" && !repository) throw new Error("This project has no GitHub repository, so it can only have your own variables.")
    const account = await this.#account()
    if ("blocked" in account) throw new Error(account.blocked === "signed-out" ? "Sign in to Mako first." : "This account's plan doesn't include the cloud.")
    return { account, repository }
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

const THREAD_APP_SCOPE = "Shared apps never receive Thread-only values."

/** What the agent hears of the names it asked for that are already set. */
function alreadyWords(already: readonly string[], here = true): string {
  if (already.length && !here) return localWords(`${namesWords(already)} ${already.length === 1 ? "is" : "are"} already set in the account. Access on this Mac is off. Don't request the same values again.`)
  return already.length ? `${namesWords(already)} ${already.length === 1 ? "is" : "are"} already set; read ${already.length === 1 ? "it" : "them"} as $NAME.` : ""
}

function askedWords(already: readonly string[], pending: readonly string[], here = true): string {
  const them = pending.length === 1 ? "it" : "them"
  return [alreadyWords(already, here), `Asked the person for ${namesWords(pending)}. Mako tells you when they provide ${them} or decline; go on with what doesn't need ${them}, or end your turn.`].filter(Boolean).join(" ")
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
    const view = await this.#deps.variables.view(where.cwd, where.thread ?? "")
    if (view.state === "signed-out" || view.state === "no-cloud") return localWords("The account keeps variables, and this Mac isn't signed in to one with the cloud, so nothing can be provided now.")
    if (view.state === "unavailable" || view.problem) return localWords("The account's variables can't be read from this Mac now; ask again later.")
    if (view.state === "no-repository") return "This folder has no GitHub repository, which the account keeps variables by, so it can't have any."
    const want = { scope: input.scope, ...(input.scope === "thread" && where.thread && { thread: where.thread }), ...(view.repository && { repository: view.repository }) }
    const set = new Set(view.variables.filter((row) => !row.overridden && (row.scope !== "thread" || row.thread === where.thread)).map((row) => row.name))
    const known = asked.filter((name) => set.has(name))
    const missing = asked.filter((name) => !set.has(name))
    if (!missing.length) return alreadyWords(known, view.here)
    const ask = this.#deps.ask(
      conversationId,
      { kind: "variables", names: missing, why: input.why.trim().slice(0, 300), cwd: view.project, ...want },
      (open) => open.kind === "variables" && open.scope === input.scope && open.cwd === view.project && open.repository === want.repository && open.thread === want.thread && sameNames(open.names, missing)
    )
    return askedWords(known, ask.want.kind === "variables" ? ask.want.names : missing, view.here)
  }

  /** A card may be answered on another device. Saving a value grants neither device access to the project. */
  async provided(conversationId: string, want: VariablesWant, askId: string): Promise<void> {
    const view = await this.#deps.variables.view(want.cwd, want.thread ?? "")
    if (view.problem || view.state !== "ready" || (want.repository && view.repository !== want.repository))
      throw new Error("Couldn’t verify the original project. Check the account and repository before continuing.")
    const set = new Set(view.variables.filter((row) => isAsked(row, want)).map((row) => row.name))
    const missing = want.names.filter((name) => !set.has(name))
    if (missing.length) throw new Error(`${namesWords(missing)} ${missing.length === 1 ? "has" : "have"} no value yet.`)
    const them = want.names.length === 1 ? "it" : "them"
    const shell = !view.here
      ? localWords("Access on this Mac is off.")
      : this.#deps.refresh?.(conversationId) === "next-message"
        ? `Your shell has ${them} from this message on.`
        : `Your shell gets ${them} when this Thread's harness next starts.`
    const apps = want.scope === "thread" ? THREAD_APP_SCOPE : view.here ? `Approved apps in this project can use ${them} on their next start.` : ""
    const reach = [shell, apps, view.here && `Read ${them} as $NAME and never print ${them}.`].filter(Boolean).join(" ")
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
const UNKNOWN_PLACEMENT = "Couldn’t verify the machine’s variables. Check again before requesting any values."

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
    const placed = await this.#placed().catch(() => undefined)
    if (!placed) return UNKNOWN_PLACEMENT
    const set = new Set(placed)
    const known = asked.filter((name) => set.has(name))
    const missing = asked.filter((name) => !set.has(name))
    if (!missing.length) return alreadyWords(known)
    const ask = this.#deps.ask(
      conversationId,
      { kind: "variables", names: missing, why: input.why.trim().slice(0, 300), scope: "project", cwd: where.cwd, repository, machine: true },
      (open) => open.kind === "variables" && open.machine === true && open.cwd === where.cwd && open.repository === repository && sameNames(open.names, missing)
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
          const names = await placedVariableNames().catch(() => undefined)
          if (!names) return text(UNKNOWN_PLACEMENT)
          return text(names.length ? `In this machine's environment for new shells: ${names.join(", ")}.` : "No variables are set for this Thread. Ask for what you need with request.")
        }
        const cwd = deps.cwd(conversationId())
        if (!cwd || !deps.variables) return text("This Mako keeps no project variables.")
        const thread = deps.thread(conversationId())
        const view = await deps.variables.view(cwd, thread ?? "")
        if (view.problem || view.state !== "ready") return text(localWords("The account's variables can't be read from this Mac now."))
        const effective = variablesInEffect(view.variables.filter((row) => row.scope !== "thread" || (thread && row.thread === thread)))
        const listed = [...effective.values()].map((row) => `${row.name} (${row.scope === "personal" ? "the person's own" : row.scope === "thread" ? "this Thread's" : "this project's"})`)
        if (!listed.length) return text("No variables are set for this project. Ask for what you need with request.")
        const reach = view.here ? "Your shell gets them when this Thread's harness next starts." : localWords("Access on this Mac is off.")
        return text(`${listed.join(", ")}. ${reach} ${THREAD_APP_SCOPE}`)
      } catch (error) {
        return text(`The variables couldn't be ${input.action === "request" ? "asked for" : "listed"}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  )
}

function text(words: string) {
  return { content: [{ type: "text" as const, text: words }] }
}
