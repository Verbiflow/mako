import { useSyncExternalStore } from "react"

/** A phone: a finger, and a screen too narrow for two panes (the web app's phone form, `src/web-client/route.ts`). */
const PHONE_QUERY = "(pointer: coarse) and (max-width: 767px)"

function subscribe(changed: () => void): () => void {
  const query = matchMedia(PHONE_QUERY)
  query.addEventListener("change", changed)
  return () => query.removeEventListener("change", changed)
}

/** Whether a viewer opens as a phone's does: full screen, closed by a swipe down. */
export function usePhoneViewer(): boolean {
  return useSyncExternalStore(subscribe, () => matchMedia(PHONE_QUERY).matches, () => false)
}
