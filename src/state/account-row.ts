import { createHook, createStore } from "@/state/store"

/**
 * Settings › Agents & accounts is where each harness's accounts live: signing in, adding another, switching, signing
 * in again, installing and updating. Every other surface that names a harness's account (Usage's meters, Your models,
 * the composer) opens its row here rather than offering those controls itself.
 */
const requested = createStore<{ harness: string | undefined }>({ harness: undefined })
const useRequested = createHook(requested)

/** Opens Settings on `harness`'s row in Agents & accounts, expanded. */
export function openAccountRow(harness: string): void {
  requested.set({ harness })
  window.dispatchEvent(new CustomEvent("mako:settings", { detail: `agents#${accountRowId(harness)}` }))
}

/** The row's element ID, which the settings deep link scrolls to. */
export function accountRowId(harness: string): string {
  return `account-${harness}`
}

/** Whether `harness`'s row was asked for and hasn't opened yet. */
export function useAccountRowRequested(harness: string): boolean {
  return useRequested((state) => state.harness === harness)
}

/** The row opened: the request is spent. */
export function accountRowOpened(): void {
  requested.set({ harness: undefined })
}
