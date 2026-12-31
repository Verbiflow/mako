import { use, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type Ref, type SyntheticEvent } from "react"
import { INLINE_RENDITION_SIDE } from "@/lib/transcript-media"
import { reducedMotion } from "@/lib/motion"
import { cn } from "@/lib/utils"
import type { SafariGestureEvent } from "./use-pinch-to-open"
import { ZoomPullContext } from "./zoom-pull"
import { isZoomed, ZoomPan, type ZoomMeasure, type ZoomPointer, type ZoomView } from "@/lib/zoom-pan"

/** Where a zoomable picture rests, for the controls beside it. */
export interface ZoomState {
  zoomed: boolean
  /** Its scale over fitted. */
  scale: number
  /** Whether it shows one picture pixel to one device pixel. */
  actual: boolean
}

/** What the controls beside a picture can ask of it. */
export interface ZoomControls {
  fit(): void
  actualSize(): void
  step(direction: 1 | -1): void
}

const EDITABLE = "input, textarea, select, [contenteditable]:not([contenteditable=false])"

/**
 * The one zoomable picture: every image preview that zooms in place draws through it (the lightbox, the Files
 * view, a changed picture's before and after). It zooms as Preview does: a trackpad pinch (a ctrl-wheel to the page)
 * or Safari's pinch at the cursor, two fingers on a phone at their middle, a double-click or double tap in at that
 * point and out again, ⌘+ ⌘− ⌘0 (and the arrows, while zoomed) when its scope has focus. A zoomed picture pans by a
 * two-finger scroll, a drag or a finger, flicks coast and its edges resist; it never zooms the page around it, never
 * leaves its box empty while it overflows, and starts fitted for every new picture.
 *
 * Its scope for keys is the nearest `[data-zoom-scope]` (the lightbox's dialog), or the picture itself, which takes
 * focus. `flow` is for a picture in a scrolling page: a finger on it scrolls the page until it's zoomed.
 */
export function ZoomImage(props: ZoomImageProps) {
  // A new picture starts fitted: its own controller, never the last one's zoom.
  return <ZoomImageBody key={props.src} {...props} />
}

interface ZoomImageProps {
  src: string
  alt: string
  /** The already displayed rendition, while the original travels. */
  preview?: () => HTMLImageElement | undefined
  /** The picture's own pixels, if known before it loads; read from it once it does otherwise. */
  natural?: { width: number; height: number }
  flow?: boolean
  className?: string
  imageClassName?: string
  imageStyle?: CSSProperties
  onLoad?(event: SyntheticEvent<HTMLImageElement>): void
  onError?(): void
  /** Told each time the picture comes to rest. */
  onZoom?(state: ZoomState): void
  ref?: Ref<ZoomControls>
  /** Extra attributes on the picture, for tests and styles that find it. */
  imageData?: Record<`data-${string}`, string>
}

function ZoomImageBody({ src, alt, preview, natural, flow = false, className, imageClassName, imageStyle, onLoad, onError, onZoom, ref, imageData }: ZoomImageProps) {
  const viewport = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const controller = useRef<ZoomPan | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const initialPreview = useRef(preview)
  // A second image URL can mean another trip to the owner. Copy the displayed pixels once, without
  // reading them back, and hold the same fitted box and controller across the decode.
  useLayoutEffect(() => {
    const layer = canvas.current
    const original = image.current
    const drawn = initialPreview.current?.()
    if (!layer || !original || !drawn || original.complete) return
    const context = layer.getContext("2d")
    if (!context) return
    // Older owners may have returned the full picture for a thumbnail request.
    const scale = Math.min(1, INLINE_RENDITION_SIDE / Math.max(drawn.naturalWidth, drawn.naturalHeight))
    layer.width = Math.max(1, Math.round(drawn.naturalWidth * scale))
    layer.height = Math.max(1, Math.round(drawn.naturalHeight * scale))
    context.drawImage(drawn, 0, 0, layer.width, layer.height)
    original.style.opacity = "0"
    layer.hidden = false
    // A load error follows the owner's retry path. A retired viewer cannot reveal its pixels over the next one.
    const reveal = () => {
      if (image.current !== original || !original.complete || !original.naturalWidth) return
      original.style.opacity = ""
      layer.hidden = true
      layer.width = 0
    }
    void original.decode().then(reveal, () => {
      // A browser can reject explicit decode while still being able to display the loaded image.
      if (original.complete) reveal()
      else original.addEventListener("load", reveal, { once: true })
    })
  }, [])
  const [zoomed, setZoomed] = useState(false)
  const [spoken, setSpoken] = useState("")
  const zoomedNow = useRef(false)
  const told = useRef(onZoom)
  const naturalNow = useRef(natural)
  const pull = use(ZoomPullContext)
  const pullNow = useRef(pull)
  useEffect(() => {
    told.current = onZoom
    naturalNow.current = natural
    pullNow.current = pull
  })

  useEffect(() => {
    const box = viewport.current
    const picture = image.current
    if (!box || !picture) return
    const measure = (): ZoomMeasure | null => {
      const width = picture.offsetWidth
      const height = picture.offsetHeight
      if (!width || !height || !box.clientWidth || !box.clientHeight) return null
      const rect = box.getBoundingClientRect()
      const ratio = globalThis.devicePixelRatio || 1
      const pixels = naturalNow.current?.width ?? picture.naturalWidth
      return {
        viewport: { width: box.clientWidth, height: box.clientHeight },
        content: { width, height },
        centre: { x: rect.left + box.clientLeft + box.clientWidth / 2, y: rect.top + box.clientTop + box.clientHeight / 2 },
        // An SVG or a picture not yet decoded has no pixels of its own to be shown at: fitted is its actual size.
        actual: pixels ? Math.max(1, pixels / ratio / width) : 1,
      }
    }
    const zoom = new ZoomPan({
      measure,
      render(view: ZoomView, moving: boolean) {
        const at = isZoomed(view) || Math.abs(view.x) > 0.5 || Math.abs(view.y) > 0.5 || view.scale < 0.999
        picture.style.transform = at ? `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})` : ""
        // Promoted only while it moves: at rest the browser draws it again at its new size, sharp.
        picture.style.willChange = moving ? "transform" : ""
        const layer = canvas.current
        if (layer && !layer.hidden) layer.style.transform = picture.style.transform
        const now = isZoomed(view)
        if (now !== zoomedNow.current) {
          zoomedNow.current = now
          box.toggleAttribute("data-zoomed", now)
          if (flow) box.style.touchAction = now ? "none" : ""
          setZoomed(now)
        }
      },
      rest(view: ZoomView) {
        const measured = measure()
        const actual = measured ? Math.abs(view.scale - measured.actual) < 0.01 : view.scale === 1
        setSpoken(measured ? `${Math.round((view.scale / measured.actual) * 100)}%` : "")
        told.current?.({ zoomed: isZoomed(view), scale: view.scale, actual })
      },
      now: () => performance.now(),
      frame: (callback) => requestAnimationFrame(callback),
      cancelFrame: (handle) => cancelAnimationFrame(handle),
      timer(callback, ms) {
        const handle = setTimeout(callback, ms)
        return () => clearTimeout(handle)
      },
      reducedMotion,
      get pull() {
        return pullNow.current ?? undefined
      },
    })
    controller.current = zoom

    // React's wheel listener is passive: only a native one can keep a pinch from zooming the page.
    const wheel = (event: WheelEvent) => {
      if (zoom.wheel(event)) event.preventDefault()
    }
    // Safari pinches by gesture events, with no ctrl-wheel; held here so the page never zooms under the picture.
    const gesture = (phase: "start" | "change" | "end") => (event: SafariGestureEvent) => {
      if (zoom.safariGesture(phase, event.scale, event.clientX, event.clientY)) event.preventDefault()
    }
    const gestures = [["gesturestart", gesture("start")], ["gesturechange", gesture("change")], ["gestureend", gesture("end")]] as const
    // Keys reach the picture from anywhere in its scope: the lightbox's focus sits on the dialog, not on the picture.
    const keydown = (event: KeyboardEvent) => {
      if (event.altKey || event.defaultPrevented) return
      const scope = box.closest("[data-zoom-scope]") ?? box
      const focus = document.activeElement
      if (!focus || !scope.contains(focus) || focus.closest(EDITABLE)) return
      const command = event.metaKey || event.ctrlKey
      const key = command && event.code === "Equal" ? "+" : command && event.code === "Minus" ? "-" : command && event.code === "Digit0" ? "0" : event.key
      if (!command && !["+", "=", "-", "0", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(key)) return
      if (command && !["+", "=", "-", "0"].includes(key)) return
      // A media control keeps its own keys.
      if (!command && focus !== box && focus !== scope && focus.closest("video, audio, [role=grid], canvas, iframe")) return
      if (!zoom.key(key)) return
      // Prevented, so the app's own View menu zoom never zooms the window behind the picture.
      event.preventDefault()
      event.stopPropagation()
    }
    const observer = new ResizeObserver(() => zoom.remeasure())
    observer.observe(box)
    observer.observe(picture)
    box.addEventListener("wheel", wheel, { passive: false })
    for (const [name, listener] of gestures) box.addEventListener(name, listener)
    window.addEventListener("keydown", keydown, true)
    return () => {
      observer.disconnect()
      box.removeEventListener("wheel", wheel)
      for (const [name, listener] of gestures) box.removeEventListener(name, listener)
      window.removeEventListener("keydown", keydown, true)
      // Removing an img alone can leave its original downloading after the viewer closed.
      if (!picture.isConnected && !picture.complete) picture.removeAttribute("src")
      zoom.destroy()
      controller.current = null
    }
  }, [flow])

  useImperativeHandle(ref, () => ({
    fit: () => controller.current?.fit(),
    actualSize: () => controller.current?.actualSize(),
    step: (direction) => controller.current?.step(direction),
  }), [])

  const pointer = (event: PointerEvent): ZoomPointer => ({
    id: event.pointerId,
    kind: event.pointerType === "touch" ? "touch" : event.pointerType === "pen" ? "pen" : "mouse",
    button: event.button,
    clientX: event.clientX,
    clientY: event.clientY,
    time: event.timeStamp,
  })
  const release = (event: PointerEvent, cancelled: boolean) => {
    const zoom = controller.current
    if (!zoom) return
    if (cancelled) zoom.pointerCancel(pointer(event))
    else zoom.pointerUp(pointer(event))
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    if (event.pointerType === "mouse") viewport.current?.removeAttribute("data-dragging")
  }

  return (
    <div
      ref={viewport}
      tabIndex={0}
      role="group"
      aria-roledescription="zoomable picture"
      aria-label={alt}
      data-zoom-surface
      onPointerDown={(event) => {
        const zoom = controller.current
        if (!zoom?.pointerDown(pointer(event))) return
        event.currentTarget.setPointerCapture(event.pointerId)
        if (event.pointerType === "mouse") {
          // A drag pans; the mouse's text selection and image drag never start.
          event.preventDefault()
          event.currentTarget.focus({ preventScroll: true })
          event.currentTarget.setAttribute("data-dragging", "")
        }
      }}
      onPointerMove={(event) => controller.current?.pointerMove(pointer(event))}
      onPointerUp={(event) => release(event, false)}
      onPointerCancel={(event) => release(event, true)}
      onLostPointerCapture={(event) => {
        if (event.pointerType === "mouse") viewport.current?.removeAttribute("data-dragging")
      }}
      onDoubleClick={(event) => {
        const zoom = controller.current
        // A finger's double tap was the controller's already; the browser's double-click after it is a repeat.
        if (!zoom || zoom.recentTouch) return
        event.preventDefault()
        zoom.doubleClick(event.clientX, event.clientY)
      }}
      style={flow ? undefined : { touchAction: "none", containerType: preview ? "size" : undefined }}
      className={cn(
        "relative overflow-hidden outline-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        zoomed ? "cursor-grab data-dragging:cursor-grabbing" : "cursor-zoom-in",
        className,
      )}
    >
      <img
        ref={image}
        src={src}
        alt={alt}
        draggable={false}
        decoding="async"
        onLoad={(event) => {
          onLoad?.(event)
          controller.current?.remeasure()
        }}
        onError={onError}
        style={{ ...imageStyle, transformOrigin: "50% 50%" }}
        className={cn("select-none", imageClassName)}
        {...imageData}
      />
      {preview ? <canvas ref={canvas} hidden aria-hidden="true" className="asset-surface pointer-events-none absolute inset-0 m-auto" style={imageStyle} /> : null}
      <span className="sr-only" aria-live="polite">{spoken}</span>
    </div>
  )
}
