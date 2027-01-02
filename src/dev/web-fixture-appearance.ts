import { builtInTheme } from "@mako/host/contracts/appearance"
import { chosenLook } from "@/state/appearance"
import { webPreferencesStore } from "@/web-client/account-preferences"
import { followSystemTheme } from "@/web-client/theme"

/** Use the account listener in the browser fixtures, including palette switches after first paint. */
export function followFixtureAppearance(search: URLSearchParams) {
  followSystemTheme()
  const palette = builtInTheme(search.get("palette") ?? "")
  webPreferencesStore.set({
    values: {
      ...webPreferencesStore.get().values,
      theme: search.get("theme") === "light" ? "light" : "dark",
      ...(palette && { appearance: chosenLook(palette, true, null) }),
    },
  })
}
