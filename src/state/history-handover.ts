import { toast } from "sonner"
import { getMako } from "@/lib/bridge"
import { readLive } from "@/state/live-recovery"

/**
 * A message whose history its provider refused goes on in a new session of the same harness and account, the
 * conversation handed over: the failure row's and the composer notice's button. Out of `acp`, which the desk's start set
 * carries whole (`scripts/check-desk-start-set.mjs`).
 */
export async function continueWithHistory(conversationId: string, requestId: string): Promise<boolean> {
  try {
    const snapshot = await readLive(conversationId, () => getMako().liveContinueWithHistory(conversationId, requestId))
    if (!snapshot) toast("This conversation can't go on in a new session now")
    return Boolean(snapshot)
  } catch (error) {
    toast.error("This conversation didn't go on", { description: error instanceof Error ? error.message : String(error) })
    return false
  }
}
