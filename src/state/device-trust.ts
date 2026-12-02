import type { DeviceTrustAct, DeviceTrustView } from "@mako/host/contracts/device-trust"
import { getMako, hasBridge } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

/**
 * Settings › Devices › device grants: this device's key and protection, the grants the person's devices gave, what
 * waits for the person here, and pairing, as its host keeps them (`mako:device-trust`). Read when Settings opens, after
 * each change, and whenever the host says they changed (`device-trust-changed`).
 */
interface DeviceTrustState {
  view?: DeviceTrustView
  readAt?: number
  /** The change under way, by its kind and what it names. */
  busy?: string
  failure?: string
}

export const deviceTrustStore = createStore<DeviceTrustState>({})
export const useDeviceTrust = createHook(deviceTrustStore)

export const deviceTrust = {
  load() {
    if (!hasBridge()) return
    void (async () => {
      try {
        deviceTrustStore.set({ view: await getMako().deviceTrust(), readAt: Date.now() })
      } catch (error) {
        deviceTrustStore.set({ failure: error instanceof Error ? error.message : String(error) })
      }
    })()
  },
  /** The host said they changed: read again while Settings shows them. */
  changed() {
    if (deviceTrustStore.get().view) deviceTrust.load()
  },
  async act(act: DeviceTrustAct): Promise<boolean> {
    const busy = `${act.kind}:${"grant" in act ? act.grant : "pairing" in act ? act.pairing : "ask" in act ? act.ask : ""}`
    deviceTrustStore.set({ busy, failure: undefined })
    try {
      const acted = await getMako().deviceTrustAct(act)
      deviceTrustStore.set({ view: acted.view, readAt: Date.now(), failure: acted.error })
      return !acted.error
    } catch (error) {
      deviceTrustStore.set({ failure: error instanceof Error ? error.message : String(error) })
      return false
    } finally {
      deviceTrustStore.set({ busy: undefined })
    }
  },
}
