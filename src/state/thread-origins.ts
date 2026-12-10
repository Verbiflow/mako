import { useEffect } from "react"
import type { ThreadOrigin } from "@mako/host/contracts/thread-origins"
import { getMako, hasBridge } from "@/lib/bridge"
import { useAcp } from "@/state/acp"
import { selectAcpPresence } from "@/state/acp-presence"
import { prefsStore } from "@/state/prefs"
import { createHook, createStore } from "@/state/store"
import { rowThread, useThreadGroups } from "@/state/thread-groups"
import { useThreadTitles } from "@/state/thread-titles"
import { useThreads } from "@/state/threads"

/**
 * Where each Thread came from, as its host says (`mako:thread-origin`): the Thread it was forked from, split from or
 * opened beside, which its header names (`docs/one-conversation.md`). Null for a Thread that started on its own.
 */
interface ThreadOriginsState {
  byThread: Readonly<Record<string, ThreadOrigin | null>>
}

export const threadOriginsStore = createStore<ThreadOriginsState>({ byThread: {} })
const useThreadOrigins = createHook(threadOriginsStore)

/** Asked once a Thread: where a Thread came from never changes. A failed read is asked again when it next shows. */
const asked = new Set<string>()

/** What a Thread's header and its rail row say before the Thread it came from, by why it came. */
export const ORIGIN_WORDS = { fork: "Forked from", split: "Split from", new: "Opened beside" } satisfies Record<ThreadOrigin["why"], string>

/** Asks where a Thread came from, once; a rail row asks as the pointer reaches it, so the list itself asks nothing. */
export function loadOrigin(thread: string): void {
  if (!hasBridge() || asked.has(thread)) return
  asked.add(thread)
  void getMako().threadOrigin(thread).then(
    (origin) => threadOriginsStore.set((state) => ({ byThread: { ...state.byThread, [thread]: origin } })),
    () => asked.delete(thread),
  )
}

export function useThreadOrigin(thread: string | undefined): ThreadOrigin | null | undefined {
  useEffect(() => {
    if (thread) loadOrigin(thread)
  }, [thread])
  return useThreadOrigins((state) => (thread ? state.byThread[thread] : undefined))
}

/** Where a Thread came from, if this window asked already; asks nothing itself (`loadOrigin` does). */
export function useKnownThreadOrigin(thread: string | undefined): ThreadOrigin | null | undefined {
  return useThreadOrigins((state) => (thread ? state.byThread[thread] : undefined))
}

/**
 * A Thread's name as its rail row reads it, by its ID: its own name, else a rename this window kept, else the title of
 * the conversation it is. Undefined when this window lists nothing of it.
 */
export function useThreadName(thread: string | undefined): string | undefined {
  const named = useThreadTitles((state) => (thread ? state.byThread[thread]?.title : undefined))
  const threadOf = useThreadGroups((state) => state.threadOf)
  const ref = useThreads((state) => (thread && !named ? state.threads.find((row) => rowThread(row, threadOf) === thread) : undefined))
  const live = useAcp((state) => (thread && !named && !ref ? selectAcpPresence(state).find((row) => rowThread(row, threadOf) === thread)?.title : undefined))
  if (!thread) return undefined
  return named ?? (ref ? (prefsStore.get().titleOverrides[ref.path] ?? ref.title) : live)
}
