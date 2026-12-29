import { useRef, useState, type ReactNode } from "react"
import { ListChecksIcon, XIcon } from "lucide-react"
import { Popover } from "radix-ui"
import type { AutomationRunReport } from "@mako/host/contracts/automations"
import { AnchoredPopover, AnchoredTitle } from "@/components/ui/anchored"
import { Action, IconAction } from "@/components/ui/kit"

interface ReviewProps {
  title: string
  kind: "tidy" | "findings"
  count: number
  onOpenChange?: (open: boolean) => void
  children: ReactNode
}

export function AutomationReview({ title, count, children, onOpenChange, kind }: ReviewProps) {
  const anchor = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const [open, setOpen] = useState(false)
  function change(next: boolean) {
    setOpen(next)
    onOpenChange?.(next)
  }
  return (
    <>
      <button ref={anchor} aria-haspopup="dialog" aria-expanded={open} onClick={() => change(!open)} type="button" disabled={!count} data-automation-review={kind} data-tidy-review={kind === "tidy" || undefined} className="pressable flex min-h-10 w-full min-w-0 items-center gap-2.5 text-left hover:bg-fill-hover">
        <ListChecksIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-ui font-medium">{title}</span>
        <span className="shrink-0 text-label text-muted-foreground">{count ? `Review ${count}` : "No suggestions"}</span>
      </button>
      <AnchoredPopover open={open} anchor={anchor} onOpenChange={change}
        className="w-[min(620px,96vw)] overflow-y-auto p-0 motion-reduce:animate-none"
        onOpenAutoFocus={event => {
          if (!(event.target instanceof HTMLElement)) return
          const box = event.target.querySelector<HTMLButtonElement>('[role="checkbox"]:enabled')
          // Focusing the corner button opens its tooltip, which would consume the first Escape.
          event.preventDefault()
          ;(box ?? heading.current)?.focus({ preventScroll: true })
        }}
      >
        <header className="flex items-center gap-2 px-5 pt-4">
          <AnchoredTitle ref={heading} tabIndex={-1} className="min-w-0 flex-1 truncate text-title font-semibold outline-none">{title}</AnchoredTitle>
          <Popover.Close asChild><IconAction label="Close review"><XIcon /></IconAction></Popover.Close>
        </header>
        {children}
      </AnchoredPopover>
    </>
  )
}

/** Results supply text only. The desk owns navigation and only Tidy can render decisions. */
export function FindingsReview({ name, report, onOpen }: { name: string; report: AutomationRunReport; onOpen?: () => void }) {
  if (!report.items) return null
  return (
    <AutomationReview kind="findings" title={name} count={report.items.length}>
      <div className="select-text px-5 pb-4 text-ui [overflow-wrap:anywhere]">
        <p className="font-medium">{report.title}</p>
        <p className="mt-1 text-muted-foreground">{report.summary}</p>
        <ol className="my-3 list-decimal divide-y divide-border border-y border-border pl-5 marker:text-muted-foreground">
          {report.items.map((item, index) => <li key={index} className="py-2">{item}</li>)}
        </ol>
        <div className="flex justify-end gap-2">
          {onOpen && <Action tone="tonal" onClick={onOpen}>Open automation</Action>}
          <Popover.Close asChild><Action>Close</Action></Popover.Close>
        </div>
      </div>
    </AutomationReview>
  )
}
