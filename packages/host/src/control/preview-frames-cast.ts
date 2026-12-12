import { z } from "zod"
import { ScreencastOrder } from "@mako/control-runtime/screencast-order"
import { FRAME_IMAGE_LIMIT, loopbackEndpoint } from "@mako/control-runtime/preview-contracts"

/** The largest screencast the frame server asks for, as the host's own capture (`BrowserCapture`). */
const FULL = { width: 1920, height: 1080 }
/** How long the browser has to answer one of the cast's commands. */
const COMMAND_MS = 5_000

export interface CastBox {
  width: number
  height: number
}

const MessageSchema = z.lazy(() => z.object({
  id: z.number().optional(),
  sessionId: z.string().optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.json()).optional(),
  result: z.record(z.string(), z.json()).optional(),
  error: z.object({ message: z.string() }).loose().optional(),
}))
type CastFrame = (order: ScreencastOrder, capturedAt: number | undefined, jpeg: Uint8Array<ArrayBuffer>) => void
type CdpResult = NonNullable<z.infer<typeof MessageSchema>["result"]>
type CdpParams = Record<string, string | number | boolean>
/** A text message off the connection; CDP sends nothing else. */
const TextSchema = z.string()
const AttachedSchema = z.lazy(() => z.object({ sessionId: z.string() }))
const FrameSchema = z.lazy(() => z.object({
  sessionId: z.number(),
  data: z.string().max(12_000_000),
  metadata: z.object({ timestamp: z.number().finite().optional() }).loose(),
}))
const DetachedSchema = z.lazy(() => z.object({ sessionId: z.string() }))

/**
 * A screencast of one tab that the frame server runs itself, on a CDP session of its own over its own connection to the
 * tab's browser (a Chrome reached over its debugging port, a machine's own Chromium): the tab's frames reach the
 * windows that show them with no turn of the host's thread. It acks each frame itself. The host's thread starts it,
 * pauses it around a screenshot, sizes it to its viewers and ends it; nothing else is sent on the connection.
 */
export class ScreencastCast {
  readonly #endpoint: string
  readonly #targetId: string
  #order = new ScreencastOrder()
  readonly #frame: CastFrame
  readonly #lost: () => void
  #socket: WebSocket | undefined
  #sessionId: string | undefined
  #connecting: Promise<void> | undefined
  #sequence = 0
  readonly #pending = new Map<number, { resolve: (result: CdpResult) => void; reject: (error: Error) => void }>()
  #box: CastBox | undefined
  /** Frames pass only while this is set: from a started screencast until it's paused or ended. */
  #casting = false
  #ended = false

  constructor(source: { endpoint: string; targetId: string }, frame: CastFrame, lost: () => void) {
    if (!loopbackEndpoint(source.endpoint)) throw new Error("The frame server reaches browsers on this machine's loopback only")
    this.#endpoint = source.endpoint
    this.#targetId = source.targetId
    this.#frame = frame
    this.#lost = lost
  }

  /** Starts the screencast at `box`, connecting and attaching first if it hasn't. */
  async start(box: CastBox | undefined): Promise<void> {
    if (this.#ended) throw new Error("The cast ended")
    this.#box = box
    this.#connecting ??= this.#connect()
    await this.#connecting
    await this.#startScreencast()
  }

  /** Stops the screencast until `start`; frames already on their way are dropped. */
  async pause(): Promise<void> {
    this.#casting = false
    if (this.#sessionId) await this.#send("Page.stopScreencast", {}, this.#sessionId).catch(() => {})
  }

  /** Its viewers draw another size: the screencast starts again at it, if running. */
  async resize(box: CastBox | undefined): Promise<void> {
    const before = size(this.#box), after = size(box)
    this.#box = box
    if (!this.#casting || (before.width === after.width && before.height === after.height)) return
    await this.#send("Page.stopScreencast", {}, this.#sessionId).catch(() => {})
    if (this.#casting) await this.#startScreencast()
  }

  /** Stops the screencast, detaches and closes the connection; no frame passes after this is called. */
  async end(): Promise<void> {
    if (this.#ended) return
    this.#ended = true
    this.#casting = false
    const socket = this.#socket
    const sessionId = this.#sessionId
    if (socket && sessionId && socket.readyState === WebSocket.OPEN) {
      await this.#send("Page.stopScreencast", {}, sessionId, 1_000).catch(() => {})
      await this.#send("Target.detachFromTarget", { sessionId }, undefined, 1_000).catch(() => {})
    }
    socket?.close()
    this.#fail(new Error("The cast ended"))
  }

  async #startScreencast() {
    const { width, height } = size(this.#box)
    await this.#send("Page.startScreencast", { format: "jpeg", quality: 90, maxWidth: width, maxHeight: height, everyNthFrame: 1 }, this.#sessionId)
    this.#order = new ScreencastOrder()
    if (!this.#ended) this.#casting = true
  }

  async #connect(): Promise<void> {
    const socket = new WebSocket(this.#endpoint)
    this.#socket = socket
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The browser didn't accept the frame server's connection")), COMMAND_MS)
      socket.addEventListener("open", () => { clearTimeout(timer); resolve() }, { once: true })
      socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("The browser refused the frame server's connection")) }, { once: true })
    })
    socket.addEventListener("message", (event) => this.#message(event.data))
    socket.addEventListener("close", () => {
      this.#casting = false
      this.#fail(new Error("The browser connection ended"))
      if (!this.#ended) {
        this.#ended = true
        this.#lost()
      }
    })
    if (this.#ended) throw new Error("The cast ended")
    const attached = AttachedSchema.parse(await this.#send("Target.attachToTarget", { targetId: this.#targetId, flatten: true }))
    this.#sessionId = attached.sessionId
    if (this.#ended) throw new Error("The cast ended")
  }

  #message(data: string | ArrayBuffer | Blob) {
    const text = TextSchema.safeParse(data)
    if (!text.success) return
    let message
    try {
      message = MessageSchema.parse(JSON.parse(text.data))
    } catch {
      return
    }
    if (message.id !== undefined) {
      const pending = this.#pending.get(message.id)
      this.#pending.delete(message.id)
      if (message.error) pending?.reject(new Error(message.error.message))
      else pending?.resolve(message.result ?? {})
      return
    }
    if (message.method === "Target.detachedFromTarget") {
      const detached = DetachedSchema.safeParse(message.params)
      if (detached.success && detached.data.sessionId === this.#sessionId) this.#socket?.close()
      return
    }
    if (message.method !== "Page.screencastFrame" || message.sessionId !== this.#sessionId) return
    const frame = FrameSchema.safeParse(message.params)
    if (!frame.success) return
    // Acked here, whatever the windows read: the browser paces this session's frames on its acks alone.
    void this.#send("Page.screencastFrameAck", { sessionId: frame.data.sessionId }, this.#sessionId).catch(() => {})
    if (!this.#casting) return
    const jpeg = Buffer.from(frame.data.data, "base64")
    if (!jpeg.byteLength || jpeg.byteLength > FRAME_IMAGE_LIMIT) return
    const timestamp = frame.data.metadata.timestamp
    this.#frame(this.#order, timestamp === undefined ? undefined : timestamp * 1000, new Uint8Array(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength))
  }

  #send(method: string, params: CdpParams, sessionId?: string, timeoutMs = COMMAND_MS): Promise<CdpResult> {
    const socket = this.#socket
    if (!socket || socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error("The browser connection isn't open"))
    const id = ++this.#sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`The browser didn't answer ${method}`))
      }, timeoutMs)
      this.#pending.set(id, {
        resolve: (result) => { clearTimeout(timer); resolve(result) },
        reject: (error) => { clearTimeout(timer); reject(error) },
      })
      socket.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }))
    })
  }

  #fail(error: Error) {
    for (const pending of this.#pending.values()) pending.reject(error)
    this.#pending.clear()
  }
}

/** The screencast's size for a box: no larger than its viewers draw, nor than 1080p. */
function size(box: CastBox | undefined): CastBox {
  if (!box || !(box.width > 0) || !(box.height > 0)) return FULL
  return { width: Math.min(FULL.width, Math.ceil(box.width)), height: Math.min(FULL.height, Math.ceil(box.height)) }
}
