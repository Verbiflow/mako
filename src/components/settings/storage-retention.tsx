import { useCallback, useEffect, useState } from "react"
import type { SnapshotBudgetSettings } from "@mako/host/contracts/snapshot-budget"
import type { StorageBudgetSettings } from "@mako/host/contracts/storage"
import type { ThreadScratchSettings } from "@mako/host/contracts/thread-scratch"
import type { SavedWorktree, WorktreeRetentionReport, WorktreeRetentionSettings } from "@mako/host/contracts/thread-worktrees"
import { Action, Field, ListCard, MendLine, Select, SettingRow, Toggle } from "@/components/ui/kit"
import { mend, type Mend } from "@/lib/mend"
import { formatBytes, formatRelative } from "@/lib/format"
import { storageReads } from "@/state/storage"
import { saveSnapshotBudget, saveThreadScratch, type RetentionEdit } from "@/state/worktrees"

interface Settings {
  scratch: ThreadScratchSettings | null
  rewind: SnapshotBudgetSettings | null
}

const whole = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max

const DAYS = [3, 7, 14, 30] as const

export function LocalRetention({ days, onDays }: { days: number; onDays: (days: number) => void }) {
  const [custom, setCustom] = useState(false)
  return (
    <SettingRow
      title="Quiet period on this device"
      description="After this many quiet days, Mako can save worktrees and remove Session records it can restore from your account. Active work and unsynced history stay here. Other devices keep their own settings."
    >
      {custom ? (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => {
          event.preventDefault()
          const value = Number(new FormData(event.currentTarget).get("days"))
          if (whole(value, 0, 3650)) {
            setCustom(false)
            onDays(value)
          }
        }}>
          <Field autoFocus required name="days" aria-label="Custom quiet days" className="w-16" type="number" min={0} max={3650} defaultValue={days} />
          <span className="text-label text-faint">days</span>
          <Action type="submit" size="xs" tone="tonal">Save</Action>
          <Action type="button" size="xs" onClick={() => setCustom(false)}>Cancel</Action>
        </form>
      ) : (
        <Select className="min-w-44" aria-label="Quiet period on this device" value={String(days)} onChange={(event) => {
          if (event.target.value === "custom") setCustom(true)
          else onDays(Number(event.target.value))
        }}>
          {DAYS.map(choice => <option key={choice} value={choice}>{choice} days{choice === 7 ? " (default)" : ""}</option>)}
          {DAYS.some(choice => choice === days) ? null : <option value={days}>{days} {days === 1 ? "day" : "days"}</option>}
          <option value="custom">Custom…</option>
        </Select>
      )}
    </SettingRow>
  )
}

/** How long each store keeps what it holds, and whether Mako frees space by itself when the disk runs low. */
export function StorageRetention({ budget, lowBytes, onBudget, worktrees, onWorktrees, onBringBack }: {
  budget: StorageBudgetSettings
  lowBytes: number
  onBudget: (next: StorageBudgetSettings) => void
  worktrees: WorktreeRetentionReport | null
  onWorktrees: (edit: RetentionEdit) => void
  onBringBack: (path: string) => Promise<void>
}) {
  const [settings, setSettings] = useState<Settings>({ scratch: null, rewind: null })
  const [failure, setFailure] = useState<Mend | null>(null)
  const read = useCallback(function read(): void {
    setFailure(null)
    const failed = (reason: Error) => setFailure(mend("Some of these settings weren't read", reason, "Read again", read))
    // Each store answers for itself: one unavailable here leaves the others' settings shown.
    void storageReads.scratch().then((report) => setSettings((previous) => ({ ...previous, scratch: report.settings })), failed)
    void storageReads.rewind().then((report) => setSettings((previous) => ({ ...previous, rewind: report.settings })), failed)
  }, [])
  useEffect(read, [read])
  // A save that didn't go through says so with the same save once more; the control keeps what was saved before.
  const saved = (again: () => void) => (reason: Error) => setFailure(mend("That change wasn't saved", reason, "Try again", again))
  const saveScratch = (scratch: ThreadScratchSettings): void => void saveThreadScratch(scratch).then((report) => { setSettings((previous) => ({ ...previous, scratch: report.settings })); setFailure(null) }, saved(() => saveScratch(scratch)))
  const saveRewind = (rewind: SnapshotBudgetSettings): void => void saveSnapshotBudget(rewind).then((report) => { setSettings((previous) => ({ ...previous, rewind: report.settings })); setFailure(null) }, saved(() => saveRewind(rewind)))
  const { scratch, rewind } = settings

  return (
    <section data-storage-retention>
      <h3 className="text-ui font-medium">How long Mako keeps things</h3>
      <p className="mt-0.5 pb-3 text-label text-muted-foreground">
        Nothing in use, holding uncommitted or unpushed work, or with a .keep file in it is ever removed.
      </p>
      <ListCard>
        <SettingRow
          title="Free space when the disk runs low"
          description={`Under ${formatBytes(lowBytes)} free, Mako removes what's safe to remove now, oldest first, and tells you what went.`}
        >
          <Toggle label="Free space when the disk runs low" on={budget.autoFree} onChange={() => onBudget({ autoFree: !budget.autoFree })} />
        </SettingRow>
        {/* Thread scratch and Fins' data were two rows: one choice says what goes, and after how many quiet days. */}
        {scratch ? (
          <SettingRow
            title="Thread scratch and Fins' data"
            anchor="thread-scratch"
            description="Clones, builds, renders and benchmarks agents make, and the proofs and reports a Fin keeps. Off unless you choose: Keep both removes nothing by itself, not even when the disk runs low. Remove scratch deletes a finished Fin's scratch, an archived Thread's at once, and any other Thread's after these quiet days; over 5% of the disk (10 to 64 GB), the longest quiet Threads' go first, once quiet half a day. Remove both also deletes a Fin's data once it finished and every Thread above it is closed or archived."
          >
            <div className="flex items-center gap-2">
              <Select aria-label="Thread scratch and Fins' data" value={scratchChoice(scratch)} onChange={(event) => {
                const choice = SCRATCH_CHOICES.find((each) => each.value === event.target.value)
                if (choice) saveScratch({ ...scratch, mode: choice.mode, dataMode: choice.dataMode })
              }}>
                {SCRATCH_CHOICES.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
              </Select>
              <Field aria-label="Quiet days before scratch goes" className="w-14" type="number" min={1} max={3650} disabled={scratch.mode !== "remove"} value={scratch.idleDays} onChange={(event) => {
                const idleDays = event.target.valueAsNumber
                if (whole(idleDays, 1, 3650)) saveScratch({ ...scratch, idleDays })
              }} />
              <span className="text-label text-faint">days</span>
            </div>
          </SettingRow>
        ) : null}
        {worktrees ? <WorktreeRetention report={worktrees} onSave={onWorktrees} onBringBack={onBringBack} /> : (
          <SettingRow title="Worktrees when work is done" anchor="worktrees-when-done" description="Checking finished worktrees…" />
        )}
        {rewind ? (
          <SettingRow
            title="Rewind checkpoints"
            description="The newest are kept up to this size; older settled turns' go first, and Rewind no longer reaches those turns."
          >
            <div className="flex items-center gap-2">
              <Select aria-label="Rewind checkpoints" value={rewind.mode} onChange={(event) => {
                const mode = event.target.value
                if (mode === "preview" || mode === "evict") saveRewind({ ...rewind, mode })
              }}>
                <option value="evict">Keep up to</option>
                <option value="preview">Keep all</option>
              </Select>
              <Field aria-label="Rewind checkpoints in GB" className="w-14" type="number" min={1} max={1024} disabled={rewind.mode !== "evict"} value={rewind.maxBytes / 1024 ** 3} onChange={(event) => {
                const gib = event.target.valueAsNumber
                if (whole(gib, 1, 1024)) saveRewind({ ...rewind, maxBytes: gib * 1024 ** 3 })
              }} />
              <span className="text-label text-faint">GB</span>
            </div>
          </SettingRow>
        ) : null}
      </ListCard>
      {failure ? <MendLine mend={failure} className="pt-2" /> : null}
    </section>
  )
}

/** Scratch and a Fin's data together: both go, scratch only, or both kept. Data removed while scratch is kept reads as "Remove both". */
const SCRATCH_CHOICES = [
  { value: "remove", label: "Remove both", mode: "remove", dataMode: "remove" },
  { value: "scratch", label: "Remove scratch", mode: "remove", dataMode: "preview" },
  { value: "keep", label: "Keep both", mode: "preview", dataMode: "preview" },
] as const satisfies ReadonlyArray<{ value: string; label: string; mode: ThreadScratchSettings["mode"]; dataMode: NonNullable<ThreadScratchSettings["dataMode"]> }>

function scratchChoice(scratch: ThreadScratchSettings): (typeof SCRATCH_CHOICES)[number]["value"] {
  if (scratch.mode === "preview" && (scratch.dataMode ?? "preview") === "preview") return "keep"
  return (scratch.dataMode ?? "preview") === "remove" ? "remove" : "scratch"
}

/**
 * Every worktree that's done with, said as one choice: finished Fins' and archived Threads' are retired once clean,
 * pushed and quiet (on unless the person keeps them), and a finished Thread's packages or checkout can go too.
 */
const WORKTREE_CHOICES = [
  { value: "keep", label: "Keep all", mode: "preview", finishedFins: false, description: "Nothing is removed by itself; What can go lists what could be." },
  { value: "retire", label: "Retire Fins' and archived", mode: "preview", finishedFins: true, description: "After the quiet period above, Mako can remove clean, pushed worktrees of finished Fins and archived Threads. The next message restores the checkout." },
  { value: "packages", label: "Also remove packages", mode: "packages", finishedFins: true, description: "As well, a finished Thread's installed packages go once nothing has its folder open. They come back on the next app start or check." },
  { value: "checkout", label: "Also remove checkouts", mode: "checkout", finishedFins: true, description: "After the quiet period above, Mako can also remove clean, pushed checkouts of finished Threads. Their branches keep every commit." },
] as const satisfies ReadonlyArray<{ value: string; label: string; mode: WorktreeRetentionSettings["mode"]; finishedFins: boolean; description: string }>

function worktreeChoice(settings: WorktreeRetentionSettings): (typeof WORKTREE_CHOICES)[number]["value"] {
  if (settings.mode === "packages" || settings.mode === "checkout") return settings.mode
  return settings.finishedFins === false ? "keep" : "retire"
}

/**
 * What Mako does with the worktrees of finished Threads, and with finished Fins' and archived Threads' (on unless the
 * person turns it off). While removal is on, each checkout it would take can be kept.
 */
function WorktreeRetention({ report, onSave, onBringBack }: { report: WorktreeRetentionReport; onSave: (edit: RetentionEdit) => void; onBringBack: (path: string) => Promise<void> }) {
  const { settings } = report
  const [bringing, setBringing] = useState<string | null>(null)
  const bringBack = (path: string) => {
    setBringing(path)
    void onBringBack(path).finally(() => setBringing(null))
  }
  const keeping = (path: string) => settings.kept.includes(path)
  return (
    <>
      {/* The worktrees of finished Threads, and of finished Fins and archived Threads, were two rows: one choice. */}
      <SettingRow title="Worktrees when work is done" anchor="worktrees-when-done" description={WORKTREE_CHOICES.find((choice) => choice.value === worktreeChoice(settings))?.description}>
        <div className="flex items-center gap-2">
          <Select aria-label="Worktrees when work is done" value={worktreeChoice(settings)} onChange={(event) => {
            const choice = WORKTREE_CHOICES.find((each) => each.value === event.target.value)
            if (choice) onSave(current => ({ ...current, mode: choice.mode, finishedFins: choice.finishedFins }))
          }}>
            {WORKTREE_CHOICES.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
          </Select>
        </div>
      </SettingRow>
      {settings.mode === "preview" ? null : report.checkouts.map((row) => (
        <SettingRow key={row.path} title={`Keep ${row.branch}`} description={row.skip ?? row.checkoutSkip ?? row.packageSkip ?? "Goes at the next pass unless kept."}>
          <Toggle label={`Keep ${row.branch}`} on={keeping(row.path)} onChange={() => onSave(current => ({ ...current, kept: current.kept.includes(row.path) ? current.kept.filter((path) => path !== row.path) : [...current.kept, row.path] }))} />
        </SettingRow>
      ))}
      {report.saved?.length ? (
        <SettingRow
          title="Saved worktrees"
          anchor="saved-worktrees"
          description={`${report.saved.length} quiet ${report.saved.length === 1 ? "Thread's worktree was" : "Threads' worktrees were"} saved and removed: commits, uncommitted work and files only it had. Each comes back with its Thread's next message, or now.`}
        />
      ) : null}
      {report.saved?.map((row) => (
        <SettingRow key={row.path} title={row.title ?? row.branch ?? row.path} description={savedLine(row)}>
          <Action tone="tonal" disabled={bringing !== null} onClick={() => bringBack(row.path)}>{bringing === row.path ? "Bringing back…" : "Bring back"}</Action>
        </SettingRow>
      ))}
    </>
  )
}

/** When it was saved, what its checkpoint kept, and what was left for the recipe or a build to make again. */
function savedLine(row: SavedWorktree): string {
  const kept = row.checkpointBytes ? `${formatBytes(row.checkpointBytes)} of uncommitted work kept` : "Nothing uncommitted"
  const rebuilt = row.leftOutCount ? ` · Left out, made again when it's back: ${row.leftOut.slice(0, 3).map((entry) => `${entry.path} (${entry.why})`).join(", ")}${row.leftOutCount > 3 ? ` and ${row.leftOutCount - 3} more` : ""}` : ""
  const where = row.restorable ? "" : " · Its saved work is in your Mako cloud"
  return `Saved ${formatRelative(row.at)} · ${kept}${rebuilt}${where}`
}
