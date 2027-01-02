import { PanelPull } from "./panel-pull"
import { useMemo, useState } from "react"
import {
  multiRepositoryKeys,
  needsYou,
  rowCode,
  type BoardIssue,
  type BoardProject,
  type BoardPull,
} from "@mako/host/contracts/project-pulls"
import { ListSection } from "@/components/ui/list"
import { IssueRow, PullRow } from "@/components/pulls/board-rows"
import { codeWidth } from "@/components/pulls/board-words"
import { useSections } from "@/components/pulls/use-sections"
import { toggleFolded, usePullsView, type BoardPlace } from "@/state/pulls-view"

/*
 * The sections of a board, for the panel and the page alike: pull requests by their next step in a fixed order (or by
 * repository, the page's Display choice), each folding under its header with its count, empty ones left out, merged
 * and closed folded until opened. In the side panel Merged stands open on its latest few, the rest a row away, so the
 * panel reads what just landed without a tall list of it. `[` and `]` step between them (`section-step.ts`).
 */

/** How many merged pull requests the side panel shows before "N more". */
const PANEL_MERGED = 3

type Row = BoardPull | BoardIssue

interface BoardListProps {
  place: BoardPlace
  kind: "pulls" | "issues"
  rows: readonly Row[]
  projects: readonly BoardProject[]
  now: number
  selected?: string
  onSelect: (key: string) => void
  onOpen: (key: string) => void
  /** The page's wider rows: the project each row is of, by repository key. */
  projectOf?: (row: Row) => string | undefined
  /** Start a Thread from an issue; absent where there's no project folder to start it in. */
  onStart?: (issue: BoardIssue) => void
}

export function BoardList({ place, kind, rows, projects, now, selected, onSelect, onOpen, projectOf, onStart }: BoardListProps) {
  const grouping = usePullsView((state) => state[place].grouping)
  const folded = usePullsView((state) => state[place].folded)
  const panel = place === "panel"
  const sections = useSections(kind, rows, panel ? "state" : grouping, now)
  const multi = useMemo(() => multiRepositoryKeys(projects), [projects])
  const [whole, setWhole] = useState<ReadonlySet<string>>(() => new Set())
  // Each section as drawn: folded or open, and the rows it shows. The panel's Merged stands open on its latest few
  // until it's folded by hand or opened in full.
  const drawn = useMemo(() => sections.map((section) => {
    const key = `${kind}:${section.key}`
    const preview = panel && section.key === "merged" && !whole.has(key)
    const closed = folded[key] ?? (preview ? false : section.folded)
    const shown = preview ? section.rows.slice(0, PANEL_MERGED) : section.rows
    return { section, key, closed, shown, rest: section.rows.length - shown.length }
  }), [sections, kind, panel, whole, folded])
  // Measured from the rows drawn: a folded section's longer codes don't push every title right.
  const width = useMemo(() => codeWidth(drawn.flatMap(({ closed, shown }) => closed ? [] : shown.map((row) => rowCode(row, multi)))), [drawn, multi])
  return (
    <>
      {drawn.map(({ section, key, closed, shown, rest }) => (
          <ListSection
            key={key}
            label={section.label}
            count={section.rows.length}
            attention={section.key === "needs-you" || (section.key === "attention" && section.rows.some((row) => "head" in row && needsYou(row)))}
            data-board-section={key}
            folded={closed}
            onFold={() => toggleFolded(place, key, closed)}
            dense={panel}
            className={panel ? "pt-2 first:pt-0" : undefined}
          >
            {shown.map((row) => {
              const props = {
                selected: row.key === selected,
                multi,
                width,
                onSelect: () => onSelect(row.key),
                onOpen: () => onOpen(row.key),
                ...(projectOf && { wide: { project: projectOf(row) } }),
              }
              if (panel && "head" in row) return <PanelPull key={row.key} pull={row} {...props} />
              return "head" in row ? <PullRow key={row.key} pull={row} {...props} /> : <IssueRow key={row.key} issue={row} {...props} {...(onStart && { onStart: () => onStart(row) })} />
            })}
            {rest > 0 ? (
              <button
                type="button"
                data-board-more={key}
                onClick={() => setWhole((current) => new Set(current).add(key))}
                className="pressable flex h-7 items-center pl-8 text-left text-label text-faint transition-colors duration-100 hover:text-foreground"
              >
                {rest} more
              </button>
            ) : null}
          </ListSection>
      ))}
    </>
  )
}
