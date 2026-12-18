import { coldHistoryRow } from "@mako/host/contracts/thread-list"
import { threadReferenceId } from "@mako/sessions/thread-references"
import { fuzzyScore, mentionScorer } from "@/lib/fuzzy"
import { handleProject, handleSearchKey } from "@/lib/thread-handle"
import type { ThreadRef } from "@/lib/types"

/** Keep only the rows the picker can show. Ties preserve catalog order, newest first. */
export const REFERENCE_LIMIT = 9

/** Keep scores comparable through the last cut, when file and context results join transcripts. */
export function topReferences<T extends { score: number }>(matches: T[]): T[] {
  return matches.sort((a, b) => b.score - a.score).slice(0, REFERENCE_LIMIT)
}

export function bestReferences<T>(items: readonly T[], score: (item: T) => number | null) {
  const top: { item: T; score: number }[] = []
  for (const item of items) {
    const value = score(item)
    if (value === null || (top.length === REFERENCE_LIMIT && value <= top[REFERENCE_LIMIT - 1]!.score)) continue
    const at = top.findIndex((entry) => value > entry.score)
    top.splice(at < 0 ? top.length : at, 0, { item, score: value })
    if (top.length > REFERENCE_LIMIT) top.pop()
  }
  return top
}

type Lookup = (id: string | undefined, path: string) => string | undefined

// The desk replaces the catalog as one snapshot. Reuse its selectable rows
// for the next draft and for deciding whether # is part of a title.
const catalogs = new WeakMap<readonly ThreadRef[], readonly ThreadRef[]>()

export function selectableTranscripts(refs: readonly ThreadRef[]) {
  const held = catalogs.get(refs)
  if (held) return held
  // Two rows at one path cannot be read separately. Nor can the menu
  // distinguish two rows that would insert the very same Session token.
  const seen = new Set<string>()
  const conflicts = new Set<string>()
  const keys = refs.map((ref) => {
    const key = ref.harness + "\0" + threadReferenceId(ref)
    for (const value of [ref.path, key]) {
      if (seen.has(value)) conflicts.add(value)
      seen.add(value)
    }
    return key
  })
  const selectable = conflicts.size
    ? refs.filter((ref, i) => !conflicts.has(ref.path) && !conflicts.has(keys[i]!))
    : refs
  catalogs.set(refs, selectable)
  return selectable
}

interface TranscriptRow {
  ref: ThreadRef
  id?: string
  project?: string
  detail: string
  native?: string
  title?: string
  folded?: string
  snapshot?: Lookup
}

/** Only local catalog rows have a transcript path. */
export function transcriptIndex(
  refs: readonly ThreadRef[],
  threadOf: (ref: ThreadRef) => string | undefined,
  folderMap: (path: string) => string | undefined,
): TranscriptRow[] {
  return selectableTranscripts(refs).filter(ref => !coldHistoryRow(ref)).map((ref) => {
    const id = threadOf(ref)
    const project = handleProject(ref, folderMap)
    const handle = id ? handleSearchKey(id, project) : ""
    const detail = `${ref.cwd ?? ""} ${ref.harness} ${ref.model ?? ""} ${handle}`.toLowerCase()
    const native = ref.title?.toLowerCase()
    return { ref, id, project, detail, native, title: ref.title, folded: native }
  })
}

/** Resolve current names at read time. The only derived text to refresh on a rename is that row's folded
 * name. No publication waits for indexing, and a delayed catalog refresh cannot put an old name back. */
export function matchingTranscripts(
  index: TranscriptRow[],
  query: string,
  name: Lookup,
) {
  const score = transcriptScorer(query)
  return bestReferences(query.trim() ? index : index.slice(0, REFERENCE_LIMIT), (row) => {
    if (row.snapshot !== name) {
      const title = name(row.id, row.ref.path) ?? row.ref.title
      if (title !== row.title) {
        row.title = title
        row.folded = title?.toLowerCase()
      }
      row.snapshot = name
    }
    return score(row.folded, row.native, row.detail)
  })
}

/** A Thread's current name outranks a matching Session title on either device. */
export function transcriptScorer(query: string) {
  const term = query.trim().toLowerCase()
  const score = mentionScorer(query)
  const matches = (text: string | undefined) => text === term ? Number.MAX_SAFE_INTEGER : text ? score(text) : null
  return (folded: string | undefined, native: string | undefined, detailKey: string) => {
    if (!term) return 0
    const primary = matches(folded)
    const alias = folded !== native ? matches(native) : null
    const detail = query.includes(" ") ? null : fuzzyScore(term, detailKey)
    if (primary === null && alias === null && detail === null) return null
    return Math.max(primary ?? 0, (alias ?? 0) * 0.9, (detail ?? 0) * 0.8)
  }
}
