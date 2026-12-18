import { useEffect, useRef } from "react"
import {
  IDLE_AFTER_MS,
  PRESS_MS,
  pointerAt,
  pointerBox,
  pointerHeight,
  pointerSvg,
  poseCssTransform,
  pointerTipOrigin,
  rippleAt,
  rippleSize,
  rippleSvg,
} from "@mako/control-runtime/pointer"
import { controlPointerTrail, watchControlPointer } from "@/state/control-pointer"

/** Ripple pictures a size: the same sixteen steps a recording draws. */
const RIPPLE_PHASES = 16
/** While only drifting, the pointer moves in steps, 30 a second, as every idle motion in the desk does. */
const DRIFT_STEP_MS = 1000 / 30

const svgUrl = (markup: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`

/** The theme's accent as the desk draws it, for the pointer's glow. */
function accent(element: Element) {
  return getComputedStyle(element).getPropertyValue("--sea").trim() || undefined
}

/** The picture the pointer is drawn over: the preview's image, video or canvas, whichever shows. */
function media(container: HTMLElement): HTMLImageElement | HTMLVideoElement | HTMLCanvasElement | undefined {
  for (const element of container.querySelectorAll<HTMLElement>("img, video, canvas")) {
    if (element.dataset.controlPointer !== undefined || !element.offsetWidth || !element.offsetHeight) continue
    if (element instanceof HTMLImageElement || element instanceof HTMLVideoElement || element instanceof HTMLCanvasElement) return element
  }
}

/** Where the picture's pixels are inside its element, which letterboxes it with `object-fit: contain`. */
function contentBox(element: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement, aspect: number) {
  const rect = element.getBoundingClientRect()
  const natural =
    element instanceof HTMLImageElement
      ? element.naturalWidth / Math.max(1, element.naturalHeight)
      : element instanceof HTMLVideoElement
        ? element.videoWidth / Math.max(1, element.videoHeight)
        : element.width / Math.max(1, element.height)
  const ratio = Number.isFinite(natural) && natural > 0 ? natural : aspect
  const width = Math.min(rect.width, rect.height * ratio)
  const height = width / ratio
  return { left: rect.left + (rect.width - width) / 2, top: rect.top + (rect.height - height) / 2, width, height }
}

/**
 * The agent's pointer over a live preview: the same artwork and motion a recording draws
 * (`@mako/control-runtime/pointer`), so what the person watches is what the video shows. It glides into each target
 * before the input lands (the input waits for it while someone watches), ripples on a click, drifts a little while the
 * agent thinks and fades when the view stops being live. Drawn in animation frames straight onto two images; React
 * renders it once.
 */
export function ControlPreviewPointer({ id, live, sourceId }: { id: string; live: boolean; sourceId?: string }) {
  const layer = useRef<HTMLDivElement>(null)
  const arrow = useRef<HTMLImageElement>(null)
  const ripple = useRef<HTMLImageElement>(null)
  const liveRef = useRef(live)
  const wake = useRef<() => void>(() => {})
  const leaveAt = useRef<number | undefined>(undefined)
  useEffect(() => {
    liveRef.current = live
    leaveAt.current = live ? undefined : Date.now()
    wake.current()
  }, [live])
  useEffect(() => {
    const container = layer.current?.parentElement
    const pointer = arrow.current,
      click = ripple.current
    if (!container || !pointer || !click) return
    const reduced = matchMedia("(prefers-reduced-motion: reduce)")
    let frame: number | undefined
    let shownArt = ""
    let shownRipple = ""
    let lastDraw = 0
    const rippleUrls = new Map<string, string>()
    // A page's first blur compiles its filter, which held one frame for about 200 ms in measurement: the pointer then
    // jumped on its first glide. Draw the hidden pointer blurred and all but transparent for two frames first.
    let warming = 2
    pointer.src = svgUrl(pointerSvg({ height: 26, accent: accent(container) }))
    pointer.style.filter = "blur(1px)"
    const hide = () => {
      pointer.style.opacity = warming > 0 ? "0.01" : "0"
      click.style.opacity = "0"
    }
    const draw = (time: number) => {
      frame = undefined
      if (warming > 0) warming--
      const trail = controlPointerTrail(id, sourceId)
      const picture = media(container)
      if (!trail || !picture) {
        hide()
        if (warming > 0) schedule()
        return
      }
      const now = Date.now()
      const view = { width: trail.width, height: trail.height }
      const box = contentBox(picture, trail.width / trail.height)
      const origin = container.getBoundingClientRect()
      const scale = box.width / trail.width
      const height = pointerHeight(box.height, scale)
      const art = pointerBox(height)
      const colour = accent(container)
      const key = `${height}:${colour}`
      if (key !== shownArt) {
        shownArt = key
        pointer.src = svgUrl(pointerSvg({ height, accent: colour }))
        pointer.style.width = `${art.width}px`
        pointer.style.height = `${art.height}px`
        pointer.style.transformOrigin = pointerTipOrigin(art.unit)
      }
      const still = reduced.matches
      const at = still ? Math.max(now, trail.samples.at(-1)?.at ?? now) : now
      const motion = pointerAt(trail.samples, at, view, { working: liveRef.current && !still, leaveAt: leaveAt.current })
      const pose = motion.pose
      if (!pose || pose.opacity <= 0) {
        hide()
      } else {
        const x = box.left - origin.left + pose.x * scale
        const y = box.top - origin.top + pose.y * scale
        pointer.style.translate = `${(x - art.tipX).toFixed(2)}px ${(y - art.tipY).toFixed(2)}px`
        pointer.style.transform = still ? "none" : poseCssTransform(pose, art.unit)
        pointer.style.opacity = pose.opacity.toFixed(3)
        pointer.style.filter = pose.blur > 0.05 ? `blur(${(pose.blur * art.unit).toFixed(2)}px)` : "none"
      }
      const press = still ? undefined : motion.press
      if (press) {
        const size = rippleSize(height)
        const age = now - press.at
        const phase = Math.min(RIPPLE_PHASES - 1, Math.floor((age / PRESS_MS) * RIPPLE_PHASES))
        const rippleKey = `${size}:${phase}:${colour}`
        if (rippleKey !== shownRipple) {
          shownRipple = rippleKey
          let url = rippleUrls.get(rippleKey)
          if (!url) {
            url = svgUrl(rippleSvg(size, rippleAt(((phase + 0.5) / RIPPLE_PHASES) * PRESS_MS), colour))
            if (rippleUrls.size > 64) rippleUrls.clear()
            rippleUrls.set(rippleKey, url)
          }
          click.src = url
          click.style.width = click.style.height = `${size}px`
        }
        const cx = box.left - origin.left + press.x * scale
        const cy = box.top - origin.top + press.y * scale
        click.style.translate = `${(cx - size / 2).toFixed(2)}px ${(cy - size / 2).toFixed(2)}px`
        click.style.opacity = "1"
      } else click.style.opacity = "0"
      lastDraw = time
      // Keep drawing while anything moves: a glide, a ripple, appearing or leaving; while the agent thinks, in steps.
      const last = trail.samples.at(-1)
      const moving = !still && last !== undefined && (now < last.at + PRESS_MS || (pose !== undefined && (pose.opacity < 1 || pose.blur > 0)))
      const drifting = !still && liveRef.current && pose !== undefined && last !== undefined && now >= last.at + IDLE_AFTER_MS
      const leaving = leaveAt.current !== undefined && pose !== undefined && pose.opacity > 0
      if (moving || leaving) schedule()
      else if (drifting) schedule(DRIFT_STEP_MS)
      else if (liveRef.current && last !== undefined && pose) {
        // Still, waiting to start drifting.
        const wait = last.at + IDLE_AFTER_MS - now
        timer = setTimeout(() => schedule(), Math.max(16, wait))
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    // A step waits on a timer, not on every animation frame, so a drifting pointer wakes 30 times a second, not 60.
    const schedule = (step = 0) => {
      clearTimeout(timer)
      timer = undefined
      if (frame !== undefined) return
      const wait = step ? lastDraw + step - performance.now() : 0
      if (wait > 1) timer = setTimeout(() => schedule(), wait)
      else frame = requestAnimationFrame(draw)
    }
    wake.current = () => schedule()
    const unwatch = watchControlPointer(id, () => schedule())
    const resized = new ResizeObserver(() => schedule())
    resized.observe(container)
    reduced.addEventListener("change", wake.current)
    schedule()
    return () => {
      unwatch()
      resized.disconnect()
      reduced.removeEventListener("change", wake.current)
      wake.current = () => {}
      clearTimeout(timer)
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [id, sourceId])
  return (
    <div ref={layer} aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      <img ref={ripple} alt="" data-control-pointer="" className="absolute top-0 left-0 max-w-none opacity-0" />
      <img ref={arrow} alt="" data-control-pointer="" className="absolute top-0 left-0 max-w-none opacity-0 will-change-transform" />
    </div>
  )
}
