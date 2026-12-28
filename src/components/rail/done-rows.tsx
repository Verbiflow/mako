import { useState, type ReactNode } from "react"
import { ChevronRightIcon } from "lucide-react"
import { WorkGlyph } from "@/components/rail/work-status"
import { cn } from "@/lib/utils"

/** Reopening one row leaves its siblings visible. Completing another closes the group. */
export function useDoneFold(count: number) {
  const [expanded, setExpanded] = useState(0)
  const shown = count > 0 && count <= expanded
  if (expanded && expanded !== count) setExpanded(shown ? count : 0)
  return { shown, toggle: () => setExpanded(shown ? 0 : count) }
}

/** Only mount completed rows when requested, even when a search matches the entire history. */
export function DoneRows<T>({ rows, render }: { rows: readonly T[]; render: (row: T) => ReactNode }) {
  const { shown, toggle } = useDoneFold(rows.length)
  if (!rows.length) return null
  return (
    <>
      <button
        type="button"
        aria-expanded={shown}
        data-threads-done={rows.length}
        onClick={toggle}
        className="pressable mt-1 flex h-7 w-full items-center gap-2 px-2.5 text-left text-label text-faint hover:bg-fill-hover hover:text-muted-foreground"
      >
        <WorkGlyph status="done" />
        {rows.length} done
        <ChevronRightIcon className={cn("size-3 transition-transform duration-200 ease-out", shown && "rotate-90")} />
      </button>
      {shown ? rows.map(render) : null}
    </>
  )
}
