import { useWindowRoutes } from "@/state/window-routes"
import { useEffect, useState } from "react"
import { CheckIcon, ExternalLinkIcon, XIcon } from "lucide-react"
import { needsYou, rowCode, type BoardIssue, type BoardPull, type BoardPullDetail } from "@mako/host/contracts/project-pulls"
import { Prose } from "@/components/transcript/markdown"
import { Action, IconAction, Keys } from "@/components/ui/kit"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { PullGlyph, IssueGlyph } from "@/components/pulls/board-rows"
import { pullNote } from "@/components/pulls/board-words"
import { openBoardRow } from "@/components/pulls/open-board-row"
import { readBoardPull } from "@/state/project-board"
import { CodePiece } from "@/components/ui/code-piece"
import { chunk } from "@/lib/code-chunk"
import { formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"
import { desktop } from "@/state/desktop"

/*
 * The page's preview of the selected row, on the page's right: what it is, where it stands, its checks and reviews,
 * and its description. Enter opens a pull request as a tab; the preview reads its words when it's shown, never again
 * on its own. An issue's shows its description and the Threads linked to it, read again when the host says its links
 * changed, and Start a Thread (T).
 */

type Detail = { key: string; detail?: BoardPullDetail; failed?: true }

/**
 * An issue's words and Threads, code of its own read as an issue is first previewed: kept out of the desk's first
 * paint, and out of `desk/pieces.ts`, whose every piece a check of the rail's identity row bundles.
 */
const issueFactsCode = chunk(() => import("@/components/pulls/issue-details"))

function usePullDetail(pull: BoardPull | undefined, attempt: number): Detail | undefined {
  const [held, setHeld] = useState<Detail>()
  const key = pull && JSON.stringify([pull.key, pull.updatedAt, attempt])
  const repository = pull?.repository
  const number = pull?.number
  useEffect(() => {
    if (!key || !repository || number === undefined) return
    let current = true
    // A short pause, so walking the list with j/k doesn't read every row it passes.
    const timer = window.setTimeout(() => {
      readBoardPull({ repository, number }).then(
        (detail) => { if (current) setHeld({ key, detail }) },
        () => { if (current) setHeld({ key, failed: true }) },
      )
    }, 250)
    return () => { current = false; window.clearTimeout(timer) }
  }, [key, repository, number])
  return held?.key === key ? held : undefined
}

export function BoardPreview({ row, multi, project, onStart }: { row: BoardPull | BoardIssue; multi: ReadonlySet<string>; project?: string; onStart?: (issue: BoardIssue) => void }) {
  const pull = "head" in row ? row : undefined
  const issue = "head" in row ? undefined : row
  const [attempt, setAttempt] = useState(0)
  const held = usePullDetail(pull, attempt)
  const routed = useWindowRoutes((state) => state.routes !== null)
  return (
    <aside key={row.key} data-board-preview={row.key} aria-label="Preview" className="flex h-[36%] min-h-0 @3xl/board:h-auto @3xl/board:w-[min(420px,38%)] shrink-0 flex-col overflow-y-auto overscroll-contain bg-shell/40 px-5 pt-5 pb-16">
      <div className="flex items-center gap-2 text-label text-faint">
        {pull ? <PullGlyph pull={pull} /> : issue ? <IssueGlyph issue={issue} /> : null}
        <span className="tabular truncate">{rowCode(row, multi)}</span>
        {project ? <span className="truncate">· {project}</span> : null}
        <span className="flex-1" />
        {!pull || !routed ? <IconAction size="xs" label="Open on GitHub" keys={["O"]} onClick={() => void desktop.openUrl(row.url)}><ExternalLinkIcon /></IconAction> : null}
      </div>
      <h2 className="mt-2 break-words text-title font-semibold text-foreground">{row.title}</h2>
      <p className="mt-1 break-words text-label text-faint">
        {[row.author, pull ? `${pull.head} → ${pull.base}` : undefined, `updated ${formatRelative(row.updatedAt)}`].filter(Boolean).join(" · ")}
      </p>
      {pull ? (
        <>
          {pullNote(pull) ? <p className={cn("mt-2 text-label", needsYou(pull) ? "text-attention" : "text-muted-foreground")}>{pullNote(pull)}</p> : null}
          <div className="mt-4 flex items-center gap-2">
            <Action tone="tonal" size="sm" onClick={() => openBoardRow(pull, multi)}>{routed ? "Open on GitHub" : "Open diff"} <Keys keys={["↵"]} /></Action>
          </div>
          {held?.failed ? (
            <div role="status" className="mt-5 flex flex-wrap items-center gap-2 text-label text-muted-foreground">
              Couldn’t load pull request details.
              <Action size="sm" tone="tonal" onClick={() => setAttempt(value => value + 1)}>Try again</Action>
            </div>
          ) : <PullFacts held={held} />}
        </>
      ) : (
        <>
          {issue?.labels.length ? <p className="mt-2 text-label text-muted-foreground">{issue.labels.join(", ")}</p> : null}
          <div className="mt-4 flex items-center gap-2">
            {issue && onStart ? <Action tone="quiet" size="sm" data-start-thread onClick={() => onStart(issue)}>Start a Thread <Keys keys={["T"]} /></Action> : null}
            <Action tone="quiet" size="sm" onClick={() => void desktop.openUrl(row.url)}>Open on GitHub <Keys keys={["↵"]} /></Action>
          </div>
          {issue ? (
            // The issue's words and Threads load as an issue is first previewed (`issueFactsCode`).
            <CodePiece code={issueFactsCode} what="The issue" fallback={<FactsSkeleton />}>
              {({ IssueDetails }) => <IssueDetails issue={issue} />}
            </CodePiece>
          ) : null}
        </>
      )}
    </aside>
  )
}

function FactsSkeleton() {
  return (
    <div className="mt-6 flex flex-col gap-2">
      <Skeleton className="h-3 w-40" />
      <Skeleton className="h-3 w-56" />
      <Skeleton className="h-3 w-48" />
    </div>
  )
}

function PullFacts({ held }: { held: Detail | undefined }) {
  if (!held?.detail) return <FactsSkeleton />
  const { detail } = held
  const shown = detail.checks.filter((check) => check.state !== "skipped")
  const order = { failed: 0, running: 1, passed: 2, skipped: 3 } as const
  const passed = shown.every(check => check.state === "passed")
  return (
    <>
      <p className="mt-5 text-label text-faint">
        <span className="text-positive">+{detail.additions}</span> <span className="text-negative">−{detail.deletions}</span> in {detail.changedFiles} {detail.changedFiles === 1 ? "file" : "files"}
        {detail.reviews.length ? ` · ${detail.reviews.filter((review) => review.state !== "commented").map((review) => `${review.state === "approved" ? "approved" : "changes"} by ${review.login}`).join(", ") || "commented"}` : ""}
      </p>
      {shown.length ? (
        <details className="mt-5" open={!passed}>
          <summary className="cursor-pointer text-label font-medium text-muted-foreground">
            {passed ? `${shown.length} ${shown.length === 1 ? "check" : "checks"} passed` : "Checks"}
          </summary>
          <ul className="mt-1 flex flex-col">
            {shown.sort((left, right) => order[left.state] - order[right.state]).map((check, index) => (
              <li key={`${check.name}-${index}`} className="flex h-7 items-center gap-2 text-label">
                {check.state === "passed" ? <CheckIcon className="size-3 text-positive" /> : check.state === "failed" ? <XIcon className="size-3 text-negative" /> : <Spinner className="size-3 text-faint" />}
                <span className="sr-only">{check.state}</span>
                {check.url ? (
                  <button type="button" className="min-w-0 truncate text-left text-muted-foreground hover:text-foreground" onClick={() => void desktop.openUrl(check.url!)}>{check.name}</button>
                ) : <span className="min-w-0 truncate text-muted-foreground">{check.name}</span>}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {detail.body.trim() ? <Prose text={detail.body} className={cn("mt-5 text-ui")} /> : null}
    </>
  )
}
