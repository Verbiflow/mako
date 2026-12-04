import { agentAsksCode } from "@/desk/pieces"
import { activeLiveAcp, useAcp } from "@/state/acp"

/**
 * The agent's asks over the composer (`AgentAsks`), whose cards and words load once a Thread on screen has one: most
 * windows start with none, and none of it is in their first paint.
 */
export function AgentAsksSlot() {
  const asking = useAcp((state) => (activeLiveAcp(state)?.control?.asks?.length ?? 0) > 0)
  const code = agentAsksCode.use()
  if (!asking) return null
  if (!code) {
    void agentAsksCode.read().catch(() => undefined)
    return null
  }
  return <code.AgentAsks />
}
