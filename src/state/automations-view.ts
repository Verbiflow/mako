import type { AutomationDefinitionInput } from "@mako/host/contracts/automations"
import { automations, automationsStore, automationView } from "@/state/automations"
import { automationsPane, inboxViewStore } from "@/state/inbox-view"
import { setPref } from "@/state/prefs"
import { createHook, createStore } from "@/state/store"
import { personNow, type Origin } from "@/state/screen-origin"
import { stage } from "@/state/stage"
import { viewer } from "@/state/viewer"

/**
 * Where Automations stands while it covers the conversation: the list (with its filter and search), one automation
 * (its runs and proposals), the starting points for a new one, or the editor. Each is a page of the one pane; Escape
 * goes back a page, and from the list back to the conversation.
 */
/** `apex:<handle>`: the automations whose runs go to that Apex (`to`). */
export type AutomationsFilter = "all" | "scheduled" | "needs" | "paused" | `apex:${string}`

/** Where an editor's definition came from, which its heading says. */
type DraftSource = "blank" | "template" | "thread" | "duplicate" | "existing"

export type AutomationsRoute =
  | { kind: "list" }
  | { kind: "detail"; project: string; id: string }
  | { kind: "new"; project?: string }
  | { kind: "edit"; project: string; id?: string; seed: Partial<AutomationDefinitionInput>; source: DraftSource; from?: string }

interface AutomationsViewState {
  route: AutomationsRoute
  filter: AutomationsFilter
  query: string
  /** The row the keyboard was on, so coming back to the list lands there. */
  focused?: string
  /** Rows checked (`x`) for turning on or off together. */
  checked: readonly string[]
  /** The row whose pending proposals are open under it, by Review proposal or Enter on a proposed one. */
  reviewing?: string
  /** The Templates section, opened or folded by the person; unset, it's folded once there are automations. */
  templatesOpen?: boolean
}

export const automationsViewStore = createStore<AutomationsViewState>({ route: { kind: "list" }, filter: "all", query: "", checked: [] })
export const useAutomationsView = createHook(automationsViewStore)

export function rowKey(project: string, id: string): string {
  return `${project}#${id}`
}

/**
 * Automations over the conversation, on `route` (the list by default), read fresh. As `by`'s: opened late, once the
 * person opened something since, it's the window's, so what they opened (an ask held for its listing) still stands.
 */
export function openAutomations(by: Origin, route: AutomationsRoute = { kind: "list" }): void {
  by.apply(() => {
    viewer.showAgent(by)
    stage.showChat()
    automationsViewStore.set({ route })
    automationsPane.open()
  })
  void automations.load(true)
  // What failed until now is read: the Inbox stops counting it.
  setPref("automationsSeenAt", Date.now())
}

export function closeAutomations(): void {
  automationsPane.close()
}

export function toggleAutomations(): void {
  if (inboxViewStore.get().automations) closeAutomations()
  else openAutomations(personNow())
}

export function goAutomations(route: AutomationsRoute): void {
  automationsViewStore.set({ route })
}

/** One automation's page. */
export function showAutomation(by: Origin, project: string, id: string): void {
  automationsViewStore.set({ focused: rowKey(project, id) })
  openAutomations(by, { kind: "detail", project, id })
}

/** The editor on an automation as it stands. */
export function editAutomation(project: string, id: string): void {
  const view = automationView(automationsStore.get(), project, id)
  if (!view) return
  const route: AutomationsRoute = { kind: "edit", project, id, seed: view.definition, source: "existing" }
  if (inboxViewStore.get().automations) goAutomations(route)
  else openAutomations(personNow(), route)
}

/** The editor on a copy, named and keyed as a copy, off. */
export function duplicateAutomation(project: string, id: string): void {
  const view = automationView(automationsStore.get(), project, id)
  if (!view) return
  goAutomations({ kind: "edit", project, seed: { ...view.definition, id: `${view.definition.id}-copy`.slice(0, 80), name: `${view.definition.name} copy`.slice(0, 120) }, source: "duplicate", from: view.definition.name })
}

/** "Make this an automation": the editor on what the Thread's first prompt and start make. */
export async function automationFromThread(conversationId: string, title?: string): Promise<void> {
  // The draft is read from the Thread's host, seconds away on a slow link: its editor opens as the window's once
  // something was asked since, such as an ask held for its listing, which still opens.
  const by = personNow()
  const draft = await automations.draft(conversationId)
  if (!draft) return
  openAutomations(by, { kind: "edit", project: draft.project, seed: draft.definition, source: "thread", ...(title && { from: title }) })
}

/** Back a page: the editor to where it was opened from, a page to the list, the list to the conversation. */
export function automationsBack(): void {
  const { route } = automationsViewStore.get()
  if (route.kind === "edit" && route.id) return goAutomations({ kind: "detail", project: route.project, id: route.id })
  if (route.kind === "edit" && route.source !== "thread") return goAutomations({ kind: "new", project: route.project })
  if (route.kind !== "list") return goAutomations({ kind: "list" })
  closeAutomations()
}
