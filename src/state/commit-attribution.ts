import { getMako, hasBridge } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

/**
 * Whether agents' commits and pull requests name the harness, model and Thread that made them (Settings › Git). The
 * host keeps the choice (`CommitAttribution`); agents change it through the settings tool too. Null until read.
 */
export const commitAttributionStore = createStore<{ on: boolean | null }>({ on: null })
export const useCommitAttribution = createHook(commitAttributionStore)

export const commitAttribution = {
  async load(): Promise<void> {
    if (!hasBridge()) return
    const kept = await getMako().commitAttribution().catch(() => null)
    commitAttributionStore.set({ on: kept?.on ?? null })
  },
  async set(on: boolean): Promise<void> {
    const before = commitAttributionStore.get().on
    commitAttributionStore.set({ on })
    try {
      commitAttributionStore.set({ on: (await getMako().setCommitAttribution({ on })).on })
    } catch {
      commitAttributionStore.set({ on: before })
    }
  },
}
