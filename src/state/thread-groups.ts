import { z } from "zod"
import type { ThreadGroup, ThreadGroupChange } from "@mako/host/contracts/thread-groups"
import { carryDrafts, type ThreadSplit } from "@mako/host/contracts/thread-splits"
import { getMako, hasBridge } from "@/lib/bridge"
import { readAttachmentDrafts, readDraftStorage, writeDraftStorage } from "@/lib/draft-persistence"
import { draftsStore } from "@/state/drafts"
import { acpStore } from "@/state/acp-state"
import { createHook, createStore } from "@/state/store"

/**
 * A draft started from a Thread's `+` (`docs/one-conversation.md`): on a plain Thread, a new Thread in its place; on an
 * Apex, a new conversation of it. Nothing is made until the first send. A Thread has at most one, and it stays while it
 * holds unsent text.
 */
export interface SessionDraft {
  /** The operation ID that creates the tab's Session. */
  id: string
  thread: string
  cwd: string
  /** The Thread's title when the tab opened, for the empty tab's receipt. */
  title: string
  /** The Session created for the tab, once a send has asked for it. */
  session?: string
  /** The Thread that Session is in, when it isn't `thread`: a plain Thread's `+` makes a new Thread beside it. */
  placed?: string
  /** The agent picked in the tab, when one was. */
  harness?: string
  /** Where its text is kept, when it came from a Thread that joined this one. */
  key?: string
  /**
   * The access (and plan) mode the Thread it was opened beside ran under, for that Thread's harness: a send with that
   * harness starts there, not at the default for new conversations. A pick in the tab's picker replaces it.
   */
  access?: { harness: string; mode: string }
}

const SessionDraftSchema = z.object({
  id: z.string().uuid(),
  thread: z.string().uuid(),
  cwd: z.string(),
  title: z.string(),
  session: z.string().uuid().optional(),
  placed: z.string().uuid().optional(),
  harness: z.string().optional(),
  key: z.string().optional(),
  access: z.object({ harness: z.string(), mode: z.string() }).optional(),
})

interface ThreadGroupsState {
  /** Threads with two or more Sessions, by Thread ID. */
  groups: Readonly<Record<string, ThreadGroup>>
  /** The Thread of every Session in `groups`. */
  threadOf: Readonly<Record<string, string>>
  /** The Session you last had on screen in each Thread. */
  lastViewed: Readonly<Record<string, string>>
  /** Each Thread's new tab, by Thread ID. */
  drafts: Readonly<Record<string, SessionDraft>>
  /** The Thread whose new tab is on screen. */
  open: string | null
}

/** Where the composer keeps a Thread's new-tab text; one per Thread, so it outlives the tab. */
export function sessionDraftKey(draft: SessionDraft | null | undefined): string | undefined {
  return draft ? (draft.key ?? `thread-session:${draft.thread}`) : undefined
}

export function draftHasContent(draft: SessionDraft): boolean {
  const key = draft.key ?? `thread-session:${draft.thread}`
  const saved = draftsStore.get().drafts.find((entry) => entry.key === key)
  return Boolean(saved?.text.trim() || saved?.plans?.length || readAttachmentDrafts()[key]?.length)
}

const STORAGE_KEY = "mako.thread-session-drafts.v1"

function restoredDrafts(): Record<string, SessionDraft> {
  const raw = readDraftStorage(STORAGE_KEY)
  if (!raw) return {}
  try {
    const drafts = z.array(SessionDraftSchema).parse(JSON.parse(raw))
    return Object.fromEntries(drafts.filter(draftHasContent).map((draft) => [draft.thread, draft]))
  } catch {
    return {}
  }
}

export const threadGroupsStore = createStore<ThreadGroupsState>({ groups: {}, threadOf: {}, lastViewed: {}, drafts: restoredDrafts(), open: null })
export const useThreadGroups = createHook(threadGroupsStore)

let savedDrafts = threadGroupsStore.get().drafts
threadGroupsStore.subscribe(() => {
  const { drafts } = threadGroupsStore.get()
  if (drafts === savedDrafts) return
  savedDrafts = drafts
  writeDraftStorage(STORAGE_KEY, JSON.stringify(Object.values(drafts)))
})

export function openSessionDraft(state: ThreadGroupsState): SessionDraft | null {
  return state.open === null ? null : (state.drafts[state.open] ?? null)
}

export function putSessionDraft(draft: SessionDraft, open: boolean): void {
  threadGroupsStore.set((state) => {
    const patch: Partial<ThreadGroupsState> = { drafts: { ...state.drafts, [draft.thread]: draft } }
    if (open) patch.open = draft.thread
    return patch
  })
}

/** Drop a Thread's new tab. Its text stays under the Thread's key for the next one. */
export function discardSessionDraft(thread: string): void {
  threadGroupsStore.set((state) => {
    if (!state.drafts[thread]) return {}
    const drafts = { ...state.drafts }
    delete drafts[thread]
    return { drafts, open: state.open === thread ? null : state.open }
  })
}

/** Something else took the screen: an empty new tab goes, one with text stays. */
export function leaveSessionDraft(): void {
  const draft = openSessionDraft(threadGroupsStore.get())
  if (!draft) return
  if (draftHasContent(draft)) threadGroupsStore.set({ open: null })
  else discardSessionDraft(draft.thread)
}

/** The agent picked while a new tab is on screen belongs to that tab. */
export function rememberDraftHarness(harness: string): void {
  const draft = openSessionDraft(threadGroupsStore.get())
  if (draft && draft.harness !== harness) putSessionDraft({ ...draft, harness }, false)
}

function indexSessions(groups: Readonly<Record<string, ThreadGroup>>) {
  return Object.fromEntries(Object.values(groups).flatMap((group) => group.sessions.map((session) => [session.id, group.id])))
}

/** A row's Thread: the group this window heard of, else the one stamped when it was listed. */
export function rowThread(row: { threadId?: string; sessionId?: string }, threadOf: Readonly<Record<string, string>>): string | undefined {
  return (row.sessionId === undefined ? undefined : threadOf[row.sessionId]) ?? row.threadId
}

/** When a row's Session started, as a conversation (`createdAt`) or a catalog row (`startedAt`) says: a Thread's Sessions its group doesn't name go oldest first. */
export function rowStarted(row: { createdAt?: number; startedAt?: string }): number {
  const created = row.createdAt ?? undefined
  if (created !== undefined) return Number.isFinite(created) ? created : Number.MAX_SAFE_INTEGER
  // A catalog row's start is read from its text once: the rail orders every row by it on each change.
  let started = catalogStarts.get(row)
  if (started === undefined) {
    const at = row.startedAt === undefined ? Number.NaN : Date.parse(row.startedAt)
    started = Number.isFinite(at) ? at : Number.MAX_SAFE_INTEGER
    catalogStarts.set(row, started)
  }
  return started
}

const catalogStarts = new WeakMap<object, number>()

function withChange(groups: Readonly<Record<string, ThreadGroup>>, change: ThreadGroupChange) {
  const next = { ...groups }
  delete next[change.thread]
  if (change.group) next[change.group.id] = change.group
  return next
}

// Changes that arrive while a full read is in flight win over it: the read
// may have been answered before they happened.
const loads = new Set<ThreadGroupChange[]>()

export function applyThreadGroupChange(change: ThreadGroupChange): void {
  for (const arrived of loads) arrived.push(change)
  threadGroupsStore.set((state) => {
    const groups = withChange(state.groups, change)
    return { groups, threadOf: indexSessions(groups) }
  })
  orderSessions()
}

/** Each group's Sessions in order, where the conversations' selectors read them (`AcpState.threadSessions`). */
function orderSessions(): void {
  const { groups } = threadGroupsStore.get()
  acpStore.set({ threadSessions: Object.fromEntries(Object.values(groups).map((group) => [group.id, group.sessions.map((session) => session.id)])) })
}

export async function loadThreadGroups(): Promise<void> {
  if (!hasBridge()) return
  const arrived: ThreadGroupChange[] = []
  loads.add(arrived)
  try {
    const list = await getMako().threadGroups()
    let groups: Record<string, ThreadGroup> = Object.fromEntries(list.map((group) => [group.id, group]))
    for (const change of arrived) groups = withChange(groups, change)
    threadGroupsStore.set({ groups, threadOf: indexSessions(groups) })
    orderSessions()
  } finally {
    loads.delete(arrived)
  }
  if (!splitsRead) {
    splitsRead = true
    if (Object.values(threadGroupsStore.get().drafts).some((draft) => draft.session !== undefined))
      carrySplitDrafts(await getMako().threadSplits().catch((): ThreadSplit[] => []))
  }
}

/** Whether this window has carried its new-tab drafts over the split once (`carrySplitDrafts`). */
let splitsRead = false

/**
 * A new-tab draft kept from before the split, whose send already named its Session, goes to the Thread the split made
 * of that Session, keeping its text's key (`carryDrafts`); the tab on screen follows it. Running it again moves nothing.
 */
export function carrySplitDrafts(splits: readonly ThreadSplit[]): void {
  if (!splits.length) return
  const { drafts, open } = threadGroupsStore.get()
  const carried = carryDrafts(Object.values(drafts), splits)
  const moved = carried.find((draft) => open !== null && drafts[open]?.id === draft.id && draft.thread !== open)
  threadGroupsStore.set({ drafts: Object.fromEntries(carried.map((draft) => [draft.thread, draft])), ...(moved && { open: moved.thread }) })
}
