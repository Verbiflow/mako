import { useSession } from "@/state/session"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ArrowLeftIcon, XIcon } from "lucide-react"
import type { HistoryRow } from "@mako/host/contracts/cloud-history"
import { Action, IconAction } from "@/components/ui/kit"
import { historyBrowser, useHistoryBrowser } from "@/state/cloud-history"
import { search } from "@/state/search"

function description(row: HistoryRow) {
  return [row.owner, row.harness, new Date(row.activity).toLocaleString(), row.session.slice(0, 8)].join(" · ")
}

function heading(row: HistoryRow) {
  return row.title || row.project || "Saved conversation"
}

export function CloudHistoryPane() {
  const { folder, selected, list, parents, page, busy, error } = useHistoryBrowser(s => s)
  const [term, setTerm] = useState("")
  const local = useSession(s => s.elsewhere ? undefined : s.meta?.cwd)
  const scroll = useRef<HTMLDivElement>(null)
  const height = useRef(0)
  const parent = parents.at(-1)
  const query = term.trim().toLowerCase()
  const rows = list?.rows.filter(row => !query || [heading(row), row.project, description(row)].join(" ").toLowerCase().includes(query))
  useLayoutEffect(() => {
    if (folder && folder !== local) search.closeHistory()
  }, [folder, local])
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.stopPropagation()
      search.close()
    }
    window.addEventListener("keydown", escape, true)
    return () => window.removeEventListener("keydown", escape, true)
  }, [])
  useLayoutEffect(() => {
    const view = scroll.current
    if (!view) return
    if (page) view.scrollTop = height.current ? view.scrollHeight - height.current : view.scrollHeight
    else view.scrollTop = 0
    height.current = 0
  }, [page, parent, selected])
  return (
    <div data-search-view data-cloud-history className="absolute inset-0 z-30 flex min-h-0 flex-col bg-surface text-ui">
      <div className="flex h-11 shrink-0 items-center gap-2 px-3">
        {selected || parent ? (
          <IconAction size="xs" label="Back to results" onClick={() => { setTerm(""); void historyBrowser.back() }}>
            <ArrowLeftIcon />
          </IconAction>
        ) : null}
        <span className="min-w-0 flex-1 truncate font-medium">
          {selected ? (parent ? `Fin · ${heading(selected)}` : heading(selected)) : parent ? `Fins of ${heading(parent)}` : folder ? "Project Cloud history" : "Cloud history"}
        </span>
        {folder ? <Action onClick={() => search.history()}>All projects</Action> : null}
        <Action disabled={busy} onClick={() => void historyBrowser.start(folder)}>Refresh</Action>
        <IconAction label="Close history" size="xs" onClick={() => search.close()}><XIcon /></IconAction>
      </div>
      <div className="flex flex-wrap items-center gap-2 bg-raised px-4 py-2 text-label text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{selected ? description(selected) : "Newest first"}</span>
        <span>Saved copies · Read only</span>
      </div>
      {!selected && !error ? (
        <input value={term} onChange={e => setTerm(e.target.value)} aria-label="Filter saved conversations"
          className="mx-4 my-2 h-8 shrink-0 bg-raised px-2 text-ui" placeholder="Filter loaded results by project, device, harness or date" />
      ) : null}
      <div ref={scroll} aria-busy={busy} className="min-h-0 flex-1 overflow-auto px-4 pb-5">
        {error ? <p role="alert" className="py-5">{error}</p> : null}
        {page && selected ? (
          <div data-history-page className="mx-auto max-w-3xl space-y-4 pt-3">
            {page.earlier ? <Action tone="tonal" disabled={busy} onClick={() => {
              height.current = scroll.current?.scrollHeight ?? 0
              void historyBrowser.read(selected, true)
            }}>Load earlier messages</Action> : null}
            {page.lines.map((line, i) => (
              <div key={page.lines.length - i} className="space-y-1">
                <div className="text-label font-medium text-muted-foreground">{line.type === "user" ? "You" : selected.harness}</div>
                <p className="select-text whitespace-pre-wrap wrap-anywhere leading-relaxed">{line.text}</p>
              </div>
            ))}
            {!page.lines.length ? <p>No message text in this part of the saved copy.</p> : null}
          </div>
        ) : rows?.map(row => (
          <div key={row.session} data-history-row className="flex items-center gap-3">
            <button type="button" disabled={busy} className="min-w-0 flex-1 px-2 py-2 text-left hover:bg-fill-hover"
              onClick={() => void historyBrowser.read(row)}>
              <div className="truncate">{heading(row)}</div>
              <div className="truncate text-label text-muted-foreground">{description(row)}</div>
            </button>
            <Action disabled={busy} onClick={() => { setTerm(""); void historyBrowser.fins(row) }}>Fins</Action>
          </div>
        ))}
        {busy ? <p role="status" className="py-3 text-muted-foreground">Loading Cloud history…</p> : null}
        {!selected && list ? (
          <>
            {!busy && !rows?.length ? <p className="py-3">{list.next || query ? "No matches in these results." : parent ? "No saved Fins found." : "No saved conversations found."}</p> : null}
            {list.partial ? <p className="py-2 text-muted-foreground">Some saved copies are unavailable. Refresh when sync finishes.</p> : null}
            {list.next ? <Action tone="tonal" disabled={busy} onClick={() => void historyBrowser.more()}>Show older</Action> : null}
          </>
        ) : null}
      </div>
    </div>
  )
}
