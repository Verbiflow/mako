import { useCallback, useEffect, useState } from "react"
import type { SnapshotBudgetSettings } from "@mako/host/contracts/snapshot-budget"
import type { StorageBudgetSettings } from "@mako/host/contracts/storage"
import type { ThreadScratchSettings } from "@mako/host/contracts/thread-scratch"
import type { WorktreeRetentionReport, WorktreeRetentionSettings } from "@mako/host/contracts/thread-worktrees"
import { Field, ListCard, MendLine, Select, SettingRow, Toggle } from "@/components/ui/kit"
import { mend, type Mend } from "@/lib/mend"
import { formatBytes } from "@/lib/format"
import { readSnapshotBudget, readThreadScratch, readWorktreeRetention, saveSnapshotBudget, saveThreadScratch, saveWorktreeRetention } from "@/state/worktrees"

interface Settings {
  scratch: ThreadScratchSettings | null
  worktrees: WorktreeRetentionReport | null
  rewind: SnapshotBudgetSettings | null
}

const whole = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max

/** How long each store keeps what it holds, and whether Mako frees space by itself when the disk runs low. */
export function StorageRetention({ budget, lowBytes, onBudget }: { budget: StorageBudgetSettings; lowBytes: number; onBudget: (next: StorageBudgetSettings) => void }) {
  const [settings, setSettings] = useState<Settings>({ scratch: null, worktrees: null, rewind: null })
  const [failure, setFailure] = useState<Mend | null>(null)
  const read = useCallback(function read(): void {
    setFailure(null)
    const failed = (reason: Error) => setFailure(mend("Some of these settings weren't read", reason, "Read again", read))
    // Each store answers for itself: one unavailable here leaves the others' settings shown.
    void readThreadScratch().then((report) => setSettings((previous) => ({ ...previous, scratch: report.settings })), failed)
    void readWorktreeRetention().then((report) => setSettings((previous) => ({ ...previous, worktrees: report })), failed)
    void readSnapshotBudget().then((report) => setSettings((previous) => ({ ...previous, rewind: report.settings })), failed)
  }, [])
  useEffect(read, [read])
  // A save that didn't go through says so with the same save once more; the control keeps what was saved before.
  const saved = (again: () => void) => (reason: Error) => setFailure(mend("That change wasn't saved", reason, "Try again", again))
  const saveScratch = (scratch: ThreadScratchSettings): void => void saveThreadScratch(scratch).then((report) => { setSettings((previous) => ({ ...previous, scratch: report.settings })); setFailure(null) }, saved(() => saveScratch(scratch)))
  const saveWorktrees = (worktrees: WorktreeRetentionSettings): void => void saveWorktreeRetention(worktrees).then((report) => { setSettings((previous) => ({ ...previous, worktrees: report })); setFailure(null) }, saved(() => saveWorktrees(worktrees)))
  const saveRewind = (rewind: SnapshotBudgetSettings): void => void saveSnapshotBudget(rewind).then((report) => { setSettings((previous) => ({ ...previous, rewind: report.settings })); setFailure(null) }, saved(() => saveRewind(rewind)))
  const { scratch, worktrees, rewind } = settings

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
        {scratch ? (
          <SettingRow
            title="Thread scratch"
            description="Clones, builds and benchmarks agents make. A Fin's goes once it finishes, an archived Thread's at once, any other Thread's after these quiet days."
          >
            <div className="flex items-center gap-2">
              <Select aria-label="Thread scratch" value={scratch.mode} onChange={(event) => {
                const mode = event.target.value
                if (mode === "preview" || mode === "remove") saveScratch({ ...scratch, mode })
              }}>
                <option value="remove">Remove</option>
                <option value="preview">Keep</option>
              </Select>
              <Field aria-label="Quiet days before scratch goes" className="w-14" type="number" min={1} max={3650} value={scratch.idleDays} onChange={(event) => {
                const idleDays = event.target.valueAsNumber
                if (whole(idleDays, 1, 3650)) saveScratch({ ...scratch, idleDays })
              }} />
              <span className="text-label text-faint">days</span>
            </div>
          </SettingRow>
        ) : null}
        {scratch ? (
          <SettingRow
            title="Fins' data"
            description="Proofs and reports a Fin keeps. Removed, it goes once the Fin finished and every Thread above it is closed or archived; an archived Thread's always can."
          >
            <Select aria-label="Fins' data" value={scratch.dataMode ?? "preview"} onChange={(event) => {
              const dataMode = event.target.value
              if (dataMode === "preview" || dataMode === "remove") saveScratch({ ...scratch, dataMode })
            }}>
              <option value="preview">Keep</option>
              <option value="remove">Remove</option>
            </Select>
          </SettingRow>
        ) : null}
        {worktrees ? <WorktreeRetention report={worktrees} onSave={saveWorktrees} /> : null}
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

const WORKTREE_MODES = {
  preview: "Nothing is removed by itself; What can go lists what could be.",
  packages: "A finished Thread's installed packages go once nothing has its folder open. They come back on the next app start or check.",
  checkout: "A finished Thread's checkout goes once it's clean, its commits are pushed and it's been quiet these days. Its branch keeps every commit.",
} satisfies Record<WorktreeRetentionSettings["mode"], string>

/**
 * What Mako does with the worktrees of finished Threads, and with finished Fins' and archived Threads' (on unless the
 * person turns it off). While removal is on, each checkout it would take can be kept.
 */
function WorktreeRetention({ report, onSave }: { report: WorktreeRetentionReport; onSave: (next: WorktreeRetentionSettings) => void }) {
  const { settings } = report
  const keeping = (path: string) => settings.kept.includes(path)
  return (
    <>
      <SettingRow title="Worktrees of finished Threads" description={WORKTREE_MODES[settings.mode]}>
        <div className="flex items-center gap-2">
          <Select aria-label="Worktrees of finished Threads" value={settings.mode} onChange={(event) => {
            const mode = event.target.value
            if (mode === "preview" || mode === "packages" || mode === "checkout") onSave({ ...settings, mode })
          }}>
            <option value="preview">Keep</option>
            <option value="packages">Remove packages</option>
            <option value="checkout">Remove the checkout</option>
          </Select>
          <Field aria-label="Quiet days before a checkout goes" className="w-14" type="number" min={0} max={3650} value={settings.days} onChange={(event) => {
            const days = event.target.valueAsNumber
            if (whole(days, 0, 3650)) onSave({ ...settings, days })
          }} />
          <span className="text-label text-faint">days</span>
        </div>
      </SettingRow>
      <SettingRow
        title="Worktrees of finished Fins and archived Threads"
        description={`Retired once clean, pushed and quiet for ${settings.days} days, whatever is chosen above. A message to the Thread makes the worktree again on its branch. Off keeps them.`}
      >
        <Toggle label="Retire the worktrees of finished Fins and archived Threads" on={settings.finishedFins !== false} onChange={() => onSave({ ...settings, finishedFins: settings.finishedFins === false })} />
      </SettingRow>
      {settings.mode === "preview" ? null : report.checkouts.map((row) => (
        <SettingRow key={row.path} title={`Keep ${row.branch}`} description={row.skip ?? row.checkoutSkip ?? row.packageSkip ?? "Goes at the next pass unless kept."}>
          <Toggle label={`Keep ${row.branch}`} on={keeping(row.path)} onChange={() => onSave({ ...settings, kept: keeping(row.path) ? settings.kept.filter((path) => path !== row.path) : [...settings.kept, row.path] })} />
        </SettingRow>
      ))}
    </>
  )
}
