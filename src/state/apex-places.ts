import { addApexFolder, deleteApexFolder, foldApexFolder, freshFolderName, moveApexFolder, placeApex, promoteFolder, renameApexFolder, sortApexes, type ApexLanding, type ApexPlaces, type ApexSort, type ShownApexLists } from "@mako/host/contracts/apex-places"
import { prefsStore } from "@/state/prefs"
import { createHook, createStore } from "@/state/store"

/**
 * The rail's Apexes as the person arranges them (`prefs.railApexes`, which follows the account as `rail.apexes`):
 * folders made, named, folded, moved and deleted, Apexes dragged into and out of them, and the sort.
 */

function change(next: (places: ApexPlaces) => ApexPlaces): void {
  const held = prefsStore.get().railApexes
  const changed = next(held)
  if (changed !== held) prefsStore.set({ railApexes: changed })
}

/** Each list of Apexes as the rail draws it now, by folder id and `""` for the top level: what a drag or Manual keeps. */
export function shownApexLists(): ShownApexLists {
  const shown = new Map<string, string[]>()
  for (const slot of document.querySelectorAll<HTMLElement>(".thread-jump-scope [data-apex-places] [data-apex-slot]")) {
    if (slot.closest("[inert]")) continue
    const key = slot.dataset.apexIn ?? ""
    shown.set(key, [...(shown.get(key) ?? []), slot.dataset.apexSlot ?? ""])
  }
  return Object.fromEntries(shown)
}

export function landApex(thread: string, landing: ApexLanding): void {
  const shown = shownApexLists()
  change((places) => placeApex(places, thread, landing, shown))
}

export function sortApexesBy(sort: ApexSort): void {
  const shown = shownApexLists()
  change((places) => sortApexes(places, sort, shown))
}

/** The folder whose name is being typed, a new one's at once. */
export const apexFolderEditStore = createStore<{ editing: string | null }>({ editing: null })
export const useApexFolderEdit = createHook(apexFolderEditStore)

/** A new folder first among the folders, its name ready to type over. */
export function newApexFolder(): void {
  const id = crypto.randomUUID()
  change((places) => addApexFolder(places, id, freshFolderName(places)))
  if (prefsStore.get().railApexes.folders.some((folder) => folder.id === id)) apexFolderEditStore.set({ editing: id })
}

export function renameApexFolderTo(id: string, name: string): void {
  change((places) => renameApexFolder(places, id, name))
}

export function deleteApexFolderById(id: string): void {
  change((places) => deleteApexFolder(places, id))
}

/** The folder an Apex was made from: gone, the Apex standing first at the top level. */
export function promoteApexFolder(id: string, apex: string): void {
  change((places) => promoteFolder(places, id, apex))
}

export function foldApexFolderById(id: string, folded: boolean): void {
  change((places) => foldApexFolder(places, id, folded))
}

export function moveApexFolderBy(id: string, by: -1 | 1): void {
  change((places) => moveApexFolder(places, id, by))
}
