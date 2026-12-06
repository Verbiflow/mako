import { deviceHealth } from "@mako/host/contracts/account-devices"
import type { WakeDevice, WakeFacts } from "@mako/protocol/wake"
import { getMako, hasBridge } from "@/lib/bridge"
import { setWakeDriver, type WakeDriver } from "@/lib/wake-device"
import { cloudAccount, cloudAccountStore } from "@/state/cloud-account"

/** How old the account's devices may be when a surface shows a Wake before they're read again. */
const DEVICES_FRESH_MS = 60_000

let readAt = 0
let held: { list: unknown; devices: WakeDevice[] } | undefined

/**
 * A Mac's Wake (`@/lib/wake-device`): the account's devices as this Mac's host lists them (`mako:cloud-devices`), each
 * there by its link as the account holds it; a wake asked of this Mac's own host, which sends the packet itself when
 * it's on the sleeper's network, or asks the device that is, then waits for it to answer (`mako:wake-device`).
 */
export const deskWakeDriver: WakeDriver = {
  subscribe: (listener) => cloudAccountStore.subscribe(listener),
  need: () => {
    if (!hasBridge() || Date.now() - readAt < DEVICES_FRESH_MS) return
    readAt = Date.now()
    void cloudAccount.loadDevices()
  },
  devices: () => {
    const listed = cloudAccountStore.get().devices
    if (!listed) return []
    if (held?.list === listed) return held.devices
    const now = Date.now()
    const devices = listed.list.map((device) => ({ id: device.id, name: device.name, wake: device.wake, online: deviceHealth(device, { current: device.id === listed.current, now }).state === "online" }))
    held = { list: listed, devices }
    return devices
  },
  wake: async (target) => {
    const waited = await getMako().wakeDevice(target.id)
    readAt = Date.now()
    await cloudAccount.loadDevices()
    return waited.answered ? { answered: true } : { answered: false, why: waited.why, fix: waited.fix }
  },
}

/**
 * This Mac's own wake facts, as its host reads them (`mako:wake-facts`), and turning its Wake for network access on
 * (`mako:wake-turn-on`, which macOS asks the person's password for): Settings › Devices' row for this Mac.
 */
export const ownWake = {
  facts: (): Promise<WakeFacts | null> => (hasBridge() ? getMako().wakeFacts() : Promise.resolve(null)),
  turnOn: (): Promise<WakeFacts> => getMako().wakeTurnOn(),
}

/** Sets the desk's driver (`deskWakeCode`, read on idle once the window settles): every surface's `useWake` answers from then. */
export function bindDeskWake(): void {
  setWakeDriver(deskWakeDriver)
}
