import { spawnProviderProcess } from "./provider-process.js"
import { readFile, realpath, rm, stat } from "node:fs/promises"
import { basename } from "node:path"
import { z } from "zod"
import {
  HarnessUpdateCommandSchema,
  HarnessUpdateChannelSchema,
  HarnessUpdateResultSchema,
  type HarnessUpdateCommand,
  type HarnessUpdateInfo,
  type HarnessUpdates,
  updateFailureWords,
} from "../contracts/harness-updates.js"
import { compareVersions, parseVersion } from "../contracts/runtime-version.js"
import { runtimeVersions, type HarnessVersions } from "../contracts/harness-versions.js"
import { errorMessage } from "../base/error-message.js"
import type { RuntimeUpdateOffer } from "../contracts/restore-plan.js"
import { joinSpans, type InstalledReading, type InterchangeableSpan, type TheirInstall } from "@mako/sessions/record-writers"
import { JsonObjectSchema, JsonValueSchema, jsonStoreAccess, unknownFields, type JsonObject } from "@mako/sessions/store-format"
import { environmentForExecutable, resolveExecutable } from "../base/executable.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import type { DiscoveryProcesses } from "./discovery-process.js"
import { registryJson } from "./registry-fetch.js"
import {
  npmUpdate,
  pinnedPolicy,
  unpublishedBuild,
  unpublishedWords,
  type ProviderUpdateSource,
  type RuntimeUpdateSource,
} from "./update-source.js"
import type { HostJobs } from "../base/host-jobs.js"
import { isPinnedBuild, HARNESS_BUILDS_VARIABLE, type PinnedBuilds, type PinnedProgress } from "./pinned-builds.js"
import { endChildInput } from "@mako/sessions/child-input"

/**
 * The runtimes behind every provider: what is installed, what is current,
 * who updates it, and the update itself.
 *
 * Nothing here waits on the user. The host reads every runtime a few seconds
 * after it starts, again when a window asks and the reading is old, and
 * hourly for the public version; every reading is pushed to every window as
 * `runtime-updates` and kept on disk so the next host paints the last
 * reading before its own arrives. Opening Settings therefore shows versions
 * at once, and the model picker never triggers a probe.
 *
 * Two readings, two clocks. The installed version is local and cheap when
 * the binary has not changed: the file's mtime and size are the cache key,
 * so a re-check spawns nothing unless the file moved (Omnigent's rule for its
 * Codex catalog, the one that stopped an in-place `npm i -g` from serving
 * the old models for the rest of the process). The public version is a
 * network read with its own hour-long TTL, and a registry that is down
 * leaves the installed reading standing with `latestError` beside it.
 *
 * A changed binary is discovery's business as much as this module's: the
 * `onRuntimeChanged` hook fires whenever the installed reading moves, whether
 * Mako ran the update or the user did in a terminal, and the host answers by
 * dropping that provider's model catalog and discovering again.
 */

const persistedInfoSchema = z.object({
  provider: z.string().optional(),
  label: z.string().optional(),
  description: z.string().optional(),
  primary: z.boolean().optional(),
  releaseSource: z.string().optional(),
  binary: z.string().optional(),
  installed: z.string().optional(),
  latest: z.string().optional(),
  newerRelease: z.string().optional(),
  releaseOf: z.string().optional(),
  releaseCheckedAt: z.number().optional(),
  channel: HarnessUpdateChannelSchema.optional(),
  managedBy: z.string().optional(),
  update: HarnessUpdateCommandSchema.optional(),
  install: HarnessUpdateCommandSchema.optional(),
  checkedAt: z.number().optional(),
  latestCheckedAt: z.number().optional(),
  error: z.string().optional(),
  latestError: z.string().optional(),
  result: HarnessUpdateResultSchema.optional(),
  theirs: z.literal(true).optional(),
})
const signatureSchema = z.lazy(() => z.object({
  binary: z.string(),
  mtimeMs: z.number(),
  size: z.number(),
  installed: z.string(),
}))
/**
 * The file's format: `version` to write it and, when a newer Mako sets it,
 * `reads`, the oldest that can read it (`jsonStoreAccess`). A host between
 * the two shows the readings it understands and writes none; at its own
 * format it writes back every field and entry it doesn't know as it found it.
 */
const FORMAT = 2
const fileSchema = z.lazy(() => z.object({
  version: z.number().int(),
  updates: z.record(z.string(), persistedInfoSchema),
  signatures: z.record(z.string(), signatureSchema),
}))
/** What harnesses remember of their installations, by provider: another harness's, or a newer build's, is written back as found. */
const rememberedSchema = z.lazy(() => z.object({ remembered: z.record(z.string(), JsonObjectSchema) }))
type PersistedFile = z.infer<typeof fileSchema> & Partial<z.infer<typeof rememberedSchema>>
/** What a newer Mako added that this build doesn't name: kept and written back untouched. */
interface Carried {
  file: JsonObject
  updates: Partial<Record<string, JsonObject>>
}
/** Every field a reading names, so what else a newer Mako put in one is carried back. */
const READING_FIELDS = persistedInfoSchema.keyof().options
type Signature = z.infer<typeof signatureSchema>

/** How one reading is taken (`RuntimeUpdates.check`). */
interface CheckOptions {
  /** Run the binary for its version even when the file hasn't changed. */
  force?: boolean
  /** Ask the registry now, whatever the age of the last public reading. */
  latest?: boolean
  /** Only the installed reading: the public version waits for its own pass. */
  installedOnly?: boolean
}

interface RuntimeChange {
  provider: string
  from?: string
  to?: string
}

interface RuntimeUpdatesOptions {
  sources: () => ProviderUpdateSource[]
  /** Where version reads take their turn with the host's other discovery. */
  processes: DiscoveryProcesses
  /** Where readings are kept between hosts. */
  path: string
  emit: (updates: HarnessUpdates) => void
  env?: () => NodeJS.ProcessEnv
  /** The installed reading moved: the binary is new, gone, or another version. */
  onRuntimeChanged?: (change: RuntimeChange) => void
  /** A harness's name as the person reads it, for an update's words. Default: the provider's id. */
  label?: (provider: string) => string
  /** Probes and runners, injectable for tests. Defaults spawn real processes and read the npm registry. */
  version?: (
    binary: string,
    args: string[],
    env: NodeJS.ProcessEnv
  ) => Promise<string>
  latest?: (npmPackage: string, tag?: string) => Promise<string>
  githubLatest?: (repository: string) => Promise<string>
  /** The newest build a harness's feed serves (`HarnessVersions.feed`), read before its `newest` installer runs. */
  served?: (feed: HarnessVersions["feed"]) => Promise<string>
  run?: (
    command: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    timeoutMs: number
  ) => Promise<{ code: number | null; output: string }>
  stat?: (path: string) => Promise<{ mtimeMs: number; size: number }>
  realpath?: (path: string) => Promise<string>
  now?: () => number
  /** How long after `start()` the first reading runs; startup work goes first. */
  startDelayMs?: number
  /** An installed reading older than this is re-taken when a window asks. */
  installedTtlMs?: number
  /** How long a public version reading stands. */
  latestTtlMs?: number
  /** How long a failed public reading is held before it is asked again. */
  latestRetryMs?: number
  versionTimeoutMs?: number
  updateTimeoutMs?: number
}

type Timing = Required<
  Pick<
    RuntimeUpdatesOptions,
    | "startDelayMs"
    | "installedTtlMs"
    | "latestTtlMs"
    | "latestRetryMs"
    | "versionTimeoutMs"
    | "updateTimeoutMs"
  >
>
const DEFAULTS: Timing = {
  startDelayMs: 5_000,
  installedTtlMs: 10 * 60_000,
  latestTtlMs: 60 * 60_000,
  latestRetryMs: 10 * 60_000,
  versionTimeoutMs: 8_000,
  updateTimeoutMs: 5 * 60_000,
}

/** The tail of an updater's output kept for the receipt and the log. */
const OUTPUT_TAIL = 16 * 1024
const REGISTRY_BODY_LIMIT = 256 * 1024

/** What an updater or installer printed as it failed: the host's log keeps it, and the person reads a sentence. */
class UpdaterOutput extends Error {}

export class RuntimeUpdates {
  private readonly options: RuntimeUpdatesOptions & Timing
  private updates: HarnessUpdates = {}
  private signatures = new Map<string, Signature>()
  private loaded: Promise<void> | null = null
  private writes: Promise<void> = Promise.resolve()
  /** The file is a newer Mako's: this host keeps its readings in memory and writes none. */
  private declined = false
  private carried: Carried = { file: {}, updates: {} }
  /** What each harness remembers of its installations (`ProviderUpdateSource.remembered`), by provider, as it was last told. */
  private remembered: Record<string, JsonObject> = {}
  /**
   * Spans another Mako measured, by harness (`learnSpan`): joined to this build's declaration wherever a restore weighs
   * one. Held for this host's life; the sender says it again with each move.
   */
  private learned = new Map<string, InterchangeableSpan>()
  private readonly checking = new Map<string, Promise<HarnessUpdateInfo>>()
  /** Mako's own copies, on a host that runs them (`useBuilds`). */
  private builds: PinnedBuilds | undefined
  /** The npm prefix each npm global install was last read under: where its update installs (`npmUpdate`). */
  private readonly npmRoots = new Map<string, NpmRoot>()
  private readonly updating = new Map<string, "updating" | "installing">()
  /** Each install under way (`install`), which a start that needs it waits for (`ready`). */
  private readonly installs = new Map<string, Promise<HarnessUpdateInfo>>()
  private readonly locks = new Map<string, Promise<void>>()
  private refreshing: Promise<HarnessUpdates> | null = null
  private emitScheduled = false
  private stopReading: (() => void) | undefined
  private stopped = false

  constructor(options: RuntimeUpdatesOptions) {
    this.options = { ...DEFAULTS, ...options }
  }

  private sources() {
    return this.options.sources().map((source) => this.ownCopy(source)).flatMap((source) =>
      [source, ...(source.installations ?? [])].map((installation) => pinnedPolicy({
        ...installation,
        // Another installation of the same harness runs the same sessions.
        versions: installation.versions ?? source.versions,
        belowOldest: installation.belowOldest ?? source.belowOldest,
        newest: installation.newest ?? source.newest,
        install: installation === source ? source.install : [],
        theirs: installation === source ? undefined : installation.theirs,
        provider: source.provider,
        key: installation.id
          ? `${source.provider}:${installation.id}`
          : source.provider,
      }))
    )
  }

  /**
   * Where Mako runs its own copy of a harness (`docs/pinned-harness-builds.md`): its row is Mako's copy, installed by
   * downloading the release's pinned build and never updated (it moves with Mako), and every other install is the
   * person's, read for its version beside Mako's and never updated or installed by Mako. A harness with no other
   * installation declared gets one row for the install it finds on its own (`own`).
   */
  private ownCopy(source: ProviderUpdateSource): ProviderUpdateSource {
    const builds = this.builds
    const offer = builds?.offer(source.provider)
    if (!builds || !source.pinned || !offer) return source
    const label = source.label ?? this.options.label?.(source.provider) ?? source.provider
    const megabytes = Math.max(1, Math.round(offer.size / 1e6))
    const install: HarnessUpdateCommand = {
      label: "Install",
      command: PINNED_INSTALL,
      args: [source.provider, offer.version],
      summary: `Downloads Mako's own copy of ${label} ${offer.version} (${megabytes} MB) and checks it. Installs of your own stay as they are.`,
    }
    // Each read where the harness looks when Mako runs no copy of it: the person's own installs.
    const theirs = (binary: RuntimeUpdateSource["binary"]) => (env: NodeJS.ProcessEnv) => binary({ ...env, [HARNESS_BUILDS_VARIABLE]: "none" })
    const installations: RuntimeUpdateSource[] = [
      { id: "own", label: `Your ${label}`, binary: theirs(source.binary), theirs: true, npmPackage: source.npmPackage, native: source.native, homebrew: source.homebrew, managedBy: source.managedBy },
      ...(source.installations ?? []).map((installation) => ({ ...installation, binary: theirs(installation.binary), theirs: true as const })),
    ]
    return {
      provider: source.provider,
      ...source.id !== undefined && { id: source.id },
      ...source.label !== undefined && { label: source.label },
      ...source.description !== undefined && { description: source.description },
      primary: source.primary,
      ...source.versions && { versions: source.versions },
      ...source.belowOldest && { belowOldest: source.belowOldest },
      ...source.supportsVersion && { supportsVersion: source.supportsVersion },
      ...source.versionArgs && { versionArgs: source.versionArgs },
      ...source.remembered && { remembered: source.remembered },
      // The SDK's build Mako bundles (Claude Code's) is Mako's too.
      ...source.managedBy && { managedBy: source.managedBy },
      pinned: source.pinned,
      binary: source.binary,
      install: [install],
      installations,
    }
  }

  /** Mako's own copies of the harnesses, on a host that runs them. */
  useBuilds(builds: PinnedBuilds): void {
    this.builds = builds
  }

  /** Whether a start of `provider` fetches Mako's copy of it first (`ready`): this host runs its own copy of it. */
  fetchesOwnCopy(provider: string): boolean {
    return this.builds?.version(provider) !== undefined && !this.builds.removed(provider)
  }

  /**
   * Mako's copy of `provider`, for a start: at once when it's in place, else once the install under way ends, else
   * once one this begins ends; its row says how far the download got meanwhile (`progressed`), and the reading after
   * it tells every window the harness runs. Throws why, in the install's words, when the copy can't be put in place.
   * A harness Mako runs no copy of is never waited on.
   */
  async ready(provider: string): Promise<void> {
    const builds = this.builds
    if (!builds?.version(provider) || builds.placed(provider)) return
    // What the harness launches is found already: one Mako ships that comes first (Claude Code on the Agent SDK's
    // bundled build), or an explicit path. Nothing is fetched for it.
    if (await this.launchable(provider)) return
    if (builds.removed(provider)) {
      await this.reread(provider)
      throw new Error(`Reinstall ${this.label(provider)} on this device to continue this Thread.`)
    }
    // A download `fetchOwnCopies` began outside an install (a prefetch) is waited out first.
    await builds.settled(provider)
    if (builds.placed(provider)) return
    const after = await (this.installs.get(provider) ?? this.install(provider))
    if (builds.placed(provider)) return
    const label = after.label ?? this.options.label?.(provider) ?? provider
    throw new Error(after.result?.outcome === "failed" && after.result.message
      ? `Mako couldn't get ${label} ready: ${after.result.message}`
      : `Mako couldn't get ${label} ready. Install it in Settings › Accounts, then send again.`)
  }

  /** Whether `provider`'s own resolver finds the binary its launch runs, as the host's environment names it. */
  private async launchable(provider: string): Promise<boolean> {
    const source = this.options.sources().find((entry) => entry.provider === provider)
    if (!source) return false
    return Boolean(await Promise.resolve(source.binary(this.options.env?.() ?? process.env)).catch(() => null))
  }

  /** A download of Mako's copy moved: its row says how far it got. */
  progressed({ harness, version, received, size }: PinnedProgress): void {
    if (this.builds?.version(harness) !== version) return
    const info = this.updates[harness]
    if (!info) return
    this.publish(harness, { ...info, phase: "installing", progress: Math.min(99, Math.floor((received / size) * 100)) })
  }

  /** Reads the last host's readings so the first snapshot is never empty. */
  async load(): Promise<void> {
    this.loaded ??= this.loadFile().then(() => {
      // Each harness is given what the last host kept of its installations, and says what to keep from here on.
      for (const source of this.options.sources()) {
        const remembered = source.remembered
        if (!remembered) continue
        remembered.restore(this.remembered[source.provider] ?? {})
        remembered.follow((kept) => {
          this.remembered = { ...this.remembered, [source.provider]: kept }
          void this.persist()
        })
      }
    })
    await this.loaded
  }

  /** The file as the last host left it; nothing is read from one a newer Mako made unreadable to this build. */
  private async loadFile(): Promise<void> {
    try {
      const parsed = JsonValueSchema.parse(JSON.parse(
        await readFile(this.options.path, "utf8")
      ))
      const access = jsonStoreAccess(parsed, FORMAT)
      if (access !== "write") {
        this.declined = true
        hostLog("runtime", "readings kept by a newer Mako; this host keeps its own in memory", { access })
        if (access === "refused") return
      }
      // Read apart from the readings: neither's shape decides whether the other is kept.
      const kept = rememberedSchema.safeParse(parsed)
      if (kept.success) this.remembered = kept.data.remembered
      const result = fileSchema.safeParse(parsed)
      if (!result.success) return
      this.updates = result.data.updates
      this.signatures = new Map(Object.entries(result.data.signatures))
      const raw = z.object({ updates: JsonObjectSchema }).safeParse(parsed)
      this.carried = {
        file: unknownFields(parsed, ["version", "reads", "updates", "signatures", "remembered"]),
        updates: Object.fromEntries(Object.entries(raw.success ? raw.data.updates : {})
          .map(([provider, entry]) => [provider, unknownFields(entry, READING_FIELDS)])),
      }
    } catch {
      // No readings yet, or an unreadable file: the first check writes a fresh one.
    }
  }

  /** Schedules the first reading behind startup (or after `firstAfterMs`, when it was read already) and the hourly public reading. */
  start(jobs: HostJobs, options: { firstAfterMs?: number } = {}): void {
    this.stopped = false
    this.stopReading?.()
    this.stopReading = jobs.every("read harness runtime versions", this.options.latestTtlMs, async () => {
      await this.refresh().catch(() => undefined)
    }, {
      firstAfterMs: options.firstAfterMs ?? this.options.startDelayMs,
    })
  }

  stop(): void {
    this.stopped = true
    this.stopReading?.()
    this.stopReading = undefined
  }

  /** What is known now. Sync so a window paints before any probe answers. */
  snapshot(): HarnessUpdates {
    const sources = new Map(this.sources().map(source => [source.key, source]))
    return structuredClone(Object.fromEntries(Object.entries(this.updates).filter(([key, info]) =>
      !info.installed || sources.get(key)?.supportsVersion?.(info.installed) !== false
    ).map(([key, info]) => {
      // Readings kept by an earlier host meet today's declaration.
      const source = sources.get(key)
      const versions = runtimeVersions(info.installed, source?.versions, source?.belowOldest)
      const reading = { ...info }
      delete reading.versions
      if (versions) reading.versions = versions
      return [key, reading]
    })))
  }

  /**
   * The version of `harness` a native restore here resumes under, from the
   * reading of the installation its sessions run (the primary one, else the
   * harness's own row), and how that installation is updated. A harness
   * whose sessions run a build Mako ships (`versions.bundled`: Claude Code's
   * Agent SDK, Cursor's SDK) resumes under that build, `tested`, whatever CLI
   * the person installed beside it, and only Mako's own update moves it.
   * The restore gate (`restoreGate`) weighs this against the records.
   */
  /**
   * Takes the span of `harness`'s versions another Mako proved interchangeable (`HarnessVersions.interchangeable`), as a
   * device moving a Thread here sends its own: a build Mako moved on to after this host's was measured against this
   * one before it shipped, which only that newer Mako knows. Joined to what this build declares (`joinSpans`), so every
   * restore and resume here weighs records that build wrote as the sender's Mako proved them read. Whether it widened
   * what's weighed.
   */
  learnSpan(harness: string, span: InterchangeableSpan): boolean {
    const before = this.learned.get(harness)
    const joined = joinSpans(before, span)
    if (!joined || (before && joined.from === before.from && joined.through === before.through)) return false
    this.learned.set(harness, joined)
    return true
  }

  restoreRuntime(harness: string): RestoreRuntime {
    const sources = this.sources().filter((source) => source.provider === harness)
    const runtime = this.sessionSource(harness)
    if (!runtime) return { harness, version: null, offer: { kind: "manual" } }
    // Mako's own copy runs its sessions (or will, once its download lands): the only build they see, which Mako's next release moves.
    const copy = this.builds?.version(harness)
    const running = this.updates[runtime.key]?.binary
    const env = this.options.env?.() ?? process.env
    const installed = sources.filter((source) => this.updates[source.key]?.installed && this.updates[source.key]?.binary)
    // Every install the host read that isn't Mako's copy, with when its binary was put there while that reading holds.
    // Another program whose stores the bundled build imports (`cursor-agent`) is numbered its own way and weighed as its
    // own line where it's imported (`lines`), never as a newer build of this one.
    const theirs = installed.flatMap((source): TheirInstall[] => {
      const info = this.updates[source.key]!
      if (!info.installed || !info.binary || isPinnedBuild(info.binary, env)) return []
      if (runtime.versions?.bundled?.imports !== undefined && basename(info.binary) === runtime.versions.bundled.imports) return []
      const signature = this.signatures.get(source.key)
      return [{ version: info.installed, ...signature && signature.binary === info.binary && signature.installed === info.installed && { since: signature.mtimeMs } }]
    })
    if (copy !== undefined && !runtime.versions?.bundled && (running === undefined || isPinnedBuild(running, env)))
      return { harness, version: copy, sole: true, offer: { kind: "owner", owner: "Mako" }, ...this.span(harness, runtime.versions), ...theirs.length && { theirs } }
    // When the binary a version was read off was put there (its mtime, as the reading's signature holds it while unchanged), and whether it's the only install.
    const reading = (key: string): InstalledReading | null => {
      const info = this.updates[key]
      if (!info?.installed) return null
      const signature = this.signatures.get(key)
      const since = signature && signature.binary === info.binary && signature.installed === info.installed ? signature.mtimeMs : undefined
      return { version: info.installed, ...since !== undefined && { since }, sole: installed.length === 1 }
    }
    if (runtime.versions?.bundled) {
      // Sessions run the build Mako ships. Another program of the harness is compared in its own numbering: its install, or, for one whose stores the bundled build imports (`cursor-agent`), that build, placed on the program's day numbering by the day npm published it.
      const bundled = runtime.versions.bundled
      const lines: Record<string, InstalledReading> = Object.fromEntries(installed.flatMap((source) => {
        const line = reading(source.key)
        const binary = this.updates[source.key]?.binary
        return line && binary ? [[basename(binary), line]] : []
      }))
      if (bundled.imports && bundled.released) {
        // Dotted like the program's own builds, so the two read side by side.
        const day = new Date(bundled.released).toISOString().slice(0, 10).replaceAll("-", ".")
        lines[bundled.imports] = { version: day, reader: `Mako's ${bundled.package} ${bundled.version}, published ${day}` }
      }
      return { harness, version: runtime.versions.tested, offer: { kind: "owner", owner: "Mako" }, ...Object.keys(lines).length && { lines }, ...this.span(harness, runtime.versions), ...theirs.length && { theirs } }
    }
    const info = this.updates[runtime.key]
    const own = reading(runtime.key)
    const known = own ? { version: own.version, ...own.since !== undefined && { since: own.since }, ...own.sole !== undefined && { sole: own.sole }, ...this.span(harness, runtime.versions) } : { version: null }
    if (info?.update) return { harness, ...known, offer: { kind: "update", runtimeId: runtime.key, label: info.update.label } }
    if (info?.managedBy) return { harness, ...known, offer: { kind: "owner", owner: info.managedBy.replace(/\.app$/, "") } }
    const install = runtime.install[0]
    return { harness, ...known, offer: install ? { kind: "manual", command: commandText(install) } : { kind: "manual" } }
  }

  /** A declaration's interchangeable span joined to any another Mako taught this host (`learnSpan`), as an install's reading carries it to the restore gate. */
  private span(harness: string, versions: HarnessVersions | undefined): Pick<RestoreRuntime, "interchangeable"> {
    const declared = versions?.interchangeable
    const joined = joinSpans(declared && { from: declared.from, through: declared.through }, this.learned.get(harness))
    return joined ? { interchangeable: joined } : {}
  }

  /** The installation a new session of `harness` runs: the primary one, else the harness's own row. */
  private sessionSource(harness: string) {
    const sources = this.sources().filter((source) => source.provider === harness)
    return sources.find((source) => source.primary) ?? sources.find((source) => source.key === harness)
  }

  /**
   * The version a new session of `harness` would launch, as last read, while
   * the binary it was read off is unchanged: the same path, size and mtime.
   * Unknown once the binary has moved, before any reading, and for a build
   * Mako ships (`versions.bundled`). One `stat`; never runs the binary.
   */
  async launchVersion(harness: string): Promise<string | undefined> {
    await this.load()
    const runtime = this.sessionSource(harness)
    if (!runtime || runtime.versions?.bundled) return undefined
    const held = this.signatures.get(runtime.key)
    if (!held || this.updates[runtime.key]?.binary !== held.binary) return undefined
    const now = await (this.options.stat ?? stat)(held.binary).catch(() => null)
    return now && now.mtimeMs === held.mtimeMs && now.size === held.size ? held.installed : undefined
  }

  /**
   * What is known now, with a fresh reading behind it when the last one is
   * old; that one never waits on a probe. Asked to `refresh`, it answers with
   * a reading taken after the ask, registry included: what an update or a
   * terminal just did shows in the answer, not in a later event.
   */
  async read(refresh = false): Promise<HarnessUpdates> {
    await this.load()
    if (refresh) {
      // A pass already running may have read a binary before it changed: this answer waits it out and reads again.
      await this.refreshing?.catch(() => undefined)
      return this.refresh({ latest: true })
    }
    const now = this.options.now?.() ?? Date.now()
    const stale = this.sources().some((source) => {
      const held = this.updates[source.key]
      return (
        !held?.checkedAt || now - held.checkedAt > this.options.installedTtlMs
      )
    })
    // Other profiles share downloads but publish their own readings. Recheck just the
    // local installation, without a registry lookup or trusting cached removal rights.
    const builds = this.builds
    if (builds) {
      const changed = builds.harnesses().filter((id) => {
        const row = this.updates[id]
        if (!row || this.updating.has(id)) return false
        if (row.binary) return (!row.download && isPinnedBuild(row.binary, this.options.env?.() ?? process.env)) || (row.download === "removable" && !builds.placed(id))
        return (row.download === "removed") !== builds.removed(id) || Boolean(builds.placed(id))
      })
      await Promise.all(changed.map((id) => this.reread(id)))
    }
    if (stale) void this.refresh().catch(() => undefined)
    return this.snapshot()
  }

  /**
   * Takes the installed readings of every installation of `harness` again,
   * after any reading already running, so what's weighed next is what is
   * installed now. Spawns only for a binary that changed since its last
   * reading, and leaves the public version to its own pass. An installation
   * being updated or installed is left alone: its binary is mid-write, and
   * the update reads it again as it ends.
   */
  async reread(harness: string): Promise<void> {
    await this.load()
    await Promise.all(this.sources().filter((source) => source.provider === harness && !this.updating.has(source.key)).map((source) =>
      this.readAfter(source.key, { installedOnly: true }).catch(() => undefined)
    ))
  }

  /** Every runtime, read once; concurrent callers share the pass. */
  refresh(options: { latest?: boolean } = {}): Promise<HarnessUpdates> {
    if (this.refreshing) return this.refreshing
    this.refreshing = (async () => {
      await this.load()
      await Promise.all(
        this.sources().map((source) =>
          this.check(source.key, options).catch(() => undefined)
        )
      )
      return this.snapshot()
    })().finally(() => {
      this.refreshing = null
    })
    return this.refreshing
  }

  /**
   * One runtime: the binary, its version (spawned only when the file changed),
   * its channel and update plan, then the public version when that reading is
   * due. The installed reading is published before the network is touched.
   */
  check(
    provider: string,
    options: CheckOptions = {}
  ): Promise<HarnessUpdateInfo> {
    const active = this.checking.get(provider)
    if (active) return active
    const request = this.readRuntime(provider, options).finally(() => {
      if (this.checking.get(provider) === request)
        this.checking.delete(provider)
    })
    this.checking.set(provider, request)
    return request
  }

  private async readRuntime(
    provider: string,
    options: CheckOptions
  ): Promise<HarnessUpdateInfo> {
    await this.load()
    const source = this.sources().find((entry) => entry.key === provider)
    if (!source) throw new Error(`${provider} has no runtime Mako can read`)
    const env = this.options.env?.() ?? process.env
    const previous = this.updates[provider]
    this.publish(provider, {
      ...previous,
      phase: this.updating.get(provider) ?? "checking",
    })
    const next: HarnessUpdateInfo = {
      provider: source.provider,
      label: source.label,
      description: source.description,
      primary: source.primary,
    }
    let policy: RuntimeUpdateSource = source
    if (previous?.result) next.result = previous.result
    try {
      const binary = await source.binary(env)
      if (binary) {
        next.binary = binary
        const installed = await this.installedVersion(
          provider,
          source,
          binary,
          env,
          options.force === true
        )
        if (installed.version) next.installed = installed.version
        else next.error = installed.error
        const real = await (this.options.realpath ?? realpath)(binary).catch(
          () => binary
        )
        if (installed.version && source.supportsVersion?.(installed.version) === false)
          throw new Error(`${source.label ?? source.provider} does not support this installed version`)
        if (installed.version && source.release) {
          policy = {
            ...source,
            ...source.release(installed.version, binary, real, env),
          }
          next.label = policy.label
          next.description = policy.description
          next.primary = policy.primary
        }
        const { npmRoot, ...placement } = resolveRuntimeChannel(policy, binary, real, env)
        Object.assign(next, placement)
        // Mako's own copy moves only with Mako: nothing updates it here.
        if (isPinnedBuild(binary, env)) {
          next.channel = "managed"
          next.managedBy = "Mako"
          delete next.update
        }
        if (source.install.some((plan) => plan.command === PINNED_INSTALL) && installed.version === this.builds?.version(provider) && this.builds?.removable(provider, binary))
          next.download = "removable"
        if (npmRoot) this.npmRoots.set(provider, npmRoot)
        else this.npmRoots.delete(provider)
        // Never offer an update when its executable could not identify itself.
        if (!installed.version) delete next.update
      } else {
        // Not installed: nothing to update, only the installer Mako can run here.
        this.signatures.delete(provider)
        this.npmRoots.delete(provider)
        next.install = source.install.find(
          (plan) => plan.command === PINNED_INSTALL || resolveExecutable(plan.command, env) !== null
        )
        if (next.install?.command === PINNED_INSTALL && this.builds?.removed(provider)) {
          next.download = "removed"
          if (previous?.binary) delete next.result
        }
        const installs = pinnedInstall(next.install, source.versions)
        if (installs) next.installs = installs
      }
    } catch (error) {
      next.error = error instanceof Error ? error.message : String(error)
    }
    if (
      !this.updating.has(provider) &&
      previous?.installed &&
      next.installed &&
      previous.installed !== next.installed
    )
      delete next.result
    next.releaseSource = policy.githubRelease
      ? `github:${policy.githubRelease}`
      : policy.npmPackage
        ? `npm:${policy.npmPackage}:${policy.npmTag ?? "latest"}`
        : undefined
    if (
      next.releaseSource &&
      previous?.releaseSource === next.releaseSource &&
      previous.binary === next.binary
    ) {
      next.latest = previous.latest
      next.latestCheckedAt = previous.latestCheckedAt
      next.latestError = previous.latestError
    }
    // A declared tested version is the release a pinned source answers
    // with when no registry publishes the CLI (Devin's versioned installer).
    const pinnedTo = policy.pinVersion && policy.versions && !policy.versions.bundled
      ? policy.versions.tested
      : undefined
    if (!next.releaseSource && pinnedTo && next.installed) {
      next.latest = pinnedTo
      next.latestCheckedAt = this.options.now?.() ?? Date.now()
      delete next.latestError
    }
    const versions = runtimeVersions(next.installed, policy.versions, policy.belowOldest)
    if (versions) next.versions = versions
    // The vendor's newest release, read on its own clock: carried while this Mako still runs an older build.
    const runs = runsVersion(policy.versions, next)
    if (previous?.releaseCheckedAt !== undefined) next.releaseCheckedAt = previous.releaseCheckedAt
    if (previous?.newerRelease && runs && compareVersions(previous.newerRelease, runs) > 0) {
      next.newerRelease = previous.newerRelease
      if (previous.releaseOf) next.releaseOf = previous.releaseOf
    }
    this.pinUpdate(next, policy, this.npmRoots.get(provider))
    if (source.theirs) {
      // The person's own install: read for its version, never updated by Mako; shown only where it isn't Mako's copy.
      next.theirs = true
      delete next.update
      delete next.install
      const mine = this.updates[source.provider]?.binary
      if (next.binary && mine && (await (this.options.realpath ?? realpath)(mine).catch(() => mine)) === (await (this.options.realpath ?? realpath)(next.binary).catch(() => next.binary))) {
        delete next.binary
        delete next.installed
      }
    }
    next.checkedAt = this.options.now?.() ?? Date.now()
    const working = this.updating.get(provider)
    this.publish(provider, working ? { ...next, phase: working } : next)
    if (
      previous &&
      (previous.installed !== next.installed || previous.binary !== next.binary)
    ) {
      hostLog("runtime", "runtime changed", {
        provider,
        from: previous.installed ?? null,
        to: next.installed ?? null,
        binary: next.binary ?? null,
      })
      this.options.onRuntimeChanged?.({
        provider: source.provider,
        from: previous.installed,
        to: next.installed,
      })
    }
    await this.persist()
    if (
      !options.installedOnly &&
      !source.theirs &&
      next.installed &&
      next.releaseSource &&
      this.latestDue(next, options.latest === true)
    ) {
      await this.readLatest(provider, policy)
      await this.persist()
    }
    if (!options.installedOnly && !source.theirs && runs && this.releaseDue(next, options.latest === true)) {
      await this.readRelease(provider, policy)
      await this.persist()
    }
    return this.updates[provider] ?? next
  }

  private releaseDue(info: HarnessUpdateInfo, force: boolean): boolean {
    if (force || info.releaseCheckedAt === undefined) return true
    return (this.options.now?.() ?? Date.now()) - info.releaseCheckedAt > this.options.latestTtlMs
  }

  /**
   * The vendor's newest release, from the feed the harness bump reads, beside the build this Mako runs: named
   * (`newerRelease`) only while it is newer, so no reading says this Mako's build is the newest while the vendor has
   * shipped another. A feed that can't be read names nothing and is asked again with the next reading.
   */
  private async readRelease(provider: string, source: RuntimeUpdateSource): Promise<void> {
    const held = this.updates[provider]
    const runs = held && runsVersion(source.versions, held)
    if (!runs || !source.versions) return
    const at = this.options.now?.() ?? Date.now()
    const newest = await (this.options.served ?? feedNewest)(source.versions.feed).catch((error: Error) => {
      hostLog("runtime", "the vendor's feed couldn't be read", { provider, error: error.message })
      return undefined
    })
    const now = this.updates[provider]
    if (!now) return
    const next: HarnessUpdateInfo = { ...now, releaseCheckedAt: newest === undefined ? now.releaseCheckedAt : at }
    if (newest && compareVersions(newest, runs) > 0) {
      next.newerRelease = newest
      if (source.versions.bundled) next.releaseOf = source.versions.bundled.package
    } else if (newest) {
      delete next.newerRelease
      delete next.releaseOf
    }
    this.publish(provider, next)
  }

  private pinUpdate(info: HarnessUpdateInfo, source: RuntimeUpdateSource, npmRoot: NpmRoot | undefined) {
    if (!source.pinVersion && !source.native?.pinVersion) return
    // A pinned target older than the installed release is no update; running it would move back.
    if (!info.latest || info.latestError || !info.binary
      || (info.installed && compareVersions(info.installed, info.latest) >= 0)) {
      delete info.update
      return
    }
    if (info.channel === "self" && source.native) {
      const pinned = source.native.installVersion?.(info.latest)
      const update = source.native.installVersion
        ? pinned && { ...pinned, label: source.native.label }
        : source.native.args && {
            label: source.native.label,
            command: info.binary,
            args: [...source.native.args, info.latest],
          }
      if (update) info.update = update
      else delete info.update
    } else if (
      info.channel === "brew" &&
      source.versions &&
      info.versions?.standing !== "below-oldest"
    ) {
      // Homebrew installs its own version and can't take another: a brew
      // install stays on it, and is upgraded only when it's too old to run.
      delete info.update
    } else if (
      source.npmPackage &&
      (info.channel === "npm" ||
        info.channel === "bun" ||
        info.channel === "pnpm")
    ) {
      const update = packageUpdate(
        info.channel,
        `${source.npmPackage}@${info.latest}`,
        npmRoot,
        source.npmCompanions?.(info.latest) ?? []
      )
      if (update) info.update = update
      else delete info.update
    }
  }

  private latestDue(info: HarnessUpdateInfo, force: boolean): boolean {
    if (force) return true
    const now = this.options.now?.() ?? Date.now()
    if (!info.latestCheckedAt) return true
    const age = now - info.latestCheckedAt
    return (
      age >
      (info.latestError ? this.options.latestRetryMs : this.options.latestTtlMs)
    )
  }

  private async readLatest(
    provider: string,
    source: RuntimeUpdateSource
  ): Promise<void> {
    const held = this.updates[provider]
    if (!held) return
    const at = this.options.now?.() ?? Date.now()
    try {
      const latest = source.githubRelease
        ? await (this.options.githubLatest ?? githubLatest)(
            source.githubRelease
          )
        : source.npmPackage
          ? await (this.options.latest ?? npmRegistryLatest)(
              source.npmPackage,
              source.npmTag
            )
          : undefined
      if (!latest) throw new Error("No release source is available")
      if (
        source.acceptsLatest &&
        held.installed &&
        !source.acceptsLatest(held.installed, latest)
      )
        throw new Error(
          "The published release belongs to a different release channel."
        )
      const next: HarnessUpdateInfo = { ...held, latest, latestCheckedAt: at }
      delete next.latestError
      this.pinUpdate(next, source, this.npmRoots.get(provider))
      this.publish(provider, next)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const next = { ...held, latestCheckedAt: at, latestError: message }
      if (source.acceptsLatest) {
        delete next.latest
        delete next.update
      }
      this.pinUpdate(next, source, this.npmRoots.get(provider))
      this.publish(provider, next)
    }
  }

  private async installedVersion(
    provider: string,
    source: ProviderUpdateSource,
    binary: string,
    env: NodeJS.ProcessEnv,
    force: boolean
  ): Promise<{ version?: string; error?: string }> {
    const signature = await (this.options.stat ?? stat)(binary).catch(
      () => null
    )
    const held = this.signatures.get(provider)
    if (
      !force &&
      signature &&
      held &&
      held.binary === binary &&
      held.mtimeMs === signature.mtimeMs &&
      held.size === signature.size
    )
      return { version: held.installed }
    try {
      const output = await (this.options.version ?? ((...args) => readRuntimeVersion(this.options.processes, ...args)))(
        binary,
        source.versionArgs ?? ["--version"],
        env
      )
      const version = parseVersion(output)
      if (!version)
        return { error: `${basename(binary)} did not report a version` }
      if (signature)
        this.signatures.set(provider, {
          binary,
          installed: version,
          ...signature,
        })
      else this.signatures.delete(provider)
      return { version }
    } catch (error) {
      this.signatures.delete(provider)
      const message = error instanceof Error ? error.message : String(error)
      hostWarn("runtime", "version read failed", { provider, binary, error: message })
      return { error: message }
    }
  }

  /**
   * Runs the runtime's update, then reads it again. One update per channel
   * at a time, because two npm globals installing together corrupt each
   * other's tree; one update per provider at a time, because the second
   * would report the first's outcome as its own.
   *
   * The plan is the one the reading offers: the public version it was read
   * with stands for its hour, so a registry that's slow at the moment of the
   * click doesn't take back an update the person was just offered. The
   * update has worked only when the binary Mako runs reports the version the
   * plan installs; anything short of that is a failure that names both.
   */
  async update(provider: string): Promise<HarnessUpdateInfo> {
    await this.load()
    const source = this.sources().find((entry) => entry.key === provider)
    if (!source) throw new Error(`${this.label(provider)} does not update through Mako`)
    if (this.updating.has(provider))
      throw new Error(`${this.label(provider)} is already updating`)
    const current = await this.check(provider)
    if (this.updating.has(provider))
      throw new Error(`${this.label(provider, current)} is already updating`)
    const plan = current.update
    if (!plan) {
      // Already where an update would take it: what was offered is done, by a terminal or another window.
      if (current.installed && current.latest && !current.error && !current.latestError && compareVersions(current.installed, current.latest) >= 0) {
        const done = withoutPhase({ ...current, result: { at: this.options.now?.() ?? Date.now(), outcome: "unchanged", from: current.installed, to: current.installed } })
        this.publish(provider, done)
        await this.persist()
        return done
      }
      throw new Error(this.noUpdate(provider, current))
    }
    const env = this.options.env?.() ?? process.env
    const lockKey =
      current.channel === "self"
        ? source.provider
        : (current.channel ?? provider)
    const npmRoot = current.channel === "npm" ? this.npmRoots.get(provider) : undefined
    const prepared = source.updateEnvironment?.(env) ?? env
    this.updating.set(provider, "updating")
    this.publish(provider, { ...current, phase: "updating" })
    const startedAt = this.options.now?.() ?? Date.now()
    try {
      const failure = await this.runUpdate(
        "update",
        provider,
        current,
        plan,
        // The npm and node of the prefix the install lives under come first, where it has them.
        npmRoot ? environmentForExecutable(`${npmRoot.bin}/npm`, prepared) : prepared,
        lockKey
      )
      const after = await this.readAfter(provider, { force: true, latest: true })
      if (failure !== null) {
        // A vendor installer may end in an interactive step (`devin setup`)
        // that fails without a terminal once the CLI is in place: the binary
        // reporting the version the update went to decides.
        const reached = Boolean(
          current.latest &&
          after.installed &&
          after.installed !== current.installed &&
          compareVersions(after.installed, current.latest) === 0
        )
        if (!reached) throw new Error(failure)
        hostWarn("runtime", "updater failed after updating", { provider, error: failure })
      }
      const to = after.installed
      if (!to || after.error)
        throw new Error(
          after.error ?? "The updated executable did not report a version"
        )
      // A pinned plan installs `latest` exactly; another updater goes to its own newest, at least not staying put.
      const target = current.latest
      const pinned = Boolean(source.pinVersion || source.native?.pinVersion)
      if (target && compareVersions(to, target) < 0 && (pinned || to === current.installed))
        throw new Error(missedWords(this.label(provider, current), plan, npmRoot, target, after.binary ?? current.binary, to))
      if (after.binary && current.binary && after.binary !== current.binary)
        hostWarn("runtime", "the update changed which binary Mako runs", { provider, before: current.binary, after: after.binary })
      const outcome =
        to && current.installed && compareVersions(to, current.installed) === 0
          ? "unchanged"
          : "updated"
      hostLog("runtime", "update finished", {
        provider,
        from: current.installed ?? null,
        to: to ?? null,
        outcome,
        binary: after.binary ?? null,
      })
      const done = withoutPhase({
        ...after,
        result: { at: startedAt, outcome, from: current.installed, to },
      })
      this.updating.delete(provider)
      this.publish(provider, done)
      await this.persist()
      return done
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      hostWarn("runtime", "update failed", { provider, from: current.installed ?? null, binary: current.binary ?? null, error: message })
      const failed = withoutPhase({
        ...(this.updates[provider] ?? current),
        result: {
          at: startedAt,
          outcome: "failed",
          from: current.installed,
          message,
        },
      })
      this.updating.delete(provider)
      this.publish(provider, failed)
      await this.persist()
      return failed
    } finally {
      this.updating.delete(provider)
    }
  }

  /** A reading begun after now: readings already in flight began before, and are waited out first. */
  private async readAfter(provider: string, options: CheckOptions): Promise<HarnessUpdateInfo> {
    for (let active = this.checking.get(provider); active; active = this.checking.get(provider))
      await active.catch(() => undefined)
    return this.check(provider, options)
  }

  /** The runtime's name as the person reads it: its installation's own label, else the harness's. */
  private label(provider: string, info?: HarnessUpdateInfo): string {
    const harness = this.sources().find((entry) => entry.key === provider)?.provider ?? provider
    return info?.label ?? this.options.label?.(harness) ?? harness
  }

  /** Why a reading offers no update, in the words a refused click shows. */
  private noUpdate(provider: string, info: HarnessUpdateInfo): string {
    const label = this.label(provider, info)
    if (info.managedBy) return `${label} updates come from ${info.managedBy}`
    if (!info.binary) return `${label} isn't installed here`
    if (info.error) return `Mako can't update ${label}: ${info.error}`
    if (info.latestError) return `Mako has no version of ${label} to update to: ${info.latestError.replace(/\.$/, "")}`
    if (info.channel === "npm" && !this.npmRoots.has(provider)) return `Mako can't update ${label}: ${info.binary} isn't in an npm global folder Mako can name`
    if (info.channel === "brew") return `${label} comes from Homebrew, which keeps it at its own version`
    if (info.channel === "manual") return `Mako can't tell how ${info.binary} was installed, so it doesn't update it`
    return `${label} does not update through Mako`
  }

  async removeDownload(provider: string, version: string): Promise<HarnessUpdateInfo> {
    const current = await this.readAfter(provider, { installedOnly: true })
    if (!this.builds || !current.binary || current.download !== "removable" || current.installed !== version)
      throw new Error("The installation changed. Check the agent again.")
    if (this.updating.has(provider) || this.installs.has(provider)) throw new Error("Finish the download and try again.")
    try {
      await this.builds.remove(provider, current.binary)
    } finally {
      await this.reread(provider)
    }
    return this.updates[provider]!
  }

  /**
   * Installs a missing runtime with the plan its reading offers, then reads
   * it again. Package-manager installs share the channel lock with updates,
   * and a runtime is never installed and updated at once.
   */
  install(provider: string, reinstall = false): Promise<HarnessUpdateInfo> {
    if (this.installs.has(provider)) return Promise.reject(new Error(`${provider} is already installing`))
    const installing = this.installOnce(provider, reinstall).finally(() => this.installs.delete(provider))
    this.installs.set(provider, installing)
    return installing
  }

  private async installOnce(provider: string, reinstall: boolean): Promise<HarnessUpdateInfo> {
    await this.load()
    const source = this.sources().find((entry) => entry.key === provider)
    if (!source || source.install.length === 0)
      throw new Error(`${provider} does not install through Mako`)
    const busy = this.updating.get(provider)
    if (busy) throw new Error(`${provider} is already ${busy}`)
    const current = await this.check(provider, { force: true })
    if (this.updating.has(provider))
      throw new Error(`${provider} is already ${this.updating.get(provider)}`)
    const label = current.label ?? provider
    if (current.binary)
      throw new Error(`${label} is already installed at ${current.binary}`)
    if ((current.download === "removed") !== reinstall)
      throw new Error("The download changed. Check the agent in Settings before reinstalling.")
    const plan = current.install
    if (!plan)
      throw new Error(
        `Mako cannot install ${label} here: none of its installers (${source.install.map((entry) => entry.command).join(", ")}) is available.`
      )
    const env = this.options.env?.() ?? process.env
    this.updating.set(provider, "installing")
    this.publish(provider, { ...current, phase: "installing" })
    const startedAt = this.options.now?.() ?? Date.now()
    try {
      const builds = this.builds
      const failure = plan.command === PINNED_INSTALL && builds
        ? await builds.install(provider, undefined, reinstall).then(() => null, (error: Error) => {
            // The person reads why in a sentence where one fits; the log has the download's own words.
            const words = updateFailureWords(error.message)
            throw new Error(words === updateFailureWords("") ? error.message : words)
          })
        : await this.runUpdate(
        "install",
        provider,
        current,
        plan,
        source.updateEnvironment?.(env) ?? env,
        plan.command.startsWith("/") ? provider : plan.command
      )
      // A vendor installer may end in an interactive step (`devin setup`
      // signs in) that fails without a terminal after the CLI is in place, so
      // the binary reporting a supported version decides, not the exit code.
      const after = await this.readAfter(provider, { force: true, latest: true })
      if (!after.binary)
        throw new Error(
          failure ??
            "The installer finished, but Mako still cannot find the CLI. Check the installer output in a terminal, then refresh."
        )
      if (!after.installed || after.error)
        throw new Error(
          after.error ?? failure ?? "The installed executable did not report a version"
        )
      // A pinned install never lands below the pin unnoticed: a vendor that pulled a build may serve an older one.
      const tested = source.versions && !source.versions.bundled ? source.versions.tested : undefined
      if (tested && compareVersions(after.installed, tested) < 0)
        throw new Error(`${label}'s installer put ${after.installed} in place, older than the ${tested} this Mako is tested with. Mako runs it, but chose no older build: update Mako, or install ${label} ${tested} or newer.`)
      if (failure !== null)
        hostWarn("runtime", "installer failed after installing", {
          provider,
          error: failure,
        })
      hostLog("runtime", "install finished", {
        provider,
        to: after.installed,
        binary: after.binary,
      })
      const done = withoutPhase({
        ...after,
        result: { at: startedAt, outcome: "installed", to: after.installed },
      })
      this.updating.delete(provider)
      this.publish(provider, done)
      await this.persist()
      return done
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      hostWarn("runtime", "install failed", { provider, error: message })
      const failed = withoutPhase({
        ...(this.updates[provider] ?? current),
        result: {
          at: startedAt,
          outcome: "failed",
          message,
        },
      })
      this.updating.delete(provider)
      this.publish(provider, failed)
      await this.persist()
      return failed
    } finally {
      this.updating.delete(provider)
    }
  }

  /** The updater or installer itself, under the channel lock. Resolves to the failure text, or `null` when it finished cleanly. */
  private async runUpdate(
    action: "update" | "install",
    provider: string,
    current: HarnessUpdateInfo,
    plan: HarnessUpdateCommand,
    env: NodeJS.ProcessEnv,
    lockKey: string
  ): Promise<string | null> {
    const release = await this.acquire(lockKey)
    try {
      const command = resolveExecutable(plan.command, env)
      if (!command) throw new Error(`${plan.command} is not installed`)
      hostLog("runtime", `${action} started`, {
        provider,
        channel: current.channel ?? null,
        command: [plan.command, ...plan.args].join(" "),
        resolved: command,
        binary: current.binary ?? null,
        from: current.installed ?? null,
      })
      const outcome = await (this.options.run ?? spawnUpdate)(
        command,
        plan.args,
        env,
        this.options.updateTimeoutMs
      )
      let ended = outcome
      if (ended.code !== 0) {
        // A pinned build its vendor withdrew: its newest build where the source names that installer, else say which,
        // never the installer's bare HTTP error.
        const source = this.sources().find((entry) => entry.key === provider)
        const versions = source?.versions
        const pinned = versions && !versions.bundled ? versions.tested : undefined
        if (pinned && [plan.command, ...plan.args].join(" ").includes(pinned) && unpublishedBuild(ended.output)) {
          const newest = source?.newest
          if (!newest || !versions) throw new Error(unpublishedWords(current.label ?? provider, pinned))
          const fallback = resolveExecutable(newest.command, env)
          if (!fallback) throw new Error(unpublishedWords(current.label ?? provider, pinned))
          // Never down: the vendor's newest only when it is at least the pin and what's installed. Devin has pulled a
          // same-day build and served the one before it again.
          const label = current.label ?? provider
          const served = await (this.options.served ?? feedNewest)(versions.feed).catch((error) => {
            throw new Error(`${unpublishedWords(label, pinned)} Mako couldn't read which ${label} its vendor serves now (${errorMessage({ error })}).`)
          })
          const floor = current.installed && compareVersions(current.installed, pinned) > 0 ? current.installed : pinned
          if (compareVersions(served, floor) < 0)
            throw new Error(`${label} ${pinned}, which this Mako is tested with, is no longer published, and the newest its vendor serves, ${served}, is older than ${floor === pinned ? "that" : `the ${floor} installed`}. Mako installs no older build; update Mako, or wait for ${label}'s next release.`)
          hostWarn("runtime", `${action} of a withdrawn build: running the vendor's newest`, { provider, pinned, command: [newest.command, ...newest.args].join(" ") })
          ended = await (this.options.run ?? spawnUpdate)(fallback, newest.args, env, this.options.updateTimeoutMs)
        }
      }
      if (ended.code !== 0) {
        const tail = ended.output
          .trim()
          .split("\n")
          .filter(Boolean)
          .slice(-3)
          .join(" ")
          .slice(-600)
        throw new UpdaterOutput(tail || `${plan.command} exited with ${ended.code ?? "a signal"}`)
      }
      await this.sources().find((entry) => entry.key === provider)?.completeInstall?.(env)
      await this.dropUnusedBuilds(provider, env)
      return null
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      hostWarn("runtime", `${action} command failed`, { provider, error: message })
      // What the updater printed is the log's; the person reads why in a sentence (`updateFailureWords`).
      return error instanceof UpdaterOutput ? updateFailureWords(message) : message
    } finally {
      release()
    }
  }

  /** What the installer left beside the executable that it never runs (`RuntimeUpdateSource.unusedBuilds`); the read after it checks what stays. */
  private async dropUnusedBuilds(provider: string, env: NodeJS.ProcessEnv): Promise<void> {
    const source = this.sources().find((entry) => entry.key === provider)
    const executable = source?.unusedBuilds ? await source.binary(env) : null
    if (!source?.unusedBuilds || !executable) return
    const folders = source.unusedBuilds(executable)
    for (const folder of folders) await rm(folder, { recursive: true, force: true })
    if (folders.length) hostLog("runtime", "unused builds removed", { provider, builds: folders.length })
  }

  private async acquire(key: string): Promise<() => void> {
    const previous = this.locks.get(key) ?? Promise.resolve()
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const chain = previous.then(() => held)
    this.locks.set(key, chain)
    await previous
    return () => {
      release()
      if (this.locks.get(key) === chain) this.locks.delete(key)
    }
  }

  private publish(provider: string, info: HarnessUpdateInfo): void {
    this.updates = { ...this.updates, [provider]: info }
    if (this.emitScheduled) return
    this.emitScheduled = true
    queueMicrotask(() => {
      this.emitScheduled = false
      if (!this.stopped) this.options.emit(this.snapshot())
    })
  }

  private persist(): Promise<void> {
    if (this.declined) return this.writes
    const updates: PersistedFile["updates"] = {}
    for (const [provider, info] of Object.entries(this.updates)) {
      // The standing is derived from the declaration the next host has, never kept.
      const kept = withoutPhase(info)
      delete kept.download
      delete kept.versions
      updates[provider] = { ...this.carried.updates[provider], ...kept }
    }
    const file: PersistedFile = {
      ...this.carried.file,
      version: FORMAT,
      updates,
      signatures: Object.fromEntries(this.signatures),
      ...Object.keys(this.remembered).length > 0 && { remembered: this.remembered },
    }
    this.writes = this.writes
      .then(async () => {
        await publishFile(this.options.path, JSON.stringify(file), { mode: 0o600, dirMode: 0o700 })
      })
      .catch((error) => {
        hostWarn("runtime", "readings not saved", {
          error: error instanceof Error ? error.message : String(error),
        })
      })
    return this.writes
  }
}

/**
 * Where a binary came from, read off its path and real path, and the update
 * that install channel takes. The order is the order of evidence: another
 * app's registry and an app bundle are unmistakable; the CLI's own install
 * root comes before package managers because its installer may symlink into
 * a directory a manager also uses; among managers the real path decides.
 */
/** The command of an install that downloads Mako's own copy (`PinnedBuilds.install`), run in the host rather than spawned. */
export const PINNED_INSTALL = "mako-harness-build"


/** The installed version a native restore resumes under, and how it's updated (`RuntimeUpdates.restoreRuntime`). */
export interface RestoreRuntime {
  harness: string
  /** Null when no installation's version could be read: then nothing is refused. */
  version: string | null
  /** When the binary was put there, unchanged since (`restoreGate`'s rule for a session nothing names the writer of). */
  since?: number
  /** It's the only install of the harness the host reads. */
  sole?: boolean
  /** Other programs of the harness and their installs, for records they wrote (`WriterEvidence.line`). */
  lines?: Record<string, InstalledReading>
  /** Versions whose records this one reads alike (`HarnessVersions.interchangeable`). */
  interchangeable?: { from: string; through: string }
  /**
   * The person's own installs of the harness beside the build Mako runs, each with when its binary was put there:
   * what could have written a session after Mako's last launch of it (`ownResumeGate`).
   */
  theirs?: TheirInstall[]
  offer: RuntimeUpdateOffer
}

/**
 * The version an install plan puts in place, when it names the harness's `tested` (npm's `<pkg>@<tested>`, a
 * versioned installer's URL or argument, a verified download's file), or for a runtime Mako ships, the package
 * version that carries `tested` (Claude Code's build in the Agent SDK's): what the person is told it installs. None
 * for a plan that takes whatever its source has (Homebrew, an unversioned script).
 */
export function pinnedInstall(plan: HarnessUpdateCommand | undefined, versions: HarnessVersions | undefined): string | undefined {
  if (!plan || !versions) return undefined
  const named = versions.bundled ? `@${versions.bundled.version}` : versions.tested
  return [plan.command, ...plan.args].some((part) => part.includes(named)) ? versions.tested : undefined
}

/** A plan as a person types it: the script of a `bash -c`, else the command and its arguments. */
function commandText(plan: HarnessUpdateCommand): string {
  const script = plan.args.indexOf("-c")
  if (basename(plan.command) === "bash" && script >= 0 && plan.args[script + 1]) return plan.args[script + 1]!
  return [basename(plan.command), ...plan.args].join(" ")
}

/** The npm prefix a global npm install lives under, and the folder its own `npm` and `node` would be in. */
interface NpmRoot {
  prefix: string
  bin: string
}

/** Where a binary came from (`resolveRuntimeChannel`): its channel, its owner or update, and for an npm global, its prefix. */
interface RuntimePlacement extends Pick<HarnessUpdateInfo, "channel" | "managedBy" | "update"> {
  npmRoot?: NpmRoot
}

/**
 * The npm prefix of a file inside a global npm package: `<prefix>/lib/node_modules/…`,
 * or `<prefix>/node_modules/…` on Windows, where the prefix is npm's own `…/npm`
 * folder and holds the commands itself. Undefined for a project's own
 * `node_modules`, which no global update reaches.
 */
function npmRootOf(path: string): NpmRoot | undefined {
  const posix = path.indexOf("/lib/node_modules/")
  if (posix > 0) {
    const prefix = path.slice(0, posix)
    return { prefix, bin: `${prefix}/bin` }
  }
  const windows = path.toLowerCase().indexOf("/npm/node_modules/")
  if (windows < 0) return undefined
  const prefix = path.slice(0, windows + "/npm".length)
  return { prefix, bin: prefix }
}

export function resolveRuntimeChannel(
  source: RuntimeUpdateSource,
  binary: string,
  real: string,
  env: NodeJS.ProcessEnv = process.env,
): RuntimePlacement {
  const paths = [binary, real]
  const normalized = paths.map((path) => path.replaceAll("\\", "/"))
  const managed = source.managedBy?.find(([needle]) =>
    normalized.some((path) => path.includes(needle))
  )
  if (managed) return { channel: "managed", managedBy: managed[1] }
  for (const path of normalized) {
    const app = path.match(/\/([^/]+\.app)\/Contents\//)
    if (app) return { channel: "app", managedBy: app[1] }
  }
  const native = source.native
  if (native && paths.some((path) => native.ownsPath(path, env)))
    return {
      channel: "self",
      // A CLI whose only updater is its installer is updated by that installer at `tested` (`pinUpdate`), never by
      // launching the bare binary.
      ...native.args && { update: { label: native.label, command: binary, args: native.args } },
    }
  const lower = normalized.map((path) => path.toLowerCase())
  const has = (...needles: string[]) =>
    lower.some((path) => needles.some((needle) => path.includes(needle)))
  const pkg = source.npmPackage
    ? `${source.npmPackage}@${source.npmTag ?? "latest"}`
    : undefined
  if (has("/.bun/bin/", "/.bun/install/global/"))
    return {
      channel: "bun",
      update: pkg ? packageUpdate("bun", pkg) : undefined,
    }
  if (
    has(
      "/.local/share/pnpm/",
      "/library/pnpm/",
      "/appdata/local/pnpm/",
      "/pnpm/global/"
    )
  )
    return {
      channel: "pnpm",
      update: pkg ? packageUpdate("pnpm", pkg) : undefined,
    }
  if (has("/lib/node_modules/", "/node_modules/.bin/", "/npm/node_modules/")) {
    // The package's own file names its prefix; the link on PATH may be anywhere.
    const npmRoot = [...normalized].reverse().map(npmRootOf).find((root) => root !== undefined)
    if (!npmRoot) return { channel: "npm" }
    return {
      channel: "npm",
      npmRoot,
      update: pkg ? packageUpdate("npm", pkg, npmRoot) : undefined,
    }
  }
  if (has("/cellar/", "/caskroom/")) {
    if (!source.homebrew) return { channel: "brew", managedBy: "Homebrew" }
    const { name, cask } = source.homebrew
    // The `brew` of the Homebrew that holds this keg (an Apple silicon Mac can have /usr/local's beside /opt/homebrew's).
    const keg = normalized.find((path) => /\/(cellar|caskroom)\//i.test(path)) ?? ""
    const prefix = keg.slice(0, keg.search(/\/(cellar|caskroom)\//i))
    return {
      channel: "brew",
      update: {
        label: "Update with Homebrew",
        command: prefix ? `${prefix}/bin/brew` : "brew",
        args: cask ? ["upgrade", "--cask", name] : ["upgrade", name],
      },
    }
  }
  return { channel: "manual" }
}

/**
 * Why an update that ran left the binary Mako runs short of the version it
 * installs, naming both: where the update went and what Mako runs.
 */
function missedWords(label: string, plan: HarnessUpdateCommand, npmRoot: NpmRoot | undefined, target: string, binary: string | undefined, installed: string): string {
  const runs = binary ? `Mako runs ${binary}, still ${installed}` : `the ${label} Mako runs is still ${installed}`
  if (npmRoot) return `npm installed ${label} ${target} into ${npmRoot.prefix}, but ${runs}.`
  return `${plan.label} finished, but ${runs}, not ${target}.`
}

function withoutPhase(info: HarnessUpdateInfo): HarnessUpdateInfo {
  const copy = { ...info }
  delete copy.phase
  delete copy.progress
  return copy
}

/**
 * A package manager's global update. npm's goes to the prefix the install
 * lives under, named; one that can't be placed (`npmRoot` unknown) has none,
 * since npm's configured prefix may be another tree.
 */
function packageUpdate(
  channel: "npm" | "bun" | "pnpm",
  pkg: string,
  npmRoot?: NpmRoot,
  companions: readonly string[] = []
): HarnessUpdateCommand | undefined {
  if (channel === "npm") return npmRoot ? npmUpdate(pkg, npmRoot.prefix, companions) : undefined
  return {
    label: `Update with ${channel}`,
    command: channel,
    args: ["add", "-g", pkg, ...companions],
  }
}

/** The shared bounded native version read, also used when a launch handshake omits it. */
export async function readRuntimeVersion(
  processes: DiscoveryProcesses,
  binary: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  priority: "background" | "launch" = "background"
): Promise<string> {
  return processes.run(
    {
      command: binary,
      args,
      env,
      timeoutMs: DEFAULTS.versionTimeoutMs,
      priority,
      // A launch goes on without the version rather than wait; the settings
      // reading has nothing to show in its place, so it waits its turn.
      deadline: priority === "launch" ? "queued" : "started",
    },
    async ({ child, exited }) => {
      const chunks: Buffer[] = []
      let bytes = 0
      const collect = (chunk: Buffer) => {
        if (bytes > 64 * 1024) return
        bytes += chunk.length
        chunks.push(chunk)
      }
      child.stdout.on("data", collect)
      child.stderr.on("data", collect)
      endChildInput(child)
      const result = await exited
      const output = Buffer.concat(chunks).toString("utf8")
      if (result.code !== 0 && !parseVersion(output))
        throw new Error(
          `${basename(binary)} --version exited with ${result.signal ?? result.code}`
        )
      return output
    }
  )
}

/** The npm registry's `latest` tag, read with a bounded body and a short deadline. */
async function npmRegistryLatest(
  npmPackage: string,
  tag = "latest"
): Promise<string> {
  const answer = await registryJson(
    `https://registry.npmjs.org/${npmPackage.replace("/", "%2F")}/${encodeURIComponent(tag)}`,
    z.object({ version: z.string() }),
    { limit: REGISTRY_BODY_LIMIT, what: "npm registry" }
  )
  return answer.version
}

/**
 * The build this Mako runs of a harness, which its feed is compared with: `tested`, or for a runtime Mako bundles, the
 * bundled package's version, and that only on the row of the build Mako ships (a CLI beside it, such as Cursor's own
 * `cursor-agent`, keeps its vendor's updater and its own numbering).
 */
function runsVersion(versions: HarnessVersions | undefined, row: HarnessUpdateInfo): string | undefined {
  if (!versions?.bundled) return versions?.tested
  return row.channel === "managed" && row.managedBy === "Mako" ? versions.bundled.version : undefined
}

/** The newest version a harness's feed serves: npm's `latest`, or a vendor manifest's `version`. */
async function feedNewest(feed: HarnessVersions["feed"]): Promise<string> {
  if ("npm" in feed) return npmRegistryLatest(feed.npm)
  const answer = await registryJson(feed.manifest, z.object({ version: z.string() }), { limit: REGISTRY_BODY_LIMIT, what: "The vendor's manifest" })
  return answer.version
}

async function githubLatest(repository: string): Promise<string> {
  const answer = await registryJson(
    `https://api.github.com/repos/${repository}/releases/latest`,
    z.object({ tag_name: z.string() }),
    { limit: REGISTRY_BODY_LIMIT, headers: { Accept: "application/vnd.github+json" }, what: "Release server" }
  )
  const version = parseVersion(answer.tag_name)
  if (!version) throw new Error("Release server returned no version")
  return version
}

/** Runs an updater to completion, keeping only the tail of what it printed. */
function spawnUpdate(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawnProviderProcess(command, args, {
      env: environmentForExecutable(command, env),
      windowsHide: true,
    }, { kind: "runtime-update", owner: basename(command) })
    endChildInput(child)
    let output = ""
    const collect = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-OUTPUT_TAIL)
    }
    child.stdout.on("data", collect)
    child.stderr.on("data", collect)
    const timer = setTimeout(() => {
      child.kill("SIGTERM")
      setTimeout(() => child.kill("SIGKILL"), 2_000).unref()
      reject(
        new Error(
          `${basename(command)} did not finish within ${Math.round(timeoutMs / 60_000)} minutes`
        )
      )
    }, timeoutMs)
    child.once("error", (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once("close", (code) => {
      clearTimeout(timer)
      resolve({ code, output })
    })
  })
}
