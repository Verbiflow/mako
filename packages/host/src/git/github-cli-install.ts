import { createHash } from "node:crypto"
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { findExecutable } from "../base/executable.js"
import { arch as machineArch } from "node:os"
import { nodePlatform } from "../base/platform.js"
import { hostCommand } from "../base/host-command.js"
import { hostFetch } from "../base/host-stopping.js"
import { hostLog } from "../base/host-log.js"
import type { GitHubCliInstall } from "../contracts/github-sign-in.js"
import { present } from "../base/present.js"

/**
 * Installs the GitHub CLI for the person, so Connect GitHub never stops at a command to run: with Homebrew where it's
 * installed (`brew install gh`, as the person would), and otherwise GitHub's own release for this system, checked
 * against the release's checksums, its `gh` put in `~/.local/bin`, where Mako and a terminal both look. Nothing that's
 * already there is replaced.
 */
type GitHubCliInstallDeps = {
  home?: string
  platform?: NodeJS.Platform
  arch?: string
  /** Homebrew's `brew`, or null without it. */
  brew?: () => Promise<string | null>
  run?: (file: string, args: string[], timeoutMs: number) => Promise<void>
  fetch?: (url: string) => Promise<Response>
}

const ReleaseSchema = z.lazy(() => z.object({ tag_name: z.string().regex(/^v\d+\.\d+\.\d+$/) }))
const LATEST = "https://api.github.com/repos/cli/cli/releases/latest"
const download = (version: string, file: string) => `https://github.com/cli/cli/releases/download/v${version}/${file}`

/** The release's archive for this system: macOS one universal zip, Linux a tarball per architecture. */
type ReleaseAsset = { file: string; kind: "zip" | "tar" }
function assetFor(version: string, platform: NodeJS.Platform, arch: string): ReleaseAsset {
  if (platform === "darwin") return { file: `gh_${version}_macOS_universal.zip`, kind: "zip" }
  if (platform === "linux" && (arch === "x64" || arch === "arm64")) return { file: `gh_${version}_linux_${arch === "x64" ? "amd64" : "arm64"}.tar.gz`, kind: "tar" }
  throw new Error(`Mako can't install the GitHub CLI on ${platform} ${arch}; install it from cli.github.com`)
}

export async function installGitHubCli(deps: GitHubCliInstallDeps = {}): Promise<GitHubCliInstall> {
  const home = deps.home ?? homedir()
  const platform = deps.platform ?? nodePlatform()
  const arch = deps.arch ?? machineArch()
  const run = deps.run ?? (async (file, args, timeoutMs) => void (await hostCommand(file, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 })))
  const fetch = deps.fetch ?? ((url: string) => hostFetch(url, { headers: { accept: "application/json", "user-agent": "mako" }, signal: AbortSignal.timeout(120_000) }))
  const brew = await (deps.brew ?? (() => findExecutable("brew")))()
  if (brew) {
    await run(brew, ["install", "gh"], 15 * 60_000)
    hostLog("github", "the GitHub CLI was installed with Homebrew")
    return { via: "homebrew" }
  }
  const latest = await fetch(LATEST)
  if (!latest.ok) throw new Error(`GitHub didn't say which GitHub CLI is newest (HTTP ${latest.status})`)
  const version = ReleaseSchema.parse(await latest.json()).tag_name.slice(1)
  const asset = assetFor(version, platform, arch)
  const target = join(home, ".local", "bin", "gh")
  if (await present(target)) throw new Error(`${target} is there already; Mako leaves it as it is`)
  const work = await mkdtemp(join(tmpdir(), "mako-gh-"))
  try {
    const [archive, sums] = await Promise.all([fetch(download(version, asset.file)), fetch(download(version, `gh_${version}_checksums.txt`))])
    if (!archive.ok || !sums.ok) throw new Error(`The GitHub CLI ${version} couldn't be downloaded (HTTP ${archive.ok ? sums.status : archive.status})`)
    const bytes = new Uint8Array(await archive.arrayBuffer())
    const expected = (await sums.text()).split("\n").map((line) => line.trim().split(/\s+/)).find(([, name]) => name === asset.file)?.[0]
    const actual = createHash("sha256").update(bytes).digest("hex")
    if (!expected || expected !== actual) throw new Error(`The GitHub CLI ${version} download doesn't match its published checksum; nothing was installed`)
    const file = join(work, asset.file)
    await writeFile(file, bytes)
    const out = join(work, "out")
    await mkdir(out)
    if (asset.kind === "zip") await run(platform === "darwin" ? "/usr/bin/ditto" : "unzip", platform === "darwin" ? ["-x", "-k", file, out] : ["-q", file, "-d", out], 120_000)
    else await run("tar", ["-xzf", file, "-C", out], 120_000)
    const folder = asset.file.replace(/\.(zip|tar\.gz)$/, "")
    const binary = join(out, folder, "bin", "gh")
    await readFile(binary, { flag: "r" }).then(() => undefined, () => {
      throw new Error(`The GitHub CLI ${version} archive has no bin/gh`)
    })
    await mkdir(join(home, ".local", "bin"), { recursive: true })
    const staged = `${target}.mako-${process.pid}`
    await copyFile(binary, staged)
    await chmod(staged, 0o755)
    await rename(staged, target)
    hostLog("github", "the GitHub CLI was installed from its release", { version, path: target })
    return { via: "release", version, path: target }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}
