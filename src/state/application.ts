import { createHook, createStore } from "@/state/store"
import { getMako, hasBridge } from "@/lib/bridge"
import { assertDraftsSaved } from "@/lib/draft-persistence"
import { handOff } from "@/state/handoff"
import { prefsStore, setPref } from "@/state/prefs"
import { backgroundKeys, type LifecycleAction, type LifecycleCommand, type LifecycleState, type UpdateBuildFrom, type UpdateInstallation } from "@mako/host/contracts/app-lifecycle"
import { openSettings } from "@/lib/open-settings"
import { toast } from "sonner"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { shortRevision } from "@mako/host/contracts/update-source-text"

export const applicationStore = createStore<{
  lifecycle: LifecycleState | null
  installation: UpdateInstallation | null
  dialog: LifecycleAction | null
  busy: boolean
  error: string | null
}>({
  lifecycle: null,
  installation: null,
  dialog: null,
  busy: false,
  error: null,
})
export const useApplication = createHook(applicationStore)

/** The automatic install a window last said, shared by every window of this desk so it's said once. */
const SAID_INSTALL = "mako:auto-update-said"
/** The stopping host's request this window is answering, or has answered. */
let answering: string | undefined

/**
 * Mako installed its own update, perhaps pausing agents' turns at a safe point for the new build to continue
 * (`AutoUpdateState.installed`): one quiet line says so once, in the first window that hears it, and leaves by itself.
 */
export function sayAutomaticInstall(installation: UpdateInstallation | null): void {
  const installed = installation?.auto?.installed
  if (!installed) return
  const key = `${installed.revision}@${installed.at}`
  const storage = globalThis.localStorage
  if (!storage || storage.getItem(SAID_INSTALL) === key) return
  storage.setItem(SAID_INSTALL, key)
  toast.success(`Mako updated itself to ${shortRevision(installed.revision)}`, {
    id: SAID_INSTALL,
    duration: ACTION_TOAST_MS,
    ...installed.handedOff > 0 && { description: `${installed.handedOff === 1 ? "The turn that was working went" : `The ${installed.handedOff} turns that were working went`} on after it.` },
  })
}

/** A Mac's desktop, where Quit can leave Mako in the menu bar (`electron/menu-bar.ts`). */
export function hasMenuBar(): boolean {
  return hasBridge() && (globalThis.navigator?.platform ?? "").startsWith("Mac")
}

/**
 * Leaves as the person chose for Quit (Settings › General, "When I quit"): the windows close and Mako stays in the menu
 * bar with its agents, or, chosen to quit completely, the host stops too. With no work left, quitting completely is
 * the lifecycle's own quit, which saves every window's draft and ends the host; work the person chose to keep running
 * always closes to the menu bar.
 */
async function leave(keepAgents: boolean): Promise<void> {
  assertDraftsSaved()
  if (!keepAgents && endsHost("quit")) await command(waitFor("quit"))
  else await getMako().quitClient()
}

/** Whether the action ends the host, and with it every process an agent left running: Quit does only when set to quit completely. */
function endsHost(action: LifecycleAction): boolean {
  return action !== "quit" || (hasMenuBar() && prefsStore.get().whenQuit === "quit")
}

/**
 * Wait for turns to finish, then go ahead. The background processes the sheet showed (`LifecycleState.background`) are
 * the person's go-ahead to stop them: they read "will stop" before choosing. One started since isn't, and holds it.
 */
function waitFor(action: LifecycleAction): LifecycleCommand {
  const stops = backgroundKeys(applicationStore.get().lifecycle?.background ?? [])
  return { kind: "wait", action, ...(stops.length && { stops }) }
}

/** How long the quit sheet shows every Thread in the cloud before it closes. */
const HANDED_OFF_PAUSE_MS = 700

async function perform(run: () => Promise<void>): Promise<void> {
  if (applicationStore.get().busy) return
  applicationStore.set({ busy: true, error: null })
  try {
    await run()
  } catch (error) {
    applicationStore.set({
      error:
        error instanceof Error
          ? error.message
          : "Mako could not complete this action. Try again.",
    })
  } finally {
    applicationStore.set({ busy: false })
  }
}

async function command(input: LifecycleCommand): Promise<void> {
  const lifecycle = await getMako().lifecycleCommand(input)
  applicationStore.set({ lifecycle })
  if (lifecycle.operation.kind === "error")
    applicationStore.set({ error: lifecycle.operation.message })
  else applicationStore.set({ dialog: null })
}

export const application = {
  checkoutUpdate(action: "state" | "build" | "switch") {
    return getMako().checkoutUpdate(action)
  },
  async load() {
    if (!hasBridge()) return
    try {
      const [lifecycle, installation] = await Promise.all([
        getMako().lifecycleState(),
        getMako().installationState(),
      ])
      applicationStore.set({ lifecycle, installation })
      sayAutomaticInstall(installation)
    } catch (error) {
      applicationStore.set({
        error:
          error instanceof Error
            ? error.message
            : "Application status is unavailable.",
      })
    }
  },
  openUpdates() {
    openSettings("updates")
  },
  request(action: LifecycleAction): Promise<void> {
    return perform(async () => {
      const lifecycle = await getMako()
        .lifecycleState()
        .catch((error) => {
          applicationStore.set({ dialog: action })
          throw error
        })
      applicationStore.set({ lifecycle })
      if (
        lifecycle.work.length ||
        // A dev server an agent left running would stop: the sheet says which, and the person goes ahead from it.
        (lifecycle.background?.length && endsHost(action)) ||
        lifecycle.operation.kind === "stopping" ||
        lifecycle.operation.kind === "applying"
      ) {
        const remembered = action === "quit" && lifecycle.operation.kind === "idle" ? prefsStore.get().quitWithAgents : "ask"
        if (remembered === "keep") {
          await leave(true)
          return
        }
        applicationStore.set({ dialog: action })
        if (action === "quit") {
          handOff.reset()
          void handOff.loadCandidates().then(() => {
            if (remembered === "hand-off") void application.handOffAndQuit()
          })
        }
        return
      }
      try {
        if (action === "quit") {
          await leave(false)
          applicationStore.set({ dialog: null })
        } else await command(waitFor(action))
      } catch (error) {
        applicationStore.set({ dialog: action })
        throw error
      }
    })
  },
  dismiss() {
    if (!applicationStore.get().busy)
      applicationStore.set({ dialog: null, error: null })
  },
  keepRunning(remember = false): Promise<void> {
    if (remember) setPref("quitWithAgents", "keep")
    return perform(async () => {
      await leave(true)
      applicationStore.set({ dialog: null })
    })
  },
  /**
   * Hands every agent at work that can go to the cloud, then quits once each Thread has settled: every one in the
   * cloud, it closes the window as Keep running does; any that stayed here keep the sheet open, saying why, with the
   * other choices for what stayed. `remember`: quit this way from now on.
   */
  handOffAndQuit(remember = false): Promise<void> {
    if (remember) setPref("quitWithAgents", "hand-off")
    return perform(async () => {
      const results = await handOff.all()
      // Gone from here once this Mac let go (`released`): its host starts each in the cloud after the window closes.
      const stayed = results.filter((result) => result.outcome.kind !== "moved" && result.outcome.kind !== "released")
      const lifecycle = await getMako().lifecycleState().catch(() => applicationStore.get().lifecycle)
      applicationStore.set({ lifecycle })
      if (stayed.length || (lifecycle?.work.length ?? 0) > 0) return
      // Long enough to read that each went, short enough not to wait on it.
      await new Promise((resolve) => setTimeout(resolve, HANDED_OFF_PAUSE_MS))
      // The host starts each released Thread in the cloud once the window closes, so it stays: the menu bar's.
      await leave(true)
      applicationStore.set({ dialog: null })
      handOff.reset()
    })
  },
  wait(action: LifecycleAction): Promise<void> {
    return perform(() => command(waitFor(action)))
  },
  stop(action: LifecycleAction, revision: string): Promise<void> {
    return perform(() => command({ kind: "stop", action, revision }))
  },
  cancel(): Promise<void> {
    return perform(() => command({ kind: "cancel" }))
  },
  selectSource(): Promise<void> {
    return perform(async () => {
      const path = await getMako().pickFolder()
      if (path)
        applicationStore.set({
          installation: await getMako().selectUpdateSource(path),
        })
    })
  },
  /**
   * Where the source checkout stands against its upstream, fetched first.
   * Opening Updates asks without `force`, so a fetch within the last minute
   * answers; Check again forces one. The host publishes the reading as it
   * starts and ends, so nothing waits on it here and other actions stay open.
   */
  async checkSource(force = false): Promise<void> {
    try {
      applicationStore.set({ installation: await getMako().checkUpdateSource(force) })
    } catch (error) {
      applicationStore.set({ error: error instanceof Error ? error.message : "Mako couldn't read the source checkout." })
    }
  },
  /** Build the update from `from`, or from what the source's reading recommends. */
  build(from?: UpdateBuildFrom): Promise<void> {
    application.openUpdates()
    return perform(async () => {
      await getMako().buildUpdate(from)
      applicationStore.set({
        installation: await getMako().installationState(),
      })
    })
  },
  /** Settings › Maintenance's switch: build the upstream and install it once agents are quiet, by itself. */
  setAutomatic(on: boolean): Promise<void> {
    return perform(async () => {
      applicationStore.set({ installation: await getMako().setUpdateAutomatic(on) })
    })
  },
  /** Retry: measure a built update's performance again, after a Mac too busy to measure it. */
  measureAgain(): Promise<void> {
    return perform(async () => {
      await getMako().measureUpdateAgain()
      applicationStore.set({
        installation: await getMako().installationState(),
      })
    })
  },
  async shutdown(requestId: string): Promise<void> {
    // A stopping host asks again when this window boots or reopens its stream, so it may hear one request twice.
    if (answering === requestId) return
    answering = requestId
    try {
      assertDraftsSaved()
      await getMako().acknowledgeShutdown(requestId)
      await getMako().quitClient()
    } catch (error) {
      answering = undefined
      applicationStore.set({
        dialog: "quit",
        busy: false,
        error:
          error instanceof Error
            ? error.message
            : "This window could not close safely.",
      })
    }
  },
}
