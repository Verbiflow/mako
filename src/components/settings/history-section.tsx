import { useEffect, useState } from "react"
import { toast } from "sonner"
import type { BackupEntry } from "@mako/host/contracts/backup-history"
import { Action } from "@/components/ui/kit"
import { Skeleton } from "@/components/ui/skeleton"
import { copyAge } from "@/lib/format"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { readBackups, restoreBackup } from "@/state/backups"

/*
 * Settings › History: what Mako replaced or removed for you, newest first. A skill a sync, an agent or a removal took
 * away, and a harness's own settings file as it was before Mako wrote it. Restore puts one back; what was there is
 * kept in turn, so it's listed here too.
 */

const KIND_WORDS = { skill: "Skill", config: "Settings file" } as const

/** A path as a person reads it: the home folder as `~`. */
function shown(path: string): string {
  const home = /^\/(?:Users|home)\/[^/]+/.exec(path)?.[0]
  return home ? `~${path.slice(home.length)}` : path
}

export function HistorySection() {
  const [kept, setKept] = useState<BackupEntry[] | undefined>()
  const [failed, setFailed] = useState(false)
  const [again, setAgain] = useState(0)
  useEffect(() => {
    let live = true
    void readBackups().then((entries) => {
      if (!live) return
      if (entries) setKept(entries)
      else setFailed(true)
    })
    return () => { live = false }
  }, [again])
  const restore = async (entry: BackupEntry) => {
    const done = await restoreBackup(entry.id)
    if ("refused" in done) {
      toast(`Couldn't restore ${entry.name}`, { description: done.why, duration: ACTION_TOAST_MS })
      return
    }
    toast(`Restored ${entry.name}`, { description: "What was there is kept in History.", duration: ACTION_TOAST_MS })
    setAgain((count) => count + 1)
  }
  return (
    <div data-history-section className="flex flex-col gap-8">
      <p className="max-w-[34rem] text-label leading-relaxed text-muted-foreground">
        Skills and settings files as they were before Mako changed or removed them. Restore puts one back, and keeps
        what's there now here too.
      </p>
      {!kept ? (
        failed ? (
          <p className="flex items-center gap-2 text-label text-faint">
            Mako couldn't read its history.
            <Action size="xs" tone="quiet" onClick={() => { setFailed(false); setAgain((count) => count + 1) }}>Read again</Action>
          </p>
        ) : (
          <div className="flex flex-col gap-3" aria-hidden>
            <Skeleton className="h-3 w-40" />
            <Skeleton className="h-3 w-72" />
          </div>
        )
      ) : kept.length === 0 ? (
        <p data-history-none className="text-label text-faint">Nothing yet. When Mako replaces or removes a skill or a settings file, the earlier one is kept here.</p>
      ) : (
        <section aria-label="History" className="flex flex-col gap-1">
          {kept.map((entry) => (
            <div key={entry.id} data-history-entry={entry.id} className="group/history flex items-baseline gap-3 px-2 py-2 transition-colors duration-100 hover:bg-fill-hover focus-within:bg-fill-hover">
              <div className="min-w-0 flex-1">
                <p className="truncate text-ui text-foreground">{entry.name}</p>
                <p className="mt-0.5 truncate text-label text-faint">{KIND_WORDS[entry.kind]} · {shown(entry.target)} · {copyAge(entry.at)}</p>
              </div>
              <span className="shrink-0 opacity-0 transition-opacity duration-100 group-hover/history:opacity-100 group-focus-within/history:opacity-100">
                <Action size="xs" tone="quiet" data-history-restore onClick={() => void restore(entry)}>Restore</Action>
              </span>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
