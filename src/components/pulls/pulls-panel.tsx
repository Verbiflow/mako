import { useEffect, useMemo, useRef, useState } from "react"
import { CircleDotIcon, RotateCwIcon } from "lucide-react"
import { boardReading, multiRepositoryKeys, repositoryKey, type BoardIssue, type BoardKind, type BoardPull } from "@mako/host/contracts/project-pulls"
import { TabReading } from "@/components/stage/side-tab"
import { useListKeys } from "@/components/ui/use-list-keys"
import { IconAction } from "@/components/ui/kit"
import { Skeleton } from "@/components/ui/skeleton"
import { BoardList } from "@/components/pulls/board-list"
import { stepSection } from "@/components/pulls/section-step"
import { ProblemLines } from "@/components/pulls/board-rows"
import { copyReference } from "@/components/pulls/board-words"
import { usePanelFolders } from "@/components/pulls/pulls-offered"
import { openBoardRow } from "@/components/pulls/open-board-row"
import { folderOfRepository, startThreadFromIssue } from "@/components/pulls/start-from-issue"
import { readBoard, useBoardWatch, useIssueBoard, usePullBoard } from "@/state/project-board"
import { setPullsView, usePullsView } from "@/state/pulls-view"
import { desktop } from "@/state/desktop"
import { everyWhileShown } from "@/lib/window-shown"
import { copyAge } from "@/lib/format"

/*
 * The right panel's Pull requests: the current project's, across its repositories, beside Changes. Its tab counts
 * what needs the person (in the attention hue) or what's open; Issues are its second view, a toggle at the tab bar's
 * end beside Read again (`PullsActions`), so the panel is its list with no header row. It reads while it shows, and its
 * tab reads at a glance (`useBoardWatch`).
 */

export function PullsReading() {
  const folders = usePanelFolders()
  const { rows } = usePullBoard(folders)
  const reading = boardReading(rows)
  if (!reading) return null
  return <TabReading words={reading.text} count={reading.text.split(" ")[0]} attention={reading.attention} />
}

const VIEWS = ["pulls", "issues"] as const satisfies readonly BoardKind[]

/**
 * The panel's controls, at the tab bar's end: Issues as a toggle (lit while they show; 1 and 2 pick too) and Read
 * again, whose tooltip says when the list was read.
 */
export function PullsActions() {
  const folders = usePanelFolders()
  const view = usePullsView((state) => state.panel.view)
  const pulls = usePullBoard(folders)
  const issueBoard = useIssueBoard(folders)
  const readAt = (view === "pulls" ? pulls : issueBoard).readAt
  const now = useMinute()
  const issues = view === "issues"
  return (
    <>
      <IconAction
        size="xs"
        label={issues ? "Back to pull requests" : "Issues"}
        keys={[issues ? "1" : "2"]}
        data-pulls-issues
        data-on={issues}
        aria-pressed={issues}
        className="text-faint"
        onClick={() => setPullsView("panel", { view: issues ? "pulls" : "issues", selected: undefined })}
      >
        <CircleDotIcon />
      </IconAction>
      <IconAction
        size="xs"
        label="Read again"
        tip={readAt ? <span>Read again <span className="opacity-60">· read {copyAge(readAt, now)}</span></span> : undefined}
        keys={["R"]}
        data-board-freshness={readAt ? `read ${copyAge(readAt, now)}` : undefined}
        className="text-faint"
        onClick={() => void readBoard(folders, view, "refresh")}
      >
        <RotateCwIcon />
      </IconAction>
    </>
  )
}

function useMinute(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => everyWhileShown(60_000, () => setNow(Date.now())), [])
  return now
}

export function PullsPanel() {
  const folders = usePanelFolders()
  const view = usePullsView((state) => state.panel.view)
  const selected = usePullsView((state) => state.panel.selected)
  useBoardWatch(folders, view, "shown")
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
          <p data-board-empty className="px-2 py-10 text-center text-label text-faint">{view === "pulls" ? "No open pull requests" : "No open issues"}</p>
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

/** The list's shape while its first read is out: a section header and a few dense rows. */
function BoardSkeleton() {
  return (
    <div data-board-loading aria-busy className="flex flex-col gap-1 px-2 pt-2">
      <Skeleton className="mb-2 h-3 w-24" />
      {[72, 58, 80, 64].map((width) => (
        <div key={width} className="flex h-7 items-center gap-2">
          <Skeleton className="size-3.5 shrink-0" />
          <Skeleton className="h-3 w-10 shrink-0" />
          <Skeleton className="h-3" style={{ width: `${width}%` }} />
        </div>
      ))}
    </div>
  )
}
