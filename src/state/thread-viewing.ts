import { getMako, hasBridge } from "@/lib/bridge"
import { readThreadMark } from "@/state/thread-marks"
import { rowThread, threadGroupsStore } from "@/state/thread-groups"
import { quietly } from "@/lib/quiet-retry"
import type { EntryOriginal } from "@mako/sessions/record-original"
import type { RecordRef } from "@mako/sessions/entries"
import type {
  Entry,
  Thread,
  ThreadPage,
  ThreadRef,
} from "@/lib/types"
import type {
  ThreadsState,
  ViewedThread,
  ViewedThreadEntry,
} from "@/state/thread-state"
import { markObserved, markThreadReviewed } from "@/state/thread-status"
import { nativeSessionRefs, threadsStore } from "@/state/thread-store"
import { closeThreadTab, openThreadTab } from "@/state/thread-tabs"
import { internalReviewSession, sameNativeSession } from "@mako/host/contracts/thread-list"
import { toast } from "sonner"
import { createHook, createStore } from "@/state/store"
import { nativeReadingSource, transcriptReaders } from "@/state/transcript-reading"
import { historyTurns, releaseEntries } from "@/state/transcript-residency"
import { entriesToMessages } from "@/lib/entry-messages"
import { toExchanges } from "@/lib/exchanges"
import { foldTools } from "@/lib/tools"
import { asWindow, WINDOW, type Origin } from "@/state/screen-origin"
import { nativeHistoryRevision } from "@mako/host/contracts/native-history"

/** The composer harness to give back when the viewer closes. */
let harnessBeforeViewing: string | null = null
let viewingGeneration = 0
/** The transcript the viewer last handed to the live conversation that owns it. */
let handedOff: string | null = null

/** Whether the live panel takes over a transcript the viewer was just showing, so it continues in place. */
export function viewerHandedOff(path: string | undefined): boolean {
  return path !== undefined && path === handedOff
}

/** The viewer gives way to the live panel, which continues the transcript it showed in place, as `by`'s change. */
export function leaveViewerForLive(by: Origin, harness: string) {
  viewingGeneration += 1
  harnessBeforeViewing = null
  handedOff = threadsStore.get().viewing?.ref.path ?? null
  by.apply(() => threadsStore.set({
    viewing: null,
    opening: null,

    run: null,
    composerHarness: harness,
  }))
  if (hasBridge()) void getMako().unfollowThread()
}

/**
 * Threads already read this run, so switching back is a paint, not a fetch.
 * Stale-while-revalidate: the cached conversation shows instantly and the
 * fresh read replaces it the moment it lands. Bounded; oldest falls out.
 */
const threadCache = new Map<string, ViewedThread>()
const threadCacheStore = createStore({ views: new Map<string, ViewedThread>() })
export const useRememberedThreads = createHook(threadCacheStore)
export const subscribeThreadCache = threadCacheStore.subscribe
const THREAD_CACHE_MAX = 16
const THREAD_CACHE_BYTES = 48 * 1024 * 1024

/** The most host pages one request for earlier history reads before it shows what it has. */
const EARLIER_PAGES_PER_LOAD = 4

const entryBytes = new WeakMap<ViewedThreadEntry, number>()
function estimatedThreadBytes(thread: ViewedThread): number {
  let bytes = 0
  for (const entry of thread.entries) {
    let size = entryBytes.get(entry)
    if (size === undefined) {
      size = JSON.stringify(entry).length * 2 + 256
      entryBytes.set(entry, size)
    }
    bytes += size
  }
  return bytes
}

export function viewedThread(thread: Thread): ViewedThread {
  return {
    ...thread,
    pageStart: 0,
    totalEntries: thread.entries.length,
    hasEarlier: false,
  }
}

function viewedPage(page: ThreadPage): ViewedThread {
  return {
    ref: page.ref,
    checkpoint: page.checkpoint,
    entries: page.entries,
    pageStart: page.start,
    totalEntries: page.total,
    hasEarlier: page.hasEarlier,
  }
}

export function rememberThread(thread: ViewedThread) {
  if (retireInternalReview(thread.ref)) return
  if (!nativeSessionRefs.readable(thread.ref)) return
  nativeSessionRefs.observe(thread.ref)
  if (threadCache.get(thread.ref.path) === thread) return
  threadCache.delete(thread.ref.path)
  threadCache.set(thread.ref.path, thread)
  let bytes = 0
  for (const cached of threadCache.values()) {
    bytes += estimatedThreadBytes(cached)
  }
  while (
    threadCache.size > 1 &&
    (threadCache.size > THREAD_CACHE_MAX || bytes > THREAD_CACHE_BYTES)
  ) {
    const protectedPaths = transcriptReaders.heldSources()
    const oldest = [...threadCache.keys()].find(path => path !== thread.ref.path && !protectedPaths.has(nativeReadingSource(path)))
    if (!oldest) break
    const removed = threadCache.get(oldest)
    threadCache.delete(oldest)
    if (removed) bytes -= estimatedThreadBytes(removed)
  }
  threadCacheStore.set({ views: new Map(threadCache) })
  if (threadsStore.get().viewing?.ref.path === thread.ref.path && threadsStore.get().viewing !== thread)
    threadsStore.set({ viewing: thread })
}

/** Every native pane reads this shared cache view; eviction cannot leave a
 * second full copy alive in a pane's component state. */
export function sweepThreadResidency(target = THREAD_CACHE_BYTES): void {
  let bytes = [...threadCache.values()].reduce((sum, thread) => sum + estimatedThreadBytes(thread), 0)
  if (bytes <= target) return
  for (const [path, thread] of threadCache) {
    if (bytes <= target || thread.preview || thread.loadingEarlier || threadsStore.get().working[path] ||
        (threadsStore.get().viewing?.ref.path === path && threadsStore.get().run?.status === "running")) continue
    const source = nativeReadingSource(path)
    const protectedTurns = transcriptReaders.protected(source)
    if (!protectedTurns) continue
    const releasedIds = new Set(thread.releasedTurns?.map(turn => turn.id))
    const exchanges = toExchanges(foldTools(entriesToMessages(thread.entries, { kind: "saved", start: thread.pageStart, provider: thread.ref.harness, path: thread.ref.path }).messages))
    const turns = historyTurns(exchanges, [], 0, thread.entries, thread.pageStart)
      .filter(turn => !releasedIds.has(turn.id) && !protectedTurns.has(turn.id) && !transcriptReaders.warm(source, turn.id) &&
        !thread.entries.slice(turn.base.start - thread.pageStart, turn.base.end - thread.pageStart).some(isOptimisticEcho))
      .sort((a, b) => transcriptReaders.usedAt(source, a.id) - transcriptReaders.usedAt(source, b.id))
    const released = []
    for (const turn of turns) {
      if (bytes <= target) break
      const part = thread.entries.slice(turn.base.start - thread.pageStart, turn.base.end - thread.pageStart)
      const next = releaseEntries(part, turn.base.start, [turn], "base")
      bytes -= estimatedThreadBytes({ ...thread, entries: part }) - estimatedThreadBytes({ ...thread, entries: next })
      released.push(turn)
    }
    if (!released.length) continue
    const entries = releaseEntries(thread.entries, thread.pageStart, released, "base")
    const next = { ...thread, entries, releasedTurns: [...(thread.releasedTurns ?? []), ...released],
      streamRevision: (thread.streamRevision ?? 0) + 1, streamReplaceFrom: 0 }
    if (threadsStore.get().viewing?.ref.path === path) threadsStore.set({ viewing: next })
    rememberThread(next)
  }
}

const turnReads = new Map<string, Promise<void>>()
export function loadReleasedThreadTurn(path: string, id: string): Promise<void> {
  const key = JSON.stringify([path, id])
  const held = turnReads.get(key)
  if (held) return held
  const work = (async () => {
    const thread = threadCache.get(path)
    const turn = thread?.releasedTurns?.find(item => item.id === id)
    if (!thread || !turn || !hasBridge()) return
    const release = transcriptReaders.protect(nativeReadingSource(path), id)
    const version = nativeSessionRefs.version(path)
    try {
      let before = turn.base.end
      let ref = thread.ref
      const entries: Entry[] = []
      while (before > turn.base.start) {
        const page = await getMako().pageThread(path, before)
        if (!page && nativeSessionRefs.version(path) !== version) return
        if (page) {
          if (!admitThreadPage(page, path, version)) return
          const canonical = pageRefForRead(ref, page.ref)
          if (!canonical) return
          ref = canonical
        }
        if (!page || page.start >= before || page.start + page.entries.length !== before ||
            nativeHistoryRevision(page) !== nativeHistoryRevision({ ...thread, total: thread.totalEntries })) {
          if (threadsStore.get().viewing?.ref.path === path) await recoverThreadReader(path)
          else {
            const fresh = await readThreadForPane(path)
            if (!fresh) throw new Error("This conversation could not refresh.")
          }
          return
        }
        entries.unshift(...page.entries.slice(Math.max(0, turn.base.start - page.start)))
        before = page.start
      }
      const current = threadCache.get(path)
      if (!current || current.releasedTurns?.find(item => item.id === id) !== turn ||
          nativeHistoryRevision({ ...current, total: current.totalEntries }) !==
          nativeHistoryRevision({ ...thread, total: thread.totalEntries })) return
      const restored = current.entries.slice()
      restored.splice(turn.base.start - current.pageStart, entries.length, ...entries)
      const next = { ...current, ref, entries: restored, releasedTurns: current.releasedTurns.filter(item => item !== turn),
        streamRevision: (current.streamRevision ?? 0) + 1, streamReplaceFrom: turn.base.start - current.pageStart }
      rememberThreadRead(next, version)
    } finally { release() }
  })().finally(() => turnReads.delete(key))
  turnReads.set(key, work)
  return work
}

/** The last read of a transcript, if this window still holds it. */
export function rememberedThread(path: string): ViewedThread | undefined {
  return threadCache.get(path)
}

/** Reconcile an old opened/cached row when its provider identifies internal safety work. */
export function retireInternalReview(ref: ThreadRef, notify = false): boolean {
  ref = nativeSessionRefs.classify(ref)
  if (!internalReviewSession(ref)) return false
  const paths = new Set([ref.path, ...nativeSessionRefs.pathsOf(ref)])
  for (const path of paths) nativeSessionRefs.observe({ ...ref, path })
  nativeSessionRefs.observe(ref)
  const matches = (candidate: ThreadRef | undefined) => candidate !== undefined && sameNativeSession(nativeSessionRefs.classify(candidate), ref)
  const cached = [...threadCache.values()]
  let evicted = false
  for (const entry of cached) if (matches(entry.ref)) {
    paths.add(entry.ref.path)
    evicted = threadCache.delete(entry.ref.path) || evicted
  }
  if (evicted) threadCacheStore.set({ views: new Map(threadCache) })
  const { viewing, opening } = threadsStore.get()
  const viewed = matches(viewing?.ref), asked = matches(opening?.ref)
  const shown = opening ? asked : viewed
  if (viewed && viewing) paths.add(viewing.ref.path)
  if (asked && opening) paths.add(opening.ref.path)
  for (const path of paths) {
    const other = [...cached.map(entry => entry.ref), viewing?.ref, opening?.ref].some(candidate => candidate?.path === path && !matches(candidate))
    if (nativeSessionRefs.owns({ ...ref, path }) && !other) closeThreadTab(path)
  }
  if (viewed || asked) {
    const otherView = viewing && !viewed, otherOpening = opening && !asked
    if (!otherView && !otherOpening) threadViewingActions.closeViewer(WINDOW)
    else {
      if (asked) viewingGeneration += 1
      threadsStore.set({ ...(viewed && { viewing: null }), ...(asked && { opening: null }), ...(asked && viewing && !viewed && { composerHarness: viewing.ref.harness }) })
    }
  }
  if (shown || notify) toast.info("This is an internal safety review, not a conversation. Your agent handles its result.")
  return true
}

/** A fresh read for a pane without focus, kept for the moment it takes focus. */
export function readThreadForPane(path: string): Promise<ViewedThread | null> {
  if (!hasBridge()) return Promise.resolve(null)
  const pending = windowReads.get(path)
  const version = nativeSessionRefs.version(path)
  if (pending && pending.version === version) {
    // A record-change notification arriving during a read must be observed
    // by a subsequent capture, even when both panes ask at once.
    pending.again = true
    return pending.promise
  }
  const read = { again: false, version, promise: Promise.resolve<ViewedThread | null>(null) }
  const release = transcriptReaders.protect(nativeReadingSource(path), "*")
  read.promise = (async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      read.again = false
      const captured = nativeSessionRefs.version(path)
      const held = threadCache.get(path)
      const page = await readThreadWindow(path, held?.pageStart ?? transcriptReaders.rememberedWindow(nativeReadingSource(path))?.base, captured)
      if (page && retireInternalReview(page.ref)) return null
      if (nativeSessionRefs.version(path) !== captured) return null
      // Streaming, paging, or a range reload published while this capture
      // was in flight. Its bytes are no longer entitled to replace that view.
      if (read.again || threadCache.get(path) !== held) continue
      if (!page) return null
      // A fresh read may discover a new worker at this path. Only the
      // unchanged capture can claim it; an overtaken read cannot.
      nativeSessionRefs.observe(page.ref)
      const arrived = new Set(page.entries.filter(entry => entry.type === "user").map(entry => entry.text))
      const echoes = held?.entries.filter(entry => isOptimisticEcho(entry) && entry.type === "user" && !arrived.has(entry.text)) ?? []
      const thread: ViewedThread = { ...viewedPage(page), entries: [...page.entries, ...echoes],
        streamRevision: (held?.streamRevision ?? 0) + 1, streamReplaceFrom: 0 }
      rememberThread(thread)
      return thread
    }
    throw new Error("The conversation kept changing while its history was refreshed. Try opening it again.")
  })().finally(() => {
    release()
    if (windowReads.get(path) === read) windowReads.delete(path)
  })
  windowReads.set(path, read)
  return read.promise
}
const windowReads = new Map<string, { again: boolean; version: ReturnType<typeof nativeSessionRefs.version>; promise: Promise<ViewedThread | null> }>()

/** Refresh the held reading window coherently. A fresh tail alone must not
 * discard the earlier pages a returning or unfocused pane still reads. */
function admitThreadPage(page: ThreadPage, path: string, version: ReturnType<typeof nativeSessionRefs.version>): boolean {
  return !retireInternalReview(page.ref) && nativeSessionRefs.version(path) === version
}

/** Within one unchanged capture, a complete page can supply a missing placement. Conflicting complete identities cannot fold. */
function pageRefForRead(ref: ThreadRef, page: ThreadRef): ThreadRef | null {
  if (ref.harness !== page.harness || ref.nativeId !== page.nativeId || ref.identity !== page.identity ||
      (ref.sessionId !== undefined && page.sessionId !== undefined && ref.sessionId !== page.sessionId)) return null
  return ref.sessionId === undefined && page.sessionId !== undefined ? { ...ref, sessionId: page.sessionId } : ref
}

/** A complete placement learned by one unchanged read must be admitted before
 * the cache publishes it to the view. Refusal publishes none of its pages. */
function rememberThreadRead(thread: ViewedThread, version: ReturnType<typeof nativeSessionRefs.version>): void {
  if (nativeSessionRefs.version(thread.ref.path) !== version) return
  const ref = version ? pageRefForRead(thread.ref, version.ref) : thread.ref
  if (!ref || retireInternalReview(ref)) return
  nativeSessionRefs.observe(ref)
  rememberThread({ ...thread, ref })
}

async function readThreadWindow(path: string, from: number | undefined, version: ReturnType<typeof nativeSessionRefs.version>): Promise<ThreadPage | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const latest = await getMako().pageThread(path)
    if (latest && !admitThreadPage(latest, path, version)) return null
    if (!latest) return null
    let ref = latest.ref
    if (version?.ref && ref.sessionId === undefined) ref = pageRefForRead(ref, version.ref) ?? ref
    if (from === undefined || latest.start <= from) return ref === latest.ref ? latest : { ...latest, ref }
    let first = latest
    const chunks = [latest.entries]
    let changed = false
    while (first.hasEarlier && first.start > from) {
      const earlier = await getMako().pageThread(path, first.start)
      if (!earlier)
        throw new Error("Earlier conversation history could not be read")
      if (!admitThreadPage(earlier, path, version)) return null
      const canonical = pageRefForRead(ref, earlier.ref)
      if (!canonical) return null
      ref = canonical
      if (nativeHistoryRevision(earlier) !== nativeHistoryRevision(latest)) { changed = true; break }
      if (earlier.start >= first.start || earlier.start + earlier.entries.length !== first.start)
        throw new Error("Earlier conversation history could not be read")
      chunks.push(earlier.entries)
      first = earlier
    }
    if (!changed) return { ...latest, ref, entries: chunks.reverse().flat(), start: first.start, hasEarlier: first.hasEarlier }
  }
  throw new Error("The conversation kept changing while its history was refreshed. Try opening it again.")
}

function isOptimisticEcho(entry: ViewedThreadEntry): boolean {
  return entry.type === "user" && entry.echo === true
}

/** Entries appended — by whatever app is writing — to the viewed thread. */
export function applyThreadEntries(
  path: string,
  entries: Entry[],
  replace?: boolean,
  replaceFrom?: number
) {
  markObserved(path)
  const { viewing } = threadsStore.get()
  if (!viewing || viewing.ref.path !== path) return
  if (replace && viewing.releasedTurns?.some(turn => (replaceFrom ?? 0) < turn.base.end)) {
    void recoverThreadReader(path)
    return
  }
  // The real turn arriving retires its optimistic echo: the reply was
  // painted the instant it was sent, and the file tail is the truth that
  // replaces it rather than doubling it.
  const arrivedUserTexts = new Set(
    entries.filter((entry) => entry.type === "user").map((entry) => entry.text)
  )
  const absoluteReplaceFrom = replaceFrom ?? 0
  const localReplaceFrom = Math.max(0, absoluteReplaceFrom - viewing.pageStart)
  const incoming =
    replace && absoluteReplaceFrom < viewing.pageStart
      ? entries.slice(viewing.pageStart - absoluteReplaceFrom)
      : entries
  const base = replace
    ? viewing.entries.slice(0, localReplaceFrom)
    : viewing.entries.filter(
        (entry) =>
          !isOptimisticEcho(entry) ||
          !(entry.type === "user" && arrivedUserTexts.has(entry.text))
      )
  const next: ViewedThread = {
    ...viewing,
    entries: [...base, ...incoming],
    totalEntries: replace
      ? viewing.pageStart + base.length + incoming.length
      : viewing.totalEntries + incoming.length,
  }
  if (replace) {
    next.streamRevision = (viewing.streamRevision ?? 0) + 1
    next.streamReplaceFrom = localReplaceFrom
  }
  threadsStore.set({ viewing: next })
  rememberThread(next)
}

/** Whole entries in flight, so a row opened twice asks once. */
const entryLoads = new Map<string, Promise<void>>()

export type OriginalReading = { state: "read"; original: EntryOriginal | null } | { state: "failed"; message: string }

/** Whether this window can read originals: only a host has the files. */
export const canReadOriginals = hasBridge

/**
 * The bytes entry `id` of the session at `path` was read from, read now from
 * the harness's file, or from Mako's copy when the harness deleted it.
 */
export function readEntryOriginal(path: string, id: string): Promise<OriginalReading> {
  return originalReading(getMako().threadOriginal(path, id))
}

/** The stream lines `stream` names, read by the host from Mako's streams: a live record known by nothing else. */
export function readStreamLines(stream: RecordRef): Promise<OriginalReading> {
  return originalReading(getMako().streamOriginal(stream))
}

export function originalReading(original: Promise<EntryOriginal | null>): Promise<OriginalReading> {
  return original.then(
    (read): OriginalReading => ({ state: "read", original: read }),
    (error): OriginalReading => ({ state: "failed", message: error instanceof Error ? error.message : String(error) })
  )
}

/**
 * Fetch the whole of an entry a viewer page trimmed (a large call's
 * output, an unread record's body) and put it back in the viewed entries.
 * Pages carry the head because a row is collapsed until opened; the swap
 * re-projects only the exchange that holds the entry.
 */
export function loadThreadEntry(path: string, id: string): Promise<void> {
  const key = `${path}\u0000${id}`
  const inFlight = entryLoads.get(key)
  if (inFlight) return inFlight
  const held = threadCache.get(path)
  if (!hasBridge() || !held || held.preview)
    return Promise.resolve()
  const original = held.entries.find((entry) => entry.id === id)
  if (!original) return Promise.resolve()
  const release = transcriptReaders.protect(nativeReadingSource(path), "*")
  const load = getMako()
    .threadEntry(path, id)
    .then((whole: Entry | null) => {
      if (!whole || whole.type !== original.type) return
      const viewing = threadCache.get(path)
      if (!viewing || nativeHistoryRevision({ ...viewing, total: viewing.totalEntries }) !==
          nativeHistoryRevision({ ...held, total: held.totalEntries })) return
      const local = viewing.entries.indexOf(original)
      if (local < 0) return
      const entries = viewing.entries.slice()
      entries[local] = whole
      const next: ViewedThread = {
        ...viewing,
        entries,
        streamRevision: (viewing.streamRevision ?? 0) + 1,
        streamReplaceFrom: local,
      }
      rememberThread(next)
    })
    .catch((error) => {
      toast.error(
        `Could not read the rest of this entry. ${error instanceof Error ? error.message : String(error)}`
      )
    })
    .finally(() => {
      release()
      entryLoads.delete(key)
    })
  entryLoads.set(key, load)
  return load
}

const liveModules = Promise.all([
  import("@/state/acp"),
  import("@/state/live-recovery"),
]).then(([acpModule, recovery]) => ({ ...acpModule, applyLiveSnapshot: recovery.applyLiveSnapshot, readLiveFrom: recovery.readLiveFrom }))

/**
 * How long a row another host owns waits for that conversation before its
 * saved transcript is read instead. A warm owner answers well inside it; a
 * cold one still takes over from the transcript when it answers.
 */
const OWNER_PATIENCE_MS = 1_200

/**
 * Show the Mako conversation that owns `ref`; false when none took over. Its owner is named seconds later on a slow
 * link, so it lands as the view that asked lands (`by`).
 */
async function adoptOwner(ref: ThreadRef, generation: number, by: Origin): Promise<boolean> {
  const version = nativeSessionRefs.version(ref.path)
  try {
    const { acp, acpStore, applyLiveSnapshot, readLiveFrom } = await liveModules
    // The row is the Session, whichever of its native records the list shows
    // for it: it opens where the conversation is now, on its active harness,
    // read as any snapshot is, and taken only while this view still asks.
    let taken = false
    const owner = await readLiveFrom(undefined, () => getMako().resolveOwner(ref.path), (found) => found?.snapshot, (snapshot) => {
      if (generation !== viewingGeneration || nativeSessionRefs.version(ref.path) !== version || !nativeSessionRefs.readable(ref)) return
      applyLiveSnapshot(snapshot, null)
      taken = true
    })
    if (!owner || !taken) return false
    by.apply(() => {
      if (acpStore.get().activeKey !== owner.snapshot.session.id)
        acp.activate(by, owner.snapshot.session.id, false)
      openThreadTab(ref.path)
      // Always, even when activating cleared the viewer: the saved history
      // read this view started must not land over the conversation.
      leaveViewerForLive(by, owner.snapshot.session.harness)
    })
    return true
  } catch (error) {
    if (generation === viewingGeneration)
      toast.error(error instanceof Error ? error.message : String(error))
    return false
  }
}

/** Recover the selected native view from pages, then follow its fresh checkpoint. */
export async function recoverThreadReader(path: string): Promise<void> {
  const viewing = threadsStore.get().viewing
  if (!viewing || viewing.ref.path !== path || !hasBridge()) return
  const generation = ++viewingGeneration
  rememberThread({ ...viewing, loadingEarlier: undefined })
  const version = nativeSessionRefs.version(path)
  const current = () => {
    const ref = threadsStore.get().viewing?.ref
    return generation === viewingGeneration && nativeSessionRefs.version(path) === version && nativeSessionRefs.readable(viewing.ref) && ref?.path === path && sameNativeSession(ref, viewing.ref)
  }
  try {
    const next = await readThreadForPane(path)
    if (!current()) return
    if (!next) throw new Error("This session could not be read")
    threadsStore.set({ viewing: next, opening: null })
    await getMako().followThread(path, next.checkpoint ?? next.ref.bytes ?? 0)
  } catch (error) {
    if (!current()) return
    threadsStore.set({ opening: { kind: "failed", ref: viewing.ref, error: error instanceof Error ? error.message : String(error) } })
  }
}

/**
 * Why a send can't go to the conversation being opened yet, or null when it
 * can. A transcript on screen, the last read of it or its record's tail, is
 * the send's target whether its fresh read is landing underneath or failed:
 * the host routes a reply by path. Only the skeleton (nothing read yet) and
 * the error the viewer shows when there is nothing else to show
 * (`ThreadLoadingShell`) hold a send.
 */
export function openingHoldsSend(state: Pick<ThreadsState, "viewing" | "opening">): NonNullable<ThreadsState["opening"]> | null {
  const { opening, viewing } = state
  return !opening || viewing?.ref.path === opening.ref.path ? null : opening
}

/**
 * The viewed conversation's ref once its fresh read has landed, for a send
 * whose route the ref on screen decides on the window's side. Null when the
 * read failed, another conversation took the viewer, or `ms` passed first.
 */
export function freshViewedRef(path: string, ms: number): Promise<ThreadRef | null> {
  return new Promise((resolve) => {
    let stop = () => {}
    const settle = (ref: ThreadRef | null) => {
      stop()
      clearTimeout(timer)
      resolve(ref)
    }
    const check = () => {
      const { viewing, opening } = threadsStore.get()
      if (viewing?.ref.path !== path || opening?.kind === "failed") settle(null)
      else if (!opening) settle(viewing.ref)
    }
    const timer = setTimeout(() => settle(null), ms)
    stop = threadsStore.subscribe(check)
    check()
  })
}

/**
 * Read the opened conversation again when its read failed, as Retry
 * does: after the host comes back, a read the outage broke is retried
 * instead of leaving its error, or its saved messages unrefreshed, on screen.
 * It's the window's recovery, not an open of the person's, so an ask held
 * over the outage still opens once its listing names it.
 */
export function rereadFailedOpening(): void {
  const { opening } = threadsStore.get()
  if (opening?.kind === "failed") void threadViewingActions.view(WINDOW, opening.ref, "conversation")
}

/**
 * Keep showing a session whose record moved. What is on screen stays while
 * the record is read again where it now lives and followed from there.
 */
export function followMovedThread(from: string, to: ThreadRef): void {
  const cached = threadCache.get(from)
  if (cached) {
    threadCache.delete(from)
    rememberThread({ ...cached, ref: to })
  }
  const { viewing, opening } = threadsStore.get()
  if (viewing?.ref.path === from) {
    // The same Thread, where it lives now: the window's doing, not a move of the person's.
    asWindow(() => {
      threadsStore.set({ viewing: { ...viewing, ref: to } })
      if (opening?.ref.path === from) threadsStore.set({ opening: { ...opening, ref: to } })
    })
    void recoverThreadReader(to.path)
  } else if (opening?.ref.path === from) void threadViewingActions.view(WINDOW, to, "conversation")
}

export const threadViewingActions = {
  /**
   * Open a foreign session read-only, translated to the canonical shape. What it shows lands after reads, seconds on a
   * slow link: once something else was opened meanwhile (an ask held for its listing), it lands as the window's doing
   * (`Origin`), so that ask still opens. `WINDOW`: the window opens it itself (a Thread followed where it moved).
   */
  async view(by: Origin, ref: ThreadRef, mode: "conversation" | "native" = "conversation") {
    if (!hasBridge()) return
    if (retireInternalReview(ref, true)) return
    nativeSessionRefs.observe(ref)
    const version = nativeSessionRefs.version(ref.path)
    const generation = ++viewingGeneration
    handedOff = null
    const { acp, acpStore, activeAcp } = await liveModules
    if (generation !== viewingGeneration || nativeSessionRefs.version(ref.path) !== version || !nativeSessionRefs.readable(ref)) return
    // A Mako conversation that owns this thread takes over when the host
    // names it. Sending resolves again, so this lookup never decides where
    // a reply goes.
    // One this window already holds is opened as it holds it, and its own read brings it current (`activate`): its
    // owner, asked as well, answered with the whole conversation a second time, parsed and projected under the open.
    const activated = mode === "conversation" && acp.openThread(by, ref)
    const adopted = mode === "conversation" && !activated ? adoptOwner(ref, generation, by) : null
    if (!activated) acp.deactivate(by)
    const liveHarness = activated
      ? (activeAcp(acpStore.get())?.harness ?? ref.harness)
      : ref.harness
    by.apply(() => openThreadTab(ref.path))
    if (activated) {
      leaveViewerForLive(by, liveHarness)
      return
    }
    if (harnessBeforeViewing === null)
      harnessBeforeViewing = threadsStore.get().composerHarness
    threadsStore.set({ composerHarness: liveHarness })
    markThreadReviewed(ref.path)
    // Opened, it's read: a Mark as unread on its Thread is dropped.
    readThreadMark(rowThread(ref, threadGroupsStore.get().threadOf))
    // A row another host's conversation owns opens straight into it. Read
    // first, its saved transcript painted only to be replaced by the live one.
    if (adopted && ref.ownedElsewhere) {
      by.apply(() => threadsStore.set({ viewing: null, opening: { kind: "loading", ref }, run: null }))
      const patience = new Promise<"waited">((resolve) => setTimeout(resolve, OWNER_PATIENCE_MS, "waited"))
      const owned = await Promise.race([adopted, patience])
      if (owned === true || generation !== viewingGeneration) return
    }
    const held = threadCache.get(ref.path)
    const cached = held && sameNativeSession(held.ref, ref) ? held : undefined
    if (cached) {
      // Instant: the last read paints now, the fresh one lands underneath.
      if (harnessBeforeViewing === null) {
        harnessBeforeViewing = threadsStore.get().composerHarness
      }
      by.apply(() => threadsStore.set({
        viewing: cached,
        opening: { kind: "loading", ref },

        run: null,
        composerHarness: liveHarness,
      }))
      void getMako()
        .threadRun(ref.path)
        .then((run) => {
          if (
            generation === viewingGeneration &&
            threadsStore.get().viewing?.ref.path === ref.path
          )
            threadsStore.set({ run })
        })
        .catch(() => {})
      // One follow, registered only after the fresh read, from the fresh
      // byte offset. Following from the cached (stale) offset once replayed
      // the overlap into the viewer as duplicates.
      void readThreadForPane(ref.path)
        .then((fresh) => {
          if (generation !== viewingGeneration) return
          if (!fresh) throw new Error("This session could not be read")
          const replaced = fresh
          if (threadsStore.get().viewing?.ref.path === ref.path) {
            by.apply(() => threadsStore.set({
              viewing: replaced,
              opening: null,
            }))
            void getMako().followThread(
              ref.path,
              replaced.checkpoint ?? replaced.ref.bytes ?? 0
            )
          }
        })
        .catch((error) => {
          if (
            generation !== viewingGeneration ||
            threadsStore.get().viewing?.ref.path !== ref.path
          )
            return
          // The saved messages stay on screen; the viewer says quietly that they weren't refreshed.
          threadsStore.set({
            opening: {
              kind: "failed",
              ref,
              error: error instanceof Error ? error.message : String(error),
            },
          })
        })
      return
    }
    by.apply(() => threadsStore.set({
      viewing: null,
      opening: { kind: "loading", ref },

      run: null,
    }))
    // A large record's newest exchanges paint from its tail while the full
    // page is read; whichever lands second never overwrites the full page.
    void getMako()
      .previewThread(ref.path)
      .then((preview) => {
        const state = threadsStore.get()
        if (
          !preview ||
          generation !== viewingGeneration ||
          state.viewing ||
          state.opening?.kind !== "loading"
        )
          return
        if (retireInternalReview(preview.ref) || nativeSessionRefs.version(ref.path) !== version || !nativeSessionRefs.readable(preview.ref)) return
        by.apply(() => threadsStore.set({
          viewing: { ...viewedPage(preview), preview: true },
          composerHarness: liveHarness,
        }))
      })
      .catch(() => {})
    try {
      const [page, run] = await Promise.all([
        readThreadForPane(ref.path),
        getMako()
          .threadRun(ref.path)
          .catch(() => null),
      ])
      if (generation !== viewingGeneration) return
      if (!page) throw new Error("This session could not be read")
      const thread = page
      // The composer adopts this conversation: its agent picker shows the
      // harness that owns the session, and switching it moves the
      // conversation on the next send. No separate "move" ceremony.
      if (harnessBeforeViewing === null) {
        harnessBeforeViewing = threadsStore.get().composerHarness
      }
      by.apply(() => threadsStore.set({
        viewing: thread,
        opening: null,

        run,
        composerHarness: liveHarness,
      }))
      // Live from here: the agent writing this session — in whatever app —
      // keeps appending, and those entries belong on screen.
      void getMako().followThread(
        ref.path,
        thread.checkpoint ?? thread.ref.bytes ?? 0
      )
    } catch (error) {
      if (generation !== viewingGeneration) return
      // Said once, by the viewer, where the conversation would be.
      threadsStore.set({
        opening: {
          kind: "failed",
          ref,
          error: error instanceof Error ? error.message : String(error),
        },
      })
    }
  },

  /**
   * Prepend earlier history. The host pages by entry, and a tool-heavy turn
   * can fill a whole page with calls and results, so one load keeps paging
   * until it has brought at least one earlier prompt into view — bounded, so
   * a session that is nothing but tool output still arrives in pieces.
   */
  async loadEarlier() {
    const viewing = threadsStore.get().viewing
    if (
      !viewing ||
      !viewing.hasEarlier ||
      viewing.loadingEarlier ||
      viewing.preview ||
      !hasBridge()
    )
      return
    const generation = viewingGeneration
    const release = transcriptReaders.protect(nativeReadingSource(viewing.ref.path), "*")
    const loadingEarlier = Symbol("earlier history read")
    rememberThread({ ...viewing, loadingEarlier })
    const version = nativeSessionRefs.version(viewing.ref.path)
    try {
      const earlier: Entry[] = []
      let ref = viewing.ref
      let page: ThreadPage | null = null
      let before = viewing.pageStart
      for (let pages = 0; pages < EARLIER_PAGES_PER_LOAD; pages += 1) {
        const from = before
        const fetched: ThreadPage | null = await quietly("earlier turns", () => getMako().pageThread(viewing.ref.path, from))
        if (fetched && !admitThreadPage(fetched, viewing.ref.path, version)) return
        if (threadCache.get(viewing.ref.path)?.loadingEarlier !== loadingEarlier) return
        if (!fetched) break
        const canonical = pageRefForRead(ref, fetched.ref)
        if (!canonical) return
        ref = canonical
        if (fetched.start >= before || fetched.start + fetched.entries.length !== before ||
            nativeHistoryRevision(fetched) !== nativeHistoryRevision({ ...viewing, total: viewing.totalEntries })) {
          await recoverThreadReader(viewing.ref.path)
          return
        }
        page = fetched
        earlier.unshift(...fetched.entries)
        before = fetched.start
        if (
          !fetched.hasEarlier ||
          fetched.entries.some((entry) => entry.type === "user")
        )
          break
      }
      const current = threadsStore.get().viewing
      if (generation !== viewingGeneration || nativeSessionRefs.version(viewing.ref.path) !== version || !current || current.ref.path !== viewing.ref.path || !sameNativeSession(current.ref, viewing.ref)) return
      if (current.pageStart !== viewing.pageStart || nativeHistoryRevision({ ...current, total: current.totalEntries }) !==
          nativeHistoryRevision({ ...viewing, total: viewing.totalEntries })) {
        await recoverThreadReader(viewing.ref.path)
        return
      }
      if (!page) return
      const next: ViewedThread = {
        ...current,
        ref,
        entries: [...earlier, ...current.entries],
        pageStart: page.start,
        totalEntries: page.total,
        hasEarlier: page.hasEarlier,
        loadingEarlier: undefined,
        streamRevision: (current.streamRevision ?? 0) + 1,
        streamReplaceFrom: 0,
      }
      rememberThreadRead(next, version)
    } catch (error) {
      if (generation !== viewingGeneration || nativeSessionRefs.version(viewing.ref.path) !== version ||
          threadCache.get(viewing.ref.path)?.loadingEarlier !== loadingEarlier) return
      // The earlier turns stay offered: reaching them again asks again. The host's words go to its log.
      console.warn(`Earlier turns didn't load ${JSON.stringify({ error: error instanceof Error ? error.message : String(error) })}`)
    } finally {
      // Compatible placement upgrades retain this operation's token. A new
      // read replaces it; retirement or a new worker cannot inherit cleanup.
      const current = threadCache.get(viewing.ref.path)
      if (current?.loadingEarlier === loadingEarlier)
        rememberThread({ ...current, loadingEarlier: undefined })
      release()
    }
  },

  /** Nothing viewed or opening, as `by`'s change. */
  closeViewer(by: Origin) {
    viewingGeneration += 1
    handedOff = null
    const restore = harnessBeforeViewing
    harnessBeforeViewing = null
    const patch: Partial<ThreadsState> = {
      viewing: null,
      opening: null,

      run: null,
    }
    if (restore !== null) patch.composerHarness = restore
    by.apply(() => threadsStore.set(patch))
    if (hasBridge()) void getMako().unfollowThread()
  },
}
