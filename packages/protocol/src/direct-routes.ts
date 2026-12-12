import { z } from "zod"
import type { Operation, Reply } from "./envelope.js"
import type { Subscribe } from "./events.js"
import type { Subscription } from "./gateway.js"
import { PING, PONG } from "./heartbeat.js"
import type { MediaWatch, MediaWatchRequest } from "./media.js"
import {
  type ClientEndpoint,
  type ClientSessionOptions,
  type ClientSessionOverSockets,
  type MessageSocket,
  clientSessionOverSockets,
  streamConversation,
} from "./socket.js"
import type { SshOpenRequest, SshStream } from "./ssh.js"

/**
 * Direct routes: a client on the same network as a device talks to the device's host straight, rather than through the
 * gateway, and goes back to the gateway the moment it can't.
 *
 * What goes direct is a device's runtime connection (`/v1/runtimes/<runtime>/clients`): its host calls and the live
 * streams of the conversations it runs (`session:<runtime>:<conversation>`). The account's own stream, its REST API,
 * previews, files and media watches stay on the gateway, which is the only place that knows the account.
 *
 * - **Learning.** A client asks the device, through the gateway, how else it's reached (`DirectRoutesSchema`): a route
 *   on its local network (`lan`, its own self-signed certificate, which the asker trusts alone) and one on the person's
 *   tailnet (`tailnet`, a MagicDNS name with Tailscale's certificate). The answer came from the device over the account's
 *   own authenticated path, so nothing on the network can hand a client another route.
 * - **Credentials.** A direct connection offers the same connection token the gateway takes, as the same subprotocol,
 *   and renews it in the socket the same way; the device checks it against the account's published keys. Nothing a
 *   direct listener answers is open without one.
 * - **Choosing.** Each route is tried in turn (`lan` first), opened and pinged; one that answers within
 *   `DIRECT_PROBE_MS` carries the runtime's calls and live streams from then on.
 * - **Falling back.** A direct connection that closes or goes silent ends: its subscriptions end, and their followers
 *   follow again at once, on the gateway; a call lost with it is answered unknown, as on any dropped connection, and its
 *   repeat goes through the gateway, where the device joins the run it already started (by operation ID). Routes are
 *   tried again with backoff (`DIRECT_RETRY_MS`), and at once after a wake or a network change; one that comes back
 *   takes the runtime's streams again.
 * - **Removal.** A device removed from the account (`device-removed` on the account's stream) is never reached directly
 *   again: its direct connection ends at once and its calls go to the gateway, which refuses them (`removed`).
 * - **Numbering.** A direct stream numbers its updates from `DIRECT_SEQ_BASE` up, far above any number a gateway gives
 *   (which counts from the clock), so a follower moving between the two never takes one's number for the other's: it
 *   reads the conversation again, once, rather than skip or repeat an update.
 */

/** How a device is reached directly: on its local network, or on the person's tailnet. */
export const DIRECT_ROUTE_KINDS = ["lan", "tailnet"] as const
export const DirectRouteKindSchema = z.enum(DIRECT_ROUTE_KINDS)
export type DirectRouteKind = z.infer<typeof DirectRouteKindSchema>

export const DirectRouteSchema = z.lazy(() => z.object({
  kind: DirectRouteKindSchema,
  /** A `wss:` origin. */
  url: z.string().max(300).regex(/^wss:\/\/[^/?#\s]+$/),
  /**
   * A `lan` route's certificate, PEM: the device's own, self-signed, which a client trusts on this route and nowhere
   * else. A `tailnet` route has none: its certificate is a public one for its MagicDNS name.
   */
  cert: z.string().max(4_096).optional(),
}))
export type DirectRoute = z.infer<typeof DirectRouteSchema>

/**
 * What a device says of how it's reached directly. Each route is read on its own, so a kind a newer host adds is passed
 * over rather than failing the whole answer.
 */
export const DirectRoutesSchema = z.lazy(() => z.object({
  runtimeId: z.string().min(1).max(200),
  routes: z.array(z.unknown()).max(16).transform((routes) => routes.flatMap((route) => {
    const read = DirectRouteSchema.safeParse(route)
    return read.success ? [read.data] : []
  })),
}))
export type DirectRoutes = z.infer<typeof DirectRoutesSchema>

/** A direct stream's first number is above this: far above any gateway's, which count from the clock in ms. */
export const DIRECT_SEQ_BASE = 2 ** 52

/** A route that doesn't open and answer a ping in this long isn't taken. */
export const DIRECT_PROBE_MS = 2_500
/** After a route failed, or none answered, it's tried again after each of these in turn, the last repeating. */
export const DIRECT_RETRY_MS = [2_000, 10_000, 30_000, 60_000, 300_000] as const
/** A device with no direct route (an older build, or none on this network) is asked again this often. */
export const DIRECT_RELEARN_MS = 10 * 60_000
/** A direct connection that lasted less than this before it closed counts as a failure, so a flaky one backs off. */
export const DIRECT_STABLE_MS = 30_000

/** Which way a device's runtime is reached now, and why not directly where it isn't. */
export type DirectRouteState =
  | { via: "direct"; kind: DirectRouteKind; since: number }
  | { via: "gateway"; why: "asking" | "none" | "unreachable" | "removed"; retryAt?: number; failures: number }

export type DirectRoutingOptions = {
  /** Asks the device, through the gateway, how else it's reached; undefined or a throw when it says nothing. */
  learn(runtimeId: string): Promise<DirectRoutes | undefined>
  /** Whether this client can use a route: a browser can't trust a device's own certificate, so it takes only `tailnet`. */
  usable(route: DirectRoute): boolean
  /** Opens a connection to `endpoint` on `route`, offering the connection's token as the gateway's does. */
  open(route: DirectRoute, endpoint: ClientEndpoint): MessageSocket | Promise<MessageSocket>
  /** The direct sessions' own: their heartbeat, their token's renewal in the socket. */
  session?: Pick<ClientSessionOptions, "heartbeatMs" | "credential" | "silentMs" | "quietMs" | "quietCheckMs" | "quietProbeMs">
  /** Told each time a runtime's route changes, for the log and Diagnostics. */
  changed?(runtimeId: string, state: DirectRouteState): void
  now?: () => number
  probeMs?: number
  retryMs?: readonly number[]
}

export type DirectRoutedSession = ClientSessionOverSockets & {
  /** How a device's runtime is reached now. */
  routeOf(runtimeId: string): DirectRouteState | undefined
  /**
   * The device was removed from the account: its direct connection ends now, its live streams follow again through the
   * gateway, and it's never reached directly again, though its tokens may still be good for minutes.
   */
  removed(runtimeId: string): void
}

/** One subscription as the routed session handed it out, and which session carries it now. */
type Routed = { stream: string; via: "direct" | "gateway"; inner: Subscription }

type Device = {
  runtimeId: string
  state: DirectRouteState
  session: ClientSessionOverSockets | undefined
  /** The ask or probe under way, so a runtime is asked one way at a time. */
  pending: boolean
  timer: ReturnType<typeof setTimeout> | undefined
  failures: number
  routed: Set<Routed>
  closed: boolean
}

/** How many operations' routes are remembered, so a call's repeat goes the way its first try did. */
const STICKY_MOST = 2_048

/**
 * A client's session that reaches each device's runtime directly where it can and through `gateway` otherwise, with the
 * gateway's own semantics either way: the same calls, replies, numbered streams and token renewal. A call's repeat
 * (the same operation ID) goes the way its first try went while that way is up, and through the gateway once it isn't,
 * where the device answers it once.
 */
export function directRoutedSession(gateway: ClientSessionOverSockets, options: DirectRoutingOptions): DirectRoutedSession {
  const now = options.now ?? Date.now
  const probeMs = options.probeMs ?? DIRECT_PROBE_MS
  const retryMs = options.retryMs ?? DIRECT_RETRY_MS
  const devices = new Map<string, Device>()
  const sticky = new Map<string, "direct" | "gateway">()
  let closed = false

  const set = (device: Device, state: DirectRouteState) => {
    device.state = state
    options.changed?.(device.runtimeId, state)
  }

  const schedule = (device: Device, ms: number) => {
    clearTimeout(device.timer)
    device.timer = setTimeout(() => void reach(device), ms)
    device.timer.unref?.()
  }

  /** Moves every subscription of `device` that isn't on its route now: it ends, and its follower follows again on the route. */
  const moveStreams = (device: Device) => {
    const via = device.state.via
    for (const routed of device.routed) {
      if (routed.via === via) continue
      device.routed.delete(routed)
      routed.inner.close()
    }
  }

  const down = (device: Device, why: "none" | "unreachable", stableFor?: number) => {
    const session = device.session
    device.session = undefined
    session?.close()
    // A connection that lasted counts as a success: the next failure starts the backoff over.
    if (stableFor !== undefined && stableFor >= DIRECT_STABLE_MS) device.failures = 0
    device.failures += 1
    const wait = why === "none" ? DIRECT_RELEARN_MS : retryMs[Math.min(device.failures - 1, retryMs.length - 1)]!
    set(device, { via: "gateway", why, retryAt: now() + wait, failures: device.failures })
    moveStreams(device)
    if (!device.closed && !closed) schedule(device, wait)
  }

  /** Asks the device how it's reached and tries each route it can use in turn; the first that answers carries it. */
  const reach = async (device: Device) => {
    if (device.pending || device.closed || closed) return
    device.pending = true
    clearTimeout(device.timer)
    try {
      if (device.state.via === "gateway") set(device, { ...device.state, why: device.state.why === "none" ? "none" : "asking" })
      const said = await options.learn(device.runtimeId).catch(() => undefined)
      const routes = (said?.runtimeId === device.runtimeId ? said.routes : []).filter((route) => options.usable(route))
      routes.sort((a, b) => DIRECT_ROUTE_KINDS.indexOf(a.kind) - DIRECT_ROUTE_KINDS.indexOf(b.kind))
      if (!routes.length) return down(device, "none")
      for (const route of routes) {
        const socket = await probe(() => options.open(route, { kind: "runtime", runtimeId: device.runtimeId }), probeMs)
        if (!socket || device.closed || closed) {
          socket?.close(1000, "done")
          continue
        }
        return up(device, route, socket)
      }
      down(device, "unreachable")
    } finally {
      device.pending = false
    }
  }

  const up = (device: Device, route: DirectRoute, first: MessageSocket) => {
    const since = now()
    let handed: MessageSocket | undefined = first
    const lost = () => {
      if (device.session === session) down(device, "unreachable", now() - since)
    }
    const session: ClientSessionOverSockets = clientSessionOverSockets(async (endpoint) => {
      // The probed socket is the session's first; a later one is opened only while the route is still the one up.
      const socket = handed ?? (device.session === session ? await options.open(route, endpoint) : undefined)
      handed = undefined
      if (!socket) throw new Error("The direct route is down")
      if (socket !== first) socket.addEventListener("close", lost)
      return socket
    }, {
      ...options.session,
      // The device said why it's closing (a token that ran out): the gateway carries on while a fresh one is fetched.
      onClosing: lost,
    })
    // Watched from the probe on, whether or not the session has used it yet.
    first.addEventListener("close", lost)
    device.session = session
    set(device, { via: "direct", kind: route.kind, since })
    moveStreams(device)
  }

  const deviceOf = (runtimeId: string): Device => {
    let device = devices.get(runtimeId)
    if (device) return device
    device = { runtimeId, state: { via: "gateway", why: "asking", failures: 0 }, session: undefined, pending: false, timer: undefined, failures: 0, routed: new Set(), closed: false }
    devices.set(runtimeId, device)
    void reach(device)
    return device
  }

  const directOf = (runtimeId: string): ClientSessionOverSockets | undefined => {
    const device = deviceOf(runtimeId)
    return device.state.via === "direct" ? device.session : undefined
  }

  const remember = (id: string, via: "direct" | "gateway") => {
    sticky.delete(id)
    sticky.set(id, via)
    if (sticky.size > STICKY_MOST) sticky.delete(sticky.keys().next().value!)
  }

  return {
    ...gateway,
    async call(operation: Operation, signal?: AbortSignal): Promise<Reply> {
      if (operation.target.kind !== "runtime") return gateway.call(operation, signal)
      const direct = directOf(operation.target.runtimeId)
      // A repeat goes the way its first try went while that way is up: the gateway answers its own repeats once, and a
      // device joins a repeat of what it ran directly. Only a direct try's repeat ever changes way, to the gateway.
      const via = direct && sticky.get(operation.id) !== "gateway" ? "direct" : "gateway"
      remember(operation.id, via)
      return via === "direct" ? direct!.call(operation, signal) : gateway.call(operation, signal)
    },
    subscribe(request: Subscribe): Subscription {
      const conversation = streamConversation(request.stream)
      if (!conversation) return gateway.subscribe(request)
      const device = deviceOf(conversation.runtimeId)
      const direct = device.state.via === "direct" ? device.session : undefined
      // A stream asked for again replaces its last subscription, on whichever session that was.
      for (const each of device.routed) {
        if (each.stream !== request.stream) continue
        device.routed.delete(each)
        each.inner.close()
      }
      const routed: Routed = { stream: request.stream, via: direct ? "direct" : "gateway", inner: (direct ?? gateway).subscribe(request) }
      device.routed.add(routed)
      return {
        next: (timeoutMs) => routed.inner.next(timeoutMs),
        close: () => {
          device.routed.delete(routed)
          routed.inner.close()
        },
      }
    },
    watch(request: MediaWatchRequest): MediaWatch {
      return gateway.watch(request)
    },
    ssh(request: SshOpenRequest): SshStream {
      return gateway.ssh(request)
    },
    probe(stream, answerMs) {
      const conversation = streamConversation(stream)
      const device = conversation && devices.get(conversation.runtimeId)
      const routed = device && [...device.routed].find((each) => each.stream === stream)
      if (routed?.via === "direct" && device?.session) device.session.probe(stream, answerMs)
      else gateway.probe(stream, answerMs)
    },
    wake() {
      gateway.wake()
      for (const device of devices.values()) {
        if (device.session) device.session.wake()
        // A wake or a network change may have brought a route back, or taken it away: ask again now.
        else {
          device.failures = 0
          void reach(device)
        }
      }
    },
    close() {
      closed = true
      for (const device of devices.values()) {
        device.closed = true
        clearTimeout(device.timer)
        device.session?.close()
      }
      gateway.close()
    },
    routeOf(runtimeId) {
      return devices.get(runtimeId)?.state
    },
    removed(runtimeId) {
      // Held closed, so a later call or stream for it never asks it for routes again.
      const device = devices.get(runtimeId) ?? { runtimeId, state: { via: "gateway", why: "removed", failures: 0 }, session: undefined, pending: false, timer: undefined, failures: 0, routed: new Set<Routed>(), closed: true }
      devices.set(runtimeId, device)
      device.closed = true
      clearTimeout(device.timer)
      const session = device.session
      device.session = undefined
      session?.close()
      set(device, { via: "gateway", why: "removed", failures: device.failures })
      moveStreams(device)
    },
  }
}

/**
 * Opens a socket and pings it: the socket once it answers within `ms` (anything heard counts), else undefined, closed.
 * A device's direct listener answers nothing before it took the token, so an answer is the device taking this client.
 */
async function probe(open: () => MessageSocket | Promise<MessageSocket>, ms: number): Promise<MessageSocket | undefined> {
  let socket: MessageSocket
  try {
    socket = await open()
  } catch {
    return undefined
  }
  return new Promise((resolve) => {
    let settled = false
    const settle = (answer: MessageSocket | undefined) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (!answer) {
        try {
          socket.close(1000, "done")
        } catch {
          // Closing one that never opened: nothing to close.
        }
      }
      resolve(answer)
    }
    const timer = setTimeout(() => settle(undefined), ms)
    timer.unref?.()
    socket.addEventListener("open", () => socket.send(PING))
    socket.addEventListener("message", (event) => {
      if (event.data === PONG) settle(socket)
    })
    socket.addEventListener("close", () => settle(undefined))
    socket.addEventListener("error", () => settle(undefined))
    if (socket.readyState === 1) socket.send(PING)
  })
}

