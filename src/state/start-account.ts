import { createHook, createStore } from "@/state/store"

/**
 * The account the person chose for the next new Thread of a harness, from the line before sending ("personal is out
 * until 5:00 PM · Start on work"): that Thread starts pinned there (`LiveStartOptions.account`) and stays, and the
 * choice is used once. Settings' selection is untouched; it still says where new Threads start.
 */
interface StartAccount {
  name: string
  label: string
}

interface StartAccountState {
  chosen: Readonly<Record<string, StartAccount>>
}

export const startAccountStore = createStore<StartAccountState>({ chosen: {} })
export const useStartAccount = createHook(startAccountStore)

// At most one start per harness can give its choice back. A newer choice supersedes
// that claim even if the person also sends it before the older refusal arrives.
const claimed = new Map<string, { conversation: string; account: StartAccount }>()

export function chooseStartAccount(harness: string, account: StartAccount): void {
  claimed.delete(harness)
  startAccountStore.set({ chosen: { ...startAccountStore.get().chosen, [harness]: account } })
}

/** The outbox now holds the choice. Another draft starts on the default again. */
export function claimStartAccount(harness: string, conversation: string): void {
  const { chosen } = startAccountStore.get()
  const account = chosen[harness]
  if (!account) {
    claimed.delete(harness)
    return
  }
  claimed.set(harness, { conversation, account })
  const rest = { ...chosen }
  delete rest[harness]
  startAccountStore.set({ chosen: rest })
}

export function settleStartAccount(harness: string, conversation: string, outcome: "accepted" | "refused"): void {
  const claim = claimed.get(harness)
  if (claim?.conversation !== conversation) return
  if (outcome === "refused") chooseStartAccount(harness, claim.account)
  else claimed.delete(harness)
}
