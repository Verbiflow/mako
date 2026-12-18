/**
 * The desktop's drive overlay (`agent-drive-electron.ts`): what the Mac helper's `--input` mode says, whose drive the
 * person's own input takes over, and where the glow and the bar go around a window. Plain functions, so a test reads
 * them without Electron.
 */

/** The bar's one way to the main process (`agent-drive-preload.ts`). */
export const AGENT_DRIVE_CHANNEL = "mako:agent-drive"

/** What the bar says: Stop or Resume pressed, or its size once drawn, with room for its shadow. */
export type AgentDriveBarMessage = { press: "stop" | "resume" } | { size: { width: number; height: number } }

/** What the main process tells the glow's and the bar's page: the drive's state, and whether an input is landing. */
export interface AgentDriveUpdate {
  state: "active" | "paused"
  acted: boolean
}

/** What the person did, as the helper says it (`mako-sleep-watch --input`). */
export type HeardInput =
  | { kind: "press" | "scroll"; x: number; y: number; windows: { pid: number; windowId: number }[] }
  | { kind: "key"; front: number }
  | { kind: "escape"; front: number }

/** A window's place, as the helper follows it. */
export type HeardFrame =
  | { kind: "frame"; windowId: number; x: number; y: number; width: number; height: number; onScreen: boolean }
  | { kind: "gone"; windowId: number }

const integer = (word: string | undefined) => (word !== undefined && /^-?\d+$/.test(word) ? Number(word) : undefined)

/** One line from the helper, or nothing for a line it doesn't say this way. */
export function readHelperLine(line: string): HeardInput | HeardFrame | undefined {
  const words = line.trim().split(" ")
  const [word] = words
  if (word === "press" || word === "scroll") {
    const x = integer(words[1])
    const y = integer(words[2])
    if (x === undefined || y === undefined || words[3] === undefined) return
    const windows = words[3] === "-"
      ? []
      : words[3].split(",").flatMap((each) => {
          const [pid, windowId] = each.split(":").map(integer)
          return pid !== undefined && windowId !== undefined ? [{ pid, windowId }] : []
        })
    return { kind: word, x, y, windows }
  }
  if (word === "key" || word === "escape") {
    const front = integer(words[1])
    if (front === undefined) return
    return word === "key" ? { kind: "key", front } : { kind: "escape", front }
  }
  if (word === "frame") {
    const [windowId, x, y, width, height, onScreen] = words.slice(1).map(integer)
    if (windowId === undefined || x === undefined || y === undefined || width === undefined || height === undefined || onScreen === undefined) return
    return { kind: "frame", windowId, x, y, width, height, onScreen: onScreen === 1 }
  }
  if (word === "gone") {
    const windowId = integer(words[1])
    return windowId === undefined ? undefined : { kind: "gone", windowId }
  }
}

export interface DrivenWindow {
  conversationId: string
  pid: number
  windowId: number
  state: "active" | "paused"
}

/**
 * The drives the person's input takes over: a press or a scroll whose front window (past the overlay's own
 * click-through glows) is a driven window; a key while a driven app is in front; Escape, every drive. A drive already
 * paused isn't paused again. The bar is the overlay's own window too, but it takes presses, so a press on Stop or
 * Resume lands on the bar and takes nothing over.
 */
export function takenOver(input: HeardInput, drives: readonly DrivenWindow[], glows: ReadonlySet<number>): DrivenWindow[] {
  const active = drives.filter((drive) => drive.state === "active")
  if (input.kind === "escape") return active
  if (input.kind === "key") return active.filter((drive) => drive.pid === input.front)
  const front = input.windows.find((window) => !glows.has(window.windowId))
  if (!front) return []
  return active.filter((drive) => drive.windowId === front.windowId && drive.pid === front.pid)
}

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** How far the glow reaches past the window's edge, in points; its window is this much larger on each side. */
export const GLOW_REACH = 28

/** The glow's own window: the driven window's frame and its reach on every side. */
export function glowBounds(frame: Rect): Rect {
  return { x: frame.x - GLOW_REACH, y: frame.y - GLOW_REACH, width: frame.width + GLOW_REACH * 2, height: frame.height + GLOW_REACH * 2 }
}

/** The gap between the window's bottom edge and the bar. */
export const BAR_GAP = 10

/**
 * Where the bar goes: centred under the window, just below its bottom edge, where it covers none of what the agent
 * works on; inside the bottom edge when the window reaches the bottom of its display; and always on the display.
 */
export function barBounds(frame: Rect, bar: { width: number; height: number }, display: Rect): Rect {
  const width = Math.min(bar.width, display.width)
  const x = Math.round(Math.min(Math.max(frame.x + (frame.width - width) / 2, display.x), display.x + display.width - width))
  const below = frame.y + frame.height + BAR_GAP
  const fits = below + bar.height <= display.y + display.height
  const y = Math.round(Math.max(display.y, fits ? below : frame.y + frame.height - BAR_GAP - bar.height))
  return { x, y, width, height: bar.height }
}
