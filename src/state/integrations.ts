import { getMako, hasBridge } from "@/lib/bridge"
import type { IntegrationCatalogSnapshot } from "@/lib/types"
import { createHook, createStore } from "@/state/store"
import { mend, type Mend } from "@/lib/mend"

interface IntegrationsState {
  status: "idle" | "loading" | "ready" | "error"
  snapshot: IntegrationCatalogSnapshot | null
  updatingDriver: boolean
  /** The last read or update that didn't finish, with the action that tries it again. */
  failure?: Mend
}

export const integrationsStore = createStore<IntegrationsState>({
  status: "idle",
  snapshot: null,
  updatingDriver: false,
})
export const useIntegrations = createHook(integrationsStore)

export const integrations = {
  async load() {
    if (!hasBridge()) return
    integrationsStore.set({ status: "loading", failure: undefined })
    try {
      integrationsStore.set({
        status: "ready",
        snapshot: await getMako().integrations(),
      })
    } catch (error) {
      integrationsStore.set({
        status: "error",
        failure: mend("Connections weren't read", error, "Read again", () => void integrations.load()),
      })
    }
  },

  async requestComputerPermissions() {
    if (!hasBridge()) return
    await getMako().requestComputerPermissions()
    await integrations.load()
  },

  async updateComputerDriver() {
    if (!hasBridge() || integrationsStore.get().updatingDriver) return
    integrationsStore.set({ updatingDriver: true, failure: undefined })
    try {
      await getMako().updateComputerDriver()
    } catch (error) {
      integrationsStore.set({
        failure: mend("The computer-use driver wasn't updated", error, "Try again", () => void integrations.updateComputerDriver()),
      })
    } finally {
      integrationsStore.set({ updatingDriver: false })
    }
    await integrations.load()
  },

  async openSetup(url: string) {
    if (!hasBridge()) return
    await getMako().openUrl(url)
  },
}
