import { DeviceOperations } from "./device-operations.js"
import type { SecretSealer } from "../base/secrets.js"
import { existsSync, readlinkSync } from "node:fs"
import { dirname, join } from "node:path"
import { BrowserService } from "@mako/control-runtime/browser"
import { DriverBroker, type DriverBrokerStatus } from "@mako/control-runtime/host"
import {
  InstalledBrowsers,
  MACHINE_BROWSER_ID,
  MachineBrowser,
  MachineTabVideo,
  helperCapture,
  helperLiveEncoder,
  helperWindowSource,
  linuxDesktop,
  localBrowsers,
  publishDeskBrowserRegistration,
  videoHelperExecutable,
  videoHelperName,
  windowsMachineChromium,
} from "@mako/control-runtime/desktop"
import type { MethodTable } from "../base/methods.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { NativeAnswer } from "@mako/control-runtime/session-launch"
import type { MachineDesktopAnswer } from "../contracts/machine-agent.js"
import { accountCall, GATEWAY_CLIENT, hostClient } from "../base/host-client.js"
import type { JsonObject } from "../contracts/json.js"
import { Appshots } from "./appshots.js"
import { DesktopChannel } from "./desktop-channel.js"
import { NativePointers } from "./native-pointers.js"
import { NativeDrives } from "./native-drives.js"
import { desktopLiveEncoder, desktopPreviewCapture } from "./desktop-video.js"
import { machineCaptureExtension } from "./machine-video.js"
import { AgentViewsApp } from "./agent-views.js"
import { AGENT_VIEWS_CLIENT, clientRoot } from "../transport/index.js"
import { ControlPreviews, previewThumbnail } from "./previews.js"
import { liveVideoFps } from "./live-video-fps.js"
import { PreviewFrames } from "./preview-frames.js"
import { previewFramesSocket } from "../contracts/runtime.js"
import { ElementPicks, declareElementPickMethods } from "./element-picks.js"
import { DeskBrowser } from "./desk-browser.js"
import { deskUrlPolicy } from "./desk-policy.js"
import { watchDevRendererRegistration } from "./dev-renderer-registration.js"
import { prepareBrowserExtension } from "./browser-extension-setup.js"
import { BrowserIcons } from "./browser-icon.js"
import { ControlSessions } from "./sessions.js"
import { startControlService, type DeviceRoutes } from "./service.js"
import { DeviceMcpActSchema, type DeviceMcpAct, type DeviceMcp } from "../contracts/device-mcp.js"
import { RemoteCallerSchema, RemoteControlHost, REMOTE_CONTROL_MS, type RemoteCaller } from "./remote-control.js"
import { DeviceAccess } from "./device-access.js"
import type { DeviceTrustParts } from "./device-trust-open.js"
import { TransferStore } from "./device-transfer.js"
import { findExecutable, resolveExecutable } from "../base/executable.js"
import { NATIVE_SCREENS_ADDON } from "../base/screen-native.js"
import { trackProviderPid, untrackProviderPid } from "../base/provider-children.js"
import { CuaEmbedded, cuaDriverExecutable, driverExecutable } from "./cua-embedded.js"
import { CuaDriverVersions } from "./cua-driver-version.js"
import { settleShippedDriver } from "./shipped-driver.js"
import { MAKO_BUNDLE_ID, desktopLaunchEnvironment } from "../application/index.js"
import { computerPermissions } from "./computer-permissions.js"
import { desktopGrantContext, desktopPermissions, desktopPermissionsPending, grantDesktopPermissions, revokeDesktopPermissions, type DesktopGrantContext } from "./desktop-grants.js"
import type { MachineCapability } from "../base/machine.js"
import { onLinux, onMac, onWindows } from "../base/platform.js"
import type { CuaDriverStatus, MakoComputerPermissions } from "../contracts/mcp-skills-integrations.js"
import type { AppshotFrontRequest, AppshotTarget, BrowserTarget } from "@mako/control-runtime/contracts"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { HostEnvironment } from "../base/host-environment.js"
import type { HostJobs } from "../base/host-jobs.js"
import { SimulatorSetupFollower } from "./simulators/setup.js"
import { Simulators, type SimulatorLeases } from "./simulators/simulators.js"
import { BorrowedSimulators, KEEP_ALIVE_MS } from "./simulators/borrowed.js"
import { LocalSimulatorHost, localDriving } from "./simulators/local-host.js"
import { declareSimulatorMethods } from "./simulators/methods.js"
import type { SimulatorAgent } from "../contracts/simulators.js"
import { SimulatorTools } from "./simulators/mcp.js"
import { localWords } from "@mako/protocol/computer-words"

export { applyControlEnvironment, controlLine, controlNote } from "./launch.js"
export { ControlResidency } from "./residency.js"
export type { SimulatorLeases } from "./simulators/simulators.js"
export { accountBorrowing, BorrowedSimulators, LeaseEnded, type SimulatorBorrowing } from "./simulators/borrowed.js"
export { controlVideoMedia } from "./video-media.js"
export { RemoteControl } from "./remote-control.js"

/** Browser and computer use, and the desktop app that does what only Electron can. */
export interface Control {
  /**
   * The desktop app attached on `/desktop`, for what only Electron's main
   * process can do: Mako.app's grants, window capture, its own update, and the
   * desk windows agents drive. Without one the host goes without, except for
   * those windows, which the agent views app makes.
   */
  desktop: DesktopChannel
  appshots: Appshots
  /** The one owner of the connection to the computer-use driver: Appshots and every task's session go through it. */
  driver: DriverBroker
  browser: BrowserService
  previews: ControlPreviews
  /** Elements a person points at in a browser tab, for the composer. */
  elementPicks: ElementPicks
  sessions: ControlSessions
  /** Settings › Integrations' setup line: Xcode, its runtime, Mako's iPhone and iPad, the pinned tools, consent. */
  simulatorSetup: SimulatorSetupFollower
  /** The simulators every host here runs, and the one Thread that drives each. */
  simulators: Simulators
  /** The simulator tools on each Thread's `mako` server, offered as the setup line allows. */
  simulatorTools: SimulatorTools
  /** The renderer a development host's windows load now; another checkout's dev server can register while it runs. */
  devServerUrl(): string | null
  /** An agent is using the desk browser: connected, with a page open or waiting for one. It holds a profile host up. */
  deskBrowsing(): boolean
  /** A binding's grant on the driver broker, where Mako runs a driver, and its end: what a session's worker starts with. */
  grantDriver(bindingId: string, signal: AbortSignal): Promise<{ broker: string; token: string } | undefined>
  /**
   * On a cloud machine, a binding's grant at its agent's first computer use: the machine's desktop, started now if it
   * isn't and its Thread's Desktop switch is on, then the grant; or why there's none, in one line (`ControlSessions`).
   */
  wantNative(bindingId: string, signal: AbortSignal): Promise<NativeAnswer>
  revokeDriver(bindingId: string): void
  /** Mako's own computer-use driver, started once and shared. */
  ensureLocalControl(): Promise<string | null>
  /** The installed driver's version against the one Mako verified. */
  driverStatus(): Promise<CuaDriverStatus>
  /** Who is connected to the driver and what they are doing: the broker's readout and each task's worker. */
  driverConnections(): Promise<DriverConnections>
  /** Run the driver's updater, then start Mako's driver from the new binary. */
  updateDriver(): Promise<CuaDriverStatus>
  /** Mako.app's grants as the desktop reads them; without a desktop, macOS can't say which app holds them. */
  computerPermissions(): Promise<MakoComputerPermissions>
  /** What a Linux desktop's grants are read and made with. */
  desktopGrants: DesktopGrantContext
  /** Agents' browser access, once the conversations exist to authorize them. */
  startService(authorize: (conversationId: string, bindingId: string) => void, devices?: DeviceRoutes): Promise<ControlService>
  /** Another of the person's devices' Threads, or a cloud Thread's, controlling this one (`mako:control-remote`). */
  remoteHost: RemoteControlHost
  /** Whether Threads elsewhere may use this device, and what they did here (Settings › Devices). */
  deviceAccess: DeviceAccess
  /** The pieces this host keeps for folders moved to and from other devices. */
  transfers: TransferStore
  /** Stops what control runs; settles once the simulators closed, their borrowed leases released (`Simulators.close`). */
  stop(): Promise<void>
}

export type ControlService = Awaited<ReturnType<typeof startControlService>>

/** `mako:computer-driver-connections`: the broker's readout, and the worker process serving each task. */
interface DriverConnections extends DriverBrokerStatus {
  host: number
  workers: { bindings: Record<string, number | undefined>; spare: number | undefined }
}

/** What Control reads of the host's configuration. */
export interface ControlConfig {
  environment: HostEnvironment
  /** Where a development host's renderer registration is published, beside the socket. */
  socket: string
  /** Electron, to start the agent views app; a host without one makes no windows. */
  desktopExecutable: string | undefined
  fixtureDesk: boolean
  development: { devServerUrl: string | null } | undefined
  /** The sessions the host already starts for its agents, where control loads at its first use: control takes them as its own. */
  sessions?: ControlSessions
  /** The simulator tools the host already offers its agents' servers, likewise. */
  simulatorTools?: SimulatorTools
  /** This device's switch, audit and grants for Threads elsewhere, made as the host started (`openDeviceTrust`). */
  deviceTrust?: DeviceTrustParts
  deviceMcp?: DeviceMcp
  deviceAnswers?(): SecretSealer
  wakePeer?(device: string): Promise<void>
  /** On a cloud machine: its desktop for its agents' computer use, started by its agent if it isn't (`MachineRuntime.desktop`). */
  desktopOnDemand?: () => Promise<MachineDesktopAnswer>
}

/** `updated`: the desktop's updater moved, or the desktop that had one left. */
/** `simulatorAgent`: a Session's Thread, conversation, title and project folder, which simulators' claims and consent read. */
export function openControl(
  config: ControlConfig,
  machine: MachineCapability,
  jobs: HostJobs,
  emit: (event: HostEvent) => void,
  updated: () => void,
  simulatorAgent: (session: string) => SimulatorAgent | undefined,
  /** The session leases this Mac serves, which another place's agent's every simulator call must be under. */
  simulatorLeases?: SimulatorLeases,
  /** On a cloud Thread's machine: its simulators, a Mac of the person's borrowed under a lease. */
  borrowedSimulators?: BorrowedSimulators
): Control {
  const { environment, fixtureDesk } = config
  const configuredDevServerUrl = config.development?.devServerUrl ?? null
  let activeDevServerUrl = configuredDevServerUrl
  // The windows agents drive on the person's screen: a glow and Stop there, drawn by the desktop app the person opened,
  // and a pause when they take over, which that desktop hears.
  const nativeDrives = new NativeDrives({
    screen: (drive) => (desktop.attached()?.role === "desktop" && desktop.answers("agent-drive") ? desktop.ask("agent-drive", drive) : Promise.resolve(false)),
  })
  const desktop = new DesktopChannel({ updated, drive: (frame) => nativeDrives.heard(frame) })
  const agentViews = new AgentViewsApp({
    channel: desktop,
    launch: () => config.desktopExecutable ? {
      executable: config.desktopExecutable,
      args: environment.packaged ? [] : [environment.appRoot],
      env: {
        ...desktopLaunchEnvironment(process.env),
        MAKO_DATA_ROOT: environment.dataRoot,
        ...(environment.profile && { MAKO_PROFILE: environment.profile }),
        ...(process.env.MAKO_PROD && { MAKO_PROD: process.env.MAKO_PROD }),
        ...(activeDevServerUrl && { VITE_DEV_SERVER_URL: activeDevServerUrl }),
      },
      log: join(clientRoot(environment.dataRoot, AGENT_VIEWS_CLIENT), "logs", "desktop.log"),
    } : undefined,
  })
  const cua = new CuaEmbedded()
  const driverVersions = new CuaDriverVersions()
  const browserIcons = new BrowserIcons()
  const installedBrowsers = new InstalledBrowsers()
  // The driver this build ships is selected before this host starts one, so the first daemon after an update is it.
  const shippedDriver = settleShippedDriver(environment).catch((error: Error) =>
    hostWarn("computer", "the shipped driver couldn't be settled; the selected one stays", { reason: error.message }))
  const ensureLocalControl = async () => {
    await shippedDriver
    return cua.ensure(join(environment.dataRoot, "computer-use", "cua"), MAKO_BUNDLE_ID)
  }
  const driver = new DriverBroker({
    socket: async () => {
      await shippedDriver
      return driverExecutable() ? ensureLocalControl() : null
    },
    // The daemon this host started: its process's end, which ends its calls in flight.
    daemon: () => cua.address(),
    // A bare name `launch_app` is given on Windows: an installed app's, or a program the host's trusted lookup finds.
    ...(onWindows() && { program: (name: string) => findExecutable(name) }),
    // Mako's own window is what the warm-up pictures, never one of the person's.
    own: () => {
      const attached = desktop.attached()
      return attached ? [attached.pid] : []
    },
    log: (message, fields) => hostLog("computer", message, fields),
  })
  const appshots = new Appshots(
    {
      connect: () => driver.connect({ kind: "appshots", label: "appshots" }, { parallel: true }),
      warm: () => driver.warm(),
    },
    () => (desktop.answers("window-thumbnails") ? desktop.capturer() : undefined)
  )
  const isDeskUrl = (url: string) => deskUrlPolicy({ devServerUrl: config.development ? activeDevServerUrl : null })(url)
  const deskBrowser = new DeskBrowser({
    fixture: fixtureDesk,
    jobs,
    allowsUrl: (url) => isDeskUrl(url),
    createPage: async (previewId) => {
      await agentViews.ready()
      return desktop.deskPage(previewId)
    },
  })
  const unknownPermissions = () => computerPermissions(environment, undefined, linuxDesktop())
  const desktopGrants = desktopGrantContext(() => cuaDriverExecutable())
  const readComputerPermissions = async (): Promise<MakoComputerPermissions> => {
    const permissions = desktop.answers("computer-permissions") ? await desktop.ask("computer-permissions", {}).catch(unknownPermissions) : unknownPermissions()
    // A Linux desktop's own asks are read here, in the person's session: nothing is granted until they act.
    const asked = await desktopPermissions(linuxDesktop(), desktopGrants)
    if (!asked.length) return permissions
    return { ...permissions, desktop: asked, ...(desktopPermissionsPending(asked) && { screenRecording: "not-determined" as const }) }
  }
  let defaultBrowserApplication: Promise<string | undefined> | undefined
  const preferredBrowserApplication = () => {
    return (defaultBrowserApplication ??= machine.kind === "present" ? machine.defaultBrowser() : Promise.resolve(undefined))
  }
  // The video helper (`mako-video`): a packaged Mac app's beside its executable, a checkout's where `build:electron`
  // built it (`mako-video.exe` on Windows); a Linux machine's is on PATH. The application owns these paths; the
  // reusable Node runtime and the child control servers read the same one from the environment.
  const bundledVideoHelper = environment.packaged
    ? join(dirname(dirname(environment.appRoot)), ...(onMac() ? ["MacOS"] : []), videoHelperName())
    : join(environment.appRoot, "build", videoHelperName())
  if (existsSync(bundledVideoHelper)) process.env.MAKO_VIDEO_HELPER ??= bundledVideoHelper
  // mako-screen's addon, which shows a screen to another device over UDP (`docs/screen-native.md`), ships beside it.
  const bundledScreens = join(dirname(bundledVideoHelper), NATIVE_SCREENS_ADDON)
  if (existsSync(bundledScreens)) process.env.MAKO_SCREEN_NATIVE ??= bundledScreens
  // The machine's own browser, headless (headed on the agents' desktop) in a profile of Mako's, which never becomes the person's: Chromium on Linux,
  // where a server has no person's browser to connect to; on Windows the installed Chrome or Edge, whose capture
  // extension loads over its DevTools pipe, since Chrome ignores --load-extension.
  const chromium = onLinux() ? resolveExecutable("chromium") : onWindows() ? windowsMachineChromium() : undefined
  // A desktop made for the machine's agents: an X display on a machine nobody sits at, which a cloud machine's agent
  // starts as its Thread is made or as its agents first use the computer (`wantNative`). The machine's browser is
  // headed on it from its next launch, and a preview shows all of it. Read at each use: the desktop can come later.
  const agentsDisplay = () => machine.kind === "absent" && linuxDesktop()?.session === "x11"
  const machineBrowser = chromium
    ? new MachineBrowser({
        executable: chromium,
        profile: join(environment.dataRoot, "machine-browser"),
        headed: agentsDisplay,
        // Chromium refuses its sandbox to root, who owns the machine already.
        sandbox: process.getuid?.() !== 0,
        captureExtension: machineCaptureExtension(environment.dataRoot),
        extensionLoading: onWindows() ? "pipe" : "flag",
        started(child) {
          const pid = child.pid
          // The provider registry reads a process's executable from /proc; elsewhere it has no identity to check.
          if (!pid || !onLinux()) return
          let executable: string
          try {
            // Debian's `chromium` is a script that execs the browser: the registry checks what the process runs now.
            executable = readlinkSync(`/proc/${pid}/exe`)
          } catch {
            return
          }
          trackProviderPid({ pid, executable, kind: "browser", owner: "machine-browser" })
          child.once("exit", () => untrackProviderPid(pid))
        },
      })
    : undefined
  // Its tabs' live video is encoded inside it, by its capture extension.
  const machineVideo = machineBrowser && new MachineTabVideo(() => machineBrowser.definition.endpoint())
  const browser = new BrowserService(
    async () => {
      const defaultPath = await preferredBrowserApplication()
      const browsers = await localBrowsers(installedBrowsers, defaultPath ? [defaultPath] : [])
      return [
        ...(machineBrowser ? [machineBrowser.definition] : []),
        ...(await Promise.all(
          browsers.map(async (found) => {
            const path = found.applicationPath
            if (!path) return found
            return { ...found, icon: await browserIcons.read(path) }
          })
        )),
        // Mako's own windows only where something can open them: an agent offered them on a cloud machine got a
        // browser that refuses every page.
        ...(agentViews.available() ? [deskBrowser.definition] : []),
      ]
    },
    {
      preferencePath: join(environment.dataRoot, "browser-preference.json"),
      defaultApplication: preferredBrowserApplication,
      // Agents' tabs open in it until someone chooses only where nobody sits at the machine (a Linux server or cloud
      // machine): on a desktop the person's own browser is theirs to pick, and the machine's is one choice among them.
      defaultBrowser: machine.kind === "absent" && onLinux() ? machineBrowser?.definition.id : undefined,
      // A command the Mako Browser extension never answered: one line of why, so a stall in the wild can be read.
      onStall: (stall) => hostWarn("browser", "a command got no answer", {
        browser: stall.browser, method: stall.method, waitedMs: stall.waitedMs,
        ...("answer" in stall
          ? { workerRestarted: stall.answer.restarted, lastEventMsAgo: stall.answer.lastEventMsAgo, tabExists: stall.answer.tabExists }
          : { unanswered: stall.unanswered }),
      }),
    }
  )
  let devRendererGeneration = 0
  let removeDeskBrowserRegistration: (() => void) | undefined
  async function configureDevRenderer(registration: { profile: string; sourceRoot: string; url: string } | null): Promise<void> {
    const generation = ++devRendererGeneration
    activeDevServerUrl = registration?.url ?? configuredDevServerUrl
    removeDeskBrowserRegistration?.()
    removeDeskBrowserRegistration = undefined
    if (!registration) {
      await browser.refresh()
      return
    }
    try {
      const endpoint = await deskBrowser.start()
      if (generation !== devRendererGeneration) return
      removeDeskBrowserRegistration = publishDeskBrowserRegistration({
        endpoint,
        origin: new URL(registration.url).origin,
        profile: registration.profile,
        sourceRoot: registration.sourceRoot,
        fixture: fixtureDesk,
      })
    } catch (error) {
      hostWarn("browser", "dev desk registration failed", { error: error instanceof Error ? error.message : String(error) })
    }
    await browser.refresh()
  }
  const stopDevRendererWatch = config.development
    ? watchDevRendererRegistration(
        jobs,
        dirname(config.socket),
        { profile: environment.profile || "dev", sourceRoot: environment.appRoot },
        (registration) => void configureDevRenderer(registration)
      )
    : undefined
  // Tabs and windows are encoded where their pixels are: the desktop app's tab or window capture into WebCodecs, the
  // machine browser's own, or the video helper's.
  const videoHelper = videoHelperExecutable()
  const deskPage = (id: string, tab: string) => (id === deskBrowser.definition.id ? deskBrowser.pageId(tab) : undefined)
  const desktopCapture = desktopPreviewCapture(desktop, deskPage)
  // Started at a preview's first tapped tab: windows take those frames from it, apart from this thread.
  const framesSocket = previewFramesSocket(config.socket)
  const previewFrames = framesSocket ? new PreviewFrames(framesSocket) : undefined
  const previews = new ControlPreviews(browser, previewThumbnail, (activity) => emit({ type: "control-activity", activity }), {
    // 60 fps for a viewer looking closely while the machine has room, else 30 (`liveVideoFps`).
    fpsFor: liveVideoFps(),
    ...(previewFrames && { frames: previewFrames }),
    // A desk page's windows paint it from their desktop's own capture of it.
    deskPage: (target) => deskPage(target.browser, target.tab),
    // A screencast's JPEGs: the video helper encodes them where it's installed, else the desktop app's WebCodecs.
    encoder: videoHelper
      ? helperLiveEncoder(videoHelper)
      : desktopLiveEncoder(desktop, (_size, _fps, _unit, _drained, failed) => {
          queueMicrotask(() => failed("Live video of this tab needs Mako's desktop app open, or its video helper"))
          return { ready: () => false, submit() {}, close() {} }
        }),
    capture: {
      tab: (target) => (machineVideo && target.browser === MACHINE_BROWSER_ID ? machineVideo.source(target.tab) : desktopCapture.tab(target)),
      // Without the desktop app, a window is captured by the video helper: ScreenCaptureKit on a Mac, Windows Graphics
      // Capture on Windows, an X display's on Linux, or on Wayland the monitor the person shares through the portal.
      window: (target) => {
        const desktop = desktopCapture.window(target)
        if (desktop) return desktop
        const source = videoHelper && helperWindowSource(target.windowId, linuxDesktop())
        return source ? helperCapture(videoHelper, source) : undefined
      },
      // On the agents' own desktop, the whole display, captured by the video helper as it changes: the machine's
      // browser and every app there. Any other browser's tab isn't drawn on it.
      ...(videoHelper && machine.kind === "absent" && onLinux() && {
        display: (shown: BrowserTarget | AppshotTarget) =>
          !agentsDisplay() || ("browser" in shown && shown.browser !== MACHINE_BROWSER_ID) ? undefined : helperCapture(videoHelper, { kind: "display" }),
      }),
    },
  }, (pointer) => emit({ type: "control-pointer", pointer }))
  // The agent's pointer in apps' windows: on the desk's card while it is watched, and on the person's own screen
  // through the desktop app they opened, which draws it over the window.
  const screenOpen = () => desktop.attached()?.role === "desktop" && desktop.answers("agent-pointer")
  const nativePointers = new NativePointers({
    watching: (conversationId) => previews.watching(conversationId),
    desk: (pointer) => emit({ type: "control-pointer", pointer: { ...pointer, sourceId: previews.sourceId(pointer.conversationId) } }),
    screen: (pointer) => (screenOpen() ? desktop.ask("agent-pointer", pointer) : Promise.resolve(false)),
    screenOpen: () => screenOpen(),
  })
  const elementPicks = new ElementPicks(browser, previews, onMac() ? "mac" : "other")
  // A task's computer use goes through the embedded driver where Mako runs one: a Mac's, a Windows desktop's or a
  // Linux desktop's.
  const grantDriver = async (bindingId: string, signal: AbortSignal) => (driverExecutable() && (onMac() || onWindows() || linuxDesktop()) ? driver.grant(`agent ${bindingId}`, signal) : undefined)
  const revokeDriver = (bindingId: string) => driver.revoke(`agent ${bindingId}`)
  // A cloud machine's agent using the computer: its machine agent says whether the Thread's Desktop switch allows it and
  // starts the desktop if none runs; this host takes its display then, as one started on it would have, and the agent's
  // call waits for it. Its line goes into that call's output, once.
  const wantNative = async (bindingId: string, signal: AbortSignal): Promise<NativeAnswer> => {
    signal.throwIfAborted()
    const asked = config.desktopOnDemand ? await config.desktopOnDemand() : { refused: "This machine has no desktop for computer use." }
    signal.throwIfAborted()
    if ("refused" in asked) return asked
    Object.assign(process.env, asked.env, { MAKO_DESKTOP_CONTROL: "1" })
    if (asked.started) hostLog("computer", "a desktop started for an agent's computer use", { ms: asked.ms, display: asked.env.DISPLAY })
    const native = await grantDriver(bindingId, signal)
    if (!native) return { refused: "Computer use needs Mako's computer-use driver, which this machine's image doesn't carry." }
    return { native, ...(asked.started && { note: `Started a desktop for computer use (${(asked.ms / 1000).toFixed(1)} s).` }) }
  }
  // The host's own, where it starts sessions before control loads (`ControlConfig.sessions`); they reach the driver here.
  const sessions = config.sessions ?? new ControlSessions(grantDriver, undefined, undefined, revokeDriver)
  const unsubscribe = browser.subscribe((browsers) => emit({ type: "browser-control", browsers }))
  const localSimulators: LocalSimulatorHost = new LocalSimulatorHost({
    setup: (refresh) => simulatorSetup.read(refresh),
    folder: join(environment.dataRoot, "simulators"),
    driving: localDriving({ dataRoot: environment.dataRoot, hub: { entry: join(environment.appRoot, "dist-electron", "simulator-hub-entry.js") } }),
  })
  const simulatorTools = config.simulatorTools ?? new SimulatorTools(simulatorAgent, borrowedSimulators !== undefined)
  const simulatorSetup = new SimulatorSetupFollower({
    dataRoot: environment.dataRoot,
    jobs,
    emit: (setup) => {
      simulatorTools.heard(setup)
      emit({ type: "simulator-setup", setup })
    },
    tryIt: () => localSimulators.tryIt(),
  })
  void simulatorSetup.read().catch(() => undefined)
  const simulatorHeld = jobs.demand("A simulator is held")
  const simulators = new Simulators({
    hosts: borrowedSimulators ? [] : [localSimulators],
    consent: () => simulatorSetup.consent(),
    agent: simulatorAgent,
    holding: (on) => simulatorHeld.set(on),
    ...(simulatorLeases && { leases: simulatorLeases }),
    ...(borrowedSimulators && { remotes: () => borrowedSimulators.remotes(), borrowing: borrowedSimulators }),
  })
  const stopKeepingAlive = borrowedSimulators ? jobs.every("keep a borrowed simulator's claim", KEEP_ALIVE_MS, () => borrowedSimulators.keepAlive()) : undefined
  const stopSimulatorSweep = jobs.every("simulator-claims", 60_000, () => simulators.sweep(), { needs: [simulatorHeld] })
  let service: ControlService | undefined
  const deviceAccess = config.deviceTrust?.access ?? new DeviceAccess(environment.userRoot)
  const transfers = new TransferStore(join(environment.userRoot, "transfers"))
  const remoteHost = new RemoteControlHost(sessions.remote(() => service, () => deviceAccess.elsewhere()), () => "This device", {
    store: transfers, access: deviceAccess, wakePeer: config.wakePeer,
    ...(config.deviceTrust && {
      trust: config.deviceTrust.trust,
      mcp: config.deviceMcp,
      operations: new DeviceOperations(join(environment.userRoot, "devices", "operations.sqlite"), config.deviceAnswers?.()),
    }),
  })
  return {
    remoteHost,
    deviceAccess,
    transfers,
    desktop,
    appshots,
    driver,
    browser,
    previews,
    elementPicks,
    sessions,
    simulatorSetup,
    simulators,
    simulatorTools,
    devServerUrl: () => activeDevServerUrl,
    /** An agent is using the desk browser, which holds a profile host up (`DeskBrowser.busy`). */
    deskBrowsing: () => deskBrowser.busy(),
    grantDriver,
    wantNative,
    revokeDriver,
    ensureLocalControl,
    driverStatus: () => driverVersions.status(driverExecutable()),
    driverConnections: async () => ({ ...driver.status(), host: process.pid, workers: await sessions.processes() }),
    // The driver's updater replaces the app bundle and stops running daemons,
    // so the embedded driver is restarted from the new binary afterwards. Tasks
    // mid-session receive a fresh driver session on their next call.
    async updateDriver() {
      const found = driverExecutable()
      if (!found) throw new Error("CUA Driver is not installed")
      await driverVersions.update(found)
      cua.stop()
      await ensureLocalControl().catch(() => null)
      return driverVersions.status(driverExecutable())
    },
    computerPermissions: readComputerPermissions,
    desktopGrants,
    async startService(authorize, devices) {
      service = await startControlService(browser, authorize, previews, devices, nativePointers, nativeDrives)
      return service
    },
    stop() {
      remoteHost.close()
      elementPicks.close()
      void sessions.close()
      void appshots.close()
      void driver.close()
      cua.stop()
      agentViews.close()
      desktop.close()
      service?.close()
      stopDevRendererWatch?.()
      devRendererGeneration += 1
      removeDeskBrowserRegistration?.()
      removeDeskBrowserRegistration = undefined
      deskBrowser.close()
      void previewFrames?.stop()
      machineVideo?.close()
      machineBrowser?.close()
      unsubscribe?.()
      simulatorSetup.stop()
      stopSimulatorSweep()
      stopKeepingAlive?.()
      return simulators.close()
    },
  }
}

/** Browser and computer use, the previews of what agents drive, and Mako.app's grants. */
export function declareControlMethods(methods: MethodTable, control: Control, appRoot: string, executable: string): void {
  const { appshots, browser, previews, desktop } = control
  methods.handle("mako:computer-permissions", () => control.computerPermissions())
  // Another of the person's devices: a desktop's call through the account, or the account's own for one of its cloud
  // Threads (`accountCall`, `@mako/protocol/device-control`), never a phone's, a browser's or a machine's directly;
  // refused while the person's switch here is off; a Thread below full access acts only once the person here allows
  // the call (`RemoteControlHost.run`, `DeviceTrustHost.approve`).
  methods.handle("mako:control-remote", (caller: RemoteCaller, command: JsonObject) => {
    const client = hostClient()
    const cloud = accountCall(client)
    if (!cloud && !client.startsWith(`${GATEWAY_CLIENT}desktop:`)) throw new Error("Only a Thread on another of your devices, or one in the cloud through your account, controls this one this way.")
    if (!cloud && !control.remoteHost.verifiesDevices) throw new Error("This computer cannot verify the calling device.")
    const via = cloud ? `cloud:${cloud}` : client.slice(GATEWAY_CLIENT.length)
    return control.remoteHost.run(via, RemoteCallerSchema.parse(caller), command, AbortSignal.timeout(REMOTE_CONTROL_MS))
  })
  methods.handle("mako:device-mcp", (act: DeviceMcpAct) => {
    if (hostClient().startsWith(GATEWAY_CLIENT)) throw new Error("Only this device’s own windows manage its MCP shares.")
    return control.remoteHost.mcp.settings(DeviceMcpActSchema.parse(act))
  })
  methods.handle("mako:device-access", () => control.deviceAccess.view())
  methods.handle("mako:device-access-set", async (elsewhere: boolean) => {
    // The person's own switch: never a call from another device or the cloud.
    if (hostClient().startsWith(GATEWAY_CLIENT)) throw new Error("Only this device's own windows turn its access on or off.")
    await control.deviceAccess.set(elsewhere)
    return control.deviceAccess.view()
  })
  declareSimulatorMethods(methods, control.simulatorSetup, control.simulators)
  methods.handle("mako:control-preview-source", async (conversationId: string, sourceId?: string) => {
    if (sourceId && !previews.isCurrent(conversationId, sourceId)) return null
    const target = previews.nativeWindow(conversationId)
    if (!target) return null
    const source = await appshots.source(target)
    if (sourceId && !previews.isCurrent(conversationId, sourceId)) return null
    const current = previews.nativeWindow(conversationId)
    return current?.pid === target.pid && current.windowId === target.windowId ? source : null
  })
  methods.handle("mako:appshot-windows", () => appshots.windows(true))
  methods.handle("mako:appshot-capture", (target: AppshotTarget) => appshots.capture(target))
  methods.handle("mako:appshot-front", (request: AppshotFrontRequest) => appshots.frontWindow(request.exclude, request.front))
  methods.handle(
    "mako:control-preview",
    async (conversationId: string, watching: boolean, watcher: string, box?: { width: number; height: number }, after?: string, paints?: string) => {
      // A viewer that names the frame it holds waits here for the next one, instead of a control-activity event per frame.
      if (watching && after !== undefined) await previews.next(conversationId, watcher, after)
      const preview = await previews.look(conversationId, watching, watcher, hostClient(), box, after !== undefined, paints)
      if (!watching || !preview) return null
      const sized = await previews.sized(preview, box)
      // A resize can finish after the source was retired. Return the current envelope and its own pixels together.
      return sized.activity.sourceId && !previews.isCurrent(conversationId, sized.activity.sourceId)
        ? previews.read(conversationId, watching, watcher, hostClient(), box)
        : sized
    }
  )
  // Whether the conversation's preview shows the desk page `page` now and may stream it: the desktop that made the
  // page captures it for its window only on this word (`client-main.ts`), and stops once a read no longer names it.
  methods.handle("mako:control-preview-page", (conversationId: string, page: string, sourceId?: string) =>
    (!sourceId || previews.isCurrent(conversationId, sourceId)) && previews.page(conversationId) === page)
  // A desktop reads these from the frame server itself (`PreviewFrames`); nothing else may read them.
  methods.handle("mako:control-preview-frame", (stream: string, key: string, after: number): never => {
    const named = /^[\w-]{8,64}$/.test(stream) && /^[\w-]{16,64}$/.test(key) && Number.isInteger(after)
    throw new Error(named ? localWords("A preview's frames are read from the host's frame server by Mako's desktop app on this Mac") : "Not a read of a preview's frames")
  })
  methods.handle("mako:control-preview-viewers", (conversationId: string) => previews.viewers(conversationId, hostClient()))
  methods.handle("mako:browser-control-status", () => browser.refresh())
  methods.handle("mako:browser-control-prefer", (preferred: string | null) => browser.prefer(preferred))
  methods.handle("mako:browser-extension-setup", () => prepareBrowserExtension(appRoot, executable))
  methods.handle("mako:browser-control-connect", async (name: string) => {
    await browser.connect(name)
    return browser.status()
  })
  methods.handle("mako:browser-control-disconnect", async (name: string) => {
    await browser.disconnect(name)
    return browser.status()
  })
  methods.handle("mako:computer-permissions-request", async () => {
    // A Linux desktop's grant is the host's to make, in the person's own session, and only here: on their action.
    const linux = linuxDesktop()
    if (linux) {
      await grantDesktopPermissions(linux, control.desktopGrants)
      return control.computerPermissions()
    }
    if (!desktop.answers("computer-permissions-request")) throw new Error(localWords("Open Mako's desktop app on this Mac to grant computer permissions."))
    return desktop.ask("computer-permissions-request", {})
  })
  methods.handle("mako:computer-permissions-revoke", async () => {
    await revokeDesktopPermissions(linuxDesktop(), control.desktopGrants)
    return control.computerPermissions()
  })
  methods.handle("mako:computer-driver", () => control.driverStatus())
  methods.handle("mako:computer-driver-connections", () => control.driverConnections())
  methods.handle("mako:computer-driver-update", () => control.updateDriver())
  declareElementPickMethods(methods, control.elementPicks)
}
export { PromptUploads } from "./prompt-uploads.js"

export type { Capacity as TransferCapacity } from "./device-transfer-receive.js"
export { MoveFiles, sendMoveFiles } from "./move-transfer.js"
