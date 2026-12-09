/**
 * The control a person pressed last, and when. A popover asked for from state (`confirmAction`, Wait › At a time…)
 * has no trigger of its own: it opens at whatever was pressed to ask for it, the way a menu opens at its button.
 */
let pressed: { element: Element; place: DOMRect; at: number } | null = null

/** Where a pressed control stood when pressed: what a popover opens at once the control is gone (a menu's row). */
export interface PressedPlace {
  getBoundingClientRect(): DOMRect
}

/** Long enough for a confirmation asked for after a read or two; short enough that a press from before never counts. */
const FRESH_MS = 10_000

function note(target: EventTarget | null) {
  if (!(target instanceof Element)) return
  const element = target.closest("button, a[href], [role=menuitem], [role=option], [role=tab], input, textarea, [contenteditable=true]") ?? target
  pressed = { element, place: element.getBoundingClientRect(), at: Date.now() }
}

// A window's page only: a test in Node loads this with no document.
globalThis.document?.addEventListener("pointerdown", (event) => note(event.target), true)
// Return or Space presses the focused control; a plain key on a focused control that isn't a field is its shortcut
// (T on an automation's row turns it on). A chord (⌘K) is the window's, wherever focus is.
globalThis.document?.addEventListener("keydown", (event) => {
  const focused = document.activeElement
  if (!focused || focused === document.body) return
  const field = focused.matches("input, textarea, [contenteditable=true]")
  if (event.key === "Enter" || event.key === " " || (!field && !event.metaKey && !event.ctrlKey && !event.altKey && event.key.length === 1)) note(focused)
}, true)

/**
 * What a popover asked for from state opens at: the control just pressed, by pointer, by Return or Space on it (a
 * composer's field for a slash command) or by its own key, or where it stood if it's gone since (a menu's row, its menu closed while the
 * ask read something first). Null when nothing was, such as a shortcut pressed on the window: then it opens near the
 * top, centered, where the palette does.
 */
export function pressedAnchor(): Element | PressedPlace | null {
  if (!pressed || Date.now() - pressed.at >= FRESH_MS) return null
  if (pressed.element.isConnected) return pressed.element
  const { place } = pressed
  return { getBoundingClientRect: () => place }
}
