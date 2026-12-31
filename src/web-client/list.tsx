import { goTo } from "./route"
import { ExitScene } from "@/components/ui/exit"
import { apexWorkedAt } from "@mako/host/contracts/apex-belonging"
import { finsWord } from "@mako/host/contracts/agents"
import { listedPromptedAt } from "@mako/host/contracts/listed-conversations"
import { useExit } from "@/components/ui/exit-motion"
import { observeVisibleAnimation } from "@/lib/visible-animation"
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { ArchiveIcon, ArrowDownIcon, ArrowUpIcon, CheckIcon, ChevronRightIcon, CloudIcon, InboxIcon, MessagesSquareIcon, MoonIcon, SearchIcon, ServerIcon, SquarePenIcon } from "lucide-react"
import { loadWebSettings, paletteThreads, useThreadOpener } from "./palette-threads"
import { rowMenuChunk } from "./chunks"
import type { PaletteItem } from "@/components/palette/palette-search"
import { childStateOf, childWord, finLine, finsAsChildren, landingLine, rollup, rollupLabel, type Rollup } from "@mako/host/contracts/children"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { WORK_STATUS_WORDS } from "@mako/host/contracts/thread-marks"
import { RailRow } from "@/components/rail/rail-row"
import { WorkGlyph } from "@/components/rail/work-status"
import { apexMark, finMarkState, liveMarkWord } from "@/lib/live-mark-state"
import { ProjectAvatar } from "@/components/rail/rail-avatars"
import { acpStore, remoteFinParent, threadChildren, useAcp } from "@/state/acp-state"
import { createHook, createStore, shallowEqual } from "@/state/store"
import { Avatar } from "@/components/ui/avatar"
import { useRowFlip } from "@/components/rail/use-row-flip"
import { ApexMark } from "@/components/ui/apex-mark"
import { chooseListView, LIST_VIEWS, LIST_VIEW_WORDS, useListView, type ListView } from "./list-view"
import type { LiveMarkState } from "@/lib/live-mark-state"
import { Spinner } from "@/components/ui/spinner"
import { MakoMark } from "@/components/ui/mako-mark"
import { copyAge, formatRelative } from "@/lib/format"
import { quietTitle } from "@/lib/quiet-device"
import { cn } from "@/lib/utils"
import { useAccountList, type AccountListState } from "./account-list"
import { useWebClient } from "./client"
import { useEveryWebApex, useWebApexesOf, useWebPlanAsks } from "./apexes"
import { ApexAvatar, ApexProjectLabel } from "@/components/rail/apex-avatar"
import { StatusDot } from "@/components/rail/status-dot"
import { ApexGlance } from "./apex-glance"
import { NewApexSheet } from "./new-apex"
import { useDelayedStatus } from "./delayed-status"
import { InstallCard } from "./install-card"
import { holdKeyboard } from "./keyboard"
import { usePullToRefresh } from "./pull"
import { PullIndicator } from "./pull-indicator"
import { archiveBlocked, archiveWithUndo, useArchiving } from "./archive-thread"
import { isUnread, noteListed, useReadState, type ReadState } from "./read-state"
import { useRowGestures } from "./row-gestures"
import { shownTitle } from "./renames"
import { endedUnread, rowDetail, type RowContext } from "./rows"
import { foldThreads, projectOf, type ThreadStanding, type WebThread } from "./threads"
import { webHarnessLabel } from "./labels"
import { computerCount } from "./places"
import { followedWays, listedMove, useMoves } from "./moves"
import type { MoveWay } from "./move-progress"
import { ConnectMac } from "./connect-mac"
import { macConnection } from "./mac-connection"
import { macPlace, useReach } from "./reach"
import { DiagnosisCard } from "./trouble"
import { asksBesidePlaced, useWebFinAsks, waitingThreads, webInboxCount } from "./inbox"
import { NeedsYou } from "./needs-you-section"
import { sortAsks, useAskClock, useDismissed } from "./dismissed-asks"
import { hungFins, listSections, type HungAsk, type HungFins } from "./hung-fins"
import { checkList, useListDiagnosis, useTryAgain } from "./trouble-state"
import { CHATS_KEY, railGroups, type RailGroup } from "./rail-groups"
import { SetupCard } from "./setup-card"
import { useDoneFold } from "@/components/rail/use-done-fold"
import { canMark, markDone, settleAskedMarks, shownMarks, useAskedMarks, type ShownMarks } from "./thread-marks"

/**
 * What the person folded and unfolded in the list this visit: a project's rows put away, an Apex's Fins all shown, a
 * project's Done Threads shown. Not kept past the visit: the list opens as the desk's rail does by default.
 */
interface ListFolds {
  closedProjects: ReadonlySet<string>
  openApexes: ReadonlySet<string>
}
const foldsStore = createStore<ListFolds>({ closedProjects: new Set(), openApexes: new Set() })
const useFolds = createHook(foldsStore)

function toggleFold(which: keyof ListFolds, key: string): void {
  const next = new Set(foldsStore.get()[which])
  if (!next.delete(key)) next.add(key)
  foldsStore.set({ ...foldsStore.get(), [which]: next })
}

/**
 * The account's Threads under a finger, in the desk's rail's anatomy: grouped by project under each project's tile, an
 * Apex's Fins hung under it on a 1 px line, where its work stands and when beside each title. On a phone, the first
 * screen: its bar says where you are and holds your account, Finish setting up heads the rows while there's something
 * to do, and New floats at the bottom right in thumb's reach, a square that steps aside while the list is scrolled
 * down and comes back on the way up. On a tablet, the rail beside what's open, the one open lit, the desk's New thread
 * and Inbox rows at its head and your account at its foot. A row swipes left to Archive and offers its menu when held.
 */
export function ThreadList({ selected, onOpen, onNew, onSettings, onInbox, wide, starting = false, settings = false, inbox = false }: { selected?: string; onOpen: (thread: WebThread) => void; onNew: () => void; onSettings: () => void; onInbox?: () => void; wide: boolean; starting?: boolean; settings?: boolean; inbox?: boolean }) {
  const client = useWebClient()
  const list = useAccountList((state) => state)
  const folded = useMemo(() => foldThreads(list), [list])
  // A Thread swiped away leaves the list at once; it's back only if the archive is taken back or refused.
  const hidden = useArchiving((state) => state.hidden)
  const threads = useMemo(() => (hidden.size ? folded.threads.filter((thread) => !hidden.has(thread.id)) : folded.threads), [folded, hidden])
  const { archived, placed } = folded
  const fins = useWebFinAsks()
  const byId = useMemo(() => new Map(threads.map((thread) => [thread.id, thread])), [threads])
  // A Fin placed on another device hangs under its Apex's row; one whose Apex isn't listed stands in its project.
  const { placedByApex, unplaced } = useMemo(() => {
    const under = new Map<string, WebThread[]>()
    const alone: WebThread[] = []
    for (const thread of placed) {
      const apex = thread.apex?.thread
      if (apex && byId.has(apex)) under.set(apex, [...(under.get(apex) ?? []), thread])
      else alone.push(thread)
    }
    return { placedByApex: under, unplaced: alone }
  }, [placed, byId])
  // Search: the desk's palette over every Thread listed here, Fins and archived ones too; its rows open as a row does.
  useThreadOpener(onOpen)
  // The palette's code loads the first time Search is pressed: a phone's list opens without it.
  const [searchAsked, setSearchAsked] = useState(0)
  const asked = useAskedMarks((state) => state)
  const searchRows = useMemo(() => (searchAsked ? paletteThreads([...threads, ...placed, ...archived], thread => shownMarks(thread, asked).workStatus === "done") : []), [searchAsked, threads, placed, archived, asked])
  const read = useReadState((state) => state)
  // Threads listed here for the first time read as seen: only what happens from now on is news.
  useEffect(() => {
    if (list.phase === "live") noteListed(folded.threads)
  }, [list.phase, folded])
  // Each Mac's Apexes, read now, so an Apex's digest opens with its conversation.
  useWebApexesOf(client, folded.threads)
  // Their plans' lines waiting on the person count in the Inbox chip as on the Inbox page.
  const planAsks = useWebPlanAsks(client)
  // What this browser asked an owner to mark, once its rows say it, is theirs to say again.
  useEffect(() => settleAskedMarks([...folded.threads, ...folded.placed, ...folded.archived]), [folded])
  // The list shows relative dates. Share the minute clock with asks instead of repainting every row each second.
  const now = useAskClock()
  const groups = useMemo(() => railGroups([...threads, ...unplaced], (thread) => shownMarks(thread, asked)), [threads, unplaced, asked])
  const view = useListView((state) => state.view)
  // The Apexes the person made; a Thread that leads Fins stays among the Threads, its Fins under it.
  const made = useEveryWebApex()
  const apexIds = useMemo(() => new Set(made.map((apex) => apex.thread)), [made])
  // The held row's menu; `serial` starts each one afresh, a rename half-typed in the last one left behind.
  const rowMenu = rowMenuChunk.use()
  const [menu, setMenu] = useState<{ thread: WebThread; anchor: HTMLElement | null; open: boolean; serial: number } | undefined>(undefined)
  // Which way each followed move goes, and only that: a step's bytes re-render no row.
  const ways = useMoves((state) => followedWays(state.moves), shallowEqual)
  const named = computerCount(list) > 1
  const rowProps = (thread: WebThread) => {
    const context = rowContext(thread, read, now, ways[thread.id])
    const marks = shownMarks(thread, asked)
    // News: a run that finished since it was last opened here, or a Mark as unread, here or on any device.
    const unread = Boolean(read.unread[thread.id]) || context.done === true || marks.markedUnread
    return {
      thread,
      selected: thread.id === selected,
      named,
      context,
      marks,
      unread,
      swipe: !thread.archived && !thread.quietSince && !archiveBlocked(thread),
      onOpen: () => onOpen(thread),
      onHold: (anchor: HTMLElement | null) => {
        void rowMenuChunk.read()
        setMenu((last) => ({ thread, anchor, open: true, serial: (last?.serial ?? 0) + 1 }))
      },
      onArchive: () => archiveWithUndo(client, thread),
      onDone: canMark(thread) && marks.workStatus !== "done" && (thread.standing === "idle" || thread.standing === "failed") ? () => void markDone(client, thread) : undefined,
    }
  }
  // A phone's list starts with what waits on the person, answered in place, and the finished turns not yet read.
  // Asks put aside here leave it, and those waiting over a day fold into Older (`sortAsks`).
  const dismissed = useDismissed((state) => state.asks)
  const needs = useMemo(() => (wide ? undefined : sortAsks({ fins: asksBesidePlaced(fins, placed), waiting: waitingThreads(threads, fins, placed), dismissed, now })), [wide, fins, placed, threads, dismissed, now])
  const toRead = wide ? NO_THREADS : threads.filter((thread) => (thread.standing === "idle" || thread.standing === "failed") && !thread.quietSince && rowProps(thread).unread)
  // What's running folds into one line under them; the projects below still list every Thread where it belongs.
  const working = wide ? NO_THREADS : threads.filter((thread) => thread.standing === "working")
  const listed = threads.length > 0 || archived.length > 0
  const inboxCount = listed ? webInboxCount(threads, fins, placed, planAsks, dismissed, now) : 0
  // The keyboard comes up with the tap, as a phone's search does, before the palette's code has loaded (`holdKeyboard`).
  const openSearch = listed
    ? () => {
        holdKeyboard()
        setSearchAsked((asked) => asked + 1)
      }
    : undefined
  const [showArchived, setShowArchived] = useState(false)
  const [newApex, setNewApex] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const dock = useRef<HTMLDivElement>(null)
  // The list scrolls clear of what floats at its foot: its last row ends above the install offer, however tall.
  useEffect(() => {
    const floating = dock.current
    const rows = content.current
    if (!floating || !rows) return
    const fit = () => rows.style.setProperty("--dock", `${floating.getBoundingClientRect().height}px`)
    const observer = new ResizeObserver(fit)
    observer.observe(floating)
    fit()
    return () => observer.disconnect()
  }, [])
  const pull = usePullToRefresh(scroller, content, () => client.list.refresh())
  const away = useAwayWhileScrolling(scroller, !wide)
  // Any draw of this list may have moved a row, so each one is a new order to read.
  useRowFlip(scroller, showArchived ? "archived" : "threads", {})
  return (
    <div data-list={wide ? "rail" : "screen"} className={cn("web-list relative flex min-h-0 flex-1 flex-col", wide ? "bg-shell" : "bg-surface")}>
      {/* A phone's screen says where you are and holds your account; an iPad's rail, as the desk's, has no title of its
          own: only the notch's room, and where the list stands while it isn't simply live. */}
      {wide ? (
        <header data-rail-head className="flex min-h-[calc(env(safe-area-inset-top)+12px)] shrink-0 items-end justify-end px-4 pt-[env(safe-area-inset-top)]">
          <ListPhase list={list} />
        </header>
      ) : (
        <header className="web-bar flex shrink-0 items-center gap-0.5 pr-1.5 pl-4">
          <h1 className="min-w-0 flex-1 truncate text-title font-semibold">Threads</h1>
          <ListPhase list={list} />
          {/* Search and the Inbox in the bar, a thumb's square each, so the list under it starts with what needs the person. */}
          {openSearch ? (
            <button type="button" aria-label="Search" data-bar-search onClick={openSearch} className="web-icon-button">
              <SearchIcon aria-hidden className="size-[21px]" strokeWidth={1.9} />
            </button>
          ) : null}
          {onInbox && listed ? (
            <button type="button" aria-label={inboxCount ? `Inbox, ${inboxCount} ${inboxCount === 1 ? "needs" : "need"} you` : "Inbox"} data-bar-inbox={inboxCount} onClick={onInbox} className="web-icon-button">
              <InboxIcon aria-hidden className="size-[21px]" strokeWidth={1.9} />
              {inboxCount ? <span data-inbox-count={inboxCount} className="web-bar-badge tabular">{inboxCount}</span> : null}
            </button>
          ) : null}
          <button type="button" aria-label="Settings" onClick={onSettings} className="web-icon-button">
            <Avatar name={client.account.name} src={client.account.image ?? undefined} size={6} />
          </button>
        </header>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={scroller} className="web-scroll relative min-h-0 flex-1 overflow-y-auto">
        <PullIndicator pulled={pull.pulled} refreshing={pull.refreshing} />
        <div ref={content} className="pb-[calc(var(--dock,0px)+24px)]">
          <ListTrouble />
          {needs ? <NeedsYou threads={threads} fins={needs.fins} waiting={needs.waiting} older={needs.older} toRead={toRead} working={working} row={(thread) => <ThreadRow {...rowProps(thread)} />} onOpen={onOpen} onInbox={onInbox} /> : null}
          {wide || list.phase === "starting" ? null : <SetupCard folded onNew={onNew} onSettings={onSettings} />}
          {wide ? <RailTop starting={starting} onNew={onNew} onSearch={openSearch} inbox={onInbox && listed ? { count: inboxCount, open: inbox, onOpen: onInbox } : undefined} /> : null}
          {threads.length === 0 && archived.length === 0 ? (
            <EmptyList answered={list.phase === "live" || list.asOf !== undefined} onNew={onNew} />
          ) : groups.length ? (
            <>
              <ViewSwitch view={view} wide={wide} />
              {view === "project" ? (
                <>
                  <ApexGlance threads={threads} planAsks={planAsks} onOpen={onOpen} onNewApex={() => setNewApex(true)} now={now} />
                  <h2 data-list-heading className="web-section-label pt-4">
                    Projects
                  </h2>
                  {groups.map((group) => (
                    <ProjectGroup wide={wide} key={group.key} group={group} rowProps={rowProps} apexes={apexIds} placedByApex={placedByApex} onOpen={onOpen} />
                  ))}
                </>
              ) : (
                <FlatList
                  wide={wide}
                  view={view}
                  threads={[...threads, ...unplaced]}
                  apexes={apexIds}
                  rowProps={rowProps}
                  placedByApex={placedByApex}
                  onOpen={onOpen}
                  onNewApex={() => setNewApex(true)}
                  rests={(thread) => shownMarks(thread, asked).workStatus === "done"}
                />
              )}
            </>
          ) : null}
          {archived.length ? (
            <section className="pt-5">
              <button type="button" onClick={() => setShowArchived((shown) => !shown)} aria-expanded={showArchived} className="web-section-label pressable flex min-h-11 w-full items-center gap-1.5">
                <ArchiveIcon className="size-3.5" />
                {archived.length === 1 ? "1 archived" : `${archived.length} archived`}
                <ChevronRightIcon className={cn("size-3.5 transition-transform duration-200 ease-[var(--ease-out)]", showArchived && "rotate-90")} />
              </button>
              {showArchived ? (
                <ul role="list" className="web-rows">
                  {archived.map((thread) => (
                    <li key={thread.id} data-flip-key={`archived:${thread.id}`}>
                      <ThreadRow {...rowProps(thread)} />
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}
        </div>
      </div>
      {/* On an iPad, as on the desk's rail: a row the list cuts above Finish setting up fades out whole. */}
      {wide ? <span aria-hidden className="scroll-fade-bottom [--fade-from:var(--shell)]" style={{ height: 28 }} /> : null}
      </div>
      {/* What floats at the foot of the list, stacked so nothing covers anything: on a phone New, and under it the
          install offer while it shows, above the Home indicator. */}
      <div ref={dock} className="web-list-foot">
        {wide ? null : (
          <button type="button" aria-label="New thread" onClick={onNew} data-away={away || undefined} className="web-fab">
            <SquarePenIcon aria-hidden className="size-[21px]" strokeWidth={1.9} />
          </button>
        )}
        <InstallCard />
      </div>
      <NewApexSheet open={newApex} onDismiss={() => setNewApex(false)} />
      {rowMenu ? <rowMenu.RowMenu
        key={menu?.serial}
        thread={menu?.thread}
        open={menu?.open ?? false}
        anchor={menu?.anchor ?? null}
        unread={menu ? isUnread(read, menu.thread) || shownMarks(menu.thread, asked).markedUnread : false}
        onDismiss={() => setMenu((shown) => (shown ? { ...shown, open: false } : shown))}
        onArchive={(thread) => archiveWithUndo(client, thread)}
      /> : null}
      {/* Finish setting up, at the rail's foot on an iPad as on the desk; at the head of a phone's list. */}
      {wide && list.phase !== "starting" ? <SetupCard onNew={onNew} onSettings={onSettings} /> : null}
      {wide ? (
        <footer className="shrink-0 p-2">
          <button type="button" aria-label="Settings" aria-current={settings ? "page" : undefined} onClick={onSettings} className="web-account">
            <Avatar name={client.account.name} src={client.account.image ?? undefined} size={6} />
            <span className="min-w-0 flex-1 truncate text-left">{client.account.name || client.account.email}</span>
          </button>
        </footer>
      ) : null}
      {searchAsked ? (
        <Suspense fallback={null}>
          <TouchSearch rows={searchRows} asked={searchAsked} />
        </Suspense>
      ) : null}
    </div>
  )
}

// Two phone screens of rows. Mounting the whole account also makes every tick of a working Thread redraw it.
const ROWS_PER_BATCH = 32

/** Keep the rows already reached for Back. Search and the Inbox still read the whole account. */
function ThreadRows({ wide, threads, children }: { wide: boolean; threads: readonly WebThread[]; children: (thread: WebThread) => ReactNode }) {
  const [limit, setLimit] = useState(ROWS_PER_BATCH)
  const more = !wide && threads.length > limit
  const next = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const button = next.current
    if (!button || !more || !("IntersectionObserver" in window)) return
    // Watch inside the scroller so the margin reaches beyond its clipping edge. Observe again after each batch,
    // including when the next one still fits on screen. The button also works with a keyboard or a screen reader.
    const watch = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setLimit(limit + ROWS_PER_BATCH)
    }, { root: button.closest(".web-scroll"), rootMargin: "0px 0px 640px" })
    watch.observe(button)
    return () => watch.disconnect()
  }, [limit, more])
  return (
    <>
      {(more ? threads.slice(0, limit) : threads).map(children)}
      {more ? (
        <li>
          <button ref={next} type="button" className="web-project-row text-faint" onClick={() => setLimit(limit + ROWS_PER_BATCH)}>
            Show more Threads
          </button>
        </li>
      ) : null}
    </>
  )
}

type RowProps = Parameters<typeof ThreadRow>[0]

/**
 * One project: its row (the project's tile and name, the chevron folding its Threads away, a dot while folded if one needs
 * the person), its Threads with each Apex's Fins under it, and its Done Threads as one "N done" line.
 */
function ProjectGroup({ wide, group, rowProps, apexes, placedByApex, onOpen }: { wide: boolean; group: RailGroup; rowProps: (thread: WebThread) => RowProps; apexes: ReadonlySet<string>; placedByApex: ReadonlyMap<string, readonly WebThread[]>; onOpen: (thread: WebThread) => void }) {
  const client = useWebClient()
  const anchor = group.threads[0] ?? group.done[0]
  const closed = useFolds((state) => state.closedProjects.has(group.key))
  const { shown: doneShown, toggle: toggleDone } = useDoneFold(group.done.length)
  const needs = group.threads.some((thread) => thread.standing === "waiting" && !thread.quietSince)
  const rows = (threads: readonly WebThread[]) =>
    <ThreadRows wide={wide} threads={threads}>{(thread) => (
      <li key={thread.id} data-flip-key={thread.id}>
        <ListedThread wide={wide} {...rowProps(thread)} made={apexes.has(thread.id)} placed={placedByApex.get(thread.id)} onOpenThread={onOpen} />
      </li>
    )}</ThreadRows>
  return (
    <section data-project-group={group.key || "chats"} aria-label={group.name} className="web-project">
      <div className="web-project-row">
        <button type="button" data-project-row aria-label={`${closed ? "Expand" : "Collapse"} ${group.name}`} aria-expanded={!closed} onClick={() => toggleFold("closedProjects", group.key)} className="-mx-3 flex size-11 shrink-0 items-center justify-center text-faint">
          <ChevronRightIcon aria-hidden className={cn("size-4 transition-transform duration-200", !closed && "rotate-90")} />
        </button>
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 self-stretch text-left" onClick={() => {
          if (group.key === CHATS_KEY || !anchor) toggleFold("closedProjects", group.key)
          else goTo({ kind: "project", anchor: anchor.id }, client.options.base)
        }}>
          {group.key === CHATS_KEY ? <MessagesSquareIcon aria-hidden className="size-4 text-faint" /> : <ProjectTile name={group.name} />}
          <span data-project-name className="min-w-0 flex-1 truncate text-ui font-medium text-foreground/80">{group.name}</span>
          {closed && needs ? <span data-folder-needs aria-label="Something here needs you" className="rail-attention-dot" /> : null}
        </button>
      </div>
      {closed ? null : (
        <>
          <ul role="list" className="web-rows web-nest">
            {rows(group.threads)}
          </ul>
          {group.done.length ? (
            <>
              <button type="button" data-done-fold={group.done.length} aria-expanded={doneShown} onClick={toggleDone} className="web-done-line">
                <WorkGlyph status="done" className="size-3.5" />
                {group.done.length} done
                <ChevronRightIcon aria-hidden className={cn("size-3.5 transition-transform duration-200 ease-[var(--ease-out)]", doneShown && "rotate-90")} />
              </button>
              {doneShown ? (
                <ul role="list" className="web-rows web-nest" data-done-rows>
                  {rows(group.done)}
                </ul>
              ) : null}
            </>
          ) : null}
        </>
      )}
    </section>
  )
}

/**
 * A project's tile, as the desk's rail draws it: the icon the person chose, or the one its name picks, the same on
 * every device. The repository's own picture is read from its folder by a Mac's host, which this page doesn't reach.
 */
function ProjectTile({ name }: { name: string }) {
  return <ProjectAvatar name={name} folder={undefined} className="web-tile size-5" />
}

/** An Apex's Fins as this page knows them: the roster it holds once opened here, or else as its row lists them. */
function useApexRoster(thread: WebThread): readonly NativeAgent[] {
  const listed = thread.sessions.find((session) => session.summary.fins)?.summary.fins
  const held = useAcp((state) => threadChildren(state, thread.id))
  return held.length ? held : finsAsChildren(listed)
}

/** A Thread's row, and when it's an Apex or leads Fins, its Fins hung under it. */
function ListedThread({ wide, made, placed = NO_THREADS, onOpenThread, ...row }: RowProps & { wide: boolean; made: boolean; placed?: readonly WebThread[]; onOpenThread: (thread: WebThread) => void }) {
  const roster = useApexRoster(row.thread)
  const open = useFolds((state) => state.openApexes.has(row.thread.id))
  const hung = useMemo(() => hungFins(roster, placed, open), [roster, placed, open])
  if (!made && !roster.length && !placed.length) return <ThreadRow {...row} />
  const counts = rollup(roster)
  const prompted = Math.max(-Infinity, ...row.thread.sessions.flatMap((session) => listedPromptedAt(session.row) ?? []))
  const workedAt = apexWorkedAt(Number.isFinite(prompted) ? prompted : undefined, roster)
  const hangs = hung.placed.length + hung.fins.length + hung.finished > 0
  return (
    <>
      <ThreadRow {...row} apex={{ made, open, hangs, wide, fins: counts, counts: rollupLabel(counts), ...(workedAt !== undefined && { workedAt }), onToggle: () => toggleFold("openApexes", row.thread.id) }} />
      {hangs ? <ApexFins wide={wide} apex={row.thread} hung={hung} open={open} onOpen={onOpenThread} /> : null}
    </>
  )
}

const NO_THREADS: readonly WebThread[] = []

/**
 * An Apex's Fins under its row, as the desk's rail hangs them: a 1 px line from the Apex's fin and a square elbow into
 * each, the finished as one line at the end. A running Fin opens through the Session whose roster named it. A Fin placed on another
 * device opens its own Thread, where that device answers.
 */
function ApexFins({ wide, apex, hung, open, onOpen }: { wide: boolean; apex: WebThread; hung: HungFins; open: boolean; onOpen: (thread: WebThread) => void }) {
  const client = useWebClient()
  const openFin = (agent: NativeAgent, asking: boolean) => {
    const fin = agent.child?.thread
    if (!fin || wide || asking || childStateOf(agent).kind === "queued") return onOpen(apex)
    const parent = remoteFinParent(acpStore.get(), fin)
    const session = apex.sessions.find(each => each.row.conversation === parent) ??
      apex.sessions.find(each => each.row.fins?.some(child => child.thread === fin))
    goTo({ kind: "thread", thread: apex.id, ...(session && { session: session.row.session }), fins: [fin] }, client.options.base)
  }
  const count = hung.placed.length + hung.fins.length
  const last = (index: number) => index === count - 1 && !hung.finished
  // A Fin that finishes or is answered leaves its place and those under it come up (`exit.tsx`); folding or opening
  // the Apex is another view of it, which its rows don't leave for.
  const exit = useExit<HTMLDivElement>(`hung-fins:${apex.id}`)
  return (
    <div ref={exit} data-hung-fins={apex.id} data-hung-fins-open={open || undefined}>
      <ExitScene scene={open ? "open" : "folded"}>
      {hung.placed.map((thread, index) => (
        <PlacedFinRow key={thread.id} thread={thread} last={last(index)} onOpen={() => onOpen(thread)} />
      ))}
      {hung.fins.map(({ agent, ask }, index) => (
        <FinRow key={agent.nativeId} agent={agent} ask={ask} last={last(hung.placed.length + index)} onOpen={() => openFin(agent, !!ask)} />
      ))}
      </ExitScene>
      {hung.finished ? (
        <div data-fins-finished={hung.finished} className="web-fins-finished">
          <span aria-hidden className="rail-branch" data-last />
          {hung.finished} finished
        </div>
      ) : null}
    </div>
  )
}

/** One Fin of an Apex: its mark, its title, and what it asks the person beside it. */
function FinRow({ agent, ask, last, onOpen }: { agent: NativeAgent; ask: HungAsk | undefined; last: boolean; onOpen: () => void }) {
  const state = childStateOf(agent)
  const landing = agent.child?.landing
  const line = ask?.words ?? (landing ? landingLine(landing) : finLine(state))
  const exit = useExit<HTMLButtonElement>(`fin-row:${agent.nativeId}`, { motion: "shrink" })
  return (
    <button
      ref={exit}
      type="button"
      onClick={onOpen}
      data-fin-row={agent.child?.thread}
      data-asking-fin={ask ? agent.child?.thread : undefined}
      aria-label={[agent.title, ask ? "needs you" : childWord(state), line].filter(Boolean).join(", ")}
      className="web-fin-row"
    >
      <span aria-hidden className="rail-branch" data-last={last || undefined} />
      <span className="web-row-mark">
        <StatusDot state={finMarkState(state)} label={childWord(state)} />
      </span>
      {/* Its ask under its name, as the desk's rail draws it: beside, a question left the name a few letters. */}
      <span className="flex min-w-0 flex-1 flex-col py-1">
        <span data-asking-title className={cn("min-w-0 truncate text-ui", ask ? "text-foreground" : "text-foreground/65")}>{agent.title}</span>
        {ask ? <span data-asking-line className="min-w-0 truncate text-label text-faint">{ask.question}</span> : null}
      </span>
    </button>
  )
}

/** A Fin placed on another device, under its Apex: its own Thread, opened where that device answers it. */
function PlacedFinRow({ thread, last, onOpen }: { thread: WebThread; last: boolean; onOpen: () => void }) {
  const detail = rowDetail(thread, true)
  const asks = thread.standing === "waiting"
  const exit = useExit<HTMLButtonElement>(`placed-fin-row:${thread.id}`, { motion: "shrink" })
  return (
    <button ref={exit} type="button" onClick={onOpen} data-thread={thread.id} data-under={thread.apex?.thread} data-standing={thread.standing} aria-label={`${shownTitle(thread)}. ${detail.where ? `On ${detail.where}. ` : ""}${detail.text}.`} className={cn("web-fin-row", thread.quietSince && "opacity-60")}>
      <span aria-hidden className="rail-branch" data-last={last || undefined} />
      <span className="web-row-mark">
        <StatusDot state={STANDING_MARK[thread.standing]} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col py-1">
        <span className={cn("min-w-0 truncate text-ui", asks ? "text-foreground" : "text-foreground/65")}>{shownTitle(thread)}</span>
        {asks ? (
          <span data-asking-line className="min-w-0 truncate text-label text-faint">
            {detail.where ? <span data-row-where>{detail.where} · </span> : null}
            {detail.text}
          </span>
        ) : null}
      </span>
    </button>
  )
}

/**
 * Where the list stands, when it isn't simply live: painted from this browser's last visit, or following again. Said
 * only once it has lasted 400 ms, and then for 400 ms at least, so a reconnect that's over in a moment never flickers.
 */
function ListPhase({ list }: { list: AccountListState }) {
  const label = useDelayedStatus(
    list.phase === "live" || list.phase === "signed-out" ? null : list.phase === "starting" ? "Connecting…" : list.phase === "cached" && list.asOf ? `As of ${copyAge(list.asOf)}` : "Reconnecting…"
  )
  if (!label) return null
  return (
    <span role="status" className="flex items-center gap-1.5 text-label text-faint">
      <Spinner aria-hidden className="size-3" />
      {label}
    </span>
  )
}

/**
 * The list can't be followed: why (this phone offline, or Mako Cloud not answering), with Try again, said once it has
 * lasted a moment so a reconnect that's over at once never shows. The rows stay as last heard beneath it.
 */
function ListTrouble() {
  const client = useWebClient()
  const diagnosis = useListDiagnosis()
  const { checking, tryAgain } = useTryAgain(() => checkList(client))
  const shown = useDelayedStatus(diagnosis ? diagnosis.headline : null)
  if (!diagnosis || !shown) return null
  return <DiagnosisCard diagnosis={diagnosis} checking={checking} onTryAgain={tryAgain} compact className="web-trouble-list" />
}

/**
 * No Threads to list: said only once the account has answered so. Until then (or while it can't), the rows' shapes.
 * An account with no Mac heard from yet gets the checklist that connects one, following along on its own.
 */
function EmptyList({ answered, onNew }: { answered: boolean; onNew: () => void }) {
  const list = useAccountList((state) => state)
  const places = useReach((state) => state.places)
  const needsMac = useMemo(() => !macConnection(list, new Set([...list.devices.keys()].filter((id) => places.get(macPlace(id))?.ok))).heard && !list.rows.some((row) => row.runsOn.kind === "device"), [list, places])
  // Kept up while it says it's done, a beat, then it gives way.
  const [connecting, setConnecting] = useState(false)
  if (answered && needsMac && !connecting) setConnecting(true)
  if (answered && connecting)
    return (
      <div className="web-enter mx-auto flex max-w-[380px] flex-col px-5 pt-10">
        <ConnectMac onDone={() => setConnecting(false)} />
      </div>
    )
  if (!answered)
    return (
      <div className="skeleton-rows flex flex-col gap-1 px-4 pt-5" aria-hidden>
        {[0.62, 0.48, 0.7, 0.4].map((width) => (
          <div key={width} className="flex items-center gap-3 py-2.5">
            <span className="skeleton size-[18px]" />
            <span className="flex flex-1 flex-col gap-1.5">
              <span className="skeleton h-3.5" style={{ width: `${width * 100}%` }} />
              <span className="skeleton h-3 w-1/3" />
            </span>
          </div>
        ))}
      </div>
    )
  return (
    <div className="web-enter mx-auto flex max-w-[300px] flex-col items-center px-6 pt-28 text-center">
      <MakoMark className="size-8 opacity-35" />
      <p className="mt-5 text-title font-medium">No threads yet</p>
      <p className="mt-1.5 text-ui text-muted-foreground">Start one here or on a Mac; it shows up here as it runs.</p>
      <button type="button" onClick={onNew} className="web-button mt-6">
        <SquarePenIcon className="size-4" />
        New thread
      </button>
    </div>
  )
}

const STANDING_MARK = { waiting: "needs", failed: "failed", working: "working", moving: "starting", idle: "idle" } satisfies Record<ThreadStanding, LiveMarkState>

/**
 * What a working Thread waits on between turns, as its Sessions' rows count it (`background`), for its ring's words; nothing
 * while one of them runs a turn.
 */
function waitingOn(thread: WebThread): number | undefined {
  if (thread.standing !== "working") return undefined
  const working = thread.sessions.filter((session) => session.row.state === "working")
  return working.length && working.every((session) => session.row.background) ? Math.max(...working.map((session) => session.row.background!)) : undefined
}

function threadLabel(thread: WebThread, detail: string, unread: boolean): string {
  const harnesses = [...new Set(thread.sessions.map((session) => webHarnessLabel(session.row.harness)))].join(", ")
  return `${shownTitle(thread)}. ${unread ? "Unread. " : ""}${detail}. ${harnesses}.${thread.quietSince ? ` ${quietTitle(thread.where, thread.quietWhy)}, seen ${copyAge(Date.parse(thread.quietSince))}.` : ""}`
}

/** When this browser first saw each Thread at work, for one whose owner doesn't say when its run started. */
const seenWorking = new Map<string, number>()

/** What a row reads besides its Thread: the clock, when its run started, whether it finished unread, a move under way. */
function rowContext(thread: WebThread, read: ReadState, now: number, followed: MoveWay | undefined): RowContext {
  const way = followed ?? listedMove(thread)?.way
  if (way) return { move: way }
  if (thread.standing !== "working") {
    seenWorking.delete(thread.id)
    return { done: endedUnread(thread, read.seen[thread.id]) }
  }
  let since = thread.workingSince
  if (since === undefined) {
    since = seenWorking.get(thread.id) ?? now
    seenWorking.set(thread.id, since)
  }
  return { now, workingSince: since }
}

/**
 * The fold of a row with Fins: whether it's an Apex the person made (its round avatar), whether its Fins are all shown,
 * how many stand where (its ring), their counts in words, and the tap that folds.
 */
export interface ApexFold {
  wide: boolean
  made: boolean
  open: boolean
  /** Fins hang under it: its fin's line runs down to them. */
  hangs: boolean
  fins: Rollup
  counts: string
  /** When the person last worked it (`apexWorkedAt`), the time its row says, never a Fin's report waking it. */
  workedAt?: number
  onToggle: () => void
}

/**
 * A title's tone, as the desk's rail sets it (`titleTone`): the open one full and medium, one that needs the person or
 * holds news full, a Done one faded, the rest quieter.
 */
function titleTone(selected: boolean, thread: WebThread, unread: boolean, marks: ShownMarks): string {
  if (selected) return "font-medium text-foreground"
  if (unread || thread.standing === "waiting") return "text-foreground"
  if (marks.workStatus === "done") return "text-foreground/45"
  return "text-foreground/72"
}

/**
 * One Thread in the list, in the desk's rail's anatomy at touch size: its live mark (an Apex's fin, which folds and
 * unfolds its Fins), its title, what it waits on the person for beside it, then at its end its Fins at work, where it
 * runs when that's not a Mac, its Status and its time. Under a finger it opens as the finger lifts, offers its menu
 * when held, and swipes left to Archive (`row-gestures.ts`), with Done before it when it's given `onDone`. News (a run that finished since it was last opened here, a
 * Mark as unread from any device) wears the unread sphere and a full-tone title; a Done one fades.
 */
export function ThreadRow({ thread, selected, named, onOpen, context = {}, marks, unread = false, swipe = false, onHold, onArchive, onDone, apex, flat = false, projectShown = false }: { thread: WebThread; selected: boolean; named: boolean; onOpen: () => void; context?: RowContext; marks?: ShownMarks; unread?: boolean; swipe?: boolean; onHold?: (anchor: HTMLElement | null) => void; onArchive?: () => void; onDone?: (() => void) | undefined; apex?: ApexFold; flat?: boolean; projectShown?: boolean }) {
  const detail = rowDetail(thread, named, context)
  // An Apex's project: its face takes the project's hue, and in a list of every project its row names it.
  const projectName = thread.projectFolder ? projectOf(thread.projectFolder) : undefined
  const project = projectName ? { name: projectName, folder: undefined } : undefined
  const shown = marks ?? { markedUnread: thread.markedUnread === true, ...(thread.workStatus && { workStatus: thread.workStatus }) }
  const box = useRef<HTMLDivElement>(null)
  const front = useRef<HTMLDivElement>(null)
  useRowGestures(box, front, swipe, { onTap: onOpen, onHold: () => onHold?.(box.current), onArchive: () => onArchive?.(), onDone })
  // A Mac that's off says so on its own rows, dimmed with a moon; the cloud and a machine of the person's own are marked,
  // as the places apart from their Macs; a move under way wears its blinking arrow.
  const Place = detail.move ? (detail.move === "cloud" ? ArrowUpIcon : ArrowDownIcon) : thread.quietSince ? MoonIcon : detail.place === "cloud" ? CloudIcon : detail.place === "machine" ? ServerIcon : undefined
  const firstMinute = context.now !== undefined && context.workingSince !== undefined && context.now - context.workingSince < 60_000
  const elapsed = firstMinute ? "less than a minute" : detail.elapsed
  const spoken = elapsed ? `${detail.text} for ${elapsed}` : detail.lead ? `${detail.lead}, ${detail.text}` : detail.text
  const status = shown.workStatus ? WORK_STATUS_WORDS[shown.workStatus] : undefined
  // Where the Thread stands, as one quiet mark: leading the row under its project, at its end where the row leads with
  // its project's tile or its Apex's face.
  const own = thread.standing === "idle" && unread ? "unread" : STANDING_MARK[thread.standing]
  // On the phone the fold names working Fins, leaving the Thread’s own mark independent.
  const separate = !!apex && !apex.wide && apex.fins.total > 0
  const mark = apexMark(own, liveMarkWord(own), separate ? undefined : apex?.fins, waitingOn(thread))
  const foldLabel = apex && `${apex.open ? "Fold its Fins" : "Show all its Fins"}. ${apex.counts}`
  const dot = <StatusDot state={mark.state} label={mark.label} fins={mark.fins === "dot"} />
  const projectTile = <ProjectAvatar name={projectName ?? ""} folder={undefined} className="web-tile size-5" />
  const keyed = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return
    event.preventDefault()
    onOpen()
  }
  return (
    <div ref={box} className="web-swipe">
      {swipe ? (
        <div className="web-swipe-actions" aria-hidden>
          {onDone ? (
            <button type="button" tabIndex={-1} data-swipe-action="done" className="web-swipe-archive web-swipe-done">
              <CheckIcon className="size-5" />
              <span>Done</span>
            </button>
          ) : null}
          <button type="button" tabIndex={-1} data-swipe-action="archive" className="web-swipe-archive">
            <ArchiveIcon className="size-5" />
            <span>Archive</span>
          </button>
        </div>
      ) : null}
      <div
        ref={front}
        role="button"
        tabIndex={0}
        onClick={onOpen}
        onKeyDown={keyed}
        aria-current={selected ? "page" : undefined}
        aria-label={threadLabel(thread, [spoken, status, apex?.counts].filter(Boolean).join(". "), unread)}
        data-thread={thread.id}
        data-under={thread.apex?.thread}
        data-standing={thread.standing}
        data-moving={detail.move}
        data-unread={unread || undefined}
        data-work-status={shown.workStatus}
        data-marked-unread={shown.markedUnread || undefined}
        data-apex-row={apex ? thread.id : undefined}
        data-made-apex={apex?.made || undefined}
        data-apex-open={apex ? apex.open : undefined}
        data-fin-counts={apex?.counts}
        className={cn("web-row group relative flex w-full items-center text-left", thread.quietSince && "opacity-60")}
      >
        {apex ? (
          <>
            {apex.hangs ? <span aria-hidden className="web-apex-stem" /> : null}
            <button
              type="button"
              data-row-fold
              data-apex-mark
              aria-label={foldLabel}
              tabIndex={separate ? -1 : undefined}
              aria-hidden={separate || undefined}
              aria-expanded={apex.open}
              onClick={(event) => {
                event.stopPropagation()
                apex.onToggle()
              }}
              className="web-row-mark web-apex-fold"
            >
              {apex.made ? <ApexAvatar project={project} size={20} /> : flat ? projectTile : separate && own === "idle" ? <ApexMark className="text-faint" /> : dot}
            </button>
          </>
        ) : (
          <span className="web-row-mark">
            {flat ? projectTile : dot}
          </span>
        )}
        <span data-row-main className="web-row-main">
          <span data-row-title className={cn("min-w-0 flex-1 truncate text-ui", titleTone(selected, thread, unread, shown))}>
            {shownTitle(thread)}
            {thread.apex ? <span data-row-apex={thread.apex.thread} className="text-label text-faint"> · {thread.apex.title}</span> : null}
          </span>
          {flat && projectName && detail.tone !== "attention" ? <span data-row-project className="truncate text-label text-faint">{projectName}</span> : null}
          {apex?.made && project && projectShown && detail.tone !== "attention" ? <ApexProjectLabel project={project} className="web-apex-project max-w-[40%] text-label text-faint" /> : null}
          {detail.tone === "attention" ? (
            <span data-row-ask className="web-row-ask shrink truncate text-label text-faint">
              {detail.where ? <span data-row-where>{detail.where} · </span> : null}
              {detail.text}
            </span>
          ) : null}
        </span>
        <span data-row-end className="flex shrink-0 items-center gap-1.5">
          {apex ? (
            <button
              type="button"
              data-row-fold
              tabIndex={separate ? undefined : -1}
              aria-hidden={!separate || undefined}
              aria-label={foldLabel}
              aria-expanded={apex.open}
              onClick={(event) => {
                event.stopPropagation()
                apex.onToggle()
              }}
              className="web-fold-chevron"
            >
              {apex.fins.total > 0 && (!apex.made || separate) ? (
                <span data-fin-count={apex.fins.total} className="flex flex-col items-end text-label tabular">
                  {finsWord(apex.fins.total)}
                  {separate && apex.fins.working ? (
                    <span data-fin-working-count className="text-muted-foreground">
                      {apex.fins.working === apex.fins.total ? "working" : `${apex.fins.working} working`}
                    </span>
                  ) : null}
                </span>
              ) : null}
              <ChevronRightIcon className={cn("size-3.5 transition-transform duration-200 ease-[var(--ease-out)]", apex.open && "rotate-90")} />
            </button>
          ) : null}
          {mark.fins === "beside" ? <span ref={observeVisibleAnimation} data-fins-working className="rail-spin spinner" aria-hidden /> : null}
          {Place ? <Place aria-hidden data-move-mark={detail.move} data-place={detail.move ? undefined : thread.quietSince ? "quiet" : detail.place} className={cn("size-3.5 shrink-0", detail.move ? "web-move-blink text-foreground" : "text-faint")} /> : null}
          {shown.workStatus ? <WorkGlyph status={shown.workStatus} className="size-3.5" /> : null}
          {flat || apex?.made ? dot : null}
          {thread.standing === "failed" ? (
            <span data-status-end="failed" className="text-label text-negative">
              Failed
            </span>
          ) : (
            <span className="tabular text-label text-faint">{formatRelative(apex?.workedAt ?? thread.activityAt)}</span>
          )}
        </span>
      </div>
    </div>
  )
}

/**
 * A tablet's rail's fixed top, the desk's own rows (`RailRow`, as `rail-top.tsx` draws them) at a finger's height: New
 * thread, Search and the Inbox. The Inbox's count is the desk's, a number in the attention hue. Search opens the desk's
 * palette on its Threads, as the laptop's Search row does, over every Thread the account lists. Pull requests and
 * Automations need a Mac's checkouts and schedules, which this browser doesn't reach, so they have no row here. A
 * phone's list has none of these rows: Search and the Inbox stand in its bar and New floats at its foot, so the list
 * under the bar starts with what needs the person (`NeedsYou`).
 */
function RailTop({ starting, onNew, inbox, onSearch }: { starting: boolean; onNew: () => void; inbox: { count: number; open: boolean; onOpen: () => void } | undefined; onSearch: (() => void) | undefined }) {
  // A finger's 44 px, its icon in the column the projects' tiles stand in, inset as on the desk's rail.
  const row = "h-11 gap-3 px-2"
  return (
    <nav aria-label="Go to" data-rail-top className="flex shrink-0 flex-col gap-px px-2 pt-2">
      <RailRow data-rail-top-row="session.new" icon={<SquarePenIcon />} label="New thread" open={starting} onClick={onNew} className={row} />
      {onSearch ? <RailRow data-rail-top-row="view.command-palette" icon={<SearchIcon />} label="Search" onClick={onSearch} className={row} /> : null}
      {inbox ? (
        <RailRow
          data-rail-top-row="inbox"
          icon={<InboxIcon />}
          label="Inbox"
          spoken={inbox.count ? `Inbox, ${inbox.count} ${inbox.count === 1 ? "needs" : "need"} you` : "Inbox"}
          open={inbox.open}
          onClick={inbox.onOpen}
          className={row}
          end={inbox.count ? (
            <span data-inbox-count={inbox.count} className="tabular shrink-0 pr-1 text-label font-medium text-attention">
              {inbox.count}
            </span>
          ) : null}
        />
      ) : null}
    </nav>
  )
}

/** How far the list must travel one way before New steps aside or comes back: a nudge doesn't move it. */
const AWAY_AFTER_PX = 24

/**
 * Whether New steps aside: scrolled down past a short run it leaves, scrolled back up it returns, and at the top or
 * the bottom of the list it's always there. Read per frame from the scroll, so a reversal mid-way brings it straight back.
 */
function useAwayWhileScrolling(scroller: React.RefObject<HTMLDivElement | null>, on: boolean): boolean {
  const [away, setAway] = useState(false)
  useEffect(() => {
    const node = scroller.current
    if (!node || !on) return
    let turnedAt = node.scrollTop
    let last = node.scrollTop
    let down = false
    const scrolled = () => {
      const top = node.scrollTop
      const going = top > last
      if (going !== down) {
        down = going
        turnedAt = last
      }
      last = top
      const atEnd = top <= 0 || top + node.clientHeight >= node.scrollHeight - 2
      if (atEnd) setAway(false)
      else if (Math.abs(top - turnedAt) > AWAY_AFTER_PX) setAway(down)
    }
    node.addEventListener("scroll", scrolled, { passive: true })
    return () => node.removeEventListener("scroll", scrolled)
  }, [scroller, on])
  return away
}

const CommandPalette = lazy(() => import("@/components/palette/command-palette").then((module) => ({ default: module.CommandPalette })))

/** The palette over the list's Threads, opened on its Threads tab each time Search is pressed. */
function TouchSearch({ rows, asked }: { rows: readonly PaletteItem[]; asked: number }) {
  useEffect(() => {
    // After the palette's own listener is in: a child's effects run before its parent's.
    window.dispatchEvent(new CustomEvent("mako:palette", { detail: { category: "threads" } }))
  }, [asked])
  return <CommandPalette threads={rows} settings={loadWebSettings} />
}

/** The list's three ways, as one quiet segmented control at a finger's height; the choice is kept in this browser. */
function ViewSwitch({ view, wide }: { view: ListView; wide: boolean }) {
  return (
    <div role="radiogroup" aria-label="Organise the list" data-list-view={view} className={cn("flex gap-1 pt-3 pb-1", wide ? "px-2" : "px-4")}>
      {LIST_VIEWS.map((each) => (
        <button
          key={each}
          type="button"
          role="radio"
          aria-checked={view === each}
          data-list-view-choice={each}
          onClick={() => chooseListView(each)}
          className={cn(
            "pressable flex h-8 flex-1 items-center justify-center text-label transition-colors duration-150 pointer-coarse:h-11",
            view === each ? "bg-fill-selected font-medium text-foreground" : "text-faint active:bg-fill-hover",
          )}
        >
          {LIST_VIEW_WORDS[each]}
        </button>
      ))}
    </div>
  )
}

/**
 * The list as one column: with Apexes, the Apexes first, each with any Fin that needs the person hung under it, then
 * every other Thread in the list's order, each led by its project's tile; newest first, every Thread so. Done Threads rest under one "N done" line at the foot.
 */
function FlatList({ wide, view, threads, apexes, rowProps, placedByApex, onOpen, onNewApex, rests }: {
  wide: boolean
  view: Exclude<ListView, "project">
  threads: readonly WebThread[]
  apexes: ReadonlySet<string>
  rowProps: (thread: WebThread) => RowProps
  placedByApex: ReadonlyMap<string, readonly WebThread[]>
  onOpen: (thread: WebThread) => void
  onNewApex: () => void
  rests: (thread: WebThread) => boolean
}) {
  const { leading, rest: open } = listSections(view, threads.filter(thread => !rests(thread)), apexes)
  const done = threads.filter(rests)
  const { shown: doneShown, toggle: toggleDone } = useDoneFold(done.length)
  const rows = (list: readonly WebThread[], flat: boolean) =>
    <ThreadRows wide={wide} threads={list}>{(thread) => (
      <li key={thread.id} data-flip-key={thread.id}>
        <ListedThread wide={wide} {...rowProps(thread)} made={apexes.has(thread.id)} flat={flat && !apexes.has(thread.id)} projectShown placed={placedByApex.get(thread.id)} onOpenThread={onOpen} />
      </li>
    )}</ThreadRows>
  return (
    <>
      {view === "apexes" && (wide || leading.length > 0) ? (
        <section data-list-section="apexes" className="web-section">
          <h2 data-list-heading className="web-section-label">Apexes</h2>
          {leading.length ? (
            <ul role="list" className="web-rows">{rows(leading, false)}</ul>
          ) : (
            <button type="button" data-new-apex-row onClick={onNewApex} className="web-project-row text-faint">
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-dashed border-foreground/25">
                <ApexMark className="size-2.5" />
              </span>
              <span className="min-w-0 flex-1 truncate text-ui">New Apex</span>
            </button>
          )}
        </section>
      ) : null}
      <section data-list-section="threads" className="web-section">
        <div className="flex items-center justify-between">
          <h2 data-list-heading className="web-section-label">{view === "apexes" ? "Threads" : "Recent"}</h2>
          {!wide && view === "apexes" && !leading.length ? (
            <button type="button" data-new-apex-row onClick={onNewApex} className="pressable flex h-11 items-center gap-2 px-4 text-label text-muted-foreground">
              <ApexMark /> New Apex
            </button>
          ) : null}
        </div>
        <ul role="list" className="web-rows">{rows(open, true)}</ul>
        {done.length ? (
          <>
            <button type="button" data-done-fold={done.length} aria-expanded={doneShown} onClick={toggleDone} className="web-done-line">
              <WorkGlyph status="done" className="size-3.5" />
              {done.length} done
              <ChevronRightIcon aria-hidden className={cn("size-3.5 transition-transform duration-200 ease-[var(--ease-out)]", doneShown && "rotate-90")} />
            </button>
            {doneShown ? <ul role="list" className="web-rows" data-done-rows>{rows(done, true)}</ul> : null}
          </>
        ) : null}
      </section>
    </>
  )
}
