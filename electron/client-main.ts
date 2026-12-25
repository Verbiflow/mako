import { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, powerMonitor, protocol, session, shell, type IpcMainEvent, type IpcMainInvokeEvent, type WebPreferences } from "electron"
import { WindowShutdown } from "@mako/host/application/window-shutdown"
import { createHash, randomUUID } from "node:crypto"
import { cp, mkdir, access, lstat, mkdtemp, realpath, rename, rm, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { z } from "zod"
import { HOST_CHANNELS } from "@mako/host/contracts/host-channels"
import { DesktopCallInputs, isDesktopCall } from "@mako/host/contracts/desktop-call-inputs"
import { answerClientCall, isClientCall, openableLink, UNOPENABLE_LINK, type ClientAnswers } from "@mako/host/contracts/client-calls"
import { withDesktopBoot } from "@mako/host/contracts/desktop-boot"
import { PAGE_SCHEME } from "@mako/host/contracts/desk-url"
import { AGENT_VIEWS_ENV, SHUTDOWN_HOLD_MS, type DesktopRole } from "@mako/host/contracts/desktop-channel"
import { FixtureDeskRefusedError, fixtureDeskRefusal } from "@mako/host/contracts/fixture-desk-policy"
import { AGENT_VIEWS_CLIENT, clientRoot, ensureRuntime, hostCommand, runtimeDataRoot, runtimeLocation } from "@mako/host/transport/service"
import { hostLockHolder, hostLockName } from "@mako/host/base/host-lock"
import { hostProbe } from "@mako/host/base/host-command"
import type { CheckoutBuilder } from "./windows-checkout.js"
import { defaultProfile, CHECKOUT_PRODUCTION, desktopLaunch, installedDesktop, menuRecovery, needsLoginItem, restartArgs, SIGN_IN, windowsTaskbar, type DesktopDisconnect } from "./desktop-launch.js"
import { HostReconnect, later, shareAttachment } from "./host-reconnect.js"
import { invokeRuntime, invokeRuntimeEncoded, invokeRuntimePreview, invokeRuntimeVideo, probeRuntime, requestPreviewFrame, runtimeFile, settleRuntime, subscribeRuntime } from "@mako/host/transport/connection"
import { decodeRuntimeValue, encodeRuntimeValue, isVideoRead } from "@mako/host/contracts/runtime-value"
import { previewFramesSocket, runtimeEventRouting } from "@mako/host/contracts/runtime"
import { WINDOW_LIVE_FORM } from "@mako/protocol/live-form"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { interruptedAnswer } from "@mako/host/contracts/host-connection"
import { invokeWithRecovery } from "@mako/host/contracts/host-call-recovery"
import { HostLiveness, type HostProbe } from "@mako/host/contracts/host-liveness"
import { HOST_OUTAGE_MESSAGE } from "@mako/host/contracts/host-connection"
import { electronDesktopNotifier, openNotificationSettings, surfaceWindow } from "./desktop-notifications-electron.js"
import { DESK_BACKGROUND, DESK_TITLE_BAR_OVERLAY, DESK_TRAFFIC_LIGHTS, deskUrl, privilegedSchemes } from "./desk-scheme.js"
import { DEEP_LINK_SCHEME, parseDeepLink, projectLinkOpener, type DeepLink } from "./desktop-deep-link.js"
import { pageFileHandler, serveDesk } from "./desk-protocol.js"
import { adoptDeskOrigin } from "./renderer-storage.js"
import { installCrashReporting } from "@mako/host/base/crash"
import { electronNativeCrashes } from "./crash-electron.js"
import { hostLog, hostWarn, installHostLog, logsRoot } from "@mako/host/base/host-log"
import { watchRendererHealth } from "./renderer-health.js"
import { buildMetadataAt } from "@mako/host/base/build-identity"
import { dataKeyPath, userRootFor } from "@mako/host/base/host-environment"
import { SecretKeyLink } from "./secret-key-link.js"
import { launchDone, launchStep, launchSteps } from "./launch-steps.js"
import { desktopWrappingKeys, electronSafeStorage } from "./secure-storage-electron.js"
import { DesktopLink } from "./desktop-link.js"
import { deskPageAnswers, machineAnswers } from "./desktop-answers-electron.js"
import { liveVideoAnswers } from "./live-video-electron.js"
import type { AgentPointerOverlay } from "./agent-pointer-electron.js"
import type { AgentDriveOverlay } from "./agent-drive-electron.js"
import { desktopUpdates, type DesktopUpdates } from "./desktop-updates-electron.js"
import { packagedDistribution } from "@mako/host/application/distribution"
import { deskUrlPolicy } from "@mako/host/control/desk-policy"
import { guardDeskNavigation } from "./desk-browser-navigation.js"
import { previewHost } from "./preview-host.js"
import { installDevEval } from "./dev-eval.js"
import type { AppshotShortcutHolder } from "./appshot-shortcut-electron.js"
import type { MenuBar } from "./menu-bar.js"
import { LifecycleStateSchema } from "@mako/host/contracts/app-lifecycle"
import type { AppshotFeedbackWindows } from "./appshot-feedback-electron.js"
import type { WindowCovers } from "./window-cover-electron.js"

const directory = dirname(fileURLToPath(import.meta.url))
/**
 * The app a person opened, or the agent views app a host started to make
 * the desk windows agents drive while no desktop is open (`agent-views.ts`):
 * no Dock icon, no window of its own, nothing about the person's Mac, and it
 * never starts a host.
 */
const role: DesktopRole = process.env[AGENT_VIEWS_ENV] === "1" ? "agent-views" : "desktop"
/** The agent views app ends itself once it has had no window this long. */
const AGENT_VIEWS_IDLE_MS = 60_000
const windowsChrome = process.platform === "win32"
// A taskbar relaunch of a built checkout needs the same renderer and host as the original launch.
if (windowsChrome && !app.isPackaged && app.commandLine.hasSwitch(CHECKOUT_PRODUCTION)) process.env.MAKO_PROD = "1"
const isDev = !app.isPackaged && !process.env.MAKO_PROD
const sharedPreview = isDev && process.env.MAKO_PREVIEW_INSTANCE && process.env.MAKO_PREVIEW_HOST
const dataRoot = runtimeDataRoot(app.getPath("appData"), process.env)
const flavor = role === "agent-views"
  ? AGENT_VIEWS_CLIENT
  : process.env.MAKO_CLIENT_ID ?? (isDev ? `dev-${createHash("sha256").update(app.getAppPath()).digest("hex").slice(0, 12)}` : "desktop")
const uiRoot = clientRoot(dataRoot, flavor)
app.setPath("userData", uiRoot)
const log = installHostLog(join(logsRoot(uiRoot), "desktop.log"))
const crashes = installCrashReporting({ root: uiRoot, directory: join(dataRoot, "crashes"), version: app.getVersion(), source: `desktop pid=${process.pid}`, native: electronNativeCrashes })
launchStep("main")
hostLog("desktop", "starting", { pid: process.pid, build: buildMetadataAt(app.getAppPath()).makoBuild?.id, version: app.getVersion(), dataRoot, uiRoot })
protocol.registerSchemesAsPrivileged(privilegedSchemes())
const rendererBundle = join(directory, "../dist")

/** Whether the first window's launch steps were logged (`launch-steps.ts`). */
let launchLogged = false
/** Logs the launch's steps once its first window has both shown and its desk. */
function logLaunch() {
  if (launchLogged || !launchDone()) return
  launchLogged = true
  hostLog("desktop", "launch steps", launchSteps())
}
const launch = { dataRoot, executable: process.execPath, args: app.isPackaged ? [] : [app.getAppPath()], cwd: process.cwd(), env: process.env }
const clients = new Map<number, { id: string; link: HostLiveness; sent: () => number; reconnectNow(): Promise<void>; resume(): void; dispose(): void }>()
const DISCONNECTED_MESSAGE = HOST_OUTAGE_MESSAGE
let runtime: Awaited<ReturnType<typeof ensureRuntime>>
/**
 * Settles once `runtime` answers and, for the desktop, its secret keys are attached. The first
 * window opens while the host starts (`start`), so a window's calls, stream and files wait on it.
 */
let attachHost: () => void = () => undefined
const hostReady = new Promise<void>((resolve) => { attachHost = resolve })
/**
 * The first window's `mako:boot`, asked the moment the host answers rather than once the window
 * has loaded and asks, so its first paint has its Threads. `heard` is how many events the window
 * had been sent when it was asked: one sent since makes the answer older than the window's state,
 * and the window's own call asks again.
 */
const earlyBoots = new Map<string, { answer: Promise<Awaited<ReturnType<typeof invokeRuntimeEncoded>>>; heard: number }>()
let secretKeys: SecretKeyLink | undefined
const recoverHost = shareAttachment(async () => {
  const next = sharedPreview ? await previewHost(sharedPreview, runtime.info.instanceId) : await ensureRuntime(launch)
  if (next.info.instanceId !== runtime.info.instanceId) earlyBoots.clear()
  runtime = next
  await secretKeys?.attached()
})
let desktopLink: DesktopLink | undefined
/** The desk pages this app made for its host, by page id: a window paints the one its preview shows from its own capture. */
let deskPages: ((page: string) => Electron.WebContents | undefined) | undefined
/** The host's word on `mako:control-preview-page`: whether the preview shows that page now. */
const PageShownSchema = z.boolean()
let updates: DesktopUpdates | undefined
let agentViewsIdle: ReturnType<typeof setTimeout> | undefined
/** Hidden windows hosts asked for, for agents to drive: never a window the person keeps open. */
const agentViews = new Set<number>()
const personWindows = () => BrowserWindow.getAllWindows().filter((window) => clients.has(window.webContents.id) && !agentViews.has(window.webContents.id))
let shuttingDown = false
type AppCommand = "app.quit" | "app.restart" | "app.updates" | "workspace.open"
let pendingCommand: AppCommand | null = null
/** A folder the app was handed before a window could take it: the next window to boot opens it as a project. */
let pendingProject: string | null = null
/** A Thread a `mako://thread/` link asked for before a window could take it: the next window to boot opens it. */
let pendingSubject: string | null = null
/** A conversation the menu bar asked for before a window could take it: the next window to boot opens it. */
let pendingConversation: string | null = null
/**
 * macOS: Mako in the menu bar while its desktop runs, windows or none (`menu-bar.ts`). Quit closes the windows to it;
 * the Dock icon goes with the last window and comes back with the next.
 */
let menuBar: MenuBar | null = null
/** What the preload reports of the renderer's theme, for the caption buttons (`mako:window-theme`). */
const WindowThemeSchema = z.tuple([z.enum(["light", "dark"])])
const taskbar = windowsChrome ? windowsTaskbar(app.getAppPath(), process.execPath, app.isPackaged, process.env) : undefined
/** Started by Windows at sign-in (the login item): the host starts, the first window stays hidden until asked for. */
let hideFirstWindow = false
/** A window of the person's has opened: until one has, no window closing is theirs. */
let personWindowOpened = false
let checkoutBuilder: CheckoutBuilder | undefined
let shutdownAction: "quit" | "install" | "restart" | null = null
const draftShutdown = new WindowShutdown()
let closingLocally = false
/** Closing locally's ask, said again to a page booting meanwhile: it was loading. */
let asked: Extract<HostEvent, { type: "app-shutdown" }> | undefined

/**
 * Notifications and the badge belong to this client, not the shared host: the
 * banner is for the desk you looked away from, and the badge for its dock
 * icon. A click surfaces the window that asked and hands it the subject.
 */
const desktopNotifier = electronDesktopNotifier({
  idleBadge: "",
  activate: (windowId, activation) => {
    const target = personWindows().find((candidate) => candidate.webContents.id === windowId) ?? personWindows()[0]
    if (!target || target.isDestroyed()) return
    surfaceWindow(target)
    sendEvent(target.webContents, { type: "notification-activated", ...activation })
  },
})

/** The window the person last used, for what a global shortcut brings in. */
let lastPersonWindow: number | undefined
const lastWindow = () =>
  personWindows().find((window) => window.webContents.id === lastPersonWindow) ?? BrowserWindow.getFocusedWindow() ?? personWindows()[0]

/**
 * The Appshot shortcut is this client's: it owns the screen, and the
 * window the person last used is where the capture goes. That window does
 * the capture through the host and says what happened (`appshot-feedback`).
 */
// Load the feedback windows only for a shortcut hint or a capture.
let feedbackWindows: Promise<AppshotFeedbackWindows> | undefined
const appshotFeedback = () => feedbackWindows ??= import("./appshot-feedback-electron.js").then(({ AppshotFeedbackWindows }) => new AppshotFeedbackWindows(() => {
  const window = lastWindow()
  if (window) surfaceWindow(window)
}))
// Loaded when a window first asks for the shortcut, as it loads: its checks and the system's shortcuts it reads with
// (64 KB with their contracts) stay off the path to the first window.
let shortcutHolder: Promise<AppshotShortcutHolder> | undefined
const appshotShortcut = () => shortcutHolder ??= import("./appshot-shortcut-electron.js").then(({ AppshotShortcutHolder }) => new AppshotShortcutHolder(
  (front) => {
    const window = lastWindow()
    if (!window || window.isDestroyed() || window.webContents.isLoadingMainFrame()) {
      void appshotFeedback().then(windows => windows.show({ id: randomUUID(), phase: "failed", app: "this window", title: "", message: "Open a Mako window, then press the shortcut again." }))
      return
    }
    sendEvent(window.webContents, { type: "appshot-shortcut", exclude: [process.pid], ...(front !== null && front !== process.pid && { front }) })
  },
  {
    // What a later check or a press found, for Settings and Diagnostics in every window.
    onWatch: (watch) => {
      for (const window of personWindows()) sendEvent(window.webContents, { type: "appshot-shortcut-watch", watch })
    },
    onHint: (hint) => void appshotFeedback().then(windows => windows.hint(hint)),
    store: join(uiRoot, "appshot-shortcut.json"),
  },
))

/**
 * Which desk windows are wholly covered (`window-cover-electron.ts`), from the Mac helper the host's sleep watch is: a
 * packaged app's beside its executable, a checkout's where `build:electron` built it. Loaded with the first desk
 * window, on a Mac only: the first window doesn't wait on it.
 */
let windowCovers: Promise<WindowCovers> | undefined

function trackCover(window: BrowserWindow): void {
  if (process.platform !== "darwin") return
  windowCovers ??= import("./window-cover-electron.js").then(
    ({ WindowCovers }) =>
      new WindowCovers({
        helper: app.isPackaged ? join(dirname(process.execPath), "mako-sleep-watch") : join(app.getAppPath(), "build", "mako-sleep-watch"),
        send: (shown, covered) => sendEvent(shown.webContents, { type: "window-covered", covered }),
        log: (message) => hostLog("desktop", message),
      }),
  )
  void windowCovers.then((covers) => {
    if (!window.isDestroyed()) covers.track(window)
  })
}

/** Every event crosses to a window as JSON text, which its preload decodes: the host's forwarded unread, this process's own encoded here. */
function sendEvent(contents: Electron.WebContents, event: HostEvent): void {
  contents.send("mako:event", JSON.stringify(event))
}

/** Opens `path` as a project in the window in front, or the next one to boot. */
function requestOpenProject(path: string): void {
  const window = app.isReady() ? (BrowserWindow.getFocusedWindow() ?? personWindows()[0]) : undefined
  if (window && !window.webContents.isLoadingMainFrame()) { window.show(); sendEvent(window.webContents, { type: "app-open-project", path }) }
  else {
    pendingProject = path
    if (app.isReady() && !window) void openWindow().catch((error) => dialog.showErrorBox("Mako could not open", error instanceof Error ? error.message : "Try opening Mako again."))
  }
}

// A folder dropped on the Dock icon, or `open -a Mako <folder>`: macOS hands it over before or after launch.
if (role === "desktop")
  app.on("open-file", (event, path) => {
    event.preventDefault()
    void stat(path).then((info) => { if (info.isDirectory()) requestOpenProject(path) }, () => undefined)
  })

/** A linked folder's way in: checked, resolved, asked about once at a time, and checked again before it opens. */
const openLinkedProject = projectLinkOpener({
  windows: windowsChrome,
  reader: { lstat, realpath },
  confirm: confirmLinkedProject,
  open: (path) => {
    hostLog("desktop", "a linked folder opens as a project, as the person agreed")
    requestOpenProject(path)
  },
  refused: (_path, reason) => hostWarn("desktop", "a link's folder was refused", { reason }),
  dropped: () => hostWarn("desktop", "a link's folder was dropped: another is being asked about"),
})

/** A `mako:` link: from Windows's launch or second launch, or macOS's `open-url`. */
function openDeepLink(link: DeepLink): void {
  if (link.kind === "refused") {
    hostWarn("desktop", "a link's folder was refused", { reason: link.reason })
    return
  }
  if (link.kind === "open-project") {
    // A web page or a document can send this link: the folder must be a real one on this computer's drives, and the
    // person says Open, in this app's own dialog, before any window hears of it.
    void openLinkedProject(link.path).catch((error) => hostWarn("desktop", "a link's folder couldn't be opened", { reason: error instanceof Error ? error.message : String(error) }))
    return
  }
  const window = app.isReady() ? (BrowserWindow.getFocusedWindow() ?? personWindows()[0]) : undefined
  if (window && !window.webContents.isLoadingMainFrame()) {
    surfaceWindow(window)
    // The same way in as a notification's click: the window opens the Thread it names.
    if (link.kind === "open-thread") sendEvent(window.webContents, { type: "notification-activated", id: randomUUID(), subject: link.subject })
    return
  }
  if (link.kind === "open-thread") pendingSubject = link.subject
  if (window) surfaceWindow(window)
  else if (app.isReady() && runtime) void openWindow().catch((error) => dialog.showErrorBox("Mako could not open", error instanceof Error ? error.message : "Try opening Mako again."))
}

/** Asks whether to open a linked folder as a project; Cancel is the default and Escape's answer. */
async function confirmLinkedProject(path: string): Promise<boolean> {
  await app.whenReady()
  const parent = BrowserWindow.getFocusedWindow() ?? personWindows()[0]
  const options: Electron.MessageBoxOptions = {
    type: "question",
    title: "Mako",
    message: `Open ${path} as a project in Mako?`,
    detail: "A link asked Mako to open this folder. Open it only if you expected this: an agent can read and change what's in it.",
    buttons: ["Open", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  }
  const { response } = parent && !parent.isDestroyed() && parent.isVisible() ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options)
  return response === 0
}

if (role === "desktop")
  app.on("open-url", (event, url) => {
    event.preventDefault()
    const link = parseDeepLink(url)
    if (link) openDeepLink(link)
  })

function requestCommand(command: AppCommand): void {
  const window = BrowserWindow.getFocusedWindow() ?? personWindows()[0]
  if (window && !window.webContents.isLoadingMainFrame()) { window.show(); sendEvent(window.webContents, { type: "app-command", command }) }
  else {
    pendingCommand = command
    if (!window) void openWindow().catch((error) => dialog.showErrorBox("Mako could not open", error instanceof Error ? error.message : "Try opening Mako again."))
  }
}

/**
 * Undo or Redo from the Edit menu, for the window in front: it has the focused field. The page answers from the
 * composer's own history (`mako:edit`, in `draft-history.ts`) and cancels the event; a field it leaves, or a window
 * without the composer, gets Chromium's own.
 */
function editCommand(way: "undo" | "redo"): void {
  const contents = BrowserWindow.getFocusedWindow()?.webContents
  if (!contents || contents.isLoadingMainFrame()) return
  void contents
    .executeJavaScript(`dispatchEvent(new CustomEvent("mako:edit", { detail: "${way}", cancelable: true }))`, true)
    // `dispatchEvent` answers false when a listener canceled it.
    .then((open: boolean) => {
      if (open) contents[way]()
    })
    .catch(() => undefined)
}

/**
 * Closes this client's windows once every one has saved its draft; the shared host and its agents keep running.
 * `menu-bar` (macOS's Quit, Mako in the menu bar) leaves the desktop running there, its Dock icon hidden; `exit` (a
 * signal, Windows) and `relaunch` end it.
 */
function closeClient(how: "exit" | "menu-bar" | "relaunch" = "exit", beforeRelaunch?: () => Promise<void>): Promise<void> {
  closingLocally = true
  return draftShutdown.request([...clients.keys()].filter((id) => !agentViews.has(id)).map(String), (requestId) => {
    asked = { type: "app-shutdown", requestId, action: "quit" }
    for (const window of personWindows()) sendEvent(window.webContents, asked)
  }).then(async () => {
    if (how === "menu-bar" && menuBar) {
      await toMenuBar()
      return
    }
    shuttingDown = true
    try {
      if (how === "relaunch") {
        // Every window has saved: the restart goes on though its step before (ending a hung host) failed, so the
        // client comes back rather than staying, unusable, in a close it can't finish.
        await beforeRelaunch?.().catch((error) => hostWarn("desktop", "restart went on past a step that failed", { error: String(error) }))
        relaunch()
      }
      app.quit()
    } catch (error) {
      // It didn't go: the app stays usable, and the next Restart can work.
      shuttingDown = false
      hostWarn("desktop", "a close of Mako's couldn't end it", { how, error: String(error) })
      throw new Error(how === "relaunch" ? "Mako couldn't restart. Try Restart Mako again." : "Mako couldn't quit. Try again.", { cause: error })
    }
  })
}

/** A local close that didn't finish: the windows stay, each saying why. */
function stayOpen(error: Error) {
  closingLocally = false
  for (const client of clients.values()) client.resume()
  for (const window of BrowserWindow.getAllWindows()) sendEvent(window.webContents, { type: "notice", level: "error", message: error instanceof Error ? error.message : "A draft could not be saved. Mako stayed open." })
}

/**
 * Quit, with Mako in the menu bar: the windows close, drafts saved, and the desktop stays there with the host and its
 * agents. The Dock icon goes too: a Dock icon with no window reads as an app still open, which is just what Quit
 * said it wasn't, and every menu bar app hides its own the same way. The first time, a note under the icon says
 * where Mako went.
 */
async function toMenuBar(): Promise<void> {
  // Still closing until every window has gone: a window's own Quit, sent once its draft is saved, finds it so.
  await Promise.all(personWindows().map((window) => new Promise<void>((resolve) => {
    window.once("closed", () => resolve())
    window.close()
  })))
  closingLocally = false
  app.dock?.hide()
  hostLog("desktop", "closed to the menu bar", { pid: process.pid })
  await menuBar?.noteOnce()
}

/** The person's window, opened or brought back: from the menu bar, a link, or Mako launched again. */
function showMako(): void {
  const window = personWindows()[0]
  if (window) surfaceWindow(window)
  else if (runtime) void openWindow().catch((error) => dialog.showErrorBox("Mako could not open", error instanceof Error ? error.message : "Try opening Mako again."))
}

/** A conversation's Thread, from its row in the menu bar: the window in front opens it, or the next one to boot. */
function openConversation(id: string): void {
  const window = BrowserWindow.getFocusedWindow() ?? personWindows()[0]
  if (window && !window.webContents.isLoadingMainFrame()) {
    surfaceWindow(window)
    sendEvent(window.webContents, { type: "app-open-conversation", id })
    return
  }
  pendingConversation = id
  showMako()
}

/**
 * A signal comes from the system or a process manager, not a person, so the
 * client closes as "Quit and keep agents running" does, without asking. A
 * window that can't save its draft in time, or a second signal, ends it anyway.
 *
 * Called after `ready`, when Electron installs handlers that would ask through
 * the quit dialog instead. Node takes a signal back from Electron only when
 * the signal's first listener is added, and signal-exit (through
 * proper-lockfile) listened while modules loaded, so every listener is
 * removed and added again, after this one, so signal-exit never finds itself
 * alone and re-raises.
 */
function closeOnSignals(): void {
  let signalled = false
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    const earlier = process.listeners(signal)
    process.removeAllListeners(signal)
    process.on(signal, () => {
      if (signalled) { app.exit(0); return }
      signalled = true
      hostLog("desktop", "closing on signal", { pid: process.pid, signal })
      void closeClient("exit").catch((error) => {
        hostLog("desktop", "closing without saved drafts", { pid: process.pid, reason: error instanceof Error ? error.message : String(error) })
        app.exit(0)
      })
    })
    for (const listener of earlier) process.on(signal, listener)
  }
}

function relaunch(): void {
  app.relaunch(windowsChrome ? { args: restartArgs(process.argv) } : undefined)
}

function finishClientShutdown(): void {
  if (!shutdownAction || shuttingDown || personWindows().length) return
  // This app's own update: the host asks for the install once its work has stopped (`update-install`).
  if (shutdownAction === "install" && updates?.ready()) return
  shuttingDown = true
  if (!sharedPreview && shutdownAction === "restart") {
    const verified = checkoutBuilder?.take()
    if (verified) {
      void verified.then((launch) => app.relaunch(launch), () => {
        dialog.showErrorBox("The build changed", "Mako will reopen the original checkout. Build the update again from Settings.")
        relaunch()
      }).catch(() => {
        dialog.showErrorBox("Reopen Mako", "Check whether Mako restarted. If it did not, use the original launcher.")
      }).finally(() => app.quit())
      return
    }
    relaunch()
  }
  app.quit()
}

/** What this client answers on its own Mac, never the shared host (`contracts/client-calls.ts`). */
const clientAnswers: ClientAnswers<IpcMainInvokeEvent> = {
  "mako:open-url": async (_event, url) => {
    const link = openableLink(url)
    if (!link) throw new Error(UNOPENABLE_LINK)
    await shell.openExternal(link)
  },
  "mako:copy": (_event, text) => { clipboard.writeText(text) },
  "mako:notify": (event, notification) => desktopNotifier.notify(event.sender.id, notification),
  "mako:notify-dismiss": (_event, subject) => { desktopNotifier.dismiss(subject) },
  "mako:set-badge-count": (_event, count) => { desktopNotifier.setBadgeCount(count) },
  "mako:notification-permission": () => desktopNotifier.permission(),
  "mako:request-notification-permission": () => desktopNotifier.permission(),
  "mako:open-notification-settings": () => openNotificationSettings(),
  "mako:open-preview-window": async () => { await openWindow({ preview: true }) },
  // The person asked for this: they finished pointing at something in another app for this window.
  "mako:surface-window": (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (window) surfaceWindow(window)
  },
  "mako:appshot-shortcut": async (_event, shortcut) => (await appshotShortcut()).set(role === "desktop" ? shortcut : null),
  "mako:appshot-feedback": async (_event, feedback) => { (await appshotFeedback()).show(feedback) },
  // The person pressed Try now on a lost link: no reload, the client's own reconnect, now; it settles with that try.
  "mako:reconnect-host": (event) => clients.get(event.sender.id)?.reconnectNow(),
  // Restart Mako, when the host stays lost: drafts saved as a quit saves them, a host that answers nothing ended
  // (`endHungHost`), then this client opens again and attaches to its host or starts a fresh one.
  "mako:restart-client": () => {
    if (closingLocally || shutdownAction) return
    void closeClient("relaunch", async () => {
      // Loaded only now, off the path to the first window.
      const { elapsedMs, endHungHost, holdsAny } = await import("./hung-host.js")
      const outcome = await endHungHost({
        answers: () => probeRuntime(runtimeLocation(launch.dataRoot).socket, { timeoutMs: 2_000 }).then((probe) => (probe.state === "closing" ? "silent" : probe.state), () => "silent" as const),
        holder: () => hostLockHolder(launch.dataRoot),
        commandOf: (pid) => hostProbe("ps", ["-o", "command=", "-p", String(pid)], { timeout: 5_000 }).then(({ stdout }) => stdout, () => ""),
        ranFor: (pid) => hostProbe("ps", ["-o", "etime=", "-p", String(pid)], { timeout: 5_000 }).then(({ stdout }) => elapsedMs(stdout), () => undefined),
        entry: hostCommand(launch).args.at(-1) ?? "",
        // Its lock file (macOS: held open with O_EXLOCK) or its socket, open in that very process now.
        holds: (pid) => holdsAny(pid, [...(process.platform === "darwin" ? [hostLockName(launch.dataRoot)] : []), runtimeLocation(launch.dataRoot).socket],
          (holder, path) => hostProbe("lsof", ["-a", "-p", String(holder), "--", path], { timeout: 5_000 }).then(({ stdout }) => stdout.trim().length > 0, () => false)),
        signal: (pid, signal) => { try { process.kill(pid, signal) } catch { /* it left */ } },
        alive: (pid) => { try { process.kill(pid, 0); return true } catch { return false } },
        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        log: (message, fields) => hostWarn("desktop", message, fields),
      })
      hostLog("desktop", "restart found its host", { outcome })
    }).catch(stayOpen)
  },
  "mako:checkout-update": async (event, action) => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    if (!windowsChrome || app.isPackaged || isDev || !defaultProfile(process.env) || role !== "desktop" ||
        !parent || !personWindows().includes(parent) || runtime.info.fixture || !process.env.LOCALAPPDATA ||
        closingLocally || shutdownAction || shuttingDown) throw new Error("Use the original checkout launcher.")
    const { CheckoutBuilder } = await import("./windows-checkout.js")
    checkoutBuilder ??= new CheckoutBuilder(app.getAppPath(), process.execPath, process.env.LOCALAPPDATA)
    return checkoutBuilder.request(action, async (message, detail, button) => {
      if (!parent.isFocused() || !parent.isVisible()) return false
      return (await dialog.showMessageBox(parent, { message, detail, buttons: ["Cancel", button], cancelId: 0, defaultId: 0 })).response === 1
    }, async (arm) => {
      const id = randomUUID()
      const before = LifecycleStateSchema.parse(await invokeRuntime(runtime.socket, id, "mako:lifecycle-state", []))
      if (before.operation.kind !== "idle" && before.operation.kind !== "error") throw new Error("Already closing")
      if (closingLocally || shutdownAction || shuttingDown || parent.isDestroyed()) throw new Error("Window closed")
      arm()
      const next = LifecycleStateSchema.parse(await invokeRuntime(runtime.socket, id, "mako:lifecycle-command", [{ kind: "wait", action: "restart" }]))
      if (next.operation.kind === "error") throw new Error("Could not restart")
    })
  },
  "mako:quit-client": (event) => {
    if (shutdownAction) {
      BrowserWindow.fromWebContents(event.sender)?.close()
      finishClientShutdown()
    } else if (!closingLocally) {
      void closeClient(menuBar ? "menu-bar" : "exit").catch(stayOpen)
    }
  },
}

/** The agent views app's end: no window left to drive for a while, or its host let it go. */
function leaveAgentViews(reason: string): void {
  hostLog("desktop", "agent views app leaving", { pid: process.pid, reason })
  shuttingDown = true
  app.quit()
}

function watchAgentViewsIdle(): void {
  clearTimeout(agentViewsIdle)
  if (role === "agent-views" && agentViews.size === 0)
    agentViewsIdle = setTimeout(() => leaveAgentViews("no window for a minute"), AGENT_VIEWS_IDLE_MS)
}

/**
 * Whether the host this process's windows are attached to still answers: its `/health`, on a connection of its own.
 * Another host answering at the socket means the attached one has gone.
 */
async function askHost(timeoutMs: number): Promise<HostProbe> {
  const attached = runtime.info.instanceId
  try {
    const probe = await probeRuntime(runtime.socket, { timeoutMs })
    return probe.state === "ready" && probe.info.instanceId === attached ? "alive" : "absent"
  } catch {
    return "unknown"
  }
}

const devServerUrl = () => process.env.VITE_DEV_SERVER_URL ?? "http://127.0.0.1:5173"
const isDeskUrl = (url: string) => deskUrlPolicy({ devServerUrl: isDev ? devServerUrl() : null })(url)

/**
 * A window on the host. `preview` keeps its own drafts; `agentView` is a
 * hidden window a host asked for, with that preview id, which agents drive
 * through the host (`desktop-answers-electron.ts`). It keeps painting, never
 * shows, and doesn't hold a profile host awake.
 */
async function openWindow(options: { preview?: boolean; agentView?: string; id?: string } = {}) {
  if (closingLocally || shutdownAction || shuttingDown) throw new Error("Mako is closing safely. Open another window after it finishes.")
  const id = options.id ?? randomUUID()
  const agentView = options.agentView
  const webPreferences: WebPreferences = {
    preload: join(directory, "preload.cjs"),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    additionalArguments: [`--mako-client=${id}`],
    v8CacheOptions: isDev ? undefined : "bypassHeatCheck",
  }
  const window = agentView
    ? new BrowserWindow({
      title: isDev ? "Mako Dev Agent View" : "Mako Agent View", width: 1600, height: 1000, show: false,
      backgroundColor: DESK_BACKGROUND, enableLargerThanScreen: true,
      // Agents read this window through the protocol; it must keep painting.
      webPreferences: { ...webPreferences, backgroundThrottling: false },
    })
    : new BrowserWindow({
      title: isDev ? "Mako Dev" : "Mako", width: 1440, height: 960, minWidth: 640, minHeight: 540,
      // Painted before the renderer is: a resize or the first frame never flashes white.
      backgroundColor: DESK_BACKGROUND,
      show: false,
      // The same frameless strip on both: macOS's traffic lights inset into it, Windows's caption buttons over its end.
      ...(taskbar
        ? { icon: taskbar.icon, titleBarStyle: "hidden" as const, titleBarOverlay: { ...DESK_TITLE_BAR_OVERLAY.dark } }
        : { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { ...DESK_TRAFFIC_LIGHTS } }),
      webPreferences,
    })
  if (agentView) {
    // macOS clamps a new window to the display; ask for the size again.
    window.setContentSize(1600, 1000)
    agentViews.add(window.webContents.id)
    clearTimeout(agentViewsIdle)
    guardDeskNavigation(window.webContents, isDeskUrl, (url) => hostLog("desktop", "blocked agent view navigation", { url }))
  } else {
    if (taskbar) {
      window.setAppDetails(taskbar.details)
      // Only this desk has caption buttons. Hidden agent views use the same preload without an overlay.
      window.webContents.ipc.on("mako:window-theme", (_event: IpcMainEvent, ...raw: unknown[]) => {
        const theme = WindowThemeSchema.safeParse(raw)
        if (theme.success && !window.isDestroyed()) window.setTitleBarOverlay({ ...DESK_TITLE_BAR_OVERLAY[theme.data[0]] })
      })
    }
    watchRendererHealth(window, crashes, { closing: () => shuttingDown || closingLocally || shutdownAction !== null })
    trackCover(window)
  }
  // Shown on the first paint rather than on load: `loadURL` settles on
  // `did-finish-load`, which can precede the first frame, and `--background`
  // keeps test windows hidden until something activates them explicitly.
  let shown = false
  // The window a sign-in launch opens stays hidden; a second launch, a link or the taskbar brings it (`surfaceWindow`).
  const hidden = hideFirstWindow && !personWindowOpened
  if (!agentView) personWindowOpened = true
  // A window of the person's brings the Dock icon back, which the last one's closing hid (`toMenuBar`).
  if (!agentView && menuBar) void app.dock?.show()
  if (!agentView) launchStep("window")
  const reveal = () => {
    if (agentView || shown || hidden || window.isDestroyed() || app.commandLine.hasSwitch("background")) return
    shown = true
    window.show()
    window.maximize()
  }
  window.once("ready-to-show", () => {
    if (!agentView) {
      launchStep("shown")
      logLaunch()
    }
    reveal()
  })
  let subscription: (() => void) | undefined
  let closed = false
  let sent = 0
  // The window's connection follows its event stream, the proof the host is there; a dropped call only asks (`host-liveness.ts`).
  const link = new HostLiveness({
    message: DISCONNECTED_MESSAGE,
    announce: (event) => { if (!closed && !window.isDestroyed()) sendEvent(window.webContents, event) },
    probe: (timeoutMs) => askHost(timeoutMs),
    log: (message, fields) => hostWarn("stream", message, { window: id, ...fields }),
  })
  // Its way back once the stream ends: quiet, and `gone` only when no host could be had (`host-reconnect.ts`).
  const reconnect = new HostReconnect({
    attach: () => recoverHost().then(connect),
    gone: () => { if (!window.isDestroyed()) sendEvent(window.webContents, { type: "host-disconnected", message: DISCONNECTED_MESSAGE, gone: true }) },
    later,
    wanted: () => !closed && !shuttingDown && !shutdownAction && !window.isDestroyed(),
  })
  const client = { id, link, sent: () => sent, reconnectNow: () => reconnect.now(), resume: () => reconnect.resume(), dispose() { closed = true; reconnect.dispose(); subscription?.(); link.dispose(); earlyBoots.delete(id) } }
  const rendererId = window.webContents.id
  clients.set(rendererId, client)
  const connect = () => {
    if (closed || shuttingDown || shutdownAction) return
    subscription?.()
    const stream = link.stream()
    subscription = subscribeRuntime(runtime.socket, id, (packet) => {
      if (window.isDestroyed()) return
      if (packet.channel === "ready") {
        if (sharedPreview && packet.runtime && packet.runtime.instanceId !== runtime.info.instanceId) {
          void closeClient("exit").catch((error) => {
            hostWarn("desktop", "a preview whose host changed couldn't close", { error: String(error) })
            stayOpen(error)
          })
          return
        }
        if (packet.runtime) runtime = { ...runtime, info: packet.runtime }
        stream.ready()
        reconnect.reconnected()
      } else {
        // Routed by its header; only the two events this process acts on are read.
        const { type } = runtimeEventRouting(packet)
        if (type === "app-shutdown") shutdownAction = z.object({ action: z.enum(["quit", "install", "restart"]) }).parse(JSON.parse(packet.payload)).action
        if (type === "application-lifecycle") {
          const state = z.object({ lifecycle: LifecycleStateSchema }).safeParse(JSON.parse(packet.payload))
          const operation = state.data?.lifecycle.operation
          if (operation?.kind === "error") shutdownAction = null
          if (!operation || operation.kind === "idle" || operation.kind === "error" || operation.action !== "restart") checkoutBuilder?.cancel()
        }
        // Event names only: never retain prompts, tool output or arguments.
        if (type !== undefined) crashes.breadcrumb(`window=${window.id} event ${type}`)
        sent += 1
        window.webContents.send("mako:event", packet.payload)
      }
    }, (end) => {
      if (!closed && !shutdownAction) checkoutBuilder?.cancel()
      stream.ended(end)
      // The agent views app never starts a host; its link ends with this one and it leaves.
      if (closed || window.isDestroyed() || role === "agent-views") return
      reconnect.lost()
    }, { history: true, role: agentView ? "observer" : "window", heard: stream.heard, live: WINDOW_LIVE_FORM })
  }
  // The window loads while the host starts; its stream opens once the host answers.
  void hostReady.then(connect)
  // A fresh document starts fresh demand counters. Retire the previous document's binding before its new one reads.
  let documentStarted = false
  window.webContents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
    if (!mainFrame || inPlace) return
    if (documentStarted) void hostReady.then(connect)
    documentStarted = true
  })
  // A window gone can't save any more: its close is its word to a close of this app's waiting on it.
  window.once("closed", () => { if (asked) draftShutdown.acknowledge(asked.requestId, String(rendererId)); client.dispose(); clients.delete(rendererId); agentViews.delete(rendererId); watchAgentViewsIdle(); finishClientShutdown() })
  window.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//i.test(url)) void shell.openExternal(url); return { action: "deny" } })
  if (!agentView) installDevEval(window, isDev)
  const query = new URLSearchParams()
  if (!sharedPreview && process.env.MAKO_PROFILE) query.set("profile", process.env.MAKO_PROFILE)
  if (sharedPreview || options.preview) query.set("preview", id)
  if (agentView) query.set("preview", agentView)
  if (!agentView) launchStep("document")
  try {
    if (isDev) {
      const url = new URL(devServerUrl())
      for (const [key, value] of query) url.searchParams.set(key, value)
      await window.loadURL(url.href)
    } else await window.loadURL(deskUrl(Object.fromEntries(query)))
  } catch (error) {
    if (agentView) window.destroy()
    throw error
  }
  reveal()
  return window
}

/** The window in front, for a macOS permission prompt. */
function focusForPermission(): void {
  const window = BrowserWindow.getFocusedWindow() ?? personWindows()[0]
  window?.show()
  window?.focus()
  app.focus({ steal: true })
}

async function start() {
  if (!app.requestSingleInstanceLock()) {
    hostLog("desktop", "another desktop has this profile; handed over to it", { pid: process.pid })
    await log.flush()
    app.exit(0)
    return
  }
  if (role === "agent-views") return startAgentViews()
  // The installed desktop owns keys, updates, power events and the desktop link.
  // A shared preview needs just its own window on that same host.
  if (sharedPreview) {
    runtime = await previewHost(sharedPreview, process.env.MAKO_PREVIEW_INSTANCE)
    attachHost()
    await app.whenReady()
    closeOnSignals()
    await serveWindows()
    await openWindow({ preview: true })
    return
  }
  app.on("second-instance", (_event, argv) => {
    const { link, hidden } = desktopLaunch(argv, windowsChrome)
    if (hidden || closingLocally || shuttingDown || shutdownAction) return
    // If the first window is still being built, it must open visibly for this request.
    hideFirstWindow = false
    if (link) openDeepLink(link)
    else if (windowsChrome) showMako()
    else if (runtime) void openWindow()
  })
  if (taskbar) {
    const { link, hidden } = desktopLaunch(process.argv, true)
    hideFirstWindow = hidden
    app.setAppUserModelId(taskbar.processAppId)
    if (installedDesktop(app.isPackaged, app.commandLine.hasSwitch("background"), process.env)) {
      // `mako:` links open here; the uninstaller removes the registration (`build/installer.nsh`).
      // `"Mako.exe" "--" "%1"`: after `--` Chromium reads no switch, so a link can't pass one.
      app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, ["--"])
      const args = [SIGN_IN]
      try {
        if (!hideFirstWindow && needsLoginItem(app.getLoginItemSettings({ args }))) {
          app.setLoginItemSettings({ openAtLogin: true, name: "Mako", args })
        }
      } catch (error) {
        hostWarn("desktop", "could not register for sign-in", { reason: error instanceof Error ? error.message : String(error) })
      }
    }
    if (link) openDeepLink(link)
  }
  app.on("browser-window-focus", (_event, window) => { if (!agentViews.has(window.webContents.id)) lastPersonWindow = window.webContents.id })
  // The host starts now and the first window opens while it does: Chromium's start and the renderer's load overlap
  // the host's start rather than follow it. Its failure is `start`'s, awaited below.
  const attaching = ensureRuntime(launch)
  attaching.catch(() => undefined)
  if (!isDev) {
    const target = join(uiRoot, "Local Storage")
    const exists = await access(target).then(() => true, () => false)
    if (!exists) {
      await mkdir(uiRoot, { recursive: true })
      const staging = await mkdtemp(join(uiRoot, ".storage-migration-"))
      try {
        await cp(join(dataRoot, "Local Storage"), join(staging, "Local Storage"), { recursive: true, errorOnExist: true, force: false })
        await rename(join(staging, "Local Storage"), target)
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error
      } finally { await rm(staging, { recursive: true, force: true }) }
    }
  }
  await app.whenReady()
  launchStep("ready")
  closeOnSignals()
  // Before the first window writes this build's compiled scripts, and never waited on: they compile on this launch anyway.
  if (!isDev) void retireOldDeskCode()
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: "Mako", submenu: [{ role: "about" }, { label: "Updates…", click: () => requestCommand("app.updates") }, { label: "Restart Mako", click: () => requestCommand("app.restart") }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] },
    { label: "File", submenu: [{ label: "Open Project…", accelerator: "CmdOrCtrl+O", click: () => requestCommand("workspace.open") }] },
    { label: "Edit", submenu: [
      // The composer keeps its own undo history, since its field's text is set from the draft and the field's own
      // history goes with it: Undo and Redo ask the window, which answers from the composer's or the focused field's.
      { label: "Undo", accelerator: "CmdOrCtrl+Z", click: () => editCommand("undo") },
      { label: "Redo", accelerator: "Shift+CmdOrCtrl+Z", click: () => editCommand("redo") },
      { type: "separator" },
      { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "pasteAndMatchStyle" }, { role: "delete" }, { role: "selectAll" },
    ] },
    { role: "viewMenu" }, { role: "windowMenu" },
  ]))
  await serveWindows()
  launchStep("served")
  const first = randomUUID()
  const opening = openWindow({ id: first })
  opening.catch(() => undefined)
  runtime = await attaching
  launchStep("host")
  // A host without its own usable wrap needs the desktop before a window reads a secret.
  secretKeys = new SecretKeyLink(() => runtime.socket, dataKeyPath(userRootFor({ dataRoot, appData: app.getPath("appData"), home: homedir() })), { wrapping: desktopWrappingKeys(app.getName()), safeStorage: electronSafeStorage() })
  await secretKeys.attached()
  attachHost()
  bootEarly(first)
  const updater = desktopUpdates({
    version: app.getVersion(),
    supported: app.isPackaged && packagedDistribution(app.getAppPath()) === "signed",
    quitting: () => { shuttingDown = true },
    changed: (state) => desktopLink?.frame({ kind: "update", state }),
    crashes,
  })
  updates = updater
  powerMonitor.on("shutdown", () => { shuttingDown = true })
  // The host also notices sleep from its clock; these make the wake immediate and add the screen unlock.
  /** The desktop process's own calls, which belong to no window. */
  const desktopClient = randomUUID()
  const woke = (source: "resume" | "unlock-screen") => () => {
    void invokeRuntime(runtime.socket, desktopClient, "mako:machine-woke", [source]).catch((error) =>
      hostLog("desktop", "wake not delivered", { source, reason: error instanceof Error ? error.message : String(error) }))
  }
  powerMonitor.on("resume", woke("resume"))
  powerMonitor.on("unlock-screen", woke("unlock-screen"))
  // Said before the Mac goes, while the network is still up: the cloud takes this Mac as quiet at once, not a minute on.
  const leaving = (source: "suspend" | "shutdown") => invokeRuntime(runtime.socket, desktopClient, "mako:machine-leaving", [source]).catch((error) =>
    hostLog("desktop", "leaving not delivered", { source, reason: error instanceof Error ? error.message : String(error) }))
  powerMonitor.on("suspend", () => void leaving("suspend"))
  // A shutdown hands agents at work to the cloud in the host (`machineLeaving`), which outlives this app and holds its
  // own stop for it. Electron delays the shutdown while the event is prevented, where the system lets it, until Mako
  // quits once the host answered, its hold at most. A quit's Apple event, which the shutdown sends too, isn't held:
  // held there, the system would take the shutdown as refused.
  const shutdowns: NodeJS.EventEmitter = powerMonitor
  let goingOff = false
  shutdowns.on("shutdown", (event: Electron.Event) => {
    shuttingDown = true
    event.preventDefault()
    if (goingOff) return
    goingOff = true
    let held: ReturnType<typeof setTimeout> | undefined
    void Promise.race([leaving("shutdown"), new Promise((resolve) => { held = setTimeout(resolve, SHUTDOWN_HOLD_MS + 1_000) })]).finally(() => {
      clearTimeout(held)
      app.quit()
    })
  })
  // What only this process can do for the host: Mako.app's grants, window capture, agents' windows and its own update.
  const pages = pageAnswers()
  // The agent's pointer over the app windows agents drive on this screen; the person watching it is the viewer.
  // Loaded at an agent's first native action, off the path to the first window.
  let agentPointer: Promise<AgentPointerOverlay> | undefined
  const pointerOverlay = () => (agentPointer ??= import("./agent-pointer-electron.js").then(({ AgentPointerOverlay }) => new AgentPointerOverlay({ directory })))
  // The windows agents drive on this screen: a glow and Stop around each, and a pause when the person takes one over,
  // which the Mac helper hears. Loaded at an agent's first input to an app, like the pointer.
  let agentDrive: Promise<AgentDriveOverlay> | undefined
  const driveOverlay = () => (agentDrive ??= import("./agent-drive-electron.js").then(({ AgentDriveOverlay }) => new AgentDriveOverlay({
    directory,
    helper: process.platform !== "darwin" ? undefined : app.isPackaged ? join(dirname(process.execPath), "mako-sleep-watch") : join(app.getAppPath(), "build", "mako-sleep-watch"),
    send: (frame) => desktopLink?.frame(frame),
    log: (message) => hostLog("desktop", message),
    // A checkout's proof films a pause from a process it names, since nothing a program posts is the hardware's.
    ...(!app.isPackaged && Number(process.env.MAKO_DRIVE_PROOF_PERSON) > 0 && { proofPerson: Number(process.env.MAKO_DRIVE_PROOF_PERSON), capturable: true }),
    ...(!app.isPackaged && (process.env.MAKO_DRIVE_PROOF_THEME === "light" || process.env.MAKO_DRIVE_PROOF_THEME === "dark") && { theme: process.env.MAKO_DRIVE_PROOF_THEME }),
  })))
  let disconnect: DesktopDisconnect
  const menuOnly = () => !personWindows().length && !shuttingDown && !closingLocally && !shutdownAction
  const menuReconnect = new HostReconnect({
    attach: recoverHost,
    wanted: () => menuOnly() && disconnect === "lost",
    later,
    gone: () => hostWarn("desktop", "the menu bar could not restart the host"),
  })
  desktopLink = new DesktopLink({
    socket: () => runtime.socket,
    role,
    handlers: {
      ...machineAnswers(focusForPermission, directory),
      "agent-pointer": async (pointer) => (await pointerOverlay()).show(pointer),
      "agent-drive": async (drive) => ("leave" in drive && !agentDrive ? false : (await driveOverlay()).show(drive)),
      ...pages.handlers,
      "update-check": () => updater.check(),
      "update-install": async () => { updater.install(); return null },
    },
    attached: () => {
      disconnect = undefined
      menuReconnect.reconnected()
      desktopLink?.frame({ kind: "update", state: updater.state() })
    },
    detached: (complete) => {
      disconnect = complete ? "ended" : "lost"
      pages.forget()
      void agentPointer?.then((overlay) => overlay.dispose())
      void agentDrive?.then((overlay) => {
        overlay.dispose()
        agentDrive = undefined
      })
    },
  })
  desktopLink.start()
  // Tests and proofs that run windows hidden (`--background`) leave the person's menu bar alone.
  if (process.platform === "darwin" && !app.commandLine.hasSwitch("background")) {
    const menuBarClient = randomUUID()
    // Loaded here, past the first window, so the menu bar's icons and menus stay off Electron's start path.
    const { MenuBar } = await import("./menu-bar.js")
    menuBar = new MenuBar({
      // Beside the windows' own event streams, so it reads the host with no window open.
      lifecycle: async (command) => {
        const answer = command
          ? await invokeRuntime(runtime.socket, menuBarClient, "mako:lifecycle-command", [command])
          : await invokeRuntime(runtime.socket, menuBarClient, "mako:lifecycle-state", [])
        return LifecycleStateSchema.parse(answer)
      },
      stateFile: join(uiRoot, "menu-bar.json"),
      open: showMako,
      openConversation,
      quitOffline: () => {
        if (!menuOnly() || !disconnect) return false
        app.quit()
        return true
      },
      missed: (operation) => {
        // The windows follow their own streams. A slow lifecycle read can miss while the desktop still answers.
        if (!menuOnly()) return
        const action = menuRecovery(disconnect, operation, isDev || Boolean(process.env.MAKO_PROFILE))
        if (action === "wait") return
        if (action === "recover") return menuReconnect.lost()
        hostLog("desktop", "the host left while Mako was only in the menu bar", { pid: process.pid, action })
        shuttingDown = true
        if (action === "restart") relaunch()
        app.quit()
      },
      log: (message, fields) => hostLog("desktop", message, fields),
    })
    menuBar.start()
    const proof = process.env.MAKO_MENU_BAR_PROOF
    if (proof) menuBar.watchProof(proof)
  }
  await opening
  app.on("activate", () => { if (!personWindows().length) showMako() })
}

/** Lets go of the compiled code of earlier builds once this one first starts (`desk-code-cache.ts`). */
async function retireOldDeskCode(): Promise<void> {
  try {
    const { retireOldDeskCode: retire } = await import("./desk-code-cache.js")
    if (await retire(rendererBundle, uiRoot, () => session.defaultSession.clearCodeCaches({})) === "cleared")
      hostLog("desktop", "old builds' compiled code let go")
  } catch (error) {
    hostWarn("desktop", "old builds' compiled code couldn't be let go", { error: error instanceof Error ? error.message : String(error) })
  }
}

/** This process's own pages and their video, as either link answers the host for them. */
function pageAnswers() {
  const pages = deskPageAnswers({ agentView: (previewId) => openWindow({ agentView: previewId }), frame: (frame) => desktopLink?.frame(frame) })
  deskPages = pages.contents
  const video = liveVideoAnswers({ directory, frame: (frame) => desktopLink?.frame(frame), page: pages.contents })
  return { handlers: { ...pages.handlers, ...video.handlers }, forget() { video.forget(); pages.forget() } }
}

/** The agent views app: windows for the host that started it, while it's there, and nothing for a person. */
async function startAgentViews() {
  app.dock?.hide()
  const location = runtimeLocation(dataRoot)
  const probe = await settleRuntime(location.socket)
  if (probe.state !== "ready") {
    hostLog("desktop", "agent views app leaving", { pid: process.pid, reason: "its host is gone" })
    app.exit(0)
    return
  }
  runtime = { ...location, info: probe.info }
  attachHost()
  await app.whenReady()
  closeOnSignals()
  await serveWindows()
  const pages = pageAnswers()
  desktopLink = new DesktopLink({
    socket: () => runtime.socket,
    role,
    handlers: pages.handlers,
    detached: pages.forget,
    finished: () => leaveAgentViews("its host let it go"),
  })
  desktopLink.start()
  watchAgentViewsIdle()
}

/** Asks the host for a window's boot before the window asks (`earlyBoots`). */
function bootEarly(id: string): void {
  const client = [...clients.values()].find((entry) => entry.id === id)
  if (!client || !runtime.info.methods.includes("mako:boot")) return
  const answer = invokeRuntimeEncoded(runtime.socket, id, "mako:boot", [], 0, { history: true, correlationId: randomUUID() })
  answer.catch(() => undefined)
  earlyBoots.set(id, { answer, heard: client.sent() })
}

/** The boot asked early for this window, while nothing sent to it since could be newer than its answer. */
function takeEarlyBoot(client: { id: string; sent: () => number }) {
  const early = earlyBoots.get(client.id)
  earlyBoots.delete(client.id)
  return early && early.heard === client.sent() ? early.answer : undefined
}

/** What every window of this process is served: the host's files, and its calls through the socket. */
async function serveWindows() {
  const hostFile = async (request: Request) => { await hostReady; return runtimeFile(runtime.socket, request) }
  protocol.handle("mako-file", hostFile)
  protocol.handle(PAGE_SCHEME, pageFileHandler(hostFile))
  if (!isDev) {
    serveDesk(rendererBundle, hostFile)
    const moved = await adoptDeskOrigin({ userData: uiRoot, dist: rendererBundle })
    if (moved.kind === "failed") console.warn(`[mako-client] renderer storage move failed: ${moved.error}`)
  }
  const own = new DesktopCallInputs()
  for (const channel of HOST_CHANNELS) {
    ipcMain.handle(channel, async (event, ...raw: unknown[]) => {
      await hostReady
      if (sharedPreview && ["mako:restart-client", "mako:lifecycle-command", "mako:relaunch", "mako:install-update", "mako:build-update"].includes(channel))
        throw new Error("Use the installed desk to restart or update Mako.")
      // A window is a page: a fixture desk refuses it what it refuses a page in a browser, before its arguments are read (`fixture-desk-policy.ts`).
      const refusal = runtime.info.fixture ? fixtureDeskRefusal(channel) : undefined
      if (refusal) throw new FixtureDeskRefusedError(refusal)
      // Main checks the arguments of what it answers or acts on itself, and only those (`DESKTOP_OWN_CALLS`). Every
      // other call crosses to the host as the window sent it, and the host checks it there (`HostMethods`).
      if (isDesktopCall(channel)) own.of(channel).parse(raw)
      const client = clients.get(event.sender.id)
      if (!client) throw new Error("This Mako client has closed")
      crashes.breadcrumb(`renderer=${event.sender.id} invoke ${channel}`)
      // Every answer but a preview's and its video's crosses to the window as its encoding (`answerCrossesEncoded`): the host's is forwarded unread, this process's own is encoded here.
      // Reporting must work even when the shared host is unavailable.
      if (channel === "mako:report-crash") {
        const [kind, payload] = own.of(channel).parse(raw)
        const error = new Error(payload.message)
        error.stack = payload.stack
        crashes.record(kind, error, `renderer=${event.sender.id} ${payload.source ?? ""}`)
        return
      }
      // Read with fs/promises, never on this thread: a folder of up to 40 reports, when Settings › Maintenance opens.
      if (channel === "mako:crashes") return encodeRuntimeValue(await crashes.list())
      if (channel === "mako:crashes-dir") return encodeRuntimeValue(crashes.directory)
      if (channel === "mako:clear-crashes") return encodeRuntimeValue(await crashes.clear())
      if (channel === "mako:shutdown-ack" && draftShutdown.acknowledge(own.of(channel).parse(raw)[0], String(event.sender.id))) return
      if (isClientCall(channel)) return encodeRuntimeValue(await answerClientCall(clientAnswers, channel, event, own.of(channel).parse(raw)))
      if (channel === "mako:pick-folder") {
        const parent = BrowserWindow.fromWebContents(event.sender)
        const [defaultPath] = own.of(channel).parse(raw)
        const options: Electron.OpenDialogOptions = { properties: ["openDirectory", "createDirectory"] }
        if (defaultPath) options.defaultPath = defaultPath
        const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)
        return encodeRuntimeValue(result.canceled ? null : result.filePaths[0])
      }
      if (!runtime.info.methods.includes(channel)) throw new Error("This action requires a newer shared host. Existing agents have not been restarted.")
      // An older host's preview takes fewer arguments: main counts them, never reads them.
      if (channel === "mako:control-preview")
        return invokeWithRecovery(channel, () => invokeRuntimePreview(runtime.socket, client.id, runtime.info.previewPages ? raw : runtime.info.previewHeld ? raw.slice(0, 5) : runtime.info.previewSizing ? raw.slice(0, 4) : raw.slice(0, 3)), client.link)
      // A desk page this app made, captured here for the window whose preview shows it: on the host's word that it does,
      // so its pixels never cross the host. None for a page another app made.
      if (channel === "mako:control-preview-page") {
        const pageRequest = own.of(channel).parse(raw)
        const [, page] = pageRequest
        const contents = deskPages?.(page)
        if (!contents || !runtime.info.previewPages) return encodeRuntimeValue(null)
        const shown = PageShownSchema.parse(decodeRuntimeValue(await invokeRuntimeEncoded(runtime.socket, client.id, channel, pageRequest)))
        return encodeRuntimeValue(shown && !contents.isDestroyed() ? contents.getMediaSourceId(event.sender) : null)
      }
      // A tapped tab's frames, from the host's frame server beside its socket: never through the host's thread.
      if (channel === "mako:control-preview-frame") {
        const frames = runtime.info.previewFrames ? previewFramesSocket(runtime.socket) : undefined
        if (!frames) return "ended"
        const [stream, key, after] = own.of(channel).parse(raw)
        return requestPreviewFrame(frames, stream, key, after).catch(() => "ended" as const)
      }
      if (isVideoRead(channel))
        return invokeWithRecovery(channel, () => invokeRuntimeVideo(runtime.socket, client.id, channel, raw), client.link)
      const correlationId = randomUUID()
      const boot = channel === "mako:boot"
      // Its desk listens before it boots: asked now, it hears a close's ask though the host never answers this boot.
      if (boot && closingLocally && asked && !agentViews.has(event.sender.id)) sendEvent(event.sender, asked)
      const early = boot ? takeEarlyBoot(client) : undefined
      const encoded = (early && await early.catch(() => undefined)) ?? await invokeWithRecovery(channel, (attempt) => invokeRuntimeEncoded(runtime.socket, client.id, channel, raw, attempt, { history: true, correlationId }), client.link).catch(interruptedAnswer)
      if (encoded instanceof Object) return encoded
      if (boot) {
        launchStep("booted")
        logLaunch()
        if (pendingCommand) { sendEvent(event.sender, { type: "app-command", command: pendingCommand }); pendingCommand = null }
        if (pendingProject) { sendEvent(event.sender, { type: "app-open-project", path: pendingProject }); pendingProject = null }
        if (pendingSubject) { sendEvent(event.sender, { type: "notification-activated", id: randomUUID(), subject: pendingSubject }); pendingSubject = null }
        if (pendingConversation) { sendEvent(event.sender, { type: "app-open-conversation", id: pendingConversation }); pendingConversation = null }
        // This app answers the folder chooser with its own dialog, whatever the host's machine offers: said beside the
        // host's answer, which crosses unread, and read with it by the window (`bootMachine`).
        return withDesktopBoot(encoded, { chooseFolder: true, sourceRoot: isDev ? app.getAppPath() : undefined })
      }
      return encoded
    })
  }
}

app.on("before-quit", (event) => {
  // A quit the system asks the agent views app for needs no window's answer.
  if (!shuttingDown && role === "desktop") {
    // In the menu bar with no window, a quit comes from the system (logging out, shutting down): nothing to ask.
    if (menuBar && !personWindows().length) shuttingDown = true
    else {
      event.preventDefault()
      requestCommand("app.quit")
      return
    }
  }
  menuBar?.dispose()
  desktopNotifier.dispose()
  void shortcutHolder?.then((holder) => holder.dispose())
  void feedbackWindows?.then(windows => windows.dispose())
  secretKeys?.dispose()
  updates?.dispose()
  desktopLink?.dispose()
  for (const client of clients.values()) client.dispose()
})
app.on("window-all-closed", () => {
  if (windowsChrome || sharedPreview) {
    // Closing the person's last window closes this client the way "Quit and keep agents running" does; the host
    // stays. Only theirs: the storage bridge's page (`renderer-storage.ts`) closes before the first window opens.
    if (role !== "desktop" || !personWindowOpened || shuttingDown || closingLocally || shutdownAction) return
    hostLog("desktop", "the last window closed; closing", { pid: process.pid })
    void closeClient("exit").catch(() => app.exit(0))
  } else if (process.platform !== "darwin") app.quit()
  // The red button on the last window: Mako stays in the menu bar, as Quit leaves it, and its Dock icon goes.
  else if (menuBar && role === "desktop" && !shuttingDown) app.dock?.hide()
})
app.on("will-quit", () => {
  hostLog("desktop", "quitting", { pid: process.pid, action: shutdownAction ?? "client" })
  void log.flush()
})
void start().catch(async (error) => {
  crashes.record("main-rejection", error, "startup")
  await log.flush()
  // An unattended launch must release the singleton, even when nobody can dismiss a dialog.
  if (sharedPreview || role === "agent-views" || hideFirstWindow) return app.exit(1)
  await app.whenReady()
  dialog.showErrorBox("Mako could not attach to its shared host", error instanceof Error ? error.message : "Shared host startup failed")
  app.exit(1)
})
