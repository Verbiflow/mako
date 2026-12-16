import { pathInside } from "@mako/host/contracts/worktree-paths"
import { worktreesStore } from "@/state/worktrees"
import { toast } from "sonner"
import type { VariablesProvide } from "@mako/host/contracts/agent-asks"
import { variableValueProblem, type ProjectVariableRemove, type ProjectVariableTarget, type ProjectVariablesView, type ProjectVariableWrite, type VariablePut, type VariableScope } from "@mako/host/contracts/project-variables"
import { getMako, hasBridge } from "@/lib/bridge"
import { cloudAccountStore } from "@/state/cloud-account"
import { acpStore } from "@/state/acp-state"
import { createHook, createStore } from "@/state/store"
import { threadTitle } from "@/state/thread-titles"

/**
 * Each project's environment variables, by the folder they were asked for (`mako:project-variables`): names, scopes,
 * who wrote each and when, never a value. A value typed here goes to the host once, in the call that writes it, and
 * nothing keeps it after: the field clears, and no answer brings it back.
 */
interface ProjectVariablesState {
  session: number
  byFolder: Record<string, ProjectVariablesView>
  /** A change asked and not answered yet, by folder: what it is, so its control says so. */
  busy: Record<string, string>
  failed: Record<string, string>
  /** The last change's quiet word, by folder: what it reached, said once and let go. */
  said: Record<string, { name: string; words: string; at: number }>
}

export const projectVariablesStore = createStore<ProjectVariablesState>({ session: 0, byFolder: {}, busy: {}, failed: {}, said: {} })
export const useProjectVariables = createHook(projectVariablesStore)

/** Writes one variable to the account: the desk's host (`mako:variables-put`), or a browser's own sign-in. */
export type VariablesWriter = (put: VariablePut, current: () => boolean) => Promise<void>

/** Undefined on the desk. A signed-out browser (null) must never fall back to its remote bridge. */
let browserWriter: VariablesWriter | null | undefined

/** The web app writes a card's values through the gateway itself, sealed in the account as a Mac's are. */
export function setVariablesWriter(writer: VariablesWriter | undefined) {
  if (browserWriter !== writer) {
    browserWriter = writer
    newSession()
  }
  return () => {
    if (writer && browserWriter === writer) {
      browserWriter = null
      newSession()
    }
  }
}

function settled(folder: string, view: ProjectVariablesView | undefined, failure?: string) {
  projectVariablesStore.set((state) => {
    const busy = { ...state.busy }
    delete busy[folder]
    const failed = { ...state.failed }
    if (failure) failed[folder] = failure
    else delete failed[folder]
    const byFolder = { ...state.byFolder }
    if (view) byFolder[folder] = view
    else delete byFolder[folder]
    return { byFolder, busy, failed }
  })
}

/** The host's own wrapping says which call; the person needs only what went wrong. */
function said(text: string): string {
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, "")
}

const pending = new Map<string, symbol>()

function deskSignIn() {
  const { account, busy } = cloudAccountStore.get()
  return busy === "sign-out" ? undefined : account?.state
}

function owner() {
  const state = deskSignIn()
  return state?.status === "signed-in" ? JSON.stringify([state.account.id, state.device.id]) : state?.status
}

function belongsHere(target?: ProjectVariableTarget) {
  return !target || currentOwner === JSON.stringify([target.account, target.device])
}

let currentOwner = owner()
cloudAccountStore.subscribe(() => {
  const next = owner()
  if (next === currentOwner) return
  currentOwner = next
  newSession()
})

function newSession() {
  pending.clear()
  projectVariablesStore.set(({ session }) => ({ session: session + 1, byFolder: {}, busy: {}, failed: {}, said: {} }))
}

/** Reads the project's variables again. Browsers only write cards through their own sign-in. */
export async function readProjectVariables(folder: string): Promise<ProjectVariablesView | undefined> {
  if (!hasBridge() || browserWriter !== undefined) return undefined
  return request(folder, () => getMako().projectVariables(folder))
}

/** A newer read, mutation or account change supersedes any response still on its way. */
async function request(folder: string, work: () => Promise<ProjectVariablesView>, what?: string, target?: ProjectVariableTarget) {
  if (projectVariablesStore.get().busy[folder] || !belongsHere(target)) return
  const token = Symbol()
  pending.set(folder, token)
  if (what) projectVariablesStore.set((state) => ({ busy: { ...state.busy, [folder]: what } }))
  try {
    const answer = await work()
    if (pending.get(folder) !== token) return
    if (!belongsHere(answer.target)) {
      settled(folder, undefined, "The account changed. Check the project again.")
      return
    }
    // A wildcard listing includes every Thread on the account. Keep only the Threads of this checkout.
    const threads = answer.variables.some((row) => row.scope === "thread") ? new Set(projectThreads(folder).map(({ id }) => id)) : undefined
    const view = threads ? { ...answer, variables: answer.variables.filter((row) => row.scope !== "thread" || (row.thread && threads.has(row.thread))) } : answer
    settled(folder, view)
    return view
  } catch (error) {
    if (pending.get(folder) === token) settled(folder, undefined, said(error instanceof Error ? error.message : String(error)))
    return undefined
  } finally {
    if (pending.get(folder) === token) pending.delete(folder)
  }
}

/** How long a write is followed for its reach: each running Thread takes a new value within seconds. */
const FOLLOW_MS = 20_000
const FOLLOW_EVERY_MS = 1_000

function say(folder: string, name: string, words: string) {
  projectVariablesStore.set((state) => ({ said: { ...state.said, [folder]: { name, words, at: Date.now() } } }))
}

/**
 * After a write, the quiet word for it: the running Threads the new value reached, read again each second until every
 * one that holds the variable holds the new value, or there are none to wait for.
 */
async function follow(folder: string, write: ProjectVariableWrite, began: number, session: number) {
  const reached = (view: ProjectVariablesView | undefined) => view?.variables.find((row) => row.name === write.name && row.scope === write.scope && (write.scope !== "thread" || row.thread === write.thread))?.reach
  let reach = reached(projectVariablesStore.get().byFolder[folder])
  while (reach && reach.current < reach.threads && Date.now() - began < FOLLOW_MS) {
    await new Promise((done) => setTimeout(done, FOLLOW_EVERY_MS))
    if (session !== projectVariablesStore.get().session) return
    reach = reached(await readProjectVariables(folder))
    if (session !== projectVariablesStore.get().session) return
  }
  const seconds = Math.max(1, Math.round((Date.now() - began) / 1000))
  if (!reach?.threads) say(folder, write.name, "Saved. Each Thread gets it as it starts.")
  else if (reach.current >= reach.threads) say(folder, write.name, `In ${reach.threads === 1 ? "the running Thread" : reach.threads === 2 ? "both running Threads" : `all ${reach.threads} running Threads`} within ${seconds} s.`)
  else say(folder, write.name, `Saved. ${reach.current} of ${reach.threads} running Threads have it so far; the rest get it as they wake.`)
}

/** A variable's name as it's typed into Add: written as a shell names it, "sentry dsn" as `SENTRY_DSN`. */
export function typedVariableName(text: string): string {
  return text.toUpperCase().replace(/[^A-Z0-9_]/g, "_")
}

/** What Delete asks, once, before a variable goes: who loses it. */
export function deleteQuestion(row: { name: string; scope: VariableScope }): string {
  const who = row.scope === "personal" ? "Every Thread of yours" : row.scope === "project" ? "This project’s Threads" : "Its Thread"
  return `Delete ${row.name}? ${who} lose${row.scope === "thread" ? "s" : ""} it from the next command.`
}

function inProject(folder: string, change: ProjectVariableRemove): boolean {
  return change.scope !== "thread" || projectThreads(folder).some(({ id }) => id === change.thread)
}

/** Writes a variable, new or replacing; its value isn't kept here past this call. */
export async function writeProjectVariable(folder: string, write: ProjectVariableWrite, target?: ProjectVariableTarget): Promise<boolean> {
  if (!inProject(folder, write)) return false
  const began = Date.now()
  const { session } = projectVariablesStore.get()
  const view = await request(folder, () => getMako().projectVariablesWrite(folder, write, target), `write:${write.scope}:${write.name}`, target)
  if (!view || session !== projectVariablesStore.get().session) return false
  void follow(folder, { ...write, value: "" }, began, session)
  return true
}

export async function removeProjectVariable(folder: string, remove: ProjectVariableRemove, target?: ProjectVariableTarget): Promise<boolean> {
  if (!inProject(folder, remove)) return false
  const { session } = projectVariablesStore.get()
  const view = await request(folder, () => getMako().projectVariablesRemove(folder, remove, target), `remove:${remove.scope}:${remove.name}`, target)
  if (session !== projectVariablesStore.get().session) return false
  if (view) say(folder, remove.name, `${remove.name} deleted. Threads lose it from their next command.`)
  return view !== undefined
}

/** Turns the project on (or off) for this Mac's own Threads of it. */
export function setProjectVariablesHere(folder: string, on: boolean, target?: ProjectVariableTarget) {
  return request(folder, () => getMako().projectVariablesHere(folder, on, target), on ? "here-on" : "here-off", target)
}

/** The project's Threads this window knows, for a Thread's own variable: by ID, with the name the person sees. */
export function projectThreads(root: string): Array<{ id: string; title: string }> {
  const { folderMap } = worktreesStore.get()
  const seen = new Map<string, string>()
  for (const conversation of Object.values(acpStore.get().conversations)) {
    const id = "threadId" in conversation ? conversation.threadId : undefined
    if (!id || seen.has(id) || conversation.elsewhere) continue
    if (!pathInside(root, folderMap(conversation.cwd) ?? conversation.cwd)) continue
    seen.set(id, threadTitle(id) ?? conversation.threadTitle ?? conversation.title ?? "Untitled Thread")
  }
  return [...seen].map(([id, title]) => ({ id, title })).sort((left, right) => left.title.localeCompare(right.title))
}

/** Where an ask's values go in the account: its repository, or its Thread; undefined for an ask from an older host. */
function putTarget(provide: VariablesProvide): Pick<VariablePut, "repository" | "thread"> | undefined {
  if (provide.scope === "thread") return provide.thread ? { thread: provide.thread } : undefined
  return provide.repository ? { repository: provide.repository } : undefined
}

/** Whether a card here can take the ask's values: an MCP server's stay on the Mac that runs it, and a browser needs the ask's repository. */
export function canProvideHere(provide: VariablesProvide): boolean {
  if (browserWriter === undefined) return hasBridge()
  return Boolean(browserWriter && !provide.server && putTarget(provide))
}

/** The browser owns its sign-in. On the desk the host checks the identity shown when the person answered. */
async function cardWriter(provide: VariablesProvide, target: ReturnType<typeof putTarget>): Promise<VariablesWriter | undefined> {
  if (browserWriter !== undefined) return target && browserWriter ? browserWriter : undefined
  const state = deskSignIn()
  if (!hasBridge() || state?.status !== "signed-in") return
  const owner = { account: state.account.id, device: state.device.id }
  if (target) return (put) => getMako().variablesPut(put, owner)
  // Older project requests gave only a folder. Pin the same checkout for every field.
  if (provide.scope !== "project" || provide.machine) return
  const view = await readProjectVariables(provide.cwd)
  if (!view?.repository || view.problem || view.state !== "ready") return
  const expected = { ...owner, repository: view.repository }
  return async (put) => {
    if (!await writeProjectVariable(provide.cwd, put, expected)) throw new Error("Check Environment before saving again.")
  }
}

/** Provide is ready once every name has a value Settings would take. */
export function variablesReady(names: readonly string[], values: Readonly<Record<string, string>>): boolean {
  return names.every((name) => Boolean(values[name]) && variableValueProblem(values[name]!) === undefined)
}

/**
 * A `variables` card's answer, wherever it's drawn: Provide writes every value first and allows only once they all
 * landed; Not now declines and writes nothing. True once the answer landed; the card is answerable again otherwise.
 */
export async function answerVariables(provide: VariablesProvide, values: Readonly<Record<string, string>>, allow: boolean, onAnswer: (allow: boolean) => Promise<boolean>, active = () => true): Promise<boolean> {
  if (!active()) return false
  if (!allow) return onAnswer(false)
  if (provide.server) return await provideServerValues(provide.server, provide, values) && active() && onAnswer(true)
  if (!variablesReady(provide.names, values)) return false
  const { session } = projectVariablesStore.get()
  const current = () => session === projectVariablesStore.get().session && active()
  const target = putTarget(provide)
  const writer = await cardWriter(provide, target)
  if (!writer) {
    if (current()) toast.error("Check your sign-in and project in Environment before saving.")
    return false
  }
  try {
    for (const name of provide.names) {
      if (!current()) return false
      await writer({ name, scope: provide.scope, value: values[name]!, ...target }, current)
    }
  } catch {
    if (current()) toast.error("Check which values were saved in Environment before trying again.")
    return false
  }
  return current() && onAnswer(true)
}

/** A server's Sign in card's answer: the person's sign-in first, then the allow; Not now declines. */
export async function answerSignIn(provide: VariablesProvide, signIn: boolean, onAnswer: (allow: boolean) => Promise<boolean>): Promise<boolean> {
  return signIn ? (await signInServer(provide)) && (await onAnswer(true)) : await onAnswer(false)
}

/**
 * The person's Sign in to an MCP server (`VariablesProvide.signIn`): their default browser opens on its authorization
 * page, and this answers once the sign-in finished there. True once it did; the card answers the ask only then.
 */
export async function signInServer(provide: VariablesProvide): Promise<boolean> {
  if (!provide.server) return false
  try {
    const result = await getMako().signInMcpServer(provide.server, provide.scope === "thread" ? provide.thread : undefined)
    if (!result.signedIn) toast.error(`${provide.server} isn't signed in`, { description: result.why ?? "Try again." })
    return result.signedIn
  } catch (error) {
    toast.error(`${provide.server} isn't signed in`, { description: error instanceof Error ? error.message : "Try again." })
    return false
  }
}

/** An MCP server's values (`VariablesProvide.server`): each kept by Mako for that server alone, not the project's. */
async function provideServerValues(server: string, provide: VariablesProvide, values: Readonly<Record<string, string>>): Promise<boolean> {
  try {
    for (const name of provide.names) {
      const value = values[name]
      if (!value) return false
      await getMako().provideMcpSecret(server, name, value, provide.scope === "thread" ? provide.thread : undefined)
    }
    return true
  } catch (error) {
    toast.error("Mako couldn't save that", { description: error instanceof Error ? error.message : "Try again." })
    return false
  }
}
