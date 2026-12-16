import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { delimiter, dirname, join, relative, isAbsolute, sep } from "node:path"
import { findExecutable } from "@mako/host/base/executable"
import { hostCommand } from "@mako/host/base/host-command"
import { ensurePrivateDirectory } from "@mako/host/base/private-directory"
import type { CheckoutUpdate } from "@mako/host/contracts/app-lifecycle"
import { CHECKOUT_PRODUCTION } from "./desktop-launch.js"

const upstream = "https://github.com/Verbiflow/mako.git"
const launchFile = "node_modules/electron/dist/electron.exe"
const checkedFiles = [launchFile, "package.json", "dist-electron/entry.js", "dist-electron/client-main.js", "dist-electron/preload.cjs", "packages/host/dist/mako-host.js", "dist/index.html"]

/** No Git redirects, inherited npm configuration, project PATH, service variables or launcher secrets in a build. */
function buildEnvironment(git: string, node: string, home: string, system: string): NodeJS.ProcessEnv {
  const bin = join(system, "System32")
  return {
    SystemRoot: system, WINDIR: system, ComSpec: join(bin, "cmd.exe"), PATH: [dirname(node), dirname(git), bin, system].join(delimiter),
    PATHEXT: ".COM;.EXE;.BAT;.CMD", TEMP: home, TMP: home, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home,
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(home, "empty.gitconfig"), GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "https",
    npm_config_userconfig: join(home, "empty.npmrc"), npm_config_globalconfig: join(home, "empty-global.npmrc"),
    npm_config_ignore_scripts: "true", npm_config_audit: "false", npm_config_fund: "false",
  }
}

type Ask = (message: string, detail: string, button: string) => Promise<boolean>
type Run = (file: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<string>
const command: Run = async (file, args, options) =>
  (await hostCommand(file, args, { ...options, windowsHide: true, maxBuffer: 8 * 1024 * 1024 })).stdout.trim()

async function fingerprint(root: string) {
  const hash = createHash("sha256")
  const index = await readFile(join(root, "dist/index.html"), "utf8")
  const renderer = /<script [^>]*src="\.\/(assets\/[a-zA-Z0-9_-]+\.js)"/.exec(index)?.[1]
  if (!renderer) throw new Error("Missing renderer")
  for (const file of [...checkedFiles, "dist/" + renderer]) {
    const path = join(root, file)
    const info = await lstat(path)
    if (!info.isFile() || !info.size || await realpath(path) !== path) throw new Error("Missing build output")
    hash.update(file + info.size)
    for await (const bytes of createReadStream(path)) hash.update(bytes)
  }
  return hash.digest("hex")
}

/** The only launch target comes from the private directory made here. No path or revision comes from a window. */
export async function prepareCheckout(source: string, executable: string, parent: string, ask: Ask, run = command) {
  const [git, node] = await Promise.all([findExecutable("git"), findExecutable("node")])
  if (!git || !node) throw new Error("Missing tools")
  const base = await realpath(parent)
  const distance = relative(await realpath(source), base)
  if (!isAbsolute(distance) && distance !== ".." && !distance.startsWith(".." + sep)) throw new Error("Nested build")
  const folder = await mkdtemp(join(base, "Mako-build-"))
  try {
    await ensurePrivateDirectory(folder, "update")
    const candidate = await buildIn(folder, source, executable, git, node, ask, run)
    if (candidate) return candidate
  } catch (error) {
    await rm(folder, { recursive: true, force: true }).catch(() => {})
    throw error
  }
  await rm(folder, { recursive: true, force: true })
  return null
}

async function buildIn(folder: string, source: string, executable: string, git: string, node: string, ask: Ask, run: Run) {
  const root = join(folder, "mako")
  const home = join(folder, "build-home")
  await mkdir(home)
  const env = buildEnvironment(git, node, home, process.env.SystemRoot ?? "C:\\Windows")
  env.GIT_CEILING_DIRECTORIES = dirname(folder)
  const read = (cwd: string, ...args: string[]) => run(git, [
    "--no-replace-objects", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + join(home, "no-hooks"),
    "-c", "http.followRedirects=false", "-c", "fetch.fsckObjects=true", ...args,
  ], { cwd, env })
  const status = async (cwd: string) => {
    // Even status can start a configured clean filter. No checkout commands get to run during review.
    if (/^filter\./im.test(await read(cwd, "config", "--name-only", "--list"))) throw new Error("Custom Git filters")
    return read(cwd, "status", "--no-renames", "--porcelain=v1", "-z", "--untracked-files=all")
  }
  const revision = (await read(folder, "ls-remote", "--exit-code", upstream, "refs/heads/main")).match(/^([0-9a-f]{40})\s+refs\/heads\/main$/)?.[1]
  if (!revision) throw new Error("No official revision")
  const current = await read(source, "rev-parse", "HEAD")
  if (!/^[0-9a-f]{40}$/.test(current)) throw new Error("Invalid checkout revision")
  const paths = (await status(source)).split("\0").filter(Boolean)
  const edits = paths.length
  const preview = paths.slice(0, 5).map((path) => path.replace(/^.{1,2} /, "").replace(/[^a-zA-Z0-9_./ -]/g, "?").slice(0, 90)).join("\n")
  const detail = `github.com/Verbiflow/mako · main\n${revision}\n\nCurrent checkout ${current.slice(0, 10)}\n${edits} changed paths and any local commits stay here.\n${preview}\n\nThis runs the selected source and its locked dependencies in a separate folder. This build is unsigned.`
  if (!await ask("Build this revision of Mako?", detail, "Build this revision")) return null

  await read(folder, "clone", "--no-checkout", "--single-branch", "--branch", "main", "--depth=1", "--", upstream, root)
  const head = () => read(root, "rev-parse", "HEAD")
  if (await head() !== revision) throw new Error("Main moved")
  await read(root, "checkout", "--detach", revision)
  const clean = async () => {
    if (await realpath(root) !== root || await head() !== revision || await status(root)) throw new Error("Checkout changed")
  }
  await clean()
  const npm = join(dirname(node), "node_modules/npm/bin/npm-cli.js")
  const options = { cwd: root, env }
  await run(node, [npm, "ci", "--ignore-scripts"], options)
  await clean()
  await run(node, [npm, "run", "build"], options)
  const execPath = join(root, launchFile)
  // On a fresh install Electron prints download progress before the path.
  const installed = await run(node, ["-p", "require('electron')"], options)
  if (installed.split(/\r?\n/).at(-1) !== execPath) throw new Error("Unexpected Electron")
  await run(execPath, ["--check", "dist-electron/entry.js"], { cwd: root, env: { ...env, ELECTRON_RUN_AS_NODE: "1" } })
  await clean()
  const hash = await fingerprint(root)
  await rm(home, { recursive: true, force: true })
  const launch = { execPath, args: [root, "--" + CHECKOUT_PRODUCTION] }
  await writeFile(join(folder, "launch.json"), JSON.stringify({
    profile: "default", revision, launch, previous: { execPath: executable, args: [source, "--" + CHECKOUT_PRODUCTION] },
  }, null, 2), { flag: "wx" })
  return {
    view: { kind: "ready", revision, edits, root } as const,
    async verified() {
      await clean()
      if (await fingerprint(root) !== hash) throw new Error("Build changed")
      return launch
    },
  }
}

export class CheckoutBuilder {
  private prepared: Awaited<ReturnType<typeof prepareCheckout>> = null
  private building?: Promise<CheckoutUpdate>
  private confirming = false
  private switching = false

  private readonly prepare: (ask: Ask) => ReturnType<typeof prepareCheckout>

  constructor(source: string, executable: string, parent: string, run = command) {
    this.prepare = (ask) => prepareCheckout(source, executable, parent, ask, run)
  }

  async request(action: "state" | "build" | "switch", ask: Ask, restart: (arm: () => void) => Promise<void>): Promise<CheckoutUpdate> {
    if (this.building) return this.building
    if (this.confirming || this.switching || action === "state") return this.prepared?.view ?? { kind: "idle" }
    if (action === "build") {
      this.building = this.build(ask)
      try { return await this.building } finally { this.building = undefined }
    }
    const candidate = this.prepared
    if (!candidate) return { kind: "idle" }
    this.confirming = true
    try {
      if (!await ask("Switch when work finishes?", `Open ${candidate.view.revision} with this profile.\n\n${candidate.view.root}\n\nYour original launcher still opens the old checkout. Save terminal work first.`, "Switch when idle")) {
        return candidate.view
      }
      await candidate.verified()
      await restart(() => { this.switching = true })
      return candidate.view
    } catch {
      this.cancel()
      return { kind: "error", message: "Could not verify the switch. Check the current build and pending work before trying again." }
    } finally {
      this.confirming = false
    }
  }

  private async build(ask: Ask): Promise<CheckoutUpdate> {
    try {
      const built = await this.prepare(ask)
      if (built) this.prepared = built
      return this.prepared?.view ?? { kind: "idle" }
    } catch {
      return { kind: "error", message: "Could not build and verify main. Check Git, Node.js 24, disk space and your connection, or use the manual steps." }
    }
  }

  cancel() { this.switching = false }

  /** A canceled restart must never change the target of a later restart. */
  take() {
    if (!this.switching || !this.prepared) return
    this.cancel()
    return this.prepared.verified()
  }
}
