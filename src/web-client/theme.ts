import type { Appearance, Theme } from "@mako/host/contracts/appearance"
import { noteAgentAppearance, paintAppearance, themePainted, undoneAppearance, withoutTransitions } from "@/state/appearance"
import { useWebPreferences, webPreferencesStore, type WebPreferences, type WebPreferencesState } from "./account-preferences"

/** The person's choice of look: the system's, or one of Mako's two. It follows their account (`theme` preference). */
export type WebTheme = "system" | "light" | "dark"

const LIGHT = "(prefers-color-scheme: light)"

function current({ values }: WebPreferencesState = webPreferencesStore.get()): WebTheme {
  return values.theme ?? "system"
}

/** Puts the choice on the page as the desktop does (`.light` on the root), with the browser's own bars to match. */
export function applyTheme(theme: WebTheme = current()): void {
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
  // Before sign-in, only the system theme belongs to this page.
  let shown = current()
  let palette = webPreferencesStore.get().values.appearance
  paintAppearance(palette)
  applyTheme(shown)
  let received = false
  const stop = webPreferencesStore.subscribe(() => {
    const { values: { appearance }, read } = webPreferencesStore.get()
    if (appearance !== palette) {
      const before = palette
      palette = appearance
      paintAppearance(appearance)
      paintBars()
      // The first reply can replace a cached palette without a live edit.
      if (received && read) noteAgentAppearance(before, appearance, () => {
        if (appearance?.by) void preferences?.()?.set("appearance", undoneAppearance(appearance))
      })
    }
    received = read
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
