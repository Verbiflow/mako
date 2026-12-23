import { randomBytes, randomUUID } from "node:crypto"
import { z } from "zod"
import { Payload, problemType, type ClientSessionOverSockets, type MediaWatch, type Problem } from "@mako/protocol"
import { callDigest, type CarriedAuth } from "@mako/protocol/device-trust"
import { decodeControlVideo, encodeControlVideo, encodeControlVideoBatch, type ControlVideoBatch } from "@mako/control-runtime/preview-contracts"
import { gatewayHostCalls, type GatewayCallLog } from "../contracts/gateway-host-calls.js"
import { decodeRuntimeValue } from "../contracts/runtime-value.js"
import {
  SCREEN_VIEW_ACTION,
  SCREEN_VIEW_THREAD,
  ScreenInputBatchSchema,
  ScreenViewNativeAnswerSchema,
  ScreenViewSourceSchema,
  screenViewDigestParts,
  type ScreenInputEvent,
  type ScreenViewSource,
  type ScreenViewWatch,
} from "../contracts/screen-view.js"
import { hostClient } from "../base/host-client.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { nativeCandidates, nativeScreensLoader, type NativeFrame, type NativeScreens, type NativeScreenViewer } from "../base/screen-native.js"
import type { MethodTable } from "../base/methods.js"
import type { PermissionTrust } from "./device-permissions.js"

const DeviceIdSchema = z.string().min(1).max(200)
const SessionIdSchema = z.string().uuid()
const KeySchema = z.string().uuid()

/** A window that hasn't read for this long has gone: it closed, or stopped showing the screen. */
const VIEWER_MS = 3_000
/** At most this many of this Mac's windows watch one device's screen. */
const VIEWERS = 4
/** At most this many windows' input keys are kept; the oldest goes first, and its window asks for another. */
const KEYS = 64
/** A window's unread packets past this many bytes are dropped, and it starts again from a fresh picture. */
const QUEUE_BYTES = 4 * 1024 * 1024
/** A read waits at most this long for a packet. */
const READ_MS = 1_000
/** What arrived is acked this soon, or at once past this many bytes, so the device paces itself to what arrives. */
const ACK_MS = 20
const ACK_BYTES = 64 * 1024
/** A watch that ended for a reason the device may soon not have (no direct route yet) is opened again after this, doubling to the most. */
const RETRY_MS = 250
const RETRY_MOST_MS = 5_000
/** A native view that shows no picture this long after the device answers gives way to the stream through the link. */
const NATIVE_FIRST_MS = 4_000

type Box = { width: number; height: number }

interface Viewer {
  box?: Box
  readAt: number
  queue: Uint8Array[]
  bytes: number
  keyed: boolean
  reset?: boolean
  waiting?: () => void
}

interface Screen {
  key: string
  device: string
  source: ScreenViewSource
  /** The watch's session: what its input calls name. */
  session: string
  viewers: Map<string, Viewer>
  watch?: Watch
  opening?: Promise<void>
  retry?: NodeJS.Timeout
  retries: number
  /** Why the device refused the last watch, for the window to say; cleared once a watch is open. */
  refused?: string
  sweep?: NodeJS.Timeout
  /** A native view didn't show here: this screen's watches use the stream through the link until no window shows it. */
  nativeOff?: boolean
}

interface Watch {
  media: MediaWatch
  askedBox: string
  received: number
  acked: number
  acking?: NodeJS.Timeout
  /** mako-screen's viewer, when this watch offered to take the screen over UDP: its frames come from it, not the stream. */
  native?: { viewer: NativeScreenViewer; answered: boolean; shown: boolean; box?: Box; first?: NodeJS.Timeout }
}

/** The watch a native viewer is made for, filled in once it opens: the viewer exists first, to offer its key. */
interface WatchHolder {
  watch?: Watch
}

export interface DeviceScreensOptions {
  /** The session to the account as this device, which reaches another device directly where it can. */
  session(): Promise<Pick<ClientSessionOverSockets, "watchRuntime">>
  /** A request signed for `device` by this desktop's key (`DeviceTrustHost.callerAuth`); none while signed out. */
  sign(device: string, call: { thread: string; action: string; digest: string }): Promise<CarriedAuth | undefined>
  /** A watch's input, sent once to the device's host as this desktop (`mako:screen-input`). */
  input(device: string, session: string, events: readonly ScreenInputEvent[]): Promise<void>
  /** mako-screen, to take a screen straight over UDP where both devices have it; none where it isn't built. */
  native?: () => NativeScreens | undefined
}

/**
 * The screens of the account's other devices this Mac's windows show (`contracts/screen-view.ts`): one watch per
 * device and source however many windows show it, opened while one reads and closed once none has for a few seconds.
 * Each window reads its own queue, and one that falls behind starts again from a fresh picture without slowing the
 * others. A watch the link ended is opened again, since a direct route can come back.
 */
export class DeviceScreens {
  readonly #options: DeviceScreensOptions
  readonly #screens = new Map<string, Screen>()
  /** Each window's key to its screen's input (`open`), by the screen it drives. */
  readonly #keys = new Map<string, string>()
  #closed = false

  constructor(options: DeviceScreensOptions) {
    this.#options = options
  }

  /** What `viewer` was sent since it last read, under the key its window opened with (`open`), waiting a moment for a packet when there's none yet. */
  async read(device: string, source: ScreenViewSource, key: string, viewer: string, box?: Box): Promise<ControlVideoBatch> {
    this.#keyed(device, source, key)
    const screen = this.#screen(device, source)
    if (screen.refused) {
      const why = screen.refused
      // Read again, it's asked again: the person may have paired the computers meanwhile.
      screen.refused = undefined
      this.#open(screen)
      throw new Error(why)
    }
    const watching = this.#viewer(screen, viewer, box)
    if (!watching) throw new Error(`At most ${VIEWERS} windows show one device's screen`)
    if (!watching.queue.length && !watching.reset) {
      watching.waiting?.()
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, READ_MS)
        function done() {
          clearTimeout(timer)
          if (watching?.waiting === done) watching.waiting = undefined
          resolve()
        }
        watching.waiting = done
      })
    }
    const packets = watching.queue
    watching.queue = []
    watching.bytes = 0
    const reset = watching.reset
    watching.reset = false
    return { live: Boolean(screen.watch), ...(reset && { reset: true }), packets }
  }

  /**
   * A key for a window to show and drive a screen. Asking for it is the call that says who is asking (`peerMatters`):
   * the reads and input that name it then go many times a second without asking again.
   */
  open(device: string, source: ScreenViewSource): string {
    const key = randomUUID()
    this.#keys.set(key, screenKey(device, source))
    if (this.#keys.size > KEYS) this.#keys.delete(this.#keys.keys().next().value!)
    return key
  }

  #keyed(device: string, source: ScreenViewSource, key: string): void {
    if (this.#keys.get(key) !== screenKey(device, source)) throw new Error("This window opens that screen again")
  }

  /** A window's input on the screen it shows, under the key it opened (`open`), sent to the device as part of that screen's watch. */
  async input(device: string, source: ScreenViewSource, key: string, events: readonly ScreenInputEvent[]): Promise<void> {
    this.#keyed(device, source, key)
    const screen = this.#screens.get(screenKey(device, source))
    if (!screen?.watch) throw new Error("The screen isn't showing yet")
    const native = screen.watch.native
    if (native?.answered) return native.viewer.input(events)
    await this.#options.input(device, screen.session, events)
  }

  /** A window stopped showing the screen. */
  leave(device: string, source: ScreenViewSource, viewer: string): void {
    const screen = this.#screens.get(screenKey(device, source))
    if (screen) this.#leave(screen, viewer)
  }

  close(): void {
    this.#closed = true
    for (const screen of this.#screens.values()) this.#stop(screen)
    this.#screens.clear()
  }

  #screen(device: string, source: ScreenViewSource): Screen {
    const key = screenKey(device, source)
    let screen = this.#screens.get(key)
    if (!screen) {
      screen = { key, device, source, session: randomUUID(), viewers: new Map(), retries: 0 }
      this.#screens.set(key, screen)
    }
    return screen
  }

  #viewer(screen: Screen, id: string, asked?: Box): Viewer | undefined {
    let viewer = screen.viewers.get(id)
    if (!viewer) {
      if (screen.viewers.size >= VIEWERS) return undefined
      viewer = { readAt: Date.now(), queue: [], bytes: 0, keyed: false }
      screen.viewers.set(id, viewer)
      this.#sweep(screen)
      // The watch already open is past its key frame: the device sends one again for the new window.
      this.#update(screen)
    }
    viewer.readAt = Date.now()
    const box = asked && asked.width >= 16 && asked.height >= 16
      ? { width: Math.min(8192, Math.round(asked.width)), height: Math.min(8192, Math.round(asked.height)) }
      : undefined
    if (box?.width !== viewer.box?.width || box?.height !== viewer.box?.height) {
      viewer.box = box
      this.#update(screen)
    }
    this.#open(screen)
    return viewer
  }

  #leave(screen: Screen, id: string): void {
    const viewer = screen.viewers.get(id)
    if (!viewer) return
    screen.viewers.delete(id)
    viewer.waiting?.()
    if (!screen.viewers.size) {
      this.#stop(screen)
      this.#screens.delete(screen.key)
    } else this.#update(screen)
  }

  #sweep(screen: Screen): void {
    if (screen.sweep) return
    screen.sweep = setInterval(() => {
      for (const [id, viewer] of screen.viewers)
        if (Date.now() - viewer.readAt > VIEWER_MS) this.#leave(screen, id)
    }, 1_000)
    screen.sweep.unref()
  }

  /** The largest box any window draws: the device encodes no more pixels than that. */
  #box(screen: Screen): Box | undefined {
    let width = 0, height = 0
    for (const viewer of screen.viewers.values()) {
      if (!viewer.box) return undefined
      width = Math.max(width, viewer.box.width)
      height = Math.max(height, viewer.box.height)
    }
    return width && height ? { width, height } : undefined
  }

  /** The device hears the windows' combined box, and sends a fresh picture. */
  #update(screen: Screen): void {
    const watch = screen.watch
    if (!watch) return
    const box = this.#box(screen)
    watch.askedBox = JSON.stringify(box ?? null)
    const native = watch.native
    if (native) {
      if (!native.answered) return
      // A new size starts with a key frame; the same size asks for one.
      if (box && (box.width !== native.box?.width || box.height !== native.box?.height)) native.viewer.resize(box.width, box.height)
      else native.viewer.keyFrame()
      native.box = box
      return
    }
    watch.media.update(Payload.of({ kind: "screen-view", session: screen.session, source: screen.source, ...(box && { box }), proof: null }))
  }

  #open(screen: Screen): void {
    if (this.#closed || screen.watch || screen.opening || screen.retry || !screen.viewers.size) return
    screen.opening = this.#watch(screen).catch((error: Error) => this.#lost(screen, error.message)).finally(() => {
      screen.opening = undefined
    })
  }

  async #watch(screen: Screen): Promise<void> {
    // Each watch is a new session, signed for this device: a proof opens one watch.
    screen.session = randomUUID()
    const holder: WatchHolder = {}
    const viewer = this.#nativeViewer(screen, holder)
    const offer = viewer && { key: viewer.key, candidates: nativeCandidates(viewer.port) }
    const native = offer?.candidates.length ? offer : undefined
    if (viewer && !native) viewer.close()
    try {
      const proof = await this.#options.sign(screen.device, {
        thread: SCREEN_VIEW_THREAD,
        action: SCREEN_VIEW_ACTION,
        digest: await callDigest(screenViewDigestParts({ session: screen.session, source: screen.source, ...(native && { native }) })),
      })
      if (!proof) throw new Error("Sign in to Mako to see your other devices")
      if (this.#screens.get(screen.key) !== screen || !screen.viewers.size) return viewer?.close()
      const box = this.#box(screen)
      const request: ScreenViewWatch = { kind: "screen-view", session: screen.session, source: screen.source, ...(box && { box }), ...(native && { native }), proof }
      const stream = `sv${randomBytes(12).toString("base64url")}`
      const { watchRuntime } = await this.#options.session()
      if (!watchRuntime) throw new Error("This Mako can't watch another device's screen")
      const media = watchRuntime({ runtimeId: `d-${screen.device}`, stream, request: Payload.of(request) })
      holder.watch = { media, askedBox: JSON.stringify(box ?? null), received: 0, acked: 0, ...(native && viewer && { native: { viewer, answered: false, shown: false, ...(box && { box }) } }) }
    } catch (error) {
      viewer?.close()
      throw error
    }
    const watch = holder.watch
    screen.watch = watch
    for (const viewer of screen.viewers.values()) viewer.keyed = false
    void this.#pump(screen, watch)
  }

  async #pump(screen: Screen, watch: Watch): Promise<void> {
    try {
      for (;;) {
        const delivery = await watch.media.next()
        if (screen.watch !== watch) return
        if (delivery.kind === "ended") return this.#ended(screen, watch, delivery.problem)
        if (!watch.received && !watch.native) {
          screen.retries = 0
          hostLog("device-screens", "a device's screen is showing", { device: screen.device })
        }
        watch.received += delivery.data.byteLength
        if (!this.#answered(screen, watch, delivery.data)) this.#deliver(screen, delivery.data)
        this.#ack(watch)
      }
    } catch (error) {
      if (screen.watch === watch) this.#ended(screen, watch, undefined, error instanceof Error ? error.message : String(error))
    }
  }

  #deliver(screen: Screen, data: Uint8Array, known?: "key" | "delta"): void {
    let kind: "key" | "delta" | "poster"
    try {
      kind = known ?? decodeControlVideo(data).kind
    } catch {
      return hostWarn("device-screens", "dropped a video packet it couldn't read", { device: screen.device, bytes: data.byteLength })
    }
    let behind = false
    for (const viewer of screen.viewers.values()) {
      if (kind === "delta" && !viewer.keyed) continue
      if (viewer.bytes + data.byteLength > QUEUE_BYTES) {
        viewer.queue = []
        viewer.bytes = 0
        viewer.keyed = false
        if (kind !== "key") {
          behind = true
          continue
        }
      }
      viewer.queue.push(data)
      viewer.bytes += data.byteLength
      if (kind === "key") viewer.keyed = true
      viewer.waiting?.()
    }
    if (behind) this.#update(screen)
  }

  /**
   * mako-screen's viewer for a watch, unless this host or this screen can't use it. Its frames and its end reach the
   * watch it's made for, once that watch is open (`holder`).
   */
  #nativeViewer(screen: Screen, holder: WatchHolder): NativeScreenViewer | undefined {
    if (screen.nativeOff) return undefined
    const native = this.#options.native?.()
    if (!native) return undefined
    try {
      return native.viewer(
        (frame) => {
          if (holder.watch && screen.watch === holder.watch) this.#nativeFrame(screen, holder.watch, frame)
        },
        (why) => {
          if (holder.watch && screen.watch === holder.watch) this.#ended(screen, holder.watch, undefined, why)
        },
      )
    } catch (error) {
      hostWarn("device-screens", "mako-screen couldn't open a viewer", { error: error instanceof Error ? error.message : String(error) })
      return undefined
    }
  }

  /**
   * The stream's first packet, when the watch offered mako-screen: the device's answer, after which the frames come over
   * UDP. A device without it streams as before, and the watch drops its viewer.
   */
  #answered(screen: Screen, watch: Watch, data: Uint8Array): boolean {
    const native = watch.native
    if (!native || native.answered) return Boolean(native)
    let answer
    try {
      answer = data[0] === 0x7b ? ScreenViewNativeAnswerSchema.safeParse(JSON.parse(new TextDecoder().decode(data))) : undefined
    } catch {
      answer = undefined
    }
    if (!answer?.success) {
      native.viewer.close()
      watch.native = undefined
      screen.retries = 0
      hostLog("device-screens", "a device's screen is showing", { device: screen.device })
      return false
    }
    try {
      native.viewer.connect({ key: answer.data.key, candidates: answer.data.candidates, ...(native.box && { width: native.box.width, height: native.box.height }) })
    } catch (error) {
      this.#nativeFailed(screen, watch, error instanceof Error ? error.message : String(error))
      return true
    }
    native.answered = true
    native.first = setTimeout(() => this.#nativeFailed(screen, watch, "no picture arrived"), NATIVE_FIRST_MS)
    native.first.unref()
    return true
  }

  #nativeFrame(screen: Screen, watch: Watch, frame: NativeFrame): void {
    const native = watch.native
    const size = native?.viewer.size
    if (!native || !size) return
    if (!native.shown) {
      native.shown = true
      clearTimeout(native.first)
      screen.retries = 0
      hostLog("device-screens", "a device's screen is showing over UDP", { device: screen.device })
    }
    const common = { width: size.width, height: size.height, sequence: frame.id, capturedAt: Date.now() - (frame.ageMs ?? 0), data: frame.data }
    let packet
    try {
      packet = frame.key && frame.description
        ? encodeControlVideo({ ...common, kind: "key", description: frame.description })
        : encodeControlVideo({ ...common, kind: "delta" })
    } catch {
      return hostWarn("device-screens", "dropped a frame it couldn't pass on", { device: screen.device, bytes: frame.data.byteLength })
    }
    this.#deliver(screen, packet, frame.key && frame.description ? "key" : "delta")
  }

  /** A native view that didn't show: watched again through the link, as a device without mako-screen is. */
  #nativeFailed(screen: Screen, watch: Watch, why: string): void {
    if (screen.watch !== watch) return
    hostWarn("device-screens", "a device's screen didn't show over UDP; watching it through the link", { device: screen.device, why })
    screen.nativeOff = true
    screen.retries = 0
    this.#ended(screen, watch, undefined, why)
  }

  #ack(watch: Watch): void {
    const send = () => {
      clearTimeout(watch.acking)
      watch.acking = undefined
      watch.acked = watch.received
      watch.media.ack(watch.received)
    }
    if (watch.received - watch.acked >= ACK_BYTES) return send()
    if (watch.acking) return
    watch.acking = setTimeout(send, ACK_MS)
    watch.acking.unref()
  }

  #ended(screen: Screen, watch: Watch, problem: Problem | undefined, error?: string): void {
    this.#close(screen, watch)
    const why = problem ? `${problem.title}${problem.detail ? `: ${problem.detail}` : ""}` : (error ?? "the stream closed")
    // Refused: said to the window, which asks again only when read again.
    if (problem && problemType(problem) === "forbidden") {
      hostWarn("device-screens", "the device refused its screen", { device: screen.device, why })
      screen.refused = problem.title
      for (const viewer of screen.viewers.values()) viewer.waiting?.()
      return
    }
    this.#lost(screen, why)
  }

  /** The link or the device ended the watch: opened again shortly, the windows starting from a fresh picture. */
  #lost(screen: Screen, reason: string): void {
    if (this.#closed || this.#screens.get(screen.key) !== screen) return
    for (const viewer of screen.viewers.values()) {
      viewer.queue = []
      viewer.bytes = 0
      viewer.keyed = false
      viewer.reset = true
      viewer.waiting?.()
    }
    const wait = Math.min(RETRY_MOST_MS, RETRY_MS * 2 ** screen.retries++)
    if (screen.retries === 1 || wait === RETRY_MOST_MS) hostLog("device-screens", "a device's screen stopped; watching it again", { device: screen.device, reason, waitMs: wait })
    screen.retry = setTimeout(() => {
      screen.retry = undefined
      this.#open(screen)
    }, wait)
    screen.retry.unref()
  }

  #close(screen: Screen, watch: Watch): void {
    if (screen.watch === watch) screen.watch = undefined
    clearTimeout(watch.acking)
    clearTimeout(watch.native?.first)
    watch.native?.viewer.close()
    watch.media.close()
  }

  #stop(screen: Screen): void {
    clearTimeout(screen.retry)
    screen.retry = undefined
    clearInterval(screen.sweep)
    screen.sweep = undefined
    if (screen.watch) this.#close(screen, screen.watch)
  }
}

function screenKey(device: string, source: ScreenViewSource): string {
  return `${device}\n${JSON.stringify(source)}`
}

/** What the methods need of the account: its session, this device's id, and the calls it makes to another device. */
interface ScreenViewAccount {
  deviceId(): Promise<string | undefined>
  session(): ClientSessionOverSockets & { operationLog?: GatewayCallLog }
}

/**
 * `mako:screen-view-read`, `-input` and `-leave`: a window shows another device's screen and drives it. And
 * `mako:screen-input`, that device's side of the input: taken only from the desktop that opened the watch it names.
 */
export function declareScreenViewMethods(
  methods: MethodTable,
  account: ScreenViewAccount,
  trust: () => Pick<PermissionTrust, "callerAuth"> | undefined,
  served: { input(device: string, session: string, events: readonly ScreenInputEvent[]): Promise<void> } | undefined
): DeviceScreens {
  // One session to the account for every screen this host shows, made again if the device signs in as another.
  let held: { deviceId: string; session: ReturnType<ScreenViewAccount["session"]> } | undefined
  const session = async () => {
    const deviceId = await account.deviceId()
    if (!deviceId) throw new Error("Sign in to Mako to see your other devices")
    if (held?.deviceId !== deviceId) {
      held?.session.close()
      held = { deviceId, session: account.session() }
    }
    return held
  }
  const screens = new DeviceScreens({
    session: async () => (await session()).session,
    sign: async (device, call) => trust()?.callerAuth(device, call),
    native: nativeScreensLoader(),
    input: async (device, watch, events) => {
      const { deviceId, session: link } = await session()
      // Sent once: an input that may have landed is never sent again.
      const send = gatewayHostCalls(link, { runtimeId: `d-${device}`, actor: { kind: "client", client: "desktop", deviceId } }).call("mako:screen-input", [watch, events])
      decodeRuntimeValue(await send(1))
    },
  })
  const Source = ScreenViewSourceSchema
  methods.handle("mako:screen-view-read", async (device: string, source: ScreenViewSource, key: string, viewer: string, box?: Box | null) =>
    encodeControlVideoBatch(await screens.read(DeviceIdSchema.parse(device), Source.parse(source), KeySchema.parse(key), viewer, box ?? undefined)))
  methods.handle("mako:screen-view-open", (device: string, source: ScreenViewSource) => screens.open(DeviceIdSchema.parse(device), Source.parse(source)))
  methods.handle("mako:screen-view-input", (device: string, source: ScreenViewSource, key: string, events: ScreenInputEvent[]) =>
    screens.input(DeviceIdSchema.parse(device), Source.parse(source), KeySchema.parse(key), ScreenInputBatchSchema.parse(events)))
  methods.handle("mako:screen-view-leave", (device: string, source: ScreenViewSource, viewer: string) => screens.leave(device, Source.parse(source), viewer))
  methods.handle("mako:screen-input", (session: string, events: ScreenInputEvent[]) => {
    const caller = /^gateway:desktop:([^:]+)$/.exec(hostClient())?.[1]
    if (!caller || !served) throw new Error("Only another of your desktops sends input to this screen")
    return served.input(caller, SessionIdSchema.parse(session), ScreenInputBatchSchema.parse(events))
  })
  return screens
}
