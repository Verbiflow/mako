import type { DeviceCallAskView, DeviceTrustAct, DeviceTrustView } from "@mako/host/contracts/device-trust"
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

/** What a call does, as its line says it, by its action. */
const CALL_WORDS = new Map([
  ["exec", "run"],
  ["dispatch", "run"],
  ["files-put", "write"],
  ["xfer-manifest", "copy from here"],
  ["xfer-plan", "copy here"],
  ["net-open", "connect to"],
  ["secret-cookies", "copy"],
  ["secret-credential", "copy"],
])

/** A per-call ask as one line, for the Inbox's row: "Wants to run npm test". */
export function deviceAskLine(call: DeviceCallAskView): string {
  return `Wants to ${CALL_WORDS.get(call.action) ?? "use this device:"} ${call.what}`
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
  /** The host said they changed: read again, for Settings and for the Inbox's calls that wait here. */
  changed() {
    deviceTrust.load()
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
