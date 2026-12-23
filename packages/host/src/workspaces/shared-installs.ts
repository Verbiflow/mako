import { createHash, randomUUID } from "node:crypto"
import { constants, createWriteStream } from "node:fs"
import { copyFile, lstat, mkdir, readdir, readFile, readlink, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, matchesGlob, relative, sep } from "node:path"
import type { Git } from "@mako/git"
import { z } from "zod"
import { mapLimit } from "@mako/protocol/map-limit"
import { belowAgents } from "../base/background-priority.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { nodePlatform, onMac, onWindows } from "../base/platform.js"
import { physicalFiles } from "../base/physical-files.js"
import { hostSpawn } from "../base/host-command.js"
import { processRunner } from "@mako/git/process-runner"
import { shellCommand } from "../base/shell-command.js"
import { discoverRepositories } from "../git/index.js"
import { inputsDigest, type PrepareStep } from "./thread-recipe.js"
import { CARRYING, cloneFiles, cloneTrees, linkEntry, LINKED_MARK, matchedEntries, prepareClone, removeBelowAgents } from "./worktree-carry.js"

/**
 * Installed packages shared by every checkout whose install inputs are the same.
 *
 * A worktree's linked package folder used to reach the main checkout's, which holds whatever the person last
 * installed there, not what its own lockfile says: a main checkout pulled forward without an install kept a month-old
 * SDK under every new worktree. Here each distinct install has a key (`installKey`: the step, its inputs, the package
 * manifests and the scripts its install runs), and one install per key lives in the store, built once and never
 * changed after. A checkout links each package to the install of its own key; when its lockfile changes it is pointed
 * at another install, built beside the first, so nothing is ever rewritten under a build that has the old one open.
 */

/** Written last into a whole install: without it, a folder is one still being built or one a stopped build left. */
const STAMP = ".mako-install.json"
/** One file per checkout that links into an install, naming it, so cleanup can ask each whether it still does. */
const USERS = ".users"
/** Bumped when what goes into a key changes, so installs made under the old meaning aren't taken for new ones. */
const KEY_VERSION = 1
/** A build that has held its lock this long belongs to a host that stopped. */
const LOCK_STALE_MS = 2 * 60 * 60_000
/** An install takes minutes at most; one still going after this is stuck. */
const BUILD_TIMEOUT_MS = 30 * 60_000
/** Linking takes milliseconds: waiting this long for another to finish linking or building beats answering busy. */
const LINK_WAIT_MS = 10_000
/** How long an install no checkout links to is kept, for a branch switched back to or a new worktree from the same main. */
export const UNUSED_INSTALL_KEEP_MS = 3 * 24 * 60 * 60_000

const StampSchema = z.lazy(() => z.object({
  key: z.string(),
  command: z.string(),
  inputs: z.array(z.string()),
  /** Output folders the install made, relative to its root, laid out as in a checkout. */
  entries: z.array(z.string()),
  builtAt: z.number(),
  tookMs: z.number(),
  /** The install it was cloned from before the command caught up, if any. */
  seed: z.string().optional(),
}))
export type InstallStamp = z.infer<typeof StampSchema>

/** Lockfiles whose folder's `package.json` files say what an install puts in `node_modules`. */
const LOCKFILES = new Set(["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"])

/** The fields of a `package.json` an install reads; the rest (exports, a description, test scripts) change nothing installed. */
const INSTALL_FIELDS = [
  "name", "version", "dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta",
  "bundleDependencies", "bundledDependencies", "overrides", "resolutions", "pnpm", "workspaces", "bin", "os", "cpu", "packageManager",
] as const
const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall", "prepare"] as const

/** A manifest as an install reads it: the install fields as JSON text, the workspace patterns, and the install scripts. */
interface InstallManifest {
  fields: string
  workspaces: string[]
  scripts: string[]
}

const ManifestSchema = z.lazy(() => z.looseObject({
  workspaces: z.union([z.array(z.string()), z.object({ packages: z.array(z.string()) }).transform((value) => value.packages)]).optional().catch(undefined),
  scripts: z.record(z.string(), z.string()).optional().catch(undefined),
}))
const LockedPackageSchema = z.lazy(() => z.looseObject({ version: z.string().optional(), resolved: z.string().optional(), integrity: z.string().optional(), link: z.boolean().optional(), optional: z.boolean().optional() }))
const NpmLockfileSchema = z.lazy(() => z.object({ packages: z.record(z.string(), LockedPackageSchema) }))
type NpmLockfile = z.infer<typeof NpmLockfileSchema>

/** A JSON file read through `schema`; undefined when it's missing, isn't JSON or doesn't fit. */
async function readParsed<T>(path: string, schema: z.ZodType<T>): Promise<T | undefined> {
  const text = await readFile(path, "utf8").catch(() => undefined)
  if (text === undefined) return undefined
  try {
    const parsed = schema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

async function readManifest(path: string): Promise<InstallManifest | undefined> {
  const raw = await readParsed(path, ManifestSchema)
  if (!raw) return undefined
  const fields = INSTALL_FIELDS.filter((name) => raw[name] !== undefined).map((name) => `${name}=${JSON.stringify(raw[name])}`)
  const scripts = INSTALL_SCRIPTS.flatMap((name) => raw.scripts?.[name] === undefined ? [] : [`${name}=${raw.scripts[name]}`])
  return { fields: [...fields, ...scripts].join("\n"), workspaces: raw.workspaces ?? [], scripts: INSTALL_SCRIPTS.flatMap((name) => raw.scripts?.[name] ?? []) }
}

async function readLockfile(path: string): Promise<NpmLockfile | undefined> {
  return readParsed(path, NpmLockfileSchema)
}

/** A workspace pattern's folders: an exact folder, or one `*` as its last part, which is how nearly every project writes them. */
async function workspaceFolders(folder: string, patterns: readonly string[]): Promise<string[]> {
  const found: string[] = []
  for (const pattern of patterns) {
    const clean = pattern.replace(/^\.\//, "").replace(/\/+$/, "")
    if (!clean.includes("*")) {
      found.push(clean)
      continue
    }
    const parent = dirname(clean)
    if (parent.includes("*") || basename(clean) !== "*") continue
    for (const entry of await readdir(join(folder, parent), { withFileTypes: true }).catch(() => [])) {
      if (entry.isDirectory() && entry.name !== "node_modules") found.push(join(parent, entry.name))
    }
  }
  return found
}

/** Each lockfile input's package manifests, relative to the checkout: its folder's own, and its workspaces'. */
async function manifestFiles(checkout: string, inputs: readonly string[]): Promise<string[]> {
  const files = new Set<string>()
  for (const input of inputs) {
    if (!LOCKFILES.has(basename(input))) continue
    const folder = dirname(input)
    const root = join(folder, "package.json")
    files.add(root)
    const manifest = await readManifest(join(checkout, root))
    for (const workspace of await workspaceFolders(join(checkout, folder), manifest?.workspaces ?? []))
      files.add(join(folder, workspace, "package.json"))
    if (basename(input) === "package-lock.json") {
      const lock = await readLockfile(join(checkout, input))
      for (const path of Object.keys(lock?.packages ?? {})) {
        if (path && !path.includes("node_modules/") && !path.startsWith("..") && !isAbsolute(path)) files.add(join(folder, path, "package.json"))
      }
    }
  }
  return [...files].sort()
}

/** The files install scripts name (`node scripts/patch.mjs`): what they do is part of what's installed. */
function scriptFiles(scripts: readonly string[]): string[] {
  return [...new Set(scripts.flatMap((text) => text.match(/[\w@./-]+\.(?:mjs|cjs|js|ts|mts|cts|sh|py)\b/g) ?? []))].sort()
}

/**
 * What a step's install depends on, as one key: the step itself, its inputs, and for a package lockfile the install
 * fields of every package manifest it covers and the files those manifests' install scripts run. Two checkouts with
 * the same key get the same packages from the step, so they can share one install.
 */
export async function installKey(git: Git, checkout: string, step: PrepareStep): Promise<string> {
  const hash = createHash("sha256")
  hash.update(`mako-install ${KEY_VERSION}\n${nodePlatform()} ${process.arch}\n${step.command}\n${JSON.stringify(step.outputs ?? [])}\n`)
  hash.update(await inputsDigest(git, checkout, step.inputs))
  for (const file of await manifestFiles(checkout, step.inputs)) {
    const manifest = await readManifest(join(checkout, file))
    if (!manifest) {
      hash.update(`missing ${file}\n`)
      continue
    }
    hash.update(`manifest ${file}\n${manifest.fields}\n`)
    for (const script of scriptFiles(manifest.scripts)) {
      const bytes = await readFile(join(checkout, dirname(file), script)).catch(() => undefined)
      if (bytes) hash.update(`script ${join(dirname(file), script)}\n`).update(bytes)
    }
  }
  return hash.digest("hex").slice(0, 32)
}

/** The folder a linked entry's packages are really in: Mako's marks followed, since a main checkout's own can be linked too. */
export async function realSource(path: string): Promise<string | undefined> {
  let at = path
  for (let hop = 0; hop < 8; hop += 1) {
    const info = await lstat(at).catch(() => undefined)
    if (!info?.isDirectory()) return undefined
    const mark = (await readFile(join(at, LINKED_MARK), "utf8").catch(() => undefined))?.trim()
    if (!mark) return at
    at = mark
  }
  return undefined
}

function inside(path: string, root: string): boolean {
  const inner = relative(root, path)
  return inner === "" || (!inner.startsWith("..") && !isAbsolute(inner))
}

/** What a checkout's outputs of one step hold now. */
export type HeldInstall =
  | { kind: "none" }
  /** Installed or cloned in the checkout itself: its own, which nothing here replaces. */
  | { kind: "own"; entries: string[] }
  | { kind: "shared"; key: string; entries: string[] }
  /** Linked somewhere else: the main checkout, in a worktree made before shared installs. */
  | { kind: "linked"; sources: string[]; entries: string[] }

/** The packages one npm lockfile names, by folder, with what makes each the same package. */
function lockedPackages(lock: NpmLockfile | undefined): Map<string, string> | undefined {
  if (!lock) return undefined
  return new Map(Object.entries(lock.packages).flatMap(([path, entry]) => path.includes("node_modules/")
    ? [[path, JSON.stringify([entry.version, entry.resolved, entry.integrity, entry.link])] as const]
    : []))
}

/**
 * Whether an npm install's packages are the ones its lockfile names, by npm's own record of what it installed
 * (`node_modules/.package-lock.json`): every package installed is the one locked, and every locked one that's missing
 * is optional, as another platform's binaries are. Undefined when there is no such record to read.
 */
export async function npmInstallMatches(lockfile: string, modules: string): Promise<boolean | undefined> {
  const [wanted, installed] = await Promise.all([readLockfile(lockfile), readLockfile(join(modules, ".package-lock.json"))])
  const want = lockedPackages(wanted)
  const have = lockedPackages(installed)
  if (!wanted || !want || !have) return undefined
  const optional = new Set(Object.entries(wanted.packages).flatMap(([path, entry]) => entry.optional ? [path] : []))
  for (const [path, held] of have) if (want.get(path) !== held) return false
  for (const path of want.keys()) if (!have.has(path) && !optional.has(path)) return false
  return true
}

/** The folders under `root` that `patterns` name, not looking inside one found: a package folder holds thousands of folders. */
async function outputFolders(root: string, patterns: readonly string[]): Promise<string[]> {
  const found: string[] = []
  const walk = async (folder: string) => {
    for (const entry of await readdir(join(root, folder), { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory() || entry.name === ".git" || entry.name === USERS) continue
      const path = folder ? `${folder}/${entry.name}` : entry.name
      if (patterns.some((pattern) => matchesGlob(path, pattern))) found.push(path)
      else if (entry.name !== "node_modules") await walk(path)
    }
  }
  await walk("")
  return found.sort()
}

/** The files Git would give a checkout of this tree as it is now: tracked and new ones, never what it ignores (installs, credentials). */
async function sourceFiles(git: Git, checkout: string): Promise<string[]> {
  const top = await git.readOutput(checkout, ["rev-parse", "--show-toplevel"]).then((text) => text.trim(), () => "")
  const roots = top && relative(top, checkout) === "" ? [checkout] : (await discoverRepositories(checkout)).roots
  const files = await Promise.all(roots.map(async (root) => {
    const listed = await git.readOutput(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
    const prefix = relative(checkout, root)
    return [...new Set(listed.split("\0").filter(Boolean))].map((path) => prefix ? join(prefix, path) : path)
  }))
  return files.flat()
}

/** `files` copied from `from` into `to`, cloned where the volume shares blocks; a file the tree no longer has is left out. */
async function copySource(from: string, to: string, files: readonly string[], scratch: string): Promise<void> {
  const disk = await physicalFiles()
  await Promise.all([...new Set(files.map((file) => dirname(file)))].map((folder) => mkdir(join(to, folder), { recursive: true })))
  const kinds = await mapLimit(files, 32, async (file) => ({ file, info: await disk.lstat(join(from, file)).catch(() => undefined) }))
  for (const { file, info } of kinds) if (info?.isSymbolicLink()) await symlink(await readlink(join(from, file)), join(to, file)).catch(() => {})
  const regular = kinds.filter(({ info }) => info?.isFile()).map(({ file }) => file)
  if (onMac()) await cloneFiles(regular.map((file) => [join(from, file), join(to, file)] as const), scratch, false)
  await mapLimit(regular, 32, async (file) => {
    if (await disk.lstat(join(to, file)).then(() => true, () => false)) return
    await disk.copyFile(join(from, file), join(to, file), constants.COPYFILE_FICLONE).catch(() => {})
  })
}

/** Npm's packages that differ between what `seed` holds and what `wanted` locks, so the install doesn't trust their old files. */
async function staleIn(seed: string, wanted: string, folder: string): Promise<string[] | undefined> {
  const [installed, locked] = await Promise.all([
    readLockfile(join(seed, ".package-lock.json")).then((record) => record ?? readLockfile(join(dirname(seed), "package-lock.json"))),
    readLockfile(wanted),
  ])
  const have = lockedPackages(installed)
  const want = lockedPackages(locked)
  if (!have || !want) return undefined
  const differ = [...new Set([...have.keys(), ...want.keys()])].filter((path) => have.get(path) !== want.get(path))
  return [...differ, "node_modules/.package-lock.json"].map((path) => join(folder, path))
}

/** Runs `command` in `cwd`, its output appended to `log`; rejects with the output's end when it fails. */
async function runInstall(command: string, cwd: string, env: NodeJS.ProcessEnv, log: string, background: boolean): Promise<void> {
  const shell = shellCommand(command)
  const [file, args] = background ? belowAgents(shell.file, shell.args) : [shell.file, shell.args]
  const out = createWriteStream(log, { flags: "a" })
  await new Promise<void>((resolve) => out.once("open", () => resolve()))
  try {
    await new Promise<void>((resolve, reject) => {
      // The host's own spawner: its stop scope ends the install's whole process group with the host.
      const child = hostSpawn(file, args, { cwd, env, stdio: ["ignore", out, out], windowsVerbatimArguments: shell.windowsVerbatimArguments, windowsHide: true })
      const timer = setTimeout(() => void processRunner.close(child, "SIGKILL").catch(() => {}), BUILD_TIMEOUT_MS)
      child.once("error", (error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.once("exit", (code, signal) => {
        clearTimeout(timer)
        if (code === 0) resolve()
        else reject(new Error(signal ? `${command} was stopped (${signal})` : `${command} exited with ${code}`))
      })
    })
  } catch (error) {
    const text = await readFile(log, "utf8").catch(() => "")
    throw new Error(`${errorMessage({ error })}:\n${text.split("\n").slice(-20).join("\n")}`, { cause: error })
  } finally {
    out.end()
  }
}

/** Removes everything under `root` but `kept` (relative paths) and what leads to them. */
async function keepOnly(root: string, kept: readonly string[]): Promise<void> {
  const keep = new Set(kept.map((path) => path.split(sep).join("/")))
  const disk = await physicalFiles()
  const trim = async (folder: string) => {
    for (const entry of await disk.readdir(join(root, folder), { withFileTypes: true }).catch(() => [])) {
      const path = folder ? `${folder}/${entry.name}` : entry.name
      if (keep.has(path)) continue
      if (entry.isDirectory() && [...keep].some((item) => item.startsWith(`${path}/`))) await trim(path)
      else await disk.rm(join(root, path), { recursive: true, force: true })
    }
  }
  await trim("")
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM"
  }
}

const LockOwnerSchema = z.lazy(() => z.object({ pid: z.number(), at: z.number() }))

/** Another host on this device is building or removing the install; it's taken again once that finishes. */
export class InstallBusy extends Error {}

/** What making a checkout's packages fit its own inputs came to. */
export type FitResult =
  | { kind: "current"; key: string; entries: string[] }
  | { kind: "linked"; key: string; built: boolean; tookMs: number; entries: string[] }
  /** The checkout's packages are its own; its install step runs over them as before. */
  | { kind: "own" }
  /** Another host builds the same install; asking again once it has finished links it. */
  | { kind: "building"; key: string; log: string }
  | { kind: "failed"; key: string; why: string }

export interface SharedInstallsOptions {
  /** The environment an install runs in. */
  env?: () => NodeJS.ProcessEnv
  now?: () => number
}

/**
 * This device's store of shared installs, one folder per key, on the same volume as the worktrees so a clone shares
 * blocks. Each is built once, at its final path (an install can write its own path into what it makes), and stamped
 * last; a checkout links into it only once it's whole, and nothing changes in it after.
 */
export class SharedInstalls {
  private readonly building = new Map<string, Promise<InstallStamp>>()
  private clones: Promise<boolean> | undefined

  readonly root: string
  private readonly options: SharedInstallsOptions

  constructor(root: string, options: SharedInstallsOptions = {}) {
    this.root = root
    this.options = options
  }

  folder(key: string): string {
    return join(this.root, key)
  }

  log(key: string): string {
    return join(this.root, `${key}.log`)
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  async stamp(key: string): Promise<InstallStamp | undefined> {
    const stamp = await readParsed(join(this.folder(key), STAMP), StampSchema)
    return stamp?.key === key ? stamp : undefined
  }

  /** Whether this volume clones a tree for the cost of its folders: APFS, Btrfs, XFS. Elsewhere a seed is a full copy. */
  sharesBlocks(): Promise<boolean> {
    this.clones ??= (async () => {
      if (onMac()) return true
      if (onWindows()) return false
      await mkdir(this.root, { recursive: true })
      const probe = join(this.root, `.probe-${randomUUID()}`)
      try {
        await writeFile(probe, "probe")
        await copyFile(probe, `${probe}.clone`, constants.COPYFILE_FICLONE_FORCE)
        return true
      } catch {
        return false
      } finally {
        await rm(probe, { force: true })
        await rm(`${probe}.clone`, { force: true })
      }
    })()
    return this.clones
  }

  /** What `checkout`'s outputs of `step` hold: links into an install here, links elsewhere, or its own. */
  async held(git: Git, checkout: string, step: PrepareStep): Promise<HeldInstall> {
    const entries = await matchedEntries(git, checkout, step.outputs ?? [])
    if (!entries.length) return { kind: "none" }
    const marks = await Promise.all(entries.map(async (entry) => (await readFile(join(checkout, entry, LINKED_MARK), "utf8").catch(() => ""))?.trim()))
    const sources = marks.filter(Boolean)
    if (sources.length < entries.length) return { kind: "own", entries }
    const keys = new Set(sources.map((source) => inside(source, this.root) ? relative(this.root, source).split(sep)[0] : undefined))
    const [key] = keys
    if (keys.size === 1 && key) return { kind: "shared", key, entries }
    return { kind: "linked", sources, entries }
  }

  /** Holds the key's lock while `work` runs: one host builds, links or removes an install at a time. */
  private async locked<T>(key: string, work: () => Promise<T>, waitMs = 0): Promise<T> {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const lock = join(this.root, `${key}.lock`)
    const until = Date.now() + waitMs
    for (let stale = 0; ; ) {
      try {
        await mkdir(lock)
        break
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
        const owner = await readParsed(join(lock, "owner.json"), LockOwnerSchema)
        const age = owner ? this.now() - owner.at : this.now() - (await stat(lock).then((info) => info.mtimeMs, () => 0))
        // A lock without its owner yet is one being taken this moment.
        const live = owner ? pidAlive(owner.pid) && age < LOCK_STALE_MS : age < 10_000
        if (live && Date.now() < until) {
          await new Promise((resolve) => setTimeout(resolve, 200))
          continue
        }
        if (live || stale > 2) throw new InstallBusy(`another host is working on the shared install ${key}`)
        stale += 1
        await rm(lock, { recursive: true, force: true })
      }
    }
    try {
      await writeFile(join(lock, "owner.json"), JSON.stringify({ pid: process.pid, at: this.now() }))
      return await work()
    } finally {
      await rm(lock, { recursive: true, force: true })
    }
  }

  /** Waits up to `ms` for another host's lock on `key` to go. */
  private async lockGone(key: string, ms: number): Promise<boolean> {
    const until = this.now() + ms
    while (await lstat(join(this.root, `${key}.lock`)).then(() => true, () => false)) {
      if (this.now() >= until) return false
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    return true
  }

  /**
   * The install for `key`, built from `checkout`'s files if it isn't here yet: the checkout's source cloned in, the
   * closest of `seeds`' packages cloned beside it with what its lockfile changed taken out, and the step's command run
   * there to catch up. Only the outputs and inputs stay. One build per key at a time, across hosts.
   */
  build(git: Git, checkout: string, step: PrepareStep, key: string, seeds: readonly string[], background = false): Promise<InstallStamp> {
    const running = this.building.get(key)
    if (running) return running
    const work = this.locked(key, async () => {
      const done = await this.stamp(key)
      if (done) return done
      const began = performance.now()
      const folder = this.folder(key)
      await (await physicalFiles()).rm(folder, { recursive: true, force: true })
      await mkdir(folder, { recursive: true })
      const log = this.log(key)
      await writeFile(log, `${new Date(this.now()).toISOString()} building the install for ${key} from ${checkout}\n`)
      try {
        await copySource(checkout, folder, await sourceFiles(git, checkout), join(this.root, `${key}.clones`))
        const seed = await this.seed(git, folder, step, seeds)
        await runInstall(step.command, folder, this.options.env?.() ?? process.env, log, background)
        const entries = await outputFolders(folder, step.outputs ?? [])
        if (!entries.length) throw new Error(`${step.command} made none of ${(step.outputs ?? []).join(", ")}`)
        await keepOnly(folder, [...entries, ...step.inputs])
        const stamp: InstallStamp = { key, command: step.command, inputs: step.inputs, entries, builtAt: this.now(), tookMs: Math.round(performance.now() - began) }
        if (seed) stamp.seed = seed
        await writeFile(join(folder, STAMP), JSON.stringify(stamp))
        hostLog("installs", "built a shared install", { key, tookMs: stamp.tookMs, seed: seed ?? "none", entries: entries.length })
        return stamp
      } catch (error) {
        await removeBelowAgents(folder)
        throw error
      }
    })
    const settled = work.finally(() => this.building.delete(key))
    this.building.set(key, settled)
    return settled
  }

  /**
   * Clones into `folder` the outputs of the first seed that has them, each a checkout or an install laid out like
   * one, and takes out of the clone what its npm lockfile changed. Returns the seed used.
   */
  private async seed(git: Git, folder: string, step: PrepareStep, seeds: readonly string[]): Promise<string | undefined> {
    for (const seed of seeds) {
      const stamp = inside(seed, this.root) ? await this.stamp(basename(seed)) : undefined
      const entries = stamp ? stamp.entries : await matchedEntries(git, seed, step.outputs ?? []).catch((): string[] => [])
      // Only outputs where the checkout's own tree has their folder: a seed can hold others (a folder set aside
      // beside its packages), and their packages aren't this install's.
      const placed = await Promise.all(entries.map(async (entry) => (await lstat(join(folder, dirname(entry))).catch(() => undefined))?.isDirectory() === true))
      const wanted = entries.filter((entry, index) => placed[index] && !entries.some((outer) => outer !== entry && entry.startsWith(`${outer}/`)))
      const sources = (await Promise.all(wanted.map(async (entry) => ({ entry, source: await realSource(join(seed, entry)) })))).filter((item): item is { entry: string; source: string } => Boolean(item.source))
      if (!sources.length) continue
      const pairs = sources.map(({ entry, source }): [string, string] => [source, join(folder, entry)])
      await Promise.all(pairs.map(([, to]) => mkdir(dirname(to), { recursive: true })))
      const cloned = await this.sharesBlocks() ? await cloneTrees(pairs, false) : pairs.map(() => false)
      for (const [index, { entry, source }] of sources.entries()) {
        const to = join(folder, entry)
        if (!cloned[index]) {
          // A full copy: only where the volume can't share blocks, and once per install, never per checkout.
          await (await physicalFiles()).rm(to, { recursive: true, force: true })
          await cpTree(source, to)
        }
        const lockfile = step.inputs.find((input) => basename(input) === "package-lock.json" && `${dirname(input)}/node_modules`.replace(/^\.\//, "") === entry)
        const stale = lockfile ? await staleIn(source, join(folder, lockfile), dirname(lockfile)) : undefined
        await prepareClone(to, source, entry, stale ?? [])
      }
      return seed
    }
    return undefined
  }

  /**
   * Points `checkout`'s outputs of the step at the install in `stamp`: each linked folder made beside its place and
   * renamed in, so a reader sees the old links or the new ones. The checkout's own caches in it (`.vite`) move over.
   */
  async link(checkout: string, stamp: InstallStamp, current: readonly string[]): Promise<void> {
    const folder = this.folder(stamp.key)
    const staging = join(dirname(checkout), CARRYING)
    await mkdir(staging, { recursive: true, mode: 0o700 })
    for (const entry of stamp.entries) {
      const to = join(checkout, entry)
      const made = join(staging, randomUUID())
      await linkEntry(folder, checkout, entry, made)
      const old = await lstat(to).catch(() => undefined)
      if (old) {
        if (!old.isDirectory() || !(await lstat(join(to, LINKED_MARK)).then(() => true, () => false))) {
          await rm(made, { recursive: true, force: true })
          throw new Error(`${entry} is this checkout's own, so it isn't replaced`)
        }
        for (const name of await readdir(to)) {
          if (name.startsWith(".") && name !== ".bin" && name !== LINKED_MARK && !(await lstat(join(made, name)).then(() => true, () => false)))
            await rename(join(to, name), join(made, name)).catch(() => {})
        }
        const aside = join(staging, randomUUID())
        await rename(to, aside)
        await rename(made, to)
        void removeBelowAgents(aside)
      } else {
        await mkdir(dirname(to), { recursive: true })
        await rename(made, to)
      }
    }
    // A linked folder the new install doesn't have (a workspace that lost its own packages) goes.
    for (const entry of current) {
      if (stamp.entries.includes(entry)) continue
      if (!(await lstat(join(checkout, entry, LINKED_MARK)).then(() => true, () => false))) continue
      const aside = join(staging, randomUUID())
      if (await rename(join(checkout, entry), aside).then(() => true, () => false)) void removeBelowAgents(aside)
    }
    await this.noteUser(stamp.key, checkout)
  }

  private async noteUser(key: string, checkout: string): Promise<void> {
    const users = join(this.folder(key), USERS)
    await mkdir(users, { recursive: true })
    const name = createHash("sha256").update(checkout).digest("hex").slice(0, 16)
    await writeFile(join(users, name), `${checkout}\n`)
    const now = new Date(this.now())
    await utimes(users, now, now).catch(() => {})
  }

  /**
   * Makes `checkout`'s outputs of a linked step hold what its own inputs install: nothing when they already do or
   * are the checkout's own; otherwise the install of its key, built first when no checkout has needed it before.
   * `seeds` are where a build may clone packages from, nearest first: usually the main checkout. `waitMs`: how long
   * to wait on another host building the same key before answering `building`.
   */
  async fit(git: Git, checkout: string, step: PrepareStep, seeds: readonly string[], options: { background?: boolean; waitMs?: number } = {}): Promise<FitResult> {
    const key = await installKey(git, checkout, step)
    const held = await this.held(git, checkout, step)
    if (held.kind === "own") return { kind: "own" }
    if (held.kind === "shared" && held.key === key && await this.stamp(key)) {
      await this.noteUser(key, checkout).catch(() => {})
      return { kind: "current", key, entries: held.entries }
    }
    const began = performance.now()
    let stamp = await this.stamp(key)
    const built = !stamp
    try {
      if (!stamp) {
        const nearest = [...held.kind === "shared" ? [this.folder(held.key)] : [], ...seeds, ...await this.recent(1)]
        stamp = await this.build(git, checkout, step, key, nearest, options.background)
      }
      const install = stamp
      await this.locked(key, () => this.link(checkout, install, held.kind === "none" ? [] : held.entries), LINK_WAIT_MS)
    } catch (error) {
      if (error instanceof InstallBusy) {
        if (await this.lockGone(key, options.waitMs ?? 0)) return this.fit(git, checkout, step, seeds, options)
        return { kind: "building", key, log: this.log(key) }
      }
      hostWarn("installs", "a shared install couldn't be made", { key, checkout, error: errorMessage({ error }) })
      return { kind: "failed", key, why: errorMessage({ error }) }
    }
    return { kind: "linked", key, built, tookMs: Math.round(performance.now() - began), entries: stamp.entries }
  }

  /** Whether `checkout`'s outputs of `step` are the install of its own key. */
  async fits(git: Git, checkout: string, step: PrepareStep): Promise<boolean> {
    return (await this.state(git, checkout, step)) === "fits"
  }

  /** `fits`: linked to its own key's install; `own`: the checkout's own packages; `stale`: linked elsewhere, or none. */
  async state(git: Git, checkout: string, step: PrepareStep): Promise<"fits" | "own" | "stale"> {
    const held = await this.held(git, checkout, step)
    if (held.kind === "own") return "own"
    return held.kind === "shared" && held.key === await installKey(git, checkout, step) && Boolean(await this.stamp(held.key)) ? "fits" : "stale"
  }

  /** The most recently built installs, newest first, as seeds for a key no checkout has had. */
  private async recent(count: number): Promise<string[]> {
    const keys = await this.keys()
    const stamps = (await Promise.all(keys.map((key) => this.stamp(key)))).filter((stamp): stamp is InstallStamp => Boolean(stamp))
    return stamps.sort((a, b) => b.builtAt - a.builtAt).slice(0, count).map((stamp) => this.folder(stamp.key))
  }

  private async keys(): Promise<string[]> {
    return (await readdir(this.root, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory() && /^[0-9a-f]{32}$/.test(entry.name)).map((entry) => entry.name)
  }

  /** The checkouts still linked into `key`'s install: each named in its users whose outputs still point there. */
  async users(key: string): Promise<string[]> {
    const users = join(this.folder(key), USERS)
    const live: string[] = []
    for (const name of await readdir(users).catch((): string[] => [])) {
      const checkout = (await readFile(join(users, name), "utf8").catch(() => "")).trim()
      const linked = checkout ? await this.linksInto(checkout, key) : false
      if (linked) live.push(checkout)
      else await rm(join(users, name), { force: true })
    }
    return live
  }

  private async linksInto(checkout: string, key: string): Promise<boolean> {
    const stamp = await this.stamp(key)
    for (const entry of stamp?.entries ?? []) {
      const mark = (await readFile(join(checkout, entry, LINKED_MARK), "utf8").catch(() => undefined))?.trim()
      if (mark && inside(mark, this.folder(key))) return true
    }
    return false
  }

  /**
   * Removes the installs no checkout links to any more once unused for `keepMs`, and what stopped builds left (a
   * folder never stamped, its log). Each is renamed out of the store under its lock, so no checkout links into one
   * being removed. Returns the keys removed.
   */
  async prune(keepMs = UNUSED_INSTALL_KEEP_MS): Promise<string[]> {
    const removed: string[] = []
    const now = this.now()
    for (const key of await this.keys()) {
      try {
        await this.locked(key, async () => {
          const stamp = await this.stamp(key)
          const folder = this.folder(key)
          const last = stamp ? Math.max(stamp.builtAt, await stat(join(folder, USERS)).then((info) => info.mtimeMs, () => 0)) : 0
          if (stamp && ((await this.users(key)).length || now - last < keepMs)) return
          const aside = join(this.root, `.removing-${randomUUID()}`)
          await rename(folder, aside)
          await rm(this.log(key), { force: true })
          removed.push(key)
          void removeBelowAgents(aside)
        })
      } catch (error) {
        if (!(error instanceof InstallBusy)) hostWarn("installs", "an unused shared install couldn't be removed", { key, error: errorMessage({ error }) })
      }
    }
    for (const entry of await readdir(this.root).catch((): string[] => [])) {
      if (entry.startsWith(".removing-")) void removeBelowAgents(join(this.root, entry))
      else if (entry.endsWith(".clones")) await rm(join(this.root, entry), { force: true })
    }
    if (removed.length) hostLog("installs", "removed shared installs no checkout uses", { count: removed.length })
    return removed
  }
}

/**
 * A plain recursive copy keeping links as they are, for a volume that can't clone. Windows can't copy a junction
 * without Developer Mode, so links are left out there: the step's install makes its workspace links again.
 */
async function cpTree(from: string, to: string): Promise<void> {
  const disk = await physicalFiles()
  const filter = onWindows() ? async (source: string) => !(await disk.lstat(source)).isSymbolicLink() : undefined
  await disk.cp(from, to, { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true, ...filter && { filter } })
}
