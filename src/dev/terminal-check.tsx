// Isolated terminal fixture: real renderer and state, deterministic transport.
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { Terminal } from "@xterm/xterm"
// The dock's own way in: the panel opens once the prompt icons' font has loaded.
import { TerminalPanel } from "@/components/inspector/terminal-lazy"
import { TERMINAL_SYMBOLS_FAMILY } from "@/lib/terminal-symbols"
import { WorkspaceFocusContext } from "@/components/stage/workspace-focus-context"
import type { TerminalEvent, TerminalSession } from "@mako/host/contracts/terminal"
import { installMockBridge } from "./mock-bridge"
import { terminalActions, terminalStore } from "@/state/terminal"
import { setPref } from "@/state/prefs"
import "../index.css"

const cwd = "/Users/developer/projects/mako"
const listeners = new Set<(event: TerminalEvent) => void>()
const terminals: Terminal[] = []
const originalOpen = Terminal.prototype.open
/** For each terminal as it opened, whether the prompt icons' font had loaded: xterm measures its glyphs then. */
export const symbolsLoadedAtOpen: boolean[] = []
Terminal.prototype.open = function (parent: HTMLElement) {
  terminals.push(this)
  symbolsLoadedAtOpen.push(
    [...document.fonts].some((face) => face.family.includes(TERMINAL_SYMBOLS_FAMILY) && face.status === "loaded")
  )
  originalOpen.call(this, parent)
}
/** A Starship prompt (the branch U+E0A0, Node U+E718) and a powerline one (U+E0B0, U+E0B2 between segments, U+F113). */
export const promptGlyphs = ["\ue0a0", "\ue718", "\uf113", "\ue0b0", "\ue0b2"]
const history = [
  "\x1b[1;36m~/projects/mako\x1b[0m on \x1b[1;35m\ue0a0 main\x1b[0m \x1b[1;31m[!?]\x1b[0m via \x1b[1;32m\ue718 v22.11.0\x1b[0m",
  "\x1b[30;46m ~/projects/mako \x1b[36;45m\ue0b0\x1b[30;45m \uf113 main \x1b[0;35m\ue0b0\x1b[0m  \x1b[33m\ue0b2\x1b[30;43m 184 ms \x1b[0m",
  "$ npm run dev",
  "",
  "  \x1b[32mVITE\x1b[0m  ready in 184 ms",
  "",
  "  \x1b[34mLocal:\x1b[0m    http://localhost:5173/",
  "  \x1b[90mPress h + enter to show help\x1b[0m",
  "",
  "\x1b[32m✓\x1b[0m Connected to workspace",
  "$ ",
].join("\r\n")
let sessions: TerminalSession[] = ["Shell", "Dev server", "Tests"].map(
  (title, index) => ({
    id: `terminal-${index}`,
    title,
    cwd,
    createdAt: index,
    updatedAt: index,
    status: "running",
    cols: 80,
    rows: 24,
    sequence: 0,
  })
)
const sequences = new Map<string, number>()
const histories = new Map<string, string>()
export const inputs: Array<{ id: string; data: string }> = []
export const metrics = {
  resizes: 0,
  acknowledgements: 0,
  attachments: 0,
  writes: 0,
}
installMockBridge()
const bridge = window.mako!
bridge.terminalList = async () => sessions
bridge.terminalAttach = async (id) => {
  metrics.attachments++
  const session = sessions.find((entry) => entry.id === id)
  if (!session) throw new Error("Unknown fixture terminal")
  return {
    session,
    sequence: sequences.get(id) ?? 0,
    data: histories.get(id) ?? history,
  }
}
bridge.terminalCreate = async () => {
  const session: TerminalSession = {
    ...sessions[0],
    id: `terminal-${sessions.length}`,
    title: "Shell",
    createdAt: Date.now(),
  }
  sessions = [...sessions, session]
  emit({ type: "status", session })
  return session
}
bridge.terminalResize = async () => {
  metrics.resizes++
}
bridge.terminalAcknowledge = async () => {
  metrics.acknowledgements++
}
bridge.terminalWrite = async (id, data) => {
  metrics.writes++
  inputs.push({ id, data })
  output(data, id)
}
bridge.terminalKill = async (id) => {
  sessions = sessions.filter((session) => session.id !== id)
  emit({ type: "removed", sessionId: id })
}
bridge.onTerminalEvent = (listener) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function emit(event: TerminalEvent) {
  for (const listener of listeners) listener(event)
}
export function output(data: string, id = terminalStore.get().activeId!) {
  const sequence = (sequences.get(id) ?? 0) + 1
  sequences.set(id, sequence)
  histories.set(id, (histories.get(id) ?? history) + data)
  emit({ type: "output", sessionId: id, sequence, data })
}
export function split(orientation: "horizontal" | "vertical") {
  return terminalActions.split(orientation)
}
export function state() {
  return terminalStore.get()
}
export function font(size: number) {
  setPref("terminalFontSize", size)
}
export function replayQueries() {
  const id = terminalStore.get().activeId!
  histories.set(id, history + "\x1b[6n\x1b[c\x1b[?2004$p\r\nREPLAY_SAFE")
  terminalActions.resync(id)
}
export function terminalFor(id: string) {
  return terminals.findLast((terminal) =>
    terminal.element?.closest(`[data-terminal-session="${id}"]`)
  )!
}
/**
 * The lines a terminal under `scope` shows, read from its buffer: WebGL draws no text into the page. Undefined while
 * no terminal is open there.
 */
function terminalText(scope = ""): string | undefined {
  const element = document.querySelector(`${scope} .xterm`.trim())
  const terminal = terminals.findLast((entry) => entry.element === element)
  if (!terminal) return undefined
  const buffer = terminal.buffer.active
  const lines: string[] = []
  for (let row = buffer.viewportY; row < buffer.viewportY + terminal.rows; row++)
    lines.push(buffer.getLine(row)?.translateToString(true) ?? "")
  return lines.join("\n")
}
Object.assign(window, { terminalText })
/** Whether the terminal under `scope` draws with WebGL: its screen holds the canvas the addon draws in. */
export function drawsWithWebgl(scope = "") {
  return document.querySelector(`${scope} .xterm-screen canvas`.trim()) !== null && document.querySelector(`${scope} .xterm-rows`.trim()) === null
}
/** Loses the WebGL context of the terminal under `scope`, as a GPU process restart does. */
export function loseWebglContext(scope = "") {
  // The screen also holds the link layer's 2D canvas, which answers no WebGL context.
  const canvases = document.querySelectorAll<HTMLCanvasElement>(`${scope} .xterm-screen canvas`.trim())
  const context = [...canvases].map((canvas) => canvas.getContext("webgl2")).find((found) => found !== null)
  context?.getExtension("WEBGL_lose_context")?.loseContext()
}
/**
 * How `glyph` rasterises in the terminal under `scope`'s font list, compared with the list without the symbols font and
 * with that font alone: pixels of a 2D canvas at the terminal's size, as xterm's glyph atlas draws them.
 */
export function glyphPixels(glyph: string, scope = "") {
  const element = document.querySelector(`${scope} .xterm`.trim())
  const terminal = terminals.findLast((entry) => entry.element === element)!
  const size = Math.round(terminal.options.fontSize! * devicePixelRatio)
  const family = terminal.options.fontFamily!
  const draw = (list: string) => {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = size * 3
    const context = canvas.getContext("2d")!
    context.font = `${size}px ${list}`
    // On the baseline, not the top: "top" is placed by the first font's metrics, which differ between the lists.
    context.fillText(glyph, size, size * 2)
    return context.getImageData(0, 0, canvas.width, canvas.height).data
  }
  const drawn = draw(family)
  const same = (other: Uint8ClampedArray) => drawn.every((value, index) => value === other[index])
  return {
    family,
    inked: drawn.filter((value, index) => index % 4 === 3 && value > 0).length,
    likeSymbols: same(draw(`"${TERMINAL_SYMBOLS_FAMILY}"`)),
    likeWithout: same(draw(withoutSymbols(family))),
  }
}
function withoutSymbols(family: string) {
  return family.replace(`, "${TERMINAL_SYMBOLS_FAMILY}"`, "")
}
/**
 * Where `glyph` is drawn on the screen of the terminal under `scope`, as a rectangle of page pixels: its cell and the
 * one after, which a 1 em icon reaches into.
 */
export function glyphCell(glyph: string, scope = "") {
  const element = document.querySelector(`${scope} .xterm`.trim())
  const terminal = terminals.findLast((entry) => entry.element === element)!
  const buffer = terminal.buffer.active
  const screen = element!.querySelector(".xterm-screen")!.getBoundingClientRect()
  const width = screen.width / terminal.cols
  const height = screen.height / terminal.rows
  for (let row = 0; row < terminal.rows; row++) {
    const column = buffer.getLine(buffer.viewportY + row)?.translateToString(false).indexOf(glyph) ?? -1
    if (column >= 0)
      return { x: Math.floor(screen.x + column * width), y: Math.floor(screen.y + row * height), width: Math.ceil(width * 2), height: Math.ceil(height) }
  }
  return undefined
}
/** Takes the symbols font out of the terminal under `scope`'s list, or puts it back; returns the list it had. */
export function setFontFamily(family: string | undefined, scope = "") {
  const element = document.querySelector(`${scope} .xterm`.trim())
  const terminal = terminals.findLast((entry) => entry.element === element)!
  const had = terminal.options.fontFamily!
  terminal.options.fontFamily = family ?? withoutSymbols(had)
  return had
}
export function rendererCount() {
  return terminals.length
}
export function activate(id: string) {
  terminalActions.activate(id)
}
export function create() {
  return terminalActions.create(cwd)
}
export function latestTerminal() {
  return terminals.at(-1)!
}
export function recreateRenderer() {
  latestTerminal().write = () => {
    throw new Error("Simulated renderer failure")
  }
  output("renderer recovery")
}
export function reconnect() {
  emit({ type: "connection", state: "disconnected" })
  emit({ type: "connection", state: "connecting" })
  emit({ type: "connection", state: "ready" })
}
export function resync() {
  terminalActions.resync()
}
const root = document.getElementById("root")!
root.style.height = "100vh"
createRoot(root).render(
  <StrictMode>
    <WorkspaceFocusContext value={{ cwd, identity: cwd, ready: true }}>
      <TerminalPanel />
    </WorkspaceFocusContext>
  </StrictMode>
)
