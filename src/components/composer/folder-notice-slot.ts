import type { ComposerNotice } from "@/extend/notices"
import { folderNoticeCode } from "@/desk/pieces"
import { useFolderWait } from "@/state/folder-hold"

/**
 * A notice producer (`registerNotice`): the line above the composer while this Thread's messages wait for its folder.
 * Its words, icons and actions (`folderNotice`) load once a Thread on screen has one; most windows never do, and none
 * of it is in their first paint.
 */
export function useFolderHoldNotice(): ComposerNotice | null {
  const wait = useFolderWait()
  const code = folderNoticeCode.use()
  if (!wait) return null
  if (!code) {
    void folderNoticeCode.read().catch(() => undefined)
    return null
  }
  return code.folderNotice(wait)
}
