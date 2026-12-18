import { BrowserWindow, ipcMain, screen, type IpcMainEvent } from "electron"
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import type { DesktopDriveFrame, ScreenDrive } from "@mako/host/contracts/desktop-channel"
import { AGENT_DRIVE_CHANNEL, barBounds, glowBounds, readHelperLine, takenOver, type AgentDriveBarMessage, type AgentDriveUpdate, type HeardFrame, type HeardInput } from "@mako/host/contracts/agent-drive"

/**
 * "Mako is driving this window", on the person's own screen. While an agent sends input to an app's window here, the
 * window wears a soft glow in Mako's sea, and a small bar under it says so with Stop. The person's own keyboard, mouse
 * and trackpad are watched (`mako-sleep-watch --input`, which counts only the hardware's input, never what the agent
 * posts): a press or a scroll in that window, a key while its app is in front, or Escape anywhere pauses the agent at
 * once (`NativeDrives` in the host), and the bar turns to Resume and Stop.
 *
 * The glow and the bar are two windows of their own, both ordered directly above the driven window rather than above
 * everything: whatever covers the driven window covers its glow and bar too, so they never draw over the person's
 * work. They're non-activating panels that never take focus, so pressing Stop leaves the person in the app they were
 * in. The glow is click-through; the bar takes presses. Both are content-protected, so the agent's own captures,
 * recordings and screen sharing never show them.
 */

/** A drive's windows: its glow and its bar, and where the driven window is. */
interface Shown {
  conversationId: string
  pid: number
  windowId: number
  state: AgentDriveUpdate["state"]
  frame?: { x: number; y: number; width: number; height: number }
  onScreen: boolean
  glow: BrowserWindow
  bar: BrowserWindow
  glowNumber: number
  loaded: Promise<void>
  /** The bar's size as its page measured it, with room for its shadow. */
  barSize: { width: number; height: number }
}

export interface AgentDriveOptions {
  /** Where `agent-drive.html`, its script and the bar's preload were built. */
  directory: string
  /** The Mac helper (`mako-sleep-watch`), where it exists. Without it nothing is drawn: no pause, no glow. */
  helper: string | undefined
  /** What the person did, for the host. */
  send(frame: DesktopDriveFrame): void
  log?(message: string): void
  /** For proofs only: leave the glow and the bar visible to screen capture, to film them. */
  capturable?: boolean
  /** For proofs only: the light or dark look, whatever the system's appearance. */
  theme?: "light" | "dark"
  /** For proofs only, from a checkout: also take this process's posted input as the person's. */
  proofPerson?: number
}

/** How long the helper stays once nothing is driven, so a turn's next input doesn't start it again. */
const HELPER_LINGER_MS = 30_000
/** How long a leaving glow and bar take to fade (`--duration-menu-out`), with room to finish. */
const LEAVE_MS = 200
/** How often each drive's windows are put back directly above the driven window, which the person may have raised. */
const REORDER_MS = 500

export class AgentDriveOverlay {
  private readonly shown = new Map<string, Shown>()
  private readonly options: AgentDriveOptions
  private helper: ChildProcessWithoutNullStreams | undefined
  private helperGone = false
  private linger: ReturnType<typeof setTimeout> | undefined
  private reorder: ReturnType<typeof setInterval> | undefined
  private readonly heardBar = (event: IpcMainEvent, message: AgentDriveBarMessage) => this.barSaid(event, message)

  constructor(options: AgentDriveOptions) {
    this.options = options
    ipcMain.on(AGENT_DRIVE_CHANNEL, this.heardBar)
  }

  /** Shows a drive or its leaving; answers whether the person's screen can show it. */
  show(drive: ScreenDrive): boolean {
    if ("leave" in drive) {
      this.leave(drive.conversationId)
      return false
    }
    if (!this.startHelper()) return false
    let shown = this.shown.get(drive.conversationId)
    if (shown && shown.windowId !== drive.windowId) {
      this.leave(drive.conversationId)
      shown = undefined
    }
    shown ??= this.open(drive)
    shown.state = drive.state
    this.update(shown, drive.acted)
    this.place(shown)
    return true
  }

  dispose() {
    for (const conversationId of this.shown.keys()) this.leave(conversationId, true)
    ipcMain.removeListener(AGENT_DRIVE_CHANNEL, this.heardBar)
    clearTimeout(this.linger)
    clearInterval(this.reorder)
    this.helper?.stdin.end()
    this.helper = undefined
  }

  private open(drive: Extract<ScreenDrive, { pid: number }>): Shown {
    const glow = this.panel(false)
    const bar = this.panel(true)
    const page = join(this.options.directory, "agent-drive.html")
    const query = (part: string) => ({ part, ...(this.options.theme && { theme: this.options.theme }) })
    const loaded = Promise.all([
      glow.loadFile(page, { query: query("glow") }).catch(() => undefined),
      bar.loadFile(page, { query: query("bar") }).catch(() => undefined),
    ]).then(() => undefined)
    const shown: Shown = {
      conversationId: drive.conversationId,
      pid: drive.pid,
      windowId: drive.windowId,
      state: drive.state,
      onScreen: false,
      glow,
      bar,
      glowNumber: Number(glow.getMediaSourceId().split(":")[1]),
      loaded,
      barSize: { width: 280, height: 56 },
    }
    this.shown.set(drive.conversationId, shown)
    this.write(`follow ${drive.windowId}`)
    clearTimeout(this.linger)
    this.reorder ??= setInterval(() => {
      for (const each of this.shown.values()) this.order(each)
    }, REORDER_MS)
    return shown
  }

  private panel(takesPresses: boolean): BrowserWindow {
    const window = new BrowserWindow({
      width: 1,
      height: 1,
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
      // A non-activating panel: pressing Stop leaves the person in the app they were in.
      type: "panel",
      acceptFirstMouse: takesPresses,
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        spellcheck: false,
        ...(takesPresses && { preload: join(this.options.directory, "agent-drive-preload.cjs") }),
      },
    })
    // A panel floats above every app's windows by default; these sit at the windows' own level, ordered by `order`.
    window.setAlwaysOnTop(false)
    if (!takesPresses) window.setIgnoreMouseEvents(true)
    window.setContentProtection(!this.options.capturable)
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    window.webContents.on("will-navigate", (event) => event.preventDefault())
    return window
  }

  private update(shown: Shown, acted: boolean) {
    const update: AgentDriveUpdate = { state: shown.state, acted }
    const script = `window.makoAgentDrive?.update(${JSON.stringify(update)})`
    void shown.loaded.then(() => {
      for (const window of [shown.glow, shown.bar])
        if (!window.isDestroyed()) void window.webContents.executeJavaScript(script).catch(() => undefined)
    })
  }

  /** Puts the glow and the bar around the driven window, or hides them while it isn't on screen. */
  private place(shown: Shown) {
    const { frame } = shown
    if (!frame || !shown.onScreen) {
      for (const window of [shown.glow, shown.bar]) if (!window.isDestroyed() && window.isVisible()) window.hide()
      return
    }
    const display = screen.getDisplayMatching({ x: Math.round(frame.x), y: Math.round(frame.y), width: Math.max(1, Math.round(frame.width)), height: Math.max(1, Math.round(frame.height)) })
    void shown.loaded.then(() => {
      if (shown.glow.isDestroyed() || shown.bar.isDestroyed() || this.shown.get(shown.conversationId) !== shown) return
      shown.glow.setBounds(glowBounds(frame))
      shown.bar.setBounds(barBounds(frame, shown.barSize, display.workArea))
      if (!shown.glow.isVisible()) shown.glow.showInactive()
      if (!shown.bar.isVisible()) shown.bar.showInactive()
      this.order(shown)
    })
  }

  /** Directly above the driven window, the glow and then the bar: covered by whatever covers it. */
  private order(shown: Shown) {
    if (!shown.onScreen || shown.glow.isDestroyed() || shown.bar.isDestroyed() || !shown.glow.isVisible()) return
    try {
      shown.glow.moveAbove(`window:${shown.windowId}:0`)
      shown.bar.moveAbove(shown.glow.getMediaSourceId())
    } catch {
      // The driven window closed between the helper's look and this; its `gone` follows.
    }
  }

  private leave(conversationId: string, now = false) {
    const shown = this.shown.get(conversationId)
    if (!shown) return
    this.shown.delete(conversationId)
    if (![...this.shown.values()].some((each) => each.windowId === shown.windowId)) this.write(`unfollow ${shown.windowId}`)
    const close = () => {
      for (const window of [shown.glow, shown.bar]) if (!window.isDestroyed()) window.destroy()
    }
    if (now) close()
    else {
      void shown.loaded.then(() => {
        for (const window of [shown.glow, shown.bar])
          if (!window.isDestroyed()) void window.webContents.executeJavaScript("window.makoAgentDrive?.leave()").catch(() => undefined)
      })
      setTimeout(close, LEAVE_MS)
    }
    if (this.shown.size) return
    clearInterval(this.reorder)
    this.reorder = undefined
    clearTimeout(this.linger)
    this.linger = setTimeout(() => {
      if (this.shown.size) return
      this.helper?.stdin.end()
      this.helper = undefined
    }, HELPER_LINGER_MS)
  }

  private barSaid(event: IpcMainEvent, message: AgentDriveBarMessage) {
    const shown = [...this.shown.values()].find((each) => !each.bar.isDestroyed() && each.bar.webContents === event.sender)
    if (!shown) return
    if ("size" in message) {
      shown.barSize = message.size
      this.place(shown)
    } else if (message.press === "stop") this.options.send({ kind: "drive", conversationId: shown.conversationId, event: "stop" })
    else if (shown.state === "paused") this.options.send({ kind: "drive", conversationId: shown.conversationId, event: "resume" })
  }

  private heard(line: string) {
    const said = readHelperLine(line)
    if (!said) return
    if (said.kind === "frame" || said.kind === "gone") return this.moved(said)
    this.person(said)
  }

  private moved(said: HeardFrame) {
    for (const shown of this.shown.values()) {
      if (shown.windowId !== said.windowId) continue
      if (said.kind === "gone") shown.onScreen = false
      else {
        shown.frame = { x: said.x, y: said.y, width: said.width, height: said.height }
        shown.onScreen = said.onScreen
      }
      this.place(shown)
    }
  }

  /** The person's own input: each drive it takes over is paused, which the host answers by drawing it paused. */
  private person(input: HeardInput) {
    const drives = [...this.shown.values()].filter((shown) => shown.state === "active")
    const glows = new Set([...this.shown.values()].map((shown) => shown.glowNumber))
    for (const drive of takenOver(input, drives, glows))
      this.options.send({ kind: "drive", conversationId: drive.conversationId, event: "person", input: input.kind })
  }

  private write(line: string) {
    const helper = this.helper
    if (helper?.stdin.writable) helper.stdin.write(`${line}\n`)
  }

  private startHelper(): ChildProcessWithoutNullStreams | undefined {
    if (this.helper || this.helperGone) return this.helper
    const path = this.options.helper
    if (!path || !existsSync(path)) {
      this.helperGone = true
      this.options.log?.("drive overlay: no input helper, so no glow or pause")
      return
    }
    const args = ["--input", ...(this.options.proofPerson ? ["--proof-person", String(this.options.proofPerson)] : [])]
    const helper = spawn(path, args, { stdio: ["pipe", "pipe", "pipe"] })
    this.helper = helper
    helper.stdin.on("error", () => undefined)
    createInterface({ input: helper.stdout }).on("line", (line) => {
      if (line.startsWith("ready")) this.options.log?.(`drive overlay: input helper ${line}`)
      else this.heard(line)
    })
    helper.once("exit", (code, signal) => {
      if (this.helper !== helper) return
      this.helper = undefined
      this.options.log?.(`drive overlay: input helper exited code=${code} signal=${signal}`)
      // Without it nothing is followed or heard: the glows go, and the next drive starts it again.
      for (const conversationId of this.shown.keys()) this.leave(conversationId, true)
    })
    helper.once("error", (error) => this.options.log?.(`drive overlay: input helper failed: ${error.message}`))
    return helper
  }
}
