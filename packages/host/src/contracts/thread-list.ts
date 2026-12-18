import { keptByRecords } from "./thread-continuation.js"
import type { ThreadRef } from "@mako/sessions"

/** A verified retired record is different from a deletion or a provider archive. */
export function coldHistoryRow(ref: Pick<ThreadRef, "archived" | "copyOnly" | "nativeArchived"> & { cold?: true }) {
  return ref.cold === true && keptByRecords(ref) && !ref.nativeArchived
}

/** Rows the window's rail holds. Nobody scrolls ten years of history. */
export const THREAD_LIST_CAP = 600

type ListedRef = Pick<ThreadRef, "harness" | "nativeId" | "identity" | "archived" | "updatedAt" | "threadId" | "parent" | "nativeAgent">

/** Provider-owned safety work has native history, but is not a conversation to open or reply to. */
export function internalReviewSession(ref: Pick<ThreadRef, "nativeAgent">): boolean {
  return ref.nativeAgent?.kind === "internal-review"
}

/** A record path can be reused; a placed Session further distinguishes otherwise identical native refs. */
export function sameNativeSession(left: Pick<ThreadRef, "harness" | "nativeId" | "identity" | "sessionId">, right: Pick<ThreadRef, "harness" | "nativeId" | "identity" | "sessionId">): boolean {
  return left.harness === right.harness && left.nativeId === right.nativeId && left.identity === right.identity &&
    left.sessionId === right.sessionId
}

/**
 * Whether a session is a row of its own: a child's (`parent`) shows inside
 * its parent's Thread, never as a Thread. Provider internal reviews are
 * native history rather than person-facing conversations.
 */
export function listedAsThread(ref: Pick<ThreadRef, "parent" | "nativeAgent">): boolean {
  return ref.parent === undefined && !internalReviewSession(ref)
}

/**
 * The session a row is, wherever its record lives. A provider may say one
 * native id names two distinct stores (a Cursor session continued by the CLI
 * into chats/); those are two sessions.
 */
export function listedSession(ref: Pick<ThreadRef, "harness" | "nativeId" | "identity">): string {
  return `${ref.harness}:${ref.identity ?? ref.nativeId}`
}

/**
 * The rail's list: one row per session, newest first, capped. The host
 * answers a reload with it and the window applies it after every push, so a
 * reload never shows a different set of rows than the pushes built. A row
 * past the cap stays when a row within it shares its Thread: the cap counts
 * history, and a Thread is shown whole. A child's session is no row
 * (`listedAsThread`).
 */
export function threadList<Ref extends ListedRef>(list: readonly Ref[]): Ref[] {
  const byIdentity = new Map<string, Ref>()
  for (const ref of list) {
    if (!listedAsThread(ref)) continue
    const key = listedSession(ref)
    const held = byIdentity.get(key)
    if (
      !held ||
      (held.archived && !ref.archived) ||
      (Boolean(held.archived) === Boolean(ref.archived) &&
        (ref.updatedAt ?? "") > (held.updatedAt ?? ""))
    )
      byIdentity.set(key, ref)
  }
  const sorted = [...byIdentity.values()]
    .sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""))
  if (sorted.length <= THREAD_LIST_CAP) return sorted
  const kept = sorted.slice(0, THREAD_LIST_CAP)
  const threads = new Set(kept.flatMap((ref) => (ref.threadId ? [ref.threadId] : [])))
  return [...kept, ...sorted.slice(THREAD_LIST_CAP).filter((ref) => ref.threadId !== undefined && threads.has(ref.threadId))]
}

/**
 * `list` (newest first, as `threadList` leaves it) with `ref` in place of the row at `at`, or added when `at` is -1,
 * where sorting the list again would put it: among rows of its own time, where it stood, or last when it's new. One
 * row changes far more often than the list does, and each change copied and sorted every row to place it.
 */
export function withListedRef<Ref extends Pick<ThreadRef, "updatedAt">>(list: readonly Ref[], ref: Ref, at: number): Ref[] {
  const rest = at === -1 ? [...list] : [...list.slice(0, at), ...list.slice(at + 1)]
  const time = ref.updatedAt ?? ""
  let low = 0
  let high = rest.length
  while (low < high) {
    const middle = (low + high) >> 1
    const order = (rest[middle]!.updatedAt ?? "").localeCompare(time)
    if (order < 0 || (order === 0 && at !== -1 && middle >= at)) high = middle
    else low = middle + 1
  }
  rest.splice(low, 0, ref)
  return rest
}

/**
 * The Sessions of listed Threads that have no listed row: the host places
 * the rows past the cap only to find these, since the cap is cut before
 * rows are placed.
 */
export function unlistedThreadSessions(
  listed: readonly Pick<ThreadRef, "threadId" | "sessionId">[],
  groups: readonly { id: string; sessions: readonly { id: string }[] }[]
): Set<string> {
  const threads = new Set(listed.flatMap((ref) => (ref.threadId ? [ref.threadId] : [])))
  const shown = new Set(listed.flatMap((ref) => (ref.sessionId ? [ref.sessionId] : [])))
  const missing = new Set<string>()
  for (const group of groups) {
    if (!threads.has(group.id)) continue
    for (const session of group.sessions) if (!shown.has(session.id)) missing.add(session.id)
  }
  return missing
}
