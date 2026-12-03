import { toast } from "sonner"
import { getMako, hasBridge } from "@/lib/bridge"
import type { ExternalEditor } from "@/lib/types"
import { store } from "@/state/session"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { localWords } from "@mako/protocol/computer-words"

export const desktop = {
  available(): boolean {
    return hasBridge()
  },

  /** Whether the host's machine has a file manager to show a path in. Components use `IfCanReveal`. */
  canReveal(): boolean {
    return store.get().machine.fileManager !== null
  },

  openUrl(url: string): Promise<void> {
    return getMako().openUrl(url)
  },

  /** Shows the path in the host's file manager; where there is none, says why instead of failing. */
  async revealPath(path: string): Promise<void> {
    const { machine } = store.get()
    if (machine.fileManager === null) {
      toast(machine.missing ?? "This machine has no file manager to show it in.", { id: "machine-missing" })
      return
    }
    return getMako().revealPath(path)
  },

  externalEditors(): Promise<ExternalEditor[]> {
    return getMako().externalEditors()
  },

  /**
   * Opens a path in the person's editor. In a cloud Thread's folder that is this Mac's copy, the worktree of a Thread
   * moved from here, which follows each cloud turn: said so. Without one, the host says why, beside Bring back to edit.
   */
  async openInEditor(path: string, editor?: string): Promise<void> {
    const { elsewhere, meta } = store.get()
    const folder = meta?.cwd
    const inCloudFolder = elsewhere !== undefined && folder !== undefined && (path === folder || path.startsWith(`${folder}/`))
    try {
      await getMako().openInEditor(path, editor)
    } catch (error) {
      if (!inCloudFolder) throw error
      toast(error instanceof Error ? error.message : String(error), { id: `open-elsewhere-${elsewhere}`, duration: ACTION_TOAST_MS, action: { label: "Bring back to edit", onClick: () => void import("@/state/cloud-moves").then(({ bringBack }) => bringBack(elsewhere)) } })
      return
    }
    if (inCloudFolder) toast(localWords("Opened this Mac's copy, as it was after its last turn in the cloud."), { id: `open-elsewhere-${elsewhere}` })
  },
}
