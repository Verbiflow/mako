import { LivePointer, type LivePointerSample } from "@mako/control-runtime/browser"
import type { ControlPointer, NativePointAnswer, NativePointRequest } from "@mako/control-runtime/contracts"
import type { ScreenPointer } from "../contracts/desktop-channel.js"

/**
 * The agent's pointer for native computer use, on the host's side. An agent's control session asks here before each
 * pointer action in an app's window (`native-pointer.ts` in the control runtime); this sends where the pointer goes to
 * whoever watches and holds the action while the pointer glides there, the way a watched browser tab's input waits
 * (`LivePointer`).
 *
 * Two viewers can watch a native window:
 *   - the desk's preview card, while it reads the Thread's preview (`ControlPreviews.watching`); and
 *   - the person themselves, on the screen the window is on, through the desktop app's overlay
 *     (`agent-pointer-electron.ts`), which answers whether it drew the pointer: not while the screen is locked or the
 *     person has been away, and not for a window on no display.
 * With neither, the action goes at once and only pays for this request's round trip.
 */

export interface NativePointersOptions {
  /** Whether the desk shows this Thread's preview to someone now. */
  watching(conversationId: string): boolean
  /** A move for the desk's preview card. */
  desk(pointer: ControlPointer): void
  /**
   * The desktop's overlay on the person's screen, where one is attached: answers whether it drew the move. Absent on a
   * host with no desktop app on its machine.
   */
  screen?(pointer: ScreenPointer): Promise<boolean>
  /** Whether a screen could show the pointer now: the desktop app is open on this machine. */
  screenOpen?(): boolean
  now?: () => number
  /** How often a Thread's turn is checked while its pointer shows, so the pointer leaves when the turn ends. */
  checkMs?: number
  /** The pointer leaves after this long without an action, even mid-turn: an agent thinking that long has moved on. */
  idleMs?: number
}

interface Following {
  /** The window the pointer is in, as `pid:windowId`. */
  window: string
  pointer: LivePointer
  /** Where the pointer's moves go while one request is being answered. */
  heard: LivePointerSample[]
  /** The window's frame on the screen and its size, from the latest request. */
  bounds: NativePointRequest["bounds"]
  /** The latest action's time, for `idleMs`. */
  lastAt: number
  /** Whether the overlay is drawing this Thread's pointer now. */
  onScreen: boolean
  /** Throws once the Thread's turn has ended. */
  authorize: () => void
  timer?: ReturnType<typeof setInterval>
}

/** How long after a click's press its release comes: the button's own travel. */
const RELEASE_MS = 40
/** The longest a desk sample's glide may say; a longer drag still lands where it ends. */
const DESK_GLIDE_MAX_MS = 2_000

export class NativePointers {
  private readonly following = new Map<string, Following>()
  private readonly options: NativePointersOptions
  private readonly now: () => number
  constructor(options: NativePointersOptions) {
    this.options = options
    this.now = options.now ?? Date.now
  }

  /**
   * Shows where the action goes and resolves once the pointer is there: at once when nobody watches. `authorize`
   * throws once the Thread may no longer act.
   */
  async point(conversationId: string, request: NativePointRequest, authorize: () => void): Promise<NativePointAnswer> {
    const screenOpen = this.options.screenOpen?.() ?? this.options.screen !== undefined
    const started = this.now()
    const follow = this.follow(conversationId, request, authorize)
    const deskWatching = this.options.watching(conversationId)
    const samples: LivePointerSample[] = []
    follow.heard = samples
    // The press (or a scroll's move) is gated like a browser's input; a drag's end follows while the driver drags.
    const [first, end] = request.points
    const wait = first ? follow.pointer.gate({ x: first.x, y: first.y, type: first.kind === "press" ? "mousePressed" : "mouseMoved", buttons: 0 }) : undefined
    const arrival = samples[0]
    if (!arrival) return { heldMs: 0, screen: screenOpen }
    if (end) {
      const dragMs = request.dragMs ?? 0
      samples.push({ ...arrival, at: arrival.at + dragMs, x: end.x, y: end.y, pressed: true, glideMs: dragMs })
      follow.pointer.movedTo(end, arrival.at + dragMs)
    }
    // A driver click or drag is press and release in one call. The release says so: without it, the next click's
    // press would read as this press held down, a drag, and the pointer would be drawn sliding there from this click on.
    const last = samples.at(-1)
    if (last?.pressed) {
      samples.push({ ...last, at: last.at + RELEASE_MS, pressed: false, glideMs: 0 })
      follow.pointer.movedTo(last, last.at + RELEASE_MS)
    }
    // The person's screen shows only a pointer they can see land; a window behind another gets none there.
    const screen = request.visible ? this.options.screen : undefined
    const shown = screen
      ? Promise.all(samples.map((sample) => screen(this.screenPointer(conversationId, sample, request.bounds)))).then(
          (answers) => answers.some(Boolean),
          () => false
        )
      : Promise.resolve(false)
    if (deskWatching)
      for (const sample of samples)
        this.options.desk({ conversationId, ...sample, glideMs: Math.min(DESK_GLIDE_MAX_MS, sample.glideMs) })
    const onScreen = await shown
    // Shown before, but this lands where the person can't see it: the pointer leaves their screen rather than rest
    // over a window that isn't the one acted in.
    if (follow.onScreen && !onScreen) void this.options.screen?.({ conversationId, leave: true }).catch(() => false)
    follow.onScreen = onScreen
    if (onScreen) this.watchTurn(conversationId, follow)
    if (!deskWatching && !onScreen) {
      // Nobody saw it: the next action needn't wait behind this one's glide.
      follow.pointer.release()
      return { heldMs: 0, screen: screenOpen }
    }
    await wait
    return { heldMs: Math.max(0, this.now() - started), screen: screenOpen }
  }

  /** The Thread's turn ended or its grant went: its pointer leaves the screen. */
  leave(conversationId: string) {
    const follow = this.following.get(conversationId)
    if (!follow) return
    clearInterval(follow.timer)
    this.following.delete(conversationId)
    if (follow.onScreen) void this.options.screen?.({ conversationId, leave: true }).catch(() => false)
  }

  close() {
    for (const conversationId of this.following.keys()) this.leave(conversationId)
  }

  private follow(conversationId: string, request: NativePointRequest, authorize: () => void): Following {
    const window = `${request.window.pid}:${request.window.windowId}`
    let follow = this.following.get(conversationId)
    if (!follow || follow.window !== window) {
      if (follow) clearInterval(follow.timer)
      // Another window starts afresh: its points are in its own frame, and the pointer comes in from its middle.
      const heard: LivePointerSample[] = []
      const made: Following = {
        window,
        pointer: new LivePointer(() => made.bounds, (sample) => made.heard.push(sample), this.now),
        heard,
        bounds: request.bounds,
        lastAt: this.now(),
        onScreen: follow?.onScreen ?? false,
        authorize,
        timer: undefined,
      }
      follow = made
      this.following.set(conversationId, follow)
    }
    follow.bounds = request.bounds
    follow.authorize = authorize
    follow.lastAt = this.now()
    return follow
  }

  private watchTurn(conversationId: string, follow: Following) {
    if (follow.timer) return
    const idleMs = this.options.idleMs ?? 45_000
    follow.timer = setInterval(() => {
      let ended = this.now() - follow.lastAt > idleMs
      try {
        follow.authorize()
      } catch {
        ended = true
      }
      if (ended && this.following.get(conversationId) === follow) this.leave(conversationId)
    }, this.options.checkMs ?? 1_000)
    follow.timer.unref?.()
  }

  private screenPointer(conversationId: string, sample: LivePointerSample, bounds: NativePointRequest["bounds"]): ScreenPointer {
    return {
      conversationId,
      at: sample.at,
      x: sample.x,
      y: sample.y,
      pressed: sample.pressed,
      glideMs: sample.glideMs,
      width: sample.width,
      height: sample.height,
      screen: bounds,
    }
  }
}
