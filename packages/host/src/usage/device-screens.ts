import { randomBytes, randomUUID } from "node:crypto"
import { z } from "zod"
import { Payload, problemType, type ClientSessionOverSockets, type MediaWatch, type Problem } from "@mako/protocol"
import { callDigest, type CarriedAuth } from "@mako/protocol/device-trust"
import { decodeControlVideo, encodeControlVideoBatch, type ControlVideoBatch } from "@mako/control-runtime/preview-contracts"
import { gatewayHostCalls, type GatewayCallLog } from "../contracts/gateway-host-calls.js"
import { decodeRuntimeValue } from "../contracts/runtime-value.js"
import {
  SCREEN_VIEW_ACTION,
  SCREEN_VIEW_THREAD,
  ScreenInputBatchSchema,
  ScreenViewSourceSchema,
  screenViewDigestParts,
  type ScreenInputEvent,
  type ScreenViewSource,
  type ScreenViewWatch,
} from "../contracts/screen-view.js"
import { hostClient } from "../base/host-client.js"
import { hostLog, hostWarn } from "../base/host-log.js"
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
  watch?: { media: MediaWatch; askedBox: string; received: number; acked: number; acking?: NodeJS.Timeout }
  opening?: Promise<void>
  retry?: NodeJS.Timeout
  retries: number
  /** Why the device refused the last watch, for the window to say; cleared once a watch is open. */
  refused?: string
  sweep?: NodeJS.Timeout
}

export interface DeviceScreensOptions {
  /** The session to the account as this device, which reaches another device directly where it can. */
  session(): Promise<Pick<ClientSessionOverSockets, "watchRuntime">>
  /** A request signed for `device` by this desktop's key (`DeviceTrustHost.callerAuth`); none while signed out. */
  sign(device: string, call: { thread: string; action: string; digest: string }): Promise<CarriedAuth | undefined>
  /** A watch's input, sent once to the device's host as this desktop (`mako:screen-input`). */
  input(device: string, session: string, events: readonly ScreenInputEvent[]): Promise<void>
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
    const proof = await this.#options.sign(screen.device, {
      thread: SCREEN_VIEW_THREAD,
      action: SCREEN_VIEW_ACTION,
      digest: await callDigest(screenViewDigestParts({ session: screen.session, source: screen.source })),
    })
    if (!proof) throw new Error("Sign in to Mako to see your other devices")
    if (this.#screens.get(screen.key) !== screen || !screen.viewers.size) return
    const box = this.#box(screen)
    const request: ScreenViewWatch = { kind: "screen-view", session: screen.session, source: screen.source, ...(box && { box }), proof }
    const stream = `sv${randomBytes(12).toString("base64url")}`
    const { watchRuntime } = await this.#options.session()
    if (!watchRuntime) throw new Error("This Mako can't watch another device's screen")
    const media = watchRuntime({ runtimeId: `d-${screen.device}`, stream, request: Payload.of(request) })
    const watch = { media, askedBox: JSON.stringify(box ?? null), received: 0, acked: 0 }
    screen.watch = watch
    for (const viewer of screen.viewers.values()) viewer.keyed = false
    void this.#pump(screen, watch)
  }

  async #pump(screen: Screen, watch: NonNullable<Screen["watch"]>): Promise<void> {
    try {
      for (;;) {
        const delivery = await watch.media.next()
        if (screen.watch !== watch) return
        if (delivery.kind === "ended") return this.#ended(screen, watch, delivery.problem)
        if (!watch.received) {
          screen.retries = 0
          hostLog("device-screens", "a device's screen is showing", { device: screen.device })
        }
        watch.received += delivery.data.byteLength
        this.#deliver(screen, delivery.data)
        this.#ack(watch)
      }
    } catch (error) {
      if (screen.watch === watch) this.#ended(screen, watch, undefined, error instanceof Error ? error.message : String(error))
    }
  }

  #deliver(screen: Screen, data: Uint8Array): void {
    let kind: "key" | "delta" | "poster"
    try {
      kind = decodeControlVideo(data).kind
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

  #ack(watch: NonNullable<Screen["watch"]>): void {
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

  #ended(screen: Screen, watch: NonNullable<Screen["watch"]>, problem: Problem | undefined, error?: string): void {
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

  #close(screen: Screen, watch: NonNullable<Screen["watch"]>): void {
    if (screen.watch === watch) screen.watch = undefined
    clearTimeout(watch.acking)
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
