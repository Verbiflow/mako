import { personNow } from "@/state/screen-origin"
import { memo, useMemo, useState, type KeyboardEvent, type ReactNode } from "react"
import { ArchiveIcon, Columns2Icon, PencilLineIcon, PlusIcon, Rows2Icon, ScrollTextIcon, XIcon } from "lucide-react"
import { ThreadMark } from "@/components/rail/thread-status"
import { IconAction } from "@/components/ui/kit"
import { ContextMenu, ContextMenuContent, ContextMenuTrigger, MenuItem, MenuSeparator } from "@/components/ui/menu"
import { formatChord } from "@/extend/commands"
import { presenceThreadStatus } from "@/lib/thread-fold"
import type { ThreadRef } from "@/lib/types"
import { cn } from "@/lib/utils"
import {
  apexHistory,
  closeDraftTab,
  draftWords,
  newSessionInThread,
  onScreenTab,
  sessionPromptedAt,
  sessionTabFacts,
  sessionTabTitle,
  stripTabTitle,
  useMinute,
  useThreadIsApex,
  type OnScreen,
  type SessionTab,
} from "@/state/thread-sessions"
import { lastWorked } from "@mako/host/contracts/session-choice"
import { formatRelative } from "@/lib/format"
import { harnessLabel } from "@/lib/harness-label"
import { sessionDetail } from "@/lib/session-words"
import { useAcp } from "@/state/acp"
import { useThreadGroups } from "@/state/thread-groups"
import { useWorktrees } from "@/state/worktrees"
import { handleOfThread, handleProject } from "@/lib/thread-handle"
import { archiveSessionTab } from "@/state/session-archive"
import { openInPane, openTabInPane } from "@/state/session-panes"
import { pressTab } from "@/state/tab-drag"
import { sameThreadStatus, threadStatus, useThreads, type ThreadStatus } from "@/state/threads"
import { AGENT_TAB_ID, viewer } from "@/state/viewer"
import { useWindowRoutes } from "@/state/window-routes"
import { useThreadTitle } from "@/state/thread-titles"

/** Only news belongs on a tab: running, waiting on background work, blocked, failed, or an answer you have not read. */
function shownStatus(status: ThreadStatus, onScreen: boolean): ThreadStatus | null {
  if (status.kind === "working" || status.kind === "background" || status.kind === "external-active" || status.kind === "needs-permission" || status.kind === "failed")
    return status
  return status.kind === "review" && status.unread && !onScreen ? status : null
}

const IDLE: ThreadStatus = { kind: "idle" }

const NativeTabMark = memo(function NativeTabMark({ threadRef, harness, onScreen }: { threadRef: ThreadRef; harness: string; onScreen: boolean }) {
  const status = useThreads((state) => threadStatus(threadRef, state), sameThreadStatus)
  return <ThreadMark status={shownStatus(status, onScreen) ?? IDLE} harness={harness} lit={onScreen} cut={onScreen ? "var(--raised)" : "var(--shell)"} />
})

/** A tab's one mark: its agent's glyph with its news round it, as its rail row wears it. */
function TabMark({ tab, harness, onScreen }: { tab: SessionTab; harness: string; onScreen: boolean }) {
  if (tab.kind !== "draft" && tab.ref) return <NativeTabMark threadRef={tab.ref} harness={harness} onScreen={onScreen} />
  const shown = tab.kind !== "draft" && tab.presence ? shownStatus(presenceThreadStatus(tab.presence), onScreen) : null
  return <ThreadMark status={shown ?? IDLE} harness={harness} lit={onScreen} cut={onScreen ? "var(--raised)" : "var(--shell)"} />
}

/**
 * When the person last worked in a Session, at the tab's end ("20d"), and its standing in the tab's tooltip, with the
 * tab it was forked from by name (`titles`, each of the strip's Sessions by ID): which tab is the Session left behind,
 * without opening each.
 */
function useTabWorked(tab: SessionTab, thread: string | undefined, titles: ReadonlyMap<string, string>): { at: number; detail: string } | undefined {
  const group = useThreadGroups((state) => (thread ? state.groups[thread] : undefined))
  const prompted = useAcp((state) => (tab.kind === "session" ? sessionPromptedAt(state, tab.id) : undefined))
  const now = useMinute()
  if (tab.kind !== "session") return undefined
  const facts = sessionTabFacts(tab, group, prompted)
  return { at: lastWorked(facts), detail: sessionDetail(facts, now, harnessLabel(facts.harness), facts.forkOf === undefined ? undefined : titles.get(facts.forkOf)) }
}
function moveFocus(event: KeyboardEvent<HTMLButtonElement>) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
  event.preventDefault()
  const list = event.currentTarget.closest('[role="tablist"]')
  const tabs = [...(list?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])]
  const index = tabs.indexOf(event.currentTarget)
  const next =
    event.key === "Home"
      ? tabs[0]
      : event.key === "End"
        ? tabs.at(-1)
        : tabs[(index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length]
  next?.focus()
  next?.click()
}

/**
 * A Session tab's own actions. They act on this Session alone; the rail
 * row's menu acts on the whole Thread.
 */
function SessionTabMenu({ tab, thread, title, alone, children }: {
  tab: Extract<SessionTab, { kind: "session" }>
  thread: string
  title: string
  alone: boolean
  children: ReactNode
}) {
  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-52">
        <MenuItem data-session-action="open-transcript" onSelect={() => { void viewer.openTranscript(personNow(), { live: tab.presence?.key, path: tab.ref?.path ?? tab.presence?.threadPath }, title) }}>
          <ScrollTextIcon className="size-3.5" />Open transcript
        </MenuItem>
        <MenuSeparator />
        <MenuItem onSelect={() => { openInPane(personNow(), tab, thread, "right") }}>
          <Columns2Icon className="size-3.5" />Open to the right
        </MenuItem>
        <MenuItem onSelect={() => { openInPane(personNow(), tab, thread, "down") }}>
          <Rows2Icon className="size-3.5" />Open below
        </MenuItem>
        <MenuSeparator />
        <MenuItem disabled={alone} onSelect={() => { void archiveSessionTab(tab, thread) }}>
          <ArchiveIcon className="size-3.5" />Archive session
        </MenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

function SessionTabButton({
  tab,
  thread,
  paneId,
  selected,
  arrived,
  closable,
  alone,
  menu,
  titles,
  history,
}: {
  tab: SessionTab
  thread?: string
  /** An Apex's earlier conversation: read-only, its Fins gone on with the newest (`apexHistory`). */
  history: boolean
  paneId: string
  selected: boolean
  arrived: boolean
  /** Whether this is its Thread's only Session: its tab reads the Thread's name (`stripTabTitle`). */
  alone: boolean
  /** Each of the strip's Sessions' titles by ID: a fork's tooltip names its parent. */
  titles: ReadonlyMap<string, string>
  /** False while this is the Thread's only Session: archiving it is archiving the Thread, from its row. */
  closable: boolean
  /** Its own menu: opening it in another pane, its transcript, archiving it. */
  menu: boolean
}) {
  const composerHarness = useThreads((state) => state.composerHarness)
  const named = useThreadTitle(thread, tab.kind === "session" ? tab.ref?.path ?? tab.presence?.threadPath : undefined)
  const title = tab.kind === "draft" && !selected ? "Draft" : stripTabTitle(tab, alone, named)
  const worked = useTabWorked(tab, thread, titles)
  // Its Thread's handle, last in the tab's tooltip, as its rail row's tip says it.
  const project = useWorktrees((state) => {
    if (tab.kind !== "session") return undefined
    if (tab.presence?.elsewhere) return tab.presence.workspace ?? tab.presence.cwd
    return handleProject(tab.ref ?? { cwd: tab.presence?.cwd }, state.folderMap)
  })
  const handle = tab.kind === "session" ? handleOfThread(thread, project) : undefined
  const words = draftWords(useThreadIsApex(thread))
  const harness =
    tab.kind === "draft"
      ? selected ? composerHarness : tab.draft.harness
      : (tab.presence?.harness ?? tab.ref?.harness)
  const open = () => openTabInPane(personNow(), paneId, thread, tab)
  const close = tab.kind === "draft" || closable
    ? () => {
        if (tab.kind === "draft") closeDraftTab(tab.draft)
        else if (thread) void archiveSessionTab(tab, thread)
      }
    : undefined
  const body = (
    <div
      data-active={selected || undefined}
      data-new={arrived || undefined}
      onAuxClick={(event) => {
        if (event.button === 1) close?.()
      }}
      className={cn(
        "session-tab group @container/tab relative flex h-7 w-56 min-w-16 max-w-56 shrink items-center overflow-hidden",
        selected
          ? "bg-raised text-foreground"
          : "bg-shell text-faint hover:bg-fill-hover hover:text-muted-foreground"
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        tabIndex={selected ? 0 : -1}
        data-tab-id={selected ? AGENT_TAB_ID : undefined}
        data-session-tab={tab.id}
        data-history={history || undefined}
        title={tab.kind === "draft" ? `${words.tab}${selected ? "" : ", not sent yet"}` : [title, history ? "An earlier conversation, read-only" : undefined, worked?.detail, handle].filter(Boolean).join("\n")}
        data-thread-handle={handle}
        onPointerDown={(event) => {
          if (thread && menu) pressTab(event, { tab, thread, title }, event.currentTarget)
        }}
        onMouseDown={(event) => {
          if (event.button === 0 && event.detail > 0) open()
        }}
        onClick={(event) => {
          if (event.detail === 0) open()
        }}
        onKeyDown={moveFocus}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 truncate px-1.5 text-left text-ui font-medium"
      >
        {harness ? (
          <TabMark tab={tab} harness={harness} onScreen={selected} />
        ) : (
          <PencilLineIcon aria-hidden className="size-3.5" />
        )}
        <span className="truncate">{title}</span>
      </button>
      <span className="flex shrink-0 items-center gap-0.5 pr-1">
        {worked ? <span className="hidden px-0.5 text-label font-normal tabular-nums text-faint @[10rem]/tab:inline" data-session-age>{formatRelative(worked.at)}</span> : null}
        {close ? (
          <button
            type="button"
            aria-label={tab.kind === "draft" ? `Close ${words.tab}` : `Archive ${title}`}
            title={tab.kind === "draft" ? "Close. Unsent text is kept for next time." : "Archive this session. Restore it from Archived."}
            onClick={close}
            className={cn(
              "pressable -mr-0.5 flex size-5 shrink-0 items-center justify-center text-faint hover:bg-fill-hover hover:text-foreground",
              selected
                ? "opacity-80"
                : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-80 group-focus-within:pointer-events-auto group-focus-within:opacity-80"
            )}
          >
            <XIcon className="size-3" />
          </button>
        ) : null}
      </span>
    </div>
  )
  return tab.kind === "session" && thread && menu ? (
    <SessionTabMenu tab={tab} thread={thread} title={title} alone={!closable}>{body}</SessionTabMenu>
  ) : body
}

/**
 * The agent slot of the workbench strip for a Thread: one tab per Session (after the split only an Apex has several,
 * its earlier ones history), the draft last, then `+`. A tab that joins while you watch slides in
 * from the `+` side. Mount one list per Thread, so switching Threads paints
 * the strip still.
 */
export function SessionTabList({
  tabs,
  here,
  paneId,
  agentActive,
}: {
  tabs: readonly SessionTab[]
  here: OnScreen
  paneId: string
  agentActive: boolean
}) {
  // Rendering the initial tabs can take more than a frame. Their identity,
  // rather than elapsed mount time, distinguishes later arrivals.
  const [initial] = useState(() => new Set(tabs.map(tab => tab.id)))
  const current = onScreenTab(here)
  // A window that routes has no host of its own to archive a Session through, nor panes to open one in.
  const routed = useWindowRoutes((state) => state.routes !== null)
  const sessions = tabs.filter((tab) => tab.kind === "session").length
  const alone = sessions === 1
  const closable = !routed && sessions > 1
  const titles = useMemo(() => new Map(tabs.flatMap((tab) => (tab.kind === "session" ? [[tab.id, sessionTabTitle(tab)] as const] : []))), [tabs])
  const group = useThreadGroups((state) => (here.thread ? state.groups[here.thread] : undefined))
  const apex = useThreadIsApex(here.thread)
  return (
    <>
      {tabs.map((tab) => (
        <SessionTabButton
          key={tab.id}
          tab={tab}
          thread={here.thread}
          paneId={paneId}
          selected={agentActive && tab.id === current}
          arrived={!initial.has(tab.id)}
          closable={closable}
          alone={alone}
          menu={!routed}
          titles={titles}
          history={tab.kind === "session" && apexHistory(group, tab.id, apex)}
        />
      ))}
      <AddSessionButton apex={apex} />
    </>
  )
}

/** The strip's `+`: a new Thread in this Thread's place, or on an Apex a new conversation of it (`draftWords`). */
function AddSessionButton({ apex }: { apex: boolean }) {
  return (
    <IconAction label={draftWords(apex).tab} keys={formatChord("mod+t")} size="xs" data-add-session="new" className="shrink-0" onClick={() => { newSessionInThread(personNow()) }}>
      <PlusIcon />
    </IconAction>
  )
}
