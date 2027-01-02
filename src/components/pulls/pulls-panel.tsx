import { CircleDotIcon, RotateCwIcon } from "lucide-react"
import { boardReading } from "@mako/host/contracts/project-pulls"
import { TabReading } from "@/components/stage/side-tab"
import { IconAction } from "@/components/ui/kit"
import { CodePiece } from "@/components/ui/code-piece"
import { BoardSkeleton } from "@/components/pulls/board-skeleton"
import { pullsPanelCode } from "@/components/pulls/pulls-code"
import { usePanelFolders } from "@/components/pulls/pulls-offered"
import { useMinute } from "@/components/pulls/use-minute"
import { readBoard, useBoardWatch, useIssueBoard, usePullBoard } from "@/state/project-board"
import { setPullsView, usePullsView } from "@/state/pulls-view"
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
  const issues = usePullsView((state) => state.panel.view === "issues")
  const reading = issues ? undefined : boardReading(rows)
  if (!reading) return null
  return <TabReading words={reading.text} count={reading.text.split(" ")[0]} attention={reading.attention} />
}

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

/** The panel: it watches the board while it shows, and draws its list once that code is here, its skeleton until then. */
export function PullsPanel() {
  const folders = usePanelFolders()
  const view = usePullsView((state) => state.panel.view)
  useBoardWatch(folders, view, "shown")
  return (
    <CodePiece code={pullsPanelCode} what="Pull requests" fallback={<div data-pulls-panel="loading" className="px-1.5 pt-1"><BoardSkeleton /></div>}>
      {({ PullsPanelList }) => <PullsPanelList />}
    </CodePiece>
  )
}
