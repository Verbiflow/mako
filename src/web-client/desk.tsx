import { useFolderHoldNotice } from "@/components/composer/folder-notice-slot"
import { useAccountRoomNotice, useLimitBackNotice, useLimitContinueNotice } from "@/components/composer/account-notice"
import { BOARD_MAX_FOLDERS } from "@mako/host/contracts/project-pulls"
import { PullsPageView } from "@/components/pulls/pulls-page"
import { revealFolder } from "@/state/rail-ranks"
import { AskBringBack } from "@/components/composer/ask-bring-back"
import { askBringBack } from "./moves"
import { Activity, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { LinkIcon, MoonIcon, PanelRightIcon, PlusIcon, SearchIcon, SquareIcon, XIcon, ArchiveIcon, ClipboardCopyIcon, ClipboardListIcon, Share2Icon } from "lucide-react"
import { toast } from "sonner"
import { CommandPalette } from "@/components/palette/command-palette"
import { loadWebSettings, paletteThreads, useThreadOpener } from "./palette-threads"
import { InboxView } from "@/components/inbox/inbox-view"
import { inboxShortcut } from "@/components/inbox/open-inbox"
import { inboxView, inboxViewStore, standalonePage, useInboxView } from "@/state/inbox-view"
import { AgentThreads } from "@/components/rail/agent-threads"
import { Divider } from "@/components/shell/divider"
import { useSideSlide } from "@/components/shell/side-slide"
import { RailToggle, TitleStrip } from "@/components/shell/title-bar"
import { PlaceMark } from "@/components/ui/place-mark"
import { runPlace } from "@mako/host/contracts/account-devices"
import { useStaleSendNotice } from "@/components/composer/stale-send-notice"
import { FinTab } from "@/components/stage/child-tabs"
import { SessionTabList } from "@/components/stage/session-tabs"
import { RoutedOpenContext } from "@/components/transcript/routed-open"
import { Welcome } from "@/components/transcript/transcript"
import { OceanScene } from "@/components/ui/ocean-scene"
import { WindowBackdrop } from "@/components/ui/window-backdrop"
import { WorkbenchStrip } from "@/components/stage/stage-strip"
import { Avatar } from "@/components/ui/avatar"
import { IconAction, Keys } from "@/components/ui/kit"
import { MakoMark } from "@/components/ui/mako-mark"
import { MenuItem, MenuSeparator } from "@/components/ui/menu"
import { ConfirmHost } from "@/components/ui/confirm-host"
import { ApexDialogSlot } from "@/components/apexes/apex-dialog-slot"
import { ShareDialogSlot } from "@/components/share/share-dialog"
import { SHARE_ACTION } from "@/components/share/share-words"
import { anchorFor, threadShares } from "@/state/thread-shares"
import { threadLifecycle } from "@/state/thread-lifecycle"
import { ApexMenuItems } from "@/components/apexes/apex-menu-items"
import { openNewApex } from "@/state/apexes"
import { WaitAtSlot } from "@/components/composer/wait-at-slot"
import { TooltipProvider } from "@/components/ui/tooltip"
import { commands, formatChord, keysFor, matchesChord, registerCommands } from "@/extend/commands"
import { registerNotice } from "@/extend/notices"
import { useCopyNotice } from "@/components/composer/copy-notice"
import { cn } from "@/lib/utils"
import { acp, acpStore, activeLiveAcp, useAcp } from "@/state/acp"
import { prefsStore, setPref, togglePref, usePrefs } from "@/state/prefs"
import { store } from "@/state/session"
import { noteOpenedByScreen, useThreadTabs } from "@/state/thread-sessions"
import type { ThreadMarkEntry } from "@mako/host/contracts/thread-marks"
import { threadMarksStore } from "@/state/thread-marks"
import { canMark, markOnOwner, settleAskedMarks, shownMarks, useAskedMarks } from "./thread-marks"
import { routeWindow } from "@/state/window-routes"
import { useAccountList } from "./account-list"
import { AgentsLayer } from "./agents-layer"
import { DeskSide } from "./desk-side"
import { deskComposerChunk } from "./chunks"
import { ScreenFailed, ScreenLoading } from "./code-unavailable"
import { LazyBoundary } from "@/components/ui/lazy-boundary"
import { SetupLayer } from "./setup-layer"
import { closeSetup, setupOpenStore } from "./setup-open"
import { agentsOpenStore, closeAgents, closeDeskFin, deskFinStore, openDeskFin, toggleAgents, useAgentsOpen, useDeskFin } from "./agents-open"
import { useWebClient } from "./client"
import { followListing } from "./desk-listing"
import { FinOfApexContext, childSession, placedSessionOf } from "./fin-of-apex"
import { PhoneApexDigest } from "./apex-digest"
import { StartForm, StartSheet, type StartIn } from "./new-thread"
import ProjectScreen from "./project-screen"
import { projectPlace } from "./places"
import type { ScreenRoute, WebRoute } from "./route"
import { routeHref } from "./route"
import type { Started } from "./start"
import { startedFromHere, startingWhere } from "./started"
import { OriginCrumb } from "./thread-origin"
import { useIsWebApex } from "./apexes"
import { archiveBlocked, archiveWithUndo } from "./archive-thread"
import { ThreadActions, ThreadBody } from "./thread"
import { TranscriptLoading } from "./transcript-loading"
import { foldThreads, openingSession, sessionTarget, subtitle, threadById, type WebThread } from "./threads"
import { useThread } from "./use-thread"
import { ConnectMac } from "./connect-mac"
import { macConnection } from "./mac-connection"
import { macPlace, useReach } from "./reach"
import { ReviewLayer } from "./review-layer"
import { FilesLayer } from "./files-layer"
import { closeFiles, filesOpenStore, openFiles, useFilesOpen } from "./files-open"
import { closeReview, deskReviewCode, openReview, reviewOpenStore, useReviewOpen } from "./review-open"
import { openSettings } from "@/lib/open-settings"

const DeskSettings = lazy(() => import("./desk-settings"))

/** The rail's narrowest and widest, as the desktop's. */
const RAIL_MIN = 200
const RAIL_MAX = 420
/**
 * New thread's chord in a browser. The desk's ⌘N and ⌘T belong to the browser itself (a window, a tab) and never reach a
 * page, so the web takes the chord web apps share for a new conversation; the palette offers it too.
 */
const NEW_THREAD_KEYS = "mod+shift+o"

/**
 * Mako in a laptop's browser: the desktop app, drawn by the desktop's own pieces. Its title strip (the rail's header on
 * the left, without a window's traffic lights), its rail (`AgentThreads`: every Thread on the account by project, its
 * Sessions folded into one row, its top rows and the Inbox they open, its Threads by project, search and the filter), the open Thread's Sessions as the
 * desktop's tabs over its own transcript and composer, its command palette, and its keys: ⌘K for everything, ⌘B for
 * the rail, arrows through the rail, ⌥↑/⌥↓ between Threads, ⌘L to the composer, ⌘⎋ to stop.
 *
 * The rail reads the account's list as a Mac's window reads another device's Sessions (`desk-listing.ts`), and what it
 * opens comes here (`routeWindow`): a Session is an address, its Thread's page opens it through the gateway.
 */
export default function Desk({ route, navigate, back, onStarted }: { route: WebRoute; navigate: (route: WebRoute, how?: { replace?: boolean }) => void; back: () => void; onStarted: (started: Started, where: string) => void }) {
  const page = useInboxView(standalonePage)
  const list = useAccountList((state) => state)
  // The Pull requests page's projects: each folder the account's Sessions are filed under, asked of its own computer.
  const projectFolders = useMemo(() => [...new Set(list.rows.flatMap((row) => row.project?.folder ?? row.folder ?? []))].slice(0, BOARD_MAX_FOLDERS), [list.rows])
  const client = useWebClient()
  const folded = useMemo(() => foldThreads(list), [list])
  const { threads } = folded
  const asked = useAskedMarks(state => state)
  // The wide desk renders the desktop rail. Give it the same owner reports and pending changes as the phone.
  useEffect(() => {
    const all = [...threads, ...folded.placed, ...folded.archived]
    settleAskedMarks(all)
    const byThread: Record<string, ThreadMarkEntry> = {}
    for (const thread of all) {
      const mark = shownMarks(thread, asked)
      if (mark.workStatus || mark.markedUnread) byThread[thread.id] = {
        thread: thread.id, status: mark.workStatus ?? null, statusAt: mark.workStatusAt ?? null,
        by: null, unreadAt: mark.markedUnread ? thread.activityAt : null,
      }
    }
    threadMarksStore.set({ byThread })
  }, [folded, threads, asked])
  const starting = route.kind === "new"
  const under: ScreenRoute = route.kind === "new" ? (route.over ?? { kind: "list" }) : route
  const selected = !starting && under.kind === "thread" ? under.thread : undefined
  const railOpen = usePrefs((prefs) => prefs.railOpen)
  const rail = useRef<HTMLDivElement>(null)
  // The rail and the right rail slide in and out beside the pane, as the desktop's do (`side-slide.ts`).
  const railGroup = useRef<HTMLDivElement>(null)
  const pane = useRef<HTMLElement>(null)
  const thePane = useCallback(() => pane.current, [])
  const railSlide = useSideSlide({ open: railOpen, side: "left", panel: railGroup, pane: thePane })
  // One step of the app at a time: opening another Thread replaces the one open, as the desk's rail does.
  const open = (next: ScreenRoute) => navigate(next, { replace: route.kind !== "list" })
  const [startIn, setStartIn] = useState<StartIn | undefined>(undefined)
  const newThread = (into?: StartIn) => {
    setStartIn(into)
    navigate({ kind: "new", over: under }, { replace: route.kind === "new" })
  }
  // The Thread on screen's `+`, which its pane answers with its own sheet: a new Thread here, or an Apex's new conversation.
  const addSession = useRef<(() => boolean) | null>(null)
  useEffect(() => followListing(), [])
  // The desktop's composer, which a Thread here draws under its transcript: read now, before one opens.
  useEffect(() => void deskComposerChunk.read().catch(() => undefined), [])
  // A browser has no file manager to show a path in and no folder chooser: the desk's pieces don't offer either.
  useEffect(() => store.set({ machine: { fileManager: null, chooseFolder: false } }), [])
  const latest = useRef({ open, newThread, list, navigate })
  useEffect(() => {
    latest.current = { open, newThread, list, navigate }
  })
  useEffect(
    () =>
      routeWindow({
        open: (presence) => {
          // A Session tab or a rail row opens that Session, even the one a Fin stands in front of.
          closeDeskFin()
          if (presence.threadId) latest.current.open({ kind: "thread", thread: presence.threadId, ...(presence.sessionId && { session: presence.sessionId }) })
        },
        project: anchor => latest.current.navigate({ kind: "project", anchor }),
        newSession: () => addSession.current?.() ?? false,
        newThreadIn: (cwd) => {
          revealFolder(cwd, null)
          latest.current.newThread({ place: projectPlace(latest.current.list.rows, cwd), project: cwd })
        },
        setDone: (id, done) => {
          const thread = threadById(foldThreads(latest.current.list), each => each.id === id)
          if (!thread || !canMark(thread)) {
            toast.error("Reconnect the computer running this thread to change its status")
            return
          }
          void markOnOwner(client, thread, { status: done ? "done" : null }).catch(error => {
            toast.error("The thread kept its status", { description: error instanceof Error ? error.message : String(error) })
          })
        },
        threadMenu: (thread, conversation) => <DeskThreadMenu thread={thread} conversation={conversation} />,
        agents: toggleAgents,
        fin: (thread, agent) => {
          // A Fin placed on another device is a Thread of its own there (decision D6): its own page opens, by the row
          // its device lists, through the gateway to that device, which answers.
          const own = placedSessionOf(agent)
          if (own) return latest.current.open({ kind: "thread", thread: own.row.thread, session: own.row.session })
          const listed = foldThreads(latest.current.list).threads.find((each) => each.id === thread)
          if (listed) openDeskFin(agent, thread, openingSession(listed).row.conversation)
          latest.current.open({ kind: "thread", thread })
        },
      }),
    [client]
  )
  // The Inbox lies over whatever the desk shows; its address opens it, and going anywhere else puts it away.
  useEffect(() => (under.kind === "inbox" ? inboxView.open() : inboxView.close()), [route, under.kind])
  const place = under.kind === "thread" && !starting ? `thread:${under.thread}` : starting ? "new" : under.kind
  useDeskKeys({ threads, selected, open, newThread: () => newThread(), settings: () => open({ kind: "settings" }) })
  // Every Thread by its title, project, agents and place: the palette's way to any of them from the keyboard.
  useThreadOpener((thread) => open({ kind: "thread", thread: thread.id }))
  const paletteRows = useMemo(() => paletteThreads(threads), [threads])

  // Of the desk's notices above its composer, those a laptop's browser needs: a send to an old Session asks first.
  // What an agent asked is the desk's own card (`AgentAsks`), which brings a Thread back through the sheet that picks
  // the Mac (`AskBringBack`), where the desk's own window brings it back itself.
  useEffect(() => registerNotice("stale-send", useStaleSendNotice, -11), [])
  useEffect(() => registerNotice("limit-continue", useLimitContinueNotice, -4), [])
  useEffect(() => registerNotice("limit-back", useLimitBackNotice, -4), [])
  useEffect(() => registerNotice("account-room", useAccountRoomNotice, -4), [])
  // Messages waiting for their Thread's folder: its way back, the path asked for here, where there's no folder chooser.
  useEffect(() => registerNotice("folder-hold", useFolderHoldNotice, -6), [])
  // A Thread read from its Mac's copy, that Mac off: what the Mac is and the one thing that brings it back, as the desk says it.
  useEffect(() => registerNotice("device-copy", useCopyNotice), [])

  return (
    <AskBringBack value={askBringBack}>
    <TooltipProvider delayDuration={350}>
    <div data-window-shell className="web-desk relative isolate flex min-h-0 min-w-0 flex-1 flex-col bg-shell">
      <WindowBackdrop />
      <DeskTitleBar starting={starting} onNew={() => newThread()} />
      <div className="relative flex min-h-0 min-w-0 flex-1">
        {railSlide.present ? (
          <div ref={railGroup} className={cn("flex min-h-0 shrink-0", railSlide.leaving && "pointer-events-none absolute inset-y-0 left-0 z-20")}>
            <nav ref={rail} data-rail aria-label="Threads" style={{ width: prefsStore.get().railWidth }} className="flex min-h-0 shrink-0 flex-col overflow-hidden">
              <AgentThreads />
              <DeskIdentity settings={!starting && (under.kind === "settings" || under.kind === "setup")} onSettings={() => open({ kind: "settings" })} />
            </nav>
            <Divider
              side="left"
              size={prefsStore.get().railWidth}
              min={RAIL_MIN}
              max={RAIL_MAX}
              onResize={(next) => {
                if (rail.current) rail.current.style.width = `${next}px`
              }}
              onCommit={(next) => setPref("railWidth", next)}
            />
          </div>
        ) : null}
        <main ref={pane} className="relative flex min-w-0 flex-1 flex-col bg-surface">
          <Activity mode={page ? "hidden" : "visible"}>
            {starting ? (
              <DeskStart key={JSON.stringify(startIn) ?? "new"} startIn={startIn} onDismiss={back} onStarted={onStarted} />
            ) : under.kind === "project" ? (
              <ProjectScreen key={under.anchor} anchor={under.anchor} onBack={back} onThread={thread => navigate({ kind: "thread", thread })} onNew={project => newThread({ place: projectPlace(list.rows, project), project })} />
            ) : under.kind === "thread" ? (
              <DeskThread key={under.thread} threadId={under.thread} sessionId={under.session} addSessionRef={addSession} onArchived={back} onSession={(session) => navigate({ kind: "thread", thread: under.thread, session }, { replace: true })} onOpenThread={(thread) => navigate({ kind: "thread", thread })} />
            ) : under.kind === "settings" || under.kind === "setup" ? (
              <LazyBoundary fallback={() => <ScreenFailed what="Settings" className="bg-shell" />}>
                <Suspense fallback={<ScreenLoading what="Settings" className="bg-shell" />}>
                  <DeskSettings route={under} open={open} />
                </Suspense>
              </LazyBoundary>
            ) : (
              <DeskEmpty onNew={() => newThread()} />
            )}
          </Activity>
          <InboxView />
          <PullsPageView folders={projectFolders} />
        </main>
        <Activity mode={page ? "hidden" : "visible"}>
          <DeskSide place={place} pane={thePane}>
            <ReviewLayer form="desk" place={place} />
            <FilesLayer form="desk" place={place} />
            <AgentsLayer place={place} />
            <SetupLayer place={place} onAll={(project) => open({ kind: "setup", project })} />
          </DeskSide>
        </Activity>
      </div>
      <CommandPalette threads={paletteRows} settings={loadWebSettings} />
      <ConfirmHost />
      {/* New Apex, Make this an Apex and Promote folder to Apex: the desk's own dialog, its calls asked of the Mac. */}
      <ApexDialogSlot />
      <ShareDialogSlot />
      <WaitAtSlot />
    </div>
    </TooltipProvider>
    </AskBringBack>
  )
}

/**
 * The desktop's title strip in a browser. The left segment heads the rail, with the rail's toggle and New; the right
 * holds what the desktop's does: Stop while a turn runs, search, and the right sidebar, which here is the Session's
 * Changes. The browser's own bar is above it, so there's no window to drag and no traffic lights to make room for.
 */
function DeskTitleBar({ starting, onNew }: { starting: boolean; onNew: () => void }) {
  const page = useInboxView(standalonePage)
  const running = useAcp((state) => activeLiveAcp(state)?.session.status === "running")
  const live = useAcp((state) => activeLiveAcp(state)?.key)
  const changes = useReviewOpen((state) => state.open !== null)
  const files = useFilesOpen((state) => state.open !== null)
  const agents = useAgentsOpen((state) => state.open)
  const railOpen = usePrefs((prefs) => prefs.railOpen)
  return (
    <TitleStrip
      leading={
        <>
          <RailToggle />
          {/* With the rail open, its New thread row is the doorway. */}
          {railOpen ? null : (
            <IconAction label="New thread" keys={formatChord(NEW_THREAD_KEYS)} data-on={starting || undefined} onClick={onNew}>
              <PlusIcon />
            </IconAction>
          )}
        </>
      }
      trailing={
        <>
          {!page && running ? (
            <IconAction label="Stop" keys={formatChord("mod+escape")} tone="danger" onClick={() => void acp.cancel()}>
              <SquareIcon />
            </IconAction>
          ) : null}
          <IconAction label="Search threads and commands" keys={formatChord("mod+k")} onClick={() => window.dispatchEvent(new CustomEvent("mako:palette"))}>
            <SearchIcon />
          </IconAction>
          {page ? null : <IconAction label={changes || files || agents ? "Hide the right sidebar" : "Show the right sidebar"} data-on={changes || files || agents} disabled={!changes && !files && !agents && !live} onClick={toggleSide}>
            <PanelRightIcon />
          </IconAction>}
        </>
      }
    />
  )
}

/** The right rail, for the Session on screen, on Changes as the desktop's starts, or away again, whichever row is open. */
function toggleSide(): void {
  if (filesOpenStore.get().open) return closeFiles()
  if (agentsOpenStore.get().open) return closeAgents()
  if (setupOpenStore.get().open) return closeSetup()
  toggleChanges()
}

/** Changes beside the transcript, for the Session on screen, or away again: the desktop's right sidebar, here. */
function toggleChanges(): void {
  if (reviewOpenStore.get().open) return closeReview()
  const live = activeLiveAcp(acpStore.get())
  if (!live) return
  void deskReviewCode.read()
  openReview({ conversation: live.key, scope: { kind: "thread" } })
}

/** The open Session's folder beside its transcript, where Changes goes, or away again. */
function toggleFiles(): void {
  if (filesOpenStore.get().open) return closeFiles()
  const live = activeLiveAcp(acpStore.get())
  if (live) openFiles({ conversation: live.key })
}

/**
 * The desk's commands, in its own registry, so its palette lists them with their keys and the keyboard layer runs them:
 * the palette, New, Settings, the rail, the composer, Stop, the next Thread that needs you, and the next and previous
 * Thread. Every Thread is the palette's own rows (`listedThreadItems`), not a command each.
 */
function useDeskKeys({ threads, selected, open, newThread, settings }: { threads: readonly WebThread[]; selected: string | undefined; open: (route: ScreenRoute) => void; newThread: () => void; settings: () => void }) {
  const latest = useRef({ threads, selected, open, newThread, settings })
  useEffect(() => {
    latest.current = { threads, selected, open, newThread, settings }
  })
  useEffect(() => {
    // ⌥↑ and ⌥↓ walk the rail's rows as it draws them, top to bottom, from the one lit.
    const step = (by: number) => () => {
      const rows = [...document.querySelectorAll<HTMLElement>("[data-thread-row]")].filter((row) => row.offsetParent !== null)
      if (!rows.length) return
      const at = rows.findIndex((row) => row.dataset.active !== undefined)
      const next = rows[at < 0 ? (by > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + by))]
      next?.click()
    }
    const workbench = () => !standalonePage(inboxViewStore.get())
    // In the desktop palette's order: what to look at, then what to do in a Session.
    return registerCommands([
      {
        id: "attention.next",
        title: "Open the Inbox",
        section: "View",
        keys: "mod+shift+u",
        hint: "Everything that needs you, across Threads and Fins; again, or Enter, opens the first",
        run: inboxShortcut,
      },
      { id: "view.command-palette", title: "Open command palette", section: "View", keys: "mod+k", run: () => void window.dispatchEvent(new CustomEvent("mako:palette")) },
      { id: "view.toggle-rail", title: "Toggle the session list", section: "View", keys: "mod+b", run: () => togglePref("railOpen") },
      {
        id: "view.search-sessions",
        title: "Search sessions…",
        section: "View",
        keys: "mod+shift+l",
        run: () => {
          setPref("railOpen", true)
          requestAnimationFrame(() => window.dispatchEvent(new CustomEvent("mako:search-threads")))
        },
      },
      // The desk's own command for Changes: the open Session's turns, beside its transcript, and away again.
      { id: "view.changes", title: "Show changed files", section: "View", keywords: "review diff turn right sidebar", when: () => workbench() && Boolean(reviewOpenStore.get().open ?? activeLiveAcp(acpStore.get())), run: toggleChanges },
      { id: "view.files", title: "Browse files", section: "View", keywords: "files tree folder find file search code source explorer", when: () => workbench() && Boolean(filesOpenStore.get().open ?? activeLiveAcp(acpStore.get())), run: toggleFiles },
      { id: "view.settings", title: "Settings", section: "View", keys: "mod+,", keywords: "preferences notifications theme sign out", run: () => latest.current.settings() },
      // The web's Settings opens at Usage as the desk's does (`mako:settings`, `askSettingsSection`).
      { id: "view.usage", title: "Usage", section: "View", keys: "mod+u", hint: "What's left of each plan, and what agents spent", keywords: "limits plan quota left reset spend cost tokens", run: () => void openSettings("usage") },
      { id: "session.new", title: "New thread", section: "Session", keys: NEW_THREAD_KEYS, keywords: "start create", run: () => latest.current.newThread() },
      // The desk's own New Apex form (`ApexDialog`, mounted below), made on the Mac that runs Threads in its folder.
      { id: "apex.new", title: "New Apex", section: "Agent", hint: "A Thread that owns an area of work: its Fins, its plan and its rules", keywords: "lead orchestrate team owner area", run: () => openNewApex() },
      { id: "session.focus-composer", title: "Focus the composer", section: "Session", keys: "mod+l", when: workbench, run: () => document.querySelector<HTMLTextAreaElement>("main textarea:not([readonly]):not([disabled])")?.focus() },
      { id: "session.stop", title: "Stop the current turn", section: "Session", keys: "mod+escape", when: () => workbench() && activeLiveAcp(acpStore.get())?.session.status === "running", run: () => void acp.cancel() },
      { id: "thread.next", title: "Next thread", section: "Session", keys: "alt+arrowdown", run: step(1) },
      { id: "thread.previous", title: "Previous thread", section: "Session", keys: "alt+arrowup", run: step(-1) },
    ])
  }, [])
  // The keyboard layer, as the desk's: a chord runs its command; an unmodified key stays with what's being typed into.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      const mod = event.metaKey || event.ctrlKey
      if (!mod && !event.altKey && typingInto(event.target)) return
      const overrides = prefsStore.get().keybindings
      for (const command of commands.list()) {
        const keys = keysFor(command, overrides)
        if (!keys || !matchesChord(event, keys) || command.when?.() === false) continue
        event.preventDefault()
        void command.run()
        return
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
}

function typingInto(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select"))
}

/**
 * The rail's foot, where the desktop's says whose desk it is: the account, and Settings, which the browser keeps in the
 * pane rather than a menu of the desktop's own accounts (GitHub, harness sign-ins) that live on a Mac.
 */
function DeskIdentity({ settings, onSettings }: { settings: boolean; onSettings: () => void }) {
  const client = useWebClient()
  return (
    <div className="shrink-0 px-2 pt-1 pb-2">
      <button
        type="button"
        aria-label="Settings"
        aria-current={settings ? "page" : undefined}
        onClick={onSettings}
        className={cn("pressable flex w-full min-w-0 items-center gap-2 px-1.5 py-1.5 text-left transition-colors duration-100 hover:bg-fill-hover", settings && "bg-fill-selected")}
      >
        <Avatar name={client.account.name} src={client.account.image ?? undefined} size={5} />
        <span className="min-w-0 flex-1 truncate text-ui text-foreground/85">{client.account.name || client.account.email}</span>
      </button>
    </div>
  )
}

/**
 * A Thread's menu in the rail, from its `…` or a right-click: what the browser can do with it, in the desktop's menu
 * rows. Its link, and archiving it as the list does: gone from the rail at once with Undo, then asked of the computer it
 * runs on (or its cloud machine ended); and the desktop's Apex rows (Make this an Apex…, Move into Apex, Back to a
 * Thread), whose dialog this desk mounts and whose calls go to that computer.
 */
function DeskThreadMenu({ thread: id, conversation }: { thread: string | undefined; conversation: string | undefined }) {
  const client = useWebClient()
  const thread = useAccountList((state) => (id ? threadById(foldThreads(state), (each) => each.id === id) : undefined))
  if (!thread) return null
  const reachable = !thread.quietSince && !thread.archived
  const copyLink = async () => {
    const link = new URL(routeHref({ kind: "thread", thread: thread.id }, client.options.base), location.origin).href
    try {
      await navigator.clipboard.writeText(link)
      toast.success("Link copied", { description: thread.title })
    } catch {
      toast.error("The link wasn't copied", { description: link })
    }
  }
  const shared = conversation ?? thread.sessions[0]?.row.conversation
  return (
    <>
      <MenuItem onSelect={() => void copyLink()}>
        <LinkIcon className="size-3.5" />Copy private link
      </MenuItem>
      {shared ? (
        <MenuItem data-thread-action="share" onSelect={(event) => threadShares.openDialog(shared, thread.title, anchorFor(shared, event.currentTarget))}>
          <Share2Icon className="size-3.5" />{SHARE_ACTION}
        </MenuItem>
      ) : null}
      {shared && reachable ? <>
        <MenuSeparator />
        <MenuItem onSelect={() => void threadLifecycle.copyTranscript({ kind: "live", id: shared }, "concise")}><ClipboardListIcon className="size-3.5" />Copy concise transcript</MenuItem>
        <MenuItem onSelect={() => void threadLifecycle.copyTranscript({ kind: "live", id: shared }, "full")}><ClipboardCopyIcon className="size-3.5" />Copy full transcript</MenuItem>
      </> : null}
      {reachable ? (
        <MenuItem disabled={archiveBlocked(thread)} data-thread-action="archive" onSelect={() => archiveWithUndo(client, thread)}>
          <ArchiveIcon className="size-3.5" />Archive thread
        </MenuItem>
      ) : null}
      {reachable ? <ApexMenuItems thread={thread.id} title={thread.title} {...((conversation ?? thread.sessions[0]?.row.conversation) && { conversation: conversation ?? thread.sessions[0]!.row.conversation })} /> : null}
    </>
  )
}

/** Nothing open: the fin, and the two keys that start everything. */
function DeskEmpty({ onNew }: { onNew: () => void }) {
  // An account with no Mac heard from yet: the checklist that connects one, in the pane, following along on its own.
  const list = useAccountList((state) => state)
  const places = useReach((state) => state.places)
  const needsMac = useMemo(() => list.phase === "live" && list.rows.length === 0 && !macConnection(list, new Set([...list.devices.keys()].filter((id) => places.get(macPlace(id))?.ok))).heard, [list, places])
  const [connecting, setConnecting] = useState(false)
  if (needsMac && !connecting) setConnecting(true)
  if (connecting)
    return (
      <div className="web-enter flex min-h-0 flex-1 flex-col items-center justify-center px-6">
        <div className="w-full max-w-[420px]">
          <ConnectMac onDone={() => setConnecting(false)} />
        </div>
      </div>
    )
  return (
    <div className="web-enter flex min-h-0 flex-1 flex-col items-center justify-center gap-6 text-center">
      <MakoMark className="size-9 opacity-25" />
      <div className="flex flex-col gap-1.5 text-ui text-muted-foreground">
        <button type="button" onClick={onNew} className="pressable flex h-8 items-center justify-between gap-8 px-2.5 hover:bg-fill-hover hover:text-foreground">
          New thread <Keys keys={formatChord(NEW_THREAD_KEYS)} />
        </button>
        <button type="button" onClick={() => window.dispatchEvent(new CustomEvent("mako:palette"))} className="pressable flex h-8 items-center justify-between gap-8 px-2.5 hover:bg-fill-hover hover:text-foreground">
          Search threads and commands <Keys keys={formatChord("mod+k")} />
        </button>
      </div>
    </div>
  )
}

/**
 * The open Thread: the desktop's strip (its Session tabs, the desktop's own, then where it runs and its menu), then
 * the Session's transcript and composer.
 */
function DeskThread({ threadId, sessionId, addSessionRef, onArchived, onSession, onOpenThread }: { threadId: string; sessionId?: string; addSessionRef: React.RefObject<(() => boolean) | null>; onArchived: () => void; onSession: (session: string) => void; onOpenThread: (thread: string) => void }) {
  const thread = useThread(threadId)
  const apex = useIsWebApex(threadId)
  const phase = useAccountList((state) => state.phase)
  const client = useWebClient()
  const [adding, setAdding] = useState(false)
  const [openedOn, setOpenedOn] = useState<string | undefined>(undefined)
  const seenThread = thread?.id
  useEffect(() => {
    if (!seenThread) return
    const seen = () => {
      if (document.visibilityState === "visible") void client.push.seen(seenThread).catch(() => undefined)
    }
    seen()
    document.addEventListener("visibilitychange", seen)
    return () => document.removeEventListener("visibilitychange", seen)
  }, [client, seenThread])
  const session = thread ? (thread.sessions.find((each) => each.row.session === (sessionId ?? openedOn)) ?? openingSession(thread)) : undefined
  if (thread && session && sessionId === undefined && openedOn !== session.row.session && !thread.sessions.some((each) => each.row.session === openedOn)) setOpenedOn(session.row.session)
  const addingTo = thread && session && !thread.archived ? sessionTarget(session, apex) : undefined
  const canAdd = addingTo !== undefined
  useEffect(() => {
    addSessionRef.current = canAdd
      ? () => {
          setAdding(true)
          return true
        }
      : null
    return () => {
      addSessionRef.current = null
    }
  }, [addSessionRef, canAdd])
  const tabs = useThreadTabs(useMemo(() => ({ thread: threadId, session: session?.row.session }), [threadId, session?.row.session]))
  const shown = session?.row.session
  // The Fin opened from the Shiver card or Agents, in this pane as the phone opens it: its one tab beside the Apex's Sessions.
  const apexConversation = session?.row.conversation
  const child = useDeskFin((state) => (state.fin?.thread === threadId ? state.fin.agent : null))
  const openChild = useCallback(
    (agent: NativeAgent) => {
      if (apexConversation) openDeskFin(agent, threadId, apexConversation)
    },
    [threadId, apexConversation]
  )
  // Leaving the Thread leaves its Fin; one the rail just opened in the Thread being gone to stands.
  useEffect(
    () => () => {
      if (deskFinStore.get().fin?.thread === threadId) closeDeskFin()
    },
    [threadId]
  )
  // The address named none: the Session is the Thread's own choice, and a send to it may ask first (`openedBy`).
  useEffect(() => {
    if (sessionId === undefined && shown) noteOpenedByScreen(shown)
  }, [sessionId, shown])
  if (!thread || !session) {
    const starting = startingWhere(threadId)
    return (
      <>
        <WorkbenchStrip>
          <span className="flex h-7 items-center gap-1.5 px-1.5 text-ui font-medium text-faint">
            <MakoMark className="size-4" />
            {starting ? `Starting on ${starting}…` : phase === "live" ? "Not in your list" : "Opening…"}
          </span>
        </WorkbenchStrip>
        {starting || phase !== "live" ? <TranscriptLoading /> : <p className="mx-auto max-w-[360px] px-6 pt-24 text-center text-ui text-muted-foreground">This Thread isn't in your list any more. It may have been archived or closed on another device.</p>}
      </>
    )
  }
  // Where it runs, in the place's one glyph: a cloud, a server for a machine of the person's own, a laptop for a Mac;
  // a device asleep or offline under the moon.
  const place = runPlace(session.row.runsOn.kind === "cloud", session.machine ? "runtime" : undefined)
  const opened = child ? childSession(session, child) : undefined
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-thread-screen={thread.id} data-child-of={opened ? thread.id : undefined}>
      <WorkbenchStrip
        end={
          <>
            <span className="flex min-w-0 shrink items-center gap-1.5 px-2 text-label text-faint">
              {session.quietSince && place !== "cloud" ? <MoonIcon aria-hidden data-place="quiet" className="size-3 shrink-0" /> : <PlaceMark place={place} />}
              <span className="truncate">{subtitle(thread, session)}</span>
            </span>
            {thread.archived ? null : <ThreadActions desk thread={thread} session={session} onArchived={onArchived} onAdd={undefined} />}
          </>
        }
      >
        {tabs.length ? <SessionTabList tabs={tabs} here={{ thread: thread.id, session: session.row.session }} paneId="main" agentActive={!opened} /> : null}
        {child && opened ? <FinTab agent={child} onClose={closeDeskFin} /> : null}
      </WorkbenchStrip>
      {opened ? null : <OriginCrumb thread={thread} session={session} onOpen={onOpenThread} />}
      {/* Its Mac off, Agents has no live conversation to open on: the Apex's digest, from the account's list, stands here. */}
      {session.quietSince && !opened && !thread.archived ? <PhoneApexDigest thread={thread} session={session} onOpenFin={openChild} /> : null}
      <div data-slide-anchor="center" className="flex min-h-0 min-w-0 flex-1 flex-col">
        <RoutedOpenContext value={openChild}>
          <FinOfApexContext value={opened ? thread.title : undefined}>
            <ThreadBody key={opened?.row.conversation} thread={thread} session={opened ?? session} desk />
          </FinOfApexContext>
        </RoutedOpenContext>
      </div>
      {addingTo ? (
        <StartSheet
          open={adding}
          adding={addingTo}
          onDismiss={() => setAdding(false)}
          onStarted={(started, where) => {
            setAdding(false)
            // A plain Thread's `+` made a Thread of its own beside this one, which opens.
            if (started.threadId !== thread.id) {
              startedFromHere(started.threadId, where)
              onOpenThread(started.threadId)
              return
            }
            const listed = thread.sessions.find((each) => each.row.conversation === started.conversationId)
            if (listed) onSession(listed.row.session)
          }}
        />
      ) : null}
    </div>
  )
}

/** New, as the desk's new thread: a tab of its own, the opening screen, and the composer tiled across the foot of the pane. */
function DeskStart({ startIn, onDismiss, onStarted }: { startIn: StartIn | undefined; onDismiss: () => void; onStarted: (started: Started, where: string) => void }) {
  // Escape leaves, unless a choice of the start's is open over it: that one closes first.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector(".web-sheet-layer[data-open]")) return
      onDismiss()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [onDismiss])
  return (
    <section aria-label="New thread" className="web-start-pane flex min-h-0 flex-1 flex-col">
      <WorkbenchStrip
        end={
          <IconAction label="Close" keys={["Esc"]} size="xs" className="mr-1" onClick={onDismiss}>
            <XIcon />
          </IconAction>
        }
      >
        <div role="tab" aria-selected data-active className="relative flex h-7 w-56 min-w-16 max-w-56 shrink items-center gap-1.5 overflow-hidden bg-raised px-1.5 text-ui font-medium text-foreground">
          <MakoMark className="size-4" />
          <span className="truncate">New thread</span>
        </div>
      </WorkbenchStrip>
      {/* The desktop's opening screen, its pane's own: the engraving under the headline and the composer, whose chips
          say where it runs and in what. */}
      <div data-slide-anchor="center" className="agent-surface relative isolate flex min-h-0 flex-1 flex-col overflow-hidden">
        <OceanScene />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <Welcome />
        </div>
        <StartForm desk startIn={startIn} onStarted={onStarted} />
      </div>
    </section>
  )
}
