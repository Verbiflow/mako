import { randomUUID } from "node:crypto"
import { imageSize } from "image-size"
import type {
  BrowserService,
  BrowserFrame,
  BrowserVideoOptions,
  CastSource,
  VideoSource,
} from "@mako/control-runtime/browser"
import type {
  AppshotTarget,
  BrowserTarget,
  ControlActivity,
  ControlImage,
  ControlPointer,
  ControlPreview,
} from "@mako/control-runtime/contracts"
import { heavy } from "../base/heavy-packages.js"
import { PreviewVideo, type PreviewVideoSender, type VideoBox } from "./preview-video.js"
import { NOTHING_SHOWN } from "../contracts/control-video.js"
import type { PreviewFrames } from "./preview-frames.js"

interface PreviewEntry {
  preview: ControlPreview
  /** Private binding facts, including the grant marker. Only the random lifetime id leaves this host. */
  source?: PreviewSource
  /** Stops the live pointer on the shown tab, while a watcher watches it (`point`). */
  unpoint?: () => void
  /** The lifetime the pointer follows, while it is starting or running. */
  pointing?: { sourceId: string }
  generation: number
  watchers: Map<string, number>
  /** The host client each watcher reads through. */
  clients: Map<string, string>
  /** The box each watcher draws the frame into, in device pixels. */
  boxes: Map<string, PreviewBox>
  /** The last requested sizes of the host capture and the independent frame server cast. */
  demand?: string
  /** Coalesces a viewer's resize drag into one screencast restart. */
  resizeTimer?: NodeJS.Timeout
  target?: BrowserTarget
  picking?: AbortController
  owner?: string
  starting?: Promise<void>
  stopStream?: () => Promise<void>
  expiry?: NodeJS.Timeout
  nextFrameAt?: number
  frameTimer?: NodeJS.Timeout
  latest?: BrowserFrame
  sourceFrames: number
  sourceSlot?: number
  authorize?: () => void
  publish?: NodeJS.Timeout
  oversized?: boolean
  /** Counts native snapshots, so a thumbnail finishing after a newer snapshot or another target is dropped. */
  snapshots: number
  /** Its remote viewers, once one watched: live video of the tab, apart from the frames above. */
  video?: PreviewVideo
  /** Watchers that name the frame they hold and wait for the next (`next`): they need no event per frame. */
  held: Set<string>
  /** Reads waiting for a frame newer than the one their viewer holds. */
  waiters: Set<() => void>
  /** Reads waiting only for the activity to change or the preview to stop: their viewers take frames elsewhere. */
  quiet: Set<() => void>
  /**
   * The stream started and hasn't sent a frame yet: what's shown, if anything, was kept from a stream that stopped
   * (every watcher left, or they all painted the desk page themselves), so it can be well behind the page. A live read
   * waits for the stream's first frame (`look`).
   */
  stale?: boolean
  /** Reads waiting for a restarted stream's first frame. */
  fresh: Set<() => void>
  /** Watchers that paint the desk page (`page`) from their desktop's own capture, by the page each paints. */
  painting: Map<string, string>
  /**
   * The frame server's stream the tab's frames go to, which windows read instead of the host. `cast`: the frame server
   * screencasts the tab itself, apart from this side's screencast (a browser reached over its debugging port); without
   * it the transport forwards this side's own frames (the extension's native host).
   */
  tap?: { stream: string; outKey: string; owner: string; target: BrowserTarget; cast: boolean }
}
type PreviewFrame = NonNullable<ControlPreview["frame"]>
type PreviewSource = ({ tab: BrowserTarget; owner: string } | { window: AppshotTarget; owner?: string; visit?: string }) & { session?: symbol }

/** A label can stay the same across a new lease, a reconnect or a different window. */
function sourceChanged(entry: PreviewEntry, source: PreviewSource): boolean {
  const prior = entry.source
  if (!prior) return false
  if (prior.session !== source.session || prior.owner !== source.owner) return true
  if ("window" in source)
    return !("window" in prior) || prior.visit !== source.visit || prior.window.pid !== source.window.pid || prior.window.windowId !== source.window.windowId
  if (!("tab" in prior)) return true
  const shown = prior.tab
  return (
    shown.browser !== source.tab.browser ||
    shown.tab !== source.tab.tab ||
    shown.generation !== source.tab.generation ||
    shown.lease !== source.tab.lease
  )
}

export interface PreviewBox {
  width: number
  height: number
}
/**
 * The most this side's own frames of a tab the frame server casts take: no window paints them while it follows the
 * cast, so the browser encodes one stream at the viewers' size and a thumbnail, rather than two at the viewers' size.
 */
const CAST_THUMBNAIL: PreviewBox = { width: 320, height: 320 }

type Thumbnail = (image: ControlImage) => Promise<ControlImage | null>

/** The longest a held read waits for a newer frame before it answers with the one its viewer has. */
const HELD_READ_MS = 1_000
/** The longest a live read waits for a restarted stream's first frame before it answers with the frame kept from before. */
const FRESH_READ_MS = 500

/**
 * Where a preview's pictures can be captured and encoded beside them (`desktop-video.ts`): a tab of Mako's own
 * without its screencast's JPEGs, and an app's window, which has no screencast at all. None for a tab or window the
 * desktop app can't capture.
 */
export interface PreviewCapture {
  tab(target: BrowserTarget): VideoSource | undefined
  window(target: AppshotTarget): VideoSource | undefined
  /**
   * The whole display the tab or window is drawn on, where that display is the machine's agents' own (a cloud
   * machine's desktop): the browser and every app an agent uses there, as one picture.
   */
  display?(shown: BrowserTarget | AppshotTarget): VideoSource | undefined
}

/** The key of a preview's video of the agents' whole display: one stream while the same activity goes on. */
const DISPLAY_KEY = JSON.stringify(["display"])

/** How a preview's remote viewers are sent video: the encoder for a tab's frames, and the captures beside them. */
export interface PreviewVideoOptions extends BrowserVideoOptions {
  capture?: PreviewCapture
  /** The host's frame server, which windows take a tab's frames from where its transport can send them there. */
  frames?: PreviewFrameStreams
  /** The desktop's page id of a tab of Mako's desk browser, which a desktop that made it can capture itself. */
  deskPage?: (target: BrowserTarget) => string | undefined
}
/** The part of the browser a preview reads: its tab's screencast, and its transport's own sink for it. */
export type PreviewBrowser = Pick<BrowserService, "previewStream" | "previewResized" | "previewPoster"> &
  Partial<Pick<BrowserService, "previewTap" | "previewUntap" | "previewPointer">>
/** What previews need of the frame server (`PreviewFrames`); casting only where it casts browsers itself. */
export type PreviewFrameStreams = Pick<PreviewFrames, "open" | "close"> & Partial<Pick<PreviewFrames, "cast" | "resize">>

/** A native snapshot as the viewer shows it: JPEG, at most 1440 pixels wide; none for an image too large to decode. */
export async function previewThumbnail(image: ControlImage): Promise<ControlImage | null> {
  const bytes = Buffer.from(image.data, "base64")
  const { width, height } = imageSize(bytes)
  if (!width || !height || width * height > 32_000_000) return null
  const sharp = await heavy.sharp.load("control preview")
  const jpeg = await sharp(bytes).resize({ width: Math.min(1440, width) }).jpeg({ quality: 85 }).toBuffer()
  return { data: jpeg.toString("base64"), mimeType: "image/jpeg" }
}

/** One bounded image per task. Image bytes only cross IPC when its visible preview requests them. */
export class ControlPreviews {
  private readonly entries = new Map<string, PreviewEntry>()
  private readonly browser: PreviewBrowser
  private readonly thumbnail: Thumbnail
  private readonly changed: (activity: ControlActivity) => void
  private readonly scaled = new WeakMap<PreviewFrame, Map<string, Promise<PreviewFrame>>>()
  /** Each remote viewer's stream, by the conversation it watches. */
  private readonly videoStreams = new Map<string, string>()
  private readonly videoOptions: BrowserVideoOptions
  private readonly videoCapture: PreviewCapture | undefined
  private readonly frames: PreviewFrameStreams | undefined
  private readonly deskPage: ((target: BrowserTarget) => string | undefined) | undefined
  private readonly pointed: ((pointer: ControlPointer) => void) | undefined
  constructor(
    browser: PreviewBrowser,
    thumbnail: Thumbnail,
    changed: (activity: ControlActivity) => void,
    videoOptions: PreviewVideoOptions = {},
    /** Hears where the agent's pointer goes next on a watched tab, for the live view to draw it. */
    pointed?: (pointer: ControlPointer) => void
  ) {
    this.browser = browser
    this.thumbnail = thumbnail
    this.changed = changed
    this.pointed = pointed
    const { capture, frames, deskPage, ...options } = videoOptions
    this.videoOptions = options
    this.videoCapture = capture
    this.frames = frames
    this.deskPage = deskPage
  }

  /**
   * `surface` says the activity names what the preview should show: a bound
   * tab or a native window. Anything else (a failure, a program, a script, a
   * browser call before it knows its tab) reports its status over the picture
   * already shown, so a failed call never blanks the card. Pass the source
   * when known so the previous one leaves before we start the new thumbnail.
   */
  observe(
    activity: Omit<ControlActivity, "updatedAt" | "sourceId" | "sourceEnded">,
    image?: ControlImage,
    surface: boolean | PreviewSource = activity.status !== "error"
  ) {
    let entry = this.entries.get(activity.conversationId)
    let next = { ...activity, updatedAt: Date.now(), sourceId: entry?.preview.activity.sourceId ?? randomUUID() }
    if (entry && !surface)
      next = { ...next, kind: entry.preview.activity.kind, target: entry.preview.activity.target }
    if (!entry) {
      if (this.entries.size >= 64) {
        const oldest = this.entries.keys().next().value
        if (oldest !== undefined) this.remove(oldest)
      }
      entry = {
        preview: { activity: next, frame: null },
        watchers: new Map(),
        clients: new Map(),
        boxes: new Map(),
        generation: 0,
        sourceFrames: 0,
        snapshots: 0,
        held: new Set(),
        waiters: new Set(),
        fresh: new Set(),
        quiet: new Set(),
        painting: new Map(),
      }
      this.entries.set(activity.conversationId, entry)
    }
    const source = surface && surface !== true ? surface : undefined
    const changed = entry.preview.activity.kind !== next.kind ||
      (source && entry.source ? sourceChanged(entry, source) : entry.preview.activity.target !== next.target)
    if (changed) next.sourceId = this.leaveSource(entry)
    if (source) entry.source = source
    entry.preview.activity = next
    if (image && surface) void this.snapshot(activity.conversationId, entry, image)
    this.wake(entry)
    this.publish(entry, changed)
    return next.sourceId
  }

  sourceId(conversationId: string): string | undefined {
    return this.entries.get(conversationId)?.preview.activity.sourceId
  }

  isCurrent(conversationId: string, sourceId: string): boolean {
    return this.sourceId(conversationId) === sourceId
  }

  /** Stop alone keeps the last frame for a pause. Only a source change retires it and any unfinished thumbnails. */
  private leaveSource(entry: PreviewEntry) {
    this.stop(entry)
    entry.picking?.abort()
    entry.picking = undefined
    entry.target = undefined
    entry.owner = undefined
    entry.authorize = undefined
    entry.source = undefined
    const sourceId = randomUUID()
    entry.preview = { activity: { ...entry.preview.activity, sourceId }, frame: null }
    entry.painting.clear()
    entry.sourceFrames = 0
    entry.sourceSlot = entry.nextFrameAt = undefined
    entry.oversized = false
    entry.snapshots++
    entry.video?.retire()
    return sourceId
  }

  private publish(entry: PreviewEntry, immediate = false) {
    if (immediate) {
      clearTimeout(entry.publish)
      entry.publish = undefined
      return this.changed(entry.preview.activity)
    }
    if (entry.publish) return
    entry.publish = setTimeout(() => {
      entry.publish = undefined
      this.changed(entry.preview.activity)
    }, 250)
    entry.publish.unref()
  }

  /** Native snapshots pass the thumbnail boundary before retention; the newest one for the current target wins. */
  private async snapshot(conversationId: string, entry: PreviewEntry, image: ControlImage) {
    const snapshot = ++entry.snapshots
    let thumbnail: ControlImage | null
    try { thumbnail = await this.thumbnail(image) } catch { return }
    if (snapshot !== entry.snapshots || this.entries.get(conversationId) !== entry) return
    if (!thumbnail || thumbnail.data.length > 2 * 1024 * 1024) return
    this.frame(entry, { mimeType: thumbnail.mimeType, bytes: Buffer.from(thumbnail.data, "base64") })
    this.publish(entry)
  }

  browserTarget(
    conversationId: string,
    target: BrowserTarget,
    authorize: () => void,
    owner = conversationId,
    session?: symbol
  ) {
    const entry = this.entries.get(conversationId)
    if (!entry || entry.preview.activity.kind !== "browser") return
    const source = { tab: target, owner, session }
    const changed = sourceChanged(entry, source)
    if (changed) this.leaveSource(entry)
    entry.source = source
    if (!entry.target) {
      entry.target = target
      entry.picking = new AbortController()
      entry.preview.pickSource = randomUUID()
    }
    entry.owner = owner
    entry.authorize = authorize
    this.capture(entry)
    this.showVideo(entry)
    if (changed) this.publish(entry, true)
  }

  /**
   * A remote viewer watches a conversation's preview as live video of its tab (`preview-video.ts`), or watches again
   * with another box. Its stream ends when no turn drives the tab, the preview ends, or the video fails.
   */
  watchVideo(conversationId: string, stream: string, box: VideoBox | undefined, sender: PreviewVideoSender, sourceId?: string) {
    const watching = this.videoStreams.get(stream)
    if (watching !== undefined && watching !== conversationId)
      return sender.end({ kind: "failed", reason: "This stream watches another conversation" })
    const entry = this.entries.get(conversationId)
    if (!entry) return sender.end({ kind: "gone", reason: NOTHING_SHOWN })
    if (sourceId && sourceId !== entry.preview.activity.sourceId)
      return sender.end({ kind: "gone", reason: NOTHING_SHOWN })
    if (entry.preview.activity.kind !== "browser" && !(entry.preview.activity.kind === "computer" && this.videoCapture))
      return sender.end({ kind: "failed", reason: "Only a browser tab's preview streams as video here; an app's window needs Mako's desktop app, or an X display" })
    const video = (entry.video ??= new PreviewVideo(() => this.paused(entry), this.videoOptions))
    this.videoStreams.set(stream, conversationId)
    video.watch(stream, box, {
      send: (packet) => sender.send(packet),
      end: (why) => {
        if (this.videoStreams.get(stream) === conversationId) this.videoStreams.delete(stream)
        sender.end(why)
      },
    }, sourceId !== undefined)
    this.showVideo(entry)
  }

  videoAcked(stream: string, received: number) {
    const conversationId = this.videoStreams.get(stream)
    if (conversationId !== undefined) this.entries.get(conversationId)?.video?.acked(stream, received)
  }

  unwatchVideo(stream: string) {
    const conversationId = this.videoStreams.get(stream)
    if (conversationId === undefined) return
    this.videoStreams.delete(stream)
    this.entries.get(conversationId)?.video?.unwatched(stream)
  }

  /** Between turns the tab is still there, but nothing may stream it. */
  private paused(entry: PreviewEntry): boolean {
    try {
      entry.authorize?.()
      return false
    } catch {
      return true
    }
  }

  /** The tab or window the preview shows, for its remote viewers. */
  private showVideo(entry: PreviewEntry) {
    const video = entry.video
    if (!video?.watched) return
    const shown = entry.preview.activity.kind === "computer" ? entry.preview.window : entry.target
    const display = shown && entry.authorize ? this.videoCapture?.display?.(shown) : undefined
    if (display) return video.show({ key: DISPLAY_KEY, sources: { encoded: display } })
    if (entry.preview.activity.kind === "computer") {
      const window = entry.preview.window
      if (!window || !entry.authorize) return video.show(undefined)
      const encoded = this.videoCapture?.window(window)
      if (!encoded) return video.end({ kind: "failed", reason: "An app's window streams as video only while Mako's desktop app is open, or from an X display" })
      return video.show({ key: JSON.stringify(["window", window.pid, window.windowId]), sources: { encoded } })
    }
    const { target } = entry
    const owner = entry.owner ?? entry.preview.activity.conversationId
    if (!target || !entry.authorize) return video.show(undefined)
    const sourceId = entry.preview.activity.sourceId
    const encoded = this.videoCapture?.tab(target)
    video.show({
      key: JSON.stringify([owner, target]),
      sources: {
        frames: async (consumer) => {
          const stop = await this.browser.previewStream(owner, target, () => {
            if (entry.target !== target || entry.preview.activity.sourceId !== sourceId) throw new Error("Preview target changed")
            entry.authorize?.()
          }, consumer.frame, consumer.ended, consumer.size)
          return { stop, resized: () => this.browser.previewResized(owner, target) }
        },
        encoded,
        // A capture that encodes for itself has no frame here to paint while its first key frame is made.
        poster: encoded && ((size) => this.browser.previewPoster(owner, target, () => {
          if (entry.target !== target || entry.preview.activity.sourceId !== sourceId) throw new Error("Preview target changed")
          entry.authorize?.()
        }, size)),
      },
    })
  }

  computerTarget(
    conversationId: string,
    target: AppshotTarget,
    authorize: () => void,
    owner?: string,
    session?: symbol,
    visit?: string
  ) {
    const entry = this.entries.get(conversationId)
    if (!entry || entry.preview.activity.kind !== "computer") return
    const source = { window: target, owner, session, visit }
    const changed = sourceChanged(entry, source)
    if (changed) this.leaveSource(entry)
    entry.source = source
    entry.owner = owner
    entry.preview.window = target
    entry.authorize = authorize
    this.showVideo(entry)
    if (changed) this.publish(entry, true)
  }

  /** Whether someone watches a conversation's preview of an app's window now, for the agent's pointer there. */
  watching(conversationId: string): boolean {
    const entry = this.entries.get(conversationId)
    if (!entry || entry.preview.activity.kind !== "computer") return false
    const now = Date.now()
    for (const until of entry.watchers.values()) if (until >= now) return true
    return false
  }

  /** The browser tab a conversation's preview shows, for a person to pick in. */
  browserTab(conversationId: string, source: string): { target: BrowserTarget; signal: AbortSignal } | null {
    const entry = this.entries.get(conversationId)
    if (!entry?.target || !entry.picking || entry.preview.pickSource !== source) return null
    return { target: entry.target, signal: entry.picking.signal }
  }

  nativeWindow(conversationId: string): AppshotTarget | null {
    const entry = this.entries.get(conversationId)
    if (!entry?.preview.window || !entry.authorize) return null
    entry.authorize()
    return entry.preview.window
  }

  read(
    conversationId: string,
    watching: boolean,
    watcher = "panel",
    client = "local",
    box?: PreviewBox,
    /** The watcher waits for each next frame itself (`next`) rather than for an event. */
    held = false,
    /** The desk page this watcher paints from its desktop's own capture (`page`), so it needs no frames of it. */
    paints?: string
  ): ControlPreview | null {
    const entry = this.entries.get(conversationId)
    if (!entry) return null
    for (const [id, until] of entry.watchers)
      if (until < Date.now()) {
        entry.watchers.delete(id)
        entry.boxes.delete(id)
        entry.held.delete(id)
        entry.painting.delete(id)
      }
    try {
      entry.authorize?.()
    } catch {
      // Between turns the card keeps its last picture; only the stream stops.
      this.stop(entry)
      return { ...entry.preview, window: undefined, paused: true }
    }
    if (watching) {
      if (entry.watchers.size < 16 || entry.watchers.has(watcher)) {
        entry.watchers.set(watcher, Date.now() + 3_000)
        for (const id of entry.clients.keys())
          if (!entry.watchers.has(id)) entry.clients.delete(id)
        for (const id of entry.boxes.keys())
          if (!entry.watchers.has(id)) entry.boxes.delete(id)
        entry.clients.set(watcher, client)
        if (box && box.width > 0 && box.height > 0) entry.boxes.set(watcher, box)
        else entry.boxes.delete(watcher)
        if (held) entry.held.add(watcher)
        else entry.held.delete(watcher)
        if (held && paints !== undefined) entry.painting.set(watcher, paints)
        else entry.painting.delete(watcher)
      }
      this.capture(entry)
      this.resize(entry)
    } else {
      entry.watchers.delete(watcher)
      entry.boxes.delete(watcher)
      entry.held.delete(watcher)
      entry.painting.delete(watcher)
      if (entry.watchers.size === 0) this.stop(entry)
      else {
        this.capture(entry)
        this.resize(entry)
      }
    }
    if (watching && entry.oversized)
      throw new Error("Preview paused because the captured frame exceeds its size limit")
    const frames = entry.tap && { stream: entry.tap.stream, key: entry.tap.outKey }
    const page = entry.target && this.deskPage?.(entry.target)
    const shown = { ...(frames && { frames }), ...(page !== undefined && { page }) }
    // Retain the last screenshot, but release live native capture after the action settles.
    return entry.preview.activity.status !== "running" &&
      Date.now() - entry.preview.activity.updatedAt >= 5_000
      ? { ...entry.preview, window: undefined, ...shown }
      : frames || page !== undefined ? { ...entry.preview, ...shown } : entry.preview
  }

  /**
   * The desk page a conversation's preview shows now, while it may stream: what a desktop that made the page captures
   * itself for its window (`mako:control-preview-page`). None when it shows another tab, or between turns.
   */
  page(conversationId: string): string | null {
    const entry = this.entries.get(conversationId)
    if (!entry?.target || !entry.authorize) return null
    try {
      entry.authorize()
    } catch {
      return null
    }
    return this.deskPage?.(entry.target) ?? null
  }

  /** Whether a live watcher needs this side's frames: one that doesn't paint the tab's desk page from its own capture. */
  private needsFrames(entry: PreviewEntry): boolean {
    const page = entry.target && this.deskPage?.(entry.target)
    for (const [id, until] of entry.watchers)
      if (until >= Date.now() && (page === undefined || entry.painting.get(id) !== page)) return true
    return false
  }

  /**
   * Waits, at most `HELD_READ_MS`, until the preview has a frame newer than `after` (the one this watcher holds; a
   * scaled copy's id begins with its frame's), its activity changes, or it stops; for a tab whose frames go to the
   * frame server, only the last two. Answers at once for a watcher not yet watching, a frame already newer, or a
   * preview paused between turns.
   */
  async next(conversationId: string, watcher: string, after: string, waitMs = HELD_READ_MS): Promise<void> {
    const entry = this.entries.get(conversationId)
    const shown = entry?.preview.frame?.id
    // A tapped tab's windows take frames from the frame server, and a window painting a desk page from its own
    // capture takes none, so theirs wait here for what else changes.
    const page = entry?.target && this.deskPage?.(entry.target)
    const quiet = entry !== undefined && (entry.tap !== undefined || (page !== undefined && entry.painting.get(watcher) === page))
    if (!entry || !shown || !entry.watchers.has(watcher) || (!quiet && after !== shown && !after.startsWith(`${shown}:`))) return
    try {
      entry.authorize?.()
    } catch {
      return
    }
    const waiting = quiet ? entry.quiet : entry.waiters
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        waiting.delete(done)
        resolve()
      }
      const timer = setTimeout(done, waitMs)
      timer.unref()
      waiting.add(done)
    })
  }

  /** Every held read of the entry answers now. */
  private wake(entry: PreviewEntry) {
    for (const done of entry.waiters) done()
    for (const done of entry.quiet) done()
    for (const done of entry.fresh) done()
  }

  /**
   * `read`, except that a live preview whose stream is starting never answers with the frame kept from before it
   * stopped, or with none: a still page could have changed since, and the window would show the old picture as current.
   * It waits, at most `waitMs`, for the stream's first frame, which comes as soon as the screencast starts.
   */
  async look(
    conversationId: string,
    watching: boolean,
    watcher = "panel",
    client = "local",
    box?: PreviewBox,
    held = false,
    paints?: string,
    waitMs = FRESH_READ_MS
  ): Promise<ControlPreview | null> {
    const first = this.read(conversationId, watching, watcher, client, box, held, paints)
    const entry = this.entries.get(conversationId)
    if (!watching || !first || first.paused || !entry?.stale || !(entry.starting || entry.stopStream)) return first
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        entry.fresh.delete(done)
        resolve()
      }
      const timer = setTimeout(done, waitMs)
      timer.unref()
      entry.fresh.add(done)
    })
    return this.read(conversationId, watching, watcher, client, box, held, paints)
  }

  /** Who keeps a task's live capture running: `client`'s own viewers, other
   * clients' viewers (another window showing the same task), and whether a
   * stream is running. A stream with no viewers is a leak. */
  viewers(conversationId: string, client: string) {
    const entry = this.entries.get(conversationId)
    let own = 0, others = 0
    for (const [id, until] of entry?.watchers ?? [])
      if (until >= Date.now()) {
        if (entry!.clients.get(id) === client) own++
        else others++
      }
    return { own, others, capturing: Boolean(entry?.stopStream || entry?.starting) }
  }

  /**
   * The preview with its frame scaled once, on the host, to the pixels the
   * viewers display (`box` covers them, in device pixels), so they draw it
   * 1:1. Replies cross the host socket in 8 KB chunks that each wait for the
   * reader to be scheduled, so under load a full 1080p frame takes seconds to
   * arrive while a viewer-sized one does not. Recordings and screenshots
   * never read through here.
   */
  async sized(preview: ControlPreview, box?: PreviewBox): Promise<ControlPreview> {
    const frame = preview.frame
    if (!box || !frame || frame.image.mimeType !== "image/jpeg") return preview
    let source: { width?: number; height?: number }
    try { source = imageSize(frame.image.bytes) } catch { return preview }
    const { width, height } = source
    if (!width || !height || !(box.width > 0) || !(box.height > 0)) return preview
    // The same fit the viewer computes, so its canvas is exactly this size.
    const fit = Math.min(box.width / width, box.height / height, 1)
    const size = { width: Math.max(1, Math.round(width * fit)), height: Math.max(1, Math.round(height * fit)) }
    if (size.width * 8 > width * 7) return preview
    const key = `${size.width}x${size.height}`
    let bySize = this.scaled.get(frame)
    if (!bySize) this.scaled.set(frame, (bySize = new Map()))
    let scaling = bySize.get(key)
    if (!scaling) {
      if (bySize.size >= 8) bySize.clear()
      // Full chroma: at thumbnail sizes 4:2:0 visibly softens coloured text.
      scaling = heavy.sharp.load("control preview")
        .then((sharp) => sharp(frame.image.bytes)
          .resize(size.width, size.height, { fit: "fill", kernel: "mks2021" })
          .jpeg({ quality: 90, chromaSubsampling: "4:4:4" })
          .toBuffer())
        .then((bytes) => {
          // SAFETY: sharp returns a Node Buffer, which is never backed by a SharedArrayBuffer.
          const buffer = bytes.buffer as ArrayBuffer
          return { ...frame, id: `${frame.id}:${key}`, image: { mimeType: "image/jpeg" as const, bytes: new Uint8Array(buffer, bytes.byteOffset, bytes.byteLength) } }
        })
      bySize.set(key, scaling)
    }
    try {
      return { ...preview, frame: await scaling }
    } catch {
      return preview
    }
  }

  /** The largest box any live watcher draws into; none when one of them gave no box. */
  private demand(entry: PreviewEntry, forCast = false): PreviewBox | undefined {
    let width = 0,
      height = 0
    for (const [id, until] of entry.watchers) {
      if (until < Date.now()) continue
      const box = entry.boxes.get(id)
      // A one-shot read without a box needs full pixels from this host. Only a window following the stream
      // (a held read) needs the frame server to send full pixels before it measures its canvas.
      if (forCast && !box && !entry.held.has(id)) continue
      if (!box) return undefined
      width = Math.max(width, box.width)
      height = Math.max(height, box.height)
    }
    return width && height ? { width: Math.ceil(width), height: Math.ceil(height) } : undefined
  }

  /**
   * What this side's own screencast of the tab is asked for: its viewers' box, or a thumbnail while the frame server
   * casts the tab to them. A boxless read (a full-size frame) still takes full size.
   */
  private ownSize(entry: PreviewEntry): PreviewBox | undefined {
    const demand = this.demand(entry)
    if (!demand || !entry.tap?.cast) return demand
    return { width: Math.min(demand.width, CAST_THUMBNAIL.width), height: Math.min(demand.height, CAST_THUMBNAIL.height) }
  }

  /** The stream learns its viewers draw another size; the tab's capture decides whether that needs other frames. */
  private resize(entry: PreviewEntry) {
    const key = JSON.stringify([this.demand(entry), this.demand(entry, true)])
    if (key === entry.demand) return
    entry.demand = key
    clearTimeout(entry.resizeTimer)
    if (!(entry.stopStream || entry.starting) || !entry.target) return
    entry.resizeTimer = setTimeout(() => {
      // The frame server's own screencast of the tab follows its viewers too.
      if (entry.tap) this.frames?.resize?.(entry.tap.stream, this.demand(entry, true))
      this.refit(entry)
    }, 150)
    entry.resizeTimer.unref()
  }

  /** Browser frames arrive with validated dimensions; native snapshots arrive here as thumbnails. */
  private frame(entry: PreviewEntry, pixels: PreviewFrame["image"], capturedAt = Date.now(), sequence?: number) {
    // Bound actual bytes; base64 expansion no longer consumes the delivery budget.
    entry.oversized = pixels.bytes.byteLength > 2 * 1024 * 1024
    if (entry.oversized) return
    entry.preview.frame = { id: randomUUID(), image: pixels, capturedAt, publishedAt: Date.now(), sequence }
    entry.stale = false
    for (const done of entry.fresh) done()
    // Only reads waiting for frames: the rest (a tapped tab's, a painted desk page's) wait for its activity.
    if (!entry.tap) for (const done of entry.waiters) done()
  }

  /** Ends the entry's frame server stream: the frame server cuts its producer off and tells its windows at once; the tap stops after. */
  private untap(entry: PreviewEntry) {
    const tap = entry.tap
    entry.tap = undefined
    if (!tap) return
    this.frames?.close(tap.stream)
    void this.browser.previewUntap?.(tap.owner, tap.target, tap.stream).catch(() => {})
    this.wake(entry)
    // Windows read this side's frames again: at their own size.
    if (tap.cast) this.refit(entry)
  }

  /** This side's screencast takes `ownSize` again, once it runs. */
  private refit(entry: PreviewEntry) {
    const { owner, target } = entry
    if (!target) return
    void Promise.resolve(entry.starting)
      .then(() => {
        if (entry.stopStream && entry.target === target)
          return this.browser.previewResized(owner ?? entry.preview.activity.conversationId, target)
      })
      .catch(() => {})
  }

  /**
   * Follows the agent's pointer on the shown tab while someone watches, so the live view draws it moving before each
   * input. A watcher keeps it; when the last one leaves, the tab changes or the turn ends, `unpoint` stops it and the
   * agent's input goes through without waiting again.
   */
  private point(entry: PreviewEntry) {
    const { target, authorize } = entry
    const follow = this.browser.previewPointer
    const owner = entry.owner ?? entry.preview.activity.conversationId
    const sourceId = target && entry.preview.activity.sourceId
    if (entry.pointing?.sourceId === sourceId) return
    this.unpoint(entry)
    if (!follow || !target || !authorize || !this.pointed || !entry.watchers.size || !sourceId) return
    const key = { sourceId }
    entry.pointing = key
    const conversationId = entry.preview.activity.conversationId
    const pointed = this.pointed
    void follow
      .call(this.browser, owner, target, () => {
        if (entry.pointing !== key) throw new Error("Preview target changed")
        entry.authorize?.()
      }, (sample) => {
        if (entry.pointing === key) pointed({ conversationId, ...sample, sourceId })
      })
      .then(
        (stop) => {
          if (entry.pointing === key) entry.unpoint = stop
          else stop()
        },
        () => {
          // A tab that can't be followed shows no pointer; its input is never held.
          if (entry.pointing === key) entry.pointing = undefined
        }
      )
  }

  private unpoint(entry: PreviewEntry) {
    entry.pointing = undefined
    const stop = entry.unpoint
    entry.unpoint = undefined
    stop?.()
  }

  private stop(entry: PreviewEntry) {
    this.untap(entry)
    this.unpoint(entry)
    this.wake(entry)
    entry.generation++
    clearTimeout(entry.expiry)
    clearTimeout(entry.frameTimer)
    clearTimeout(entry.resizeTimer)
    entry.frameTimer = undefined
    entry.latest = undefined
    const stop = entry.stopStream
    entry.stopStream = undefined
    void stop?.().catch(() => {})
  }
  private capture(entry: PreviewEntry) {
    this.captureFrames(entry)
    this.point(entry)
  }
  private captureFrames(entry: PreviewEntry) {
    clearTimeout(entry.expiry)
    entry.expiry = setTimeout(() => {
      for (const [id, until] of entry.watchers)
        if (until <= Date.now()) entry.watchers.delete(id)
      if (!entry.watchers.size) this.stop(entry)
    }, 3_050)
    entry.expiry.unref()
    const target = entry.target,
      authorize = entry.authorize
    // Every watcher paints the tab's desk page from its own capture: this side's screencast steps back, and no frame
    // of it crosses here.
    if (target && !this.needsFrames(entry)) {
      if (entry.stopStream || entry.starting) this.stop(entry)
      return
    }
    if (
      !target ||
      !authorize ||
      entry.starting ||
      entry.stopStream ||
      !entry.watchers.size
    )
      return
    const generation = entry.generation
    // Whatever is shown now (if anything) is from before this stream: live reads wait for its first frame (`look`).
    entry.stale = true
    entry.starting = this.browser
      .previewStream(
        entry.owner ?? entry.preview.activity.conversationId,
        target,
        () => {
          if (entry.generation !== generation) throw new Error("Preview target changed")
          entry.authorize?.()
        },
        (value) => {
          if (
            entry.generation !== generation ||
            ![...entry.watchers.values()].some((until) => until >= Date.now())
          )
            return
          // Latest-frame delivery: no queue of old images when UI/transport is busy.
          entry.latest = value
          // Source-clock 60 fps slots, the most the host publishes; a faster
          // source or late delivery cannot read as a viewer shortfall.
          const slot = Math.floor(value.capturedAt / (1000 / 60))
          if (slot !== entry.sourceSlot) {
            entry.sourceSlot = slot
            entry.sourceFrames++
          }
          if (entry.frameTimer) return
          const flush = () => {
            entry.frameTimer = undefined
            const latest = entry.latest
            entry.latest = undefined
            if (!latest) return
            const now = performance.now()
            entry.nextFrameAt = Math.max((entry.nextFrameAt ?? now) + 1000 / 60, now)
            this.frame(entry, { bytes: latest.bytes, mimeType: "image/jpeg" }, latest.capturedAt, entry.sourceFrames)
            // An event per frame only for a watcher that still reads on events (a desktop from before held reads).
            if ([...entry.watchers.keys()].some((id) => !entry.held.has(id))) this.changed(entry.preview.activity)
          }
          const remaining =
            (entry.nextFrameAt ?? -Infinity) - performance.now()
          if (remaining <= 0) flush()
          else {
            entry.frameTimer = setTimeout(flush, Math.ceil(remaining))
            entry.frameTimer.unref()
          }
        },
        () => {
          if (entry.generation === generation) this.stop(entry)
        },
        () => this.ownSize(entry)
      )
      .then(async (stop) => {
        if (entry.generation !== generation || !entry.watchers.size)
          await stop()
        else {
          entry.stopStream = stop
          void this.tap(entry, generation)
        }
      })
      .catch(() => {
        // Preview cannot fail, replay or retarget agent input.
      })
      .finally(() => {
        entry.starting = undefined
        if (entry.generation !== generation && entry.watchers.size)
          this.capture(entry)
      })
  }

  /**
   * Has the tab's frames sent to a stream of the frame server as well, so windows take them without this thread: by the
   * extension's native host, or by the frame server's own screencast of a browser reached over its debugging port.
   * Nothing when there's no frame server or the tab's browser can't (the desk browser, an older native host).
   */
  private async tap(entry: PreviewEntry, generation: number) {
    const { target } = entry
    const owner = entry.owner ?? entry.preview.activity.conversationId
    const tapping = this.browser.previewTap
    if (!this.frames || !target || !tapping || entry.tap) return
    const current = () => entry.generation === generation && entry.stopStream !== undefined && entry.target === target
    const frames = this.frames
    const opened = await frames.open().catch(() => undefined)
    if (!opened) return
    const casting = frames.cast
    // A tab the frame server screencasts itself (a browser reached over its debugging port): sized to the viewers, and
    // if it's lost (the browser connection or the tab gone), the windows go back to this thread's reads.
    let casts = false
    const cast = casting && ((source: CastSource) => {
      casts = true
      return casting.call(frames, opened.stream, source, () => this.demand(entry, true), () => {
        if (entry.tap?.stream === opened.stream) this.untap(entry)
      })
    })
    let tapped = false
    if (current())
      tapped = await tapping.call(this.browser, owner, target, () => {
        if (!current()) throw new Error("Preview target changed")
        entry.authorize?.()
      }, { socket: opened.socket, stream: opened.stream, key: opened.inKey, ...(cast && { cast }) }).catch(() => false)
    if (!tapped || !current() || entry.tap) {
      this.frames.close(opened.stream)
      if (tapped) void this.browser.previewUntap?.(owner, target, opened.stream).catch(() => {})
      return
    }
    entry.tap = { stream: opened.stream, outKey: opened.outKey, owner, target, cast: casts }
    // A window waiting for its next frame hears where frames come from now.
    this.wake(entry)
    if (casts) this.refit(entry)
  }

  /** The agent closed a tab: a preview showing it ends. */
  closed(conversationId: string, target: Pick<BrowserTarget, "browser" | "tab"> & Partial<Pick<BrowserTarget, "lease" | "generation">>) {
    const shown = this.entries.get(conversationId)?.target
    if (shown?.browser === target.browser && shown.tab === target.tab &&
      (target.lease === undefined || shown.lease === target.lease) &&
      (target.generation === undefined || shown.generation === target.generation)) this.end(conversationId)
  }

  /** A binding's grant ended with its Local Control session: what it was showing ends too. */
  revoked(conversationId: string, bindingId: string) {
    const entry = this.entries.get(conversationId)
    if (entry && (entry.owner === undefined || entry.owner === bindingId)) this.end(conversationId)
  }

  /** Remove the preview and tell viewers, so the card leaves at once instead of at its next read. */
  private end(conversationId: string) {
    const activity = this.entries.get(conversationId)?.preview.activity
    this.remove(conversationId)
    if (activity) this.changed({ ...activity, sourceEnded: true, updatedAt: Date.now() })
  }

  remove(conversationId: string) {
    const entry = this.entries.get(conversationId)
    if (entry) {
      entry.picking?.abort()
      entry.target = undefined
      entry.watchers.clear()
      entry.clients.clear()
      this.stop(entry)
      entry.video?.end({ kind: "gone", reason: "The preview ended" })
    }
    if (entry?.publish) clearTimeout(entry.publish)
    this.entries.delete(conversationId)
  }

  close() {
    for (const id of this.entries.keys()) this.remove(id)
  }
}
