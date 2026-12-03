import { pinnedExecutable } from "../pinned-builds.js"
import { openCodePinnedBuild } from "./pinned-build.js"
import { closeSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { resolveExecutable } from "../../base/executable.js"
import {
  npmInstall,
  type ProviderUpdateSource,
  type RuntimeRelease,
} from "../update-source.js"
import { isOpenCodeV2, openCodeVersionProblem } from "./version.js"
import { openCodeExecutable } from "./installation.js"
import { OPENCODE_VERSIONS } from "./versions.js"
import { openCodeRuntimeKit } from "./runtime-kit.js"

/**
 * The newest OpenCode release Mako is verified against: its declared
 * `tested` version (`versions.ts`). Installs and updates go here. A newer
 * release someone already runs is kept, since an update never moves back,
 * and run: from `OPENCODE_OLDEST` on, OpenCode's API has only grown.
 */
export const OPENCODE_RELEASE: string = OPENCODE_VERSIONS.tested

export function openCodeUpdateBinary(
  name: "opencode" | "opencode2",
  env: NodeJS.ProcessEnv
): string | null {
  const configured = env.OPENCODE_BIN_PATH
  const override =
    configured &&
    basename(configured).startsWith("opencode2") === (name === "opencode2")
      ? configured
      : name === "opencode2"
        ? env.OPENCODE2_BIN_PATH
        : undefined
  // In a host, Mako's own copy, and only it, unless a path is set (`docs/pinned-harness-builds.md`).
  const pinned = override ? undefined : pinnedExecutable("opencode", env)
  if (pinned !== undefined) return name === "opencode" ? pinned : null
  const binary = resolveExecutable(override ?? name, env)
  return binary ? openCodeBinaryTarget(binary) : null
}

export function openCodeRelease(
  version: string,
  binary: string,
  real: string,
  env: NodeJS.ProcessEnv = process.env
): RuntimeRelease {
  if (!isOpenCodeV2(version))
    throw new Error(`OpenCode ${version} is not an OpenCode 2 release.`)
  const prerelease = version.match(/^0\.0\.0-(beta|dev)-\d+$/)?.[1]
  const native = [binary, real].some((path) => path.includes("/.opencode/bin/"))
  const label = `OpenCode 2${prerelease ? ` · ${prerelease}` : ""}`
  const selected = openCodeExecutable(env)
  const primary = Boolean(
    selected && sameOpenCodeBinary(openCodeBinaryTarget(selected), binary)
  )
  const description = primary
    ? "Used for new sessions"
    : "Additional installation"
  // A stable install, native or npm, goes to the release Mako is verified
  // against. A prerelease someone chose follows its own feed: the native beta
  // installer's repository, or its npm tag.
  return {
    label,
    description,
    pinVersion: true,
    primary,
    npmPackage: "@opencode/cli",
    npmTag: prerelease ?? OPENCODE_RELEASE,
    githubRelease: native && prerelease ? "anomalyco/opencode-beta" : undefined,
    acceptsLatest: (_installed, latest) =>
      prerelease
        ? isOpenCodeV2(latest) && latest.startsWith(`0.0.0-${prerelease}-`)
        : latest === OPENCODE_RELEASE,
    // Pin the verified version. An update must not silently migrate generations.
    native: {
      label: "Update",
      args: ["upgrade"],
      ownsPath: (path) => path.includes("/.opencode/bin/"),
      pinVersion: true,
    },
    // Homebrew owns its formula migrations; do not apply an unverified generation change.
    homebrew: undefined,
  }
}

/** OpenCode's dev and beta builds count builds, so its floor is the same rule its launch applies. */
const belowOldest = (version: string) => openCodeVersionProblem(version) !== undefined

export const openCodeUpdateSource: ProviderUpdateSource = {
  provider: "opencode",
  versions: OPENCODE_VERSIONS,
  runtimeKit: openCodeRuntimeKit,
  pinned: openCodePinnedBuild,
  belowOldest,
  // `@opencode/cli` links both names; the retired prerelease package
  // `@opencode-ai/cli` linked only `opencode2`, which is then the one
  // sessions run.
  binary: (env) =>
    openCodeUpdateBinary("opencode", env) ??
    openCodeUpdateBinary("opencode2", env),
  supportsVersion: isOpenCodeV2,
  release: openCodeRelease,
  install: [npmInstall("@opencode/cli", OPENCODE_RELEASE)],
  unusedBuilds: openCodeUnusedBuilds,
  installations: [
    {
      id: "opencode2",
      label: "OpenCode 2",
      binary: (env) => {
        const binary = openCodeUpdateBinary("opencode2", env)
        const other = openCodeUpdateBinary("opencode", env)
        return binary && other && realpathSync(binary) !== realpathSync(other)
          ? binary
          : null
      },
      supportsVersion: isOpenCodeV2,
      release: openCodeRelease,
    },
  ],
}

/** Only unwrap the known, argument-preserving sibling shim. Never evaluate shell code,
 * infer identity from equal versions, or discard wrappers that change the environment.
 */
export function openCodeBinaryTarget(binary: string): string {
  const real = realpathSync(binary)
  if (/\.cmd$/i.test(real)) return cmdShimTarget(real) ?? binary
  if (statSync(real).size > 512) return binary
  const fd = openSync(real, "r")
  let script: string
  try {
    const bytes = Buffer.alloc(512)
    script = bytes
      .subarray(0, readSync(fd, bytes, 0, bytes.length, 0))
      .toString("utf8")
  } finally {
    closeSync(fd)
  }
  if (
    /^#!\/bin\/sh\r?\nexec "\$\(dirname "\$0"\)\/opencode" "\$@"\r?\n?$/.test(
      script
    )
  ) {
    const target = resolveExecutable(join(dirname(binary), "opencode"))
    if (target) return target
  }
  return binary
}

/** A shim this long or longer isn't the few lines npm writes for an executable. */
const CMD_SHIM_BYTES = 2_048

/**
 * The executable npm's Windows shim runs, where it runs one: on Windows `opencode` is found as `opencode.cmd` in npm's
 * prefix, whose last line runs `"%dp0%\node_modules\@opencode\cli\bin\opencode.exe" %*`. The executable is what
 * reports the version, and what its install laid out beside (`openCodeUnusedBuilds`). Null for any other script.
 */
export function cmdShimTarget(shim: string): string | null {
  let script: string
  try {
    if (statSync(shim).size >= CMD_SHIM_BYTES) return null
    script = readFileSync(shim, "utf8")
  } catch {
    return null
  }
  const target = /"%dp0%[\\/]([^"%]+\.exe)"/i.exec(script)?.[1]
  if (!target) return null
  const path = join(dirname(shim), ...target.split(/[\\/]/))
  try {
    statSync(path)
    return path
  } catch {
    return null
  }
}

function sameOpenCodeBinary(left: string, right: string): boolean {
  try {
    return realpathSync(left) === realpathSync(right)
  } catch {
    return left === right
  }
}

/**
 * The builds `@opencode/cli` downloaded beside the one it runs: its postinstall links or copies its pick into the
 * package's `bin/` (`opencode.exe`, whatever the platform), so none of the platform packages under it runs again. Only
 * that layout is touched; a launcher anywhere else (Homebrew's, a script) leaves everything where it is.
 */
export function openCodeUnusedBuilds(executable: string): string[] {
  let launcher: string
  let name: unknown
  try {
    launcher = realpathSync(executable)
    name = JSON.parse(readFileSync(join(dirname(dirname(launcher)), "package.json"), "utf8")).name
  } catch {
    return []
  }
  if (name !== "@opencode/cli" || basename(dirname(launcher)) !== "bin") return []
  const builds = join(dirname(dirname(launcher)), "node_modules", "@opencode")
  let names: string[]
  try {
    names = readdirSync(builds)
  } catch {
    return []
  }
  return names.filter((build) => build.startsWith("cli-")).map((build) => join(builds, build))
}
