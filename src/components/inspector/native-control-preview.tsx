import type { ControlPreview } from "@/lib/types"
import { useEffect, useRef, useState } from "react"
import { ControlPreviewImage } from "./control-preview-image"
import { controlPreviewStream } from "@/state/control-preview"

export function NativeControlPreview({
  id,
  sourceId,
  poster,
  className = "block max-h-64 w-full object-contain",
  onSize,
}: {
  id: string
  sourceId?: string
  poster?: NonNullable<ControlPreview["frame"]>
  className?: string
  /** The window's video size, once it plays and whenever the window resizes: the card takes its shape from it. */
  onSize?: (size: { width: number; height: number }) => void
}) {
  const video = useRef<HTMLVideoElement>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const element = video.current
    if (!poster || !element) return
    const url = URL.createObjectURL(new Blob([poster.image.bytes], { type: poster.image.mimeType }))
    element.poster = url
    return () => { element.removeAttribute("poster"); URL.revokeObjectURL(url) }
  }, [poster, failed])
  const [visible, setVisible] = useState(() => !document.hidden)
  useEffect(() => {
    const changed = () => setVisible(!document.hidden)
    document.addEventListener("visibilitychange", changed)
    return () => document.removeEventListener("visibilitychange", changed)
  }, [])
  useEffect(() => {
    if (!visible) return
    let closed = false
    let release: (() => void) | undefined
    let unlisten = () => {}
    void controlPreviewStream(id, sourceId)
      .then(async (value) => {
        if (closed) {
          value?.release()
          return
        }
        release = value?.release
        const stream = value?.stream
        const element = video.current
        if (!stream || !element) {
          release?.()
          setFailed(true)
          return
        }
        const ended = () => { if (!closed) setFailed(true) }
        for (const track of stream.getTracks()) track.addEventListener("ended", ended, { once: true })
        unlisten = () => { for (const track of stream.getTracks()) track.removeEventListener("ended", ended) }
        element.srcObject = stream
        await element.play()
      })
      .catch(() => {
        release?.()
        if (!closed) setFailed(true)
      })
    return () => {
      closed = true
      unlisten()
      release?.()
    }
  }, [id, sourceId, visible])
  if (failed)
    return poster ? (
      <ControlPreviewImage
        frame={poster}
        label="Latest view of this task's application window"
        className={className}
      />
    ) : (
      <span role="status" className="py-6 text-label text-muted-foreground">
        Waiting for a screenshot
      </span>
    )
  return (
    <video
      ref={video}
      muted
      autoPlay
      playsInline
      aria-label="Live application window"
      className={className}
      onResize={(event) => {
        const { videoWidth: width, videoHeight: height } = event.currentTarget
        if (width && height) onSize?.({ width, height })
      }}
    />
  )
}
