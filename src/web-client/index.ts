import { createElement, StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./style.css"
import { Starting, Unreachable } from "./start-screens"
import { WebApp } from "./app"
import { WebClient, WebClientContext, type WebClientOptions } from "./client"
import { startProbe } from "./probe"
import { SignedOutError } from "./gateway"
import { holdInstallPrompt } from "./install"
import { fillOldIcon } from "./old-icon"
import { followSystemTheme } from "./theme"
import { webPreferencesStore } from "./account-preferences"
import { applyProjectIcons } from "@/state/repo-avatars"

export { SignedOutError, type WebAccount, type WebConnection } from "./gateway"
export type { WebClientOptions } from "./client"

/**
 * Starts Mako's web app in `element`: signed in with the page's sign-in, the account's Threads followed, each opened
 * on its owner through the gateway and drawn by the desktop's own renderer. Without a sign-in it goes to `signInUrl`.
 */
export async function startWebApp(element: HTMLElement, options: WebClientOptions): Promise<void> {
  let client: WebClient | undefined
  // Before the first paint: a Home Screen icon added under the old status bar style is given the whole screen.
  fillOldIcon()
  followSystemTheme(() => client?.preferences)
  // The icons the person chose for projects follow the account, as on the desk (`rail.projectIcons`).
  webPreferencesStore.subscribe(() => applyProjectIcons(webPreferencesStore.get().values["rail.projectIcons"]))
  holdInstallPrompt()
  startProbe({ origin: options.origin, build: options.build, token: () => client?.gateway.held() })
  const root = createRoot(element)
  root.render(createElement(Starting))
  try {
    client = await WebClient.start(options)
  } catch (error) {
    if (error instanceof SignedOutError) {
      location.assign(options.signInUrl(location.pathname + location.search))
      return
    }
    root.render(createElement(Unreachable, { message: error instanceof Error ? error.message : String(error) }))
    return
  }
  root.render(createElement(StrictMode, null, createElement(WebClientContext, { value: client }, createElement(WebApp))))
}
