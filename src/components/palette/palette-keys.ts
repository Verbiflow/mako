/**
 * While the palette is open, every key pressed is the palette's: this listener is on the window's capture phase and
 * added as the desk starts, before any component's, so a listener the page underneath holds (Settings' Escape and
 * focus trap, the composer's @ list, an editor's ⌘↩, a view's Escape) never hears a key typed into the palette. The
 * palette's own code loads later (`palette-slot.tsx`) and hands its handler over while it's open (`holdPaletteKeys`).
 */
let paletteKeys: ((event: KeyboardEvent) => void) | null = null
globalThis.addEventListener?.("keydown", (event) => paletteKeys?.(event), true)

/** The open palette takes every key until the returned release runs. */
export function holdPaletteKeys(handle: (event: KeyboardEvent) => void): () => void {
  paletteKeys = handle
  return () => {
    if (paletteKeys === handle) paletteKeys = null
  }
}
