import { toast } from "sonner"
import { HERE_PLACE } from "@mako/host/contracts/run-places"
import { placeHarnessBlock, placeHarnessWords, type PlaceHarnessBlock } from "@mako/host/contracts/place-harnesses"
import { harnessLabel } from "@/lib/harness-label"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { cloudAccountStore } from "@/state/cloud-account"
import { installOnDevice, readDeviceHarnesses } from "@/state/device-harnesses"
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
  if (block.kind === "install") return installOnDevice(device, name, block.harness)
  if (block.kind === "sign-in") return signInOnDevice(device, name, block.harness)
  if (block.kind === "switch") return setComposerHarness(block.instead)
  chooseRunPlace(HERE_PLACE)
}

/**
 * Whether a send for a new Thread on `harness` is held here because it can't start on the device
 * (`placeHarnessBlock`), read from the device now: then the one notice says why with the action that fixes it. The
 * line beside the place says it before the send; this is for a send that came anyway, so the device is never asked to
 * refuse it. A device that couldn't be asked holds nothing.
 */
export async function heldForDevice(device: string, harness: string): Promise<boolean> {
  const catalog = await readDeviceHarnesses(device)
  const name = deviceName(device)
  const block = catalog && placeHarnessBlock(catalog, harness, currentHarnessOrder(), harnessLabel, name)
  if (!block) return false
  const words = placeHarnessWords(block, harnessLabel, name)
  toast.error(`${words.line} Your message is kept.`, {
    id: `new-thread-device:${device}:${block.harness}`,
    duration: ACTION_TOAST_MS,
    action: { label: words.action, onClick: () => void placeHarnessFix(device, name, block) },
  })
  return true
}
