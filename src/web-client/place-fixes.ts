import { useCallback } from "react"
import { needsMakoUpdate } from "@mako/host/contracts/account-devices"
import type { PlaceUpdate } from "@mako/host/contracts/place-update"
import type { Place } from "@mako/host/contracts/run-places"
import { placeRowFix, type PlaceRowFix } from "@/lib/place-fixes"
import { askDeviceUpdate, useDeviceUpdates } from "@/state/device-updates"
import { useDeviceWaker } from "@/state/device-wake"
import { deviceFollowStore } from "@/state/device-follow"
import { accountListStore } from "./account-list"
import { useWebClient } from "./client"
import { macCall } from "./start"

/**
 * The web app's rows' fixes (`placeRowFix`), the desk's rules from a browser or a phone: a Mac is asked to update
 * itself over the account (`mako:place-update`), a quiet device is woken where something can (`provideDeviceWake`),
 * and anything else says what to do on the device. No browser sets a machine up over SSH, so a machine's update says
 * how a Mac does it.
 */
export function useWebPlaceFixes(): (place: Place, now: number) => PlaceRowFix {
  const client = useWebClient()
  const waker = useDeviceWaker()
  const updating = useDeviceUpdates((state) => state.updating)
  return useCallback(
    (place: Place, now: number) =>
      placeRowFix(place, now, {
        reach: () => ({ setUp: false, asksUpdates: true }),
        updating: (device) => updating[device],
        waker,
        run: (device) => {
          const current = () => {
            const listed = accountListStore.get().devices.get(device.deviceId)
            // The device's own word on its Mako where it said it lately: the account's is the one it joined with.
            return listed !== undefined && !needsMakoUpdate(deviceFollowStore.get().versions[device.deviceId]?.version ?? listed.appVersion)
          }
          void askDeviceUpdate(device.deviceId, () => macCall<PlaceUpdate>(client.gateway, client.deviceId, device.deviceId, "mako:place-update", []), { refresh: () => void client.list.refreshDevices().catch(() => undefined), current })
        },
        open: (url) => void window.open(url, "_blank", "noopener"),
      }),
    [client, updating, waker],
  )
}
