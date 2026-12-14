import { toast } from "sonner"
import { HERE_PLACE } from "@mako/host/contracts/run-places"
import { placeHarnessBlock, placeHarnessWords, type PlaceHarnessBlock } from "@mako/host/contracts/place-harnesses"
import { harnessLabel } from "@/lib/harness-label"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { cloudAccountStore } from "@/state/cloud-account"
import { chooseDeviceSetting, chosenKey, deviceHarnessesStore, installOnDevice, readDeviceHarnesses } from "@/state/device-harnesses"
import { signInOnDevice } from "@/state/device-sign-in"
import { currentHarnessOrder } from "@/state/harness-order"
import { chooseRunPlace } from "@/state/place-choice"
import { setComposerHarness } from "@/state/thread-tuning"

/** A device's name as the account lists it, for what the composer says of it. */
export function deviceName(device: string): string {
  return cloudAccountStore.get().devices?.list.find((each) => each.id === device)?.name ?? "That device"
}

/**
 * The one action that lets a new Thread on `block.harness` start on the device: install it there, sign it in there
 * from here, switch to the nearest harness that's ready there, or, with none, start it on this Mac.
 */
export function placeHarnessFix(device: string, name: string, block: PlaceHarnessBlock): Promise<void> | void {
  if (block.kind === "defaults") return chooseDeviceSetting(device, block.harness, block.choice)
  if (block.kind === "install") return installOnDevice(device, name, block.harness)
  if (block.kind === "sign-in") return signInOnDevice(device, name, block.harness)
  if (block.kind === "switch") return setComposerHarness(block.instead)
  chooseRunPlace(HERE_PLACE)
}

/** Check the exact choices sent. Only an unchosen model or account may take the device's default. */
export async function deviceStartLoadout(device: string, harness: string) {
  const key = chosenKey(device, harness)
  const chosen = deviceHarnessesStore.get().chosen[key]
  const catalog = await readDeviceHarnesses(device)
  const name = deviceName(device)
  const id = `new-thread-device:${device}:${harness}`
  if (!catalog) {
    toast.error(`Couldn't check ${harnessLabel(harness)} on ${name}. Your message is kept.`, {
      id, duration: ACTION_TOAST_MS,
      action: { label: "Refresh", onClick: () => void readDeviceHarnesses(device) },
    })
    return
  }
  if (chosen !== deviceHarnessesStore.get().chosen[key]) return
  const block = placeHarnessBlock(catalog, harness, currentHarnessOrder(), harnessLabel, name, chosen)
  if (!block) return { device, tuning: chosen?.model ? { model: chosen.model } : {}, ...(chosen?.account && { account: chosen.account }) }
  // The line by the picker already offers the reset. A lingering toast must never clear a newer choice.
  if (block.kind === "defaults") return
  const words = placeHarnessWords(block, harnessLabel, name)
  toast.error(`${words.line} Your message is kept.`, {
    id, duration: ACTION_TOAST_MS,
    action: { label: words.action, onClick: () => void placeHarnessFix(device, name, block) },
  })
}

/**
 * What fixes a move to the device that refused it for a harness it lacks: the install there of the first of the
 * Thread's `harnesses` it lacks and can install, in its action's words. Undefined when the device can't be asked or
 * has each of them, so the refusal keeps its Retry.
 */
export async function deviceMoveFix(device: string, name: string, harnesses: readonly string[]): Promise<{ harness: string; action: string } | undefined> {
  const catalog = await readDeviceHarnesses(device)
  if (!catalog) return undefined
  const block = harnesses.map((harness) => placeHarnessBlock(catalog, harness, [], harnessLabel, name)).find((each) => each?.kind === "install")
  return block?.kind === "install" ? { harness: block.harness, action: placeHarnessWords(block, harnessLabel, name).action } : undefined
}

/** Installs `harness` on the device for a refused move; whether the device then lists it installed. */
export async function installForMove(device: string, name: string, harness: string): Promise<boolean> {
  await installOnDevice(device, name, harness)
  return deviceHarnessesStore.get().byDevice[device]?.harnesses.some((each) => each.harness === harness && each.installed) === true
}
