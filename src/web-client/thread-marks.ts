import { useEffect } from "react"
import { toast } from "sonner"
import { markOwner, type ThreadMarkChange, type WorkStatus } from "@mako/host/contracts/thread-marks"
import { createHook, createStore } from "@/state/store"
import type { WebClient } from "./client"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { accountListStore } from "./account-list"
import { markSeen } from "./read-state"
import type { WebThread } from "./threads"

/**
 * A Thread's marks as this browser has asked its owner to set them: its Status and Mark as unread are the owner's to
 * keep (`mako:thread-mark`), and every device hears them on the Thread's rows. Until the rows say what was asked, the
 * list shows it as asked, so a choice shows at once; once they agree, or the ask fails, the rows speak again.
 */
interface AskedMarks {
  /** By Thread: the Status asked for (null: none), and when. */
  status: Readonly<Record<string, { status: WorkStatus | null; at: number; source?: ListedSession }>>
  /** By Thread: asked to read (false) or to read again (true). */
  unread: Readonly<Record<string, boolean>>
}

export const askedMarksStore = createStore<AskedMarks>({ status: {}, unread: {} })
export const useAskedMarks = createHook(askedMarksStore)

/** A Thread's marks as the list shows them: the rows' word, or what this browser asked while they don't say it yet. */
export interface ShownMarks {
  workStatus?: WorkStatus
  workStatusAt?: number
  markedUnread: boolean
}

export function shownMarks(thread: Pick<WebThread, "id" | "workStatus" | "workStatusAt" | "markedUnread">, asked: AskedMarks): ShownMarks {
  const status = asked.status[thread.id]
  const unread = asked.unread[thread.id]
  const shown: ShownMarks = { markedUnread: unread ?? thread.markedUnread === true }
  const workStatus = status ? status.status : thread.workStatus
  if (workStatus) {
    shown.workStatus = workStatus
    shown.workStatusAt = status ? status.at : (thread.workStatusAt ?? 0)
  }
  return shown
}

function forget(thread: string, which: "status" | "unread"): void {
  const asked = askedMarksStore.get()
  askedMarksStore.set({ ...asked, [which]: Object.fromEntries(Object.entries(asked[which]).filter(([id]) => id !== thread)) })
}

function ownerOf(thread: WebThread) {
  return thread.sessions.reduce<ListedSession | null | undefined>((held, session) => markOwner(held, session.row), undefined)
}

/** What was asked and the rows now say is theirs to say again: a change made elsewhere later shows as it is. */
export function settleAskedMarks(threads: readonly WebThread[]): void {
  const asked = askedMarksStore.get()
  if (!Object.keys(asked.status).length && !Object.keys(asked.unread).length) return
  const byId = new Map(threads.map((thread) => [thread.id, thread]))
  const status = Object.fromEntries(Object.entries(asked.status).filter(([id, entry]) => {
    const thread = byId.get(id)
    if (!thread || (thread.workStatus ?? null) === entry.status) return false
    // The account can coalesce Done and Reopen into one newer, clear report.
    return !entry.source || ownerOf(thread) === entry.source
  }))
  const unread = Object.fromEntries(Object.entries(asked.unread).filter(([id, value]) => byId.has(id) && (byId.get(id)!.markedUnread === true) !== value))
  if (Object.keys(status).length !== Object.keys(asked.status).length || Object.keys(unread).length !== Object.keys(asked.unread).length) askedMarksStore.set({ status, unread })
}

/** Whether the Thread's owner can be asked: its device is heard, and it isn't archived. */
export function canMark(thread: WebThread): boolean {
  return !thread.quietSince && !thread.archived && !!ownerOf(thread)
}

/**
 * Read: here at once, and on its owner for every device when it can be asked. The row menu's Mark as read and a
 * opening a row both settle the unread mark this way. A refusal
 * leaves this device's mark and says so.
 */
export async function markRead(client: WebClient, thread: WebThread): Promise<void> {
  markSeen(thread.id, thread.activityAt)
  if (!canMark(thread)) return
  try {
    await markOnOwner(client, thread, { unread: false })
  } catch (error) {
    toast.error("Not marked as read on its computer", { description: error instanceof Error ? error.message : String(error) })
  }
}

/** A Done swipe files the Thread and acknowledges the finished turn in the same owner operation. */
export async function markDone(client: WebClient, thread: WebThread): Promise<void> {
  try {
    await markOnOwner(client, thread, { status: "done", unread: false })
    markSeen(thread.id, thread.activityAt)
  } catch (error) {
    toast.error("The thread kept its status", { description: error instanceof Error ? error.message : String(error) })
  }
}

/**
 * Asks the Thread's owner to set its marks, through the Session the list opens it on (`mako:thread-mark`), showing it as
 * asked meanwhile. A refusal puts the rows' word back and is thrown.
 */
export async function markOnOwner(client: WebClient, thread: WebThread, change: ThreadMarkChange): Promise<void> {
  const source = ownerOf(thread)
  const account = accountListStore.get().accountId
  if (!source || thread.archived) throw new Error("Wait for this Thread’s computer to finish updating.")
  const asked = askedMarksStore.get()
  const entry = change.status !== undefined ? { status: change.status, at: Date.now(), source } : undefined
  askedMarksStore.set({
    status: entry ? { ...asked.status, [thread.id]: entry } : asked.status,
    unread: change.unread !== undefined ? { ...asked.unread, [thread.id]: change.unread } : asked.unread,
  })
  try {
    const conversations = await client.conversations()
    const list = accountListStore.get()
    const current = list.rows.filter(row => row.thread === thread.id).reduce<ListedSession | null | undefined>(markOwner, undefined)
    if (list.phase !== "live" || list.accountId !== account || current !== source)
      throw new Error("This Thread changed. Open it from the current list and try again.")
    await conversations.call(source.conversation, "mako:thread-mark", [crypto.randomUUID(), thread.id, change.status === "done" ? { ...change, humanDone: true } : change], source)
  } catch (error) {
    if (entry && askedMarksStore.get().status[thread.id] === entry) forget(thread.id, "status")
    if (change.unread !== undefined && askedMarksStore.get().unread[thread.id] === change.unread) forget(thread.id, "unread")
    throw error
  }
}

/**
 * The Thread on screen is read on every device: one the person marked to read again (here or elsewhere) has its owner
 * drop the mark, once, as it opens. Best effort: a Mac that's off keeps the mark until it's next opened while on.
 */
export function useReadOnOwnerWhenOpened(client: WebClient, thread: WebThread | undefined): void {
  const marked = useAskedMarks((state) => (thread ? shownMarks(thread, state).markedUnread : false))
  useEffect(() => {
    if (thread) readOnOwnerWhenOpened(client, thread, marked)
  }, [client, thread, marked])
}

/** The Thread on screen, `marked` to read again as the list shows it: its owner is asked to read it, once while its rows say the mark. */
export function readOnOwnerWhenOpened(client: WebClient, thread: WebThread, marked: boolean): void {
  // Its rows no longer say it: a later mark, from anywhere, is read as it opens again.
  if (!thread.markedUnread) triedRead.delete(thread.id)
  if (!marked || !canMark(thread) || triedRead.has(thread.id)) return
  triedRead.add(thread.id)
  markOnOwner(client, thread, { unread: false }).catch((error: Error) => console.warn("[mako] the Thread's Mark as unread wasn't cleared on its owner", error.message))
}

/** The Threads whose owner was asked to read them while their rows still say the mark: asked once each. */
const triedRead = new Set<string>()
