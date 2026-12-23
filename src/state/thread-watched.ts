import { cloudHold, holdCloud } from "./cloud-recovery"
import { THREAD_WATCHED_MS } from "@mako/host/contracts/children"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"
import { getMako, hasBridge } from "@/lib/bridge"
import { hydrateLive } from "./live-recovery"
import { acpStore, railAcpStore } from "@/state/acp-state"

/**
 * Tells the host which conversation the person watches in this window: the one on screen while the window is visible
 * and focused, said at once and again each minute (`THREAD_WATCHED_MS`), and said stopped when it moves off, blurs or
 * hides. The host holds an Apex's Fins' results that ask nothing for its other Fins still at work, except while someone
 * watches the Apex's Thread (`ThreadViewers`). A host from before the call refuses it, which is ignored: it holds as
 * before.
 */
export function bindThreadWatched(): () => void {
  let told: string | undefined
  let renewing: ReturnType<typeof setInterval> | undefined
  const tell = (conversation: string, watched: boolean) => {
    if (!hasBridge() || (watched && cloudHold(conversation))) return
    // An older preload has no such call.
    const bridge: Partial<Pick<MakoBridge, "threadWatched">> = getMako()
    void bridge.threadWatched?.(conversation, watched).catch(error => { if (watched) holdCloud(conversation, { error }) })
  }
  const sync = (event?: Event) => {
    const focused = document.visibilityState === "visible" && document.hasFocus()
    const next = focused ? railAcpStore.get().activeKey ?? undefined : undefined
    if (next === told) return
    if (told !== undefined) tell(told, false)
    clearInterval(renewing)
    renewing = undefined
    told = next
    if (next === undefined) return
    // A blur released the copy's handles and its wake check. Rejoin on focus, never on lease renewal.
    const held = acpStore.get().conversations[next]
    if (event && held?.kind === "live" && (held.copy || held.readRefusal)) void hydrateLive(next, false, false, false, "focus")
    tell(next, true)
    renewing = setInterval(() => tell(next, true), THREAD_WATCHED_MS)
  }
  window.addEventListener("focus", sync)
  window.addEventListener("blur", sync)
  document.addEventListener("visibilitychange", sync)
  const unsubscribe = railAcpStore.subscribe(() => sync())
  sync()
  return () => {
    window.removeEventListener("focus", sync)
    window.removeEventListener("blur", sync)
    document.removeEventListener("visibilitychange", sync)
    unsubscribe()
    clearInterval(renewing)
    if (told !== undefined) tell(told, false)
    told = undefined
  }
}
