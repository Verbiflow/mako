import { mentionScorer } from "@/lib/fuzzy"
import { mentionAt } from "@/lib/mentions"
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
    const matches = (title?: string) => !!title && score(title.toLowerCase()) !== null
    return threadsStore.get().threads.some((ref) =>
      matches(ref.title) || matches(referenceName(ref)))
  })
}

/** A sent chip retains the Session's token even when its Thread moves or changes name. */
export function useReferenceName(ref: ThreadRef | undefined) {
  const thread = useThreadGroups((state) => ref && rowThread(ref, state.threadOf))
  return useThreadTitle(thread, ref?.path) ?? ref?.title
}

export function useReferenceLabelKey(text: string) {
  const needed = text.includes("@thread:")
  const name = useThreadTitleLookup(needed)
  const threadOf = useThreadGroups((state) => needed ? state.threadOf : undefined)
  return useThreads((state) => threadOf
    ? threadLabelKey(text, state.threads, state.loaded, (ref) => name(rowThread(ref, threadOf), ref.path) ?? ref.title)
    : "")
}
