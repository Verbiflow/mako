import { FolderXIcon, HardDriveIcon } from "lucide-react"
import { folderHoldWords } from "@mako/host/contracts/folder-hold-words"
import type { ComposerNotice, ComposerNoticeAction } from "@/extend/notices"
import type { FolderWait } from "@/state/folder-hold"
import { chooseFolder, folderPrimary, remakeFolder, waitWords } from "@/state/folder-recovery"

/**
 * The notice above the composer while this Thread's messages wait for its folder (`FolderHold`): what's gone, and the
 * one thing that brings it back. A disk that isn't connected needs nothing pressed: the host follows it and sends what
 * waits once it's mounted. A worktree Mako couldn't remake by itself offers Remake worktree; a folder that moved offers
 * Choose folder (the folder chooser on the desk, its path asked for in a browser). The message the person typed waits
 * in the queue below, and goes once the folder is there. Choose folder stays under ⋯ for the rest: a disk or a
 * worktree's project may have moved too.
 *
 * Read once a Thread on screen has a message waiting for its folder (`useFolderHoldNotice`), never in the first paint.
 */
export function folderNotice(wait: FolderWait): ComposerNotice {
  const words = folderHoldWords(wait.hold)
  return {
    id: `folder-hold:${wait.conversation}:${wait.hold.at}`,
    tone: wait.hold.gone.kind === "volume" ? "progress" : "caution",
    priority: 0,
    icon: wait.hold.gone.kind === "volume" ? <HardDriveIcon aria-hidden className="size-3.5 text-muted-foreground" /> : <FolderXIcon aria-hidden className="size-3.5 text-caution" />,
    title: words.title,
    description: wait.said ?? `${waitWords(wait.waiting)}. ${words.detail}`,
    detail: (
      <>
        <p>{wait.said ? `${wait.said} ` : ""}{words.detail}</p>
        <p className="mt-1.5 font-mono text-code break-all text-faint">{wait.hold.path}</p>
      </>
    ),
    actions: folderActions(wait),
    data: { "data-folder-hold": wait.hold.gone.kind, "data-folder-busy": wait.busy },
  }
}

function folderActions(wait: FolderWait): ComposerNoticeAction[] {
  const busy = wait.busy !== undefined
  const choose = () => chooseFolder(wait)
  const primary = folderPrimary(wait)
  if (primary === "remake")
    return [
      { label: wait.busy === "remake" ? "Remaking…" : "Remake worktree", primary: true, disabled: busy, onClick: () => remakeFolder(wait) },
      { label: "More", more: true, menu: [{ label: "Choose folder…", disabled: busy, onSelect: choose }] },
    ]
  if (primary === "choose") return [{ label: wait.busy === "choose" ? "Choosing…" : "Choose folder…", primary: true, disabled: busy, onClick: choose }]
  return [{ label: "More", more: true, menu: [{ label: "Choose folder…", disabled: busy, onSelect: choose }] }]
}
