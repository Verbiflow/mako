import { toast } from "sonner"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { localWords } from "@mako/protocol/computer-words"
import { bringBack } from "@/state/cloud-moves"

/**
 * Opens a path of a cloud Thread's folder here (`open`): this Mac's copy of it, the worktree of a Thread moved from here
 * that follows each cloud turn, and says so. Without one, the host says why, beside Bring back to edit.
 */
export async function openCloudCopy(conversation: string, open: () => Promise<void>, done: "opened" | "shown"): Promise<void> {
  try {
    await open()
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), { id: `open-elsewhere-${conversation}`, duration: ACTION_TOAST_MS, action: { label: "Bring back to edit", onClick: () => void bringBack(conversation) } })
    return
  }
  toast(localWords(done === "opened" ? "Opened this Mac's copy, as it was after its last turn in the cloud." : "Showed this Mac's copy, as it was after its last turn in the cloud."), { id: `open-elsewhere-${conversation}` })
}
