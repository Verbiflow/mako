import { useHarnessIdentity } from "@/lib/harness-label"
import { useApexWorkedAt } from "@/state/apex-belonging"
import { threadName } from "@mako/host/contracts/thread-names"
import { useApexes, useIsMadeApex } from "@/state/apexes"
import { clearPicked, offerPick, pickByClick, useRailSelection } from "@/state/rail-selection"
import { railThreadRowKeys } from "@/components/rail/rail-keys"
import { memo, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { healthWords, type ApexHealth } from "@mako/host/contracts/apexes"
import { ChevronRightIcon, HourglassIcon, XIcon } from "lucide-react"
import { harnessLabel } from "@/components/rail/harness-meta"
import { appMarkLabel, purposeWords, titleTone } from "@/lib/rail-marks"
import { StatusDot } from "@/components/rail/status-dot"
import { ApexesOpen } from "@/components/rail/apexes-open"
import { ApexAvatar, ApexProjectLabel, type ApexProject } from "@/components/rail/apex-avatar"
import { useApexProject } from "@/components/rail/apex-project"
import { ProjectAvatar } from "@/components/rail/rail-avatars"
import { ArchiveButton, ThreadActions, ThreadContextMenu, type ThreadMenuProps } from "@/components/rail/thread-actions"
import { JumpCap, WorkGlyph } from "@/components/rail/work-status"
import { WORK_STATUS_WORDS, type WorkStatus } from "@mako/host/contracts/thread-marks"
import { useThreadMarks } from "@/state/thread-marks"
import { archivedThread, nativeThreadTarget, useThreadArchives, type ThreadTarget } from "@/state/thread-lifecycle"
import { useApexFins, useLeadsFins, useShownApexAsk, type ApexAsk } from "@/state/fin-pips"
import { ApexAsks } from "@/components/rail/apex-asks"
import {
  foldedThreadState,
  foldRowHarness,
  sameFoldedThreadState,
  sessionStateText,
  type FoldedThread,
  type FoldRow,
} from "@/lib/thread-fold"
import { apexMark, threadMarkState, threadStatusLabel, waitingCount } from "@/lib/live-mark-state"
import { rowThread, useThreadGroups } from "@/state/thread-groups"
import { useThreadPurposes } from "@/state/thread-purposes"
import { renameThreadTitle, useThreadTitles } from "@/state/thread-titles"
import { openFoldedThread, sessionPromptedAt } from "@/state/thread-sessions"
import { onScreenSession } from "@/state/session-panes"
import { pressTab, useTabDrag } from "@/state/tab-drag"
import { pressApex } from "@/components/rail/apex-drag"
import { followCheckouts } from "@/state/checkout-heads"
import { appMarkOf, useThreadApp } from "@/state/thread-app"
import { useLeavingWorktrees, useWorktrees, useWorktreeSummaries, workingFolder, worktreeAt } from "@/state/worktrees"
import { worktreeTip } from "@/lib/worktree-marks"
import { threadReferenceId, threadToken } from "@/lib/mentions"
import { handleOfThread } from "@/lib/thread-handle"
import { formatRelative, workspaceName } from "@/lib/format"
import { threadFolderKey } from "@/lib/thread-folders"
import { checkoutOf, projectFolder } from "@mako/host/contracts/worktree-paths"
import type { ThreadRef } from "@/lib/types"
import { cn } from "@/lib/utils"
import { observeVisibleAnimation } from "@/lib/visible-animation"
import { toggleApexOpen, togglePinned, usePrefs } from "@/state/prefs"
import { actions, useSession } from "@/state/session"
import { useTabs, type TabInfo } from "@/state/tabs"
import { acpForThread, activeAcp } from "@/state/acp"
import { useRailAcp } from "@/state/acp-state"
import { keptSessionText } from "@/lib/kept-session"
import { sameThreadStatus, threadStatus, threads, useThreads, type ThreadStatus } from "@/state/threads"
import type { ThreadsState } from "@/state/thread-state"
import { threadLiveKey } from "@/state/thread-status"

/** The detach control for an attached background tab; lives in the row's hover pill. */
const Detach = memo(function Detach({ path }: { path: string }) {
  const tab = useTabs(
    useCallback(
      (state: { tabs: TabInfo[]; activeId: string }) => {
        const found = state.tabs.find((entry) => entry.sessionFile === path)
        return found && state.tabs.length > 1 ? found.id : null
      },
      [path]
    )
  )
  if (!tab) return null
  return (
    <button
      type="button"
      aria-label="Detach"
      title="Detach — stop holding this session open in the background"
      onClick={(event) => {
        event.stopPropagation()
        void actions.closeTab(tab)
      }}
      className="pressable flex size-6 items-center justify-center text-faint hover:bg-fill-hover hover:text-foreground"
    >
      <XIcon className="size-3" />
    </button>
  )
})

/**
 * A rail row's box and paint: hover, an open menu, and the one lit row (`data-active`). At rest a row is its fin, its
 * title and its time; under the pointer (`rail-calm`) the trailing slot gives way to the row's actions.
 */
export const ROW_SURFACE =
  "rail-calm group relative isolate flex h-7 w-full items-center gap-2 pr-1 pl-2 text-left transition-colors duration-100 hover:bg-fill-hover data-[state=open]:bg-fill-hover data-active:bg-raised data-active:hover:bg-raised data-picked:bg-fill-selected data-picked:hover:bg-fill-selected"

/**
 * A row's floating controls, shown while the row (`group`) is hovered or focused, or a menu of theirs is open.
 * `z-[1]` keeps them over the row's status mark, whose translucent parts paint as their own layers. Focus inside the
 * row is an arbitrary variant, not `group-has-[…]`: that compiles to `:is(.group:has(…) *)`, and with a universal last
 * part any element added anywhere restyles the whole of `main`, a frame lost for each transcript row that mounts.
 */
export const ROW_ACTIONS =
  "pointer-events-none absolute inset-y-0 right-0 z-[1] flex items-center pl-4 pr-1 opacity-0 transition-opacity duration-100 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-visible:pointer-events-auto group-focus-visible:opacity-100 [.group:has(:focus-visible)_&]:pointer-events-auto [.group:has(:focus-visible)_&]:opacity-100 has-[[data-state=open]]:pointer-events-auto has-[[data-state=open]]:opacity-100"

/** On a two-line row the controls stand where its time does, beside its name, and leave the line under it alone. */
export const TWO_LINE_ACTIONS = "items-start pt-0.5"

/**
 * A row's one trailing slot at rest: the status the person set, its status dot, then how long ago the row moved, or
 * "Failed" in its place (faint: the fin already lists over). An Apex's Fins at work turn that dot (`apexMark`); only
 * beside a dot that asks for the person (`finsWorking`) is their ring a mark of its own. Hover gives the slot to the
 * row's actions; ⌘ held, to its jump key.
 */
export function RowEnd({ status, updatedAt, finsWorking, work, dot, children }: { status: ThreadStatus; updatedAt?: string; finsWorking?: boolean; work?: WorkStatus | null; dot?: ReactNode; children?: ReactNode }) {
  return (
    <span data-row-end className="flex min-w-7 shrink-0 items-center justify-end gap-1.5">
      {finsWorking ? <span ref={observeVisibleAnimation} data-fins-working className="rail-spin spinner" aria-hidden /> : null}
      {work ? <WorkGlyph status={work} /> : null}
      {dot}
      {status.kind === "failed" ? (
        <span data-status-end="failed" className="text-label text-faint">Failed</span>
      ) : (children ?? (updatedAt ? <span className="tabular text-label text-faint">{formatRelative(updatedAt)}</span> : null))}
      <JumpCap />
    </span>
  )
}

/**
 * An Apex's load at rest, before its time, only what isn't 0 (design §33.4): ↘ messages from other Apexes waiting for
 * its next turn, ↗ answers it owes, and its Fins waiting for room. Faint and tabular, never colour alone; the row's
 * tip says each in words.
 */
export function HealthMarks({ health }: { health: ApexHealth }) {
  return (
    <span data-apex-health className="flex shrink-0 items-center gap-1.5 text-label tabular text-faint" aria-label={healthWords(health).join(", ")}>
      {health.waiting ? <span data-apex-waiting={health.waiting}>↘{health.waiting}</span> : null}
      {health.owes ? <span data-apex-owes={health.owes}>↗{health.owes}</span> : null}
      {health.queued ? <span data-apex-queued={health.queued} className="flex items-center gap-0.5"><HourglassIcon aria-hidden className="size-3" />{health.queued}</span> : null}
    </span>
  )
}

/**
 * The leading mark of a row with Fins under it: an Apex's round avatar, or a Thread's project tile (or, under its
 * project's header, the chevron itself), which turns into the fold's chevron under the pointer or focus.
 */
export function ApexFold({ thread, open, label, children }: { thread: string; open: boolean; label: string; children: ReactNode }) {
  return (
    <span role="img" aria-label={label} className="relative flex min-h-[18px] min-w-[18px] shrink-0 items-center justify-center">
      <span data-apex-mark className="flex transition-opacity duration-100 group-hover:opacity-0 [.group:has(:focus-visible)_&]:opacity-0">{children}</span>
      <button
        type="button"
        aria-label={open ? "Hide Fins" : "Show Fins"}
        aria-expanded={open}
        data-apex-fold
        data-tip-quiet
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          toggleApexOpen(thread)
        }}
        className="absolute inset-0 flex items-center justify-center text-faint opacity-0 transition-opacity duration-100 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 [.group:has(:focus-visible)_&]:opacity-100"
      >
        <ChevronRightIcon className={cn("size-3.5 transition-transform duration-200 ease-out", open && "rotate-90")} />
      </button>
    </span>
  )
}

/** What a Thread with Fins under its project's header wears at rest in place of a mark: its fold's chevron. */
export function FoldChevron({ open }: { open: boolean }) {
  return <ChevronRightIcon aria-hidden className={cn("size-3.5 text-faint", open && "rotate-90")} />
}

/**
 * The second line of a row with Fins, faint: an Apex's project icon and name, then where its Fins stand in the words
 * every surface uses. The project gives way first, so the counts keep their room.
 */
export function ApexLine({ project, line, ask }: { project: ApexProject | undefined; line: string | undefined; ask?: ApexAsk | undefined }) {
  return (
    <span data-apex-detail className="flex min-w-0 items-center gap-1.5 text-label leading-4 text-faint">
      {project ? (
        <>
          <ApexProjectLabel project={project} className="max-w-[50%]" />
          <span aria-hidden className="shrink-0 text-faint/60">·</span>
        </>
      ) : null}
      {ask ? (
        <span data-apex-line data-apex-ask className="rail-fade min-w-0 flex-1 text-attention">
          {ask.text}
          {ask.more ? <span className="tabular text-faint"> +{ask.more}</span> : null}
        </span>
      ) : (
        <span data-apex-line className="rail-fade min-w-0 flex-1">{line ?? "No Fins yet"}</span>
      )}
    </span>
  )
}


function foldRowTarget(row: FoldRow): ThreadTarget {
  return row.kind === "native" ? nativeThreadTarget(row.ref) : { kind: "live", id: row.key }
}

/** The Thread the viewer shows or is opening, by its path. */
function shownPath(state: ThreadsState): string | undefined {
  return state.opening?.ref.path ?? state.viewing?.ref.path
}

export const ThreadRow = memo(function ThreadRow({
  threadRef: ref,
  folded,
  indent,
  showFolder,
  detailed,
}: {
  threadRef: ThreadRef
  /** Set when this row stands for a Thread with several Sessions. */
  folded?: FoldedThread
  indent?: boolean
  /** In a list of every project's Threads: the row leads with its project's icon, and names it in its tip. */
  showFolder?: boolean
  /** An Apex in the rail's Apexes: two lines, its name, then its project and where its Fins stand. */
  detailed?: boolean
}) {
  useHarnessIdentity()
  const override = usePrefs((prefs) => prefs.titleOverrides[ref.path])
  const [editing, setEditing] = useState<string | null>(null)
  // A thread whose CLI is being driven from here right now wears a pulse —
  // the same promise a tab's dot makes: something is working behind this row.
  // Its status also reads the live store; this repaints the row when those facts move, so it never stays stale.
  useRailAcp((state) => threadLiveKey(state, ref))
  const ownStatus = useThreads((state) => threadStatus(ref, state), sameThreadStatus)
  const foldState = useThreads(
    (state) => (folded ? foldedThreadState(folded.members, (member) => threadStatus(member, state)) : null),
    sameFoldedThreadState
  )
  const status = foldState?.status ?? ownStatus
  const archived = useThreadArchives((state) => archivedThread(ref, state.keys))
  const target = nativeThreadTarget(ref)
  const foldedLive = useRailAcp((state) =>
    Boolean(
      folded &&
        state.activeKey &&
        folded.members.some((member) =>
          member.kind === "live" ? member.presence.key === state.activeKey : acpForThread(state, member.ref)?.key === state.activeKey
        )
    )
  )
  const thread = useThreadGroups((state) => folded?.thread ?? rowThread(ref, state.threadOf))
  const named = useThreadTitles((state) => (thread ? state.byThread[thread]?.title : undefined))
  const purpose = useThreadPurposes((state) => (thread ? state.byThread[thread] : undefined))
  const setup = purpose?.kind === "setup"
  const draftOpen = useThreadGroups((state) => state.open !== null && state.open === thread)
  const madeApex = useIsMadeApex(thread)
  const leads = useLeadsFins(thread)
  // Fins hang under an Apex and under any Thread that leads them; the avatar, the drop and the drag are an Apex's alone.
  const withFins = madeApex || leads
  const allOpen = use(ApexesOpen)
  const shownFins = useApexFins(thread, withFins)
  const fins = allOpen && withFins ? { ...shownFins, open: true } : shownFins
  // A row with Fins says when the person last worked it, never when a Fin's report last woke it (`apexWorkedAt`).
  const promptedAt = useRailAcp((state) => (withFins && ref.sessionId ? sessionPromptedAt(state, ref.sessionId) : undefined))
  const workedAt = useApexWorkedAt(withFins ? thread : undefined, promptedAt)
  // What a deliberate Apex holds, owes and queues: a few faint marks on its row, and its tip in words (design §33.4).
  const health = useApexes((state) => (thread ? state.byThread[thread]?.health : undefined))
  // An Apex takes a Thread dragged onto it (Move into Apex), softly lit while one is over it.
  const dropping = useTabDrag((state) => Boolean(thread && state.zone && "apex" in state.zone && state.zone.apex === thread))
  const work = useThreadMarks((state) => (thread ? state.byThread[thread]?.status : undefined)) ?? null
  const markedUnread = useThreadMarks((state) => (thread ? state.byThread[thread]?.unreadAt != null : false))
  const working = status.kind === "working"
  const activeElsewhere = status.kind === "external-active"
  const isPinned = usePrefs((prefs) => prefs.pinnedThreads.includes(ref.path))
  // The rail follows project folders; a row in a worktree, or moved by its harness, follows its own for the branch.
  const ownCheckouts = [...(ref.worktrees ?? []).filter((worktree) => !worktree.mirrors).map((worktree) => worktree.path), ref.currentCwd ?? ""].filter(Boolean).join("\n")
  useEffect(() => {
    if (ownCheckouts) followCheckouts(ownCheckouts.split("\n"))
  }, [ownCheckouts])
  const found = useWorktrees((state) => worktreeAt(state.worktrees, workingFolder(state, ref))?.worktree)
  const made = useLeavingWorktrees((state) => (found && state.byPath[found.path] ? undefined : found))
  const branch = useWorktrees((state) => made?.branch ?? worktreeAt(state.outside, workingFolder(state, ref))?.worktree.branch)
  const summary = useWorktreeSummaries((state) => (made ? state.byPath[made.path] : undefined))
  // A worktree's app is its Thread's own; the project folder's app is the project's tip.
  const checkout = useWorktrees((state) => {
    const workingIn = workingFolder(state, ref)
    const within = (worktreeAt(state.worktrees, workingIn) ?? worktreeAt(state.outside, workingIn))?.worktree
    return within && checkoutOf(within)
  })
  const appState = useThreadApp((store) => (checkout ? appMarkOf(store, checkout)?.state : undefined))
  const appPort = useThreadApp((store) => (checkout ? appMarkOf(store, checkout)?.port : undefined))
  const project = useWorktrees((state) => projectFolder(ref.worktrees, ref.cwd) ?? (ref.cwd ? state.folderMap(ref.cwd) : undefined))
  // Its handle is its Thread's own (`threadHandle`), worked out here; the row never draws it: it's in the tip and the menu.
  const handle = handleOfThread(thread, project ?? ref.cwd)
  const active = useSession((state) => state.meta?.sessionFile === ref.path)
  // Each row reads whether it's the one shown, never which one is: a row that read the shown path drew again for every
  // switch, all of them, each with its menus and tips (about 2,000 components a click in `npm run audit:desk`).
  const viewing = useThreads((state) => Boolean(shownPath(state)))
  const viewingThis = useThreads((state) => {
    const path = shownPath(state)
    if (!path) return false
    return folded ? folded.members.some((member) => member.kind === "native" && member.ref.path === path) : path === ref.path
  })
  const liveFocus = useRailAcp((state) => {
    const path = activeAcp(state)?.threadPath
    return path ? (path === ref.path ? "this" : "other") : "none"
  })
  const liveProvider = useRailAcp((state) => acpForThread(state, ref)?.harness)
  const selectedLive = useRailAcp((state) =>
    Boolean(
      state.activeKey && acpForThread(state, ref)?.key === state.activeKey
    )
  )

  const open = () => {
    if (folded) openFoldedThread(folded.thread, folded.members)
    else void threads.view(ref)
  }
  // Opening on press, not release, lights the row a click's length sooner.
  const openedOnPress = useRef(false)

  // One selection at a time: while a thread is open in the viewer, IT is
  // the selection — the native tab keeps its state but not its highlight,
  // because two lit rows read as a broken click. A folded row is lit by
  // any of its Sessions, and by its new tab.
  const lit = draftOpen || (folded
    ? viewing
      ? viewingThis
      : foldedLive
    : viewing
      ? viewingThis
      : selectedLive || (liveFocus === "none" ? active : liveFocus === "this"))
  const title = override ?? named ?? threadName(undefined, ref, harnessLabel)
  // A folded row wears the agent of the Session its status comes from; any other row, its own.
  const markHarness = foldState
    ? (foldState.sessions.find((session) => session.status.kind === status.kind)?.harness ?? (folded ? foldRowHarness(folded.members[0]!) : ref.harness))
    : (liveProvider ?? ref.harness)
  const menu: ThreadMenuProps = {
    target,
    title,
    archived,
    running: working || activeElsewhere || status.kind === "needs-permission",
    // A folded row's status may be another Session's run; its stop lives in that tab.
    controlled: !folded && (target.kind === "live" || working),
    path: ref.path,
    thread,
    handle,
    cwd: ref.cwd,
    archiveTargets: folded?.members.map(foldRowTarget),
    pinned: isPinned,
    onPin: () => togglePinned(ref.path),
    onRename: () => setEditing(override ?? named ?? ref.title ?? ""),
  }
  // ⌘-click and ⇧-click pick the row instead of opening it (`rail-selection.ts`).
  const pickRow = useMemo(() => ({ key: ref.path, thread, target: nativeThreadTarget(ref) }), [ref, thread])
  useEffect(() => offerPick(pickRow), [pickRow])
  const picked = useRailSelection((state) => state.picked.some((row) => row.key === ref.path))
  const quiet = status.kind === "idle" || (status.kind === "review" && !status.unread)
  // Marked to read again, a quiet row wears the unread sphere and a full title, as an answer not yet read does.
  const unreadMark = markedUnread && quiet

  const statusLabel = threadStatusLabel(status, markHarness)
  const projectName = ref.cwd ? (threadFolderKey(ref) ? workspaceName(project ?? ref.cwd) : "tmp") : undefined
  // A row with Fins is two lines wherever it isn't under its project's header: its name, then (an Apex's project and)
  // where its Fins stand.
  const apexProject = useApexProject(madeApex ? ref : undefined)
  const density = usePrefs((prefs) => prefs.railDensity)
  const twoLines = Boolean(withFins && thread && (detailed || showFolder) && density === "detailed")
  const ask = useShownApexAsk(thread, withFins, working)
  // One working mark: the Apex's own turn and its Fins at work share its dot's ring, and its words say which.
  const mark = apexMark(unreadMark ? "unread" : ask && !twoLines ? "needs" : threadMarkState(status), ask && !twoLines ? `A Fin needs you: ${ask.text}` : statusLabel, fins.counts, waitingCount(status))
  const dot = <StatusDot state={mark.state} label={mark.label} fins={mark.fins === "dot"} />
  const projectMark = showFolder && ref.cwd && projectName ? <ProjectAvatar name={projectName} folder={project ?? ref.cwd} className="size-3.5" /> : null
  const lead = withFins && thread ? (
    <ApexFold thread={thread} open={fins.open} label={statusLabel}>
      {madeApex ? <ApexAvatar project={apexProject} size={twoLines ? 22 : 16} /> : projectMark ? <span data-row-project className="flex opacity-85">{projectMark}</span> : <FoldChevron open={fins.open} />}
    </ApexFold>
  ) : projectMark ? (
    <span data-row-project className="flex size-[18px] shrink-0 items-center justify-center opacity-85">
      {projectMark}
    </span>
  ) : null

  const end = (
    <>
      {health ? <HealthMarks health={health} /> : null}
      <RowEnd status={status} updatedAt={withFins && workedAt !== undefined ? new Date(workedAt).toISOString() : ref.updatedAt} finsWorking={mark.fins === "beside"} work={work} dot={dot} />
    </>
  )

  return (
    <>
    <ThreadContextMenu {...menu}>
      <div
        role="button"
        tabIndex={0}
        onPointerDown={(event) => {
          openedOnPress.current = false
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
          if (event.target instanceof Element && event.target.closest("input, [data-tip-quiet]")) return
          const shown = onScreenSession()
          openedOnPress.current = true
          open()
          // Dragged into the chat, the row opens beside what was there.
          // Dropped on the composer instead, it becomes a chip there.
          if (!thread) return
          const tab = { thread, title, shown, reference: threadToken(ref.harness, threadReferenceId(ref)), movable: !withFins && !archived }
          const source = event.currentTarget
          // An Apex where the rail arranges them moves among them first (`apex-drag.ts`); out of the rail it's this drag.
          if (!(madeApex && pressApex(event, { thread, title, project: apexProject }, (press) => pressTab(press, tab, source)))) pressTab(event, tab, source)
        }}
        onClick={(event) => {
          if (pickByClick(pickRow, event, railThreadRowKeys)) return
          clearPicked()
          if (openedOnPress.current) openedOnPress.current = false
          else open()
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key !== "Enter" && event.key !== " ") return
          event.preventDefault()
          open()
        }}
        onAuxClick={(event) => {
          if (event.button === 1) open()
        }}
        // The row's full text, shown by the rail's own tip (`rail-tip.tsx`), never a native `title`: on macOS those
        // arrive late or not at all. What the row no longer draws (the branch, its Sessions, an app, setup) is here.
        data-tip={[
          title,
          mark.fins === "dot" ? mark.label : quiet ? (unreadMark ? "Marked unread" : undefined) : statusLabel,
          showFolder ? projectName : undefined,
          work ? WORK_STATUS_WORDS[work] : undefined,
          fins.label,
          ...(health ? healthWords(health) : []),
          foldState
            ? [
                `${foldState.sessions.length} sessions`,
                ...foldState.sessions.map((session) => `${harnessLabel(session.harness)} · ${sessionStateText(session.status)}`),
              ].join("\n")
            : undefined,
          purpose ? purposeWords(purpose.kind, purpose.project) : undefined,
          keptSessionText(ref)?.line,
          ref.nativeArchived && !ref.archived ? `Archived in ${harnessLabel(ref.harness)}` : undefined,
          [
            [...(ref.lineage ?? []).map((origin) => harnessLabel(origin.harness)), harnessLabel(ref.harness)].join(" → "),
            ref.model,
          ].filter(Boolean).join(" · "),
          ref.cwd,
          handle,
          !made && branch ? `Worktree on ${branch}` : undefined,
          isPinned ? "Pinned" : undefined,
          appState ? appMarkLabel(appState, appPort) : undefined,
          "Double-click the title to rename",
          made ? `\n${worktreeTip(made, summary).join("\n")}` : undefined,
        ]
          .filter(Boolean)
          .join("\n")}
        data-active={lit || undefined}
        data-picked={picked || undefined}
        aria-selected={picked || undefined}
        data-thread-row
        data-thread-id={thread}
        data-thread-handle={handle}
        data-flip-key={ref.path}
        data-conversation-id={target.kind === "live" ? target.id : undefined}
        data-thread-indent={indent || undefined}
        data-apex-row={withFins || undefined}
        data-made-apex={madeApex || undefined}
        data-apex-drop={madeApex && thread ? thread : undefined}
        data-apex-dropping={dropping || undefined}
        data-apex-open={withFins ? fins.open : undefined}
        data-fin-counts={fins.label}
        data-thread-purpose={setup ? "setup" : undefined}
        data-thread-worktree={branch}
        data-kept={ref.archived ? (ref.copyOnly ? "copy" : "records") : undefined}
        data-work-status={work ?? undefined}
        data-marked-unread={unreadMark || undefined}
        data-row-detailed={twoLines || undefined}
        className={cn(ROW_SURFACE, !lead && "pl-2.5", twoLines && "h-11 gap-2.5", dropping && "bg-fill-selected hover:bg-fill-selected")}
      >
        {lead}
        {editing !== null ? (
          <input
            autoFocus
            value={editing}
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => setEditing(event.target.value)}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === "Enter") {
                void renameThreadTitle({ thread, path: ref.path, title: editing, shown: override ?? named ?? ref.title ?? "", native: ref.title })
                setEditing(null)
              }
              if (event.key === "Escape") setEditing(null)
            }}
            onBlur={() => setEditing(null)}
            className="min-w-0 flex-1 bg-raised px-1 text-ui text-foreground ring-1 ring-hairline focus:outline-none"
          />
        ) : (
          <span className="flex min-w-0 flex-1 flex-col">
            {/* Two lines: the time stands beside the name, so the line under it has the row's whole width. */}
            <span className="flex min-w-0 items-center gap-2">
              <span
                data-row-title
                onDoubleClick={(event) => {
                  event.stopPropagation()
                  setEditing(override ?? named ?? ref.title ?? "")
                }}
                className={cn("rail-fade min-w-0 flex-1 text-ui", titleTone(lit, status, { work, unread: unreadMark }))}
              >
                {title}
              </span>
              {twoLines ? end : null}
            </span>
            {twoLines ? <ApexLine project={apexProject} line={fins.line} ask={ask} /> : null}
          </span>
        )}
        {twoLines && editing === null ? null : end}
        {/* The row's controls float over its trailing edge on hover or focus
            (`.rail-row-actions`), so the title keeps its width. They also stay
            while a menu inside is open: the menu is portaled, so focus leaves
            the row. Over the controls the row's tip stands down for their own
            labels. */}
        <span
          data-tip-quiet
          className={cn("rail-row-actions", ROW_ACTIONS, twoLines && TWO_LINE_ACTIONS)}
          onClick={(event) => event.stopPropagation()}
        >
          <ArchiveButton {...menu} />
          <ThreadActions {...menu} />
          <Detach path={ref.path} />
        </span>
      </div>
    </ThreadContextMenu>
    {withFins ? <ApexAsks apex={thread} apexTitle={title} open={fins.open} /> : null}
    </>
  )
})
