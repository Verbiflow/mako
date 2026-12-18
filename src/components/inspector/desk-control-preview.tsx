import type { ControlPreview } from "@/lib/types"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ControlPreviewImage } from "./control-preview-image"
import { createControlPreviewRate, type ControlPreviewRate } from "@/lib/control-preview-painter"
import { controlPreviewPageStream, paintControlPreviewPage } from "@/state/control-preview"

/** A video track with the counts Chromium keeps (`MediaStreamTrack.stats`), which the DOM library doesn't declare. */
interface CountedTrack extends MediaStreamTrack {
  readonly stats?: { readonly totalFrames: number }
}

/**
 * A page of Mako's desk browser, painted from this window's own capture of it: its desktop made the page, so no frame
 * of it crosses the host. The host says which page the preview shows (`page`) and whether it may stream; a read that
 * no longer names the page unmounts this. Until the capture plays, and if this desktop can't capture the page (another
 * app made it), the host's frames show instead.
 */
export function DeskControlPreview({
  id,
  sourceId,
  page,
  frame,
  label,
  className,
  onRate,
  onSize,
}: {
  id: string
  sourceId?: string
  page: string
  frame?: NonNullable<ControlPreview["frame"]>
  label: string
  className?: string
  onRate?: (rate: ControlPreviewRate | null) => void
  /** The capture's own pixel size, once it plays and whenever it changes: the card takes its shape from it. */
  onSize?: (size: { width: number; height: number }) => void
}) {
  const video = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState(false)
  const rate = useRef(onRate)
  useLayoutEffect(() => {
    rate.current = onRate
  })
  const [visible, setVisible] = useState(() => !document.hidden)
  useEffect(() => {
    const changed = () => setVisible(!document.hidden)
    document.addEventListener("visibilitychange", changed)
    return () => document.removeEventListener("visibilitychange", changed)
  }, [])
  useEffect(() => {
    const element = video.current
    if (!visible || failed || !element) return
    let closed = false
    let stream: MediaStream | undefined
    let unpaint = () => {}
    let callback: number | undefined
    const rates = createControlPreviewRate((next) => rate.current?.(next))
    const fail = () => {
      if (closed) return
      unpaint()
      setPlaying(false)
      setFailed(true)
    }
    void controlPreviewPageStream(id, page, sourceId)
      .then(async (value) => {
        stream = value ?? undefined
        const track: CountedTrack | undefined = stream?.getVideoTracks()[0]
        if (closed || !stream || !track) {
          stream?.getTracks().forEach((each) => each.stop())
          if (!closed) fail()
          return
        }
        track.addEventListener("ended", fail, { once: true })
        element.srcObject = stream
        await element.play()
        if (closed) return
        setPlaying(true)
        // Reads say the card paints the page itself only once it does, so the host's frames stop only then.
        unpaint = paintControlPreviewPage(id, page)
        // The pill: frames presented against frames the capture delivered (at most 60 a second, only as the page
        // changes), so a still page drops nothing and a busy window shows its shortfall.
        let presented = 0
        const counted = (_now: number, metadata: VideoFrameCallbackMetadata) => {
          if (closed) return
          const capturedAt = metadata.captureTime ?? metadata.expectedDisplayTime
          const sequence = track.stats?.totalFrames ?? metadata.presentedFrames
          for (let next = Math.max(presented + 1, metadata.presentedFrames - 60); next <= metadata.presentedFrames; next++)
            rates.painted({ id: String(next), sequence, capturedAt })
          presented = metadata.presentedFrames
          callback = element.requestVideoFrameCallback(counted)
        }
        callback = element.requestVideoFrameCallback(counted)
      })
      .catch(fail)
    return () => {
      closed = true
      if (callback !== undefined) element.cancelVideoFrameCallback(callback)
      unpaint()
      rates.close()
      rate.current?.(null)
      element.srcObject = null
      stream?.getTracks().forEach((track) => track.stop())
    }
  }, [id, sourceId, page, visible, failed])
  const still = frame && (failed || !playing) ? (
    <ControlPreviewImage frame={frame} label={label} className={className} onRate={failed ? onRate : undefined} />
  ) : null
  return (
    <>
      {still}
      {failed ? null : (
        <video
          ref={video}
          muted
          autoPlay
          playsInline
          aria-label={label}
          className={playing ? className : "hidden"}
          onResize={(event) => {
            const { videoWidth: width, videoHeight: height } = event.currentTarget
            if (width && height) onSize?.({ width, height })
          }}
        />
      )}
    </>
  )
}
