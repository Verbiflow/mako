import { useMemo } from "react"
import { peerReferences, usePeerReferences } from "./peer-references"
import { selectableTranscripts } from "@/lib/reference-search"
import { mentionScorer } from "@/lib/fuzzy"
import { mentionAt, tokenize } from "@/lib/mentions"
import { threadLabelKey } from "@/lib/thread-references"
import type { ThreadRef } from "@/lib/types"
import { rowThread, threadGroupsStore, useThreadGroups } from "@/state/thread-groups"
import { threadsStore, useThreads } from "@/state/thread-store"
import { threadTitle, useThreadTitle, useThreadTitleLookup } from "@/state/thread-titles"

export function referenceName(ref: ThreadRef): string | undefined {
  return threadTitle(rowThread(ref, threadGroupsStore.get().threadOf), ref.path)
}

/** A number after an @ can be part of a title or a separate pull request. */
export function composerMention(text: string, caret: number) {
  return mentionAt(text, caret, (query) => {
    const score = mentionScorer(query)
    const matches = (title?: string) => title?.includes("#") && score(title.toLowerCase()) !== null
    return selectableTranscripts(threadsStore.get().threads).some((ref) =>
      matches(ref.title) || matches(referenceName(ref))) ||
      [...peerReferences().values()].some(row => matches(row.title) || matches(row.alias))
  })
}

/** A sent chip retains the Session's token even when its Thread moves or changes name. */
export function useReferenceName(ref: ThreadRef | undefined) {
  const thread = useThreadGroups((state) => ref && rowThread(ref, state.threadOf))
  return useThreadTitle(thread, ref?.path) ?? ref?.title
}

export function useReferenceLabelKey(text: string) {
  // Typing prose around a chip must not re-resolve it against the whole catalog.
  const tokens = text.includes("@thread:")
    ? tokenize(text).flatMap((part) => part.kind === "thread" ? [part.raw] : []).join(" ")
    : ""
  const needed = Boolean(tokens)
  const name = useThreadTitleLookup(needed)
  const peers = usePeerReferences(tokens.includes("peer-v1"))
  const threadOf = useThreadGroups((state) => needed ? state.threadOf : undefined)
  const threads = useThreads((state) => needed ? state.threads : undefined)
  const loaded = useThreads((state) => needed && state.loaded)
  return useMemo(() => threadOf && threads
    ? threadLabelKey(tokens, threads, loaded, (ref) => name(rowThread(ref, threadOf), ref.path) ?? ref.title, peers)
    : "", [tokens, threads, loaded, threadOf, name, peers])
}
