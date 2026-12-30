import { useEffect, useRef } from "react"
import { observeVisibleAnimation } from "@/lib/visible-animation"

type Scene = {
  name: string
  style: "cinematic" | "painted" | "woodblock"
  light: boolean
  motion: boolean
}

type Coast = {
  seed: number
  land: "ice" | "pines" | "needles" | "dunes" | "volcano" | "empty"
  sun: number
  day: string
  night: string
}

// Zenith, horizon, reflected sky, deep water, sunlight. The same relief catches both lights.
const coasts = {
  Mako: { seed: 9, land: "ice", sun: 731, day: "70a7bd fff3db 5f9ca4 16334a fff4c1", night: "0b1a2d da9970 3e7078 0d202d ffd590" },
  "True Black": { seed: 55, land: "empty", sun: 648, day: "ffffff ffffff bdc2c6 131518 ffffff", night: "000000 000000 22252a 000000 e4e6ee" },
  Abyss: { seed: 241, land: "ice", sun: 419, day: "448dce e5ffff 38a5c4 082951 dcffff", night: "02071e 1368a0 155e91 01081e 85faff" },
  Kelp: { seed: 318, land: "needles", sun: 695, day: "518d84 fff0ab 42a08c 083b3d fff9cd", night: "011c29 83c2a6 0a7562 01161e b2ffb8" },
  Driftwood: { seed: 76, land: "dunes", sun: 367, day: "92abb5 ffdbad ba8265 412e33 fff2c2", night: "1f1a28 e39467 8c6354 1d131a ffdaa8" },
  Fern: { seed: 427, land: "pines", sun: 625, day: "82b8a8 fff7bb 79a845 112f2c fffebf", night: "071924 9ca956 38734c 061822 e4ff96" },
  Lagoon: { seed: 501, land: "needles", sun: 504, day: "299add fff6cb 17d9cf 00527a fff8c4", night: "001337 ff9279 00a7ad 00132d 9ffff1" },
  Ink: { seed: 631, land: "volcano", sun: 387, day: "889ab2 fff6dc 71839b 0a182d e4553a", night: "070d1b 8fa7bd 425277 050a16 ffe8c8" },
  Dusk: { seed: 164, land: "pines", sun: 475, day: "808edc ffbe92 9774a5 312650 fff7af", night: "100e38 ff7656 733b8b 100e35 ffbc82" },
  Coral: { seed: 823, land: "needles", sun: 669, day: "69bcdc ffb499 f57b73 552653 fff5bb", night: "250f38 f74456 c64061 290e33 ffbc87" },
  Iris: { seed: 273, land: "ice", sun: 702, day: "848aea ffdfeb 947cee 2d2363 fff2c7", night: "0f0736 9351ff 5454da 0a0831 73faff" },
  Honey: { seed: 348, land: "dunes", sun: 588, day: "63adc4 ffda73 f6ac37 593024 fff9ba", night: "180e23 ff9517 c7691b 1c0e1a ffe774" },
  Orchid: { seed: 487, land: "volcano", sun: 686, day: "ae8acc ffd6be ed8dda 512655 fff3c8", night: "200b35 f585c6 963d95 200a32 ffd39f" },
} satisfies Record<string, Coast>

const byName = new Map(Object.entries(coasts))

type Brush = CanvasRenderingContext2D

function wash(ctx: Brush, top: number, bottom: number, ...colors: string[]) {
  const gradient = ctx.createLinearGradient(0, top, 0, bottom)
  colors.forEach((color, index) => gradient.addColorStop(index / (colors.length - 1), color))
  return gradient
}

function oval(ctx: Brush, x: number, y: number, w: number, h: number, color: string, alpha = 1, tilt = 0) {
  ctx.fillStyle = color
  ctx.globalAlpha = alpha
  ctx.beginPath()
  ctx.ellipse(x, y, w, h, tilt, 0, Math.PI * 2)
  ctx.fill()
  ctx.globalAlpha = 1
}

const horizon = 540

// Silhouettes sit on the shoreline. Keep the center of the sky clear for the launcher.
function shoreline(ctx: Brush, name: string, ink: string, gold: string, glow: string, random: () => number) {
  function silhouette(path: string, color = ink) {
    ctx.fillStyle = color
    ctx.fill(new Path2D(path))
  }
  ctx.save()
  switch (name) {
    case "Ink":
      for (let i = 0; i < 7; i++) {
        ctx.save()
        ctx.translate(300 + i * 112, 165 + Math.abs(3 - i) * 38 + random() * 55)
        const size = 0.36 + random() * 0.72
        ctx.scale(size, size)
        silhouette("M-75 -42 Q-28 -42 0 -4 Q31 -29 64 -14 Q26 -12 0 9 Q-30 -27 -75 -42")
        ctx.restore()
      }
      break
    case "Dusk":
      // A chain of lit paper lanterns lifting off the headland.
      for (let i = 0; i < 29; i++) {
        const x = 820 + random() * 385 - i * 14
        const y = 450 - i * 13 + random() * 34
        const r = 4 + random() ** 3 * 17
        oval(ctx, x, y, r * 2, r * 2, gold, 0.17)
        oval(ctx, x, y, r, r * 1.34, glow)
        oval(ctx, x, y + r * 0.3, r * 0.84, r, gold)
        oval(ctx, x, y + r, r * 0.56, r * 0.24, ink)
      }
      break
    case "Coral":
      silhouette("M0 154 L83 183 128 238 247 267 274 306 383 332 424 448 468 477 481 540H375 Q317 500 309 413 C302 343 195 342 183 411 L157 497 195 540H0Z")
      silhouette("M0 154 L83 183 128 238 247 267 274 306 383 332 424 448 361 351 295 333 232 282 117 250 77 195Z", glow)
      break
    case "Honey":
      silhouette("M261 514 Q356 522 457 511 L427 537H293Z M366 277H370V524H366Z")
      silhouette("M357 297 Q314 416 246 496 Q297 485 357 502Z M379 321 L472 498 Q422 485 379 505Z", gold)
      break
    case "Kelp":
      silhouette("M0 414 L147 407 189 373 319 375 344 417 437 461 465 519 536 540H0Z")
      silhouette("M196 374 L211 223H278L296 374Z M201 219V208H289V219Z M210 171L243 139 280 171Z")
      silhouette("M220 177H269V205H220Z M261 232H276L290 373H260Z", gold)
      oval(ctx, 244, 189, 66, 54, gold, 0.22)
      break
    case "Lagoon":
      silhouette("M0 466 Q236 453 412 540H0Z M58 487 Q85 263 273 213 Q122 289 98 490Z")
      ctx.translate(262, 219)
      for (const tilt of [-0.94, -0.44, 0.09, 0.52, 1.09, 2.89, 3.42, 3.97]) {
        ctx.save()
        if (tilt > 2) ctx.scale(1, -1)
        ctx.rotate(tilt)
        silhouette("M0 0 Q109 -111 214 18 Q163 -12 126 -12 L130 -28 116 -12 81 -11 86 -27 68 -11 Q22 -10 0 0")
        ctx.restore()
      }
      break
    case "Fern":
      for (let i = 0; i < 18; i++) {
        const x = i * 20
        const h = 145 + random() * 246 - i * 8
        ctx.fillStyle = ink
        ctx.fillRect(x, horizon - h, 6, h)
        for (let j = 1; j <= 13; j++) {
          const y = horizon - h + j * h / 14
          const w = 10 + j * 4
          silhouette(`M${x} ${y - 42} l${w} 53 -${w} -12 -${w} 12Z`)
        }
      }
      break
    case "Orchid":
      silhouette("M0 21 Q200 221 531 128 Q378 205 203 162 Q248 241 361 259 Q238 261 160 158 L0 119Z")
      for (let i = 0; i < 64; i++) {
        const x = random() * 525
        const y = 127 + Math.sin(x / 180) * 48 + (random() - 0.56) * 165
        const r = random() * 28 + 7
        for (let j = 0; j < 5; j++) {
          const a = i + j * Math.PI * 0.4
          oval(ctx, x + Math.cos(a) * r, y + Math.sin(a) * r, r, r * 0.64, j < 3 ? glow : gold, 0.92, a)
        }
        oval(ctx, x, y, r * 0.35, r * 0.35, ink)
      }
      break
  }
  ctx.restore()
}

function paint(ctx: Brush, front: Brush, fin: Brush, { name, style, light }: Omit<Scene, "motion">, aspect: number) {
  const coast = byName.get(name) ?? coasts.Mako
  const { land } = coast
  const sun = style === "painted" ? 1200 - coast.sun : coast.sun
  let seed = coast.seed
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const small = ctx.canvas.width < 540
  const print = style === "woodblock"
  const painted = style === "painted"
  const bare = land === "empty"
  const [sky, glow, sea, ink, gold] = (light ? coast.day : coast.night).split(" ").map(hex => "#" + hex)
  const paper = bare ? gold : print ? "#ffe4ac" : "#fffcef"
  const height = print ? 249 : painted ? 298 : 450 - seed % 130
  const radius = painted ? 113 : print ? 68 : bare ? 44 : light ? 31 : 24
  const disc = bare ? (light ? ink : gold) : print ? (light ? "#df482c" : paper) : gold
  ctx.fillStyle = wash(ctx, 0, horizon, sky, sky, glow)
  ctx.fillRect(0, 0, 1200, horizon)
  if (!light && !bare) {
    for (let i = 0; i < (print ? 35 : small ? 120 : 400); i++) {
      const r = random() ** 4 * 1.65 + 0.3
      oval(ctx, random() * 1200, random() * 400, r / aspect, r, paper, random() * 0.85)
    }
  }
  if (painted && !bare) {
    // Bands of wet paint follow the same long curves with a different brush on each pass.
    for (let row = 0; row < 28; row++) {
      for (let x = -90; x < 1300; x += small ? 38 : 17) {
        const angle = x / 172 + row / 11 + coast.seed
        const y = row * 22 + Math.sin(angle) * 81 + random() * 18
        const color = row % 9 < 2 ? gold : row % 9 < 6 ? sea : glow
        oval(ctx, x, y, random() * 74 + 40, random() * 19 + 7, color, 0.14 + random() * 0.48, Math.cos(angle) * 0.44)
      }
    }
  }
  if (name === "Iris") {
    for (let x = 0; x < 1200; x += print ? 8 : 3) {
      const y = 265 + Math.sin(x / 113) * 93 + Math.cos(x / 62) * 36
      ctx.fillStyle = wash(ctx, y - 241, y, gold + "00", gold + "ae")
      ctx.fillRect(x, y - 241, print ? 5 : 4, 241 + random() * 9)
    }
  }
  ctx.save()
  ctx.translate(sun, height)
  ctx.scale(1 / aspect, 1)
  if (name === "Honey") {
    ctx.globalAlpha = print ? 0.37 : 0.23
    ctx.fillStyle = gold
    for (let i = 0; i < 32; i++) {
      ctx.rotate(Math.PI / 16)
      ctx.fill(new Path2D("M0 0 L1500 -60V60Z"))
    }
    ctx.globalAlpha = 1
  }
  if (!print && !bare && !painted) {
    const halo = ctx.createRadialGradient(0, 0, radius, 0, 0, 405)
    halo.addColorStop(0, gold + "df")
    halo.addColorStop(0.18, gold + "62")
    halo.addColorStop(1, gold + "00")
    ctx.fillStyle = halo
    ctx.fillRect(-410, -410, 820, 820)
  }
  oval(ctx, 0, 0, radius, radius, disc)
  if (bare) oval(ctx, -radius * 0.28, -radius * 0.14, radius * 0.96, radius * 0.96, sky)
  ctx.restore()

  if (!bare) {
    // Skim the clouds with short strokes, leaving a rim along the sunward edge.
    for (let i = 0; i < (painted || name === "Iris" ? 0 : print ? 3 : 12); i++) {
      seed = coast.seed * 19 + i * 3191
      const x = random() * 1200
      const y = 90 + random() * 345
      const size = random() * 65 + 25
      if (print) {
        ctx.save()
        ctx.translate(x, y)
        ctx.scale(size / 80, 0.6)
        ctx.fillStyle = paper
        ctx.fill(new Path2D("M-250 0 Q-126 -3 -85 -13 Q-45 -23 -18 -15 C8 -46 92 -42 93 -19 Q112 -22 128 -14 Q145 -6 247 -4 Q156 0 115 -10 C94 -16 75 4 42 -1 Q92 -6 76 -22 Q35 -40 -15 -12 Q-58 -16 -83 -9 Q-151 4 -250 0"))
        ctx.restore()
        continue
      }
      for (let j = 0; j < 14; j++) {
        const u = random() * 2 - 1
        const a = size * (1 - Math.abs(u)) * random()
        const cx = x + u * size * 3
        const cy = y - a * 0.4
        oval(ctx, cx, cy, size, a * 0.65, glow, 0.11)
        for (let n = 0; n < (small ? 6 : 24); n++) {
          const t = random() * 2 - 1
          oval(ctx, cx + t * size, cy - a * Math.sqrt(1 - t * t) * 0.64 + random() * 6, size * random() * 0.5, 1, gold, small ? 0.14 : 0.07)
        }
      }
    }
    const layers = print || painted ? 3 : 5
    for (let layer = 0; layer < layers; layer++) {
      seed = coast.seed * 173 + layer * 851
      const depth = layer / layers
      const phase = random() * 100
      const base = horizon - 37 + depth * 62
      function ridge(x: number) {
        const distance = Math.abs(x - sun) / 720
        const slope = Math.sin(x / 78 + phase) * 0.2 + Math.sin(x / 33 + phase) * 0.1
        const rock = Math.sin(x / 9 + phase) * 6 + Math.sin(x / 3 + phase) * 2
        let relief = distance * (300 - 130 * depth) * (0.67 + slope)
        if (land === "volcano" && layer === 1) {
          relief = 248 * Math.max(0, 1 - Math.abs(x - (sun < 600 ? 808 : 349)) / 435) ** 2
        } else if (land === "needles") {
          relief = distance * (275 + 150 * Math.tanh(5 * slope)) * (1 - depth * 0.6)
        } else if (land === "dunes") {
          return base - distance * (165 + Math.sin(x / 120 + phase) * 86)
        }
        return base - relief * (painted ? 1.46 : 1) + (painted ? 0 : rock * Math.min(1, distance * 4))
      }
      const step = painted ? 24 : small ? 6 : print ? 4 : 2
      const path = new Path2D()
      path.moveTo(0, horizon)
      for (let x = 0; x <= 1200; x += step) path.lineTo(x, ridge(x))
      path.lineTo(1200, horizon)
      path.closePath()
      ctx.save()
      ctx.clip(path)
      ctx.fillStyle = wash(ctx, 285, horizon + 30, ink, layer === layers - 1 ? ink : sea)
      ctx.globalAlpha = 0.35 + depth * 0.78
      ctx.fill(path)
      ctx.globalAlpha = 1
      for (let x = 0; x < 1200; x += step) {
        const y = ridge(x)
        const slope = (ridge(x + 9) - y) * Math.sign(sun - x)
        const snow = (land === "ice" || land === "volcano") && y < 371 + random() * 26
        const length = snow ? 18 + random() * 56 : random() * 140
        ctx.fillStyle = snow ? paper : slope > 0 ? glow : ink
        ctx.globalAlpha = snow ? (slope > 0 ? 0.9 : 0.45) : print ? 0.45 : 0.18
        ctx.beginPath()
        ctx.moveTo(x, y)
        ctx.lineTo(x + step * (print ? 0.48 : 1.4), y - 5)
        ctx.lineTo(x - length * (print ? 0.55 : slope / 15), y + length)
        ctx.fill()
      }
      ctx.restore()
      if (print || painted) {
        ctx.strokeStyle = painted ? gold : paper
        ctx.lineWidth = painted ? 5 : 1.6
        ctx.stroke(path)
      }
      if (land === "pines" || land === "needles") {
        ctx.fillStyle = ink
        ctx.globalAlpha = 0.22 + depth * 0.95
        for (let x = 0; x < 1200; x += small ? 6 : 3) {
          const y = ridge(x)
          const h = (5 + random() * 89 * depth ** 3) * (land === "pines" ? 1.6 : 0.52)
          if (y > horizon - 2) continue
          for (let n = 1; n <= 4; n++) {
            ctx.beginPath()
            ctx.moveTo(x, y - h + (n - 1) * h / 6)
            ctx.lineTo(x - h * n / 21, y - h * (4 - n) / 5 + 3)
            ctx.lineTo(x + h * n / 21, y - h * (4 - n) / 5 + 2)
            ctx.fill()
          }
        }
        ctx.globalAlpha = 1
      }
    }
  }

  shoreline(ctx, name, ink, gold, glow, random)
  seed = coast.seed * 917
  ctx.fillStyle = wash(ctx, horizon, 755, sea, ink)
  ctx.fillRect(0, horizon, 1200, 260)
  // Compress the wavelets toward the horizon. Reflection breaks wider in the near water.
  for (let i = 0; i < (small ? 900 : painted ? 1800 : 5800); i++) {
    const x = random() * 1200
    const t = random()
    const y = horizon + t * t * 260
    const reflection = Math.abs(x - sun) < (14 + t * 144) * random()
    const color = reflection ? gold : random() < 0.54 ? ink : glow
    oval(ctx, x, y, (3 + t * 41) * random(), (0.4 + t * t * 4) * (painted ? 2 : small ? 1.4 : 0.55), color, (reflection ? 0.98 : 0.38) * random(), Math.sin(x / 28 + y) * t * 0.11)
  }

  // The fin, backwash and broken reflection share a small transparent sheet.
  fin.translate(168, 119)
  fin.scale(1 / Math.max(0.86, aspect), Math.min(1, aspect / 0.86))
  oval(fin, 0, 0, 94, 7, ink)
  for (let i = 0; i < 70; i++) {
    const t = random()
    oval(fin, (random() - 0.5) * 48 + Math.sin(t * 24) * 10, t * 64, 31 * (1 - t), 1.7, ink, 0.66)
  }
  const blade = new Path2D("M-66 0 Q-38 -2 -29 -24 Q-9 -74 34 -91 C45 -95 42 -89 39 -81 Q24 -35 36 -9 Q39 -1 68 0Z")
  fin.fillStyle = wash(fin, -91, 0, bare ? "#515761" : ink, "#050d19")
  fin.fill(blade)
  fin.strokeStyle = bare ? gold : paper
  fin.lineWidth = print ? 3 : 1.6
  fin.stroke(blade)
  fin.save()
  fin.clip(blade)
  for (let i = 0; i < 54; i++) {
    fin.globalAlpha = (1 - i / 54) ** 3 * 0.7
    fin.beginPath()
    fin.moveTo(-36 + i, -4)
    fin.quadraticCurveTo(-14 + i, -66, 42 + i, -93)
    fin.stroke()
  }
  fin.restore()
  for (let i = 0; i < 345; i++) {
    const x = random() * 266 - 118
    const y = Math.sin(x / 13) * 2 + random() ** 2 * 12
    oval(fin, x, y, random() * 10, random() * 1.8, random() > 0.4 ? paper : sea, random() * (1 - Math.abs(x) / 155))
    if (i < 100) oval(fin, x * 0.51, random() ** 4 * -14, 1, 1, paper, random())
  }

  // A carved contour follows each crest. Long troughs give way to tighter curls at the edges.
  for (let row = 0; row < 6; row++) {
    seed = coast.seed * 341 + row * 4321
    const phase = random() * 12
    const crest = (x: number) => {
      const swell = Math.sin(x / 64 + phase) + Math.sin(x / 39 + phase * 2) * 0.42
      return 38 + row * 23 + (14 + row * 2) * swell + Math.sin(x / 11 + phase) * 2
    }
    const wave = new Path2D()
    wave.moveTo(-60, 200)
    for (let x = -60; x <= 1260; x += 2) wave.lineTo(x, crest(x))
    wave.lineTo(1260, 200)
    front.fillStyle = wash(front, 16 + row * 23, 68 + row * 23, sea, ink)
    front.fill(wave)
    front.lineWidth = print ? 3 : painted ? 6 : 1
    front.strokeStyle = (print ? paper : glow) + (print ? "ee" : "7f")
    front.stroke(wave)
    if (print) {
      front.save()
      for (let j = 0; j < 6; j++) {
        front.translate(0, 3)
        front.lineWidth = 1 - j / 8
        front.stroke(wave)
      }
      front.restore()
    }
    for (let i = 0; i < (small ? 275 : painted ? 450 : 1400); i++) {
      const x = random() * 1320 - 60
      const y = crest(x)
      const tilt = (crest(x + 4) - y) / 4
      const foam = y < 27 + row * 22
      oval(front, x, y + random() ** 2 * (foam ? 10 : 28) - (foam ? 4 : 0), random() * (painted ? 22 : 9), painted ? 3 : random() * (small ? 3 : 1.8), foam ? paper : sea, random() * (foam ? 0.73 : 0.35), tilt)
    }
  }
}

const movement = `
@keyframes mako-surge {
  from { transform: translate(-2%, 2%); }
  to { transform: translate(2%, -3%); }
}
@keyframes mako-surface {
  0%, 100% { transform: translate(-8%, 1%) rotate(-2deg); }
  26% { transform: translate(-4%, -4%) rotate(2deg); }
  50% { transform: translate(7%, 2%) rotate(-1deg); }
  76% { transform: translate(1%, -2%) rotate(1deg); }
}`

export function NaturalScene(props: Scene) {
  const { name, style, light, motion } = props
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = root.current
    if (!element) return
    const [back, fin, front] = Array.from(element.querySelectorAll("canvas"))
    const resize = new ResizeObserver(([{ contentRect: { width, height } }]) => {
      if (!width || !height) return
      const scale = Math.min(window.devicePixelRatio, 2048 / width, 1536 / height)
      function sheet(canvas: HTMLCanvasElement, w: number, h: number, offset = 0) {
        canvas.width = Math.ceil(width * scale * w / 1200)
        canvas.height = Math.ceil(height * scale * h / 800)
        const ctx = canvas.getContext("2d")
        ctx?.scale(canvas.width / w, canvas.height / h)
        ctx?.translate(offset, 0)
        return ctx
      }
      const sky = sheet(back, 1200, 800)
      const shark = sheet(fin, 336, 200)
      const waves = sheet(front, 1320, 200, 60)
      if (sky && shark && waves) paint(sky, waves, shark, { name, style, light }, width / height / 1.5)
    })
    // A picker can hold the entire collection. Rasterize only the cards in view.
    const visibility = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) resize.observe(element)
      else resize.unobserve(element)
    })
    visibility.observe(element)
    return () => {
      visibility.disconnect()
      resize.disconnect()
    }
  }, [name, style, light])
  useEffect(() => {
    if (motion) return observeVisibleAnimation(root.current)
  }, [motion])
  const animation = (loop: string) => ({
    animation: motion ? loop : undefined,
    animationPlayState: "var(--visible-animation-state, paused)",
  })
  return (
    <div ref={root} aria-hidden="true" style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none" }}>
      {motion && <style>{movement}</style>}
      <canvas style={{ position: "absolute", width: "100%", height: "100%" }} />
      <canvas style={{ position: "absolute", width: "28%", height: "25%", top: "62%", left: "57%", ...animation("mako-surface 14s ease-in-out infinite") }} />
      <canvas style={{ position: "absolute", width: "110%", height: "25%", top: "78%", left: "-5%", ...animation("mako-surge 5s ease-in-out infinite alternate") }} />
    </div>
  )
}
