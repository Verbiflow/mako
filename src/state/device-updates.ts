import type { PlaceUpdate } from "@mako/host/contracts/place-update"
import type { PlaceUpdating } from "@/lib/place-fixes"
import { createHook, createStore } from "@/state/store"

/**
 * The updates this client asked of the person's other devices from a place picker's row (Update build-box), each
 * followed until its device's Mako is current: the device's own answer as it goes (`mako:place-update`, asked again
 * every few seconds, since it says how it stands), or a failure. The desk and the web app ask by their own transports
 * and keep the same store, so a row reads one way on each. A machine this Mac set up over SSH is set up again instead,
 * which `machineSetups` follows.
 */
interface DeviceUpdatesState {
  updating: Readonly<Record<string, PlaceUpdating>>
  /** The setup of each device this Mac runs again, by device: its ID among `machineSetups`'. */
  setups: Readonly<Record<string, string>>
  /** The devices this Mac set up over SSH, once read; undefined until then, and on a client with no host. */
  setUp: readonly string[] | undefined
}

export const deviceUpdatesStore = createStore<DeviceUpdatesState>({ updating: {}, setups: {}, setUp: undefined })
export const useDeviceUpdates = createHook(deviceUpdatesStore)

/** How often a device under way is asked again, and how many times at most: half an hour of it. */
const ASK_EVERY_MS = 10_000
const ASKS = 180

/** Which way an update asked of a device goes on: asked again while it does, done once it ended either way. */
const GOING: ReadonlySet<PlaceUpdate["kind"]> = new Set(["checking", "downloading", "installing"])

function put(device: string, updating: PlaceUpdating | undefined): void {
  const others = Object.fromEntries(Object.entries(deviceUpdatesStore.get().updating).filter(([each]) => each !== device))
  deviceUpdatesStore.set({ updating: updating ? { ...others, [device]: updating } : others })
}

/** One follow per device: asked again, it joins the one under way. */
const following = new Map<string, Promise<void>>()

/**
 * Asks `device` to update itself (`ask`, the client's call of its `mako:place-update`) and follows it: asked again every
 * few seconds while it checks, downloads or waits for its turns, the device list read again each time (`refresh`), until
 * its Mako is current (`current`), it says it can't, or it fails.
 */
export function askDeviceUpdate(device: string, ask: () => Promise<PlaceUpdate>, { refresh, current, wait = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)) }: { refresh(): void; current(): boolean; wait?(ms: number): Promise<void> }): Promise<void> {
  const under = following.get(device)
  if (under) return under
  const work = (async () => {
    put(device, { kind: "asking" })
    for (let asked = 0; asked < ASKS; asked++) {
      let update: PlaceUpdate
      try {
        update = await ask()
      } catch (error) {
        // Restarting into its update, it's away a moment: the list says when it's back.
        if (current()) return put(device, undefined)
        put(device, { kind: "failed", why: error instanceof Error ? error.message : String(error) })
        return
      }
      if (current()) return put(device, undefined)
      put(device, { kind: "self", update })
      if (!GOING.has(update.kind)) return
      await wait(ASK_EVERY_MS)
      refresh()
      if (current()) return put(device, undefined)
    }
  })().finally(() => following.delete(device))
  following.set(device, work)
  return work
}

/** The devices this Mac set up over SSH, read once (`setUp`). */
export function setUpDevices(devices: readonly string[]): void {
  deviceUpdatesStore.set({ setUp: devices })
}

/** A setup of `device` this Mac runs again: its ID, by which the row reads its state. */
export function settingUp(device: string, setup: string): void {
  put(device, undefined)
  deviceUpdatesStore.set({ setups: { ...deviceUpdatesStore.get().setups, [device]: setup } })
}
