import { useSession } from "@/state/session"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ArrowLeftIcon, XIcon } from "lucide-react"
import { historyMatch, type CloudHistoryAnswer, type HistoryRow } from "@mako/host/contracts/cloud-history"
import { Action, IconAction } from "@/components/ui/kit"
import { findHistory, historyBrowser, UNKNOWN_PROJECT, useDiscovery, useHistoryBrowser } from "@/state/cloud-history"
import { useCloudHistory } from "@/state/cloud-account"
import { useWindowRoutes } from "@/state/window-routes"
import { formatDay, formatRelative, formatTime } from "@/lib/format"
import { harnessLabel, useHarnessIdentity } from "@/lib/harness-label"
import { search } from "@/state/search"

/** The line under a heading. A row titled by its project doesn't say the project twice. */
function description(row: HistoryRow) {
  return [
    row.parent && `Fin of ${row.parent}`, row.title ? row.project : undefined, row.owner, harnessLabel(row.harness),
    `${formatDay(row.activity)}, ${formatTime(row.activity)}`, row.session.slice(0, 8),
  ].filter(Boolean).join(" · ")
}

function heading(row: HistoryRow) {
  return row.title || row.project || "Saved conversation"
}

const railLink = "flex h-7 w-full items-center pl-2.5 text-left text-label text-faint hover:bg-fill-hover hover:text-muted-foreground"

/** A heading's older Cloud copies: of its `folder`'s project, or of a `cloud` project it has no folder for. */
export function OlderProjectRows({ folder, cloud: project }: { folder?: string; cloud?: string }) {
  const cloud = useCloudHistory()
  const routed = useWindowRoutes(state => state.routes !== null)
  const [shown, setShown] = useState(false)
  if (!cloud || routed) return null
  return shown ? (
    <>
      <SavedSessions surface="rail" term="" folder={folder} cloud={project} />
      <button type="button" className={railLink} onClick={() => setShown(false)}>Hide older copies</button>
    </>
  ) : <button type="button" data-older-project className={railLink} onClick={() => setShown(true)}>Older Cloud copies</button>
}

type List = Extract<CloudHistoryAnswer, { kind: "list" }>

export function SavedSessions({ surface, term, folder, cloud, loaded }: {
  surface: "rail" | "search" | "history"
  term: string
  folder?: string
  cloud?: string
  loaded?: HistoryRow[]
}) {
  const revision = useDiscovery(s => s.revision)
  const [cursors, setCursors] = useState<string[]>([])
  const [page, setPage] = useState<{ revision: number; list?: List }>()
  const after = cursors.at(-1)
  const rail = surface === "rail"
  const results = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (rail && page) results.current?.scrollIntoView({ block: "nearest" })
  }, [page, rail])
  useEffect(() => {
    let current = true
    const load = async () => {
      const list = await findHistory({ kind: "find", term, folder, cloud, after, surface })
      if (current) setPage({ revision, list })
    }
    const timer = setTimeout(() => void load(), rail ? 0 : 180)
    return () => { current = false; clearTimeout(timer) }
  }, [surface, term, folder, cloud, after, revision, rail])
  if (page?.revision !== revision) return null
  const rows = page.list?.rows.filter(row => !loaded?.some(other => other.session === row.session))
  const next = page.list?.next
  if (!rail && !rows?.length && !next && !after) return null
  return (
    <div ref={results} data-saved-sessions={surface} className={rail ? "pl-2" : "shrink-0 px-3 py-1"}>
      <div className="py-1 text-label text-muted-foreground">Older Cloud copies</div>
      {rows?.map(row => (
        <button type="button" key={row.session} title={description(row)} data-saved-session
          className="flex h-7 w-full items-center gap-2 px-1 text-left text-ui hover:bg-fill-hover"
          onClick={() => search.saved(row, surface, folder)}>
          <span className="min-w-0 flex-1 truncate">{heading(row)}</span>
          {/* Another device's Thread found by its words says where they matched; its details stay in the title. */}
          <span className="max-w-1/2 truncate text-label text-muted-foreground">{rail ? formatRelative(row.activity) : row.snippet ? `${row.owner} · ${row.snippet}` : description(row)}</span>
        </button>
      ))}
      {rail && !rows?.length ? <button type="button" className={railLink} onClick={() => search.history(folder)}>Browse Cloud history</button> : null}
      <div className="flex gap-2">
        {after ? <Action onClick={() => setCursors(cursors.slice(0, -1))}>Newer</Action> : null}
        {next ? <Action onClick={() => setCursors([...cursors, next])}>Older</Action> : null}
      </div>
    </div>
  )
}

export function CloudHistoryPane() {
  const { folder, origin, selected, list, parents, page, busy, error } = useHistoryBrowser(s => s)
  const [term, setTerm] = useState("")
  const local = useSession(s => s.elsewhere ? undefined : s.meta?.cwd)
  const scroll = useRef<HTMLDivElement>(null)
  const height = useRef(0)
  const parent = parents.at(-1)
  useHarnessIdentity()
  const query = term.trim().toLowerCase()
  const rows = list?.rows.filter(row => !query || historyMatch(row, query) || description(row).toLowerCase().includes(query))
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
          <IconAction size="xs" label="Back to results" onClick={() => {
            if (origin === "search") search.open()
            else if (origin === "rail") search.close()
            else if (origin === "history") void historyBrowser.start(folder)
            else { setTerm(""); void historyBrowser.back() }
          }}>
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
        {page?.local && selected ? (
          <Action disabled={busy} onClick={() => void historyBrowser.openLocal(selected).then(opened => { if (opened) search.close() })}>Open local Thread</Action>
        ) : null}
        <span>Saved copies · Read only</span>
      </div>
      {!selected && !error ? (
        <input value={term} onChange={e => setTerm(e.target.value)} aria-label="Filter saved conversations"
          className="mx-4 my-2 h-8 shrink-0 bg-raised px-2 text-ui" placeholder="Search older titles on this device and filter loaded copies" />
      ) : null}
      <div ref={scroll} aria-busy={busy} className="min-h-0 flex-1 overflow-auto px-4 pb-5">
        {!selected && !parent && query && !error ? <SavedSessions key={query} surface="history" term={query} folder={folder} loaded={rows} /> : null}
        {error ? (
          <div className="flex flex-col items-start gap-2 py-5">
            <p role="alert">{error}</p>
            {error === UNKNOWN_PROJECT
              ? <Action tone="tonal" onClick={() => search.history()}>All projects</Action>
              : <Action tone="tonal" disabled={busy} onClick={() => void historyBrowser.start(folder)}>Refresh</Action>}
          </div>
        ) : null}
        {page && selected ? (
          <div data-history-page className="mx-auto max-w-3xl space-y-4 pt-3">
            {page.earlier ? <Action tone="tonal" disabled={busy} onClick={() => {
              height.current = scroll.current?.scrollHeight ?? 0
              void historyBrowser.read(selected, true)
            }}>Load earlier messages</Action> : null}
            {page.lines.map((line, i) => (
              <div key={page.lines.length - i} className="space-y-1">
                <div className="text-label font-medium text-muted-foreground">{line.type === "user" ? "You" : harnessLabel(selected.harness)}</div>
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
            {!busy && !rows?.length ? <p className="py-3">{list.next || query ? "No matches on the loaded Cloud pages." : parent ? "No saved Fins found." : "No saved conversations found."}</p> : null}
            {list.partial ? <p className="py-2 text-muted-foreground">Some saved copies are unavailable. Refresh when sync finishes.</p> : null}
            {list.next ? <Action tone="tonal" disabled={busy} onClick={() => void historyBrowser.more(query)}>{query ? "Search older" : "Show older"}</Action> : null}
          </>
        ) : null}
      </div>
    </div>
  )
}
