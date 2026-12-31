import { PageDestination } from "./page-destination"
import { lazy, Suspense, useEffect, useMemo, useState, useRef, type ReactNode } from "react"
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { FileIcon } from "@/components/ui/file-icon"
import type { FileContents } from "@/lib/types"
import { LazyBoundary } from "@/components/ui/lazy-boundary"
import { LazyFailed } from "@/components/ui/lazy-failed"
import { PatientFallback } from "@/components/ui/patient-fallback"
import { PreviewFailure } from "./preview-failure"
import { usePhoneViewer } from "./use-phone-viewer"
import { ZoomPullContext } from "./zoom-pull"

const RichFilePreview = lazy(() => import("./rich-file-preview"))

/**
 * A single expanded renderer; callers suspend the inline body while it is open. On a phone it's the whole screen, as
 * Photos' viewer is: a picture in it is pulled down to close it, the viewer fading as it goes (`ZoomPullContext`).
 */
export function ExpandedFilePreview({ pageOrigin, file, name, mode, open, onOpenChange, focusTarget, navigation, error, identity = name, actions }: {
  pageOrigin?: string
  file?: FileContents
  name: string
  identity?: string
  error?: string
  mode?: "preview" | "source"
  open: boolean
  onOpenChange(open: boolean): void
  focusTarget?(): HTMLElement | null
  navigation?: { index: number; count: number; previous(): void; next(): void }
  /** Controls for the file shown, beside the close button: a media actions menu. */
  actions?: ReactNode
}) {
  const returnFocus = useRef<HTMLElement>(null)
  const [view, setView] = useState({ open, identity, mode: mode ?? "preview" })
  if (view.open !== open || view.identity !== identity)
    setView({ open, identity, mode: open ? mode ?? "preview" : view.mode })
  const selectedMode = view.mode
  const phone = usePhoneViewer()
  const content = useRef<HTMLDivElement>(null)
  const close = useRef(onOpenChange)
  useEffect(() => {
    close.current = onOpenChange
  })
  const pull = useMemo(() => ({
    moved: (progress: number) => content.current?.style.setProperty("--pull", String(progress)),
    dismiss: () => close.current(false),
  }), [])
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent ref={content} overlayClassName={phone ? "z-60 bg-transparent backdrop-blur-none" : "z-60"} className={phone
      ? "z-60 inset-0 top-0 left-0 flex h-dvh w-screen max-w-none translate-x-0 translate-y-0 flex-col overflow-hidden border-0 bg-transparent! p-0 pt-[env(safe-area-inset-top)] pb-[var(--safe-bottom,env(safe-area-inset-bottom))] shadow-none! data-open:zoom-in-100 data-closed:zoom-out-100"
      : "z-60 flex h-[min(76dvh,48rem)] w-[min(84vw,64rem)] max-w-none flex-col overflow-hidden p-0 asset-surface"} data-phone-viewer={phone ? "" : undefined} onKeyDown={(event) => {
      if (!navigation || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const target = event.target
      // Document controls keep their own cursor, cell and playback shortcuts.
      if (!(target instanceof HTMLElement) || target.closest("input, textarea, select, video, audio, [contenteditable], [role=grid], canvas, iframe")) return
      if (event.key === "ArrowLeft" && navigation.index > 0) { event.preventDefault(); navigation.previous() }
      if (event.key === "ArrowRight" && navigation.index + 1 < navigation.count) { event.preventDefault(); navigation.next() }
    }} data-expanded-file-preview={name} data-zoom-scope onOpenAutoFocus={(event) => {
      // A finger opened it: the viewer itself takes focus, not its first button, which would wear a focus ring.
      if (phone) {
        event.preventDefault()
        content.current?.focus({ preventScroll: true })
      }
      const active = document.activeElement
      if (active instanceof HTMLElement) returnFocus.current = active.closest("[data-inline-file-preview], [data-inline-document]")?.querySelector<HTMLButtonElement>(`button[title="Expand preview"]`) ?? active
    }} onCloseAutoFocus={(event) => {
      event.preventDefault()
      const target = focusTarget?.() ?? returnFocus.current
      if (target?.isConnected) target.focus({ preventScroll: true })
    }}>
      {/* The phone's backdrop, fading as a picture is pulled down so the Thread shows through. */}
      {phone ? <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-shell opacity-[calc(1-var(--pull,0))]" /> : null}
      {/* On a phone two fingers on its bar would zoom the page behind the viewer: they're held, as on the picture. */}
      <div className={phone ? "flex min-w-0 shrink-0 touch-pan-x touch-pan-y items-center gap-1 px-2 py-1 [&_button]:min-h-11 [&_button]:min-w-11 opacity-[calc(1-2*var(--pull,0))]" : "flex min-w-0 shrink-0 items-center gap-3 px-4 py-3"}>
        <FileIcon path={name} mimeType={file?.mimeType} className="size-4 shrink-0 text-muted-foreground" />
        <DialogTitle className="min-w-0 flex-1 truncate">{name}</DialogTitle>
        {file && !file.binary ? <div className="flex gap-1 text-label" aria-label="Document view">
          {(["preview", "source"] as const).map((value) => <button key={value} type="button" aria-pressed={selectedMode === value} onClick={() => setView({ open, identity, mode: value })} className={`pressable px-2 py-1 ${selectedMode === value ? "bg-fill-selected text-foreground" : "text-muted-foreground hover:bg-fill-hover"}`}>{value === "preview" ? "Preview" : "Source"}</button>)}
        </div> : null}
        {navigation && navigation.count > 1 ? <div className="flex shrink-0 items-center gap-1 text-label">
          <button type="button" aria-label="Previous attachment" disabled={navigation.index === 0} onClick={navigation.previous} className="pressable p-1.5 text-muted-foreground hover:bg-fill-hover disabled:opacity-30"><ChevronLeftIcon className="size-4" /></button>
          <span className="px-1 tabular-nums text-faint">{navigation.index + 1} / {navigation.count}</span>
          <button type="button" aria-label="Next attachment" disabled={navigation.index + 1 === navigation.count} onClick={navigation.next} className="pressable p-1.5 text-muted-foreground hover:bg-fill-hover disabled:opacity-30"><ChevronRightIcon className="size-4" /></button>
        </div> : null}
        {actions}
        <DialogClose aria-label="Close preview" className="pressable p-1.5 text-muted-foreground hover:bg-fill-hover hover:text-foreground">
          <XIcon className="size-4" />
        </DialogClose>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {open ? <PageDestination origin={selectedMode === "preview" ? pageOrigin : undefined}><LazyBoundary fallback={() => <LazyFailed what="The preview" />}><Suspense fallback={<PatientFallback what="the preview"><p role="status" className="p-4 text-ui text-faint">Loading preview…</p></PatientFallback>}>
          {file ? <ZoomPullContext value={phone ? pull : null}><RichFilePreview key={identity} file={file} name={name} mode={selectedMode} expanded /></ZoomPullContext> : error ? <PreviewFailure what="file" reason={error} /> : <p role="status" className="p-4 text-ui text-faint">{`Reading ${name}…`}</p>}
        </Suspense></LazyBoundary></PageDestination> : null}
      </div>
    </DialogContent>
  </Dialog>
}
