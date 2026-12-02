import { createHook, createStore } from "@/state/store"

/**
 * Asks the person put off with Later: the card over the composer folds to one line, and the ask waits where it was
 * (its conversation, the Inbox) until it's answered or brought back. Kept for the window's life, by the ask's key, so
 * moving between Threads doesn't unfold it; nothing is sent, so the agent still waits on its answer.
 */
const laterStore = createStore<{ keys: ReadonlySet<string> }>({ keys: new Set() })

export const useAskLater = createHook(laterStore)

export function isLater(state: { keys: ReadonlySet<string> }, key: string): boolean {
  return state.keys.has(key)
}

export function askLater(key: string): void {
  laterStore.set((state) => ({ keys: new Set(state.keys).add(key) }))
}

export function askNow(key: string): void {
  laterStore.set((state) => {
    if (!state.keys.has(key)) return {}
    const keys = new Set(state.keys)
    keys.delete(key)
    return { keys }
  })
}
