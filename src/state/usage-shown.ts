import { useEffect } from "react"
import { USAGE_SHOWN_MS } from "@mako/host/contracts/account-usage"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"
import { getMako, hasBridge } from "@/lib/bridge"
import { onWindowShown, windowShown } from "@/lib/window-shown"

/**
 * Whether this window shows a usage surface (Settings › Usage, the identity menu, the composer meter's popover), as
 * its host hears it. While one is open in a window someone can see, the host is told so at once and again each minute
 * (`USAGE_SHOWN_MS`), and reads the accounts in use again each minute for every window looking (`UsageViewers`); the
 * last one closing, or the window hidden, tells it this window stopped. A host from before the call refuses it, which
 * is ignored: its readings are read again only when something asks.
 */
let open = 0
let renewing: ReturnType<typeof setInterval> | undefined
let unheard: (() => void) | undefined

function tell(shown: boolean): void {
  if (!hasBridge()) return
  // An older preload has no such call.
  const bridge: Partial<Pick<MakoBridge, "usageShown">> = getMako()
  void bridge.usageShown?.(shown).catch(() => undefined)
}

function sync(): void {
  const looking = open > 0 && windowShown()
  if (looking && renewing === undefined) {
    tell(true)
    renewing = setInterval(() => tell(true), USAGE_SHOWN_MS)
  } else if (!looking && renewing !== undefined) {
    clearInterval(renewing)
    renewing = undefined
    tell(false)
  }
  if (open > 0) unheard ??= onWindowShown(sync)
  else {
    unheard?.()
    unheard = undefined
  }
}

/** Counts the calling surface as shown while it is mounted and `shown` holds. */
export function useUsageShown(shown = true): void {
  useEffect(() => {
    if (!shown) return
    open += 1
    sync()
    return () => {
      open -= 1
      sync()
    }
  }, [shown])
}
