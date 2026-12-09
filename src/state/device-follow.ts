import type { DeviceFollowed, PlaceVersion } from "@mako/host/contracts/place-update"
import { getMako, hasBridge } from "@/lib/bridge"
import { everyWhileShown } from "@/lib/window-shown"
import { createHook, createStore } from "@/state/store"

/**
 * How the account's other devices are brought along to a newer Mako by themselves (docs/device-network.md § 4), as this
 * client reads it: on a Mac, its host's follower (`mako:device-follow`); in a browser, each device's own word
 * (`mako:place-version`, which the web app asks). Read while something that shows it is open, every few seconds.
 */
interface DeviceFollowStore {
  followed: Readonly<Record<string, DeviceFollowed>>
  /** Each device's own answer, by device, where this client asked it. */
  versions: Readonly<Record<string, PlaceVersion>>
}

export const deviceFollowStore = createStore<DeviceFollowStore>({ followed: {}, versions: {} })
export const useDeviceFollow = createHook(deviceFollowStore)

const READ_EVERY_MS = 5_000

let readers = 0
let stop: (() => void) | undefined

function read(): void {
  void getMako()
    .deviceFollow()
    .then((state) => deviceFollowStore.set({ followed: state.devices }))
    .catch(() => undefined)
}

/** Follows this Mac's host's follower while the caller shows it; the returned function stops. A window with no host reads nothing. */
export function watchDeviceFollow(): () => void {
  if (!hasBridge()) return () => {}
  readers += 1
  if (readers === 1) {
    read()
    stop = everyWhileShown(READ_EVERY_MS, read)
  }
  return () => {
    readers -= 1
    if (readers === 0) {
      stop?.()
      stop = undefined
    }
  }
}

/** A device's own answer, as the web app read it. */
export function heardVersion(device: string, version: PlaceVersion | undefined): void {
  const others = Object.fromEntries(Object.entries(deviceFollowStore.get().versions).filter(([each]) => each !== device))
  deviceFollowStore.set({ versions: version ? { ...others, [device]: version } : others })
}
