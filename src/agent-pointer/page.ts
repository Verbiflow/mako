/**
 * The desktop app's agent pointer overlay page (`electron/agent-pointer-electron.ts`): a transparent page filling one
 * display, drawing each Thread's pointer over the app window its agent drives, with the artwork and motion the desk's
 * live view and recordings draw (`@mako/control-runtime/pointer`). The main process calls `makoAgentPointer` with
 * each move as the host announces it, before the input lands; everything after is drawn here in animation frames.
 *
 * It draws only while something moves: a glide, a ripple, a fade, or, while the agent thinks, a slow drift in steps of
 * 30 a second. Still, it schedules nothing.
 */
import {
  IDLE_AFTER_MS,
  LEAVE_MS,
  PRESS_MS,
  pointerAt,
  pointerBox,
  pointerHeight,
  pointerSvg,
  pointerTipOrigin,
  poseCssTransform,
  rippleAt,
  rippleSize,
  rippleSvg,
  type PointerSample,
} from "@mako/control-runtime/pointer"
import type { AgentPointerMove } from "@mako/host/contracts/agent-pointer"

export interface OverlayBridge {
  move(move: AgentPointerMove): void
  /** The Thread's pointer fades out; `now` drops it at once (it moved to another display). */
  leave(id: string, now?: boolean): void
}

declare global {
  interface Window {
    makoAgentPointer?: OverlayBridge
  }
}

/** Moves kept a pointer: enough for any glide or ripple still drawing. */
const KEPT = 24
const RIPPLE_PHASES = 16
const DRIFT_STEP_MS = 1000 / 30

const svgUrl = (markup: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`

interface Pointer {
  samples: PointerSample[]
  width: number
  height: number
  left: number
  top: number
  leaveAt?: number
  arrow: HTMLImageElement
  ripple: HTMLImageElement
  shownRipple: string
}

const pointers = new Map<string, Pointer>()
// The pointer's size on a screen: a platform pointer's at its own scale.
const height = pointerHeight(0, 1)
const art = pointerBox(height)
const arrowUrl = svgUrl(pointerSvg({ height }))
const rippleUrls = new Map<string, string>()
const reduced = matchMedia("(prefers-reduced-motion: reduce)")

function image(className: string) {
  const element = document.createElement("img")
  element.alt = ""
  element.className = className
  document.body.append(element)
  return element
}

function pointerFor(move: AgentPointerMove): Pointer {
  let pointer = pointers.get(move.id)
  if (!pointer) {
    const ripple = image("ripple")
    const arrow = image("arrow")
    arrow.src = arrowUrl
    arrow.style.width = `${art.width}px`
    arrow.style.height = `${art.height}px`
    arrow.style.transformOrigin = pointerTipOrigin(art.unit)
    pointer = { samples: [], width: move.width, height: move.height, left: move.left, top: move.top, arrow, ripple, shownRipple: "" }
    pointers.set(move.id, pointer)
  }
  return pointer
}

function drop(id: string) {
  const pointer = pointers.get(id)
  if (!pointer) return
  pointer.arrow.remove()
  pointer.ripple.remove()
  pointers.delete(id)
}

let frame: number | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let lastDraw = 0

function schedule(step = 0) {
  clearTimeout(timer)
  timer = undefined
  if (frame !== undefined) return
  frame = requestAnimationFrame((time) => {
    frame = undefined
    if (step && time - lastDraw < step - 2) return schedule(step)
    lastDraw = time
    draw()
  })
}

/** Draws every pointer now and says what the next frame should be. */
function draw() {
  const now = Date.now()
  const still = reduced.matches
  let soonest = Infinity
  let drifting = false
  let moving = false
  for (const [id, pointer] of pointers) {
    const last = pointer.samples.at(-1)
    const at = still ? Math.max(now, last?.at ?? now) : now
    const motion = pointerAt(pointer.samples, at, { width: pointer.width, height: pointer.height }, { working: pointer.leaveAt === undefined && !still, leaveAt: pointer.leaveAt })
    const pose = motion.pose
    if (pointer.leaveAt !== undefined && now > pointer.leaveAt + LEAVE_MS) {
      drop(id)
      continue
    }
    if (!pose || pose.opacity <= 0) pointer.arrow.style.opacity = "0"
    else {
      const x = pointer.left + pose.x
      const y = pointer.top + pose.y
      pointer.arrow.style.translate = `${(x - art.tipX).toFixed(2)}px ${(y - art.tipY).toFixed(2)}px`
      pointer.arrow.style.transform = still ? "none" : poseCssTransform(pose, art.unit)
      pointer.arrow.style.opacity = pose.opacity.toFixed(3)
      pointer.arrow.style.filter = pose.blur > 0.05 ? `blur(${(pose.blur * art.unit).toFixed(2)}px)` : "none"
    }
    const press = still ? undefined : motion.press
    if (press) {
      const size = rippleSize(height)
      const phase = Math.min(RIPPLE_PHASES - 1, Math.floor(((now - press.at) / PRESS_MS) * RIPPLE_PHASES))
      const key = `${size}:${phase}`
      if (key !== pointer.shownRipple) {
        pointer.shownRipple = key
        let url = rippleUrls.get(key)
        if (!url) rippleUrls.set(key, (url = svgUrl(rippleSvg(size, rippleAt(((phase + 0.5) / RIPPLE_PHASES) * PRESS_MS)))))
        pointer.ripple.src = url
        pointer.ripple.style.width = pointer.ripple.style.height = `${size}px`
      }
      pointer.ripple.style.translate = `${(pointer.left + press.x - size / 2).toFixed(2)}px ${(pointer.top + press.y - size / 2).toFixed(2)}px`
      pointer.ripple.style.opacity = "1"
    } else pointer.ripple.style.opacity = "0"
    if (still || !last) continue
    if (now < last.at + PRESS_MS || pointer.leaveAt !== undefined || (pose !== undefined && (pose.opacity < 1 || pose.blur > 0))) moving = true
    else if (now >= last.at + IDLE_AFTER_MS) drifting = true
    else soonest = Math.min(soonest, last.at + IDLE_AFTER_MS)
  }
  if (moving) schedule()
  else if (drifting) schedule(DRIFT_STEP_MS)
  else if (soonest !== Infinity) timer = setTimeout(() => schedule(), Math.max(16, soonest - now))
}

window.makoAgentPointer = {
  move(move) {
    const pointer = pointerFor(move)
    if (pointer.leaveAt !== undefined || pointer.width !== move.width || pointer.height !== move.height) {
      // Back after leaving, or the window changed size: the pointer comes in afresh.
      pointer.samples = []
      pointer.leaveAt = undefined
    }
    pointer.width = move.width
    pointer.height = move.height
    pointer.left = move.left
    pointer.top = move.top
    const sample: PointerSample = { at: move.at, x: move.x, y: move.y, pressed: move.pressed, glideMs: move.glideMs }
    pointer.samples = [...pointer.samples.slice(-(KEPT - 1)).filter((each) => each.at <= move.at), sample]
    schedule()
  },
  leave(id, now) {
    if (now) drop(id)
    else {
      const pointer = pointers.get(id)
      if (pointer && pointer.leaveAt === undefined) pointer.leaveAt = Date.now()
    }
    schedule()
  },
}
reduced.addEventListener("change", () => schedule())
