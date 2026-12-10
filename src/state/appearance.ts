import { appearanceBackground, appearanceName, appearanceSidebar, appearanceTheme, builtInTheme, glassHolds, MAKO_THEME, sidebarWorn, themeCss, type Appearance, type BackgroundId, type SidebarLook, type Theme } from "@mako/host/contracts/appearance"
import { createHook, createStore } from "@/state/store"
import { PAGE_THEME_TOKENS } from "@mako/host/contracts/page-frame"

/**
 * The palette on the page (`contracts/appearance.ts`): one stylesheet in the head whose text is the theme's tokens on
 * the root. A change is one write of that text: the browser restyles from the root and repaints, React renders
 * nothing, and no box moves, since only colours change. Mako's own palette is no stylesheet at all, so a window that
 * wears it does nothing here, at start or after.
 *
 * The background is read here by what draws it: the scene behind an empty Thread (`OceanScene`), and, with glass
 * chrome, its frosted, still copy behind the whole window that the title bar and sidebars show (`WindowBackdrop`).
 * Glass is the stylesheet's too: one rule that clears the chrome's planes.
 */

const SHEET_ID = "mako-theme"
/** What the sheet says now: "" while Mako's own palette is on, as before any is chosen. */
let painted = ""
const REDUCED_TRANSPARENCY = "(prefers-reduced-transparency: reduce)"
/** A look on the page: its palette (none: Mako's own), its background and how its chrome sits on it. */
interface Look {
  theme: Theme | undefined
  background: BackgroundId
  sidebar: SidebarLook
}
/** The look chosen, and one shown for a moment while the person looks at another in the picker. */
let chosen: Look = { theme: undefined, background: appearanceBackground(undefined), sidebar: sidebarInEffect(undefined) }
let previewing: Partial<Look> | undefined
/** The background on the page, and whether the chrome is glass, so its frosted copy lies behind the whole window. */
export const backgroundStore = createStore<{ background: BackgroundId; glass: boolean }>({ background: chosen.background, glass: false })

/**
 * Whether glass holds for `theme` (Mako's own for none): the palette's text reads on the chrome at the background's
 * brightest (`glassHolds`). Where it doesn't, the chrome is worn solid.
 */
export function glassAllowed(theme: Theme | undefined): boolean {
  // SAFETY: the built-ins always hold Mako's own.
  return glassHolds(theme ?? builtInTheme(MAKO_THEME)!)
}

/**
 * The chrome `appearance` asks for: its own choice when it made one, else glass, or solid where macOS's Reduce
 * transparency is on. The system's setting decides only the default: glass here is no see-through window but a still
 * backdrop painted under the chrome, its contrast checked (`glassHolds`), so a theme or Glass the person picks in
 * Settings is what they get. (Before, Reduce transparency silently overrode it, and a Mac with it on never showed glass.)
 */
export function sidebarInEffect(appearance: Appearance | null | undefined): SidebarLook {
  if (appearance?.sidebar) return appearanceSidebar(appearance)
  return globalThis.matchMedia?.(REDUCED_TRANSPARENCY).matches ? "solid" : appearanceSidebar(appearance)
}
export const useBackground = createHook(backgroundStore)

/** Said on the document once the look on the page changed (mode, palette or both), for what draws colours itself. */
export const THEME_PAINTED = "mako:theme-painted"

function paint(): void {
  const theme = previewing && "theme" in previewing ? previewing.theme : chosen.theme
  const background = previewing?.background ?? chosen.background
  const sidebar = sidebarWorn(previewing?.sidebar ?? chosen.sidebar, glassAllowed(theme))
  const glass = sidebar === "glass"
  const shown = backgroundStore.get()
  if (shown.background !== background || shown.glass !== glass) backgroundStore.set({ background, glass })
  const css = themeCss(theme, sidebar)
  if (css === painted) return
  painted = css
  const sheet = document.getElementById(SHEET_ID)
  // The page's head may already wear it (`index.html` puts the last look on before the first paint).
  if (sheet?.textContent === css) return
  const written = sheet ?? document.head.appendChild(Object.assign(document.createElement("style"), { id: SHEET_ID }))
  withoutTransitions(() => {
    written.textContent = css
  })
  themePainted()
}

/** The stylesheet's text in effect, for the look kept to paint before a window's first frame. */
export function paintedCss(): string {
  return painted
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

/** Tells what draws colours of its own (a terminal's canvas) that the page's colours changed. */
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


/** The system asked for less transparency, or no longer does: where the person hasn't chosen, the default follows. */
globalThis.matchMedia?.(REDUCED_TRANSPARENCY).addEventListener?.("change", () => paintAppearance(lastAppearance))

/** Shows a palette (`undefined`: Mako's own), background or sidebar until the preview ends; the choice stays. */
export function previewAppearance(preview: { theme?: Theme; background?: BackgroundId; sidebar?: SidebarLook }): void {
  previewing = {
    ...("theme" in preview && { theme: preview.theme?.name === MAKO_THEME ? undefined : preview.theme }),
    ...(preview.background && { background: preview.background }),
    ...(preview.sidebar && { sidebar: preview.sidebar }),
  }
  paint()
}

export function endPreview(): void {
  if (!previewing) return
  previewing = undefined
  paint()
}

/** The person's own choice of a whole look: a palette with its background and sidebar, no Thread named on it. */
export function chosenLook(theme: Theme, builtIn: boolean, background: BackgroundId, sidebar: SidebarLook): Appearance {
  return { theme: theme.name, ...(!builtIn && { custom: theme }), background, sidebar }
}

/** The person's own change of one part of the look, the rest kept. */
export function chosenPart(appearance: Appearance | null, part: { background?: BackgroundId; sidebar?: SidebarLook }): Appearance {
  const base = appearance ?? { theme: MAKO_THEME }
  return { theme: base.theme, ...(base.custom && { custom: base.custom }), ...(base.background && { background: base.background }), ...(base.sidebar && { sidebar: base.sidebar }), ...part }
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
