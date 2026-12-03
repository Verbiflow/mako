import type { HarnessUpdateCommand } from "../contracts/harness-updates.js"
import type { RuntimeKit } from "./runtime-pins.js"
import type { PinnedBuildSource } from "./pinned-builds.js"
import type { HarnessVersions } from "../contracts/harness-versions.js"
import type { ProviderCapability } from "./registry.js"
import type { JsonObject } from "@mako/sessions/store-format"

/**
 * What a provider knows about the runtime it launches, stated once.
 *
 * The provider says where its binary is, which package publishes it and
 * which updaters exist. `packages/host/src/harnesses/runtime-updates.ts` does the rest for every
 * provider alike: reads the installed version, places the binary's real path
 * on one channel (npm, bun, pnpm, Homebrew, the CLI's own installer, an app
 * bundle, another app's registry), asks the registry what is current, runs
 * the update and tells discovery the binary changed. A provider never
 * spawns `npm` or reads a version itself.
 */
export interface RuntimeUpdateSource {
  /** Stable installation key within this provider. */
  id?: string
  /**
   * The person's own install beside Mako's copy (`RuntimeUpdates.ownCopy`): read for its version, never updated or
   * installed by Mako.
   */
  theirs?: true
  label?: string
  description?: string
  primary?: boolean
  /** Require the verified release, including for package-manager updates. */
  pinVersion?: boolean
  /**
   * The versions Mako runs: the oldest its client speaks, the newest its
   * session flows passed on, and the version each shared feature needs.
   * Declaring them pins every install and Update to `tested`
   * (`pinnedPolicy`), unless sessions run a `bundled` build. An
   * installation without its own inherits its provider's.
   */
  versions?: HarnessVersions
  /**
   * Whether an installed version is older than `versions.oldest`, for a
   * harness whose builds aren't ordered by version number. Default: the
   * ordinary version comparison.
   */
  belowOldest?(version: string): boolean
  /** Supported installed versions. Retired versions are omitted from Settings, including cached readings. */
  supportsVersion?(version: string): boolean
  /** Resolve release policy from the version the host read, never from a filename. */
  release?(
    version: string,
    binary: string,
    real: string,
    env: NodeJS.ProcessEnv
  ): RuntimeRelease
  /** Provider updater subprocess dependencies, resolved in desktop environments too. */
  updateEnvironment?(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv

  /** Resolve the binary the driver actually launches. */
  binary(env: NodeJS.ProcessEnv): string | null | Promise<string | null>
  /**
   * What the harness remembers of its installations between hosts, kept beside its readings in the same file:
   * `restore` is given what the last host kept, once the readings are loaded, and `follow` hears what to keep from
   * then on. Whatever it holds is answered again from the installation when it isn't there.
   */
  remembered?: { restore(kept: JsonObject): void; follow(listener: (kept: JsonObject) => void): void }
  /** Arguments that print the installed version. Default `--version`. */
  versionArgs?: string[]
  /** The npm package, when the CLI publishes one: feeds `latest` and the npm, bun and pnpm plans. */
  npmPackage?: string
  /** The dist-tag, or the exact version, the registry answers as current. Default `latest`. */
  npmTag?: string
  /**
   * Packages installed beside `npmPackage` at `version`, by the same command,
   * for a CLI whose binary ships in an optional dependency: npm skips an
   * optional dependency whose download fails and still exits 0, which left
   * Codex's `codex` saying "Missing optional dependency
   * @openai/codex-linux-x64" (CI, 2026-11-17). Named here, a failed download
   * fails the install. Empty where the machine has no such package.
   */
  npmCompanions?(version: string): string[]
  /**
   * What an install or update put beside `executable` that it never runs, removed once the installer exits cleanly,
   * before the executable is read again: OpenCode's npm package downloads every build for the machine's OS and CPU
   * (four on Linux x64, some 250 MB each), its postinstall links or copies the one it picks into its own `bin/`, and
   * npm keeps them all, `--omit=optional` or not for a global install (npm 11.19, 2026-11-20).
   */
  unusedBuilds?(executable: string): string[]
  /**
   * What an install must also put in place, done once the installer exits cleanly and before the executable is read
   * again; a failure is the install's. Cursor's sessions run on its SDK, which a host made without Cursor doesn't
   * carry: its install adds the SDK beside the CLI its installer brings.
   */
  completeInstall?(env: NodeJS.ProcessEnv): Promise<void>
  githubRelease?: string
  acceptsLatest?(installed: string, latest: string): boolean
  /** The Homebrew formula or cask, when the CLI ships one. Without it a brew install is shown, never upgraded. */
  homebrew?: { name: string; cask?: boolean }
  /**
   * The CLI's own updater, and the install root its installer owns. Chosen
   * only when the binary's path is inside that root: the same `claude` from
   * npm updates through npm, and `claude update` would refuse it.
   */
  native?: {
    label: string
    /**
     * Arguments of the CLI's own update (`update`, `upgrade`). Left out for a CLI whose only updater is its
     * installer (Devin's, Antigravity's): its update is `installVersion` at `tested`, and none where that can't
     * apply. Never empty: the bare binary is the agent itself, not an update.
     */
    args?: [string, ...string[]]
    ownsPath(path: string, env?: NodeJS.ProcessEnv): boolean
    /** Never run a moving channel target; require a verified public version. */
    pinVersion?: boolean
    /**
     * The command that installs one exact version, for a CLI whose own
     * updater only goes to the vendor's newest (Grok's `update`). Without
     * it a pinned update passes the version to `args`, as `opencode upgrade
     * <version>` takes it. None for a version it holds no verified build of: then nothing is offered.
     */
    installVersion?(version: string): HarnessUpdateCommand | undefined
  }
  /** Path fragments meaning another app owns this install, e.g. Zed's registry. */
  managedBy?: [needle: string, owner: string][]
  /**
   * The vendor's installer of its newest build, for a vendor that withdraws
   * each build as it ships the next (Devin served 3000.12.57 for a day). An
   * install or update whose pinned `tested` is no longer published runs this
   * instead: Mako runs a newer build (`newer`), and a withdrawn one can't be
   * had. Without it, such an install fails naming the pin.
   */
  newest?: HarnessUpdateCommand
}

export type RuntimeRelease = Omit<
  RuntimeUpdateSource,
  "id" | "binary" | "release"
>

export interface ProviderUpdateSource
  extends ProviderCapability, RuntimeUpdateSource {
  /** Other installations of the same provider, independently checked and updated. */
  installations?: RuntimeUpdateSource[]
  /**
   * How to install the CLI when no binary is found, most preferred first.
   * Settings offers the first plan whose command exists on this machine, so
   * every install must land where `binary` looks. Empty only when the
   * provider needs no local CLI.
   */
  install: HarnessUpdateCommand[]
  /**
   * How a cloud machine installs another build of the harness beside its image's, for a Thread whose device runs that
   * build (`RuntimePins`). Absent where the image's build always runs: one Mako ships in its own SDK, or whose builds
   * can't be named by version.
   */
  runtimeKit?: RuntimeKit
  /**
   * Where each Mako release's own build of the harness is published (`harness-builds.ts`, `docs/pinned-harness-builds.md`),
   * which Mako downloads and runs in place of the person's install, and what a launch of it sets so it never updates
   * itself. Absent for a harness Mako runs through an SDK it bundles (Cursor).
   */
  pinned?: PinnedBuildSource
}

/**
 * The vendor's documented `curl … | bash` installer; pipefail so a failed
 * download fails the install. `version` is passed to the script, for an
 * installer that takes one (`bash -s 1.0.46`).
 */
export function scriptInstall(url: string, version?: string): HarnessUpdateCommand {
  if (version !== undefined && !/^[\w.+-]+$/.test(version))
    throw new Error(`${version} is not a version an installer can take`)
  return {
    label: "Install",
    command: "/bin/bash",
    args: ["-o", "pipefail", "-c", `curl -fsSL ${url} | bash${version === undefined ? "" : ` -s ${version}`}`],
  }
}

/**
 * The update policy a declaration of versions implies: the registry is
 * asked for `tested` exactly, only `tested` is accepted as current, and
 * every update, the CLI's own included, goes there and never lower. A
 * source whose sessions run a bundled build keeps its own policy, since its
 * binary is the person's CLI.
 */
export function pinnedPolicy<T extends RuntimeUpdateSource>(source: T): T {
  const versions = source.versions
  if (!versions || versions.bundled) return source
  const { tested } = versions
  return {
    ...source,
    pinVersion: true,
    npmTag: source.npmTag ?? tested,
    acceptsLatest: source.acceptsLatest ?? ((_installed: string, latest: string) => latest === tested),
    native: source.native && { ...source.native, pinVersion: true },
  }
}

/**
 * Whether an installer's output says the build it fetched is no longer published: curl's HTTP error for the build's
 * own file (a vendor that withdraws a release answers 403 or 404 for it, as Devin did for 3000.12.17), or npm finding
 * no such version.
 */
export function unpublishedBuild(output: string): boolean {
  return /curl: \(22\)[^\n]*\b(?:403|404|410)\b/.test(output) || /\b(?:E404|ETARGET)\b|No matching version found/.test(output)
}

/** What a pinned install says when the build it pins is gone, in place of the installer's own words. */
export function unpublishedWords(label: string, tested: string): string {
  return `${label} ${tested}, which this Mako is tested with, is no longer published. Update Mako, or move the pin.`
}

export function npmInstall(name: string, version = "latest", companions: readonly string[] = []): HarnessUpdateCommand {
  return { ...npmUpdate(`${name}@${version}`, undefined, companions), label: "Install with npm" }
}

/**
 * npm 12 blocks install scripts by default and still exits 0, so a package
 * whose postinstall finishes the install (Claude copies its native binary
 * over a stub) is left broken while the update reports success. This one
 * package's scripts are allowed; npm 11 accepts the flag silently.
 *
 * `prefix` is the npm prefix the installed copy lives under. An update names
 * it: npm's own prefix comes from its config, which can name another tree
 * than the one the running binary is in (an `.npmrc` with
 * `prefix=/opt/homebrew` under nvm's node), and the update would then add a
 * second copy there and leave the one Mako runs as it was.
 */
export function npmUpdate(name: string, prefix?: string, companions: readonly string[] = []): HarnessUpdateCommand {
  return {
    label: "Update with npm",
    command: "npm",
    args: [
      "install",
      "-g",
      ...prefix === undefined ? [] : ["--prefix", prefix],
      `--allow-scripts=${name.slice(0, name.lastIndexOf("@"))}`,
      name,
      ...companions,
    ],
  }
}
