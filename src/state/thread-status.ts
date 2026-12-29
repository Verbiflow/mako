import { toast } from "sonner"
import { acpForThread, acpStore, conversationWork, type AcpState } from "@/state/acp-state"
import type { ThreadRef, ThreadRunState } from "@/lib/types"
import { harnessLabel } from "@/lib/harness-label"
import { notificationName } from "@/state/notification-title"
import {
  noteOutcome,
  retireSubject,
  subjectId,
  subjectWorkspace,
  type NotificationSubject,
} from "@/state/notifications"
import type { AttentionByPath, ThreadsState } from "@/state/thread-state"
import { threadsStore } from "@/state/thread-store"
import { noteRead, noteReads, type ReadEntry } from "@/state/inbox-read"
import { agentAskDetail } from "@/state/agent-asks"
import { noteRunDropped } from "@/state/native-run-dropped"
import { finAskLine } from "@/state/fin-asks"

export type ThreadStatus =
  | { kind: "idle" }
  | { kind: "working"; since: number; detail?: string }
  /** The turn ended; the provider still runs `count` things it will wake on. */
  | { kind: "background"; count: number }
  | { kind: "needs-permission"; since: number; detail?: string }
  | { kind: "failed"; at: number; detail?: string }
  | { kind: "review"; at: number; unread: boolean }
  | { kind: "observed" }
  | { kind: "external-open"; app: string }
  | { kind: "external-active"; app?: string }

const IDLE_STATUS: ThreadStatus = { kind: "idle" }
const OBSERVED_STATUS: ThreadStatus = { kind: "observed" }
const EXTERNAL_ACTIVE_STATUS: ThreadStatus = { kind: "external-active" }

/**
 * Field-wise equality for a selector: `threadStatus` allocates for most
 * kinds, and a row that compares by identity re-renders on every catalog
 * event of every other thread.
 */
export function sameThreadStatus(left: ThreadStatus, right: ThreadStatus): boolean {
  if (left === right) return true
  if (left.kind !== right.kind) return false
  switch (left.kind) {
    case "idle":
    case "observed":
      return true
    case "working":
    case "needs-permission":
      return (
        right.kind === left.kind &&
        left.since === right.since &&
        left.detail === right.detail
      )
    case "failed":
      return right.kind === "failed" && left.at === right.at && left.detail === right.detail
    case "review":
      return right.kind === "review" && left.at === right.at && left.unread === right.unread
    case "external-open":
      return right.kind === "external-open" && left.app === right.app
    case "external-active":
      return right.kind === "external-active" && left.app === right.app
    case "background":
      return right.kind === "background" && left.count === right.count
  }
}

export function threadStatusPriority(status: ThreadStatus): number {
  switch (status.kind) {
    case "needs-permission":
      return 5
    case "failed":
      return 4
    case "review":
      return status.unread ? 3 : 0
    case "working":
    case "background":
      return 2
    case "observed":
    case "external-active":
      return 1
    case "external-open":
    case "idle":
      return 0
  }
}

export function threadStatus(
  ref: ThreadRef,
  state: ThreadsState = threadsStore.get()
): ThreadStatus {
  const acpState = acpStore.get()
  const owned = acpForThread(acpState, ref)
  const attention = state.attention[owned?.threadPath ?? ref.path]
  if (owned?.kind === "live" && owned.session.connection === "connected") {
    if (owned.permission)
      return { kind: "needs-permission", since: owned.updatedAt, detail: owned.permission.title }
    // A Fin asking the person: its Apex's Thread needs them, as an ask of its own would, while the Apex works on.
    const finAsk = finAskLine(acpState, owned)
    if (finAsk) return { kind: "needs-permission", since: owned.updatedAt, detail: finAsk }
    // What its agent asked through Mako's tools, while it works on.
    const agentAsk = agentAskDetail(owned)
    if (agentAsk) return { kind: "needs-permission", since: owned.updatedAt, detail: agentAsk }
    // Not read into this window yet: what it asked, as its listing line says it.
    if (!owned.hydrated && owned.waitingOn) return { kind: "needs-permission", since: owned.updatedAt, detail: owned.waitingOn }
    if (owned.session.status === "running" || owned.session.status === "starting")
      return state.working[owned.threadPath ?? ref.path] ?? { kind: "working", since: owned.createdAt }
    // A failure is an outcome you acknowledge by opening the thread, exactly
    // like an unread answer; it is recorded as attention when the session
    // fails (`syncThreadStatus`) and cleared by `markThreadReviewed`. It was
    // once read from the session's own status, which stays `failed` until the
    // next prompt, so a row and its folder's chip wore the red mark for as
    // long as the session existed, whatever you did.
    // A session paused on a sign-out is recorded as needing you, the same way.
    if (attention?.kind === "failed" || attention?.kind === "needs-permission") return attention
    // Work the provider still runs outranks the answer it gave before it:
    // the thread is not done, and the answer is read when the work settles.
    const work = conversationWork(acpState, owned)
    if (work) return { kind: "background", count: work.count }
    return attention?.kind === "review" ? attention : IDLE_STATUS
  }
  if (attention?.kind === "needs-permission") return attention
  // Another device's conversation waiting on a person there: it needs them here too, saying what for.
  if (owned?.kind === "live" && owned.waitingOn)
    return { kind: "needs-permission", since: owned.updatedAt, detail: owned.waitingOn }
  const working = state.working[ref.path]
  if (working) return working
  const external = state.externalActivity[ref.path]
  if (external?.status === "needs-input")
    return {
      kind: "needs-permission",
      since: external.since,
      detail: external.detail,
    }
  // A turn another Mako host runs is named by its holder; a process the
  // probe saw is "another app" until the provider says more.
  if (external?.status === "active")
    return ref.heldBy ? { kind: "working", since: external.since } : EXTERNAL_ACTIVE_STATUS
  if (ref.active === true && !external)
    return ref.heldBy ? { kind: "working", since: 0 } : EXTERNAL_ACTIVE_STATUS
  if (attention) return attention
  // A warm agent in another Mako host is still this app. Only external
  // applications get the hollow open-elsewhere ring.
  if (ref.heldBy) return IDLE_STATUS
  if (external?.status === "open") return { kind: "external-open", app: external.provider }
  if (ref.locked) return { kind: "external-open", app: ref.harness }
  if (ref.active === false) return IDLE_STATUS
  return state.observed[ref.path] ? OBSERVED_STATUS : IDLE_STATUS
}

/**
 * Whether `threadStatus` says idle of `ref` without reading it further: nothing marks it (working, asking, seen moving,
 * active in another app, open there) and no conversation reads it. Most of a person's Threads rest so, and the rail
 * asks of every one on each change.
 */
export function restsIdle(ref: ThreadRef, state: ThreadsState): boolean {
  const { path } = ref
  return !state.attention[path] && !state.working[path] && !state.externalActivity[path] && !state.observed[path] &&
    ref.active === undefined && !ref.locked && !acpForThread(acpStore.get(), ref)
}

/**
 * The facts `threadStatus` reads from the live store, as one string. A row's status selector subscribes to the
 * Threads store; a row that also subscribes to this repaints when its live conversation's state, approval, Fin asks
 * or background work move (a Fin answered elsewhere, its last one going idle) and not on every streamed token.
 */
export function threadLiveKey(state: AcpState, ref: ThreadRef): string {
  const owned = acpForThread(state, ref)
  if (!owned) return ""
  if (owned.kind !== "live") return owned.kind
  return [
    owned.session.connection,
    owned.session.status,
    owned.permission?.id ?? "",
    finAskLine(state, owned) ?? "",
    agentAskDetail(owned) ?? "",
    owned.waitingOn ?? "",
    conversationWork(state, owned)?.count ?? 0,
  ].join("|")
}

export const OBSERVED_IDLE_MS = 60_000
const observedTimers = new Map<string, ReturnType<typeof setTimeout>>()

export function clearObserved(path: string) {
  const timer = observedTimers.get(path)
  if (timer) clearTimeout(timer)
  observedTimers.delete(path)
  if (!threadsStore.get().observed[path]) return
  const observed = { ...threadsStore.get().observed }
  delete observed[path]
  threadsStore.set({ observed })
}

/**
 * `markObserved` (`seen`) or `clearObserved` for a caller that writes the store itself, with what else changed: the
 * path's timer moves now, and the `observed` to set comes back, or undefined when it stands as it is.
 */
export function observedAfter(path: string, seen: boolean): ThreadsState["observed"] | undefined {
  const { observed, working } = threadsStore.get()
  if (seen && working[path]) return undefined
  const held = observedTimers.get(path)
  if (held) clearTimeout(held)
  observedTimers.delete(path)
  if (seen) observedTimers.set(path, setTimeout(() => clearObserved(path), OBSERVED_IDLE_MS))
  if (Boolean(observed[path]) === seen) return undefined
  const next = { ...observed }
  if (seen) next[path] = true
  else delete next[path]
  return next
}

export function markObserved(path: string, duration = OBSERVED_IDLE_MS) {
  if (threadsStore.get().working[path]) return
  if (!threadsStore.get().observed[path]) {
    threadsStore.set({
      observed: { ...threadsStore.get().observed, [path]: true },
    })
  }
  const held = observedTimers.get(path)
  if (held) clearTimeout(held)
  observedTimers.delete(path)
  observedTimers.set(
    path,
    setTimeout(() => clearObserved(path), Math.max(1, duration))
  )
}

export function recentThreadActivityDuration(
  ref: ThreadRef,
  now = Date.now()
): number | null {
  if (ref.active !== undefined || ref.locked || ref.heldBy || !ref.updatedAt) return null
  const elapsed = now - Date.parse(ref.updatedAt)
  return Number.isFinite(elapsed) && elapsed >= 0 && elapsed < OBSERVED_IDLE_MS
    ? OBSERVED_IDLE_MS - elapsed
    : null
}

export function seedRecentThreadActivity(
  refs: ThreadRef[],
  now = Date.now()
): void {
  for (const ref of refs) {
    const duration = recentThreadActivityDuration(ref, now)
    if (duration !== null) markObserved(ref.path, duration)
  }
}

export function activeThreadRefs(
  refs: ThreadRef[],
  state: ThreadsState = threadsStore.get()
): ThreadRef[] {
  return refs
    .filter((ref) => {
      const status = threadStatus(ref, state)
      return (
        status.kind === "working" ||
        status.kind === "needs-permission" ||
        status.kind === "external-active"
      )
    })
    .sort((left, right) => {
      const priority =
        threadStatusPriority(threadStatus(right, state)) -
        threadStatusPriority(threadStatus(left, state))
      return (
        priority || (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "")
      )
    })
}

/** A native run started, finished, or failed, on any thread. */
export function setThreadRunning(path: string, active: boolean) {
  const current = threadsStore.get().working[path]
  if (Boolean(current) === active) return
  if (active) clearObserved(path)
  const working = { ...threadsStore.get().working }
  if (active) working[path] = { kind: "working", since: Date.now() }
  else delete working[path]
  threadsStore.set({ working })
}

export function setThreadWorkDetail(path: string, detail?: string) {
  const current = threadsStore.get().working[path]
  if (!current || current.detail === detail) return
  threadsStore.set({
    working: {
      ...threadsStore.get().working,
      [path]: { ...current, detail },
    },
  })
}

export function setThreadAttention(
  path: string,
  attention: AttentionByPath[string] | null
) {
  const current = threadsStore.get().attention[path]
  if (!current && !attention) return
  const next = { ...threadsStore.get().attention }
  if (attention) next[path] = attention
  else delete next[path]
  threadsStore.set({ attention: next })
}

/**
 * Opening a thread is how you acknowledge what it has to tell you: an
 * unread answer and a failure both stand down. A pending permission does
 * not; that waits for an answer, not a look.
 */
export function markThreadReviewed(path: string) {
  const attention = threadsStore.get().attention[path]
  if (attention?.kind !== "review" && attention?.kind !== "failed") return
  // A read the Inbox keeps under "Read today"; an answer whose unread mark was already off was read before.
  if (attention.kind === "failed" || attention.unread) noteRead({ path, kind: attention.kind, at: attention.at, ...(attention.kind === "failed" && attention.detail && { detail: attention.detail }) })
  setThreadAttention(path, null)
}

/** Settle a batch in one store update. A later answer or permission still waits for the person. */
export function markInboxRead(rows: readonly { key: string; kind: "review" | "failed"; at: number }[]) {
  const attention = { ...threadsStore.get().attention }
  const entries: Omit<ReadEntry, "readAt">[] = []
  const completed: string[] = []
  for (const { key, kind, at } of rows) {
    if (!key.startsWith("read:")) continue
    const path = key.slice(5)
    const item = attention[path]
    if (item?.kind !== kind || item.at !== at || (item.kind === "review" && !item.unread)) continue
    entries.push({ path, kind, at, ...(item.kind === "failed" && item.detail && { detail: item.detail }) })
    delete attention[path]
    completed.push(key)
  }
  if (entries.length) {
    noteReads(entries)
    threadsStore.set({ attention })
  }
  return completed
}

/** A native thread's notification identity, named the way the rail names it. */
export function threadSubject(
  path: string,
  harness: string,
  ref: ThreadRef | undefined = threadsStore.get().threads.find((entry) => entry.path === path)
): NotificationSubject {
  return {
    id: subjectId({ kind: "thread", path }),
    target: { kind: "thread", path },
    ...notificationName(ref ?? { harness, path }),
    agent: harnessLabel(harness),
    workspace: subjectWorkspace(ref?.cwd),
  }
}

/** The last run status seen per thread, so a repeated event is not a second outcome. */
const lastRunStatus = new Map<string, ThreadRunState["status"]>()

export function applyThreadRun(run: ThreadRunState) {
  noteRunDropped(run)
  const { viewing, nativeRequests } = threadsStore.get()
  const queue = nativeRequests.some(
    (request) => request.input.path === run.path && request.status === "queued"
  )
  const previousRun = lastRunStatus.get(run.path)
  lastRunStatus.set(run.path, run.status)
  if (previousRun !== run.status) {
    const subject = threadSubject(run.path, run.harness)
    if (run.status === "running") retireSubject(subject.id)
    else if (run.status === "done" && !queue)
      noteOutcome({ kind: "finished", subject, marker: `run:${Date.now()}` })
    else if (run.status === "failed")
      noteOutcome({ kind: "failed", subject, marker: `run:${Date.now()}`, detail: run.error })
  }
  setThreadRunning(run.path, run.status === "running")
  if (run.status === "running") setThreadAttention(run.path, null)
  else if (run.status === "done" && !queue)
    setThreadAttention(
      run.path,
      viewing?.ref.path === run.path
        ? null
        : { kind: "review", at: Date.now(), unread: true }
    )
  else if (run.status === "failed")
    setThreadAttention(
      run.path,
      viewing?.ref.path === run.path
        ? null
        : { kind: "failed", at: Date.now(), detail: run.error }
    )
  else setThreadAttention(run.path, null)
  if (viewing && viewing.ref.path === run.path) threadsStore.set({ run })
  if (run.status === "failed" && run.error) toast.error(run.error)
}
