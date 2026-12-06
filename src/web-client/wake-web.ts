import { deviceHealth } from "@mako/host/contracts/account-devices"
import { WAKE_ANSWER_MS, WAKE_HOLD_CALL, WAKE_SEND_CALL, wakeTrouble, type WakeDevice } from "@mako/protocol/wake"
import type { WakeDriver } from "@/lib/wake-device"
import { accountListStore, type AccountListState } from "./account-list"
import type { WebClient } from "./client"
import { deviceReadings } from "./device-readings"
import { macCall } from "./start"

/**
 * The account's devices as a browser's list holds them, for `wakePlan`: each there by the account's word on it (its
 * link, the stream's quiet), this browser never, as nothing wakes from it. Read again only when the list changes.
 */
export function webWakeDevices(self: string): () => WakeDevice[] {
  let held: { state: AccountListState; devices: WakeDevice[] } | undefined
  return () => {
    const state = accountListStore.get()
    if (held?.state === state) return held.devices
    const now = Date.now()
    const readings = deviceReadings(state, now)
    const listed = [...state.devices.values()].map((device) => ({
      id: device.id,
      name: device.name,
      wake: device.wake,
      online: device.id !== self && deviceHealth(device, { current: false, quietSince: readings.quiet.get(device.id), heard: readings.heard.has(device.id), now }).state === "online",
    }))
    held = { state, devices: listed }
    return listed
  }
}

/** How old the account's devices may be when a surface shows a Wake before they're read again. */
const DEVICES_FRESH_MS = 60_000
/** How often a browser reads the devices again while it waits for a woken one to answer. */
const ANSWER_POLL_MS = 2_000

/**
 * A browser's Wake (`@/lib/wake-device`). A browser can't send a magic packet (it has no UDP), so the wake goes through
 * the gateway to the device `wakePlan` chose, awake on the sleeper's network, which sends it (`mako:wake-send`). The
 * browser then reads the account's devices until the sleeper's link is up, and asks it to stay up a while
 * (`mako:wake-hold`); one that doesn't answer within `WAKE_ANSWER_MS` is said with why and its fix (`wakeTrouble`).
 */
export function webWakeDriver(client: Pick<WebClient, "gateway" | "deviceId" | "list">): WakeDriver {
  let readAt = 0
  const devices = webWakeDevices(client.deviceId)
  return {
    subscribe: (listener) => accountListStore.subscribe(listener),
    need: () => {
      if (Date.now() - readAt < DEVICES_FRESH_MS) return
      readAt = Date.now()
      void client.list.refreshDevices().catch(() => undefined)
    },
    devices,
    wake: async (target, plan) => {
      await macCall(client.gateway, client.deviceId, plan.peer.id, WAKE_SEND_CALL, [target.id])
      const deadline = Date.now() + WAKE_ANSWER_MS
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, ANSWER_POLL_MS))
        readAt = Date.now()
        await client.list.refreshDevices().catch(() => undefined)
        // Its link up is the account's word that it's back, before the stream's word on its quiet reaches this list.
        if (accountListStore.get().devices.get(target.id)?.link?.up === true || devices().find((device) => device.id === target.id)?.online) {
          // Up, maybe only for its network (a Mac's dark wake): asked to stay up, so the next message finds it.
          await macCall(client.gateway, client.deviceId, target.id, WAKE_HOLD_CALL, []).catch((error: Error) => console.warn("[mako] the device woke, but wasn't asked to stay up", error.message))
          return { answered: true }
        }
      }
      const trouble = wakeTrouble(target.name, target.wake, plan.links)
      return { answered: false, why: trouble.why, fix: trouble.fix }
    },
  }
}
