import { useMemo, useRef, useState } from "react"
import { multiRepositoryKeys, repositoryKey, type BoardIssue, type BoardKind, type BoardPull } from "@mako/host/contracts/project-pulls"
import { useListKeys } from "@/components/ui/use-list-keys"
import { BoardList } from "@/components/pulls/board-list"
import { BoardSkeleton } from "@/components/pulls/board-skeleton"
import { stepSection } from "@/components/pulls/section-step"
import { ProblemLines } from "@/components/pulls/board-rows"
import { copyReference } from "@/components/pulls/board-words"
import { usePanelFolders } from "@/components/pulls/pulls-offered"
import { openBoardRow } from "@/components/pulls/open-board-row"
import { folderOfRepository, startThreadFromIssue } from "@/components/pulls/start-from-issue"
import { useMinute } from "@/components/pulls/use-minute"
import { readBoard, useIssueBoard, usePullBoard } from "@/state/project-board"
import { setPullsView, usePullsView } from "@/state/pulls-view"
import { desktop } from "@/state/desktop"

const VIEWS = ["pulls", "issues"] as const satisfies readonly BoardKind[]

/** The Pull requests panel's list and its keys, read as the panel first draws (`PullsPanel`, which watches the board). */
export function PullsPanelList() {
  const folders = usePanelFolders()
  const view = usePullsView((state) => state.panel.view)
  const selected = usePullsView((state) => state.panel.selected)
  const pulls = usePullBoard(folders)
  const issues = useIssueBoard(folders)
  const board = view === "pulls" ? pulls : issues
  const now = useMinute()
  const root = useRef<HTMLDivElement>(null)
  const [focused, setFocused] = useState(false)
  const rows: readonly (BoardPull | BoardIssue)[] = board.rows
  const byKey = useMemo(() => new Map(rows.map((row) => [row.key, row])), [rows])
  const multi = useMemo(() => multiRepositoryKeys(board.projects), [board.projects])
  const pick = (next: BoardKind) => setPullsView("panel", { view: next, selected: undefined })
  const start = (issue: BoardIssue) => {
    const folder = folderOfRepository(board.projects, repositoryKey(issue.repository))
    if (folder) void startThreadFromIssue(issue, folder)
  }
  // The panel's keys while focus is in it: the conversation's keys stay the conversation's.
  useListKeys({
    root,
    enabled: focused,
    selected,
    onSelect: (key) => setPullsView("panel", { selected: key }),
    onOpen: (key) => { const row = byKey.get(key); if (row) openBoardRow(row, multi) },
    views: { count: VIEWS.length, pick: (index) => pick(VIEWS[index]!) },
    onKey: (event, key, typing) => {
      if (typing || event.metaKey || event.ctrlKey || event.altKey) return false
      const row = key ? byKey.get(key) : undefined
      if (event.key === "o" && row) { void desktop.openUrl(row.url); return true }
      if (event.key === "c" && row) { copyReference(row); return true }
      if (event.key === "t" && row && !("head" in row)) { start(row); return true }
      if (event.key === "r") { void readBoard(folders, view, "refresh"); return true }
      if (event.key === "]" || event.key === "[") return stepSection(root.current, "panel", key, event.key === "]" ? 1 : -1, (next) => setPullsView("panel", { selected: next }))
      return false
    },
  })
  return (
    <div
      ref={root}
      data-pulls-panel
      className="flex h-full min-h-0 flex-col"
      onFocus={() => setFocused(true)}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) }}
    >
      <div className="@container/list min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pt-1 pb-4">
        <ProblemLines repositories={board.repositories} folders={folders} kind={view} />
        {board.loading ? (
          <BoardSkeleton />
        ) : rows.length === 0 && !board.repositories.some((repository) => repository.problem) ? (
          <p data-board-empty className="px-2 py-10 text-center text-ui text-muted-foreground">
            {!folders.length ? "Open a project on a connected device to see its GitHub activity."
              : !board.repositories.length ? "Open a project with a GitHub repository to see its activity."
              : view === "pulls" ? "No open pull requests" : "No open issues"}
          </p>
        ) : (
          <BoardList
            place="panel"
            kind={view}
            rows={rows}
            projects={board.projects}
            now={now}
            selected={selected}
            onSelect={(key) => setPullsView("panel", { selected: key })}
            onOpen={(key) => { const row = byKey.get(key); if (row) openBoardRow(row, multi) }}
            onStart={start}
          />
        )}
      </div>
    </div>
  )
}
