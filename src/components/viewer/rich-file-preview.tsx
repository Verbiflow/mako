import { useRef, useState, type SyntheticEvent } from "react"
import { Prose } from "@/components/transcript/markdown"
import { resolveMarkdownMedia } from "@/lib/markdown-media"
import {
  filePreviewFormat,
  officeFormat,
} from "@mako/host/contracts/file-preview"
import { OfficePreview } from "./office-preview"
import type { FileContents } from "@/lib/types"
import { ArtifactPreview } from "./artifact-preview"
import { PdfPreview } from "./pdf-preview"
import { DiagnosticPreview } from "./diagnostic-preview"
import { TabularPreview } from "./tabular-preview"
import { HtmlFrame } from "./html-frame"
import { MediaVideo } from "./media-video"
import { useMediaGallery } from "./media-gallery-store"
import { naturalSize } from "./media-tile-layout"
import { useDevicePixelRatio } from "./use-device-pixel-ratio"
import { PreviewFailure } from "./preview-failure"
import { usePreviewFailure } from "./preview-recovery"
import { usePinchToOpen } from "./use-pinch-to-open"
import { ZoomImage, type ZoomControls, type ZoomState } from "./zoom-surface"

/**
 * Shared expanded body for composer, reply cards and the file workbench. A picture, video, sound or document that
 * doesn't load is read again by whoever read it, and then says what can be done (`PreviewRecovery`).
 */
export default function RichFilePreview({
  file,
  mode = "preview",
  name: displayName,
  expanded = false,
  onExpand,
}: {
  file: FileContents
  mode?: "preview" | "source"
  name?: string
  expanded?: boolean
  onExpand?: () => void
}) {
  const gallery = useMediaGallery()
  const format =
    file.diagnostic ??
    officeFormat(displayName ?? file.path, file.mimeType) ??
    file.media ??
    filePreviewFormat(file.path, file.mimeType)
  const name = displayName ?? file.path.split("/").at(-1) ?? "File"
  const text = file.contents.slice(0, 64_000)
  if (mode === "source" || !format || format === "text")
    return (
      <div>
        <pre className={`${expanded ? "" : "max-h-80"} overflow-auto p-4 font-mono text-label [overflow-wrap:anywhere] whitespace-pre-wrap`}>
          {text ||
            (file.binary
              ? "Binary file. Open the original to inspect its contents."
              : "This file is empty.")}
        </pre>
        {file.truncated || file.contents.length > text.length ? (
          <p className="px-4 py-2 text-label text-faint">
            Source excerpt · open the original for the complete file.
          </p>
        ) : null}
      </div>
    )
  if (
    format === "har" ||
    format === "cpu-profile" ||
    format === "heap-profile" ||
    format === "heap-snapshot" ||
    format === "trace"
  )
    return file.previewUrl ? (
      <DiagnosticPreview
        key={file.previewUrl}
        url={file.previewUrl}
        format={format}
        expanded={expanded}
      />
    ) : (
      <p className="p-4 text-ui text-faint">
        Reopen this file to obtain its inspection URL.
      </p>
    )
  if (format === "pdf" && file.previewUrl)
    return (
      <div className={`${expanded ? "h-full" : "max-h-[60vh]"} overflow-auto`}>
        <PdfPreview url={file.previewUrl} name={name} expanded={expanded} />
      </div>
    )
  if (
    (format === "word" || format === "workbook" || format === "presentation") &&
    file.previewUrl
  )
    return <OfficePreview url={file.previewUrl} name={name} format={format} expanded={expanded} />
  if (
    (format === "image" || format === "video" || format === "audio") &&
    file.previewUrl
  )
    return (
      <FileMediaPreview
        key={file.previewUrl}
        format={format}
        url={file.previewUrl}
        poster={file.posterUrl}
        preview={gallery && file.thumbnailUrl && file.width && file.height ? () => gallery.inlinePicture(file) : undefined}
        size={file.width && file.height ? { width: file.width, height: file.height } : undefined}
        name={name}
        expanded={expanded}
        onExpand={onExpand}
      />
    )
  if (format === "markdown")
    return (
      <div className={`${expanded ? "" : "max-h-80"} overflow-auto p-4`}>
        <Prose text={resolveMarkdownMedia(text, file.path)} />
        {file.truncated || file.contents.length > text.length ? (
          <p className="mt-3 text-label text-faint">
            Document excerpt · open the original for the complete file.
          </p>
        ) : null}
      </div>
    )
  // A page on disk loads by URL, beside its own files; one held in memory (an attachment's bytes) draws from them.
  if (format === "html" && file.previewUrl && !file.previewUrl.startsWith("data:"))
    return <HtmlFrame key={file.previewUrl} url={file.previewUrl} name={name} expanded={expanded} />
  if (format === "html")
    return file.truncated ? (
      <p className="p-4 text-ui text-faint">
        Only the start of this page was read. Open the original to see it
        whole.
      </p>
    ) : (
      <div className={`${expanded ? "h-full" : "max-h-96"} overflow-auto`}>
        <ArtifactPreview html={file.contents} name={name} />
      </div>
    )
  if (format === "table")
    return (
      <div className={`${expanded ? "" : "max-h-80"} overflow-auto`}>
        <TabularPreview path={file.path} contents={text} />
        {file.truncated || file.contents.length > text.length ? (
          <p className="p-3 text-label text-faint">
            Table excerpt · open the original for the complete file.
          </p>
        ) : null}
      </div>
    )
  return (
    <p className="p-4 text-ui text-faint">
      Preview unavailable. Open the original file.
    </p>
  )
}

function FileMediaPreview({
  format,
  url,
  poster,
  preview,
  size,
  name,
  expanded,
  onExpand,
}: {
  format: "image" | "video" | "audio"
  url: string
  poster?: string
  preview?: () => HTMLImageElement | undefined
  /** The picture's pixels, as its header states them; read from the picture once it loads otherwise. */
  size?: { width: number; height: number }
  name: string
  expanded: boolean
  onExpand?: () => void
}) {
  const { failed, fail } = usePreviewFailure()
  const [loaded, setLoaded] = useState<{ width: number; height: number }>()
  const [zoom, setZoom] = useState<ZoomState>({ zoomed: false, scale: 1, actual: false })
  const controls = useRef<ZoomControls>(null)
  const ratio = useDevicePixelRatio()
  const pixels = size ?? loaded
  const natural = naturalSize(pixels?.width, pixels?.height, ratio)
  const pinch = usePinchToOpen(expanded ? undefined : onExpand)
  if (failed) return <PreviewFailure what={format === "image" ? "picture" : format === "audio" ? "audio file" : "video"} />
  const record = (event: SyntheticEvent<HTMLImageElement>) => {
    const image = event.currentTarget
    if (!size && image.naturalWidth) setLoaded({ width: image.naturalWidth, height: image.naturalHeight })
  }
  // Fit shrinks a larger picture to the box and leaves a smaller one at its own pixels, never drawing it past them.
  const fitted = (height: string) => ({ maxWidth: natural ? `min(100%, ${natural.width}px)` : "100%", maxHeight: natural ? `min(${height}, ${natural.height}px)` : height })
  if (format === "image" && expanded)
    return (
      <div className="flex h-full min-h-0 flex-col bg-shell/40 in-data-phone-viewer:bg-transparent">
        {/* A phone has no Fit and Actual size: a pinch and a double tap do both, as in Photos. */}
        <div className="flex shrink-0 items-center gap-1 px-4 py-2 text-label in-data-phone-viewer:hidden">
          {([["Fit", !zoom.zoomed], ["Actual size", zoom.actual]] as const).map(([label, pressed]) => (
            <button key={label} type="button" aria-pressed={pressed} onClick={() => (label === "Fit" ? controls.current?.fit() : controls.current?.actualSize())} className={`pressable px-2 py-1 ${pressed ? "bg-fill-selected text-foreground" : "text-muted-foreground hover:bg-fill-hover"}`}>
              {label}
            </button>
          ))}
        </div>
        {/* Pinch, scroll, drag, double-click and ⌘+ ⌘− ⌘0 zoom and pan it in place (`ZoomImage`); Actual size draws its pixels one to one. */}
        <ZoomImage
          ref={controls}
          src={url}
          alt={name}
          natural={pixels}
          preview={preview}
          onZoom={setZoom}
          onLoad={record}
          onError={fail}
          className="flex min-h-0 w-full flex-1"
          imageClassName="asset-surface m-auto block min-h-0 min-w-0 object-contain"
          imageStyle={preview && natural ? {
            width: `min(100%, ${natural.width}px, ${100 * natural.width / natural.height}cqh)`,
            aspectRatio: `${natural.width} / ${natural.height}`,
          } : fitted("100%")}
          imageData={{ "data-image-fit": zoom.actual && zoom.zoomed ? "actual" : zoom.zoomed ? "zoomed" : "fit" }}
        />
      </div>
    )
  if (format === "image")
    return (
      <div className="bg-shell/40">
        <button ref={pinch} type="button" aria-label={`Enlarge ${name}`} onClick={onExpand} disabled={!onExpand} className="pressable flex max-h-[32rem] w-full cursor-zoom-in overflow-hidden">
          <img
            loading="lazy"
            decoding="async"
            src={url}
            alt={name}
            data-image-fit="fit"
            onLoad={record}
            onError={fail}
            style={fitted("32rem")}
            className="asset-surface m-auto block min-h-0 min-w-0 object-contain"
          />
        </button>
      </div>
    )
  if (format === "video")
    return (
      <MediaVideo
        url={url}
        poster={poster}
        name={name}
        onError={fail}
        className={`${expanded ? "h-full" : "max-h-[32rem]"} w-full bg-shell object-contain`}
      />
    )
  return (
    <div className="flex min-h-20 items-center p-4">
      <audio
        controls
        preload="none"
        src={url}
        aria-label={name}
        onError={fail}
        className="w-full"
      />
    </div>
  )
}
