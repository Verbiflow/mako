import type { EncodedValue } from "./runtime-value.js"
import { UNSTATED_MACHINE_OFFER, type MachineOffer } from "./machine-offer.js"
import type { BootPayload } from "./host-events-boot.js"

/**
 * What the desktop app adds to a window's `mako:boot` (`BootPayload.desktop`): it answers the folder chooser with
 * its own dialog, whatever the host's machine offers, and in development says the source tree its renderer comes
 * from, whatever the host says.
 */
export interface DesktopBoot {
  chooseFolder: true
  sourceRoot?: string
}

/**
 * The host's boot with the desktop's word added as one more field, by text: main never reads the host's answer, a
 * few hundred KB with many Threads. Before, it decoded the boot and encoded it again to set one field, once per
 * window open. A boot that isn't an object's text (none is) crosses as it came.
 */
export function withDesktopBoot(encoded: EncodedValue, desktop: DesktopBoot): EncodedValue {
  if (encoded === undefined || !encoded.startsWith("{") || !encoded.endsWith("}")) return encoded
  const field = `"desktop":${JSON.stringify(desktop)}`
  return encoded === "{}" ? `{${field}}` : `${encoded.slice(0, -1)},${field}}`
}

/** What a window takes from its boot of the machine it's on. */
export interface BootMachine {
  machine: MachineOffer
  sourceRoot: string | undefined
}

/** The host's machine, with what the window's own app answers. */
export function bootMachine(boot: Pick<BootPayload, "machine" | "sourceRoot" | "desktop">): BootMachine {
  const machine = boot.machine ?? UNSTATED_MACHINE_OFFER
  if (!boot.desktop) return { machine, sourceRoot: boot.sourceRoot }
  return { machine: { ...machine, chooseFolder: boot.desktop.chooseFolder }, sourceRoot: boot.desktop.sourceRoot }
}
