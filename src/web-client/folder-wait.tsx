import { folderHoldWords } from "@mako/host/contracts/folder-hold-words"
import { useFolderWait } from "@/state/folder-hold"
import { chooseFolder, folderPrimary, remakeFolder, waitWords } from "@/state/folder-recovery"

/**
 * The desk's folder line in the phone's dock (`useFolderHoldNotice`): what's gone and the one thing that brings it
 * back. A disk that isn't connected says it sends by itself; a worktree offers Remake worktree; a folder that moved
 * offers Choose folder, its path asked for, since a phone has no chooser for its Mac's folders.
 */
export function FolderWaitCard() {
  const wait = useFolderWait()
  if (!wait) return null
  const busy = wait.busy !== undefined
  const words = folderHoldWords(wait.hold)
  return (
    <div className="mx-auto flex w-full max-w-content flex-col gap-0.5 px-4 py-1 text-label text-faint" data-folder-hold={wait.hold.gone.kind} aria-busy={busy || undefined}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 truncate text-muted-foreground">{words.title}</span>
        {folderPrimary(wait) === "remake" ? (
          <button type="button" className="web-quiet-button shrink-0" disabled={busy} onClick={() => remakeFolder(wait)}>{wait.busy === "remake" ? "Remaking…" : "Remake worktree"}</button>
        ) : (
          <button type="button" className="web-quiet-button shrink-0" disabled={busy} onClick={() => chooseFolder(wait)}>{wait.busy === "choose" ? "Choosing…" : "Choose folder"}</button>
        )}
      </div>
      <p className="line-clamp-2">{wait.said ?? `${waitWords(wait.waiting)}. ${words.detail}`}</p>
    </div>
  )
}
