import { createElement, StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./style.css"
import { Toaster } from "@/components/ui/sonner"
import { Starting, Unreachable } from "./start-screens"
import { applyShownPalette, applyTheme, followSystemTheme } from "./theme"
import { ShareMissingError, ShareReader, ShareStoppedError } from "./share/reader"
import { ShareMissing, ShareStopped, ShareViewer } from "./share/viewer"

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
  try {
    await reader.read()
  } catch (error) {
    if (error instanceof ShareStoppedError) return root.render(createElement(ShareStopped))
    if (error instanceof ShareMissingError) return root.render(createElement(ShareMissing))
    return root.render(createElement(Unreachable, { message: error instanceof Error ? error.message : String(error) }))
  }
  window.mako = reader.bridge
  root.render(createElement(StrictMode, null, createElement(ShareViewer, { reader }), createElement(Toaster)))
}
