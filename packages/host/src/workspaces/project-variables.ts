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
import type { ProjectVariableOwner, ProjectVariableRemove, ProjectVariableRow, ProjectVariableTarget, ProjectVariablesView, ProjectVariableWrite } from "../contracts/project-variables.js"
import { cloudProjectOf } from "../contracts/cloud-access.js"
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

export interface VariablesStore {
  accountId?(): string | undefined
  list(repository: string | undefined, thread?: string): Promise<VariablesAnswer | undefined>
  put(put: VariablePut, owner?: ProjectVariableOwner): Promise<VariableListing>
  remove(name: string, scope: VariableScope, where: VariableWhere): Promise<boolean>
  here(repository: string, on: boolean): Promise<string[]>
  take(repository: string, thread?: string): Promise<VariablesTaken>
}

type VariableSource = {
  variables?: VariablesStore
  id(): Promise<string | undefined>
  deviceId(): Promise<string | undefined>
}

type VariableAccount = { store: VariablesStore; device: string; account?: string }

function sameAccount(left: VariableAccount, right: VariableAccount | undefined): boolean {
  return right !== undefined && left.store === right.store && left.device === right.device && left.account === right.account
}

/** Only concurrent discovery shares work. Authorization and values belong to the individual launch. */
function discovery<T>() {
  const pending = new Map<string, { scope: VariableAccount; result: Promise<T> }>()
  return (key: string, scope: VariableAccount, start: () => Promise<T>) => {
    const existing = pending.get(key)
    if (existing && sameAccount(existing.scope, scope)) return existing.result
    const result = start().finally(() => {
      if (pending.get(key)?.result === result) pending.delete(key)
    })
    pending.set(key, { scope, result })
    return result
  }
}

export type ProjectVariablesOptions = {
  git: Git
  /** What this host holds of the values: each Thread's, for its processes and to hide them in what's recorded. */
  values: VariableValues
  /** The signed-in device and its account store. */
  account(): Promise<VariableAccount | undefined>
  /** The project's GitHub repository, which the account knows it by; throws for a folder it can't. */
  repositoryOf(folder: string): Promise<string>
}

/** How long a start waits for an answer before proceeding without account variables. */
const TAKE_WAIT_MS = 3_000

/** Personal changes can cancel an app read even while Git is still resolving its repository. */
type AppRead = { project?: string }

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
  readonly #repositories = discovery<string>()
  readonly #listings = discovery<VariablesAnswer | undefined>()
  #sequence = 0
  #listing = 0
  #unsupported?: VariableAccount

  constructor(options: ProjectVariablesOptions) {
    this.#options = options
  }

  /** Project access belongs to the signed-in device. Only hosted resources require a cloud machine. */
  static async deviceAccount(source: VariableSource | undefined): Promise<VariableAccount | undefined> {
    if (!source?.variables) return
    const [account, device] = await Promise.all([source.id(), source.deviceId()]).catch(() => [])
    if (account && device) return { store: source.variables, account, device }
  }

  /** One store can outlive the signed-in account. Bind a read to its current identity. */
  async #account() {
    const scope = await this.#options.account()
    if (!scope?.store.accountId) return scope
    const account = scope.store.accountId()
    if (!account || (scope.account && account !== scope.account)) return
    return { ...scope, account }
  }

  /** Only a missing endpoint disables launch lookups. Settings always checks again, even after a rollout. */
  async #list(scope: VariableAccount, repository: string | undefined, thread?: string) {
    const request = ++this.#listing
    const listing = scope.store.list(repository, thread)
    const answer = await (thread === undefined ? withDeadline(listing, TAKE_WAIT_MS) : listing)
    // A delayed missing response cannot override a newer successful listing.
    if (request === this.#listing) this.#unsupported = answer === undefined ? scope : undefined
    return answer
  }

  /** Agents and apps can share discovery of names and device access. Each takes its own values. */
  #launchListing(scope: VariableAccount, repository: string) {
    if (sameAccount(scope, this.#unsupported)) return
    return this.#listings(cloudProjectOf(repository), scope, async () => {
      try {
        return await this.#list(scope, repository)
      } catch {
        hostWarn("variables", "couldn't check this project's device access")
        return undefined
      }
    })
  }

  /** The project's variables (the person's, the project's and its Threads'), never a value. */
  async view(folder: string, thread = "*"): Promise<ProjectVariablesView> {
    const account = await this.#account()
    const project = await projectRoot(this.#options.git, folder)
    const repository = await this.#options.repositoryOf(project).catch(() => null)
    const base: ProjectVariablesView = { project, repository, state: "ready", variables: [], here: false }
    if (!account) return { ...base, state: "signed-out" }
    if (!sameAccount(account, await this.#account())) return { ...base, problem: "The account changed. Check again." }
    if (!repository) return { ...base, state: "no-repository" }
    if (account.account) base.target = { account: account.account, device: account.device, repository }
    let answer: VariablesAnswer | undefined
    try {
      answer = await this.#list(account, repository, thread)
    } catch {
      return { ...base, problem: "Couldn’t check variables. Reconnect and try again." }
    }
    if (!answer) return { ...base, state: "unavailable" }
    if (await this.#options.repositoryOf(project).catch(() => undefined) !== repository || !sameAccount(account, await this.#account()))
      return { ...base, problem: "The project or account changed. Check again." }
    const here = answer.local?.devices.includes(account.device) ?? false
    if (!here) this.#forget(repository)
    return { ...base, variables: rows(answer.variables), here, devices: answer.local?.devices }
  }

  /** Writes a variable; its value goes to the account and is kept nowhere here. */
  async write(folder: string, write: ProjectVariableWrite, target?: ProjectVariableTarget): Promise<ProjectVariablesView> {
    const problem = variableNameProblem(write.name) ?? variableValueProblem(write.value)
    if (problem) throw new Error(problem)
    const { account, repository } = await this.#ready(folder, write.scope, target)
    const put: VariablePut = { name: write.name, scope: write.scope, value: write.value }
    if (write.scope === "project") put.repository = repository
    if (write.scope === "thread") put.thread = write.thread
    await this.#save(account, put)
    return this.view(folder)
  }

  /**
   * Writes a variable an agent asked for, from its card, by the repository or Thread the ask named rather than a folder
   * here: a cloud Thread's card names its machine's folder, which this Mac doesn't have. As `write`, the value goes to
   * the account and is kept nowhere here.
   */
  async put(put: VariablePut, owner: ProjectVariableOwner): Promise<void> {
    const problem = variableNameProblem(put.name) ?? variableValueProblem(put.value)
    if (problem) throw new Error(problem)
    if (put.scope === "project" && !put.repository) throw new Error("A project's variable names its repository.")
    if (put.scope === "thread" && !put.thread) throw new Error("A Thread's variable names its Thread.")
    const account = await this.#account()
    if (!account) throw new Error("Sign in to Mako first.")
    if (owner.account !== account.account || owner.device !== account.device) throw new Error("The account changed. Check the project before saving.")
    await this.#save(account, put)
  }

  async #save(account: VariableAccount, put: VariablePut) {
    // Record the redaction print before the account receives anything.
    await this.#options.values.saw(put.name, put.value)
    if (!sameAccount(account, await this.#account())) throw new Error("The account changed. Check the project before saving.")
    await account.store.put(put, account.account ? { account: account.account, device: account.device } : undefined)
    this.#forget(put.repository, put.thread)
    if (!sameAccount(account, await this.#account())) throw new Error("The account changed. Check Environment before saving again.")
  }

  async remove(folder: string, remove: ProjectVariableRemove, target?: ProjectVariableTarget): Promise<ProjectVariablesView> {
    const { account, repository } = await this.#ready(folder, remove.scope, target)
    const where: VariableWhere = {}
    if (remove.scope === "project") where.repository = repository
    if (remove.scope === "thread") where.thread = remove.thread
    await account.store.remove(remove.name, remove.scope, where)
    this.#forget(where.repository, where.thread)
    return this.view(folder)
  }

  /** Turns the project on (or off) for this Mac's own Threads of it. */
  async setHere(folder: string, on: boolean, target?: ProjectVariableTarget): Promise<ProjectVariablesView> {
    const { account, repository } = await this.#ready(folder, "project", target)
    await account.store.here(repository!, on)
    this.#forget(repository)
    return this.view(folder)
  }

  #forget(repository?: string, onlyThread?: string): void {
    const key = repository && cloudProjectOf(repository)
    // Apps never take Thread values. A personal change affects every app, a project change only its own.
    if (!onlyThread) {
      for (const read of this.#appReads) {
        if (!key || read.project === key) this.#appReads.delete(read)
      }
    }
    for (const [thread, entry] of this.#taken) {
      if ((key && cloudProjectOf(entry.repository) !== key) || (onlyThread && thread !== onlyThread)) continue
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
      if (!scope?.account || !scope.device || sameAccount(scope, this.#unsupported)) return {}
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
      if (!repository) return {}
      read.project = cloudProjectOf(repository)
      if (!await current()) return {}
      const listing = await this.#launchListing(scope, repository)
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
      if (!scope || sameAccount(scope, this.#unsupported)) return this.#clear(thread, started)
      const repository = await this.#repositories(checkout, scope, async () => repositoryOf(await projectRoot(git, checkout)))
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
      const allowed = previouslyApproved || (await this.#launchListing(scope, repository))?.local?.devices.includes(scope.device)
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

  async #ready(folder: string, scope: VariableScope, target?: ProjectVariableTarget) {
    const account = await this.#account()
    if (!account) throw new Error("Sign in to Mako first.")
    const project = await projectRoot(this.#options.git, folder)
    const repository = await this.#options.repositoryOf(project).catch(() => undefined)
    if (scope === "project" && !repository) throw new Error("Open a GitHub repository to manage project variables.")
    if ((target && (target.account !== account.account || target.device !== account.device || target.repository !== (repository ?? null))) ||
        !sameAccount(account, await this.#account())) throw new Error("The account or project changed. Check the project again.")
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
    if (view.state === "signed-out") return localWords("This Mac isn’t signed in to Mako, so the account can’t provide variables now.")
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
  methods.handle("mako:project-variables-write", (folder: string, write: ProjectVariableWrite, target?: ProjectVariableTarget): Promise<ProjectVariablesView> => variables?.write(folder, WriteSchema.parse(write), target) ?? unavailable())
  methods.handle("mako:variables-put", (put: VariablePut, owner: ProjectVariableOwner): Promise<void> => variables?.put(PutSchema.parse(put), owner) ?? unavailable())
  methods.handle("mako:project-variables-remove", (folder: string, remove: ProjectVariableRemove, target?: ProjectVariableTarget): Promise<ProjectVariablesView> => variables?.remove(folder, RemoveSchema.parse(remove), target) ?? unavailable())
  methods.handle("mako:project-variables-here", (folder: string, on: boolean, target?: ProjectVariableTarget): Promise<ProjectVariablesView> => variables?.setHere(folder, on === true, target) ?? unavailable())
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
        "List available variable names or request a missing key, token or password. Look for it yourself first in the environment, this list, permitted .env files and config, signed-in CLIs and the keychain. Never print values, including gh auth token output, or put them in files, commits or replies. Request only when none has it, never in chat. Supply names and why for the secure card. Use $NAME.",
      inputSchema: z.object({
        action: z.enum(["list", "request"]).optional().describe("list (the default) or request: the person types each value on a secure card; you never see it, and Mako tells you once it's provided or declined."),
        names: z.array(z.string().max(64)).max(VARIABLES_ASKED_MAX).optional().describe(`request: the names, up to ${VARIABLES_ASKED_MAX}.`),
        why: z.string().max(300).optional().describe("request: one sentence the person reads, what it's for."),
        scope: z.enum(["project", "thread"]).optional().describe(deps.onMachine ? "Cloud requests apply to the project, even if you specify thread. Confirm that scope before requesting." : "request: project (every Thread of it, the default) or thread (this Thread only)."),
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
