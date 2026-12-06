import type { Terminal } from "@xterm/xterm"
import { Unicode11Addon } from "@xterm/addon-unicode11"
import { WebglAddon } from "@xterm/addon-webgl"
import { TERMINAL_SYMBOLS_FAMILY } from "@/lib/terminal-symbols"

/**
 * The family a terminal draws with: the person's choice, or the system's monospace (`--font-mono`), then the symbols
 * font for the prompt icons neither has (`terminal-symbols.ts`). A trailing comma in the person's choice is dropped:
 * the canvas ignores a font list it can't parse, and draws in its default instead.
 */
export function terminalFontFamily(chosen: string, style: CSSStyleDeclaration): string {
  const family = (chosen.trim() || style.getPropertyValue("--font-mono").trim()).replace(/[\s,]+$/, "") || "monospace"
  return `${family}, "${TERMINAL_SYMBOLS_FAMILY}"`
}

/**
 * Rows at 1.15 of the font's own line: 16 px at the 12 px default. At 1.4 a row was 20 px, a dock showed a fifth fewer
 * lines than a terminal app does, and box drawing broke into dashes between rows.
 */
export const TERMINAL_LINE_HEIGHT = 1.15

/**
 * Text a program colours too close to its own background is moved to 3:1 against it (dim text to half that), and
 * every other colour is drawn as the palette has it: white on a red badge, black on a green one, black on the page.
 */
export const TERMINAL_MINIMUM_CONTRAST = 3

/**
 * Widths as Unicode 11 gives them, which is what shells and TUIs assume today: an emoji takes two cells. Under xterm's
 * default (Unicode 6) one took one, and drew over the next character. Needs `allowProposedApi`.
 */
export function measureUnicode11(terminal: Terminal): void {
  terminal.loadAddon(new Unicode11Addon())
  terminal.unicode.activeVersion = "11"
}

/**
 * Draws an open terminal with WebGL until the returned function is called; call it when the terminal leaves the screen,
 * so only terminals on screen hold a WebGL context (the browser keeps 16 and drops the oldest).
 *
 * xterm's DOM renderer laid a full screen of per-cell colour out in 17 ms a frame (42 fps); WebGL draws it in 1 ms at
 * the display's rate. Where WebGL isn't there, or its context is lost (the GPU process restarted, too many contexts),
 * the terminal goes on in the DOM renderer and the next showing tries again. The two measure a cell apart (WebGL to
 * whole device pixels), so `changed` runs after each switch, for the caller to fit the grid again.
 */
export function drawWithWebgl(terminal: Terminal, changed: () => void = () => {}): () => void {
  let addon: WebglAddon | undefined
  const release = () => {
    addon?.dispose()
    addon = undefined
  }
  try {
    addon = new WebglAddon()
    addon.onContextLoss(() => {
      console.warn("The terminal's WebGL context was lost; it draws in the DOM until it's shown again.")
      release()
      changed()
    })
    terminal.loadAddon(addon)
    changed()
  } catch (error) {
    console.warn(
      `The terminal draws in the DOM: WebGL isn't available. ${JSON.stringify({ error: error instanceof Error ? error.message : String(error) })}`
    )
    release()
  }
  return release
}
