import { fuzzyScore } from "@/lib/fuzzy"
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

/** Only catalog rows have transcript tokens. A remote listing can name a row, never grant access to one. */
export function transcriptIndex(
  refs: readonly ThreadRef[],
  threadOf: (ref: ThreadRef) => string | undefined,
  folderMap: (path: string) => string | undefined,
) {
  return refs.map((ref) => {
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
  index: ReturnType<typeof transcriptIndex>,
  query: string,
  name: (id: string | undefined, path: string) => string | undefined,
) {
  const term = query.trim().toLowerCase()
  const words = query.includes(" ") ? term.split(/\s+/) : undefined
  const matches = (text: string | undefined) => {
    if (!text) return null
    if (text === term) return Number.MAX_SAFE_INTEGER
    if (words) return words.every((word) => text.includes(word)) ? (text.startsWith(term) ? 1250 : 1000) : null
    return fuzzyScore(term, text)
  }
  return bestReferences(term ? index : index.slice(0, REFERENCE_LIMIT), (row) => {
    const title = name(row.id, row.ref.path) ?? row.ref.title
    if (title !== row.title) {
      row.title = title
      row.folded = title?.toLowerCase()
    }
    if (!term) return 0
    const primary = matches(row.folded)
    const alias = row.folded !== row.native ? matches(row.native) : null
    const detail = words ? null : fuzzyScore(term, row.detail)
    if (primary === null && alias === null && detail === null) return null
    return Math.max(primary ?? 0, (alias ?? 0) * 0.9, (detail ?? 0) * 0.8)
  })
}
