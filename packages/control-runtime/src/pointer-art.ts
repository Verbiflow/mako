/**
 * Mako's agent pointer, drawn the same way everywhere: the live view paints this artwork as an image and moves it
 * with CSS, and a recording rasterizes it with the pose baked in. Its look is a dark arrow with a white rim, a soft
 * contact shadow and a two-layer glow in the accent: a tight bright edge and a wide soft halo, so it reads on light
 * and dark pages alike and says "the agent" rather than "your mouse".
 *
 * No Node APIs: the desk imports this through `@mako/control-runtime/pointer`.
 */
import type { PointerPose } from "./pointer-motion.js"

/** The brand's sea (`--sea` in the desk, oklch(0.62 0.085 246)), for pictures made away from a theme. */
export const POINTER_ACCENT = "#5a8bb7"

/** The artwork's frame, room for the glow and a full lean around the tip, in the artwork's own units. */
export const POINTER_ART = {
  viewBox: { x: -16, y: -10, width: 52, height: 52 },
  tip: { x: 5, y: 3 },
  /** The arrow's own height, which `pointerHeight` sizes. */
  height: 22,
} as const

const ARROW = "M5 3 L5 21.6 L9.4 17.6 L12.5 24.6 L15.7 23.2 L12.7 16.3 L18.6 16.3 Z"

/**
 * The pointer's height in output pixels: about a platform pointer's on a page at its own size, never smaller than a
 * small view can read, and growing with zoom. `pictureHeight` is the height of the picture it is drawn over;
 * `pageScale` is output pixels per sample unit, such as a page's CSS pixel.
 */
export function pointerHeight(pictureHeight: number, pageScale: number) {
  return Math.round(Math.min(64, Math.max(18, pictureHeight * 0.042, 30 * pageScale)))
}

/** A colour safe to place in markup: a hex, rgb()/oklch() or a named colour, else the default accent. */
function safeColour(colour: string | undefined) {
  return colour && /^[#a-zA-Z0-9(),.%\s/-]{1,64}$/.test(colour) ? colour : POINTER_ACCENT
}

const round = (value: number, places = 3) => Number(value.toFixed(places))

/** The pose's turn, stretch and drift as an SVG transform about the tip, in the artwork's units. */
export function poseSvgTransform(pose: PointerPose) {
  const { x, y } = POINTER_ART.tip
  const across = 1 / Math.sqrt(pose.stretch)
  return (
    `translate(${round(x + pose.driftX)} ${round(y + pose.driftY)}) ` +
    `rotate(${round(pose.travel, 2)}) scale(${round(pose.stretch)} ${round(across)}) rotate(${round(-pose.travel, 2)}) ` +
    `rotate(${round(pose.lean, 2)}) scale(${round(pose.scale)}) translate(${-x} ${-y})`
  )
}

/**
 * The same transform for CSS, applied to the whole artwork image with `transform-origin` at the tip
 * (`pointerTipOrigin`). `unit` is pixels per artwork unit.
 */
export function poseCssTransform(pose: PointerPose, unit: number) {
  const across = 1 / Math.sqrt(pose.stretch)
  return (
    `translate(${round(pose.driftX * unit, 2)}px, ${round(pose.driftY * unit, 2)}px) ` +
    `rotate(${round(pose.travel, 2)}deg) scale(${round(pose.stretch)}, ${round(across)}) rotate(${round(-pose.travel, 2)}deg) ` +
    `rotate(${round(pose.lean, 2)}deg) scale(${round(pose.scale)})`
  )
}

/** Where the tip sits in the artwork's image, as CSS `transform-origin`. */
export function pointerTipOrigin(unit: number) {
  const { viewBox, tip } = POINTER_ART
  return `${round((tip.x - viewBox.x) * unit, 2)}px ${round((tip.y - viewBox.y) * unit, 2)}px`
}

/**
 * The artwork as SVG markup, `height` output pixels tall for the arrow itself. With a pose, its turn, stretch,
 * opacity and blur are drawn in (a recording); without one it is the still artwork, moved by CSS (the live view).
 */
export function pointerSvg(options: { height: number; accent?: string; pose?: PointerPose }) {
  const { viewBox } = POINTER_ART
  const unit = options.height / POINTER_ART.height
  const accent = safeColour(options.accent)
  const pose = options.pose
  const blur = pose && pose.blur > 0.05 ? round(pose.blur, 2) : 0
  const opacity = pose ? round(Math.min(1, Math.max(0, pose.opacity))) : 1
  const arrow =
    `<path d="${ARROW}" fill="#1c1a17" stroke="#ffffff" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/>`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${round(viewBox.width * unit, 2)}" height="${round(viewBox.height * unit, 2)}" viewBox="${viewBox.x} ${viewBox.y} ${viewBox.width} ${viewBox.height}">` +
    `<defs><filter id="glow" x="-60%" y="-60%" width="220%" height="220%" color-interpolation-filters="sRGB">` +
    // A wide soft halo, then a crisp edge just outside the white rim, both in the accent.
    `<feMorphology in="SourceAlpha" operator="dilate" radius="1.2" result="grown"/>` +
    `<feGaussianBlur in="grown" stdDeviation="3.2" result="halo"/>` +
    `<feFlood flood-color="${accent}" flood-opacity="0.6"/><feComposite in2="halo" operator="in" result="outer"/>` +
    `<feMorphology in="SourceAlpha" operator="dilate" radius="0.9" result="rim"/>` +
    `<feGaussianBlur in="rim" stdDeviation="0.45" result="edge"/>` +
    `<feFlood flood-color="${accent}" flood-opacity="1"/><feComposite in2="edge" operator="in" result="inner"/>` +
    `<feGaussianBlur in="SourceAlpha" stdDeviation="0.7" result="contact"/><feOffset in="contact" dy="1" result="drop"/>` +
    `<feFlood flood-color="#000000" flood-opacity="0.35"/><feComposite in2="drop" operator="in" result="shadow"/>` +
    `<feMerge><feMergeNode in="outer"/><feMergeNode in="shadow"/><feMergeNode in="inner"/><feMergeNode in="SourceGraphic"/></feMerge>` +
    `</filter>` +
    (blur ? `<filter id="soft" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="${blur}"/></filter>` : "") +
    `</defs>` +
    // The pose turns the glowing arrow as a whole, as CSS turns the live view's image, so the two match.
    `<g opacity="${opacity}"${blur ? ' filter="url(#soft)"' : ""}>` +
    (pose ? `<g transform="${poseSvgTransform(pose)}"><g filter="url(#glow)">${arrow}</g></g>` : `<g filter="url(#glow)">${arrow}</g>`) +
    `</g></svg>`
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
