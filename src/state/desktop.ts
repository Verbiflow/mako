import { toast } from "sonner"
import { getMako, hasBridge } from "@/lib/bridge"
import type { ExternalEditor } from "@/lib/types"
import { store, useSession } from "@/state/session"
import type { TranscriptFileSource } from "./transcript-owner"

/** Only the matching workspace can ask the host to open its verified local copy of a remote file. */
export function useCanOpenHere(source: TranscriptFileSource, path?: string): boolean {
  return useSession(({ elsewhere, meta }) => !source.owner?.remote || (
    !!source.liveId && source.liveId === elsewhere && !!meta?.cwd && !!path && path.startsWith(`${meta.cwd}/`) && !path.split(/[\\/]/).includes("..")
  ))
}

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

  /**
   * Shows the path in the host's file manager; where there is none, says why instead of failing. In a cloud Thread's
   * folder it is this Mac's copy that shows, or none (`inCloudCopy`).
   */
  async revealPath(path: string): Promise<void> {
    const { machine } = store.get()
    if (machine.fileManager === null) {
      toast(machine.missing ?? "This machine has no file manager to show it in.", { id: "machine-missing" })
      return
    }
    return inCloudCopy(path, () => getMako().revealPath(path), "shown")
  },

  /** Shows the path in the host's file manager, a document too, where `revealPath` would open it in its app. */
  async showInFolder(path: string): Promise<void> {
    const { machine } = store.get()
    if (machine.fileManager === null) {
      toast(machine.missing ?? "This machine has no file manager to show it in.", { id: "machine-missing" })
      return
    }
    return inCloudCopy(path, () => getMako().revealPath(path, "folder"), "shown")
  },

  externalEditors(): Promise<ExternalEditor[]> {
    return getMako().externalEditors()
  },

  /** Opens a path in the person's editor; in a cloud Thread's folder, this Mac's copy of it, or none (`inCloudCopy`). */
  openInEditor(path: string, editor?: string): Promise<void> {
    return inCloudCopy(path, () => getMako().openInEditor(path, editor), "opened")
  },
}

/** Opens `path` here; in a cloud Thread's folder, through `cloud-copy`, loaded only then and kept out of the desk's start. */
function inCloudCopy(path: string, open: () => Promise<void>, done: "opened" | "shown"): Promise<void> {
  const { elsewhere, meta } = store.get()
  const folder = meta?.cwd
  if (elsewhere === undefined || folder === undefined || (path !== folder && !path.startsWith(`${folder}/`))) return open()
  return import("@/state/cloud-copy").then(({ openCloudCopy }) => openCloudCopy(elsewhere, open, done))
}
