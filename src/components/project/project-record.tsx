import { projectSource } from "@/lib/project-source"
import { ProjectQueueView } from "./project-queue"
import { useState, type ReactNode } from "react"
import { ChevronRightIcon, RefreshCwIcon } from "lucide-react"
import { Action } from "@/components/ui/kit"
import { liveMemory } from "@mako/host/contracts/memory"
import { useProjectRead } from "./use-project-read"
import { readProject, readRules } from "@/state/project-coordination"

export function ProjectRecord({ anchor, onThread, children, remote }: { remote?: boolean; children: (queue: ReactNode, record: ReactNode) => ReactNode; anchor: string; onThread: (id: string) => void }) {
  const { data, status, refresh, offline } = useProjectRead(readProject, anchor, remote)
  const [query, setQuery] = useState("")
  const [expanded, setExpanded] = useState(false)
  const threads = new Map(data?.threads.map(row => [row.threadId, row.title]))
  const evidence = new Map(data?.evidence.map(row => [row.id, row]))
  const source = (id: string) => threads.has(id)
    ? <button type="button" className="text-left text-label text-muted-foreground hover:text-foreground hover:underline" onClick={() => onThread(id)}>{threads.get(id) || "Open thread"} ↗</button>
    : <span className="text-label text-faint">Former thread · {id.slice(0, 8)}</span>
  const finding = (id: string) => {
    const row = evidence.get(id)
    if (!row) return null
    const pointer = projectSource(row.source, row.revision, threads)
    const detail = <div key={id} className="space-y-1 py-2">
      <p>{row.summary}</p>
      <p className="text-label text-muted-foreground">{!pointer.queue && <>{pointer.label} · </>}<code>{row.revision}</code>{row.path && <> · <code>{row.path}</code></>}</p>
      {pointer.thread && <div>{source(pointer.thread)}</div>}
      {pointer.thread !== row.ownerThreadId && <div className="text-label text-muted-foreground">Shared by {source(row.ownerThreadId)}</div>}
    </div>
    return pointer.queue ? <details key={id}>
      <summary className="cursor-pointer py-1 pointer-coarse:min-h-11">Test result · {pointer.label}</summary>
      {detail}
    </details> : detail
  }
  const term = query.trim().toLowerCase()
  const matches = (text: string) => text.toLowerCase().includes(term)
  const decisions = data?.decisions.filter(row => matches(row.summary) || row.evidenceIds.some(id => {
    const item = evidence.get(id)
    return item && matches([item.source, item.summary, item.path, item.revision].join(" "))
  })).reverse() ?? []
  const cited = new Set(decisions.flatMap(row => row.evidenceIds))
  const findings = data?.evidence.filter(row => !cited.has(row.id) && matches([row.source, row.summary, row.path, row.revision].join(" "))).reverse() ?? []
  const visible = expanded || term
  return children(
    data?.queue && <ProjectQueueView queue={data.queue} stale={offline || status === "stale"} />,
    <section className="space-y-2 px-2 [overflow-wrap:anywhere]">
      <div className="flex items-center gap-2">
        <h2 className="flex-1 font-semibold">Shared by threads</h2>
        {!offline && status === "reading" && <span role="status" className="text-label text-faint">Refreshing…</span>}
        {!offline && <Action aria-label="Refresh shared decisions and findings" disabled={status === "reading"} onClick={refresh} className="pointer-coarse:size-11"><RefreshCwIcon />{status === "stale" && "Retry"}</Action>}
      </div>
      {offline ? <p role="status" className="text-muted-foreground">{data ? "Offline. Showing the last decisions and findings received." : "Decisions and findings will load when you reconnect."}</p> : status === "stale" && <p role="status" className="text-muted-foreground">{data ? "Couldn’t refresh. These are the last decisions and findings this device received." : "Couldn’t load decisions and findings. Check your connection and project access, then retry."}</p>}
      {data && <>
        {!data.decisions.length && !data.evidence.length ? <p className="text-label text-muted-foreground">Threads haven’t shared any decisions or findings here.</p> : <>
          {(data.decisions.length + data.evidence.length > 4 || query) && <input type="search" aria-label="Find decisions or sources" placeholder="Find decisions or sources" value={query} onChange={event => setQuery(event.target.value)} className="h-8 w-full bg-fill-hover px-2 placeholder:text-faint pointer-coarse:h-11" />}
          {!decisions.length && !findings.length && <p className="text-muted-foreground">No matching decisions or sources.</p>}
          {decisions.length > 0 && <h3 className="text-label font-medium text-muted-foreground">Decisions</h3>}
          {(visible ? decisions : decisions.slice(0, 3)).map(row => <details key={row.id} className="group/decision">
            <summary className="flex cursor-pointer list-none items-baseline gap-2 py-1 pointer-coarse:min-h-11">
              <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 self-center text-faint group-open/decision:rotate-90" />
              <span className="flex-1">{row.summary}</span>
              <span className="text-label text-muted-foreground">{row.evidenceIds.length === 1 ? "1 source" : row.evidenceIds.length ? `${row.evidenceIds.length} sources` : ""}</span>
            </summary>
            <div className="ml-5 bg-fill-hover px-3 py-2">
              {source(row.ownerThreadId)} <span className="text-label text-faint">· v{row.version}</span>
              {row.evidenceIds.map(finding)}
            </div>
          </details>)}
          {findings.length > 0 && <h3 className="pt-2 text-label font-medium text-muted-foreground">Shared findings</h3>}
          {(visible ? findings : findings.slice(0, 2)).map(row => finding(row.id))}
          {!term && (decisions.length > 3 || findings.length > 2) && <Action aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "Show fewer" : "Show all"}</Action>}
        </>}
        {data.claims.length > 0 && <details>
          <summary className="cursor-pointer py-1 pointer-coarse:min-h-11 text-muted-foreground">Claimed paths ({data.claims.length})</summary>
          {data.claims.map(row => <div key={row.id} className="flex flex-wrap items-baseline justify-between gap-2 py-1 pointer-coarse:min-h-11"><code>{row.path}</code>{source(row.ownerThreadId)}</div>)}
        </details>}
      </>}
    </section>
  )
}

export function ProjectRules({ folder, onThread }: { folder: string; onThread: (id: string) => void }) {
  const { data, status, refresh } = useProjectRead(readRules, folder)
  const [expanded, setExpanded] = useState(false)
  const memories = data?.memories.filter(row => row.scope !== "you" && liveMemory(row)).sort((a, b) => b.confirmedAt - a.confirmedAt)
  if (!data && status === "reading") return null
  if (data && !data.folder && !data.youFolder && !memories?.length) return null
  return <section className="space-y-2 px-2 [overflow-wrap:anywhere]">
    <h2 className="font-semibold">Saved instructions and memory</h2>
    {status === "stale" && <Action onClick={refresh}>{data ? "Refresh saved instructions" : "Retry saved instructions"}</Action>}
    {data?.folder && <details><summary className="cursor-pointer font-medium">Project instructions</summary><p className="whitespace-pre-wrap py-2">{data.folder}</p></details>}
    {data?.youFolder && <details><summary className="cursor-pointer font-medium">Your instructions here</summary><p className="whitespace-pre-wrap py-2">{data.youFolder}</p></details>}
    {(expanded ? memories : memories?.slice(0, 5))?.map(row => <details key={row.id} className="group/note">
      <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 hover:bg-fill-hover pointer-coarse:min-h-11">
        <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-faint group-open/note:rotate-90" />
        <span className="min-w-0 flex-1">{row.topic}</span>
        <span className="text-label text-muted-foreground">{row.kind === "decision" ? "Decision" : "Lesson"}</span></summary>
      <div className="space-y-2 bg-fill-hover p-3">
        <p>{row.lesson}</p>
        {row.quote && <blockquote className="text-muted-foreground">“{row.quote}”</blockquote>}
        <span className="text-label text-muted-foreground">{row.scope === "folder" ? "Project" : "Personal"} · {new Date(row.confirmedAt).toLocaleDateString()}</span>
        {row.by && <Action onClick={() => row.by && onThread(row.by)}>Open source thread</Action>}
      </div>
    </details>)}
    {memories && memories.length > 5 && <Action aria-expanded={expanded} onClick={() => setExpanded(!expanded)} className="pointer-coarse:h-11">
      {expanded ? "Show fewer" : `Show all ${memories.length} memories`}
    </Action>}
  </section>
}
