import { settleRows, SETTLE_HINT, SHOW_THREADS_HINT, useRailRest } from "@/state/rail-settle"
import { useRef, useState, type ReactElement } from "react"
import type { TranscriptSource } from "@mako/host/contracts/transcript-document"
import { toast } from "sonner"
import { ArchiveIcon, ArchiveRestoreIcon, ClipboardCopyIcon, RefreshCwIcon, ClipboardListIcon, CopyIcon, FolderOpenIcon, HistoryIcon, MoreHorizontalIcon, PencilLineIcon, PinIcon, PinOffIcon, ScrollTextIcon, Share2Icon, SquareIcon, Trash2Icon, WorkflowIcon } from "lucide-react"
import { ChevronDownIcon, ChevronRightIcon, ChevronsDownIcon, CheckIcon, CircleCheckIcon, Undo2Icon, CircleDashedIcon, FolderPlusIcon, MailIcon, MailOpenIcon } from "lucide-react"
import { ContextMenuContent, ContextMenuOnDemand, MenuContent, MenuItem, MenuLabel, MenuOnDemand, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger } from "@/components/ui/menu"
import { WORK_STATUSES, WORK_STATUS_WORDS } from "@mako/host/contracts/thread-marks"
import { chatFolderOf } from "@mako/host/contracts/chat-folders"
import { WorkGlyph } from "@/components/rail/work-status"
import { markThreads, setWorkStatus, useThreadMarks } from "@/state/thread-marks"
import { useChatFolders } from "@/state/chat-folders"
import { turnChatIntoProject } from "@/state/open-project"
import { desktop } from "@/state/desktop"
import { IfCanReveal } from "@/components/ui/machine-gate"
import { inCloud, threadLifecycle, type ThreadControls, type ThreadTarget } from "@/state/thread-lifecycle"
import { archivedWithWorktree, removeWorktree, useWorktrees, useWorktreeSummaries, worktreeAt } from "@/state/worktrees"
import { discardSessionDraft, useThreadGroups } from "@/state/thread-groups"
import { wholeThreadTargets } from "@/state/session-archive"
import { viewer } from "@/state/viewer"
import { personNow } from "@/state/screen-origin"
import { lostVersions } from "@/state/lost-versions"
import { CodePiece } from "@/components/ui/code-piece"
import { pressedAnchor, type PressedPlace } from "@/lib/pressed-anchor"
import { restoreVersionsCode } from "@/desk/pieces"
import { useWindowRoutes, windowRoutesStore } from "@/state/window-routes"
import { automationFromThread } from "@/state/automations-view"
import { ApexMenuItems } from "@/components/apexes/apex-menu-items"
import { SHARE_ACTION } from "@/components/share/share-words"
import { anchorFor, threadShares } from "@/state/thread-shares"
import { useCloudAccount } from "@/state/cloud-account"
import { regenerateThreadTitle, useTitleRegenerable } from "@/state/thread-titles"
import { toggleApexOpen } from "@/state/prefs"

export interface ThreadMenuProps {
  finsOpen?: boolean
  target: ThreadTarget
  title: string
  archived: boolean
  running: boolean
  archiveBlocked: boolean
  controlled: boolean
  path?: string
  thread?: string
  /** Its Thread's handle (`handleOfThread`), which the menu copies. */
  handle?: string
  cwd?: string
  /** Every Session a folded row stands for; archive puts them all away. */
  archiveTargets?: ThreadTarget[]
  pinned?: boolean
  onPin?: () => void
  onRename?: () => void
}

async function stopRun(target: ThreadTarget, known: ThreadControls | null): Promise<void> {
  try {
    const latest = known ?? await threadLifecycle.controls(target)
    if (latest.stop) await threadLifecycle.stop(latest.stop)
    else toast(latest.external ? "This run is controlled by another app" : "There is no running task to stop")
  } catch (error) {
    toast.error("The run could not be stopped", { description: error instanceof Error ? error.message : "Controls are unavailable" })
  }
}

/**
 * What a row's menu knows only while it's open: the run's controls, read
 * when it opens, and a rename waiting for the menu to hand focus back.
 */
function useThreadMenu(props: ThreadMenuProps) {
  const [controls, setControls] = useState<ThreadControls | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Versions of its files the disk lost: asked when the menu opens, so the entry shows only when there are some.
  const [lost, setLost] = useState(0)
  const [restoring, setRestoring] = useState(false)
  // The menu's row that chose it: the restore list opens there.
  const [restoreAnchor, setRestoreAnchor] = useState<Element | PressedPlace | null>(null)
  // Restore chosen at least once: its dialog mounts from then (`Restore`).
  const [restored, setRestored] = useState(false)
  const renaming = useRef(false)
  return {
    controls,
    error,
    lost,
    restoring,
    restored,
    restoreAnchor,
    restore: () => {
      setRestoreAnchor(pressedAnchor())
      setRestored(true)
      setRestoring(true)
    },
    doneRestoring: () => setRestoring(false),
    onOpenChange: (open: boolean) => {
      if (!open) { setControls(null); return }
      setError(null)
      // A window that routes draws its own menu, from what it already holds.
      if (windowRoutesStore.get().routes) return
      void threadLifecycle.controls(props.target).then(setControls).catch((failure) => setError(failure instanceof Error ? failure.message : "Controls are unavailable"))
      if (props.thread) void lostVersions(props.thread).then((found) => setLost(found.length))
    },
    rename: () => { renaming.current = true },
    // A rename's field takes focus once the menu has closed, not before, or the menu's own focus return would blur it.
    onCloseAutoFocus: (event: Event) => {
      if (!renaming.current) return
      renaming.current = false
      event.preventDefault()
      props.onRename?.()
    },
  }
}

/** The menu's items: the host's, or those of a window that routes (`WindowRoutes.threadMenu`), which has no host of its own. */
function ThreadMenuItems({ props, menu }: { props: ThreadMenuProps; menu: ReturnType<typeof useThreadMenu> }) {
  const routes = useWindowRoutes((state) => state.routes)
  const { thread, target, finsOpen } = props
  return (
    <>
      {thread && finsOpen !== undefined ? (
        <MenuItem onSelect={() => toggleApexOpen(thread, !finsOpen)}>
          {finsOpen ? <ChevronDownIcon className="size-3.5" /> : <ChevronRightIcon className="size-3.5" />}
          {finsOpen ? "Hide Fins" : "Show Fins"}
        </MenuItem>
      ) : null}
      {routes ? routes.threadMenu(thread, target.kind === "live" ? target.id : undefined) : <HostThreadMenuItems props={props} menu={menu} />}
    </>
  )
}

/**
 * Archive or restore what a row stands for, from its menu or its hover button: the whole Thread, or one Session of it
 * when the row is one archived Session of a Thread still out.
 */
function useArchive(props: ThreadMenuProps) {
  const { target, archived, running, thread, cwd, archiveTargets } = props
  const worktree = useWorktrees((state) => worktreeAt(state.worktrees, cwd)?.worktree)
  // An archived row of a Thread whose other Sessions are still out is one Session of it.
  const oneOfMany = useThreadGroups((state) => !archiveTargets && thread !== undefined && state.groups[thread] !== undefined)
  // A cloud Thread is archived in the cloud, for every device, and only between turns: its machine packs as it goes.
  const cloud = inCloud(target)
  const archive = async () => {
    const restoringOne = archived && oneOfMany && !cloud
    const targets = restoringOne ? [target] : (thread && wholeThreadTargets(thread, archived)) || archiveTargets || [target]
    // Putting the whole Thread away, with nothing running in it, is when its worktree stops being needed; a cloud
    // Thread's is where restoring it brings it back to.
    const leftBehind = !archived && !running && !cloud ? worktree : undefined
    const changed = await threadLifecycle.archive(targets, !archived, !restoringOne && !leftBehind)
    if (changed && restoringOne) toast("Session restored")
    if (changed && leftBehind) void archivedWithWorktree(leftBehind, () => void threadLifecycle.archive(targets, false, false))
    if (changed && !archived && thread) discardSessionDraft(thread)
  }
  return { archive, worktree, oneOfMany, cloud }
}

/** Changing status leaves the conversation, its draft and its checkout open. */
export function DoneButton({ thread, title, done }: { thread: string; title: string; done: boolean }) {
  const routes = useWindowRoutes(state => state.routes)
  if (routes && !routes.setDone) return null
  return (
    <button
      type="button"
      data-row-done={done ? "reopen" : "done"}
      aria-label={done ? `Reopen ${title}` : `Mark ${title} as done`}
      title={done ? "Reopen" : "Mark as done"}
      className="pressable flex size-6 shrink-0 items-center justify-center text-faint hover:bg-fill-hover hover:text-foreground"
      onClick={event => {
        event.stopPropagation()
        if (routes) routes.setDone?.(thread, !done)
        else void setWorkStatus(thread, done ? null : "done")
      }}
    >
      {done ? <Undo2Icon className="size-3.5" /> : <CircleCheckIcon className="size-3.5" />}
    </button>
  )
}

/** A row's hover Archive (or Restore, in Archived). A window that routes archives from its own menu. */
export function ArchiveButton(props: ThreadMenuProps) {
  const routed = useWindowRoutes((state) => state.routes !== null)
  const { archive } = useArchive(props)
  if (routed || (props.archiveBlocked && !props.archived)) return null
  const label = props.archived ? "Restore" : "Archive"
  return (
    <button
      type="button"
      aria-label={`${label} ${props.title}`}
      title={props.archived ? "Restore" : "Archive  E"}
      data-row-archive
      onClick={(event) => {
        event.stopPropagation()
        void archive()
      }}
      className="pressable flex size-6 shrink-0 items-center justify-center text-faint hover:bg-fill-hover hover:text-foreground"
    >
      {props.archived ? <ArchiveRestoreIcon className="size-3.5" /> : <ArchiveIcon className="size-3.5" />}
    </button>
  )
}

function HostThreadMenuItems({ props, menu }: { props: ThreadMenuProps; menu: ReturnType<typeof useThreadMenu> }) {
  const { target, title, archived, running, path, thread, handle, cwd, pinned, onPin, onRename } = props
  const { controls, error } = menu
  const blocked = props.archiveBlocked || controls?.archiveBlocked
  const { archive, worktree, oneOfMany, cloud } = useArchive(props)
  const uncommitted = useWorktreeSummaries((state) => (worktree ? state.byPath[worktree.path]?.changes ?? 0 : 0))
  // A record's transcript where it has one; a live conversation's, read of the host that runs it, where it hasn't.
  const transcript: TranscriptSource | undefined = path ? { kind: "file", path } : target.kind === "live" ? { kind: "live", id: target.id } : undefined
  // A share is the account's: offered once this Mac is signed in to it.
  const signedIn = useCloudAccount((state) => state.account?.state.status === "signed-in")
  // A title Mako generated, or none yet, can be asked again; a name somebody chose is theirs.
  const regenerable = useTitleRegenerable(thread)
  return (
    <>
      {thread ? <ThreadMarkItems thread={thread} title={title} cwd={cwd} /> : null}
      {onPin ? (
        <MenuItem onSelect={onPin}>
          {pinned ? <PinOffIcon className="size-3.5" /> : <PinIcon className="size-3.5" />}{pinned ? "Unpin" : "Pin"}
        </MenuItem>
      ) : null}
      {onRename ? (
        <MenuItem data-thread-action="rename" onSelect={menu.rename}>
          <PencilLineIcon className="size-3.5" />Rename
        </MenuItem>
      ) : null}
      {thread && regenerable ? (
        <MenuItem data-thread-action="regenerate-title" onSelect={() => void regenerateThreadTitle(thread)}>
          <RefreshCwIcon className="size-3.5" />Regenerate title
        </MenuItem>
      ) : null}
      {handle ? (
        <MenuItem data-thread-action="copy-handle" onSelect={() => { void navigator.clipboard.writeText(handle).then(() => toast("Handle copied")) }}>
          <CopyIcon className="size-3.5" />Copy handle
          <MenuKey>{handle}</MenuKey>
        </MenuItem>
      ) : null}
      {path || target.kind === "live" ? <MenuSeparator /> : null}
      {path || target.kind === "live" ? (
        <MenuItem data-thread-action="open-transcript" onSelect={() => { void viewer.openTranscript(personNow(), { live: target.kind === "live" ? target.id : undefined, path }, title) }}>
          <ScrollTextIcon className="size-3.5" />Open transcript
        </MenuItem>
      ) : null}
      {transcript ? <>
        <MenuItem onSelect={() => { void threadLifecycle.copyTranscript(transcript, "concise") }}><ClipboardListIcon className="size-3.5" />Copy concise transcript</MenuItem>
        <MenuItem onSelect={() => { void threadLifecycle.copyTranscript(transcript, "full") }}><ClipboardCopyIcon className="size-3.5" />Copy full transcript</MenuItem>
      </> : null}
      {target.kind === "live" && signedIn ? (
        <MenuItem data-thread-action="share" onSelect={(event) => threadShares.openDialog(target.id, title, anchorFor(target.id, event.currentTarget))}>
          <Share2Icon className="size-3.5" />{SHARE_ACTION}
        </MenuItem>
      ) : null}
      {target.kind === "live" ? (
        <MenuItem data-thread-action="make-automation" onSelect={() => { void automationFromThread(target.id, title) }}>
          <WorkflowIcon className="size-3.5" />Make this an automation
        </MenuItem>
      ) : null}
      {thread ? <ApexMenuItems thread={thread} title={title} {...(target.kind === "live" && { conversation: target.id })} /> : null}
      {menu.lost ? (
        <MenuItem data-thread-action="restore-version" onSelect={menu.restore}>
          <HistoryIcon className="size-3.5" />Restore a version from the last 14 days
        </MenuItem>
      ) : null}
      {worktree ? <>
        <MenuSeparator />
        <MenuLabel>Worktree on {worktree.branch}</MenuLabel>
        <MenuItem onSelect={() => { void navigator.clipboard.writeText(worktree.path).then(() => toast("Worktree path copied")) }}><CopyIcon className="size-3.5" />Copy its path</MenuItem>
        <IfCanReveal>
          <MenuItem onSelect={() => { void desktop.revealPath(worktree.path) }}><FolderOpenIcon className="size-3.5" />Show the folder</MenuItem>
        </IfCanReveal>
        <MenuItem data-thread-action="remove-worktree" disabled={uncommitted > 0} onSelect={() => { void removeWorktree(worktree) }}>
          <Trash2Icon className="size-3.5" />
          <span className="min-w-0 flex-1">
            Remove worktree, keep branch
            {uncommitted ? <span className="block text-label text-faint">{uncommitted === 1 ? "1 file isn't committed" : `${uncommitted} files aren't committed`}</span> : null}
          </span>
        </MenuItem>
      </> : null}
      <MenuSeparator />
      {running ? (
        <MenuItem disabled={!controls?.stop} onSelect={() => { void stopRun(target, controls) }}>
          <SquareIcon className="size-3" />{controls?.external ? "Controlled by another app" : "Stop run and pause queue"}
        </MenuItem>
      ) : null}
      <MenuItem data-thread-action="archive" disabled={blocked && !archived} onSelect={() => { void archive() }}>
        {archived ? <ArchiveRestoreIcon className="size-3.5" /> : <ArchiveIcon className="size-3.5" />}
        {archived ? (oneOfMany && !cloud ? "Restore session" : "Restore thread") : blocked ? "Wait for work to finish" : "Archive thread"}
      </MenuItem>
      {error ? <p role="alert" className="max-w-64 px-2 py-1 text-label text-negative">{error}</p> : null}
    </>
  )
}

/**
 * The menu's first section, what the person marks a Thread with: Mark as unread (or read), its Status, and for a chat
 * that has no project, Turn into project…. Kept in the Thread store and shown on every device (`thread-marks.ts`).
 */
function ThreadMarkItems({ thread, title, cwd }: { thread: string; title: string; cwd?: string }) {
  const rest = useRailRest(state => state.visible.get(thread))
  const unread = useThreadMarks((state) => state.byThread[thread]?.unreadAt != null)
  const status = useThreadMarks((state) => state.byThread[thread]?.status ?? null)
  const chat = useChatFolders((state) => {
    const folder = cwd ? chatFolderOf(cwd, state.root) : undefined
    return folder && !state.projects.has(folder) ? folder : undefined
  })
  return (
    <>
      <MenuItem data-thread-action="done" onSelect={() => void setWorkStatus(thread, status === "done" ? null : "done")}>
        {status === "done" ? <Undo2Icon className="size-3.5" /> : <CircleCheckIcon className="size-3.5" />}
        {status === "done" ? "Reopen" : "Mark as done"}
      </MenuItem>
      {rest ? (
        <MenuItem data-thread-action={rest.settled ? "show-in-threads" : "fold-away"} title={rest.settled ? SHOW_THREADS_HINT : SETTLE_HINT} onSelect={() => settleRows([rest])}>
          {rest.settled ? <Undo2Icon className="size-3.5" /> : <ChevronsDownIcon className="size-3.5" />}
          {rest.settled ? "Show in Threads" : "Fold away"}
        </MenuItem>
      ) : null}
      <MenuItem data-thread-action="unread" onSelect={() => void markThreads([thread], { unread: !unread })}>
        {unread ? <MailOpenIcon className="size-3.5" /> : <MailIcon className="size-3.5" />}
        {unread ? "Mark as read" : "Mark as unread"}
        <MenuKey>U</MenuKey>
      </MenuItem>
      <MenuSub>
        <MenuSubTrigger data-thread-action="status">
          {status ? <WorkGlyph status={status} className="size-3.5" /> : <CircleDashedIcon className="size-3.5" />}Status
        </MenuSubTrigger>
        <MenuSubContent className="min-w-44">
          {WORK_STATUSES.map((entry) => (
            <MenuItem key={entry} data-work-status-choice={entry} onSelect={() => void setWorkStatus(thread, entry)}>
              <WorkGlyph status={entry} className="size-3.5" />
              {WORK_STATUS_WORDS[entry]}
              {status === entry ? <CheckIcon className="ml-auto size-3.5" /> : null}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem data-work-status-choice="none" disabled={!status} onSelect={() => void setWorkStatus(thread, null)}>
            <span className="size-3.5" />No status
            {status ? null : <CheckIcon className="ml-auto size-3.5" />}
          </MenuItem>
        </MenuSubContent>
      </MenuSub>
      {chat ? (
        <MenuItem data-thread-action="turn-into-project" onSelect={() => turnChatIntoProject(chat, title)}>
          <FolderPlusIcon className="size-3.5" />Turn into project…
        </MenuItem>
      ) : null}
      <MenuSeparator />
    </>
  )
}

function MenuKey({ children }: { children: string }) {
  return <span className="ml-auto pl-4 text-label text-faint">{children}</span>
}

/** A Thread's Restore popover, code of its own: mounted once first chosen, and kept for its closing to play. */
function Restore({ thread, title, menu }: { thread: string | undefined; title: string; menu: ReturnType<typeof useThreadMenu> }) {
  if (!menu.restored) return null
  return (
    <CodePiece code={restoreVersionsCode} what="Restore">
      {({ RestoreVersions }) => <RestoreVersions thread={menu.restoring ? thread : undefined} title={title} anchor={menu.restoreAnchor} onClose={menu.doneRestoring} />}
    </CodePiece>
  )
}

/** A row's trailing controls: Stop while it runs, and the `…` menu, mounted when it's first opened (`MenuOnDemand`). */
export function ThreadActions(props: ThreadMenuProps) {
  const { target, title, running, controlled } = props
  const menu = useThreadMenu(props)
  const [busy, setBusy] = useState(false)
  const stop = async () => {
    if (busy) return
    setBusy(true)
    await stopRun(target, menu.controls)
    setBusy(false)
  }
  return (
    <span className="flex shrink-0 items-center" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
      {running && controlled ? <button type="button" aria-label={`Stop ${title}`} title="Stop this run and pause its queue" disabled={busy} onClick={() => { void stop() }} className="pressable flex size-6 items-center justify-center text-faint hover:bg-fill-hover hover:text-foreground disabled:opacity-40"><SquareIcon className="size-2.5 fill-current" strokeWidth={0} /></button> : null}
      <MenuOnDemand
        onOpenChange={menu.onOpenChange}
        trigger={<button type="button" aria-label={`Actions for ${title}`} className="pressable flex size-6 shrink-0 items-center justify-center text-faint hover:bg-fill-hover hover:text-foreground data-[state=open]:bg-fill-hover data-[state=open]:text-foreground"><MoreHorizontalIcon className="size-3.5" /></button>}
        content={
          <MenuContent align="end" sideOffset={4} className="min-w-52" onCloseAutoFocus={menu.onCloseAutoFocus}>
            <ThreadMenuItems props={props} menu={menu} />
          </MenuContent>
        }
      />
      <Restore thread={props.thread} title={title} menu={menu} />
    </span>
  )
}

/** Right-click on a row opens the same menu as its `…`, at the pointer, mounted when it's first asked for (`ContextMenuOnDemand`). */
export function ThreadContextMenu({ children, ...props }: ThreadMenuProps & { children: ReactElement }) {
  const menu = useThreadMenu(props)
  return (
    <>
      <ContextMenuOnDemand
        onOpenChange={menu.onOpenChange}
        content={
          <ContextMenuContent className="min-w-52" onCloseAutoFocus={menu.onCloseAutoFocus}>
            <ThreadMenuItems props={props} menu={menu} />
          </ContextMenuContent>
        }
      >
        {children}
      </ContextMenuOnDemand>
      <Restore thread={props.thread} title={props.title} menu={menu} />
    </>
  )
}
