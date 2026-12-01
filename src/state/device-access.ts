import type { DeviceAccessView } from "@mako/host/contracts/device-access"
import { getMako, hasBridge } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

/**
 * Settings › Devices › This Mac: whether Threads on the person's other devices and in the cloud may use it, and what
 * they did here, as its host keeps them (`mako:device-access`). Read when Settings opens and again after the switch.
 */
interface DeviceAccessState {
  view?: DeviceAccessView
  /** When the view was read: its times are said as how long before this. */
  readAt?: number
  busy: boolean
  failure?: string
}

export const deviceAccessStore = createStore<DeviceAccessState>({ busy: false })
export const useDeviceAccess = createHook(deviceAccessStore)

export const deviceAccess = {
  load() {
    if (!hasBridge()) return
    void (async () => {
      try {
        deviceAccessStore.set({ view: await getMako().deviceAccess(), readAt: Date.now(), failure: undefined })
      } catch (error) {
        deviceAccessStore.set({ failure: error instanceof Error ? error.message : String(error) })
      }
    })()
  },
  async set(elsewhere: boolean) {
    deviceAccessStore.set({ busy: true, failure: undefined })
    try {
      deviceAccessStore.set({ view: await getMako().deviceAccessSet(elsewhere), readAt: Date.now() })
    } catch (error) {
      deviceAccessStore.set({ failure: error instanceof Error ? error.message : String(error) })
    } finally {
      deviceAccessStore.set({ busy: false })
    }
  },
}
