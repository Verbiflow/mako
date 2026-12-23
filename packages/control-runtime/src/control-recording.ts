import { z } from "zod"
import { Mp4Writer, mp4KeyFrameGap, mp4Units, readMp4, retimeMp4 } from "./mp4.js"
import { onLinux, onMac } from "./platform.js"
import { VideoHelper } from "./video-helper.js"
import { RecordingEncoder } from "./recording-encoder.js"
import { RECORDING_COMPOSITE_VERSION, videoHelperFeatures } from "./video-helper-composite.js"
import { recordingEncoder, RecordingEncoderProcess, recordingVideoEncoding } from "./recording-encoder-process.js"
import {
  mkdir,
  mkdtemp,
  writeFile,
  readFile,
  stat,
  rename,
  readdir,
  realpath,
  open,
  rm,
  type FileHandle,
} from "node:fs/promises"
import { join, isAbsolute } from "node:path"
import { randomUUID } from "node:crypto"
import { performance } from "node:perf_hooks"
import { heavy } from "./heavy-packages.js"
import { imageSize } from "image-size"
import { RecordingRenderer, poseKey, recordingPoint, roundPose, type RecordingOverlay } from "./recording-render.js"
import {
  HINT_LOOKAHEAD_MS,
  MOTION_LOOKAHEAD_MS,
  PRESS_MS,
  PRESS_SQUASH_MS,
  captionAt,
  nextMotionAt,
  pointerAt,
  recordingPointerAt,
  zoomAt,
  type KeySample,
} from "./recording-motion.js"
import {
  RECORDING_IDLE_HOLD_MS,
  RecordingOptionsSchema,
  recordingTrimGuidance,
  type RecordingOptions,
  type RecordingReceipt,
  type ControlTarget,
} from "@mako/control/control"
import { controlRecordingsRoot } from "@mako/control/program"

function recordingImageSize(bytes: Buffer) {
  try {
    return imageSize(bytes)
  } catch (cause) {
    throw new Error("Invalid recording frame: unsupported or corrupt image", { cause })
  }
}
interface Frame {
  file?: string
  firstOutputFrame?: number
  at: number
  width: number
  height: number
  viewportWidth?: number
  viewportHeight?: number
  pageScaleFactor?: number
  offsetTop?: number
  capturedAt?: number
}
interface Pointer {
  at: number
  x: number
  y: number
  pressed: boolean
}
interface QueuedImage {
  bytes: Buffer
  frame: Frame
  /** Whether this picture differs from the last one that counted as a change; a blinking caret doesn't. Worked out
   * beside storing, so a slow thumbnail never holds the encoder up waiting for a frame. */
  significant: Promise<boolean>
}

/** A change smaller than this in a 128-wide thumbnail is not activity: a caret's blink, a spinner's turn. */
const SIGNIFICANT_LEVEL = 28
const SIGNIFICANT_MEAN = 3
const SIGNIFICANT_CELLS = 3
const SIGNIFICANT_PEAK = 90

/** Whether two thumbnails differ by more than a caret or spinner: several clearly changed cells, one stark one, or
 * a faint change over much of the picture. */
function differs(thumbnail: Buffer, reference: Buffer) {
  let cells = 0,
    peak = 0,
    total = 0
  for (let index = 0; index < thumbnail.length; index++) {
    const difference = Math.abs(thumbnail[index]! - reference[index]!)
    total += difference
    if (difference > SIGNIFICANT_LEVEL) cells++
    if (difference > peak) peak = difference
  }
  return cells >= SIGNIFICANT_CELLS || peak > SIGNIFICANT_PEAK || total / thumbnail.length > SIGNIFICANT_MEAN
}

/** What changes the picture's overlay from one slot to the next; equal keys draw the same pixels. */
function overlayKey(overlay: RecordingOverlay, at: number) {
  const pose = overlay.pose ? roundPose(overlay.pose) : undefined
  const pointer = pose ? `${Math.round(pose.x * 4)},${Math.round(pose.y * 4)},${poseKey(pose)}` : ""
  const press = [...(overlay.earlierTaps ?? []), overlay.press].map((tap) =>
    tap ? `${tap.at},${Math.floor(((at - tap.at) / PRESS_MS) * 16)},${at - tap.at < PRESS_SQUASH_MS}` : ""
  ).join("/")
  const zoom = overlay.zoom ? `${Math.round(overlay.zoom.scale * 2000)},${Math.round(overlay.zoom.x)},${Math.round(overlay.zoom.y)}` : ""
  return `${pointer}|${press}|${overlay.caption ?? ""}|${zoom}`
}

/** The last click and key hint a recording drew. */
interface ShownOverlay {
  pressAt?: number
  caption: string
}

/**
 * What counts as activity for idle trimming: the pointer moving, a new click, a new or longer key hint, a zoom. A
 * ripple fading, a hint going away or the pointer settling after a click is the tail of an action, not a new one:
 * `shown` is the last click and hint drawn, so their going away changes nothing here.
 */
function activityKey(overlay: RecordingOverlay, shown: ShownOverlay) {
  const pose = overlay.pose
  const pointer = pose ? `${Math.round(pose.x * 4)},${Math.round(pose.y * 4)},${Math.round(pose.opacity * 8)}` : ""
  const zoom = overlay.zoom ? `${Math.round(overlay.zoom.scale * 2000)},${Math.round(overlay.zoom.x)},${Math.round(overlay.zoom.y)}` : ""
  return `${pointer}|${overlay.press?.at ?? shown.pressAt ?? ""}|${overlay.caption ?? shown.caption}|${zoom}`
}
interface IncomingFrame {
  data: Buffer
  width: number
  height: number
  metadata: {
    pageScaleFactor?: number
    offsetTop?: number
    capturedAt?: number
  }
}

function sameVideoImage(a: { bytes: Buffer; frame: Frame }, b: { bytes: Buffer; frame: Frame }) {
  return a.bytes.equals(b.bytes) &&
    a.frame.viewportWidth === b.frame.viewportWidth &&
    a.frame.viewportHeight === b.frame.viewportHeight &&
    a.frame.pageScaleFactor === b.frame.pageScaleFactor &&
    a.frame.offsetTop === b.frame.offsetTop
}

/** Explicit recording only. Frames and action evidence never enter model context. */
export class ControlRecording {
  readonly id = randomUUID()
  private startedAt = Date.now()
  private start = performance.now()
  private endedAt: number | undefined
  private state: RecordingReceipt["status"] = "recording"
  private error: string | undefined
  private readonly frames: Frame[] = []
  private readonly pointers: Pointer[] = []
  /** Browser inputs in the fixed picture, separate from the unmodified dispatch journal. */
  private readonly picturePointers: Pointer[] = []
  private readonly keys: KeySample[] = []
  /** The thumbnail of the last picture that counted as a change, for idle trimming. */
  private reference: Buffer | undefined
  /** The one before it: a picture that only returns to it is a blink, not a change. */
  private formerReference: Buffer | undefined
  private significance: Promise<void> = Promise.resolve()
  /** The last picture encoded, for the poster. */
  private lastPicture: QueuedImage | undefined
  private readonly renderer = new RecordingRenderer()
  private encoder?: RecordingEncoder
  private videoEncoding?: ReturnType<typeof recordingVideoEncoding>
  private journal?: FileHandle
  private live?: Promise<void>
  private firstWrite?: {
    promise: Promise<void>
    resolve: () => void
    reject: (error: Error) => void
  }
  private readonly videoQueue: QueuedImage[] = []
  private queuedVideoBytes = 0
  private videoWake?: () => void
  private outputFrames = 0
  private skippedFrameSlots = 0
  private unchangedFrameSlots = 0
  private sourceEnded = false
  private encodedDurationMs?: number
  private encodedFrames?: number
  private journalPointers = 0
  private journalKeys = 0
  private poster: string | undefined
  /** Why a native video kept its idle time, when trimming was asked for. */
  private idleKept: string | undefined
  /** Still stretches cut from the video, by the wall-clock time each cut starts. */
  private readonly idleTrims: { at: number; videoAt: number; trimmedMs: number }[] = []
  private readonly encodingTiming = {
    frames: 0,
    waitsOverFrameBudget: 0,
    maxScheduleLagMs: 0,
    maxWorkerWaitMs: 0,
    maxRenderMs: 0,
    maxPipeMs: 0,
    maxQueuedFrames: 0,
    maxQueuedBytes: 0,
    workerWaitMs: 0,
    renderMs: 0,
    pipeMs: 0,
    changedFrames: 0,
    sourceMetadataMs: 0,
    journalWriteMs: 0,
    // One sample per encoded second, bounded by the recording duration limit.
    progress: new Array<{
      atMs: number
      frames: number
      renderMs: number
      pipeMs: number
      workerWaitMs: number
      scheduleLagMs: number
    }>(),
  }
  private dropped = 0
  private writing: Promise<void> | undefined
  /** A validated picture waiting for its journal write. Its geometry already applies to new input,
   * and the encoder waits for its pixels from the capture timestamp onward. */
  private storingFrame: Frame | undefined
  private pendingFrame: IncomingFrame | undefined
  private frameTimer: ReturnType<typeof setTimeout> | undefined
  private nextWriteAt = -Infinity
  private sampled = 0
  private finishing: Promise<void> | undefined
  private captureStopped: Promise<void | string> | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private sourceVideo: string | undefined
  private sourceFrames: number | undefined
  private video: string | undefined
  /** The longest stretch from a key frame of the finished video to the next or to its end, in seconds. */
  private keyFrameGap: number | undefined
  private timeline: string | undefined
  private dimensions: RecordingReceipt["dimensions"]
  readonly target: ControlTarget
  readonly directory: string
  private readonly options: ReturnType<typeof RecordingOptionsSchema.parse> & {
    fps: number
  }
  private readonly onStop: () => Promise<void | string>
  private constructor(
    target: ControlTarget,
    directory: string,
    options: ReturnType<typeof RecordingOptionsSchema.parse> & { fps: number },
    onStop: () => Promise<void | string>
  ) {
    this.target = target
    this.directory = directory
    this.options = options
    this.onStop = onStop
  }

  static async create(
    target: ControlTarget,
    input: RecordingOptions,
    onStop: () => Promise<void | string>
  ) {
    const parsed = RecordingOptionsSchema.parse(input)
    const options = {
      ...parsed,
      fps: parsed.fps ?? (target.kind === "page" ? 60 : 30),
    }
    const root = options.directory ?? controlRecordingsRoot()
    if (!isAbsolute(root))
      throw new Error("Recording directory must be absolute")
    // Preflight before the capture stream starts; no silent screenshots-only fallback.
    const encoding = recordingVideoEncoding()
    if (target.kind === "page") recordingEncoder()
    await mkdir(root, { recursive: true, mode: 0o700 })
    const directory = await mkdtemp(join(await realpath(root), "recording-"))
    const recording = new ControlRecording(target, directory, options, onStop)
    if (target.kind === "page") {
      recording.videoEncoding = encoding
      recording.encoder = new RecordingEncoder(directory, (reason) => {
        recording.firstWrite?.reject(new Error(reason))
        void recording.stop(reason)
      })
      try {
        await recording.encoder.ready
      } catch (error) {
        await recording.stop("Recording worker could not start")
        await recording.settled()
        throw error
      }
      // Loading the worker is startup work, not captured time. Complete it
      // before subscribing so capture does not begin with a frozen first frame.
      recording.start = performance.now()
      recording.startedAt = Date.now()
    }
    recording.timer = setTimeout(() => {
      void recording.stop("Recording reached its duration limit")
    }, options.maxDurationMs)
    recording.timer.unref()
    return recording
  }
  receipt(): RecordingReceipt {
    const receipt: RecordingReceipt = {
      id: this.id,
      target: this.target,
      status: this.state,
      directory: this.directory,
      startedAt: this.startedAt,
      durationMs: this.endedAt ?? performance.now() - this.start,
      frames: this.sourceFrames ?? this.frames.length,
      droppedFrames: this.dropped,
      sampledFrames: this.sampled,
    }
    if (this.encoder) receipt.frameRate = {
      requestedFps: this.options.fps,
      encodedFps: (this.encodedFrames ?? this.outputFrames) * 1000 /
        Math.max(1, this.encodedDurationMs ?? receipt.durationMs),
      skippedFrameSlots: this.skippedFrameSlots,
      unchangedFrameSlots: this.unchangedFrameSlots,
    }
    if (this.video) {
      receipt.video = this.video
      receipt.trim = recordingTrimGuidance(this.keyFrameGap)
    }
    if (this.poster) receipt.poster = this.poster
    if (this.timeline) receipt.timeline = this.timeline
    if (this.dimensions) receipt.dimensions = this.dimensions
    if (this.encodedDurationMs !== undefined)
      receipt.encodedDurationMs = this.encodedDurationMs
    if (this.encodedFrames !== undefined)
      receipt.encodedFrames = this.encodedFrames
    if (this.idleTrims.length)
      receipt.idleTrimmedMs = this.idleTrims.reduce((total, trim) => total + trim.trimmedMs, 0)
    if (this.error) receipt.error = this.error
    return receipt
  }
  markStarted() {
    this.startedAt = Date.now()
    this.start = performance.now()
  }
  async attachVideo(path: string) {
    if (path !== join(this.directory, "recording.mp4"))
      throw new Error("Native video path does not match this recording")
    // Read back as it is: its size, length and frame count, without decoding it.
    const video = await readMp4(path)
    if (!video) throw new Error("The native capture's video isn't a readable MP4")
    const width = z.number().int().positive().max(16_384).parse(video.width)
    const height = z.number().int().positive().max(16_384).parse(video.height)
    this.endedAt = z.number().positive().max(610_000).parse(video.duration * 1000)
    this.sourceFrames = video.packets.length
    // These points are emitted at the native event-posting boundary, independent
    // of AX/screenshot capture. Pre-action element centers are never substituted.
    if (this.options.cursor) {
      const entries = (await readdir(this.directory))
        .filter((name) => /^turn-[0-9]{5}$/.test(name))
        .sort()
      if (entries.length > 20_000)
        throw new Error("Native recording exceeded its action budget")
      const actionSchema = z.object({
        pointer_dispatches: z
          .array(
            z.object({
              at_ms: z.number().nonnegative(),
              x: z.number().min(0).max(1),
              y: z.number().min(0).max(1),
              pressed: z.boolean(),
            })
          )
          .max(2048),
      })
      for (const entry of entries) {
        const actionPath = join(this.directory, entry, "action.json")
        if ((await stat(actionPath)).size > 1_048_576) continue
        const action = actionSchema.safeParse(
          JSON.parse(await readFile(actionPath, "utf8"))
        )
        if (!action.success) continue
        for (const point of action.data.pointer_dispatches) {
          if (point.at_ms <= this.endedAt)
            this.pointers.push({
              at: point.at_ms,
              x: point.x * width,
              y: point.y * height,
              pressed: point.pressed,
            })
          if (this.pointers.length > 20_000)
            throw new Error("Native recording exceeded its pointer budget")
        }
      }
      this.pointers.sort((a, b) => a.at - b.at)
    }
    // The driver writes frames only when the window changes, so its video has
    // a variable rate; that plays as it is. It is re-encoded only to draw
    // pointer events onto it.
    const playable =
      !this.pointers.length &&
      Math.max(width, height) <= this.options.maxSide &&
      video.codec?.startsWith("avc1.") === true
    this.sourceVideo = join(this.directory, "source.mp4")
    await rename(path, this.sourceVideo)
    if (this.options.idle === "trim") {
      const trimmed = join(this.directory, playable ? "recording.mp4" : "source-trimmed.mp4")
      if (await this.trimNativeIdle(this.sourceVideo, trimmed)) {
        if (!playable) this.sourceVideo = trimmed
        else await rm(this.sourceVideo)
      }
    }
    if (playable) {
      this.dimensions = { width, height }
      if (!this.idleTrims.length) await rename(this.sourceVideo, path)
      this.video = path
      return
    }
    const file = "cursor-background.png"
    const sizeScale = Math.min(
      1,
      this.options.maxSide / Math.max(width, height)
    )
    const sharp = await heavy.sharp.load("recording frame")
    await sharp({
      create: {
        width: Math.max(2, Math.round(width * sizeScale)),
        height: Math.max(2, Math.round(height * sizeScale)),
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .png()
      .toFile(join(this.directory, file))
    this.frames.push({ file, at: 0, width, height })
  }
  pointer(point: {
    x: number
    y: number
    pressed: boolean
    dispatchedAt?: number
  }) {
    if (this.state !== "recording" || !this.options.cursor) return
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return
    if (this.pointers.length >= 20_000) {
      void this.stop("Recording reached its action limit")
      return
    }
    const sample = {
      at: Math.max(0, (point.dispatchedAt ?? performance.now()) - this.start),
      x: point.x,
      y: point.y,
      pressed: point.pressed,
    }
    this.pointers.push(sample)
    const frame = this.storingFrame ?? this.frames.at(-1)
    const size = this.dimensions
    this.picturePointers.push(frame && size
      ? { ...sample, ...recordingPoint(frame, sample, size.width, size.height) }
      : sample)
  }
  /** A key the agent pressed or text it inserted, for the recording's key hints. Secret text arrives masked. */
  key(event: { text?: string; key?: string; dispatchedAt?: number }) {
    if (this.state !== "recording" || !this.options.keys) return
    if ((event.text === undefined && !event.key) || this.keys.length >= 20_000) return
    this.keys.push({
      at: Math.max(0, (event.dispatchedAt ?? performance.now()) - this.start),
      ...(event.text !== undefined ? { text: event.text.slice(0, 200) } : { key: event.key!.slice(0, 24) }),
    })
  }
  frame(
    data: Buffer,
    width: number,
    height: number,
    metadata: {
      pageScaleFactor?: number
      offsetTop?: number
      capturedAt?: number
    } = {}
  ): Promise<void> {
    if (this.state !== "recording") return Promise.resolve()
    if (this.pendingFrame) this.sampled++
    this.pendingFrame = {
      data,
      width,
      height,
      metadata: { ...metadata, capturedAt: metadata.capturedAt ?? Date.now() },
    }
    return this.flushFrame()
  }
  private flushFrame(): Promise<void> {
    if (this.writing) return this.writing
    if (this.state !== "recording" || !this.pendingFrame)
      return Promise.resolve()
    const remaining = this.nextWriteAt - performance.now()
    if (remaining > 0) {
      if (!this.frameTimer)
        this.frameTimer = setTimeout(() => {
          this.frameTimer = undefined
          void this.flushFrame()
        }, Math.ceil(remaining))
      return Promise.resolve()
    }
    const pending = this.pendingFrame
    this.pendingFrame = undefined
    clearTimeout(this.frameTimer)
    this.frameTimer = undefined
    return this.storeFrame(pending)
  }
  private storeFrame({
    data,
    width,
    height,
    metadata,
  }: IncomingFrame): Promise<void> {
    const interval = 1000 / this.options.fps
    // Keep cadence when a timer fires late; never queue old frames to catch up.
    const now = performance.now()
    this.nextWriteAt =
      this.nextWriteAt === -Infinity
        ? now + interval
        : Math.max(this.nextWriteAt + interval, now)
    if (
      data.length > 9_000_000 ||
      this.frames.length >=
        Math.ceil((this.options.maxDurationMs * this.options.fps) / 1000) + 2
    ) {
      void this.stop("Recording reached its frame or storage limit")
      return Promise.resolve()
    }
    const receivedAt = performance.now() - this.start
    const capturedAt =
      metadata.capturedAt === undefined
        ? receivedAt
        : metadata.capturedAt - this.startedAt
    const at =
      capturedAt >= 0 && capturedAt <= receivedAt + 100
        ? capturedAt
        : receivedAt
    if (this.frames.length && at < this.frames[this.frames.length - 1]!.at) {
      this.dropped++
      return Promise.resolve()
    }
    const bytes = data
    this.writing = (async () => {
      const metadataStart = performance.now()
      // Capture already uses this bounded header reader. Do not dispatch a
      // second libvips job just for dimensions on every received frame; the
      // encoder still decodes and validates pixels before acknowledging them.
      const imageMetadata = recordingImageSize(bytes)
      this.encodingTiming.sourceMetadataMs += performance.now() - metadataStart
      if (
        !imageMetadata.width ||
        !imageMetadata.height ||
        imageMetadata.width * imageMetadata.height > 16_000_000 ||
        width <= 0 ||
        height <= 0 ||
        !Number.isFinite(width) ||
        !Number.isFinite(height)
      )
        throw new Error("Invalid recording frame geometry")
      const frame: Frame = {
        at,
        width: imageMetadata.width,
        height: imageMetadata.height,
        viewportWidth: width,
        viewportHeight: height,
        ...metadata,
      }
      this.storingFrame = frame
      if (!this.dimensions) {
        let resolve!: () => void, reject!: (error: Error) => void
        const promise = new Promise<void>((yes, no) => {
          resolve = yes
          reject = no
        })
        this.firstWrite = { promise, resolve, reject }
        void promise.catch(() => {})
        const scale = Math.min(
          1,
          this.options.maxSide / Math.max(width, height)
        )
        this.dimensions = {
          width: Math.max(2, Math.floor((width * scale) / 2) * 2),
          height: Math.max(2, Math.floor((height * scale) / 2) * 2),
        }
        this.journal = await open(
          join(this.directory, "timeline.jsonl"),
          "wx",
          0o600
        )
        this.timeline = join(this.directory, "timeline.jsonl")
        await this.journal.writeFile(
          JSON.stringify({
            version: 4,
            target: this.target,
            startedAt: this.startedAt,
            fps: this.options.fps,
            outputTiming: "presentation-timestamps",
            dimensions: this.dimensions,
          }) + "\n"
        )
        await this.encoder!.initialize(
          this.dimensions.width,
          this.dimensions.height,
          this.options.fps
        )
      }
      const index = this.frames.length
      const tail = this.videoQueue.at(-1)
      // Exact repeated pixels add no transition. Keep the first timestamp and
      // still journal every source observation and pointer event. Never merge
      // across a different intervening image or geometry.
      const repeated = tail !== undefined && sameVideoImage(tail, { bytes, frame })
      const queued: QueuedImage = { bytes, frame, significant: repeated ? Promise.resolve(false) : this.significant(bytes, frame) }
      // Keep source history within a strict budget. When the encoder cannot
      // keep up, retain the newest samples and report evictions. Timestamps hold
      // the last encoded image across the gap; neither speed nor sharpness changes.
      while (!repeated && this.videoQueue.length && (
        this.videoQueue.length >= Math.ceil(this.options.fps * 2) + 2 ||
        this.queuedVideoBytes + bytes.length > 32 * 1024 * 1024
      )) {
        this.queuedVideoBytes -= this.videoQueue.shift()!.bytes.length
        this.dropped++
      }
      const pointerEnd = this.pointers.length
      const keyEnd = this.keys.length
      const journalStart = performance.now()
      await this.journal!.writeFile(
        JSON.stringify({
          frame: { ...frame, index },
          pointer: this.pointers.slice(this.journalPointers, pointerEnd),
          ...(keyEnd > this.journalKeys && { keys: this.keys.slice(this.journalKeys, keyEnd) }),
        }) + "\n"
      )
      this.encodingTiming.journalWriteMs += performance.now() - journalStart
      this.journalPointers = pointerEnd
      this.journalKeys = keyEnd
      this.frames.push(frame)
      if (!repeated) {
        this.videoQueue.push(queued)
        this.queuedVideoBytes += bytes.length
      }
      this.storingFrame = undefined
      this.encodingTiming.maxQueuedFrames = Math.max(
        this.encodingTiming.maxQueuedFrames,
        this.videoQueue.length
      )
      this.encodingTiming.maxQueuedBytes = Math.max(
        this.encodingTiming.maxQueuedBytes,
        this.queuedVideoBytes
      )
      this.videoWake?.()
      this.live ??= this.encodeLive().catch((error) => {
        const reason =
          error instanceof Error ? error.message : "Live video encoding failed"
        this.firstWrite?.reject(new Error(reason))
        this.encoder?.abort(reason)
        void this.stop(reason)
      })
      if (index === 0) await this.firstWrite!.promise
    })()
      .catch((error) => {
        void this.stop(
          error instanceof Error ? error.message : "Recording frame failed"
        )
      })
      .finally(() => {
        this.writing = undefined
        if (this.storingFrame !== undefined) {
          this.storingFrame = undefined
          this.videoWake?.()
        }
        void this.flushFrame()
      })
    return this.writing
  }
  async stop(reason?: string): Promise<RecordingReceipt> {
    if (this.finishing) return this.receipt()
    this.endedAt = performance.now() - this.start
    this.state = "finalizing"
    this.error = reason
    clearTimeout(this.timer)
    clearTimeout(this.frameTimer)
    this.finishing = (async () => {
      this.captureStopped = this.onStop()
      const cleanup = await this.captureStopped
      if (cleanup && !this.error) this.error = cleanup
      await this.writing
      const pending = this.pendingFrame
      this.pendingFrame = undefined
      if (pending) await this.storeFrame(pending)
      this.sourceEnded = true
      this.videoWake?.()
      await this.live
      if (this.encoder) {
        const result = await this.encoder.finish()
        this.video = result.path
        this.encodedDurationMs = result.durationMs
        if (this.video) await this.writePoster()
        this.encodedFrames = result.retainedFrames ?? this.outputFrames
        if (result.error) this.error ??= result.error
      } else if (!this.video) await this.encodeNativeOverlay()
      if (this.video) this.keyFrameGap = await mp4KeyFrameGap(this.video)
      this.timeline = join(this.directory, "timeline.json")
      await writeFile(
        this.timeline,
        JSON.stringify(
          {
            version: 4,
            name: this.options.name,
            target: this.target,
            pointerTiming:
              this.target.kind === "window"
                ? "native-event-post; dispatch does not confirm application acceptance"
                : "host-dispatch; dispatch does not confirm application acceptance",
            startedAt: this.startedAt,
            durationMs: this.endedAt,
            frames: this.frames,
            encodedFrames: this.encodedFrames ?? this.sourceFrames,
            submittedFrames: this.encoder ? this.outputFrames : undefined,
            encodingTiming: this.encoder ? this.encodingTiming : undefined,
            frameRate: this.receipt().frameRate,
            outputTiming: this.encoder ? "presentation-timestamps" : "native-capture",
            // Frame and pointer times are wall-clock. Video time is wall-clock
            // time less every cut that starts before it.
            idle: { mode: this.options.idle, holdMs: RECORDING_IDLE_HOLD_MS, trims: this.idleTrims, kept: this.idleKept ?? null },
            videoEncoding: this.videoEncoding,
            encodedDurationMs: this.encodedDurationMs,
            pointer: this.pointers,
            keys: this.keys,
            droppedFrames: this.dropped,
            sampledFrames: this.sampled,
            fps: this.options.fps,
            interruption: this.error ?? null,
          },
          null,
          2
        ),
        { mode: 0o600 }
      )
      this.state = this.error ? "interrupted" : "finished"
    })()
      .catch((error) => {
        this.state = "failed"
        this.error ??=
          error instanceof Error
            ? error.message
            : "Recording finalization failed"
      })
      .finally(async () => {
        this.sourceEnded = true
        this.videoWake?.()
        if (this.state === "failed")
          this.encoder?.abort(this.error ?? "Recording cleanup")
        await this.live
        await this.encoder?.finish().catch(() => {})
        await this.journal
          ?.writeFile(
            JSON.stringify({
              end: this.receipt(),
              pointer: this.pointers.slice(this.journalPointers),
            }) + "\n"
          )
          .catch(() => {})
        await this.journal?.close().catch(() => {})
        this.videoQueue.length = 0
        this.queuedVideoBytes = 0
      })
    return this.receipt()
  }
  async release(reason: string) {
    await this.stop(reason)
    await this.captureStopped?.catch(() => {})
  }
  async settled() {
    await this.finishing
    return this.receipt()
  }
  /** Browser samples already live in the fixed output picture. Native overlays use the driver's clock and size. */
  private overlayAt(at: number, view: { width: number; height: number }, native?: readonly Pointer[]): RecordingOverlay {
    const overlay: RecordingOverlay = native
      ? pointerAt(native, at, view)
      : recordingPointerAt(this.picturePointers, at, view)
    if (this.options.keys) overlay.caption = captionAt(this.keys, at)
    if (!native && this.options.zoom) overlay.zoom = zoomAt(this.picturePointers, at)
    return overlay
  }
  /**
   * Whether a picture is a change worth showing in a trimmed recording. A blinking caret or a turning spinner alters a
   * few pixels and would otherwise keep every still stretch from being cut. Compared with the last significant
   * picture, so a slow fade still counts once it adds up.
   */
  private significant(bytes: Buffer, frame: Frame): Promise<boolean> {
    if (this.options.idle !== "trim") return Promise.resolve(true)
    // Thumbnails are made in parallel and compared in arrival order.
    const thumbnail = heavy.sharp.load("recording frame").then((sharp) => sharp(bytes)
      .resize(128, Math.max(2, Math.round((128 * frame.height) / frame.width)), { fit: "fill" })
      .removeAlpha()
      .raw()
      .toBuffer())
    const compared = this.significance.then(async () => this.compare(await thumbnail))
    // A thumbnail that fails counts as a change: trimming less is the safe side.
    this.significance = compared.then(() => {}, () => {})
    return compared.catch(() => true)
  }
  private compare(thumbnail: Buffer) {
    const reference = this.reference
    if (!reference || reference.length !== thumbnail.length) {
      this.formerReference = undefined
      this.reference = thumbnail
      return true
    }
    const significant = differs(thumbnail, reference) &&
      (this.formerReference?.length !== thumbnail.length || differs(thumbnail, this.formerReference))
    if (significant) {
      this.formerReference = reference
      this.reference = thumbnail
    }
    return significant
  }
  /** A still of the last picture with its overlay, beside the video. A poster is a convenience: failing to make one fails nothing. */
  private async writePoster() {
    const last = this.lastPicture
    if (!last || !this.dimensions) return
    try {
      const at = this.endedAt ?? last.frame.at
      const overlay = this.overlayAt(at, this.dimensions)
      delete overlay.press
      delete overlay.earlierTaps
      const pixels = await this.renderer.render(last.bytes, this.dimensions, at, overlay, this.dimensions.width, this.dimensions.height, "rgb")
      const sharp = await heavy.sharp.load("recording frame")
      const poster = join(this.directory, "poster.jpg")
      await sharp(pixels, { raw: { width: this.dimensions.width, height: this.dimensions.height, channels: 3 } })
        .jpeg({ quality: 88, mozjpeg: true })
        .toFile(poster)
      this.poster = poster
    } catch {
      // The video stands without it.
    }
  }
  /** Presentation time follows capture time, independently of encoding rate.
   * Source gaps hold the last image; catching up never speeds up the video.
   * Encoding trails capture by the motion lookahead, so a glide can be drawn
   * before the input it leads into. */
  private async encodeLive() {
    const encoder = this.encoder!
    const dimensions = this.dimensions!
    const interval = 1000 / this.options.fps
    // The pointer glides into each input before it lands.
    const lookahead = this.options.cursor ? MOTION_LOOKAHEAD_MS : this.options.keys || this.options.zoom ? HINT_LOOKAHEAD_MS : 0
    let current: QueuedImage | undefined
    const shown: ShownOverlay = { caption: "" }
    let previousState = "",
      previousActivity = "",
      imageRevision = 0,
      significantRevision = 0,
      previousSignificantRevision = 0
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer)
          if (this.videoWake === wake) this.videoWake = undefined
          resolve()
        }
        const timer = setTimeout(wake, Math.max(1, ms))
        this.videoWake = wake
      })
    let submittedFrames = 0
    let nextOrdinal = 0
    let lastSubmittedAt = -Infinity
    let lastChangeAt = 0
    let trimmed = 0
    let sealCopies = 0
    const trim = this.options.idle === "trim"
    let nextProgressAt = 1000
    const pending: Promise<void>[] = []
    try {
      for (;;) {
        if (pending.length === 2) await pending.shift()
        const finalCount = Math.max(
          1,
          Math.ceil((this.endedAt ?? 0) / interval)
        )
        if (this.sourceEnded && lastSubmittedAt >= (finalCount - 1) * interval) break
        // The newest slot is the lookahead behind the clock, and stays there once the source ends: the slots after it
        // are walked one by one, so motion drawn ahead of the last input is kept.
        const elapsed = Math.max(0, Math.min(this.endedAt ?? Infinity, performance.now() - this.start) - lookahead)
        const due = Math.max(0, Math.floor(elapsed / interval))
        // Start at zero even when initial capture/encoder startup is slow. Later
        // backpressure skips old opportunities rather than building a catch-up
        // loop. Preserve a final sample so the retained duration matches capture.
        let ordinal = submittedFrames === 0 ? 0 : Math.max(nextOrdinal, due)
        if (this.sourceEnded) ordinal = Math.min(ordinal, finalCount - 1)
        // Retain transient states during a short stall when history still fits;
        // do not lose a popup merely because identical opportunities were skipped.
        // Sustained pressure trails capture by at most two seconds and skips the
        // oldest history evenly. Jumping to the present would freeze the video
        // for the whole backlog.
        const nextChangeAt = Math.min(
          this.videoQueue[0]?.frame.at ?? Infinity,
          current ? nextMotionAt(this.picturePointers, this.options.keys ? this.keys : [], nextOrdinal * interval, dimensions, this.options.zoom) : Infinity
        )
        if (current && Number.isFinite(nextChangeAt)) {
          const changeOrdinal = Math.max(nextOrdinal, Math.ceil(nextChangeAt / interval))
          // The retained history is two seconds of capture, the lookahead included.
          const oldestOrdinal = Math.ceil((elapsed + lookahead - 2000) / interval)
          ordinal = Math.min(ordinal, Math.max(changeOrdinal, oldestOrdinal))
        }
        const at = ordinal * interval
        if (
          !this.sourceEnded &&
          this.endedAt !== undefined &&
          at >= this.endedAt
        ) {
          await wait(interval)
          continue
        }
        const remaining = this.start + at + (submittedFrames > 0 ? lookahead : 0) - performance.now()
        if (!this.sourceEnded && remaining > 0) {
          await wait(remaining)
          continue
        }
        // A frame from this slot's time or before is still on its way into the queue: wait for it (`storingFrame`).
        if (!this.sourceEnded && this.storingFrame !== undefined && this.storingFrame.at <= at) {
          await wait(interval)
          continue
        }
        this.skippedFrameSlots += Math.max(0, ordinal - nextOrdinal)
        // Stop can revisit the last coalesced slot to close the exact duration.
        if (ordinal < nextOrdinal) this.unchangedFrameSlots--
        nextOrdinal = ordinal + 1
        // Behind capture, as the progress samples measure it: the lookahead is part of it.
        this.encodingTiming.maxScheduleLagMs = Math.max(
          this.encodingTiming.maxScheduleLagMs,
          performance.now() - this.start - at
        )
        let next: typeof current
        while (
          this.videoQueue[0] &&
          (!current ||
            this.videoQueue[0].frame.at <= at ||
            (this.sourceEnded && ordinal === finalCount - 1))
        ) {
          if (next) this.sampled++
          next = this.videoQueue.shift()!
          this.queuedVideoBytes -= next.bytes.length
          if (await next.significant) significantRevision++
          // The first output may precede the first source timestamp by a fraction
          // of one frame. Do not pull later future samples into that first output.
          if (!current) break
        }
        if (next) {
          if (
            !current ||
            !sameVideoImage(current, next)
          )
            imageRevision++
          current = next
        }
        if (!current) throw new Error("No video frame was available")
        // The final picture already includes the last source frame. Include taps in that fractional slot too.
        const finalFrame = this.sourceEnded && ordinal === finalCount - 1
        const sampleAt = finalFrame ? this.endedAt ?? at : at
        const overlay = this.overlayAt(sampleAt, dimensions)
        const overlayState = overlayKey(overlay, sampleAt)
        const activity = activityKey(overlay, shown)
        const state = `${imageRevision}:${overlayState}`
        const still = at - lastChangeAt
        // Pointer, click, key and zoom motion is always activity; a picture is activity only when it changed enough.
        // A small change inside a still stretch that is being trimmed is not drawn, so the stretch can be cut.
        const significant = activity !== previousActivity || significantRevision !== previousSignificantRevision
        const changed = state !== previousState && !(trim && !significant && still >= RECORDING_IDLE_HOLD_MS)
        // A one-second heartbeat publishes playable fragments during still
        // scenes. Motion and the final sample are never coalesced.
        // Trimming seals the hold instead. A fragment reaches disk once a
        // keyframe follows it and leaves the encoder once a frame follows that,
        // so the hold ends with two copies on consecutive slots, the first
        // always forced to a keyframe: a crash mid-pause keeps every change.
        const sealing = trim && !changed && !finalFrame && still >= RECORDING_IDLE_HOLD_MS && sealCopies < 2
        if (!changed && !finalFrame && !sealing && (trim || at - lastSubmittedAt < 1000)) {
          this.unchangedFrameSlots++
          continue
        }
        const hold = RECORDING_IDLE_HOLD_MS + sealCopies * interval
        if (trim && submittedFrames > 0 && !sealing && still > hold) {
          this.idleTrims.push({ at: lastChangeAt + hold, videoAt: lastChangeAt + hold - trimmed, trimmedMs: still - hold })
          trimmed += still - hold
        }
        const frameAt = sealing ? lastChangeAt + hold : at
        sealCopies = changed ? 0 : sealCopies + (sealing ? 1 : 0)
        if (changed && significant) lastChangeAt = at
        const outputIndex = submittedFrames
        const reportProgress = at >= nextProgressAt
        if (reportProgress) nextProgressAt = at + 1000
        const workerStart = performance.now()
        const recordedFrame = current.frame
        this.lastPicture = current
        const write = encoder
          .write(
            finalFrame ? sampleAt : frameAt,
            frameAt - trimmed,
            changed
              ? {
                  bytes: current.bytes,
                  // The helper still needs the real JPEG size to choose its scaling path.
                  frame: { width: recordedFrame.width, height: recordedFrame.height, viewportWidth: dimensions.width, viewportHeight: dimensions.height },
                  ...overlay,
                }
              : undefined
          )
          .then(async (timing) => {
            const workerWait = performance.now() - workerStart
            this.encodingTiming.frames++
            this.encodingTiming.workerWaitMs += workerWait
            this.encodingTiming.renderMs += timing.renderMs
            this.encodingTiming.pipeMs += timing.pipeMs
            if (changed) this.encodingTiming.changedFrames++
            if (workerWait > interval)
              this.encodingTiming.waitsOverFrameBudget++
            this.encodingTiming.maxWorkerWaitMs = Math.max(
              this.encodingTiming.maxWorkerWaitMs,
              workerWait
            )
            this.encodingTiming.maxRenderMs = Math.max(
              this.encodingTiming.maxRenderMs,
              timing.renderMs
            )
            this.encodingTiming.maxPipeMs = Math.max(
              this.encodingTiming.maxPipeMs,
              timing.pipeMs
            )
            this.firstWrite?.resolve()
            recordedFrame.firstOutputFrame ??= outputIndex
            this.outputFrames++
            if (reportProgress)
              this.encodingTiming.progress.push({
                atMs: performance.now() - this.start,
                frames: this.outputFrames,
                renderMs: this.encodingTiming.renderMs,
                pipeMs: this.encodingTiming.pipeMs,
                workerWaitMs: this.encodingTiming.workerWaitMs,
                scheduleLagMs: Math.max(
                  0,
                  performance.now() - this.start - (ordinal + 1) * interval
                ),
              })
            if (
              reportProgress &&
              // The file starts with the encoder's first written unit, a moment after its first picture.
              (await stat(join(this.directory, "recording.partial.mp4")).then((file) => file.size, () => 0)) >
                512 * 1024 * 1024
            )
              void this.stop(
                "Recording reached its encoded-video storage limit"
              )
          })
        // Observe rejection immediately even while the older frame is pending.
        // Awaiting it below still propagates the original failure.
        void write.catch(() => {})
        pending.push(write)
        submittedFrames++
        lastSubmittedAt = at
        if (changed) {
          previousState = state
          previousActivity = activity
          if (overlay.caption) shown.caption = overlay.caption
          if (overlay.press) shown.pressAt = overlay.press.at
          previousSignificantRevision = significantRevision
        }
      }
      await Promise.all(pending)
    } catch (error) {
      encoder.abort(
        error instanceof Error ? error.message : "Video pipeline failed"
      )
      await Promise.allSettled(pending)
      throw error
    }
  }
  /** Wall-clock time to video time, past every trimmed still stretch. */
  private videoTime(at: number) {
    let shifted = at
    for (const trim of this.idleTrims) shifted -= Math.min(Math.max(at - trim.at, 0), trim.trimmedMs)
    return shifted
  }

  /**
   * Cuts still stretches from a native video without re-encoding it. The
   * driver writes no frame while a window is still, so each stretch is a gap
   * in presentation times; packets after it move back, and the last frame is
   * held at most one hold. The packets are written again unchanged at their
   * new times, and the result is read back. Anything unexpected keeps the
   * wall-clock video and says why.
   */
  private async trimNativeIdle(source: string, output: string): Promise<boolean> {
    const keep = (reason: string) => {
      this.idleKept = reason
      return false
    }
    try {
      const video = await readMp4(source, 40_000)
      if (!video?.packets.length) return keep("The native video has no packets to trim; idle time was kept")
      const hold = RECORDING_IDLE_HOLD_MS / 1000
      const times = video.packets.map((packet) => packet.timestamp).sort((a, b) => a - b)
      const presentation: { from: number; to: number; removed: number }[] = []
      for (let index = 1; index < times.length; index++) {
        const gap = times[index]! - times[index - 1]!
        if (gap > hold) presentation.push({ from: times[index - 1]!, to: times[index]!, removed: gap - hold })
      }
      const last = times.at(-1)!
      const tail = Math.max(0, video.duration - last - hold)
      if (!presentation.length && !tail) return false
      if (presentation.length > 500) return keep("The native video has too many still stretches to trim; idle time was kept")
      const shift = (time: number) =>
        presentation.reduce((total, cut) => total + (time >= (cut.from + cut.to) / 2 ? cut.removed : 0), 0)
      await retimeMp4(source, output, shift, tail ? hold : undefined)
      const removed = presentation.reduce((total, cut) => total + cut.removed, 0) + tail
      const trimmed = await readMp4(output, 40_000)
      if (!trimmed || trimmed.packets.length !== video.packets.length || Math.abs(trimmed.duration - (video.duration - removed)) > 0.1) {
        await rm(output, { force: true })
        return keep("The trimmed native video had an unexpected length; idle time was kept")
      }
      let total = 0
      for (const cut of [...presentation, ...(tail ? [{ from: last, to: last + hold + tail, removed: tail }] : [])]) {
        this.idleTrims.push({ at: (cut.from + hold) * 1000, videoAt: (cut.from + hold) * 1000 - total, trimmedMs: cut.removed * 1000 })
        total += cut.removed * 1000
      }
      return true
    } catch (error) {
      await rm(output, { force: true })
      return keep(`Idle time was kept: ${error instanceof Error ? error.message.slice(0, 200) : "trimming failed"}`)
    }
  }

  private async encodeNativeOverlay() {
    const frame = this.frames[0]
    if (!this.sourceVideo || !frame?.file)
      throw new Error("Native capture stopped without a video to finalize")
    const sharp = await heavy.sharp.load("recording video")
    const metadata = await sharp(join(this.directory, frame.file)).metadata()
    const sizeScale = Math.min(
      1,
      this.options.maxSide /
        Math.max(metadata.width ?? 1600, metadata.height ?? 1000)
    )
    const width = Math.max(
      2,
      Math.floor(((metadata.width ?? 1600) * sizeScale) / 2) * 2
    )
    const height = Math.max(
      2,
      Math.round(
        (width * (metadata.height ?? 1000)) / (metadata.width ?? 1600) / 2
      ) * 2
    )
    const output = join(this.directory, "recording.mp4")
    const native = { ...frame, file: frame.file }
    // The pointer is drawn in the video helper, never by FFmpeg: on a Mac its own decoder reads the native video, on
    // Linux the video's units are handed to it (`composite`), decoded with OpenH264 and drawn under the pictures.
    if (onMac()) await this.overlayWithHelper(this.sourceVideo, native, width, height)
    else if (onLinux()) await this.overlayWithComposite(this.sourceVideo, output, this.renderNativeOverlayFrames(native, width, height), width, height)
    else {
      // No helper draws over a video here yet: it is kept as it is and the pointer stays in the timeline.
      await rename(this.sourceVideo, output)
      const video = await readMp4(output)
      this.dimensions = { width: video?.width ?? width, height: video?.height ?? height }
      this.video = output
      return
    }
    this.dimensions = { width, height }
    this.videoEncoding = recordingVideoEncoding()
    if ((await stat(output)).size === 0)
      throw new Error("Video encoder produced an empty file")
    this.video = output
  }

  /** A Mac helper with overlay support gets placements at every timestamp, even when only the video moves.
   * The same bounded pipeline as a browser recording keeps small commands from running ahead of the decoder. */
  private async overlayWithHelper(source: string, frame: Frame & { file: string }, width: number, height: number) {
    const features = await videoHelperFeatures(recordingEncoder())
    let failure: string | undefined
    const encoder = new RecordingEncoderProcess(this.directory, width, height, this.options.fps, (reason) => (failure ??= reason), source)
    const timeout = setTimeout(() => encoder.abort("Video encoding timed out"), 120_000)
    try {
      if (features.overlay === RECORDING_COMPOSITE_VERSION) {
        for (const { at, overlay } of this.nativeOverlays(frame)) {
          const layout = await this.renderer.layout(frame, at, overlay, width, height)
          await encoder.compose(layout, undefined, at)
        }
      } else {
        let index = 0
        for await (const sheet of this.renderNativeOverlayFrames(frame, width, height))
          await encoder.write(sheet, (index++ * 1000) / this.options.fps)
      }
      const result = await encoder.finish()
      if (failure || result.error) throw new Error(failure ?? result.error)
    } catch (error) {
      encoder.abort("The video overlay could not be written")
      await encoder.finish().catch(() => {})
      throw error
    } finally {
      clearTimeout(timeout)
    }
  }

  /**
   * The native video under the pointer pictures on Linux: its units go to the video helper's `composite` mode in time
   * order, each picture after every unit at or before its time, and the helper encodes what it draws.
   */
  private async overlayWithComposite(source: string, output: string, frames: AsyncGenerator<Buffer>, width: number, height: number) {
    const writer = new Mp4Writer(output, 1000 / this.options.fps)
    let failure: string | undefined
    let writing: Promise<void> = Promise.resolve()
    const helper = new VideoHelper(recordingEncoder(), { kind: "composite" }, { fps: this.options.fps, keyint: this.options.fps, quality: 85 }, {
      unit: (packet) => {
        writing = writing.then(() => writer.add(packet, packet.capturedAt)).catch((error: Error) => void (failure ??= error.message))
      },
      ended: (reason) => void (failure ??= `Video encoding failed: ${reason}`),
    })
    const timeout = setTimeout(() => {
      failure ??= "Video encoding timed out"
      helper.close()
    }, 120_000)
    const sent = (send: (taken: (error?: Error) => void) => void) =>
      new Promise<void>((resolve, reject) => send((error) => (error ? reject(error) : resolve())))
    try {
      const units = mp4Units(source)
      let next = await units.next()
      let decoded = false
      let index = 0
      for await (const picture of frames) {
        if (failure) break
        const at = (index * 1000) / this.options.fps
        // Every unit shown by this picture's time, and the first always: the picture is drawn over the newest of them.
        while (!next.done && (!decoded || next.value.timestamp * 1000 <= at)) {
          const unit = next.value
          await sent((taken) => helper.video(unit.data, unit.description, taken))
          decoded = true
          next = await units.next()
        }
        await sent((taken) => helper.picture("rgba", index++, at, picture, { width, height }, taken))
      }
      await units.return(undefined)
      helper.close()
      await helper.exited
      await writing
      if (failure) throw new Error(failure)
      await writer.finish()
    } catch (error) {
      helper.close()
      await writer.cancel()
      throw error
    } finally {
      clearTimeout(timeout)
    }
  }

  private *nativeOverlays(frame: Frame) {
    const trimmed = this.idleTrims.reduce((total, trim) => total + trim.trimmedMs, 0)
    const count = Math.max(
      1,
      Math.ceil((((this.endedAt ?? 0) - trimmed) * this.options.fps) / 1000)
    )
    const pointers = this.pointers.map((point) => ({ ...point, at: this.videoTime(point.at) }))
    for (let index = 0; index < count; index++) {
      // Use the recording clock directly: exactly one duration per output frame.
      const at = (index * 1000) / this.options.fps
      // The whole journal is known here, so every glide is drawn ahead of the click it leads into. Zoom needs the
      // picture itself, which the helper draws under this sheet.
      const overlay = this.overlayAt(at, frame, pointers)
      yield { at, overlay }
    }
  }

  private async *renderNativeOverlayFrames(
    frame: Frame & { file: string },
    width: number,
    height: number
  ): AsyncGenerator<Buffer> {
    let previousState = ""
    let rendered: Buffer | undefined
    const background = await readFile(join(this.directory, frame.file))
    for (const { at, overlay } of this.nativeOverlays(frame)) {
      const state = overlayKey(overlay, at)
      if (rendered && state === previousState) {
        yield rendered
        continue
      }
      rendered = await this.renderer.render(
        background,
        frame,
        at,
        overlay,
        width,
        height,
        "transparent"
      )
      previousState = state
      yield rendered
    }
  }
}
