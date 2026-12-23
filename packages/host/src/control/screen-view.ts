import { randomUUID } from "node:crypto"
import { problem, type MediaSender, type MediaStreamId, type Payload, type RuntimeMediaHandler } from "@mako/protocol"
import { callDigest, type CarriedAuth } from "@mako/protocol/device-trust"
import { helperCapture, InputHelper } from "@mako/control-runtime/desktop"
import type { VideoSource } from "@mako/control-runtime/browser"
import {
  SCREEN_VIEW_ACTION,
  SCREEN_VIEW_THREAD,
  ScreenViewWatchSchema,
  screenViewDigestParts,
  type ScreenInputEvent,
  type ScreenViewNativeAnswer,
  type ScreenViewNativeOffer,
  type ScreenViewSource,
  type ScreenViewWatch,
} from "../contracts/screen-view.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { nativeCandidates, type NativeScreens, type NativeScreenServer, type NativeServerEvent } from "../base/screen-native.js"
import { PreviewVideo } from "./preview-video.js"
import { windowsInputBatch } from "./screen-input.js"
import type { DeviceTrustHost } from "./device-trust.js"

/** At most this many viewers watch this device's screens at once, across sources. */
const VIEWERS = 4
/** A screen is shown at up to 60 frames a second: the GPU encodes it, so the rate costs bits, not cores. */
const SCREEN_FPS = 60

export interface ScreenViewsOptions {
  /** The video helper (`mako-video`), which captures and encodes the screen; none where it isn't installed. */
  helper(): string | undefined
  /** Whether the helper here takes input (`mako-video input`): only Windows' does yet. */
  input: boolean
  /** The device's trust, which checks the viewing desktop's signed request; none until the device has signed in. */
  trust(): Pick<DeviceTrustHost, "refresh" | "check"> | undefined
  /** A test's own source for the picture, instead of the helper's capture. */
  capture?: (source: ScreenViewSource) => VideoSource
  /** A test's own input, instead of the helper's. */
  inputFor?: (source: ScreenViewSource, ended: (reason: string) => void) => ScreenInput
  /** mako-screen, for viewers that offer to take the screen over UDP; none where it isn't built. */
  native?: () => NativeScreens | undefined
}

/** Where a watch's input goes: the helper's input mode, or a test's. `send` is false once it has stopped. */
export interface ScreenInput {
  send(batch: Uint8Array): boolean
  close(): void
}

interface Session {
  id: string
  device: string
  source: ScreenViewSource
  stream: MediaStreamId
  input?: ScreenInput
  /** Its viewer's id in the source's mako-screen server, when it takes the screen over UDP. */
  native?: number
  /** Ends the watch from this side, as a native viewer that stopped answering needs. */
  end?: () => void
}

/**
 * This device's screens as other devices see them (`contracts/screen-view.ts`): each source's one capture and encode,
 * shared by its viewers, and each viewer's input. A watch is checked before anything is captured, and its input is
 * taken only from the device that opened it, while it watches.
 */
export class ScreenViews {
  readonly #options: ScreenViewsOptions
  readonly #videos = new Map<string, PreviewVideo>()
  /** Each source's mako-screen server, shared by its native viewers. */
  readonly #natives = new Map<string, NativeScreenServer>()
  /** Each watch, by the stream the direct listener knows it by. */
  readonly #byStream = new Map<MediaStreamId, Session>()
  /** The same watches, by the session their input names. */
  readonly #bySession = new Map<string, Session>()
  /**
   * Watches whose signed request is still being checked, by stream: the box a viewer asks for meanwhile is kept for
   * when it opens, and one that ends meanwhile never opens, so nothing captures for a viewer already gone.
   */
  readonly #checking = new Map<MediaStreamId, { box: ScreenViewWatch["box"]; ended: boolean }>()

  constructor(options: ScreenViewsOptions) {
    this.#options = options
  }

  /** The device's own media handler for its direct listener. */
  media(): RuntimeMediaHandler {
    return {
      watch: (stream, request, sender, device) => void this.#watch(stream, request, sender, device),
      acked: (stream, received) => {
        const session = this.#byStream.get(stream)
        if (session) this.#videos.get(sourceKey(session.source))?.acked(stream, received)
      },
      unwatched: (stream) => this.#end(stream),
    }
  }

  /** A viewer's input, from the device that opened `session`. */
  input(device: string, sessionId: string, events: readonly ScreenInputEvent[]): void {
    const session = this.#bySession.get(sessionId)
    if (!session || session.device !== device) throw new Error("That screen view isn't open from this device")
    if (!this.#options.input && !this.#options.inputFor) throw new Error("This device's screen can be watched but doesn't take input yet")
    session.input ??= this.#openInput(session)
    if (!session.input.send(windowsInputBatch(events))) {
      session.input = undefined
      throw new Error("The device's input stopped; send it again")
    }
  }

  close(): void {
    for (const video of this.#videos.values()) video.end({ kind: "gone", reason: "Mako stopped on this device" })
    this.#videos.clear()
    for (const server of this.#natives.values()) server.close()
    this.#natives.clear()
    for (const session of this.#byStream.values()) session.input?.close()
    this.#byStream.clear()
    this.#bySession.clear()
  }

  async #watch(stream: MediaStreamId, request: Payload, sender: MediaSender, device: string): Promise<void> {
    const end = (type: "bad-request" | "forbidden" | "unavailable" | "conflict", title: string) =>
      sender.end(problem(type, title, randomUUID(), "not-applied", { status: type === "bad-request" ? 400 : type === "forbidden" ? 403 : type === "conflict" ? 409 : 503 }))
    const asked = ScreenViewWatchSchema.safeParse(request.decode())
    if (!asked.success) return end("bad-request", "Not a screen view request")
    const watch = asked.data
    const known = this.#byStream.get(stream)
    if (known) {
      // Asked again on the same stream: only the box changes.
      if (known.id !== watch.session) return end("conflict", "A stream shows one screen view")
      // A native viewer resizes over UDP; this stream carries none of its video.
      if (known.native !== undefined) return
      return this.#videos.get(sourceKey(known.source))?.watch(stream, watch.box, this.#sender(stream, sender))
    }
    const checking = this.#checking.get(stream)
    if (checking) {
      checking.box = watch.box
      return
    }
    const pending = { box: watch.box, ended: false }
    this.#checking.set(stream, pending)
    const refused = await this.#refusal(device, watch, watch.proof).finally(() => this.#checking.delete(stream))
    if (pending.ended) return
    if (refused) {
      hostWarn("screen-view", "refused a screen view", { reason: refused })
      return end("forbidden", refused)
    }
    if (this.#byStream.size >= VIEWERS) return end("unavailable", `At most ${VIEWERS} screen views are open at once`)
    if (this.#bySession.has(watch.session)) return end("conflict", "That screen view is already open")
    const native = watch.native && this.#options.native?.()
    if (watch.native && native) return this.#watchNative(stream, sender, device, watch, watch.native, native, pending.box)
    const capture = this.#options.capture?.(watch.source) ?? this.#helperCapture(watch.source)
    if (!capture) return end("unavailable", "This device can't capture its screen: its video helper isn't installed")
    const session: Session = { id: watch.session, device, source: watch.source, stream }
    this.#byStream.set(stream, session)
    this.#bySession.set(session.id, session)
    const key = sourceKey(watch.source)
    let video = this.#videos.get(key)
    if (!video) {
      video = new PreviewVideo(() => false, { fps: SCREEN_FPS })
      video.show({ key, sources: { encoded: capture } })
      this.#videos.set(key, video)
    }
    hostLog("screen-view", "a device watches this screen", { source: watch.source.kind, viewers: this.#byStream.size })
    video.watch(stream, pending.box, this.#sender(stream, sender))
  }

  /**
   * A viewer that takes the screen over UDP: it joins the source's mako-screen server, which captures while anyone
   * watches, and hears the server's key and addresses as the stream's one packet.
   */
  #watchNative(stream: MediaStreamId, sender: MediaSender, device: string, watch: ScreenViewWatch, offer: ScreenViewNativeOffer, native: NativeScreens, box: ScreenViewWatch["box"]): void {
    const key = sourceKey(watch.source)
    const session: Session = { id: watch.session, device, source: watch.source, stream }
    let server = this.#natives.get(key)
    try {
      if (!server) {
        server = native.server({ source: nativeSource(watch.source), fps: SCREEN_FPS, input: true }, (event) => this.#nativeEvent(key, event))
        this.#natives.set(key, server)
      }
      const joined = server.join({ key: offer.key, candidates: offer.candidates, ...(box && { width: box.width, height: box.height }) })
      session.native = joined.id
      const ending = this.#sender(stream, sender)
      session.end = () => ending.end({ kind: "gone", reason: "The viewer stopped answering" })
      this.#byStream.set(stream, session)
      this.#bySession.set(session.id, session)
      const answer: ScreenViewNativeAnswer = { kind: "screen-native", key: server.key, candidates: nativeCandidates(joined.port) }
      sender.send(new TextEncoder().encode(JSON.stringify(answer)))
      hostLog("screen-view", "a device watches this screen over UDP", { source: watch.source.kind, viewers: this.#byStream.size })
    } catch (error) {
      if (server && !server.viewers) {
        server.close()
        this.#natives.delete(key)
      }
      hostWarn("screen-view", "mako-screen couldn't share this screen", { error: error instanceof Error ? error.message : String(error) })
      sender.end(problem("unavailable", "This device couldn't share its screen", randomUUID(), "not-applied", { status: 503, detail: error instanceof Error ? error.message : String(error) }))
    }
  }

  /** A native viewer left or stopped answering: its watch ends, and the viewer watches again. */
  #nativeEvent(key: string, event: NativeServerEvent): void {
    if (event.kind === "input") return hostWarn("screen-view", "a screen view's input couldn't be replayed", { why: event.why })
    const session = [...this.#byStream.values()].find((s) => s.native === event.id && sourceKey(s.source) === key)
    session?.end?.()
  }

  /** Why the viewing desktop may not see this screen, or nothing when it may: its signed request, as device settings check one. */
  async #refusal(device: string, watch: Pick<ScreenViewWatch, "session" | "source" | "native">, proof: CarriedAuth | null): Promise<string | undefined> {
    const verifier = this.#options.trust()
    if (!verifier) return "This device isn't signed in to Mako, so it can't check who's asking"
    if (!proof || (!proof.auth && !proof.hybrid)) return "A screen view needs a signed request"
    await verifier.refresh().catch(() => undefined)
    const checked = await verifier.check({
      via: `desktop:${device}`,
      thread: SCREEN_VIEW_THREAD,
      label: "Screen view",
      carried: proof,
      action: SCREEN_VIEW_ACTION,
      needs: undefined,
      existingOnly: true,
      digest: () => callDigest(screenViewDigestParts(watch)),
    })
    if (!checked.run) return checked.why
    // Only a paired desktop's own request: a Thread's grant opens no screen.
    if (checked.trust !== "free") return "To see this screen, pair both computers under Trusted devices"
    return undefined
  }

  #helperCapture(source: ScreenViewSource): VideoSource | undefined {
    const helper = this.#options.helper()
    if (!helper) return undefined
    return helperCapture(helper, source.kind === "display" ? { kind: "display", ...(source.index !== undefined && { index: source.index }) } : source)
  }

  #openInput(session: Session): ScreenInput {
    const ended = (reason: string) => {
      hostLog("screen-view", "a screen view's input stopped", { reason })
      if (this.#byStream.get(session.stream) === session) session.input = undefined
    }
    if (this.#options.inputFor) return this.#options.inputFor(session.source, ended)
    const helper = this.#options.helper()
    if (!helper) throw new Error("This device's video helper isn't installed")
    return new InputHelper(helper, session.source, ended)
  }

  #sender(stream: MediaStreamId, sender: MediaSender) {
    return {
      send: (packet: Uint8Array) => sender.send(packet),
      end: (why: { kind: string; reason: string }) => {
        this.#forget(stream)
        sender.end(problem(why.kind === "gone" ? "not-found" : "failed", why.kind === "gone" ? "The screen view ended" : "The screen's video stopped", randomUUID(), "not-applied", { detail: why.reason }))
      },
    }
  }

  #end(stream: MediaStreamId): void {
    const checking = this.#checking.get(stream)
    if (checking) checking.ended = true
    const session = this.#byStream.get(stream)
    if (!session) return
    this.#videos.get(sourceKey(session.source))?.unwatched(stream)
    this.#forget(stream)
  }

  #forget(stream: MediaStreamId): void {
    const session = this.#byStream.get(stream)
    if (!session) return
    this.#byStream.delete(stream)
    this.#bySession.delete(session.id)
    session.input?.close()
    const key = sourceKey(session.source)
    const others = [...this.#byStream.values()].filter((other) => sourceKey(other.source) === key)
    // A source nobody watches stops capturing: the next watch starts it again.
    if (session.native !== undefined) {
      const server = this.#natives.get(key)
      server?.leave(session.native)
      if (server && !others.some((other) => other.native !== undefined)) {
        server.close()
        this.#natives.delete(key)
      }
    } else if (!others.some((other) => other.native === undefined)) {
      this.#videos.get(key)?.end({ kind: "gone", reason: "No one watches it" })
      this.#videos.delete(key)
    }
    hostLog("screen-view", "a screen view ended", { viewers: this.#byStream.size })
  }
}

/** A source as mako-screen names it. */
function nativeSource(source: ScreenViewSource): string {
  if (source.kind === "window") return `window:${source.windowId}`
  return source.index === undefined ? "display" : `display:${source.index}`
}

function sourceKey(source: ScreenViewSource): string {
  return source.kind === "display" ? `display:${source.index ?? "primary"}` : `window:${source.windowId}`
}
