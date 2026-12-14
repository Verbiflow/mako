import { createHook, createStore } from "./store"

/**
 * A host snapshot can belong to a different account even when it equals the edit on screen.
 * It retires every pending save. Between snapshots, keep newer edits visible while earlier
 * saves settle, and roll back a refusal only to a value that still stands.
 */
export function createPreference<Value>(initial: Value, same: (a: Value, b: Value) => boolean = (a, b) => JSON.stringify(a) === JSON.stringify(b)) {
  const store = createStore({ value: initial })
  const useStore = createHook(store)
  let confirmed = initial
  const pending: { value: Value }[] = []
  const get = () => store.get().value
  function apply(value: Value) {
    pending.length = 0
    confirmed = value
    const shown = get()
    if (shown !== value && !same(value, shown)) store.set({ value })
  }
  async function save<Reply>(value: Value, send: () => Promise<Reply>): Promise<void> {
    const edit = { value }
    pending.push(edit)
    store.set(edit)
    try {
      await send()
    } catch (error) {
      const index = pending.indexOf(edit)
      if (index !== -1) {
        pending.splice(index, 1)
        if (index === pending.length) store.set(pending.at(-1) ?? { value: confirmed })
      }
      throw error
    }
    const index = pending.indexOf(edit)
    if (index === -1) return
    confirmed = value
    pending.splice(0, index + 1)
  }
  function useValue() {
    return useStore((state) => state.value)
  }
  return { get, useValue, subscribe: store.subscribe, apply, save }
}
