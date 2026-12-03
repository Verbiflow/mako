import { createHook, createStore } from "@/state/store"

/**
 * The account the person chose for the next new Thread of a harness, from the line before sending ("personal is out
 * until 5:00 PM · Start on work"): that Thread starts pinned there (`LiveStartOptions.account`) and stays, and the
 * choice is used once. Settings' selection is untouched; it still says where new Threads start.
 */
interface StartAccountState {
  chosen: Readonly<Record<string, { name: string; label: string }>>
}

export const startAccountStore = createStore<StartAccountState>({ chosen: {} })
export const useStartAccount = createHook(startAccountStore)

export function chooseStartAccount(harness: string, account: { name: string; label: string }): void {
  startAccountStore.set({ chosen: { ...startAccountStore.get().chosen, [harness]: account } })
}

/** The choice for `harness`'s next start, taken: a later Thread starts on the selection again. */
export function takeStartAccount(harness: string): string | undefined {
  const { chosen } = startAccountStore.get()
  const account = chosen[harness]
  if (!account) return undefined
  const rest = { ...chosen }
  delete rest[harness]
  startAccountStore.set({ chosen: rest })
  return account.name
}
