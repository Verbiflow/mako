import { appearanceBackground, appearanceName, appearanceTheme, MAKO_THEME, themeCss, type Appearance, type BackgroundId, type Theme } from "@mako/host/contracts/appearance"
import { createHook, createStore } from "@/state/store"
import { PAGE_THEME_TOKENS } from "@mako/host/contracts/page-frame"

/**
 * The palette on the page (`contracts/appearance.ts`): one stylesheet in the head whose text is the theme's tokens on
 * the root. A change is one write of that text: the browser restyles from the root and repaints, React renders
 * nothing, and no box moves, since only colours change. Mako's own palette is no stylesheet at all, so a window that
 * wears it does nothing here, at start or after.
 *
 * The background behind an empty Thread is the one scene component's (`OceanScene`), which alone reads it here.
 */

const SHEET_ID = "mako-theme"
/** What the sheet says now: "" while Mako's own palette is on, as before any is chosen. */
let painted = ""
/** The palette and background chosen, and those shown for a moment while the person looks at others in the picker. */
/** A look on the page: its palette (none: Mako's own) and its background. */
interface Look {
  theme: Theme | undefined
  background: BackgroundId
}
let chosen: Look = { theme: undefined, background: appearanceBackground(undefined) }
let previewing: Partial<Look> | undefined

export const backgroundStore = createStore<{ background: BackgroundId }>({ background: chosen.background })
export const useBackground = createHook(backgroundStore)

/** Said on the document once the look on the page changed (mode, palette or both), for what draws colours itself. */
export const THEME_PAINTED = "mako:theme-painted"

function paint(): void {
  const theme = previewing && "theme" in previewing ? previewing.theme : chosen.theme
  const background = previewing?.background ?? chosen.background
  if (backgroundStore.get().background !== background) backgroundStore.set({ background })
  const css = themeCss(theme)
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
  chosen = { theme: appearanceTheme(appearance ?? undefined), background: appearanceBackground(appearance) }
  paint()
}

/** Shows `theme` (`undefined`: Mako's own) or `background` until the preview ends; the choice in effect is untouched. */
export function previewAppearance(preview: { theme?: Theme; background?: BackgroundId }): void {
  previewing = {
    ...("theme" in preview && { theme: preview.theme?.name === MAKO_THEME ? undefined : preview.theme }),
    ...(preview.background && { background: preview.background }),
  }
  paint()
}

export function endPreview(): void {
  if (!previewing) return
  previewing = undefined
  paint()
}

/** The person's own choice of a palette: no Thread named on it. A built-in carries only its name. */
export function chosenAppearance(appearance: Appearance | null, theme: Theme, builtIn: boolean): Appearance {
  const background = appearance?.background
  return { theme: theme.name, ...(!builtIn && { custom: theme }), ...(background && { background }) }
}

/** The person's own choice of a background, the palette kept. */
export function chosenBackground(appearance: Appearance | null, background: BackgroundId): Appearance {
  return { theme: appearance?.theme ?? MAKO_THEME, ...(appearance?.custom && { custom: appearance.custom }), background }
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
  if (before?.by && before.by.thread === by.thread && appearanceName(before) === appearanceName(after) && before.background === after.background) return
  // Loaded with the first such change: a window that never hears one reads none of it at start.
  void Promise.all([import("sonner"), import("@/lib/toast-duration")]).then(([{ toast }, { ACTION_TOAST_MS }]) =>
    toast(`Look set to ${appearanceName(after)}`, { id: "appearance-by", description: by.title ? `by ${by.title}` : undefined, duration: ACTION_TOAST_MS, action: { label: "Undo", onClick: undo } }))
}
