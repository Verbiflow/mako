import type { Git } from "@mako/git"
import { join } from "node:path"
import type { UpdateBuildFrom, UpdateInstallation } from "../contracts/app-lifecycle.js"
import { LocalUpdates } from "./local-updates.js"
import type { Writers } from "./local-update-source.js"
import { prepareLocalInstall } from "./local-update-install.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { UpdateState } from "../contracts/automations-usage-updates.js"
import { packagedDistribution } from "./distribution.js"
import type { HostEnvironment } from "../base/host-environment.js"
import { hostWarn } from "../base/host-log.js"
import { onMac } from "../base/platform.js"
import { readFile } from "node:fs/promises"
import { harnessBuildsFromSource, type HarnessBuilds } from "../contracts/harness-builds.js"
import { errorMessage } from "../base/error-message.js"
import type { LinuxHostUpdates } from "./linux-host-updates.js"

/**
 * Updates, as the host shows them to every window and installs them once its
 * work has stopped.
 *
 *   * **A signed app updates itself through the desktop app**
 *     (`desktop-updates-electron.ts`). Squirrel replaces the bundle when the
 *     app that asked quits, and the host runs as Node from inside that bundle,
 *     so the updater is the desktop's. It tells the host where it is on
 *     `/desktop`; with no desktop open, updates read "unsupported".
 *   * **A locally signed install builds its update from a checkout** here
 *     (`local-updates.ts`), and an installer the host starts replaces the app
 *     once the host has left.
 *   * **A Linux machine whose host a launcher runs updates itself**
 *     (`linux-host-updates.ts`): from the rolling host-linux release, or the
 *     build the Mac that set it up laid out beside it; the launcher starts
 *     the new build once the host has left.
 */

/** The desktop's updater, as the host reaches it (`desktop-channel.ts`). */
export interface DesktopUpdater {
  /** Where it is; nothing while no desktop with an updater is attached. */
  state(): UpdateState | undefined
  check(): Promise<UpdateState>
  /** The desktop quits into the installer once it has answered. */
  install(): Promise<void>
}

const UNAVAILABLE = "Building updates is available in locally signed macOS installations."

export interface UpdatesOptions {
  environment: HostEnvironment
  git: Git
  emit(event: HostEvent): void
  desktop: DesktopUpdater
  /** Who changed each uncommitted file of the source checkout, from the change journal. */
  writers?: Writers
  /**
   * Puts the next release's harness builds in place beside this one's (`PinnedBuilds.prefetch`), so an update
   * installs with them ready: the app and its harnesses switch together (`docs/pinned-harness-builds.md`).
   */
  prefetch?(next: HarnessBuilds): Promise<void>
  /** A Linux machine's own updater, where a launcher runs its host from a layout (`openLinuxHostUpdates`). */
  linux?: LinuxHostUpdates
}

/** Where a release's harness builds are named, at its tag: a downloaded update's are read from there. */
const RELEASE_BUILDS = "https://raw.githubusercontent.com/Verbiflow/mako/v{version}/packages/host/src/harnesses/harness-builds.ts"
/** How long an install waits for the next release's harness builds still downloading, before it goes without them. */
const PREFETCH_WAIT_MS = 5 * 60_000
/** How long a look on a Linux machine is waited for before its caller hears how it stands. */
const LINUX_ANSWER_MS = 15_000

export class Updates {
  private readonly environment: HostEnvironment
  private readonly git: Git
  private readonly emit: (event: HostEvent) => void
  private readonly desktop: DesktopUpdater
  /** A locally signed install's builder, once `start` has made it. */
  private local: LocalUpdates | null = null

  private readonly writers: Writers | undefined
  private readonly prefetch: UpdatesOptions["prefetch"]
  /** The ready update the next release's harness builds were fetched for, and that fetch. */
  private prefetched: { key: string; done: Promise<void> } | null = null
  private readonly linux: LinuxHostUpdates | undefined

  constructor({ environment, git, emit, desktop, writers, prefetch, linux }: UpdatesOptions) {
    this.linux = linux
    this.environment = environment
    this.git = git
    this.emit = emit
    this.desktop = desktop
    this.writers = writers
    this.prefetch = prefetch
  }

  /**
   * Once an update is ready, its release's harness builds are fetched (once per update): a local build's from the
   * checkout it was built from, a downloaded one's from its release's tag. A release that names none (one before
   * Mako kept its own builds) has nothing to fetch. Nothing here fails the update: a build not fetched now is
   * downloaded at the new release's first start.
   */
  private fetchNextBuilds(): void {
    if (!this.prefetch) return
    const local = this.local?.builtFrom()
    const desktop = this.desktop.state()
    const available = desktop?.status === "ready" ? desktop.available : undefined
    const linux = this.linux?.state()
    const key = local ? `local ${local.build}` : available ? `release ${available}` : linux?.status === "ready" ? `linux ${linux.available ?? ""}` : null
    if (!key || this.prefetched?.key === key) return
    const read = async (): Promise<HarnessBuilds | null> => {
      if (!local && !available && this.linux) return this.linux.nextHarnessBuilds()
      if (local) return harnessBuildsFromSource(await readFile(join(local.folder, "packages/host/src/harnesses/harness-builds.ts"), "utf8"))
      const response = await fetch(RELEASE_BUILDS.replace("{version}", encodeURIComponent(available ?? "")), { signal: AbortSignal.timeout(60_000) })
      if (response.status === 404) return null
      if (!response.ok) throw new Error(`its release's harness builds answered ${response.status}`)
      return harnessBuildsFromSource(await response.text())
    }
    const prefetch = this.prefetch
    const done = read().then((next) => next ? prefetch(next) : undefined).catch((error: Error) => {
      hostWarn("updates", "the next release's harness builds weren't fetched; it downloads them at its first start", { update: key, error: errorMessage({ error }) })
    })
    this.prefetched = { key, done }
  }

  /** A locally signed install reads where its last build got to and is ready to build the next. */
  start(): void {
    const identity = this.environment.build.makoLocalSigningIdentity
    if (!this.environment.packaged || !onMac() || packagedDistribution(this.environment.appRoot) !== "local" || !identity) return
    const local = new LocalUpdates(this.git, join(this.environment.dataRoot, "updates"), identity, () => this.installationChanged(), this.environment.build.makoBuild ?? null, this.writers ? { writers: this.writers } : {})
    this.local = local
    void local.load().then(() => {
      this.installationChanged()
      // Where the checkout stands, from what it last fetched; Settings › Maintenance fetches when it opens.
      void local.check({ fetch: false }).catch((error: Error) => hostWarn("updates", "the source checkout couldn't be read", { reason: error.message }))
    }).catch((error: Error) => {
      hostWarn("updates", "the saved update state couldn't be read", { reason: error.message })
      this.emit({ type: "notice", level: "error", message: "Mako lost track of where it builds updates from.", action: { label: "Choose the checkout", does: "open-updates" } })
    })
  }

  installation(): UpdateInstallation {
    const distribution = this.environment.packaged ? packagedDistribution(this.environment.appRoot) : "development"
    return { distribution, build: this.environment.build.makoBuild ?? null, ...this.local?.snapshot() ?? { source: null, local: { kind: "idle" }, checkout: null, reading: false, installed: null } }
  }

  /** Read the source checkout against its upstream, fetching unless a fetch answered within the last minute; `force` fetches regardless. */
  async checkSource(force: boolean): Promise<UpdateInstallation> {
    if (!this.local) throw new Error(UNAVAILABLE)
    await this.local.check({ fetch: true, force })
    return this.installation()
  }

  async selectSource(path: string): Promise<UpdateInstallation> {
    if (!this.local) throw new Error(UNAVAILABLE)
    await this.local.select(path)
    return this.installation()
  }

  build(from?: UpdateBuildFrom): void {
    if (!this.local) throw new Error(UNAVAILABLE)
    this.local.start(from)
  }

  /** Measure a built update's performance again, after a Mac too busy to measure it. */
  measureAgain(): void {
    if (!this.local) throw new Error(UNAVAILABLE)
    this.local.measureAgain()
  }

  /** The private build copies no build used for `idleMs` (`LocalUpdates.pruneIdleCopies`); none without local updates. */
  pruneIdleCopies(idleMs: number): Promise<{ removed: string[]; freedBytes: number; kept: number }> {
    return this.local ? this.local.pruneIdleCopies(idleMs) : Promise.resolve({ removed: [], freedBytes: 0, kept: 0 })
  }

  /** While an install or restart is pending, a quiet Mac doesn't take the update back to measure it. */
  holdMeasuring(held: boolean): void {
    this.local?.hold(held)
  }

  state(): UpdateState {
    return this.desktop.state() ?? this.linux?.state() ?? { status: "unsupported", version: this.environment.version }
  }

  get building(): boolean {
    return this.local?.building ?? false
  }

  assertReady(): void {
    if (!this.local?.ready && this.state().status !== "ready") throw new Error("Prepare and verify an update before installing it.")
  }

  async prepareInstall() {
    this.assertReady()
    // The next release's harness builds land before the app does, unless they take too long.
    this.fetchNextBuilds()
    const waiting = this.prefetched?.done
    if (waiting) await Promise.race([waiting, new Promise((resolve) => setTimeout(resolve, PREFETCH_WAIT_MS).unref())])
    if (this.local) return prepareLocalInstall(await this.local.prepared(), join(this.environment.dataRoot, "updates/install-result.json"))
    if (this.state().status !== "ready") throw new Error("The downloaded update is no longer available.")
    const linux = this.linux
    // The swap is made before the host leaves, so one that can't be made fails the install and the host stays; a
    // window that keeps the host from leaving puts it back.
    if (!this.desktop.state() && linux) return { install: () => {}, cancel: linux.swap() }
    const desktop = this.desktop
    return {
      install: () => {
        void desktop.install().catch((error: Error) => hostWarn("updates", "the desktop didn't confirm the install", { reason: error.message }))
      },
      cancel: () => {},
    }
  }

  /** The desktop's updater moved, or the desktop that had one left. */
  desktopChanged(): void {
    this.fetchNextBuilds()
    this.emit({ type: "update", update: this.state() })
  }

  /** Look for an update now, through the desktop or a Linux machine's own updater; without either, updates don't apply here. */
  check(): Promise<UpdateState> {
    if (this.desktop.state()) return this.desktop.check()
    const linux = this.linux
    if (!linux) return Promise.resolve(this.state())
    // A download takes minutes: the caller hears how it stands by then, and asks again.
    return Promise.race([linux.check(), new Promise<UpdateState>((resolve) => setTimeout(() => resolve(linux.state()), LINUX_ANSWER_MS).unref())])
  }

  private installationChanged(): void {
    this.fetchNextBuilds()
    this.emit({ type: "installation", installation: this.installation() })
  }
}
