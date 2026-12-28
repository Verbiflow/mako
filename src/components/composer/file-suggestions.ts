import { mentionScorer } from "@/lib/fuzzy"
import { bestReferences, REFERENCE_LIMIT } from "@/lib/reference-search"
import type { FilesSource } from "@/state/file-tree"

interface Suggestion {
  path: string
  folder: boolean
  marked?: boolean
}

/** Only rescore a shortlist, so paths and Threads can still compete on the same scale. */
export async function fileSuggestions(source: Pick<FilesSource, "find" | "folders">, query: string) {
  const limit = REFERENCE_LIMIT * 4
  const rows: Suggestion[] = []
  if (!query.trim()) {
    const [root] = (await source.folders([""], { limit })).folders
    if (!root) return []
    for (const file of root.files) rows.push({ path: file.name, folder: false, marked: file.changed })
    for (const dir of root.folders) rows.push({ path: dir.path, folder: true, marked: dir.changed })
  } else {
    const { hits } = await source.find(query, limit)
    const folders = new Set<string>()
    for (const { path } of hits) {
      // Find returns files. Include every parent, even inside a folded chain.
      for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/", end - 1)) {
        const parent = path.slice(0, end)
        if (folders.has(parent)) break
        folders.add(parent)
      }
    }
    // A folder and all its descendants tie for a prefix. Keep the folder selectable.
    for (const path of [...folders].sort()) rows.push({ path, folder: true })
    for (const { path } of hits) rows.push({ path, folder: false })
  }
  const score = mentionScorer(query)
  return bestReferences(rows, row => score(row.path.toLowerCase() + (row.folder ? "/" : "")))
    .map(({ item, score }) => ({ ...item, score }))
}
