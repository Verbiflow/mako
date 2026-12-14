import type { Appearance, Theme } from "@mako/host/contracts/appearance"
import { readPreference } from "@mako/host/contracts/preferences"
import { noteAgentAppearance, paintAppearance, themePainted, undoneAppearance, withoutTransitions } from "@/state/appearance"
import { useWebPreferences, webPreferencesStore, type WebPreferences, type WebPreferencesState } from "./account-preferences"

/** The person's choice of look: the system's, or one of Mako's two. It follows their account (`theme` preference). */
export type WebTheme = "system" | "light" | "dark"

/** The look this browser showed last, painted before the account answers so a visit opens without a flash. */
const SHOWN = "mako:web:theme-shown"
/** What this browser kept before the account kept it, read only until the account's preferences take it over. */
const LEGACY = "mako:web:theme"
const LIGHT = "(prefers-color-scheme: light)"
/** The palette this browser wore last, painted with the look before the account answers. */
const PALETTE_SHOWN = "mako:web:appearance-shown"

function asTheme(value: string | null | undefined): WebTheme {
  return value === "light" || value === "dark" ? value : "system"
}

/** The account's theme once it's known; until then what this browser showed last. */
function current({ values, held, read }: WebPreferencesState = webPreferencesStore.get()): WebTheme {
  if (held.has("theme") || read) return values.theme ?? "system"
  return asTheme(localStorage.getItem(SHOWN) ?? localStorage.getItem(LEGACY))
}

/** Puts the choice on the page as the desktop does (`.light` on the root), with the browser's own bars to match. */
export function applyTheme(theme: WebTheme = current()): void {
  localStorage.setItem(SHOWN, theme)
  const light = theme === "light" || (theme === "system" && matchMedia(LIGHT).matches)
  const changed = document.documentElement.classList.contains("light") !== light
  const apply = () => {
    document.documentElement.classList.toggle("light", light)
    document.documentElement.style.colorScheme = light ? "light" : "dark"
  }
  if (changed) withoutTransitions(apply)
  else apply()
  paintBars()
  if (changed) themePainted()
}

/** The browser's own bars in the shell's colour, as the mode and palette paint it. */
function paintBars(): void {
  const light = document.documentElement.classList.contains("light")
  const bar = getComputedStyle(document.documentElement).getPropertyValue("--shell").trim()
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) meta.content = bar || (light ? "#f6f4f1" : "#161412")
}

/** The palette as this browser last wore it, painted before anything else is drawn; none for Mako's own. */
export function applyShownPalette(): void {
  try {
    const kept = localStorage.getItem(PALETTE_SHOWN)
    if (kept) paintAppearance(readPreference("appearance", JSON.parse(kept)))
  } catch {
    localStorage.removeItem(PALETTE_SHOWN)
  }
}

function applyPalette(appearance: Appearance | undefined): void {
  paintAppearance(appearance)
  paintBars()
  if (appearance) localStorage.setItem(PALETTE_SHOWN, JSON.stringify(appearance))
  else localStorage.removeItem(PALETTE_SHOWN)
}

/**
 * Follows the system's look while the choice is "system", and the account's choice of look and palette as they change,
 * on any device. `preferences` is where Undo of an agent's change of palette goes.
 */
export function followSystemTheme(preferences?: () => Pick<WebPreferences, "set"> | undefined): () => void {
  const media = matchMedia(LIGHT)
  const changed = () => {
    if (current() === "system") applyTheme("system")
  }
  media.addEventListener("change", changed)
  let shown = current()
  // Until the account answers, this browser keeps the palette it showed last; its first answer is painted, not said.
  let palette: { appearance: Appearance | undefined } | undefined
  const stop = webPreferencesStore.subscribe(() => {
    const { values, read } = webPreferencesStore.get()
    if (read && values.appearance !== palette?.appearance) {
      const before = palette
      const appearance = values.appearance
      palette = { appearance }
      applyPalette(appearance)
      if (before) noteAgentAppearance(before.appearance, appearance, () => {
        if (appearance?.by) void preferences?.()?.set("appearance", undoneAppearance(appearance))
      })
    }
    const next = current()
    if (next === shown) return
    shown = next
    applyTheme(next)
  })
  return () => {
    media.removeEventListener("change", changed)
    stop()
  }
}

/** The theme in effect, and a change to it, which goes to the account (`preferences`) and so to every device. */
export function useTheme(preferences: Pick<WebPreferences, "set">): [WebTheme, (theme: WebTheme) => void] {
  const theme = current(useWebPreferences((state) => state))
  return [theme, (next) => void preferences.set("theme", next === "system" ? null : next)]
}

/** The palette in effect and the saved ones, and the changes the picker makes, each the account's (`appearance`). */
export function usePalette(preferences: Pick<WebPreferences, "set">) {
  const values = useWebPreferences((state) => state.values)
  const appearance = values.appearance ?? null
  return {
    appearance,
    saved: values["appearance.saved"] ?? [],
    choose: (next: Appearance) => void preferences.set("appearance", next),
    save: (next: Theme[]) => void preferences.set("appearance.saved", next),
    undo: () => {
      if (appearance?.by) void preferences.set("appearance", undoneAppearance(appearance))
    },
  }
}
