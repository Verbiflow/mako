import { randomUUID } from "node:crypto"
import type WebSocket from "ws"
import { z } from "zod"
import { BrowserFault } from "./contracts/browser-control.js"
import { heavy } from "./heavy-packages.js"
import type { JsonObject, JsonValue } from "./json.js"

// The socket just parsed this JSON. Walking a large accessibility tree through z.json() clones every node
// before the observation schema reads it. Validate the parsed tree in place, keeping the same finite numbers
// and omission of prototype keys. Only use this on fresh JSON.parse output owned by this connection.
function validTree(value: JsonValue): boolean {
  // JSON.parse accepts overflowing exponents (1e400) as infinities.
  if (!(value instanceof Object)) return value !== Infinity && value !== -Infinity
  if (Array.isArray(value)) return value.every(validTree)
  for (const key of Object.keys(value)) {
    if (!validTree(value[key]!)) return false
    if (key === "__proto__") delete value[key]
  }
  return true
}
const parsed = z.lazy(() => z.custom<JsonValue>((value) => value !== undefined).refine(validTree))
const object = z.lazy(() => z.record(z.string(), parsed))
const messageSchema = z.lazy(() => z.object({
  id: z.number().int().optional(),
  sessionId: z.string().optional(),
  method: z.string().optional(),
  params: parsed.optional(),
  result: object.optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
}))
export interface BrowserProtocolEvent {
  cursor: number
  sessionId?: string
  method: string
  params: JsonObject
}

/**
 * A command that got no answer before its time ran out, with why as the Mako Browser extension tells it
 * (`Mako.stallDiagnosis`): whether its service worker started since the command was sent, how long ago the tab last
 * sent anything, and whether the tab is still there; or what kept the extension from answering at all.
 */
export type BrowserStall = {
  method: string
  sessionId?: string
  waitedMs: number
} & (
  | { answer: { restarted: boolean; lastEventMsAgo: number | null; tabExists: boolean | null } }
  | { unanswered: string }
)

const StallAnswerSchema = z.lazy(() => z.object({ restarted: z.boolean(), lastEventMsAgo: z.number().nullable(), tabExists: z.boolean().nullable() }))
const STALL_DIAGNOSIS = "Mako.stallDiagnosis"

/**
 * Sees a mouse event before it is sent: `type` is the protocol's (`mouseMoved`, `mousePressed`, ...), `buttons` the
 * buttons held. A promise holds the event until it settles.
 */
export type InputGate = (event: { x: number; y: number; type: string; buttons: number }) => Promise<void> | void

/** Exactly one upstream connection. Requests are never retried or retargeted. */
const mousePointSchema = z.lazy(() => z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  type: z.string().default(""),
  buttons: z.number().default(0),
}))

/** The last authorization check and the point where a command leaves this connection. */
export interface DispatchGuard {
  check(): void | Promise<void>
  sent?(): void
}

export class BrowserConnection {
  readonly generation = randomUUID()
  private sequence = 0
  private eventSequence = 0
  private readonly pending = new Map<
    number,
    {
      finish: (error: BrowserFault | null, value?: JsonObject) => void
    }
  >()
  private readonly listeners = new Set<(event: BrowserProtocolEvent) => void>()
  private readonly closedListeners = new Set<() => void>()
  private stallListener: ((stall: BrowserStall) => void) | undefined

  private readonly inputListeners = new Set<
    (event: {
      sessionId?: string
      x: number
      y: number
      dispatchedAt: number
      pressed: boolean
    }) => void
  >()
  onInput(
    listener: (event: {
      sessionId?: string
      x: number
      y: number
      dispatchedAt: number
      pressed: boolean
    }) => void
  ) {
    this.inputListeners.add(listener)
    return () => {
      this.inputListeners.delete(listener)
    }
  }
  private readonly inputGates = new Map<string, InputGate>()
  /**
   * Has every mouse event for one page session pass `gate` first: what the live view uses to send the pointer ahead
   * of the input and hold the input until the pointer gets there. One gate a session; a later one replaces it. The
   * gate's wait never fails the input; a cancel during it leaves the input undispatched.
   */
  gateInput(sessionId: string, gate: InputGate): () => void {
    this.inputGates.set(sessionId, gate)
    return () => {
      if (this.inputGates.get(sessionId) === gate) this.inputGates.delete(sessionId)
    }
  }
  private readonly socket: WebSocket
  private constructor(socket: WebSocket) {
    this.socket = socket
    socket.on("message", (data) => {
      // One unreadable frame must not take down every task's binding; the
      // frame is dropped, and every request keeps its own timer.
      let value: z.infer<typeof messageSchema>
      try {
        value = messageSchema.parse(JSON.parse(data.toString()))
      } catch {
        return
      }
      if (value.id !== undefined) {
        const request = this.pending.get(value.id)
        if (!request) return
        request.finish(
          value.error
            ? new BrowserFault({
                code: "protocol-error",
                message: /detached while handling command/i.test(
                  value.error.message
                )
                  ? `${value.error.message} Read browser status for interruption details, and check the exact page before repeating this action.`
                  : value.error.message,
                // A debugger can detach after input has reached the renderer.
                // The protocol error is not proof that dispatch was rejected.
                outcome: /detached while handling command/i.test(
                  value.error.message
                )
                  ? "unknown"
                  : "rejected",
              })
            : null,
          value.result ?? {}
        )
      } else if (value.method) {
        const params = value.params
        const event = {
          cursor: ++this.eventSequence,
          sessionId: value.sessionId,
          method: value.method,
          params: params instanceof Object && !Array.isArray(params)
            ? params
            : { value: params ?? null },
        }
        for (const listener of this.listeners) listener(event)
      }
    })
    socket.on("error", () => socket.terminate())
    socket.once("close", () => {
      for (const request of this.pending.values())
        request.finish(
          new BrowserFault({
            code: "disconnected",
            message:
              "Browser disconnected. Observe the target after reconnecting before deciding whether to retry.",
            outcome: "unknown",
          })
        )
      for (const listener of this.closedListeners) listener()
    })
  }

  static async connect(
    endpoint: string,
    signal: AbortSignal
  ): Promise<BrowserConnection> {
    const url = new URL(endpoint)
    if (
      url.protocol !== "ws:" ||
      !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
    )
      throw new BrowserFault({
        code: "invalid-request",
        message: "Browser connections must use a local endpoint.",
        outcome: "not-dispatched",
      })
    const { default: WebSocket } = await heavy.ws.load("browser connection")
    return new Promise((resolve, reject) => {
      signal.throwIfAborted()
      const socket = new WebSocket(url, {
        handshakeTimeout: 55_000,
        maxPayload: 32 * 1024 * 1024,
        perMessageDeflate: false,
      })
      const abort = () => {
        socket.terminate()
      }
      signal.addEventListener("abort", abort, { once: true })
      socket.once("error", (error) => {
        signal.removeEventListener("abort", abort)
        reject(
          new BrowserFault({
            code: "approval-required",
            message: `The browser did not accept Mako's local connection (${error.message}). For the Mako Browser extension, reload the extension in the browser and connect again; for a browser started with remote debugging, accept its debugging dialog first.`,
            outcome: "not-dispatched",
          })
        )
      })
      socket.once("open", () => {
        signal.removeEventListener("abort", abort)
        resolve(new BrowserConnection(socket))
      })
    })
  }

  /** Record something the host did on the browser's behalf, in cursor order with Chrome's own events. */
  emitLocal(method: string, params: JsonObject, sessionId?: string): void {
    const event = { cursor: ++this.eventSequence, sessionId, method, params }
    for (const listener of this.listeners) listener(event)
  }

  onEvent(listener: (event: BrowserProtocolEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Hears, once per command that got no answer before its time ran out, why the browser says it didn't: asked of the
   * Mako Browser extension only then, never on the way to an answer. Only a connection to the extension sets it.
   */
  onStall(listener: (stall: BrowserStall) => void): void {
    this.stallListener = listener
  }

  private diagnoseStall(method: string, sessionId: string | undefined, sentAt: number): void {
    const listener = this.stallListener
    if (!listener || method === STALL_DIAGNOSIS) return
    const waitedMs = Date.now() - sentAt
    void this.send(STALL_DIAGNOSIS, { sentAt, method }, AbortSignal.timeout(5_000), sessionId).then(
      (answer) => {
        const read = StallAnswerSchema.safeParse(answer)
        listener(read.success ? { method, sessionId, waitedMs, answer: read.data } : { method, sessionId, waitedMs, unanswered: "its answer wasn't a diagnosis" })
      },
      (error: Error) => listener({ method, sessionId, waitedMs, unanswered: error.message })
    )
  }

  onClose(listener: () => void): () => void {
    this.closedListeners.add(listener)
    return () => {
      this.closedListeners.delete(listener)
    }
  }

  send(
    method: string,
    params: JsonObject,
    signal: AbortSignal,
    sessionId?: string,
    guard?: DispatchGuard
  ): Promise<JsonObject> {
    // A viewer may hold the pointer. Check the actual destination after that wait.
    const dispatch = () => this.dispatch(method, params, signal, sessionId, guard?.sent)
    const ready = () => {
      try {
        const checking = guard?.check()
        return checking ? checking.then(dispatch) : dispatch()
      } catch (error) {
        return Promise.reject(error)
      }
    }
    const gate = method === "Input.dispatchMouseEvent" && sessionId !== undefined ? this.inputGates.get(sessionId) : undefined
    const point = gate ? mousePointSchema.safeParse(params) : undefined
    if (gate && point?.success) {
      let wait: Promise<void> | void
      try {
        wait = gate(point.data)
      } catch {
        wait = undefined
      }
      if (wait) return wait.catch(() => {}).then(ready)
    }
    return ready()
  }

  private dispatch(
    method: string,
    params: JsonObject,
    signal: AbortSignal,
    sessionId?: string,
    sent?: () => void
  ): Promise<JsonObject> {
    if (signal.aborted || this.socket.readyState !== this.socket.OPEN)
      return Promise.reject(
        new BrowserFault({
          code: signal.aborted ? "cancelled" : "disconnected",
          message: "Browser request was not dispatched.",
          outcome: "not-dispatched",
        })
      )
    const dispatchedAt = performance.now()
    const sentAt = Date.now()
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      const finish = (error: BrowserFault | null, result: JsonObject = {}) => {
        if (!this.pending.delete(id)) return
        clearTimeout(timer)
        signal.removeEventListener("abort", abort)
        if (error) reject(error)
        else {
          resolve(result)
        }
      }
      const abort = () => {
        finish(
          new BrowserFault({
            code: "cancelled",
            message:
              `Browser request ${method} cancelled after dispatch. Its outcome is unknown; observe before retrying.`,
            outcome: "unknown",
          })
        )
        // Its caller's time ran out, not the person's cancel: why is asked once.
        if (signal.reason instanceof DOMException && signal.reason.name === "TimeoutError") this.diagnoseStall(method, sessionId, sentAt)
      }
      const timer = setTimeout(() => {
        finish(
          new BrowserFault({
            code: "timed-out",
            message:
              `Browser request ${method} timed out after dispatch. Its outcome is unknown; observe before retrying.`,
            outcome: "unknown",
          })
        )
        this.diagnoseStall(method, sessionId, sentAt)
      }, 30_000)
      this.pending.set(id, { finish })
      signal.addEventListener("abort", abort, { once: true })
      this.socket.send(
        JSON.stringify({ id, method, params, sessionId }),
        (error) => {
          if (error)
            finish(
              new BrowserFault({
                code: "disconnected",
                message: "Browser transport failed during dispatch.",
                outcome: "unknown",
              })
            )
        }
      )
      sent?.()
      // Cursor events describe dispatched input, not UI completion. A modal
      // may delay the CDP reply until the agent answers it.
      const point =
        method === "Input.dispatchMouseEvent"
          ? mousePointSchema.safeParse(params)
          : undefined
      if (point?.success)
        for (const listener of this.inputListeners) {
          try {
            listener({
              sessionId,
              dispatchedAt,
              x: point.data.x,
              y: point.data.y,
              pressed: params.type === "mousePressed",
            })
          } catch {
            /* Media feedback cannot change the outcome of delivered input. */
          }
        }

    })
  }

  close(): void {
    this.socket.terminate()
  }
}
