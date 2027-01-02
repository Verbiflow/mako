import type { ReactNode } from "react"
import { ChevronRightIcon } from "lucide-react"

/** The whole breadcrumb opens the owning Thread. Without a route, keep the context as text. */
export function InboxSource({ label, onOpen, children }: { label: string; onOpen?: () => void; children: ReactNode }) {
  const line = "flex min-h-11 w-full min-w-0 items-center gap-2 text-left text-label text-muted-foreground"
  if (!onOpen) return <div className={line}>{children}</div>
  return (
    <button type="button" data-fin-open aria-label={label} className={`pressable ${line} active:bg-fill-hover`} onClick={onOpen}>
      {children}
      <ChevronRightIcon aria-hidden className="ml-auto size-4 shrink-0 text-faint" />
    </button>
  )
}
