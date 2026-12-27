import { windowsPath } from "@mako/protocol/attribution"
import { CloudFinFolderSchema } from "@mako/protocol/cloud-fins"
import { localWords } from "@mako/protocol/computer-words"

/**
 * Why a cloud machine can't hold a Thread that works in `folder`, or undefined when it can. The machine makes the folder
 * at the device's own path, and the gateway refuses any other than `CloudFinFolderSchema`'s, however often it's asked:
 * so it's weighed here, by the same rule, before anything is asked.
 */
export function cloudFolderRefusal(folder: string): string | undefined {
  if (CloudFinFolderSchema.safeParse(folder).success) return undefined
  return localWords(windowsPath(folder)
    ? "Mako Cloud can't take a Thread that works in a Windows folder, so this one stays on this Mac."
    : "Mako Cloud takes only a Thread that works in a folder under /Users/<name> or /home/<name>, so this one stays on this Mac.")
}
