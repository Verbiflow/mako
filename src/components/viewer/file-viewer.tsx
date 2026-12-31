import { PageDestination } from "./page-destination"
import { personNow } from "@/state/screen-origin"
import { LazyBoundary } from "@/components/ui/lazy-boundary"
import { LazyFailed } from "@/components/ui/lazy-failed"
import { PatientFallback } from "@/components/ui/patient-fallback"
import { CodePiece } from "@/components/ui/code-piece"
import { binaryDiffCode } from "@/desk/pieces"
import {
  Fragment,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type RefObject,
} from "react"
import type { SelectedLineRange } from "@pierre/diffs"
import { Action, Blank, IconAction } from "@/components/ui/kit"
import { Divider } from "@/components/shell/divider"
import { GitDiffPreviewView } from "@/components/inspector/git-diff-preview"
import { GitLoading } from "@/components/inspector/git-loading"
import { StageStrip } from "@/components/stage/stage-strip"
import { PlanDocumentView } from "@/components/viewer/plan-view"
import { TranscriptControls } from "@/components/viewer/transcript-controls"
import { closeWorkbenchPane, engageWorkbenchPane, focusWorkbenchPane } from "@/state/session-panes"
import { useTabDrag, type DropSide } from "@/state/tab-drag"
import { TranscriptSourceContext, useOwnedSource } from "@/components/transcript/source-context"
import { desktop, useCanOpenHere } from "@/state/desktop"
import { whenImageAvailable } from "@/state/transcript-media"
import { PreviewRecoveryContext } from "./preview-recovery"
import { peerFile } from "@/state/transcript-owner"
import { prefsStore } from "@/state/prefs"
import { store } from "@/state/session"
import {
  AGENT_TAB_ID,
  viewer,
  useViewer,
  type PaneSession,
  type ViewerDiff,
  type ViewerDocument,
  type ViewerPane,
} from "@/state/viewer"
import { cn } from "@/lib/utils"
import { fileKind } from "@/lib/file-kinds"
import { FileIcon } from "@/components/ui/file-icon"
import {
  AtSignIcon,
  BookOpenIcon,
  Code2Icon,
  ExternalLinkIcon,
  RefreshCwIcon,
} from "lucide-react"

/** The highlighting runtime is heavy and nobody has opened a file yet. */
const View = lazy(() =>
  import("@/components/viewer/file-view").then((module) => ({
    default: module.FileView,
  }))
)

/** One pane's chat: its Session while unfocused, and whether it has the composer. */
export interface AgentSurfaceProps {
  paneId?: string
  session?: PaneSession
  composer: boolean
}

/**
 * The central workbench for the agent session, files, and diffs.
 *
 * Tabs belong to a pane, transient previews are replaced by the state layer,
 * and the optional second pane writes drag sizes directly to its DOM node so
 * highlighting and Markdown do not re-render on every pointer move.
 */
export function FileViewer({
  AgentSurface,
  className,
  style,
  workspaceRef,
}: {
  AgentSurface: ComponentType<AgentSurfaceProps>
  className?: string
  style?: CSSProperties
  workspaceRef: RefObject<HTMLDivElement | null>
}) {
  const path = useViewer((state) => state.path)
  const documents = useViewer((state) => state.documents)
  const panes = useViewer((state) => state.panes)
  const focusedPaneId = useViewer((state) => state.focusedPaneId)
  const split = useViewer((state) => state.split)
  const [firstPanes] = useState(() => new Set(panes.map((pane) => pane.id)))
  const panesHost = useRef<HTMLDivElement>(null)
  const secondary = useRef<HTMLDivElement>(null)
  const resizeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [bounds, setBounds] = useState({ width: 0, height: 0 })
  const [paneWidth, setPaneWidth] = useState(420)
  const [paneHeight, setPaneHeight] = useState(320)

  useEffect(() => {
    if (!path) return
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (event.key === "Escape") {
        event.preventDefault()
        viewer.showAgent(personNow())
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [path])

  useEffect(() => {
    const node = panesHost.current
    if (!node) return
    const update = (width: number, height: number) => {
      setBounds((current) =>
        current.width === width && current.height === height
          ? current
          : { width, height }
      )
    }
    const initial = node.getBoundingClientRect()
    update(initial.width, initial.height)
    const observer = new ResizeObserver((entries) => {
      const content = entries[0]?.contentRect
      if (!content) return
      if (resizeTimer.current) clearTimeout(resizeTimer.current)
      resizeTimer.current = setTimeout(
        () => update(content.width, content.height),
        80
      )
    })
    observer.observe(node)
    return () => {
      observer.disconnect()
      if (resizeTimer.current) clearTimeout(resizeTimer.current)
    }
  }, [])

  const hasSecondPane = panes.length === 2
  const horizontal = split === "right"
  const holdsAgent = (pane: ViewerPane) => pane.tabIds.includes(AGENT_TAB_ID)
  const chats = panes.filter(holdsAgent).length
  // The composer sits in the focused chat, or else in the chat showing the
  // active conversation, so there is always exactly one.
  const composerPane =
    panes.find((pane) => pane.id === focusedPaneId && holdsAgent(pane)) ??
    panes.find((pane) => holdsAgent(pane) && !pane.session) ??
    panes.find(holdsAgent)
  const closable = (pane: ViewerPane) => hasSecondPane && (chats === 2 || !holdsAgent(pane))

  const secondMin = horizontal
    ? Math.min(240, bounds.width / 2)
    : Math.min(180, bounds.height / 2)
  const secondMax = horizontal
    ? Math.max(secondMin, bounds.width - secondMin - 1)
    : Math.max(secondMin, bounds.height - secondMin - 1)
  const secondSize = clamp(
    horizontal ? paneWidth : paneHeight,
    secondMin,
    secondMax
  )

  return (
    <div
      ref={workspaceRef}
      data-workbench
      style={style}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-col overflow-hidden bg-surface",
        className
      )}
    >
      <div
        ref={panesHost}
        className={cn(
          "flex min-h-0 min-w-0 flex-1",
          hasSecondPane && !horizontal && "flex-col"
        )}
      >
        {panes.map((pane, index) => {
          const second = index === 1
          // A pane made by a split grows in once, as it mounts.
          const arrived = !firstPanes.has(pane.id)
          const from = horizontal ? (second ? "right" : "left") : second ? "down" : "up"
          return (
            <Fragment key={pane.id}>
              {second ? (
                <Divider
                  side={horizontal ? "right" : "bottom"}
                  size={secondSize}
                  min={secondMin}
                  max={secondMax}
                  onResize={(next) => {
                    if (!secondary.current) return
                    if (horizontal) secondary.current.style.width = `${next}px`
                    else secondary.current.style.height = `${next}px`
                  }}
                  onCommit={(next) => {
                    if (horizontal) setPaneWidth(next)
                    else setPaneHeight(next)
                  }}
                />
              ) : null}
              <div
                ref={second ? secondary : undefined}
                style={second ? (horizontal ? { width: secondSize } : { height: secondSize }) : undefined}
                data-arrive-from={arrived ? from : undefined}
                className={cn(
                  "flex min-h-0 min-w-0",
                  second ? "shrink-0" : "flex-1",
                  arrived && "workbench-pane-arrive"
                )}
              >
                <FilePane
                  AgentSurface={AgentSurface}
                  pane={pane}
                  documents={documents}
                  focused={focusedPaneId === pane.id}
                  framed={hasSecondPane && focusedPaneId === pane.id}
                  composer={composerPane?.id === pane.id}
                  canClosePane={closable(pane)}
                />
              </div>
            </Fragment>
          )
        })}
      </div>
    </div>
  )
}

const FilePane = memo(function FilePane({
  AgentSurface,
  pane,
  documents,
  focused,
  framed,
  composer,
  canClosePane,
}: {
  AgentSurface: ComponentType<AgentSurfaceProps>
  pane: ViewerPane
  documents: Record<string, ViewerDocument>
  focused: boolean
  /** Two panes stand side by side and this one has focus: its frame says which. One pane alone has none. */
  framed: boolean
  composer: boolean
  canClosePane: boolean
}) {
  const agent = pane.activeId === AGENT_TAB_ID
  const hasAgent = pane.tabIds.includes(AGENT_TAB_ID)
  const document = pane.activeId ? documents[pane.activeId] : undefined
  const chat = useRef<HTMLDivElement>(null)
  // The first press in a chat without focus only moves focus there. Its
  // buttons act on the active conversation, which is still the other one.
  const swallow = useRef(false)

  return (
    <section
      aria-label="Workbench pane"
      data-pane-id={pane.id}
      data-chat={agent || undefined}
      data-slide-anchor="start"
      onPointerDownCapture={(event) => {
        const target = event.target instanceof Element ? event.target : null
        const resting = Boolean(target?.closest("[data-pane-reply]"))
        swallow.current =
          !focused && agent && Boolean(pane.session) && Boolean(target && chat.current?.contains(target)) && !resting
        if (resting) engageWorkbenchPane(pane.id)
        else focusWorkbenchPane(personNow(), pane.id)
      }}
      className={cn(
        "workbench-pane relative flex min-h-0 min-w-0 flex-1 flex-col bg-surface",
        framed && "workbench-pane-focused"
      )}
    >
      <StageStrip paneId={pane.id} canClosePane={canClosePane} />
      {hasAgent ? (
        <div
          ref={chat}
          onClickCapture={(event) => {
            if (!swallow.current) return
            swallow.current = false
            event.preventDefault()
            event.stopPropagation()
          }}
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col",
            !agent && "hidden"
          )}
        >
          <AgentSurface paneId={pane.id} session={pane.session} composer={composer} />
        </div>
      ) : null}
      {!agent && document ? <DocumentView document={document} /> : null}
      {!agent && !document ? <EmptyPane paneId={pane.id} canClose={canClosePane} /> : null}
      <PaneDropOverlay paneId={pane.id} />
    </section>
  )
})

/** A pane with nothing of its own to show says so, and closes: never a blank half of the window. */
function EmptyPane({ paneId, canClose }: { paneId: string; canClose: boolean }) {
  return (
    <div data-pane-empty className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-ui text-faint">
      <p>Nothing is open in this pane.</p>
      {canClose ? (
        <Action tone="tonal" size="md" onClick={() => closeWorkbenchPane(personNow(), paneId)}>
          Close pane
        </Action>
      ) : null}
    </div>
  )
}

const DROP_LABELS = {
  left: "Open on the left",
  right: "Open to the right",
  up: "Open above",
  down: "Open below",
  center: "Open here",
} satisfies Record<DropSide, string>

/** Where a dragged tab would land in this pane, while one is dragged. */
function PaneDropOverlay({ paneId }: { paneId: string }) {
  const dragging = useTabDrag((state) => state.drag !== null)
  const side = useTabDrag((state) => (state.zone && "paneId" in state.zone && state.zone.paneId === paneId ? state.zone.side : null))
  const panes = useViewer((state) => state.panes.length)
  if (!dragging) return null
  return (
    <div className="pane-drop" data-side={side ?? undefined} aria-hidden>
      <div className="pane-drop-plate">{side ? (panes > 1 ? "Show here" : DROP_LABELS[side]) : null}</div>
    </div>
  )
}

export function DocumentView({ document }: { document: ViewerDocument }) {
  const source = useOwnedSource(document)
  const canOpenHere = useCanOpenHere(source, document.path)
  const stale = document.fileOwner !== undefined && document.fileOwner !== source.owner.generation
  useEffect(() => {
    if (!document.missingImage || !document.liveId || source.owner.unavailable) return
    if (stale) return void viewer.recoverImage(document)
    return whenImageAvailable(document.liveId, document.missingImage, () => void viewer.recoverImage(document))
  }, [document, stale, source.owner])
  const retry = useCallback((quiet = false) => {
    if (quiet) return false
    viewer.retry(personNow(), document.id)
    return true
  }, [document.id])
  if (document.kind === "plan" && document.plan) return <PlanDocumentView document={document} of={document.plan} />
  const previewable =
    document.kind === "transcript" ||
    (document.kind === "file" &&
      (hasRichPreview(document.path) || Boolean(document.file?.artifactPreview)))
  return (
    <>
      <div className="flex h-8 shrink-0 items-center gap-1 px-2">
        {document.kind === "transcript" ? (
          <TranscriptControls document={document} />
        ) : (
          <DocumentTitle path={document.path} file={document.kind === "file" ? document.file : undefined} />
        )}
        {document.file?.truncated ? (
          <span className="shrink-0 bg-raised px-1.5 py-px text-label text-caution">
            first 2 MB
          </span>
        ) : null}
        {previewable ? (
          <Action
            size="xs"
            aria-pressed={document.renderMode === "preview"}
            onClick={() =>
              viewer.setRenderMode(
                document.id,
                document.renderMode === "preview" ? "source" : "preview"
              )
            }
          >
            {document.renderMode === "preview" ? (
              <Code2Icon />
            ) : (
              <BookOpenIcon />
            )}
            <span>
              {document.renderMode === "preview" ? "Source" : "Preview"}
            </span>
          </Action>
        ) : null}
        {document.kind === "file" ? (
          <>
            <IconAction
              label="Mention this file in the composer"
              size="xs"
              onClick={() => {
                window.dispatchEvent(
                  new CustomEvent("mako:insert", {
                    detail: `@${document.path} `,
                  })
                )
              }}
            >
              <AtSignIcon />
            </IconAction>
            <IconAction
              label="Re-read from disk"
              size="xs"
              onClick={() => peerFile(document.liveId) ? viewer.retry(personNow(), document.id) : viewer.refresh(document.path)}
            >
              <RefreshCwIcon />
            </IconAction>
            {canOpenHere && !stale ? <IconAction
              label="Open in your editor"
              size="xs"
              onClick={() =>
                void desktop.openInEditor(
                  document.path,
                  prefsStore.get().externalEditor
                )
              }
            >
              <ExternalLinkIcon />
            </IconAction> : null}
          </>
        ) : null}
      </div>

      <div
        className={cn(
          "min-h-0 flex-1 overflow-auto",
          document.loading && "opacity-60"
        )}
      >
        {document.error || stale ? (
          <Unread document={document} />
        ) : document.loading ? (
          <GitLoading kind="diff" label={`Reading ${document.kind === "transcript" ? document.title : document.path}`} />
        ) : document.kind === "diff" && document.diff ? (
          <CenterDiff diff={document.diff} />
        ) : (document.kind === "file" || document.kind === "transcript") && document.file ? (
          <PageDestination origin={document.renderMode === "preview" ? document.pageOrigin : undefined}>
            <LazyBoundary fallback={() => <LazyFailed what="The file" />}>
              <Suspense fallback={<PatientFallback what="the file"><GitLoading kind="diff" label={`Opening ${document.title}`} /></PatientFallback>}>
                <TranscriptSourceContext value={source}>
                  <PreviewRecoveryContext value={{ retry }}>
                    <View
                      file={document.file}
                      line={document.line}
                      mode={document.renderMode}
                      query={document.query}
                      commentPath={document.kind === "file" ? document.path : undefined}
                    />
                  </PreviewRecoveryContext>
                </TranscriptSourceContext>
              </Suspense>
            </LazyBoundary>
          </PageDestination>
        ) : (
          <GitLoading kind="diff" label={`Reading ${document.path}`} />
        )}
      </div>
    </>
  )
}

/**
 * The diff engine, loaded only when a diff actually opens here — it carries
 * a syntax-highlighting runtime that has no business in the boot path.
 *
 * Lines picked in a file's diff (a press on a line number, shift-press or a
 * drag to extend) get the field that adds them to the message, under the
 * last of them; one range is picked at a time across the files shown.
 */
const LazyDiff = lazy(async () => {
  const [{ MultiFileDiff, Virtualizer }, { DIFF_THEME }, { Annotation }, { PickedDiffLines }, { fileDiffOf }, { isPickEnd, pickEnd, workspacePath }] = await Promise.all([
    import("@pierre/diffs/react"),
    import("@/lib/diff-theme"),
    import("@/components/inspector/review"),
    import("@/components/inspector/diff-line-pick"),
    import("@/lib/git-file-diff"),
    import("@/lib/line-comments"),
  ])
  type Pick = (path: string, range: SelectedLineRange | null) => void

  function CenterFileDiff({ diff, base, root, range, onPick }: {
    diff: import("@/lib/types").GitDiff
    base?: string
    root: string
    range: SelectedLineRange | null
    onPick: Pick
  }) {
    const path = diff.path
    const onLineSelectionEnd = useCallback((next: SelectedLineRange | null) => onPick(path, next), [onPick, path])
    const options = useMemo(() => ({ theme: DIFF_THEME, diffStyle: "split" as const, enableLineSelection: true, onLineSelectionEnd }), [onLineSelectionEnd])
    const fileDiff = useMemo(() => (range ? fileDiffOf(diff) : null), [diff, range])
    const annotations = useMemo(() => (range ? [pickEnd(range)] : []), [range])
    return (
      <MultiFileDiff
        {...(diff.oldFile && diff.newFile
          ? { oldFile: diff.oldFile, newFile: diff.newFile }
          : diff.newFile
            ? { oldFile: null, newFile: diff.newFile }
            : { oldFile: diff.oldFile!, newFile: null })}
        options={options}
        selectedLines={range}
        lineAnnotations={annotations}
        renderAnnotation={(annotation) => range && isPickEnd(range, annotation) ? (
          <Annotation
            line={annotation.lineNumber}
            side={annotation.side}
            comments={[]}
            selection={
              <PickedDiffLines
                path={workspacePath(root ? `${root}/${path}` : path, store.get().meta?.cwd)}
                base={base}
                diff={fileDiff}
                range={range}
                onDone={() => onPick(path, null)}
              />
            }
          />
        ) : null}
      />
    )
  }

  function Center({ diff }: { diff: ViewerDiff }) {
    const [picked, setPicked] = useState<{ path: string; range: SelectedLineRange } | null>(null)
    const onPick = useCallback<Pick>((path, range) => setPicked(range ? { path, range } : null), [])
    const root = diff.root ?? store.get().git?.root ?? ""
    const showable = diff.diffs.filter(
      (entry) => entry.binary || entry.preview || entry.oldFile || entry.newFile
    )
    if (showable.length === 0) {
      return (
        <p className="p-4 text-ui text-faint">No text content to compare.</p>
      )
    }
    return (
      <Virtualizer className="min-h-full">
        {showable.map((entry) => entry.binary ? (
          <CodePiece key={entry.path} code={binaryDiffCode} what="Binary diff">
            {({ BinaryDiff }) => <BinaryDiff diff={entry} />}
          </CodePiece>
        ) : entry.preview ? <GitDiffPreviewView key={entry.path} path={entry.path} preview={entry.preview} /> : (
          <CenterFileDiff
            key={entry.path}
            diff={entry}
            base={diff.base}
            root={root}
            range={picked?.path === entry.path ? picked.range : null}
            onPick={onPick}
          />
        ))}
        {diff.note ? <p className="p-3 text-label text-faint">{diff.note}</p> : null}
      </Virtualizer>
    )
  }
  return { default: Center }
})

function CenterDiff({ diff }: { diff: ViewerDiff }) {
  return (
    <LazyBoundary fallback={() => <LazyFailed what="The diff" />}>
      <Suspense fallback={<PatientFallback what="the diff"><GitLoading kind="diff" label="Loading diff" /></PatientFallback>}>
        <LazyDiff diff={diff} />
      </Suspense>
    </LazyBoundary>
  )
}

/** A file's name with its icon, its folder after it, and what it is: `TypeScript · 412 lines`. */
function DocumentTitle({ path, file }: { path: string; file?: ViewerDocument["file"] }) {
  const slash = path.lastIndexOf("/")
  const kind = fileKind(path)
  const lines = file && !file.binary && file.contents ? lineCount(file.contents) : undefined
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5 px-1" title={path}>
      <FileIcon path={path} className="size-3.5 text-faint" />
      <span className="shrink-0 truncate text-label font-medium text-foreground">{path.slice(slash + 1)}</span>
      {slash > 0 ? (
        <span className="min-w-0 truncate text-label text-faint" dir="rtl">
          <bdi>{path.slice(0, slash)}</bdi>
        </span>
      ) : null}
      <span className="ml-auto shrink-0 pl-2 text-label text-faint">
        {kind.label}
        {lines !== undefined ? ` · ${lines.toLocaleString()} ${lines === 1 ? "line" : "lines"}` : ""}
      </span>
    </span>
  )
}

function lineCount(text: string): number {
  let lines = 1
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) lines += 1
  return text.endsWith("\n") ? lines - 1 : lines
}

function hasRichPreview(path: string) {
  return /\.(?:csv|md|markdown|mdx|tsv)$/i.test(path)
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

/**
 * A tab with nothing to show because its read failed: what happened in a few words and the one thing to do. A file
 * that's no longer on disk closes; anything else reads again. The cause itself is in the log (`viewer.ts`).
 */
function Unread({ document }: { document: ViewerDocument }) {
  const paneId = useViewer((state) => state.panes.find((pane) => pane.tabIds.includes(document.id))?.id)
  const gone = document.kind === "file" && /ENOENT|no such file|not found|doesn.t exist/i.test(document.error ?? "")
  return gone && paneId ? (
    <Blank
      title={`${document.title} isn't on disk anymore`}
      body="It was moved or deleted since it opened."
      action={<Action size="sm" className="mt-1" onClick={() => viewer.closeTab(personNow(), paneId, document.id)}>Close tab</Action>}
    />
  ) : (
    <Blank
      title={`${document.title} couldn't be read`}
      action={<Action size="sm" className="mt-1" onClick={() => viewer.retry(personNow(), document.id)}>Read again</Action>}
    />
  )
}
