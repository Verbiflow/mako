import { createHook, createStore } from "@/state/store"

/**
 * Waking a quiet device from another client, where something can (docs/device-network.md, section 4): the slot the
 * place picker's rows read for a device that's asleep, or off without a word. Nothing fills it in this build, so such
 * a row says how it's woken on the device (`quietFix`); the Wake work fills it with `provideDeviceWake` and every
 * row that can be woken shows its action, the desk's picker and the web app's sheet alike, with nothing else changed.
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
