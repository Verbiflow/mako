import { toggleFavorite, type Favorite } from "@/lib/model-favorites"
import { preferenceScope, usePreferenceScope } from "./preference"
import { prefsStore, setPref, usePrefs } from "./prefs"

const empty: Favorite[] = []

/** Stars belong to this account on this desk. They never write to models.order. */
export function useModelFavorites() {
  const scope = usePreferenceScope()
  const key = scope.localScope && "scope:" + scope.localScope
  const favorites = usePrefs((prefs) => key ? prefs.modelFavorites[key] ?? empty : empty)
  function toggle(entry: Favorite) {
    if (!key || preferenceScope.get() !== scope) return
    const saved = prefsStore.get().modelFavorites
    setPref("modelFavorites", { ...saved, [key]: toggleFavorite(saved[key] ?? empty, entry) })
  }
  return { favorites, toggle: key ? toggle : undefined }
}
