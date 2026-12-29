import { createElement, StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./style.css"
import { Starting, Unreachable } from "./start-screens"
import { followSystemTheme } from "./theme"
import { ShareAccessError, ShareMissingError, ShareReader, ShareStoppedError } from "./share/reader"
import { readPreference } from "@mako/host/contracts/preferences"
import { paintAppearance } from "@/state/appearance"
import type { SharedThread } from "@mako/protocol/shares"
import { JsonSchema } from "@mako/protocol/ids"

/** What the page showing a shared Thread gives the viewer. */
export interface ShareViewerOptions {
  /** The gateway's origin: the page's own. */
  origin: string
  /** The share's link token, from the page's path (`sharePageToken`). */
  token: string
}

/**
 * Starts a shared Thread's page in `element`: signed in to nothing, the Thread read through its link and followed live
 * (`share/reader.ts`), drawn by the desktop's own transcript, read-only. A stopped share's page says so, nothing more.
 */
export async function startShareViewer(element: HTMLElement, options: ShareViewerOptions): Promise<void> {
  followSystemTheme()
  const root = createRoot(element)
  root.render(createElement(Starting))
  const reader = new ShareReader(options)
  // The transcript's code (the desktop's renderer) is read while the Thread is: the page's first script is only this.
  const failed = (error: Error) => root.render(createElement(Unreachable, { message: error.message }))
  const [viewer, sonner, refused] = await Promise.all([
    import("./share/viewer").catch(failed),
    import("@/components/ui/sonner").catch(failed),
    reader.open().catch((error: Error) => error),
  ])
  if (!viewer || !sonner) return
  const { ShareMissing, ShareSignIn, ShareStopped, ShareViewer } = viewer
  if (refused instanceof ShareStoppedError) return root.render(createElement(ShareStopped))
  if (refused instanceof ShareMissingError) return root.render(createElement(ShareMissing))
  if (refused instanceof ShareAccessError) return root.render(createElement(ShareSignIn, { why: refused.why, message: refused.message }))
  if (refused instanceof Error) return failed(refused)
  if (refused) return root.render(createElement(viewer.OutputViewer, { output: refused, token: options.token }))
  wearLook(reader.thread?.look)
  window.mako = reader.bridge
  root.render(createElement(StrictMode, null, createElement(ShareViewer, { reader }), createElement(sonner.Toaster)))
}

/**
 * The owner's look, as their account keeps it: their theme (the viewer's own system's when it follows the system) and
 * their palette. Painted on this page alone: nothing is kept in this browser, which may be someone else's Mako too.
 */
function wearLook(look: SharedThread["look"]): void {
  if (!look) return
  const light = look.theme === "light" || ((look.theme ?? "system") === "system" && matchMedia("(prefers-color-scheme: light)").matches)
  document.documentElement.classList.toggle("light", light)
  document.documentElement.style.colorScheme = light ? "light" : "dark"
  const appearance = JsonSchema.safeParse(look.appearance).data
  if (appearance !== undefined) paintAppearance(readPreference("appearance", appearance))
}
