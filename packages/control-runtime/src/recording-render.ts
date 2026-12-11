import { heavy } from "./heavy-packages.js"
import { z } from "zod"
import { PRESS_MS, rippleAt, type PointerPose } from "./pointer-motion.js"
import { POINTER_ACCENT, pointerBox, pointerHeight, pointerSvg, rippleSize, rippleSvg } from "./pointer-art.js"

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
  lean: z.number().min(-90).max(90),
  stretch: z.number().min(0.5).max(2),
  travel: z.number().min(-360).max(360),
  driftX: z.number().min(-8).max(8),
  driftY: z.number().min(-8).max(8),
}))
/** What is drawn over one picture: the pointer as it looks now, the click it last made, a key hint and a zoom. */
export const RecordingOverlaySchema = z.object({
  pose: pose.optional(),
  press: pointer.optional(),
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

const escapeMarkup = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

interface Sprite {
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
  const viewportWidth = frame.viewportWidth ?? frame.width
  const viewportHeight = frame.viewportHeight ?? frame.height
  const fit = Math.min(width / viewportWidth, height / viewportHeight)
  const background = transparent ? { r: 0, g: 0, b: 0, alpha: 0 } : "#171614"
  // Page coordinates to picture coordinates, before any zoom.
  const toPicture = (point: { x: number; y: number }) => ({
    x: point.x * (frame.pageScaleFactor ?? 1) * fit + (width - viewportWidth * fit) / 2,
    y: (point.y * (frame.pageScaleFactor ?? 1) + (frame.offsetTop ?? 0)) * fit + (height - viewportHeight * fit) / 2,
  })
  let image = sharp(bytes).resize(width, height, { fit: "contain", background })
  let project = toPicture
  let zoom = 1
  if (overlay.zoom && overlay.zoom.scale > 1.001 && !transparent) {
    // Zoom by drawing the picture larger and keeping the window around the focus, held inside the picture.
    zoom = overlay.zoom.scale
    const zoomedWidth = Math.round(width * zoom),
      zoomedHeight = Math.round(height * zoom)
    const focus = toPicture(overlay.zoom)
    const left = Math.round(Math.min(Math.max(focus.x * zoom - width / 2, 0), zoomedWidth - width))
    const top = Math.round(Math.min(Math.max(focus.y * zoom - height / 2, 0), zoomedHeight - height))
    const zoomed = await sharp(bytes)
      .resize(zoomedWidth, zoomedHeight, { fit: "contain", background })
      .extract({ left, top, width, height })
      .toBuffer()
    image = sharp(zoomed)
    project = (point) => {
      const base = toPicture(point)
      return { x: base.x * zoom - left, y: base.y * zoom - top }
    }
  }
  // Groups are composed one after another; each group's sprites overlap and are composed together.
  const groups: Overlay[][] = []
  const pointerGroup: Overlay[] = []
  const scale = fit * (frame.pageScaleFactor ?? 1) * zoom
  // Native pictures carry no page scale; the pointer still keeps at least a small share of the picture.
  const arrowHeight = pointerHeight(height, scale)
  if (overlay.press) {
    const age = at - overlay.press.at
    if (age >= 0 && age < PRESS_MS) {
      const size = rippleSize(arrowHeight)
      const phase = Math.min(RIPPLE_PHASES - 1, Math.floor((age / PRESS_MS) * RIPPLE_PHASES))
      const ripple = await sprite(`ripple:${size}:${phase}`, () =>
        rasterize(Buffer.from(rippleSvg(size, rippleAt(((phase + 0.5) / RIPPLE_PHASES) * PRESS_MS), POINTER_ACCENT))))
      const center = project(overlay.press)
      const placed = place(ripple, Math.round(center.x - size / 2), Math.round(center.y - size / 2), width, height)
      if (placed) pointerGroup.push(placed)
    }
  }
  if (overlay.pose && overlay.pose.opacity > 0) {
    const shown = roundPose(overlay.pose)
    const tip = project(shown)
    const box = pointerBox(arrowHeight)
    const art = await sprite(`pointer:${arrowHeight}:${poseKey(shown)}`, () =>
      rasterize(Buffer.from(pointerSvg({ height: arrowHeight, accent: POINTER_ACCENT, pose: shown }))))
    const placed = place(art, Math.round(tip.x - box.tipX), Math.round(tip.y - box.tipY), width, height)
    if (placed) pointerGroup.push(placed)
  }
  if (pointerGroup.length) groups.push(pointerGroup)
  if (overlay.caption) {
    const fontSize = Math.round(Math.max(13, Math.min(30, height * 0.026)))
    const caption = await sprite(`caption:${fontSize}:${overlay.caption}`, () => captionSprite(overlay.caption!, fontSize))
    const placed = place(caption, Math.round((width - caption.width) / 2), Math.round(height - caption.height - height * 0.05), width, height)
    if (placed) groups.push([placed])
  }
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
