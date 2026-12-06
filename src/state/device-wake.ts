import { createHook, createStore } from "@/state/store"

/**
 * Waking a quiet device from another client, where something can (docs/device-network.md, section 4): the slot the
 * place picker's rows read for a device that's asleep, or off without a word. The shared Wake (`@/lib/wake-device`)
 * fills it once a client sets its driver, anew as what a row would say changes; a row with nothing to wake it says how
 * it's woken on the device (`quietFix`).
 */

/** A device the rows ask about: its ID, its name as the account lists it, and whether it's a Mac or a machine. */
export interface WakeTarget {
  deviceId: string
  name: string
  family: "mac" | "machine"
}

/** The action a row offers: its label ("Wake Studio") and what it does. */
export interface DeviceWake {
  label: string
  run(): void
}

/** The one action that wakes `device` from this client, or undefined where nothing can. */
export type DeviceWaker = (device: WakeTarget) => DeviceWake | undefined

const deviceWakeStore = createStore<{ waker: DeviceWaker | undefined }>({ waker: undefined })
const useDeviceWakeStore = createHook(deviceWakeStore)

/** Fills the slot: from now each quiet device's row asks `waker` for its action. */
export function provideDeviceWake(waker: DeviceWaker | undefined): void {
  deviceWakeStore.set({ waker })
}

/** The waker as it stands, read by a row as it draws, so one provided later wakes it. */
export function useDeviceWaker(): DeviceWaker | undefined {
  return useDeviceWakeStore((state) => state.waker)
}
