import { getMako, hasBridge } from "@/lib/bridge"
import { setWindowCovered } from "@/lib/visible-animation"

/** Hands the desktop app's word on whether this window is covered (`window-covered`) to the motion gate. */
export function bindWindowCover(): (() => void) | undefined {
  if (!hasBridge()) return undefined
  return getMako().onEvent((event) => {
    if (event.type === "window-covered") setWindowCovered(event.covered)
  })
}
