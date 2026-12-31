import { lazy, Suspense, useContext, useId, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react"
import { ArrowUpRightIcon, CodeIcon, ExpandIcon, XIcon } from "lucide-react"
import { PAGE_MIN_HEIGHT } from "@mako/host/contracts/page-frame"
import { AssetPreviewContext } from "@/components/viewer/asset-preview-context"
import { Skeleton } from "@/components/ui/skeleton"
import { HtmlFrame, type PageReport } from "@/components/viewer/html-frame"
import type { FileContents } from "@/lib/types"
import { cn } from "@/lib/utils"
import { MediaUnavailable, MediaWaiting } from "./media-preview"
import { LazyBoundary } from "@/components/ui/lazy-boundary"
import { LazyFailed } from "@/components/ui/lazy-failed"
import { PatientFallback } from "@/components/ui/patient-fallback"

const RichFilePreview = lazy(() => import("@/components/viewer/rich-file-preview"))

/** The tallest a page draws in the conversation before "Show all"; past it, it fades out. */
const PAGE_CAP = 560
/** The tallest a page grows when shown whole: a page that grows with its frame stops here. */
const PAGE_WHOLE_MAX = 12_000
/** A page's place before it reports a height, and when it can't (one too large to be fitted): a picture's default shape, never past the cap. */
const PAGE_UNMEASURED: CSSProperties = { aspectRatio: "16 / 10", maxHeight: PAGE_CAP }

/**
 * What pages last reported, by conversation, path and viewport width: a page drawn again (scrolled back into
 * view, its conversation reopened) holds its place from the first frame
 * instead of growing into it.
 */
const reports = new Map<string, PageReport>()
const REPORTS_KEPT = 500

function remember(path: string, report: PageReport) {
  reports.delete(path)
  reports.set(path, report)
  if (reports.size > REPORTS_KEPT) reports.delete(reports.keys().next().value!)
}

/**
 * A page the agent made, drawn as the page: no card and no tabs, a hairline
 * round it, as tall as its content between `PAGE_MIN_HEIGHT` and
 * `PAGE_CAP`, where it fades and offers the rest. The hairline is outside
 * the height (`box-content`), so the page's viewport is exactly the height it
 * reported: a page whose root is its viewport otherwise reports 2 px less
 * each time, and shrinks to the minimum. A page whose layout follows its
 * viewport (`fills`) keeps the height it's drawn at, with no "Show all",
 * and keeps it when drawn again. Until it reports a height, and when it
 * never does, it holds a picture's default shape. A page that loaded and
 * draws nothing (an app's `index.html`, whose script runs only in its app)
 * says so in a quiet box of the minimum height, the page still under it in
 * case it draws later. Its name and what can be done
 * with it (its source, full screen, a tab of its own) wait on hover, like a
 * picture's.
 */
export function InlinePage({ phone, reportKey, hostRef, path, name, file, error, waiting, openPath, onExpand, onOpen, onRetry }: {
  phone: boolean
  reportKey: string
  hostRef: RefObject<HTMLDivElement | null>
  /** What `data-inline-file-preview` names: the spelling the answer used. */
  path: string
  name: string
  /** The page as read, with the URL it is served at; absent until it is read. */
  file?: FileContents
  error?: string
  /** `error` says what the read waits for, and it loads by itself once it can (`MediaWaiting`). */
  waiting?: boolean
  /** A path a tab can open; absent for a page that came as bytes. */
  openPath?: string
  onExpand(origin: string): void
  onOpen(origin: string): void
  onRetry(): void
}) {
  const origin = useId()
  const collection = useContext(AssetPreviewContext)
  const dialog = useRef<HTMLDialogElement>(null)
  const [source, setSource] = useState(false)
  const expand = () => {
    const target = dialog.current
    if (!target || source) return onExpand(origin)
    // WebKit can put this ancestor in the top layer without removing
    // the iframe. Moving the frame to another parent would navigate it.
    target.close()
    target.showModal()
  }
  // A previous layout reserves space only. It must never suppress a report
  // from new content at the same path, or cover it with an old empty state.
  const [previous] = useState(() => reports.get(reportKey))
  const [current, setReport] = useState<PageReport>()
  const report = current ?? previous
  const [whole, setWhole] = useState(false)
  if (error)
    return (
      <div ref={hostRef} data-inline-file-preview={path} className="not-prose my-3">
        {waiting ? <MediaWaiting name={name} reason={error} /> : <MediaUnavailable name={name} reason={error} onRetry={onRetry} />}
      </div>
    )
  const empty = current !== undefined && !current.drawn && current.settled
  const content = report?.drawn ? Math.max(report.height, PAGE_MIN_HEIGHT) : undefined
  // A page that fills its viewport keeps the height it was given, and scrolls inside it as it would in a window.
  const long = content !== undefined && content > PAGE_CAP && !report?.fills
  const size: CSSProperties = empty ? { height: PAGE_MIN_HEIGHT } : content === undefined ? PAGE_UNMEASURED : { height: Math.min(content, whole ? PAGE_WHOLE_MAX : PAGE_CAP) }
  const heard = (next: PageReport) => {
    if (dialog.current?.matches(":modal") || (current?.fills && !next.fills)) return
    // One that finds it fills its viewport keeps the height it's drawn at, whatever viewport it measured on the way:
    // the height its frame holds (`HtmlFrame` reports it), within the bounds it's drawn in. Never this render's own
    // size, which can be a report behind: a frame that had taken 468 went back to the 365 it held before (CI, 2026-12-03).
    const kept = next.fills ? { ...next, height: Math.min(Math.max(next.height, PAGE_MIN_HEIGHT), whole ? PAGE_WHOLE_MAX : PAGE_CAP) } : next
    remember(reportKey, kept)
    setReport(kept)
  }
  const frame = file?.previewUrl ? (
    <HtmlFrame origin={origin} url={file.previewUrl} name={name} fill onReport={heard} />
  ) : <Skeleton className="block size-full rounded-none" />
  return (
    <div ref={hostRef} data-inline-file-preview={path} data-inline-page={empty ? "empty" : content === undefined ? "unmeasured" : "measured"} className={cn("group/page not-prose relative my-3 w-full", phone && "flex flex-col gap-1")}>
      {source && file ? (
        <div className="media-surface overflow-hidden border border-hairline bg-surface">
          <LazyBoundary fallback={() => <LazyFailed what="The page" />}>
            <Suspense fallback={<PatientFallback what="the page"><Skeleton className="block h-40 w-full" /></PatientFallback>}>
              <RichFilePreview file={file} mode="source" name={name} />
            </Suspense>
          </LazyBoundary>
        </div>
      ) : null}
      <div hidden={source} data-page-frame className={cn("media-surface relative box-content overflow-hidden border border-hairline", long && !whole && "page-fade")} style={size}>
        {phone && !collection && !("moveBefore" in Element.prototype) && "HTMLDialogElement" in globalThis && "showModal" in HTMLDialogElement.prototype ? (
          <dialog ref={dialog} open aria-label={name} onClose={event => {
            if (!event.currentTarget.open) event.currentTarget.show()
          }} className="group/frame static m-0 flex size-full max-h-none max-w-none flex-col border-0 bg-shell p-0 text-foreground [&:modal]:fixed [&:modal]:inset-0 [&:modal]:h-dvh [&:modal]:pt-[env(safe-area-inset-top)] [&:modal]:pb-[env(safe-area-inset-bottom)]">
            <div className="hidden shrink-0 items-center gap-2 pl-3 text-ui group-[:modal]/frame:flex">
              <span className="min-w-0 flex-1 truncate">{name}</span>
              <button type="button" aria-label="Close preview" className="pressable grid size-11 place-items-center" onClick={() => dialog.current?.close()}>
                <XIcon className="size-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1">{frame}</div>
          </dialog>
        ) : frame}
        {empty ? (
          <div data-page-empty className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-shell px-6 text-center">
            <span className="max-w-full truncate text-ui text-muted-foreground">{name} shows nothing on its own</span>
            <span className="max-w-full truncate text-label text-faint">It may need the app or server it was made for.</span>
          </div>
        ) : null}
      </div>
      {empty && !source ? null : (
        <span className="media-control pointer-events-none absolute top-2 left-2 max-w-[calc(100%-8rem)] truncate px-2 py-1 text-label opacity-0 transition-opacity duration-150 group-hover/page:opacity-100">{name}</span>
      )}
      {file ? (
        <div className={phone ? "order-first flex justify-end gap-1 [&_button]:size-11!" : "absolute top-2 right-2 flex gap-1 opacity-0 transition-opacity duration-150 group-hover/page:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100"}>
          {file.contents ? (
            <PageButton label={source ? `Show ${name} as a page` : `Show the source of ${name}`} title={source ? "Page" : "Source"} pressed={source} onClick={() => setSource(!source)}>
              <CodeIcon className="size-3.5" />
            </PageButton>
          ) : null}
          <PageButton label={`Show ${name} full screen`} title="Full screen" onClick={expand}>
            <ExpandIcon className="size-3.5" />
          </PageButton>
          {openPath ? (
            <PageButton label={`Open ${name} in a tab`} title="Open" onClick={() => onOpen(origin)}>
              <ArrowUpRightIcon className="size-3.5" />
            </PageButton>
          ) : null}
        </div>
      ) : null}
      {long && !source ? (
        <button type="button" aria-expanded={whole} onClick={() => setWhole(!whole)} className="media-control pressable absolute bottom-2 left-1/2 -translate-x-1/2 px-2.5 py-1 text-label">
          {whole ? "Show less" : "Show all"}
        </button>
      ) : null}
    </div>
  )
}

function PageButton({ label, title, pressed, onClick, children }: { label: string; title: string; pressed?: boolean; onClick(): void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={title} aria-pressed={pressed} onClick={onClick} className="media-control pressable grid size-7 place-items-center pointer-coarse:size-10 aria-pressed:bg-popover">
      {children}
    </button>
  )
}
