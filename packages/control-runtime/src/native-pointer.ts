import { z } from "zod"
import { NativePointAnswerSchema, type NativePointAnswer, type NativePointRequest } from "./contracts/native-pointer.js"
import type { JsonValue } from "./json.js"
import { GLIDE_MAX_MS } from "./pointer-motion.js"

/**
 * The agent's pointer for native computer use, on the agent's side: before each pointer action (a click, a scroll, a
 * drag) at a window's pixels or one of its elements, the control session tells the host where the pointer goes, and
 * the host holds the call while a viewer's pointer glides there (`NativePointers` in the host). Nothing is held when
 * nobody watches, and nothing here ever fails or blocks an action for longer than `HOLD_LIMIT_MS`.
 *
 * Where a point is on the screen comes from the driver's own reads of the window (`get_window_state`): its frame in
 * screen points, the size of the picture its pixel coordinates are in, and each element's frame in screen points.
 */

const BoundsSchema = z.lazy(() => z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }))
const FrameSchema = z.lazy(() => z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }))
const WindowReadSchema = z.lazy(() => z.looseObject({
  pid: z.number().int().positive(),
  window_id: z.number().int().positive(),
  window_bounds: BoundsSchema,
  screenshot_width: z.number().positive().optional(),
  screenshot_height: z.number().positive().optional(),
  screenshot_frame_valid: z.boolean().optional(),
  snapshot_id: z.string().optional(),
  elements: z.array(z.json()).optional(),
}))
const ElementFrameSchema = z.lazy(() => z.looseObject({ element_index: z.number().int(), frame: FrameSchema }))
const TOKEN = /^(s[0-9a-f]{8}):(\d+)$/
const ArgsSchema = z.lazy(() => z.looseObject({
  pid: z.number().int().positive().optional(),
  window_id: z.number().int().positive().optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  from_x: z.number().finite().optional(),
  from_y: z.number().finite().optional(),
  to_x: z.number().finite().optional(),
  to_y: z.number().finite().optional(),
  element_token: z.string().optional(),
  element_index: z.number().int().optional(),
  snapshot_id: z.string().optional(),
  from_zoom: z.boolean().optional(),
  duration_ms: z.number().int().min(0).optional(),
}))

interface WindowGeometry {
  bounds: z.infer<typeof BoundsSchema>
  /** The picture the driver's pixel coordinates are in, in pixels. */
  imageWidth: number
  imageHeight: number
}

interface Snapshot {
  pid: number
  windowId: number
  /** Each element's centre on the screen, in points, by its index. */
  centres: Map<number, { x: number; y: number }>
}

/** What a driver action does where it lands: presses, moves, or presses there and drags on; none for the others. */
function pointerKind(tool: string) {
  switch (tool) {
    case "click":
    case "double_click":
    case "right_click":
      return "press" as const
    case "scroll":
      return "move" as const
    case "drag":
      return "drag" as const
    default:
      return undefined
  }
}

/** Windows and snapshots kept: enough for an agent moving between a few windows. */
const KEPT_WINDOWS = 32
const KEPT_SNAPSHOTS = 16
/** The driver's default drag length. */
const DEFAULT_DRAG_MS = 500

const windowKey = (pid: number, windowId: number) => `${pid}:${windowId}`

function remember<K, V>(map: Map<K, V>, key: K, value: V, limit: number) {
  map.delete(key)
  map.set(key, value)
  if (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
}

/** What the control session knows of each window's geometry, from the driver's reads. */
export class NativePointerGeometry {
  private readonly windows = new Map<string, WindowGeometry>()
  private readonly snapshots = new Map<string, Snapshot>()

  /** Reads a driver result for a window's frame, its picture's size and its elements' frames. */
  remember(structured: JsonValue | undefined) {
    const read = WindowReadSchema.safeParse(structured)
    if (!read.success) return
    const state = read.data
    const key = windowKey(state.pid, state.window_id)
    if (state.screenshot_width && state.screenshot_height && state.screenshot_frame_valid !== false)
      remember(this.windows, key, { bounds: state.window_bounds, imageWidth: state.screenshot_width, imageHeight: state.screenshot_height }, KEPT_WINDOWS)
    else {
      // A read without a picture still says where the window is; pixel coordinates keep the last picture's scale.
      const known = this.windows.get(key)
      if (known) remember(this.windows, key, { ...known, bounds: state.window_bounds }, KEPT_WINDOWS)
    }
    if (!state.snapshot_id) return
    const centres = new Map<number, { x: number; y: number }>()
    for (const raw of state.elements ?? []) {
      const element = ElementFrameSchema.safeParse(raw)
      if (!element.success) continue
      const { frame } = element.data
      if (frame.w > 0 && frame.h > 0) centres.set(element.data.element_index, { x: frame.x + frame.w / 2, y: frame.y + frame.h / 2 })
    }
    remember(this.snapshots, state.snapshot_id, { pid: state.pid, windowId: state.window_id, centres }, KEPT_SNAPSHOTS)
  }

  /** Where a driver call moves the pointer, or nothing when it doesn't or the point isn't known. */
  plan(tool: string, args: Readonly<Record<string, JsonValue>>): NativePointRequest | undefined {
    const kind = pointerKind(tool)
    const parsed = ArgsSchema.safeParse(args)
    if (!kind || !parsed.success || parsed.data.from_zoom) return
    const call = parsed.data
    const token = call.element_token !== undefined ? TOKEN.exec(call.element_token) : null
    const snapshotId = token?.[1] ?? call.snapshot_id
    const elementIndex = token ? Number(token[2]) : call.element_index
    const snapshot = snapshotId !== undefined ? this.snapshots.get(snapshotId) : undefined
    const pid = call.pid ?? snapshot?.pid
    const windowId = call.window_id ?? snapshot?.windowId
    if (pid === undefined || windowId === undefined) return
    const geometry = this.windows.get(windowKey(pid, windowId))
    if (!geometry) return
    const { bounds } = geometry
    // Pixel coordinates are in the driver's picture of the window; the request is in the window's points.
    const fromPixels = (x: number, y: number) => ({ x: (x * bounds.width) / geometry.imageWidth, y: (y * bounds.height) / geometry.imageHeight })
    const inside = (point: { x: number; y: number }) => point.x >= 0 && point.y >= 0 && point.x <= bounds.width && point.y <= bounds.height
    const request = (points: NativePointRequest["points"]): NativePointRequest | undefined =>
      points.every(inside) ? { window: { pid, windowId }, bounds, points } : undefined
    if (kind === "drag") {
      if (call.from_x === undefined || call.from_y === undefined || call.to_x === undefined || call.to_y === undefined) return
      const planned = request([
        { ...fromPixels(call.from_x, call.from_y), kind: "press" },
        { ...fromPixels(call.to_x, call.to_y), kind: "drag" },
      ])
      return planned && { ...planned, dragMs: Math.min(10_000, call.duration_ms ?? DEFAULT_DRAG_MS) }
    }
    if (call.x !== undefined && call.y !== undefined) return request([{ ...fromPixels(call.x, call.y), kind }])
    if (snapshot && elementIndex !== undefined && snapshot.pid === pid && snapshot.windowId === windowId) {
      const centre = snapshot.centres.get(elementIndex)
      if (centre) return request([{ x: centre.x - bounds.x, y: centre.y - bounds.y, kind }])
    }
  }
}

const OnScreenSchema = z.lazy(() => z.object({
  windows: z.array(z.looseObject({
    pid: z.number().int(),
    window_id: z.number().int(),
    z_index: z.number().nullable().optional(),
    layer: z.number().optional(),
    is_on_screen: z.boolean().optional(),
    bounds: BoundsSchema.optional(),
  })),
}))
/**
 * Windows at this level and above are the system's (the Dock, the menu bar, screen savers) or overlays such as the
 * agent pointer's own; they never count as covering an app's window.
 */
const SYSTEM_LAYER = 20

/**
 * Whether every point of a request is visible on the person's screen: its window is on screen (on this Space) and no
 * app window in front of it covers the point. `onScreen` is the driver's `list_windows({on_screen_only: true})`
 * result, front-most windows with the higher `z_index`. Unknown means not visible, so the pointer is never drawn over
 * a window that isn't the one the agent acts in.
 */
export function nativePointVisible(onScreen: JsonValue | undefined, request: NativePointRequest): boolean {
  const parsed = OnScreenSchema.safeParse(onScreen)
  if (!parsed.success) return false
  const windows = parsed.data.windows
  const target = windows.find((each) => each.pid === request.window.pid && each.window_id === request.window.windowId)
  const front = target?.z_index
  if (!target || target.is_on_screen === false || front === undefined || front === null) return false
  const covering = windows.filter(
    (each) =>
      each !== target &&
      each.is_on_screen !== false &&
      (each.z_index ?? -Infinity) > front &&
      (each.layer ?? 0) < SYSTEM_LAYER &&
      each.bounds !== undefined
  )
  return request.points.every((point) => {
    const x = request.bounds.x + point.x
    const y = request.bounds.y + point.y
    return !covering.some(({ bounds }) => bounds && x >= bounds.x && y >= bounds.y && x < bounds.x + bounds.width && y < bounds.y + bounds.height)
  })
}

const AnswerSchema = z.lazy(() => z.object({ ok: z.literal(true), value: NativePointAnswerSchema }))

/** The longest the session waits to learn what the person can see; slower, the screen shows no pointer this time. */
export const VISIBILITY_LIMIT_MS = 150

/**
 * The longest the host may hold one action: the longest glide, with room for the click's release before it and the
 * call's round trip beside it.
 */
export const HOLD_LIMIT_MS = GLIDE_MAX_MS + 150

/**
 * Tells the host where the pointer goes before a native action, and waits while the host holds it. Every failure
 * (no host, a refused request, a timeout) lets the action go at once.
 */
export class NativePointerAnnouncer {
  private readonly env: NodeJS.ProcessEnv
  private readonly send: typeof fetch
  constructor(env: NodeJS.ProcessEnv = process.env, send: typeof fetch = fetch) {
    this.env = env
    this.send = send
  }

  /**
   * Whether a screen may show the pointer, from the host's last answer: until one says no, the session checks what the
   * person can see before each pointer action.
   */
  screen = true

  /** Waits for the pointer to arrive while someone watches; resolves with how long it held, 0 when nothing did. */
  async before(request: NativePointRequest, signal?: AbortSignal): Promise<NativePointAnswer> {
    const url = this.env.MAKO_CONTROL_URL
    const token = this.env.MAKO_CONTROL_TOKEN
    if (!url || !token) return { heldMs: 0 }
    try {
      const endpoint = new URL(url)
      if (endpoint.protocol !== "http:" || endpoint.hostname !== "127.0.0.1") return { heldMs: 0 }
      endpoint.pathname = "/computer-pointer"
      const timeout = AbortSignal.timeout(HOLD_LIMIT_MS)
      const response = await this.send(endpoint, {
        method: "POST",
        redirect: "error",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(request),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
      const answer = AnswerSchema.safeParse(await response.json())
      if (!answer.success) return { heldMs: 0 }
      if (answer.data.value.screen !== undefined) this.screen = answer.data.value.screen
      return answer.data.value
    } catch {
      // The pointer is a courtesy to whoever watches; the action never waits on its failure.
      return { heldMs: 0 }
    }
  }
}
