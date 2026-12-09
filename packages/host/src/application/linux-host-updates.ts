import { createHash } from "node:crypto"
import { createWriteStream, existsSync, readdirSync, realpathSync } from "node:fs"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Readable, Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import type { ReadableStream as WebReadableStream } from "node:stream/web"
import { errorMessage } from "../base/error-message.js"
import { hostCommand } from "../base/host-command.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import {
  buildLabel,
  buildNodeVersion,
  dropLink,
  dropTrial,
  layoutPath,
  linked,
  pointLink,
  readStamp,
  readTrial,
  writeTrial,
  readFollows,
  HOST_LAUNCHER_ENV,
  HOST_ROOT_ENV,
  type HostFollows,
} from "../base/linux-host-layout.js"
import type { UpdateState } from "../contracts/automations-usage-updates.js"
import { harnessBuildsFromSource, type HarnessBuilds } from "../contracts/harness-builds.js"
import { z } from "zod"
import { onLinux } from "../base/platform.js"
import { HOST_LINUX_RELEASE_URL, HostLinuxArchSchema, HostLinuxManifestSchema, type HostLinuxArch, type HostLinuxDownload, type HostLinuxManifest } from "../contracts/host-linux-release.js"

/**
 * Mako's update on a Linux machine whose host a launcher runs (`linux-launch.ts`, `base/linux-host-layout.ts`), as
 * `Updates` shows and installs it (docs/linux-device.md, "How it stays current"):
 *
 * - **follows `release`** (a machine joined by hand, the device container): reads the rolling host-linux release's
 *   manifest every few hours and when asked, downloads the build for this machine and the Node it names, checks each
 *   by its sha256, unpacks it beside the running one and stages it; then asks for the install once no turn runs.
 * - **follows `mac`** (set up from a Mac over SSH): never reads the release. The Mac lays its own build out beside the
 *   running one (`staged`, machine setup's install step) and asks for the update (`mako-host update`): the same
 *   install once no turn runs.
 *
 * The install swaps `current` to the staged build and leaves; the launcher starts the new build, on trial until it
 * has started (`start`), else back to the one before.
 */

export type LinuxUpdatesMode = "auto" | "ask"

export interface LinuxHostUpdatesOptions {
  root: string
  follows: HostFollows
  /** The running build's install root. */
  appRoot: string
  /** `auto`: looked for every few hours and installed once idle; `ask`: only when asked (`MAKO_HOST_UPDATES=ask`). */
  mode: LinuxUpdatesMode
  /** The release's manifest. */
  release: string
  arch: HostLinuxArch
  /** This machine's glibc, which decides whether arm64's pointer-compressed Node runs here. */
  glibc?: string
  changed(state: UpdateState): void
  /** Asks the lifecycle to install once no turn runs (`wait`, `install`). */
  installWhenIdle(): Promise<void>
  fetch?: typeof fetch
}

/**
 * This machine's updater, where a launcher runs the host from a layout that says what it follows; none on a Mac, a
 * cloud machine, a host run from a checkout by hand, or where `MAKO_HOST_UPDATES=off`.
 */
export function openLinuxHostUpdates(
  appRoot: string,
  how: Pick<LinuxHostUpdatesOptions, "changed" | "installWhenIdle">,
  env: NodeJS.ProcessEnv = process.env
): LinuxHostUpdates | undefined {
  const root = env[HOST_ROOT_ENV]
  const arch = HostLinuxArchSchema.safeParse(process.arch).data
  if (!onLinux() || !env[HOST_LAUNCHER_ENV] || !root || !arch || env.MAKO_HOST_UPDATES === "off") return undefined
  const follows = readFollows(root, env)
  if (!follows) return undefined
  const glibc = GlibcReportSchema.safeParse(process.report.getReport()).data?.header?.glibcVersionRuntime
  return new LinuxHostUpdates({
    root,
    follows,
    appRoot,
    mode: env.MAKO_HOST_UPDATES === "ask" ? "ask" : "auto",
    release: env.MAKO_HOST_RELEASE_URL || HOST_LINUX_RELEASE_URL,
    arch,
    ...(glibc && { glibc }),
    ...how,
  })
}

/** Node's diagnostic report, as far as it says the glibc this process runs on. */
const GlibcReportSchema = z.lazy(() => z.object({ header: z.object({ glibcVersionRuntime: z.string().optional() }).optional() }))

/** How often a machine following the release looks, and by how much each machine's looks are spread. */
const CHECK_EVERY_MS = 4 * 60 * 60_000
const CHECK_SPREAD_MS = 60 * 60_000

export class LinuxHostUpdates {
  readonly #options: LinuxHostUpdatesOptions
  readonly #running: string
  #state: UpdateState
  /** The staged build's next harness builds, where they're known. */
  #next: HarnessBuilds | undefined
  #checking: Promise<UpdateState> | undefined

  constructor(options: LinuxHostUpdatesOptions) {
    this.#options = options
    this.#running = realpathSync(options.appRoot)
    this.#state = { status: "idle", version: this.#label(this.#running) }
  }

  #label(build: string): string {
    return buildLabel(build, this.#options.follows)
  }

  get follows(): HostFollows {
    return this.#options.follows
  }

  state(): UpdateState {
    return this.#state
  }

  /**
   * The running build has started: a swap on trial is proven, and builds nothing names any more go. Then, following
   * the release on `auto`, it's looked for now and then; a build staged before a restart is installed once idle.
   */
  start(every: (name: string, everyMs: number, run: () => Promise<void>, firstAfterMs: number) => void, random: () => number = Math.random): void {
    const { root } = this.#options
    const trial = readTrial(root)
    if (trial && trial.build === this.#running) {
      dropTrial(root)
      hostLog("updates", "the host's new build started", { build: this.#label(this.#running) })
    }
    void this.#prune().catch((error: Error) => hostWarn("updates", "old host builds weren't removed", { error: error.message }))
    if (this.#options.mode !== "auto") return
    const spread = Math.round(random() * CHECK_SPREAD_MS)
    const looked = async () => {
      await this.check()
    }
    if (this.#options.follows === "release") every("host-linux-release", CHECK_EVERY_MS + spread, looked, Number(process.env.MAKO_HOST_UPDATE_FIRST_MS) || 5 * 60_000 + spread / 4)
    // A build the Mac staged before this host started goes in once idle.
    else if (linked(root, "staged")) void looked()
  }

  /**
   * Looks for the update now, one look at a time; on `auto`, one that's ready installs once no turn runs, whoever
   * asked. A download goes on after the caller stops waiting: `state` says how it stands.
   */
  check(): Promise<UpdateState> {
    this.#checking ??= this.#look().then(async (state) => {
      if (state.status === "ready" && this.#options.mode === "auto") await this.#options.installWhenIdle().catch((error: Error) => hostWarn("updates", "the host's update couldn't wait for its turns to end", { error: error.message }))
      return state
    }).finally(() => {
      this.#checking = undefined
    })
    return this.#checking
  }

  /** The staged build's harness builds: the manifest's, or read from the build the Mac laid out. */
  async nextHarnessBuilds(): Promise<HarnessBuilds | null> {
    if (this.#next) return this.#next
    const staged = linked(this.#options.root, "staged")
    if (!staged) return null
    try {
      return harnessBuildsFromSource(await readFile(join(staged, "packages/host/dist/harnesses/harness-builds.js"), "utf8"))
    } catch {
      return null
    }
  }

  /**
   * The install, once no turn runs: `current` names the staged build, and the host leaves; the launcher starts it. The
   * build that ran is kept as `previous`, to go back to. Answers what puts it all back, for a host that doesn't leave.
   */
  swap(): () => void {
    const { root } = this.#options
    const staged = linked(root, "staged")
    if (!staged || staged === this.#running) throw new Error("The downloaded update is no longer available.")
    writeTrial(root, { build: staged, previous: this.#running, attempts: 0 })
    pointLink(root, "previous", this.#running)
    pointLink(root, "current", staged)
    dropLink(root, "staged")
    hostLog("updates", "the host's build is swapped; it starts again on it", { from: this.#label(this.#running), to: this.#label(staged) })
    return () => {
      pointLink(root, "staged", staged)
      pointLink(root, "current", this.#running)
      dropLink(root, "previous")
      dropTrial(root)
      hostWarn("updates", "the host stayed, so its build is swapped back", { build: this.#label(this.#running) })
    }
  }

  #set(state: Omit<UpdateState, "version">): UpdateState {
    this.#state = { ...state, version: this.#label(this.#running) }
    this.#options.changed(this.#state)
    return this.#state
  }

  async #look(): Promise<UpdateState> {
    try {
      return this.#options.follows === "mac" ? this.#lookStaged() : await this.#lookRelease()
    } catch (error) {
      hostWarn("updates", "the host's update didn't come", { error: errorMessage({ error }) })
      return this.#set({ status: "error", error: errorMessage({ error }) })
    }
  }

  /** A machine set up from a Mac: whatever the Mac laid out beside the running build. */
  #lookStaged(): UpdateState {
    const staged = linked(this.#options.root, "staged")
    if (!staged || staged === this.#running) {
      if (staged) dropLink(this.#options.root, "staged")
      return this.#set({ status: "current" })
    }
    return this.#set({ status: "ready", available: this.#label(staged) })
  }

  async #lookRelease(): Promise<UpdateState> {
    const { root, release, arch } = this.#options
    const fetching = this.#options.fetch ?? fetch
    this.#set({ status: "checking" })
    const response = await fetching(release, { signal: AbortSignal.timeout(60_000), headers: { accept: "application/json" } })
    if (!response.ok) throw new Error(`The host's release answered ${response.status}.`)
    const manifest = HostLinuxManifestSchema.parse(await response.json())
    const asset = manifest.assets[arch]
    if (!asset) throw new Error(`The host's release has no build for Linux ${arch}.`)
    const running = readStamp(this.#running)
    if (running?.id === manifest.id || (running && Date.parse(running.builtAt) >= Date.parse(manifest.builtAt))) {
      dropLink(root, "staged")
      this.#next = undefined
      return this.#set({ status: "current" })
    }
    const build = join(layoutPath(root, "builds"), manifest.id)
    if (!(existsSync(join(build, ".installed")) && readStamp(build)?.id === manifest.id)) await this.#download(manifest, asset, build)
    await this.#node(manifest)
    pointLink(root, "staged", build)
    this.#next = manifest.harnessBuilds
    hostLog("updates", "the host's update is ready; it installs once no turn runs", { from: this.#label(this.#running), to: manifest.version })
    return this.#set({ status: "ready", available: manifest.version })
  }

  /** The release's build for this machine, downloaded, checked by its sha256, and unpacked as `build`. */
  async #download(manifest: HostLinuxManifest, asset: HostLinuxDownload, build: string): Promise<void> {
    const downloads = layoutPath(this.#options.root, "downloads")
    await mkdir(downloads, { recursive: true })
    const file = join(downloads, `${manifest.id}.tar.gz`)
    await this.#fetchChecked(new URL(asset.url, this.#options.release), file, asset, (progress) => this.#set({ status: "downloading", available: manifest.version, progress }))
    const part = `${build}.part`
    await rm(part, { recursive: true, force: true })
    await mkdir(part, { recursive: true })
    await hostCommand("tar", ["-xzf", file, "-C", part, "--no-same-owner"])
    await rm(file, { force: true })
    if (readStamp(part)?.id !== manifest.id) throw new Error("The host's download isn't the build its release names.")
    if (!buildNodeVersion(part)) await writeFile(join(part, ".mako-node"), `${manifest.node.version}\n`)
    await writeFile(join(part, ".installed"), "")
    await rm(build, { recursive: true, force: true })
    await rename(part, build)
  }

  /** The Node the release names, where this machine has no copy: Node's build for it, checked by its sha256. */
  async #node(manifest: HostLinuxManifest): Promise<void> {
    const { version } = manifest.node
    const folder = join(layoutPath(this.#options.root, "node"), `v${version}`)
    if (process.versions.node === version || existsSync(join(folder, "bin", "node"))) return
    const compressed = manifest.node["arm64-pointer-compression"]
    const download = this.#options.arch === "x64"
      ? manifest.node.x64
      : compressed && glibcAtLeast(this.#options.glibc, compressed.glibc) ? compressed : manifest.node.arm64
    if (!download) throw new Error(`The host's release names no Node ${version} for Linux ${this.#options.arch}.`)
    await mkdir(layoutPath(this.#options.root, "downloads"), { recursive: true })
    const file = join(layoutPath(this.#options.root, "downloads"), `node-v${version}.tar.gz`)
    await this.#fetchChecked(new URL(download.url), file, download, () => {})
    const part = `${folder}.part`
    await rm(part, { recursive: true, force: true })
    await mkdir(part, { recursive: true })
    await hostCommand("tar", ["-xzf", file, "-C", part, "--strip-components=1", "--no-same-owner"])
    await rm(file, { force: true })
    await hostCommand(join(part, "bin", "node"), ["-e", "process.exit(0)"])
    await rename(part, folder)
  }

  async #fetchChecked(url: URL, file: string, expected: HostLinuxDownload, progress: (percent: number) => void): Promise<void> {
    const fetching = this.#options.fetch ?? fetch
    const response = await fetching(url, { signal: AbortSignal.timeout(30 * 60_000) })
    if (!response.ok || !response.body) throw new Error(`${url.pathname.split("/").at(-1) ?? "A download"} answered ${response.status}.`)
    const total = expected.size ?? (Number(response.headers.get("content-length")) || undefined)
    const hash = createHash("sha256")
    let received = 0
    let said = -1
    const counted = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        hash.update(chunk)
        received += chunk.length
        const percent = total ? Math.min(99, Math.floor((received / total) * 100)) : 0
        if (percent !== said) {
          said = percent
          progress(percent)
        }
        done(null, chunk)
      },
    })
    const part = `${file}.part`
    // SAFETY: a fetch Response's body is Node's web ReadableStream of bytes; only the DOM typings tell them apart.
    await pipeline(Readable.fromWeb(response.body as WebReadableStream<Uint8Array>), counted, createWriteStream(part))
    const sum = hash.digest("hex")
    if (sum !== expected.sha256 || (expected.size !== undefined && received !== expected.size)) {
      await rm(part, { force: true })
      throw new Error(`${url.pathname.split("/").at(-1) ?? "A download"} didn't match its sha256.`)
    }
    await rename(part, file)
  }

  /** Builds and Node versions nothing names any more: the running build, the staged one and the one before stay. */
  async #prune(): Promise<void> {
    const { root } = this.#options
    const kept = new Set([this.#running, linked(root, "current"), linked(root, "staged"), linked(root, "previous")].filter((each): each is string => !!each))
    const builds = layoutPath(root, "builds")
    for (const name of readdirSafe(builds)) {
      const folder = join(builds, name)
      if (!kept.has(folder) && !kept.has(realpathSafe(folder))) await rm(folder, { recursive: true, force: true })
    }
    const nodes = new Set([...kept].map(buildNodeVersion).filter(Boolean).map((version) => `v${version}`))
    for (const name of readdirSafe(layoutPath(root, "node"))) if (!nodes.has(name)) await rm(join(layoutPath(root, "node"), name), { recursive: true, force: true })
    await rm(layoutPath(root, "downloads"), { recursive: true, force: true })
  }
}

function readdirSafe(folder: string): string[] {
  try {
    return readdirSync(folder)
  } catch {
    return []
  }
}

function realpathSafe(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

function glibcAtLeast(version: string | undefined, needed: string): boolean {
  if (!version) return false
  const [major = 0, minor = 0] = version.split(".").map(Number)
  const [neededMajor = 0, neededMinor = 0] = needed.split(".").map(Number)
  return major > neededMajor || (major === neededMajor && minor >= neededMinor)
}
