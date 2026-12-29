import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { app, BrowserWindow, ipcMain, nativeImage, screen, shell, type IpcMainEvent, type NativeImage } from "electron"
import { hostLog } from "@mako/host/base/host-log"
import type { MakoComputerPermissions } from "@mako/host/contracts/mcp-skills-integrations"
import { PERMISSION_CARD_CHANNEL, type CardAsk, type CardState, type GrantStep } from "@mako/host/contracts/permission-card"
import { privacyPaneUrl, resetMakoGrant, type GrantedApp } from "@mako/host/control/computer-permissions"
import { electronPrivacy } from "./computer-permissions-electron.js"
import { bundleIdFromPlist } from "./desktop-notifications.js"
import { appBundleOf, bundleNameFromPlist, cardPlacement, cardState, nextGrant, settingsWindow, stepGranted, WINDOW_LIST_SCRIPT, type Rect } from "./permission-card.js"

interface GrantAttempt {
  step: GrantStep
  locating: boolean
  lastLocate: number
}

type Grants = Pick<MakoComputerPermissions, "accessibility" | "screenRecording">

/** The card's own box, in points; its window is larger by `SHADOW` on each side for the shadow. */
const CARD = { width: 380, height: 112 }
const SHADOW = 20
/** How often a grant is looked for: `AXIsProcessTrusted` and the capture preflight are cheap reads. */
const POLL_MS = 400
/** How often System Settings' window is found again, to stay beside it as it moves. */
const LOCATE_MS = 900
/** How long the window may take to appear after the pane is opened. */
const APPEAR_MS = 4_000
/** How long "Accessibility is on" stands before the next list opens, and "ready" before the card goes. */
const GRANTED_HOLD_MS = 1_200
const DONE_HOLD_MS = 1_800
/** How long the card takes to fade (`--duration-menu-out`), with room to finish. */
const LEAVE_MS = 200
/** A guide nobody acts on for this long closes itself: nothing polls forever. */
const GIVE_UP_MS = 15 * 60_000

interface PermissionGuideOptions {
  /** Where `permission-card.html`, its script and its preload were built. */
  directory: string
  /** The running app's executable, whose bundle the person drags. */
  executable: string
  /** The app's name as System Settings lists it. */
  appName: string
  /** Mako's grants as macOS says them now. */
  read(): Grants
  /** Drops a row macOS no longer honours, before the pane is shown (`resetMakoGrant`, for this app's own bundle id). */
  reset(step: GrantStep): Promise<void>
  openUrl(url: string): Promise<void>
  log(message: string, fields?: Record<string, string | number>): void
}

/**
 * Guides the person through Mako's computer-use grants with a small card beside System Settings: drag Mako's icon into
 * the list, and the card sees the grant land, moves on to the next list, and leaves once both are on. Never a dialog in
 * the middle of the screen, and never a dead end: a closed System Settings offers to open it again, and the card can
 * be closed.
 *
 * The card is a non-activating panel, so pressing it never brings Mako's own windows over System Settings, and it
 * floats above System Settings' window while it's open. The drag is a file drag of the app bundle
 * (`webContents.startDrag`), as Finder's is, which the pane's list takes as adding that app.
 */
export class PermissionGuide {
  readonly #options: PermissionGuideOptions
  #window: BrowserWindow | undefined
  #loaded: Promise<void> | undefined
  // A reopen can ask for the same grant while the previous window is still leaving.
  #attempt: GrantAttempt | undefined
  #phase: CardState["phase"] = "drag"
  #settings: Rect | undefined
  #unseen = 0
  #tick: ReturnType<typeof setInterval> | undefined
  #hold: ReturnType<typeof setTimeout> | undefined
  #startedAt = 0
  #icon: Promise<{ data: string; drag: NativeImage } | undefined> | undefined
  readonly #listener = (event: IpcMainEvent, ask: CardAsk) => {
    if (!this.#window || this.#window.isDestroyed() || event.sender !== this.#window.webContents) return
    void this.#asked(event, ask)
  }

  constructor(options: PermissionGuideOptions) {
    this.#options = options
  }

  /** Starts at the first grant still missing, or brings the card back to it; nothing when both are on. */
  async guide(): Promise<void> {
    const step = nextGrant(this.#options.read())
    if (!step) return
    this.#startedAt = Date.now()
    await this.#begin(step)
  }

  /** Closes the card and stops looking. */
  stop(): void {
    clearInterval(this.#tick)
    clearTimeout(this.#hold)
    this.#tick = this.#hold = undefined
    this.#attempt = undefined
    ipcMain.removeListener(PERMISSION_CARD_CHANNEL, this.#listener)
    const window = this.#window
    this.#window = this.#loaded = undefined
    if (!window || window.isDestroyed()) return
    void window.webContents.executeJavaScript("window.makoPermissionCard?.leave()").catch(() => undefined)
    setTimeout(() => {
      if (!window.isDestroyed()) window.destroy()
    }, LEAVE_MS)
  }

  async #begin(step: GrantStep): Promise<void> {
    clearTimeout(this.#hold)
    this.#hold = undefined
    clearInterval(this.#tick)
    this.#tick = undefined
    const attempt = { step, locating: false, lastLocate: 0 }
    this.#attempt = attempt
    this.#phase = "drag"
    this.#unseen = 0
    await this.#options.reset(step).catch(() => undefined)
    if (this.#attempt !== attempt) return
    await this.#options.openUrl(privacyPaneUrl(step))
    if (this.#attempt !== attempt) return
    this.#options.log("the permission card shows", { step })
    // Placed once System Settings' window is up, so the card arrives beside it rather than jumping there.
    const appeared = Date.now()
    while (Date.now() - appeared < APPEAR_MS && this.#attempt === attempt) {
      const settings = await this.#locate(attempt)
      if (this.#attempt !== attempt) return
      this.#settings = settings
      if (this.#settings) break
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    if (this.#attempt !== attempt) return
    await this.#render()
    if (this.#attempt !== attempt) return
    this.#tick = setInterval(() => void this.#look(), POLL_MS)
  }

  async #look(): Promise<void> {
    const attempt = this.#attempt
    if (!attempt) return
    const { step } = attempt
    if (Date.now() - this.#startedAt > GIVE_UP_MS) {
      this.#options.log("the permission card gave up waiting")
      this.stop()
      return
    }
    const grants = this.#options.read()
    if (!this.#landed() && stepGranted(step, grants)) {
      this.#options.log("a grant landed", { step })
      const next = nextGrant(grants)
      this.#phase = next ? "granted" : "done"
      await this.#render()
      if (this.#attempt !== attempt) return
      this.#hold = setTimeout(() => {
        if (this.#attempt !== attempt) return
        this.#hold = undefined
        if (next) void this.#begin(next)
        else this.stop()
      }, next ? GRANTED_HOLD_MS : DONE_HOLD_MS)
      return
    }
    if (this.#landed() || attempt.locating || Date.now() - attempt.lastLocate < LOCATE_MS) return
    const settings = await this.#locate(attempt)
    // The grant may have landed, or the person closed the card, while the window was looked for.
    if (this.#attempt !== attempt || this.#landed()) return
    // Two looks without the window: System Settings closed (or went to another Space), so the card offers it again.
    this.#unseen = settings ? 0 : this.#unseen + 1
    const phase = settings ? "drag" : this.#unseen >= 2 ? "reopen" : this.#phase
    const moved = settings && (!this.#settings || settings.x !== this.#settings.x || settings.y !== this.#settings.y || settings.width !== this.#settings.width || settings.height !== this.#settings.height)
    if (settings) this.#settings = settings
    if (phase !== this.#phase || moved) {
      this.#phase = phase
      await this.#render()
    }
  }

  /** The step's grant landed and the card says so: nothing moves it until the next step begins. */
  #landed(): boolean {
    return this.#phase === "granted" || this.#phase === "done"
  }

  async #asked(event: IpcMainEvent, ask: CardAsk): Promise<void> {
    if (ask === "close") {
      this.#options.log("the person closed the permission card")
      this.stop()
      return
    }
    if (ask === "reopen") {
      if (this.#attempt) await this.#begin(this.#attempt.step)
      return
    }
    const attempt = this.#attempt
    const bundle = appBundleOf(this.#options.executable)
    const icon = await this.#iconImages()
    if (!bundle || !icon || this.#attempt !== attempt || event.sender.isDestroyed()) return
    event.sender.startDrag({ file: bundle, icon: icon.drag })
  }

  async #render(): Promise<void> {
    const attempt = this.#attempt
    if (!attempt) return
    const { step } = attempt
    const window = this.#ensureWindow()
    const placement = cardPlacement(this.#settings, this.#screenFor(this.#settings), CARD)
    window.setBounds({ x: placement.x - SHADOW, y: placement.y - SHADOW, width: CARD.width + 2 * SHADOW, height: CARD.height + 2 * SHADOW })
    const [icon] = await Promise.all([this.#iconImages(), this.#loaded])
    if (this.#attempt !== attempt || this.#window !== window || window.isDestroyed()) return
    const state = cardState({ phase: this.#phase, step, permissions: this.#options.read(), side: placement.side, appName: this.#options.appName, ...(icon && { icon: icon.data }) })
    if (!window.isVisible()) window.showInactive()
    await window.webContents.executeJavaScript(`window.makoPermissionCard?.render(${JSON.stringify(state)})`).catch(() => undefined)
  }

  #screenFor(settings: Rect | undefined): Rect {
    const display = settings ? screen.getDisplayMatching(settings) : screen.getPrimaryDisplay()
    return display.workArea
  }

  #ensureWindow(): BrowserWindow {
    if (this.#window && !this.#window.isDestroyed()) return this.#window
    const window = new BrowserWindow({
      width: CARD.width + 2 * SHADOW,
      height: CARD.height + 2 * SHADOW,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      // A panel that never takes focus: pressing it leaves System Settings in front, and Mako's windows where they are.
      focusable: false,
      acceptFirstMouse: true,
      skipTaskbar: true,
      hiddenInMissionControl: true,
      alwaysOnTop: true,
      type: "panel",
      show: false,
      title: this.#options.appName,
      webPreferences: {
        preload: join(this.#options.directory, "permission-card-preload.cjs"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    })
    window.setAlwaysOnTop(true, "floating")
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    window.webContents.on("will-navigate", (event) => event.preventDefault())
    window.once("closed", () => {
      if (this.#window === window) this.stop()
    })
    ipcMain.removeListener(PERMISSION_CARD_CHANNEL, this.#listener)
    ipcMain.on(PERMISSION_CARD_CHANNEL, this.#listener)
    this.#window = window
    this.#loaded = window.loadFile(join(this.#options.directory, "permission-card.html")).catch(() => undefined)
    return window
  }

  /** The app's icon, as macOS draws it for the bundle: a data URL for the card, and a smaller image under the pointer while dragging. */
  #iconImages(): Promise<{ data: string; drag: NativeImage } | undefined> {
    this.#icon ??= (async () => {
      const bundle = appBundleOf(this.#options.executable)
      if (!bundle) return undefined
      const image = await nativeImage.createThumbnailFromPath(bundle, { width: 256, height: 256 }).catch(() => undefined)
      if (!image || image.isEmpty()) return undefined
      return { data: image.resize({ width: 128, height: 128, quality: "best" }).toDataURL(), drag: image.resize({ width: 64, height: 64, quality: "best" }) }
    })()
    return this.#icon
  }

  /** System Settings' window now, or undefined when it isn't on screen. */
  #locate(attempt: GrantAttempt): Promise<Rect | undefined> {
    attempt.locating = true
    attempt.lastLocate = Date.now()
    return new Promise<Rect | undefined>((resolve) => {
      execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", WINDOW_LIST_SCRIPT], { timeout: 3_000, encoding: "utf8" }, (error, stdout) => {
        resolve(error ? undefined : settingsWindow(stdout))
      })
    }).finally(() => {
      attempt.locating = false
    })
  }
}

/**
 * The guide for the running desktop app: its own bundle and the name System Settings lists it by, its grants as
 * Electron reads them, and its own TCC rows. The bundle's Info.plist says its id and name: a review build's aren't the
 * release's.
 */
export async function appPermissionGuide(directory: string, granted: GrantedApp): Promise<PermissionGuide> {
  const plist = await readFile(join(dirname(process.execPath), "..", "Info.plist"), "utf8").catch(() => "")
  const bundleId = bundleIdFromPlist(plist)
  return new PermissionGuide({
    directory,
    executable: process.execPath,
    appName: bundleNameFromPlist(plist) ?? app.getName(),
    read: () => ({ accessibility: electronPrivacy.accessibility(false), screenRecording: electronPrivacy.screen() }),
    // Only this app's own row, by its own bundle id: never another build's, and never the release's from a review build.
    reset: async (step) => {
      if (bundleId) await resetMakoGrant(granted, step === "accessibility" ? "Accessibility" : "ScreenCapture", bundleId)
    },
    openUrl: (url) => shell.openExternal(url),
    log: (message, fields) => hostLog("desktop", message, fields),
  })
}
