import type { Theme } from "./appearance.js"

// Keep the ink and paper related to the water even when the accent comes from the sky.
function palette(name: string, hue: number, tint: number, accent: number, strength: number): Theme {
  const color = (l: number, c = tint, h = hue) => `oklch(${l} ${Math.round(c * 10000) / 10000} ${h})`
  const black = name === "True Black"
  return {
    name,
    dark: {
      background: black ? color(0) : color(0.175),
      surface: black ? color(0) : color(0.222, tint * 0.7),
      raised: color(black ? 0.205 : 0.268, tint * 0.9),
      popover: color(black ? 0.17 : 0.238, tint * 0.8),
      text: color(0.945, tint * 0.55),
      muted: color(0.75),
      faint: color(0.64, tint * 0.8),
      accent: color(0.79, strength, accent),
      border: color(0.93, tint * 0.65),
    },
    light: {
      background: color(0.944, tint * 0.54),
      surface: color(0.99, tint * 0.17),
      raised: color(0.955, tint * 0.42),
      popover: color(0.996, tint * 0.08),
      text: color(0.205),
      muted: color(0.42),
      faint: color(0.54, tint * 0.85),
      accent: color(0.465, strength, accent),
      border: color(0.25, tint * 0.4),
    },
  }
}

export const TRUE_BLACK = palette("True Black", 0, 0, 0, 0)
export const EARTH: readonly Theme[] = [
  palette("Abyss", 246, 0.038, 213, 0.132),
  palette("Kelp", 169, 0.03, 162, 0.129),
  palette("Driftwood", 62, 0.018, 47, 0.108),
  palette("Fern", 133, 0.028, 132, 0.138),
  palette("Lagoon", 203, 0.034, 187, 0.125),
]
export const EXPRESSIVE: readonly Theme[] = [
  palette("Ink", 257, 0.016, 242, 0.094),
  palette("Dusk", 277, 0.039, 28, 0.124),
  palette("Coral", 14, 0.029, 16, 0.144),
  palette("Iris", 282, 0.04, 286, 0.121),
  palette("Honey", 78, 0.026, 77, 0.148),
  palette("Orchid", 323, 0.037, 327, 0.139),
]
