import type { ReactNode } from "react"
import { toast } from "sonner"
import {
  ArrowUpRightIcon,
  CheckIcon,
  CircleCheckIcon,
  CircleDotIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  MessageSquarePlusIcon,
  MessagesSquareIcon,
  XIcon,
} from "lucide-react"
import {
  checksWords,
  needsYou,
  problemWords,
  pullSection,
  pullTrouble,
  rowCode,
  type BoardIssue,
  type BoardPull,
  type BoardKind,
  type BoardRepository,
} from "@mako/host/contracts/project-pulls"
import { pullNote } from "@/components/pulls/board-words"
import { ListRow, ROW_AGE, ROW_META, ROW_TITLE, RowEnd } from "@/components/ui/list"
import { Action, IconAction } from "@/components/ui/kit"
import { Spinner } from "@/components/ui/spinner"
import { desktop } from "@/state/desktop"
import { readBoard } from "@/state/project-board"
import { formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"

/*
 * The rows the Pull requests panel and page share: a state glyph, the code (`#12`, or `name#12` in a project of
 * several repositories) at one measured width, the title, the checks, and the age, which gives way to the row's
 * actions under the pointer or the keyboard. The panel's row is the dense one (32px, the row size): its glyph carries
 * the state, so its checks show only while they run or fail.
 */

/** What the glyph says: hue only where it means something (open, failing, conflicting); merged and draft stay quiet. */
export function PullGlyph({ pull }: { pull: BoardPull }) {
  const trouble = pullTrouble(pull)
  const [Icon, tone, label] =
    pull.state === "merged" ? [GitMergeIcon, "text-muted-foreground", "Merged"]
    : pull.state === "closed" ? [GitPullRequestClosedIcon, "text-faint", "Closed"]
    : pull.draft ? [GitPullRequestDraftIcon, "text-faint", "Draft"]
    : trouble === "checks" ? [GitPullRequestIcon, "text-negative", "Checks failing"]
    : trouble === "conflicts" ? [GitPullRequestIcon, "text-negative", "Conflicts with its base"]
    : [GitPullRequestIcon, "text-positive", "Open"]
  return (
    <span className="flex w-4 shrink-0 justify-center" title={label}>
      <Icon aria-label={label} className={cn("size-3.5", tone)} />
    </span>
  )
}

export function IssueGlyph({ issue }: { issue: BoardIssue }) {
  const open = issue.state === "open"
  const Icon = open ? CircleDotIcon : CircleCheckIcon
  return (
    <span className="flex w-4 shrink-0 justify-center" title={open ? "Open" : "Closed"}>
      <Icon aria-label={open ? "Open" : "Closed"} className={cn("size-3.5", open ? "text-positive" : "text-muted-foreground")} />
    </span>
  )
}

/**
 * `✓ 7`, `✕ 2/7`, a turning `3/7` while they run; nothing when the head reports none or wasn't read. `compact`
 * leaves out checks that all passed, where the row's glyph and section already say so.
 */
function ChecksCell({ pull, compact = false }: { pull: BoardPull; compact?: boolean }) {
  if (pull.state !== "open") return null
  const words = checksWords(pull.checks)
  if (!words || (compact && words.tone === "positive")) return null
  const Icon = words.tone === "positive" ? CheckIcon : XIcon
  const checks = pull.checks!
  const title = checks.failed ? `${checks.failed} of ${checks.total} checks failing` : checks.running ? `${checks.running} of ${checks.total} checks running` : `All ${checks.total} checks passed`
  return (
    <span title={title} aria-label={title} className={cn("tabular flex shrink-0 items-center gap-0.5 text-label",
      words.tone === "positive" ? "text-positive" : words.tone === "negative" ? "text-negative" : "text-faint")}>
      {words.tone === "faint" ? <Spinner aria-hidden className="size-3" /> : <Icon aria-hidden className="size-3" />}
      {compact ? words.text : checks.running && !checks.failed ? `${checks.running} running` : `${words.text} ${checks.failed ? "failed" : "passed"}`}
    </span>
  )
}

/** What a row's age cell says: when it merged or closed, else when it last moved. */
function age(row: { state: string; closedAt?: number; updatedAt: number }): string {
  return formatRelative(row.state === "open" ? row.updatedAt : row.closedAt ?? row.updatedAt)
}

/** The side panel's row: 32px, its cells close. */
const DENSE_ROW = "h-8 gap-2"

/** A row's one action under the pointer: out to GitHub, drawn as a way out rather than the row's own glyph again. */
function OpenOnGitHub({ url }: { url: string }) {
  return (
    <IconAction size="xs" label="Open on GitHub" keys={["O"]} onClick={() => void desktop.openUrl(url)}>
      <ArrowUpRightIcon />
    </IconAction>
  )
}

/** An issue row's way into Mako: a new Thread holding the issue as its first message's context (`startThreadFromIssue`). */
function StartThread({ onStart }: { onStart: () => void }) {
  return (
    <IconAction size="xs" label="Start a Thread" keys={["T"]} data-start-thread onClick={(event) => { event.stopPropagation(); onStart() }}>
      <MessageSquarePlusIcon />
    </IconAction>
  )
}

/** How many Threads are linked to an issue (`thread-issues.ts`); nothing when none are. */
function IssueThreadsCell({ issue }: { issue: BoardIssue }) {
  if (!issue.threads) return null
  const words = `${issue.threads} ${issue.threads === 1 ? "Thread" : "Threads"}`
  return (
    <span data-issue-threads={issue.threads} title={words} className="tabular flex shrink-0 items-center gap-0.5 text-label text-faint">
      <MessagesSquareIcon aria-label={words} className="size-3" />
      {issue.threads}
    </span>
  )
}

interface RowProps {
  selected: boolean
  multi: ReadonlySet<string>
  width: string
  onSelect: () => void
  onOpen: () => void
  /** The page's wider row: author and project. */
  wide?: { project?: string }
}

export function PullRow({ pull, selected, multi, width, onSelect, onOpen, wide }: RowProps & { pull: BoardPull }) {
  const note = pullNote(pull)
  return (
    <ListRow
      check={wide ? { label: pull.title, revision: pull.url } : undefined}
      rowKey={pull.key}
      selected={selected}
      data-pull={pull.key}
      data-pull-section={pullSection(pull)}
      className={wide ? "h-auto min-h-14 py-2" : DENSE_ROW}
      onClick={onSelect}
      onDoubleClick={onOpen}
      onKeyDown={(event) => { if (!wide && event.key === " ") { event.preventDefault(); onOpen() } }}
    >
      <PullGlyph pull={pull} />
      {wide ? (
        <div className="min-w-0 flex-1">
          <div className={cn("truncate text-ui font-medium", pull.state !== "open" && "text-muted-foreground")} title={pull.title}>{pull.title}</div>
          <div className="flex flex-wrap items-center gap-x-2 text-label text-muted-foreground">
            <span className="tabular max-w-full truncate">{rowCode(pull, multi)}</span>
            {pull.mine || pull.author ? <span data-pull-author className="max-w-32 truncate" title={pull.author}>{pull.mine ? "You" : pull.author}</span> : null}
            {wide.project ? <span className={cn(ROW_META, "hidden max-w-32 @2xl/list:block")}>{wide.project}</span> : null}
            {note && (pull.reviewRequested || pull.fixing || pullTrouble(pull) !== "checks") ? <span data-pull-note className={cn("max-w-full truncate", needsYou(pull) && "text-attention")}>{note}</span> : null}
            <ChecksCell pull={pull} />
          </div>
        </div>
      ) : (
        <>
          <span style={{ width }} className="tabular shrink-0 text-label text-faint">{rowCode(pull, multi)}</span>
          <span className={cn(ROW_TITLE, "flex-1 text-row", pull.state !== "open" && "text-foreground/70")}>{pull.title}</span>
          {note ? <span data-pull-note className={cn(ROW_META, "hidden shrink-0 @md/list:block", needsYou(pull) && "text-attention/90")}>{note}</span> : null}
          <ChecksCell pull={pull} compact />
        </>
      )}
      <RowEnd
        className={wide ? "w-14" : "w-10"}
        age={<span className={cn(ROW_AGE, "w-auto")}>{age(pull)}</span>}
        actions={<OpenOnGitHub url={pull.url} />}
      />
    </ListRow>
  )
}

export function IssueRow({ issue, selected, multi, width, onSelect, onOpen, onStart, wide }: RowProps & { issue: BoardIssue; onStart?: () => void }) {
  return (
    <ListRow
      check={wide ? { label: issue.title, revision: issue.url } : undefined}
      rowKey={issue.key}
      selected={selected}
      data-issue={issue.key}
      className={wide ? undefined : DENSE_ROW}
      onClick={onSelect}
      onDoubleClick={onOpen}
    >
      <IssueGlyph issue={issue} />
      <span style={{ width }} className="tabular shrink-0 text-label text-faint">{rowCode(issue, multi)}</span>
      <span className={cn(ROW_TITLE, !wide && "text-row", "flex-1", issue.state !== "open" && "text-foreground/70")}>{issue.title}</span>
      {issue.labels.length ? <span className={cn(ROW_META, "hidden max-w-28 shrink-0 @md/list:block")}>{issue.labels.slice(0, 2).join(", ")}</span> : null}
      {wide?.project ? <span className={cn(ROW_META, "hidden max-w-32 shrink-0 @xl/list:block")}>{wide.project}</span> : null}
      <IssueThreadsCell issue={issue} />
      <RowEnd
        className={wide ? "w-14" : "w-12"}
        age={<span className={cn(ROW_AGE, "w-auto")}>{age(issue)}</span>}
        actions={<>{onStart ? <StartThread onStart={onStart} /> : null}<OpenOnGitHub url={issue.url} /></>}
      />
    </ListRow>
  )
}

/**
 * A repository that couldn't be read: one quiet line, its name and why, and the one thing that fixes it. A limit or
 * an outage clears itself with the next reading, so it offers nothing to press.
 */
export function ProblemLines({ repositories, folders, kind }: { repositories: readonly BoardRepository[]; folders: readonly string[]; kind: BoardKind }) {
  const failed = repositories.filter((repository) => repository.problem)
  if (!failed.length) return null
  return (
    <div data-board-problems className="flex flex-col pb-1">
      {failed.map((repository) => (
        <p key={repository.name} data-board-problem={repository.name} className="flex min-h-8 items-center gap-2 px-2 text-label text-faint">
          <span className="min-w-0 flex-1 wrap-anywhere" title={`${repository.name} couldn't be read: ${problemWords(repository.problem!)}`}>
            <span className="text-muted-foreground">{repository.name}</span> couldn't be read: {problemWords(repository.problem!)}
          </span>
          <ProblemFix repository={repository} folders={folders} kind={kind} />
        </p>
      ))}
    </div>
  )
}

function ProblemFix({ repository, folders, kind }: { repository: BoardRepository; folders: readonly string[]; kind: BoardKind }): ReactNode {
  const fix = (label: string, run: () => void) => <Action size="xs" tone="quiet" className="shrink-0 text-label" onClick={run}>{label}</Action>
  switch (repository.problem?.kind) {
    case "signed-out":
      return fix("Sign in", () => {
        void navigator.clipboard.writeText("gh auth login")
        toast.success("Copied gh auth login", { description: "Run it in Terminal once; Mako uses that sign-in." })
      })
    case "no-cli":
      return fix("Install", () => void desktop.openUrl("https://cli.github.com"))
    case "no-access":
      return fix("Open on GitHub", () => void desktop.openUrl(repository.url))
    case "unreachable":
      return fix("Retry", () => void readBoard(folders, kind, "refresh"))
    default:
      return null
  }
}
