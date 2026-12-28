import { toast } from "sonner"
import { nativeThreadTarget, threadLifecycle } from "@/state/thread-lifecycle"
import { useEffect, useState } from "react"
import type { ThreadIndexAnswer, ThreadIndexHit, ThreadIndexPage, ThreadIndexQuery } from "@mako/host/contracts/thread-index"
import type { ThreadMatches } from "@/lib/types"
import { getMako, hasBridge } from "@/lib/bridge"
import { acp } from "@/state/acp"
import { inboxView } from "@/state/inbox-view"
import { search } from "@/state/search"
import { openThreadById } from "@/state/thread-sessions"
import { threads } from "@/state/threads"

/**
 * The host's Thread index (`docs/thread-index.md`), as the window's search surfaces ask it: the rail, the palette, ⌘⇧F
 * and @-mention. The window lists the newest Threads only; the index holds every one, so what's typed reaches a Thread
 * of any age. Answers for the same query are shared for a moment, so surfaces asking together ask once.
 */
const EMPTY: ThreadIndexAnswer = { hits: [], total: 0, ms: 0, complete: false }
/** How long a query's answer stands for another surface asking the same: the index is a few ms away anyway. */
const HELD_MS = 2_000
/** A pause while typing before the index is asked: a word typed is one search, not six. */
const TYPING_MS = 90

/** The shortest words the index is asked for. */
const MIN_CHARS = 2

const held = new Map<string, { at: number; answer: Promise<ThreadIndexAnswer> }>()

/** Threads matching `query.query`, best first; none, never an error, when the host can't say. */
export function searchThreadIndex(query: ThreadIndexQuery): Promise<ThreadIndexAnswer> {
  // One letter matches most of the index and every surface already lists what it would rank first.
  if (!hasBridge() || query.query.trim().length < MIN_CHARS) return Promise.resolve(EMPTY)
  const key = JSON.stringify(query)
  const kept = held.get(key)
  if (kept && Date.now() - kept.at < HELD_MS) return kept.answer
  const answer = getMako().threadIndexSearch(query).catch(() => EMPTY)
  held.set(key, { at: Date.now(), answer })
  if (held.size > 64) for (const [each, { at }] of held) if (Date.now() - at >= HELD_MS) held.delete(each)
  return answer
}

/** How Search names a conversation it found through the index, where it names one it read by its session file. */
const INDEXED = "thread-index:"

/** The index's hits as Search's conversations: each with the words that matched, opened as the index opens it. */
export function indexedThreadMatches(hits: readonly ThreadIndexHit[]): ThreadMatches[] {
  return hits.map((hit) => ({
    path: `${INDEXED}${hit.thread}`, title: hit.title ?? "Untitled Thread", cwd: hit.folder ?? hit.project ?? "",
    modified: new Date(hit.activityAt).toISOString(), lines: [{ role: "assistant", text: hit.snippet ?? hit.title ?? "" }], more: 0,
  }))
}

/** The Thread a Search row found through the index names, if it's one. */
export function indexedThreadOf(path: string): string | undefined {
  return path.startsWith(INDEXED) ? path.slice(INDEXED.length) : undefined
}

/** The index's answer for what's typed, once typing pauses; the last answer stands while the next is asked. */
export function useThreadIndexSearch(needle: string, options: Omit<ThreadIndexQuery, "query"> = {}): ThreadIndexAnswer {
  const [answer, setAnswer] = useState<{ needle: string; answer: ThreadIndexAnswer }>({ needle: "", answer: EMPTY })
  const { limit, offset, archived, topLevel } = options
  useEffect(() => {
    const query = needle.trim()
    if (!query) return
    let current = true
    const timer = setTimeout(() => {
      void searchThreadIndex({ query, ...limit !== undefined && { limit }, ...offset !== undefined && { offset }, ...archived && { archived }, ...topLevel !== undefined && { topLevel } })
        .then((found) => { if (current) setAnswer({ needle: query, answer: found }) })
    }, TYPING_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [needle, limit, offset, archived, topLevel])
  return needle.trim() ? answer.answer : EMPTY
}

/** The Threads older than `before` (the oldest the window lists), newest first, and how many there are. */
export function useOlderThreads(before: number | undefined, limit: number): ThreadIndexPage {
  const [older, setOlder] = useState<ThreadIndexPage>({ hits: [], total: 0 })
  useEffect(() => {
    if (!hasBridge() || before === undefined) return
    let current = true
    void getMako().threadIndexOlder({ before, limit }).then((found) => { if (current) setOlder(found) }).catch(() => undefined)
    return () => { current = false }
  }, [before, limit])
  return older
}

/**
 * Open a hit: as the window opens a Thread it lists, when it lists it; else by the row the host finds for it, which
 * reads its records back just in time if they went cold; else its journal's conversation; else, for another device's
 * Thread, its conversation there while the window still lists it, then Cloud history, where its saved copy is read.
 */
export async function openIndexedThread(hit: Pick<ThreadIndexHit, "thread">): Promise<boolean> {
  if (openThreadById(hit.thread)) return true
  if (!hasBridge()) return false
  // The person's open: the host's answer opens it only if they opened nothing else while it was looked up.
  const by = inboxView.pendingOpen()
  const found = await getMako().threadIndexOpen(hit.thread).catch(() => ({ kind: "missing" as const }))
  if (!by.mine()) return false
  if (found.kind === "ref") {
    await threads.view(by, found.ref)
    return true
  }
  if (found.kind === "conversation") return acp.open(by, found.conversation)
  if (found.kind === "remote") {
    if (found.conversation && acp.open(by, found.conversation)) return true
    search.history()
    return true
  }
  return false
}

/** A cold hit must be resolved by its owner before we know the Session to restore. */
export async function restoreIndexedSession(thread: string): Promise<void> {
  try {
    const found = await getMako().threadIndexOpen(thread)
    if (found.kind === "ref") await threadLifecycle.archive([nativeThreadTarget(found.ref)], false)
    else if (found.kind === "conversation") await threadLifecycle.archive([{ kind: "live", id: found.conversation }], false)
    else toast("Restore this Thread from Archived on the device that ran it.")
  } catch (error) {
    toast.error("Couldn’t restore this session", { description: error instanceof Error ? error.message : String(error) })
  }
}

/** The index pages before we remove hits already in the rail. A page of duplicates can still have a next page. */
export function indexPage<T extends { thread: string }>(answer: { hits: readonly T[]; total: number }, shown: ReadonlySet<string>, limit: number) {
  return { hits: answer.hits.filter(hit => !shown.has(hit.thread)), more: answer.total > limit }
}
