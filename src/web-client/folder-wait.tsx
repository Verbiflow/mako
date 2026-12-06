import { waitWords } from "@/components/composer/folder-notice"
import { useFolderLine } from "@/state/folder-hold"

/**
 * The desk's folder line in the phone's dock (`useFolderHoldNotice`): what's gone and the one thing that brings it
 * back. A disk that isn't connected says it sends by itself; a worktree offers Remake worktree; a folder that moved
 * offers Choose folder, its path asked for, since a phone has no chooser for its Mac's folders.
 */
export function FolderWaitCard() {
  const line = useFolderLine()
  if (!line) return null
  const busy = line.busy !== undefined
  return (
    <div className="mx-auto flex w-full max-w-content flex-col gap-0.5 px-4 py-1 text-label text-faint" data-folder-hold={line.hold.gone.kind} aria-busy={busy || undefined}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 truncate text-muted-foreground">{line.title}</span>
        {line.primary === "remake" ? (
          <button type="button" className="web-quiet-button shrink-0" disabled={busy} onClick={() => line.remake()}>{line.busy === "remake" ? "Remaking…" : "Remake worktree"}</button>
        ) : (
          <button type="button" className="web-quiet-button shrink-0" disabled={busy} onClick={() => line.choose()}>{line.busy === "choose" ? "Choosing…" : "Choose folder"}</button>
        )}
      </div>
      <p className="line-clamp-2">{line.said ?? `${waitWords(line.waiting)}. ${line.detail}`}</p>
    </div>
  )
}
