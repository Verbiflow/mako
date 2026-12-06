import { needsMakoUpdate } from "@mako/host/contracts/account-devices"
import type { Place } from "@mako/host/contracts/run-places"
import { getMako, hasBridge } from "@/lib/bridge"
import { cloudAccount, cloudAccountStore } from "@/state/cloud-account"
import { askDeviceUpdate, settingUp, setUpDevices } from "@/state/device-updates"
import { machineSetups } from "@/state/machine-setups"

/*
 * The desk's place-picker fixes, through its host (`usePlaceFixes`): what this Mac set up over SSH, a setup run again,
 * and an update asked of another Mac over the account.
 */

type DevicePlace = Extract<Place, { kind: "device" }>

/** The devices this Mac set up over SSH, read once per window: the rows that are set up again from here. */
let readingSetUp: Promise<void> | undefined

export function readSetUp(): void {
  if (readingSetUp || !hasBridge()) return
  readingSetUp = getMako()
    .machineSetup("setup-known")
    .then(setUpDevices, () => setUpDevices([]))
}

/** Whether this window can ask another device for its update: a desk with its host. */
export function asksUpdatesHere(): boolean {
  return hasBridge()
}

/** Whether the account lists `device` on a Mako this build works with now. */
function currentThere(device: string): boolean {
  const listed = cloudAccountStore.get().devices?.list.find((each) => each.id === device)
  return listed !== undefined && !needsMakoUpdate(listed.appVersion)
}

/** Sets `place` up again over SSH from this build (`mako:machine-setup-again`), and follows the setup. */
export async function setUpAgain(place: DevicePlace): Promise<void> {
  machineSetups.load()
  const setup = await getMako().machineSetup("setup-again", place.deviceId, place.name).catch(() => null)
  if (setup) settingUp(place.deviceId, setup.id)
}

/** Asks `place`'s own updater for its update (`mako:device-update`, relayed), and follows it. */
export function updateSelf(place: DevicePlace): void {
  void askDeviceUpdate(place.deviceId, () => getMako().deviceUpdate(place.deviceId), { refresh: () => void cloudAccount.loadDevices(), current: () => currentThere(place.deviceId) })
}

/** The account's devices read again: a setup that's ready, so its row says Online once the account hears it. */
export function readDevicesAgain(): void {
  void cloudAccount.loadDevices()
}

/** A page opened in the browser: a setup's approval. */
export function openPage(url: string): void {
  void getMako().openUrl(url)
}
