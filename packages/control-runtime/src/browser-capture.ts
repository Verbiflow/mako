import { z } from "zod"
import { imageSize } from "image-size"
import { ScreencastOrder } from "./screencast-order.js"
import type { BrowserFocus } from "./browser-focus.js"
import type { BrowserConnection } from "./browser-connection.js"
import { TAP_SCREENCAST, UNTAP_SCREENCAST } from "./browser-extension-protocol.js"

export type CaptureConnection = Pick<
  BrowserConnection,
  "send" | "onEvent" | "onClose"
>
export interface BrowserFrame {
  bytes: Buffer<ArrayBuffer>
  width: number
  height: number
  viewportWidth: number
  viewportHeight: number
  pageScaleFactor: number
  offsetTop: number
  capturedAt: number
}
const frameSchema = z.lazy(() => z.object({
  sessionId: z.number(),
  data: z.string().max(12_000_000),
  metadata: z.object({
    deviceWidth: z.number().positive(),
    deviceHeight: z.number().positive(),
    pageScaleFactor: z.number().positive(),
    offsetTop: z.number().finite(),
    timestamp: z.number().finite().optional(),
  }),
}))
export interface CaptureSize {
  width: number
  height: number
}
/** Where a tab's screencast frames go as well, apart from this process's thread: a stream of the host's frame server. */
export interface ScreencastSink {
  /** The host's frame server's socket. */
  socket: string
  stream: string
  key: string
  /**
   * For a browser reached directly over its debugging port: the frame server takes the tab's frames itself, with a
   * screencast of its own on `source`. None where the frame server can't.
   */
  cast?: (source: CastSource) => ScreencastTap
}
/** A tab as the frame server reaches it itself: its browser's loopback DevTools endpoint and the tab's target id. */
export interface CastSource {
  endpoint: string
  targetId: string
}
/** Something that sends a tab's screencast frames to a sink besides here: the extension's native host, or the frame server's own screencast. */
export interface ScreencastTap {
  /** Starts sending, or starts again after `pause`; whether it does. */
  start(): Promise<boolean>
  /** Stops sending until `start`, once it resolves: a screenshot's transient frames never reach the sink. */
  pause(): Promise<void>
  /** Stops for good. */
  end(): Promise<void>
}

/**
 * The Mako Browser extension's native host sends a tapped session's frames to the sink itself (`Mako.tapScreencast`);
 * a browser reached any other way refuses the command, and the tap doesn't start.
 */
export function transportTap(connection: CaptureConnection, sessionId: string, sink: ScreencastSink): ScreencastTap {
  const untap = () => connection.send(UNTAP_SCREENCAST, { sessionId, stream: sink.stream }, AbortSignal.timeout(2000)).then(() => {}, () => {})
  return {
    start: () => connection.send(TAP_SCREENCAST, { sessionId, socket: sink.socket, stream: sink.stream, key: sink.key }, AbortSignal.timeout(2000)).then(() => true, () => false),
    pause: untap,
    end: untap,
  }
}

interface Subscriber {
  frame: (frame: BrowserFrame) => void
  ended: (reason: string) => void
  /** The largest frame this consumer shows, in device pixels; without one it takes full size. */
  size?: () => CaptureSize | undefined
}
/** The 1080p video budget; the page viewport and full-detail screenshots are unaffected. */
const FULL: CaptureSize = { width: 1920, height: 1080 }
/** A tab has one screencast, shared by recording and visible previews. */
export class BrowserCapture {
  private readonly subscribers = new Set<Subscriber>()
  private tail: Promise<void> = Promise.resolve()
  private running = false
  private order = new ScreencastOrder()
  /** The frame size the running screencast was asked for. */
  private size: CaptureSize = FULL
  private closed = false
  private suspended = false
  private latest: BrowserFrame | undefined
  /** The page's size in CSS pixels from its newest frame, while it streams. */
  viewport(): { width: number; height: number } | undefined {
    const latest = this.latest
    return latest && { width: latest.viewportWidth, height: latest.viewportHeight }
  }
  private readonly unlisten: () => void
  private readonly unclose: () => void
  private readonly connection: CaptureConnection
  private readonly sessionId: string
  private releaseFocus?: () => Promise<void>
  private ending?: Promise<void>
  /** What sends this tab's frames to a sink as well, while one does. */
  private tapped?: { stream: string; tap: ScreencastTap }
  constructor(connection: CaptureConnection, sessionId: string, private readonly focus?: BrowserFocus, private readonly stopMs = 2_000) {
    this.connection = connection
    this.sessionId = sessionId
    this.unlisten = connection.onEvent((event) => {
      if (
        event.method === "Target.detachedFromTarget" &&
        event.params.sessionId === sessionId
      ) {
        this.end("Recording target detached")
        return
      }
      if (
        event.sessionId !== sessionId ||
        event.method !== "Page.screencastFrame"
      )
        return
      const parsed = frameSchema.safeParse(event.params)
      // ACK independently of disk, encoding and UI speed. Each consumer bounds its own work.
      const id = z.number().safeParse(event.params.sessionId)
      if (id.success)
        void connection
          .send(
            "Page.screencastFrameAck",
            { sessionId: id.data },
            AbortSignal.timeout(2000),
            sessionId
          )
          .catch(() => {})
      if (!parsed.success) {
        this.end("The browser returned an invalid video frame")
        return
      }
      if (!this.running || this.suspended || this.closed) return
      try {
        const value = parsed.data
        const timestamp = value.metadata.timestamp
        const capturedAt = timestamp === undefined ? undefined : timestamp * 1000
        if (!this.order.accept(capturedAt)) return
        const bytes = Buffer.from(value.data, "base64")
        const { width, height } = imageSize(bytes)
        if (width * height > 16_000_000)
          throw new Error("Video frame exceeds the pixel budget")
        this.latest = {
          bytes,
          width,
          height,
          viewportWidth: value.metadata.deviceWidth,
          viewportHeight: value.metadata.deviceHeight,
          pageScaleFactor: value.metadata.pageScaleFactor,
          offsetTop: value.metadata.offsetTop,
          capturedAt: capturedAt ?? Date.now(),
        }
        for (const subscriber of this.subscribers) {
          try {
            subscriber.frame(this.latest)
          } catch {
            this.subscribers.delete(subscriber)
            this.notifyEnd(
              subscriber,
              "Capture subscription authorization ended"
            )
          }
        }
        if (!this.subscribers.size)
          void this.enqueue(() => this.stop()).catch(() => {})
      } catch {
        this.end("The browser returned invalid video pixels")
      }
    })
    this.unclose = connection.onClose(() =>
      this.end("Browser connection ended")
    )
  }
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation)
    this.tail = result.then(
      () => {},
      () => {}
    )
    return result
  }
  private async start() {
    if (this.closed) throw new Error("Browser capture attachment ended")
    if (this.running || !this.subscribers.size) return
    if (!this.releaseFocus && this.focus) {
      const release = await this.focus.acquire()
      if (this.closed || !this.subscribers.size) {
        await release()
        throw new Error("Browser capture attachment ended")
      }
      this.releaseFocus = release
    }
    this.order = new ScreencastOrder()
    this.running = true
    this.size = this.demand()
    try {
      await this.connection.send(
        "Page.startScreencast",
        {
          format: "jpeg",
          quality: 90,
          // Chrome encodes no more pixels than the largest consumer shows,
          // without changing the page viewport.
          maxWidth: this.size.width,
          maxHeight: this.size.height,
          everyNthFrame: 1,
        },
        AbortSignal.timeout(5000),
        this.sessionId
      )
    } catch (error) {
      this.end("Capture startup failed")
      throw error
    }
  }
  /** The largest size any consumer shows; one without a size, like a recording, takes full size. */
  private demand(): CaptureSize {
    let width = 0,
      height = 0
    for (const subscriber of this.subscribers) {
      const wanted = subscriber.size?.()
      if (!wanted) return FULL
      width = Math.max(width, wanted.width)
      height = Math.max(height, wanted.height)
    }
    if (!width || !height) return FULL
    // The page's compositor scales on the GPU; frames at the viewer's exact
    // pixels leave neither the host nor the viewer anything to resample.
    return { width: Math.min(FULL.width, Math.ceil(width)), height: Math.min(FULL.height, Math.ceil(height)) }
  }
  /** Restarts the screencast when what its consumers show needs another frame size. */
  private async fit() {
    if (!this.running || this.closed || this.suspended) return
    const wanted = this.demand()
    if (wanted.width === this.size.width && wanted.height === this.size.height) return
    // A consumer joining now waits for a frame of the new size.
    this.latest = undefined
    await this.stop()
    await this.start()
  }
  /** A consumer's size changed. */
  resized(): Promise<void> {
    return this.enqueue(() => this.fit())
  }
  private async stop() {
    if (!this.running || this.closed) return
    this.running = false
    try {
      await this.connection.send(
        "Page.stopScreencast",
        {},
        AbortSignal.timeout(this.stopMs),
        this.sessionId
      )
    } catch {
      // Never leave an unwanted capture running. Release only its exact attachment.
      await this.connection.send(
        "Target.detachFromTarget",
        { sessionId: this.sessionId },
        AbortSignal.timeout(2000)
      ).catch(() => {})
      this.end("Capture stop failed; the exact tab attachment was released")
      throw new Error(
        "Capture stop failed; the exact tab attachment was released"
      )
    } finally {
      if (!this.subscribers.size && !this.suspended) await this.releaseFocusHold()
    }
  }
  private async releaseFocusHold() {
    const release = this.releaseFocus
    this.releaseFocus = undefined
    await release?.()
  }
  async subscribe(subscriber: Subscriber): Promise<() => Promise<void>> {
    if (this.closed) throw new Error("Browser capture attachment ended")
    const cached = this.latest
    this.subscribers.add(subscriber)
    try {
      await this.enqueue(async () => {
        await this.fit()
        await this.start()
      })
      if (this.closed) throw new Error("Browser capture attachment ended")
      if (cached && this.latest === cached) subscriber.frame(cached)
    } catch (error) {
      this.subscribers.delete(subscriber)
      await this.ending
      await this.enqueue(async () => {
        if (!this.subscribers.size) await this.stop()
      })
      throw error
    }
    let released = false
    return async () => {
      if (released) return
      released = true
      this.subscribers.delete(subscriber)
      await this.enqueue(async () => {
        if (!this.subscribers.size) {
          await this.stop()
          this.latest = undefined
        } else await this.fit()
      })
    }
  }
  /**
   * Has `tap` send this tab's screencast frames to the sink of `stream` as they come, besides here, so a viewer can
   * take them without this process's thread. Resolves whether it does: a transport that can't (an older native host
   * passing the command to the browser) refuses, and nothing changes. One tap at a time; a new one replaces it.
   */
  tap(stream: string, tap: ScreencastTap): Promise<boolean> {
    // In line with screenshots, so a tap never starts while one's transient frames could reach it.
    return this.enqueue(async () => {
      if (this.closed) return false
      if (!(await tap.start().catch(() => false))) return false
      if (this.closed) {
        await tap.end().catch(() => {})
        return false
      }
      const previous = this.tapped
      this.tapped = { stream, tap }
      if (previous) void previous.tap.end().catch(() => {})
      return true
    })
  }

  /** Stops sending frames to the sink of `stream`, if it's the one. */
  async untap(stream: string): Promise<void> {
    const tapped = this.tapped
    if (tapped?.stream !== stream) return
    this.tapped = undefined
    await tapped.tap.end().catch(() => {})
  }

  /** CDP clipped screenshots can resize the compositor. Never admit those transient frames. */
  screenshot<T>(capture: () => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      if (this.closed) throw new Error("Browser capture attachment ended")
      this.suspended = true
      this.latest = undefined
      // The screenshot's transient frames (another size, a clip) must not reach a sink either: its tap is paused first
      // and started again once the screencast resumes, as this side drops them while suspended.
      const tapped = this.tapped
      if (tapped) await tapped.tap.pause().catch(() => {})
      try {
        await this.stop()
        return await capture()
      } finally {
        try {
          if ((this.subscribers.size || this.tapped) && !this.closed) {
            // Full-page/raw CDP clips temporarily resize the surface. Restore a
            // full-view capture before resuming; ordinary crops never use this path.
            await this.connection.send("Page.captureScreenshot", {
              format: "png", optimizeForSpeed: true, captureBeyondViewport: false,
            }, AbortSignal.timeout(5000), this.sessionId)
          }
          this.suspended = false
          if (!this.subscribers.size) await this.releaseFocusHold()
          await this.start()
          if (tapped && this.tapped === tapped && !(await tapped.tap.start().catch(() => false))) {
            this.tapped = undefined
            void tapped.tap.end().catch(() => {})
          }
        } catch {
          this.suspended = false
          this.end("Capture could not resume after the screenshot")
        }
      }
    })
  }
  private notifyEnd(subscriber: Subscriber, reason: string) {
    try {
      subscriber.ended(reason)
    } catch {
      /* One consumer cannot strand another. */
    }
  }
  end(reason: string) {
    if (this.closed) return
    this.closed = true
    const stop = this.running
      ? this.connection.send("Page.stopScreencast", {}, AbortSignal.timeout(2000), this.sessionId)
          .catch(() => this.connection.send("Target.detachFromTarget", { sessionId: this.sessionId }, AbortSignal.timeout(2000)).catch(() => {}))
      : Promise.resolve()
    const tapped = this.tapped
    this.tapped = undefined
    this.ending = stop.then(() => {}).finally(() => this.releaseFocusHold()).catch(() => {})
    if (tapped) void tapped.tap.end().catch(() => {})
    this.running = false
    this.latest = undefined
    this.unlisten()
    this.unclose()
    for (const subscriber of this.subscribers)
      this.notifyEnd(subscriber, reason)
    this.subscribers.clear()
  }
}
