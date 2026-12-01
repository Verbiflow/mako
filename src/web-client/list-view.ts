import { createHook, createStore } from "@/state/store"

/** How the list is organised, as the desk's rail's view menu does it: Apexes on top, by project, or newest first. */
export type ListView = "apexes" | "project" | "recent"
export const LIST_VIEWS: readonly ListView[] = ["apexes", "project", "recent"]
export const LIST_VIEW_WORDS = { apexes: "Apexes", project: "Projects", recent: "Recent" } satisfies Record<ListView, string>
const LIST_VIEW_KEY = "mako:web:list-view"

function keptView(): ListView {
  try {
    const kept = localStorage.getItem(LIST_VIEW_KEY)
    return LIST_VIEWS.find((view) => view === kept) ?? "apexes"
  } catch {
    return "apexes"
  }
}

const listViewStore = createStore<{ view: ListView }>({ view: keptView() })
export const useListView = createHook(listViewStore)

export function chooseListView(view: ListView): void {
  listViewStore.set({ view })
  try {
    localStorage.setItem(LIST_VIEW_KEY, view)
  } catch {
    // A browser that keeps nothing shows the default next visit.
  }
}

