import { z } from "zod"
import { command } from "./processes.js"

/**
 * What a recording needs to have the video helper compose its pictures (`VideoHelper.instruct` and `VideoHelper.send`
 * carry them): the features it offers and the wire of sprites and composed pictures. Kept out of `video-helper.ts`,
 * which every host start loads for live video, since only a recording's encoder uses it.
 */

/**
 * The version of the recording picture this host sends (`composedPictureBody`): a screencast JPEG the helper decodes,
 * drawn as sharp's `contain` into a canvas whose window is kept, with sprites it was given placed over it. A helper
 * offers it by naming it in `mako-video features`; one that doesn't is sent finished RGB pictures instead.
 */
export const RECORDING_COMPOSITE_VERSION = 1

/**
 * What `mako-video features` says, as far as this host reads it: the recording picture version it composes, if any,
 * and whether it reduces pictures exactly as sharp does (`MV_COMPOSITE_REDUCE`). A helper that doesn't say `reduce`
 * composes only pictures kept at their size or enlarged. An "overlay" at the picture version also accepts placements
 * over a native video. There the empty JPEG means the video frame at this timestamp, even for unchanged placements.
 */
const HelperFeatures = z.lazy(() => z.object({ composite: z.number().optional(), reduce: z.number().optional(), overlay: z.number().optional() }))

/**
 * What a helper says it can do (`mako-video features`, a JSON object on its last line), asked as a recording starts. A
 * helper too old to say, or one that fails to answer, offers nothing beyond capture and encoding.
 */
export async function videoHelperFeatures(executable: string): Promise<z.infer<typeof HelperFeatures>> {
  const [file, prefix] = /\.[cm]?js$/.test(executable) ? [process.execPath, [executable]] : [executable, []]
  try {
    const { stdout } = await command(file, [...prefix, "features"], { timeout: 5_000, windowsHide: true })
    return HelperFeatures.safeParse(JSON.parse(stdout.trim().split("\n").at(-1) ?? "")).data ?? {}
  } catch {
    return {}
  }
}

/** What a helper composes, when it composes recording pictures at the version this host sends. */
export interface HelperComposition {
  /** It reduces pictures exactly as sharp does, besides keeping them at their size and enlarging them. */
  reduce: boolean
}

/** What a helper composes itself, at the version this host sends; none when it composes nothing. */
export async function helperComposition(executable: string): Promise<HelperComposition | undefined> {
  const features = await videoHelperFeatures(executable)
  return features.composite === RECORDING_COMPOSITE_VERSION ? { reduce: features.reduce === 1 } : undefined
}

/**
 * Whether a composing helper draws this picture as sharp would, so the host sends it the JPEG rather than rendering
 * the picture itself. The helper decodes only JPEG, which every screencast frame is; another source picture (a PNG)
 * is rendered by the host. sharp decodes a JPEG it shrinks by three or more at a fraction of its size
 * (shrink-on-load), which the helper doesn't. And a picture made smaller goes to the helper only if it says it
 * reduces exactly (`reduce`); kept at its size or enlarged, as zoom does, it matches everywhere.
 */
export function helperDraws(
  composition: HelperComposition,
  source: Uint8Array,
  size: { width: number; height: number },
  canvas: { width: number; height: number }
): boolean {
  const jpeg = source.length > 3 && source[0] === 0xff && source[1] === 0xd8 && source[2] === 0xff
  const shrink = Math.max(size.width / canvas.width, size.height / canvas.height)
  return jpeg && shrink < 3 && (shrink <= 1 || composition.reduce)
}

/** One recording picture for a composing helper: where the page's picture and each sprite go. */
export interface ComposedPicture {
  /** The picture's size. */
  width: number
  height: number
  /** The ground where the page's picture doesn't reach. */
  background: { r: number; g: number; b: number }
  /** The page's picture is resized into this as sharp's `contain` does, and the window at `left`/`top` kept. */
  canvas: { width: number; height: number; left: number; top: number }
  /** Sprites the helper was given (`spriteBody`), drawn over the picture in this order, by top-left corner. */
  sprites: { id: number; left: number; top: number }[]
  /** The screencast's JPEG; none draws the page's picture of the last composed one again. */
  jpeg?: Uint8Array
}

/** What starts a command as the helper reads it: its type, then its body's length (u32, big-endian). */
export function helperCommandHeader(type: "K" | "B" | "R" | "F" | "V" | "S" | "X", length: number): Buffer {
  const header = Buffer.alloc(5)
  header.write(type, 0, "latin1")
  header.writeUInt32BE(length, 1)
  return header
}

/** An 'S' command's body: a sprite kept under `id`, premultiplied R, G, B, A bytes, `width`×`height`. */
export function spriteBody(id: number, width: number, height: number, premultiplied: Uint8Array): Buffer {
  const header = Buffer.alloc(8)
  header.writeUInt32BE(id >>> 0, 0)
  header.writeUInt16BE(width, 4)
  header.writeUInt16BE(height, 6)
  return Buffer.concat([header, premultiplied])
}

/** An 'X' command's body: the sprite under `id` let go. */
export function releaseBody(id: number): Buffer {
  const body = Buffer.alloc(4)
  body.writeUInt32BE(id >>> 0, 0)
  return body
}

/** A format 3 'F' command's body: a picture the helper composes (native/video-composite/composite.h). */
export function composedPictureBody(sequence: number, capturedAt: number, picture: ComposedPicture): Buffer {
  const jpeg = picture.jpeg ?? new Uint8Array(0)
  const body = Buffer.alloc(34 + picture.sprites.length * 12 + jpeg.byteLength)
  let at = 0
  at = body.writeUInt8(3, at)
  at = body.writeUInt32BE(sequence >>> 0, at)
  at = body.writeDoubleBE(capturedAt, at)
  at = body.writeUInt16BE(picture.width, at)
  at = body.writeUInt16BE(picture.height, at)
  at = body.writeUInt8(picture.background.r, at)
  at = body.writeUInt8(picture.background.g, at)
  at = body.writeUInt8(picture.background.b, at)
  at = body.writeUInt16BE(picture.canvas.width, at)
  at = body.writeUInt16BE(picture.canvas.height, at)
  at = body.writeUInt16BE(picture.canvas.left, at)
  at = body.writeUInt16BE(picture.canvas.top, at)
  at = body.writeUInt16BE(picture.sprites.length, at)
  for (const sprite of picture.sprites) {
    at = body.writeUInt32BE(sprite.id >>> 0, at)
    at = body.writeInt32BE(sprite.left, at)
    at = body.writeInt32BE(sprite.top, at)
  }
  at = body.writeUInt32BE(jpeg.byteLength, at)
  body.set(jpeg, at)
  return body
}

/** A format 4 'F' command's body: the last picture the helper took, again at a later time. */
export function againBody(sequence: number, capturedAt: number): Buffer {
  const body = Buffer.alloc(13)
  body.writeUInt8(4, 0)
  body.writeUInt32BE(sequence >>> 0, 1)
  body.writeDoubleBE(capturedAt, 5)
  return body
}
