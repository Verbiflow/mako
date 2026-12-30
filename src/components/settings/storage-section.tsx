import { useCallback, useEffect, useRef, useState } from "react"
import { FolderOpenIcon, RefreshCwIcon, Trash2Icon } from "lucide-react"
import type { ScratchBudget, StorageBudgetSettings, StorageCollection, StoragePart, StorageReport } from "@mako/host/contracts/storage"
import { Action, Chip, IconAction, ListCard, ListCardRow, MendLine, Meter } from "@/components/ui/kit"
import { mend, type Mend } from "@/lib/mend"
import { IfCanReveal } from "@/components/ui/machine-gate"
import { Shimmer } from "@/components/ui/shimmer"
import { formatBytes, formatRelative } from "@/lib/format"
import { desktop } from "@/state/desktop"
import { freeStorage, planStorage, readStorage, reclaimStorage, setStorageBudget, storageReads } from "@/state/storage"
import { TidyDesk } from "@/components/inbox/tidy-desk"
import { useTidyProposals } from "@/state/tidy"
import { TidyStorageList } from "@/components/tidy-storage"
import { StorageReview, ReclaimHistory } from "./storage-reclaim"
import { LocalRetention, StorageRetention } from "./storage-retention"
import type { SyncStatus } from "@mako/host/contracts/sync-status"
import { bringBackWorktree, saveWorktreeRetention } from "@/state/worktrees"
import type { WorktreeRetentionEdit, WorktreeRetentionReport } from "@mako/host/contracts/thread-worktrees"
import { localWords } from "@mako/protocol/computer-words"
import { syncStatus, useSyncStatus } from "@/state/sync-status"
import { DoneScratchReview } from "./done-scratch-review"

/** How often the section reads the report while a preview or a removal runs behind it. */
const FOLLOW_MS = 1500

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

const TRIGGERS = {
  scheduled: "on its schedule",
  person: "when you asked",
  "low disk": "when the disk ran low",
} satisfies Record<StorageCollection["trigger"], string>

/** Every Thread's scratch against its budget, under the folder that holds it. */
function scratchLine(scratch: ScratchBudget): string {
  const over = scratch.usedBytes > scratch.bytes
  const freed = scratch.freedBytes ? `; its last pass freed ${formatBytes(scratch.freedBytes)} of the longest quiet Threads'` : ""
  return `Scratch holds ${formatBytes(scratch.usedBytes)} of its ${formatBytes(scratch.bytes)} budget${over && !scratch.freedBytes ? ", over it: what's in use or quiet under half a day stays" : ""}${freed}.`
}

function PartRow({ part, largest, scratch }: { part: StoragePart; largest: number; scratch?: ScratchBudget }) {
  return (
    <ListCardRow className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-ui text-foreground">{part.label}</span>
          {part.collected ? <Chip tone="positive">Collected by Mako</Chip> : null}
        </div>
        {part.detail ? <div className="mt-0.5 text-label text-faint">{part.detail}</div> : null}
        {scratch ? <div className="mt-0.5 text-label text-muted-foreground" data-scratch-budget>{scratchLine(scratch)}</div> : null}
        <Meter className="mt-1.5" value={largest ? part.bytes / largest : 0} />
      </div>
      <span className="w-20 shrink-0 text-right font-mono text-label text-muted-foreground tabular-nums">{formatBytes(part.bytes)}</span>
      <IfCanReveal>
        <IconAction label="Show the folder" size="xs" disabled={!part.path} onClick={() => void desktop.revealPath(part.path)}>
          <FolderOpenIcon />
        </IconAction>
      </IfCanReveal>
    </ListCardRow>
  )
}

function collectionLine(collection: StorageCollection, parts: readonly StoragePart[]): string {
  const label = parts.find((part) => part.id === collection.part)?.label ?? collection.part
  const age = formatRelative(collection.at)
  const when = age ? (age === "now" ? "just now" : `${age} ago`) : ""
  if (collection.error) return `${label}: couldn't collect ${when}: ${collection.error}`
  const left = collection.skipped ? `, ${collection.skipped} left for later` : ""
  return `${label}: freed ${formatBytes(collection.freedBytes)} ${when}, ${TRIGGERS[collection.trigger]} (${collection.collected} looked at${left})`
}

/**
 * What Mako keeps on this Mac: the disk, what each store could give back by how expendable it is (with a preview of
 * exactly what goes), the Threads and projects holding most, each folder's size, and how long each store keeps things.
 */
export function StorageSection() {
  const proposals = useTidyProposals()
  const [reviewing, setReviewing] = useState(false)
  const [report, setReport] = useState<StorageReport | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [failure, setFailure] = useState<Mend | null>(null)
  const [busy, setBusy] = useState<"measuring" | "freeing" | null>("measuring")
  const follow = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [retention, setRetention] = useState<WorktreeRetentionReport | null>(null)
  const [retentionFailure, setRetentionFailure] = useState<Mend | null>(null)
  // The whole history's upload, which the cold tier waits on: read while the section is open.
  const sync = useSyncStatus((state) => state.status)
  useEffect(() => syncStatus.watch(), [])
  const history = historyLine(sync && "history" in sync ? sync.history : undefined)

  // Each step that fails says so with the one that tries it again; a report already read stays, with its age.
  const settle = useCallback(function settle(line: string, work: () => Promise<StorageReport>): void {
    void work().then(
      (next) => { setReport(next); setFailure(null) },
      (reason) => setFailure(mend(line, reason, "Try again", () => settle(line, work))),
    ).finally(() => setBusy(null))
  }, [])
  const readRetention = useCallback(function readRetention() {
    setRetentionFailure(null)
    void storageReads.worktrees().then(setRetention, (reason) => {
      setRetentionFailure(mend("Worktree settings weren't read", reason, "Read again", readRetention))
    })
  }, [])
  const saveRetention = (edit: WorktreeRetentionEdit) => {
    void saveWorktreeRetention(edit).then((next) => {
      setRetention(next)
      setRetentionFailure(null)
      if (edit.kind === "days") settle("What can go wasn't looked at", planStorage)
    }, (reason) => {
      // A failed preview may follow a successful write. Read back before accepting more edits.
      setRetention(null)
      setRetentionFailure(mend("Check which changes were saved", reason, "Read again", readRetention))
    })
  }
  // A saved worktree made again now: its row goes once it's back; one that can't come back says why, with the retry.
  const bringBack = async (path: string): Promise<void> => {
    try {
      const restored = await bringBackWorktree(path)
      if (restored?.kind === "failed") throw new Error(restored.why)
      setRetention(await storageReads.worktrees())
      setRetentionFailure(null)
    } catch (reason) {
      setRetentionFailure(mend("That worktree didn't come back", reason, "Try again", () => void bringBack(path)))
    }
  }
  useEffect(() => {
    readRetention()
    settle("What can go wasn't looked at", storageReads.plan)
    settle("Mako's folders weren't measured", storageReads.measure)
  }, [readRetention, settle])
  // A preview or a removal runs behind its answer: read the report until neither runs.
  useEffect(() => {
    if (!report?.planning && !report?.reclaiming) return undefined
    follow.current = setTimeout(() => settle("Mako's folders weren't measured", () => readStorage(false)), FOLLOW_MS)
    return () => clearTimeout(follow.current)
  }, [report, settle])
  const remove = (ids: string[]) => {
    setSubmitting(true)
    void reclaimStorage("now", ids).then(
      next => { setReport(next); setFailure(null) },
      reason => setFailure(mend("Check what was removed", reason, "Read again", () => settle("Storage wasn't read", () => readStorage(false)))),
    ).finally(() => setSubmitting(false))
  }
  const budget = (next: StorageBudgetSettings) => settle("The setting wasn't saved", () => setStorageBudget(next))
  const act = (kind: "measuring" | "freeing", work: () => Promise<StorageReport>) => {
    setBusy(kind)
    settle(kind === "measuring" ? "Mako's folders weren't measured" : "Space wasn't freed", work)
  }

  const disk = report?.disk
  const low = disk ? disk.freeBytes < (report?.lowBytes ?? 0) : false
  const parts = report?.parts ?? []
  const total = parts.reduce((sum, part) => sum + part.bytes, 0)
  const largest = parts[0]?.bytes ?? 0

  return (
    <div className="flex flex-col gap-6" data-storage>
      <section>
        <h3 className="text-ui font-medium">{localWords("On this Mac")}</h3>
        {retention ? (
          <LocalRetention days={retention.settings.days} onDays={(days) => saveRetention({ kind: "days", days })} />
        ) : null}
        {retentionFailure ? <MendLine mend={retentionFailure} /> : null}

        {disk ? (
          <div className="mb-3 bg-raised px-3 py-2.5">
            <div className="flex items-baseline gap-2">
              <span className="flex-1 text-ui text-foreground">{formatBytes(disk.freeBytes)} free of {formatBytes(disk.totalBytes)}</span>
              {total ? <span className="text-label text-faint">Mako uses {formatBytes(total)}</span> : null}
            </div>
            <Meter className="mt-2" tone={low ? "negative" : "neutral"} value={disk.totalBytes ? 1 - disk.freeBytes / disk.totalBytes : 0} />
            {total ? (
              <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-label text-muted-foreground">
                {parts.slice(0, 3).map(part => (
                  <span key={part.path}>{part.label} <span className="tabular-nums text-foreground">{formatBytes(part.bytes)}</span></span>
                ))}
              </p>
            ) : null}
            {low ? (
              <p className="pt-2 text-label text-negative">
                Under {formatBytes(report?.lowBytes ?? 0)} free. {report?.budget.autoFree ? "Automatic cleanup is on." : "Automatic cleanup is off."} Review storage below.
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="mb-2 flex flex-wrap items-center gap-2">
          <span className="flex-1 text-label text-faint">
            {busy === "measuring" || report?.measuring ? <Shimmer text="Measuring…" /> : report?.at ? `Measured ${formatRelative(report.at) === "now" ? "just now" : `${formatRelative(report.at)} ago`}` : ""}
          </span>
          <Action tone="tonal" size="xs" disabled={busy !== null} onClick={() => act("measuring", () => readStorage(true))}>
            <RefreshCwIcon className="size-3" />
            Measure again
          </Action>
          <Action
            tone="tonal"
            size="xs"
            disabled={busy !== null || report?.collecting === true}
            title="Removes what Mako's collectors find nothing reads anymore, in stores no session has open"
            onClick={() => act("freeing", freeStorage)}
          >
            <Trash2Icon className="size-3" />
            {busy === "freeing" || report?.collecting ? "Freeing…" : "Free up space"}
          </Action>
        </div>

        {history ? <p className="mt-1 text-label text-faint" data-storage-history>{history}</p> : null}
        {!report && !failure ? <p className="text-ui text-faint"><Shimmer text="Measuring Mako's folders…" /></p> : null}
      </section>

      <section>
        <div className="flex flex-wrap items-baseline gap-2 pb-3">
          <h3 className="flex-1 text-ui font-medium">What can go</h3>
          <span className="text-label text-faint">
            {report?.planning ? <Shimmer text="Looking through each Thread's folders…" /> : report?.reclaiming ? <Shimmer text="Removing…" /> : report?.plan ? `Looked ${formatRelative(report.plan.at) === "now" ? "just now" : `${formatRelative(report.plan.at)} ago`}` : ""}
          </span>
          <Action tone="tonal" size="xs" disabled={submitting || report?.planning === true || report?.reclaiming === true} onClick={() => settle("What can go wasn't looked at", planStorage)}>
            <RefreshCwIcon className="size-3" />
            Look again
          </Action>
        </div>
        {reviewing || (report?.tidy && proposals.length) ? <TidyDesk proposals={proposals} onOpenChange={setReviewing} /> : null}
        {report?.tidy ? <TidyStorageList key={report.tidy.at} report={report.tidy} /> : null}
        {report?.plan ? <StorageReview plan={report.plan} busy={submitting || report.reclaiming || report.planning} onRemove={remove} /> : null}
        {report ? <ReclaimHistory reclaims={report.reclaims} /> : null}
      </section>

      <section>
        <h3 className="pb-3 text-ui font-medium">Folders</h3>
        {parts.length ? (
          <div data-storage-parts>
            <ListCard>
              {parts.map((part) => <PartRow key={`${part.path}:${part.id}`} part={part} largest={largest} scratch={part.id === "thread-data" ? report?.scratch : undefined} />)}
            </ListCard>
          </div>
        ) : null}

        {report?.collections.length ? (
          <div className="flex flex-col gap-1 pt-3" data-storage-collections>
            {report.collections.map((collection) => (
              <p key={`${collection.part}:${collection.at}`} className="text-label text-faint">{collectionLine(collection, parts)}</p>
            ))}
          </div>
        ) : null}

        {failure ? <MendLine mend={failure} className="pt-2" /> : null}
      </section>

      <DoneScratchReview />

      {report ? (
        <StorageRetention
          worktrees={retention}
          onWorktrees={saveRetention}
          onBringBack={bringBack}
          budget={report.budget}
          lowBytes={report.lowBytes}
          onBudget={budget}
        />
      ) : null}
    </div>
  )
}
