import { useEffect } from "react"
import { useCloudAccount, watchAccountDetail } from "@/state/cloud-account"
import type { CloudDevice } from "@/lib/types"
import { localWords } from "@mako/protocol/computer-words"

/** A place an automation can name: one of the person's devices that runs Mako's host, live, or the cloud. */
export interface PlaceChoice {
  /** What the definition writes: `here` for this device, `device:<name>` for another, `cloud`. */
  place: string
  name: string
  kind: "device" | "machine" | "cloud"
  /** Its link is up now; this device always is, and the cloud is always there. */
  online: boolean
  self: boolean
}

/** The kinds of device that run automations: a Mac or PC with Mako, and a machine of the person's own. */
const RUNS_HOST = new Set<CloudDevice["kind"]>(["desktop", "runtime"])

/**
 * The places an automation can run, live while a caller shows them: this device first, then the account's other
 * devices online first and most recently seen next, then the cloud. Signed out, this device and the cloud only.
 */
export interface PlaceChoices {
  choices: PlaceChoice[]
  /** This device's name in the account; undefined signed out. */
  self: string | undefined
  signedIn: boolean
}

export function usePlaceChoices(): PlaceChoices {
  const state = useCloudAccount((store) => store.account?.state)
  const devices = useCloudAccount((store) => store.devices)
  const signedIn = state?.status === "signed-in"
  const account = signedIn ? state.account.id : undefined
  const connected = signedIn && state.connection === "connected"
  useEffect(() => {
    if (!account || !connected) return
    return watchAccountDetail("devices", account)
  }, [account, connected])
  const self = signedIn ? state.device.name : undefined
  const selfId = signedIn ? state.device.id : undefined
  return { choices: placeChoices(devices?.list ?? [], selfId, self), self, signedIn }
}

/** The places, ordered: this device, the others online first then by when they were last seen, the cloud. */
export function placeChoices(devices: readonly CloudDevice[], selfId: string | undefined, selfName: string | undefined): PlaceChoice[] {
  const others = devices
    .filter((device) => device.id !== selfId && RUNS_HOST.has(device.kind))
    .map((device) => ({ device, online: device.link?.up === true }))
    .sort((a, b) => Number(b.online) - Number(a.online) || Date.parse(b.device.lastSeenAt) - Date.parse(a.device.lastSeenAt))
  return [
    { place: "here", name: selfName ?? localWords("This Mac"), kind: "device", online: true, self: true },
    ...others.map(({ device, online }): PlaceChoice => ({ place: `device:${device.name}`, name: device.name, kind: device.kind === "runtime" ? "machine" : "device", online, self: false })),
    { place: "cloud", name: "Cloud", kind: "cloud", online: true, self: false },
  ]
}
