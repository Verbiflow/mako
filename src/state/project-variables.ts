import { toast } from "sonner"
import type { VariablesProvide } from "@mako/host/contracts/agent-asks"
import { variableValueProblem, type ProjectVariableRemove, type ProjectVariablesView, type ProjectVariableWrite, type VariablePut, type VariableScope } from "@mako/host/contracts/project-variables"
import { getMako, hasBridge } from "@/lib/bridge"
import { acpStore } from "@/state/acp-state"
import { createHook, createStore } from "@/state/store"
import { threadTitle } from "@/state/thread-titles"

/**
 * Each project's environment variables, by the folder they were asked for (`mako:project-variables`): names, scopes,
 * who wrote each and when, never a value. A value typed here goes to the host once, in the call that writes it, and
 * nothing keeps it after: the field clears, and no answer brings it back.
 */
interface ProjectVariablesState {
  byFolder: Record<string, ProjectVariablesView>
  /** A change asked and not answered yet, by folder: what it is, so its control says so. */
  busy: Record<string, string>
  failed: Record<string, string>
  /** The last change's quiet word, by folder: what it reached, said once and let go. */
  said: Record<string, { name: string; words: string; at: number }>
}

export const projectVariablesStore = createStore<ProjectVariablesState>({ byFolder: {}, busy: {}, failed: {}, said: {} })
export const useProjectVariables = createHook(projectVariablesStore)

/** Writes one variable to the account: the desk's host (`mako:variables-put`), or a browser's own sign-in. */
export type VariablesWriter = (put: VariablePut) => Promise<void>

/** A browser's and the phone's writer (`setVariablesWriter`): the gateway, under their own sign-in. None on the desk. */
let browserWriter: VariablesWriter | undefined

/** The web app writes a card's values through the gateway itself, sealed in the account as a Mac's are. */
export function setVariablesWriter(writer: VariablesWriter | undefined): void {
  browserWriter = writer
}

function settled(folder: string, view: ProjectVariablesView | undefined, failure?: string) {
  projectVariablesStore.set((state) => {
    const busy = { ...state.busy }
    delete busy[folder]
    const failed = { ...state.failed }
    if (failure) failed[folder] = failure
    else delete failed[folder]
    return { byFolder: view ? { ...state.byFolder, [folder]: view } : state.byFolder, busy, failed }
  })
}

/** The host's own wrapping says which call; the person needs only what went wrong. */
function said(text: string): string {
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, "")
}

/** Reads the project's variables again; undefined where the host can't keep them. */
export async function readProjectVariables(folder: string): Promise<ProjectVariablesView | undefined> {
  // A browser has no Mac's folders to read; it writes a card's values through the gateway alone.
  if (!hasBridge() || browserWriter) return undefined
  try {
    const view = await getMako().projectVariables(folder)
    settled(folder, view)
    return view
  } catch (error) {
    settled(folder, undefined, said(error instanceof Error ? error.message : String(error)))
    return undefined
  }
}

async function change(folder: string, what: string, work: () => Promise<ProjectVariablesView>): Promise<ProjectVariablesView | undefined> {
  projectVariablesStore.set((state) => ({ busy: { ...state.busy, [folder]: what } }))
  try {
    const view = await work()
    settled(folder, view)
    return view
  } catch (error) {
    settled(folder, undefined, said(error instanceof Error ? error.message : String(error)))
    return undefined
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
async function follow(folder: string, write: ProjectVariableWrite, began: number) {
  const reached = (view: ProjectVariablesView | undefined) => view?.variables.find((row) => row.name === write.name && row.scope === write.scope && (write.scope !== "thread" || row.thread === write.thread))?.reach
  let reach = reached(projectVariablesStore.get().byFolder[folder])
  while (reach && reach.current < reach.threads && Date.now() - began < FOLLOW_MS) {
    await new Promise((done) => setTimeout(done, FOLLOW_EVERY_MS))
    reach = reached(await readProjectVariables(folder))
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

/** Writes a variable, new or replacing; its value isn't kept here past this call. */
export async function writeProjectVariable(folder: string, write: ProjectVariableWrite): Promise<boolean> {
  const began = Date.now()
  const view = await change(folder, `write:${write.scope}:${write.name}`, () => getMako().projectVariablesWrite(folder, write))
  if (!view) return false
  void follow(folder, { ...write, value: "" }, began)
  return true
}

export async function removeProjectVariable(folder: string, remove: ProjectVariableRemove): Promise<boolean> {
  const view = await change(folder, `remove:${remove.scope}:${remove.name}`, () => getMako().projectVariablesRemove(folder, remove))
  if (view) say(folder, remove.name, `${remove.name} deleted. Threads lose it from their next command.`)
  return view !== undefined
}

/** Turns the project on (or off) for this Mac's own Threads of it. */
export function setProjectVariablesHere(folder: string, on: boolean) {
  return change(folder, on ? "here-on" : "here-off", () => getMako().projectVariablesHere(folder, on))
}

/** The project's Threads this window knows, for a Thread's own variable: by ID, with the name the person sees. */
export function projectThreads(root: string): Array<{ id: string; title: string }> {
  const name = root.split("/").filter(Boolean).at(-1)
  const seen = new Map<string, string>()
  for (const conversation of Object.values(acpStore.get().conversations)) {
    const id = "threadId" in conversation ? conversation.threadId : undefined
    if (!id || seen.has(id)) continue
    const inProject = conversation.cwd === root || conversation.cwd.startsWith(`${root}/`) || conversation.cwd.split("/").filter(Boolean).at(-1) === name
    if (!inProject) continue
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
  if (provide.server) return hasBridge() && !browserWriter
  return Boolean(browserWriter ? putTarget(provide) : hasBridge())
}

/**
 * Values an agent asked for (`variables` ask), typed on its card: each written to the account by the repository or
 * Thread the ask names, sealed there as Settings' are, then, on a Mac, its Threads of the project turned on to them if
 * they weren't (the host does it too as it allows, for a card answered elsewhere). True once every one landed; the card
 * answers the ask only then. A value isn't kept past its call.
 */
export async function provideVariables(provide: VariablesProvide, values: Readonly<Record<string, string>>): Promise<boolean> {
  if (provide.server) return provideServerValues(provide.server, provide, values)
  const target = putTarget(provide)
  const writer = browserWriter ?? (target && hasBridge() ? (put: VariablePut) => getMako().variablesPut(put) : undefined)
  if (target && writer) {
    try {
      for (const name of provide.names) {
        const value = values[name]
        if (!value) return false
        await writer({ name, scope: provide.scope, value, ...target })
      }
    } catch (error) {
      toast.error("Mako couldn't save that", { description: said(error instanceof Error ? error.message : "The account didn't take it. Try again.") })
      return false
    }
    if (browserWriter || provide.machine) return true
    const view = await readProjectVariables(provide.cwd)
    if (view?.here === false && !(await setProjectVariablesHere(provide.cwd, true))) return failedToast(provide.cwd)
    return true
  }
  const folder = provide.cwd
  for (const name of provide.names) {
    const value = values[name]
    if (!value) return false
    if (!(await writeProjectVariable(folder, { name, scope: provide.scope, value, ...(provide.thread && { thread: provide.thread }) }))) return failedToast(folder)
  }
  if (projectVariablesStore.get().byFolder[folder]?.here === false && !(await setProjectVariablesHere(folder, true))) return failedToast(folder)
  return true
}

/** Provide is ready once every name has a value Settings would take. */
export function variablesReady(names: readonly string[], values: Readonly<Record<string, string>>): boolean {
  return names.every((name) => Boolean(values[name]) && variableValueProblem(values[name]!) === undefined)
}

/**
 * A `variables` card's answer, wherever it's drawn: Provide writes every value first and allows only once they all
 * landed; Not now declines and writes nothing. True once the answer landed; the card is answerable again otherwise.
 */
export async function answerVariables(provide: VariablesProvide, values: Readonly<Record<string, string>>, allow: boolean, onAnswer: (allow: boolean) => Promise<boolean>): Promise<boolean> {
  return allow ? (await provideVariables(provide, values)) && (await onAnswer(true)) : await onAnswer(false)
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

function failedToast(folder: string): false {
  toast.error("Mako couldn't save that", { description: projectVariablesStore.get().failed[folder] ?? "The account didn't take it. Try again." })
  return false
}
