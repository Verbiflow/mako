// A shared Thread's page, as `src/web-client/share.ts` exports it; `src/web-client/published.ts` holds the two to each
// other, so this can't drift from the code it describes.

/** What the page showing a shared Thread gives the viewer. */
export interface ShareViewerOptions {
  /** The gateway's origin: the page's own. */
  origin: string
  /** The share's link token, from the page's path. */
  token: string
}

/** Starts a shared Thread's page in `element`, signed in to nothing: read-only and live. */
export declare function startShareViewer(element: HTMLElement, options: ShareViewerOptions): Promise<void>
