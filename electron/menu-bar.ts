import { BrowserWindow, Menu, nativeImage, screen, Tray, type MenuItemConstructorOptions, type NativeImage } from "electron"
import { readFile, unwatchFile, watchFile } from "node:fs"
import { readFile as read, writeFile } from "node:fs/promises"
import { z } from "zod"
import type { LifecycleAction, LifecycleCommand, LifecycleState } from "@mako/host/contracts/app-lifecycle"
import { MENU_BAR_ICONS } from "./menu-bar-icons.js"
import { lifecycleCommandFor, menuBarEntries, menuBarLook, type AgentState, type MenuBarAction, type MenuBarEntry } from "./menu-bar-menu.js"

/**
 * Mako in the macOS menu bar, for as long as its desktop runs (docs/updates-and-exit.md, "Quitting"). Quitting
 * closes Mako's windows and leaves its host and agents at work; this is where it went: the fin, with a dot while agents
 * work, and a menu of what they're doing, Open Mako, Restart Mako and Quit Mako Completely. The first quit says so once,
 * in a small note under the icon (`showQuitNote`).
 *
 * It reads the host's lifecycle every few seconds, a call on its socket rather than a second event stream, and again
 * as the menu opens, so the menu is current when it's read.
 */
export interface MenuBarDependencies {
  /** Reads the host's lifecycle, or carries out a command and answers the lifecycle after it; rejects with no host. */
  lifecycle(command?: LifecycleCommand): Promise<LifecycleState>
  /** Where this desktop keeps what it says once (the first quit's note), beside its windows' storage. */
  stateFile: string
  /** Opens a window, or brings back the one there is. */
  open(): void
  openConversation(id: string): void
  /** Mako's own quit: once the host has gone, the desktop follows (`client-main.ts`). */
  leaving(action: "quit" | "restart"): void
  /**
   * The host stopped answering. `seen` is the last operation it was carrying out (a restart, an install, a quit), or
   * null when it was idle: it crashed, or went between two readings.
   */
  hostGone(seen: LifecycleAction | null): void
  log(message: string, fields?: Record<string, string | number | boolean | undefined>): void
}

const READ_EVERY_MS = 3_000
/** How long a reading may take before the host counts as gone. */
const READ_WITHIN_MS = 1_000
const MenuBarStateSchema = z.object({ noteShown: z.boolean().optional() }).loose()
/** How long the menu waits for a fresh reading before it opens on the last one. */
const FRESH_WITHIN_MS = 350
const NOTE = { width: 296, height: 132, closeAfterMs: 14_000 }
/** How long a proof's menu stays open (`watchProof`). */
const PROOF_MENU_MS = 4_000
/** Where the note's buttons point: never loaded, since every navigation is cancelled and read (`.invalid` resolves nowhere). */
const NOTE_LINK = "https://note.mako.invalid/"

function icon(look: "idle" | "working"): NativeImage {
  const image = nativeImage.createFromBuffer(Buffer.from(MENU_BAR_ICONS[look].x1, "base64"), { scaleFactor: 1 })
  image.addRepresentation({ scaleFactor: 2, buffer: Buffer.from(MENU_BAR_ICONS[look].x2, "base64") })
  image.setTemplateImage(true)
  return image
}

/** The system's own status dots, as Messages and Mail mark an account: green at work, yellow waiting on the person. */
function stateImage(state: AgentState): NativeImage {
  const name = state === "working" ? "NSStatusAvailable" : state === "needs-you" ? "NSStatusPartiallyAvailable" : "NSStatusNone"
  return nativeImage.createFromNamedImage(name).resize({ width: 12, height: 12 })
}

export class MenuBar {
  private tray: Tray | null = null
  private readonly icons = { idle: icon("idle"), working: icon("working") }
  private lifecycle: LifecycleState | null = null
  private reachable = true
  private seen: LifecycleAction | null = null
  private look = ""
  private timer: ReturnType<typeof setInterval> | undefined
  private note: BrowserWindow | null = null
  private proofFile: string | undefined

  private readonly dependencies: MenuBarDependencies

  constructor(dependencies: MenuBarDependencies) {
    this.dependencies = dependencies
  }

  start(): void {
    if (this.tray) return
    this.tray = new Tray(this.icons.idle)
    this.tray.setToolTip("Mako")
    // A click opens the menu at once rather than after the double-click interval.
    this.tray.setIgnoreDoubleClickEvents(true)
    // Built as it opens rather than set ahead: it's read fresh, and Option shows the further choices.
    const open = (event: Electron.KeyboardEvent) => void this.popUp(Boolean(event.altKey))
    this.tray.on("click", open)
    this.tray.on("right-click", open)
    this.timer = setInterval(() => void this.refresh(), READ_EVERY_MS)
    this.timer.unref()
    void this.refresh()
  }

  async refresh(): Promise<void> {
    const lifecycle = await this.read()
    const was = this.reachable
    this.reachable = lifecycle !== null
    if (lifecycle) {
      this.lifecycle = lifecycle
      this.seen = lifecycle.operation.kind === "idle" || lifecycle.operation.kind === "error" ? null : lifecycle.operation.action
    } else if (was) this.dependencies.hostGone(this.seen)
    const look = menuBarLook(this.lifecycle, this.reachable)
    const key = `${look.working}|${look.tooltip}`
    if (key === this.look || !this.tray) return
    this.look = key
    this.tray.setImage(look.working ? this.icons.working : this.icons.idle)
    this.tray.setToolTip(look.tooltip)
  }

  /** The menu's entries now, as they'd show: for the proof and the tests that read it without opening it. */
  entries(alt = false): MenuBarEntry[] {
    return menuBarEntries(this.lifecycle, { reachable: this.reachable, alt })
  }

  private async popUp(alt: boolean): Promise<void> {
    this.closeNote()
    await Promise.race([this.refresh(), new Promise((resolve) => setTimeout(resolve, FRESH_WITHIN_MS))])
    this.tray?.popUpContextMenu(Menu.buildFromTemplate(this.entries(alt).map((entry) => this.item(entry))))
  }

  /**
   * A proof's way in (`scripts/prove-menu-bar.ts`), on only when `MAKO_MENU_BAR_PROOF` names a file: writing `open` or
   * `open-alt` to it opens the menu as a click or an Option-click does, and it closes itself after a few seconds, so a
   * proof photographs the real menu without taking the pointer from whoever is at the Mac.
   */
  watchProof(path: string): void {
    let last = ""
    watchFile(path, { interval: 300 }, () => {
      readFile(path, "utf8", (error, text) => {
        const asked = error ? "" : text.trim()
        if (!asked || asked === last) return
        last = asked
        const [what] = asked.split(" ")
        if (what !== "open" && what !== "open-alt") return
        this.dependencies.log("a proof opened the menu", { alt: what === "open-alt" })
        setTimeout(() => this.tray?.closeContextMenu(), PROOF_MENU_MS)
        void this.popUp(what === "open-alt")
      })
    })
    this.proofFile = path
  }

  private item(entry: MenuBarEntry): MenuItemConstructorOptions {
    switch (entry.kind) {
      case "separator":
        return { type: "separator" }
      case "status":
        return { label: entry.label, enabled: false }
      case "more":
        return { label: entry.label, click: () => this.dependencies.open() }
      case "agent":
        return {
          label: entry.label,
          sublabel: entry.sublabel,
          icon: stateImage(entry.state),
          enabled: entry.opens,
          click: () => this.dependencies.openConversation(entry.id),
        }
      case "action":
        return {
          label: entry.label,
          ...entry.sublabel && { sublabel: entry.sublabel },
          ...entry.accelerator && { accelerator: entry.accelerator, registerAccelerator: false },
          enabled: entry.enabled,
          click: () => void this.act(entry.action),
        }
    }
  }

  private async act(action: MenuBarAction): Promise<void> {
    if (action === "open") {
      this.dependencies.open()
      return
    }
    if (action === "quit" && !this.reachable) {
      this.dependencies.leaving("quit")
      return
    }
    try {
      if (action === "cancel") {
        await this.dependencies.lifecycle({ kind: "cancel" })
      } else {
        const lifecycle = await this.read()
        const state = await this.dependencies.lifecycle(lifecycleCommandFor(action, lifecycle))
        this.lifecycle = state
        // The host goes once the agents it waits for have stopped; the desktop follows it then (`leaving`).
        if (state.operation.kind !== "error") this.dependencies.leaving(action === "quit" ? "quit" : "restart")
      }
    } catch (error) {
      this.dependencies.log("a menu bar action failed", { action, reason: error instanceof Error ? error.message : String(error) })
    }
    void this.refresh()
  }

  /** The host's lifecycle now; null when it doesn't answer within a second. */
  private async read(): Promise<LifecycleState | null> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), READ_WITHIN_MS) })
    try {
      return await Promise.race([this.dependencies.lifecycle(), late])
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  /** The quit note, the first time Mako closes to the menu bar and never again: it's kept as said before it shows. */
  async noteOnce(): Promise<void> {
    const state = await read(this.dependencies.stateFile, "utf8").then((text) => MenuBarStateSchema.parse(JSON.parse(text)), () => ({ noteShown: false }))
    if (state.noteShown) return
    await writeFile(this.dependencies.stateFile, JSON.stringify({ ...state, noteShown: true })).catch(() => undefined)
    this.showQuitNote()
  }

  /**
   * The first quit's note, under the icon: Mako is still here, its agents still at work, and where to find it. Once,
   * quiet, and gone by itself; it never asks anything a click elsewhere doesn't answer.
   */
  showQuitNote(): void {
    if (!this.tray || this.note) return
    const bounds = this.tray.getBounds()
    const display = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y })
    const area = display.workArea
    const x = Math.round(Math.min(Math.max(bounds.x + bounds.width / 2 - NOTE.width / 2, area.x + 8), area.x + area.width - NOTE.width - 8))
    const y = Math.round(bounds.y + bounds.height + 6)
    const note = new BrowserWindow({
      x, y, width: NOTE.width, height: NOTE.height,
      show: false, frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: true, type: "panel",
      vibrancy: "popover", visualEffectState: "active", roundedCorners: true,
      // Its two buttons are links the main process reads (`will-navigate`); the page runs no script at all.
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
    })
    this.note = note
    const close = setTimeout(() => this.closeNote("timed out"), NOTE.closeAfterMs)
    note.on("closed", () => {
      clearTimeout(close)
      if (this.note === note) this.note = null
    })
    // Shown without focus, it only loses focus once the person clicked into it and then elsewhere.
    note.on("blur", () => this.closeNote("clicked elsewhere"))
    note.webContents.on("will-navigate", (event, url) => {
      event.preventDefault()
      const quit = url === `${NOTE_LINK}quit`
      this.closeNote(quit ? "quit completely" : "ok")
      if (quit) void this.act("quit")
    })
    note.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    note.once("ready-to-show", () => {
      note.showInactive()
      this.dependencies.log("the quit note is showing", { x, y })
    })
    void note.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(QUIT_NOTE_HTML)}`)
    this.dependencies.log("showed the quit note")
  }

  closeNote(why = "the menu opened"): void {
    const note = this.note
    this.note = null
    if (!note || note.isDestroyed()) return
    this.dependencies.log("closed the quit note", { why })
    note.close()
  }

  dispose(): void {
    clearInterval(this.timer)
    if (this.proofFile) unwatchFile(this.proofFile)
    this.closeNote("Mako quit")
    this.tray?.destroy()
    this.tray = null
  }
}

/**
 * The note's page: the system font and the system's own label colours, on the popover's vibrancy, in light and dark.
 * OK is the default button, as a macOS alert's is; Quit Completely beside it.
 */
const QUIT_NOTE_HTML = `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Mako is still running</title>
<style>
  :root { color-scheme: light dark; --label: rgb(0 0 0 / 0.85); --secondary: rgb(0 0 0 / 0.55); --button: rgb(0 0 0 / 0.07); --button-hover: rgb(0 0 0 / 0.12); }
  @media (prefers-color-scheme: dark) { :root { --label: rgb(255 255 255 / 0.88); --secondary: rgb(255 255 255 / 0.55); --button: rgb(255 255 255 / 0.12); --button-hover: rgb(255 255 255 / 0.18); } }
  html, body { margin: 0; height: 100%; background: transparent; -webkit-user-select: none; cursor: default; }
  body { font: 13px/1.35 -apple-system, BlinkMacSystemFont, sans-serif; color: var(--label); padding: 14px 16px 12px; box-sizing: border-box; display: flex; flex-direction: column; }
  h1 { font-size: 13px; font-weight: 600; margin: 0 0 4px; }
  p { margin: 0; font-size: 12px; color: var(--secondary); text-wrap: pretty; }
  nav { margin-top: auto; display: flex; justify-content: flex-end; gap: 8px; }
  a { font-size: 12px; text-decoration: none; color: var(--label); background: var(--button); padding: 3px 11px 4px; border-radius: 6px; }
  a:hover { background: var(--button-hover); }
  a.default { background: #007aff; color: white; background: AccentColor; color: AccentColorText; }
</style>
<h1>Mako is still running</h1>
<p>Your agents keep working. Open Mako or quit it completely from its icon here. ⌘Q can quit completely instead: Settings › General.</p>
<nav><a href="${NOTE_LINK}quit">Quit Completely</a><a class="default" href="${NOTE_LINK}ok">OK</a></nav>
`
