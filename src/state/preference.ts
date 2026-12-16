import { createHook, createStore } from "./store"

// Keep the scope object stable across ordinary snapshots. Leaving an account retires its
// editors and retry actions, even if the same account signs back in.
export interface PreferenceScope {
  localScope: string | undefined
  generation: number
}

// Before the first snapshot only a signed-out host may accept a local edit.
export const preferenceScope = createStore<PreferenceScope>({ localScope: "local", generation: 0 })
const useScope = createHook(preferenceScope)
export function usePreferenceScope(): PreferenceScope {
  return useScope((scope) => scope)
}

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
  async function save<Reply>(value: Value, scope: PreferenceScope, send: (owner: string | undefined) => Promise<Reply>): Promise<void> {
    if (scope !== preferenceScope.get()) return
    const edit = { value }
    pending.push(edit)
    store.set(edit)
    try {
      // An optimistic update can synchronously bring another account's snapshot.
      if (scope === preferenceScope.get()) await send(scope.localScope)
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
