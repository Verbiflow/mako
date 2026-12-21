import { useState } from "react"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { acpStore, actionableFins, agentAccess, useRailAcp } from "@/state/acp-state"
import { cancelLanding } from "@/state/fin-landing"
import { cn } from "@/lib/utils"

/**
 * Cancel at the end of a Fin's row while Mako lands its pull request, always shown: the merge comes by itself, so a
 * person who doesn't want it shouldn't have to find the way to say so. Gone once GitHub was asked to merge, when it's
 * too late; out of the merge queue, the host tries and says if it was.
 */
export function LandCancel({ agent, conversation, touch = false, className }: {
  agent: NativeAgent
  /** The conversation of the Thread that started it: its host does the landing. */
  conversation: string | undefined
  /** A phone's: a finger's size. */
  touch?: boolean
  className?: string
}) {
  const access = useRailAcp((state) => agentAccess(conversation ? state.conversations[conversation] : undefined))
  const [cancelling, setCancelling] = useState(false)
  const landing = agent.child?.landing
  if (!landing || landing.phase === "merging" || !conversation || access === "read-only") return null
  return (
    <button
      type="button"
      data-land-cancel={agent.child?.thread}
      disabled={cancelling}
      title={landing.phase === "queued" ? `Take ${landing.pull} out of the merge queue` : `Don't merge ${landing.pull}`}
      aria-label={`Cancel landing ${landing.pull}`}
      onClick={() => {
        if (!actionableFins(acpStore.get(), conversation)?.includes(agent)) return
        setCancelling(true)
        void cancelLanding(conversation, agent.nativeId).finally(() => setCancelling(false))
      }}
      className={cn("pressable shrink-0 px-2 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground disabled:opacity-50", touch ? "min-h-8 px-3 pointer-coarse:min-h-11" : "h-7", className)}
    >
      Cancel
    </button>
  )
}
