import { useEffect, useMemo } from "react"
import { toast } from "sonner"
import { z } from "zod"
import type { ThreadRef } from "@/lib/types"
import { acpStore, useAcp } from "@/state/acp"
import { inboxView } from "@/state/inbox-view"
import type { ConversationScope } from "@/state/conversation-scope"
import { hydrateLive } from "@/state/live-recovery"
import { threadGroupsStore } from "@/state/thread-groups"
import {
  currentOnScreen,
  currentThreadTabs,
  noteOpenedByScreen,
  onScreenTab,
  openSessionTab,
  useThreadTabs,
  type SessionTab,
} from "@/state/thread-sessions"
import type { ViewedThread } from "@/state/thread-state"
import { threadsStore } from "@/state/thread-store"
import { heldOpen } from "@/state/open-when-listed"
import { asWindow, personNow, WINDOW, type Origin } from "@/state/screen-origin"
import { readThreadForPane, useRememberedThreads } from "@/state/thread-viewing"
import { AGENT_TAB_ID, viewer, viewerStore, type PaneSession, type PaneSide, type ViewerState } from "@/state/viewer"

/**
 * Two chats side by side. Each pane shows one Session; the focused one is
 * the window's active conversation and has the composer, the other keeps
 * streaming from its own binding. A split is a view: the Thread's tabs and
 * membership don't change.
 */

function same(left: PaneSession | undefined, right: PaneSession | undefined): boolean {
  return left?.thread === right?.thread && left?.tab === right?.tab
}

/** The Session the window shows now: the focused pane's. */
export function onScreenSession(): PaneSession | undefined {
  const here = currentOnScreen()
  const tab = onScreenTab(here)
  return here.thread && tab ? { thread: here.thread, tab } : undefined
}

export function tabFor(session: PaneSession): SessionTab | undefined {
  return currentThreadTabs(session.thread).find((tab) => tab.id === session.tab)
}

/**
 * Give each pane its Session and focus one. The focused pane's Session
 * becomes the active conversation; until it has, that pane keeps showing it
 * from its binding, so nothing flashes in between.
 */
function bindAndOpen(sessions: Record<string, PaneSession | undefined>, focus: string, by: Origin): void {
  const target = sessions[focus]
  const from = onScreenSession()
  const settled = !target || same(from, target)
  const tab = target && !settled ? tabFor(target) : undefined
  pendingFrom = tab ? from : undefined
  viewer.bindPanes(by, { ...sessions, [focus]: tab ? target : undefined }, focus)
  if (tab) openSessionTab(by, tab)
}

/** What was on screen when the focused pane's binding was set, while it waits to become active. */
let pendingFrom: PaneSession | undefined

/** Open a tab in its pane. With one pane this is opening the tab. */
export function openTabInPane(by: Origin, paneId: string, thread: string | undefined, tab: SessionTab): void {
  by.apply(() => {
    inboxView.close()
    const state = viewerStore.get()
    if (state.panes.length === 1 || !thread) {
      viewer.activate(by, paneId, AGENT_TAB_ID)
      openSessionTab(by, tab)
      return
    }
    noteOpenedByScreen(undefined)
    bindAndOpen({ [paneId]: { thread, tab: tab.id } }, paneId, by)
  })
}

/**
 * Open a Session tab in a pane on `side` of the workbench, or in the pane
 * already there. `shown` is what the focused pane showed before the press
 * that started this: a sidebar row opens its Thread on press, and the drag
 * that follows puts that Thread beside what was there, not over it.
 */
export function openInPane(by: Origin, tab: SessionTab, thread: string, side: PaneSide, shown?: PaneSession): boolean {
  return by.apply(() => {
    // The person's open, even where the pane in focus keeps showing what it did (`open-when-listed.ts`).
    inboxView.pendingOpen()
    const state = viewerStore.get()
    const session = { thread, tab: tab.id }
    const focusedShows = shown ?? onScreenSession()
    if (state.panes.length === 1) {
      const [only] = state.panes
      if (!same(focusedShows, session)) {
        const added = viewer.openAgentPane(by, side, session)
        if (!added) return false
        // A dragged sidebar row is already the active conversation; focus follows it.
        bindAndOpen({ [only.id]: focusedShows, [added]: session }, shown ? added : only.id, by)
        return true
      }
      // The tab on screen moves to the new pane; this one shows its neighbour.
      const tabs = currentThreadTabs(thread)
      const at = tabs.findIndex((candidate) => candidate.id === tab.id)
      const neighbour = tabs[at + 1] ?? tabs[at - 1]
      if (!neighbour) {
        toast("This thread has one session", { description: "Drag another thread here from the sidebar to see both." })
        return false
      }
      const added = viewer.openAgentPane(by, side, session)
      if (!added) return false
      bindAndOpen({ [only.id]: { thread, tab: neighbour.id }, [added]: session }, added, by)
      return true
    }
    const [first, second] = state.panes
    const target = side === "left" || side === "up" ? first : second
    const other = target === first ? second : first
    const otherShows = other.id === state.focusedPaneId ? focusedShows : other.session
    const targetShows = target.id === state.focusedPaneId ? focusedShows : target.session
    bindAndOpen({ [target.id]: session, [other.id]: same(otherShows, session) ? targetShows : otherShows }, target.id, by)
    return true
  })
}

/** Split the chat: the Session on screen moves to a new pane on the right. */
export function splitOnScreenSession(): boolean {
  const here = onScreenSession()
  const tab = here && tabFor(here)
  return Boolean(here && tab && openInPane(personNow(), tab, here.thread, viewerStore.get().split === "down" ? "down" : "right"))
}

/** The chat panes, in order; empty while the chat has only one. */
export function chatPanes(): string[] {
  const { panes } = viewerStore.get()
  const chats = panes.filter((pane) => pane.tabIds.includes(AGENT_TAB_ID)).map((pane) => pane.id)
  return chats.length > 1 ? chats : []
}

/** When a press on a chat pane's resting composer asked for the caret; the composer that mounts next takes it. */
let composerFocusAsked = 0
const COMPOSER_FOCUS_FRESH_MS = 1_000

/** Focus a chat pane and put the caret in the composer that mounts there. */
export function engageWorkbenchPane(paneId: string): void {
  composerFocusAsked = performance.now()
  focusWorkbenchPane(personNow(), paneId)
}

/** Whether a newly mounted composer should take the caret; true once per press. */
export function takeComposerFocus(): boolean {
  const asked = composerFocusAsked
  composerFocusAsked = 0
  return asked > 0 && performance.now() - asked < COMPOSER_FOCUS_FRESH_MS
}

/** Focus a pane. Pressing in a chat without focus makes its Session the active conversation. */
export function focusWorkbenchPane(by: Origin, paneId: string): void {
  const state = viewerStore.get()
  if (state.focusedPaneId === paneId) return
  const pane = state.panes.find((candidate) => candidate.id === paneId)
  if (!pane) return
  by.apply(() => {
    if (!pane.session || pane.activeId !== AGENT_TAB_ID) {
      viewer.focusPane(by, paneId)
      return
    }
    const focused = state.panes.find((candidate) => candidate.id === state.focusedPaneId)
    const leaving = focused && !focused.session && focused.tabIds.includes(AGENT_TAB_ID) ? { [focused.id]: onScreenSession() } : {}
    bindAndOpen({ ...leaving, [paneId]: pane.session }, paneId, by)
  })
}

/**
 * Close a pane; the one left shows what it showed and takes focus. The window's (`WINDOW`) closes it itself, so showing
 * what's left claims nothing of the person's.
 */
export function closeWorkbenchPane(by: Origin, paneId: string): void {
  const state = viewerStore.get()
  const remaining = state.panes.find((candidate) => candidate.id !== paneId)
  by.apply(() => {
    viewer.closePane(by, paneId)
    if (remaining?.session) bindAndOpen({ [remaining.id]: remaining.session }, remaining.id, by)
  })
}

/**
 * Drop a pane's binding once the active conversation is the Session it
 * named, and drop a binding whose Session is gone, so the focused pane
 * follows the rail again.
 */
export function watchSessionPanes(restoreWaitMs = RESTORE_WAIT_MS): () => void {
  // What this does to the panes is the window's keeping, not the person's doing (`asWindow`).
  const settle = () => asWindow(() => {
    const state = viewerStore.get()
    // A pane beside the focused one whose Session is gone (its Thread closed, archived or moved) goes with it, rather
    // than staying on screen to say so.
    const gone = state.panes.find((pane) => pane.id !== state.focusedPaneId && pane.session && isGone(pane.session))
    if (gone && state.panes.length > 1) {
      closeWorkbenchPane(WINDOW, gone.id)
      return
    }
    const focused = state.panes.find((pane) => pane.id === state.focusedPaneId)
    if (!focused?.session) return
    const now = onScreenSession()
    // Arrived, gone, or you went somewhere else meanwhile (a rail click).
    if (same(now, focused.session) || !tabFor(focused.session) || (now && !same(now, pendingFrom))) {
      pendingFrom = undefined
      viewer.bindPanes(WINDOW, { [focused.id]: undefined }, focused.id)
    }
  })
  const stops = [viewerStore, threadsStore, acpStore, threadGroupsStore].map((store) => store.subscribe(settle))
  const stopLayout = keepPaneLayout(restoreWaitMs)
  return () => {
    for (const stop of stops) stop()
    stopLayout()
  }
}

/**
 * The chat survives a reload of its window: what each pane shows is kept per
 * window (`sessionStorage`) and put back once its Session is known. A live
 * conversation comes back on its own (`live-recovery.ts`); this brings back
 * a Thread you were reading, and the pane beside it.
 */
const LAYOUT_KEY = "mako:chat-panes"
const PaneSessionSchema = z.object({ thread: z.string(), tab: z.string() })
const SavedLayoutSchema = z.object({
  focused: PaneSessionSchema.optional(),
  resting: z.object({ split: z.enum(["right", "down"]), first: z.boolean(), session: PaneSessionSchema }).optional(),
})
type SavedLayout = z.infer<typeof SavedLayoutSchema>

function layoutOf(state: ViewerState): SavedLayout {
  const chats = state.panes.filter((pane) => pane.tabIds.includes(AGENT_TAB_ID))
  const resting = state.panes.length === 2 && chats.length === 2 ? chats.find((pane) => pane.id !== state.focusedPaneId) : undefined
  return {
    focused: acpStore.get().activeKey ? undefined : onScreenSession(),
    resting: resting?.session && { split: state.split, first: state.panes[0]?.id === resting.id, session: resting.session },
  }
}

function savedLayout(): SavedLayout {
  try {
    const parsed = SavedLayoutSchema.safeParse(JSON.parse(globalThis.sessionStorage?.getItem(LAYOUT_KEY) ?? "null"))
    return parsed.success ? parsed.data : {}
  } catch {
    return {}
  }
}

/**
 * A Session the window knows is gone: its Thread's tabs are read and it isn't among them. A Thread the window doesn't
 * list (a Fin's, one still loading) proves nothing, and its pane keeps its notice with Close instead.
 */
function isGone(session: PaneSession): boolean {
  return arrived(session) === "gone" || (currentThreadTabs(session.thread).length > 0 && !tabFor(session))
}

/** Whether `session` can be shown yet; false once it is known to be gone. */
function arrived(session: PaneSession): boolean | "gone" {
  if (tabFor(session)) return true
  return threadsStore.get().loaded && threadGroupsStore.get().groups[session.thread] ? "gone" : false
}

/**
 * How long a pane the window showed before its reload waits for its Session once the Thread list has loaded. One
 * whose Thread the list and groups never name (a group the window made itself, a Session from another host) never
 * arrives and is never known gone: it waited for the window's life, and the layout was never saved again meanwhile.
 */
const RESTORE_WAIT_MS = 10_000

function keepPaneLayout(waitMs: number): () => void {
  let { focused, resting } = savedLayout()
  let written = focused || resting ? JSON.stringify({ focused, resting }) : ""
  // Past the wait, what hasn't come back is let go, and the layout is saved as it stands from then on.
  let giveUp: ReturnType<typeof setTimeout> | undefined
  const waitFor = () => {
    if (giveUp || !(focused || resting) || !threadsStore.get().loaded) return
    giveUp = setTimeout(() => {
      focused = undefined
      resting = undefined
      save()
    }, waitMs)
  }
  // The window putting back what it showed is its own doing (`asWindow`), so a conversation it holds for its listing
  // (`open-when-listed.ts`) still opens. The focused Thread is read after a wait, past any scope, so it gives way to a
  // held open instead, as to anything opened first: that open is what the focused pane shows next.
  const restore = () => asWindow(() => {
    // Anything you open first wins over what the window showed before.
    if (focused && (onScreenSession() || acpStore.get().activeKey || threadsStore.get().opening || heldOpen())) focused = undefined
    if (resting && viewerStore.get().panes.length > 1) resting = undefined
    if (focused) {
      const state = arrived(focused)
      const tab = state === true ? tabFor(focused) : undefined
      if (state === "gone") focused = undefined
      if (tab) {
        focused = undefined
        openSessionTab(WINDOW, tab)
      }
    }
    if (resting) {
      const state = arrived(resting.session)
      if (state === "gone") resting = undefined
      if (state !== true || !resting) return
      const { session, split, first } = resting
      resting = undefined
      if (same(onScreenSession(), session)) return
      const [only] = viewerStore.get().panes
      const added = viewer.openAgentPane(WINDOW, split === "right" ? (first ? "left" : "right") : first ? "up" : "down", session)
      if (added && only) bindAndOpen({ [only.id]: undefined, [added]: session }, only.id, WINDOW)
    }
  })
  // Recomputed only when what's on screen or the panes change, never per token.
  let seen = ""
  let seenViewer: ViewerState | undefined
  const save = () => {
    if (focused || resting) return
    const threads = threadsStore.get()
    const signature = `${threads.opening?.ref.path ?? threads.viewing?.ref.path ?? ""}\n${acpStore.get().activeKey ?? ""}\n${threadGroupsStore.get().open ?? ""}`
    const state = viewerStore.get()
    if (signature === seen && state === seenViewer) return
    seen = signature
    seenViewer = state
    const layout = layoutOf(state)
    const next = layout.focused || layout.resting ? JSON.stringify(layout) : ""
    if (next === written) return
    written = next
    if (next) globalThis.sessionStorage?.setItem(LAYOUT_KEY, next)
    else globalThis.sessionStorage?.removeItem(LAYOUT_KEY)
  }
  const update = () => {
    restore()
    save()
    waitFor()
  }
  const stops = [viewerStore, threadsStore, threadGroupsStore, acpStore].map((store) => store.subscribe(update))
  restore()
  waitFor()
  return () => {
    for (const stop of stops) stop()
    clearTimeout(giveUp)
  }
}

/** A transcript for a pane without focus: the last read now, a fresh one when its record changes. */
function usePaneThread(ref: ThreadRef | undefined): ViewedThread | null {
  const path = ref?.path
  const version = ref ? `${ref.path}\n${ref.revision ?? ""}\n${ref.bytes ?? ""}\n${ref.updatedAt}` : ""
  const read = useRememberedThreads(state => path ? state.views.get(path) ?? null : null)
  useEffect(() => {
    if (!path) return
    readThreadForPane(path)
      .catch(() => {})
  }, [path, version])
  if (!path) return null
  return read
}

/** What a pane's chat reads: null for the active conversation, else its bound Session. */
export function usePaneScope(session: PaneSession | undefined): ConversationScope | null {
  const tabs = useThreadTabs(session ? { thread: session.thread, session: session.tab } : {})
  const tab = session ? tabs.find((candidate) => candidate.id === session.tab) : undefined
  const liveKey = tab?.kind === "session" ? tab.presence?.key : undefined
  const projected = useAcp((state) => (liveKey ? Boolean(state.conversations[liveKey]?.projection) : false))
  const ref = tab?.kind === "session" && !liveKey ? tab.ref : undefined
  const thread = usePaneThread(ref)
  useEffect(() => {
    if (liveKey && !projected) void hydrateLive(liveKey, true, false, false, "pane")
  }, [liveKey, projected])
  const draftTitle = tab?.kind === "draft" ? tab.draft.title : undefined
  const bound = Boolean(session)
  // The tab's kind, not the tab: its presence changes as the agent works, and
  // a new scope object re-renders the whole transcript under it.
  const tabKind = tab?.kind
  return useMemo((): ConversationScope | null => {
    if (!bound) return null
    if (!tabKind) return { kind: "missing" }
    if (tabKind === "draft") return { kind: "draft", title: draftTitle }
    if (liveKey) return { kind: "live", key: liveKey }
    if (ref) return { kind: "history", ref, thread }
    return { kind: "missing" }
  }, [bound, tabKind, draftTitle, liveKey, ref, thread])
}
