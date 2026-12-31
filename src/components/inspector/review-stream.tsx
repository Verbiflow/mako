import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import type { CodeViewDiffItem, DiffLineAnnotation, FileDiffMetadata, SelectedLineRange } from "@pierre/diffs"
import { CodeView, type CodeViewHandle, type CodeViewReactOptions } from "@pierre/diffs/react"
import { CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ChevronsDownUpIcon, ChevronsUpDownIcon, Columns2Icon, CopyIcon, EllipsisIcon, FileIcon as PageIcon, GitBranchIcon, GitCommitHorizontalIcon, Maximize2Icon, MessageSquareIcon, PencilIcon, RefreshCwIcon, Undo2Icon, UsersIcon, WrapTextIcon } from "lucide-react"
import { countedChanges, type TurnChangeLines } from "@mako/host/contracts/turn-changes"
import type { TurnFileWriters, TurnUndoScope } from "@mako/host/contracts/turn-review"
import type { LiveRequest } from "@mako/host/contracts/live-conversations"
import { ImageThumbs } from "@/components/inspector/binary-diff"
import { Annotation, GutterAdd } from "@/components/inspector/review"
import { TurnUndoDialog } from "@/components/inspector/turn-undo-slot"
import { WriterRow } from "@/components/inspector/turn-writers"
import { FoldedTests } from "@/components/inspector/folded-tests"
import { PickedDiffLines } from "@/components/inspector/diff-line-pick"
import { useReviewComments, useCommentTarget, useDraftView } from "@/components/inspector/comment-target"
import { isPickEnd, pickEnd, workspacePath } from "@/lib/line-comments"
import { LineCounts, StatusLetter, UnsureCount } from "@/components/inspector/change-marks"
import { FileIcon } from "@/components/ui/file-icon"
import { Action, IconAction, Toggle } from "@/components/ui/kit"
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "@/components/ui/menu"
import { SearchSelect } from "@/components/ui/search-select"
import { DIFF_THEME } from "@/lib/diff-theme"
import { HighlightPool } from "@/lib/highlight-pool"
import { binarySizes } from "@/lib/git-binary"
import { reviewFolders } from "@/lib/review-folders"
import { foldTestFiles } from "@/lib/test-files"
import { anyUnsure, fileRoot, recordedTurnChanges, type Unsure } from "@/lib/turn-changes"
import { undoneWords } from "@/lib/turn-undone"
import { formatTime } from "@/lib/format"
import { noteKey } from "@/lib/turn-writers"
import { diffQueue, fingerprint, type Loaded, type ReviewRead, type Writers } from "@/lib/review-diffs"
import { cn } from "@/lib/utils"
import type { GitCommitEntry, GitDiff, GitFile } from "@/lib/types"
import { acp, activeLiveAcp, useAcp } from "@/state/acp"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { git as gitActions } from "@/state/git"
import { discardFiles } from "@/state/git-discard"
import { useGitHub } from "@/state/github"
import { setPref, usePrefs } from "@/state/prefs"
import { MatchButton, ReviewBack } from "./review-jumps"
import { reviewFocus, useReviewJumps, type ReviewFocus } from "./use-review-jumps"
import { reviewMatches } from "@/lib/review-matches"
import { draftRevision } from "@/lib/git-file-diff"
import { matchingDrafts } from "@/state/review-drafts"
import { review, useReview } from "@/state/review"
import { offerTurnSteps, releaseReviewTurn, requestedTurn, useReviewScope, type TurnScope } from "@/state/review-scope"
import { changedTurnRows, steppedTurn, turnChoices, turnStepping, type TurnChoice } from "@/state/review-turns"
import { actions, useSession } from "@/state/session"
import { createHook, createStore } from "@/state/store"
import { viewer } from "@/state/viewer"
import { personNow } from "@/state/screen-origin"
import { readWorktreeReview, useRepositoryWorktree } from "@/state/worktrees"

/** Past this many changed lines a file starts folded, as GitHub's review does. */
const LARGE_LINES = 800
/** The custom header's height, so the stream reserves it before measuring. */
const HEADER_HEIGHT = 32

/**
 * Which changes the stream shows: what isn't committed, everything since the
 * branch left its base, what one of the agent's turns changed, or one commit.
 */
type Scope =
  | { kind: "uncommitted" }
  | { kind: "since"; ref: string; label: string }
  | TurnScope
  | { kind: "commit"; hash: string; shortHash: string; subject: string }

const UNCOMMITTED: Scope = { kind: "uncommitted" }
/** Commits the scope menu offers. */
const RECENT_COMMITS = 15

interface Entry extends ReviewRead {
  showWriters?: boolean
}

/** Viewed marks by repository and path, each with the contents it was given for. */
const viewedStore = createStore<{ marks: Readonly<Record<string, string>> }>({ marks: {} })
const useViewed = createHook(viewedStore)
/** Marked before its diff was read: viewed until the file changes after a read. */
const UNREAD = "?"

const viewedKey = (workspace: string, path: string) => `${workspace}\n${path}`

function setViewed(workspace: string, path: string, signature: string | undefined) {
  const marks = { ...viewedStore.get().marks }
  if (signature === undefined) delete marks[viewedKey(workspace, path)]
  else marks[viewedKey(workspace, path)] = signature
  viewedStore.set({ marks })
}

const GENERATED = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|composer\.lock|go\.sum|uv\.lock)$|(^|\/)dist\/|\.min\.(js|css)$|\.map$/

/** Paths already tested, as each status push asks again of every file; a set of changes is far below the cap. */
const generatedPaths = new Map<string, boolean>()
const GENERATED_PATHS = 50_000

/** Lockfiles, build output and minified files: folded with a placeholder until asked for. */
function generated(path: string): boolean {
  let known = generatedPaths.get(path)
  if (known === undefined) {
    if (generatedPaths.size >= GENERATED_PATHS) generatedPaths.clear()
    known = GENERATED.test(path)
    generatedPaths.set(path, known)
  }
  return known
}

function changedLines(file: GitFile): number | null {
  return file.insertions === null || file.deletions === null ? null : file.insertions + file.deletions
}

/** Puts `@path` in the composer, as ⌘↩ in the file palette does: relative to the workspace when the file is inside it. */
function mention(root: string, path: string, folder: string | undefined): void {
  const cwd = folder ?? root
  const absolute = `${root}/${path}`
  const named = absolute.startsWith(`${cwd}/`) ? absolute.slice(cwd.length + 1) : absolute
  window.dispatchEvent(new CustomEvent("mako:insert", { detail: `@${named} ` }))
}

/** What a file shows before its diff is read: the header alone. */
/** Each file's item as the stream's last list built it. */
class BuiltItems {
  private last = new Map<string, BuiltItem>()
  held(path: string): BuiltItem | undefined { return this.last.get(path) }
  /** The items the stream now lists, which the next list is built against. */
  keep(listed: Map<string, BuiltItem>): void { this.last = listed }
}

/** A file's item in the stream and what it was built from. */
interface BuiltItem {
  item: CodeViewDiffItem<undefined>
  entry: Entry | undefined
  open: boolean
  viewed: boolean
  notes: string
  status: GitFile["status"]
  insertions: number | null
  deletions: number | null
}

function placeholder(file: GitFile): FileDiffMetadata {
  return {
    name: file.path,
    type: file.status === "added" || file.status === "untracked" ? "new" : file.status === "deleted" ? "deleted" : "change",
    hunks: [],
    splitLineCount: 0,
    unifiedLineCount: 0,
    isPartial: true,
    deletionLines: [],
    additionLines: [],
  }
}

/** A file's lines in the order its unified diff draws them, each on its side: the lines the arrow keys walk. */
function diffLines(fileDiff: FileDiffMetadata): { lineNumber: number; side: "additions" | "deletions" }[] {
  const lines: { lineNumber: number; side: "additions" | "deletions" }[] = []
  for (const hunk of fileDiff.hunks) {
    let old = hunk.deletionStart
    let next = hunk.additionStart
    for (const content of hunk.hunkContent) {
      if (content.type === "context") {
        for (let index = 0; index < content.lines; index++) lines.push({ lineNumber: next++, side: "additions" })
        old += content.lines
        continue
      }
      for (let index = 0; index < content.deletions; index++) lines.push({ lineNumber: old++, side: "deletions" })
      for (let index = 0; index < content.additions; index++) lines.push({ lineNumber: next++, side: "additions" })
    }
  }
  return lines
}

const rangeKey = (id: string, range: SelectedLineRange) => `${id}\n${range.start}:${range.side ?? ""}-${range.end}:${range.endSide ?? ""}`

function sameLoaded(left: Loaded, right: Loaded): boolean {
  if (left.kind === "diff" && right.kind === "diff") return left.signature === right.signature && left.limited === right.limited
  if (left.kind === "unavailable" && right.kind === "unavailable") return left.reason === right.reason
  if (left.kind === "binary" && right.kind === "binary") return binarySizes(left.diff) === binarySizes(right.diff) && left.diff.after?.image === right.diff.after?.image
  return left.kind === right.kind
}

/**
 * Every changed file in one scroll, the Review layout of Changes, for the
 * scope chosen in its header: what isn't committed (the default), everything
 * since the branch left its base, a turn, or one commit. A turn the
 * transcript asked to review (`reviewTurn`) is the scope until the person
 * picks another one here.
 */
export function ReviewStream({ files, workspace, staged, onReviewInCenter, away }: { away?: boolean; files: readonly GitFile[]; workspace: string; staged: number; onReviewInCenter: () => void }) {
  // A scope belongs to the repository it was chosen in.
  const [chosen, setChosen] = useState<{ workspace: string; scope: Scope }>({ workspace, scope: UNCOMMITTED })
  const requested = useReviewScope((state) => requestedTurn(state.requested, workspace))
  const scope = requested ?? (chosen.workspace === workspace ? chosen.scope : UNCOMMITTED)
  const choose = useCallback((next: Scope) => {
    if (next.kind !== "turn" || next.requestId !== requested?.requestId) releaseReviewTurn()
    setChosen({ workspace, scope: next })
  }, [workspace, requested])
  const [read, setRead] = useState<{ key: string; files: readonly GitFile[] | null; base?: string }>()
  const key = scopeKey(scope)
  // A since scope changes with every edit too, so it is read again with the status; a turn or a commit is fixed.
  const edits = scope.kind === "since" ? files : null

  useEffect(() => {
    if (scope.kind === "uncommitted") return
    let current = true
    void readScope(scope, workspace).then(
      (next) => { if (current) setRead({ key, ...next }) },
      () => { if (current) setRead({ key, files: null }) },
    )
    return () => { current = false }
  }, [edits, key, scope, workspace])

  // "Only this thread's lines" belongs to the turn it was turned on for.
  const [onlyFor, setOnlyFor] = useState<string | null>(null)
  const only = scope.kind === "turn" && onlyFor === key
  const shown = scope.kind === "uncommitted" ? files : read?.key === key ? read.files : undefined
  const base = read?.key === key ? read.base : undefined
  const load = loader(scope, base, only)
  const writers = scope.kind === "turn" && !only ? (path: string) => acp.turnWriters(scope.conversation, scope.requestId, path) : undefined

  // Turn by turn: the open conversation's turns that changed files here, the one shown placed among them.
  const turns = useTurns(workspace)
  const at = scope.kind === "turn" ? turns.findIndex((turn) => turn.scope.requestId === scope.requestId) : -1
  // Newest first: the earlier turn is the next one down the list. From another scope, Earlier is the last turn.
  const turnBy = useCallback((by: 1 | -1) => steppedTurn(turns, at, by), [at, turns])
  const stepTurn = useCallback((by: 1 | -1): boolean => {
    const next = turnBy(by)
    if (next) choose(next.scope)
    return Boolean(next)
  }, [choose, turnBy])
  const stepping = useRef(stepTurn)
  useLayoutEffect(() => {
    stepping.current = stepTurn
  })
  const offered = turns.length > 0
  useEffect(() => (offered ? offerTurnSteps((by) => stepping.current(by)) : undefined), [offered])
  // A step taken from the keyboard leaves the keys in the stream it brings.
  const [keyed, setKeyed] = useState<string | null>(null)
  const stepFromKeys = useCallback((by: 1 | -1) => {
    const next = turnBy(by)
    if (next) {
      setKeyed(scopeKey(next.scope))
      choose(next.scope)
    }
    return Boolean(next)
  }, [choose, turnBy])
  const steps = at !== -1 && turns.length > 1 ? <TurnSteps number={turns[at]!.number} count={turns.length} prompt={turns[at]!.scope.prompt} onStep={stepTurn} /> : null

  const picker = <ScopePicker scope={scope} workspace={workspace} onChoose={choose} />
  const bar = scope.kind === "turn" ? <TurnBar away={away} scope={scope} only={only} onOnly={(on) => setOnlyFor(on ? key : null)} steps={steps} /> : null
  if (shown === undefined || (scope.kind === "since" && shown && !base)) return <ScopeMessage picker={picker} bar={bar} text="Reading…" />
  if (shown === null) return <ScopeMessage picker={picker} bar={bar} text={unreadScope(scope)} />
  if (shown.length === 0 && scope.kind === "turn") return <ScopeMessage picker={picker} bar={bar} text="That turn changed no files." />
  return <ReviewFiles away={away} key={JSON.stringify([workspace, key, only])} files={shown} workspace={workspace} staged={scope.kind === "uncommitted" ? staged : 0} scope={scope} picker={picker} bar={bar} load={load} writers={writers} only={only} onReviewInCenter={onReviewInCenter} onStepTurn={offered ? stepFromKeys : undefined} focusOnMount={keyed === key} />
}

/**
 * "Turn 3 of 7" among the turns that changed files here, between Earlier and Later; `[` and `]` in the stream, and
 * ⌥[ and ⌥] anywhere in the window, step the same way.
 */
function TurnSteps({ number, count, prompt, onStep }: { number: number; count: number; prompt: string; onStep: (by: 1 | -1) => void }) {
  const stepping = turnStepping(number, count)
  return (
    <div role="group" aria-label="Turns" data-turn-steps={`${number}/${count}`} className="flex shrink-0 items-center">
      <IconAction label="Earlier turn" keys={["["]} size="xs" disabled={!stepping.earlier} data-turn-step="earlier" onClick={() => onStep(-1)}>
        <ChevronLeftIcon />
      </IconAction>
      <span role="status" title={prompt || undefined} className="tabular px-0.5 text-muted-foreground">{stepping.words}</span>
      <IconAction label="Later turn" keys={["]"]} size="xs" disabled={!stepping.later} data-turn-step="later" onClick={() => onStep(1)}>
        <ChevronRightIcon />
      </IconAction>
    </div>
  )
}

/**
 * A turn's diffs read from somewhere other than this window's host: the web
 * app on a laptop reads them from the Session's own computer through the
 * account, in the bounded stretches a phone reads, kept on the device.
 */
export interface TurnReads {
  /** A file's diff over the turn; with `only`, the turn's own lines alone. */
  diff: (path: string, only: boolean) => Promise<GitDiff>
  /** Who wrote each changed line of a file's diff. */
  writers: (path: string) => Promise<TurnFileWriters | null>
}

/**
 * One turn as Changes › Turn draws it, for a Session whose checkout isn't
 * this window's (the web app on a laptop): its counts, its bar (Only this
 * thread's lines, Undo) and every file in one scroll, read through
 * `reads`. Nothing here opens, refreshes or discards in a checkout, and
 * comments go to the Session `CommentTargetContext` names.
 */
export function TurnReview({ scope, files, workspace, reads, picker }: { scope: TurnScope; files: readonly GitFile[]; workspace: string; reads: TurnReads; picker: ReactNode }) {
  const key = scopeKey(scope)
  const [onlyFor, setOnlyFor] = useState<string | null>(null)
  const only = onlyFor === key
  const load = useCallback((path: string) => reads.diff(path, only), [reads, only])
  if (files.length === 0) return <ScopeMessage picker={picker} text="That turn changed no files." />
  const bar = <TurnBar scope={scope} only={only} onOnly={(on) => setOnlyFor(on ? key : null)} away />
  return <ReviewFiles key={JSON.stringify([workspace, key, only])} files={files} workspace={workspace} staged={0} scope={scope} picker={picker} bar={bar} load={load} writers={only ? undefined : reads.writers} only={only} away />
}

/** The request a turn scope reviews, as its conversation holds it: its record of changes and its undo. */
function useTurnRequest(scope: Scope): LiveRequest | undefined {
  return useAcp((state) => {
    if (scope.kind !== "turn") return undefined
    const conversation = state.conversations[scope.conversation]
    return conversation?.kind === "live" ? conversation.requests?.find((request) => request.id === scope.requestId) : undefined
  })
}

/**
 * A turn's counts in its header, from its request's record as the line
 * under its answer reads them: the agent's own files and lines, then what
 * is not sure whose. They don't move with "Only this thread's lines",
 * which only redraws the diffs to match them; the bar under them says when
 * the turn was undone.
 */
function TurnCounts({ files, insertions, deletions, unsure }: { files: number; insertions: number | null; deletions: number | null; unsure: Unsure }) {
  return (
    <span role="status" data-turn-counts={files} className="tabular flex min-w-0 items-center gap-2 text-muted-foreground">
      <span className="shrink-0">{files ? `${files} ${files === 1 ? "file" : "files"}` : "No files for sure"}</span>
      <LineCounts insertions={insertions} deletions={deletions} />
      {anyUnsure(unsure) ? (
        <>
          <span aria-hidden className="shrink-0 text-faint">·</span>
          <UnsureCount unsure={unsure} className="min-w-0 truncate" />
        </>
      ) : null}
    </span>
  )
}

/**
 * A turn's bar under the header: "Only this thread's lines", which redraws
 * each diff with every other writer's change on both sides, and undoing the
 * turn, or every change of the Thread, keeping everyone else's lines.
 */
function TurnBar({ scope, only, onOnly, away = false, steps }: { scope: TurnScope; only: boolean; onOnly: (on: boolean) => void; away?: boolean; steps?: ReactNode }) {
  const [undo, setUndo] = useState<TurnUndoScope | null>(null)
  const undone = useTurnRequest(scope)?.undone
  return (
    <div data-turn-bar="" className={cn("flex h-8 shrink-0 items-center gap-2 pr-1.5 text-label", steps ? "pl-1" : "pl-2.5")}>
      {steps}
      <label className="pressable flex min-w-0 cursor-pointer items-center gap-2 text-muted-foreground hover:text-foreground">
        <Toggle label="Only this thread's lines" on={only} onChange={() => onOnly(!only)} />
        <span className="truncate">Only this thread's lines</span>
      </label>
      <div className="ml-auto flex shrink-0 items-center">
        {undone ? (
          <span data-turn-undone="" title={undoneWords(undone)} className="flex h-6 cursor-default items-center gap-1.5 px-2 text-muted-foreground [&_svg]:size-3.5 [&_svg]:text-faint">
            <Undo2Icon />
            {`Undone at ${formatTime(undone.at)}`}
          </span>
        ) : (
          <Action size="xs" tone="ghost" data-undo-turn="" onClick={() => setUndo({ kind: "turn", requestId: scope.requestId })}>
            <Undo2Icon />
            Undo this turn…
          </Action>
        )}
        <Menu modal={false}>
          <MenuTrigger asChild>
            <IconAction label="More ways to undo" size="xs">
              <EllipsisIcon />
            </IconAction>
          </MenuTrigger>
          <MenuContent align="end" className="min-w-56">
            <MenuItem onSelect={() => setUndo({ kind: "thread" })}>
              <Undo2Icon className="size-3.5 text-faint" />
              Undo every change of this thread…
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
      {undo ? (
        <TurnUndoDialog
          conversation={scope.conversation}
          scope={undo}
          prompt={undo.kind === "turn" ? scope.prompt : undefined}
          open
          onOpenChange={(open) => { if (!open) setUndo(null) }}
          onUndone={away ? undefined : () => void actions.refreshGit()}
        />
      ) : null}
    </div>
  )
}

function scopeKey(scope: Scope): string {
  if (scope.kind === "since") return `since:${scope.ref}`
  if (scope.kind === "turn") return `turn:${scope.conversation}:${scope.requestId}`
  if (scope.kind === "commit") return `commit:${scope.hash}`
  return "uncommitted"
}

async function readScope(scope: Exclude<Scope, { kind: "uncommitted" }>, workspace: string): Promise<{ files: readonly GitFile[] | null; base?: string }> {
  if (scope.kind === "since") {
    const since = await gitActions.changedSince(scope.ref)
    return { files: since?.files ?? null, base: since?.base }
  }
  if (scope.kind === "turn") {
    const turn = await acp.turnChanges(scope.conversation, scope.requestId, workspace)
    return { files: turn.root === workspace ? turn.files : null }
  }
  return { files: (await gitActions.commitFiles(scope.hash)).map((file): GitFile => ({ ...file, staged: false })) }
}

function unreadScope(scope: Scope): string {
  if (scope.kind === "since") return `This branch shares no history with ${scope.label.replace(/^Since /, "")}.`
  if (scope.kind === "turn") return "That turn's changes couldn't be read."
  return "This commit couldn't be read."
}

/** What a scope's diffs compare against, as a comment on their lines names it. */
function scopeBase(scope: Scope, only = false): string {
  if (scope.kind === "commit") return `${scope.shortHash}^`
  if (scope.kind === "since") return scope.ref
  if (scope.kind === "turn") return only ? "the start of that turn, with only its own lines changed" : "the start of that turn"
  return "HEAD"
}

function loader(scope: Scope, base: string | undefined, only: boolean): (path: string) => Promise<GitDiff> {
  if (scope.kind === "commit") return (path) => gitActions.commitFileDiff(scope.hash, path)
  if (scope.kind === "turn") return (path) => acp.turnDiff(scope.conversation, scope.requestId, path, only ? { only } : undefined)
  if (scope.kind === "since") return (path) => base ? gitActions.sinceDiff(base, path) : Promise.reject(new Error("Reading where the branch started…"))
  return (path) => gitActions.diff(path)
}

function ScopeMessage({ picker, bar, text }: { picker: ReactNode; bar?: ReactNode; text: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-7 shrink-0 items-center gap-2 px-1.5 text-label text-faint">{picker}</div>
      {bar}
      <p role="status" className="p-3 text-label text-faint">{text}</p>
    </div>
  )
}

/** Each conversation's turns, by its requests and the repository: worked out once per change of its requests, not per streamed token. */
const turnRows = new WeakMap<readonly LiveRequest[], Map<string, string>>()

/** Every finished turn of the open conversation that changed files in this repository, newest first (`changedTurnRows`). */
function useTurns(workspace: string): TurnChoice[] {
  const found = useAcp((state) => {
    const live = activeLiveAcp(state)
    const requests = live?.requests
    if (!live || !requests) return ""
    const byWorkspace = turnRows.get(requests) ?? new Map<string, string>()
    turnRows.set(requests, byWorkspace)
    const held = byWorkspace.get(workspace)
    if (held !== undefined) return held
    const joined = changedTurnRows(live.key, requests, workspace)
    byWorkspace.set(workspace, joined)
    return joined
  })
  return useMemo(() => turnChoices(found), [found])
}

/**
 * The scope menu. Since main is offered on a branch other than the default
 * one, named by GitHub or else by the repository itself; in a Thread's
 * worktree it is the same Since main its branch bar shows.
 */
export function ScopePicker({ scope, workspace, onChoose, turnsOnly = false }: {
  scope: Scope
  workspace: string
  onChoose: (scope: Scope) => void
  /** Only the conversation's turns: a review of a Session whose checkout isn't this window's has no Git of its own here. */
  turnsOnly?: boolean
}) {
  const repository = useSession((state) => state.elsewhere ? undefined : state.git?.root)
  const branch = useSession((state) => state.git?.branch)
  const worktree = useRepositoryWorktree(repository)
  const hosted = useGitHub((state) => state.status?.defaultBranch)
  const turns = useTurns(workspace)
  const lastTurn = turns[0]?.scope ?? null
  const turnHarness = useAcp((state) => {
    const conversation = scope.kind === "turn" ? state.conversations[scope.conversation] : undefined
    return conversation?.kind === "live" ? conversation.session.harness : undefined
  })
  const [since, setSince] = useState<{ ref: string; label: string } | null>(null)
  const [commits, setCommits] = useState<readonly GitCommitEntry[] | null>(null)
  const open = (next: boolean) => {
    if (!next || turnsOnly) return
    void gitActions.log(RECENT_COMMITS).then(setCommits, () => setCommits([]))
    if (worktree) {
      void readWorktreeReview(worktree.path).then(
        (review) => setSince({ ref: review.into ?? review.base, label: `Since ${review.into ?? "it started"}` }),
        () => setSince(null),
      )
      return
    }
    const offer = (name: string | null | undefined) => setSince(name && branch && branch !== name ? { ref: name, label: `Since ${name}` } : null)
    if (hosted) offer(hosted)
    else void gitActions.defaultBranch().then(offer, () => setSince(null))
  }
  const turnOn = scope.kind === "turn" && lastTurn?.requestId === scope.requestId
  const chosenTurn = scope.kind === "turn" ? turns.find((turn) => turn.scope.requestId === scope.requestId) : undefined
  // A turn the transcript asked for that the menu doesn't list (no file of it here yet) is offered by its words, checked.
  const otherTurn = scope.kind === "turn" && !chosenTurn ? scope : null
  const label = scope.kind === "uncommitted" ? "Uncommitted" : scope.kind === "since" ? scope.label : scope.kind === "turn" ? turnOn ? "Last turn" : chosenTurn ? `Turn ${chosenTurn.number}` : "Turn" : scope.shortHash
  return (
    <Menu modal={false} onOpenChange={open}>
      <MenuTrigger asChild>
        <Action size="xs" tone="quiet" aria-label={`Showing: ${scope.kind === "commit" ? `commit ${scope.shortHash}` : label}. Choose what to review`} title={scope.kind === "commit" ? scope.subject : scope.kind === "turn" ? scope.prompt || undefined : undefined} className="max-w-40 gap-1 px-1.5 font-medium">
          {scope.kind === "commit" ? <GitCommitHorizontalIcon /> : scope.kind === "since" ? <GitBranchIcon /> : scope.kind === "turn" ? turnHarness ? <HarnessIcon harness={turnHarness} /> : <MessageSquareIcon /> : <PencilIcon />}
          <span className="truncate">{label}</span>
          <ChevronDownIcon className="size-3! text-faint/70" />
        </Action>
      </MenuTrigger>
      <MenuContent align="start" className="max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-72">
        {turnsOnly ? null : <ScopeItem on={scope.kind === "uncommitted"} onSelect={() => onChoose(UNCOMMITTED)} title="Uncommitted" detail="What isn't committed yet, staged or not" />}
        {since ? <ScopeItem on={scope.kind === "since" && scope.ref === since.ref} onSelect={() => onChoose({ kind: "since", ...since })} title={since.label} detail="Every commit on this branch and what isn't committed" /> : null}
        {otherTurn ? <ScopeItem on onSelect={() => onChoose(otherTurn)} title="Turn" detail={otherTurn.prompt || "What the agent changed in that answer"} /> : null}
        {lastTurn ? <ScopeItem on={turnOn} onSelect={() => onChoose(lastTurn)} title="Last turn" detail={lastTurn.prompt || "What the agent changed in its last answer"} /> : null}
        {turns.length > 1 ? (
          <MenuSub>
            <MenuSubTrigger data-turn-picker="">
              <CheckIcon className={cn("size-3.5 shrink-0", scope.kind === "turn" && !turnOn && chosenTurn ? "text-foreground" : "invisible")} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">Turn…</span>
                <span className="block truncate text-label text-faint">{`Any of ${turns.length} turns that changed files here`}</span>
              </span>
            </MenuSubTrigger>
            <MenuSubContent className="max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-80">
              {turns.map((turn) => (
                <MenuItem key={turn.scope.requestId} onSelect={() => onChoose(turn.scope)} aria-checked={scope.kind === "turn" && scope.requestId === turn.scope.requestId} role="menuitemradio" data-turn-choice={turn.number}>
                  <CheckIcon className={cn("size-3.5 shrink-0", scope.kind === "turn" && scope.requestId === turn.scope.requestId ? "text-foreground" : "invisible")} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{turn.scope.prompt || `Turn ${turn.number}`}</span>
                    <span className="flex items-center gap-1.5 text-label text-faint">
                      <span className="tabular">{`Turn ${turn.number}`}</span>
                      <span aria-hidden>·</span>
                      {turn.files === null ? <span>From its checkpoints</span> : <>
                        {turn.files ? <span className="tabular">{turn.files === 1 ? "1 file" : `${turn.files} files`}</span> : null}
                        <LineCounts insertions={turn.added} deletions={turn.removed} />
                        <UnsureCount unsure={turn.unsure} />
                      </>}
                    </span>
                  </span>
                </MenuItem>
              ))}
            </MenuSubContent>
          </MenuSub>
        ) : null}
        {turnsOnly ? null : <>
          <MenuSeparator />
          <MenuLabel>A commit</MenuLabel>
          {commits === null ? <MenuItem disabled>Reading history…</MenuItem> : commits.length === 0 ? <MenuItem disabled>No commits yet</MenuItem> : commits.map((commit) => (
            <ScopeItem key={commit.hash} on={scope.kind === "commit" && scope.hash === commit.hash} onSelect={() => onChoose({ kind: "commit", hash: commit.hash, shortHash: commit.shortHash, subject: commit.subject })} title={commit.subject} detail={commit.shortHash} mono />
          ))}
        </>}
      </MenuContent>
    </Menu>
  )
}

function ScopeItem({ on, title, detail, mono = false, onSelect }: { on: boolean; title: string; detail: string; mono?: boolean; onSelect: () => void }) {
  return (
    <MenuItem onSelect={onSelect} aria-checked={on} role="menuitemradio">
      <CheckIcon className={cn("size-3.5 shrink-0", on ? "text-foreground" : "invisible")} />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{title}</span>
        <span className={cn("block truncate text-label text-faint", mono && "font-mono")}>{detail}</span>
      </span>
    </MenuItem>
  )
}

/**
 * One scope's files in one scroll.
 *
 * Each file starts as its header. A diff is read when its file enters the
 * rendered window, a few at a time, so 5,000 changed files cost what the
 * visible ones do. A status change re-reads only the files in view, and the
 * old diff stays up until the new one lands.
 */
function ReviewFiles({ files: changed, workspace, staged, scope, picker, bar, load, writers, only, onReviewInCenter, onStepTurn, focusOnMount = false, away = false }: {
  files: readonly GitFile[]
  workspace: string
  staged: number
  scope: Scope
  picker: ReactNode
  /** A turn's bar, under the header. */
  bar?: ReactNode
  load: (path: string) => Promise<GitDiff>
  /** Who wrote each changed line, read beside each diff (a turn's). */
  writers?: Writers
  /** The diffs show only the turn's own lines. */
  only?: boolean
  onReviewInCenter?: () => void
  /** `[` and `]`: the earlier or later turn. */
  onStepTurn?: (by: 1 | -1) => boolean
  /** Brought by a step from the keyboard: the stream takes the keys. */
  focusOnMount?: boolean
  /** The checkout isn't this window's (`TurnReview`): nothing to open, refresh or review in the center here. */
  away?: boolean
}) {
  const target = useCommentTarget()
  // Test files folded out of the list, when the person keeps them so; the header still counts every file.
  const foldTests = usePrefs((prefs) => prefs.foldTestFiles)
  const { shown: files, folded } = useMemo(() => foldTestFiles(changed, foldTests), [changed, foldTests])
  const diffStyle = usePrefs((prefs) => prefs.diffStyle)
  const wrapDiff = usePrefs((prefs) => prefs.wrapDiff)
  const marks = useViewed((state) => state.marks)
  const drafts = useReview((state) => state.drafts)
  const { owner, comments: allComments } = useReviewComments(workspace)
  const base = scopeBase(scope, only)
  const head = useSession((state) => scope.kind === "uncommitted" || scope.kind === "since" ? state.git?.head : undefined)
  const view = useDraftView(owner, workspace, head, scopeKey(scope), only)
  const handle = useRef<CodeViewHandle<undefined>>(null)
  const harness = useAcp((state) => {
    const conversation = scope.kind === "turn" ? state.conversations[scope.conversation] : undefined
    return conversation?.kind === "live" ? conversation.session.harness : undefined
  })
  const turn = useTurnRequest(scope)
  // A turn's counts are its record's, as the line under its answer reads them, in this repository.
  const counts = useMemo(() => recordedTurnChanges(turn?.changes, workspace), [turn?.changes, workspace])
  const unsure = useMemo(() => {
    const found = new Map<string, TurnChangeLines | null>()
    for (const file of countedChanges(turn?.changes)?.files ?? []) if (file.maybe !== undefined && fileRoot(file) === workspace) found.set(file.relative, file.maybe)
    return found
  }, [turn?.changes, workspace])
  // Lines picked in one file, once the press that picked them ends; the
  // stream reports every step of a drag, kept here until then.
  const pick = useReview((state) => state.picks.get(view))
  const picking = useRef<{ id: string; range: SelectedLineRange } | null>(null)
  /** The keyboard's lines: a file, and the first and last line of its range as places in `diffLines`. */
  const cursor = useRef<{ id: string; anchor: number; head: number; key: string } | null>(null)
  const onSelectedLinesChange = useCallback((selection: { id: string; range: SelectedLineRange } | null) => {
    picking.current = selection
    // Lines picked with the pointer are where the keys go on from.
    if (cursor.current && (!selection || rangeKey(selection.id, selection.range) !== cursor.current.key)) cursor.current = null
  }, [])
  const stream = useRef<HTMLDivElement>(null)
  const letGo = useCallback(() => {
    review.pick(view, null)
    cursor.current = null
    handle.current?.clearSelectedLines()
    // The field held the focus: it goes back to the stream, so J, K and Escape go on working from the keyboard.
    requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) stream.current?.focus({ preventScroll: true })
    })
  }, [view])
  const scrollTop = useRef(0)
  const [entries, setEntries] = useState(() => new Map<string, Entry>())
  const [opened, setOpened] = useState(() => new Map<string, boolean>())
  const { byPath, folders, revision } = useMemo(() => ({
    folders: reviewFolders(files),
    byPath: new Map(files.map((file) => [file.path, file])),
    revision: Symbol(),
  }), [files])
  const [matches] = useState(reviewMatches)
  useLayoutEffect(() => {
    cursor.current = null
    picking.current = null
    matches.reset(revision)
    return () => matches.reset()
  }, [matches, revision])
  const [queue] = useState(() => diffQueue((path, read) => {
    if (!read.writers && read.loaded.kind === "diff" && !read.loaded.limited && !generated(path))
      matches.add(read.revision, path, read.loaded.fileDiff)
    // A mark made during the first read belongs to the first body that actually reaches this review.
    if (read.loaded.kind === "diff" && viewedStore.get().marks[viewedKey(workspace, path)] === UNREAD)
      setViewed(workspace, path, read.loaded.signature)
    setEntries((previous) => {
      const current = previous.get(path)
      const loaded = current && sameLoaded(current.loaded, read.loaded) ? current.loaded : read.loaded
      return new Map(previous).set(path, { ...read, loaded })
    })
  }))
  // Other files can match lines in a folded diff, and Viewed needs its signature.
  // Only a lone, explicitly folded working file can wait to be parsed.
  const single = scope.kind === "uncommitted" && files.length === 1 ? files[0] : undefined
  const foldedPath = single && opened.get(single.path) === false && !marks[viewedKey(workspace, single.path)] ? single.path : undefined
  // Change the source before any header asks again, even if its first read has yet to return.
  useLayoutEffect(() => queue.use(revision, load, writers, foldedPath), [revision, load, writers, foldedPath, queue])
  useLayoutEffect(() => () => queue.close(), [queue])

  const toggleWriters = useCallback((path: string) => {
    setEntries((previous) => {
      const entry = previous.get(path)
      if (!entry?.writers) return previous
      return new Map(previous).set(path, { ...entry, showWriters: !entry.showWriters })
    })
  }, [])

  // This workspace's marks by path, read once a change: the key for each of thousands of files was built on every push.
  const marked = useMemo(() => {
    const prefix = viewedKey(workspace, "")
    const here = new Map<string, string>()
    for (const [key, mark] of Object.entries(marks)) if (key.startsWith(prefix)) here.set(key.slice(prefix.length), mark)
    return here
  }, [marks, workspace])
  const viewedFor = useCallback((path: string, entry: Entry | undefined) => {
    const mark = marked.get(path)
    if (mark === undefined) return false
    if (mark === UNREAD || entry?.loaded.kind !== "diff") return true
    return mark === entry.loaded.signature
  }, [marked])

  const isOpen = useCallback((file: GitFile, entry: Entry | undefined) => {
    if (entry?.loaded.kind === "binary") return false
    const chosen = opened.get(file.path)
    if (chosen !== undefined) return chosen
    if (viewedFor(file.path, entry) || generated(file.path)) return false
    const lines = entry?.loaded.kind === "diff" ? entry.loaded.lines : changedLines(file)
    return lines === null || lines <= LARGE_LINES
  }, [opened, viewedFor])

  // Callbacks the stream calls later read the latest render through these.
  const byPathRef = useRef(byPath)
  const entriesRef = useRef(entries)
  const openRef = useRef(isOpen)
  useEffect(() => {
    byPathRef.current = byPath
    entriesRef.current = entries
    openRef.current = isOpen
  }, [byPath, entries, isOpen])

  // Keep the last body visible until its replacement arrives. Forget paths that left the status.
  useEffect(() => {
    queueMicrotask(() => setEntries((previous) => {
      const removed = [...previous.keys()].filter((path) => !byPath.has(path))
      if (!removed.length) return previous
      const next = new Map(previous)
      for (const path of removed) next.delete(path)
      return next
    }))
  }, [byPath])

  const onLineSelectionEnd = useCallback(() => {
    const selection = picking.current
    if (!selection) return review.pick(view, null)
    const entry = entriesRef.current.get(selection.id)
    if (entry?.revision === revision && entry.loaded.kind === "diff")
      review.pick(view, { ...selection, revision: draftRevision(entry.loaded.fileDiff) })
  }, [revision, view])

  const pickedEntry = pick && entries.get(pick.id)
  const picked = pick && pickedEntry?.revision === revision && pickedEntry.loaded.kind === "diff" && draftRevision(pickedEntry.loaded.fileDiff) === pick.revision ? pick : null
  const activeDrafts = useMemo(() => drafts.filter((draft) => {
    if (draft.view !== view) return false
    const entry = entries.get(draft.anchor.path)
    return entry?.revision === revision && entry.loaded.kind === "diff" && draftRevision(entry.loaded.fileDiff) === draft.revision
  }), [drafts, entries, revision, view])

  // Each file's item as last built, with what it was built from: a status push that changed one file builds one item
  // again rather than one for each file (the stream itself keeps a record whose version holds, so this is the same).
  const [built] = useState(() => new BuiltItems())
  const items = useMemo(() => {
    // Comment and draft lines by file, once, rather than every comment and draft for each file.
    const noted = new Map<string, Array<{ lineNumber: number; side: "additions" | "deletions" }>>()
    const note = (path: string, lineNumber: number, side: "additions" | "deletions") => {
      const lines = noted.get(path)
      if (lines) lines.push({ lineNumber, side })
      else noted.set(path, [{ lineNumber, side }])
    }
    for (const comment of allComments) note(comment.path, comment.line, comment.side)
    for (const { anchor } of activeDrafts) note(anchor.path, anchor.line, anchor.side)
    if (picked) {
      const end = pickEnd(picked.range)
      note(picked.id, end.lineNumber, end.side)
    }
    const kept = new Map<string, BuiltItem>()
    const next = files.map((file): CodeViewDiffItem<undefined> => {
      const entry = entries.get(file.path)
      const open = isOpen(file, entry)
      const viewed = viewedFor(file.path, entry)
      const collapsed = !(open && entry?.loaded.kind === "diff")
      const annotations: DiffLineAnnotation<undefined>[] = []
      const lines = noted.get(file.path)
      // Who wrote each stretch, under its last line, where another writer shares the file.
      const writers = entry?.revision === revision && entry.showWriters ? entry.writers : undefined
      let notes = ""
      if (lines || writers) {
        const seen = new Set<string>()
        const annotate = (lineNumber: number, side: "additions" | "deletions") => {
          if (seen.has(`${side}:${lineNumber}`)) return
          seen.add(`${side}:${lineNumber}`)
          annotations.push({ lineNumber, side })
        }
        for (const line of lines ?? []) annotate(line.lineNumber, line.side)
        for (const key of writers?.keys() ?? []) {
          const [side, line] = key.split(":")
          annotate(Number(line), side === "deletions" ? "deletions" : "additions")
        }
        notes = [...seen].join(",")
      }
      const held = built.held(file.path)
      if (held && held.entry === entry && held.open === open && held.viewed === viewed && held.notes === notes && held.status === file.status && held.insertions === file.insertions && held.deletions === file.deletions) {
        kept.set(file.path, held)
        return held.item
      }
      const loaded = entry?.loaded
      // The stream redraws an item only when its version moves; this one moves
      // with anything its header or body shows.
      const version = fingerprint(`${loaded?.kind === "diff" ? loaded.signature : loaded?.kind ?? ""}|${collapsed}|${notes}|${file.status}|${file.insertions}|${file.deletions}|${open}|${viewed}`)
      const item: CodeViewDiffItem<undefined> = {
        id: file.path,
        type: "diff",
        fileDiff: loaded?.kind === "diff" ? loaded.fileDiff : placeholder(file),
        collapsed,
        annotations,
        version,
      }
      kept.set(file.path, { item, entry, open, viewed, notes, status: file.status, insertions: file.insertions, deletions: file.deletions })
      return item
    })
    built.keep(kept)
    return next
  }, [activeDrafts, allComments, built, entries, files, isOpen, picked, revision, viewedFor])

  const onScroll = useCallback((top: number) => {
    scrollTop.current = top
  }, [])

  const toggle = useCallback((path: string) => {
    const file = byPathRef.current.get(path)
    if (!file) return
    const open = openRef.current(file, entriesRef.current.get(path))
    setOpened((previous) => new Map(previous).set(path, !open))
  }, [])

  const markViewed = useCallback((path: string, on: boolean) => {
    const entry = entriesRef.current.get(path)
    setViewed(workspace, path, on ? (entry?.loaded.kind === "diff" ? entry.loaded.signature : UNREAD) : undefined)
    setOpened((previous) => {
      const next = new Map(previous)
      if (on) next.delete(path)
      else next.set(path, true)
      return next
    })
  }, [workspace])

  // The picker takes focus before the destination is known. Keep only the field identity,
  // since the virtualizer may recycle the editor while the picker is open.
  const pickerFocus = useRef<ReviewFocus | undefined>(undefined)
  const navigation = useReviewJumps(handle, stream, revision, view, HEADER_HEIGHT, entries, (path) => {
    const file = byPath.get(path)
    if (file && !isOpen(file, entries.get(path))) setOpened((previous) => new Map(previous).set(path, true))
  })

  /** `j` and `k`, as in a review on GitHub: the next or previous file's header to the top. */
  const step = useCallback((by: 1 | -1) => {
    const instance = handle.current?.getInstance()
    if (!instance) return
    const top = scrollTop.current
    const ids = files.map((file) => file.path)
    const target = by === 1
      ? ids.find((id) => (instance.getTopForItem(id) ?? 0) > top + 2)
      : ids.findLast((id) => (instance.getTopForItem(id) ?? 0) < top - 2)
    if (target) handle.current?.scrollTo({ type: "item", id: target, align: "start" })
  }, [files])

  /** An open file's lines, as the arrow keys walk them; none while it's folded or unread. */
  const linesOf = (id: string) => {
    const file = byPathRef.current.get(id)
    const entry = entriesRef.current.get(id)
    return file && entry?.loaded.kind === "diff" && openRef.current(file, entry) ? diffLines(entry.loaded.fileDiff) : []
  }
  /** Picks `anchor`..`head` of a file's lines, as a press and Shift-press would, and brings the head into view. */
  const pickLines = (id: string, anchor: number, head: number) => {
    const lines = linesOf(id)
    const first = lines[Math.min(anchor, head)]
    const last = lines[Math.max(anchor, head)]
    const at = lines[head]
    if (!first || !last || !at) return
    const range: SelectedLineRange = { start: first.lineNumber, side: first.side, end: last.lineNumber, endSide: last.side }
    cursor.current = { id, anchor, head, key: rangeKey(id, range) }
    picking.current = { id, range }
    handle.current?.setSelectedLines({ id, range })
    handle.current?.scrollTo({ type: "line", id, lineNumber: at.lineNumber, side: at.side, align: "nearest" })
  }
  /**
   * The arrow keys walk the lines, from the first file in view, into the next file at either end; with Shift they
   * stretch a range within the file. Enter opens the comment field on the lines, as letting go of a press does, and
   * Escape lets go of them.
   */
  const walkLines = (key: string, extend: boolean): boolean => {
    if (!["ArrowUp", "ArrowDown", "Enter", "Escape"].includes(key)) return false
    // A jump highlights the destination without picking it as a comment. Start the keyboard
    // there only when the reviewer asks to work on that range.
    const selected = handle.current?.getInstance()?.getSelectedLines()
    let at = selected ? cursor.current : null
    if (selected && selected === navigation.highlight && rangeKey(selected.id, selected.range) !== at?.key) {
      const { id, range } = selected
      const lines = linesOf(id)
      const anchor = lines.findIndex((line) => line.lineNumber === range.start && line.side === range.side)
      const head = lines.findIndex((line) => line.lineNumber === range.end && line.side === range.endSide)
      if (anchor >= 0 && head >= 0) {
        at = { id, anchor, head, key: rangeKey(id, range) }
        picking.current = selected
      }
    }
    if (key === "Enter") {
      if (!at) return false
      onLineSelectionEnd()
      return true
    }
    if (key === "Escape") {
      if (!at) return false
      letGo()
      return true
    }
    const by = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0
    if (!by) return false
    const ids = files.map((file) => file.path)
    if (!at) {
      const instance = handle.current?.getInstance()
      const top = scrollTop.current
      const start = Math.max(0, ids.findIndex((id) => (instance?.getTopForItem(id) ?? 0) >= top - 2))
      const first = [...ids.slice(start), ...ids.slice(0, start)].find((id) => linesOf(id).length)
      if (first) pickLines(first, 0, 0)
      return Boolean(first)
    }
    const lines = linesOf(at.id)
    const head = at.head + by
    if (head >= 0 && head < lines.length) {
      pickLines(at.id, extend ? at.anchor : head, head)
      return true
    }
    if (extend) return true
    // Past a file's end, into the next file that has lines; before its start, onto the last line of the one before.
    const index = ids.indexOf(at.id)
    const next = (by > 0 ? ids.slice(index + 1) : ids.slice(0, index).reverse()).find((id) => linesOf(id).length)
    if (next) pickLines(next, by > 0 ? 0 : linesOf(next).length - 1, by > 0 ? 0 : linesOf(next).length - 1)
    return true
  }

  useEffect(() => {
    if (focusOnMount && (!document.activeElement || document.activeElement === document.body)) stream.current?.focus({ preventScroll: true })
  }, [focusOnMount])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    if (event.target instanceof HTMLElement && event.target.closest("input, textarea, [contenteditable=true]")) return
    if ((event.key === "[" || event.key === "]") && onStepTurn) {
      event.preventDefault()
      onStepTurn(event.key === "[" ? -1 : 1)
      return
    }
    if (event.key === "j" || event.key === "k") {
      event.preventDefault()
      step(event.key === "j" ? 1 : -1)
      return
    }
    // A header's own controls keep their keys; the lines' are the stream's.
    if (event.target instanceof HTMLElement && event.target.closest("button, a, label, [role=menuitem]")) return
    if (walkLines(event.key, event.shiftKey)) event.preventDefault()
  }

  const anyOpen = files.some((file) => isOpen(file, entries.get(file.path)))
  const setAll = (open: boolean) => setOpened(new Map(files.map((file) => [file.path, open])))
  const counted = changed.every((file) => changedLines(file) !== null)
  const insertions = changed.reduce((sum, file) => sum + (file.insertions ?? 0), 0)
  const deletions = changed.reduce((sum, file) => sum + (file.deletions ?? 0), 0)
  const jumpOptions = useMemo(() => files.map((file) => {
    const slash = file.path.lastIndexOf("/")
    return { value: file.path, label: file.path.slice(slash + 1), detail: slash > 0 ? file.path.slice(0, slash) : undefined, keywords: file.path }
  }), [files])

  const options = useMemo((): CodeViewReactOptions<undefined> => ({
    theme: DIFF_THEME,
    diffStyle,
    overflow: wrapDiff ? "wrap" : "scroll",
    stickyHeaders: true,
    enableGutterUtility: true,
    enableLineSelection: true,
    onLineSelectionEnd,
    itemMetrics: { diffHeaderHeight: HEADER_HEIGHT },
  }), [diffStyle, onLineSelectionEnd, wrapDiff])

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (!navigation.back || !event.altKey || event.ctrlKey || event.metaKey || event.key !== "ArrowLeft") return
        if (event.target instanceof HTMLElement && event.target.closest("input, textarea, [contenteditable=true]")) return
        event.preventDefault()
        navigation.back()
      }}
    >
      <div data-review-tools className="flex shrink-0 flex-wrap items-center gap-x-2 px-1.5 text-label">
        <div className="flex h-8 min-w-0 items-center gap-2">
          {picker}
          {counts ? (
            <TurnCounts files={counts.files} insertions={counts.insertions} deletions={counts.deletions} unsure={counts.unsure} />
          ) : (
            <>
              <span role="status" className="tabular min-w-0 truncate text-muted-foreground">
                {staged > 0 ? `${staged} of ${changed.length} staged` : `${changed.length} ${changed.length === 1 ? "file" : "files"}`}
              </span>
              {counted ? <LineCounts insertions={insertions} deletions={deletions} /> : null}
            </>
          )}
        </div>
        <div className="ml-auto flex h-8 items-center text-muted-foreground">
          <ReviewBack {...navigation} />
          <span
            className="contents"
            onPointerDownCapture={(event) => {
              if (event.target instanceof Node && event.currentTarget.contains(event.target)) pickerFocus.current = reviewFocus()
            }}
            onKeyDownCapture={(event) => {
              if (event.target instanceof Node && event.currentTarget.contains(event.target)) pickerFocus.current = undefined
            }}
          >
            <SearchSelect
              value=""
              options={jumpOptions}
              onChange={(path) => navigation.jump(path, undefined, pickerFocus.current)}
              label="Jump to file"
              placeholder={navigation.back ? "Jump" : "Jump to…"}
              searchPlaceholder="Jump to file"
              emptyMessage="No changed file matches."
              className={cn("h-6 bg-transparent text-label text-muted-foreground ring-0", navigation.back ? "w-16 px-1" : "w-24")}
            />
          </span>
          <IconAction label={anyOpen ? "Fold every file" : "Unfold every file"} size="xs" onClick={() => setAll(!anyOpen)}>
            {anyOpen ? <ChevronsDownUpIcon /> : <ChevronsUpDownIcon />}
          </IconAction>
          <IconAction label={diffStyle === "unified" ? "Show side by side" : "Show unified diff"} size="xs" data-on={diffStyle === "split" || undefined} onClick={() => setPref("diffStyle", diffStyle === "unified" ? "split" : "unified")}>
            <Columns2Icon />
          </IconAction>
          <IconAction label={wrapDiff ? "Disable line wrapping" : "Wrap long lines"} size="xs" data-on={wrapDiff || undefined} onClick={() => setPref("wrapDiff", !wrapDiff)}>
            <WrapTextIcon />
          </IconAction>
          {scope.kind === "uncommitted" && onReviewInCenter ? (
            <IconAction label="Review current changes in the center" size="xs" onClick={onReviewInCenter}>
              <Maximize2Icon />
            </IconAction>
          ) : null}
          {away ? null : (
            <IconAction label="Refresh" size="xs" onClick={() => void actions.refreshGit()}>
              <RefreshCwIcon />
            </IconAction>
          )}
        </div>
      </div>
      {bar}
      <div
        ref={stream}
        data-review-stream
        data-file-count={files.length}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        aria-label={`Every changed file. J and K move between files; the arrow keys between lines, with Shift for a range, Enter to comment on them.${onStepTurn ? " [ and ] step to the earlier or later turn." : ""}`}
        className="flex min-h-0 flex-1 flex-col outline-none"
      >
        {files.length ? <HighlightPool>
          <CodeView<undefined>
            ref={handle}
            items={items}
            options={options}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
            onScroll={onScroll}
            onSelectedLinesChange={onSelectedLinesChange}
            renderCustomHeader={(item) => {
              const file = byPath.get(item.id)
              if (!file) return null
              const entry = entries.get(item.id)
              return (
                <FileHeader
                  context={folders.get(item.id)}
                  file={file}
                  entry={entry}
                  open={isOpen(file, entry)}
                  viewed={viewedFor(file.path, entry)}
                  onToggle={toggle}
                  onViewed={markViewed}
                  queue={queue}
                  revision={revision}
                  onWriters={writers ? toggleWriters : undefined}
                  match={<MatchButton path={file.path} matches={matches} revision={revision} jump={navigation.jump} />}
                  root={workspace}
                  load={load}
                  base={base}
                  discardable={!away && scope.kind === "uncommitted"}
                  only={only}
                  unsure={unsure.get(file.path)}
                  away={away}
                />
              )
            }}
            renderAnnotation={(annotation, item) => {
              const side = "side" in annotation ? annotation.side : "additions"
              const line = annotation.lineNumber
              const entry = entries.get(item.id)
              const found = entry?.loaded
              const note = entry?.revision === revision && entry.showWriters ? entry.writers?.get(noteKey(side, line)) : undefined
              const comments = allComments.filter((comment) => comment.path === item.id)
              const picks = picked?.id === item.id && isPickEnd(picked.range, { lineNumber: line, side })
              const noted = picks || comments.some((comment) => comment.line === line && comment.side === side) || activeDrafts.some(({ anchor }) => anchor.path === item.id && anchor.line === line && anchor.side === side)
              const writer = note ? <WriterRow note={note} harness={harness} /> : null
              if (!noted) return writer
              const content = entry?.revision === revision && found?.kind === "diff" ? draftRevision(found.fileDiff) : undefined
              return (
                <>
                {writer}
                <Annotation
                  editing={content ? { view, revision: content, drafts: matchingDrafts(activeDrafts, view, item.id, content) } : undefined}
                  line={annotation.lineNumber}
                  side={side}
                  comments={comments}
                  selection={picks && picked ? (
                    <PickedDiffLines
                      draft={picked.field}
                      path={workspacePath(`${workspace}/${item.id}`, target.cwd())}
                      base={base}
                      diff={found?.kind === "diff" ? found.fileDiff : null}
                      range={picked.range}
                      onDone={letGo}
                    />
                  ) : undefined}
                />
                </>
              )
            }}
            renderGutterUtility={(getHoveredLine, item) => (
              <GutterAdd
                onClick={() => {
                  const hovered = getHoveredLine()
                  const side = hovered && "side" in hovered && (hovered.side === "additions" || hovered.side === "deletions") ? hovered.side : undefined
                  if (!hovered || !side) return
                  const entry = entriesRef.current.get(item.id)
                  if (entry?.revision !== revision || entry.loaded.kind !== "diff") return
                  const loaded = entry.loaded
                  const lines = !loaded.fileDiff.isPartial
                    ? side === "deletions" ? loaded.fileDiff.deletionLines : loaded.fileDiff.additionLines
                    : undefined
                  letGo()
                  review.start({ owner, workspace, path: item.id, line: hovered.lineNumber, side, code: lines?.[hovered.lineNumber - 1]?.replace(/\r?\n$/, ""), base }, view, draftRevision(loaded.fileDiff))
                }}
              />
            )}
          />
        </HighlightPool> : null}
        {folded ? <FoldedTests folded={folded} className={files.length ? undefined : "h-10"} /> : null}
      </div>
    </div>
  )
}

/**
 * One file's header. The stream mounts headers only for files in its window,
 * so a header asks for its own diff while it is mounted and the diff is due.
 */
function FileHeader({ file, context, entry, match, open, viewed, root, queue, revision, onWriters, load, base, discardable, only = false, unsure, away = false, onToggle, onViewed }: {
  file: GitFile
  context?: string
  match: ReactNode
  entry: Entry | undefined
  open: boolean
  viewed: boolean
  root: string
  queue: ReturnType<typeof diffQueue>
  revision: symbol
  onWriters?: (path: string) => void
  load: (path: string) => Promise<GitDiff>
  /** What the diff compares against. */
  base: string
  /** The file's changes aren't committed, so Discard can take them back. */
  discardable: boolean
  /** The diff shows only a turn's own lines. */
  only?: boolean
  /** A turn's lines in the file not sure whose (null: not counted by lines); absent when it has none. */
  unsure?: TurnChangeLines | null
  /** The checkout isn't this window's: no file to open, no center to review it in. */
  away?: boolean
  onToggle: (path: string) => void
  onViewed: (path: string, on: boolean) => void
}) {
  const target = useCommentTarget()
  const due = entry ? entry.revision !== revision || (entry.loaded.kind === "deferred" && (open || viewed)) : open || viewed
  useEffect(() => {
    if (!due) return
    queue.need(file.path)
    return () => queue.drop(file.path)
  }, [due, file.path, queue, revision])
  const slash = file.path.lastIndexOf("/")
  const folder = context ?? file.path.slice(0, Math.max(0, slash))
  const name = file.path.slice(slash + 1)
  const dot = name.lastIndexOf(".")
  const split = dot > 0 ? dot : name.length
  const loaded = entry?.loaded
  const lines = loaded?.kind === "diff" ? loaded.lines : changedLines(file)
  const center = away ? undefined : () => void viewer.openDiff(personNow(), file.path, async () => ({ diffs: [await load(file.path)], base, root }))
  const note = loaded?.kind === "binary"
    ? (loaded.diff.before?.image || loaded.diff.after?.image ? binarySizes(loaded.diff) : `Binary${binarySizes(loaded.diff) ? ` · ${binarySizes(loaded.diff)}` : ""}`)
    : loaded?.kind === "unavailable"
      ? loaded.reason
      : only && loaded?.kind === "diff" && !loaded.fileDiff.hunks.length
        ? "None of its lines are this thread's for sure"
      : !open && generated(file.path)
        ? "Generated · Load diff"
        : !open && lines !== null && lines > LARGE_LINES && !viewed
          ? `${lines.toLocaleString()} lines · Load diff`
          : open && (!loaded || loaded.kind === "deferred")
            ? "Reading…"
            : loaded?.kind === "diff" && loaded.limited
              ? "Shortened"
              : null
  return (
    <div data-review-file={file.path} className="@container/file flex h-8 items-center gap-1 bg-surface pr-3 pl-2 text-label select-none">
      <button
        type="button"
        aria-expanded={loaded?.kind === "binary" ? undefined : open}
        aria-label={loaded?.kind === "binary" ? (center ? `Review ${file.path} in the center` : file.path) : `${open ? "Fold" : "Unfold"} ${file.path}`}
        onClick={() => (loaded?.kind === "binary" ? center?.() : onToggle(file.path))}
        title={file.path}
        className="pressable flex h-full min-w-0 flex-1 items-center gap-1.5 text-left"
      >
        <ChevronRightIcon className={cn("size-3 shrink-0 text-faint transition-transform duration-150 ease-[var(--ease-out)] motion-reduce:transition-none", open && "rotate-90")} />
        <FileIcon path={file.path} className="ml-0.5 hidden size-3.5 shrink-0 text-faint/80 @min-[400px]/file:block" />
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden">
          <span data-review-name className={cn("flex min-w-0 text-row", !context && "max-w-full shrink-0", file.status === "deleted" ? "text-faint line-through decoration-faint/60" : viewed ? "text-muted-foreground" : "text-foreground")}>
            <span className="truncate">{name.slice(0, split)}</span>
            <span className="max-w-full shrink-0 truncate">{name.slice(split)}</span>
          </span>
          {folder ? <span className={cn("truncate text-faint", context ? "max-w-[55%] shrink-0" : "hidden min-w-0 [direction:rtl] @min-[480px]/file:block")}><bdi dir="ltr">{folder}</bdi></span> : null}
        </span>
        {loaded?.kind === "binary" ? <ImageThumbs diff={loaded.diff} /> : null}
        {note ? <span className="max-w-[30%] truncate text-faint" title={loaded?.kind === "unavailable" ? loaded.reason : undefined}>{note}</span> : null}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          <span className="hidden @min-[420px]/file:contents"><LineCounts insertions={file.insertions} deletions={file.deletions} /></span>
          {unsure !== undefined ? <UnsureCount unsure={unsure && unsure.added + unsure.removed ? { lines: unsure.added + unsure.removed, files: 0 } : { lines: 0, files: 1 }} /> : null}
          <StatusLetter status={file.status} />
        </span>
      </button>
      {match}
      {onWriters ? (
        <span data-review-writers className="size-6 shrink-0">
          {open && entry?.revision === revision && entry.writers ? (
            <IconAction
              size="xs"
              label="Show who changed these lines"
              tip={entry.showWriters ? "Hide writers" : "Show who changed these lines"}
              aria-pressed={!!entry.showWriters}
              onClick={() => onWriters(file.path)}
            >
              <UsersIcon />
            </IconAction>
          ) : null}
        </span>
      ) : null}
      <label title="Viewed" className={cn("pressable ml-1 flex h-6 shrink-0 cursor-pointer items-center gap-1.5 px-1.5 transition-colors duration-100 hover:bg-fill-hover", viewed ? "text-muted-foreground" : "text-faint hover:text-foreground")}>
        <input
          type="checkbox"
          aria-label={`Viewed ${file.path}`}
          checked={viewed}
          onChange={(event) => onViewed(file.path, event.target.checked)}
          className="peer sr-only"
        />
        <span aria-hidden className={cn(
          "flex size-3.5 items-center justify-center ring-1 ring-inset transition-colors duration-100 peer-focus-visible:outline-2 peer-focus-visible:outline-ring",
          viewed ? "bg-foreground/70 ring-foreground/70" : "ring-foreground/35"
        )}>
          {viewed ? <CheckIcon className="size-2.5 text-background" strokeWidth={3} /> : null}
        </span>
        <span className="hidden @min-[480px]/file:inline">Viewed</span>
      </label>
      <Menu modal={false}>
        <MenuTrigger asChild>
          <IconAction label={`More for ${file.path}`} size="xs">
            <EllipsisIcon />
          </IconAction>
        </MenuTrigger>
        <MenuContent align="end" className="min-w-48">
          {file.status !== "deleted" && !away ? (
            <MenuItem onSelect={() => void viewer.open(personNow(), `${root}/${file.path}`)}>
              <PageIcon className="size-3.5 text-faint" />
              Open file
            </MenuItem>
          ) : null}
          {center ? (
            <MenuItem onSelect={center}>
              <Maximize2Icon className="size-3.5 text-faint" />
              Review in the center
            </MenuItem>
          ) : null}
          <MenuItem onSelect={() => mention(root, file.path, target.cwd())}>
            <MessageSquareIcon className="size-3.5 text-faint" />
            Ask the agent about this file
          </MenuItem>
          <MenuItem onSelect={() => void navigator.clipboard.writeText(file.path)}>
            <CopyIcon className="size-3.5 text-faint" />
            Copy path
          </MenuItem>
          {discardable && file.status !== "conflicted" ? <>
            <MenuSeparator />
            <MenuItem onSelect={() => void discardFiles([file])} className="text-negative">
              <Undo2Icon className="size-3.5" />
              Discard changes…
            </MenuItem>
          </> : null}
        </MenuContent>
      </Menu>
    </div>
  )
}
