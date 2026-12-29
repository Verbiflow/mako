import { marksNothing, type ThreadMarkChange, type ThreadMarkEntry, type WorkStatus } from "@mako/host/contracts/thread-marks"
import { announceAutomationInbox } from "@/state/notifications"
import { TidyNoticeGroup } from "@/state/tidy-notices"
import { toast } from "sonner"
import { getMako, hasBridge } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

/**
 * What the person marked each Thread with, as the host's Thread store keeps it (`contracts/thread-marks.ts`): its
 * workflow status and Mark as unread. A change shows at once and is the host's to keep; every window hears it as
 * `thread-marks`, and the person's other devices with the Sessions the host reports.
 */
export interface ThreadMarksState {
  byThread: Readonly<Record<string, ThreadMarkEntry>>
}

export const threadMarksStore = createStore<ThreadMarksState>({ byThread: {} })
export const useThreadMarks = createHook(threadMarksStore)

/** Changes told while the whole set is loading, applied over it once it arrives. */
let loading: { changes: ThreadMarkEntry[]; reports: ThreadMarkEntry[] } | undefined
const tidyNotices = new TidyNoticeGroup()

function sameMark(current: ThreadMarkEntry, entry: ThreadMarkEntry): boolean {
  return current.tidy?.id === entry.tidy?.id && current.doneRequest === entry.doneRequest && current.status === entry.status && current.statusAt === entry.statusAt && current.unreadAt === entry.unreadAt && current.by === entry.by
}

function merge(byThread: Readonly<Record<string, ThreadMarkEntry>>, entries: readonly ThreadMarkEntry[]): Readonly<Record<string, ThreadMarkEntry>> {
  let next: Record<string, ThreadMarkEntry> | undefined
  for (const entry of entries) {
    const current = (next ?? byThread)[entry.thread]
    if (marksNothing(entry)) {
      if (!current) continue
      next ??= { ...byThread }
      delete next[entry.thread]
      continue
    }
    if (current && sameMark(current, entry)) continue
    next ??= { ...byThread }
    next[entry.thread] = entry
  }
  return next ?? byThread
}

// Only the latest request may settle its optimistic mark, and only until the owner speaks.
interface PendingMarks {
  confirmed: ThreadMarkEntry
  requests: symbol[]
  firstReport?: ThreadMarkEntry
}
const pending = new Map<string, PendingMarks>()

export function applyThreadMarks(entries: readonly ThreadMarkEntry[]): void {
  for (const entry of entries) {
    const held = pending.get(entry.thread)
    if (held) held.firstReport = entry
    pending.delete(entry.thread)
  }
  showMarks(entries)
  if (loading) loading.reports.push(...entries)
  else announceReports(entries)
}

function announceReports(entries: readonly ThreadMarkEntry[]): void {
  const marker = tidyNotices.update(entries)
  if (marker) announceAutomationInbox("finished", marker)
}

function showMarks(entries: readonly ThreadMarkEntry[]): void {
  loading?.changes.push(...entries)
  threadMarksStore.set((state) => ({ byThread: merge(state.byThread, entries) }))
}

export async function loadThreadMarks(): Promise<void> {
  if (!hasBridge()) return
  const read = { changes: [], reports: [] }
  loading = read
  try {
    const all = await getMako().threadMarks()
    if (loading !== read) return
    // Only the snapshot is history. Owner reports can arrive between the read and its reply.
    tidyNotices.hydrate(all)
    threadMarksStore.set({ byThread: merge(merge({}, all), read.changes) })
  } finally {
    if (loading === read) {
      loading = undefined
      announceReports(read.reports)
    }
  }
}

function changed(entry: ThreadMarkEntry | undefined, thread: string, change: ThreadMarkChange, now: number): ThreadMarkEntry {
  const held = entry ?? { thread, status: null, statusAt: null, by: null, unreadAt: null }
  return {
    ...held,
    ...(change.status !== undefined && { status: change.status, statusAt: change.status === null ? null : now, by: change.status === null ? null : "person" }),
    ...(change.unread !== undefined && { unreadAt: change.unread ? now : null }),
  }
}

/** Marks each of `threads` with `change`: shown at once, put back if the host refuses. */
export async function markThreads(threads: readonly string[], change: ThreadMarkChange): Promise<void> {
  await writeMarks(threads, change, true)
}

/** Replaying a mark returns the owner's current value. A reply that differs from the first
 * broadcast may belong to another action, so never offer to undo it. */
export async function writeMarks(threads: readonly string[], change: ThreadMarkChange, notifyFailure: boolean): Promise<ThreadMarkEntry[]> {
  const ids = [...new Set(threads)]
  if (!ids.length) return []
  const before = threadMarksStore.get().byThread
  const now = Date.now()
  const optimistic = ids.map((thread) => changed(before[thread], thread, change, now))
  showMarks(optimistic)
  if (!hasBridge()) return optimistic
  const request = Symbol()
  const writes = ids.map(thread => {
    const held: PendingMarks = pending.get(thread) ?? {
      confirmed: before[thread] ?? { thread, status: null, statusAt: null, by: null, unreadAt: null },
      requests: [],
    }
    held.requests.push(request)
    pending.set(thread, held)
    return held
  })
  const results = await Promise.allSettled(ids.map((thread) => getMako().markThread(crypto.randomUUID(), thread, change.status === "done" ? { ...change, humanDone: true } : change)))
  const failed: PromiseRejectedResult[] = []
  const settled: ThreadMarkEntry[] = []
  for (const [index, result] of results.entries()) {
    const thread = ids[index]!
    const held = pending.get(thread)
    if (!held) continue
    const position = held.requests.indexOf(request)
    if (position < 0) continue
    if (result.status === "fulfilled") {
      // An acknowledged change supersedes all earlier requests, even if their replies arrive later.
      held.confirmed = result.value
      held.requests.splice(0, position + 1)
    } else {
      held.requests.splice(position, 1)
      if (!held.requests.length) failed.push(result)
    }
    if (!held.requests.length) settled.push(held.confirmed)
  }
  if (settled.length) applyThreadMarks(settled)
  const reason = failed[0]
  if (notifyFailure && reason) toast.error(failed.length === 1 ? "The thread kept its mark" : `${failed.length} threads kept their marks`, {
    description: reason.reason instanceof Error ? reason.reason.message : undefined,
  })
  return results.flatMap((result, index) => {
    if (result.status !== "fulfilled" || result.value.thread !== ids[index]) return []
    const first = writes[index]!.firstReport
    return first && !sameMark(first, result.value) ? [] : [result.value]
  })
}

export function markPending(thread: string): boolean {
  return pending.has(thread)
}

export function setWorkStatus(thread: string, status: WorkStatus | null): Promise<void> {
  return markThreads([thread], { status })
}

/** Opening a Thread reads it: a Mark as unread on it is dropped. */
export function readThreadMark(thread: string | undefined): void {
  if (thread && threadMarksStore.get().byThread[thread]?.unreadAt != null) void markThreads([thread], { unread: false })
}

export function markedUnread(thread: string | undefined): boolean {
  return thread !== undefined && threadMarksStore.get().byThread[thread]?.unreadAt != null
}

/** Split before paging, so Done never uses a visible slot. Keep the original order on both sides. */
export function splitDone<T>(rows: readonly T[], marks: ThreadMarksState["byThread"], threadOf: (row: T) => string | undefined) {
  const open: T[] = []
  const done: T[] = []
  for (const row of rows) {
    const thread = threadOf(row)
    if (thread && marks[thread]?.status === "done") done.push(row)
    else open.push(row)
  }
  return { open, done }
}
