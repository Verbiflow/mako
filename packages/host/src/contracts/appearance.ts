import { z } from "zod"
import { PLACES, placeNamed } from "./places.js"
import { NATURAL_THEMES } from "./natural-palettes.js"

/**
 * Mako's look as data: a theme is a small set of colour tokens for each of the two modes, laid over the tokens
 * `src/index.css` defines, and nothing else. The mode (system, light or dark) is the `theme` preference; which palette
 * wears it is the `appearance` preference, and the person's saved palettes are `appearance.saved`
 * (`contracts/preferences.ts`), so the choice follows them to every window and device.
 *
 * Mako's own palette is no override at all: chosen, the page carries none of its tokens, so its colours and its start
 * are exactly `index.css`'s. Another is one stylesheet (`themeCss`) that sets these tokens on the root, written in one
 * go; every other token in `index.css` that is a tint of these (`--fill-hover`, `--sea-soft`, `--on-sea`…) follows.
 * The same stylesheet clears the chrome for glass (`SIDEBARS`), one rule.
 *
 * Colours are `#rrggbb` (or `#rgb`) or `oklch(L C H)`, nothing else, so a theme an agent writes can't carry any other
 * CSS into the page. Each is checked for contrast as WCAG AA reads it (`themeProblems`).
 */

/** A colour as a theme names it: hex, or oklch with lightness 0–1 (or a percentage), chroma and hue in degrees. */
const ThemeColorSchema = z.lazy(() => z.string().trim().toLowerCase().regex(/^(?:#[0-9a-f]{3}|#[0-9a-f]{6}|oklch\(\s*(?:0|1|0?\.\d+|1\.0+|\d{1,2}(?:\.\d+)?%|100%)\s+(?:0|0?\.\d+)\s+(?:\d{1,3}(?:\.\d+)?)\s*\))$/, "a colour is #rrggbb, #rgb or oklch(L C H)"))
type ThemeColor = string

/**
 * One mode's tokens. `background` is the window's chrome (`--shell`), `surface` a pane (`--surface`), `text` the ink
 * (`--foreground`) and `accent` the brand's one hue (`--sea`). The rest are worked out from those when left out:
 * `raised` and `popover` a step of the text over the surface, `muted` and `faint` the text toward it, and `border` the
 * text itself, at the alphas `index.css` gives its lines.
 */
export const ThemeModeSchema = z.lazy(() => z.object({
  background: ThemeColorSchema,
  surface: ThemeColorSchema,
  raised: ThemeColorSchema.optional(),
  popover: ThemeColorSchema.optional(),
  text: ThemeColorSchema,
  muted: ThemeColorSchema.optional(),
  faint: ThemeColorSchema.optional(),
  accent: ThemeColorSchema,
  border: ThemeColorSchema.optional(),
}).strict())
type ThemeMode = z.infer<typeof ThemeModeSchema>

/** A theme's name: a few words, as the person or an agent called it. */
export const ThemeNameSchema = z.lazy(() => z.string().trim().min(1).max(40).regex(/^[\p{L}\p{N}][\p{L}\p{N} '’-]*$/u, "a theme's name is letters, digits, spaces, hyphens and apostrophes"))

export const ThemeSchema = z.lazy(() => z.object({ name: ThemeNameSchema, light: ThemeModeSchema, dark: ThemeModeSchema }).strict())
export type Theme = z.infer<typeof ThemeSchema>

/** Mako's own palette's name (`MAKO_THEME`), said before the looks that name it. */
const MAKO_THEME_NAME = "Mako"

/**
 * A palette as five seeds (`seededTheme`): the neutrals' hue, their chroma in dark and in light, and the accent's hue
 * and chroma. Every plane and ink is an oklch() at the lightness `index.css` gives it, so each palette reads as Mako's
 * does; the status hues (positive, negative, caution, attention), syntax, ANSI and diff colours are never a palette's.
 */
export const PaletteSeedsSchema = z.lazy(() => z.object({
  neutralHue: z.number().min(0).max(360),
  neutralChroma: z.number().min(0).max(0.04),
  neutralChromaLight: z.number().min(0).max(0.02),
  accentHue: z.number().min(0).max(360),
  accentChroma: z.number().min(0).max(0.16),
}).strict())
type PaletteSeeds = z.infer<typeof PaletteSeedsSchema>

const chroma = (value: number) => Math.round(value * 10_000) / 10_000
const color = (lightness: number, c: number, hue: number) => `oklch(${lightness} ${chroma(c)} ${Math.round(hue * 10) / 10 % 360})`

/** The palette `seeds` make, every token derived from them as `docs/design.md` lays the ladder out. */
export function seededTheme(name: string, seeds: PaletteSeeds): Theme {
  const { neutralHue: h, neutralChroma: c, neutralChromaLight: cl, accentHue: ah, accentChroma: ac } = seeds
  return {
    name,
    dark: {
      background: color(0.175, c, h), surface: color(0.222, c * 0.7, h), raised: color(0.268, c * 0.9, h), popover: color(0.238, c * 0.8, h),
      text: color(0.93, c * 1.1, h + 10), muted: color(0.722, c, h), faint: color(0.61, c * 0.8, h), accent: color(0.74, ac, ah), border: color(0.93, c, h),
    },
    light: {
      background: color(0.938, cl, h), surface: color(0.992, cl * 0.6, h), raised: color(0.955, cl, h), popover: color(0.996, cl * 0.5, h),
      text: color(0.205, cl * 1.4, h), muted: color(0.44, cl * 1.4, h), faint: color(0.59, cl * 1.4, h), accent: color(0.5, ac * 1.12, ah), border: color(0.25, 0.004, h),
    },
  }
}

/**
 * What lies behind an empty Thread, by id. The engraving is today's, and the default; moonlit, tide and still recolour
 * or drop it; aurora and swell are their own, drawn by CSS alone. `moves` says one is animated: its motion runs only on
 * the compositor, in steps, and rests whenever the window is hidden, covered or left alone, motion is reduced, the
 * battery is low and draining, the composer has focus, or the empty Thread scrolls out of view (`ocean-scene.tsx`).
 */
export const BACKGROUNDS = [
  { id: "engraving", name: "Engraving", moves: true },
  // Still: its silver light, moving, cost the GPU process two to three times what the warm one does (16% of a core
  // against 7% on a loaded Mac), for the same scene.
  { id: "moonlit", name: "Moonlit", moves: false },
  // Still: its accent's colour is a blend over the art, which the light moving under it would have redrawn every frame
  // (17% of a core in the GPU process, `npm run audit:desk -- --phases backgrounds`).
  { id: "tide", name: "Tide", moves: false },
  { id: "still", name: "Still", moves: false },
  { id: "aurora", name: "Aurora", moves: true },
  // Still: its lines are a mask, which the compositor redrew every frame it rolled (12% of a core).
  { id: "swell", name: "Swell", moves: false },
  { id: "golden-gate", name: "Golden Gate", moves: false },
  { id: "fjord", name: "Fjord", moves: false },
  { id: "isles", name: "Isles", moves: false },
] as const
export type BackgroundId = (typeof BACKGROUNDS)[number]["id"]
const DEFAULT_BACKGROUND: BackgroundId = "engraving"
const BackgroundSchema = z.lazy(() => z.enum(BACKGROUNDS.map(({ id }) => id)))

/** The background `appearance` names, today's engraving for none or one this build doesn't know. */
export function appearanceBackground(appearance: { background?: string } | null | undefined): BackgroundId {
  return BACKGROUNDS.find((background) => background.id === appearance?.background)?.id ?? DEFAULT_BACKGROUND
}

/**
 * Glass shows the window's background through the title bar and both rails and dims it behind the conversation.
 * Solid keeps the shell and reading surface opaque. Reduce transparency defaults to Solid. A palette that fails
 * `glassHolds` always uses Solid.
 *
 * `tinted` was a third choice, the shell washed with a breath of the accent, which read as transparency and wasn't:
 * a value another device still writes reads as glass, which is what the person who chose it was after.
 */
export const SIDEBARS = ["glass", "solid"] as const
export type SidebarLook = (typeof SIDEBARS)[number]
/** What a stored `sidebar` may say: the two looks, and the retired `tinted` an older build may still write. */
const SidebarSchema = z.lazy(() => z.enum([...SIDEBARS, "tinted"]))

/** The sidebar look `appearance` names: glass for none, for the retired `tinted`, or for one this build doesn't know. */
export function appearanceSidebar(appearance: { sidebar?: string } | null | undefined): SidebarLook {
  return appearance?.sidebar === "solid" ? "solid" : "glass"
}

/** The look a window wears of `sidebar`: glass only where it holds (`glassAllowed`), else solid. */
export function sidebarWorn(sidebar: SidebarLook, glassAllowed: boolean): SidebarLook {
  return sidebar === "glass" && !glassAllowed ? "solid" : sidebar
}

/**
 * The themes the person picks from in one go: a palette with the background that suits it, the chrome glass. Mako's
 * comes first and is the default, today's palette and engraving. The background and the chrome can each be changed
 * on their own after (Settings › Appearance › Customize).
 */
export const LOOKS = [
  { name: MAKO_THEME_NAME, theme: MAKO_THEME_NAME, background: "engraving", sidebar: "glass" },
  { name: "Abyss", theme: "Abyss", background: "tide", sidebar: "glass" },
  { name: "Kelp", theme: "Kelp", background: "swell", sidebar: "glass" },
  { name: "Driftwood", theme: "Driftwood", background: "engraving", sidebar: "glass" },
  { name: "Ink", theme: "Ink", background: "still", sidebar: "glass" },
  { name: "Dusk", theme: "Dusk", background: "aurora", sidebar: "glass" },
  { name: "Coral", theme: "Coral", background: "golden-gate", sidebar: "glass" },
  { name: "Lagoon", theme: "Lagoon", background: "tide", sidebar: "glass" },
  { name: "Iris", theme: "Iris", background: "aurora", sidebar: "glass" },
  { name: "Honey", theme: "Honey", background: "engraving", sidebar: "glass" },
  { name: "Fern", theme: "Fern", background: "fjord", sidebar: "glass" },
  { name: "Orchid", theme: "Orchid", background: "isles", sidebar: "glass" },
  ...["True Black", ...PLACES.map((place) => place.name)].map((name) => ({ name, theme: name, background: "still" as const, sidebar: "glass" as const })),
] as const satisfies readonly { name: string; theme: string; background: BackgroundId; sidebar: SidebarLook }[]
export type Look = (typeof LOOKS)[number]

/** The look of that name, whatever its case. */
export function lookNamed(name: string): Look | undefined {
  const lower = name.trim().toLowerCase()
  return LOOKS.find((look) => look.name.toLowerCase() === lower)
}

/** A choice of palette and background, as the person or an agent made it. */
export const ART_STYLES = ["cinematic", "painted", "woodblock"] as const
export type ArtStyle = (typeof ART_STYLES)[number]

const choiceFields = () => ({
  theme: z.string().min(1).max(40),
  custom: ThemeSchema.optional(),
  background: BackgroundSchema.optional(),
  sidebar: SidebarSchema.optional(),
  style: z.enum(ART_STYLES).optional(),
  motion: z.boolean().optional(),
})
const ChoiceSchema = z.lazy(() => z.object(choiceFields()).strict())

/**
 * Who changed the look last when it wasn't the person: the Thread whose agent did, and what was in effect before, which
 * Undo puts back. The person's own choice carries none.
 */
const AppearanceBySchema = z.lazy(() => z.object({
  thread: z.string().min(1).max(256),
  title: z.string().max(120),
  previous: ChoiceSchema.nullable(),
}).strict())

/**
 * The `appearance` preference: the palette in effect, by name, with its tokens when it isn't a built-in one, and the
 * background behind an empty Thread.
 */
export const AppearanceSchema = z.lazy(() => z.object({ ...choiceFields(), by: AppearanceBySchema.optional() }).strict())
export type Appearance = z.infer<typeof AppearanceSchema>

/** How many palettes the person keeps by name. */
export const SAVED_THEMES_MAX = 8
export const SavedThemesSchema = z.lazy(() => z.array(ThemeSchema).max(SAVED_THEMES_MAX))

/** Mako's own palette: no override. Its tokens here are `index.css`'s, for swatches and for a theme built on it. */
export const MAKO_THEME = MAKO_THEME_NAME

/**
 * The built-in palettes, each but Mako's five seeds (`seededTheme`). Mako's mirrors `index.css` exactly
 * (`scripts/test-appearance.ts` holds them equal) and is never written to the page.
 */
export const PALETTE_SEEDS = {
  /** Cool blue-black water. */
  Abyss: { neutralHue: 250, neutralChroma: 0.018, neutralChromaLight: 0.004, accentHue: 222, accentChroma: 0.085 },
  /** Green-grey, sea glass. */
  Kelp: { neutralHue: 165, neutralChroma: 0.01, neutralChromaLight: 0.004, accentHue: 192, accentChroma: 0.07 },
  /** Sand paper, sepia night. */
  Driftwood: { neutralHue: 70, neutralChroma: 0.016, neutralChromaLight: 0.01, accentHue: 245, accentChroma: 0.07 },
  /** Untinted greys. */
  Ink: { neutralHue: 0, neutralChroma: 0, neutralChromaLight: 0, accentHue: 245, accentChroma: 0.08 },
  /** A faint violet cast, an ice accent. */
  Dusk: { neutralHue: 300, neutralChroma: 0.016, neutralChromaLight: 0.004, accentHue: 232, accentChroma: 0.07 },
  Coral: { neutralHue: 16, neutralChroma: 0.032, neutralChromaLight: 0.018, accentHue: 26, accentChroma: 0.148 },
  Lagoon: { neutralHue: 213, neutralChroma: 0.035, neutralChromaLight: 0.018, accentHue: 165, accentChroma: 0.125 },
  Iris: { neutralHue: 277, neutralChroma: 0.04, neutralChromaLight: 0.019, accentHue: 301, accentChroma: 0.145 },
  Honey: { neutralHue: 76, neutralChroma: 0.029, neutralChromaLight: 0.02, accentHue: 66, accentChroma: 0.14 },
  Fern: { neutralHue: 146, neutralChroma: 0.026, neutralChromaLight: 0.019, accentHue: 134, accentChroma: 0.13 },
  Orchid: { neutralHue: 324, neutralChroma: 0.034, neutralChromaLight: 0.017, accentHue: 348, accentChroma: 0.15 },
} as const satisfies Record<string, PaletteSeeds>

function waterfrontTheme({ name, night, day, glow, ink }: (typeof PLACES)[number]): Theme {
  return {
    name,
    dark: {
      background: color(0.18, 0.055, night), surface: color(0.235, 0.065, night),
      raised: color(0.309, 0.079, night), popover: color(0.261, 0.063, night),
      text: color(0.98, 0.012, day), muted: color(0.84, 0.039, day),
      faint: color(0.73, 0.042, day), accent: color(0.81, 0.146, glow),
    },
    light: {
      background: color(0.926, 0.031, day), surface: color(0.978, 0.016, day),
      raised: color(0.914, 0.042, day), popover: color(0.989, 0.01, day),
      text: color(0.205, 0.065, night), muted: color(0.355, 0.067, night),
      faint: color(0.491, 0.057, night), accent: color(0.46, 0.175, ink),
    },
  }
}

export const BUILT_IN_THEMES: readonly Theme[] = [
  {
    name: MAKO_THEME,
    dark: {
      background: "oklch(0.175 0.009 50)", surface: "oklch(0.222 0.006 50)", raised: "oklch(0.268 0.008 50)", popover: "oklch(0.238 0.007 50)",
      text: "oklch(0.93 0.01 60)", muted: "oklch(0.722 0.008 58)", faint: "oklch(0.61 0.007 55)", accent: "oklch(0.74 0.08 245)",
    },
    light: {
      background: "oklch(0.938 0.001 45)", surface: "oklch(0.992 0.001 60)", raised: "oklch(0.955 0.001 50)", popover: "oklch(0.996 0.001 60)",
      text: "oklch(0.205 0.002 40)", muted: "oklch(0.44 0.002 45)", faint: "oklch(0.59 0.002 45)", accent: "oklch(0.5 0.09 248)",
    },
  },
  ...NATURAL_THEMES.filter((theme) => theme.name === "True Black"),
  ...PLACES.map(waterfrontTheme),
  ...Object.entries(PALETTE_SEEDS).map(([name, seeds]) => seededTheme(name, seeds)),
]

/** The built-in palette of that name, whatever its case. */
export function builtInTheme(name: string): Theme | undefined {
  const lower = name.trim().toLowerCase()
  return BUILT_IN_THEMES.find((theme) => theme.name.toLowerCase() === lower)
}

/** The palette `appearance` puts on the page: undefined for Mako's own, which puts nothing there. */
export function appearanceTheme(appearance: Appearance | undefined): Theme | undefined {
  if (!appearance) return undefined
  // A palette saved before a built-in took its name still owns its colours.
  if (appearance.custom) return appearance.custom
  const builtIn = builtInTheme(appearance.theme)
  if (artStyle(appearance) && builtIn?.name !== MAKO_THEME) return NATURAL_THEMES.find((theme) => theme.name === builtIn?.name) ?? builtIn
  return builtIn?.name === MAKO_THEME ? undefined : builtIn
}

/** A saved background always wins. Older choices continue to wear their original palette and engraving. */
export function artStyle(appearance: Appearance | null | undefined): ArtStyle | undefined {
  if (!appearance || appearance.background) return undefined
  const name = appearanceName(appearance)
  if (!appearance.custom && (placeNamed(name) || name === "True Black")) return appearance.style ?? "cinematic"
  return appearance.style
}

/** The palette's name as the picker and an agent read it: Mako's when nothing is chosen. */
export function appearanceName(appearance: Appearance | null | undefined): string {
  return appearance ? (appearance.custom?.name ?? builtInTheme(appearance.theme)?.name ?? MAKO_THEME) : MAKO_THEME
}

// ---------------------------------------------------------------------------------------------------------------------
// Colour arithmetic: enough of OKLab and sRGB to say a colour's luminance, and a mix of two as `color-mix(in oklab)`
// paints it.

type Lab = readonly [number, number, number]

/** A colour the schema took, in OKLab. */
function toOklab(color: ThemeColor): Lab {
  const value = color.trim().toLowerCase()
  if (value.startsWith("#")) {
    const hex = value.length === 4 ? value.slice(1).split("").map((digit) => digit + digit).join("") : value.slice(1)
    const channel = (at: number) => decode(Number.parseInt(hex.slice(at, at + 2), 16) / 255)
    return linearToOklab(channel(0), channel(2), channel(4))
  }
  const [l = "0", c = "0", h = "0"] = value.slice(6, -1).trim().split(/\s+/)
  const lightness = l.endsWith("%") ? Number(l.slice(0, -1)) / 100 : Number(l)
  const hue = (Number(h) * Math.PI) / 180
  return [lightness, Number(c) * Math.cos(hue), Number(c) * Math.sin(hue)]
}

function decode(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
}

function linearToOklab(r: number, g: number, b: number): Lab {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]
}

/** Relative luminance (WCAG), the colour clipped into sRGB as a display shows it. */
function luminance([L, a, b]: Lab): number {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const clip = (value: number) => Math.min(1, Math.max(0, value))
  const r = clip(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)
  const g = clip(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)
  const bl = clip(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl
}

/** `amount` of `top` over `base`, as `color-mix(in oklab, top amount, base)`. */
function mix(top: Lab, amount: number, base: Lab): Lab {
  return [base[0] + (top[0] - base[0]) * amount, base[1] + (top[1] - base[1]) * amount, base[2] + (top[2] - base[2]) * amount]
}

export function contrast(one: Lab, other: Lab): number {
  const [light, dark] = [luminance(one), luminance(other)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}

/** What `themeCss` derives for a token left out, as a fraction of the text over the surface. */
const DERIVED = { raised: 0.06, popover: 0.025, muted: 0.74, faint: 0.56 } as const

/** Each plane and ink a mode paints, the left-out ones worked out as the page works them out. */
function resolved(mode: ThemeMode) {
  const surface = toOklab(mode.surface)
  const text = toOklab(mode.text)
  const or = (color: ThemeColor | undefined, amount: number) => (color ? toOklab(color) : mix(text, amount, surface))
  return {
    background: toOklab(mode.background), surface, text, accent: toOklab(mode.accent),
    raised: or(mode.raised, DERIVED.raised), popover: or(mode.popover, DERIVED.popover),
    muted: or(mode.muted, DERIVED.muted), faint: or(mode.faint, DERIVED.faint),
  }
}

/** WCAG AA: 4.5 for text, 3 for an accent that marks a control and for the faint ink of hints. */
const CONTRAST = { text: 4.5, muted: 4.5, faint: 3, accent: 3 } as const

/**
 * Why a theme can't be worn, in a sentence each, or none: each mode's text must read on its background, surface,
 * raised and popover planes, its muted text on the surface, its faint text and the accent on the background; and a
 * dark mode is light ink on a dark ground, a light one the reverse.
 */
export function themeProblems(theme: Theme): string[] {
  const problems: string[] = []
  for (const name of ["dark", "light"] as const) {
    const mode = resolved(theme[name])
    const check = (ink: Lab, inkName: string, ground: Lab, groundName: string, least: number) => {
      const ratio = contrast(ink, ground)
      if (ratio < least) problems.push(`${name}: ${inkName} on ${groundName} is ${ratio.toFixed(2)}:1, under ${least}:1`)
    }
    if ((luminance(mode.text) > luminance(mode.background)) !== (name === "dark")) problems.push(`${name}: a ${name} mode's text is ${name === "dark" ? "lighter" : "darker"} than its background`)
    for (const plane of ["background", "surface", "raised", "popover"] as const) check(mode.text, "text", mode[plane], plane, CONTRAST.text)
    check(mode.muted, "muted text", mode.surface, "surface", CONTRAST.muted)
    check(mode.faint, "faint text", mode.surface, "surface", CONTRAST.faint)
    check(mode.accent, "accent", mode.background, "background", CONTRAST.accent)
  }
  return problems
}

// ---------------------------------------------------------------------------------------------------------------------
// The stylesheet.

/** The lines' alphas `index.css` gives each mode: hairline, border, input, ring. */
const LINES = { dark: [10, 14, 17, 34], light: [9, 12, 15, 36] } as const

function round(value: number): number {
  return Math.round(value * 1000) / 1000
}

function modeCss(mode: ThemeMode, dark: boolean): string {
  const line = mode.border ?? "var(--foreground)"
  const [hairline, border, input, ring] = LINES[dark ? "dark" : "light"]
  const over = (amount: number) => `color-mix(in oklab, var(--foreground) ${round(amount * 100)}%, var(--surface))`
  const lineAt = (alpha: number) => `color-mix(in oklab, ${line} ${alpha}%, transparent)`
  const tokens: [string, string][] = [
    ["--shell", mode.background],
    ["--surface", mode.surface],
    ["--raised", mode.raised ?? over(DERIVED.raised)],
    ["--popover", mode.popover ?? over(DERIVED.popover)],
    ["--foreground", mode.text],
    ["--muted-foreground", mode.muted ?? over(DERIVED.muted)],
    ["--faint", mode.faint ?? over(DERIVED.faint)],
    ["--sea", mode.accent],
    ["--hairline", lineAt(hairline)],
    ["--border", lineAt(border)],
    ["--input", lineAt(input)],
    ["--ring", lineAt(ring)],
    // shadcn's planes, which `index.css` gives literal values Mako's palette alone wears.
    ["--muted", "color-mix(in oklab, var(--foreground) 3%, var(--surface))"],
    ["--accent", "var(--raised)"],
  ]
  return tokens.map(([name, value]) => `${name}:${value}`).join(";")
}

/** The inks that can meet in the window, as painted by `.window-backdrop` in index.css. */
export const GLASS = {
  dark: { ink: 0.2, lightness: 0.32 },
  light: { ink: 0.11, lightness: 0.866, faintBoost: 0.11 },
  sea: 0.066,
  land: 0.056,
  reading: 0.66,
  selected: 0.16,
} as const

/** A palette hue at another lightness and chroma, as CSS relative colours paint it. */
function tone(source: Lab, lightness: number, chroma: number): Lab {
  const hue = Math.atan2(source[2], source[1])
  return [lightness, chroma * Math.cos(hue), chroma * Math.sin(hue)]
}

/**
 * Check the shell, the strongest stroke of each ink, the reading surface over each and the selected row.
 * The strokes replace each other where they overlap, so a crossing never adds two lights together.
 */
export function glassHolds(theme: Theme): boolean {
  return (["dark", "light"] as const).every((name) => {
    const mode = resolved(theme[name])
    const { ink, lightness } = GLASS[name]
    const grounds = [
      mode.background,
      mix(mode.text, ink, mode.background),
      tone(mode.accent, lightness, GLASS.sea),
      tone(mode.background, lightness, GLASS.land),
    ]
    const faint = name === "light" ? mix(mode.text, GLASS.light.faintBoost, mode.faint) : mode.faint
    const reads = (ground: Lab) => contrast(mode.text, ground) >= CONTRAST.text && contrast(mode.muted, ground) >= CONTRAST.muted && contrast(faint, ground) >= CONTRAST.faint
    return reads(mix(mode.accent, GLASS.selected, mode.surface)) && grounds.every((ground) => reads(ground) && reads(mix(mode.surface, GLASS.reading, ground)))
  })
}

/**
 * The stylesheet that wears `theme` (Mako's own for none) with its chrome as `sidebar`: the palette's tokens on the
 * root for each mode, and for glass, the chrome's planes clear, so the background behind the whole window
 * (`WindowBackdrop`) shows through them. Empty for Mako's own palette with solid chrome: that look writes nothing.
 */
export function themeCss(theme: Theme | undefined, sidebar: SidebarLook = "glass"): string {
  const dark = theme ? modeCss(theme.dark, true) : ""
  const light = theme ? modeCss(theme.light, false) : ""
  const glass = sidebar === "glass" ? "[data-chrome]{background-color:transparent}" : ""
  return `${dark ? `:root:not(.light){${dark}}` : ""}${light ? `:root.light{${light}}` : ""}${glass}`
}
