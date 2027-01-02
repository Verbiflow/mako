import { useMemo, useRef, useState } from "react"
import { RotateCwIcon, SlidersHorizontalIcon } from "lucide-react"
import { multiRepositoryKeys, needsYou, problemWords, repositoryKey, type BoardIssue, type BoardPull } from "@mako/host/contracts/project-pulls"
import { ListPage, ListSearch, ListToolbar, ViewChips, type ListView } from "@/components/ui/list"
import { useListBulk } from "@/components/ui/use-list-bulk"
import { useListKeys } from "@/components/ui/use-list-keys"
import { IconAction } from "@/components/ui/kit"
import { BoardList } from "@/components/pulls/board-list"
import { stepSection } from "@/components/pulls/section-step"
import { ProblemLines } from "@/components/pulls/board-rows"
import { copyReference } from "@/components/pulls/board-words"
import { BoardPreview } from "@/components/pulls/pull-preview"
import { openBoardRow } from "@/components/pulls/open-board-row"
import { folderOfRepository, startThreadFromIssue } from "@/components/pulls/start-from-issue"
import { useProjectGroups } from "@/state/project-settings"
import { readBoard, useBoardWatch, useIssueBoard, usePullBoard } from "@/state/project-board"
import { setPullsView, usePullsView, type BoardGrouping } from "@/state/pulls-view"
import { pullsPane } from "@/state/inbox-view"
import { desktop } from "@/state/desktop"
import { useMinute } from "@/components/pulls/use-minute"

/*
 * Pull requests across every project, over the conversation as the Inbox is: the same sections and rows as the
 * panel (by next step: Ready to merge, Needs attention, Waiting on checks, Draft, then the week's merged and closed),
 * wider (author, project), with views (All, Needs you, Mine, Issues), a search, Group by repository (g), and a preview
 * of the selected row on the page's right. j/k walk, [ and ] step between sections, Enter opens a pull request as a
 * tab, T starts a Thread from an issue; Escape goes back.
 */

type Filter = "all" | "needs" | "mine" | "issues"

const projectName = (folder: string) => folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder

function matches(row: BoardPull | BoardIssue, query: string): boolean {
  if (!query) return true
  const text = query.toLowerCase().replace(/^#/, "")
  return row.title.toLowerCase().includes(text) || String(row.number).startsWith(text) || row.repository.toLowerCase().includes(text) || (row.author?.toLowerCase().includes(text) ?? false)
}

export function PullsPage({ given }: { given?: readonly string[] }) {
  const { active } = useProjectGroups()
  const folders = given ?? active
  const [filter, setFilter] = useState<Filter>("all")
  const [query, setQuery] = useState("")
  const kind = filter === "issues" ? "issues" : "pulls"
  useBoardWatch(folders, kind, "shown")
  const pulls = usePullBoard(folders)
  const issues = useIssueBoard(folders)
  const board = kind === "pulls" ? pulls : issues
  const selected = usePullsView((state) => state.page.selected)
  const grouping = usePullsView((state) => state.page.grouping)
  const now = useMinute()
  const root = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)

  // A repository two projects share is one: its project, for the row's cell, is the first that lists it.
  const projectOfRepository = useMemo(() => {
    const by = new Map<string, string>()
    for (const project of board.projects) for (const key of project.repositories) if (!by.has(key)) by.set(key, projectName(project.folder))
    return by
  }, [board.projects])
  const multi = useMemo(() => multiRepositoryKeys(board.projects), [board.projects])
  const rows: (BoardPull | BoardIssue)[] = useMemo(() => {
    const all: readonly (BoardPull | BoardIssue)[] = board.rows
    return all.filter((row) => matches(row, query) && (
      filter === "needs" ? "head" in row && needsYou(row)
      : filter === "mine" ? "head" in row && row.mine
      : true))
  }, [board.rows, filter, query])
  const byKey = useMemo(() => new Map(rows.map((row) => [row.key, row])), [rows])
  const shown = selected ? byKey.get(selected) : undefined

  const openPulls = pulls.rows.filter((row) => row.state === "open")
  const openIssues = issues.rows.filter(row => row.state === "open").length
  const needs = openPulls.filter(needsYou).length
  const mine = openPulls.filter((row) => row.mine).length
  const views: ListView<Filter>[] = [
    { value: "all", label: "All", count: openPulls.length || undefined },
    { value: "needs", label: "Needs you", count: needs || undefined, attention: true },
    { value: "mine", label: "Mine", count: mine || undefined },
    { value: "issues", label: "Issues", count: openIssues || undefined },
  ]
  const pick = (next: Filter) => {
    setFilter(next)
    setPullsView("page", { selected: undefined })
  }
  const openRow = (key: string) => { const row = byKey.get(key); if (row) openBoardRow(row, multi) }
  const start = (issue: BoardIssue) => {
    const folder = folderOfRepository(board.projects, repositoryKey(issue.repository))
    if (folder) void startThreadFromIssue(issue, folder)
  }

  const bulk = useListBulk(root, {
    label: "Copy links",
    scope: JSON.stringify([board.viewer, filter, query]),
    success: count => count === 1 ? "Copied 1 link" : `Copied ${count} links`,
    run: async (picked) => {
      const links = picked.filter(row => byKey.get(row.key)?.url === row.revision)
      if (links.length) await navigator.clipboard.writeText(links.map(row => row.revision).join("\n"))
      return links.map(row => row.key)
    },
  })
  useListKeys({
    root,
    enabled: true,
    selected,
    onSelect: (key) => setPullsView("page", { selected: key }),
    onOpen: openRow,
    onBack: () => pullsPane.close(),
    search,
    views: { count: views.length, pick: (index) => pick(views[index]!.value) },
    onKey: (event, key, typing) => {
      if (typing || event.metaKey || event.ctrlKey || event.altKey) return false
      const row = key ? byKey.get(key) : undefined
      if (event.key === "o" && row) { void desktop.openUrl(row.url); return true }
      if (event.key === "c" && row) { copyReference(row); return true }
      if (event.key === "t" && row && !("head" in row)) { start(row); return true }
      if (event.key === "r") { void readBoard(folders, kind, "refresh"); return true }
      if (event.key === "g") { setPullsView("page", { grouping: grouping === "repository" ? "state" : "repository" }); return true }
      if (event.key === "]" || event.key === "[") return stepSection(root.current, "page", key, event.key === "]" ? 1 : -1, (next) => setPullsView("page", { selected: next }))
      return false
    },
  })

  const repositories = board.repositories.length
  const projectCount = board.projects.filter((project) => project.repositories.length).length
  const noSource = !board.loading && !repositories && !board.rows.length
  const summary = noSource ? undefined : board.loading && !board.rows.length
    ? "Reading…"
    : [
      kind === "pulls" && needs ? `${needs} ${needs === 1 ? "needs" : "need"} you` : undefined,
      kind === "pulls" ? `${openPulls.length} open` : `${openIssues} open ${openIssues === 1 ? "issue" : "issues"}`,
      `${repositories} ${repositories === 1 ? "repository" : "repositories"} in ${projectCount} ${projectCount === 1 ? "project" : "projects"}`,
    ].filter(Boolean).join(" · ")

  return (
    <section data-pulls-page data-loading={board.loading || undefined} className="absolute inset-0 z-30 flex min-h-0 bg-surface @container/board">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col @3xl/board:flex-row">
        <div ref={root} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <ListPage
            bulk={bulk}
            title="Pull requests"
            summary={summary}
            actions={folders.length ? (
              <>
                <IconAction
                  size="sm"
                  label={grouping === "repository" ? (kind === "pulls" ? "Group by next step" : "Group by state") : "Group by repository"}
                  keys={["G"]}
                  aria-pressed={grouping === "repository"}
                  data-group-by-repository={grouping === "repository" || undefined}
                  className={grouping === "repository" ? "bg-fill-selected text-foreground" : undefined}
                  onClick={() => setPullsView("page", { grouping: grouping === "repository" ? "state" : "repository" satisfies BoardGrouping })}
                >
                  <SlidersHorizontalIcon />
                </IconAction>
                <IconAction size="sm" label="Read again" keys={["R"]} onClick={() => void readBoard(folders, kind, "refresh")}><RotateCwIcon /></IconAction>
              </>
            ) : null}
            toolbar={
              <ListToolbar>
                <ViewChips views={views} value={filter} onChange={pick} label="Show" />
                <ListSearch ref={search} placeholder="Search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search" />
              </ListToolbar>
            }
          >
            <ProblemLines repositories={board.repositories} folders={folders} kind={kind} />
            {rows.length === 0 && !board.loading && (board.rows.length > 0 || !board.repositories.some(repository => repository.problem)) ? (
              <p data-board-empty className="py-16 text-center text-ui text-faint">
                {noSource ? board.problem ? problemWords(board.problem) : "No GitHub repositories in these projects"
                  : query ? `Nothing matches "${query}"` : filter === "needs" ? "Nothing needs you" : filter === "mine" ? "None of yours are open" : kind === "pulls" ? "No open pull requests" : "No open issues"}
              </p>
            ) : (
              <BoardList
                place="page"
                kind={kind}
                rows={rows}
                projects={board.projects}
                now={now}
                selected={selected}
                onSelect={(key) => setPullsView("page", { selected: key })}
                onOpen={openRow}
                projectOf={(row) => projectOfRepository.get(repositoryKey(row.repository))}
                onStart={start}
              />
            )}
          </ListPage>
        </div>
        {shown ? <BoardPreview row={shown} multi={multi} project={projectOfRepository.get(repositoryKey(shown.repository))} onStart={start} /> : null}
      </div>
    </section>
  )
}
