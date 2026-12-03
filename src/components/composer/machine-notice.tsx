import { useEffect } from "react"
import type { ComposerNotice } from "@/extend/notices"
import { harnessLabel, useHarnessIdentity } from "@/lib/harness-label"
import { machineNoticeCode } from "@/desk/pieces"
import { activeAcp, useAcp } from "@/state/acp"
import { dismissMachineNotice, machineNoticeTurned, useCloudMachines } from "@/state/cloud-machines"

/**
 * Above the composer of a cloud Thread, on every device, only when the person's own work is affected (the gateway's
 * `cloud-machine-notice`): what a lost machine's save left out, said with the save's age; or a Thread that can't carry
 * on until they send a message. Everything else of the Thread's machine is routine and never shown. A lost machine's
 * notice goes by itself once the Thread's next turn has run and ended, since its agent went on from the save; a
 * put-away word stays away; a newer one shows. Its words are a piece of their own (`machine-notice-words.tsx`).
 */
export function useMachineNotice(): ComposerNotice | null {
  useHarnessIdentity()
  const key = useAcp((state) => activeAcp(state)?.key)
  const harness = useAcp((state) => (key ? state.conversations[key]?.harness : undefined))
  const running = useAcp((state) => {
    const conversation = key ? state.conversations[key] : undefined
    return conversation?.kind === "live" && conversation.session.status === "running"
  })
  const held = useCloudMachines((state) => (key ? state.notices[key] : undefined))
  // Its words load when a Thread has a notice to say: most windows never draw one.
  const words = machineNoticeCode.use()
  const lost = held && !held.dismissed && held.notice.state === "changes-lost"
  useEffect(() => {
    if (key && lost) machineNoticeTurned(key, running)
  }, [key, lost, running])
  if (!key || !held || held.dismissed) return null
  if (!words) {
    void machineNoticeCode.read().catch(() => undefined)
    return null
  }
  return words.machineNotice(held.notice, harness ? harnessLabel(harness) : "the agent", () => dismissMachineNotice(key))
}
