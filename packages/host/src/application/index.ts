import { WindowShutdown } from "./window-shutdown.js"
import { ApplicationLifecycle } from "./lifecycle.js"
import type { Admission } from "../base/admission.js"
import {
  LifecycleCommandSchema,
  type LifecycleCommand,
  type LifecycleAction,
  type LifecycleBackground,
  type LifecycleWork,
  type UpdateBuildFrom,
} from "../contracts/app-lifecycle.js"
import type { Updates } from "./updates.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import { hostClient } from "../base/host-client.js"
import type { MethodTable } from "../base/methods.js"
import type { CrashReports } from "../base/crash.js"
import type { WakeWatch } from "../base/wake.js"
import type { HostJobs, JobDemand } from "../base/host-jobs.js"
import { hostLog } from "../base/host-log.js"

export { Updates, type DesktopUpdater } from "./updates.js"
export { packagedDistribution } from "./distribution.js"
export { declarePlaceUpdateMethods } from "./place-update.js"
export { openLinuxHostUpdates, type LinuxHostUpdates } from "./linux-host-updates.js"
export { DeviceFollow, type FollowMachines } from "./device-follow.js"
export { declareTraceMethods, TraceService, type TraceAccountDevice, type TraceDependencies } from "./trace-methods.js"
export { MAKO_BUNDLE_ID, type MAKO_GRANT_SERVICES, desktopLaunchEnvironment, hostReplacementPending, localInstallTarget } from "./local-update-installer.js"

/** The live conversations, as a quit, restart or install waits for and stops them. */
interface LiveWork {
  lifecycleWork(): LifecycleWork[]
  /** Conversations whose turn is over and whose harness still runs processes: what the action would stop beside turns. */
  lifecycleBackground(): LifecycleBackground[]
  /** Ends these conversations, or all of them, so the host can leave. */
  closeForExit(ids?: string[]): Promise<void>
  /** Whether Mako's exit now would cut this conversation's running turn and the next start go on with it by itself. */
  continuesAfterExit(id: string): boolean
  /** Continues the turns an exit cut short, as a starting host does: here, after an install that didn't happen. */
  continueRestarted(): void
}

/** Queued replies to native sessions; none starts once the host is stopping. */
export interface NativeQueue {
  lifecycleWork(): LifecycleWork[]
  pauseQueued(): void
}

/** Headless native runs, each stopped by its id and the token it was started with. */
export interface NativeRuns {
  lifecycleWork(): LifecycleWork[]
  abort(path: string, token: string): void
}

interface ApplicationDependencies {
  live: LiveWork
  native: NativeQueue
  nativeRuns: NativeRuns
  /** Closed while the lifecycle stops the host's agents. */
  admission: Admission
  updates: Updates
  /** To every reader, or only to `client`'s. */
  emit(event: HostEvent, client?: string): void
  /** The clients with a desk window open, each of which saves its drafts and acknowledges before the host stops. */
  windows(): string[]
  /** Calls `left` when an older desk (`windows`) ends its last stream; returns what stops the calls. */
  olderLeft(left: (client: string) => void): () => void
  /** Calls `started` each time a window opens a stream or a desk boots; returns what stops the calls. */
  windowStarted(started: (client: string) => void): () => void
  /** Stops this host for a client's quit, restart or update, once its work allows. */
  finish(action: LifecycleAction, install?: () => void): void
  wake: WakeWatch
  /**
   * The Mac is going to sleep (`suspend`) or shutting down, as the desktop app hears it: said to the cloud while it can be.
   * Answers once what this Mac does as it goes is done: a shutdown's handoff, its hold at most (`machineLeaving`).
   */
  leaving(source: "suspend" | "shutdown"): Promise<void>
  jobs: HostJobs
  /** On while any client is subscribed to events; the lifecycle is published only to subscribers. */
  subscribed: JobDemand
  crashes: CrashReports
  /** The process's log, which Settings → Diagnostics reveals. */
  logPath: string
}

export type Application = ReturnType<typeof declareApplicationMethods>

/** The host's own lifecycle, its updates and its crashes. */
export function declareApplicationMethods(methods: MethodTable, dependencies: ApplicationDependencies) {
  const { updates } = dependencies
  const shutdown = new WindowShutdown()
  const work = (): LifecycleWork[] => [
    ...dependencies.live.lifecycleWork(),
    ...dependencies.nativeRuns.lifecycleWork(),
    ...dependencies.native.lifecycleWork(),
    ...(updates.building
      ? [
          {
            id: "local-build",
            token: "local-build",
            title: "Preparing your update",
            provider: "",
            cwd: "",
            status: "finishing" as const,
            stoppable: false,
          },
        ]
      : []),
  ]
  const closeClients = async (action: LifecycleAction) => {
    // An older desk that ends its stream can't answer: its going is its word, so it never holds the quit to the deadline.
    // A listed window that starts listening while the quit waits hears the request again: one whose stream dropped or
    // the host let go before it read the request, or whose desk was still loading or reloaded and boots now. Without
    // it, the window never answers and the quit fails at the deadline.
    let asked: string | undefined
    const windows = new Set(dependencies.windows())
    const stops = [
      dependencies.olderLeft((client) => { if (asked) shutdown.acknowledge(asked, client) }),
      dependencies.windowStarted((client) => {
        if (asked && windows.has(client)) dependencies.emit({ type: "app-shutdown", requestId: asked, action }, client)
      }),
    ]
    try {
      await shutdown.request([...windows], (requestId) => {
        asked = requestId
        dependencies.emit({ type: "app-shutdown", requestId, action })
      })
    } finally {
      for (const stop of stops) stop()
    }
    if (dependencies.windows().some((client) => !windows.has(client)))
      throw new Error(
        "Another Mako window opened during shutdown. Nothing was installed. Review the open windows and try again."
      )
  }
  const waiting = dependencies.jobs.demand("an operation waits for work to finish")
  const background = () => dependencies.live.lifecycleBackground()
  const lifecycle = new ApplicationLifecycle({
    work,
    background,
    log: (message, fields) => hostLog("lifecycle", message, fields),
    ready(action) {
      if (action === "install") updates.assertReady()
    },
    async stop(reviewed) {
      dependencies.native.pauseQueued()
      for (const item of reviewed)
        if (item.id.startsWith("native:"))
          dependencies.nativeRuns.abort(item.id.slice(7), item.token)
      await dependencies.live.closeForExit(
        reviewed.filter((item) => !item.id.includes(":")).map((item) => item.id)
      )
      const deadline = Date.now() + 30_000
      while (work().length && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 100))
    },
    async apply(action) {
      const installer =
        action === "install" ? await updates.prepareInstall() : null
      try {
        await dependencies.live.closeForExit()
        await closeClients(action)
      } catch (error) {
        installer?.cancel()
        throw error
      }
      dependencies.finish(action, installer?.install)
    },
    changed: (state) => {
      waiting.set(state.operation.kind === "waiting")
      dependencies.emit({ type: "application-lifecycle", lifecycle: state })
    },
  })
  dependencies.admission.follow(() => lifecycle.blocked)
  // An automatic update installs through the same wait as Install once agents finish, so it never stops a turn; past its
  // safe point it hands running turns to the next start instead, as Stop agents and install does.
  updates.useLifecycle({
    // Its own build is work an install waits for, but not the person's: a turn during it is. A process an agent left
    // running (a dev server) holds it too: nobody is there to say it may stop, and an install would end it unasked.
    working: () => work().some((item) => item.id !== "local-build") || background().length > 0,
    pending: () => {
      const kind = lifecycle.snapshot().operation.kind
      return kind !== "idle" && kind !== "error"
    },
    install: async () => {
      const state = await lifecycle.command({ kind: "wait", action: "install" })
      if (state.operation.kind !== "error") return {}
      // The failure is the automatic update's to retry and the log's to keep, never a notice left for the person.
      await lifecycle.command({ kind: "cancel" })
      return { failed: state.operation.message }
    },
    // Only live conversations whose running turn the next start continues by itself: a headless run, a queued reply, a
    // workspace operation, a permission waiting on the person or a Thread whose person turned continuing off holds it.
    handsOff: () => {
      const items = work()
      // Its safe point cuts turns the next start continues; nothing continues a stopped dev server.
      if (background().length) return null
      if (items.some((item) => item.id.includes(":") || !item.stoppable || item.status !== "running" || !dependencies.live.continuesAfterExit(item.id))) return null
      return items.length
    },
    installHandingOff: async () => {
      const reviewed = lifecycle.snapshot()
      const state = await lifecycle.command({ kind: "stop", action: "install", revision: reviewed.revision })
      if (state.operation.kind !== "error") return {}
      await lifecycle.command({ kind: "cancel" })
      // Its turns were paused for an install that didn't happen: they go on here, as the next start would have.
      dependencies.live.continueRestarted()
      return { failed: state.operation.message }
    },
  })
  methods.handle("mako:lifecycle-state", () => lifecycle.snapshot())
  methods.handle("mako:lifecycle-command", (command: LifecycleCommand) =>
    lifecycle.command(LifecycleCommandSchema.parse(command))
  )
  methods.handle("mako:shutdown-ack", (requestId: string) => {
    if (!shutdown.acknowledge(requestId, hostClient()))
      throw new Error("The shutdown request is no longer active.")
  })
  methods.handle("mako:installation-state", () => updates.installation())
  methods.handle("mako:select-update-source", (path: string) => {
    if (
      lifecycle.snapshot().operation.kind !== "idle" &&
      lifecycle.snapshot().operation.kind !== "error"
    )
      throw new Error(
        "Cancel the pending operation before changing update sources."
      )
    return updates.selectSource(path)
  })
  methods.handle("mako:check-update-source", (force: boolean) => updates.checkSource(force))
  const operationPending = () =>
    lifecycle.snapshot().operation.kind !== "idle" &&
    lifecycle.snapshot().operation.kind !== "error"
  methods.handle("mako:build-update", (from?: UpdateBuildFrom) => {
    if (operationPending())
      throw new Error(
        "Cancel the pending operation before starting another build."
      )
    updates.build(from)
  })
  methods.handle("mako:set-update-automatic", (on: boolean) => updates.setAutomatic(on))
  // Older clients can still ask to remeasure a build. New builds never have a pending measurement.
  methods.handle("mako:measure-update-again", () => {
    throw new Error("No update is waiting to have its performance measured again.")
  })
  methods.handle("mako:update-state", () => updates.state())
  methods.handle("mako:check-updates", () => updates.check())
  methods.handle("mako:install-update", () => lifecycle.command({ kind: "wait", action: "install" }))
  methods.handle("mako:relaunch", () => lifecycle.command({ kind: "wait", action: "restart" }))
  /** The desktop app heard the Mac resume or the screen unlock. */
  methods.handle("mako:machine-woke", (source: "resume" | "unlock-screen") => {
    dependencies.wake.notify(source)
  })
  /** The desktop app heard the Mac start to sleep or shut down; a shutdown waits for the answer, its hold at most. */
  methods.handle("mako:machine-leaving", (source: "suspend" | "shutdown") => dependencies.leaving(source))
  const { crashes } = dependencies
  methods.handle("mako:crashes", () => crashes.list())
  methods.handle("mako:crashes-dir", () => crashes.directory)
  methods.handle("mako:host-log-path", () => dependencies.logPath)
  methods.handle("mako:clear-crashes", () => crashes.clear())
  methods.handle("mako:report-crash", (kind: "renderer-error" | "renderer-rejection", payload: { message: string; stack?: string; source?: string }) => {
    const error = new Error(payload.message)
    error.stack = payload.stack
    crashes.record(kind, error, payload.source)
  })
  const stopTicking = dependencies.jobs.every("publish the lifecycle and apply a waiting operation", 1000, () => lifecycle.tick(), {
    needs: [dependencies.subscribed, waiting],
  })
  return {
    lifecycle,
    dispose() {
      stopTicking()
      return updates.stop()
    },
  }
}
