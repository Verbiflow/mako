import { MAX_EARLIER_TAPS } from "./recording-motion.js"
import { heavy } from "./heavy-packages.js"
import { z } from "zod"
import { PRESS_MS, rippleAt, type PointerPose } from "./pointer-motion.js"
import { POINTER_ACCENT, pointerBox, pointerHeight, pointerSvg, poseMatrix, rippleSize, rippleSvg } from "./pointer-art.js"

const pointer = z.lazy(() => z.object({
  at: z.number(),
  x: z.number(),
  y: z.number(),
  pressed: z.boolean(),
}))
const pose = z.lazy(() => z.object({
  x: z.number(),
  y: z.number(),
  opacity: z.number().min(0).max(1),
  blur: z.number().min(0).max(8),
  scale: z.number().min(0).max(2),
  // In flight the arrowhead turns all the way to face its travel, so any heading is a pose.
  lean: z.number().min(-200).max(200),
  stretch: z.number().min(0.5).max(2),
  travel: z.number().min(-360).max(360),
  driftX: z.number().min(-8).max(8),
  driftY: z.number().min(-8).max(8),
}))
/** What is drawn over one picture: the pointer as it looks now, the click it last made, a key hint and a zoom. */
export const RecordingOverlaySchema = z.object({
  pose: pose.optional(),
  press: pointer.optional(),
  earlierTaps: z.array(pointer).max(MAX_EARLIER_TAPS).optional(),
  caption: z.string().max(120).optional(),
  zoom: z.object({ scale: z.number().min(1).max(4), x: z.number(), y: z.number() }).optional(),
})
export type RecordingOverlay = z.infer<typeof RecordingOverlaySchema>
export const RecordingRenderSchema = RecordingOverlaySchema.extend({
  at: z.number().nonnegative(),
  frame: z.object({
    width: z.number().positive(),
    height: z.number().positive(),
    viewportWidth: z.number().positive().optional(),
    viewportHeight: z.number().positive().optional(),
    pageScaleFactor: z.number().positive().optional(),
    offsetTop: z.number().optional(),
  }),
})
export type RecordingRender = z.infer<typeof RecordingRenderSchema>

const RIPPLE_PHASES = 16

/**
 * A pose rounded to what a viewer can tell apart, so frames of a glide share rasterized sprites and the same pose
 * always draws the same pixels.
 */
export function roundPose(value: PointerPose): PointerPose {
  const step = (number: number, size: number) => Math.round(number / size) * size
  return {
    x: value.x,
    y: value.y,
    opacity: step(value.opacity, 1 / 16),
    blur: step(value.blur, 0.25),
    scale: step(value.scale, 0.01),
    lean: step(value.lean, 0.5),
    stretch: step(value.stretch, 0.01),
    travel: value.stretch > 1.005 ? step(value.travel, 3) : 0,
    driftX: step(value.driftX, 0.1),
    driftY: step(value.driftY, 0.1),
  }
}

/** The parts of a pose that change its pixels, as a cache key. */
export const poseKey = (value: PointerPose) =>
  `${value.opacity},${value.blur},${value.scale},${value.lean},${value.stretch},${value.travel},${value.driftX},${value.driftY}`

const REST: PointerPose = { x: 0, y: 0, opacity: 1, blur: 0, scale: 1, lean: 0, stretch: 1, travel: 0, driftX: 0, driftY: 0 }

/**
 * The still artwork's pixels moved by a pose about the tip (`poseMatrix`), sampled bilinearly with premultiplied alpha
 * so the glow's soft edge keeps its colour; then faded and, while it appears, blurred.
 */
async function posed(base: Sprite, pose: PointerPose, box: ReturnType<typeof pointerBox>): Promise<Sprite> {
  const [a, b, c, d, e, f] = poseMatrix(pose, box.unit)
  const determinant = a * d - b * c || 1
  const { width, height, pixels } = base
  const out = Buffer.alloc(width * height * 4)
  const opacity = Math.min(1, Math.max(0, pose.opacity))
  const read = (x: number, y: number, channel: number) =>
    x < 0 || y < 0 || x >= width || y >= height ? 0 : pixels[(y * width + x) * 4 + channel]!
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      // From this output pixel back to the artwork: undo the drift, then the matrix, about the tip.
      const ox = x + 0.5 - box.tipX - e,
        oy = y + 0.5 - box.tipY - f
      const sx = (d * ox - c * oy) / determinant + box.tipX - 0.5,
        sy = (-b * ox + a * oy) / determinant + box.tipY - 0.5
      const x0 = Math.floor(sx),
        y0 = Math.floor(sy)
      if (x0 < -1 || y0 < -1 || x0 >= width || y0 >= height) continue
      const fx = sx - x0,
        fy = sy - y0
      let alpha = 0,
        red = 0,
        green = 0,
        blue = 0
      for (const [px, py, weight] of [[x0, y0, (1 - fx) * (1 - fy)], [x0 + 1, y0, fx * (1 - fy)], [x0, y0 + 1, (1 - fx) * fy], [x0 + 1, y0 + 1, fx * fy]] as const) {
        const covered = (read(px, py, 3) / 255) * weight
        alpha += covered
        red += read(px, py, 0) * covered
        green += read(px, py, 1) * covered
        blue += read(px, py, 2) * covered
      }
      if (alpha <= 0) continue
      const index = (y * width + x) * 4
      out[index] = Math.round(red / alpha)
      out[index + 1] = Math.round(green / alpha)
      out[index + 2] = Math.round(blue / alpha)
      out[index + 3] = Math.round(alpha * opacity * 255)
    }
  const sigma = pose.blur * box.unit
  if (sigma < 0.35) return { pixels: out, width, height }
  const sharp = await heavy.sharp.load("recording cursor")
  const blurred = await sharp(out, { raw: { width, height, channels: 4 } }).blur(sigma).raw().toBuffer()
  return { pixels: blurred, width, height }
}

const escapeMarkup = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

export interface Sprite {
  pixels: Buffer
  width: number
  height: number
}

async function rasterize(svg: Buffer): Promise<Sprite> {
  const sharp = await heavy.sharp.load("recording cursor")
  const { data, info } = await sharp(svg).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { pixels: data, width: info.width, height: info.height }
}

/** A key hint: light text on a dark rounded pill. */
async function captionSprite(text: string, fontSize: number): Promise<Sprite> {
  const sharp = await heavy.sharp.load("recording caption")
  const label = await sharp({
    text: {
      text: `<span foreground="white">${escapeMarkup(text)}</span>`,
      font: `sans ${fontSize}`,
      dpi: 72,
      rgba: true,
    },
  }).png().toBuffer({ resolveWithObject: true })
  const padX = Math.round(fontSize * 0.9),
    padY = Math.round(fontSize * 0.55)
  const width = label.info.width + padX * 2,
    height = label.info.height + padY * 2
  const radius = Math.round(height / 2.6)
  const { data, info } = await sharp(Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" rx="${radius}" fill="#1c1a17" fill-opacity="0.86"/></svg>`
  ))
    .composite([{ input: label.data, left: padX, top: padY }])
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return { pixels: data, width: info.width, height: info.height }
}

/**
 * Draws recording frames with their pointer, click ripples and key hints. Each sprite is rasterized once per size,
 * phase or text and kept, rather than decoding SVG every frame.
 */
export class RecordingRenderer {
  private readonly sprites = new Map<string, Promise<Sprite>>()

  render(
    bytes: Buffer,
    frame: RecordingRender["frame"],
    at: number,
    overlay: RecordingOverlay,
    width: number,
    height: number,
    output: "rgba" | "rgb" | "transparent" = "rgba"
  ): Promise<Buffer> {
    return renderRecordingImage((key, make) => this.sprite(key, make), bytes, frame, at, overlay, width, height, output)
  }

  /** Where the picture and each sprite go, with the sprites rasterized from this renderer's cache. */
  layout(frame: RecordingRender["frame"], at: number, overlay: RecordingOverlay, width: number, height: number): Promise<RecordingLayout> {
    return layoutRecordingFrame((key, make) => this.sprite(key, make), frame, at, overlay, width, height)
  }

  private sprite(key: string, make: () => Promise<Sprite>): Promise<Sprite> {
    const cached = this.sprites.get(key)
    if (cached) return cached
    // Captions change with every typed run; keep the cache small.
    if (this.sprites.size > 160) this.sprites.delete(this.sprites.keys().next().value!)
    const made = make()
    this.sprites.set(key, made)
    void made.catch(() => {
      if (this.sprites.get(key) === made) this.sprites.delete(key)
    })
    return made
  }
}

type Overlay = {
  input: Buffer
  raw: { width: number; height: number; channels: 4 }
  left: number
  top: number
}

/** A sprite placed at `left`/`top`, clipped to the picture. */
function place(sprite: Sprite, left: number, top: number, width: number, height: number): Overlay | undefined {
  const offsetX = Math.max(0, -left)
  const offsetY = Math.max(0, -top)
  const visibleWidth = Math.min(sprite.width - offsetX, width - Math.max(0, left))
  const visibleHeight = Math.min(sprite.height - offsetY, height - Math.max(0, top))
  if (visibleWidth <= 0 || visibleHeight <= 0) return
  let pixels = sprite.pixels
  if (visibleWidth !== sprite.width || visibleHeight !== sprite.height) {
    pixels = Buffer.allocUnsafe(visibleWidth * visibleHeight * 4)
    for (let row = 0; row < visibleHeight; row++) {
      const start = ((row + offsetY) * sprite.width + offsetX) * 4
      sprite.pixels.copy(pixels, row * visibleWidth * 4, start, start + visibleWidth * 4)
    }
  }
  return {
    input: pixels,
    raw: { width: visibleWidth, height: visibleHeight, channels: 4 },
    left: Math.max(0, left),
    top: Math.max(0, top),
  }
}

/** A sprite at its place on the picture, unclipped: its cache key, its pixels and its top-left corner. */
export interface PlacedSprite {
  key: string
  sprite: Sprite
  left: number
  top: number
}

/**
 * Where everything on one picture goes. The page's picture is resized into `canvas` as sharp's `contain` does, centred
 * on the dark ground, and the window at `canvas.left`/`canvas.top` is kept: without a zoom that's the whole canvas,
 * which is the picture. The sprites follow in drawing order, by group: a group's sprites overlap and are composed
 * together, and groups one after another.
 */
export interface RecordingLayout {
  canvas: { width: number; height: number; left: number; top: number }
  zoomed: boolean
  groups: PlacedSprite[][]
}

/** The ground around a picture whose shape isn't the video's. */
export const RECORDING_BACKGROUND = { r: 0x17, g: 0x16, b: 0x14 }

/** Map a dispatched input once, using the page scale and letterbox of the picture it belongs to. */
export function recordingPoint(frame: RecordingRender["frame"], point: { x: number; y: number }, width: number, height: number) {
  const viewportWidth = frame.viewportWidth ?? frame.width
  const viewportHeight = frame.viewportHeight ?? frame.height
  const fit = Math.min(width / viewportWidth, height / viewportHeight)
  return {
    x: point.x * (frame.pageScaleFactor ?? 1) * fit + (width - viewportWidth * fit) / 2,
    y: (point.y * (frame.pageScaleFactor ?? 1) + (frame.offsetTop ?? 0)) * fit + (height - viewportHeight * fit) / 2,
  }
}

/**
 * Where the page's picture and each sprite go over one picture of `width`×`height`, and the sprites themselves,
 * rasterized through `sprite`'s cache. Both renderers start here: sharp below, and the video helper, which is given
 * these sprites and places and draws nothing of its own.
 */
export async function layoutRecordingFrame(
  sprite: (key: string, make: () => Promise<Sprite>) => Promise<Sprite>,
  frame: RecordingRender["frame"],
  at: number,
  overlay: RecordingOverlay,
  width: number,
  height: number,
  transparent = false
): Promise<RecordingLayout> {
  const toPicture = (point: { x: number; y: number }) => recordingPoint(frame, point, width, height)
  let canvas = { width, height, left: 0, top: 0 }
  let project = toPicture
  let zoom = 1
  if (overlay.zoom && overlay.zoom.scale > 1.001 && !transparent) {
    // Enlarge about the action itself. The target remains under the same output pixel even at an edge.
    zoom = overlay.zoom.scale
    const zoomedWidth = Math.round(width * zoom),
      zoomedHeight = Math.round(height * zoom)
    const focus = toPicture(overlay.zoom)
    const left = Math.round(Math.min(Math.max(focus.x * (zoomedWidth - width) / width, 0), zoomedWidth - width))
    const top = Math.round(Math.min(Math.max(focus.y * (zoomedHeight - height) / height, 0), zoomedHeight - height))
    canvas = { width: zoomedWidth, height: zoomedHeight, left, top }
    project = (point) => {
      const base = toPicture(point)
      return { x: base.x * zoomedWidth / width - left, y: base.y * zoomedHeight / height - top }
    }
  }
  const groups: PlacedSprite[][] = []
  const pointerGroup: PlacedSprite[] = []
  // The agent pointer belongs to the video. Magnifying page content must not resize the artwork.
  const arrowHeight = pointerHeight(height, 1)
  for (const tap of [...(overlay.earlierTaps ?? []), overlay.press]) {
    if (!tap) continue
    const age = at - tap.at
    if (age >= 0 && age < PRESS_MS) {
      const size = rippleSize(arrowHeight)
      const phase = Math.min(RIPPLE_PHASES - 1, Math.floor((age / PRESS_MS) * RIPPLE_PHASES))
      const key = `ripple:${size}:${phase}`
      const ripple = await sprite(key, () =>
        rasterize(Buffer.from(rippleSvg(size, rippleAt(((phase + 0.5) / RIPPLE_PHASES) * PRESS_MS), POINTER_ACCENT))))
      const center = project(tap)
      const ring = { key, sprite: ripple, left: Math.round(center.x - size / 2), top: Math.round(center.y - size / 2) }
      // A ring across the page should not turn a small sprite patch into a full-frame copy in the CPU renderer.
      if (tap === overlay.press) pointerGroup.push(ring)
      else groups.push([ring])
    }
  }
  if (overlay.pose && overlay.pose.opacity > 0) {
    const shown = roundPose(overlay.pose)
    const tip = project(shown)
    const box = pointerBox(arrowHeight)
    // The glowing artwork is rasterized once a size; each pose moves its pixels by the matrix the live view's CSS uses.
    const stillKey = `pointer:${arrowHeight}`
    const still = () => sprite(stillKey, () => rasterize(Buffer.from(pointerSvg({ height: arrowHeight, accent: POINTER_ACCENT }))))
    const resting = poseKey(shown) === poseKey(REST)
    const key = resting ? stillKey : `pointer:${arrowHeight}:${poseKey(shown)}`
    const art = resting ? await still() : await sprite(key, async () => posed(await still(), shown, box))
    pointerGroup.push({ key, sprite: art, left: Math.round(tip.x - box.tipX), top: Math.round(tip.y - box.tipY) })
  }
  if (pointerGroup.length) groups.push(pointerGroup)
  if (overlay.caption) {
    const fontSize = Math.round(Math.max(13, Math.min(30, height * 0.026)))
    const key = `caption:${fontSize}:${overlay.caption}`
    const caption = await sprite(key, () => captionSprite(overlay.caption!, fontSize))
    groups.push([{ key, sprite: caption, left: Math.round((width - caption.width) / 2), top: Math.round(height - caption.height - height * 0.05) }])
  }
  return { canvas, zoomed: zoom > 1, groups }
}

/** Shared pixel composition for continuous browser encoding and native overlays. */
async function renderRecordingImage(
  sprite: (key: string, make: () => Promise<Sprite>) => Promise<Sprite>,
  bytes: Buffer,
  frame: RecordingRender["frame"],
  at: number,
  overlay: RecordingOverlay,
  width: number,
  height: number,
  output: "rgba" | "rgb" | "transparent" = "rgba"
) {
  const transparent = output === "transparent"
  const sharp = await heavy.sharp.load("recording frame")
  const background = transparent ? { r: 0, g: 0, b: 0, alpha: 0 } : "#171614"
  const layout = await layoutRecordingFrame(sprite, frame, at, overlay, width, height, transparent)
  let image = sharp(bytes).resize(width, height, { fit: "contain", background })
  if (layout.zoomed) {
    const { canvas } = layout
    // Raw pixels between the two steps: an encoded buffer here would be a JPEG round trip that blurs every zoomed
    // frame, and the video helper, which composes the same picture natively, keeps raw pixels too.
    const zoomed = await sharp(bytes)
      .resize(canvas.width, canvas.height, { fit: "contain", background })
      .extract({ left: canvas.left, top: canvas.top, width, height })
      .raw()
      .toBuffer({ resolveWithObject: true })
    image = sharp(zoomed.data, { raw: { width: zoomed.info.width, height: zoomed.info.height, channels: zoomed.info.channels } })
  }
  const groups = layout.groups
    .map((group) => group.flatMap((item) => place(item.sprite, item.left, item.top, width, height) ?? []))
    .filter((group) => group.length)
  // Native overlay sheets retain libvips' full alpha normalization, including
  // hidden RGB values outside the artwork. Their post-stop path is not the
  // continuous opaque browser-frame hot path.
  if (output !== "rgb")
    return image.ensureAlpha().composite(groups.flat()).raw().toBuffer()
  const pixels = await image.removeAlpha().raw().toBuffer()
  // libvips composites in floating point. Doing that across a 1080p image for
  // a pointer converts millions of untouched pixels on every frame. Use the
  // same compositor on only each group's bounding rectangle and copy that
  // result into this owned frame, preserving every other byte.
  for (const overlays of groups) {
    const left = Math.min(...overlays.map((item) => item.left))
    const top = Math.min(...overlays.map((item) => item.top))
    const patchWidth = Math.max(...overlays.map((item) => item.left + item.raw.width)) - left
    const patchHeight = Math.max(...overlays.map((item) => item.top + item.raw.height)) - top
    // Pass only the affected rows across Sharp's native boundary.
    const patchPixels = Buffer.allocUnsafe(patchWidth * patchHeight * 3)
    for (let row = 0; row < patchHeight; row++) {
      const start = ((top + row) * width + left) * 3
      pixels.copy(patchPixels, row * patchWidth * 3, start, start + patchWidth * 3)
    }
    const patch = await sharp(patchPixels, { raw: { width: patchWidth, height: patchHeight, channels: 3 } })
      .composite(overlays.map((item) => ({ ...item, left: item.left - left, top: item.top - top })))
      .removeAlpha()
      .raw()
      .toBuffer()
    for (let row = 0; row < patchHeight; row++)
      patch.copy(pixels, ((top + row) * width + left) * 3, row * patchWidth * 3, (row + 1) * patchWidth * 3)
  }
  return pixels
}
