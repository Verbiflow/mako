import type { ControlPointer } from "@mako/control-runtime/contracts"
import type { PointerSample } from "@mako/control-runtime/pointer"

/**
 * Where each Thread's agent pointer has been and is going, for the live view to draw (`ControlPreviewPointer`). Not a
 * React store: the pointer moves at the display's rate, so its drawing reads this directly in an animation frame and
 * only hears that something new came.
 */
export interface PointerTrail {
  readonly sourceId?: string
  readonly samples: readonly PointerSample[]
  /** The page's size in the samples' units. */
  readonly width: number
  readonly height: number
}

/** The most moves kept a Thread: enough for any glide, ripple or zoom still drawing. */
const KEPT = 48
/** How far the host's clock may be from this one before samples are placed by when they came instead. */
const SKEW_MS = 1_500

const trails = new Map<string, PointerTrail>()
const listeners = new Map<string, Set<() => void>>()

export function receiveControlPointer(pointer: ControlPointer) {
  const now = Date.now()
  const before = trails.get(pointer.conversationId)
  // A host on another machine keeps its own clock: a sample that says it lands far from now is placed by when it came.
  const at = Math.abs(pointer.at - now) > SKEW_MS ? now + pointer.glideMs : pointer.at
  const sample: PointerSample = { at, x: pointer.x, y: pointer.y, pressed: pointer.pressed, glideMs: pointer.glideMs }
  const kept = before && before.sourceId === pointer.sourceId && before.width === pointer.width && before.height === pointer.height ? before.samples : []
  const samples = [...kept.slice(-(KEPT - 1)).filter((each) => each.at <= at), sample]
  if (trails.size >= 64 && !before) {
    const oldest = trails.keys().next().value
    if (oldest !== undefined) trails.delete(oldest)
  }
  trails.set(pointer.conversationId, { samples, sourceId: pointer.sourceId, width: pointer.width, height: pointer.height })
  for (const listener of listeners.get(pointer.conversationId) ?? []) listener()
}

export function controlPointerTrail(conversationId: string, sourceId?: string): PointerTrail | undefined {
  const trail = trails.get(conversationId)
  return trail?.sourceId === sourceId ? trail : undefined
}

/** Hears each new move of a Thread's pointer. */
export function watchControlPointer(conversationId: string, listener: () => void): () => void {
  let set = listeners.get(conversationId)
  if (!set) listeners.set(conversationId, (set = new Set()))
  set.add(listener)
  return () => {
    set.delete(listener)
    if (!set.size) listeners.delete(conversationId)
  }
}
