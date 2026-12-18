import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { MultiFileDiff, Virtualizer } from "@pierre/diffs/react"
import type { SelectedLineRange } from "@pierre/diffs"
import { Action, Blank, IconAction, MendLine } from "@/components/ui/kit"
import { causeText, mend, type Mend } from "@/lib/mend"
import { useWorkspaceTransition } from "@/state/workspace-transition"
import { CommitBox } from "@/components/inspector/commit-box"
import { Annotation, GutterAdd, ReviewBar } from "@/components/inspector/review"
import { PickedDiffLines } from "@/components/inspector/diff-line-pick"
import { draftRevision, fileDiffOf } from "@/lib/git-file-diff"
import { isPickEnd, pickEnd, workspacePath } from "@/lib/line-comments"
import { matchingDrafts } from "@/state/review-drafts"
import { review, useReview } from "@/state/review"
import { PullRequestCard } from "@/components/inspector/pull-request"
import { WorktreeReview } from "@/components/inspector/worktree-review"
import { Slot } from "@/extend/slot"
import { actions, store, useSession } from "@/state/session"
import { git as gitActions } from "@/state/git"
import { GitLog } from "@/components/inspector/git-log"
import { GitActionControl } from "@/components/inspector/git-action-control"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { GitLoading } from "@/components/inspector/git-loading"
import { GitDiffPreviewView } from "@/components/inspector/git-diff-preview"
import { ChangeList } from "@/components/inspector/change-list"
import { FoldedTests } from "@/components/inspector/folded-tests"
import { ReviewStream } from "@/components/inspector/review-stream"
import { requestedTurn, useReviewScope } from "@/state/review-scope"
import { useReviewComments, useDraftView } from "@/components/inspector/comment-target"
import { DIFF_THEME } from "@/lib/diff-theme"
import { HighlightPool } from "@/lib/highlight-pool"
import { buildFileTree, type TreeRow } from "@/lib/file-tree"
import { foldTestFiles } from "@/lib/test-files"
import { cn } from "@/lib/utils"
import { useCloudHold } from "@/state/cloud-recovery"
import { discardFiles } from "@/state/git-discard"
import { prefsStore, setPref, togglePref, usePrefs } from "@/state/prefs"
import { Menu, MenuContent, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu"
import { viewer } from "@/state/viewer"
import type { GitDiff, GitFile, GitStatus } from "@/lib/types"
import { useWorkspaceFocus } from "@/components/stage/workspace-focus-context"
import { FileIcon } from "@/components/ui/file-icon"
import { LineCounts } from "@/components/inspector/change-marks"
import { MARK, type StatusMark } from "@/lib/git-marks"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  Columns2Icon,
  FolderIcon,
  FolderOpenIcon,
  GitBranchIcon,
  Maximize2Icon,
  MinusIcon,
  SlidersHorizontalIcon,
  PlusIcon,
  Undo2Icon,
  WrapTextIcon,
  XIcon,
} from "lucide-react"

/**
 * The text of one line of the diff.
 *
 * Read from the file contents the panel already has rather than from the DOM:
 * the rendered row is virtualized and may not exist, and its text carries the
 * renderer's own whitespace handling. Quoting the source is the honest version.
 */
function lineAt(diff: GitDiff, line: number, side: "additions" | "deletions"): string | undefined {
  const file = side === "deletions" ? diff.oldFile : diff.newFile
  return file?.contents.split(/\r?\n/)[line - 1]
}

/** Pixels per tree level. */
const TREE_INDENT = 10

/** Up to this many changed files list flat, a row each with its folder beside its name; more fold into the tree. */
const FLAT_LIMIT = 12

export function ChangesPanel() {
  const focus = useWorkspaceFocus()
  const transition = useWorkspaceTransition((state) => state)
  const snapshot = useSession((state) => state.git)
  const failure = useSession((state) => state.gitFailure)
  const held = useCloudHold(focus.elsewhere)
  if (held && !snapshot) return <Blank title="Changes unavailable" body="Check the connection notice in this Thread before refreshing Changes." />
  if (!focus.cwd && focus.elsewhere) return <Blank title="Folder unavailable" body="Reopen this Thread once its computer shares the project." />
  if (transition.kind === "failed") return <div role="alert" className="p-4 text-ui"><p>{transition.message}</p><Action onClick={() => void actions.openWorkspace(transition.cwd, focus.elsewhere)}>Retry project</Action></div>
  if (transition.kind === "ready" && focus.ready && failure && (!snapshot || (focus.cwd && snapshot.cwd !== focus.cwd))) return <MendLine mend={failure} className="p-3" />
  if (transition.kind === "loading" || !focus.ready || !snapshot || (focus.cwd && snapshot.cwd !== focus.cwd)) {
    const cwd = transition.kind === "loading" ? transition.cwd : focus.cwd
    return <GitLoading label={`Reading changes${cwd ? ` in ${cwd.split(/[\\/]/).filter(Boolean).at(-1)}` : ""}`} />
  }
  if (focus.elsewhere && !snapshot.root && !snapshot.repositories?.length)
    return <Blank title="No repository available" body="Browse Files or check the checkout on the computer running this Thread." action={<Action onClick={() => void actions.refreshGit()}>Refresh changes</Action>} />
  return <>
    {failure ? <MendLine mend={failure} className="px-3 py-2" /> : null}
    <RepositoryChanges key={`${focus.identity}:${snapshot.cwd}`} snapshot={snapshot} />
  </>
}

function RepositoryChanges({ snapshot }: { snapshot: GitStatus }) {
  const { peer } = useWorkspaceFocus()
  // The Review stream fills the open repository; the Files tree fits its rows.
  const grow = usePrefs((prefs) => prefs.changesView) === "review" ? "flex-1" : "shrink"
  const [collapsed, setCollapsed] = useState(false)
  const [pending, setPending] = useState<string>()
  const [failure, setFailure] = useState<Mend>()
  const select = async (root: string) => {
    setCollapsed(false)
    setPending(root)
    setFailure(undefined)
    try { await actions.selectGitRepository(root) }
    catch (cause) {
      const label = snapshot.repositories?.find((repository) => repository.root === root)?.label ?? "This repository"
      setFailure(mend(`${label} couldn't be read`, cause, "Read again", () => void select(root)))
    }
    finally { setPending(undefined) }
  }
  if (!snapshot.repositories?.length) return (
    <div className="flex h-full min-h-0 flex-col">
      {snapshot.discoveryLimited ? <p className="px-2.5 py-2 text-label text-faint">Some folders could not be scanned. Open a more specific folder to find additional repositories.</p> : null}
      <div className="min-h-0 flex-1"><WorkspaceChanges key={snapshot.root ?? snapshot.cwd} /></div>
    </div>
  )
  const activeRoot = pending ?? snapshot.root
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1 flex-col">
        {snapshot.repositories.map((repository) => {
          const expanded = activeRoot === repository.root && !collapsed
          return (
            <section key={repository.root} className={cn("flex min-h-0 flex-col", expanded ? grow : "shrink-0")}>
              <button type="button" aria-label={repository.label} aria-expanded={expanded}
                disabled={Boolean(pending)} title={repository.root}
                className="pressable group flex h-8 w-full shrink-0 items-center gap-2 px-2.5 text-left transition-colors duration-100 hover:bg-fill-hover disabled:cursor-wait"
                onClick={() => {
                  if (repository.root === snapshot.root) setCollapsed((value) => !value)
                  else void select(repository.root)
                }}>
                <ChevronRightIcon className={cn("size-3 shrink-0 text-faint transition-transform duration-150 ease-[var(--ease-out)]", expanded && "rotate-90")} />
                <span className={cn("min-w-0 truncate text-ui font-medium", expanded ? "text-foreground" : "text-foreground/80")}>{repository.label}</span>
                {/* Expanded, the Files header below counts them. */}
                {!expanded && repository.changes ? <span className="tabular shrink-0 rounded-full bg-foreground/[0.07] px-1.5 text-label leading-4 text-muted-foreground">{repository.changes}</span> : null}
                <span className="flex-1" />
                {repository.unavailable ? <span className="truncate text-label text-faint">Unavailable</span> : (
                  <span className="flex min-w-0 items-center gap-1 text-label text-faint">
                    <GitBranchIcon className="size-3 shrink-0" />
                    <span className="truncate">{repository.branch ?? "Detached HEAD"}</span>
                  </span>
                )}
              </button>
              {expanded ? (
                <div role="region" aria-label={`Changes in ${repository.label}`} className={cn("flex min-h-0 flex-col", grow)}>
                  {pending ? <GitLoading label={`Reading changes in ${repository.label}`} /> : <WorkspaceChanges key={snapshot.root} inline />}
                </div>
              ) : null}
            </section>
          )
        })}
        {snapshot.discoveryLimited ? <p className="px-2.5 py-2 text-label text-faint">Some folders could not be scanned. Open a more specific folder to find additional repositories.</p> : null}
        {failure ? <MendLine mend={failure} className="px-2.5 py-2" /> : null}
      </div>
      {peer ? null : <fieldset disabled={Boolean(pending)} className="min-w-0 shrink-0 border-0 p-0">
        <CommitBox key={snapshot.root} staged={snapshot.files.filter((file) => file.staged).length} total={snapshot.files.length} />
        <PullRequestCard />
      </fieldset>}
    </div>
  )
}

/**
 * The working tree, in the layout Settings › Projects & Git picks: Review, every file's
 * diff in one scroll, or Files, a folded tree with staging on the row and one
 * file's diff. Both read the same status and end in the same commit box.
 */
function WorkspaceChanges({ inline = false }: { inline?: boolean }) {
  const git = useSession((state) => state.git)
  const { peer } = useWorkspaceFocus()
  const workspace = git?.root ?? git?.cwd ?? ""
  const collapsed = usePrefs((prefs) => prefs.collapsedDirs)
  const selectedDiffs = usePrefs((prefs) => prefs.selectedDiffs)
  const [stageOverrides, setStageOverrides] = useState(new Map<string, boolean>())
  const requestedStages = useRef(stageOverrides)
  const stageVersion = useRef(0)
  const inFlightWrites = useRef(0)
  const [pendingWrites, setPendingWrites] = useState(0)
  const staging = pendingWrites > 0
  const files = useMemo(() => (git?.files ?? []).map((file) => {
    const request = stageOverrides.get(file.path)
    return request === undefined ? file : { ...file, staged: request }
  }), [git, stageOverrides])

  // A turn the transcript asked to review is read in the Review layout, whichever
  // layout the person keeps and even on a clean tree, until they pick another scope.
  const reviewingTurn = useReviewScope((state) => requestedTurn(state.requested, workspace) !== null)
  const layout = usePrefs((prefs) => prefs.changesView)
  const autoOpenDiff = usePrefs((prefs) => prefs.autoOpenDiff)
  const diffStyle = usePrefs((prefs) => prefs.diffStyle)
  const wrapDiff = usePrefs((prefs) => prefs.wrapDiff)
  const selected = git?.root ? selectedDiffs[git.root] : undefined
  const [read, setRead] = useState<{ status: typeof git; diff: GitDiff }>()
  const diff = read?.status === git ? read?.diff : undefined

  const filesView = usePrefs((prefs) => prefs.filesView)
  // Test files folded out of the list when the person keeps them so: the header still counts and stages every file.
  const foldTests = usePrefs((prefs) => prefs.foldTestFiles)
  const listed = useMemo(() => foldTestFiles(files, foldTests), [files, foldTests])
  const rows = useMemo(() => buildFileTree([...listed.shown], collapsed, filesView), [collapsed, listed, filesView])
  // A short list reads straight down, a row a file; past a screenful the folders gather it.
  const flat = listed.shown.length <= FLAT_LIMIT
  const staged = useMemo(() => files.filter((file) => file.staged).length, [files])

  // With the diff pane closed the list is the whole panel, so nothing is
  // "selected" and no file contents are fetched at all.
  const selectedFile = files.find((file) => file.path === selected)
  const active = layout === "files" && !reviewingTurn && autoOpenDiff ? selectedFile : undefined
  const showDiff = Boolean(active)
  const path = active?.path
  const ready = diff !== undefined && diff.path === path

  useEffect(() => {
    if (!path) return
    let cancelled = false
    void gitActions
      .diff(path)
      .then((next) => {
        if (!cancelled) setRead({ status: git, diff: next })
      })
      .catch(() => {
        if (!cancelled) setRead({ status: git, diff: { path, binary: false, oldFile: null, newFile: null } })
      })
    return () => {
      cancelled = true
    }
  }, [git, path])

  // Commits open on the center stage, over the chat — the inspector's pane
  // is a few hundred pixels wide, fine for glancing at the working tree and
  // wrong for reading history. Split view, Escape gives the chat back.
  const pickCommitFile = useCallback((hash: string, filePath: string) => {
    const root = store.get().git?.root
    void viewer.openDiff(`${hash.slice(0, 7)} · ${filePath}`, async () => ({
      diffs: [await gitActions.commitFileDiff(hash, filePath)],
      base: `${hash.slice(0, 7)}^`,
      root,
    }))
  }, [])

  const pickCommit = useCallback((hash: string, subject: string) => {
    const root = store.get().git?.root
    void viewer.openDiff(`${hash.slice(0, 7)} — ${subject}`, async () => {
      const { diffs, truncated } = await gitActions.commitDiffAll(hash)
      return {
        diffs,
        base: `${hash.slice(0, 7)}^`,
        root,
        note: truncated > 0 ? `${truncated} more file${truncated === 1 ? "" : "s"} in this commit — open them from the commit's file list.` : undefined,
      }
    })
  }, [])

  const openWorkingTree = useCallback(() => {
    const root = store.get().git?.root
    void viewer.openDiff("Current changes", async () => {
      const { diffs, truncated } = await gitActions.diffAll()
      return {
        diffs,
        base: "HEAD",
        root,
        note:
          truncated > 0
            ? `${truncated} more changed file${truncated === 1 ? "" : "s"} — open it from the Changes list.`
            : undefined,
      }
    })
  }, [])

  const selectFile = useCallback(
    (filePath: string) => {
      const root = git?.root
      if (root) {
        setPref("selectedDiffs", {
          ...prefsStore.get().selectedDiffs,
          [root]: filePath,
        })
      }
      if (prefsStore.get().autoOpenDiff) setPref("autoOpenDiff", false)
      void viewer.openDiff(filePath, async () => ({
        diffs: [await gitActions.diff(filePath)],
        base: "HEAD",
        root,
      }))
    },
    [git?.root]
  )

  const drafts = useReview((state) => state.drafts)
  const { owner, comments: allComments } = useReviewComments(workspace)
  const view = useDraftView(owner, workspace, git?.head)
  const pick = useReview((state) => state.picks.get(view))
  const commentsHere = allComments.some((comment) => comment.path === path)
  const needsDiff = pick?.id === path || commentsHere || drafts.some((draft) => draft.view === view && draft.anchor.path === path)
  const pickedDiff = useMemo(() => needsDiff && ready ? fileDiffOf(diff) : null, [needsDiff, ready, diff])
  const revision = pickedDiff && draftRevision(pickedDiff)
  const pickedRange = pick && pick.id === path && pick.revision === revision ? pick.range : null
  const editing = useMemo(() => path && revision ? { view, revision, drafts: matchingDrafts(drafts, view, path, revision) } : undefined, [drafts, view, path, revision])
  const onLineSelectionEnd = useCallback((range: SelectedLineRange | null) => {
    if (!range) review.pick(view, null)
    else if (ready && path) {
      const parsed = fileDiffOf(diff)
      if (parsed) review.pick(view, { id: path, range, revision: draftRevision(parsed) })
    }
  }, [diff, path, ready, view])
  const comments = useMemo(
    () =>
      allComments.filter(
        (comment) =>
          comment.path === path
      ),
    [allComments, path]
  )

  /**
   * Which lines carry an annotation.
   *
   * Saved comments and the one being written, deduplicated: a line already
   * carrying a note that is now being edited must not ask for two slots, or
   * the diff renders the same block twice.
   */
  const annotations = useMemo(() => {
    const keys = new Set<string>()
    const list: Array<{ lineNumber: number; side: "additions" | "deletions" }> = []
    const add = (line: number, side: "additions" | "deletions") => {
      const key = `${side}:${line}`
      if (keys.has(key)) return
      keys.add(key)
      list.push({ lineNumber: line, side })
    }
    for (const comment of comments) add(comment.line, comment.side)
    for (const { anchor } of editing?.drafts ?? []) add(anchor.line, anchor.side)
    if (pickedRange) {
      const end = pickEnd(pickedRange)
      add(end.lineNumber, end.side)
    }
    return list
  }, [comments, editing, pickedRange])

  const toggleDir = useCallback((key: string) => {
    // Read through the store rather than the hook value so the callback stays
    // stable and the row components keep their memoization.
    const current = prefsStore.get().collapsedDirs
    setPref(
      "collapsedDirs",
      current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key]
    )
  }, [])

  const updateStaging = useCallback(async (paths: string[], stage: boolean) => {
    stageVersion.current += 1
    inFlightWrites.current += 1
    const next = new Map(requestedStages.current)
    for (const path of paths) next.set(path, stage)
    requestedStages.current = next
    setStageOverrides(next)
    setPendingWrites(inFlightWrites.current)
    try {
      if (stage) await gitActions.stage(paths)
      else await gitActions.unstage(paths)
    } catch (error) {
      toast.error(stage ? "Files were not staged" : "Files were not unstaged", {
        duration: ACTION_TOAST_MS,
        description: error instanceof Error ? error.message : String(error),
        action: { label: "Refresh changes", onClick: () => void actions.refreshGit() },
      })
    } finally {
      inFlightWrites.current -= 1
      if (inFlightWrites.current) setPendingWrites(inFlightWrites.current)
      else {
        const version = stageVersion.current
        await actions.refreshGit()
        if (!inFlightWrites.current && stageVersion.current === version) {
          const settled = new Map<string, boolean>()
          requestedStages.current = settled
          setStageOverrides(settled)
          setPendingWrites(0)
        }
      }
    }
  }, [])

  const stagePaths = useCallback(async (paths: string[], stage: boolean) => {
    // Only paths whose state changes. A folder or "everything" selection
    // includes rows already where the user wants them, and one of those can
    // be a staged deletion, which exists in neither the index nor the
    // worktree; the engine refuses a selection it cannot find and the whole
    // write fails. Ask only for the rows that move.
    const current = new Map(files.map((file) => [file.path, requestedStages.current.get(file.path) ?? file.staged]))
    const targets = new Set(paths.filter((path) => current.get(path) !== stage))
    if (targets.size === 0) return
    // One call for the whole folder: `git add -- a b c` is atomic where a loop
    // would emit a status refresh per file and flicker the list.
    await updateStaging([...targets], stage)
  }, [files, updateStaging])

  const toggleStage = useCallback((file: GitFile) => stagePaths([file.path], !(requestedStages.current.get(file.path) ?? file.staged)), [stagePaths])
  const discardPaths = useCallback((paths: readonly string[]) => {
    const chosen = new Set(paths)
    void discardFiles(files.filter((file) => chosen.has(file.path) && file.status !== "conflicted"))
  }, [files])

  if (files.length === 0 && !reviewingTurn) {
    return (
      <div className={cn("flex min-h-0 flex-col", inline ? "shrink" : "h-full")}>
        {peer ? null : <WorktreeReview />}
        {/* A clean tree is exactly when history is the interesting part: the branch opens it. */}
        {git?.root ? <ChangesHeader files={files} staged={0} staging={false} onPickFile={pickCommitFile} onPickCommit={pickCommit} /> : null}
        <div className="min-h-0 flex-1">
          {git?.root ? (
            <Blank
              icon={<CheckCircle2Icon />}
              title="Working tree is clean"
              body={`Nothing has changed on ${git.branch ?? "this branch"}. Edits appear here as the agent makes them.`}
            />
          ) : (
            <StartRepository />
          )}
        </div>
        {/* Still here on a clean tree — a branch you have finished committing
            is exactly when you want to open the pull request. */}
        {!inline && !peer && git?.root ? <CommitBox staged={0} total={0} /> : null}
        {!inline && !peer ? <PullRequestCard /> : null}
      </div>
    )
  }

  if (layout === "review" || reviewingTurn) {
    return (
      <div className={cn("flex min-h-0 flex-col", inline ? "flex-1" : "h-full")}>
        {peer ? null : <WorktreeReview />}
        {/* The stream counts its own files; the line above it is only the branch, its history and push. */}
        <ChangesHeader files={files} staged={staged} staging={staging} counts={false} onPickFile={pickCommitFile} onPickCommit={pickCommit} />
        <ReviewStream away={peer} files={files} workspace={workspace} staged={staged} onReviewInCenter={openWorkingTree} />
        {peer ? null : <ReviewBar workspace={workspace} />}
        {!inline && !peer ? <CommitBox staged={staged} total={files.length} /> : null}
        {!inline && !peer ? <PullRequestCard /> : null}
      </div>
    )
  }

  return (
    <div className={cn("flex min-h-0 flex-col", inline ? "shrink" : "h-full")}>
      {peer ? null : <WorktreeReview />}
      <ChangesHeader files={files} staged={staged} staging={staging} onStageAll={() => void stagePaths(files.map((file) => file.path), staged !== files.length)} onExpand={openWorkingTree} onPickFile={pickCommitFile} onPickCommit={pickCommit} />

      <ChangeList rows={flat ? flatRows(listed.shown) : rows} compact={showDiff} fitContent={inline && !showDiff} renderRow={(row) => row.kind === "dir" ? (
        <DirRow row={row} busy={row.paths.some((path) => stageOverrides.has(path))} onToggle={toggleDir} onStage={stagePaths} onDiscard={discardPaths} />
      ) : (
        <FileRow row={row} flat={flat} busy={stageOverrides.has(row.file.path)} active={selected === row.file.path} onSelect={selectFile} onToggleStage={toggleStage} onDiscard={discardPaths} />
      )} after={listed.folded ? <FoldedTests folded={listed.folded} className="h-7 pl-1" /> : undefined} />

      {showDiff ? (
        <div className="relative mt-1 flex min-h-0 flex-1 flex-col">
          {/* Closing from the pane itself, not only from the header: the thing
              you want gone is the thing your pointer is already over. */}
          <div className="flex h-7 shrink-0 items-center gap-1 px-2.5">
            <span className="min-w-0 flex-1 truncate font-mono text-label text-faint">
              {active?.path ?? ""}
            </span>
            <IconAction
              label={diffStyle === "unified" ? "Show side by side" : "Show unified diff"}
              size="xs"
              data-on={diffStyle === "split" || undefined}
              onClick={() => setPref("diffStyle", diffStyle === "unified" ? "split" : "unified")}
            >
              <Columns2Icon />
            </IconAction>
            <IconAction
              label={wrapDiff ? "Disable line wrapping" : "Wrap long lines"}
              size="xs"
              data-on={wrapDiff || undefined}
              onClick={() => setPref("wrapDiff", !wrapDiff)}
            >
              <WrapTextIcon />
            </IconAction>
            <span aria-hidden className="w-2" />
            <IconAction
              label="Close the diff"
              size="xs"
              onClick={() => togglePref("autoOpenDiff")}
            >
              <XIcon />
            </IconAction>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
        {!path ? (
          <p className="p-4 text-ui text-faint">Select a file to read its diff. Staging is available without opening a preview.</p>
        ) : !ready ? (
          <GitLoading kind="diff" label={`Reading ${path}`} />
        ) : diff.preview ? (
          <GitDiffPreviewView path={diff.path} preview={diff.preview} />
        ) : diff.binary || (!diff.oldFile && !diff.newFile) ? (
          <p className="p-3 text-ui text-faint">
            {diff.binary ? "Binary file — no text diff." : "No text content to compare."}
          </p>
        ) : (
          <HighlightPool>
            <Virtualizer className="min-h-full">
              <MultiFileDiff
                {...(diff.oldFile && diff.newFile
                  ? { oldFile: diff.oldFile, newFile: diff.newFile }
                  : diff.newFile
                    ? { oldFile: null, newFile: diff.newFile }
                    : { oldFile: diff.oldFile!, newFile: null })}
                options={{
                  theme: DIFF_THEME,
                  disableFileHeader: true,
                  diffStyle,
                  overflow: wrapDiff ? "wrap" : "scroll",
                  // Off by default, which is why the comment control rendered
                  // nowhere at all. `onGutterUtilityClick` is the other half of
                  // this API and the two are mutually exclusive — a custom slot
                  // owns its own click.
                  enableGutterUtility: true,
                  // A press on a line number picks it, shift or a drag extends
                  // the range, and the field under it adds the lines as a chip.
                  enableLineSelection: true,
                  onLineSelectionEnd,
                }}
                selectedLines={pickedRange}
                lineAnnotations={annotations}
                renderAnnotation={(annotation) => (
                  <Annotation
                    editing={editing}
                    line={annotation.lineNumber}
                    side={annotation.side}
                    comments={comments}
                    selection={pickedRange && path && isPickEnd(pickedRange, annotation) ? (
                      <PickedDiffLines
                        draft={pick?.field}
                        path={workspacePath(`${workspace}/${path}`, store.get().meta?.cwd)}
                        base="HEAD"
                        diff={pickedDiff}
                        range={pickedRange}
                        onDone={() => review.pick(view, null)}
                      />
                    ) : undefined}
                  />
                )}
                renderGutterUtility={(getHoveredLine) => (
                  <GutterAdd
                    onClick={() => {
                      const hovered = getHoveredLine()
                      if (!hovered || !path) return
                      review.pick(view, null)
                      const parsed = fileDiffOf(diff)
                      if (!parsed) return
                      review.start({
                        owner,
                        workspace,
                        path,
                        line: hovered.lineNumber,
                        side: hovered.side,
                        code: lineAt(diff, hovered.lineNumber, hovered.side),
                        base: "HEAD",
                      }, view, draftRevision(parsed))
                    }}
                  />
                )}
              />
            </Virtualizer>
          </HighlightPool>
            )}
          </div>
        </div>
      ) : null}

      {peer ? null : <ReviewBar workspace={workspace} />}
      {!inline && !peer ? <CommitBox staged={staged} total={files.length} /> : null}
      {!inline && !peer ? <PullRequestCard /> : null}
    </div>
  )
}

/**
 * The cell at a row's end: the staging checkbox, shown under the pointer or focus. Staged rows keep the check, so what
 * the next commit takes reads at a glance. A conflicted file keeps its letter here until the pointer comes. Folders
 * carry the same control and act on everything beneath them, partial when only some of it is staged.
 */
function StageCell({
  state,
  mark,
  label,
  busy,
  onToggle,
}: {
  state: "on" | "off" | "partial"
  mark?: StatusMark
  label: string
  busy: boolean
  onToggle: () => void
}) {
  if (useWorkspaceFocus().peer) return mark ? <span className={mark.tone} title={mark.title}>{mark.glyph}</span> : null
  const shown = state !== "off" || busy
  return (
    <span className="relative flex size-6 shrink-0 items-center justify-center">
      {mark ? (
        <span title={mark.title} className={cn(
          "pointer-events-none font-mono text-label leading-none font-semibold transition-opacity duration-100 group-hover:opacity-0 group-focus-within:opacity-0",
          mark.tone,
          shown && "opacity-0"
        )}>
          {mark.glyph}
        </span>
      ) : null}
      <button
        type="button"
        role="checkbox"
        aria-label={label}
        aria-checked={state === "partial" ? "mixed" : state === "on"}
        aria-busy={busy}
        onClick={(event) => {
          // The row underneath is a click target too; staging must not also
          // expand a folder or open a diff.
          event.stopPropagation()
          onToggle()
        }}
        className={cn(
          "pressable stage-hit-target absolute inset-0 flex cursor-pointer items-center justify-center select-none transition-opacity duration-100 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100",
          !shown && "opacity-0"
        )}
      >
        <span aria-hidden className={cn(
          "pointer-events-none flex size-3.5 items-center justify-center ring-1 ring-inset transition-colors duration-100",
          state === "off" ? "ring-foreground/35 hover:ring-foreground/55" : "bg-foreground/80 ring-foreground/80"
        )}>
          {state === "on" ? (
            <svg viewBox="0 0 10 10" className="size-2.5 text-background" aria-hidden>
              <path d="M1.8 5.2 4 7.3 8.2 2.9" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : state === "partial" ? (
            <span className="block h-[1.5px] w-[7px] rounded-full bg-background" />
          ) : null}
        </span>
      </button>
    </span>
  )
}

/** Where a row's content starts, as the Files tab indents. */
function indent(depth: number) {
  return { paddingInlineStart: 4 + depth * TREE_INDENT }
}

/** One faint line per enclosing folder, under that folder's chevron. */
function Guides({ depth }: { depth: number }) {
  if (depth === 0) return null
  return <>{Array.from({ length: depth }, (_, level) => (
    <span key={level} aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-foreground/[0.07]" style={{ left: 4 + level * TREE_INDENT + 6 }} />
  ))}</>
}

function DirRow({
  row,
  busy,
  onToggle,
  onStage,
  onDiscard,
}: {
  busy: boolean
  row: Extract<TreeRow, { kind: "dir" }>
  onToggle: (key: string) => void
  onStage: (paths: string[], stage: boolean) => void
  onDiscard: (paths: readonly string[]) => void
}) {
  const state = row.staged === 0 ? "off" : row.staged === row.files ? "on" : "partial"
  const FolderGlyph = row.collapsed ? FolderIcon : FolderOpenIcon
  return (
    <div className="group relative flex h-7 items-center gap-1 select-none transition-colors duration-100 hover:bg-fill-hover">
      <Guides depth={row.depth} />
      <button
        type="button"
        aria-expanded={!row.collapsed}
        onClick={() => onToggle(row.key)}
        title={row.key}
        style={indent(row.depth)}
        className="pressable stage-hit-target flex h-full min-w-0 flex-1 items-center gap-1.5 text-left"
      >
        <ChevronRightIcon className={cn("size-3 shrink-0 text-faint transition-transform duration-150 ease-[var(--ease-out)]", !row.collapsed && "rotate-90")} />
        <FolderGlyph className="size-3.5 shrink-0 text-faint" />
        <span className="min-w-0 truncate text-row text-foreground/85">{row.label}</span>
        {/* Open, the files below say what the count would; it earns its
            place when it hides them or when only part of them is staged. */}
        {row.collapsed || state === "partial" ? (
          <span className="tabular shrink-0 text-label text-faint">
            {state === "partial" ? `${row.staged} of ${row.files}` : row.files}
          </span>
        ) : null}
      </button>
      <DiscardAction label={`Discard changes in ${row.label}`} onDiscard={() => onDiscard(row.paths)} />
      {row.collapsed ? <LineCounts insertions={row.insertions} deletions={row.deletions} className="group-hover:hidden group-focus-within:hidden" /> : null}
      <StageCell
        state={state}
        busy={busy}
        // Partially staged reads as "not yet done", so the useful action is to
        // finish staging it rather than to clear what you already picked.
        label={state === "on" ? `Unstage ${row.label}` : `Stage all of ${row.label}`}
        onToggle={() => onStage(row.paths, state !== "on")}
      />
    </div>
  )
}

/** Shown on the row's hover or focus, as VS Code's is; the dialog it opens says what goes. */
function DiscardAction({ label, onDiscard }: { label: string; onDiscard: () => void }) {
  if (useWorkspaceFocus().peer) return null
  return (
    <IconAction label={label} size="xs" onClick={onDiscard} className="hidden text-faint group-hover:flex group-focus-within:flex focus-visible:flex">
      <Undo2Icon />
    </IconAction>
  )
}

function FileRow({
  row,
  flat,
  active,
  busy,
  onSelect,
  onToggleStage,
  onDiscard,
}: {
  busy: boolean
  row: Extract<TreeRow, { kind: "file" }>
  /** A row of the flat list: the folder reads faint after the name, cut from its start when the row is narrow. */
  flat: boolean
  active: boolean
  onSelect: (path: string) => void
  onToggleStage: (file: GitFile) => void
  onDiscard: (paths: readonly string[]) => void
}) {
  const file = row.file
  const slash = file.path.lastIndexOf("/")
  const name = flat ? file.path.slice(slash + 1) : row.label
  const folder = flat && slash > 0 ? file.path.slice(0, slash) : ""
  // Only a conflict keeps its letter: added, modified and deleted read from the counts and the struck name.
  const conflicted = file.status === "conflicted"
  return (
    <div data-change-path={file.path} data-status={file.status} className={cn(
      "group relative flex h-7 items-center gap-1 select-none transition-colors duration-100",
      active ? "bg-fill-selected" : "hover:bg-fill-hover"
    )}>
      <Guides depth={row.depth} />
      <button
        type="button"
        onClick={() => onSelect(file.path)}
        title={file.path}
        aria-label={file.status === "deleted" ? `${file.path}, deleted` : file.path}
        style={indent(row.depth)}
        className="pressable stage-hit-target flex h-full min-w-0 flex-1 items-center gap-1.5 text-left"
      >
        {/* In the tree, files sit under their folder's label, past the chevron column. */}
        {flat ? null : <span className="w-3 shrink-0" />}
        <FileIcon path={file.path} className={cn("size-3.5 shrink-0 text-faint/80", flat && "ml-1")} />
        <span className={cn(
          "truncate text-row",
          folder ? "max-w-[70%] shrink-0" : "min-w-0",
          file.status === "deleted" ? "text-faint line-through decoration-faint/60" : conflicted ? "text-negative" : active ? "text-foreground" : "text-foreground/85"
        )}>
          {name}
        </span>
        {/* Right to left, so a long path loses its start ("…components/rail") and keeps the folder nearest the file. */}
        {folder ? <span data-change-folder className="min-w-0 truncate text-left text-label text-faint/80 [direction:rtl]"><bdi dir="ltr">{folder}</bdi></span> : null}
      </button>
      {!conflicted ? <DiscardAction label={`Discard changes to ${file.path}`} onDiscard={() => onDiscard([file.path])} /> : null}
      <LineCounts insertions={file.insertions} deletions={file.deletions} className="group-hover:hidden group-focus-within:hidden" />
      <StageCell
        state={file.staged ? "on" : "off"}
        mark={conflicted ? MARK[file.status] : undefined}
        busy={busy}
        label={file.staged ? `Unstage ${file.path}` : `Stage ${file.path}`}
        onToggle={() => onToggleStage(file)}
      />
      <Slot name="changes.file.trailing" file={file} />
    </div>
  )
}

/** One row a file, sorted by path, nothing to open: the list a short change reads as. */
function flatRows(files: readonly GitFile[]): TreeRow[] {
  return [...files].sort((a, b) => a.path.localeCompare(b.path)).map((file) => ({ kind: "file" as const, key: file.path, label: file.path, depth: 0, file }))
}

/**
 * The Changes view's one header line. On the left, the branch the work is on and how far ahead it is; it opens what's
 * not pushed, the next step for it (push, open or update the pull request) and the branch's history. On the right,
 * the size of the change, with the count of files and what's staged in its tip; under the pointer Stage all and
 * Review every change take its place.
 */
function ChangesHeader({ files, staged, staging, counts = true, onStageAll, onExpand, onPickFile, onPickCommit }: {
  files: readonly GitFile[]
  staged: number
  staging: boolean
  /** Off where the view below counts the change itself (the Review stream): the line is then the branch alone. */
  counts?: boolean
  onStageAll?: () => void
  onExpand?: () => void
  onPickFile: (hash: string, path: string) => void
  onPickCommit: (hash: string, subject: string) => void
}) {
  const sized = useMemo(() => {
    const counted = files.every((file) => file.insertions !== null && file.deletions !== null)
    return {
      counted,
      insertions: files.reduce((sum, file) => sum + (file.insertions ?? 0), 0),
      deletions: files.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
    }
  }, [files])
  const sentence = `${files.length} ${files.length === 1 ? "change" : "changes"}${staged > 0 ? ` · ${staged} staged` : ""}`
  const { peer } = useWorkspaceFocus()
  const actions = counts && files.length > 0 && onStageAll && onExpand
  return (
    <div data-changes-header className="group/head flex h-9 shrink-0 items-center gap-1 pr-2 pl-2 text-label">
      <BranchChip onPickFile={onPickFile} onPickCommit={onPickCommit} />
      <span className="flex-1" />
      {actions ? (
        <span className="hidden items-center text-faint group-hover/head:flex group-focus-within/head:flex">
          {peer ? null : <IconAction label={staged === files.length ? "Unstage everything" : "Stage everything"} size="xs" onClick={onStageAll}>
            {staged === files.length ? <MinusIcon /> : <PlusIcon />}
          </IconAction>}
          <IconAction label="Review every change" size="xs" onClick={onExpand}>
            <Maximize2Icon />
          </IconAction>
        </span>
      ) : null}
      <ChangesViewMenu />
      {counts && files.length > 0 ? (
        // The counts already project pending checkbox intent, so a stage write in flight only marks the reading busy.
        <span role="status" aria-label={sentence} aria-busy={staging || undefined} title={sentence} data-changes-counts className={cn("flex items-center pr-1", actions && "group-hover/head:hidden group-focus-within/head:hidden")}>
          {sized.counted && (sized.insertions || sized.deletions) ? <LineCounts insertions={sized.insertions} deletions={sized.deletions} /> : <span className="tabular text-faint">{`${files.length} ${files.length === 1 ? "file" : "files"}`}</span>}
        </span>
      ) : null}
    </div>
  )
}

/**
 * How the panel lays out the working tree, beside it rather than in Settings: Files (a list with staging, a diff as a
 * tab) or Review (every diff in one scroll), whether the list is a folded tree or each folder once, and whether test
 * files are listed or folded out of it (`lib/test-files.ts`).
 */
function ChangesViewMenu() {
  const layout = usePrefs((prefs) => prefs.changesView)
  const filesView = usePrefs((prefs) => prefs.filesView)
  const foldTests = usePrefs((prefs) => prefs.foldTestFiles)
  return (
    <Menu>
      <MenuTrigger asChild>
        <IconAction label="How Changes shows the working tree" size="xs" data-changes-view className="text-faint">
          <SlidersHorizontalIcon />
        </IconAction>
      </MenuTrigger>
      <MenuContent align="end" className="w-56">
        <MenuLabel>Layout</MenuLabel>
        <MenuRadioGroup value={layout} onValueChange={(next) => { if (next === "files" || next === "review") setPref("changesView", next) }}>
          <MenuRadioItem value="files" data-changes-layout="files">Files, a diff as a tab</MenuRadioItem>
          <MenuRadioItem value="review" data-changes-layout="review">Review, every diff in one scroll</MenuRadioItem>
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuLabel>Files list</MenuLabel>
        <MenuRadioGroup value={filesView} onValueChange={(next) => { if (next === "tree" || next === "folders") setPref("filesView", next) }}>
          <MenuRadioItem value="tree" data-changes-files="tree">A folded tree</MenuRadioItem>
          <MenuRadioItem value="folders" data-changes-files="folders">Each folder once</MenuRadioItem>
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuLabel>Test files</MenuLabel>
        <MenuRadioGroup value={foldTests ? "folded" : "listed"} onValueChange={(next) => setPref("foldTestFiles", next === "folded")}>
          <MenuRadioItem value="listed" data-changes-tests="listed">Listed with the rest</MenuRadioItem>
          <MenuRadioItem value="folded" data-changes-tests="folded">Folded out of the list</MenuRadioItem>
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  )
}

/**
 * The branch, as a chip: its name and the commits not pushed. It opens a popover with the next step for the branch
 * (`GitActionControl`: push, publish, open or update the pull request) and its history (`GitLog`), each commit opening
 * its diff in the center, which puts the popover away.
 */
function BranchChip({ onPickFile, onPickCommit }: {
  onPickFile: (hash: string, path: string) => void
  onPickCommit: (hash: string, subject: string) => void
}) {
  const branch = useSession((state) => state.git?.branch)
  const ahead = useSession((state) => state.git?.ahead ?? 0)
  const behind = useSession((state) => state.git?.behind ?? 0)
  const head = useSession((state) => Boolean(state.git?.head))
  const root = useSession((state) => state.git?.root)
  // Several repositories share the panel, so the chip names the one it is about.
  const { peer } = useWorkspaceFocus()
  const named = useSession((state) => Boolean(state.git?.repositories?.length))
  const [open, setOpen] = useState(false)
  const pickFile = useCallback((hash: string, path: string) => {
    setOpen(false)
    onPickFile(hash, path)
  }, [onPickFile])
  const pickCommit = useCallback((hash: string, subject: string) => {
    setOpen(false)
    onPickCommit(hash, subject)
  }, [onPickCommit])
  if (!root) return null
  const name = branch ?? "Detached HEAD"
  const repository = root.split(/[\\/]/).filter(Boolean).at(-1)
  const spoken = [`Branch ${name}`, ahead ? `${ahead} not pushed` : "", behind ? `${behind} incoming` : ""].filter(Boolean).join(", ")
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-branch-chip
          data-repository={root}
          aria-label={spoken}
          title={`${named ? `${repository} · ` : ""}${name} — history${peer ? "" : " and push"}`}
          className="pressable flex h-7 min-w-0 items-center gap-1.5 px-1.5 text-label text-muted-foreground transition-colors duration-100 hover:bg-fill-hover hover:text-foreground aria-expanded:bg-raised aria-expanded:text-foreground"
        >
          <GitBranchIcon className="size-3.5 shrink-0 text-faint" />
          <span className="min-w-0 truncate">{name}</span>
          {ahead > 0 ? <span className="tabular flex shrink-0 items-center text-faint"><ArrowUpIcon className="size-3" />{ahead}</span> : null}
          {behind > 0 ? <span className="tabular flex shrink-0 items-center text-faint"><ArrowDownIcon className="size-3" />{behind}</span> : null}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={4} data-branch-popover className="w-80 max-w-[calc(100vw-1rem)] p-0">
        {branch ? (
          <div data-git-actions data-repository={root} className="flex h-10 items-center gap-2 pr-1.5 pl-3">
            <span className="tabular min-w-0 flex-1 truncate text-label text-faint">
              {ahead > 0 ? `${ahead} not pushed` : behind > 0 ? `${behind} incoming` : "Up to date"}
            </span>
            {head && !peer ? <GitActionControl cwd={root} branch={branch} /> : null}
          </div>
        ) : null}
        <div className="max-h-80 overflow-y-auto overscroll-contain">
          <GitLog onPickFile={pickFile} onPickCommit={pickCommit} />
        </div>
      </PopoverContent>
    </Popover>
  )
}

/**
 * A folder that isn't a Git repository yet: the one step that makes its edits diffs here. Git's own `init`, in the
 * folder the project is; the panel reads the new repository's status once it's there.
 */
function StartRepository() {
  const [starting, setStarting] = useState(false)
  const [failed, setFailed] = useState(false)
  const start = async () => {
    setStarting(true)
    setFailed(false)
    try {
      await gitActions.init()
      await actions.refreshGit()
    } catch (cause) {
      console.warn(`Git couldn't start a repository here ${JSON.stringify({ error: causeText(cause) })}`)
      setFailed(true)
    } finally {
      setStarting(false)
    }
  }
  return (
    <Blank
      icon={<GitBranchIcon />}
      title="This folder isn't a Git repository"
      body="Start one to see the agent's edits here as diffs, and to commit them."
      action={
        <div className="mt-1 flex flex-col items-center gap-2" data-start-repository>
          <Action size="sm" disabled={starting} onClick={() => void start()}>
            {starting ? "Starting…" : failed ? "Try again" : "Start a Git repository"}
          </Action>
          {failed ? <p role="status" className="text-label text-muted-foreground">Git couldn&apos;t start one here.</p> : null}
        </div>
      }
    />
  )
}
