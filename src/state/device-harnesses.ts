import { toast } from "sonner"
import type { SessionSettings } from "@mako/sessions/settings"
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
 * entry, and the chip lists this Mac's as it did.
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

/** Reads the device's harnesses now; undefined when it couldn't be asked, its last reading kept. */
export async function readDeviceHarnesses(device: string): Promise<PlaceHarnesses | undefined> {
  if (!hasBridge()) return undefined
  const read = await getMako().deviceHarnesses(device).catch(() => undefined)
  if (!read) return undefined
  const { byDevice, installing } = deviceHarnessesStore.get()
  const done = Object.keys(installing).filter((key) => key.startsWith(`${device}\0`) && read.harnesses.some((each) => chosenKey(device, each.harness) === key && each.installed))
  const still = { ...installing }
  for (const key of done) delete still[key]
  deviceHarnessesStore.set({ byDevice: { ...byDevice, [device]: read }, installing: still })
  return read
}

export function chooseDeviceModel(device: string, harness: string, model: string): void {
  const { chosen } = deviceHarnessesStore.get()
  const key = chosenKey(device, harness)
  deviceHarnessesStore.set({ chosen: { ...chosen, [key]: { ...chosen[key], model } } })
}

export function chooseDeviceAccount(device: string, harness: string, account: string): void {
  const { chosen } = deviceHarnessesStore.get()
  const key = chosenKey(device, harness)
  deviceHarnessesStore.set({ chosen: { ...chosen, [key]: { ...chosen[key], account } } })
}

/** The model (as settings) and account a start on a device runs with. */
export interface DeviceLoadout {
  tuning: SessionSettings
  account?: string
}

/**
 * What a start there runs with: the model chosen for it there, else the device's default (empty settings), and the
 * account chosen there, else the one the device starts new Threads on. Nothing of this Mac's models or accounts.
 */
export function deviceStartLoadout(device: string, harness: string): DeviceLoadout {
  const chosen = deviceHarnessesStore.get().chosen[chosenKey(device, harness)]
  const there = deviceHarnessesStore.get().byDevice[device]?.harnesses.find((each) => each.harness === harness)
  const model = chosen?.model && there?.models.some((each) => each.id === chosen.model) ? chosen.model : undefined
  const account = chosen?.account && there?.accounts.some((each) => each.name === chosen.account) ? chosen.account : undefined
  return { tuning: model ? { model } : {}, ...(account && { account }) }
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
