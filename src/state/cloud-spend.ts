import { getMako } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

/**
 * The person's ceiling on a day's cloud spend, in cents (the `cloud.dailySpendCents` preference that follows their
 * account), as this window shows it: undefined while they never set one, which the account reads as
 * `CLOUD_SPEND_DEFAULT_CENTS`. The account reads it at each cloud start, so a change here holds the next one.
 */
const store = createStore<{ cents: number | undefined }>({ cents: undefined })
const useStore = createHook(store)

/** What the account says, as each read of the preferences says it. */
export function applyCloudSpend(next: number | undefined): void {
  if (next !== store.get().cents) store.set({ cents: next })
}

export function useCloudSpend(): number | undefined {
  return useStore((state) => state.cents)
}

/** Sets the ceiling, or clears it (`null`, Mako's default): here at once, and the account's once it has it. */
export async function setCloudSpend(cents: number | null): Promise<void> {
  const before = store.get().cents
  store.set({ cents: cents ?? undefined })
  try {
    await getMako().setPreference("cloud.dailySpendCents", cents)
  } catch (error) {
    store.set({ cents: before })
    throw error
  }
}
