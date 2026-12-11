/**
 * Mako's agent pointer, drawn the same way everywhere: the live view paints this artwork as an image and moves it
 * with CSS, and a recording moves its pixels by the same matrix (`poseMatrix`). Its look is a tail-less arrowhead with
 * swept wings and a notched base, a dark body with a thin white rim, and a two-layer glow in the accent: a tight bright
 * edge and a wide soft halo, so it reads on light and dark pages alike and says "the agent" rather than "your mouse".
 *
 * No Node APIs: the desk imports this through `@mako/control-runtime/pointer`.
 */
import { POINTER_REST_HEADING, type PointerPose } from "./pointer-motion.js"

const round = (value: number, places = 3) => Number(value.toFixed(places))

/** The brand's sea (`--sea` in the desk, oklch(0.62 0.085 246)), for pictures made away from a theme. */
export const POINTER_ACCENT = "#5a8bb7"

/**
 * The artwork's frame, in its own units: square and centred on the tip, with room for the arrowhead and its glow at
 * any turn, because in flight it turns all the way to face its travel.
 */
export const POINTER_ART = {
  viewBox: { x: -36, y: -36, width: 72, height: 72 },
  tip: { x: 0, y: 0 },
  /** The arrowhead's length from tip to wings, which `pointerHeight` sizes. */
  height: 21,
} as const

/**
 * The arrowhead pointing down its axis from the tip at the origin: straight sides to sharp wing tips, and a base of two
 * shallow curves into a notch, then turned to the rest heading so the tip points up and to the left.
 */
const ARROW = (() => {
  const wing = 11, length = 21.2, notch = 14.5, sag = 1.4
  const turn = ((POINTER_REST_HEADING + 90) * Math.PI) / 180
  const at = (x: number, y: number) =>
    `${round(x * Math.cos(turn) - y * Math.sin(turn), 2)} ${round(x * Math.sin(turn) + y * Math.cos(turn), 2)}`
  return (
    `M0 0 L${at(wing, length)} Q${at(wing / 2, (length + notch) / 2 + sag)} ${at(0, notch)} ` +
    `Q${at(-wing / 2, (length + notch) / 2 + sag)} ${at(-wing, length)} Z`
  )
})()

/**
 * The pointer's height in output pixels: about a platform pointer's on a page at its own size, never smaller than a
 * small view can read, and growing with zoom. `pictureHeight` is the height of the picture it is drawn over;
 * `pageScale` is output pixels per sample unit, such as a page's CSS pixel.
 */
export function pointerHeight(pictureHeight: number, pageScale: number) {
  return Math.round(Math.min(56, Math.max(18, pictureHeight * 0.036, 26 * pageScale)))
}

/** A colour safe to place in markup: a hex, rgb()/oklch() or a named colour, else the default accent. */
function safeColour(colour: string | undefined) {
  return colour && /^[#a-zA-Z0-9(),.%\s/-]{1,64}$/.test(colour) ? colour : POINTER_ACCENT
}


/**
 * The pose's turn, stretch, lean, scale and drift as one matrix about the tip, `[a, b, c, d, e, f]` as CSS `matrix()`
 * reads it (x' = a·x + c·y + e, y' = b·x + d·y + f), in pixels for a pointer whose artwork unit is `unit` pixels.
 * Both renderers use exactly this: the live view as CSS, a recording on the artwork's pixels.
 */
export function poseMatrix(pose: PointerPose, unit: number): [number, number, number, number, number, number] {
  const radians = (degrees: number) => (degrees * Math.PI) / 180
  const multiply = (m: number[], n: number[]) => [m[0]! * n[0]! + m[2]! * n[1]!, m[1]! * n[0]! + m[3]! * n[1]!, m[0]! * n[2]! + m[2]! * n[3]!, m[1]! * n[2]! + m[3]! * n[3]!]
  const rotate = (degrees: number) => [Math.cos(radians(degrees)), Math.sin(radians(degrees)), -Math.sin(radians(degrees)), Math.cos(radians(degrees))]
  const across = 1 / Math.sqrt(pose.stretch)
  let m = rotate(pose.travel)
  m = multiply(m, [pose.stretch, 0, 0, across])
  m = multiply(m, rotate(-pose.travel))
  m = multiply(m, rotate(pose.lean))
  m = multiply(m, [pose.scale, 0, 0, pose.scale])
  return [m[0]!, m[1]!, m[2]!, m[3]!, pose.driftX * unit, pose.driftY * unit]
}

/** The same matrix for CSS, applied to the artwork image with `transform-origin` at the tip (`pointerTipOrigin`). */
export function poseCssTransform(pose: PointerPose, unit: number) {
  return `matrix(${poseMatrix(pose, unit).map((value) => round(value, 4)).join(", ")})`
}

/** Where the tip sits in the artwork's image, as CSS `transform-origin`. */
export function pointerTipOrigin(unit: number) {
  const { viewBox, tip } = POINTER_ART
  return `${round((tip.x - viewBox.x) * unit, 2)}px ${round((tip.y - viewBox.y) * unit, 2)}px`
}

/**
 * The still artwork as SVG markup, `height` output pixels tall for the arrow itself. A pose moves the whole picture by
 * `poseMatrix`: CSS in the live view, the same matrix on its pixels in a recording.
 */
export function pointerSvg(options: { height: number; accent?: string }) {
  const { viewBox } = POINTER_ART
  const unit = options.height / POINTER_ART.height
  const accent = safeColour(options.accent)
  const arrow = `<path d="${ARROW}" fill="url(#body)" stroke="#ffffff" stroke-width="1.2" stroke-linejoin="miter" stroke-miterlimit="8"/>`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${round(viewBox.width * unit, 2)}" height="${round(viewBox.height * unit, 2)}" viewBox="${viewBox.x} ${viewBox.y} ${viewBox.width} ${viewBox.height}">` +
    `<defs><linearGradient id="body" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="#34343b"/><stop offset="1" stop-color="#0c0c10"/></linearGradient>` +
    // The region is the whole frame in its own units, so no part of the glow is cut.
    `<filter id="glow" filterUnits="userSpaceOnUse" x="${viewBox.x}" y="${viewBox.y}" width="${viewBox.width}" height="${viewBox.height}" color-interpolation-filters="sRGB">` +
    // A wide soft halo, then a bright edge hugging the white rim, both in the accent.
    `<feMorphology in="SourceAlpha" operator="dilate" radius="1" result="grown"/>` +
    `<feGaussianBlur in="grown" stdDeviation="4.2" result="halo"/>` +
    `<feFlood flood-color="${accent}" flood-opacity="0.62"/><feComposite in2="halo" operator="in" result="outer"/>` +
    `<feGaussianBlur in="grown" stdDeviation="1.5" result="near"/>` +
    `<feFlood flood-color="${accent}" flood-opacity="1"/><feComposite in2="near" operator="in" result="inner"/>` +
    `<feMerge><feMergeNode in="outer"/><feMergeNode in="inner"/><feMergeNode in="SourceGraphic"/></feMerge>` +
    `</filter></defs>` +
    `<g filter="url(#glow)">${arrow}</g></svg>`
  )
}

/** The artwork's image size and where its tip sits in it, in output pixels, for a pointer `height` pixels tall. */
export function pointerBox(height: number) {
  const { viewBox, tip } = POINTER_ART
  const unit = height / POINTER_ART.height
  return {
    unit,
    width: viewBox.width * unit,
    height: viewBox.height * unit,
    tipX: (tip.x - viewBox.x) * unit,
    tipY: (tip.y - viewBox.y) * unit,
  }
}

/** A click's ripple size in output pixels, for a pointer `height` pixels tall. */
export const rippleSize = (height: number) => Math.round(height * 2.9) & ~1

/** A click's ripple as SVG markup `size` pixels square, as `rippleAt` draws it at one moment. */
export function rippleSvg(size: number, wave: { radius: number; ring: number; fill: number; stroke: number }, accent?: string) {
  const colour = safeColour(accent)
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">` +
    `<circle cx="${size / 2}" cy="${size / 2}" r="${round(size * wave.radius, 2)}" fill="${colour}" fill-opacity="${round(wave.fill)}" ` +
    `stroke="${colour}" stroke-opacity="${round(wave.stroke)}" stroke-width="${round(Math.max(1.5, size * wave.ring), 2)}"/></svg>`
  )
}
