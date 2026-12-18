import type { DeviceMcpAct, DeviceMcpRow } from "@mako/host/contracts/device-mcp"
import { getMako, hasBridge } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

const store = createStore<{ rows?: DeviceMcpRow[]; busy: boolean; failed?: boolean }>({ busy: false })
export const useDeviceMcp = createHook(store)

export async function deviceMcp(act: DeviceMcpAct) {
  if (!hasBridge() || store.get().busy) return
  store.set({ busy: true, failed: false })
  try {
    store.set({ rows: await getMako().deviceMcp(act) })
  } catch {
    // Never replay an unanswered decision. Refresh reads what the host kept.
    store.set({ rows: undefined, failed: true })
  } finally {
    store.set({ busy: false })
  }
}
