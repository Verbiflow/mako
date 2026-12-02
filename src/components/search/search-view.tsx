import { memo, useEffect, useMemo, useRef, useState } from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { Action, Blank, IconAction, Keys } from "@/components/ui/kit"
import { search, useSearch } from "@/state/search"
import { viewer } from "@/state/viewer"
import { actions } from "@/state/session"
import { formatRelative, workspaceName } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { FileMatches, SearchResults, ThreadMatches } from "@/lib/types"
import {
  CaseSensitiveIcon,
  MessagesSquareIcon,
  RegexIcon,
  SearchIcon,
  WholeWordIcon,
  XIcon,
} from "lucide-react"
import { Shimmer } from "@/components/ui/shimmer"

const ROW_HEIGHT = 22
const HEADER_HEIGHT = 26

/**
 * Search across the project and every conversation in it.
 *
 * One box for both, because in this app they are one question: "where did that
 * retry logic go" is answered either by the file that holds it or by the
 * conversation where you decided it, and having to pick which before you
 * search is the small tax that stops people searching at all.
 *
 * Results are one flat virtualized list rather than nested scrollers. A repo
 * search can be thousands of rows, and a scroller inside a scroller is the
 * fastest way to make a long result set unnavigable.
 *
 * The keyboard never has to leave the field: ↑/↓ walk the matches (the list
 * scrolls to keep the selected one in view), Enter opens it, ⌘Enter opens it
 * in a tab of its own, Escape closes Search. The selection is kept by row, so
 * it stays on its line while results come back for the same query.
 */
export function SearchView() {
  const open = useSearch((state) => state.open)
  const query = useSearch((state) => state.query)
  const options = useSearch((state) => state.options)
  const results = useSearch((state) => state.results)
  const running = useSearch((state) => state.running)
  const failed = useSearch((state) => state.failed)
  const asked = useSearch((state) => state.asked)
  const input = useRef<HTMLInputElement>(null)
  const view = useRef<HTMLDivElement>(null)
  const rows = useMemo(() => resultRows(failed ? undefined : results), [failed, results])
  const [cursor, setCursor] = useState<string | undefined>(undefined)
  const selected = selectedIndex(rows, cursor)
  const keys = useRef({ rows, selected })
  useEffect(() => {
    keys.current = { rows, selected }
  })

  // Where the keyboard was before Search: closing gives focus back there, so Escape never leaves it on nothing.
  useEffect(() => {
    if (!open) return
    const held = document.activeElement
    const before = held instanceof HTMLElement && held !== document.body ? held : null
    return () => {
      // Once the view is gone: a match opened may have taken focus itself, and keeps it.
      requestAnimationFrame(() => {
        const now = document.activeElement
        if ((!now || now === document.body) && before?.isConnected) before.focus({ preventScroll: true })
      })
    }
  }, [open])

  // The caret in the field as it opens, and again each time it's asked for while open (⌘⇧F from anywhere).
  useEffect(() => {
    if (!open) return
    const take = () => {
      input.current?.focus()
      input.current?.select()
    }
    take()
    // Coming back to the window puts focus on the document, not on whatever
    // had it before — so with this open, typing did nothing until you clicked.
    window.addEventListener("focus", take)
    return () => window.removeEventListener("focus", take)
  }, [open, asked])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      // The palette, a menu or a dialog over Search keeps its own keys.
      if (document.querySelector("[role=dialog], [role=menu]")) return
      if (event.key === "Escape") {
        event.preventDefault()
        search.close()
        return
      }
      const target = event.target instanceof HTMLElement ? event.target : null
      // Keys typed elsewhere (another pane's field) aren't Search's; its field and its results are.
      const here = !target || target === document.body || Boolean(view.current?.contains(target))
      if (!here || event.altKey || event.ctrlKey || event.shiftKey) return
      const { rows, selected } = keys.current
      if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !event.metaKey) {
        const next = stepIndex(rows, selected, event.key === "ArrowDown" ? 1 : -1)
        if (next === undefined) return
        event.preventDefault()
        setCursor(rows[next]!.key)
        return
      }
      // Enter on a toggle or Close is that button's own; on the field or a match it opens the selected match.
      if (event.key !== "Enter" || (target?.closest("button") && !target.closest("[data-search-row]"))) return
      const row = selected === undefined ? undefined : rows[selected]
      if (!row) return
      event.preventDefault()
      openRow(row, event.metaKey)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open])

  if (!open) return null

  const shown = Boolean(!failed && results && !results.error && results.total > 0)
  const active = shown && selected !== undefined ? rows[selected] : undefined
  return (
    <div ref={view} data-search-view className="@container/search absolute inset-0 z-30 flex min-h-0 flex-col bg-surface">
      <div className="flex h-11 shrink-0 items-center gap-2 px-2.5 pt-1.5">
        {/* The field is a tone up from the view, never ruled off from the results under it. */}
        <div className="flex h-8 min-w-0 flex-1 items-center gap-2 bg-raised px-2">
          <SearchIcon className="size-3.5 shrink-0 text-faint" />
          <input
            ref={input}
            value={query}
            role="combobox"
            aria-expanded={shown}
            aria-controls="search-results"
            aria-activedescendant={active ? rowId(active.key) : undefined}
            onChange={(event) => search.setQuery(event.target.value)}
            placeholder="Search this project and its conversations"
            className="h-8 min-w-0 flex-1 bg-transparent text-ui placeholder:text-faint focus:outline-none"
          />
        </div>
        <Toggle
          label="Match case"
          on={Boolean(options.caseSensitive)}
          onClick={() => search.toggle("caseSensitive")}
        >
          <CaseSensitiveIcon />
        </Toggle>
        <Toggle
          label="Whole word"
          on={Boolean(options.wholeWord)}
          onClick={() => search.toggle("wholeWord")}
        >
          <WholeWordIcon />
        </Toggle>
        <Toggle
          label="Regular expression"
          on={Boolean(options.regex)}
          onClick={() => search.toggle("regex")}
        >
          <RegexIcon />
        </Toggle>
        <Toggle
          label="Include conversations"
          on={options.threads !== false}
          onClick={() => search.toggle("threads")}
        >
          <MessagesSquareIcon />
        </Toggle>
        <IconAction label="Close" keys={["Esc"]} size="xs" onClick={() => search.close()}>
          <XIcon />
        </IconAction>
      </div>

      <Summary results={results} running={running} query={query} />

      <div className="min-h-0 flex-1">
        {failed ? (
          <Blank
            icon={<SearchIcon />}
            title="The search didn't finish"
            action={<Action size="sm" className="mt-1" onClick={() => search.again()}>Search again</Action>}
          />
        ) : results?.error ? (
          // The one error a search answers with: a pattern that isn't a regular expression yet, said as it is.
          <Blank
            icon={<RegexIcon />}
            title="Not a regular expression yet"
            body={results.error}
            action={<Action size="sm" className="mt-1" onClick={() => search.toggle("regex")}>Search as plain text</Action>}
          />
        ) : results && results.total > 0 ? (
          <Results
            rows={rows}
            query={results.query}
            selected={selected}
            onOpen={(index, newTab) => {
              const row = rows[index]
              if (!row) return
              setCursor(row.key)
              openRow(row, newTab)
            }}
          />
        ) : query.trim().length < 2 ? (
          <Blank
            icon={<SearchIcon />}
            title="Search everything here"
            body="File contents in this project, and every message in every conversation about it. Two characters is enough to start."
          />
        ) : running ? null : (
          <Blank
            icon={<SearchIcon />}
            title="No matches"
            body={`Nothing in this project or its conversations contains “${query.trim()}”.`}
          />
        )}
      </div>
    </div>
  )
}

/** What was found, how long it took, and what was left out; with matches, the keys that walk and open them. */
function Summary({
  results,
  running,
  query,
}: {
  results?: SearchResults
  running: boolean
  query: string
}) {
  if (query.trim().length < 2) return null
  return (
    <div className="flex h-8 shrink-0 items-center gap-2 px-3 text-label text-faint">
      {running ? (
        <span className=""><Shimmer text="Searching…" /></span>
      ) : results ? (
        <>
          <span className="tabular">
            {results.total} {results.total === 1 ? "match" : "matches"}
          </span>
          {results.files.length > 0 ? (
            <span className="tabular">
              in {results.files.length} {results.files.length === 1 ? "file" : "files"}
            </span>
          ) : null}
          {results.threads.length > 0 ? (
            <span className="tabular">
              and {results.threads.length}{" "}
              {results.threads.length === 1 ? "conversation" : "conversations"}
            </span>
          ) : null}
          <span className="tabular">· {results.elapsed}ms</span>
          {results.truncated ? (
            <span className="text-caution">capped — narrow the query for the rest</span>
          ) : null}
          {results.total > 0 && !results.error ? (
            <span data-search-keys className="ml-auto hidden items-center gap-3 @lg/search:flex">
              <span className="flex items-center gap-1"><Keys keys={["↑", "↓"]} /> move</span>
              <span className="flex items-center gap-1"><Keys keys={["↩"]} /> open</span>
              <span className="flex items-center gap-1"><Keys keys={["⌘", "↩"]} /> new tab</span>
            </span>
          ) : null}
        </>
      ) : null}
    </div>
  )
}

type Row =
  | { kind: "file-header"; key: string; file: FileMatches }
  | { kind: "file-line"; key: string; path: string; line: number; text: string }
  | { kind: "thread-header"; key: string; thread: ThreadMatches }
  | { kind: "thread-line"; key: string; path: string; role: string; text: string }

type LineRowOf = Extract<Row, { kind: "file-line" | "thread-line" }>

/** Every row the list draws, files first, each header followed by its matches. */
function resultRows(results: SearchResults | undefined): Row[] {
  const list: Row[] = []
  if (!results || results.error) return list
  for (const file of results.files) {
    list.push({ kind: "file-header", key: `f:${file.path}`, file })
    for (const line of file.lines) {
      list.push({
        kind: "file-line",
        key: `f:${file.path}:${line.line}`,
        path: file.path,
        line: line.line,
        text: line.text,
      })
    }
  }
  for (const thread of results.threads) {
    list.push({ kind: "thread-header", key: `t:${thread.path}`, thread })
    thread.lines.forEach((line, index) => {
      list.push({
        kind: "thread-line",
        key: `t:${thread.path}:${index}`,
        path: thread.path,
        role: line.role,
        text: line.text,
      })
    })
  }
  return list
}

function isLine(row: Row | undefined): row is LineRowOf {
  return row?.kind === "file-line" || row?.kind === "thread-line"
}

/** The selected match: the row the keyboard left on, else the first match. Headers are never selected. */
function selectedIndex(rows: readonly Row[], cursor: string | undefined): number | undefined {
  const at = cursor === undefined ? -1 : rows.findIndex((row) => row.key === cursor)
  if (at !== -1 && isLine(rows[at])) return at
  const first = rows.findIndex(isLine)
  return first === -1 ? undefined : first
}

/** The next match up or down from `from`, passing over headers; none past either end. */
function stepIndex(rows: readonly Row[], from: number | undefined, by: 1 | -1): number | undefined {
  for (let index = (from ?? -by) + by; index >= 0 && index < rows.length; index += by) if (isLine(rows[index])) return index
  return undefined
}

/** A match opened: a file at its line, a conversation; `newTab` keeps what's showing and opens it beside, in a tab. */
function openRow(row: Row, newTab: boolean) {
  if (row.kind === "file-line") void (newTab ? viewer.openInNewTab(row.path, row.line) : viewer.open(row.path, row.line))
  else if (row.kind === "thread-line") void actions.openSession(row.path, { inNewTab: newTab })
  else return
  search.close()
}

function rowId(key: string): string {
  return `search-row-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`
}

function Results({
  rows,
  query,
  selected,
  onOpen,
}: {
  rows: Row[]
  query: string
  selected: number | undefined
  onOpen: (index: number, newTab: boolean) => void
}) {
  const scroller = useRef<HTMLDivElement>(null)

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) =>
      rows[index]?.kind.endsWith("header") ? HEADER_HEIGHT : ROW_HEIGHT,
    overscan: 16,
    getItemKey: (index) => rows[index]?.key ?? index,
  })

  // The selected match stays in view as the keyboard walks; its file's or conversation's header with it at the top.
  useEffect(() => {
    if (selected === undefined) return
    virtualizer.scrollToIndex(selected, { align: "auto" })
    if (rows[selected - 1]?.kind.endsWith("header")) virtualizer.scrollToIndex(selected - 1, { align: "auto" })
  }, [selected, rows, virtualizer])

  return (
    <div
      ref={scroller}
      id="search-results"
      role="listbox"
      aria-label="Search results"
      className="h-full overflow-y-auto overscroll-contain px-1.5 pb-1.5"
    >
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => {
          const row = rows[item.index]
          if (!row) return null
          return (
            <div
              key={item.key}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                height: item.size,
                transform: `translate3d(0, ${item.start}px, 0)`,
              }}
            >
              {row.kind === "file-header" ? (
                <FileHeader file={row.file} />
              ) : row.kind === "file-line" ? (
                <LineRow
                  id={rowId(row.key)}
                  rowKey={row.key}
                  text={row.text}
                  query={query}
                  gutter={String(row.line)}
                  selected={item.index === selected}
                  index={item.index}
                  onOpen={onOpen}
                />
              ) : row.kind === "thread-header" ? (
                <ThreadHeader thread={row.thread} />
              ) : (
                <LineRow
                  id={rowId(row.key)}
                  rowKey={row.key}
                  text={row.text}
                  query={query}
                  gutter={row.role === "user" ? "you" : row.role === "assistant" ? "agent" : row.role}
                  selected={item.index === selected}
                  index={item.index}
                  onOpen={onOpen}
                />
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

const FileHeader = memo(function FileHeader({ file }: { file: FileMatches }) {
  const name = file.path.split("/").at(-1) ?? file.path
  const dir = file.path.slice(0, Math.max(0, file.path.length - name.length - 1))
  return (
    <div className="flex h-full items-center gap-1.5 px-1.5">
      <span className="shrink-0 truncate text-ui font-medium text-foreground/90">{name}</span>
      <span className="min-w-0 flex-1 truncate text-label text-faint">{dir}</span>
      <span className="tabular shrink-0 text-label text-faint">
        {file.lines.length + file.more}
        {file.more > 0 ? "+" : ""}
      </span>
    </div>
  )
})

const ThreadHeader = memo(function ThreadHeader({ thread }: { thread: ThreadMatches }) {
  return (
    <div className="flex h-full items-center gap-1.5 px-1.5">
      <MessagesSquareIcon className="size-3 shrink-0 text-faint" />
      <span className="truncate text-ui font-medium text-foreground/90">{thread.title}</span>
      <span className="min-w-0 flex-1 truncate text-label text-faint">
        {workspaceName(thread.cwd)}
      </span>
      <span className="tabular shrink-0 text-label text-faint">
        {formatRelative(thread.modified)}
      </span>
    </div>
  )
})

const LineRow = memo(function LineRow({
  id,
  rowKey,
  text,
  query,
  gutter,
  selected,
  index,
  onOpen,
}: {
  id: string
  rowKey: string
  text: string
  query: string
  gutter: string
  selected: boolean
  index: number
  onOpen: (index: number, newTab: boolean) => void
}) {
  return (
    <button
      type="button"
      id={id}
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      data-search-row={rowKey}
      data-selected={selected || undefined}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => onOpen(index, event.metaKey || event.ctrlKey)}
      className={cn(
        // No fade: the selection moves as fast as a held arrow key, and a fading fill trails behind it.
        "flex h-full w-full items-center gap-2 px-1.5 text-left",
        selected ? "bg-fill-selected" : "hover:bg-fill-hover"
      )}
    >
      <span className="tabular w-10 shrink-0 text-right text-label text-faint/70">{gutter}</span>
      <span className={cn("min-w-0 flex-1 truncate font-mono text-label", selected ? "text-foreground" : "text-foreground/75")}>
        <Highlight text={text} query={query} />
      </span>
    </button>
  )
})

/**
 * The matched term, marked.
 *
 * Case-insensitive and literal, matching the default search. A regex search
 * shows its rows unmarked rather than re-running the pattern per row — the
 * line is the answer, and a wrong highlight is worse than none.
 */
function Highlight({ text, query }: { text: string; query: string }) {
  const parts = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return [{ text, hit: false }]
    const out: Array<{ text: string; hit: boolean }> = []
    const lower = text.toLowerCase()
    let cursor = 0
    for (let guard = 0; guard < 40; guard += 1) {
      const at = lower.indexOf(needle, cursor)
      if (at < 0) break
      if (at > cursor) out.push({ text: text.slice(cursor, at), hit: false })
      out.push({ text: text.slice(at, at + needle.length), hit: true })
      cursor = at + needle.length
    }
    out.push({ text: text.slice(cursor), hit: false })
    return out
  }, [query, text])

  return (
    <>
      {parts.map((part, index) =>
        part.hit ? (
          <mark key={index} className=" bg-foreground/20 text-foreground">
            {part.text}
          </mark>
        ) : (
          <span key={index}>{part.text}</span>
        )
      )}
    </>
  )
}

function Toggle({
  label,
  on,
  onClick,
  children,
}: {
  label: string
  on: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <IconAction label={label} size="xs" data-on={on || undefined} onClick={onClick}>
      {children}
    </IconAction>
  )
}
