import { useState } from "react"
import { FolderOpenIcon, Trash2Icon } from "lucide-react"
import type { ReclaimItem, ReclaimPlan } from "@mako/host/contracts/storage"
import type { SyncStatus } from "@mako/host/contracts/sync-status"
import { Action, ListCard, ListCardRow } from "@/components/ui/kit"
import { formatBytes } from "@/lib/format"

/** How many of what goes the confirmation lists by name; the rest are counted. */
const LISTED = 8

const sum = (items: readonly ReclaimItem[]) => items.reduce((total, item) => total + (item.bytes ?? 0), 0)

type History = NonNullable<Extract<SyncStatus, { tiers: unknown }>["history"]>

/**
 * The whole history's upload while it runs (`SyncStatus.history`), in one calm line: a Session's records leave this Mac
 * for the cold tier only once the account holds them whole, so this is what the cold tier waits on. Nothing once every
 * Session is there, or off the cloud plan, where there's no history to send.
 */
function historyLine(history: History | undefined): string | null {
  if (!history || history.sessions === 0 || history.whole >= history.sessions) return null
  return `Sending your history to your account: ${history.whole.toLocaleString("en-US")} of ${history.sessions.toLocaleString("en-US")} Sessions`
}

/** Plans may include folders outside the measured roots, so never subtract them from measured usage. */
export function StorageFreeUp({ plan, busy, onFree, history }: {
  /** The whole history's upload, from `mako:sync-status`; absent off the cloud plan. */
  history?: History
  plan: ReclaimPlan | null
  busy: boolean
  onFree: (ids: string[]) => void
}) {
  const [confirming, setConfirming] = useState(false)
  const now = plan?.items.filter((item) => item.class === "now") ?? []
  const approve = plan?.items.filter((item) => item.class === "approve") ?? []
  const estimated = sum(now)
  // The cold tier, on the cloud plan: Threads quiet past the days, whose worktrees go to the account as they stand.
  const cold = now.filter((item) => item.store === "cold")
  return (
    <div className="mb-3 bg-raised px-3 py-2.5" data-storage-free-up>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="text-label text-muted-foreground">Can go now <span className="font-mono tabular-nums">{plan ? formatBytes(estimated) : "…"}</span></span>
        <span className="text-label text-muted-foreground">With your OK <span className="font-mono tabular-nums">{plan ? formatBytes(sum(approve)) : "…"}</span></span>
        {cold.length ? <span className="text-label text-muted-foreground" data-storage-cold>Includes restorable data <span className="font-mono tabular-nums">{formatBytes(sum(cold))}</span></span> : null}
      </div>
      <p className="mt-1 text-label text-faint">Folder sizes are estimates. Removing shared files may free less space.</p>
      {historyLine(history) ? <p className="mt-1 text-label text-faint" data-storage-history>{historyLine(history)}</p> : null}
      {estimated > 0 ? (
        <div className="mt-2">
          {confirming ? (
            <ListCard>
              {now.slice(0, LISTED).map((item) => (
                <ListCardRow key={item.id} className="flex items-center gap-3">
                  <span className="min-w-0 flex-1 truncate text-label text-foreground">{item.label}</span>
                  <span className="truncate text-label text-faint">{item.reason}</span>
                  <span className="w-16 shrink-0 text-right font-mono text-label text-muted-foreground tabular-nums">{item.bytes === null ? "…" : formatBytes(item.bytes)}</span>
                </ListCardRow>
              ))}
              {now.length > LISTED ? <ListCardRow className="text-label text-faint">And {now.length - LISTED} more, {formatBytes(sum(now.slice(LISTED)))}.</ListCardRow> : null}
              <ListCardRow className="flex items-center gap-2">
                <span className="flex-1 text-label text-faint">Each is looked at again first; anything in use or holding work by then stays.</span>
                <Action tone="tonal" size="xs" onClick={() => setConfirming(false)}>Cancel</Action>
                <Action tone="tonal" size="xs" className="text-negative" disabled={busy} onClick={() => { setConfirming(false); onFree(now.map((item) => item.id)) }}>
                  <Trash2Icon className="size-3" />
                  Remove {now.length} ({formatBytes(estimated)})
                </Action>
              </ListCardRow>
            </ListCard>
          ) : (
            <Action tone="tonal" size="xs" disabled={busy} onClick={() => setConfirming(true)}>
              <FolderOpenIcon className="size-3" />
              Review folders
            </Action>
          )}
        </div>
      ) : null}
    </div>
  )
}
