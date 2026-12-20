/**
 * The icons a prompt draws (Starship, oh-my-zsh and powerlevel10k themes, git's branch, a file's type) are Nerd Font
 * glyphs in the Private Use Area, which no system monospace font has: without a font that does, each drew blank.
 * The terminal names Symbols Nerd Font Mono (Nerd Fonts v3.5.1, icons only, `src/assets/fonts`) after the person's or
 * the system's monospace font, so their text font stays theirs and this one fills only the code points it lacks.
 */
export const TERMINAL_SYMBOLS_FAMILY = "Symbols Nerd Font Mono"

let loading: Promise<void> | undefined

/**
 * Loads the symbols font once, when the first terminal opens; the desk's start never reads it. xterm's WebGL renderer
 * rasterises each glyph into its atlas once, so the terminal waits for this (`terminal-lazy.tsx`): an icon it drew
 * before the font arrived stayed blank after. A font that fails to load is logged, and the terminal opens without it.
 */
export function loadTerminalSymbols(): Promise<void> {
  loading ??= (async () => {
    try {
      const source = new URL("../assets/fonts/SymbolsNerdFontMono-Regular.woff2", import.meta.url)
      const face = new FontFace(TERMINAL_SYMBOLS_FAMILY, `url(${JSON.stringify(source.href)})`)
      document.fonts.add(await face.load())
    } catch (error) {
      console.warn(
        `The terminal's symbols font didn't load; prompt icons draw blank. ${JSON.stringify({ error: error instanceof Error ? error.message : String(error) })}`
      )
    }
  })()
  return loading
}
