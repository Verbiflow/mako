import { createHook, createStore } from "@/state/store"

/**
 * The Apex the rail is showing on its own: its Fins by where they stand, in place of every Thread, until the person goes
 * back (its Back row, Escape or ← in the rail). Opening an Apex from its row shows it; the window forgets it on reload.
 */
export const railFocusStore = createStore<{ apex: string | null }>({ apex: null })
export const useRailFocus = createHook(railFocusStore)

export function focusApex(apex: string | null): void {
  if (railFocusStore.get().apex !== apex) railFocusStore.set({ apex })
}
