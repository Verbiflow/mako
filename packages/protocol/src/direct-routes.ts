import { z } from "zod"
import { problem, type Operation, type Problem, type Reply } from "./envelope.js"
import type { MediaWatch } from "./media.js"
import type { EventFrame, Subscribe } from "./events.js"
import { LinkClosedError, RouteMovedError, type DiscoveryTiming, type Subscription } from "./gateway.js"
import { PONG, sendPing } from "./heartbeat.js"
import { ACTION_PATCH_LIVE_FORM, type LiveForm } from "./live-form.js"
import { encodeClientFrame } from "./wire.js"
import {
  type CarriedFrame,
  type ClientEndpoint,
  type ClientSessionOptions,
  type ClientSessionOverSockets,
  type MessageSocket,
  clientSessionOverSockets,
  streamConversation,
} from "./socket.js"

/**
 * Direct routes: a client on the same network as a device talks to the device's host straight, rather than through the
 * gateway, and goes back to the gateway the moment it can't.
 *
 * What goes direct is a device's runtime connection (`/v1/runtimes/<runtime>/clients`): its host calls, the live
 * streams of the conversations it runs (`session:<runtime>:<conversation>`) and the media watches of the device itself
 * (`watchRuntime`, a screen another desktop views), which only a direct route carries for now. The account's own
 * stream, its REST API, previews, files and a Thread's media watches stay on the gateway, which is the only place that
 * knows the account.
 *
 * - **Learning.** A client asks the device, through the gateway, how else it's reached (`DirectRoutesSchema`): a route
 *   on its local network (`lan`, its own self-signed certificate, which the asker trusts alone) and one on the person's
 *   tailnet (`tailnet`, a MagicDNS name with Tailscale's certificate). The answer came from the device over the account's
 *   own authenticated path, so nothing on the network can hand a client another route.
 * - **Credentials.** A direct connection offers the same connection token the gateway takes, as the same subprotocol,
 *   and renews it in the socket the same way; the device checks it against the account's published keys. Nothing a
 *   direct listener answers is open without one.
 * - **Choosing.** At most two passive probes race. A live path keeps serving until a challenger wins twice by a
 *   margin. Followers reattach from their cursors. Calls already sent finish on the socket that took them.
 * - **Falling back.** A direct connection that closes or goes silent ends: its subscriptions end, and their followers
 *   follow again at once, on the gateway; a call lost with it is answered unknown, as on any dropped connection, and its
 *   repeat goes through the gateway, where the device joins the run it already started (by operation ID). Routes are
 *   tried again with backoff (`DIRECT_RETRY_MS`), and at once after a wake or a network change; one that comes back
 *   takes the runtime's streams again.
 * - **Removal.** A device removed from the account (`device-removed` on the account's stream) is never reached directly
 *   again: its direct connection ends at once and its calls go to the gateway, which refuses them (`removed`).
 * - **Numbering.** A direct stream numbers its updates from `DIRECT_SEQ_BASE` up, far above any number a gateway gives
 *   (which counts from the clock), so a follower moving between the two never takes one's number for the other's. It
 *   keeps its place on each (`StreamCursor.places`) and resumes the one it moves to from its place there, where that
 *   route still keeps what came after (`LINGER_MS` after it left): what it heard meanwhile on the other comes again, and
 *   is dropped by its revision. A host on the gateway with no place there asks the device for its direct tail through
 *   the gateway instead (`mako:direct-tail`). Where neither keeps it, the follower reads the conversation again, once.
 *   One numbering across routes is the end state, which would make both needless.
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

/** The opener offers a credential. Check the advertised origin before even asking for that credential. */
function eligible({ kind, url, cert }: DirectRoute): boolean {
  if (!URL.canParse(url)) return false
  const { origin, protocol, hostname, port } = new URL(url)
  // Exact origin equality excludes userinfo, paths and alternate spellings of IP addresses.
  if (protocol !== "wss:" || origin !== url) return false
  if (kind === "tailnet") {
    return cert === undefined && port === "47443" && /^[a-z0-9-]{1,63}\.[a-z0-9-]{1,63}\.ts\.net$/.test(hostname)
  }
  // A local listener always pins its own certificate, including on loopback.
  return kind === "lan" && Boolean(cert?.trim()) && Number(port) > 0 &&
    /^(?:10\.\d+|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+$|^127\.0\.0\.1$/.test(hostname)
}

/** The newest form a host reads from another over a direct route, and relays to its windows. */
export const DIRECT_LIVE_FORM: LiveForm = ACTION_PATCH_LIVE_FORM

/** A direct stream's first number is above this: far above any gateway's, which count from the clock in ms. */
export const DIRECT_SEQ_BASE = 2 ** 52

/** The route a stream's number is from: a direct route numbers from `DIRECT_SEQ_BASE` up, the gateway below it. */
export type StreamRoute = "direct" | "gateway"
export function routeOf(seq: number): StreamRoute {
  return seq > DIRECT_SEQ_BASE ? "direct" : "gateway"
}

/**
 * Where a follower is on each route of a conversation's stream, which number it apart: the last it applied from each.
 * A follower moving to the other route resumes from its place there (`resumeOn`) rather than reading everything again.
 */
export type StreamPlaces = Partial<Record<StreamRoute, number>>

/**
 * What to subscribe after on `route`: `after` where it's that route's number, else the follower's place there; `after`
 * as it is where it has none, which the route answers with `reread`.
 */
export function resumeOn(after: number, route: StreamRoute, places: StreamPlaces | undefined): number {
  if (after === 0 || routeOf(after) === route) return after
  return places?.[route] ?? after
}

/** Keep the full client message within the 4 MiB accepted by installed direct listeners. */
export const DIRECT_FRAME_BYTES = 4 * 1024 * 1024

/** A route that doesn't open and answer a ping in this long isn't taken. */
export const DIRECT_PROBE_MS = 2_500
/** Give a nearby listener time to answer without making a second connection on every healthy LAN. */
const HEAD_START_MS = 100
/** After a route failed, or none answered, it's tried again after each of these in turn, the last repeating. */
export const DIRECT_RETRY_MS = [2_000, 10_000, 30_000, 60_000, 300_000] as const
/** A device with no direct route (an older build, or none on this network) is asked again this often. */
export const DIRECT_RELEARN_MS = 10 * 60_000
/**
 * A direct connection that lasted less than this before it closed counts as a failure, so a flaky one backs off: where
 * the gateway answers right after, so this computer's network kept up through it.
 */
export const DIRECT_STABLE_MS = 30_000

/** Which way a device's runtime is reached now, and why not directly where it isn't. */
export type DirectRouteState =
  | { via: "direct"; kind: DirectRouteKind; since: number }
  | { via: "gateway"; why: "asking" | "none" | "unreachable" | "preferred" | "removed"; retryAt?: number; failures: number }

/** Local evidence from this particular passive lookup, never part of the device advertisement. */
export type RouteDiscovery = DirectRoutes & DiscoveryTiming

export type DirectRoutingOptions = {
  /** A project peer can measure discovery for other callers but cannot use the relay. */
  directOnly?: boolean
  /**
   * Asks the device, through the gateway, how else it's reached: undefined when it says nothing of it (a build from
   * before direct routes), and a throw when it couldn't be asked (the gateway or the device didn't answer), which says
   * nothing of its routes.
   */
  learn(runtimeId: string): Promise<RouteDiscovery | undefined>
  /** Whether this client can use a route: a browser can't trust a device's own certificate, so it takes only `tailnet`. */
  usable(route: DirectRoute): boolean
  /** Check the signal after shared credential or module loads, before constructing the socket. */
  open(route: DirectRoute, endpoint: ClientEndpoint, signal: AbortSignal): MessageSocket | Promise<MessageSocket>
  /** The direct sessions' own: their heartbeat, their token's renewal in the socket. */
  session?: Pick<ClientSessionOptions, "heartbeatMs" | "credential" | "silentMs" | "quietMs" | "quietCheckMs" | "quietProbeMs">
  /** Told each time a runtime's route changes, for the log and Diagnostics. */
  changed?(runtimeId: string, state: DirectRouteState): void
  /** Told of each frame a direct connection carries (`ClientSessionOptions.carried`). The gateway's session says its own. */
  carried?(runtimeId: string, kind: DirectRouteKind, frame: CarriedFrame): void
  now?: () => number
  probeMs?: number
  retryMs?: readonly number[]
}

export type DirectRoutedSession = ClientSessionOverSockets & {
  /** For a request that must never enter the gateway queue, even on loss after selection. */
  callDirect: ClientSessionOverSockets["call"]
  /** How a device's runtime is reached now. */
  routeOf(runtimeId: string): DirectRouteState | undefined
  /**
   * The route a device's runtime is reached on directly now, for what goes beside its calls on a socket of its own (a
   * port tunnel, `port-tunnel.ts`); undefined while it's reached through the gateway. Asking starts finding its routes.
   */
  directRoute(runtimeId: string): DirectRoute | undefined
  /**
   * The device was removed from the account: its direct connection ends now, its live streams follow again through the
   * gateway, and it's never reached directly again, though its tokens may still be good for minutes.
   */
  removed(runtimeId: string): void
}

/** One sign-in owns discovery and removal. Lanes still own their sockets, streams, queues and probe results. */
export class DirectRouteGroup {
  readonly #sessions = new Set<DirectRoutedSession>()
  readonly #removed = new Set<string>()
  readonly #asking = new Map<string, Promise<RouteDiscovery | undefined>>()

  connect(gateway: ClientSessionOverSockets, options: DirectRoutingOptions): DirectRoutedSession {
    const session = directRoutedSession(gateway, {
      ...options,
      changed: (runtimeId, state) => {
        // Initial tombstones precede the session being returned to its caller.
        if (this.#sessions.has(session)) options.changed?.(runtimeId, state)
      },
      learn: (runtimeId) => {
        const pending = this.#asking.get(runtimeId)
        if (pending) return pending
        const answer = options.learn(runtimeId).finally(() => {
          if (this.#asking.get(runtimeId) === answer) this.#asking.delete(runtimeId)
        })
        this.#asking.set(runtimeId, answer)
        return answer
      },
    })
    for (const runtimeId of this.#removed) session.removed(runtimeId)
    this.#sessions.add(session)
    return {
      ...session,
      removed: runtimeId => this.removed(runtimeId),
      close: () => {
        this.#sessions.delete(session)
        session.close()
      },
    }
  }

  /** Looking for a selected route must not start a race in every session. */
  selected(runtimeId: string): DirectRoutedSession | undefined {
    for (const session of this.#sessions) if (session.routeOf(runtimeId)?.via === "direct") return session
  }

  /** A tunnel may initiate one discovery if no lane has ever asked for this device. */
  route(runtimeId: string): DirectRoute | undefined {
    const selected = this.selected(runtimeId)
    if (selected) return selected.directRoute(runtimeId)
    let first: DirectRoutedSession | undefined
    for (const session of this.#sessions) {
      if (session.routeOf(runtimeId)) return
      first ??= session
    }
    return first?.directRoute(runtimeId)
  }

  hasRemoved(runtimeId: string): boolean {
    return this.#removed.has(runtimeId)
  }

  removed(runtimeId: string): void {
    if (this.#removed.has(runtimeId)) return
    this.#removed.add(runtimeId)
    for (const session of this.#sessions) session.removed(runtimeId)
  }
}

/** One subscription as the routed session handed it out, and which session carries it now. */
/** `moved`: ended by a route move, which its follower isn't to count as a failure (`RouteMovedError`). */
type Routed = { stream: string; direct?: Direct; inner: Subscription; moved?: boolean }

type Direct = ClientSessionOverSockets & {
  key: symbol
  route: DirectRoute
  users: number
  state: Extract<DirectRouteState, { via: "direct" }>
}

type Probe = { route: DirectRoute; socket?: MessageSocket; sampleAgain?: boolean }

/** Ignore small changes on nearby links and proportional jitter on slower ones. */
function faster(candidate: number, current: number): boolean {
  return candidate >= 0 && current - candidate >= Math.max(8, current * 0.2)
}

type Device = {
  runtimeId: string
  state: DirectRouteState
  session?: Direct
  /** Only while the original socket still carries calls. */
  draining?: Direct
  /** One lookup and its probes per runtime, cancelled together on removal or close. */
  pending?: AbortController
  timer: ReturnType<typeof setTimeout> | undefined
  /** Stops waiting to hear the gateway again: a lookup that couldn't be made, as the network was down, waits for it. */
  relink?: () => void
  failures: number
  /** Each young end of its direct connection, so the gateway heard after one counts for that one however late it comes. */
  drops: number
  routed: Map<string, Routed>
  closed: boolean
  /**
   * Its own media was asked for, which only a direct route carries: any route that answers is taken, however the
   * gateway compares, and kept while one of its watches is open. Cleared when the last watch closes.
   */
  media: { asked: boolean; open: number }
}

function fitsDirect(operation: Operation): boolean {
  const length = operation.input.text.length
  if (length >= DIRECT_FRAME_BYTES) return false
  // A UTF-16 unit needs at most three UTF-8 bytes. The bounded ASCII envelope fields fit in
  // 2 KiB apart from the operation name. Only a borderline call needs its exact wire size.
  if (length * 3 + operation.op.length + 2048 <= DIRECT_FRAME_BYTES) return true
  return new TextEncoder().encode(encodeClientFrame({ type: "call", operation })).length <= DIRECT_FRAME_BYTES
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
  const retryMs = options.retryMs ?? DIRECT_RETRY_MS
  const devices = new Map<string, Device>()
  const sticky = new Map<string, symbol | "gateway">()
  let closed = false

  const set = (device: Device, state: DirectRouteState) => {
    device.state = state
    options.changed?.(device.runtimeId, state)
  }

  const schedule = (device: Device, ms: number, run: () => void) => {
    clearTimeout(device.timer)
    device.timer = setTimeout(run, ms)
    device.timer.unref?.()
  }

  const release = (device: Device, direct: Direct) => {
    direct.users -= 1
    if (direct.users || device.draining !== direct) return
    device.draining = undefined
    direct.close()
  }

  const unsubscribe = (device: Device, routed: Routed) => {
    if (device.routed.get(routed.stream) !== routed) return
    device.routed.delete(routed.stream)
    routed.inner.close()
    if (routed.direct) release(device, routed.direct)
  }

  /** Followers reattach with their last applied cursor. A draining socket keeps only calls. */
  /** The session that carries `stream` now: the device's direct route it's subscribed on, else the gateway. */
  const carrying = (stream: string): ClientSessionOverSockets => {
    const conversation = streamConversation(stream)
    return (conversation && devices.get(conversation.runtimeId)?.routed.get(stream)?.direct) ?? gateway
  }

  const moveStreams = (device: Device) => {
    for (const routed of device.routed.values()) {
      if (routed.direct === device.session) continue
      routed.moved = true
      unsubscribe(device, routed)
    }
  }

  const disconnect = (device: Device) => {
    clearTimeout(device.timer)
    device.relink?.()
    device.relink = undefined
    device.pending?.abort()
    device.pending = undefined
    const { session, draining } = device
    device.session = undefined
    device.draining = undefined
    session?.close()
    draining?.close()
  }

  /** Tried again after the wait its failures say, counted from when it went down (`from`). */
  const retry = (device: Device, why: "none" | "unreachable", from = now()) => {
    const wait = why === "none" ? DIRECT_RELEARN_MS : retryMs[Math.min(Math.max(device.failures, 1) - 1, retryMs.length - 1)]!
    set(device, { via: "gateway", why, retryAt: from + wait, failures: device.failures })
    if (!device.closed && !closed) schedule(device, Math.max(0, from + wait - now()), () => void reach(device))
  }

  /**
   * A connection that ended young is the route's failure only where this computer's network kept up through it: the
   * gateway is heard on a connection that was open (`heard`), so the route failed on its own and backs off. Not heard is
   * a cut or a stall of the network both go over, which says nothing of the route: it's tried again at the step it was
   * on. Asked before the followers move, so a connection they open on the gateway doesn't answer for the old ones.
   * Heard after its step ran out and the route was tried again, as on a slow link, it still counts, for the next step;
   * only another young end since leaves it to that one's verdict.
   */
  const judge = (device: Device) => {
    const drop = ++device.drops
    const judged = device.state
    const from = now()
    void gateway.heard?.(DIRECT_PROBE_MS).then((heard) => {
      if (!heard || device.drops !== drop || device.closed || closed) return
      device.failures += 1
      if (device.state === judged && !device.pending && !device.session) retry(device, "unreachable", from)
    })
  }

  /**
   * A lookup that couldn't be made, as through a cut or a stall, says nothing of the device's routes: not tried after
   * `DIRECT_RELEARN_MS` as a device that says it has none. Where the gateway is heard right after, the device or its link
   * didn't answer: it counts against the route, tried again on the backoff. Where it isn't, this computer's network is
   * down or stalled, which says nothing of the route either: it waits, with nothing scheduled and nothing counted, until
   * the gateway is heard again (`onHeard`), and asks then.
   */
  const unasked = (device: Device) => {
    const from = now()
    set(device, { via: "gateway", why: "unreachable", failures: device.failures })
    const judged = device.state
    void (gateway.heard?.(DIRECT_PROBE_MS) ?? Promise.resolve(true)).then((heard) => {
      if (device.state !== judged || device.pending || device.session || device.closed || closed) return
      if (heard || !gateway.onHeard) {
        if (heard) device.failures += 1
        return retry(device, "unreachable", from)
      }
      device.relink?.()
      device.relink = gateway.onHeard(() => {
        device.relink?.()
        device.relink = undefined
        if (device.state === judged) void reach(device)
      })
    })
  }

  const down = (device: Device, why: "none" | "unreachable", stableFor?: number) => {
    disconnect(device)
    const young = stableFor !== undefined && stableFor < DIRECT_STABLE_MS
    // A connection that lasted counts as a success: the next failure starts the backoff over.
    if (stableFor !== undefined && !young) device.failures = 0
    if (!young) device.failures += 1
    retry(device, why)
    if (young) judge(device)
    moveStreams(device)
  }

  const select = (device: Device, next?: Direct) => {
    const previous = device.session
    device.session = next
    if (previous?.users) device.draining = previous
    else previous?.close()
    if (!next) device.failures = 0
    set(device, next?.state ?? { via: "gateway", why: "preferred", failures: 0 })
    moveStreams(device)
  }

  const reach = async (device: Device, directMs?: number) => {
    if (device.pending || device.closed || closed) return
    const pending = new AbortController()
    device.pending = pending
    clearTimeout(device.timer)
    device.relink?.()
    device.relink = undefined
    if (device.state.via === "gateway") set(device, { ...device.state, why: device.state.why === "none" ? "none" : "asking" })
    const asked = await options.learn(device.runtimeId).then((said) => ({ said }), () => undefined)
    if (pending.signal.aborted) return
    const said = asked?.said
    const gatewayMs = options.directOnly ? undefined : said?.gatewayMs
    if (directMs !== undefined) {
      device.pending = undefined
      if (said?.runtimeId === device.runtimeId && gatewayMs !== undefined && faster(gatewayMs, directMs) && !device.media.asked) select(device)
      return
    }
    if (!asked) {
      device.pending = undefined
      return unasked(device)
    }
    const routes = (said?.runtimeId === device.runtimeId ? said.routes : []).filter((route) => eligible(route) && options.usable(route))
    // Try one of each kind before a second interface on the same network.
    const preferred = DIRECT_ROUTE_KINDS.map((kind) => routes.find((route) => route.kind === kind))
    const order: DirectRoute[] = []
    for (const route of [...preferred, ...routes]) {
      if (route && !order.some((other) => other.url === route.url)) order.push(route)
    }
    const active = new Set<Probe>()
    // Calls take a direct route only where it's faster; a device's own media has no other way.
    let incumbent = device.media.asked ? undefined : gatewayMs
    let answered = false
    const next = () => {
      if (pending.signal.aborted) return
      clearTimeout(device.timer)
      const route = order.shift()
      if (!route) {
        if (active.size) return
        device.pending = undefined
        if (device.session) return
        if (answered) select(device)
        else down(device, routes.length ? "unreachable" : "none")
        return
      }
      const attempt: Probe = { route }
      active.add(attempt)
      if (active.size < 2 && order.length) schedule(device, HEAD_START_MS, next)
      void probe(attempt, device.runtimeId, options, pending.signal, () => incumbent, (socket, ping) => {
        active.delete(attempt)
        if (!socket) return next()
        answered = true
        if (incumbent !== undefined && !faster(ping, incumbent)) {
          socket.close(1000, "done")
          return next()
        }
        clearTimeout(device.timer)
        order.length = 0
        const [other] = active
        if (route.kind === "tailnet" && faster(0, ping) && other?.route.kind === "lan" && other.socket) {
          // A ping outstanding through setup can include server startup. Keep the original deadline.
          other.sampleAgain = other.socket.readyState === 1
          incumbent = ping
        } else {
          device.pending = undefined
          active.clear()
          pending.abort()
        }
        up(device, route, socket, ping)
      })
    }
    next()
  }

  const up = (device: Device, route: DirectRoute, first: MessageSocket, initialMs: number) => {
    const since = now()
    let handed: MessageSocket | undefined = first
    const lost = () => {
      if (device.draining === session) {
        device.draining = undefined
        session.close()
        return
      }
      if (device.session !== session) return
      if (!device.draining) return down(device, "unreachable", now() - since)
      // The LAN dropped while the authenticated tailnet socket was still in use.
      device.session = device.draining
      device.draining = undefined
      session.close()
      set(device, device.session.state)
      moveStreams(device)
    }
    const connected = clientSessionOverSockets(() => {
      // A replacement socket must qualify in its own race.
      if (!handed) throw new Error("The direct route is down")
      handed = undefined
      return first
    }, {
      ...options.session,
      ...(options.carried && { carried: (_endpoint, frame) => options.carried?.(device.runtimeId, route.kind, frame) }),
      onDrop: lost,
      // A credential refusal must go back through the gateway even if an older route is still busy.
      onClosing: () => {
        if (device.session === session || device.draining === session) down(device, "unreachable", now() - since)
      },
    })
    const session: Direct = {
      ...connected,
      key: Symbol(),
      route,
      state: { via: "direct", kind: route.kind, since },
      users: 0,
      wake(_onPong, answerMs) {
        // Only confirm a slowdown on wake. A healthy wake costs its ordinary single ping.
        connected.wake((firstMs) => {
          if (device.session !== session || device.draining || device.pending || !faster(initialMs, firstMs)) return
          connected.wake((secondMs) => {
            if (device.session === session && !device.draining && faster(initialMs, secondMs))
              void reach(device, Math.min(firstMs, secondMs))
          })
        }, answerMs)
      },
      close() {
        // The session only takes the probed socket on its first call or subscription.
        handed?.close(1000, "done")
        connected.close()
      },
    }
    // Watched from the probe on, whether or not the session has used it yet.
    first.addEventListener("close", lost)
    first.addEventListener("error", lost)
    select(device, session)
  }

  const stop = (device: Device) => {
    device.closed = true
    disconnect(device)
  }

  const deviceOf = (runtimeId: string, removed = false): Device => {
    let device = devices.get(runtimeId)
    if (device) return device
    device = { runtimeId, state: { via: "gateway", why: "asking", failures: 0 }, timer: undefined, failures: 0, drops: 0, routed: new Map(), closed: false, media: { asked: false, open: 0 } }
    devices.set(runtimeId, device)
    if (!removed) void reach(device)
    return device
  }

  const dispatch = async (operation: Operation, signal: AbortSignal | undefined, only: boolean): Promise<Reply> => {
    if (operation.target.kind !== "runtime") {
      if (only) throw new LinkClosedError()
      return gateway.call(operation, signal)
    }
    const device = only ? devices.get(operation.target.runtimeId) : deviceOf(operation.target.runtimeId)
    if (!device || (only && (closed || device.closed))) throw new LinkClosedError()
    const previous = sticky.get(operation.id)
    // Retain only a key per operation. A closed session and its sockets must be collectable.
    let direct = device.session
    if (previous !== undefined && previous !== direct?.key) {
      direct = previous === device.draining?.key ? device.draining : undefined
    }
    // Choose before dispatch. A close after sending cannot tell us whether the operation ran.
    if (direct && !fitsDirect(operation)) direct = undefined
    if (only && !direct) throw new LinkClosedError()
    sticky.delete(operation.id)
    sticky.set(operation.id, direct?.key ?? "gateway")
    if (sticky.size > STICKY_MOST) sticky.delete(sticky.keys().next().value!)
    if (!direct) return gateway.call(operation, signal)
    direct.users += 1
    try {
      return await direct.call(operation, signal)
    } finally {
      release(device, direct)
    }
  }

  return {
    call: (operation, signal) => dispatch(operation, signal, options.directOnly === true),
    callDirect: (operation, signal) => dispatch(operation, signal, true),
    subscribe(request: Subscribe, places?: StreamPlaces): Subscription {
      const conversation = streamConversation(request.stream)
      if (!conversation) return gateway.subscribe(request)
      const device = deviceOf(conversation.runtimeId)
      const direct = device.session
      // A stream asked for again replaces its last subscription, on whichever session that was.
      const previous = device.routed.get(request.stream)
      if (previous) unsubscribe(device, previous)
      // Moved from the other route, it resumes this one from where it was on it, as that route numbers it.
      const after = resumeOn(request.after, direct ? "direct" : "gateway", places)
      const routed: Routed = { stream: request.stream, direct, inner: (direct ?? gateway).subscribe({ ...request, after }) }
      if (direct) direct.users += 1
      device.routed.set(request.stream, routed)
      return {
        async next(timeoutMs) {
          // Its route moved: whatever ended it there, its follower follows again on the new one.
          const moved = () => routed.moved === true && !closed
          let frame: EventFrame
          try {
            frame = await routed.inner.next(timeoutMs)
          } catch (error) {
            if (moved()) throw new RouteMovedError()
            throw error
          }
          // Closing an inbox still permits queued frames. Only the current subscription may deliver them.
          if (closed || device.routed.get(request.stream) !== routed) throw moved() ? new RouteMovedError() : new LinkClosedError()
          return frame
        },
        close: () => unsubscribe(device, routed),
      }
    },
    watch: (request) => gateway.watch(request),
    watchRuntime(request) {
      const device = deviceOf(request.runtimeId)
      const direct = device.session
      device.media.asked = true
      // The gateway relays media only for a Thread's runtime, so a device's own stream needs its direct route. One the
      // gateway outran, or one not heard of when last asked, is looked for again now, to be taken whatever its speed; one
      // that didn't answer is tried on its schedule.
      if (!direct?.watchRuntime) {
        if (device.state.via === "gateway" && (device.state.why === "preferred" || device.state.why === "none")) void reach(device)
        return endedWatch(problem("unavailable", "This device isn't reachable directly from here yet", crypto.randomUUID(), "not-applied", { status: 503 }))
      }
      direct.users += 1
      device.media.open += 1
      const inner: MediaWatch = direct.watchRuntime(request)
      let held = true
      const letGo = () => {
        if (!held) return
        held = false
        device.media.open -= 1
        if (!device.media.open) device.media.asked = false
        release(device, direct)
      }
      return {
        async next(timeoutMs) {
          const delivery = await inner.next(timeoutMs).catch((error: Error) => {
            letGo()
            throw error
          })
          if (delivery.kind === "ended") letGo()
          return delivery
        },
        update: (asked) => inner.update(asked),
        ack: (received) => inner.ack(received),
        close: () => {
          inner.close()
          letGo()
        },
      }
    },
    ssh: (request) => gateway.ssh(request),
    probe(stream, answerMs) {
      carrying(stream).probe(stream, answerMs)
    },
    heardOn(stream, heard) {
      return carrying(stream).heardOn?.(stream, heard) ?? (() => {})
    },
    wake(_onPong, answerMs) {
      gateway.wake(undefined, answerMs)
      for (const device of devices.values()) {
        device.draining?.wake(undefined, answerMs)
        if (device.session) device.session.wake(undefined, answerMs)
        // A wake or a network change may have brought a route back, or taken it away: ask again now.
        else if (!device.draining) {
          device.failures = 0
          void reach(device)
        }
      }
    },
    close() {
      closed = true
      for (const device of devices.values()) stop(device)
      gateway.close()
    },
    routeOf(runtimeId) {
      return devices.get(runtimeId)?.state
    },
    directRoute(runtimeId) {
      return closed ? undefined : deviceOf(runtimeId).session?.route
    },
    removed(runtimeId) {
      // Held closed, so a later call or stream for it never asks it for routes again.
      const device = deviceOf(runtimeId, true)
      stop(device)
      set(device, { via: "gateway", why: "removed", failures: device.failures })
      moveStreams(device)
    },
  }
}

/** Only a pong on the authenticated socket qualifies. Its deadline includes waiting for open() itself. */
/** A watch that ends before it starts, saying why. */
function endedWatch(why: Problem): MediaWatch {
  let told = false
  return {
    async next() {
      if (told) throw new LinkClosedError()
      told = true
      return { kind: "ended", problem: why }
    },
    update() {},
    ack() {},
    close() {
      told = true
    },
  }
}

async function probe(
  attempt: Probe,
  runtimeId: string,
  options: DirectRoutingOptions,
  signal: AbortSignal,
  incumbent: () => number | undefined,
  answer: (socket: MessageSocket | undefined, ping: number) => void
) {
  // A single probe can time out while its siblings still need the same credentials.
  const opening = new AbortController()
  const now = options.now ?? Date.now
  let settled = false
  const discard = () => {
    try {
      attempt.socket?.close(1000, "done")
    } catch {
      // A socket that never opened may already be gone.
    }
  }
  const finish = (winner?: MessageSocket, ping = Infinity) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    signal.removeEventListener("abort", fail)
    if (!winner) {
      opening.abort()
      discard()
    }
    if (!signal.aborted) answer(winner, ping)
  }
  const fail = () => finish()
  const timer = setTimeout(fail, options.probeMs ?? DIRECT_PROBE_MS)
  timer.unref?.()
  signal.addEventListener("abort", fail, { once: true })
  try {
    attempt.socket = await options.open(attempt.route, { kind: "runtime", runtimeId }, opening.signal)
  } catch {
    return fail()
  }
  const socket = attempt.socket
  // Closing a connecting socket can emit an error, even if it arrived after cancellation.
  socket.addEventListener("error", fail)
  if (settled) return discard()
  socket.addEventListener("close", fail)
  let sent: number | undefined
  let first: number | undefined
  const ping = () => {
    if (settled) return
    try {
      sent = now()
      sendPing(socket)
    } catch {
      fail()
    }
  }
  socket.addEventListener("message", (event) => {
    if (settled || event.data !== PONG || sent === undefined) return
    const elapsed = now() - sent
    const current = incumbent()
    if (first !== undefined) return finish(socket, Math.max(first, elapsed))
    if (attempt.sampleAgain) attempt.sampleAgain = false
    else {
      if (current === undefined || !faster(elapsed, current)) return finish(socket, elapsed)
      first = elapsed
    }
    ping()
  })
  if (socket.readyState === 1) ping()
  else if (socket.readyState === 0) socket.addEventListener("open", ping)
  else fail()
}
