import { useEffect, useState } from "react"
import { HistoryIcon } from "lucide-react"
import type { LostVersion } from "@mako/host/contracts/thread-changes"
import { AnchoredPopover, AnchoredTitle, type Anchor } from "@/components/ui/anchored"
import { formatBytes, formatRelative } from "@/lib/format"
import { homeRelative } from "@/lib/skill-matrix"
import { cn } from "@/lib/utils"
import { lostVersions, restoreVersion } from "@/state/lost-versions"

/**
 * The last version of each file a Thread wrote that the disk no longer has,
 * kept for 14 days: after a `git checkout -- .`, a hard reset or a dropped
 * stash. One button each writes it back. Not a history browser. It opens at the menu's row that asked for it.
 */
export function RestoreVersions({ thread, title, anchor, onClose }: { thread: string | undefined; title: string; anchor: Anchor; onClose: () => void }) {
  const [versions, setVersions] = useState<LostVersion[]>()
  const [busy, setBusy] = useState<number>()
  useEffect(() => {
    if (!thread) return
    let current = true
    void lostVersions(thread).then((found) => { if (current) setVersions(found) })
    return () => { current = false }
  }, [thread])
  return (
    <AnchoredPopover open={Boolean(thread)} onOpenChange={(open) => { if (!open) onClose() }} anchor={anchor} side="right" className="w-[min(30rem,calc(100vw-24px))]" data-restore-versions="">
      <div className="flex gap-2.5 px-4 pt-3.5">
        <HistoryIcon className="mt-1 size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
        <div className="min-w-0 flex-1">
          <AnchoredTitle>Restore a version</AnchoredTitle>
          <p className="mt-0.5 text-ui leading-relaxed text-muted-foreground">
            Files “{title}” wrote whose last version isn&rsquo;t on disk any more. Mako keeps them for 14 days.
          </p>
        </div>
      </div>
      {/* While it reads, the list keeps room for three rows: the popover is placed once and never moves after
          (`AnchoredPopover`), so a list that arrives fits where it was placed instead of being cut short. */}
      <ul className={cn("mx-4 mt-3 mb-4 max-h-80 divide-y divide-hairline overflow-y-auto border border-hairline bg-foreground/[0.025]", !versions && "min-h-28")}>
        {!versions ? <li className="flex h-8 items-center px-3 text-ui text-faint">Reading what Mako kept…</li> : null}
        {versions?.length === 0 ? <li className="flex h-8 items-center px-3 text-ui text-faint">Every version it wrote is on disk.</li> : null}
        {versions?.map((version) => (
          <li key={`${version.root}:${version.entry}`} className="flex h-9 items-center gap-2.5 px-3" data-lost-version={version.entry}>
            <span className="min-w-0 flex-1 truncate text-ui" title={version.path}>{homeRelative(version.path)}</span>
            <span className="shrink-0 text-label text-faint tabular-nums">
              {formatRelative(version.at)}{version.size === undefined ? "" : ` · ${formatBytes(version.size)}`}
            </span>
            <button
              type="button"
              disabled={busy !== undefined}
              onClick={() => {
                setBusy(version.entry)
                void restoreVersion(version).then((done) => {
                  setBusy(undefined)
                  if (done) setVersions((list) => list?.filter((item) => item !== version))
                })
              }}
              className="pressable h-6 shrink-0 px-2 text-label font-medium text-muted-foreground hover:bg-fill-hover hover:text-foreground disabled:opacity-40"
            >
              {busy === version.entry ? "Restoring…" : "Restore"}
            </button>
          </li>
        ))}
      </ul>
    </AnchoredPopover>
  )
}
