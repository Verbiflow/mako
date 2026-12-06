import { FolderXIcon, HardDriveIcon } from "lucide-react"
import type { ComposerNotice, ComposerNoticeAction } from "@/extend/notices"
import { useFolderLine, type FolderLine } from "@/state/folder-hold"

/**
 * The notice above the composer while this Thread's messages wait for its folder (`FolderHold`): what's gone, and the
 * one thing that brings it back. A disk that isn't connected needs nothing pressed: the host follows it and sends what
 * waits once it's mounted. A worktree Mako couldn't remake by itself offers Remake worktree; a folder that moved offers
 * Choose folder (the folder chooser on the desk, its path asked for in a browser). The message the person typed waits
 * in the queue below, and goes once the folder is there. Choose folder stays under ⋯ for the rest: a disk or a
 * worktree's project may have moved too.
 *
 * A notice producer (`registerNotice`).
 */
export function useFolderHoldNotice(): ComposerNotice | null {
  const line = useFolderLine()
  if (!line) return null
  return {
    id: `folder-hold:${line.conversation}:${line.hold.at}`,
    tone: line.hold.gone.kind === "volume" ? "progress" : "caution",
    priority: 0,
    icon: line.hold.gone.kind === "volume" ? <HardDriveIcon aria-hidden className="size-3.5 text-muted-foreground" /> : <FolderXIcon aria-hidden className="size-3.5 text-caution" />,
    title: line.title,
    description: line.said ?? `${waitWords(line.waiting)}. ${line.detail}`,
    detail: (
      <>
        <p>{line.said ? `${line.said} ` : ""}{line.detail}</p>
        <p className="mt-1.5 font-mono text-code break-all text-faint">{line.hold.path}</p>
      </>
    ),
    actions: folderActions(line),
    data: { "data-folder-hold": line.hold.gone.kind, "data-folder-busy": line.busy },
  }
}

/** "1 message waits for it". */
export function waitWords(waiting: number): string {
  return `${waiting === 1 ? "1 message waits" : `${waiting} messages wait`} for it`
}

function folderActions(line: FolderLine): ComposerNoticeAction[] {
  const busy = line.busy !== undefined
  const choose = () => line.choose()
  if (line.primary === "remake")
    return [
      { label: line.busy === "remake" ? "Remaking…" : "Remake worktree", primary: true, disabled: busy, onClick: () => line.remake() },
      { label: "More", more: true, menu: [{ label: "Choose folder…", disabled: busy, onSelect: choose }] },
    ]
  if (line.primary === "choose") return [{ label: line.busy === "choose" ? "Choosing…" : "Choose folder…", primary: true, disabled: busy, onClick: choose }]
  return [{ label: "More", more: true, menu: [{ label: "Choose folder…", disabled: busy, onSelect: choose }] }]
}
