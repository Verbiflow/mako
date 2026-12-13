import { holdCloud } from "@/state/cloud-recovery"
import { useEffect } from "react"
import { THREAD_WATCHED_MS } from "@mako/host/contracts/children"
import type { WebClient } from "./client"
import { ownerCall, type Owner } from "./start"

/**
 * Tells a Thread's owner the person watches it here: while its screen is open and this page is visible and focused,
 * said at once and each minute (`THREAD_WATCHED_MS`), and said stopped as it closes, hides or blurs. The owner holds an
 * Apex's Fins' results that ask nothing for the others still at work, except while someone watches the Apex's Thread
 * (`ThreadViewers`), as a desk's window says it (`bindThreadWatched`). Passive: a look wakes nothing, and an owner asleep
 * or from before the call says no, which is ignored.
 */
export function useThreadWatched(client: WebClient, conversation: string, owner: Owner, on: boolean): void {
  const ownerId = owner.kind === "cloud" ? owner.threadId : owner.deviceId
  const ownerKind = owner.kind
  useEffect(() => {
    if (!on) return
    const asked: Owner = ownerKind === "cloud" ? { kind: "cloud", threadId: ownerId } : { kind: "mac", deviceId: ownerId }
    const tell = (watched: boolean) => void ownerCall(client.gateway, client.deviceId, asked, "mako:thread-watched", [conversation, watched], { passive: true }).catch(error => { if (watched) holdCloud(conversation, { error }) })
    let watching = false
    let renewing: ReturnType<typeof setInterval> | undefined
    const sync = () => {
      const next = document.visibilityState === "visible" && document.hasFocus()
      if (next === watching) return
      watching = next
      clearInterval(renewing)
      renewing = undefined
      tell(next)
      if (next) renewing = setInterval(() => tell(true), THREAD_WATCHED_MS)
    }
    window.addEventListener("focus", sync)
    window.addEventListener("blur", sync)
    document.addEventListener("visibilitychange", sync)
    sync()
    return () => {
      window.removeEventListener("focus", sync)
      window.removeEventListener("blur", sync)
      document.removeEventListener("visibilitychange", sync)
      clearInterval(renewing)
      if (watching) tell(false)
    }
  }, [client, conversation, ownerKind, ownerId, on])
}
