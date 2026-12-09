import { createElement, StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./style.css"
import { Starting, Unreachable } from "./start-screens"
import { applyShownPalette, applyTheme, followSystemTheme } from "./theme"
import { ShareMissingError, ShareReader, ShareStoppedError } from "./share/reader"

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
  applyTheme()
  applyShownPalette()
  followSystemTheme()
  const root = createRoot(element)
  root.render(createElement(Starting))
  const reader = new ShareReader(options)
  // The transcript's code (the desktop's renderer) is read while the Thread is: the page's first script is only this.
  const failed = (error: Error) => root.render(createElement(Unreachable, { message: error.message }))
  const [viewer, sonner, refused] = await Promise.all([
    import("./share/viewer").catch(failed),
    import("@/components/ui/sonner").catch(failed),
    reader.read().then(() => undefined, (error: Error) => error),
  ])
  if (!viewer || !sonner) return
  const { ShareMissing, ShareStopped, ShareViewer } = viewer
  if (refused instanceof ShareStoppedError) return root.render(createElement(ShareStopped))
  if (refused instanceof ShareMissingError) return root.render(createElement(ShareMissing))
  if (refused) return failed(refused)
  window.mako = reader.bridge
  root.render(createElement(StrictMode, null, createElement(ShareViewer, { reader }), createElement(sonner.Toaster)))
}
