import { BrowserWindow, powerMonitor, screen, type Display } from "electron"
import { join } from "node:path"
import type { ScreenPointer } from "@mako/host/contracts/desktop-channel"
import { agentPointerMove, displayOverlap } from "@mako/host/contracts/agent-pointer"

/**
 * The agent's pointer on the person's own screen while an agent drives an app's window there: Mako's arrow with its
 * accent glow, gliding to each click, scroll or drag before the input lands, drawn by a page that runs the same
 * motion as the desk's live view and recordings (`src/agent-pointer/page.ts`).
 *
 * Each display the pointer goes to gets one overlay window covering it: transparent, click-through, above every other
 * window (menus included), on every Space, and never focusable. It is a non-activating panel shown inactive, so the
 * app the person is in stays in front and keeps its key window, and every mouse event passes through it to whatever
 * is under it. It is content-protected: macOS and Windows leave it out of screenshots, screen recordings and screen
 * sharing, so the agent's own window captures (which are per window anyway) and recordings, which draw their own
 * pointer, never show it twice.
 *
 * It shows while someone is there to see it. A move is drawn, and the host is told so (which holds the agent's input
 * for the glide), unless the screen is locked, the person has been idle for `AWAY_S`, or the window is on no display.
 * The person's own mouse stays the system's cursor; the agent's is a different arrow with a coloured halo, and the
 * agent's background input never moves the system cursor.
 */

/** Idle this long and the person isn't watching: the agent's input isn't held for a pointer nobody sees. */
const AWAY_S = 120
/** A display's overlay that has drawn nothing for this long is closed; the next move opens it again. */
const CLOSE_AFTER_MS = 5 * 60_000
/** How long the page takes to fade a pointer out (`LEAVE_MS`), with room to finish. */
const LEAVE_DRAWN_MS = 400

interface Overlay {
  window: BrowserWindow
  display: number
  loaded: Promise<void>
  /** Threads whose pointer this overlay draws. */
  ids: Set<string>
  hide?: ReturnType<typeof setTimeout>
  close?: ReturnType<typeof setTimeout>
}

export interface AgentPointerOptions {
  /** Where `agent-pointer.html` and its script were built. */
  directory: string
  /** For proofs only: leave the overlay visible to screen capture, to film it. */
  capturable?: boolean
  /** For proofs only: how long the person may be idle before the overlay takes them as away; `AWAY_S` by default. */
  awaySeconds?: number
}

export class AgentPointerOverlay {
  private readonly overlays = new Map<number, Overlay>()
  /** Which display each Thread's pointer is on. */
  private readonly displays = new Map<string, number>()
  private readonly options: AgentPointerOptions
  constructor(options: AgentPointerOptions) {
    this.options = options
  }

  /** Draws a move or a leave; answers whether the person sees the move. */
  show(pointer: ScreenPointer): boolean {
    if ("leave" in pointer) {
      this.leave(pointer.conversationId)
      return false
    }
    if (powerMonitor.getSystemIdleState(this.options.awaySeconds ?? AWAY_S) !== "active") {
      this.leave(pointer.conversationId)
      return false
    }
    const display = onDisplay(pointer.screen)
    if (!display) {
      this.leave(pointer.conversationId)
      return false
    }
    const was = this.displays.get(pointer.conversationId)
    if (was !== undefined && was !== display.id) this.drop(pointer.conversationId, was)
    this.displays.set(pointer.conversationId, display.id)
    const overlay = this.overlay(display)
    overlay.ids.add(pointer.conversationId)
    clearTimeout(overlay.hide)
    clearTimeout(overlay.close)
    overlay.hide = overlay.close = undefined
    const move = agentPointerMove(pointer, display.bounds)
    void overlay.loaded.then(() => {
      if (overlay.window.isDestroyed()) return
      if (!overlay.window.isVisible()) overlay.window.showInactive()
      void overlay.window.webContents.executeJavaScript(`window.makoAgentPointer?.move(${JSON.stringify(move)})`).catch(() => undefined)
    })
    return true
  }

  /** The Thread's turn ended: its pointer fades, and an overlay with nothing left to draw hides. */
  leave(conversationId: string) {
    const display = this.displays.get(conversationId)
    this.displays.delete(conversationId)
    const overlay = display === undefined ? undefined : this.overlays.get(display)
    if (!overlay || !overlay.ids.delete(conversationId)) return
    void this.call(overlay, `window.makoAgentPointer?.leave(${JSON.stringify(conversationId)})`)
    this.settle(overlay)
  }

  dispose() {
    for (const overlay of this.overlays.values()) this.close(overlay)
    this.displays.clear()
  }

  /** Off one display at once, without fading: the pointer moved to another. */
  private drop(conversationId: string, display: number) {
    const overlay = this.overlays.get(display)
    if (!overlay || !overlay.ids.delete(conversationId)) return
    void this.call(overlay, `window.makoAgentPointer?.leave(${JSON.stringify(conversationId)}, true)`)
    this.settle(overlay)
  }

  private settle(overlay: Overlay) {
    if (overlay.ids.size) return
    clearTimeout(overlay.hide)
    clearTimeout(overlay.close)
    // Hidden once its last pointer has faded, so nothing is composited over the screen while no agent acts.
    overlay.hide = setTimeout(() => {
      if (!overlay.ids.size && !overlay.window.isDestroyed()) overlay.window.hide()
    }, LEAVE_DRAWN_MS)
    overlay.close = setTimeout(() => {
      if (!overlay.ids.size) this.close(overlay)
    }, CLOSE_AFTER_MS)
  }

  private call(overlay: Overlay, script: string) {
    return overlay.loaded.then(() => {
      if (!overlay.window.isDestroyed()) return overlay.window.webContents.executeJavaScript(script)
    }).catch(() => undefined)
  }

  private close(overlay: Overlay) {
    clearTimeout(overlay.hide)
    clearTimeout(overlay.close)
    if (this.overlays.get(overlay.display) === overlay) this.overlays.delete(overlay.display)
    if (!overlay.window.isDestroyed()) overlay.window.destroy()
  }

  private overlay(display: Display): Overlay {
    const existing = this.overlays.get(display.id)
    if (existing && !existing.window.isDestroyed()) {
      // The display may have moved or changed size since.
      const bounds = existing.window.getBounds()
      if (bounds.x !== display.bounds.x || bounds.y !== display.bounds.y || bounds.width !== display.bounds.width || bounds.height !== display.bounds.height)
        existing.window.setBounds(display.bounds)
      return existing
    }
    const window = new BrowserWindow({
      ...display.bounds,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      hiddenInMissionControl: true,
      enableLargerThanScreen: true,
      alwaysOnTop: true,
      type: "panel",
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false },
    })
    // Every click, scroll and hover goes through to the window under it.
    window.setIgnoreMouseEvents(true)
    // Above menus and the windows of full-screen apps, as a pointer is.
    window.setAlwaysOnTop(true, "screen-saver")
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    window.setContentProtection(!this.options.capturable)
    window.setBounds(display.bounds)
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    window.webContents.on("will-navigate", (event) => event.preventDefault())
    const overlay: Overlay = {
      window,
      display: display.id,
      ids: new Set(),
      loaded: window.loadFile(join(this.options.directory, "agent-pointer.html")).catch(() => undefined),
    }
    window.once("closed", () => {
      if (this.overlays.get(display.id) === overlay) this.overlays.delete(display.id)
      for (const [id, shown] of this.displays) if (shown === display.id) this.displays.delete(id)
    })
    this.overlays.set(display.id, overlay)
    return overlay
  }
}

/** The display most of the window is on, or none when no display shows any of it. */
function onDisplay(rect: { x: number; y: number; width: number; height: number }): Display | undefined {
  const bounds = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) }
  const display = screen.getDisplayMatching(bounds)
  return displayOverlap(bounds, display.bounds) > 0 ? display : undefined
}
