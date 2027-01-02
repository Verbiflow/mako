import type { BrowserReader } from "@mako/host/contracts/reader-permission"
import { peerReads, type PeerScope } from "@mako/host/contracts/direct-peer"
import type { JsonValue } from "@mako/host/contracts/json"
import { z } from "zod"
import { PROJECTLESS_READER } from "@mako/protocol/borrow"
import { watchSocket } from "./probe"
import { answered, CLOUD, unanswered } from "./reach"
import { LIVE_FORM, clientEndpointPath, clientSessionOverSockets, problemType, renewAtMs, subprotocols, type ClientEndpoint, type ConnectionCredential, type MessageSocket } from "@mako/protocol"
import { directRoutedSession, type DirectRoute, type DirectRoutedSession } from "@mako/protocol/direct-routes"

/** Who this browser is signed in as, as the gateway says it with each connection token. */
export interface WebAccount {
  id: string
  name: string
  email: string
  image: string | null
  entitlements: string[]
}

/**
 * A connection token for this browser, traded for its sign-in: good for a few minutes, renewed in each socket before
 * it runs out. The browser's device is its sign-in's own (`deviceId`), so signing out anywhere removes it.
 */
export interface WebConnection {
  token: string
  /** When it runs out, in milliseconds since 1970. */
  expiresAt: number
  deviceId: string
  account: WebAccount
  /**
   * The Mako cloud's own address, as the gateway says it of itself: where a machine joins the account
   * (`mako-host join --cloud`). The page's origin isn't it where the app has a host of its own, which passes on only
   * the app's routes. Absent from a gateway before it said so.
   */
  cloud?: string
}

/** The browser's sign-in ended: signed out here or on another device, or it ran out. Sign in again. */
export class SignedOutError extends Error {
  constructor(message = "This browser isn't signed in to Mako.") {
    super(message)
    this.name = "SignedOutError"
  }
}

/**
 * What a browser's connection to `endpoint` opens, on the gateway or directly to a device: it reads the newest live form,
 * passing state (steps and app hints, `ephemeral`) and each update's owner's number (`numbered`), which either route
 * sends only to a connection that says so, and by which a follower is placed on either.
 */
export function browserEndpointPath(endpoint: ClientEndpoint): string {
  return clientEndpointPath(endpoint, LIVE_FORM, { ephemeral: true, numbered: true })
}

/**
 * A gateway's refusal, as its problem document says it, with the correlation ID its logs carry. `problem`: the document
 * itself, for a refusal that carries more than words (a return's 409 carries the return's record).
 */
export class GatewayError extends Error {
  readonly status: number
  readonly correlationId: string | undefined
  readonly problem: JsonValue | undefined

  constructor(status: number, message: string, correlationId: string | undefined, problem?: JsonValue) {
    super(message)
    this.name = "GatewayError"
    this.status = status
    this.correlationId = correlationId
    this.problem = problem
  }
}

/** The browser's lines about its calls and what they carry out: the console, where a person debugging the web looks first. */
export const CONSOLE_LOG = {
  warn: (message: string, fields: LogFields) => console.warn(`[mako] ${message}`, fields),
  info: (message: string, fields: LogFields) => console.info(`[mako] ${message}`, fields),
}
type LogFields = Record<string, string | number | boolean | undefined>

export const CORRELATION_HEADER = "x-mako-correlation-id"
/** Where this browser keeps the plans of archives it runs (`archive.ts`), by account: read at start to settle one left. */
export const ARCHIVE_PLANS = "mako:web:archive:"
/** Where this browser keeps the messages whose files are still on their way (`held-messages.ts`), by account. */
export const HELD_MESSAGES = "mako:web:held:"
/** How long a read that met no answer at all waits before it's asked once more. */
const READ_RETRY_MS = 300
/** Every connection pings this often; one silent for two pings and ten seconds is ended and opened again. */
const HEARTBEAT_MS = 20_000
/** How long the sockets files are sent over stay open with nothing on them. */
const UPLOADS_REST_MS = 30_000

/**
 * One browser's reach into its account through the gateway at its own origin: a token supply shared by every socket
 * and request, a client session over WebSockets (one per Thread, runtime or the account), and the account's REST API.
 * A browser can negotiate a scoped data channel for a device's active reader. Its initial page still uses the gateway.
 * Where page policy permits, a computer on the person's tailnet is reached directly (`@mako/protocol/direct-routes`): its calls and
 * live streams go to it straight, by its tailnet name and Tailscale's certificate, under the same token, and through
 * the gateway again the moment that stops working. A device's local-network route isn't one a browser can take: its
 * certificate is the device's own, which no browser trusts, and the page's origin is https, so a plain one is blocked.
 */
export class Gateway {
  readonly origin: string
  readonly session: DirectRoutedSession
  readonly #readers = new Map<string, PeerScope>()
  readonly #connect: () => Promise<WebConnection>
  #ended = false
  #current: { connection: WebConnection; renewAt: number } | undefined
  #asking: Promise<WebConnection> | undefined
  readonly #signedOut = new Set<() => void>()
  readonly #reach: () => DirectRoutedSession
  #uploads: DirectRoutedSession | undefined
  #uploadsRest: ReturnType<typeof setTimeout> | undefined

  /** `direct: false`: every call goes through the gateway, never a device's direct route. */
  constructor(options: {
    origin: string
    connect: () => Promise<WebConnection>
    direct?: boolean
    pairedReader?(scope: PeerScope): BrowserReader | undefined
    identityChanged?(): void
  }) {
    this.origin = options.origin
    let identity: Pick<WebConnection, "account" | "deviceId" | "cloud"> | undefined
    this.#connect = async () => {
      const connection = await options.connect()
      if (this.#ended) throw new SignedOutError()
      // A queued write or a retry after a 401 belongs to the page's original account and enrollment.
      if (identity && (connection.account.id !== identity.account.id || connection.deviceId !== identity.deviceId || connection.cloud !== identity.cloud)) {
        options.identityChanged?.()
        throw new SignedOutError()
      }
      identity ??= { account: connection.account, deviceId: connection.deviceId, cloud: connection.cloud }
      this.#current = { connection, renewAt: renewAtMs(connection.token, connection.expiresAt) }
      return connection
    }
    const credential: ConnectionCredential = {
      token: async () => (await this.connection()).token,
      renewInMs: () => (this.#current ? this.#current.renewAt - Date.now() : 0),
    }
    const reach = (reads = false) => {
      const gateway = clientSessionOverSockets((endpoint) => this.#open(endpoint), {
        heartbeatMs: HEARTBEAT_MS,
        credential,
        onClosing: (_endpoint, problem) => {
          // Removed or signed out: every socket of this browser is refused from now, so the app shows sign-in.
          if (problemType(problem) === "forbidden") this.#endSignIn()
          else this.#current = undefined
        },
      })
      return directRoutedSession(gateway, {
        // Read with the host calls it makes, once a device is first called, not with the list.
        learn: async (runtimeId) => (await import("@mako/host/contracts/direct-routes")).askDirectRoutes(gateway, runtimeId, { kind: "client", client: "web", deviceId: (await this.connection()).deviceId }),
        peer: (runtimeId) => {
          const scope = reads && options.direct !== false && this.#readers.get(runtimeId)
          if (!scope || !globalThis.RTCPeerConnection) return
          const reader = options.pairedReader?.(scope)
          if (!reader || reader.revoked.aborted || Date.now() >= reader.permission.expiresAt) return
          return {
            kind: "webrtc",
            watches: (conversation) => scope.conversation === conversation,
            call: (operation) => peerReads(scope, operation),
            open: async (signal) => (await import("./direct-peer")).openPeer(this, scope, reader, signal),
          }
        },
        usable: (route) => options.direct !== false && route.kind === "tailnet",
        open: (route, endpoint, signal) => this.#openDirect(route, endpoint, signal),
        session: { heartbeatMs: HEARTBEAT_MS, credential },
        changed: (runtimeId, state) => CONSOLE_LOG.info("a device is reached another way", { runtime: runtimeId, via: state.via, ...(state.via === "direct" ? { kind: state.kind } : { why: state.why }) }),
      })
    }
    this.session = reach(true)
    this.#reach = reach
  }

  /** Release the old owner's reader before attaching to a new generation. */
  readPeer(scope: PeerScope): () => void {
    this.#readers.set(scope.runtimeId, scope)
    this.session.refresh(scope.runtimeId)
    return () => {
      if (this.#readers.get(scope.runtimeId) !== scope) return
      this.#readers.delete(scope.runtimeId)
      this.session.refresh(scope.runtimeId)
    }
  }

  /**
   * A second reach into the account, for files on their way to a computer (`held-files.ts`): over sockets of its own, so
   * a message, a keystroke's answer or a live update never waits behind a video's pieces. Opened by the first piece,
   * and closed once nothing is being sent.
   */
  get uploads(): DirectRoutedSession {
    if (this.#ended) throw new SignedOutError()
    clearTimeout(this.#uploadsRest)
    return (this.#uploads ??= this.#reach())
  }

  /** Nothing is being sent: the files' own sockets close, unless another file is picked within `UPLOADS_REST_MS`. */
  restUploads(): void {
    clearTimeout(this.#uploadsRest)
    this.#uploadsRest = setTimeout(() => {
      this.#uploads?.close()
      this.#uploads = undefined
    }, UPLOADS_REST_MS)
  }

  /** The token held now, if it's still good: never asks for one. */
  held(): string | undefined {
    const held = this.#current
    return held && held.renewAt > Date.now() ? held.connection.token : undefined
  }

  /** A token good for a minute at least: the one held, or a new one, one ask at a time. */
  async connection(): Promise<WebConnection> {
    if (this.#ended) throw new SignedOutError()
    const held = this.#current
    if (held && held.renewAt > Date.now()) return held.connection
    this.#asking ??= this.#connect()
      .catch((error) => {
        if (error instanceof SignedOutError) this.#endSignIn()
        throw error
      })
      .finally(() => {
        this.#asking = undefined
      })
    return this.#asking
  }

  /** Told once this browser's sign-in ends, whichever request found it. */
  onSignedOut(listener: () => void): () => void {
    this.#signedOut.add(listener)
    return () => this.#signedOut.delete(listener)
  }

  /**
   * One request to the account's API, as this browser's device: JSON in and out, a refusal thrown as the gateway's own
   * sentence with its correlation ID. A token refused as run out is renewed and the request asked once more. The answer
   * is JSON not yet read as anything: each caller parses it with the schema of the route it asked. `correlationId`: the
   * one to send it under, for a caller that keeps it (a continue's Diagnostics); else a fresh one.
   */
  rest<Body>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: Body, options: { correlationId?: string; authorize?: (account: string, device: string) => boolean } = {}): Promise<JsonValue | undefined> {
    return this.#rest(method, path, body, { network: false, renewed: false, authorize: options.authorize }, options.correlationId ?? crypto.randomUUID())
  }

  /**
   * One try of a request. Its two second chances are separate: a read the network failed is asked once more, and a
   * token refused as run out is renewed once, whichever came first.
   */
  async #rest<Body>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body: Body | undefined, tried: { network: boolean; renewed: boolean; authorize?: (account: string, device: string) => boolean }, correlationId: string): Promise<JsonValue | undefined> {
    const connection = await this.connection()
    if (tried.authorize && !tried.authorize(connection.account.id, connection.deviceId)) throw new Error("The sign-in changed.")
    const { token } = connection
    const headers = new Headers({ authorization: `Bearer ${token}`, [CORRELATION_HEADER]: correlationId })
    // This build reads a borrower in no project (a cloud Thread in no repository): the broker leaves none out of its answers.
    if (path.startsWith("/v1/borrow/")) headers.set(PROJECTLESS_READER.header, PROJECTLESS_READER.value)
    const init: RequestInit = { method, headers }
    if (body !== undefined) {
      headers.set("content-type", "application/json")
      init.body = JSON.stringify(body)
    }
    let response: Response
    try {
      response = await fetch(new URL(path, this.origin), init)
    } catch (error) {
      // Nothing came back: the network, not the gateway. A read is asked once more (a phone's first request after a
      // while idle often meets a connection the radio dropped); a change never is, since it may have landed.
      if (method === "GET" && !tried.network) {
        await new Promise((resolve) => setTimeout(resolve, READ_RETRY_MS))
        return this.#rest(method, path, body, { ...tried, network: true }, correlationId)
      }
      unanswered(CLOUD, { outcome: "network", correlationId, message: error instanceof Error ? error.message : String(error) })
      throw error
    }
    // Any answer is Mako Cloud answering; a 5xx of its own is it failing to.
    if (response.status >= 500) unanswered(CLOUD, { outcome: String(response.status), correlationId, message: `The gateway answered ${response.status}` })
    else answered(CLOUD)
    if (response.status === 401 && !tried.renewed) {
      this.#current = undefined
      return this.#rest(method, path, body, { ...tried, renewed: true }, correlationId)
    }
    if (!response.ok) throw await refusal(response, correlationId)
    if (response.status === 204) return undefined
    const answer: JsonValue = await response.json()
    return answer
  }

  /**
   * After a sleep or a network change: sockets that went quiet end now rather than whenever TCP notices, and one that
   * doesn't answer its ping within `answerMs` (three seconds unless given) is replaced.
   */
  wake(answerMs?: number): void {
    this.session.wake(undefined, answerMs)
    this.#uploads?.wake(undefined, answerMs)
  }

  close(): void {
    this.#ended = true
    this.#current = undefined
    this.#readers.clear()
    this.session.close()
    clearTimeout(this.#uploadsRest)
    this.#uploads?.close()
  }

  async #open(endpoint: ClientEndpoint): Promise<MessageSocket> {
    const { token } = await this.connection()
    const path = browserEndpointPath(endpoint)
    const socket = new WebSocket(new URL(path, this.origin.replace(/^http/, "ws")), subprotocols(token))
    socket.binaryType = "arraybuffer"
    watchSocket(path, socket)
    return socket
  }

  /** A connection straight to a device on the person's tailnet, offering the same token as the gateway's. */
  async #openDirect(route: DirectRoute, endpoint: ClientEndpoint, signal: AbortSignal): Promise<MessageSocket> {
    const { token } = await this.connection()
    signal.throwIfAborted()
    const path = browserEndpointPath(endpoint)
    const socket = new WebSocket(new URL(path, route.url), subprotocols(token))
    socket.binaryType = "arraybuffer"
    watchSocket(path, socket)
    return socket
  }

  #endSignIn(): void {
    if (this.#ended) return
    this.close()
    for (const listener of this.#signedOut) listener()
  }
}

/** What a problem document says in words; anything else in it is the refusal's own (`GatewayError.problem`). */
const ProblemWordsSchema = z.object({ title: z.string().optional(), detail: z.string().optional() })

/** A gateway's problem document as an error a person can read, keeping its correlation ID. */
async function refusal(response: Response, sent: string): Promise<GatewayError> {
  const correlationId = response.headers.get(CORRELATION_HEADER) ?? sent
  const body: JsonValue | undefined = await response.json().catch(() => undefined)
  const problem = ProblemWordsSchema.safeParse(body).data
  const title = problem?.title ?? `The gateway answered ${response.status}`
  const detail = problem?.detail ? `: ${problem.detail}` : ""
  return new GatewayError(response.status, `${title}${detail}`, correlationId, body)
}
