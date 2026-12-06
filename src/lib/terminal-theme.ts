import type { ITheme } from "@xterm/xterm"

export function terminalTheme(style: CSSStyleDeclaration): ITheme {
  return {
    background: style.getPropertyValue("--terminal"),
    foreground: style.getPropertyValue("--foreground"),
    cursor: style.getPropertyValue("--foreground"),
    cursorAccent: style.getPropertyValue("--terminal"),
    selectionBackground: style.getPropertyValue("--fill-selected"),
    // xterm draws this down the ruler's left edge and ignores "transparent".
    overviewRulerBorder: style.getPropertyValue("--terminal"),
    black: style.getPropertyValue("--terminal-black"),
    brightBlack: style.getPropertyValue("--faint"),
    white: style.getPropertyValue("--terminal-white"),
    brightWhite: style.getPropertyValue("--terminal-bright-white"),
    red: style.getPropertyValue("--terminal-red"),
    brightRed: style.getPropertyValue("--terminal-bright-red"),
    green: style.getPropertyValue("--terminal-green"),
    brightGreen: style.getPropertyValue("--terminal-bright-green"),
    yellow: style.getPropertyValue("--terminal-yellow"),
    brightYellow: style.getPropertyValue("--terminal-bright-yellow"),
    blue: style.getPropertyValue("--terminal-blue"),
    brightBlue: style.getPropertyValue("--terminal-bright-blue"),
    cyan: style.getPropertyValue("--terminal-cyan"),
    brightCyan: style.getPropertyValue("--terminal-bright-cyan"),
    magenta: style.getPropertyValue("--terminal-magenta"),
    brightMagenta: style.getPropertyValue("--terminal-bright-magenta"),
  }
}
