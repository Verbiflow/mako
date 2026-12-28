import { archiveBlockedBy } from "@/lib/rail-listing"
import { personNow } from "@/state/screen-origin"
import { memo, use, useEffect, useMemo } from "react"
import { threadName } from "@mako/host/contracts/thread-names"
import { clearPicked, offerPick, pickByClick, useRailSelection } from "@/state/rail-selection"
import { railThreadRowKeys } from "@/components/rail/rail-keys"
import { WORK_STATUS_WORDS } from "@mako/host/contracts/thread-marks"
import { useThreadMarks } from "@/state/thread-marks"
import { useHarnessIdentity } from "@/lib/harness-label"
import { attentionLine } from "@mako/host/contracts/notifications"
import { useTabDrag } from "@/state/tab-drag"
import { MonitorOffIcon, TerminalIcon } from "lucide-react"
import { ApexAsks } from "@/components/rail/apex-asks"
import { harnessLabel } from "@/components/rail/harness-meta"
import { ArchiveButton, DoneButton, ThreadActions, ThreadContextMenu, type ThreadMenuProps } from "@/components/rail/thread-actions"
import { ApexesOpen } from "@/components/rail/apexes-open"
import { ApexFold, ApexLine, ROW_ACTIONS, ROW_SURFACE, RowEnd, TWO_LINE_ACTIONS } from "@/components/rail/thread-row"
import { purposeWords, titleTone } from "@/lib/rail-marks"
import { useApexFins, useLeadsFins, useShownApexAsk } from "@/state/fin-pips"
import { useIsMadeApex } from "@/state/apexes"
import { archivedLive, nativeThreadTarget, useThreadArchives, type ThreadTarget } from "@/state/thread-lifecycle"
import { copyAge, workspaceName } from "@/lib/format"
import { quietTitle } from "@/lib/quiet-device"
import {
  foldedThreadState,
  presenceThreadStatus,
  sameFoldedThreadState,
  sessionStateText,
  type FoldedThread,
} from "@/lib/thread-fold"
import { StatusDot } from "@/components/rail/status-dot"
import { ApexAvatar } from "@/components/rail/apex-avatar"
import { useApexProject } from "@/components/rail/apex-project"
import { pressApex } from "@/components/rail/apex-drag"
import { ProjectAvatar } from "@/components/rail/rail-avatars"
import { apexMark, threadMarkState, threadStatusLabel, waitingCount } from "@/lib/live-mark-state"
import { finDisclosure, keepFinMenuOpen } from "@/components/rail/fin-disclosure"
import { finNeedsYou } from "@/lib/rail-marks"
import { threadStatus, useThreads, type ThreadStatus } from "@/state/threads"
import { remoteProjectName, threadFolderKey } from "@/lib/thread-folders"
import { acpForThread } from "@/state/acp"
import { useRailAcp } from "@/state/acp-state"
import { openConversation } from "@/state/window-open"
import { useWindowRoutes } from "@/state/window-routes"
import { CLOUD_WHERE } from "@/state/cloud-moves"
import { PlaceMark } from "@/components/ui/place-mark"
import { runPlace } from "@mako/host/contracts/account-devices"
import type { AcpPresence } from "@/state/acp-presence"
import { rowThread, useThreadGroups } from "@/state/thread-groups"
import { useThreadPurposes } from "@/state/thread-purposes"
import { useThreadTitle } from "@/state/thread-titles"
import { openFoldedThread } from "@/state/thread-sessions"
import { cn } from "@/lib/utils"
import { togglePinned, usePrefs } from "@/state/prefs"

const IDLE: ThreadStatus = { kind: "idle" }

/**
 * A conversation's row. Drawn again when its own facts change (a presence is one object while they stand,
 * `selectAcpPresence`), not each time the list around it is.
 */
export const LiveAgentRow = memo(function LiveAgentRow({
  presence,
  folded,
  age,
  at,
  indent = false,
  detailed = false,
}: {
  presence: AcpPresence
  /** Set when this row stands for a Thread with several Sessions. */
  folded?: FoldedThread
  at?: number
  age?: string
  indent?: boolean
  /** The rail's minute: the times the row says (when it moved, when its device was last seen) are read again as it turns. */
  now?: number
  /** An Apex in the rail's Apexes: two lines, its name, then its project and where its Fins stand. */
  detailed?: boolean
}) {
  useHarnessIdentity()
  const archived = useThreadArchives((state) => archivedLive(presence, state.keys))
  const thread = useThreadGroups((state) => folded?.thread ?? rowThread(presence, state.threadOf))
  const recordedPurpose = useThreadPurposes((state) => (thread ? state.byThread[thread] : undefined))
  const purposeKind = recordedPurpose?.kind ?? presence.purpose
  const setup = purposeKind === "setup"
  // Lit by the same rule as `ThreadRow`: a thread open in the viewer is the
  // selection; otherwise the live conversation on screen is.
  const draftOpen = useThreadGroups((state) => state.open !== null && state.open === thread)
  const madeApex = useIsMadeApex(thread)
  const leads = useLeadsFins(thread)
  // Fins hang under an Apex and under any Thread that leads them; the avatar, the drop and the drag are an Apex's alone.
  const allOpen = use(ApexesOpen)
  const disclosure = finDisclosure(indent, madeApex, leads, allOpen)
  const withFins = disclosure !== undefined
  // An Apex here takes a Thread dragged onto it (Move into Apex), softly lit while one is over it.
  const dropping = useTabDrag((state) => Boolean(madeApex && thread && state.zone && "apex" in state.zone && state.zone.apex === thread))
  const shownFins = useApexFins(thread, withFins)
  const fins = allOpen && withFins ? { ...shownFins, open: true } : shownFins
  const work = useThreadMarks((state) => (thread ? state.byThread[thread]?.status : undefined)) ?? null
  const markedUnread = useThreadMarks((state) => (thread ? state.byThread[thread]?.unreadAt != null : false))
  const viewedMember = useThreads((state) => {
    const path = state.opening?.ref.path ?? state.viewing?.ref.path
    return path === undefined ? undefined : Boolean(folded?.members.some((member) => member.kind === "native" && member.ref.path === path))
  })
  const liveOnScreen = useRailAcp((state) =>
    Boolean(
      state.activeKey &&
        (folded
          ? folded.members.some((member) => (member.kind === "live" ? member.presence.key : acpForThread(state, member.ref)?.key) === state.activeKey)
          : presence.key === state.activeKey)
    )
  )
  const lit = draftOpen || (viewedMember ?? liveOnScreen)
  // In a browser every computer is elsewhere: the cloud and a machine of the person's own are marked, as the places
  // apart from their Macs. The row's tip names the place.
  const routed = useWindowRoutes((state) => state.routes !== null)
  // A cloud Thread on one of the person's own machines is marked, and named, as that machine.
  const place = presence.placedOn ? runPlace(false, "runtime") : runPlace(presence.elsewhere === CLOUD_WHERE, presence.elsewhereKind)
  // Device contact belongs to the place mark and its tip. Every Thread keeps its own date.
  const lastSeen = presence.quietSince === undefined ? undefined : `last seen ${copyAge(presence.quietSince)}`
  const placeName = presence.placedOn ?? presence.elsewhere
  const where = lastSeen ? `${quietTitle(placeName ?? "Device", presence.quietWhy)}, ${lastSeen}` : placeName ? `on ${placeName}` : undefined
  // A Thread the public run API started names the key that started it.
  const via = presence.via ? `via ${presence.via}` : undefined
  const label =
    presence.status === "needs-permission"
      ? attentionLine("approval", presence.waitingOn)
      : presence.status === "running"
        ? "Working"
        : presence.status === "starting"
          ? "Starting"
          : presence.status === "failed"
            ? "Failed"
            : presence.status === "background"
              ? presence.background === 1 ? "Waiting on a background task" : `Waiting on ${presence.background ?? 0} background tasks`
              : presence.openElsewhere
                ? `Open in ${harnessLabel(presence.harness)}`
                : presence.status === "closed" ? "Closed" : presence.processes ? `Ready · ${presence.processes} still running` : "Ready"
  const foldState = useThreads(
    (threadState) => (folded ? foldedThreadState(folded.members, (member) => threadStatus(member, threadState)) : null),
    sameFoldedThreadState
  )
  // A folded row whose other Session is the one doing something shows that
  // Session's state; this conversation's own mark is for when it's the news.
  const otherSession = foldState && foldState.status.kind !== "idle" && foldState.sessions[0]?.status !== foldState.status
  // A device that can't be heard shows nothing of its at work.
  const quiet = presence.quietSince !== undefined && presence.status === "ready"
  const status = otherSession ? foldState.status : quiet ? IDLE : presenceThreadStatus(presence)
  const markHarness = otherSession ? (foldState.sessions.find((session) => session.status === foldState.status)?.harness ?? presence.harness) : presence.harness
  // Marked to read again, a quiet row wears the unread sphere, as an answer not yet read does.
  const unreadMark = markedUnread && status.kind === "idle"
  const named = useThreadTitle(thread, presence.elsewhere ? undefined : presence.threadPath)
  // A Thread's name titles its row, this Mac's from its store, another device's from the account's list.
  const title =
    named ?? threadName(presence.threadTitle, presence, harnessLabel)
  const open = () => {
    if (folded) openFoldedThread(folded.thread, folded.members)
    else openConversation(personNow(), presence)
  }
  const archiveTargets = folded?.members.map((member): ThreadTarget =>
    member.kind === "native" ? nativeThreadTarget(member.ref) : { kind: "live", id: member.key }
  )
  const pinned = usePrefs((prefs) => Boolean(thread && prefs.railPins.includes(thread)))
  const waiting = useRailAcp(state => Boolean(state.conversations[presence.key]?.turnWait))
  const archiveBlocked = archiveBlockedBy(status, fins.counts, waiting)
  const menu: ThreadMenuProps = {
    finsOpen: disclosure === "menu" ? fins.open : undefined,
    archiveBlocked,
    target: { kind: "live", id: presence.key },
    title,
    archived,
    running: presence.status === "running" || presence.status === "starting" || presence.status === "needs-permission",
    controlled: true,
    pinned,
    onPin: thread ? () => togglePinned(undefined, thread) : undefined,
    path: presence.threadPath,
    thread,
    cwd: presence.cwd,
    archiveTargets,
  }
  // ⌘-click and ⇧-click pick the row instead of opening it (`rail-selection.ts`).
  const pickRow = useMemo(() => ({ key: presence.key, thread, archiveBlocked, archived, target: { kind: "live" as const, id: presence.key } }), [presence.key, thread, archiveBlocked, archived])
  useEffect(() => offerPick(pickRow), [pickRow])
  const picked = useRailSelection((state) => state.picked.some((row) => row.key === presence.key))
  const markLabel = otherSession ? threadStatusLabel(status, markHarness) : label
  const projectName = presence.elsewhere ? remoteProjectName(presence) ?? "Other sessions"
    : threadFolderKey(presence) ? workspaceName(presence.workspace ?? presence.cwd) : "tmp"
  const projectMark = <ProjectAvatar name={projectName} folder={presence.elsewhere ? undefined : presence.workspace ?? presence.cwd} className="size-3.5" />
  // A row with Fins is two lines wherever it isn't under its project's header: its name, then (an Apex's project and)
  // where its Fins stand.
  const apexProject = useApexProject(madeApex ? presence : undefined)
  const density = usePrefs((prefs) => prefs.railDensity)
  const twoLines = Boolean(withFins && thread && (detailed || !indent) && density === "detailed")
  const ask = useShownApexAsk(thread, withFins, status.kind === "working")
  const asked = Boolean(ask && !twoLines)
  // One working mark: the Apex's own turn and its Fins at work share its dot's ring, and its words say which.
  const mark = apexMark(!otherSession && presence.status === "starting" ? "starting" : unreadMark ? "unread" : asked ? "needs" : threadMarkState(status), asked && ask ? finNeedsYou(ask.text) : markLabel, fins.counts, waitingCount(status))
  const dot = (
    <>
      {lastSeen ? (
        <MonitorOffIcon aria-hidden data-offline data-elsewhere={place} className="size-3 shrink-0 text-faint" />
      ) : presence.elsewhere && (!routed || place !== "device") ? <PlaceMark place={place} data-elsewhere={place} className="text-faint/80" /> : null}
      <StatusDot state={mark.state} label={mark.label} fins={mark.fins === "dot"} />
    </>
  )
  const end = <RowEnd status={status} updatedAt={at} finsWorking={mark.fins === "beside"} work={work} dot={dot} />

  return (
    <>
    <ThreadContextMenu {...menu}>
      <div
        role="button"
        tabIndex={0}
        onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); open() } }}
        aria-label={[
          title,
          age,
          where,
          via,
          setup ? "setup Thread" : undefined,
          foldState
            ? `${foldState.sessions.length} sessions: ${foldState.sessions.map((session) => `${harnessLabel(session.harness)} ${sessionStateText(session.status)}`).join(", ")}`
            : mark.fins === "dot" ? mark.label : label,
        ].filter(Boolean).join(", ")}
        data-thread-row
        data-thread-id={thread}
        // What the row no longer draws (where it runs, its branch, its Sessions, setup) is its tip.
        data-tip={[
          title,
          age,
          where ? `${where}${presence.waitingOn ? ` · ${presence.waitingOn}` : ""}` : mark.fins === "dot" ? mark.label : status.kind === "idle" ? undefined : label,
          via,
          // What its ended turn left running, which the row's mark doesn't say: it reads ready.
          presence.processes && status.kind === "idle" ? `${presence.processes} still running` : undefined,
          presence.elsewhere && !indent ? projectName : undefined,
          fins.label,
          work ? WORK_STATUS_WORDS[work] : undefined,
          foldState ? `${foldState.sessions.length} sessions` : undefined,
          purposeKind ? purposeWords(purposeKind, recordedPurpose?.project) : undefined,
          presence.worktreeBranch ? `Worktree on ${presence.worktreeBranch}` : undefined,
        ].filter(Boolean).join("\n")}
        data-flip-key={presence.key}
        data-conversation-id={presence.key}
        data-thread-indent={indent || undefined}
        data-active={lit || undefined}
        data-picked={picked || undefined}
        aria-selected={picked || undefined}
        aria-expanded={menu.finsOpen}
        onPointerUp={menu.finsOpen === undefined ? undefined : keepFinMenuOpen}
        aria-current={lit || undefined}
        onPointerDown={madeApex && thread ? (event) => pressApex(event, { thread, title, project: apexProject }) : undefined}
        onClick={(event) => {
          if (pickByClick(pickRow, event, railThreadRowKeys)) return
          clearPicked()
          open()
        }}
        data-apex-row={withFins || undefined}
        data-made-apex={madeApex || undefined}
        data-apex-drop={madeApex && thread && !presence.elsewhere ? thread : undefined}
        data-apex-dropping={dropping || undefined}
        data-apex-open={withFins && !allOpen ? fins.open : undefined}
        data-fin-counts={fins.label}
        data-thread-purpose={setup ? "setup" : undefined}
        data-work-status={work ?? undefined}
        data-marked-unread={unreadMark || undefined}
        data-row-detailed={twoLines || undefined}
        className={cn("pressable", ROW_SURFACE, twoLines && "h-11 gap-2.5", disclosure !== "mark" && indent && "pl-2.5", dropping && "bg-fill-selected hover:bg-fill-selected")}
      >
        {(disclosure === "mark" || disclosure === "fixed") && thread ? (
          <ApexFold thread={disclosure === "fixed" ? undefined : thread} open={fins.open} label={markLabel}>
            {madeApex ? <ApexAvatar project={apexProject} size={twoLines ? 22 : 16} /> : <span data-row-project className="flex opacity-85">{projectMark}</span>}
          </ApexFold>
        ) : !indent ? (
          <span data-row-project className="flex size-[18px] shrink-0 items-center justify-center opacity-85">
            {projectMark}
          </span>
        ) : null}
        <span className="flex min-w-0 flex-1 flex-col">
          {/* Two lines: the time stands beside the name, so the line under it has the row's whole width. */}
          <span className="flex min-w-0 items-center gap-2">
            <span data-row-title className={cn("rail-fade min-w-0 flex-1 text-ui", titleTone(lit, status, { work, unread: unreadMark }))}>
              {title}
            </span>
            {presence.processes && status.kind === "idle" ? (
              <TerminalIcon aria-hidden data-row-processes={presence.processes} className="size-3 shrink-0 text-faint/80" />
            ) : null}
            {archived ? <span className="shrink-0 text-label text-faint">Archived</span> : null}
            {twoLines ? end : null}
          </span>
          {twoLines ? <ApexLine project={apexProject} line={fins.line} ask={ask} /> : null}
        </span>
        {twoLines ? null : end}
        <span
          data-tip-quiet
          className={cn("rail-row-actions", ROW_ACTIONS, twoLines && TWO_LINE_ACTIONS)}
          onClick={(event) => event.stopPropagation()}
        >
          {thread && !archived ? <DoneButton thread={thread} title={title} done={work === "done"} /> : null}
          <ArchiveButton {...menu} />
          <ThreadActions {...menu} />
        </span>
      </div>
    </ThreadContextMenu>
    {withFins ? <ApexAsks apex={thread} apexTitle={title} open={fins.open} /> : null}
    </>
  )
})
