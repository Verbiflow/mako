import { useCallback, useEffect, useState } from "react"
import { Action } from "@/components/ui/kit"
import { AppshotShortcutReadout } from "@/components/settings/appshots-section"
import { desktop } from "@/state/desktop"
import { IfCanReveal } from "@/components/ui/machine-gate"
import { diagnostics } from "@/state/diagnostics"
import { copyAge, formatBytes, formatDuration, formatRelative, formatTime } from "@/lib/format"
import type { CrashReport } from "@mako/host/contracts/crash-report"
import type { ProviderHold, ProviderResidencyEntry, ProviderResidencySnapshot } from "@mako/host/contracts/provider-residency"
import { FIN_WORD, finsWord, type AgentsDiagnostics } from "@mako/host/contracts/agents"
import type { NativeRoutingReading } from "@mako/host/contracts/native-routing"
import { harnessLabel } from "@/lib/harness-label"
import type { SessionReaderEvent, SessionReaderHistory } from "@mako/host/contracts/session-reader"
import type { UnreadReport } from "@mako/host/contracts/unread-records"
import { UnreadRecords } from "@/components/settings/unread-records"
import { UnopenedConversations } from "@/components/settings/unopened-conversations"
import { SyncReadout } from "@/components/settings/sync-readout"
import { SyncDaemonRow } from "@/components/settings/sync-daemon-row"
import { ChangesMade } from "@/components/settings/changes-made"
import { ContinueReadout } from "@/components/settings/continue-readout"
import type { ContinueReading } from "@mako/host/contracts/cloud-continues"
import { syncStatus, useSyncStatus } from "@/state/sync-status"
import type { SyncReadings } from "@mako/host/contracts/sync-readings"
import type { SyncAreasReading } from "@mako/host/contracts/sync-areas"
import type { MakoFootprint } from "@mako/host/contracts/mako-footprint"
import { FootprintReadout } from "@/components/settings/footprint-readout"
import { FileEventsReadout } from "@/components/settings/file-events-readout"
import { loadFileEvents, useFileEvents } from "@/state/file-events"
import { StoreFormatLine } from "@/components/shell/store-format-line"
import { changedStores } from "@/lib/store-formats"
import { loadStoreFormats, useStoreFormats } from "@/state/store-formats"
import { loadFinDefaults, useFinDefaults } from "@/state/fin-defaults"
import { localWords } from "@mako/protocol/computer-words"

/**
 * What broke, and where it is written down.
 *
 * Crash reports are useless if nobody can find them, and a report you cannot
 * read is a report you cannot decide to send. This lists them, shows the stack,
 * and gives one button to copy the whole thing — which is what someone
 * actually needs when they want to tell you what happened.
 */
export function DiagnosticsSection() {
  const [crashes, setCrashes] = useState<CrashReport[]>([])
  const [dir, setDir] = useState("")
  const [hostLog, setHostLog] = useState("")
  const [reader, setReader] = useState<SessionReaderHistory | null>(null)
  const [residency, setResidency] =
    useState<ProviderResidencySnapshot | null>(null)
  const [agents, setAgents] = useState<AgentsDiagnostics | null>(null)
  const [routing, setRouting] = useState<NativeRoutingReading[]>([])
  const [openId, setOpenId] = useState<string>()
  const [unread, setUnread] = useState<UnreadReport | null>(null)
  const [sync, setSync] = useState<SyncReadings | null>(null)
  const [areas, setAreas] = useState<SyncAreasReading | null>(null)
  const [footprint, setFootprint] = useState<MakoFootprint | null>(null)
  const [continues, setContinues] = useState<ContinueReading[]>([])
  const stores = useStoreFormats((state) => state.stores)
  const fileEventsService = useFileEvents((state) => state.service)
  // The sync daemon's status, as the rail and Settings › Devices & sync read it.
  const sending = useSyncStatus((state) => state.status)
  useEffect(() => syncStatus.watch(), [])

  const load = useCallback(() => {
    void diagnostics.list().then(setCrashes).catch(() => setCrashes([]))
    void diagnostics.directory().then(setDir).catch(() => setDir(""))
    void diagnostics.hostLogPath().then(setHostLog).catch(() => setHostLog(""))
    void diagnostics.sessionReader().then(setReader).catch(() => setReader(null))
    void diagnostics
      .providerResidency()
      .then(setResidency)
      .catch(() => setResidency(null))
    void diagnostics.agents().then(setAgents).catch(() => setAgents(null))
    void diagnostics.nativeRouting().then(setRouting).catch(() => setRouting([]))
    void diagnostics.unreadRecords().then(setUnread).catch(() => setUnread(null))
    void diagnostics.syncReadings().then(setSync).catch(() => setSync(null))
    void diagnostics.syncAreas().then(setAreas).catch(() => setAreas(null))
    void diagnostics.footprint().then(setFootprint).catch(() => setFootprint(null))
    void loadFileEvents().catch(() => undefined)
    void diagnostics.continueReadings().then(setContinues).catch(() => setContinues([]))
    // Asked again here, so a store another Mako changed since the window opened is said.
    void loadStoreFormats().catch(() => undefined)
  }, [])
  const changed = changedStores(stores)

  useEffect(load, [load])

  return (
    <div className="flex flex-col gap-1">
      <p className="pb-2 text-ui leading-relaxed text-muted-foreground">
        Every report is kept here in full. With error reports on in General,
        Mako also gets its message and stack, with paths, emails and secrets
        taken out. Copy a report to pass on all of it. Toggle originals, in the command palette, shows each answer's
        records as its harness wrote them.
      </p>


      {changed.length ? (
        <div data-store-formats="" className="mb-2 bg-raised">
          {changed.map((row, index) => <StoreFormatLine key={row.store} row={row} update={index === 0} className="px-3 py-2" />)}
        </div>
      ) : null}

      {crashes.length === 0 ? (
        <p className="bg-raised px-3 py-4 text-center text-ui text-faint">
          Nothing has crashed. This stays empty unless something does.
        </p>
      ) : (
        <div className="flex flex-col gap-1">
          {crashes.map((crash) => (
            <div
              key={crash.id}
              className="bg-raised"
            >
              <button
                type="button"
                onClick={() =>
                  setOpenId(openId === crash.id ? undefined : crash.id)
                }
                className="flex w-full items-center gap-2 px-3 py-2 text-left"
              >
                <span className="shrink-0 bg-raised px-1.5 py-px text-label text-faint">
                  {crash.kind.replace("-", " ")}
                </span>
                <span className="min-w-0 flex-1 truncate text-ui">
                  {crash.message}
                </span>
                <span className="tabular shrink-0 text-label text-faint">
                  {formatRelative(crash.at)}
                </span>
              </button>
              {openId === crash.id ? (
                <div className="px-3 py-2">
                  <pre className="max-h-56 overflow-auto font-mono text-label leading-relaxed text-faint">
                    {crash.stack ?? "No stack was captured."}
                  </pre>
                  <div className="mt-2 flex items-center gap-2">
                    <Action
                      tone="tonal"
                      onClick={() =>
                        void navigator.clipboard.writeText(
                          JSON.stringify(crash, null, 2)
                        )
                      }
                    >
                      Copy the report
                    </Action>
                    <span className="text-label text-faint">
                      {crash.app.version} · Electron {crash.app.electron} ·{" "}
                      {crash.os.platform} {crash.os.arch}
                    </span>
                  </div>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}

      {hostLog ? (
        <div className="mt-2 flex items-center justify-between gap-3 bg-raised px-3 py-2">
          <div className="min-w-0">
            <p className="text-ui">Host log</p>
            <p className="truncate text-label text-faint" title={hostLog}>
              Every provider start, startup step, failure and exit, one line
              each. Read it when a session says it did not start.
            </p>
          </div>
          <IfCanReveal>
            <Action
              tone="ghost"
              onClick={() => void desktop.revealPath(hostLog)}
            >
              Show the log
            </Action>
          </IfCanReveal>
        </div>
      ) : null}

      <UnopenedConversations />

      {reader ? <SessionReaderRow history={reader} /> : null}
      <SyncDaemonRow />

      {fileEventsService && fileEventsService.state !== "unknown" ? <FileEventsReadout service={fileEventsService} /> : null}

      {footprint ? <FootprintReadout footprint={footprint} /> : null}

      {sync ? <SyncReadout readings={sync} sending={sending} areas={areas} onAreasChanged={() => void diagnostics.syncAreas().then(setAreas).catch(() => setAreas(null))} /> : null}

      <ContinueReadout readings={continues} />

      <UnreadRecords report={unread} />
      <section aria-labelledby="diagnostics-changes" className="mt-2 flex flex-col gap-2">
        <p id="diagnostics-changes" className="text-ui">Changes agents made</p>
        <ChangesMade />
      </section>

      {agents?.fins ? <FinsReadout agents={agents} /> : null}

      {routing.length ? <NativeRoutingReadout readings={routing} /> : null}

      {residency ? (
        <div className="mt-2 bg-raised">
          <div className="px-3 py-2">
            <p className="text-ui">Provider residency</p>
            <p className="text-label text-faint">
              {residency.active} active conversations · {residency.warm} warm
              resumable processes · {residency.protected} processes awaiting a
              resumable checkpoint · {residency.hibernated} hibernated
              conversations · {residency.disconnected} disconnected
              conversations
            </p>
            <p className="mt-1 text-label leading-relaxed text-faint">
              Mako keeps at most {residency.warmLimit} resumable idle processes
              for faster follow-ups and hibernates them after idle for{" "}
              {Math.round(residency.idleMs / 60_000)} minutes
              {Object.entries(residency.idleWindows ?? {}).map(([harness, ms]) => `, ${harnessLabel(harness)}'s after ${Math.round(ms / 60_000)}`).join("")}.
            </p>
            <p className="mt-1 text-label leading-relaxed text-faint">
              {residency.memory.loaded} conversations in memory, about{" "}
              {formatBytes(residency.memory.bytes)} ({formatBytes(residency.memory.pinnedBytes)} running
              or waiting) of a {formatBytes(residency.memory.budget)} budget.{" "}
              {residency.memory.unloaded} more were unloaded and load again when opened.
            </p>
            <HoldsReadout entries={residency.entries} />
            {residency.memory.held.length > 0 ? (
              <p className="mt-1 text-label leading-relaxed text-faint">
                Largest in memory:{" "}
                {residency.memory.held
                  .slice(0, 5)
                  .map((held) => `${held.title ?? held.conversation.slice(0, 8)} (${formatBytes(held.bytes)}${held.pinned ? ", running or waiting" : ""}${held.by ? `, read in by ${held.by}` : ""})`)
                  .join(" · ")}
              </p>
            ) : null}
            {residency.memory.loads.length > 0 ? (
              <p className="mt-1 text-label leading-relaxed text-faint">
                Read in from disk since the host started:{" "}
                {residency.memory.loads.map((load) => `${load.by}: ${load.count} ${load.count === 1 ? "conversation" : "conversations"}`).join(" · ")}
              </p>
            ) : null}
          </div>
          {residency.entries.length > 0 ? (
            <div className="max-h-56 overflow-auto">
              {residency.entries.slice(0, 20).map((entry) => (
                <div
                  key={entry.conversationId}
                  className="flex items-start gap-3 px-3 py-1.5"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-3">
                      <span className="min-w-0 flex-1 truncate text-label">
                        {entry.provider}: {entry.title}
                      </span>
                      <span className="shrink-0 text-label text-faint">
                        {entryState(entry)}
                      </span>
                    </span>
                    {entry.work ? <BackgroundWorkReadout work={entry.work} /> : null}
                  </div>
                </div>
              ))}
              {residency.entries.length > 20 ? (
                <p className="px-3 py-1.5 text-label text-faint">
                  {residency.entries.length - 20} more conversations
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <AppshotShortcutReadout />

      <div className="mt-2 flex items-center gap-2">
        <Action tone="tonal" onClick={load}>
          Refresh
        </Action>
        {dir ? (
          <IfCanReveal>
            <Action tone="ghost" onClick={() => void desktop.revealPath(dir)}>
              Show the folder
            </Action>
          </IfCanReveal>
        ) : null}
        {crashes.length > 0 ? (
          <Action
            tone="danger"
            onClick={() => {
              void diagnostics.clear().then(load)
            }}
          >
            Delete them all
          </Action>
        ) : null}
      </div>
    </div>
  )
}

const READER_EVENT = {
  adopted: "Started",
  lost: "Stopped",
  exited: "Exited",
  retired: "Replaced an older build",
  unavailable: "Couldn't start",
} satisfies Record<SessionReaderEvent["event"], string>

const READER_KIND = {
  process: "background sync",
  shared: "shared reader",
  worker: "this app's reader",
} satisfies Record<SessionReaderEvent["kind"], string>

/**
 * How often the reader behind the session list stopped since the host
 * started, the last few times with why, and its own log. A reader restarting
 * every half minute once looked like nothing but a flickering sidebar.
 */
function SessionReaderRow({ history }: { history: SessionReaderHistory }) {
  const recent = history.events.filter((event) => event.event !== "adopted").slice(0, 5)
  const since = copyAge(new Date(history.since).getTime())
  return (
    <div data-session-reader="" className="mt-2 bg-raised">
      <div className="flex items-center justify-between gap-3 px-3 py-2">
        <div className="min-w-0">
          <p className="text-ui">Session sync</p>
          <p className="text-label text-faint">
            {history.lost === 0
              ? `The reader behind the session list hasn't stopped since the host started ${since}.`
              : `The reader behind the session list stopped ${history.lost === 1 ? "once" : `${history.lost} times`} since the host started ${since}.`}
          </p>
        </div>
        {history.logPath ? (
          <IfCanReveal>
            <Action tone="ghost" onClick={() => void desktop.revealPath(history.logPath)}>
              Show the log
            </Action>
          </IfCanReveal>
        ) : null}
      </div>
      {recent.length > 0 ? (
        <div className="">
          {recent.map((event) => (
            <div key={`${event.at}-${event.event}-${event.pid ?? ""}`} className="flex items-baseline gap-3 px-3 py-1.5">
              <span className="min-w-0 flex-1 truncate text-label" title={event.reason}>
                {READER_EVENT[event.event]}, {READER_KIND[event.kind]}
                {event.reason ? <span className="text-faint"> · {event.reason}</span> : null}
              </span>
              <span className="tabular shrink-0 text-label text-faint">{formatTime(event.at)}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * A session's background work as the host holds it: the provider's own
 * count beside each entry the roster names, and the native messages each
 * was read from, so a session that looks done but wakes later can be read
 * without a debugger.
 */
/** Why a provider stays up, in words (`ProviderHold`). */
const HOLD_WORDS = {
  "turn": "a turn runs",
  "background-tasks": "its background tasks run",
  "native-agents": "its own agents run",
  "goal": "it works toward a goal",
  "queued": "a message waits",
  "changing": "it is starting, closing or changing",
  "no-record": "no turn has finished to resume from",
  "not-resumable": "it can't be resumed",
  "continuing": "it continues on its own",
  "waiting-on-person": "it waits on an answer",
  "approval-answer": "an approval is on its way",
  "action": "an action is pending",
  "watcher": "a watcher it armed runs",
  "composing": "someone is writing to it",
  "watched": "a window shows it",
  "workspace-busy": "its checkout is busy",
  "owner-check": "its owner is being checked",
  "storage-fault": "its record couldn't be saved",
  "cannot-resume": "the session ledger can't take it back",
  "host-stopping": "the host is stopping",
  "idle": "resting",
} satisfies Record<ProviderHold, string>

/** An entry's state, why it holds, and how long it has rested: "protected, its Fins are at work, idle 2h 5m". */
function entryState(entry: ProviderResidencyEntry): string {
  const parts: string[] = [entry.state]
  if (entry.hold && entry.hold !== "idle") parts.push(HOLD_WORDS[entry.hold])
  if (entry.idleSince !== undefined) parts.push(`idle ${formatDuration(Date.now() - entry.idleSince)}`)
  if (entry.hibernatesAt !== undefined) parts.push(`hibernates in ${formatDuration(entry.hibernatesAt - Date.now())}`)
  return parts.join(", ")
}

/** How many providers each hold keeps up outside the warm limit, most first: why so many are alive. */
function HoldsReadout({ entries }: { entries: ProviderResidencyEntry[] }) {
  const counts = new Map<ProviderHold, number>()
  for (const entry of entries) if (entry.state === "protected" && entry.hold) counts.set(entry.hold, (counts.get(entry.hold) ?? 0) + 1)
  if (!counts.size) return null
  return (
    <p className="mt-1 text-label leading-relaxed text-faint">
      Kept up outside the warm limit because{" "}
      {[...counts].sort((left, right) => right[1] - left[1]).map(([hold, count]) => `${HOLD_WORDS[hold]} (${count})`).join(" · ")}
    </p>
  )
}

function BackgroundWorkReadout({ work }: { work: NonNullable<ProviderResidencySnapshot["entries"][number]["work"]> }) {
  return (
    <div data-background-readout className="flex flex-col gap-0.5 pl-2 text-label text-faint">
      <span>
        Provider counts {work.level} background {work.level === 1 ? "task" : "tasks"}; the roster names {work.entries.length}
      </span>
      {work.entries.map((entry) => (
        <span key={entry.nativeId} className="flex min-w-0 gap-1.5">
          <span className="shrink-0">{entry.work}</span>
          <span className="min-w-0 truncate text-muted-foreground">{entry.title}</span>
          <span className="shrink-0">{entry.state}{entry.ambient ? ", ambient" : ""}</span>
          {entry.startedAt ? <span className="tabular shrink-0">since {formatRelative(entry.startedAt)}</span> : null}
          {entry.source ? <span className="min-w-0 truncate font-mono">{entry.source}</span> : null}
        </span>
      ))}
    </div>
  )
}

/** The Fins Threads started here, how many this device runs at once and why, the busiest trees, and where the person's messages went. */
export function FinsReadout({ agents }: { agents: AgentsDiagnostics }) {
  const capacity = useFinDefaults((state) => state.reading?.capacity)
  useEffect(() => void loadFinDefaults(), [])
  const fullest = [...agents.trees].sort((a, b) => b.running - a.running || b.started - a.started).slice(0, 5)
  return (
    <div data-agents-diagnostics="" className="mt-2 bg-raised px-3 py-2">
      <p className="text-ui">{FIN_WORD}s</p>
      <p className="text-label text-faint">
        {finsWord(agents.fins)} · {agents.running} running
        {agents.followed ? ` (${agents.followed} in a process Mako didn't start)` : ""} · {agents.queued} queued ·{" "}
        {agents.notices} reports not yet delivered
      </p>
      {capacity ? (
        <p className="mt-1 text-label leading-relaxed text-faint">
          {localWords("This Mac")} runs {capacity.atOnce} at once now{capacity.usual === undefined ? "" : `, not its usual ${capacity.usual}: ${capacity.pressure ?? "it has less left"}`} · {capacity.why}
          {capacity.measured ? "" : " · defaults so far"}
          {capacity.lent?.length ? ` · ${capacity.lent.length} lent: ${capacity.lent.join(", ")}` : ""}
        </p>
      ) : null}
      <p className="mt-1 text-label leading-relaxed text-faint">
        Each Thread and its {FIN_WORD}s start at most {agents.budget.started} in any {Math.round((agents.budget.windowMs ?? 600_000) / 60_000)} minutes{agents.budget.hourly ? <>, {agents.budget.hourly} in any hour</> : null}.{" "}
        {fullest.map((tree) => `${tree.running} running, ${tree.started} started`).join(" · ")}
      </p>
      <p className="mt-1 text-label leading-relaxed text-faint">
        Threads that started {FIN_WORD}s passed on {messagesWord(agents.routes.forwarded)} from the person and sent {messagesWord(agents.routes.sent)} of their own ·
        the person wrote {messagesWord(agents.routes.direct)} straight to a {FIN_WORD} and moved {messagesWord(agents.routes.redirected)} to another
      </p>
      <p className="mt-1 text-label leading-relaxed text-faint">
        Threads answered {asksWord(agents.answers.apex)} of their {FIN_WORD}s and left {asksWord(agents.answers.passed)} to the person ·
        {" "}{agents.answers.refused === 1 ? "1 approval was" : `${agents.answers.refused} approvals were`} refused to a Thread below full access
      </p>
    </div>
  )
}

function messagesWord(count: number): string {
  return count === 1 ? "1 message" : `${count} messages`
}

function asksWord(count: number): string {
  return count === 1 ? "1 ask" : `${count} asks`
}

/** What a reading says of its harness's own subagents, on every Thread. */
function routingState(reading: NativeRoutingReading): string {
  if (reading.state === "instructions") return "Mako's instructions alone"
  const checked = reading.verified?.version ?? ""
  if (reading.state === "control") return `Off on every Thread, checked on ${checked}`
  return reading.installed ? localWords(`Unverified: checked on ${checked}, this Mac runs ${reading.installed}`) : localWords(`Unverified: checked on ${checked}, this Mac's version isn't read yet`)
}

/**
 * Each harness's own subagents, on every Thread: refused or switched off by a
 * control seen working on the version installed, unverified on another, or
 * left to the instructions.
 */
function NativeRoutingReadout({ readings }: { readings: NativeRoutingReading[] }) {
  return (
    <div data-native-routing="" className="mt-2 bg-raised">
      <div className="px-3 py-2">
        <p className="text-ui">Native subagents</p>
        <p className="text-label text-faint">Every Thread starts its agents as {FIN_WORD}s through Mako.</p>
      </div>
      <div className="">
        {readings.map((reading) => (
          <div key={reading.harness} className="flex items-baseline gap-3 px-3 py-1.5">
            <span className="min-w-0 flex-1 truncate text-label" title={reading.via}>
              {harnessLabel(reading.harness)}
              <span className="text-faint"> · {routingState(reading)}</span>
            </span>
            <span className={`shrink-0 text-label ${reading.state === "unverified" ? "text-caution" : "text-faint"}`}>
              {reading.state === "control" ? "control" : reading.state === "unverified" ? "unverified" : "instructions"}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
