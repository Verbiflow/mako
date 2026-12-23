import { hostCommand } from "../base/host-command.js"
import { constants } from "node:fs"
import { physicalFiles } from "../base/physical-files.js"
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  stat,
  statfs,
  writeFile,
} from "node:fs/promises"
import { basename, dirname, join, relative } from "node:path"
import { stripVTControlCharacters } from "node:util"
import { z } from "zod"
import { createHash, randomUUID } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import {
  BuildIdentitySchema,
  CHANGE_TITLES,
  UpdateBuildFromSchema,
  type BuildIdentity,
  type BuildPhase,
  type LocalBuildState,
  type MissingDependencies,
  type RevisionChanges,
  type UnsurePerformance,
  type UpdateBuildFrom,
  type UpdateSource,
} from "../contracts/app-lifecycle.js"
import { describeRow, parseVerdicts } from "../contracts/performance-verdict.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { environmentForExecutable, resolveExecutable } from "../base/executable.js"
import { unregisterBundle as unregisterPreparedBundle } from "./local-update-installer.js"
import { changesSince, readUncommitted, readUpdateSource, type Writers } from "./local-update-source.js"
import { performanceEnvironment, UPDATE_CHECKS, updateEnvironment, updaterInherited } from "./local-update-checks.js"
import { describeFailure, failedInSleep, failureMessage, StepError, type FailureContext } from "./local-update-failures.js"
import { checkoutUpstream, seedDependencies, UPSTREAM_COPY } from "./upstream-copy.js"
import { runProcessGroup } from "./process-group.js"
import { AwakeClock } from "../base/awake-clock.js"
import { DependencyInstallError, installDependencies, missingDependencies, uninstalledPackages } from "./local-update-dependencies.js"
import type { Git } from "@mako/git"
import { localWords } from "@mako/protocol/computer-words"

const execute = hostCommand

/** How nice a build's steps run (`GroupRunOptions.niceness`): set for a build Mako makes by itself, so it yields to the person's work. */
const buildNiceness = new AsyncLocalStorage<number>()
/** The niceness of a build Mako makes by itself. */
export const AUTOMATIC_BUILD_NICENESS = 10

/** Host-side bundle cleanup uses the stop scope; the standalone installer supplies its own runner. */
export function unregisterBundle(app: string): Promise<void> {
  return unregisterPreparedBundle(app, (command, args) => hostCommand(command, args, { timeout: 30_000 }))
}
const localPackage = z.lazy(() => z.object({
  makoDistribution: z.literal("local"),
  makoLocalSigningIdentity: z.string().regex(/^[A-Fa-f0-9]{40}$/),
  makoBuild: BuildIdentitySchema,
}))
const sourcePackage = z.lazy(() => z.object({
  name: z.literal("mako"),
  scripts: z.object({
    "package:mac:local": z.string(),
    build: z.string(),
  }),
}))
const excluded = new Set([
  "node_modules",
  "ignore",
  "release",
  "dist",
  "dist-electron",
  "dist-browser-extension",
])

export async function verifyLocalCandidate(app: string, identity: string) {
  const metadata = localPackage.parse(
    JSON.parse(
      await readFile(
        join(app, "Contents/Resources/app.asar/package.json"),
        "utf8"
      )
    )
  )
  if (
    metadata.makoLocalSigningIdentity.toUpperCase() !== identity.toUpperCase()
  )
    throw new Error(
      "The update was signed with a different identity. Nothing was installed."
    )
  await execute(
    "codesign",
    [
      "--verify",
      "--deep",
      "--strict",
      "--test-requirement",
      `=identifier "dev.mako.app" and certificate leaf = H"${identity}"`,
      app,
    ],
    { timeout: 60_000, maxBuffer: 1024 * 1024 }
  )
  return metadata.makoBuild
}

/**
 * A packaged Mako.app measures about 0.8 GB; electron-builder writes it once
 * into the build's output.
 */
export const PACKAGED_APP_BYTES = 1e9
/**
 * Left free after a build. The build's compile output, test profiles and
 * swap need room too, and macOS itself misbehaves with less than a few GB.
 */
export const DISK_MARGIN_BYTES = 5e9

type DiskReader = (path: string) => Promise<{ bavail: number; bsize: number }>

const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`

/**
 * Refuse a build the disk can't hold, before anything is copied or built.
 * `copied` is what the build duplicates first (the private checkout); the
 * packaged app and the margin are added to it. The disk once filled to the
 * last byte from builds nobody removed, so this is checked on every build.
 */
export async function ensureBuildSpace(
  folder: string,
  copied: number,
  read: DiskReader = statfs
): Promise<{ needed: number; free: number }> {
  const disk = await read(folder)
  const free = disk.bavail * disk.bsize
  const needed = copied + PACKAGED_APP_BYTES + DISK_MARGIN_BYTES
  if (free < needed)
    throw new Error(
      `Not enough free disk space to build Mako: it needs about ${gigabytes(needed)} free on the disk holding ${folder} (${copied ? `${gigabytes(copied)} for its copy of the checkout, ` : ""}${gigabytes(PACKAGED_APP_BYTES)} for the packaged app and ${gigabytes(DISK_MARGIN_BYTES)} left over), and ${gigabytes(free)} is free. Nothing was copied or built. Free some space, then build again.`
    )
  return { needed, free }
}

/**
 * What a fresh private checkout of `source` takes: everything the sync
 * copies, `node_modules` included, as if none of it were there yet.
 */
export async function buildCopyBytes(source: string): Promise<number> {
  const files = await physicalFiles()
  let total = 0
  const visit = async (dir: string, top: boolean): Promise<void> => {
    const entries = await files.readdir(dir, { withFileTypes: true }).catch(() => [])
    await Promise.all(entries.map(async (entry) => {
      const skipped = top && entry.name !== "node_modules" && (excluded.has(entry.name) || entry.name.startsWith("."))
      if (skipped) return
      const path = join(dir, entry.name)
      if (entry.isDirectory()) return visit(path, false)
      if (!entry.isFile()) return
      const size = (await files.lstat(path).catch(() => null))?.size ?? 0
      total += size
    }))
  }
  await visit(source, true)
  return total
}

const revisionChanges = z.lazy(() => z.object({
  from: z.string().nullable(),
  count: z.number().int().nonnegative(),
  titles: z.array(z.string()).max(CHANGE_TITLES),
}))
/** What a build brought, kept beside it so the build it becomes can say so once it runs. */
const BUILD_CHANGES = "build-changes.json"
const buildChanges = z.lazy(() => z.object({ build: z.string(), changes: revisionChanges }))

/**
 * A ready build, kept across a host restart. A host used to hold it only in memory and delete every build folder as it
 * started, so a restart before the install dropped a built update with no word, and an automatic one was built again
 * an hour later (2026-12-10). The next host takes it back as it was (`LocalUpdates.load`), unless it's the build now
 * running.
 */
const READY = "ready.json"
const BUILD_PHASES = ["copying", "installing", "compiling", "checking", "packaging", "verifying"] as const satisfies readonly BuildPhase[]
const KeptReadySchema = z.lazy(() => z.object({
  root: z.string(),
  stamp: z.string(),
  folder: z.string(),
  build: BuildIdentitySchema,
  changes: revisionChanges.nullable(),
  from: UpdateBuildFromSchema.optional(),
  took: z.object({ ms: z.number(), steps: z.partialRecord(z.enum(BUILD_PHASES), z.number()) }).optional(),
  automatic: z.literal(true).optional(),
}))

/** A reading younger than this answers a check without fetching again; Check again and Build always fetch. */
const FETCH_EVERY_MS = 60_000

interface LocalUpdateOptions {
  /**
   * Pass `MAKO_BUILD_SOURCE` to the build. Updaters released before
   * it was added never passed it; `test:settings-build --as-installed-updater`
   * turns it off to rehearse them.
   */
  buildSource?: boolean
  statfs?: DiskReader
  /** How long npm install in the checkout may run; `DEPENDENCY_INSTALL_TIMEOUT_MS` unless a test shortens it. */
  installTimeoutMs?: number
  /** Packages the compiled build into `output` and verifies what it made; the real packager and codesign unless a test stands in. */
  candidate?: CandidateMaker
  /** Who changed each uncommitted file, from the change journal; nobody is named without it. */
  writers?: Writers
}

interface CandidateMaker {
  package(checkout: string, output: string, env: NodeJS.ProcessEnv): Promise<void>
  verify(app: string): Promise<BuildIdentity>
}

/**
 * The private build copy. Spotlight leaves a folder named `.noindex` alone:
 * a build rewrites the copy's 50,000 dependency files whenever the lockfile
 * moves, and indexing them kept `mds_stores` at a full core during the build.
 */
const CHECKOUT = "checkout.noindex"
/** Where builds before `CHECKOUT` kept the copy; moved once, so the next build stays incremental. */
const LEGACY_CHECKOUT = "checkout"
/** The file a build's performance check appends its verdicts to, in the build's own folder. */
const VERDICTS = "performance-verdict.jsonl"
/**
 * How long one build step may run, in time the Mac was awake (`runProcessGroup`). On this kind of Mac the compile
 * takes 20 to 30 s and packaging about a minute; a step past this is stuck, not slow.
 */
const BUILD_STEP_MS = 20 * 60_000
/**
 * How long preparing the computer-use driver may run, in time awake: building it from source took 13.5 minutes at two
 * jobs and niceness 10 here, and passed 30 on a busier Mac. It builds only when its pin moved.
 */
const DRIVER_STEP_MS = 60 * 60_000
/**
 * How long the performance check may run: on a busy Mac each of its two
 * comparisons waits up to 3 minutes for quiet and measures for 5 more.
 */
const PERFORMANCE_CHECK_MS = 40 * 60_000

export class LocalUpdates {
  private source: string | null = null
  private state: LocalBuildState = { kind: "idle" }
  private candidate: string | null = null
  private preparedRoot: string | null = null
  private job: Promise<void> | null = null
  private stamp: string | null = null
  private lastReady: LocalBuildState | null = null
  /** The copy the ready build was made from, where its harness builds are named; kept with it across a restart. */
  private readyFolder: string | null = null
  /** How long each step of the build under way has taken so far. */
  private steps: Partial<Record<BuildPhase, number>> = {}
  /** What the build under way is making, for saying whose code a failure is. */
  private failureContext: FailureContext = { from: undefined, revision: undefined, upstream: undefined, uncommitted: 0, otherSource: null }
  /** The last build failed because the Mac slept through it (`failedInSleep`): the automatic update builds again once it's awake. */
  failedAsleep = false
  /** The source against its upstream, as last read, and the reading under way. */
  private reading: UpdateSource | null = null
  private pendingRead: Promise<UpdateSource> | null = null
  private fetchedAt = 0
  /** What the running build brought, when Settings built and installed it. */
  private installed: RevisionChanges | null = null
  private readonly git: Git
  private readonly root: string
  private readonly identity: string
  private readonly changed: () => void
  private readonly running: BuildIdentity | null
  private readonly options: LocalUpdateOptions
  constructor(git: Git, root: string, identity: string, changed: () => void, running: BuildIdentity | null = null, options: LocalUpdateOptions = {}) {
    this.git = git
    this.root = root
    this.identity = identity
    this.changed = changed
    this.running = running
    this.options = options
  }

  async load(): Promise<void> {
    await this.takeBackReady()
    await this.pruneBuilds()
    try {
      this.source = z
        .string()
        .parse(
          JSON.parse(await readFile(join(this.root, "source.json"), "utf8"))
        )
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "ENOENT"
      )
        this.state = {
          kind: "error",
          message:
            "The saved source selection could not be read. Choose the checkout again.",
        }
    }
    const kept = await readFile(join(this.root, BUILD_CHANGES), "utf8").then((text) => buildChanges.parse(JSON.parse(text))).catch(() => null)
    if (kept && kept.build === this.running?.id) this.installed = kept.changes
    const receiptPath = join(this.root, "install-result.json")
    const receipt = await readFile(receiptPath, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null
      throw error
    })
    // Other installers (the CLI, a manual copy) never write this receipt. One
    // older than the running build therefore describes an earlier installation.
    const superseded = receipt !== null && this.running !== null &&
      (await stat(receiptPath)).mtimeMs < Date.parse(this.running.builtAt)
    if (receipt && !superseded) {
      const result = z
        .object({ ok: z.boolean(), message: z.string().optional() })
        .parse(JSON.parse(receipt))
      if (!result.ok || result.message) {
        this.state = {
          kind: "error",
          message:
            result.message ??
            "The previous update could not be installed. Your previous app was retained.",
        }
        // The build that didn't install isn't offered again: Build makes a fresh one.
        this.candidate = null
        this.lastReady = null
        this.readyFolder = null
        await this.forgetReady()
      }
    }
  }

  /**
   * Takes back the ready build an earlier host kept (`READY`): its folder is this updater's, its app is still there, and
   * it isn't the build now running. Installing verifies its signature again, as any install does. Anything else is let
   * go, and the folder goes with the rest.
   */
  private async takeBackReady(): Promise<void> {
    const file = join(this.root, READY)
    const text = await readFile(file, "utf8").catch(() => null)
    if (text === null) return
    const kept = KeptReadySchema.safeParse(JSON.parse(text))
    const candidate = kept.success ? join(kept.data.root, "output/mac-arm64/Mako.app") : null
    const ours = kept.success && dirname(kept.data.root) === this.root && /^build-[A-Za-z0-9]+$/.test(basename(kept.data.root))
    const running = kept.success && this.running !== null && (kept.data.build.id === this.running.id || (!kept.data.build.dirty && kept.data.build.revision !== null && kept.data.build.revision === this.running.revision))
    const present = candidate !== null && (await lstat(join(candidate, "Contents/Info.plist")).catch(() => null))?.isFile() === true
    if (!kept.success || !ours || running || !present) {
      if (!running) hostWarn("updates", "a ready build an earlier host kept couldn't be taken back; it's let go", { reason: !kept.success ? "unreadable" : !ours ? "not this updater's" : "its app is gone" })
      await this.forgetReady()
      return
    }
    const { root, stamp, folder, build, changes, from, took, automatic } = kept.data
    this.preparedRoot = root
    this.candidate = candidate
    this.stamp = stamp
    this.readyFolder = folder
    this.state = { kind: "ready", build, changes, ...from && { from }, ...took && { took }, ...automatic && { automatic } }
    this.lastReady = this.state
    hostLog("updates", "a ready build waits again after the host restarted", { revision: build.revision?.slice(0, 12) ?? "", automatic: automatic === true })
  }

  /** Keeps the ready build for the next host. */
  private async keepReady(): Promise<void> {
    if (this.state.kind !== "ready" || !this.preparedRoot || !this.stamp || !this.readyFolder) return
    const { build, changes, from, took, automatic } = this.state
    const kept: z.infer<typeof KeptReadySchema> = { root: this.preparedRoot, stamp: this.stamp, folder: this.readyFolder, build, changes, ...from && { from }, ...took && { took }, ...automatic && { automatic } }
    const part = join(this.root, `${READY}.${process.pid}.part`)
    try {
      await writeFile(part, JSON.stringify(kept), { mode: 0o600 })
      await rename(part, join(this.root, READY))
    } catch (error) {
      hostWarn("updates", "the ready build couldn't be kept for the next host", { error: error instanceof Error ? error.message : String(error) })
    }
  }

  /** The ready build is no longer one to keep: another build started, the source changed, or it's the one running. */
  private async forgetReady(): Promise<void> {
    await (await physicalFiles()).rm(join(this.root, READY), { force: true }).catch(() => undefined)
  }

  snapshot() {
    return { source: this.source, local: this.state, checkout: this.reading, reading: this.pendingRead !== null, installed: this.installed }
  }

  /**
   * Read the source against its upstream. `fetch` asks the remote first,
   * unless a fetch answered within the last minute and `force` isn't set.
   * Readings asked for while one runs share it; `force` waits it out and
   * reads afresh.
   */
  async check({ fetch, force = false }: { fetch: boolean; force?: boolean }): Promise<UpdateSource | null> {
    const source = this.source
    if (!source) return null
    while (this.pendingRead) {
      if (!force) return this.pendingRead
      await this.pendingRead.catch(() => undefined)
    }
    const fetching = fetch && (force || Date.now() - this.fetchedAt >= FETCH_EVERY_MS)
    const installed = this.running ? { revision: this.running.revision, dirty: this.running.dirty } : null
    const read = readUpdateSource(this.git, source, { fetch: fetching, installed, ...this.options.writers && { writers: this.options.writers } })
      .then((reading) => {
        if (fetching) this.fetchedAt = Date.now()
        if (this.source === source) this.reading = reading
        return reading
      })
      .finally(() => {
        this.pendingRead = null
        this.changed()
      })
    this.pendingRead = read
    this.changed()
    return read
  }

  /**
   * Remove the build directories earlier hosts left under `updates/`.
   *
   * A finished build keeps its `output/` — some 850 MB of packaged app —
   * until this host builds again, so it can be installed. Installing copies
   * it into `/Applications` first (`prepareLocalInstall`). Only the ready
   * build an earlier host kept (`READY`, taken back just before this runs)
   * survives a restart; every other `build-*` here is dead weight: four of
   * them held 3.4 GB. A directory that is not one of ours, or is a symlink,
   * stays.
   */
  private async pruneBuilds(): Promise<string[]> {
    const removed: string[] = []
    const names: string[] = await readdir(this.root).catch(() => [])
    const files = await physicalFiles()
    for (const name of names) {
      if (!/^build-[A-Za-z0-9]+$/.test(name)) continue
      const path = join(this.root, name)
      if (path === this.preparedRoot) continue
      const info = await lstat(path).catch(() => null)
      if (!info || !info.isDirectory() || info.isSymbolicLink()) continue
      try {
        await unregisterBundle(join(path, "output/mac-arm64/Mako.app"))
        await files.rm(path, { recursive: true, force: true })
        removed.push(path)
      } catch {
        // A directory another process still holds is tried again next start.
      }
    }
    return removed
  }

  /**
   * Removes a private build copy no build has used for `idleMs`, while no build runs: the copy of the checkout and the
   * clone builds from an upstream are each a whole source tree with its own installed packages, and only the one an
   * update builds from is used. On 2026-11-30 the copy of the checkout, last built from four weeks before, held 1.9 GB.
   * The next build from it makes it again, as the first one did. Freed bytes are the disk's own reading.
   */
  async pruneIdleCopies(idleMs: number, now = Date.now()): Promise<{ removed: string[]; freedBytes: number; kept: number }> {
    const removed: string[] = []
    let kept = 0
    const before = await statfs(this.root).catch(() => null)
    for (const name of [CHECKOUT, UPSTREAM_COPY]) {
      const path = join(this.root, name)
      const info = await lstat(path).catch(() => null)
      if (!info || !info.isDirectory() || info.isSymbolicLink()) continue
      if (this.building || now - (await lastUsed(path)) < idleMs) { kept += 1; continue }
      const aside = join(this.root, `.retiring-${name}-${randomUUID()}`)
      try {
        await rename(path, aside)
        await (await physicalFiles()).rm(aside, { recursive: true, force: true })
        removed.push(path)
      } catch (error) {
        kept += 1
        hostWarn("updates", "an idle build copy couldn't be removed", { path, reason: error instanceof Error ? error.message : String(error) })
      }
    }
    const after = await statfs(this.root).catch(() => null)
    const freedBytes = before && after ? Math.max(0, (after.bavail - before.bavail) * after.bsize) : 0
    if (removed.length) hostLog("updates", "idle build copies removed", { removed: removed.map((path) => basename(path)).join(","), freed: freedBytes })
    return { removed, freedBytes, kept }
  }

  get building(): boolean {
    return this.job !== null
  }
  get ready(): boolean {
    return this.state.kind === "ready" && this.candidate !== null
  }

  /**
   * Whether the running build already has `commit`: it's the running revision or one before it. Unknown when the
   * running build names no revision, or the source doesn't know it, and then it's said not to.
   */
  async runningHas(commit: string): Promise<boolean> {
    const running = this.running?.revision
    if (!running || !this.source) return false
    const { code } = await this.git.run({ cwd: this.source, args: ["merge-base", "--is-ancestor", commit, running], codes: [1, 128], read: true, timeoutMs: 10_000 })
    return code === 0
  }

  /**
   * Whether the build waiting to install already has `commit`: its revision or one before it. Said not to when no build
   * waits, it names no revision, or the source doesn't know the commit.
   */
  async readyHas(commit: string): Promise<boolean> {
    const ready = this.state.kind === "ready" ? this.state.build.revision : undefined
    if (!ready || !this.source) return false
    const { code } = await this.git.run({ cwd: this.source, args: ["merge-base", "--is-ancestor", commit, ready], codes: [1, 128], read: true, timeoutMs: 10_000 })
    return code === 0
  }

  /** The checkout the ready build was made from, and its build's id: where its harness builds are named. */
  builtFrom(): { folder: string; build: string } | null {
    return this.ready && this.readyFolder && this.state.kind === "ready" ? { folder: this.readyFolder, build: this.state.build.id } : null
  }

  async select(path: string): Promise<void> {
    if (this.job)
      throw new Error("Wait for the current build before changing its source.")
    const source = await realpath(path)
    sourcePackage.parse(
      JSON.parse(await readFile(join(source, "package.json"), "utf8"))
    )
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    await writeFile(join(this.root, "source.json"), JSON.stringify(source), {
      mode: 0o600,
    })
    this.source = source
    this.candidate = null
    this.stamp = null
    this.lastReady = null
    this.readyFolder = null
    await this.forgetReady()
    this.reading = null
    this.fetchedAt = 0
    this.state = { kind: "idle" }
    this.changed()
    void this.check({ fetch: true }).catch(() => undefined)
  }

  /**
   * Build the update from `from`, or from what the reading recommends. `automatic`: Mako started it by itself
   * (`LocalAutoUpdates`); its steps run nice, and the build says so in its state and its bundle.
   */
  start(from?: UpdateBuildFrom, { automatic = false }: { automatic?: boolean } = {}): void {
    if (this.job) return
    if (!this.source)
      throw new Error("Choose a trusted Mako source checkout first.")
    const source = this.source
    const startedAt = new Date().toISOString()
    this.state = { kind: "building", phase: "copying", startedAt, phaseAt: startedAt, ...from && { from }, ...automatic && { automatic: true as const } }
    this.candidate = null
    this.readyFolder = null
    void this.forgetReady()
    this.failureContext = { from, revision: undefined, upstream: undefined, uncommitted: 0, otherSource: null }
    this.failedAsleep = false
    // Time the Mac was awake, apart from time it slept: a failure across a sleep is the sleep's.
    const clock = new AwakeClock()
    const build = () => this.build(source, from, automatic)
    this.job = (automatic ? buildNiceness.run(AUTOMATIC_BUILD_NICENESS, build) : build())
      .catch((error) => {
        const phase = this.state.kind === "building" ? this.state.phase : "verifying"
        if (this.state.kind === "building" && this.state.phaseAt) this.steps[phase] = (this.steps[phase] ?? 0) + Date.now() - Date.parse(this.state.phaseAt)
        const cause = error instanceof Error ? error : new Error(String(error))
        const context = { ...this.failureContext, sleptMs: clock.sleptMs }
        this.failedAsleep = failedInSleep(cause, context)
        const failure = describeFailure(cause, context, phase)
        hostWarn("updates", "build failed", {
          step: failure.step,
          blame: failure.blame,
          from: this.failureContext.from,
          revision: this.failureContext.revision?.slice(0, 12),
          what: failure.what,
          ms: Date.now() - Date.parse(startedAt),
          awakeMs: Math.round(clock.awakeMs),
          sleptMs: Math.round(context.sleptMs),
          ...Object.fromEntries(Object.entries(this.steps).map(([step, ms]) => [`${step}Ms`, ms])),
          details: (failure.details ?? cause.message).slice(-600),
        })
        // npm install by hand is the person's to run only in their own checkout, never in Mako's copy.
        const install = error instanceof StepError && error.cause instanceof DependencyInstallError ? error.cause : error instanceof DependencyInstallError ? error : null
        this.state = {
          kind: "error",
          message: failureMessage(failure),
          failure: { ...failure, ...failure.details && { details: failure.details.slice(-2000) } },
          ...install && this.failureContext.from !== "upstream" && { command: install.command },
        }
      })
      .finally(() => {
        clock.stop()
        this.job = null
        this.changed()
      })
    this.changed()
  }

  async prepared(): Promise<{ app: string; identity: string }> {
    if (!this.ready || !this.candidate)
      throw new Error("Build and verify an update before installing it.")
    const build = await verifyLocalCandidate(this.candidate, this.identity)
    if (this.state.kind !== "ready" || build.id !== this.state.build.id)
      throw new Error(
        "The prepared update changed. Build it again before installing."
      )
    return { app: this.candidate, identity: this.identity }
  }

  /** The packager and codesign this build's checkout carries. */
  private packager(node: string): CandidateMaker {
    return {
      package: async (checkout, output, env) => {
        await prepareDriver(node, checkout, env)
        // Packaging takes the driver the step above put in place and never builds it under packaging's shorter limit.
        await runBuild(node, ["scripts/package-mac.mjs", "--local", "--dir", `--output=${output}`], checkout, { ...env, MAKO_CONTROL_DRIVER_PREPARED: "1" })
      },
      verify: (app) => verifyLocalCandidate(app, this.identity),
    }
  }

  private phase(phase: BuildPhase, dependencies?: MissingDependencies): void {
    const now = new Date().toISOString()
    const building = this.state.kind === "building" ? this.state : null
    if (building?.phaseAt) this.steps[building.phase] = (this.steps[building.phase] ?? 0) + Date.parse(now) - Date.parse(building.phaseAt)
    this.state = { kind: "building", phase, phaseAt: now, ...building?.revision && { revision: building.revision }, ...building?.from && { from: building.from }, ...building?.startedAt && { startedAt: building.startedAt }, ...dependencies && { dependencies }, ...building?.automatic && { automatic: true as const } }
    this.changed()
  }

  private async build(source: string, requested: UpdateBuildFrom | undefined, automatic: boolean): Promise<void> {
    this.steps = {}
    const began = Date.now()
    const node = resolveExecutable("node")
    const npm = resolveExecutable("npm")
    if (!node || !npm)
      throw new StepError("copying", "Node.js and npm are required to build Mako.", { blame: "machine", next: "Install Node.js, then build again." })
    // What's available decides what's built: fetch, then build what the
    // person chose, or what the reading recommends, and never rebuild what
    // is already installed.
    const reading = await this.check({ fetch: true, force: true })
    if (!reading || reading.kind === "unreadable")
      throw new StepError("copying", reading?.reason ?? "The source checkout couldn't be read.", { blame: "checkout", next: "Choose a Git checkout of Mako in Settings › Maintenance." })
    const { plan, upstream } = reading
    const from = requested ?? plan.recommended
    if (!from || (from === "upstream" ? plan.upstream?.installed : plan.checkout.installed)) {
      this.state = { kind: "idle" }
      return
    }
    if (from === "upstream" && !upstream)
      throw new StepError("copying", `${source} has no remote with a default branch to build from.`, { blame: "checkout", next: "Build the checkout as it is instead." })
    const commit = from === "upstream" ? upstream!.commit : reading.head
    this.failureContext = { from, revision: commit, upstream: upstream?.name, uncommitted: from === "checkout" ? reading.uncommitted.count : 0, otherSource: from === "upstream" ? (plan.checkout.installed ? null : "checkout") : plan.upstream && !plan.upstream.installed ? "upstream" : null }
    this.state = { ...this.state.kind === "building" ? this.state : { kind: "building", phase: "copying" }, from, revision: commit }
    this.changed()
    hostLog("updates", "build started", { from, revision: commit.slice(0, 12), upstream: upstream?.name, behind: reading.behind, uncommitted: reading.uncommitted.count })
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    await ensureBuildSpace(this.root, await buildCopyBytes(source), this.options.statfs).catch((error: Error) => {
      throw new StepError("copying", error.message, { blame: "machine", next: "Free some disk space, then build again." })
    })
    const inherited = updaterInherited(process.env)
    await moveLegacyCheckout(this.root)
    // Upstream: its commit, clean, in Mako's own clone. Checkout: the
    // working tree as it is, synced into the private copy, its uncommitted
    // files read as the copy is taken so the build carries them by name.
    const prepared = from === "upstream"
      ? await (async () => {
          const folder = await checkoutUpstream(this.git, source, this.root, commit)
          if (await seedDependencies(source, folder)) await checkDependencyLinks(folder)
          return { folder, revision: commit, uncommitted: { count: 0, files: [] }, fingerprint: `upstream ${commit} ${await dependencySignature(folder)}` }
        })()
      : await (async () => {
          const folder = join(this.root, CHECKOUT)
          const [revision, uncommitted, fingerprint] = await Promise.all([
            this.git.text({ cwd: source, args: ["rev-parse", "HEAD"], timeoutMs: 10_000 }),
            readUncommitted(this.git, source, undefined, this.options.writers),
            syncBuildCheckout(source, folder),
          ])
          return { folder, revision, uncommitted, fingerprint }
        })()
    const { folder: checkout, revision, uncommitted } = prepared
    // What the copy's package-lock.json lists beyond its node_modules goes
    // in there, never into the person's checkout.
    const missing = await uninstalledPackages(checkout)
    if (missing.length) {
      this.phase("installing", missingDependencies(missing))
      const env = environmentForExecutable(node, inherited)
      await installDependencies(this.git, from === "upstream" ? checkout : source, missing, {
        run: (args, signal) => runBuild(npm, args, checkout, env, signal),
        timeoutMs: this.options.installTimeoutMs,
      }).catch((error: Error) => {
        const machine = /didn't finish within|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|network/i.test(error.message)
        throw new StepError("installing", error.message, {
          blame: machine ? "machine" : "checkout",
          next: machine ? localWords("This is the network or the Mac, not the code. Build again when it's back.")
            : from === "upstream" ? `Mako installs into its own copy, never your checkout. Build again; if it fails the same way, ${upstream?.name ?? "the upstream"}'s package-lock.json is the problem.`
            : "Mako installs into its own copy, never your checkout.",
          cause: error,
        })
      })
    }
    const job = await mkdtemp(join(this.root, "build-"))
    const output = join(job, "output")
    try {
      const dirty = uncommitted.count > 0
      const stamp = `${prepared.fingerprint}:${revision}:${dirty ? 1 : 0}:${this.identity}`
      // Identical inputs produce an identical candidate: when the prepared
      // output from a successful build is still on disk there is nothing to
      // redo — retrying an install or a mistaken second build is instant.
      if (
        this.lastReady &&
        this.stamp === stamp &&
        this.candidate &&
        (await lstat(this.candidate).catch(() => null))
      ) {
        this.state = this.lastReady
        this.changed()
        return
      }
      const env = environmentForExecutable(node, updateEnvironment(inherited, {
        identity: this.identity,
        revision,
        uncommitted,
        ...this.options.buildSource !== false && { source },
        from,
        automatic,
      }))
      this.phase("compiling")
      await runStep("compiling", npm, UPDATE_CHECKS.compile, checkout, env)
      this.phase("packaging")
      const maker = this.options.candidate ?? this.packager(node)
      await maker.package(checkout, output, env).catch((error: Error) => {
        throw new StepError("packaging", error.message, { cause: error })
      })
      this.phase("verifying")
      const candidate = join(output, "mac-arm64/Mako.app")
      const build = await maker.verify(candidate)
      if (this.preparedRoot) {
        await unregisterBundle(
          join(this.preparedRoot, "output/mac-arm64/Mako.app")
        )
        await (await physicalFiles()).rm(this.preparedRoot, { recursive: true, force: true })
      }
      this.preparedRoot = job
      this.candidate = candidate
      // Counted to the revision the build stamped, whatever moved in the checkout meanwhile.
      const changes = this.running?.revision && build.revision ? await changesSince(this.git, source, this.running.revision, build.revision) : null
      if (changes) await writeFile(join(this.root, BUILD_CHANGES), JSON.stringify({ build: build.id, changes } satisfies z.infer<typeof buildChanges>), { mode: 0o600 })
      if (this.state.kind === "building" && this.state.phaseAt) this.steps.verifying = (this.steps.verifying ?? 0) + Date.now() - Date.parse(this.state.phaseAt)
      const took = { ms: Date.now() - began, steps: { ...this.steps } }
      hostLog("updates", "build ready", { from, revision: revision.slice(0, 12), ms: took.ms, ...Object.fromEntries(Object.entries(took.steps).map(([step, ms]) => [`${step}Ms`, ms])) })
      this.state = { kind: "ready", build, changes, from, took, ...automatic && { automatic: true as const } }
      this.stamp = stamp
      this.readyFolder = checkout
      this.lastReady = this.state
      await this.keepReady()
    } finally {
      if (this.preparedRoot !== job) {
        await unregisterBundle(join(output, "mac-arm64/Mako.app"))
        await (await physicalFiles()).rm(job, { recursive: true, force: true })
      }
    }
  }
}

/** What `runUpdateChecks` runs in, and where it reports which step it's on. */
interface UpdateCheckRun {
  npm: string
  checkout: string
  env: NodeJS.ProcessEnv
  /** The build's own folder: the performance verdicts go there. */
  folder: string
  revision: string | undefined
  /** The checkout's performance script (`performanceScript`). */
  performance: string
  phase?: (phase: BuildPhase) => void
}

/** Run the standalone developer checks. Local installs go straight from compile to packaging. */
export async function runUpdateChecks(run: UpdateCheckRun): Promise<UnsurePerformance | undefined> {
  const { npm, checkout, env } = run
  run.phase?.("compiling")
  await runStep("compiling", npm, UPDATE_CHECKS.compile, checkout, env)
  run.phase?.("checking")
  const results = await Promise.allSettled(UPDATE_CHECKS.checks.map((script) => runStep("checking", npm, script, checkout, env)))
  const failed = results.find((result) => result.status === "rejected")
  if (failed) throw failed.reason
  // Alone, after the rest: a timing that shares the Mac with the update's own checks measures them too.
  return checkPerformance(npm, checkout, run.performance, env, run.folder, run.revision)
}

/**
 * The performance script (`UPDATE_CHECKS.performance`), alone, its
 * verdicts read from the file it's handed (`PERFORMANCE_VERDICT_VARIABLE`):
 * a slower row fails the build by name, and rows the Mac was too busy to
 * settle come back as the update's caveat. A checkout from before verdicts
 * writes none; its exit code says it all.
 */
async function checkPerformance(npm: string, checkout: string, script: string, env: NodeJS.ProcessEnv, folder: string, revision: string | undefined): Promise<UnsurePerformance | undefined> {
  const file = join(folder, VERDICTS)
  await (await physicalFiles()).rm(file, { force: true })
  const started = Date.now()
  let failure: Error | undefined
  try {
    await runBuild(npm, ["run", script], checkout, { ...env, ...performanceEnvironment(file) }, undefined, PERFORMANCE_CHECK_MS)
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error))
  }
  const verdicts = parseVerdicts(await readFile(file, "utf8").catch(() => ""))
  const rows = verdicts.flatMap((verdict) => verdict.rows)
  const slower = rows.filter((row) => row.outcome === "slower").map(describeRow)
  const unsure = rows.filter((row) => row.outcome === "unsure").map(describeRow)
  const busy = [...new Set(verdicts.flatMap((verdict) => verdict.busy))]
  const machine = verdicts.find((verdict) => verdict.busy.length)?.machine ?? verdicts.at(-1)?.machine ?? ""
  hostLog("updates", "performance check", {
    revision: revision?.slice(0, 12),
    outcome: failure ? "failed" : unsure.length ? "unsure" : "passed",
    measured: rows.length,
    slower: slower.join("; ") || undefined,
    unsure: unsure.join("; ") || undefined,
    machine: machine || undefined,
    ms: Date.now() - started,
  })
  if (failure) {
    if (slower.length)
      throw new StepError("checking", localWords(`The performance check found ${slower.length === 1 ? "a timing" : `${slower.length} timings`} clearly slower than the code before it, measured beside it on this Mac: ${slower.join("; ")}.`), {
        blame: "code",
        next: localWords("That's the code, not the Mac: a Mac too busy to tell reads as unsure, never slower. Build again once a fix lands."),
        details: failure.message,
        script,
      })
    throw new StepError("checking", failure.message, { script, cause: failure })
  }
  return unsure.length ? { rows: unsure, machine, busy, measuredAt: new Date().toISOString() } : undefined
}


/** The copy an earlier build kept as `checkout`, renamed `CHECKOUT` where nothing is there yet: its manifest and compile output carry over. */
async function moveLegacyCheckout(root: string): Promise<void> {
  const legacy = join(root, LEGACY_CHECKOUT)
  const info = await lstat(legacy).catch(() => null)
  if (!info?.isDirectory() || (await lstat(join(root, CHECKOUT)).catch(() => null))) return
  await rename(legacy, join(root, CHECKOUT))
}

const buildCaches = new Set([".git", ".next", ".eve", ".output", ".vercel", ".cache", ".turbo", ".DS_Store"])

const SYNC_MANIFEST = ".mako-sync.json"
const DEPENDENCIES_SENTINEL = join("node_modules", ".package-lock.json")

interface BuildSyncManifest {
  /** Signatures of npm's dependency sentinel and the project lockfile. */
  deps: string | null
  /** Last synced source entries: relative path → signature. */
  entries: Record<string, string>
}

const syncManifestSchema = z.lazy(() => z.object({
  deps: z.string().nullable(),
  entries: z.record(z.string(), z.string()),
}))

const buildSourceFilter = (path: string) => {
  const name = basename(path)
  return (
    !name.startsWith(".env") &&
    !buildCaches.has(name) &&
    !name.endsWith(".tsbuildinfo")
  )
}

async function entrySignature(
  files: Awaited<ReturnType<typeof physicalFiles>>,
  path: string,
  entry: { isSymbolicLink(): boolean; isDirectory(): boolean }
): Promise<string> {
  if (entry.isSymbolicLink()) return `l:${await files.readlink(path)}`
  if (entry.isDirectory()) return "d"
  const info = await files.lstat(path)
  return `${info.size}:${info.mtimeMs}`
}

/**
 * The tracked source tree as relative path → signature, `node_modules`
 * excepted: it is managed whole through the dependency sentinel instead of
 * per-file diffs. Same admission rules as `copyBuildSource` — top-level
 * dotfiles except .npmrc/.prettier*, the excluded set, no top-level links,
 * and the per-name filter at every level below.
 */
async function scanBuildSource(
  files: Awaited<ReturnType<typeof physicalFiles>>,
  source: string
): Promise<Map<string, string>> {
  const entries = new Map<string, string>()
  const visit = async (dir: string, rel: string): Promise<void> => {
    for (const entry of await files.readdir(dir, { withFileTypes: true })) {
      const name = entry.name
      const path = join(dir, name)
      const relative = rel ? `${rel}/${name}` : name
      if (!rel) {
        const config = name === ".npmrc" || name.startsWith(".prettier")
        if (
          (!config && name.startsWith(".")) ||
          excluded.has(name) ||
          !buildSourceFilter(path)
        )
          continue
        if (entry.isSymbolicLink())
          throw new Error("Build source entries must not be symbolic links.")
      } else if (!buildSourceFilter(path)) continue
      if (entry.isDirectory()) {
        entries.set(relative, "d")
        if (rel || name !== "node_modules") await visit(path, relative)
      } else {
        entries.set(relative, await entrySignature(files, path, entry))
      }
    }
  }
  await visit(source, "")
  return entries
}

/**
 * Sync the private build checkout instead of copying the whole tree.
 *
 * A manifest of the last synced signatures makes repeat updates copy only
 * what changed — the full clone of a checkout plus node_modules was the
 * slowest step of every local update. node_modules is replaced whole only
 * when npm's sentinel or the project lockfile moved; hand edits inside it
 * are deliberately not tracked. Generated output (dist, tsbuildinfo) is never
 * synced, so it survives in the checkout and the compile stays incremental.
 */
export async function syncBuildCheckout(
  source: string,
  checkout: string
): Promise<string> {
  const files = await physicalFiles()
  let manifest: BuildSyncManifest | null = await files
    .readFile(join(checkout, SYNC_MANIFEST), "utf8")
    .then((text) => syncManifestSchema.parse(JSON.parse(text)))
    .catch(() => null)
  if (!manifest) {
    await files.rm(checkout, { recursive: true, force: true })
    manifest = { deps: null, entries: {} }
  }
  await files.mkdir(checkout, { recursive: true })

  const locks = await Promise.all(
    [DEPENDENCIES_SENTINEL, "package-lock.json"].map((path) => files
      .lstat(join(source, path))
      .then((info) => `${info.size}:${info.mtimeMs}`)
      .catch(() => null))
  )
  const deps = locks[0] === null ? null : JSON.stringify(locks)
  const sourceModules = await files
    .lstat(join(source, "node_modules"))
    .then((info) => info.isDirectory())
    .catch(() => false)
  const checkoutModules = await files
    .lstat(join(checkout, "node_modules"))
    .then((info) => info.isDirectory())
    .catch(() => false)
  let resyncedDependencies = false
  if (!sourceModules) {
    await files.rm(join(checkout, "node_modules"), {
      recursive: true,
      force: true,
    })
  } else if (deps === null || manifest.deps !== deps || !checkoutModules) {
    // No sentinel means there is nothing trustworthy to diff against; pay the
    // whole copy rather than guess at npm's tree.
    await files.rm(join(checkout, "node_modules"), {
      recursive: true,
      force: true,
    })
    await files.cp(join(source, "node_modules"), join(checkout, "node_modules"), {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
      filter: buildSourceFilter,
    })
    resyncedDependencies = true
  }

  const scanned = await scanBuildSource(files, source)
  const newLinks: string[] = []
  for (const [rel, signature] of scanned) {
    if (manifest.entries[rel] === signature) continue
    const from = join(source, rel)
    const to = join(checkout, rel)
    if (signature === "d") {
      await files.mkdir(to, { recursive: true })
      continue
    }
    const existing = await files.lstat(to).catch(() => null)
    const info = await files.lstat(from)
    if (
      existing &&
      (existing.isDirectory() ||
        existing.isSymbolicLink() !== info.isSymbolicLink())
    )
      await files.rm(to, { recursive: true, force: true })
    await files.mkdir(dirname(to), { recursive: true })
    await files.cp(from, to, {
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    })
    if (info.isSymbolicLink()) newLinks.push(to)
  }
  for (const rel of Object.keys(manifest.entries))
    if (!scanned.has(rel))
      await files.rm(join(checkout, rel), { recursive: true, force: true })

  const root = await files.realpath(checkout)
  // A link's resolution is fixed by its location and text, so only newly
  // synced links need checking; a wholesale dependency resync revalidates its
  // tree the way the original copy did.
  for (const link of newLinks) await checkLink(files, root, link)
  if (resyncedDependencies) await checkDependencyLinks(checkout)

  await writeFile(
    join(checkout, SYNC_MANIFEST),
    JSON.stringify({ deps: sourceModules ? deps : null, entries: Object.fromEntries(scanned) } satisfies BuildSyncManifest),
    { mode: 0o600 }
  )
  const fingerprint = createHash("sha256")
  for (const [path, signature] of [...scanned].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  ))
    fingerprint.update(`${path} ${signature}\n`)
  return fingerprint.update(`deps ${deps}`).digest("hex")
}

async function checkLink(files: Awaited<ReturnType<typeof physicalFiles>>, root: string, link: string): Promise<void> {
  const resolved = await files.realpath(link).catch(() => null)
  if (resolved && resolved !== root && !resolved.startsWith(`${root}/`))
    throw new StepError("copying", `The dependency link ${relative(root, link)} leaves the private build copy.`, { blame: "checkout", next: "Run npm install in the source checkout, then build again." })
}

/** Every link under `folder`'s node_modules resolves inside `folder`. */
async function checkDependencyLinks(folder: string): Promise<void> {
  const files = await physicalFiles()
  const root = await files.realpath(folder)
  const pending = [join(root, "node_modules")]
  while (pending.length) {
    const directory = pending.pop()!
    for (const entry of await files.readdir(directory, { withFileTypes: true }).catch(() => [])) {
      const path = join(directory, entry.name)
      if (entry.isSymbolicLink()) await checkLink(files, root, path)
      else if (entry.isDirectory()) pending.push(path)
    }
  }
}

/** npm's record of what it installed in `folder`, as a signature: what a build's stamp carries for its dependencies. */
async function dependencySignature(folder: string): Promise<string> {
  const info = await lstat(join(folder, DEPENDENCIES_SENTINEL)).catch(() => null)
  return info ? `${info.size}:${info.mtimeMs}` : "none"
}

/** `npm run <script>` as a step of the build; a failure says which step and script, with what it printed. */
async function runStep(step: BuildPhase, npm: string, script: string, cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
  try {
    await runBuild(npm, ["run", script], cwd, env)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new StepError(step, message, { script, details: message, cause: error })
  }
}

export async function copyBuildSource(
  source: string,
  checkout: string
): Promise<void> {
  const files = await physicalFiles()
  const filter = (path: string) => {
    const name = basename(path)
    return !name.startsWith(".env") && !buildCaches.has(name) && !name.endsWith(".tsbuildinfo")
  }
  const entries = await files.readdir(source, { withFileTypes: true })
  for (const entry of entries) {
    const config = entry.name === ".npmrc" || entry.name.startsWith(".prettier")
    if ((!config && entry.name.startsWith(".")) || excluded.has(entry.name))
      continue
    if (entry.isSymbolicLink())
      throw new Error("Build source entries must not be symbolic links.")
    await files.cp(join(source, entry.name), join(checkout, entry.name), {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
      filter,
    })
  }
  await files.cp(join(source, "node_modules"), join(checkout, "node_modules"), {
    recursive: true,
    verbatimSymlinks: true,
    mode: constants.COPYFILE_FICLONE,
    filter,
  })
  const root = await files.realpath(checkout)
  const pending = [root]
  while (pending.length) {
    const directory = pending.pop()!
    for (const entry of await files.readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isSymbolicLink()) {
        const resolved = await files.realpath(path)
        if (!resolved.startsWith(`${root}/`))
          throw new Error(
            `The dependency link ${relative(root, path)} leaves the private build copy. Reinstall dependencies in the source checkout before building.`
          )
      } else if (entry.isDirectory()) pending.push(path)
    }
  }
}

/**
 * The driver the build ships is put in place first, under its own longer limit (`DRIVER_STEP_MS`), so packaging finds
 * it there. A failure doesn't stop the update: the build ships without a driver of its own, and the Mac keeps the one
 * it has. A checkout from before Mac builds shipped one has no step.
 */
async function prepareDriver(node: string, checkout: string, env: NodeJS.ProcessEnv): Promise<void> {
  const script = "scripts/prepare-control-driver.mjs"
  if (!(await lstat(join(checkout, script)).catch(() => null))) return
  const started = Date.now()
  await runBuild(node, [script], checkout, env, undefined, DRIVER_STEP_MS).then(
    () => hostLog("updates", "the build's computer-use driver is in place", { ms: Date.now() - started }),
    (error: Error) => hostWarn("updates", "the build's computer-use driver couldn't be prepared; the Mac keeps its driver", { reason: error.message.slice(0, 500) }),
  )
}

async function runBuild(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
  timeoutMs = BUILD_STEP_MS
): Promise<void> {
  // Keep a bounded diagnostic tail. Discarding all output made a failed
  // Settings check report only "exited with 1", hiding the failing test.
  let stdout = ""
  let stderr = ""
  const niceness = buildNiceness.getStore()
  const { code, stopped, quietMs } = await runProcessGroup(command, args, {
    cwd,
    env,
    stdio: "pipe",
    signal,
    timeoutMs,
    ...niceness && { niceness },
    output: (stream, text) => {
      if (stream === "stdout") stdout = (stdout + text).slice(-8192)
      else stderr = (stderr + text).slice(-8192)
    },
  })
  if (signal?.aborted) throw signal.reason
  if (code === 0 && !stopped) return
  if (stopped === "timeout") throw new Error(stepTimeout(`${basename(command)} ${args.join(" ")}`, timeoutMs, quietMs, stdout, stderr))
  // The pipes can drain out of order: a stdout burst must not erase the
  // final stderr failure, even if the child wrote stderr last.
  const diagnostic = [stdout.slice(stderr ? -600 : -1200), stderr.slice(stdout ? -600 : -1200)]
    .map(text => stripVTControlCharacters(text).trim()).filter(Boolean).join("\n")
  throw new Error(`${basename(command)} ${args.join(" ")} exited with ${code ?? "a signal"}. ${diagnostic || "The step produced no diagnostic output."}`)
}

/** Minutes or seconds, as a step's limit reads. */
function duration(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} seconds`
}

/**
 * A step stopped at its limit, said so the log tells a stuck step from a slow one: the limit in time the Mac was awake,
 * whether it was still printing, and the last thing it printed.
 */
export function stepTimeout(step: string, limitMs: number, quietMs: number, stdout: string, stderr: string): string {
  const last = stripVTControlCharacters(`${stdout}\n${stderr}`).split("\n").map((line) => line.trim()).filter(Boolean).at(-1)
  const quiet = quietMs >= limitMs ? "It printed nothing in that time" : quietMs >= 60_000 ? `It had printed nothing for ${duration(quietMs)}` : "It was still printing"
  return `${step} exceeded its time limit: it didn't finish in ${duration(limitMs)} of the Mac being awake, so Mako stopped it. ${quiet}${last ? `; the last it printed was "${last.slice(0, 200)}"` : ""}.`
}

/** When a build copy was last used: the newest change to it or to anything at its top, which every build writes. */
async function lastUsed(copy: string): Promise<number> {
  let newest = (await lstat(copy)).mtimeMs
  for (const name of await readdir(copy).catch((): string[] => [])) {
    const info = await lstat(join(copy, name)).catch(() => null)
    if (info) newest = Math.max(newest, info.mtimeMs)
  }
  return newest
}
