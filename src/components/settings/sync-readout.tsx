import { useState, type ReactNode } from "react"
import { describeFollow, describeList, describeOwner, describeOwnerChecks, type SyncReadings } from "@mako/host/contracts/sync-readings"
import { describeSending, type SyncStatus } from "@mako/host/contracts/sync-status"
import { describeSyncArea, type SyncAreaFix, type SyncAreasReading } from "@mako/host/contracts/sync-areas"
import { Action } from "@/components/ui/kit"
import { formatRelative } from "@/lib/format"
import { localWords } from "@mako/protocol/computer-words"
import { updates, useUpdates } from "@/state/updates"
import { useApplication } from "@/state/application"
import { diagnostics } from "@/state/diagnostics"
import { openSettings } from "@/lib/open-settings"

/** At most this many followed streams are listed: the ones heard from most recently. */
const SHOWN = 8

/**
 * How this Mac follows what its other devices do, for whoever is asking why something looked late or stale: each
 * conversation it follows elsewhere, how long an update takes to arrive and what it took to keep it whole; the account's
 * list; and what it sends of its own conversations another device watches. Numbers only, said in words.
 */
export function SyncReadout({ readings, sending, areas, onAreasChanged }: { readings: SyncReadings; sending?: SyncStatus | undefined; areas?: SyncAreasReading | null; onAreasChanged?: () => void }) {
  const follows = [...readings.follows].sort((left, right) => (right.lastHeardAt ?? 0) - (left.lastHeardAt ?? 0)).slice(0, SHOWN)
  const owner = describeOwner(readings.owner)
  const checks = describeOwnerChecks(readings.list.ownerChecks)
  const checked = readings.list.ownerChecks?.at(-1)
  return (
    <div data-sync-readout="" className="mt-2 bg-raised">
      <div className="flex items-start gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="text-ui">Sync</p>
          <p className="text-label leading-relaxed text-faint">
            {localWords("How this Mac follows what your other devices do. Times run from the moment the other device sent something.")}
          </p>
        </div>
        <Action tone="ghost" onClick={() => void navigator.clipboard.writeText(JSON.stringify(readings, null, 2))}>
          Copy the readings
        </Action>
      </div>
      <div className="">
        {areas?.areas.map((area) => (
          <Line key={area.area} title={area.label} detail={describeSyncArea(area, areas.at)} tone={area.state === "failing" ? "failing" : undefined}
            fix={area.state === "failing" && area.failing?.fix ? <AreaFix fix={area.failing.fix} onDone={onAreasChanged} /> : undefined} />
        ))}
        {sending ? <Line title={localWords("This Mac's Sessions")} detail={describeSending(sending)} /> : null}
        <Line title="Account list" detail={describeList(readings.list)} />
        {checks && checked ? <Line title="Checked with your account before running here" detail={checks} when={formatRelative(new Date(checked.at).toISOString())} /> : null}
        {owner ? <Line title="Watched from elsewhere" detail={owner} /> : null}
        {follows.length === 0 ? (
          <p className="px-3 py-2 text-label text-faint">Nothing from your other devices has been followed since Mako started.</p>
        ) : (
          follows.map((follow) => (
            <Line
              key={follow.stream}
              title={follow.label ?? "A conversation on another device"}
              detail={describeFollow(follow)}
              when={follow.lastHeardAt === undefined ? undefined : `heard ${formatRelative(new Date(follow.lastHeardAt).toISOString())}`}
            />
          ))
        )}
      </div>
    </div>
  )
}

function Line({ title, detail, when, tone, fix }: { title: string; detail: string; when?: string | undefined; tone?: "failing" | undefined; fix?: ReactNode }) {
  return (
    <div className="flex items-baseline gap-2 px-3 py-2" data-sync-area-state={tone}>
      <div className="min-w-0 flex-1">
        <p className="truncate text-ui">{title}</p>
        <p className={`text-label leading-relaxed ${tone === "failing" ? "text-caution" : "text-faint"}`}>{detail}</p>
      </div>
      {when ? <span className="tabular shrink-0 text-label text-faint">{when}</span> : null}
      {fix}
    </div>
  )
}

/** A failing area's one fix, where it doesn't fix itself (`SyncAreaFix`). */
function AreaFix({ fix, onDone }: { fix: SyncAreaFix; onDone?: (() => void) | undefined }) {
  return fix === "update" ? <UpdateFix /> : <ReadAgain onDone={onDone} />
}

/**
 * Reads the list again now, as nothing else will: its outcome is the area's, read again as it ends. While it reads,
 * the button says so.
 */
function ReadAgain({ onDone }: { onDone?: (() => void) | undefined }) {
  const [reading, setReading] = useState(false)
  const read = () => {
    setReading(true)
    // Its failure is the area's own, said there when the areas are read again; nothing else is said here.
    void diagnostics.threadListReadAgain().catch(() => undefined).finally(() => {
      setReading(false)
      onDone?.()
    })
  }
  return <Action tone="ghost" disabled={reading} onClick={read}>{reading ? "Reading the list…" : "Read the list again"}</Action>
}

/**
 * Another build, where one can be had: Restart to update once it's ready, its download as it goes, a check where it
 * isn't known yet, and what the check found. A build that's already the newest, or one that doesn't update (a source
 * checkout's), offers nothing: an update can't fix it, and the row's words say what's true.
 */
function UpdateFix() {
  const status = useUpdates((state) => state.status)
  const progress = useUpdates((state) => state.progress)
  const error = useUpdates((state) => state.error)
  const local = useApplication((state) => state.installation?.local)
  if (local?.kind === "ready")
    return <Action tone="ghost" onClick={() => (local.performance ? openSettings("updates") : updates.install())}>Restart to update</Action>
  switch (status) {
    case "ready":
      return <Action tone="ghost" onClick={() => updates.install()}>Restart to update</Action>
    case "downloading":
      return <Note>{progress === undefined ? "Downloading the update" : `Downloading the update, ${Math.round(progress)}%`}</Note>
    case "checking":
      return <Note>Checking for updates…</Note>
    case "current":
      return <Note>This is the newest Mako</Note>
    case "idle":
      return <Action tone="ghost" onClick={() => void updates.check()}>Check for updates</Action>
    case "error":
      return <Action tone="ghost" title={error} onClick={() => void updates.check()}>Check for updates again</Action>
    case "unsupported":
      return null
  }
}

function Note({ children }: { children: ReactNode }) {
  return <span className="shrink-0 text-label text-faint">{children}</span>
}
