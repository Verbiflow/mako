import { useMemo } from "react"
import type { ThreadTitleEntry } from "@mako/host/contracts/thread-titles"
import { toast } from "sonner"
import { getMako, hasBridge } from "@/lib/bridge"
import { listedThreadTitles, railAcpStore, useRailAcp } from "@/state/acp-state"
import { prefsStore, setPref, usePrefs } from "@/state/prefs"
import { createHook, createStore } from "@/state/store"
import type { ThreadRef } from "@/lib/types"

export interface ThreadTitle {
  title: string
  /** `user` is a person's rename; `frozen` is a name Mako gave a Thread it started; `auto` is a title Mako generated. */
  source: "user" | "frozen" | "auto"
}

export interface ThreadTitlesState {
  /** Each Thread's name, its own or the one Mako generated, by Thread ID; a Thread without one shows its Session's. */
  byThread: Readonly<Record<string, ThreadTitle>>
}

export const threadTitlesStore = createStore<ThreadTitlesState>({ byThread: {} })
const useThreadTitles = createHook(threadTitlesStore)

/** Another device publishes the name it shows, including its generated name. A local path rename
 * predates the Thread store and can replace a generated title until imported, never a subsequent rename. */
function resolveTitle(local: ThreadTitle | undefined, listed: string | undefined, override: string | undefined): string | undefined {
  return listed ?? (local && local.source !== "auto" ? local.title : override ?? local?.title)
}

export function threadTitle(thread: string | undefined, path?: string): string | undefined {
  return resolveTitle(
    thread ? threadTitlesStore.get().byThread[thread] : undefined,
    thread ? listedThreadTitles(railAcpStore.get()).get(thread) : undefined,
    path ? prefsStore.get().titleOverrides[path] : undefined,
  )
}

/** A single row follows only its own name. */
export function useThreadTitle(thread: string | undefined, path?: string): string | undefined {
  const local = useThreadTitles((state) => thread ? state.byThread[thread] : undefined)
  const listed = useRailAcp((state) => thread ? listedThreadTitles(state).get(thread) : undefined)
  const override = usePrefs((prefs) => path ? prefs.titleOverrides[path] : undefined)
  return resolveTitle(local, listed, override)
}

/** Lists that search names read the three indexes once for the whole list. */
export function useThreadTitleLookup(enabled = true) {
  const local = useThreadTitles((state) => enabled ? state.byThread : undefined)
  const listed = useRailAcp((state) => enabled ? listedThreadTitles(state) : undefined)
  const overrides = usePrefs((prefs) => enabled ? prefs.titleOverrides : undefined)
  return useMemo(() => (thread: string | undefined, path?: string) => resolveTitle(
    thread ? local?.[thread] : undefined,
    thread ? listed?.get(thread) : undefined,
    path ? overrides?.[path] : undefined,
  ), [local, listed, overrides])
}

/** Changes told while the whole set is loading, applied over it once it arrives. */
let told: ThreadTitleEntry[] | null = null
// The host broadcasts each saved name before answering the writer. Keep its last confirmed
// value separate from the pending edits so an older event cannot cover a newer local name.
interface Renaming {
  confirmed: ThreadTitleEntry
  pending: ThreadTitleEntry[]
  overrides: Map<string, string>
}
const renaming = new Map<string, Renaming>()

function merge(byThread: Readonly<Record<string, ThreadTitle>>, entries: readonly ThreadTitleEntry[]): Readonly<Record<string, ThreadTitle>> {
  let next: Record<string, ThreadTitle> | undefined
  for (const entry of entries) {
    const current = (next ?? byThread)[entry.thread]
    if (entry.title === null) {
      if (!current) continue
      next ??= { ...byThread }
      delete next[entry.thread]
      continue
    }
    const source = entry.source ?? "user"
    if (current?.title === entry.title && current.source === source) continue
    next ??= { ...byThread }
    next[entry.thread] = { title: entry.title, source }
  }
  return next ?? byThread
}

function publish(entries: readonly ThreadTitleEntry[]): void {
  threadTitlesStore.set((state) => ({ byThread: merge(state.byThread, entries) }))
}

/** Whether a Thread's title can be generated again: it has none, or the one it has Mako generated. */
export function useTitleRegenerable(thread: string | undefined): boolean {
  return useThreadTitles((state) => {
    const source = thread ? state.byThread[thread]?.source : undefined
    return thread !== undefined && (source === undefined || source === "auto")
  })
}

/** Asks the Thread's host for a new generated title; the row takes it as every window does, from `thread-titles`. */
export async function regenerateThreadTitle(thread: string): Promise<void> {
  try {
    const entry = await getMako().regenerateThreadTitle(thread)
    if (entry) applyThreadTitles([entry])
    else toast("The Thread keeps its title", { description: "No new title came back. Try again in a moment." })
  } catch (error) {
    toast.error("The Thread keeps its title", { description: error instanceof Error ? error.message : String(error) })
  }
}

export function applyThreadTitles(entries: readonly ThreadTitleEntry[]): void {
  told?.push(...entries)
  if (!renaming.size) return publish(entries)
  publish(entries.map((entry) => {
    const edits = renaming.get(entry.thread)
    if (!edits) return entry
    edits.confirmed = entry
    if (entry.source !== "auto") edits.overrides.clear()
    // An echo acknowledges that edit and everything before it. An unrelated window's
    // update is the fallback if our outstanding writes are refused.
    const at = edits.pending.findIndex((edit) => edit.title === entry.title && edit.source === (entry.source ?? "user"))
    if (at >= 0) edits.pending.splice(0, at + 1)
    if (!edits.pending.length) renaming.delete(entry.thread)
    return edits.pending.at(-1) ?? entry
  }))
}

export async function loadThreadTitles(): Promise<void> {
  if (!hasBridge()) return
  // A reconnect can start another read before the boot read returns. Only the latest can replace the list.
  const late: ThreadTitleEntry[] = []
  told = late
  try {
    const all = await getMako().threadTitles()
    if (told !== late) return
    const loaded = merge(merge({}, all), late)
    const pending: ThreadTitleEntry[] = []
    for (const [thread, edits] of renaming) {
      const saved = loaded[thread]
      edits.confirmed = saved ? { thread, ...saved } : { thread, title: null }
      pending.push(...edits.pending)
    }
    threadTitlesStore.set({ byThread: merge(loaded, pending) })
  } finally {
    if (told === late) told = null
  }
}

/**
 * The person's name for a row. A Thread's name lives in the Thread store
 * and names the whole Thread, including a lone tab. Multiple Sessions
 * keep their own tab titles. An empty name drops the rename. A row the
 * store doesn't place is one conversation and keeps the window's own
 * rename, as before the store kept names.
 */
export async function renameThreadTitle(input: { thread?: string; path: string; title: string; shown: string; native?: string }): Promise<void> {
  const next = input.title.trim()
  if (next === input.shown) return
  if (!input.thread || !hasBridge()) {
    const overrides = { ...prefsStore.get().titleOverrides }
    if (next && next !== input.native) overrides[input.path] = next
    else delete overrides[input.path]
    setPref("titleOverrides", overrides)
    return
  }
  const thread = input.thread
  const before = threadTitlesStore.get().byThread[thread]
  const previousOverride = prefsStore.get().titleOverrides[input.path]
  if (previousOverride) {
    const overrides = { ...prefsStore.get().titleOverrides }
    delete overrides[input.path]
    setPref("titleOverrides", overrides)
  }
  const edits: Renaming = renaming.get(thread) ?? {
    confirmed: before ? { thread, ...before } : { thread, title: null },
    pending: [],
    overrides: new Map(),
  }
  if (previousOverride) edits.overrides.set(input.path, previousOverride)
  const edit: ThreadTitleEntry = { thread, title: next || null, source: "user" }
  edits.pending.push(edit)
  renaming.set(thread, edits)
  publish([edit])
  try {
    const saved = await getMako().renameThread(crypto.randomUUID(), thread, edit.title, input.native)
    if (edits.pending.includes(edit)) applyThreadTitles([saved])
  } catch (error) {
    const at = edits.pending.indexOf(edit)
    if (at < 0) return
    edits.pending.splice(at, 1)
    publish([edits.pending.at(-1) ?? edits.confirmed])
    if (edits.pending.length) return
    renaming.delete(thread)
    if (edits.overrides.size) {
      // A later edit may have come from a different Session. Never move an
      // override to its path or overwrite a newer preference there.
      setPref("titleOverrides", { ...Object.fromEntries(edits.overrides), ...prefsStore.get().titleOverrides })
    }
    toast.error("The thread kept its name", { description: error instanceof Error ? error.message : String(error) })
  }
}

/** Rows whose window rename was offered to the store already, this window's life. */
const offered = new Set<string>()

/**
 * A window's renames from before the Thread store kept names are the
 * person's: the store learns them, so every window and host shows them.
 * An explicit name already in the store wins over the older window name.
 */
export function offerWindowRenames(refs: readonly ThreadRef[]): void {
  if (!hasBridge()) return
  const overrides = prefsStore.get().titleOverrides
  const entries: Array<{ thread: string; title: string; path: string }> = []
  for (const ref of refs) {
    const title = overrides[ref.path]
    if (!title || !ref.threadId || offered.has(ref.path)) continue
    offered.add(ref.path)
    if (threadTitlesStore.get().byThread[ref.threadId]?.source === "user") continue
    entries.push({ thread: ref.threadId, title, path: ref.path })
  }
  if (!entries.length) return
  getMako().importThreadTitles(entries.map(({ thread, title }) => ({ thread, title })))
    .then(applyThreadTitles)
    .catch(() => {
      for (const entry of entries) offered.delete(entry.path)
    })
}
