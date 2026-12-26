import { projectRowKey, type ProjectRow, type RailTime, type RailTimes } from "@/lib/thread-folders"
import { parentWorkedAt, threadRollup } from "@/state/fin-rollup"
import { railDerived, replyAgent } from "@/state/acp-state"
import { useEffect, useMemo, useState } from "react"
import { everyWhileShown } from "@/lib/window-shown"
import type { ThreadGroup } from "@mako/host/contracts/thread-groups"
import { openingChoice, type OpenedBy, type SessionFacts, type SessionState } from "@mako/host/contracts/session-choice"
import { laterPrompt } from "@mako/host/contracts/worked-at"
import { drivePath } from "@mako/protocol/local-folder"
import type { PromptAttachment, ThreadRef } from "@/lib/types"
import { harnessLabel } from "@/lib/harness-label"
import { getMako } from "@/lib/bridge"
import { EMPTY_FOLD, foldRowSession, type FoldRow, type ThreadFold } from "@/lib/thread-fold"
import { acp, acpForThread, acpStore, activeAcp, useAcp, type AcpConversation, type AcpState, type StartFirst } from "@/state/acp"
import { sameAcpPresence, selectAcpPresence, type AcpPresence } from "@/state/acp-presence"
import { currentDescriptor, sayUnavailable } from "@/state/new-thread-start"
import { apexesStore, useApexes } from "@/state/apexes"
import { shallowEqual } from "@/state/store"
import { tabsStore } from "@/state/tabs"
import { personActed } from "@/state/open-when-listed"
import { personNow, WINDOW, type Origin } from "@/state/screen-origin"
import { toast } from "sonner"
import {
  discardSessionDraft,
  draftHasContent,
  leaveSessionDraft,
  openSessionDraft,
  putSessionDraft,
  rowStarted,
  rowThread,
  threadGroupsStore,
  useThreadGroups,
  type SessionDraft,
} from "@/state/thread-groups"
import { archivedLive, archivedThread, threadArchiveStore, useThreadArchives } from "@/state/thread-lifecycle"
import type { ThreadsState } from "@/state/thread-state"
import { threadStatus } from "@/state/thread-status"
import { threadsStore } from "@/state/thread-store"
import { threads, useThreads } from "@/state/threads"
import { threadTitle, useThreadTitle } from "@/state/thread-titles"
import { followCheckouts } from "@/state/checkout-heads"
import { useWorktrees, workingFolder, worktreesStore, type WorktreePlaces } from "@/state/worktrees"
import { openConversation } from "@/state/window-open"
import { windowRoutesStore } from "@/state/window-routes"
import { inboxView } from "@/state/inbox-view"
import { threadViewingActions } from "@/state/thread-viewing"

interface LiveSlot {
  key: string
  starting: boolean
  elsewhere?: string
  cwd: string
  title?: string
  threadPath?: string
  threadId?: string
  sessionId?: string
}

interface ViewSlot {
  ref: ThreadRef
  viewingPath?: string
}

function liveSlot(state: AcpState): LiveSlot | null {
  const live = activeAcp(state)
  return live
    ? { key: live.key, starting: live.kind === "starting", cwd: live.cwd, elsewhere: live.elsewhere, title: live.title, threadPath: live.threadPath, threadId: live.threadId, sessionId: live.sessionId }
    : null
}

function viewSlot(state: ThreadsState): ViewSlot | null {
  const ref = state.opening?.ref ?? state.viewing?.ref
  return ref ? { ref, viewingPath: state.viewing?.ref.path } : null
}

/** What the conversation area shows, as a Thread and one of its Sessions. */
export interface OnScreen {
  elsewhere?: string
  thread?: string
  session?: string
  draft?: SessionDraft
  cwd?: string
  title?: string
}

/**
 * What's on screen, its folder in a local drive's plain spelling: a device on an older build can still report a
 * harness's extended one (`\\?\C:\…`), which the host refuses to open and Git reads as another folder.
 */
function onScreen(...args: Parameters<typeof chosenOnScreen>): ReturnType<typeof chosenOnScreen> {
  const shown = chosenOnScreen(...args)
  return shown.cwd ? { ...shown, cwd: drivePath(shown.cwd) } : shown
}

/** The same choice `ConversationSurface` makes between the viewer and a live panel. */
function chosenOnScreen(view: ViewSlot | null, live: LiveSlot | null, draft: SessionDraft | null, threadOf: Readonly<Record<string, string>>, liveMovedTo: string | undefined, places: WorktreePlaces): OnScreen & { path?: string } {
  const viewerShown = view && (!live || view.viewingPath !== live.threadPath || (live.starting && view.viewingPath !== undefined))
  if (viewerShown) {
    const { ref } = view
    const thread = rowThread(ref, threadOf)
    return { thread, session: ref.sessionId, cwd: workingFolder(places, ref), path: ref.path, title: ref.title }
  }
  if (live) {
    const thread = rowThread(live, threadOf)
    const cwd = liveMovedTo ? workingFolder(places, { cwd: live.cwd, currentCwd: liveMovedTo }) : live.cwd
    return { thread, session: live.sessionId, cwd, ...(live.elsewhere && { elsewhere: live.elsewhere }), path: live.threadPath, title: live.title }
  }
  if (draft) return { thread: draft.thread, draft, cwd: draft.cwd, title: draft.title }
  return {}
}

// The strip, composer and workspace share the same live Session. Scan a new listing once across all three.
let lastMove: { list: ThreadsState["threads"]; path: string; cwd?: string } | undefined

export function movedTo(state: ThreadsState, live: Pick<LiveSlot, "threadPath" | "elsewhere"> | null): string | undefined {
  if (!live?.threadPath || live.elsewhere) return
  const path = live.threadPath
  if (lastMove?.list !== state.threads || lastMove.path !== path) {
    lastMove = { list: state.threads, path, cwd: state.threads.find(ref => ref.path === path)?.currentCwd }
  }
  return lastMove.cwd
}

export function currentOnScreen(): OnScreen {
  const groups = threadGroupsStore.get()
  const live = liveSlot(acpStore.get())
  const { path, ...shown } = onScreen(viewSlot(threadsStore.get()), live, openSessionDraft(groups), groups.threadOf, movedTo(threadsStore.get(), live), worktreesStore.get())
  return withName(shown, threadTitle(shown.thread, path))
}

export function useOnScreen(): OnScreen {
  const view = useThreads(viewSlot, shallowEqual)
  const live = useAcp(liveSlot, shallowEqual)
  const liveMovedTo = useThreads((state) => movedTo(state, live))
  const draft = useThreadGroups(openSessionDraft)
  const threadOf = useThreadGroups((state) => state.threadOf)
  const places = useWorktrees((state) => state)
  // Whether the folder a harness moved to is a worktree is read from its checkout.
  const reportedMove = live?.elsewhere ? undefined : liveMovedTo ?? view?.ref.currentCwd
  const moved = reportedMove && drivePath(reportedMove)
  useEffect(() => {
    if (moved) followCheckouts([moved])
  }, [moved])
  const { path, ...shown } = onScreen(view, live, draft, threadOf, liveMovedTo, places)
  return withName(shown, useThreadTitle(shown.thread, path))
}

function withName(shown: OnScreen, title: string | undefined): OnScreen {
  return title && !shown.draft ? { ...shown, title } : shown
}

/** One tab of a Thread's strip: a Session, or the Thread's new tab. */
export type SessionTab =
  | { kind: "session"; id: string; ref?: ThreadRef; presence?: AcpPresence }
  | { kind: "draft"; id: string; draft: SessionDraft }

/**
 * A Thread's tabs in the Thread's order, the new tab last. A Session with
 * neither a catalog row nor a live conversation has nothing to show and is
 * left out; an empty one is reused by the next new tab. So is an archived
 * one, unless it is the Session on screen. Sessions the group doesn't name
 * (a row that names this Thread before the group's event arrives, or every
 * Session of a Thread another device runs) follow, oldest first.
 */
export function threadSessionTabs(input: {
  thread: string
  group?: ThreadGroup
  refs: readonly ThreadRef[]
  presences: readonly AcpPresence[]
  draft?: SessionDraft
  threadOf?: Readonly<Record<string, string>>
  archived?: ReadonlySet<string>
  shown?: string
}): SessionTab[] {
  const { thread, group, draft, threadOf = {}, archived, shown } = input
  const grouped = new Set<string>(group?.sessions.map((session) => session.id))
  const belongs = (row: { threadId?: string; sessionId?: string }) =>
    (row.sessionId !== undefined && grouped.has(row.sessionId)) || rowThread(row, threadOf) === thread
  const refs = new Map<string, ThreadRef>()
  const presences = new Map<string, AcpPresence>()
  const unnamed = new Map<string, number>()
  for (const ref of input.refs) {
    if (!ref.sessionId || refs.has(ref.sessionId) || !belongs(ref)) continue
    if (archived && ref.sessionId !== shown && archivedThread(ref, archived)) continue
    refs.set(ref.sessionId, ref)
    if (!grouped.has(ref.sessionId)) unnamed.set(ref.sessionId, rowStarted(ref))
  }
  for (const presence of input.presences) {
    if (!presence.sessionId || presences.has(presence.sessionId) || !belongs(presence)) continue
    if (archived && presence.sessionId !== shown && archivedLive(presence, archived)) continue
    presences.set(presence.sessionId, presence)
    if (!grouped.has(presence.sessionId) && !refs.has(presence.sessionId)) unnamed.set(presence.sessionId, rowStarted(presence))
  }
  // The rail's fold orders a Thread's Sessions the same way (`foldThreads`): the group's, then the rest oldest first.
  const order = [...grouped, ...[...unnamed].sort((left, right) => left[1] - right[1]).map(([id]) => id)]
  const tabs = order.flatMap((id): SessionTab[] => {
    const ref = refs.get(id)
    const presence = presences.get(id)
    return ref || presence ? [{ kind: "session", id, ref, presence }] : []
  })
  // Once its Session is starting, the new tab is that Session's tab.
  if (draft && !(draft.session && tabs.some((tab) => tab.id === draft.session)))
    tabs.push({ kind: "draft", id: draft.id, draft })
  return tabs
}

/** The Thread on screen as tabs: its Sessions in order, then its new tab. */
export function useThreadTabs(here: OnScreen): SessionTab[] {
  const { thread, session: shown } = here
  const group = useThreadGroups((state) => (thread ? state.groups[thread] : undefined))
  const draft = useThreadGroups((state) => (thread ? state.drafts[thread] : undefined))
  const threadOf = useThreadGroups((state) => state.threadOf)
  const archived = useThreadArchives((state) => state.keys)
  const refs = useThreads((state) => state.threads)
  const presences = useAcp(selectAcpPresence, sameAcpPresence)
  return useMemo(
    () => (thread ? threadSessionTabs({ thread, group, refs, presences, draft, threadOf, archived, shown }) : []),
    [thread, group, refs, presences, draft, threadOf, archived, shown]
  )
}

export function currentThreadTabs(thread: string): SessionTab[] {
  const groups = threadGroupsStore.get()
  return threadSessionTabs({
    thread,
    group: groups.groups[thread],
    refs: threadsStore.get().threads,
    presences: selectAcpPresence(acpStore.get()),
    draft: groups.drafts[thread],
    threadOf: groups.threadOf,
    archived: threadArchiveStore.get().keys,
    shown: currentOnScreen().session,
  })
}

/**
 * Whether `thread` is an Apex. An Apex is one identity with many conversations, so its `+` starts a new conversation of
 * it; a plain Thread is one conversation, so its `+` starts a new Thread in its place (`docs/one-conversation.md`).
 */
export function threadIsApex(thread: string | undefined): boolean {
  return thread !== undefined && apexesStore.get().byThread[thread] !== undefined
}

export function useThreadIsApex(thread: string | undefined): boolean {
  return useApexes((state) => thread !== undefined && state.byThread[thread] !== undefined)
}

/** What `+` makes, in the words its tab, its receipt and its button say. */
interface DraftWords {
  /** The `+` button and the draft's tab. */
  tab: string
  /** The receipt over an empty draft: "New Thread beside …". */
  heading: (title: string) => string
  /** What sending does, under the heading. */
  detail: string
  /** The toast when a draft with text is put away. */
  putAway: string
}

export function draftWords(apex: boolean): DraftWords {
  return apex
    ? {
        tab: "New conversation",
        heading: (title) => `New conversation of ${title}`,
        detail: "Its Fins go on with this one, and earlier conversations become history. Nothing starts until you send.",
        putAway: "Draft put away. A new conversation brings it back.",
      }
    : {
        tab: "New Thread here",
        heading: (title) => `New Thread beside ${title}`,
        detail: "Same folder and branch. Nothing starts until you send.",
        putAway: "Draft put away. New Thread here brings it back.",
      }
}

/**
 * An Apex's conversation that isn't its newest: history, read and never written to. Only the newest leads its Fins
 * (`ThreadGroup.live`), so a message here would wake a conversation that no longer speaks for the Apex.
 */
export function apexHistory(group: ThreadGroup | undefined, session: string | undefined, apex: boolean): boolean {
  return apex && group?.live !== undefined && session !== undefined && session !== group.live
}

/** The Thread on screen, when what's on screen is one of its Apex's earlier conversations. */
export function useApexHistory(): string | undefined {
  const { thread, session, draft } = useOnScreen()
  const group = useThreadGroups((state) => (thread ? state.groups[thread] : undefined))
  const apex = useThreadIsApex(thread)
  return !draft && apexHistory(group, session, apex) ? thread : undefined
}

/**
 * Open a Thread by its ID: an Apex's live conversation, else the one last shown in it, else its first. An archived
 * Thread opens too: a fork's crumb names the Thread it came from wherever that went. False when this window lists
 * nothing of it.
 */
export function openThreadById(thread: string): boolean {
  const by = inboxView.beginOpen()
  const groups = threadGroupsStore.get()
  const tabs = threadSessionTabs({
    thread,
    group: groups.groups[thread],
    refs: threadsStore.get().threads,
    presences: selectAcpPresence(acpStore.get()),
    threadOf: groups.threadOf,
  }).filter((tab): tab is Extract<SessionTab, { kind: "session" }> => tab.kind === "session")
  const tab = tabs.find((each) => each.id === groups.groups[thread]?.live) ?? tabs.find((each) => each.id === groups.lastViewed[thread]) ?? tabs[0]
  if (!tab) return false
  openSessionTab(by, tab)
  return true
}

/** The tab on screen: the new tab by its draft, any other by its Session. */
export function onScreenTab(here: OnScreen): string | undefined {
  return here.draft ? here.draft.id : here.session
}

/**
 * Each Session keeps its own name when several tabs share a Thread.
 * A lone tab uses the Thread's name in the strip (see stripTabTitle).
 */
export function sessionTabTitle(tab: SessionTab): string {
  if (tab.kind === "draft") return draftWords(threadIsApex(tab.draft.thread)).tab
  const harness = tab.presence?.harness ?? tab.ref?.harness
  return tab.presence?.title ?? tab.ref?.title ?? (harness ? harnessLabel(harness) : "Untitled session")
}

/**
 * The label a tab of the strip shows. A Thread's only Session is the Thread, so its tab reads the name the Thread's row
 * reads: renamed by the person, or made an Apex with a name, the tab says it at once rather than its Session's first
 * title. A Thread's several Sessions each keep their own.
 */
export function stripTabTitle(tab: SessionTab, alone: boolean, threadName: string | undefined): string {
  return alone && tab.kind === "session" && threadName ? threadName : sessionTabTitle(tab)
}

const PRESENCE_STATE = {
  starting: "working",
  running: "working",
  background: "working",
  "needs-permission": "waiting",
  failed: "failed",
  ready: "idle",
  closed: "idle",
} satisfies Record<AcpPresence["status"], SessionState>

/**
 * What the shared rule (`session-choice.ts`) reads of a Session tab. When the person last worked in it is their last
 * message (`promptedAt`, kept on a conversation the host closed too); a session Mako never ran, one its harness wrote
 * elsewhere, by its harness's own last write. A Mako conversation's journal is rewritten by opening it, so its
 * catalog row's `updatedAt` never says it was worked in.
 */
export function sessionTabFacts(tab: Extract<SessionTab, { kind: "session" }>, group: ThreadGroup | undefined, promptedAt: number | undefined): SessionFacts {
  const { ref, presence } = tab
  const member = group?.sessions.find((session) => session.id === tab.id)
  const origin = member?.origin
  const harness = presence?.harness ?? ref?.harness ?? ""
  const facts: SessionFacts = {
    id: tab.id,
    harness,
    state: presence ? PRESENCE_STATE[presence.status] : "idle",
    createdAt: presence?.createdAt ?? rowStarted(ref ?? {}),
  }
  const title = presence?.title ?? ref?.title
  if (title) facts.title = title
  // The host lists a message a beat after this window's conversation took it.
  const prompted = laterPrompt(presence?.promptedAt, promptedAt)
  if (prompted !== undefined) facts.promptedAt = prompted
  else if (!presence && origin !== "started" && origin !== "fork" && origin !== "new" && ref?.updatedAt) facts.harnessWroteAt = Date.parse(ref.updatedAt)
  if (presence?.quietSince !== undefined) facts.quiet = true
  const forkOf = member?.forkOf ?? presence?.forkOf
  if (origin === "fork" || forkOf) facts.fork = true
  if (forkOf) facts.forkOf = forkOf
  return facts
}

// Index closed conversations too. A catalog entry can stand for a conversation by path
// or by native identity before the Session id lands (see readsThreadRefs).
const promptsBySession = railDerived((state) => {
  const sessions = new Map<string, number>()
  const paths = new Map<string, number>()
  const identities = new Map<string, number>()
  const keep = (index: Map<string, number>, key: string, at: number) => {
    if (at > (index.get(key) ?? -Infinity)) index.set(key, at)
  }
  for (const conversation of Object.values(state.conversations)) {
    if (conversation.kind === "starting" || conversation.promptedAt === undefined) continue
    const { sessionId, promptedAt, threadPath, nativePaths } = conversation
    if (sessionId) keep(sessions, sessionId, promptedAt)
    if (conversation.elsewhere) continue
    if (threadPath) keep(paths, threadPath, promptedAt)
    for (const path of nativePaths ?? []) keep(paths, path, promptedAt)
    if (conversation.session.nativeId) keep(identities, `${conversation.harness}:${conversation.session.nativeId}`, promptedAt)
  }
  return { sessions, paths, identities }
})

/** When the person last sent a Session a message, from any conversation of it this window holds, closed ones too. */
export function sessionPromptedAt(state: AcpState, session: string): number | undefined {
  return promptsBySession(state).sessions.get(session)
}

/** A journal write can outlive the last message by days. Use the person's clock where known,
 * even if an older owner listed a later write. A native file without one keeps its stable rank. */
export function railRowTimes(
  state: AcpState,
  shownRefs: readonly ThreadRef[],
  shownLive: readonly AcpPresence[],
  threadOf: Readonly<Record<string, string>>,
  apexThreads: ReadonlySet<string>,
  fold: ThreadFold = EMPTY_FOLD
): RailTimes {
  const times = new Map<string, RailTime>()
  const prompts = promptsBySession(state)
  const prompt = (row: ProjectRow) => {
    const session = row.sessionId ? prompts.sessions.get(row.sessionId) : undefined
    if ("key" in row) return laterPrompt(session, row.promptedAt)
    return session ?? prompts.paths.get(row.path) ?? prompts.identities.get(`${row.harness}:${row.identity ?? row.nativeId}`)
  }
  const add = (row: ProjectRow) => {
    const key = projectRowKey(row)
    const thread = rowThread(row, threadOf)
    const folded = fold.byLead.get(key)
    let prompted = folded ? undefined : prompt(row)
    let latest: RailTime | undefined
    for (const member of folded?.members ?? []) {
      const each = member.kind === "live" ? member.presence : member.ref
      const sent = prompt(each)
      prompted = laterPrompt(prompted, sent)
      const clock = sent === undefined ? sessionActivity(each) : { at: sent, source: "Last message" as const }
      if (clock && (!latest || clock.at > latest.at)) latest = clock
    }
    if (thread && (apexThreads.has(thread) || threadRollup(state, thread).total)) {
      const worked = parentWorkedAt(state, thread, prompted) ?? prompted
      if (worked !== undefined) latest = { at: worked, source: worked === prompted ? "Last message" : "Fin started" }
    } else if (!folded && prompted !== undefined) {
      latest = { at: prompted, source: "Last message" }
    }
    // A plain file keeps stableThreadRanks for its order, while the row shows the actual file date.
    if (!latest && ("key" in row || !row.updatedAt)) latest = sessionActivity(row)
    if (latest && Number.isFinite(latest.at)) times.set(key, latest)
  }
  shownRefs.forEach(add)
  shownLive.forEach(add)
  return times
}

function sessionActivity(row: ProjectRow): RailTime | undefined {
  if ("key" in row) {
    if (row.movedAt !== undefined) return { at: row.movedAt, source: "Listed activity" }
    return { at: row.createdAt, source: "Started" }
  }
  const at = Date.parse(row.updatedAt ?? row.startedAt ?? "")
  return Number.isFinite(at) ? { at, source: row.updatedAt ? "File updated" : "Started" } : undefined
}

/** The time, read again each minute: a Session's age moves on while it shows. */
export function useMinute(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    return everyWhileShown(60_000, () => setNow(Date.now()))
  }, [])
  return now
}

export function showDraft(by: Origin, draft: SessionDraft): void {
  by.apply(() => {
    const harness = draft.harness ?? threadsStore.get().composerHarness
    acp.deactivate(by)
    threads.closeViewer(by)
    // Closing the viewer puts back the agent chosen before it opened; the new
    // tab keeps its own pick, else the agent of the Session you were on.
    threadsStore.set({ composerHarness: harness })
    putSessionDraft(draft, true)
    window.dispatchEvent(new CustomEvent("mako:focus-composer"))
  })
}

/**
 * The Session this window put on screen by itself, with nothing of the person's to go on (a folded rail row opened on
 * its news or its first Session, an address naming none), until they pick one of its Thread's tabs. Only a send to it
 * may ask first (`staleTarget`): a Session the person picked is where they mean their words to go.
 */
let openedByScreen: string | undefined

/** How the Session on screen got there (`OpenedBy`). */
export function openedBy(session: string): OpenedBy {
  return session === openedByScreen ? "screen" : "person"
}

/** This window opened `session` by itself; undefined, the person picked what's on screen. */
export function noteOpenedByScreen(session: string | undefined): void {
  openedByScreen = session
}

/**
 * Puts `tab` on screen as `by`. The window's own (`WINDOW`) is a restored pane choosing its Session, without leaving the
 * page the person opened while it loaded.
 */
export function openSessionTab(by: Origin, tab: SessionTab): void {
  const restoring = by === WINDOW
  by.apply(() => {
    if (!restoring) inboxView.close()
    openedByScreen = undefined
    const here = currentOnScreen()
    if (tab.id === onScreenTab(here)) return
    if (tab.kind === "draft") {
      showDraft(by, tab.draft)
      return
    }
    const { ref, presence } = tab
    const owns = presence && ref && (presence.threadPath === ref.path || presence.nativePaths?.includes(ref.path))
    if (ref && (!presence || owns)) {
      // The window's own: what it shows when the read lands is the window's too, so an ask made meanwhile stands.
      if (restoring) void threadViewingActions.view(by, ref, "conversation")
      else void threads.view(by, ref)
    } else if (presence) {
      if (restoring) acp.activate(by, presence.key)
      else openConversation(by, presence)
    }
  })
}

/**
 * `+` and Cmd+T: a draft beside the Thread on screen, the one it already has, else a fresh one. On a plain Thread it
 * becomes a new Thread in the same place on its first send; on an Apex, a new conversation of the Apex, reusing an
 * empty Session a start that failed left. Nothing is created until the first message is sent.
 */
export function newSessionInThread(by: Origin): boolean {
  return by.apply(() => newSessionNow(by))
}

function newSessionNow(by: Origin): boolean {
  inboxView.close()
  const { routes } = windowRoutesStore.get()
  if (routes) return routes.newSession()
  const here = currentOnScreen()
  if (!here.thread) return false
  if (here.draft) {
    window.dispatchEvent(new CustomEvent("mako:focus-composer"))
    return true
  }
  const draft = draftBeside({ thread: here.thread, cwd: here.cwd, title: here.title, access: accessOnScreen() })
  showDraft(by, draft)
  return true
}

/** A Thread as a draft beside it is made from it: where it works, its name, and the agent and access it runs under. */
export interface SessionPlace {
  thread: string
  cwd?: string
  title?: string
  /** The agent the draft starts with, unless it already has a pick of its own. */
  harness?: string
  access?: SessionDraft["access"]
  /**
   * For a build: what a tab the Thread kept starts in instead of its own access, when that's its agent's plan mode
   * (pressed + while planning); undefined, it keeps its own. Asked as the tab is reused, of the agent it's on by then.
   */
  outOfPlan?: (harness: string, access: NonNullable<SessionDraft["access"]>) => { access: SessionDraft["access"] } | undefined
}

/**
 * The Thread a conversation, or else a Thread row, is in: read from them, never from the screen, for an action whose
 * own Thread may not be the one on screen (a plan's tab stays open over another). None when it's in no Thread. It
 * starts on the agent the conversation replies through (`replyAgent`), which a reply binding can make another than
 * its session's, so the session's mode, another agent's, isn't carried over.
 */
export function placeOf(live: AcpConversation | undefined, ref: ThreadRef | undefined): SessionPlace | undefined {
  const { threadOf } = threadGroupsStore.get()
  const places = worktreesStore.get()
  if (live) {
    const thread = rowThread(live, threadOf)
    if (!thread) return undefined
    const moved = live.elsewhere ? undefined : movedTo(threadsStore.get(), live)
    const row = ref ?? (live.threadPath ? threadsStore.get().threads.find((each) => each.path === live.threadPath) : undefined)
    const agent = replyAgent(live)
    const access = liveAccess(live, row, agent)
    return {
      thread,
      cwd: moved ? workingFolder(places, { cwd: live.cwd, currentCwd: moved }) : live.cwd,
      title: threadTitle(thread, live.threadPath) ?? live.title,
      harness: agent,
      ...(access && { access }),
    }
  }
  const thread = ref && rowThread(ref, threadOf)
  if (!ref || !thread) return undefined
  return {
    thread,
    cwd: workingFolder(places, ref),
    title: threadTitle(thread, ref.path) ?? ref.title,
    harness: ref.harness,
    ...(ref.accessMode && { access: { harness: ref.harness, mode: ref.accessMode } }),
  }
}

/** The draft beside `place`'s Thread: the one it has, else a fresh one, reusing an empty Session a failed start left. */
function draftBeside({ thread, cwd, title, harness, access, outOfPlan }: SessionPlace): SessionDraft {
  const { drafts, groups } = threadGroupsStore.get()
  const kept = drafts[thread]
  if (kept) {
    const named = kept.harness || !harness ? kept : { ...kept, harness }
    const instead = outOfPlan && named.harness && kept.access ? outOfPlan(named.harness, kept.access) : undefined
    return instead ? { ...named, access: instead.access } : named
  }
  const empty = groups[thread]?.sessions.find((session) => !session.started)
  return {
    id: crypto.randomUUID(),
    thread,
    cwd: cwd ?? "",
    title: title ?? "this Thread",
    session: empty?.id,
    ...(harness && { harness }),
    ...(access && { access }),
  }
}

/** A draft beside `place`'s Thread, put on screen as `by` with the composer focused, wherever the screen was. */
export function showDraftBeside(by: Origin, place: SessionPlace): SessionDraft {
  return by.apply(() => {
    inboxView.close()
    const draft = draftBeside(place)
    showDraft(by, draft)
    return draft
  })
}

/** A draft beside `place`'s Thread, kept as its new tab without taking the screen, for when the person is elsewhere. */
export function keepDraftBeside(place: SessionPlace): SessionDraft {
  const draft = draftBeside(place)
  putSessionDraft(draft, false)
  return draft
}

/**
 * The mode the conversation on screen runs under, live or as its row last recorded it, with its harness: what a Thread
 * opened beside it starts in (`SessionDraft.access`).
 */
function accessOnScreen(): SessionDraft["access"] {
  const { opening, viewing } = threadsStore.get()
  const ref = opening?.ref ?? viewing?.ref
  const live = ref ? acpForThread(acpStore.get(), ref) : activeAcp(acpStore.get())
  if (!live) return ref?.accessMode ? { harness: ref.harness, mode: ref.accessMode } : undefined
  return liveAccess(live, ref, replyAgent(live))
}

/**
 * The mode `live` runs under, or else its row recorded, for a draft on `agent`: none when that's another agent's, as
 * the session's is once the conversation replies through another agent's binding.
 */
function liveAccess(live: AcpConversation, ref: ThreadRef | undefined, agent: string): SessionDraft["access"] {
  const access = live.kind === "live" && live.session.currentMode
    ? { harness: live.harness, mode: live.session.currentMode }
    : ref?.accessMode ? { harness: ref.harness, mode: ref.accessMode } : undefined
  return access?.harness === agent ? access : undefined
}

/** A pick in an open draft's access picker: the draft starts there, whatever the Thread it was opened beside ran under. */
export function chooseDraftAccess(draft: SessionDraft, harness: string, mode: string): void {
  putSessionDraft({ ...draft, access: { harness, mode } }, false)
}

/**
 * Close the new tab on screen and go back to the Session last shown in its
 * Thread. Unsent text stays under the Thread, so the next new tab has it.
 */
export function closeSessionDraft(): boolean {
  const { draft } = currentOnScreen()
  if (!draft) return false
  const kept = draftHasContent(draft)
  discardSessionDraft(draft.thread)
  const tabs = currentThreadTabs(draft.thread)
  const last = threadGroupsStore.get().lastViewed[draft.thread]
  const back = tabs.find((tab) => tab.id === last) ?? tabs.at(-1)
  if (back) openSessionTab(personNow(), back)
  if (kept) toast(draftWords(threadIsApex(draft.thread)).putAway)
  return true
}

/** Close a Thread's new tab from its ×, on screen or not. */
export function closeDraftTab(draft: SessionDraft): void {
  if (currentOnScreen().draft?.id === draft.id) {
    closeSessionDraft()
    return
  }
  const kept = draftHasContent(draft)
  discardSessionDraft(draft.thread)
  if (kept) toast(draftWords(threadIsApex(draft.thread)).putAway)
}

/** Step through the Thread's tabs; false when the Thread on screen has one. */
export function stepThreadSession(delta: 1 | -1): boolean {
  const here = currentOnScreen()
  if (!here.thread) return false
  const tabs = currentThreadTabs(here.thread)
  if (tabs.length < 2) return false
  const index = tabs.findIndex((tab) => tab.id === onScreenTab(here))
  const next = tabs[(index + delta + tabs.length) % tabs.length]
  if (next) openSessionTab(personNow(), next)
  return true
}

export function threadHasTabs(): boolean {
  const { thread } = currentOnScreen()
  return thread !== undefined && currentThreadTabs(thread).length > 1
}

/**
 * A folded rail row: the Session you last had open, else the first with news, else the one every client opens a
 * Thread on (`openingChoice`: waiting, then at work, then the one you last worked in), else the lead.
 */
export function openFoldedThread(thread: string, members: readonly FoldRow[]): void {
  const { lastViewed, groups } = threadGroupsStore.get()
  const last = lastViewed[thread]
  const state = threadsStore.get()
  const remembered = members.find((row) => foldRowSession(row) === last)
  const opening = () => {
    const acpState = acpStore.get()
    const tabs = currentThreadTabs(thread).filter((tab): tab is Extract<SessionTab, { kind: "session" }> => tab.kind === "session")
    const chosen = openingChoice(tabs.map((tab) => sessionTabFacts(tab, groups[thread], sessionPromptedAt(acpState, tab.id))))
    return chosen && members.find((row) => foldRowSession(row) === chosen.id)
  }
  const target =
    remembered ??
    members.find((row) => {
      if (row.kind === "live") return row.presence.status === "failed" || row.presence.status === "needs-permission"
      const status = threadStatus(row.ref, state)
      return status.kind === "needs-permission" || status.kind === "failed" || (status.kind === "review" && status.unread)
    }) ??
    opening() ??
    members[0]
  if (!target) return
  openedByScreen = remembered ? undefined : foldRowSession(target)
  if (target.kind === "native") void threads.view(personNow(), target.ref)
  else openConversation(personNow(), target.presence)
}

/**
 * Send the draft's first message, or set its goal or start its review in place of one. The host makes the Session
 * under the draft's ID, so a retry after an unknown outcome finds the same Session, and says which Thread it's in: a
 * new Thread beside a plain one, which opens, or the Apex itself. A start that fails brings the draft back with the
 * message restored.
 */
export async function startInThread(
  by: Origin,
  draft: SessionDraft,
  harness: string,
  first: { prompt: string; attachments: PromptAttachment[] } | StartFirst
): Promise<boolean> {
  personActed(by)
  // What the host says now, not what this window heard when it opened (`currentDescriptor`).
  if ((await currentDescriptor(harness))?.live !== true) {
    sayUnavailable(harness)
    return false
  }
  const placement = draft.session
    ? { thread: draft.placed ?? draft.thread, session: draft.session }
    : await getMako().threadCreateSession(draft.id, draft.thread)
  const placed: SessionDraft = { ...draft, session: placement.session, harness, ...(placement.thread !== draft.thread && { placed: placement.thread }) }
  putSessionDraft(placed, false)
  // It starts where the Thread it was opened beside runs (its access, or plan mode), with that Thread's harness.
  const mode = draft.access?.harness === harness ? draft.access.mode : undefined
  const where = { ...placement, ...(mode && { modeId: mode }) }
  const started = await ("prompt" in first
    ? acp.startFresh(by, harness, draft.cwd, first.prompt, first.attachments, first.prompt, undefined, where)
    : acp.startWith(by, harness, draft.cwd, first, where))
  if (started) discardSessionDraft(draft.thread)
  else if (!activeAcp(acpStore.get()) && !viewSlot(threadsStore.get())) showDraft(by, placed)
  else putSessionDraft(placed, false)
  return started
}

/**
 * Keep the Thread bookkeeping in step with the screen: remember the Session
 * last shown in each Thread, and put the new tab away once anything else
 * takes its place, including a switch between attached sessions.
 */
export function watchThreadSessions(): () => void {
  let attached = tabsStore.get().activeId
  const sync = () => {
    const view = viewSlot(threadsStore.get())
    const live = liveSlot(acpStore.get())
    const switched = tabsStore.get().activeId !== attached
    attached = tabsStore.get().activeId
    if (threadGroupsStore.get().open !== null && (view || live || switched)) leaveSessionDraft()
    const { groups, lastViewed, threadOf } = threadGroupsStore.get()
    const here = onScreen(view, live, null, threadOf, undefined, worktreesStore.get())
    if (here.thread && here.session && groups[here.thread] && lastViewed[here.thread] !== here.session)
      threadGroupsStore.set({ lastViewed: { ...lastViewed, [here.thread]: here.session } })
  }
  const stops = [threadsStore.subscribe(sync), acpStore.subscribe(sync), threadGroupsStore.subscribe(sync), tabsStore.subscribe(sync)]
  sync()
  return () => stops.forEach((stop) => stop())
}
