import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useContext } from "react"
import { ChevronDownIcon, ExpandIcon, RotateCwIcon } from "lucide-react"
import { FileIcon } from "@/components/ui/file-icon"
import { usePhoneViewer } from "@/components/viewer/use-phone-viewer"
import { ExpandedFilePreview } from "@/components/viewer/expanded-file-preview"
import { heldTranscriptFile, imagePreviewError, imageReadPoint, readTranscriptFile, whenImageAvailable } from "@/state/transcript-media"
import { CATCH_UP_STALLED, CATCHING_UP, readBeganAt, useRepairStalled, whenReadAgain } from "@/state/transcript-owner"
import { passing } from "@/lib/quiet-retry"
import { hostWords } from "@/lib/mend"
import { viewer } from "@/state/viewer"
import { personNow } from "@/state/screen-origin"
import { formatBytes } from "@/lib/attachments"
import { filePreviewFormat } from "@mako/host/contracts/file-preview"
import type { FileContents } from "@/lib/types"
import { AssetPreviewContext, useAssetPreview } from "@/components/viewer/asset-preview-context"
import { useGalleryItem } from "@/components/viewer/media-gallery-store"
import { MediaTileContext } from "@/components/viewer/media-tile-context"
import { PreviewRecoveryContext, type PreviewRecovery } from "@/components/viewer/preview-recovery"
import { NO_TRANSCRIPT_COPY, OFFLINE_FILE, type FileReadPurpose } from "@mako/host/contracts/git-workspace-search"
import { unrepairedRead } from "@mako/host/contracts/live-conversations"
import { useTranscriptSource } from "./source-context"
import { InlineMedia } from "./inline-media"
import { InlinePage } from "./inline-page"
import { pageLink, withPageQuery } from "@/lib/inline-file-links"
import type { MediaSize } from "@/components/viewer/media-tile-layout"

const RichFilePreview = lazy(
  () => import("@/components/viewer/rich-file-preview")
)

/**
 * File ownership is resolved through the conversation, never guessed by MIME.
 * A picture or video draws as itself (`InlineMedia`), in a grid as a tile,
 * and opens in the enclosing gallery; a page served by URL draws as the
 * page (`InlinePage`); anything else is a card that expands.
 * `purpose: "preview"`: the transcript shows it unasked, so a file outside
 * the Thread's folders that isn't media, a page or a PDF stays a link. A
 * page's `path` may carry what its link asked of it (`objview.html?f=chair.glb`):
 * the page is read without it and shown with it, inline and full screen (Open in a tab carries it too).
 */
export function InlineFilePreview({
  path: spelled,
  name,
  mimeType,
  initiallyOpen = false,
  resolvedFile,
  sizeKnown = true,
  onPreviewError,
  recheck,
  purpose,
  size,
}: {
  path: string
  name: string
  mimeType?: string
  initiallyOpen?: boolean
  resolvedFile?: FileContents
  sizeKnown?: boolean
  onPreviewError?: () => void
  recheck?(): void
  purpose?: FileReadPurpose
  /** A picture's pixels, known before it is read: its place is held at its shape. */
  size?: MediaSize
}) {
  const { path, query } = useMemo(() => pageLink(spelled), [spelled])
  const context = useTranscriptSource()
  const tile = useContext(MediaTileContext)
  const [requested, setRequested] = useState(false)
  const [mediaFailed, setMediaFailed] = useState<{ attempt: number; final: boolean }>()
  const owner = useContext(AssetPreviewContext)
  const galleryOpen = owner?.enlarged || requested
  const phone = usePhoneViewer()
  // A collection already waits for its chip. A standalone page must also
  // wait before asking the owner for its contents or starting its scripts.
  const compactPage = phone && !owner && purpose === "preview" && filePreviewFormat(path, mimeType) === "html"
  const [shownPage, setShownPage] = useState<string>()
  const pageKey = compactPage ? JSON.stringify([context.liveId, context.threadPath, context.owner, spelled]) : undefined
  const deferred = compactPage && shownPage !== pageKey
  const [pageId, setPageId] = useState<string>()
  const host = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [inlineHeight, setInlineHeight] = useState(0)
  const [open, setOpen] = useState(initiallyOpen)
  const [mode, setMode] = useState<"preview" | "source">("preview")
  const [attempt, setAttempt] = useState(0)
  const [localEnlarged, setEnlarged] = useState(false)
  const changeEnlarged = (value: boolean) => {
    if (value) setInlineHeight(body.current?.getBoundingClientRect().height ?? 0)
    if (collection) collection.setEnlarged(value)
    else setEnlarged(value)
  }
  const key = JSON.stringify([
    path,
    context.liveId,
    context.owner,
    context.threadPath,
    purpose,
    attempt,
  ])
  const [loaded, setLoaded] = useState<{
    key: string
    file?: FileContents
    error?: string
    /**
     * For a read refused while the host couldn't confirm the conversation (`unrepairedRead`): how many times it had been
     * said readable again when the read began (`readAgain`), to ask once more when that moves.
     */
    again?: number
    missing?: ReturnType<typeof imageReadPoint>
  }>()
  // A read this window already holds draws at once: a row scrolled back into view, a Thread opened again. A
  // Retry or Refresh (`attempt`) asks the host again.
  const held = useMemo(
    () => (resolvedFile || attempt > 0 || context.owner?.unavailable ? undefined : heldTranscriptFile({ path, liveId: context.liveId, threadPath: context.threadPath, purpose })),
    [resolvedFile, attempt, path, context.liveId, context.threadPath, context.owner, purpose]
  )
  useEffect(() => {
    const element = host.current
    if (deferred || !element || resolvedFile || held || loaded?.key === key) return
    const controller = new AbortController()
    const read = () => {
        const point = context.liveId && context.owner?.remote ? imageReadPoint(context.liveId) : undefined
        const asked = readTranscriptFile({
          path,
          liveId: context.liveId,
          threadPath: context.threadPath,
          purpose,
        }, { fresh: attempt > 0, signal: controller.signal })
        // The count the read began at, which may be one already out that this preview joined.
        const askedAt = readBeganAt(context.liveId, asked)
        void asked.then(
          (file) => {
            if (controller.signal.aborted) return
            const missing = file.withheld === NO_TRANSCRIPT_COPY || file.withheld === OFFLINE_FILE
            setLoaded({ key, file, missing: missing && point ? { ...point, again: askedAt } : undefined })
          },
          (error) => {
            if (controller.signal.aborted) return
            const message = error instanceof Error ? hostWords(error) : "This file could not be read"
            const transient = message === OFFLINE_FILE || passing({ error })
            setLoaded(unrepairedRead(message)
              ? { key, error: CATCHING_UP, again: askedAt }
              : { key, error: message, missing: point && transient ? { ...point, again: askedAt } : undefined })
          }
        )
    }
    // Gallery navigation must load even if the selected inline owner is offscreen; a hidden grid item reads only then.
    if (galleryOpen) {
      read()
      return () => { controller.abort() }
    }
    if (tile?.kind === "hidden") return
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      read()
    }, { rootMargin: "240px" })
    observer.observe(element)
    return () => {
      controller.abort()
      observer.disconnect()
    }
  }, [deferred, path, context.liveId, context.threadPath, context.owner, key, resolvedFile, held, attempt, galleryOpen, loaded?.key, purpose, tile?.kind])
  const answered = loaded?.key === key ? loaded : held ? { key, file: held, error: undefined } : undefined
  // A read refused while the host couldn't confirm its conversation (its listing was being read again) asks once more
  // when the host says it can (`readAgain`), with nothing for the person to do.
  const failedAgain = answered?.error === undefined ? undefined : loaded?.again
  const stalled = useRepairStalled()
  // Said as a wait, with nothing to press, until then; once that read of the list stalled, as a failure to try again,
  // which reads the list again too (`repairStalled`).
  const waiting = failedAgain !== undefined && !stalled
  const result = failedAgain !== undefined && stalled ? { ...answered, error: CATCH_UP_STALLED } : answered
  useEffect(() => failedAgain === undefined ? undefined :
    whenReadAgain(context.liveId, failedAgain, () => setAttempt((count) => count + 1)), [context.liveId, failedAgain])
  const file = resolvedFile ?? result?.file
  const imageError = mode === "preview" ? imagePreviewError(file) : undefined
  const original = imageError ? undefined : file
  const collection = useAssetPreview(original, mode, result?.error ?? imageError)
  const enlarged = collection?.enlarged ?? localEnlarged
  const format =
    file?.media ?? filePreviewFormat(path, file?.mimeType ?? mimeType)
  // A page shown by URL draws inline like a picture; one only in memory still waits to be opened.
  const automatic =
    format === "image" || format === "video" || format === "audio" || (format === "html" && !!file?.previewUrl)
  const expanded = !!collection || open || (automatic && mode !== "source")
  const showSource = file && !file.binary
  const missing = loaded?.key === key && format === "image" ? loaded.missing : undefined
  useEffect(() => missing && context.liveId
    ? whenImageAvailable(context.liveId, missing, () => setAttempt(count => count + 1))
    : undefined, [missing, context.liveId])
  const visual = (format === "image" || format === "video") && mode === "preview" && !file?.withheld
  const openPath = resolvedFile ? undefined : path
  const failure = result?.error ?? (mediaFailed?.final ? "The preview didn't load" : undefined)
  // A URL that didn't load (a host restarted since, a file rewritten) is read again once on its own; a second
  // failure is the file's, and is said. A file handed in already is its owner's to read again.
  const retry = useCallback((quiet = false) => {
    if (resolvedFile) {
      onPreviewError?.()
      return Boolean(onPreviewError)
    }
    if (quiet && mediaFailed?.attempt === attempt) {
      setMediaFailed({ attempt, final: true })
      return false
    }
    if (!quiet && recheck && missing) {
      recheck()
      return true
    }
    // A gallery can request the original while its tile is outside the viewport.
    if (!quiet && imageError) setRequested(true)
    setMediaFailed(quiet ? { attempt: attempt + 1, final: false } : undefined)
    setAttempt(attempt + 1)
    return true
  }, [resolvedFile, onPreviewError, recheck, missing, mediaFailed?.attempt, attempt, imageError])
  const recovery = useMemo<PreviewRecovery>(() => ({ retry, path: openPath }), [retry, openPath])
  const galleryItem = useMemo(() => visual && !collection ? {
    name,
    path: openPath,
    file: original,
    error: failure ?? imageError,
    element: () => host.current,
    request: () => setRequested(true),
    retry,
  } : null, [visual, collection, name, openPath, original, failure, imageError, retry])
  const openInGallery = useGalleryItem(galleryItem)
  const disclosure = compactPage ? (
    <button data-page-toggle={spelled} type="button" aria-expanded={!deferred} onClick={() => setShownPage(deferred ? pageKey : undefined)}
      className="not-prose pressable my-2 flex min-h-11 w-full items-center gap-2 bg-fill-hover px-3 text-left text-ui">
      <FileIcon path={name} className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
      <span className="text-label text-muted-foreground">{deferred ? "Preview" : "Hide"}</span>
      <ChevronDownIcon aria-hidden className={`size-4 shrink-0 text-muted-foreground ${deferred ? "" : "rotate-180"}`} />
    </button>
  ) : null
  if (deferred) return disclosure
  if (visual)
    return (
      <PreviewRecoveryContext value={recovery}>
        <InlineMedia
          phone={phone}
          hostRef={host}
          path={path}
          name={name}
          format={format}
          file={file}
          error={failure ?? (tile && file?.thumbnailUrl ? undefined : imageError)}
          waiting={waiting && result?.error === failure}
          tile={tile}
          size={size}
          openPath={openPath}
          onOpen={collection ? () => changeEnlarged(true) : openInGallery ?? (() => changeEnlarged(true))}
          onRetry={() => retry()}
          onMediaError={() => retry(true)}
        />
        {file && !collection && !openInGallery ? <ExpandedFilePreview file={file} name={name} mode={mode} open={enlarged} onOpenChange={changeEnlarged} focusTarget={() => host.current?.querySelector<HTMLButtonElement>("button") ?? null} /> : null}
      </PreviewRecoveryContext>
    )
  // A page by URL keeps the query its link asked for.
  if (format === "html" && (file ? Boolean(file.previewUrl && !file.previewUrl.startsWith("data:")) : !resolvedFile)) {
    const page = file?.previewUrl && query ? { ...file, previewUrl: withPageQuery(file.previewUrl, query) } : file
    return (
      <>
        {disclosure}
        <InlinePage
          phone={phone}
          key={JSON.stringify([key, page?.previewUrl, query])}
          reportKey={JSON.stringify([key, query, window.innerWidth])}
          hostRef={host}
          path={spelled}
          name={name}
          file={page}
          error={result?.error}
          waiting={waiting}
          openPath={openPath}
          onExpand={(origin) => {
            if (collection) collection.setEnlarged(true, origin)
            else {
              setPageId(origin)
              setEnlarged(true)
            }
          }}
          onOpen={(id) => void viewer.open(personNow(), path, undefined, context.threadPath, context.liveId, undefined, query, file && { id, file })}
          onRetry={() => setAttempt(attempt + 1)}
        />
        {page && !collection ? <ExpandedFilePreview pageOrigin={pageId} file={page} name={name} mode="preview" open={enlarged} onOpenChange={changeEnlarged} focusTarget={() => host.current?.querySelector<HTMLButtonElement>('button[title="Full screen"]') ?? null} /> : null}
      </>
    )
  }
  if (file?.withheld)
    return (
      <div ref={host} data-inline-file-preview={path} className="not-prose my-2 flex min-w-0 items-center gap-2 text-ui">
        <FileIcon path={name} mimeType={file.mimeType} className="size-4 shrink-0 text-muted-foreground" />
        <button type="button" className="pressable min-w-0 truncate font-medium underline decoration-hairline underline-offset-3 hover:decoration-current" onClick={() => void viewer.open(personNow(), path, undefined, context.threadPath, context.liveId)}>{name}</button>
        <span className="min-w-0 text-label text-faint">{missing ? "Image unavailable" : file.withheld}</span>
        {missing && <button type="button" className="pressable shrink-0 text-label font-medium" aria-label={`Retry preview of ${name}`} onClick={() => retry()}>Try again</button>}
      </div>
    )
  return (
    <PreviewRecoveryContext value={recovery}>
    <div
      ref={host}
      data-inline-file-preview={path}
      className="not-prose my-3 overflow-hidden asset-surface bg-raised text-ui"
    >
      <div className={phone ? "flex items-center gap-1 px-2 [&_button]:min-h-11 [&_button:not(:first-of-type)]:min-w-11 [&_a]:min-h-11" : "flex items-center gap-2 px-3 py-2.5"}>
        <FileIcon path={name} mimeType={file?.mimeType ?? mimeType} className="size-4 shrink-0 text-muted-foreground" />
        <button
          type="button"
          className="pressable flex min-w-0 flex-1 items-center gap-2 text-left"
          aria-label={`Preview ${name}`}
          aria-expanded={expanded}
          onClick={() => {
            if (automatic) setMode(expanded ? "source" : "preview")
            else setOpen(!open)
          }}
        >
          <span className="truncate font-medium">{name}</span>
          <ChevronDownIcon
            aria-hidden
            className={`size-3.5 shrink-0 text-faint transition-transform ${expanded ? "rotate-180" : ""}`}
          />
        </button>
        {file ? (
          <button type="button" aria-label={`Expand ${name}`} title="Expand preview" onClick={() => changeEnlarged(true)} className="pressable p-1 text-muted-foreground hover:bg-fill-hover hover:text-foreground">
            <ExpandIcon className="size-3.5" />
          </button>
        ) : null}
        {file && sizeKnown && !phone ? (
          <span className="text-label text-faint tabular-nums">
            {formatBytes(file.size)}
          </span>
        ) : null}
        {/* While it waits for the account's list it asks again by itself: pressing would only be refused again. A read
            that failed offers its one action, Retry, beside what went wrong. */}
        {waiting || result?.error ? null : (
          <button
            type="button"
            className="pressable p-1 text-faint hover:bg-fill-hover"
            aria-label={`Refresh ${name}`}
            onClick={() => setAttempt(attempt + 1)}
          >
            <RotateCwIcon className="size-3.5" />
          </button>
        )}
        {resolvedFile?.previewUrl ? (
          <a className="pressable px-2 py-1 text-label text-muted-foreground hover:bg-fill-hover" href={resolvedFile.previewUrl} target="_blank" rel="noreferrer">Open original</a>
        ) : (
          <button type="button" className="pressable px-2 py-1 text-label text-muted-foreground hover:bg-fill-hover" onClick={() => void viewer.open(personNow(), path, undefined, context.threadPath, context.liveId)}>Open</button>
        )}
      </div>
      {result?.error ? (
        <div className="flex items-center gap-2 border-t border-hairline px-3 py-2 text-label text-faint">
          <span className="min-w-0 flex-1" role={waiting ? "status" : undefined}>{result.error}</span>
          {waiting ? null : (
            <button
              className="pressable p-1"
              aria-label={`Retry ${name}`}
              onClick={() => setAttempt(attempt + 1)}
            >
              <RotateCwIcon className="size-3.5" />
            </button>
          )}
        </div>
      ) : expanded && !enlarged ? (
        <div ref={body} className="border-t border-hairline">
          {showSource ? (
            <div className="flex gap-1 border-b border-hairline px-3 py-1.5 text-label">
              {(["preview", "source"] as const).map((value) => (
                <button
                  key={value}
                  aria-pressed={mode === value}
                  onClick={() => setMode(value)}
                  className={`pressable px-2 py-1 ${mode === value ? "bg-fill-selected text-foreground" : "text-faint hover:bg-fill-hover"}`}
                >
                  {value === "preview" ? "Preview" : "Source"}
                </button>
              ))}
            </div>
          ) : null}
          <Suspense
            fallback={
              <p className="min-h-64 p-4 text-faint">Loading preview…</p>
            }
          >
            {file ? (
              <RichFilePreview key={key} file={file} mode={mode} name={name} onExpand={() => changeEnlarged(true)} />
            ) : (
              <p role="status" className="min-h-64 p-4 text-faint">
                Reading file…
              </p>
            )}
          </Suspense>
        </div>
      ) : enlarged && expanded ? <div aria-hidden style={{ height: inlineHeight }} /> : null}
      {file && !collection ? <ExpandedFilePreview file={file} name={name} mode={mode} open={enlarged} onOpenChange={changeEnlarged} focusTarget={() => host.current?.querySelector<HTMLButtonElement>('button[title="Expand preview"]') ?? null} /> : null}
    </div>
    </PreviewRecoveryContext>
  )
}
