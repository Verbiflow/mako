import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { ArrowLeftIcon, ChevronRightIcon, PlusIcon } from "lucide-react"
import { ProjectAvatar } from "@/components/rail/rail-avatars"
import { Action } from "@/components/ui/kit"
import { cn } from "@/lib/utils"

export interface ProjectWork {
  id: string
  title: string
  where?: string
  status: "waiting" | "working" | "failed" | "idle" | "moving" | "offline"
}

const standing = {
  waiting: "Needs you", working: "Working", failed: "Failed", moving: "Moving", idle: "", offline: "Offline",
}

interface ProjectProps {
  name: string
  folder?: string
  work: ProjectWork[]
  onBack: () => void
  onNew: () => void
  onThread: (id: string) => void
  children?: ReactNode
}

export function ProjectView({ name, folder, work, onBack, onNew, onThread, children }: ProjectProps) {
  const pane = useRef<HTMLElement>(null)
  const [more, setMore] = useState(false)
  useLayoutEffect(() => {
    pane.current?.focus({ preventScroll: true })
  }, [])
  const active = work.filter(row => row.status !== "idle" && row.status !== "offline")
  const recent = work.filter(row => row.status === "idle" || row.status === "offline")
  const rows = (items: ProjectWork[]) => items.map(({ id, title, status, where }) => (
    <button key={id} type="button" onClick={() => onThread(id)} className="group flex min-h-10 w-full items-center gap-3 px-2 py-2 text-left hover:bg-fill-hover pointer-coarse:min-h-11">
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", status === "working" ? "bg-positive" : status === "waiting" || status === "failed" ? "bg-attention" : "bg-faint/45")} />
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <span className="max-w-[40%] truncate text-label text-muted-foreground">{[where, standing[status]].filter(Boolean).join(" · ")}</span>
      <ChevronRightIcon aria-hidden className="size-3.5 text-faint group-hover:text-foreground" />
    </button>
  ))
  return (
    <section ref={pane} tabIndex={-1} data-project-view aria-label={name} className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface text-ui outline-none" onKeyDown={event => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.stopPropagation()
        onBack()
      }
    }}>
      <header className="flex shrink-0 items-center gap-2 px-3 py-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <Action aria-label="Back" size="md" onClick={onBack} className="pointer-coarse:size-11"><ArrowLeftIcon /></Action>
        <ProjectAvatar name={name} folder={folder} className="size-5" />
        <h1 className="min-w-0 flex-1 truncate font-semibold">{name}</h1>
        <Action tone="tonal" size="md" onClick={onNew} className="pointer-coarse:h-11"><PlusIcon />New thread</Action>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto max-w-3xl space-y-7 px-4 pt-5 pb-16 sm:px-8">
          {active.length > 0 && <section><h2 className="mb-1 px-2 font-semibold">Current work</h2>{rows(active)}</section>}
          {children}
          {recent.length > 0 && <section>
            <h2 className="mb-1 px-2 font-semibold">Recent threads</h2>
            {rows(more ? recent : recent.slice(0, 8))}
            {recent.length > 8 && <Action aria-expanded={more} onClick={() => setMore(!more)}>{more ? "Show fewer" : `Show ${recent.length - 8} more`}</Action>}
          </section>}
          {!work.length && <p className="px-2 text-muted-foreground">No open threads in this project.</p>}
        </div>
      </div>
    </section>
  )
}
