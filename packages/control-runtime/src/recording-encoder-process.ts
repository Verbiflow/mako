import { rename, stat } from "node:fs/promises"
import { join } from "node:path"
import { Mp4Writer, readMp4 } from "./mp4.js"
import { onMac, onWindows } from "./platform.js"
import { VideoHelper, videoHelperExecutable } from "./video-helper.js"
import { againBody, composedPictureBody, releaseBody, spriteBody, type ComposedPicture } from "./video-helper-composite.js"
import { RECORDING_BACKGROUND, type RecordingLayout, type Sprite } from "./recording-render.js"

/** The quality recordings ask the helper for: VideoToolbox's 0.85, or OpenH264's quantizer 21. */
const RECORDING_QUALITY = 85

/** Sprite pixels a composing helper keeps at most; past it the least recently drawn are released. */
/**
 * Pictures given to the helper and not yet answered with a unit, at most, this one included. The Mac helper works on
 * up to three at once (reading, drawing, encoding) and a real-time session may hold one until the next comes.
 */
const UNANSWERED = 4
const SPRITE_BUDGET = 48 * 1024 * 1024

/** A sprite's straight-alpha RGBA as premultiplied RGBA, rounded to the nearest level, as the helper blends it. */
export function premultiply(sprite: Sprite): Buffer {
  const out = Buffer.allocUnsafe(sprite.width * sprite.height * 4)
  const pixels = sprite.pixels
  for (let index = 0; index < out.length; index += 4) {
    const alpha = pixels[index + 3]!
    out[index] = Math.round((pixels[index]! * alpha) / 255)
    out[index + 1] = Math.round((pixels[index + 1]! * alpha) / 255)
    out[index + 2] = Math.round((pixels[index + 2]! * alpha) / 255)
    out[index + 3] = alpha
  }
  return out
}

/**
 * The sprites a composing helper holds, by the key the renderer rasterized them under: each is sent the first time a
 * picture needs it and then named by id. Held pixels stay within a budget; the least recently drawn go first, never
 * one the picture being sent needs.
 */
export class HelperSprites {
  /** In order of last use, oldest first. */
  private readonly held = new Map<string, { id: number; bytes: number }>()
  private nextId = 1
  private bytes = 0
  /** Every sprite sent, for tests and the recording's timing. */
  sent = 0

  constructor(private readonly budget = SPRITE_BUDGET) {}

  /** The ids for a picture's sprites, sending the new ones and releasing old ones past the budget, in this order. */
  place(layout: RecordingLayout, send: (id: number, sprite: Sprite) => void, release: (id: number) => void) {
    const placed = layout.groups.flat()
    const needed = new Set(placed.map((item) => item.key))
    const ids: ComposedPicture["sprites"] = []
    for (const item of placed) {
      let entry = this.held.get(item.key)
      if (entry) this.held.delete(item.key)
      else {
        entry = { id: this.nextId++, bytes: item.sprite.pixels.length }
        send(entry.id, item.sprite)
        this.sent++
        this.bytes += entry.bytes
      }
      this.held.set(item.key, entry)
      ids.push({ id: entry.id, left: item.left, top: item.top })
    }
    for (const [key, entry] of this.held) {
      if (this.bytes <= this.budget) break
      if (needed.has(key)) continue
      this.held.delete(key)
      this.bytes -= entry.bytes
      release(entry.id)
    }
    return ids
  }
}

/** The helper that encodes recordings here, or why there is none. */
export function recordingEncoder(): string {
  const executable = videoHelperExecutable()
  if (!executable)
    throw new Error("Recording needs Mako's video helper (mako-video), which isn't installed here. Reinstall a complete Mako build, or set MAKO_VIDEO_HELPER to its path.")
  return executable
}

/** How recordings are encoded here, for their timeline. */
export function recordingVideoEncoding() {
  return { codec: "h264" as const, encoder: onMac() ? "mako-video (VideoToolbox)" : onWindows() ? "mako-video (Media Foundation)" : "mako-video (OpenH264)" }
}

/**
 * One recording's encoder: the video helper encodes each rendered picture (VideoToolbox on a Mac, OpenH264 on Linux,
 * Media Foundation on Windows), a key frame a second, and its units are written as fragmented MP4 as they come. A
 * write is complete once the helper has the picture; the worker submits one at a time and the owner bounds source
 * history.
 */
export class RecordingEncoderProcess {
  private readonly helper: VideoHelper
  private readonly writer: Mp4Writer
  private readonly width: number
  private readonly height: number
  private failure?: string
  private closing = false
  private sequence = 0
  /** The time each picture was given, by its sequence, until its unit comes. */
  private readonly times = new Map<number, number>()
  /** The newest picture the helper answered with a unit; units come in order. */
  private answered = 0
  /** A picture waiting for the helper to answer enough of those before it. */
  private wake?: () => void
  /** Writes into the file, in order. */
  private writing: Promise<void> = Promise.resolve()
  private finishing?: Promise<{ path: string; durationMs: number; retainedFrames?: number; error?: string }>
  private readonly partial: string
  private readonly output: string

  private readonly sprites = new HelperSprites()
  private readonly overlay: boolean
  private readonly bufferedDecoder: boolean

  constructor(directory: string, width: number, height: number, fps: number, failed: (reason: string) => void, video?: { kind: "overlay"; video: string } | { kind: "composite"; baseline: boolean }) {
    this.overlay = video !== undefined
    this.bufferedDecoder = video?.kind === "composite" && !video.baseline
    this.width = width
    this.height = height
    this.partial = join(directory, "recording.partial.mp4")
    this.output = join(directory, "recording.mp4")
    this.writer = new Mp4Writer(this.partial, 1000 / fps)
    const fail = (reason: string) => {
      if (this.failure) return
      this.failure = reason
      this.release()
      failed(reason)
    }
    this.helper = new VideoHelper(recordingEncoder(), video ?? { kind: "frames" }, { fps, keyint: fps, quality: RECORDING_QUALITY }, {
      unit: (packet) => {
        const at = this.times.get(packet.sequence)
        if (at === undefined) return fail("The video helper returned a picture it was never given")
        if (video && !this.awaitingBase() && packet.sequence !== this.answered + 1) return fail("The video helper missed an overlay frame")
        // Units come in order, so one before this that never came (an encoder may drop a picture) never will.
        for (const sequence of this.times.keys()) if (sequence <= packet.sequence) this.times.delete(sequence)
        this.answered = Math.max(this.answered, packet.sequence)
        this.release()
        this.writing = this.writing.then(() => this.writer.add(packet, at)).catch((error: Error) => fail(`Writing the recording failed: ${error.message}`))
      },
      ended: (reason) => {
        fail(`Video encoder ended unexpectedly: ${reason}`)
      },
    })
  }

  // OpenH264 can buffer non-Baseline input before its first decoded picture. Until then Linux consumes
  // overlays without returning units, and blocking the next input unit would stall the decoder.
  private awaitingBase() {
    return this.bufferedDecoder && this.answered === 0
  }

  /** Feed the Linux decoder before submitting the overlay that uses this picture. */
  videoUnit(data: Uint8Array, description: Uint8Array | undefined) {
    return new Promise<void>((resolve, reject) =>
      this.helper.video(data, description, (error) => error ? reject(error) : resolve()))
  }

  private release() {
    const wake = this.wake
    this.wake = undefined
    wake?.()
  }

  /** An RGB picture or a native overlay sheet with alpha, presented `atMs` into the video. */
  write(frame: Buffer, atMs: number) {
    return this.submit(atMs, (sequence, taken) =>
      this.helper.picture(this.overlay ? "rgba" : "rgb", sequence, atMs, frame, { width: this.width, height: this.height }, taken))
  }

  /**
   * A picture the helper composes (`helperDraws`): the screencast's JPEG (none when the page is the one it was last sent) laid out
   * as `layout` says, presented `atMs` into the video. Sprites it hasn't been given go first.
   */
  compose(layout: RecordingLayout, jpeg: Uint8Array | undefined, atMs: number) {
    if (this.failure) return Promise.reject(new Error(this.failure))
    const sprites = this.sprites.place(
      layout,
      (id, sprite) => this.helper.instruct("S", spriteBody(id, sprite.width, sprite.height, premultiply(sprite))),
      (id) => this.helper.instruct("X", releaseBody(id))
    )
    const picture: ComposedPicture = { width: this.width, height: this.height, background: RECORDING_BACKGROUND, canvas: layout.canvas, sprites, jpeg }
    return this.submit(atMs, (sequence, taken) => this.helper.send(composedPictureBody(sequence, atMs, picture), taken))
  }

  /** The last picture again, presented `atMs` into the video. */
  again(atMs: number) {
    return this.submit(atMs, (sequence, taken) => this.helper.send(againBody(sequence, atMs), taken))
  }

  /** Sprites sent to the helper so far. */
  get spritesSent() {
    return this.sprites.sent
  }

  private async submit(atMs: number, send: (sequence: number, taken: (error?: Error) => void) => void) {
    if (this.failure) throw new Error(this.failure)
    if (this.closing) throw new Error("Video encoder is closed")
    const sequence = ++this.sequence
    this.times.set(sequence, atMs)
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.abort("Video encoder stopped consuming frames")
        reject(new Error(this.failure))
      }, 5000)
      const go = () => {
        if (this.failure) {
          clearTimeout(timeout)
          return reject(new Error(this.failure))
        }
        // The pipe's taking a picture isn't the helper's: on Linux it's a socket whose kernel buffer holds some 200 KB,
        // which is dozens of small composed pictures ahead of a helper that can't keep up, shown late and then all at
        // once. A picture goes when the helper has answered all but a few of those before it.
        if (sequence - this.answered > UNANSWERED && !this.awaitingBase()) {
          this.wake = go
          return
        }
        send(sequence, (error) => {
          clearTimeout(timeout)
          if (error || this.failure) reject(new Error(this.failure ?? `Video encoder input failed: ${error?.message}`))
          else resolve()
        })
      }
      go()
    })
  }

  abort(reason: string) {
    this.failure ??= reason
    this.helper.close()
    this.release()
  }

  finish() {
    return (this.finishing ??= this.finalize())
  }

  private async finalize() {
    this.closing = true
    this.helper.close()
    const timeout = setTimeout(() => this.abort("Video encoder shutdown timed out"), 10_000)
    try {
      await this.helper.exited
      await this.writing
      if (this.overlay && this.answered !== this.sequence) this.failure ??= "The video helper missed an overlay frame"
      await this.writer.finish()
    } catch (error) {
      this.failure ??= error instanceof Error ? error.message : String(error)
      await this.writer.cancel()
    } finally {
      clearTimeout(timeout)
    }
    // Never publish a path merely because a file exists: the file is read back, and after a failure its readable
    // prefix is what's kept.
    const video = await readMp4(this.partial)
    const durationMs = (video?.duration ?? 0) * 1000
    if (!video || !Number.isFinite(durationMs) || durationMs <= 0 || !video.packets.length)
      throw new Error(this.failure ?? "Video encoder produced no playable frames")
    if ((await stat(this.partial)).size === 0) throw new Error("Video encoder produced an empty file")
    if (!this.failure) await rename(this.partial, this.output)
    return {
      path: this.failure ? this.partial : this.output,
      durationMs,
      retainedFrames: this.failure ? video.packets.length : undefined,
      error: this.failure,
    }
  }
}
