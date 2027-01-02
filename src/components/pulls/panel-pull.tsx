import { ArrowUpRightIcon } from "lucide-react"
import { needsYou, pullSection, pullTrouble, rowCode, type BoardPull } from "@mako/host/contracts/project-pulls"
import { IconAction } from "@/components/ui/kit"
import { ListRow, RowEnd } from "@/components/ui/list"
import { formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"
import { desktop } from "@/state/desktop"
import { PullGlyph } from "./board-rows"
import { pullNote } from "./board-words"

/** A narrow inspector needs the reason even when there is no room beside the title. */
export function PanelPull({ pull, multi, selected, onSelect, onOpen }: {
  pull: BoardPull
  multi: ReadonlySet<string>
  selected: boolean
  onSelect: () => void
  onOpen: () => void
}) {
  const open = pull.state === "open"
  const checks = open ? pull.checks : undefined
  const note = pullNote(pull)
  const countingFailures = pullTrouble(pull) === "checks" && !pull.reviewRequested && !pull.fixing
  const code = rowCode(pull, multi)
  return (
    <ListRow
      rowKey={pull.key}
      selected={selected}
      data-pull={pull.key}
      data-pull-section={pullSection(pull)}
      className="h-auto min-h-12 gap-2 py-1.5"
      onClick={onSelect}
      onDoubleClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === " " && event.target === event.currentTarget) {
          event.preventDefault()
          onOpen()
        }
      }}
    >
      <PullGlyph pull={pull} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 text-label text-muted-foreground">
          <span className="tabular max-w-full truncate" title={code}>{code}</span>
          {note ? <span data-pull-note className={cn("wrap-anywhere", needsYou(pull) && "font-medium text-attention")}>{note}</span> : null}
          {checks?.failed ? <span className="tabular text-negative">{checks.failed}/{checks.total}{countingFailures ? "" : " failed"}</span> : null}
          {checks?.running ? <span className="tabular">{checks.running} running</span> : null}
        </div>
        <button type="button" tabIndex={-1} className={cn("block w-full wrap-anywhere text-left text-ui font-medium hover:underline", open ? "text-foreground" : "text-muted-foreground")}
          title={pull.title} onClick={(event) => { event.stopPropagation(); if (event.detail < 2) onOpen() }} onDoubleClick={(event) => event.stopPropagation()}>
          {pull.title}
        </button>
      </div>
      <RowEnd className="w-9" age={<span className="tabular text-label text-muted-foreground">{formatRelative(open ? pull.updatedAt : pull.closedAt ?? pull.updatedAt)}</span>}
        actions={<IconAction size="xs" label="Open on GitHub" keys={["O"]} onClick={() => void desktop.openUrl(pull.url)}><ArrowUpRightIcon /></IconAction>} />
    </ListRow>
  )
}
