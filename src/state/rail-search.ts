import type { FoldedThread } from "@/lib/thread-fold"
import { harnessLabel } from "@/lib/harness-label"
import type { ProjectRow } from "@/lib/thread-folders"
import { createHook, createStore } from "@/state/store"

/**
 * The rail's search: whether its header is the search box, and what's typed in it. Kept here, apart from the list, so
 * a keystroke draws the box again and nothing else: the list takes what's sought when it next has time to
 * (`AgentThreads`), and typing never waits on a few hundred rows.
 */
export const railSearchStore = createStore({ searching: false, query: "" })
export const useRailSearch = createHook(railSearchStore)

/** Opens or closes the search box; closing clears what was typed. */
export function setRailSearching(searching: boolean): void {
  railSearchStore.set(searching ? { searching } : { searching, query: "" })
}

/** Match every Session of a Thread before paging, keeping the entire fold for its name, clock and actions. */
export function matchesRailSearch(
  needle: string,
  row: ProjectRow,
  thread: string | undefined,
  name: string | undefined,
  folded: FoldedThread | undefined,
): boolean {
  const matches = (value: string | undefined) => Boolean(value?.toLowerCase().includes(needle))
  if (matches(name) || matches(thread)) return true
  const session = (each: ProjectRow) => {
    if (matches(each.title) || matches(each.harness) || matches(harnessLabel(each.harness)) || matches(each.sessionId)) return true
    if (matches(each.cwd) || matches(each.workspace)) return true
    if ("path" in each) return matches(each.model)
    return matches(each.threadTitle) || matches(each.elsewhere) || matches(each.placedOn) || matches(each.key)
  }
  return folded ? folded.members.some((member) => session(member.kind === "native" ? member.ref : member.presence)) : session(row)
}
