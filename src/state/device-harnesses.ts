import { toast } from "sonner"
import type { PlaceHarnesses } from "@mako/host/contracts/place-harnesses"
import { errorMessage } from "@mako/host/contracts/error-message"
import { getMako, hasBridge } from "@/lib/bridge"
import { harnessLabel } from "@/lib/harness-label"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { createHook, createStore } from "@/state/store"

/**
 * Another of the person's devices' harnesses, as the composer offers them for a new Thread started there
 * (docs/device-network.md): read from that device's host (`mako:device-harnesses`), never this Mac's, with the model
 * and account the person chose for the next Thread there. A device that couldn't be asked (an older Mako there) has no
 * entry until it answers.
 */
interface DeviceHarnessesState {
  byDevice: Readonly<Record<string, PlaceHarnesses>>
  /** The model and account chosen for the next Thread there, by `chosenKey`; neither: the device's own defaults. */
  chosen: Readonly<Record<string, { model?: string; account?: string }>>
  /** Installs asked there from here, by `chosenKey`, until the device lists the harness installed. */
  installing: Readonly<Record<string, true>>
}

export const deviceHarnessesStore = createStore<DeviceHarnessesState>({ byDevice: {}, chosen: {}, installing: {} })
export const useDeviceHarnesses = createHook(deviceHarnessesStore)

export function chosenKey(device: string, harness: string): string {
  return `${device}\0${harness}`
}

/** How often an install there is read again, and for how long, while the device installs it. */
const INSTALL_POLL_MS = 3_000
const INSTALL_MOST_MS = 10 * 60_000

const latestRead = new Map<string, symbol>()

/** Reads the device's harnesses now; undefined when it couldn't be asked, its last reading kept. */
export async function readDeviceHarnesses(device: string): Promise<PlaceHarnesses | undefined> {
  if (!hasBridge()) return undefined
  const request = Symbol()
  latestRead.set(device, request)
  const read = await getMako().deviceHarnesses(device).catch(() => undefined)
  if (latestRead.get(device) !== request) return deviceHarnessesStore.get().byDevice[device]
  latestRead.delete(device)
  if (!read) return undefined
  const { byDevice, installing } = deviceHarnessesStore.get()
  const done = Object.keys(installing).filter((key) => key.startsWith(`${device}\0`) && read.harnesses.some((each) => chosenKey(device, each.harness) === key && each.installed))
  const still = { ...installing }
  for (const key of done) delete still[key]
  deviceHarnessesStore.set({ byDevice: { ...byDevice, [device]: read }, installing: still })
  return read
}

export function chooseDeviceSetting(device: string, harness: string, field: "model" | "account", value?: string): void {
  const { chosen } = deviceHarnessesStore.get()
  const key = chosenKey(device, harness)
  deviceHarnessesStore.set({ chosen: { ...chosen, [key]: { ...chosen[key], [field]: value } } })
}

/**
 * Installs the harness on the device, as Settings › Harnesses installs one there, and reads the device again until it
 * lists it installed; a failure is said with Try again.
 */
export async function installOnDevice(device: string, name: string, harness: string): Promise<void> {
  if (!hasBridge()) return
  const key = chosenKey(device, harness)
  if (deviceHarnessesStore.get().installing[key]) return
  deviceHarnessesStore.set({ installing: { ...deviceHarnessesStore.get().installing, [key]: true } })
  const failed = (why: string) => {
    const rest = { ...deviceHarnessesStore.get().installing }
    delete rest[key]
    deviceHarnessesStore.set({ installing: rest })
    toast.error(`${harnessLabel(harness)} wasn't installed on ${name}`, {
      id: `device-install:${key}`,
      description: why,
      duration: ACTION_TOAST_MS,
      action: { label: "Try again", onClick: () => void installOnDevice(device, name, harness) },
    })
  }
  const answer = await getMako().deviceHarnessInstall(device, harness).catch((error: Error) => ({ kind: "failed" as const, why: errorMessage({ error }) }))
  if (answer.kind === "failed") return failed(answer.why)
  const until = Date.now() + INSTALL_MOST_MS
  for (let polls = 0; Date.now() < until; polls += 1) {
    const there = (await readDeviceHarnesses(device))?.harnesses.find((each) => each.harness === harness)
    if (there?.installed) return
    // Read once after it began: an install no longer under way there and still not installed stopped short.
    if (polls > 0 && there && !there.installing) return failed("The install there stopped before it finished.")
    await new Promise((resolve) => setTimeout(resolve, INSTALL_POLL_MS))
  }
  failed(`${name} didn't finish installing it.`)
}
