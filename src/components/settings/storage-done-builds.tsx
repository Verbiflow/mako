import { useEffect, useState } from "react"
import { Trash2Icon } from "lucide-react"
import type { DoneBuildHeld } from "@mako/host/contracts/done-builds"
import { Action, MendLine } from "@/components/ui/kit"
import { mend, type Mend } from "@/lib/mend"
import { formatBytes, plural } from "@/lib/format"
import { freeDoneBuilds, loadDoneBuilds, removableHeld, useDoneBuilds } from "@/state/done-builds"

const sum = (held: readonly DoneBuildHeld[]) => held.reduce((total, entry) => total + entry.bytes, 0)

/** One Thread's reason, lower-cased to follow a colon: "the Thread that started it is working". */
const lowered = (reason: string) => reason.replace(/\.$/, "").replace(/^./, (first) => first.toLowerCase())

/** Each held Thread and why, for the line's tip. */
const tip = (held: readonly DoneBuildHeld[]) => held.map((entry) => `${entry.title ?? "A Thread"}: ${formatBytes(entry.bytes)}. ${entry.reason}`).join("\n")

/**
 * Done Threads' build output in one line (`contracts/done-builds.ts`): what's still held and why, with the Remove the
 * person may give for what only waits on them; else what Done gave back so far. Nothing when there's neither.
 */
export function DoneBuildsLine({ onRemoved }: { onRemoved: () => void }) {
  const report = useDoneBuilds((state) => state.report)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Mend | null>(null)
  useEffect(() => { void loadDoneBuilds().catch(() => undefined) }, [])
  if (!report) return null
  const removable = removableHeld(report)
  const working = report.held.filter((entry) => !removable.includes(entry))
  const freed = report.freed.reduce((total, entry) => total + entry.bytes, 0)
  if (!report.held.length && !freed) return null
  const remove = () => {
    setBusy(true)
    void freeDoneBuilds().then(
      () => { setFailure(null); onRemoved() },
      (reason) => setFailure(mend("The build output wasn't removed", reason, "Try again", remove)),
    ).finally(() => setBusy(false))
  }
  const line = removable.length === 1
    ? `${removable[0]!.title ? `“${removable[0]!.title}”` : "A Done Thread"} still holds ${formatBytes(removable[0]!.bytes)} of build output: ${lowered(removable[0]!.reason)}.`
    : removable.length
      ? `${plural(removable.length, "Done Thread")} still hold ${formatBytes(sum(removable))} of build output. Their next build makes it again.`
    : working.length
      ? `${plural(working.length, "Done Thread")} ${working.length === 1 ? "holds" : "hold"} ${formatBytes(sum(working))} of build output while ${working.length === 1 ? "it's" : "they're"} in use; it goes once ${working.length === 1 ? "it's" : "they're"} idle.`
      : `Done Threads gave back ${formatBytes(freed)} of build output. Their next build makes it again.`
  return (
    <div className="mb-3" data-done-builds>
      <div className="flex items-center gap-2">
        <p className="flex-1 text-label text-muted-foreground" title={report.held.length ? tip(report.held) : undefined}>{line}</p>
        {removable.length ? (
          <Action tone="tonal" size="xs" disabled={busy || report.freeing} onClick={remove}>
            <Trash2Icon className="size-3" />
            {busy || report.freeing ? "Removing…" : `Remove ${formatBytes(sum(removable))}`}
          </Action>
        ) : null}
      </div>
      {failure ? <MendLine mend={failure} className="pt-1" /> : null}
    </div>
  )
}
