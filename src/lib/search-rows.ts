import type { FileMatches, SearchResults, ThreadMatches } from "@/lib/types"

/** A row of Search's list: a file's or a conversation's header, or one of its matches. */
export type SearchRow =
  | { kind: "file-header"; key: string; file: FileMatches }
  | { kind: "file-line"; key: string; path: string; line: number; text: string }
  | { kind: "thread-header"; key: string; thread: ThreadMatches }
  | { kind: "thread-line"; key: string; path: string; role: string; text: string }

export type SearchLineRow = Extract<SearchRow, { kind: "file-line" | "thread-line" }>

/** Every row the list draws, files first, each header followed by its matches. */
export function resultRows(results: SearchResults | undefined): SearchRow[] {
  const list: SearchRow[] = []
  if (!results || results.error) return list
  for (const file of results.files) {
    list.push({ kind: "file-header", key: `f:${file.path}`, file })
    for (const line of file.lines) list.push({ kind: "file-line", key: `f:${file.path}:${line.line}`, path: file.path, line: line.line, text: line.text })
  }
  for (const thread of results.threads) {
    list.push({ kind: "thread-header", key: `t:${thread.path}`, thread })
    thread.lines.forEach((line, index) => {
      list.push({ kind: "thread-line", key: `t:${thread.path}:${index}`, path: thread.path, role: line.role, text: line.text })
    })
  }
  return list
}

export function isLine(row: SearchRow | undefined): row is SearchLineRow {
  return row?.kind === "file-line" || row?.kind === "thread-line"
}

/** The selected match: the row the keyboard left on, else the first match. Headers are never selected. */
export function selectedIndex(rows: readonly SearchRow[], cursor: string | undefined): number | undefined {
  const at = cursor === undefined ? -1 : rows.findIndex((row) => row.key === cursor)
  if (at !== -1 && isLine(rows[at])) return at
  const first = rows.findIndex(isLine)
  return first === -1 ? undefined : first
}

/** The next match up or down from `from`, passing over headers; none past either end. */
export function stepIndex(rows: readonly SearchRow[], from: number | undefined, by: 1 | -1): number | undefined {
  for (let index = (from ?? -by) + by; index >= 0 && index < rows.length; index += by) if (isLine(rows[index])) return index
  return undefined
}

/** A key as Search reads it. */
export interface SearchKey {
  key: string
  metaKey: boolean
  altKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
}

/** Where the key was pressed. */
export interface SearchKeyPlace {
  /** A palette, a menu or a dialog over Search, which keeps its own keys. */
  covered: boolean
  /** In Search's field or its results, or on nothing: not another pane's field. */
  here: boolean
  /** On one of Search's buttons (a toggle, Close) rather than the field or a match. */
  onButton: boolean
}

/** What a key does to Search: close it, select another match, open the selected one (beside, in a tab), or nothing. */
export type SearchKeyStep =
  | { kind: "close" }
  | { kind: "select"; key: string }
  | { kind: "open"; row: SearchLineRow; newTab: boolean }

/**
 * The keyboard never has to leave the field: Escape closes Search; ↑/↓ walk the matches, passing over headers and
 * stopping at either end; Enter opens the selected match, ⌘Enter in a tab of its own. Keys typed in another pane's
 * field, chords with ⌥, ⌃ or ⇧, and anything while something is open over Search are left alone.
 */
export function searchKeyStep(event: SearchKey, place: SearchKeyPlace, rows: readonly SearchRow[], selected: number | undefined): SearchKeyStep | undefined {
  if (place.covered) return undefined
  if (event.key === "Escape") return { kind: "close" }
  if (!place.here || event.altKey || event.ctrlKey || event.shiftKey) return undefined
  if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !event.metaKey) {
    const next = stepIndex(rows, selected, event.key === "ArrowDown" ? 1 : -1)
    return next === undefined ? undefined : { kind: "select", key: rows[next]!.key }
  }
  if (event.key !== "Enter" || place.onButton) return undefined
  const row = selected === undefined ? undefined : rows[selected]
  return isLine(row) ? { kind: "open", row, newTab: event.metaKey } : undefined
}
