import { z } from "zod"
import { useAssetPreview } from "@/components/viewer/asset-preview-context"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { ImageOffIcon, RotateCwIcon } from "lucide-react"
import { heldTranscriptMedia, readTranscriptMedia, type TranscriptMedia } from "@/state/transcript-media"
import { viewer } from "@/state/viewer"
import { personNow } from "@/state/screen-origin"
import { useTranscriptSource } from "./source-context"
import type { AttachmentContent } from "@mako/sessions"
import { previewableMediaUrl } from "@/lib/transcript-media"
import { Skeleton } from "@/components/ui/skeleton"
import { InlineFilePreview } from "./file-preview"

type Preview =
  /** `file`: the host's read of it, with its pixels and smaller renditions; absent for a picture drawn from its own URL. */
  | { kind: "ready"; url: string; mimeType: string; file?: TranscriptMedia }
  | { kind: "error"; message: string }
  | { kind: "loading" }

/**
 * Preview URLs are capabilities signed by the host process that issued them,
 * so a host restart or a dropped proxy request fails a load that a fresh read
 * would satisfy. One automatic re-read covers that before the fallback shows.
 */
const AUTOMATIC_RETRIES = 1

export function MediaPreview({
  attachment,
}: {
  attachment: AttachmentContent
}) {
  const { threadPath, liveId, owner } = useTranscriptSource()
  const container = useRef<HTMLSpanElement>(null)
  const source = attachment.source
  const path = source.kind === "file" ? source.path : undefined
  const direct =
    source.kind === "inline"
      ? `data:${attachment.mimeType};base64,${source.data}`
      : source.kind === "url"
        ? source.url
        : undefined
  const [attempt, setAttempt] = useState(0)
  const key = JSON.stringify([path, threadPath, liveId, owner, attempt])
  const [resolved, setResolved] = useState<{ key: string; preview: Preview }>()
  const [failedUrl, setFailedUrl] = useState<string>()
  // An attachment's file is Mako's own copy, so a read this window holds is drawn at once: a row scrolled back, a
  // Thread opened again. A retry asks the host again.
  const held = useMemo(
    () => (path && !owner?.unavailable && attempt === 0 ? heldTranscriptMedia({ path, threadPath, liveId, settled: true }) : undefined),
    [path, threadPath, liveId, owner, attempt]
  )
  useEffect(() => {
    const element = container.current
    if (!path || !element || held) return
    const controller = new AbortController()
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        observer.disconnect()
        void readTranscriptMedia({ path, threadPath, liveId, settled: true }, { fresh: attempt > 0, signal: controller.signal }).then(
          (media) => {
            if (!controller.signal.aborted)
              setResolved({ key, preview: { kind: "ready", url: media.previewUrl, mimeType: media.mimeType, file: media } })
          },
          (error) => {
            if (!controller.signal.aborted)
              setResolved({
                key,
                preview: {
                  kind: "error",
                  message:
                    error instanceof Error
                      ? readableError(error.message)
                      : "The file could not be read",
                },
              })
          }
        )
      },
      { rootMargin: "240px" }
    )
    observer.observe(element)
    return () => {
      controller.abort()
      observer.disconnect()
    }
  }, [path, threadPath, liveId, key, held, attempt])
  const preview: Preview = direct
    ? previewableMediaUrl(direct)
      ? { kind: "ready", url: direct, mimeType: attachment.mimeType }
      : { kind: "error", message: "This link type can't be previewed" }
    : resolved?.key === key
      ? resolved.preview
      : held
        ? { kind: "ready", url: held.previewUrl, mimeType: held.mimeType, file: held }
        : { kind: "loading" }
  const retry = path
    ? () => {
        setFailedUrl(undefined)
        setAttempt((count) => count + 1)
      }
    : undefined
  const open = path
    ? () => void viewer.open(personNow(), path, undefined, threadPath, liveId)
    : undefined
  return (
    <span ref={container} className="transcript-media">
      {preview.kind === "loading" ? (
        <MediaPlaceholder name={attachment.name} />
      ) : preview.kind === "error" ? (
        <MediaUnavailable
          name={attachment.name}
          reason={preview.message}
          onRetry={retry}
          onOpen={open}
        />
      ) : failedUrl === preview.url ? (
        <MediaUnavailable
          name={attachment.name}
          reason="The preview didn't load"
          onRetry={retry}
          onOpen={open}
        />
      ) : (
        <MediaContent
          key={attempt}
          name={attachment.name}
          url={preview.url}
          mimeType={preview.mimeType}
          read={preview.file}
          onError={() => {
            if (path && attempt < AUTOMATIC_RETRIES) setAttempt(attempt + 1)
            else setFailedUrl(preview.url)
          }}
        />
      )}
    </span>
  )
}

/** Host errors arrive wrapped in Electron's invoke prefix; the reason is the tail. */
function readableError(message: string): string {
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "")
}

function MediaPlaceholder({ name }: { name: string }) {
  return (
    <span className="inline-flex h-8 items-center gap-2 text-ui text-faint">
      <Skeleton className="size-3.5" />
      {name}
    </span>
  )
}

/**
 * A file read that waits for this computer to be able to read it (`CATCHING_UP`) and loads by itself once it can: said
 * whole, with nothing to press and no sign that it broke.
 */
export function MediaWaiting({ name, reason }: { name: string; reason: string }) {
  useAssetPreview(undefined, "preview", reason)
  return (
    <span
      role="status"
      className="inline-flex max-w-full items-center gap-2 asset-surface bg-raised py-1.5 px-2.5 text-ui"
      data-media-waiting
      title={reason}
    >
      <Skeleton className="size-3.5 shrink-0" />
      <span className="min-w-0 shrink truncate text-muted-foreground">{name}</span>
      <span className="min-w-0 text-label text-faint">{reason}</span>
    </span>
  )
}

export function MediaUnavailable({
  name,
  reason,
  path,
  onRetry,
  onOpen,
}: {
  name: string
  reason: ReactNode
  /** Where the file was looked for, said unless the reason already says it. */
  path?: string
  onRetry?: () => void
  onOpen?: () => void
}) {
  const message = z.string().safeParse(reason)
  useAssetPreview(undefined, "preview", message.success ? message.data : "This attachment is unavailable")
  const where = path && !(message.success && message.data.includes(path)) ? path : undefined
  return (
    <span
      className="inline-flex max-w-full items-center gap-2 asset-surface bg-raised py-1.5 pr-1.5 pl-2.5 text-ui"
      data-media-unavailable
      title={path}
    >
      <ImageOffIcon className="size-3.5 shrink-0 text-faint" aria-hidden />
      <span className="min-w-0 max-w-2/5 shrink-0 truncate text-muted-foreground">{name}</span>
      {/* What went wrong, and what to do, wraps rather than being cut off: the path gives way first, the name only past 2/5. */}
      <span className="min-w-0 text-label text-pretty text-faint">{reason}</span>
      {where ? <span className="min-w-0 shrink-[8] truncate text-label text-faint" dir="rtl"><bdi>{where}</bdi></span> : null}
      {onRetry ? (
        <button
          type="button"
          className="pressable grid size-6 shrink-0 place-items-center text-faint hover:bg-fill-hover hover:text-foreground"
          aria-label={`Retry preview of ${name}`}
          title="Retry"
          onClick={onRetry}
        >
          <RotateCwIcon className="size-3.5" />
        </button>
      ) : null}
      {onOpen ? (
        <button
          type="button"
          className="pressable shrink-0 px-2 py-0.5 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground"
          onClick={onOpen}
        >
          Open
        </button>
      ) : null}
    </span>
  )
}

export function MediaContent({
  name,
  url,
  mimeType,
  read,
  onError,
}: {
  name: string
  url: string
  mimeType: string
  /** The host's read of the file: its pixels hold the box's shape before it loads, and its renditions are what's drawn small. */
  read?: TranscriptMedia
  onError: () => void
}) {
  const file = useMemo(() => ({
    path: name, contents: "", previewUrl: url, mimeType, binary: true, truncated: false, size: 0,
    ...(read && { width: read.width, height: read.height, thumbnailUrl: read.thumbnailUrl, posterUrl: read.posterUrl }),
  }), [read, name, url, mimeType])
  return <InlineFilePreview path={name} name={name} mimeType={mimeType} initiallyOpen sizeKnown={false} onPreviewError={onError} resolvedFile={file} />
}
