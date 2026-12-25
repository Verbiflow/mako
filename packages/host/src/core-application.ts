import type { JsonValue } from "./contracts/json.js"
import { watch, type FSWatcher } from "node:fs"
import { join } from "node:path"
import { Admission } from "./base/admission.js"
import { hostLog, hostWarn } from "./base/host-log.js"
import { SyncAreas } from "./base/sync-areas.js"
import { syncdLogPath } from "@mako/sessions/process-log"
import { setUpBuild } from "./usage/index.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import { CloudHandOffs, machineLeaving, SessionPublisher, type Conversations } from "./conversations/index.js"
import { watchPluginChanges } from "./tools/index.js"
import { declareApplicationMethods, declarePlaceUpdateMethods, declareTraceMethods, DeviceFollow, Updates, type Application } from "./application/index.js"
import { devHostBuildDirectories } from "./base/dev-host-build.js"
import type { CoreShell, LateParts } from "./core-parts.js"
import type { CrashReports } from "./base/crash.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostMethods } from "./transport/index.js"
import type { WakeWatch } from "./base/wake.js"
import type { HostOwner } from "./create-host.js"
import type { HostConfig } from "./host-config.js"
import type { WatchedTrees } from "./workspaces/index.js"
import type { WebHost } from "./core-parts.js"
import type { placeLink } from "./conversations/index.js"
import type { DeviceTrustParts } from "./control/load.js"

/**
 * Answers "is the host I am talking to current?" without guessing: in dev,
 * the moment a rebuild of this host lands on disk, every window says so. The
 * renderer hot-reloads through Vite; the host cannot, and pretending
 * otherwise is how stale builds get debugged for an hour.
 */
function watchOwnBuild(directories: readonly string[], emit: (event: HostEvent) => void): FSWatcher[] {
  let told = false
  const rebuilt = (_change: string, file: string | null) => {
    if (told || !file?.endsWith(".js")) return
    told = true
    setTimeout(() => emit({ type: "notice", level: "info", message: "Mako's engine was rebuilt — run Restart Mako from the palette to load it." }), 500)
  }
  return directories.flatMap((directory) => {
    try {
      return [watch(directory, { recursive: true }, rebuilt)]
    } catch (error) {
      hostWarn("host", "own build not watched", { directory, error: error instanceof Error ? error.message : String(error) })
      return []
    }
  })
}

/** What the host's own surface reads: its lifecycle's work, its updates, its devices and its windows. */
interface ApplicationParts {
  methods: HostMethods
  owner: HostOwner
  late: LateParts
  devicesLink: ReturnType<typeof placeLink>
  deviceTrust: DeviceTrustParts | undefined
  syncAreas: SyncAreas
  shell: CoreShell
  live: Conversations["live"]
  native: Conversations["native"]
  runs: Conversations["runs"]
  admission: Admission
  appUpdates: Updates
  wake: WakeWatch
  cloudHandOffs: CloudHandOffs | undefined
  handOffUnavailable: () => Promise<string | undefined>
  emit: (event: HostEvent, client?: string) => void
  web: () => WebHost | undefined
  crashes: CrashReports
  config: HostConfig
  fixtureDesk: boolean
  environment: HostEnvironment
  opened: Conversations
  sessions: SessionPublisher
  watchBackend: ReturnType<WatchedTrees["over"]>
}

/**
 * The host as an application: its trace and lifecycle methods, the account's devices it brings along to its build,
 * updates asked from other places, the plugins folder followed for windows, and a development host's own build.
 */
export function openApplication({ methods, owner, late, devicesLink, deviceTrust, syncAreas, shell, live, native, runs, admission, appUpdates, wake, cloudHandOffs, handOffUnavailable, emit, web, crashes, config, fixtureDesk, environment, opened, sessions, watchBackend }: ApplicationParts) {
  // `mako-host trace` and Diagnostics: this device's logs, and those of the person's paired desktops that are online.
  const stopTracing = declareTraceMethods(methods, {
    logs: [{ path: owner.logPath, source: "host" }, { path: syncdLogPath(), source: "syncd" }],
    devices: async () => late.cloud?.devices?.(),
    call: (device, channel, args) => devicesLink.call({ kind: "device", device: device.id, name: device.name }, channel, args),
    trust: () => deviceTrust?.trust,
    areas: syncAreas,
  })
  shell.stopping.signal.addEventListener("abort", stopTracing, { once: true })
  const application: Application = declareApplicationMethods(methods, {
    live,
    native,
    nativeRuns: { lifecycleWork: () => runs.lifecycleWork(), abort: (path, token) => runs.abort(path, token) },
    admission,
    updates: appUpdates,
    wake,
    leaving: (source) => {
      hostLog("host", "leaving", { source })
      return machineLeaving(source, {
        handOffs: cloudHandOffs || undefined,
        flush: (by) => late.checkpoints?.flush(by),
        enabled: async () => cloudHandOffs ? (await cloudHandOffs.onSleep()) && !(await handOffUnavailable()) : false,
        quiet: (why) => late.cloud?.leaving?.(why),
      })
    },
    jobs: shell.jobs,
    subscribed: shell.subscribed,
    emit,
    windows: () => web()?.windows() ?? [],
    olderLeft: (left) => web()?.olderLeft(left) ?? (() => undefined),
    windowStarted: (started) => web()?.windowStarted(started) ?? (() => undefined),
    finish: (action, install) => {
      install?.()
      void owner.lifecycle.stop({ kind: "request", action })
    },
    crashes,
    logPath: owner.logPath,
  })
  late.lifecycle = application.lifecycle
  // The account's other devices brought along to this host's build by themselves (`DeviceFollow`): a machine this Mac
  // set up over SSH set up again, any other device asked for its update, as this host starts, as a device comes back
  // online, and on a half-hour backstop. Never on a cloud machine, whose image the cloud keeps.
  const callDevice = (device: string, channel: string, args: JsonValue[]) => devicesLink.call({ kind: "device", device, name: device }, channel, args)
  const setups = late.machineSetups
  const deviceFollow = config.machineAgentFd === undefined && !fixtureDesk
    ? new DeviceFollow({
        self: () => ({ version: environment.version, build: environment.build.makoBuild?.id }),
        devices: async () => {
          const cloud = late.cloud
          if (!cloud?.devices || (await cloud.cloudBlocked?.().catch(() => "signed-out" as const)) === "signed-out") return undefined
          return cloud.devices()
        },
        ...setups && {
          machines: {
            known: () => setups.machines(),
            build: () => setups.build(),
            running: (device) => setups.running(device),
            again: (device, name) => setups.again(device, name, true),
            settled: (id) => setups.settled(id),
            stop: (id) => void setups.stop(id),
          },
        },
        call: callDevice,
        file: join(environment.dataRoot, "device-follow.json"),
        // Windows read it while Settings › Devices or a place picker shows (`mako:device-follow`).
        changed: () => {},
        log: (message, fields) => hostLog("device-follow", message, fields),
      })
    : undefined
  if (deviceFollow) {
    late.deviceFollow = deviceFollow
    // The first tick sweeps every device: this host just started, maybe on a new build.
    shell.jobs.every("bring the account's other devices along", 60_000, () => deviceFollow.tick(), { firstAfterMs: 45_000 })
    late.cloud?.onThreadListings?.((heard) => {
      if (heard === "linked") return void deviceFollow.sweep()
      // A device back online (the account no longer holds it quiet) is looked at then, not at the next backstop.
      const back = heard !== "account-changed" && "event" in heard && heard.event.type === "device-quiet" && heard.event.since === null ? heard.event.deviceId : undefined
      if (back) void deviceFollow.sweep([back])
    })
  }
  // This device's update, asked from another of the person's devices; and another's, asked from here (the place picker).
  declarePlaceUpdateMethods(
    methods,
    {
      updates: appUpdates,
      lifecycle: application.lifecycle,
      self: { version: environment.version, build: environment.build.makoBuild?.id ?? setUpBuild(environment.appRoot), revision: environment.build.makoBuild?.revision, builtAt: environment.build.makoBuild?.builtAt },
      ...deviceFollow && { follow: () => deviceFollow.state() },
    },
    callDevice,
  )
  opened.share((event) => {
    sessions.event("event", event)
    if (!shell.closing()) web()?.conversationEvent(event)
  })

  // The plugins folder is followed for the windows, which are told when it changes: while one is subscribed, and not
  // otherwise, as a watch nobody hears kept the watcher's child alive on a host with no window and no project. A
  // window that subscribes after a while with none is told once, having heard nothing of what changed meanwhile.
  if (!fixtureDesk) {
    let plugins: ReturnType<typeof watchPluginChanges> | undefined
    let unheard = false
    const follow = (subscribed: boolean) => {
      if (subscribed && !plugins) {
        const watching = watchPluginChanges(environment.dataRoot, emit, (root, changed) =>
          watchBackend(root, [], { events: changed, dropped: changed, gone: changed, muted: (muted) => { if (!muted) changed() } }, { kind: "directory" }))
        plugins = watching
        void watching.ready.catch((error) => {
          if (!shell.closing()) hostWarn("plugins", "plugin changes could not be followed", { error: error instanceof Error ? error.message : String(error) })
        })
        if (unheard) emit({ type: "plugins-changed" })
        unheard = false
      } else if (!subscribed && plugins) {
        const ending = plugins
        plugins = undefined
        unheard = true
        void ending.close().catch(() => {})
      }
    }
    const unfollow = shell.subscribed.onChange(follow)
    follow(shell.subscribed.on)
    // Register before readiness: a stop during subscription still joins the late release.
    shell.stopping.register("plugin calls", () => {
      unfollow()
      return plugins?.close()
    })
  }
  const builds = config.development ? watchOwnBuild(devHostBuildDirectories(environment.appRoot), emit) : []
  return { application, builds }
}
