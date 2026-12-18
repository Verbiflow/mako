import assert from "node:assert/strict"
import sharp from "sharp"
import { RecordingOverlaySchema, RecordingRenderer, recordingPoint, type RecordingOverlay } from "../packages/control-runtime/src/recording-render.js"
import { pointerAt } from "../packages/control-runtime/src/pointer-motion.js"

// Every pose the motion makes crosses to the video worker, which refuses a command it can't parse and so ends the
// recording: moves every way round, including straight away from the rest heading, must all parse.
{
  const view = { width: 1280, height: 720 }
  const around = Array.from({ length: 16 }, (_, index) => {
    const angle = (index / 16) * 2 * Math.PI
    return { at: 1000 * (index + 1), x: 640 + Math.cos(angle) * 500, y: 360 + Math.sin(angle) * 300, pressed: index % 3 === 0 }
  })
  for (let at = 0; at <= 17_000; at += 7) {
    const { pose } = pointerAt(around, at, view, { working: true })
    if (pose) assert.ok(RecordingOverlaySchema.safeParse({ pose }).success, `The worker takes the pose at ${at}: ${JSON.stringify(pose)}`)
  }
}

const renderer = new RecordingRenderer()
/** The pointer at rest on a point, as `pointerAt` poses it between moves. */
const rest = (point: { x: number; y: number }, opacity = 1) => ({ x: point.x, y: point.y, opacity, blur: 0, scale: 1, lean: 0, stretch: 1, travel: 0, driftX: 0, driftY: 0 })

// Compare clipped artwork with an independently cropped interior rendering.
// This catches stride/edge errors in the raw sprite path without freezing codec
// or SVG rasterizer hashes across operating systems.
for (const transparent of [false, true]) {
  const source = await sharp({
    create: {
      width: 128,
      height: 128,
      channels: 4,
      background: { r: 30, g: 45, b: 60, alpha: transparent ? 0 : 1 },
    },
  })
    .png()
    .toBuffer()
  const point = { at: 0, x: 64, y: 64, pressed: true }
  for (const at of [100, 300]) {
    const full = await renderer.render(source, { width: 128, height: 128 }, at, { pose: rest(point), press: point }, 128, 128, transparent ? "transparent" : "rgba")
    for (const [x, y] of [
      [0, 0],
      [1, 1],
      [31, 0],
      [0, 31],
      [31, 31],
      [16, 16],
    ]) {
      const cursor = { ...point, x, y }
      const edge = await renderer.render(source, { width: 32, height: 32 }, at, { pose: rest(cursor), press: cursor }, 32, 32, transparent ? "transparent" : "rgba")
      const expected = await sharp(full, { raw: { width: 128, height: 128, channels: 4 } })
        .extract({ left: 64 - x, top: 64 - y, width: 32, height: 32 })
        .raw()
        .toBuffer()
      // The pointer's size follows the picture, so a 32px picture draws the same artwork as a 128px one only where
      // both are at their smallest size.
      assert.equal(edge.length, expected.length)
      assert.deepEqual(edge, expected, JSON.stringify({ transparent, at, x, y }))
    }
  }
}
console.log("Recording pointer and ripple clipping and transparent native overlays pass")

// The opaque fast path composes only each overlay group's rectangle. Compare it with libvips composing the whole
// picture: byte for byte for the pointer and its ripple, within one level where the key hint is a second pass.
const width = 320,
  height = 180
const pixels = Buffer.alloc(width * height * 3)
for (let index = 0; index < pixels.length; index++) pixels[index] = (index * 31 + Math.floor(index / 97)) % 256
const image = await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
for (const [x, y] of [
  [0, 0],
  [160, 90],
  [319, 179],
  [5, 4],
  [297, 150],
]) {
  for (const at of [40, 300, 900]) {
    const point = { at: 0, x, y, pressed: true }
    for (const overlay of [
      { pose: rest(point), press: point },
      { pose: rest(point, 0.5), press: point },
      { pose: { ...rest(point), lean: 14, stretch: 1.1, travel: 40, scale: 0.9, blur: 1 }, press: point },
      { pose: rest(point), press: point, caption: "Atlas ⏎" },
    ] satisfies RecordingOverlay[]) {
      const full = await renderer.render(image, { width, height }, at, overlay, width, height)
      const expected = await sharp(full, { raw: { width, height, channels: 4 } }).removeAlpha().raw().toBuffer()
      const rgb = await renderer.render(image, { width, height }, at, overlay, width, height, "rgb")
      assert.equal(rgb.length, expected.length)
      let largest = 0
      for (let index = 0; index < rgb.length; index++) largest = Math.max(largest, Math.abs(rgb[index]! - expected[index]!))
      assert.ok(largest <= (overlay.caption ? 1 : 0), `Fast path differs by ${largest} at ${x},${y},${at} ${JSON.stringify(overlay)}`)
    }
  }
}
console.log("Opaque overlay patches match the full-frame compositor")

// What is drawn: the pointer changes pixels near its tip and not far away; a ripple only while it plays; a key hint
// at the bottom; a zoom enlarges the picture around its focus.
const plain = await sharp({ create: { width: 640, height: 360, channels: 3, background: "#f4f1ec" } }).png().toBuffer()
const frame = { width: 640, height: 360 }
const empty = await renderer.render(plain, frame, 0, {}, 640, 360, "rgb")
const changedIn = (picture: Buffer, left: number, top: number, w: number, h: number) => {
  let count = 0
  for (let row = top; row < top + h; row++)
    for (let column = left; column < left + w; column++) {
      const index = (row * 640 + column) * 3
      if ([0, 1, 2].some((channel) => Math.abs(picture[index + channel]! - empty[index + channel]!) > 8)) count++
    }
  return count
}
const tip = { at: 0, x: 300, y: 150, pressed: false }
const withPointer = await renderer.render(plain, frame, 0, { pose: rest(tip) }, 640, 360, "rgb")
assert.ok(changedIn(withPointer, 300, 150, 20, 26) > 150, "The pointer is drawn below and right of its tip")
assert.equal(changedIn(withPointer, 0, 0, 270, 125), 0, "and nowhere else")
let glow = 0
for (let column = 284; column < 298; column++) {
  const index = (165 * 640 + column) * 3
  // The sea glow left of the arrow: bluer than the warm page.
  if (withPointer[index + 2]! - withPointer[index]! > 6) glow++
}
assert.ok(glow > 3, `The pointer glows in the accent: ${glow}`)
const press = { ...tip, pressed: true }
const rippling = await renderer.render(plain, frame, 200, { pose: rest(tip), press }, 640, 360, "rgb")
assert.ok(changedIn(rippling, 255, 140, 20, 20) > 20, "A click ripples around the tip")
const settled = await renderer.render(plain, frame, 900, { pose: rest(tip), press }, 640, 360, "rgb")
assert.equal(changedIn(settled, 255, 140, 20, 20), 0, "and the ripple ends")
const hinted = await renderer.render(plain, frame, 0, { caption: "Atlas redesign" }, 640, 360, "rgb")
assert.ok(changedIn(hinted, 200, 300, 240, 50) > 500, "A key hint sits at the bottom middle")
const marked = await sharp({ create: { width: 640, height: 360, channels: 3, background: "#f4f1ec" } })
  .composite([{ input: { create: { width: 20, height: 20, channels: 3, background: "#202020" } }, left: 310, top: 170 }])
  .png()
  .toBuffer()
const zoomed = await renderer.render(marked, frame, 0, { zoom: { scale: 2, x: 320, y: 180 } }, 640, 360, "rgb")
let dark = 0
for (let index = 0; index < zoomed.length; index += 3) if (zoomed[index]! < 64) dark++
assert.ok(dark > 1400 && dark < 1800, `A 2× zoom on the mark shows it four times as large: ${dark} pixels`)
console.log("Pointer, ripple, key hint and zoom are drawn where they belong")

// A press is projected once from its input viewport. The arrow does not grow or drift with the camera.
const retina = { width: 1600, height: 1000, viewportWidth: 800, viewportHeight: 500, pageScaleFactor: 1.5, offsetTop: 10 }
assert.deepEqual(recordingPoint(retina, { x: 100, y: 200 }, 1280, 900), { x: 240, y: 546 })
for (const point of [{ x: 6, y: 7 }, { x: 1269, y: 789 }, { x: 613.25, y: 720.5 }]) {
  const picture = { width: 1280, height: 800 }
  const sizes = new Set<number>()
  for (const scale of [1, 1.18, 1.049, 1.11, 1]) {
    const layout = await renderer.layout(picture, 50, {
      pose: rest(point), press: { ...point, at: 0, pressed: true }, zoom: { ...point, scale },
    }, 1280, 800)
    const [ring, arrow] = layout.groups[0]!
    sizes.add(arrow!.sprite.height)
    for (const sprite of [ring!, arrow!]) {
      assert.ok(Math.abs(sprite.left + sprite.sprite.width / 2 - point.x) <= 1)
      assert.ok(Math.abs(sprite.top + sprite.sprite.height / 2 - point.y) <= 1)
    }
  }
  assert.equal(sizes.size, 1)
}
