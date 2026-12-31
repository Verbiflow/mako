import { createHash, randomUUID } from "node:crypto"
import { createReadStream, createWriteStream, existsSync, readdirSync, lstatSync } from "node:fs"
import { chmod, mkdir, readFile, rename, rm, rmdir, stat, utimes, writeFile } from "node:fs/promises"
import { delimiter, dirname, join, relative, sep } from "node:path"
import { Readable, Transform } from "node:stream"
import type { ReadableStream as WebReadableStream } from "node:stream/web"
import { pipeline } from "node:stream/promises"
import { createBrotliDecompress } from "node:zlib"
import { z } from "zod"
import { hostCommand } from "../base/host-command.js"
import { nodePlatform } from "../base/platform.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { buildTarget, type BuildTarget, type HarnessBuilds, type PinnedArtifact } from "../contracts/harness-builds.js"
import type { HarnessUpdateInfo, HarnessUpdates } from "../contracts/harness-updates.js"
import { BuildFileSchema, changeBuild, directory, holdBuild, verifiedBuild } from "./build-access.js"
import { HARNESS_BUILDS } from "./harness-builds.js"

/**
 * Mako's own copies of the harnesses it runs (`docs/pinned-harness-builds.md`): one build of each per Mako release,
 * named with its sha256 in `harness-builds.ts`, downloaded into `<root>/<harness>/<version>/` and run from there on the
 * Mac and on a cloud machine alike. The person's own installs are never run, updated or changed.
 *
 * A host names its folder in `MAKO_HARNESS_BUILDS`, which every worker and child inherits; each harness's resolver
 * reads it (`pinnedExecutable`) and puts Mako's copy after only an explicit path setting. A process that isn't a
 * host (a script, a test) has no folder, and its resolvers look where they always did.
 */

/** The environment variable naming the folder of Mako's copies. `none` turns them off (a test that wants the person's install). */
export const HARNESS_BUILDS_VARIABLE = "MAKO_HARNESS_BUILDS"

/**
 * Where a release's build of a harness is published, which `scripts/pin-harness-builds.ts` asks of each harness to
 * write the manifest; a host never asks it. The script downloads every archive and records its sha256 and size.
 */
export interface PinnedBuildSource {
  /** `version`'s build for `target`, or null where the vendor builds none. `sha256`, where the vendor publishes it, is checked against the download. */
  artifact(version: string, target: BuildTarget, signal: AbortSignal): Promise<(Omit<PinnedArtifact, "sha256" | "size"> & { sha256?: string }) | null>
  /**
   * What every launch of Mako's copy sets, so it never updates itself or anything the person installed: each
   * vendor's switch for its own updater. Set on the Mac and in the cloud alike.
   */
  environment?: Record<string, string>
}

const NpmVersionSchema = z.lazy(() => z.object({ dist: z.object({ tarball: z.url(), integrity: z.string().optional() }) }))

/** npm's tarball of `name@version`, as the registry names it: what a per-platform package is fetched from. */
export async function npmTarball(name: string, version: string, signal: AbortSignal): Promise<{ url: string; integrity?: string }> {
  const response = await fetch(`https://registry.npmjs.org/${name.replaceAll("/", "%2f")}/${encodeURIComponent(version)}`, { signal })
  if (!response.ok) throw new Error(`npm has no ${name}@${version} (${response.status})`)
  const { dist } = NpmVersionSchema.parse(await response.json())
  return { url: dist.tarball, ...dist.integrity && { integrity: dist.integrity } }
}

/** The folder of Mako's copies this process reads, or none outside a host. */
export function pinnedBuildsRoot(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const named = env[HARNESS_BUILDS_VARIABLE]
  return named && named !== "none" ? named : undefined
}

/** `harness`'s build for this machine in the manifest, or none: Mako pins none here, or none of it. */
export function pinnedArtifact(harness: string, manifest: HarnessBuilds = HARNESS_BUILDS, target = buildTarget(nodePlatform(), process.arch)): { version: string; artifact: PinnedArtifact } | undefined {
  const build = manifest.builds[harness]
  const artifact = target ? build?.targets[target] : undefined
  return build && artifact ? { version: build.version, artifact } : undefined
}

/**
 * The executable of Mako's copy of `harness` in place here: a path; `null` in a host whose copy isn't in place yet
 * (so the harness isn't installed); `undefined` where Mako runs no copy of it (outside a host, or no build for this
 * machine), and the harness's resolver looks where it always did.
 */
export function pinnedExecutable(harness: string, env: NodeJS.ProcessEnv = process.env): string | null | undefined {
  const root = pinnedBuildsRoot(env)
  const pinned = root ? pinnedArtifact(harness) : undefined
  if (!root || !pinned) return undefined
  if (removed(root, harness)) return null
  const executable = join(root, harness, pinned.version, pinned.artifact.executable)
  return existsSync(join(root, harness, pinned.version, BUILD_FILE)) && existsSync(executable) ? executable : null
}

/** Whether `path` is one of Mako's copies, in this process's folder. */
export function isPinnedBuild(path: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const root = pinnedBuildsRoot(env)
  return root !== undefined && (path === root || path.startsWith(root + sep))
}

/** Written last into a build's folder, before it's renamed into place: what it is and what it runs. */
const BUILD_FILE = "build.json"
/** Touched at every launch of a build, so a host can tell a copy no Mako here has run for a while. */
const USED_FILE = "used"
/** How long a copy of a version no manifest here names is kept after its last launch. */
const UNUSED_MS = 14 * 24 * 60 * 60_000
/** How long one archive's download may take. */
const DOWNLOAD_MS = 15 * 60_000

export type PinnedProgress = { harness: string; version: string; received: number; size: number }

function removed(root: string, harness: string): boolean {
  return Boolean(lstatSync(join(root, harness, ".removed"), { throwIfNoEntry: false }))
}

type PinnedBuildsOptions = {
  /** Only the device host’s standard shared download root permits removal. */
  deviceDownloads?: boolean
  /** The folder of Mako's copies: `<user root>/harness-builds`. */
  root: string
  /** This release's manifest. */
  manifest?: HarnessBuilds
  target?: BuildTarget
  /** Each download's progress, as bytes arrive. */
  progress?(progress: PinnedProgress): void
  /** Downloads, injectable for tests. */
  fetch?: typeof fetch
}

/** A build in place: its folder and executable. */
type PlacedBuild = { harness: string; version: string; folder: string; executable: string }

/**
 * Mako's copies in one folder: put in place from the manifest, checked by sha256, kept while a manifest here names
 * them or a host ran them lately.
 */
export class PinnedBuilds {
  readonly root: string
  readonly #manifest: HarnessBuilds
  readonly #target: BuildTarget | undefined
  readonly #options: PinnedBuildsOptions
  readonly #installs = new Map<string, Promise<PlacedBuild>>()
  readonly #received = new Map<string, PinnedProgress>()

  constructor(options: PinnedBuildsOptions) {
    this.root = options.root
    this.#manifest = options.manifest ?? HARNESS_BUILDS
    this.#target = options.target ?? buildTarget(nodePlatform(), process.arch)
    this.#options = options
  }

  /** The harnesses this release pins a build of for this machine. */
  harnesses(): string[] {
    return Object.keys(this.#manifest.builds).filter((harness) => this.#pinned(harness) !== undefined)
  }

  /** The version this release runs of `harness`, where it pins one for this machine. */
  version(harness: string): string | undefined {
    return this.#pinned(harness)?.version
  }

  /** What an install of `harness` downloads: its version and size, for the words that offer it. */
  offer(harness: string): { version: string; size: number } | undefined {
    const pinned = this.#pinned(harness)
    return pinned && { version: pinned.version, size: pinned.artifact.size }
  }

  /** `harness`'s copy of this release, when it's in place. */
  placed(harness: string, manifest = this.#manifest): PlacedBuild | undefined {
    const pinned = pinnedArtifact(harness, manifest, this.#target)
    if (!pinned || this.removed(harness)) return undefined
    const folder = join(this.root, harness, pinned.version)
    const executable = join(folder, pinned.artifact.executable)
    return existsSync(join(folder, BUILD_FILE)) && existsSync(executable) ? { harness, version: pinned.version, folder, executable } : undefined
  }

  removed(harness: string): boolean {
    return /^[a-z0-9_-]+$/i.test(harness) && removed(this.root, harness)
  }

  hold(harness: string): (() => void) | undefined {
    if (this.#options.deviceDownloads && this.version(harness)) return holdBuild(this.root, harness)
    return undefined
  }

  removable(harness: string, binary: string): boolean {
    const pinned = this.#pinned(harness)
    return Boolean(this.#options.deviceDownloads && pinned && this.#target && this.placed(harness)?.executable === binary &&
      verifiedBuild(this.root, harness, pinned.version, { target: this.#target, artifact: pinned.artifact }))
  }

  async remove(harness: string, binary: string): Promise<void> {
    if (!this.removable(harness, binary)) throw new Error("Check the installation again before removing it.")
    await changeBuild(this.root, harness, true, async () => {
      const placed = this.placed(harness)
      if (!placed || !this.removable(harness, binary)) throw new Error("The installation changed. Check it again.")
      const parent = dirname(placed.folder)
      const marker = join(parent, ".removed")
      const trash = join(parent, `.discard-${randomUUID()}`)
      // Commit the opt-out before making the executable disappear. A crash at either step
      // leaves the download disabled until a successful, explicit reinstall.
      await mkdir(marker)
      try {
        await rename(placed.folder, trash)
      } catch (error) {
        await rmdir(marker)
        throw error
      }
      await rm(trash, { recursive: true, force: true }).catch(() => {
        hostWarn("harness-builds", "removed download awaits cleanup", { harness })
      })
    })
  }

  /** The download in flight for `harness`, as bytes received of its size. */
  progress(harness: string): PinnedProgress | undefined {
    return this.#received.get(harness)
  }

  /** Whether a download of `harness` is under way. */
  installing(harness: string): boolean {
    return [...this.#installs.keys()].some((key) => key.startsWith(`${harness}\n`))
  }

  /** Whether this folder holds any copy of `harness`, of any version: Mako ran it here before. */
  kept(harness: string): boolean {
    try {
      return readdirSafe(join(this.root, harness)).some((name) => !name.startsWith(".") && existsSync(join(this.root, harness, name, BUILD_FILE)))
    } catch {
      return false
    }
  }

  /**
   * Puts `harness`'s build in place, from `manifest` (this release's, or the next one's for a prefetch), unless it's
   * there already. Concurrent asks share one download.
   */
  install(harness: string, manifest: HarnessBuilds = this.#manifest, reinstall = false): Promise<PlacedBuild> {
    const pinned = pinnedArtifact(harness, manifest, this.#target)
    if (!pinned || !/^[a-z0-9][a-z0-9.+_-]*$/i.test(pinned.version)) return Promise.reject(new Error(`Mako pins no build of ${harness} for this machine`))
    if (this.removed(harness) && !reinstall) return Promise.reject(new Error("Reinstall this agent in Settings to use it on this device."))
    const placed = this.placed(harness, manifest)
    if (placed) return Promise.resolve(placed)
    const key = `${harness}\n${pinned.version}`
    let installing = this.#installs.get(key)
    if (!installing) {
      installing = changeBuild(this.root, harness, false, async () => {
        const disabled = this.removed(harness)
        if (disabled && (!reinstall || !this.#options.deviceDownloads)) throw new Error("Reinstall this agent in Settings first.")
        const folder = join(this.root, harness, pinned.version)
        if (lstatSync(folder, { throwIfNoEntry: false })) {
          if (!this.#target || !verifiedBuild(this.root, harness, pinned.version, { target: this.#target, artifact: pinned.artifact }))
            throw new Error("The download folder contains an unknown installation. Check the folder before retrying.")
        } else await this.#download(harness, pinned.version, pinned.artifact)
        if (disabled) await rmdir(join(this.root, harness, ".removed"))
        const build = this.placed(harness, manifest)
        if (!build) throw new Error("The download could not be found. Try again.")
        return build
      }).finally(() => {
        this.#installs.delete(key)
        this.#received.delete(harness)
      })
      this.#installs.set(key, installing)
    }
    return installing
  }

  /** Once a download of this release's `harness` under way has ended; at once when none is. */
  async settled(harness: string): Promise<void> {
    const version = this.version(harness)
    const installing = version === undefined ? undefined : this.#installs.get(`${harness}\n${version}`)
    await installing?.catch(() => undefined)
  }

  /**
   * `env` for a launch of `harness`: its vendor's updater off (`PinnedBuildSource.environment`), and Mako's copy
   * first on its `PATH`, so a launch that names the command (`codex exec`, `grok agent`) runs it. A start (`starting`)
   * waits for a download of it under way rather than find nothing.
   */
  async launch(harness: string, env: NodeJS.ProcessEnv, starting: boolean, environment: Record<string, string> = {}): Promise<NodeJS.ProcessEnv> {
    if (this.version(harness) === undefined) return env
    if (starting) await this.settled(harness)
    const placed = this.placed(harness)
    if (!placed) return { ...env, ...environment }
    if (starting) this.touch(harness)
    const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH"
    return { ...env, ...environment, [key]: [dirname(placed.executable), env[key]].filter(Boolean).join(delimiter) }
  }

  /** Marks `harness`'s copy as run now, so it's kept (`collect`). */
  touch(harness: string): void {
    const placed = this.placed(harness)
    if (!placed) return
    const file = join(placed.folder, USED_FILE)
    const now = new Date()
    void utimes(file, now, now).catch(() => writeFile(file, "")).catch(() => undefined)
  }

  /**
   * The next release's builds of every harness Mako keeps a copy of here, put in place beside this release's, so an
   * update installs with its harnesses ready. Each failure is the caller's to weigh; nothing here retries.
   */
  async prefetch(next: HarnessBuilds): Promise<{ placed: string[]; failed: Record<string, string> }> {
    const placed: string[] = []
    const failed: Record<string, string> = {}
    for (const harness of Object.keys(next.builds)) {
      if (this.removed(harness) || !this.kept(harness) || !pinnedArtifact(harness, next, this.#target)) continue
      try {
        const build = await this.install(harness, next)
        placed.push(`${harness} ${build.version}`)
      } catch (error) {
        failed[harness] = errorMessage({ error })
      }
    }
    hostLog("harness-builds", "the next release's harness builds were fetched", { placed: placed.join(", ") || null, failed: Object.keys(failed).join(", ") || null })
    return { placed, failed }
  }

  /**
   * Removes copies of versions `keep` doesn't name that no host here launched for two weeks, and what a download that
   * died left. This release's copies always stay.
   */
  async collect(keep: readonly HarnessBuilds[] = [], now = Date.now()): Promise<string[]> {
    const removed: string[] = []
    const named = new Set([this.#manifest, ...keep].flatMap((manifest) => Object.entries(manifest.builds).map(([harness, build]) => `${harness}/${build.version}`)))
    for (const harness of readdirSafe(this.root)) {
      if (!this.#manifest.builds[harness] || !directory(join(this.root, harness))) continue
      for (const version of readdirSafe(join(this.root, harness))) {
        const folder = join(this.root, harness, version)
        const partial = /^\.partial-[0-9a-f]{8}$/.test(version)
        const discarded = /^\.discard-[0-9a-f-]{36}$/.test(version)
        if (named.has(`${harness}/${version}`) || !directory(folder)) continue
        if (!partial && !discarded && !verifiedBuild(this.root, harness, version)) continue
        const last = await stat(join(folder, partial ? "." : USED_FILE)).then((info) => info.mtimeMs, () => stat(join(folder, BUILD_FILE)).then((info) => info.mtimeMs, () => 0))
        if (!discarded && now - last < (partial ? 24 * 60 * 60_000 : UNUSED_MS)) continue
        await changeBuild(this.root, harness, true, async () => {
          if (!directory(folder)) return
          if (!partial && !discarded && (!verifiedBuild(this.root, harness, version) || (await stat(join(folder, USED_FILE))).mtimeMs !== last)) return
          await rm(folder, { recursive: true, force: true })
          removed.push(`${harness}/${version}`)
        }).catch(() => undefined)
      }
    }
    if (removed.length) hostLog("harness-builds", "copies no Mako here runs any more were removed", { removed: removed.join(", ") })
    return removed
  }

  #pinned(harness: string) {
    return pinnedArtifact(harness, this.#manifest, this.#target)
  }

  async #download(harness: string, version: string, artifact: PinnedArtifact): Promise<void> {
    const began = performance.now()
    const folder = join(this.root, harness, version)
    const partial = join(this.root, harness, `.partial-${randomUUID().slice(0, 8)}`)
    await mkdir(partial, { recursive: true })
    try {
      const file = join(partial, artifact.archive === "file" ? artifact.executable : "archive")
      await mkdir(dirname(file), { recursive: true })
      const tried: string[] = []
      let fetched = false
      for (const url of [artifact.url, ...(artifact.mirror ? [artifact.mirror] : [])]) {
        const failure = await this.#fetchInto(harness, version, url, file, artifact).then(() => undefined, (error: Error) => errorMessage({ error }))
        if (failure === undefined) {
          fetched = true
          break
        }
        tried.push(`${new URL(url).host}: ${failure}`)
      }
      if (!fetched) throw new Error(`Mako's ${harness} ${version} couldn't be downloaded (${tried.join("; ")})`)
      if (artifact.archive !== "file") {
        await hostCommand("tar", [artifact.archive === "zip" ? "-xf" : "-xzf", file, "-C", partial], { timeout: 5 * 60_000 })
        await rm(file, { force: true })
      }
      if (artifact.brotli) {
        await pipeline(createReadStream(join(partial, artifact.brotli)), createBrotliDecompress(), createWriteStream(join(partial, artifact.executable)))
        await rm(join(partial, artifact.brotli), { force: true })
      }
      const executable = join(partial, artifact.executable)
      if (!existsSync(executable)) throw new Error(`Mako's ${harness} ${version} has no ${artifact.executable}`)
      await chmod(executable, 0o755)
      const ms = Math.round(performance.now() - began)
      await writeFile(join(partial, BUILD_FILE), `${JSON.stringify({ harness, version, target: this.#target ?? "", sha256: artifact.sha256, executable: artifact.executable, installedAt: Date.now(), ms } satisfies z.infer<typeof BuildFileSchema>)}\n`)
      await writeFile(join(partial, USED_FILE), "")
      await rename(partial, folder)
      hostLog("harness-builds", "a harness build is in place", { harness, version, ms, bytes: artifact.size })
    } catch (error) {
      await rm(partial, { recursive: true, force: true }).catch(() => undefined)
      hostWarn("harness-builds", "a harness build couldn't be put in place", { harness, version, error: errorMessage({ error }) })
      throw error
    }
  }

  /** `url`'s bytes into `file`, hashed as they're written: any other bytes than the pinned ones fail and are removed. */
  async #fetchInto(harness: string, version: string, url: string, file: string, artifact: PinnedArtifact): Promise<void> {
    const response = await (this.#options.fetch ?? fetch)(url, { signal: AbortSignal.timeout(DOWNLOAD_MS) })
    if (!response.ok || !response.body) throw new Error(`answered ${response.status}`)
    const hash = createHash("sha256")
    let received = 0
    let reported = 0
    const report = (bytes: number) => {
      const progress = { harness, version, received: bytes, size: artifact.size }
      this.#received.set(harness, progress)
      this.#options.progress?.(progress)
    }
    report(0)
    const counting = new Transform({
      transform: (chunk: Buffer, _encoding, done) => {
        hash.update(chunk)
        received += chunk.length
        // A report per percent, not per chunk.
        if (received - reported >= artifact.size / 100) {
          reported = received
          report(received)
        }
        done(null, chunk)
      },
    })
    try {
      // SAFETY: a fetch Response's body is Node's web ReadableStream of bytes; only the DOM typings tell them apart.
      await pipeline(Readable.fromWeb(response.body as WebReadableStream<Uint8Array>), counting, createWriteStream(file))
      const sha256 = hash.digest("hex")
      if (sha256 !== artifact.sha256) throw new Error(`served other bytes than the pinned ones (sha256 ${sha256})`)
      report(received)
    } catch (error) {
      await rm(file, { force: true })
      throw error
    }
  }
}

function readdirSafe(folder: string): string[] {
  try {
    return directory(folder) ? readdirSync(folder) : []
  } catch {
    return []
  }
}


/** The copies in `root` as a list of `harness version`, for a log or a proof. */
export async function placedBuilds(root: string): Promise<string[]> {
  const found: string[] = []
  for (const harness of readdirSafe(root)) {
    for (const version of readdirSafe(join(root, harness))) {
      const text = await readFile(join(root, harness, version, BUILD_FILE), "utf8").catch(() => undefined)
      const parsed = text === undefined ? undefined : BuildFileSchema.safeParse(JSON.parse(text)).data
      if (parsed) found.push(`${harness} ${parsed.version} ${relative(root, join(root, harness, version, parsed.executable))}`)
    }
  }
  return found
}

/** What `fetchOwnCopies` reads and runs: the harnesses' readings (`RuntimeUpdates`). */
interface OwnCopyReadings {
  refresh(): Promise<HarnessUpdates>
  install(provider: string): Promise<HarnessUpdateInfo>
}

/**
 * Mako's copy of each harness the person already uses, put in place one at a time: one whose row has no build yet
 * (none bundled, no explicit path) while theirs is installed beside it, or Mako kept an older copy here. Then copies
 * no Mako here runs any more go (`collect`). A harness nobody uses waits for its Install.
 */
export async function fetchOwnCopies(builds: PinnedBuilds, readings: OwnCopyReadings): Promise<void> {
  const updates = await readings.refresh()
  for (const harness of builds.harnesses()) {
    const row = updates[harness]
    if (builds.removed(harness) || !row || row.binary || row.phase === "installing" || !row.install) continue
    const theirs = Object.values(updates).some((info) => info.provider === harness && info.theirs && info.binary)
    if (!theirs && !builds.kept(harness)) continue
    // A start that needed the copy may have begun its install first (`RuntimeUpdates.ready`): that one puts it in place.
    const after = await readings.install(harness).catch((error: Error) => {
      hostWarn("harness-builds", "Mako's copy of a harness the person uses wasn't asked for", { harness, error: errorMessage({ error }) })
      return undefined
    })
    if (after?.result?.outcome === "failed") hostWarn("harness-builds", "Mako's copy of a harness the person uses wasn't put in place; its Install offers it again", { harness, error: after.result.message ?? null })
  }
  await builds.collect()
}
