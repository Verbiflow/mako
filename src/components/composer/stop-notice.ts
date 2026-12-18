import type { ComposerNotice } from "@/extend/notices"
import { activeLiveAcp, useAcp } from "@/state/acp-state"
import { useCloudHold } from "@/state/cloud-recovery"
import { checkStop, retryStop } from "@/state/live-stop"

/** An unanswered Stop belongs to the work it was for, even when the person has switched away and back. */
export function useStopNotice(): ComposerNotice | null {
  const key = useAcp(state => state.activeKey)
  const stop = useAcp(state => activeLiveAcp(state)?.stop)
  const held = useCloudHold(key ?? undefined)
  if (held || !stop || !key) return null
  const work = stop.background ? "background work" : "turn"
  const id = "stop-status"
  switch (stop.phase) {
    case "pending": return { id, tone: "progress", priority: 0, title: "Waiting for the agent to confirm Stop" }
    case "checking": return { id, tone: "progress", priority: 0, title: "Checking the agent’s status" }
    case "refused": return {
      id, tone: "caution", title: "Stop didn’t go through", description: stop.reason,
      actions: [{ label: "Try Stop again", onClick: () => retryStop(key, stop) }],
    }
    case "requested":
    case "unknown": return {
      id, priority: 0, tone: stop.phase === "requested" ? "info" : "caution",
      title: stop.phase === "requested" ? "Stop requested" : "Stop wasn’t confirmed",
      description: `The ${work} may still be running. Checking status won’t send another Stop.`,
      actions: [{ label: "Check status", onClick: () => void checkStop(key, stop) }],
    }
  }
}
