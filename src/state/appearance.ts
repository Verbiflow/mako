import { artStyle, type ArtStyle, appearanceBackground, appearanceName, appearanceSidebar, appearanceTheme, builtInTheme, glassHolds, MAKO_THEME, sidebarWorn, themeCss, type Appearance, type BackgroundId, type SidebarLook, type Theme } from "@mako/host/contracts/appearance"
import { createHook, createStore } from "@/state/store"
import { PAGE_THEME_TOKENS } from "@mako/host/contracts/page-frame"

/** Updating the colours takes one stylesheet write. Only the scene and its previews subscribe to artwork changes. */
export const REDUCED_GLASS = "(prefers-reduced-transparency: reduce), (forced-colors: active), (prefers-contrast: more)"
const SHEET_ID = "mako-theme"
/** What the sheet says now: "" while Mako's own palette is on, as before any is chosen. */
let painted = ""
/** A look on the page: its palette (none: Mako's own), its background and how its chrome sits on it. */
interface Look {
  theme: Theme | undefined
  background: BackgroundId
  sidebar: SidebarLook
}
/** The look chosen, and one shown for a moment while the person looks at another in the picker. */
let chosen: Look = { theme: undefined, background: appearanceBackground(undefined), sidebar: sidebarInEffect(undefined) }
type Preview = Partial<Omit<Look, "sidebar">> & { scene?: string; style?: ArtStyle }
let previewing: Preview | undefined
/** The background on the page, and whether the chrome is glass, so its still counterpart lies behind the whole window. */
interface Backdrop {
  background: BackgroundId
  glass: boolean
  scene?: string
  style?: ArtStyle
  motion: boolean
}
const backgroundStore = createStore<Backdrop>({ background: chosen.background, glass: false, motion: true })

/**
 * Whether glass holds for `theme` (Mako's own for none): the palette's text reads on the chrome at the background's
 * brightest (`glassHolds`). Where it doesn't, the chrome is worn solid.
 */
export function glassAllowed(theme: Theme | undefined): boolean {
  // SAFETY: the built-ins always hold Mako's own.
  return glassHolds(theme ?? builtInTheme(MAKO_THEME)!)
}

/** Keep the saved choice when the current display needs an opaque reading surface. */
export function sidebarInEffect(appearance: Appearance | null | undefined): SidebarLook {
  if (globalThis.matchMedia?.(REDUCED_GLASS).matches || (globalThis.CSS && !CSS.supports("backdrop-filter", "blur(1px)"))) return "solid"
  return appearanceSidebar(appearance)
}
export const useBackground = createHook(backgroundStore)

/** Said on the document once the look on the page changed (mode, palette or both), for what draws colours itself. */
export const THEME_PAINTED = "mako:theme-painted"

function paint(): void {
  const theme = previewing && "theme" in previewing ? previewing.theme : chosen.theme
  const background = previewing?.background ?? chosen.background
  const sidebar = sidebarWorn(chosen.sidebar, glassAllowed(theme))
  const glass = sidebar === "glass"
  const style = previewing ? previewing.style : artStyle(lastAppearance)
  const selected = lastAppearance?.custom ? MAKO_THEME : appearanceName(lastAppearance)
  const scene = previewing ? previewing.scene : style ? selected : undefined
  backgroundStore.set({ background, glass, scene, style, motion: lastAppearance?.motion ?? !artStyle(lastAppearance) })
  const css = themeCss(theme, sidebar)
  if (css === painted) return
  painted = css
  const sheet = document.getElementById(SHEET_ID)
  if (sheet?.textContent === css) return
  const written = sheet ?? document.head.appendChild(Object.assign(document.createElement("style"), { id: SHEET_ID }))
  withoutTransitions(() => {
    written.textContent = css
  })
  themePainted()
}

/**
 * Makes a change of look at once, with no control's colour transition under way: run alone, every control with a
 * `transition` on its colours (hover fills, rows, tabs) eased from the old palette to the new for 120 ms and more,
 * which restyled the desk 31 times in the half second after a switch (76 ms of style work on the working Apex's long
 * transcript, `npm run audit:desk -- --phases appearance`). The style is read once inside the hold, so the new colours
 * are taken with transitions off, and the hold lifts on the next frame.
 */
export function withoutTransitions(change: () => void): void {
  const root = document.documentElement
  root.setAttribute("data-look-changing", "")
  change()
  // Read for its side effect: the restyle happens here, with every transition held.
  void getComputedStyle(root).getPropertyValue("--shell")
  requestAnimationFrame(() => root.removeAttribute("data-look-changing"))
}

/** The person's theme as a page they're shown wears it (`PAGE_THEME_TOKENS`): each name with the window's value now. */
export function pageThemeTokens(): Record<string, string> {
  const style = getComputedStyle(document.documentElement)
  return Object.fromEntries(Object.entries(PAGE_THEME_TOKENS).map(([name, token]) => [name, style.getPropertyValue(token).trim()]))
}

/** Tells what draws colours of its own (the Output dock's canvas, an HTML preview's frame) that the page's colours changed. */
export function themePainted(): void {
  document.dispatchEvent(new Event(THEME_PAINTED))
}

/** Wears the palette and background `appearance` names; none (or Mako's) takes the stylesheet's text away. */
export function paintAppearance(appearance: Appearance | null | undefined): void {
  lastAppearance = appearance
  chosen = { theme: appearanceTheme(appearance ?? undefined), background: appearanceBackground(appearance), sidebar: sidebarInEffect(appearance) }
  paint()
}
/** The preference last painted, for the system's setting to be read against again when it changes. */
let lastAppearance: Appearance | null | undefined


/** Reapply the saved material when display accessibility changes. */
globalThis.matchMedia?.(REDUCED_GLASS).addEventListener?.("change", () => paintAppearance(lastAppearance))

/** Shows a palette (`undefined`: Mako's own), or background until the preview ends; the choice stays. */
export function previewAppearance(preview: Preview): void {
  previewing = preview.theme === builtInTheme(MAKO_THEME) ? { ...preview, theme: undefined } : preview
  paint()
}

export function endPreview(): void {
  if (!previewing) return
  previewing = undefined
  paint()
}

/** The person's own choice of a whole look: a palette with its background and sidebar, no Thread named on it. */
export function chosenLook(theme: Theme, builtIn: boolean, current: Appearance | null): Appearance {
  return {
    theme: theme.name,
    ...(!builtIn && { custom: theme }),
    style: current?.style ?? "cinematic",
    ...(current?.sidebar && { sidebar: current.sidebar }),
    ...(current?.motion !== undefined && { motion: current.motion }),
  }
}

/** The person's own change of one part of the look, the rest kept. */
export function chosenPart(appearance: Appearance | null, part: Partial<Omit<Appearance, "by">>): Appearance {
  const base = { ...appearance, theme: appearance?.theme ?? MAKO_THEME }
  delete base.by
  return { ...base, ...part }
}

/** What Undo puts back of an agent's change: what was in effect before it, Mako's own if nothing was. */
export function undoneAppearance(appearance: Appearance): Appearance {
  return appearance.by?.previous ?? { theme: MAKO_THEME }
}

/**
 * Says an agent's change of look once, where the person is looking, with Undo: a change that arrives naming a Thread
 * it didn't name before. Settings › Appearance says it too for as long as it stands.
 */
export function noteAgentAppearance(before: Appearance | null | undefined, after: Appearance | null | undefined, undo: () => void): void {
  const by = after?.by
  if (!by || document.visibilityState !== "visible") return
  if (before?.by && before.by.thread === by.thread && appearanceName(before) === appearanceName(after) && before.background === after.background && before.sidebar === after.sidebar) return
  // Loaded with the first such change: a window that never hears one reads none of it at start.
  void Promise.all([import("sonner"), import("@/lib/toast-duration")]).then(([{ toast }, { ACTION_TOAST_MS }]) =>
    toast(`Look set to ${appearanceName(after)}`, { id: "appearance-by", description: by.title ? `by ${by.title}` : undefined, duration: ACTION_TOAST_MS, action: { label: "Undo", onClick: undo } }))
}
