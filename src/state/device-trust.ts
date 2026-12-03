import { deviceAskLine, type DeviceAskAnswer, type DeviceCallAskView, type DeviceGrantAskView, type DeviceTrustAct, type DeviceTrustView } from "@mako/host/contracts/device-trust"
import type { AskCard } from "@/lib/ask-card"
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

/**
 * A call from a Thread elsewhere below full access, as its card asks it: the call as it is, its folder and the agent's
 * reason, then this call alone, its Thread (an Apex's too, when it has one), every call from elsewhere, or no.
 */
export function deviceAskCard(ask: DeviceGrantAskView & { call: DeviceCallAskView }): AskCard {
  const answer = (choice: DeviceAskAnswer) => () => deviceTrust.act({ kind: "answer", ask: ask.id, answer: choice })
  return {
    who: ask.label,
    want: deviceAskLine(ask.call).replace(/^Wants/, "wants"),
    ...(ask.call.cwd && { description: `in ${ask.call.cwd}` }),
    detail: `“${ask.call.reason}” ${ask.from === "cloud" ? "A Thread in the cloud" : `A Thread on ${ask.place}`} below full access asks before each call that acts here.`,
    choices: [
      { answer: "once", label: "Allow once", primary: true, choose: answer("once") },
      { answer: "thread", label: "Allow for this Thread", choose: answer("thread") },
      ...(ask.apex ? [{ answer: "apex", label: "Allow for this Apex", choose: answer("apex") }] : []),
      { answer: "always", label: "Always allow", choose: answer("always") },
      { answer: "deny", label: "Don't allow", choose: answer("deny") },
    ],
  }
}
