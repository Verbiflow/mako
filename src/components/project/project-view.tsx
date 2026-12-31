import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { ArrowUpRightIcon, CircleAlertIcon, CircleHelpIcon, CirclePauseIcon, PlusIcon, XIcon } from "lucide-react"
import { ListPage } from "@/components/ui/list"
import { Action } from "@/components/ui/kit"
import { formatRelative } from "@/lib/format"
import { ProjectRecord } from "./project-record"
import { cn } from "@/lib/utils"

export interface ProjectWork {
  id: string
  title: string
  where?: string
  request?: string
  failure?: string
  activityAt?: number
  fin?: boolean
  status: "waiting" | "working" | "failed" | "idle" | "moving" | "offline"
}

const standing = {
  waiting: "Review request", working: "Working", failed: "Failed", moving: "Moving", idle: "", offline: "Offline",
}

interface ProjectProps {
  name: string
  work: ProjectWork[]
  onBack: () => void
  onNew: () => void
  onThread: (id: string) => void
  anchor?: string
  account?: string
  remote?: boolean
  children?: ReactNode
}

function WorkGroup({ label, items, onThread, limit }: {
  label: string
  items: ProjectWork[]
  onThread: ProjectProps["onThread"]
  limit?: number
}) {
  const [more, setMore] = useState(false)
  if (!items.length) return null
  const waiting = items[0].status === "waiting"
  return <section aria-label={label}>
    <h2 className={cn("flex items-baseline gap-2 px-2 py-1 font-semibold", waiting && "text-attention")}>
      {label}<span className="tabular text-label font-normal text-muted-foreground">{items.length}</span>
    </h2>
    {(more || !limit ? items : items.slice(0, limit)).map(({ id, title, status, where, request, failure, activityAt, fin }) => (
      <button key={id} type="button" onClick={() => onThread(id)}
        className={cn("group flex min-h-10 w-full items-start gap-2.5 px-2 py-2 text-left hover:bg-fill-hover focus-visible:bg-fill-selected pointer-coarse:min-h-11", waiting && "bg-attention/5")}>
        <span aria-hidden className="flex size-4 shrink-0 items-center justify-center self-start pt-1 text-faint">
          {waiting ? <CircleHelpIcon className="size-4 text-attention" />
            : status === "failed" ? <CircleAlertIcon className="size-4 text-negative" />
            : status === "offline" ? <CirclePauseIcon className="size-4" />
            : <span className={cn("size-1.5 rounded-full", status === "idle" ? "bg-faint/45" : "bg-positive")} />}
        </span>
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="min-w-0 font-medium">{title}</span>
            <span className={cn("text-label text-muted-foreground", waiting && "text-attention")}>
              {[fin && "Fin", standing[status], where].filter(Boolean).join(" · ")}
            </span>
          </span>
          {waiting && request && <span className="mt-1 block">{request}</span>}
          {status === "failed" && <span className="mt-0.5 line-clamp-2 text-label text-muted-foreground">{failure || "Open thread for details"}</span>}
        </span>
        {activityAt ? <time dateTime={new Date(activityAt).toISOString()} title={`Last activity · ${new Date(activityAt).toLocaleString()}`} className="tabular shrink-0 text-label leading-5 text-muted-foreground">{formatRelative(activityAt)}</time> : null}
        <ArrowUpRightIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-faint group-hover:text-foreground" />
      </button>
    ))}
    {limit && items.length > limit && <Action aria-expanded={more} className="pointer-coarse:h-11" onClick={() => setMore(!more)}>
      {more ? "Show fewer" : `Show ${items.length - limit} more`}
    </Action>}
  </section>
}

export function ProjectView({ name, work, onBack, onNew, onThread, anchor, account, remote, children }: ProjectProps) {
  const pane = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    pane.current?.focus({ preventScroll: true })
  }, [])
  const ordered = [...work].sort((a, b) => (b.activityAt ?? 0) - (a.activityAt ?? 0))
  const layout = (queue?: ReactNode, record?: ReactNode) => (
    <div className={cn("grid items-start gap-6 pt-4", (record || children) && "@[50rem]/list:grid-cols-[minmax(0,1fr)_minmax(19rem,34%)]")}>
      <div data-project-work className="@container min-w-0 space-y-4">
        <WorkGroup label="Needs you" items={ordered.filter(row => row.status === "waiting")} onThread={onThread} />
        {queue}
        <WorkGroup label="In progress" items={ordered.filter(row => row.status === "working" || row.status === "moving")} onThread={onThread} />
        <WorkGroup label="Failed runs" items={ordered.filter(row => row.status === "failed")} limit={3} onThread={onThread} />
        <WorkGroup label="Recent threads" items={ordered.filter(row => row.status === "idle" || row.status === "offline")} limit={8} onThread={onThread} />
        {!work.length && <p className="px-2 text-muted-foreground">No open threads in this project.</p>}
      </div>
      {(record || children) && <aside aria-label="Project context" className="@container min-w-0 space-y-5 [overflow-wrap:anywhere]">
        {children}
        {record}
      </aside>}
    </div>
  )
  return (
    <section ref={pane} tabIndex={-1} data-project-view aria-label={name} className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface text-ui outline-none" onKeyDown={event => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.stopPropagation()
        onBack()
      }
    }}>
      <ListPage
        title={name}
        className="pt-[env(safe-area-inset-top)]"
        actions={<div className="flex shrink-0 items-center gap-1">
          <Action tone="tonal" aria-label="New thread" onClick={onNew} className="pointer-coarse:h-11">
            <PlusIcon /><span>New<span className="hidden @sm/list:inline"> thread</span></span>
          </Action>
          <Action aria-label="Back" title="Back (Esc)" onClick={onBack} className="pointer-coarse:size-11"><XIcon /></Action>
        </div>}
      >
        {anchor ? <ProjectRecord key={JSON.stringify([account, anchor])} anchor={anchor} remote={remote} onThread={onThread}>{layout}</ProjectRecord> : layout()}
      </ListPage>
    </section>
  )
}
