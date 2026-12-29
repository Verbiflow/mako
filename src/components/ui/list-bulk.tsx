import { useLayoutEffect, useState } from "react"
import { CheckIcon, XIcon } from "lucide-react"
import type { Checks, BulkAction } from "./use-list-bulk"
import { Action, IconAction, Keys } from "./kit"

export interface ListCheck {
  label: string
  revision: string
}

export function CheckCell({ label, revision }: ListCheck) {
  return (
    <button type="button" role="checkbox" aria-checked={false} aria-label={`Select ${label}`} data-list-check={revision} tabIndex={-1}
      title="Select (Space) · Drag or Shift-click for a range · ⌘/Ctrl A for all"
      className="group/check -mx-1 flex w-6 shrink-0 select-none items-center justify-center self-stretch text-faint hover:text-foreground">
      <span className="flex size-3.5 items-center justify-center bg-foreground/15 group-hover/check:bg-foreground/30 group-aria-checked/check:bg-foreground group-aria-checked/check:text-background">
        <CheckIcon aria-hidden strokeWidth={3} className="size-2.5 opacity-0 group-aria-checked/check:opacity-100" />
      </span>
    </button>
  )
}

export function BulkBar({ checks, action }: { checks: Checks; action: BulkAction }) {
  const [count, setCount] = useState(0)
  const [busy, setBusy] = useState(false)
  useLayoutEffect(() => checks.subscribe(() => {
    setCount(checks.selection.size)
    setBusy(checks.busy)
  }), [checks])
  if (!count && !busy) return null
  return (
    <div data-list-bulk={count} className="flex min-h-7 flex-wrap items-center gap-1 px-2 text-label">
      <span role="status" className="tabular mr-1 font-medium">{busy ? "Working…" : `${count} selected`}</span>
      <Action size="xs" tone="solid" disabled={busy} onClick={() => void checks.apply(action)}>{action.label}<Keys keys={["B"]} inverted /></Action>
      <IconAction size="xs" disabled={busy} label="Clear selection" keys={["Esc"]} onClick={() => { checks.clear(); checks.focus(checks.order[0]) }}><XIcon /></IconAction>
      <span className="ml-auto hidden text-faint @lg/list:inline">Space to toggle · Shift ↑ ↓ to extend</span>
    </div>
  )
}
