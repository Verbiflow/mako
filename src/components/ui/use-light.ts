import { useSyncExternalStore } from "react"
import { THEME_PAINTED } from "@/state/appearance"

function subscribe(changed: () => void) {
  document.addEventListener(THEME_PAINTED, changed)
  return () => document.removeEventListener(THEME_PAINTED, changed)
}

export function useLight() {
  return useSyncExternalStore(subscribe, () => document.documentElement.classList.contains("light"), () => false)
}
