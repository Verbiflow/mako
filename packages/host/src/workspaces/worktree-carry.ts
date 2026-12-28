import { locateGitDir } from "../base/checkout-location.js"
import type { BigIntStats } from "node:fs"
import { claimFiles, publishStaged, renameExclusive, sameEntry } from "../base/rename-exclusive.js"
import { hostCommand } from "../base/host-command.js"
import { randomUUID } from "node:crypto"
import { disk, diskFiles, removeTree } from "../base/physical-files.js"
import { present, presentOnly } from "../base/present.js"
import { basename, dirname, isAbsolute, join, matchesGlob, relative, resolve, sep } from "node:path"
import { z } from "zod"
import { belowAgents } from "../base/background-priority.js"
import type { Prepared } from "./thread-processes.js"
import type { SpareInstall } from "./spare-install.js"
import type { SharedInstalls } from "./shared-installs.js"
import { inputsDigest, type CarryEntry, type PrepareStep, type Recipe } from "./thread-recipe.js"
import { discoverRepositories } from "../git/index.js"
import type { Git } from "@mako/git"
import { onWindows, onLinux, onMac } from "../base/platform.js"
import { PROJECT_CHECKOUT_FILE } from "../contracts/thread-worktrees.js"
import type { CheckoutBorrowing } from "./checkout-borrowing.js"
import { errorMessage } from "../base/error-message.js"
import { hostWarn } from "../base/host-log.js"
import { mapLimit } from "@mako/protocol/map-limit"
import { cloneFile, copyTree } from "@mako/lazy/clone-file"
import { linkEntry as linkTo } from "../base/links.js"

// The disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs` opens an `.asar` it meets (every
// `node_modules/electron` holds one) as a folder, and keeps it open.
const { constants } = disk
const { copyFile, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, symlink, writeFile } = diskFiles

const execute = hostCommand

/** Beside a project's checkouts: output clones being made, renamed into place when whole. */
export const CARRYING = ".carrying"
/** Spare checkouts' folders are named with this, beside the Threads' worktrees. */
export const SPARE_PREFIX = ".spare-"

export function isSpareCheckout(path: string): boolean {
  return basename(path).startsWith(SPARE_PREFIX)
}
/** A clone takes seconds; one staged longer ago than this was left by a host that stopped. */
export const CARRYING_STALE_MS = 60 * 60_000

/**
 * One `clonefile(2)` per folder: APFS clones the whole tree in the kernel.
 * 85,331 files (2.2 GB) took 1.4 s and 26 MB, and the file-event service saw
 * a handful of events; `cp -c -R` clones file by file, 11.4 s and thousands
 * of events. Node can't call it, and JavaScript for Automation ships with
 * every Mac, so no helper binary is needed.
 */
const CLONE_TREES = `function run(argv) {
  ObjC.bindFunction("clonefile", ["int", ["char *", "char *", "unsigned int"]])
  const codes = []
  for (let i = 0; i + 1 < argv.length; i += 2) codes.push($.clonefile(argv[i], argv[i + 1], 1))
  return JSON.stringify(codes)
}`

/** What a new worktree's install steps can learn from the main checkout's. */
export interface CheckoutSetup {
  /** The project's recipe, saved in Mako or committed, for what a new worktree takes from the main one. */
  recipe(checkout: string): Promise<Recipe | undefined>
  prepared(checkout: string): Promise<Prepared>
  savePrepared(checkout: string, prepared: Prepared): Promise<void>
  forgetPrepared?(checkout: string): Promise<void>
  /** Runs a spare checkout's install steps in the background; without it, spares get cloned outputs only. */
  spareInstall?: SpareInstall
  /** This device's broker for what a worktree takes from its main checkout; without it, one kept in memory. */
  borrowing?: CheckoutBorrowing
  /** This device's shared installs, which a worktree's linked outputs reach; without them, the main checkout's. */
  installs?: SharedInstalls
}

/** One install step's outputs, cloned from the main checkout for the inputs they were made from. */
interface CarriedOutputs {
  command: string
  inputs: string[]
  digest: string
  /** Relative to the checkout. */
  entries: string[]
}

export interface OutputsCarry {
  carried: CarriedOutputs[]
  /** Why a step's outputs stayed behind, one sentence each. */
  skipped: string[]
}

/**
 * The project's own instruction files that Git doesn't check out, which every new checkout gets from the main one
 * beside the recipe's `carry`, recipe or not: the ones Git ignores (a person's `CLAUDE.local.md`, a repository that
 * ignores its `.cursor/rules`) and, in a project folder of several repositories, the ones beside them, outside every
 * repository (the folder's own `CLAUDE.md` or `AGENTS.md`). Without them a Thread's agent in a worktree reads less of
 * the project's instructions than one in the main checkout. Each name at any depth (`**`), and the folders' own names
 * as well, for a folder Git ignores whole, which its listing names once and never walks. They come under the same
 * grants as the recipe's carry, so a person who revoked those gets none of them either.
 */
export const INSTRUCTION_CARRY: readonly CarryEntry[] = [
  "CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", "AGENTS.local.md", "AGENTS.override.md", "GEMINI.md",
  ".claude/CLAUDE.md", ".claude/CLAUDE.local.md", ".claude/rules", ".cursor/rules",
].flatMap((name) => [`**/${name}`, ...name.includes("/") ? [name] : []]).map((path) => ({ path, link: false }))

/** The recipe's carry with the project's instruction files Git doesn't check out (`INSTRUCTION_CARRY`). */
export function withInstructionFiles(entries: readonly CarryEntry[]): CarryEntry[] {
  return [...entries, ...INSTRUCTION_CARRY.filter((file) => !entries.some((entry) => entry.path === file.path))]
}

/**
 * Everything `.gitignore` keeps out of a checkout, with an ignored folder
 * named once and never walked: 26 ms here with 85,331 installed files, where
 * asking for "ignored by these patterns" walks every one of them (220 ms).
 */
export async function ignoredEntries(git: Git, repoRoot: string, grants?: readonly BringEntry[]): Promise<string[]> {
  try {
    return await ignoredIn(git, repoRoot, grants)
  } catch (error) {
    // A project folder holding several repositories: each one's, under its folder, and what lies outside all of them, which no worktree checks out.
    const { roots } = await discoverRepositories(repoRoot)
    if (!roots.length || roots.includes(repoRoot)) throw error
    const inside = await Promise.all(roots.map(async (root) => {
      const prefix = relative(repoRoot, root).split(sep).join("/") + "/"
      const entries = await ignoredIn(git, root, grants, prefix).catch((): string[] => [])
      return entries.map((entry) => prefix + entry)
    }))
    const outside = await outsideRepositories(repoRoot, roots)
    const selected = grants ? await listedGrants(repoRoot, outside, grants.map(({ path }) => path)) : outside
    return [...inside.flat(), ...selected].sort()
  }
}

/** Expand only the named children of folders Git collapsed. A granted filename is never a new glob. */
async function listedGrants(root: string, listed: readonly string[], paths: readonly string[]): Promise<string[]> {
  const names = new Set(listed)
  const found: string[] = []
  for (const path of paths) {
    if (names.has(path)) {
      found.push(path)
      continue
    }
    for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
      if (!names.has(path.slice(0, slash))) continue
      if (await present(join(root, path))) found.push(path)
      break
    }
  }
  return found
}

/** Git can collapse a folder just before a child is added to the index. Discard a walk that crossed a change. */
async function ignoredIn(git: Git, root: string, grants?: readonly BringEntry[], prefix = ""): Promise<string[]> {
  if (!grants) return listIgnored(git, root)
  const paths = grants.filter(({ path }) => path.startsWith(prefix)).map(({ path }) => path.slice(prefix.length))
  if (!paths.length) return []
  const gitDir = await locateGitDir(root)
  if (!gitDir) throw new Error("Cannot locate the checkout index.")
  const stamp = async () => {
    const info = await lstat(join(gitDir, "index"), { bigint: true }).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
      throw error
    })
    return info ? `${info.ino}:${info.size}:${info.ctimeNs}:${info.mtimeNs}` : "-"
  }
  let before = await stamp()
  for (let attempt = 0; attempt < 2; attempt++) {
    const selected = await listedGrants(root, await listIgnored(git, root), paths)
    if (!selected.length) return []
    // Ask Git for effective excludes in one batch, including ancestor rules and core.excludesFile. The listing
    // checks tracking. check-ignore's own index match would interpret a literal name such as [a] as a pathspec.
    const input = selected.map((path) => `./${path}\0`).join("")
    const result = await git.run({ cwd: root, args: ["check-ignore", "--no-index", "-z", "--stdin"], input, read: true, codes: [0, 1] })
    const after = await stamp()
    if (before === after) return result.stdout.toString("utf8").split("\0").filter(Boolean).map((path) => path.slice(2))
    before = after
  }
  return []
}

async function listIgnored(git: Git, repoRoot: string): Promise<string[]> {
  return (await git.output(repoRoot, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"]))
    .split("\0")
    .map((entry) => entry.replace(/\/+$/, ""))
    .filter((entry) => entry && entry !== ".git" && !entry.startsWith(".git/"))
}

/** What a project folder holds outside its repositories, a folder holding none named once. */
async function outsideRepositories(root: string, repositories: readonly string[], folder = root): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
    const path = join(folder, entry.name)
    if (repositories.includes(path)) continue
    if (entry.isDirectory() && repositories.some((repository) => repository.startsWith(`${path}${sep}`)))
      found.push(...await outsideRepositories(root, repositories, path))
    else found.push(relative(root, path).split(sep).join("/"))
  }
  return found
}

/** Where Git answers for `pattern`: the repository, or in a project folder of several, the one the pattern points into. */
async function gitFor(git: Git, root: string, pattern: string): Promise<{ cwd: string; inside: string; pattern: string } | undefined> {
  if (await git.succeeds(root, ["rev-parse", "--git-dir"])) return { cwd: root, inside: "", pattern }
  for (const repository of (await discoverRepositories(root)).roots) {
    const inside = relative(root, repository).split(sep).join("/")
    if (pattern.startsWith(`${inside}/`)) return { cwd: repository, inside: `${inside}/`, pattern: pattern.slice(inside.length + 1) }
  }
  return undefined
}

/**
 * The main checkout's ignored entries a recipe names. A pattern matches an
 * entry as Git lists it; a plain path inside an ignored folder, such as
 * `config/local/settings.json`, is taken as it is.
 */
export async function matchedEntries(git: Git, repoRoot: string, patterns: readonly string[], listed?: Promise<string[]>): Promise<string[]> {
  if (!patterns.length) return []
  // Outside Git there are no worktrees to carry into. `listed`: the listing a caller already has under way, so the
  // entries of one carry are matched against one walk of the main checkout rather than one each.
  const ignored = await (listed ?? ignoredEntries(git, repoRoot).catch((): string[] => []))
  const found = new Set(ignored.filter((entry) => patterns.some((pattern) => matchesGlob(entry, pattern))))
  for (const pattern of patterns) {
    if (/[*?[\]{}]/.test(pattern)) {
      const prefix = pattern.slice(0, pattern.search(/[*?[\]{}]/))
      // Git collapses an ignored folder; ask only for a pattern aimed inside it.
      const asked = ignored.some((entry) => prefix.startsWith(`${entry}/`) && !matchesGlob(entry, pattern)) ? await gitFor(git, repoRoot, pattern) : undefined
      if (asked) {
        const nested = await git.output(asked.cwd, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--", `:(glob)${asked.pattern}`])
        for (const entry of nested.split("\0").filter(Boolean)) found.add(`${asked.inside}${entry}`)
      }
      continue
    }
    if (found.has(pattern)) continue
    if (ignored.some((entry) => pattern.startsWith(`${entry}/`)) && await present(join(repoRoot, pattern))) found.add(pattern)
  }
  return [...found].sort()
}

/** One walk for one phase. A grant names an actual entry, even when its name contains glob syntax. */
export async function ignoredSelection(git: Git, root: string, requests: readonly BringEntry[], kind: "pattern" | "grant") {
  const listed = requests.length ? ignoredEntries(git, root, kind === "grant" ? requests : undefined).catch((): string[] => []) : Promise.resolve<string[]>([])
  const names = new Set(await listed)
  return async (path: string): Promise<string[]> => {
    if (kind === "grant") return names.has(path) ? [path] : []
    if (!onWindows() && !/[^a-zA-Z0-9_./ -]/.test(path) && names.has(path)) return [path]
    return matchedEntries(git, root, [path], listed)
  }
}

/**
 * A Python virtual environment names its own folder in its scripts, so a
 * copy runs the main checkout's interpreter and packages without a word.
 * `pyvenv.cfg` marks one (PEP 405).
 */
function virtualEnvironment(path: string): Promise<boolean> {
  return present(join(path, "pyvenv.cfg"))
}

/** The entries under `root` that are Python virtual environments (`virtualEnvironment`), asked all at once. */
export function virtualEnvironments(root: string, entries: readonly string[]): Promise<string[]> {
  return presentOnly(entries, (entry) => join(root, entry, "pyvenv.cfg"))
}

export async function cloneTrees(pairs: Array<[string, string]>, background: boolean): Promise<boolean[]> {
  if (onMac()) {
    const [command, args] = background
      ? belowAgents("/usr/bin/osascript", ["-l", "JavaScript", "-e", CLONE_TREES, ...pairs.flat()])
      : ["/usr/bin/osascript", ["-l", "JavaScript", "-e", CLONE_TREES, ...pairs.flat()]]
    const { stdout } = await execute(command, args)
    const codes: unknown = JSON.parse(stdout.trim())
    return pairs.map((_, index) => Array.isArray(codes) && codes[index] === 0)
  }
  if (!onLinux()) return pairs.map(() => false)
  // A clone that can't be made leaves nothing, as `clonefile` doesn't: `cp --reflink=always` makes the folder, then
  // fails on its first file where the volume can't share blocks (ext4), and a copy into what it left was refused.
  const results: boolean[] = []
  for (const [from, to] of pairs) {
    const [command, args] = background ? belowAgents("cp", ["-a", "--reflink=always", from, to]) : ["cp", ["-a", "--reflink=always", from, to]]
    const cloned = await execute(command, args).then(() => true, () => false)
    if (!cloned) await rm(to, { recursive: true, force: true })
    results.push(cloned)
  }
  return results
}

/** Clones each pair in a list file, `clonefile` itself: Node's copy reports success on macOS and writes every byte. */
const CLONE_LISTED = `function run(argv) {
  ObjC.bindFunction("clonefile", ["int", ["char *", "char *", "unsigned int"]])
  const paths = JSON.parse(ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(argv[0], $.NSUTF8StringEncoding, null)))
  for (let i = 0; i + 1 < paths.length; i += 2) $.clonefile(paths[i], paths[i + 1], 1)
}`

/** Required copies, unlike optional Git and install hints. Keep the fast
 * whole-tree Mac batch. Elsewhere ask once per file, even in a mixed tree. */
export async function stageTrees(pairs: Array<[string, string]>, filter?: (path: string) => Promise<boolean>): Promise<void> {
  if (!pairs.length) return
  const cloned = onMac() && !filter ? await cloneTrees(pairs, false) : []
  for (const [index, [from, to]] of pairs.entries()) {
    if (!cloned[index]) await copyTree(from, to, diskFiles, filter)
  }
}

/** Clones single files, each to a place that doesn't exist yet. One that can't be cloned is left out, for Git to write. */
export async function cloneFiles(pairs: readonly (readonly [string, string])[], list: string, background: boolean): Promise<void> {
  if (!onMac()) {
    await mapLimit(pairs, 16, ([from, to]) => copyFile(from, to, constants.COPYFILE_FICLONE_FORCE).catch(() => {}))
    return
  }
  await writeFile(list, JSON.stringify(pairs.flat()), { mode: 0o600 })
  try {
    const script = ["-l", "JavaScript", "-e", CLONE_LISTED, list]
    const [command, args] = background ? belowAgents("/usr/bin/osascript", script) : ["/usr/bin/osascript", script]
    await execute(command, args)
  } finally {
    await rm(list, { force: true })
  }
}

/** Each tracked file's mode and blob, from `ls-tree -r -z` or `ls-files -s -z`; a file in a conflict is nobody's to clone. */
function trackedFiles(listing: string): Map<string, string> {
  const files = new Map<string, string>()
  for (const line of listing.split("\0")) {
    const tab = line.indexOf("\t")
    if (tab < 0) continue
    const [mode, second, third] = line.slice(0, tab).split(" ")
    // `ls-tree` says mode, type, blob; `ls-files` says mode, blob, stage.
    const blob = third && /^[0-9a-f]{40,64}$/.test(third) ? third : second
    if (third === "0" || third === blob) files.set(line.slice(tab + 1), `${mode} ${blob}`)
  }
  return files
}

/**
 * A spare's tracked files, cloned from the main checkout wherever that holds the same file, so a worktree shares
 * their blocks rather than writing them: `mako-backend` costs 59 MB of its own this way, and 694 MB written out. Only a
 * hint for Git, which still decides: the index is read and refreshed here, so each clone is hashed, and the `reset
 * --hard` that follows writes whatever is missing or came out different. Files changed in the main checkout, symlinks
 * and submodules are left to it, and on a volume that can't share blocks all of them are.
 */
export async function cloneTracked(git: Git, repoRoot: string, checkout: string, commit: string, background = false): Promise<void> {
  try {
    if (!await sharesBlocks(repoRoot, checkout)) return
    const [wanted, held, changed] = await Promise.all([
      git.readOutput(repoRoot, ["ls-tree", "-r", "-z", commit]),
      git.readOutput(repoRoot, ["ls-files", "-s", "-z"]),
      git.readOutput(repoRoot, ["status", "--porcelain", "-z", "--untracked-files=no", "--no-renames"]),
    ])
    const here = trackedFiles(held)
    const differs = new Set(changed.split("\0").map((entry) => entry.slice(3)))
    const same = [...trackedFiles(wanted)].flatMap(([path, file]) => here.get(path) === file && !differs.has(path) && file.startsWith("100") && !path.includes("\n") ? [path] : [])
    await Promise.all([...new Set(same.map((path) => dirname(path)))].map((folder) => mkdir(join(checkout, folder), { recursive: true })))
    await cloneFiles(same.map((path) => [join(repoRoot, path), join(checkout, path)]), `${checkout}.clones`, background)
    await git.output(checkout, ["read-tree", commit], background)
    await git.output(checkout, ["update-index", "-q", "--refresh"], background).catch(() => {})
  } catch (error) {
    hostWarn("worktrees", "a checkout's files couldn't be cloned, so Git writes them", { checkout, error: errorMessage({ error }) })
  }
}

/** Whether this volume shares blocks between copies; Linux only has a per-file answer, so ask with one of Git's files. */
async function sharesBlocks(repoRoot: string, checkout: string): Promise<boolean> {
  if (onMac()) return true
  if (!onLinux()) return false
  const probe = join(checkout, `.mako-clone-probe-${randomUUID()}`)
  try {
    // A linked checkout has a .git file. A project of several repositories has no .git of its own.
    const dotGit = join(repoRoot, ".git")
    const info = await lstat(dotGit).catch(() => undefined)
    if (!info && (await lstat(repoRoot)).dev !== (await lstat(checkout)).dev) return false
    const source = !info ? join(checkout, PROJECT_CHECKOUT_FILE) : info.isDirectory() ? join(dotGit, "HEAD") : dotGit
    await copyFile(source, probe, constants.COPYFILE_FICLONE_FORCE)
    return true
  } catch {
    return false
  } finally {
    await rm(probe, { force: true })
  }
}

/** In a linked folder of a checkout: the main checkout's folder its entries link to. */
export const LINKED_MARK = ".mako-linked"

/**
 * What tools keep for themselves in a package folder: no install makes these, and they hold what the tool last
 * learned, an account among it. A clone leaves them behind, so no worktree inherits another's.
 */
const TOOL_STATE = [".cache", ".mf"]

/** A package folder, linked package by package; how npm, pnpm and Yarn lay one out, not a guess about the project. */
function packageFolder(entry: string): boolean {
  return basename(entry) === "node_modules"
}

/** Only prune inside the unpublished clone. A package on the way down can itself link to a workspace. */
async function pruneClone(clone: string, entry: string, stale: readonly string[]): Promise<void> {
  const paths = stale.map((path) => relative(entry, path)).filter((path) => path && !path.startsWith("..") && !isAbsolute(path))
  await mapLimit(paths, 8, async (path) => {
    let folder = clone
    for (const part of path.split(sep).slice(0, -1)) {
      folder = join(folder, part)
      try {
        if (!(await lstat(folder)).isDirectory()) return
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return
        throw error
      }
    }
    // Electron's own `node:fs` reads an `.asar` as a folder and can't remove one (`node_modules/electron` has it).
    await diskFiles.rm(join(clone, path), { recursive: true, force: true })
  })
}

/** Absolute workspace links must still reach this checkout after a spare moves. Visit package links only. */
async function localPackageLinks(clone: string, from: string, root: string, scoped = false): Promise<void> {
  const items = await readdir(clone, { withFileTypes: true })
  await mapLimit(items, 16, async (item) => {
    const path = join(clone, item.name)
    if (!scoped && item.isDirectory() && (item.name === ".bin" || item.name.startsWith("@"))) {
      await localPackageLinks(path, join(from, item.name), root, true)
    } else if (item.isSymbolicLink()) {
      const target = await readlink(path)
      if (!isAbsolute(target) || !inside(target, root)) return
      await rm(path)
      await symlink(relative(from, target) || ".", path)
    }
  })
}

/** A clone of another checkout's links would still write through them after the install took ownership. */
export async function prepareClone(clone: string, from: string, entry: string, stale: readonly string[]): Promise<void> {
  const info = await lstat(clone)
  if (info.isSymbolicLink() || await present(join(clone, LINKED_MARK))) throw new Error(`${entry} is linked and needs a fresh install.`)
  if (!info.isDirectory()) return
  if (stale.length) await pruneClone(clone, entry, stale)
  if (!packageFolder(entry)) return
  for (const name of TOOL_STATE) if (await present(join(clone, name))) await removeBelowAgents(join(clone, name))
  const root = resolve(from, ...entry.split("/").map(() => ".."))
  await localPackageLinks(clone, from, root)
}

/**
 * The main checkout's `entry` linked into `checkout`, in milliseconds: a
 * file as one link to the main checkout's, a folder as a folder of this
 * checkout's own whose entries link to the main checkout's, so whatever is
 * made in it later stays this checkout's. A link in it that leads back
 * into the project, such as a workspace package, is copied as it is, so it
 * reaches this checkout's own code.
 *
 * A package folder links each package: scoped folders and `.bin`, whose
 * relative links reach this folder's packages, are made here, and other
 * dot entries are caches and the package manager's own state (`.vite`,
 * `.cache`, `.package-lock.json`), which stay each checkout's. An install
 * replaces a changed package's link with a folder of its own, but writes
 * through the link of a package that depends on it, into the main
 * checkout, so no install may run over the links (`ownPackages`).
 *
 * Built at `at`, which is renamed to the entry afterwards. Returns how
 * many links it made.
 */
export async function linkEntry(repoRoot: string, checkout: string, entry: string, at = join(checkout, entry)): Promise<number> {
  const from = join(repoRoot, entry)
  const to = at
  if (!(await lstat(from)).isDirectory()) {
    await linkTo(from, to)
    return 1
  }
  const packages = packageFolder(entry)
  let links = 0
  const place = async (source: string, target: string, asIs: boolean) => {
    const info = await lstat(source)
    if (info.isSymbolicLink()) {
      const text = await readlink(source)
      const reached = resolve(dirname(source), text)
      if (asIs || (inside(reached, repoRoot) && !inside(reached, from))) {
        const kept = isAbsolute(text) && inside(reached, repoRoot) ? relative(dirname(source), reached) || "." : text
        // Windows links by a junction or a hard link, which name their target whole: the one it reaches once in place.
        if (onWindows()) await linkTo(resolve(dirname(join(checkout, entry, relative(to, target))), kept), target)
        else await symlink(kept, target)
        links += 1
        return
      }
    }
    await linkTo(source, target)
    links += 1
  }
  await mkdir(to, { recursive: true })
  await Promise.all((await readdir(from)).map(async (name) => {
    if (name === LINKED_MARK || (packages && name.startsWith(".") && name !== ".bin")) return
    const source = join(from, name)
    const info = await lstat(source)
    if (packages && info.isDirectory() && (name === ".bin" || name.startsWith("@"))) {
      await mkdir(join(to, name))
      await Promise.all((await readdir(source)).map((inner) => place(join(source, inner), join(to, name, inner), name === ".bin")))
    } else await place(source, join(to, name), false)
  }))
  await writeFile(join(to, LINKED_MARK), `${from}\n`)
  return links
}

/** The main checkout's entry that `entry` of a checkout links to, if Mako linked it: a folder with its mark, or a link to the same path there. */
async function linkedTo(checkout: string, entry: string): Promise<string | undefined> {
  const path = join(checkout, entry)
  const info = await lstat(path).catch(() => undefined)
  if (info?.isDirectory()) return (await readFile(join(path, LINKED_MARK), "utf8").catch(() => undefined))?.trim() || undefined
  if (!info?.isSymbolicLink()) return undefined
  const target = await readlink(path).catch(() => "")
  return isAbsolute(target) && !inside(target, checkout) && target.endsWith(join(sep, entry)) ? target : undefined
}

/** Which entries `patterns` match in `checkout` link to the main checkout's. */
async function linkedPaths(git: Git, checkout: string, patterns: readonly string[]): Promise<string[]> {
  if (!patterns.length) return []
  const entries = await matchedEntries(git, checkout, patterns)
  return (await Promise.all(entries.map(async (entry) => ((await linkedTo(checkout, entry)) ? [entry] : [])))).flat()
}

/** Which of `steps`' outputs in `checkout` link to the main checkout's. */
export function linkedEntries(git: Git, checkout: string, steps: readonly PrepareStep[]): Promise<string[]> {
  return linkedPaths(git, checkout, steps.filter((step) => step.link).flatMap((step) => step.outputs ?? []))
}

/** Which of the recipe's carry entries in `checkout` link to the main checkout's. */
export function linkedCarry(git: Git, checkout: string, recipe: Pick<Recipe, "carry">): Promise<string[]> {
  return linkedPaths(git, checkout, (recipe.carry ?? []).filter((entry) => entry.link).map((entry) => entry.path))
}

/**
 * Each linked output in `checkout` made its own: a clone of the main
 * checkout's, swapped in whole, so an install can run there. Where the
 * volume can't clone, or the main checkout's copy is gone, the links go
 * and the install makes it in full. Returns each entry, and whether it was
 * cloned or only unlinked, which leaves it for the install to make.
 */
export async function ownPackages(git: Git, checkout: string, steps: readonly PrepareStep[]): Promise<Array<{ entry: string; cloned: boolean }>> {
  const entries = await linkedEntries(git, checkout, steps)
  if (!entries.length) return []
  const staging = join(dirname(checkout), CARRYING)
  await mkdir(staging, { recursive: true, mode: 0o700 })
  const staged = await Promise.all(entries.map(async (entry) => {
    const to = join(checkout, entry)
    const from = (await linkedTo(checkout, entry))!
    return { entry, from, to, clone: join(staging, randomUUID()), links: join(staging, randomUUID()) }
  }))
  const found = await presentOnly(staged, ({ from }) => from)
  const cloned = await cloneTrees(found.map(({ from, clone }) => [from, clone]), false)
  const owned: Array<{ entry: string; cloned: boolean }> = []
  for (const item of staged) {
    const index = found.indexOf(item)
    const made = index >= 0 && cloned[index] === true && await prepareClone(item.clone, item.from, item.entry, []).then(() => true, () => false)
    await rename(item.to, item.links)
    if (made) await rename(item.clone, item.to)
    else await rm(item.clone, { recursive: true, force: true })
    await rm(item.links, { recursive: true, force: true })
    owned.push({ entry: item.entry, cloned: made })
  }
  return owned
}

/** Only identities and the private folder name are journaled. Neither link targets nor contents cross the broker. */
export type CarryClaim = { name: string; folder: string; link: string; marker?: string }
type RecordClaim = (claim: CarryClaim) => Promise<void>

function claimIdentity(info: BigIntStats): string {
  if (!info.ino) throw new Error("Cannot identify this carry entry.")
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`
}

function markerVersion(info: BigIntStats): string {
  return `${info.mtimeNs}:${info.size}`
}

function matchesClaim(info: BigIntStats, claim: CarryClaim): boolean {
  if (claimIdentity(info) !== claim.link) return false
  return claim.marker === undefined ? info.isSymbolicLink() : info.isFile() && markerVersion(info) === claim.marker
}

/** POSIX unlink uses a private leaf for its last native check. Windows deletes by verified handle. */
function checkClaimDirectory(directory: BigIntStats): void {
  if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error("The carry claim folder was replaced.")
  if (onWindows()) return
  const owner = process.getuid?.()
  if (owner === undefined || directory.uid !== BigInt(owner) || (directory.mode & 0o777n) !== 0o700n)
    throw new Error("The carry claim folder is no longer private to this user.")
}

// A failed capture or a completed unlink can leave the original name pointing at someone else's empty folder.
async function removeClaimFolder(folder: string, directory: BigIntStats): Promise<void> {
  const current = await lstat(folder, { bigint: true })
  if (!current.isDirectory() || claimIdentity(current) !== claimIdentity(directory)) return
  checkClaimDirectory(current)
  await diskFiles.rmdir(folder)
}

/** Called under the broker lock after a stopped conversion. Leave a reused name or folder untouched. */
export async function recoverCarryClaim(checkout: string, claim: CarryClaim): Promise<void> {
  if (!claim.name.startsWith(".carry-claim-") || basename(claim.name) !== claim.name) throw new Error("Invalid carry claim folder.")
  const folder = join(dirname(checkout), claim.name)
  const lookup = async (path: string) => lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
    return undefined
  })
  const directory = await lookup(folder)
  if (!directory?.isDirectory() || claimIdentity(directory) !== claim.folder) return
  checkClaimDirectory(directory)
  // A prior recovery can itself have stopped between the private rename and unlink.
  for (const name of await readdir(folder)) {
    if (name !== "entry" && !name.startsWith("retiring-")) continue
    const path = join(folder, name)
    const current = await lookup(path)
    if (!current || !matchesClaim(current, claim)) continue
    const isolated = join(folder, `retiring-${randomUUID()}`)
    await claimFiles.capture(path, isolated, current, directory)
    const captured = await lookup(isolated)
    if (captured && matchesClaim(captured, claim)) await claimFiles.unlink(isolated, captured, directory)
  }
  try {
    await removeClaimFolder(folder, directory)
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return
    if (!(error instanceof Error && "code" in error && error.code === "ENOTEMPTY")) throw error
    // A helper still running after its host exited may have installed the link since the listing.
    for (const name of await readdir(folder)) {
      const remaining = await lookup(join(folder, name))
      if (remaining && matchesClaim(remaining, claim)) throw error
    }
  }
}

/** Claim only the observed link or marker. Never remove a writer's replacement to make room for our copy. */
async function takeLinked(checkout: string, path: string, expected: BigIntStats, place?: () => Promise<boolean>, record?: RecordClaim): Promise<boolean> {
  await checkDestination(checkout, relative(checkout, path))
  const current = await lstat(path, { bigint: true }).catch(() => undefined)
  if (!current || !sameEntry(expected, current) || current.ctimeNs !== expected.ctimeNs) return false
  const { folder, directory } = await claimFiles.create(dirname(checkout))
  const held = join(folder, "entry")
  try {
    checkClaimDirectory(directory)
    if (record) await record({
      name: basename(folder), folder: claimIdentity(directory), link: claimIdentity(expected),
      ...(expected.isFile() && { marker: markerVersion(expected) }),
    })
    try {
      await claimFiles.capture(path, held, expected, directory)
    } catch (error) {
      // A lost acknowledgement can still leave the verified live link outside its lease.
      const captured = await lstat(held, { bigint: true }).catch(() => undefined)
      if (captured?.isSymbolicLink() && sameEntry(expected, captured)) await claimFiles.unlink(held, captured, directory)
      throw error
    }
    const claimed = await lstat(held, { bigint: true })
    if (!sameEntry(expected, claimed) || claimed.mtimeNs !== expected.mtimeNs || claimed.size !== expected.size) {
      await renameExclusive(held, path, claimed)
      return false
    }
    // A claimed link is outside the checkout manifest. It must not survive a failed copy or a later revoke.
    await claimFiles.unlink(held, claimed, directory)
    return place ? await place() : true
  } catch (error) {
    if (await lstat(held).catch(() => undefined)) throw new Error(`Conversion stopped. The previous entry remains at ${held}.`, { cause: error })
    throw error
  } finally {
    await removeClaimFolder(folder, directory).catch(() => undefined)
  }
}

/**
 * A linked carry entry made this checkout's own, keeping whatever was made
 * in it here: each link to the main checkout's replaced by a clone of what
 * it reaches. Returns whether it was linked.
 */
async function ownLinked(checkout: string, entry: string, told?: Staged): Promise<boolean> {
  const to = join(checkout, entry)
  const original = await lstat(to, { bigint: true })
  const marker = original.isDirectory() ? await lstat(join(to, LINKED_MARK), { bigint: true }).catch(() => undefined) : undefined
  if (!original.isSymbolicLink() && !marker?.isFile()) return false
  const from = await linkedTo(checkout, entry)
  if (!from) return false
  const staging = join(dirname(checkout), CARRYING)
  await mkdir(staging, { recursive: true, mode: 0o700 })
  const links: Array<{ source: string; link: string; identity: BigIntStats }> = []
  if (!marker) links.push({ source: from, link: to, identity: original })
  else {
    const collect = async (inner: string, depth: number) => {
      for (const name of await readdir(join(to, inner))) {
        const link = join(to, inner, name)
        const info = await lstat(link, { bigint: true })
        const source = join(from, inner, name)
        if (info.isSymbolicLink() && (await readlink(link)) === source) links.push({ source, link, identity: info })
        else if (info.isDirectory() && depth === 0 && packageFolder(entry) && name.startsWith("@")) await collect(name, 1)
      }
    }
    await collect("", 0)
  }
  // A dangling link can resolve again. Journal every link under the same lease lock, even without a copy.
  const claim = (item: Pick<typeof links[number], "link" | "identity">, stage?: string, land?: () => Promise<boolean>) => {
    const take = (record?: RecordClaim) => takeLinked(checkout, item.link, item.identity, land, record)
    if (!told) return take()
    const path = relative(checkout, item.link).split(sep).join("/")
    return stage ? told(path, stage, take) : told(path, item.link, take, "retire")
  }
  const live = await presentOnly(links, ({ source }) => source)
  for (const item of links) if (!live.includes(item) && !await claim(item)) return false
  const staged = live.map((item) => ({ ...item, clone: join(staging, randomUUID()) }))
  let next = 0
  try {
    await stageTrees(staged.map(({ source, clone }) => [source, clone]))
    while (next < staged.length) {
      const item = staged[next++]
      const convert: Staged = (_path, stage, land) => claim(item, stage, land)
      if (!await landStaged(checkout, relative(checkout, item.link), item.clone, convert)) return false
    }
  } finally {
    // landStaged owns the cleanup of every clone that reached the grant callback.
    await Promise.all(staged.slice(next).map(({ clone }) => rm(clone, { recursive: true, force: true })))
  }
  return marker ? claim({ link: join(to, LINKED_MARK), identity: marker }) : true
}

function inside(path: string, root: string): boolean {
  const inner = relative(root, path)
  return inner === "" || (!inner.startsWith("..") && !isAbsolute(inner))
}

/**
 * A branch can replace a parent of an ignored file with a link. Check each parent before writing through it.
 * Add missing folders one at a time so a background carry never recreates a checkout that was just retired.
 */
async function checkDestination(checkout: string, entry: string, create = false): Promise<void> {
  const destination = join(checkout, entry)
  const outside = () => new Error(`${entry}'s destination points outside this worktree, so it wasn't brought.`)
  if (!inside(destination, checkout)) throw outside()
  let parent = checkout
  for (const part of relative(checkout, destination).split(sep).slice(0, -1)) {
    parent = join(parent, part)
    if (create) {
      try {
        await mkdir(parent)
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
      }
    }
    try {
      if (inside(await realpath(parent), checkout)) continue
    } catch (error) {
      if (!create && error instanceof Error && "code" in error && error.code === "ENOENT") return
      throw error
    }
    throw outside()
  }
}

/**
 * Told of each thing Mako is about to place, while it's still in Mako's staging folder beside the checkouts, where
 * nothing else writes: `relative` is where in the checkout it will land, `staged` where it is now. What's recorded
 * here is exactly what Mako made, before anything else can add to it. `land` puts it in place and says whether it
 * did; the one told decides whether it's called at all, and answers with whether it landed.
 * For retirement alone, the existing link is claimed under the lock but contributes no copy to the manifest.
 */
export type Staged = (relative: string, staged: string, land: (record?: RecordClaim) => Promise<boolean>, operation?: "retire") => Promise<boolean>

/** Claim the old name in a fresh private folder before removing it. A replacement stays for inspection. */
async function discardStaged(temporary: string, original: BigIntStats): Promise<void> {
  const current = await lstat(temporary, { bigint: true }).catch(() => undefined)
  if (!current || !sameEntry(original, current)) return
  const folder = await diskFiles.mkdtemp(join(dirname(dirname(temporary)), ".carry-discard-"))
  const claimed = join(folder, "entry")
  try {
    await rename(temporary, claimed)
    if (!sameEntry(original, await lstat(claimed, { bigint: true }))) throw new Error(`Staging changed during cleanup. The entry remains at ${claimed}.`)
    await rm(claimed, { recursive: true, force: true })
  } finally {
    await diskFiles.rmdir(folder).catch(() => undefined)
  }
}

/** Capture identity before the grant callback. A stopped publication may leave the old name free for reuse. */
async function landStaged(checkout: string, relative: string, temporary: string, staged?: Staged): Promise<boolean> {
  const original = await lstat(temporary, { bigint: true })
  let moved = false
  const land = async () => {
    await checkDestination(checkout, relative, true)
    const to = join(checkout, relative)
    const parent = original.isFile() ? undefined : await diskFiles.stat(dirname(to), { bigint: true })
    if (parent) await checkDestination(checkout, relative)
    if (staged && !sameEntry(original, await lstat(temporary, { bigint: true }))) throw new Error("The staged entry changed before publication.")
    const placed = await publishStaged(temporary, to, original, undefined, parent)
    moved = placed && !original.isFile()
    return placed
  }
  try {
    return await (staged ? staged(relative, temporary, land) : land())
  } finally {
    if (!moved) await discardStaged(temporary, original)
  }
}

/** Stage beside the checkout. A nested mount that can't accept a same-volume move fails closed. */
async function placeStaged(checkout: string, relative: string, build: (temporary: string) => Promise<void>, staged?: Staged): Promise<boolean> {
  const staging = join(dirname(checkout), CARRYING)
  await mkdir(staging, { recursive: true, mode: 0o700 })
  const temporary = join(staging, randomUUID())
  try {
    await build(temporary)
  } catch (error) {
    await rm(temporary, { recursive: true, force: true })
    throw error
  }
  return landStaged(checkout, relative, temporary, staged)
}

/** `entry` of the main checkout linked into `checkout`, built beside it and renamed in, so a reader sees all of it or none. */
async function placeLink(repoRoot: string, checkout: string, entry: string, staged?: Staged): Promise<boolean> {
  return placeStaged(checkout, entry, (temporary) => linkEntry(repoRoot, checkout, entry, temporary).then(() => undefined), staged)
}

/** A copy of `from` made at `to`, which doesn't exist yet: cloned where the volume can. */
async function copyInto(from: string, info: Awaited<ReturnType<typeof lstat>>, to: string, keepLink: boolean): Promise<void> {
  if (info.isSymbolicLink() && keepLink) await symlink(await readlink(from), to)
  else if (info.isFile() || info.isSymbolicLink()) await cloneFile(from, to, diskFiles)
  else if (info.isDirectory()) await stageTrees([[from, to]])
  else throw new Error(`${from} isn't a file or folder.`)
}

/** Only the broker supplies resolved names. Each placement then goes through its lease check. */
type Selection<T> = readonly T[] | { granted: readonly T[]; stage: (path: string, link: boolean) => Staged }

/** Entries `entries` match in the main checkout, each copied or linked; one a linking entry matches links. */
async function carriedEntries(git: Git, repoRoot: string, entries: readonly CarryEntry[], granted = false): Promise<Map<string, boolean>> {
  const ignored = !granted && entries.length ? ignoredEntries(git, repoRoot).catch((): string[] => []) : undefined
  const paths = (link: boolean) => {
    const names = entries.filter((entry) => entry.link === link).map((entry) => entry.path)
    return granted ? names.sort() : matchedEntries(git, repoRoot, names, ignored)
  }
  const [linked, copied] = await Promise.all([paths(true), paths(false)])
  return new Map([...copied.map((entry) => [entry, false] as const), ...linked.map((entry) => [entry, true] as const)])
}

/**
 * The files the recipe's `carry` names, from the main checkout, before the
 * agent starts: copied, or linked to the main checkout's. Entries the
 * checkout already has are left alone, so a retry never overwrites what the
 * Thread's agent wrote. With the broker's staging callback, the entries
 * are already granted paths. Returns the entries it placed.
 */
export async function carryFiles(git: Git, repoRoot: string, checkout: string, selection: Selection<CarryEntry>): Promise<string[]> {
  const entries = "granted" in selection ? selection.granted : selection
  const placed: string[] = []
  for (const [entry, link] of await carriedEntries(git, repoRoot, entries, "granted" in selection)) {
    const from = join(repoRoot, entry)
    const to = join(checkout, entry)
    if (await lstat(to).catch(() => undefined)) continue
    const info = await lstat(from).catch(() => undefined)
    if (!info || (info.isDirectory() && await virtualEnvironment(from))) continue
    if (!info.isFile() && !info.isDirectory() && !info.isSymbolicLink()) continue
    const staged = "granted" in selection ? selection.stage(entry, link) : undefined
    const landed = link
      ? await placeLink(repoRoot, checkout, entry, staged)
      // Another caller may place it meanwhile; landing never replaces what's there.
      : await placeStaged(checkout, entry, (temporary) => copyInto(from, info, temporary, !holdsCredentials(entry)), staged)
    if (landed) placed.push(entry)
  }
  return placed
}

export interface BringEntry {
  path: string
  link?: boolean
}

export interface BringReport {
  copied: string[]
  linked: string[]
  /** Linked before, now this worktree's own copies. */
  owned: string[]
  existing: string[]
  missing: string[]
}

/**
 * Ignored files from the main checkout, with no value reads and no
 * replacement of the worktree's own files. Copying an entry that's linked
 * makes it the worktree's own, keeping what was made in it here.
 * The broker passes concrete grants with its staging callback.
 */
export async function bringFiles(git: Git, repoRoot: string, checkout: string, selection: Selection<BringEntry>) {
  const entries = "granted" in selection ? selection.granted : selection
  const report: BringReport = { copied: [], linked: [], owned: [], existing: [], missing: [] }
  const selected = new Map<string, boolean>()
  const select = await ignoredSelection(git, repoRoot, entries, "granted" in selection ? "grant" : "pattern")
  for (const request of entries) {
    const matches = await select(request.path)
    if (!matches.length) report.missing.push(request.path)
    for (const path of matches) {
      if (selected.has(path) && selected.get(path) !== Boolean(request.link)) throw new Error(`Both copy and link were requested for ${path}. Choose one.`)
      selected.set(path, Boolean(request.link))
    }
  }
  // Validate every selection before copying any of it.
  for (const path of selected.keys()) {
    const source = await realpath(join(repoRoot, path))
    if (!inside(source, repoRoot)) throw new Error(`${path} points outside the main checkout, so it wasn't brought.`)
    if (await virtualEnvironment(source)) throw new Error(`${path} is a Python virtual environment. Run its install step in this worktree instead.`)
    await checkDestination(checkout, path)
  }
  for (const [path, link] of selected) {
    const staged = "granted" in selection ? selection.stage(path, link) : undefined
    const to = join(checkout, path)
    if (await lstat(to).catch(() => undefined)) {
      if (!link && (await ownLinked(checkout, path, staged))) report.owned.push(path)
      else report.existing.push(path)
      continue
    }
    if (link) {
      if (await placeLink(repoRoot, checkout, path, staged)) report.linked.push(path)
      else report.existing.push(path)
    } else {
      // Env files that happen to be symlinks still become independent copies.
      const source = await realpath(join(repoRoot, path))
      const info = await lstat(source)
      if (!info.isFile() && !info.isDirectory()) throw new Error(`${path} isn't a file or folder.`)
      if (await placeStaged(checkout, path, (temporary) => copyInto(source, info, temporary, false), staged)) report.copied.push(path)
      else report.existing.push(path)
    }
  }
  return report
}

/** What says a package is the same one: a vendored tarball can change under one version. */
const lockedPackage = z.lazy(() => z.object({ version: z.string().optional(), resolved: z.string().optional(), integrity: z.string().optional(), link: z.boolean().optional() }))
const NpmLockfile = z.lazy(() => z.object({ packages: z.record(z.string(), lockedPackage) }))

/**
 * What must go from a clone of the main checkout's installed packages before the install runs here: every folder two
 * npm lockfiles disagree on, and the record of what's installed. Left in place, \`npm install\` trusts them: on a real
 * \`mako-backend\` a vendored tarball kept its old files under a new lockfile, and npm recorded the new integrity.
 * Undefined unless every input is an npm lockfile both sides can read: nothing else can say what a clone got wrong.
 */
async function lockfilesApart(repoRoot: string, checkout: string, inputs: readonly string[]): Promise<string[] | undefined> {
  if (!inputs.length || !inputs.every((input) => basename(input) === "package-lock.json")) return undefined
  try {
    const apart = await Promise.all(inputs.map(async (input) => {
      const [there, here] = await Promise.all([repoRoot, checkout].map(async (root) => NpmLockfile.parse(JSON.parse(await readFile(join(root, input), "utf8"))).packages))
      const same = (path: string) => JSON.stringify(lockedPackage.parse(there![path] ?? {})) === JSON.stringify(lockedPackage.parse(here![path] ?? {}))
      const folder = dirname(input)
      const packages = [...new Set([...Object.keys(there!), ...Object.keys(here!)])].filter((path) => path.includes("node_modules/") && !same(path))
      return [...packages, "node_modules/.package-lock.json"].map((path) => join(folder, path))
    }))
    return apart.flat()
  } catch {
    return undefined
  }
}

/**
 * Each install step's outputs, cloned from the main checkout so its first
 * install only catches up. When the inputs are the same and the main checkout's
 * own record says the step passed with them, the new checkout's record says so
 * too and the step doesn't run there at all. Where they differ the step always
 * runs, over a clone of what its npm lockfiles agree on (`lockfilesApart`); with
 * any other lockfile nothing can say what's stale, so it installs in full.
 *
 * Copy-on-write only: where the volume can't share blocks, a copy would cost
 * the outputs' full size per worktree, so nothing is carried. Each entry is
 * cloned beside its place and renamed in, so a process reading the checkout
 * sees it whole or not at all, and one that installed first keeps its own.
 */
export async function carryOutputs(git: Git, repoRoot: string, checkout: string, steps: readonly PrepareStep[], records?: Pick<CheckoutSetup, "prepared" | "savePrepared" | "installs">, background = false): Promise<OutputsCarry> {
  const result: OutputsCarry = { carried: [], skipped: [] }
  const producing = steps.filter((step) => step.outputs?.length)
  if (!producing.length) return result
  const clones = await sharesBlocks(repoRoot, checkout)
  if (producing.some((step) => !step.link) && !clones)
    result.skipped.push("This volume can't share files between copies, so each would cost its full size; installs run in full here.")
  const staging = join(dirname(checkout), CARRYING)
  const main = records ? await records.prepared(repoRoot) : { done: {} }
  for (const step of producing) {
    if (!step.link && !clones) continue
    if (step.link && records?.installs) {
      // The shared install of this checkout's own inputs, never the main checkout's, which can be behind its lockfile.
      const fit = await records.installs.fit(git, checkout, step, [repoRoot], { background, waitMs: SHARED_WAIT_MS })
      if (fit.kind === "linked" || fit.kind === "current") {
        const here = await inputsDigest(git, checkout, step.inputs)
        result.carried.push({ command: step.command, inputs: step.inputs, digest: here, entries: fit.entries })
        const current = await records.prepared(checkout)
        if (!current.pending && current.done[step.command] !== here) await records.savePrepared(checkout, { ...current, done: { ...current.done, [step.command]: here } })
        continue
      }
      if (fit.kind === "own") continue
      result.skipped.push(fit.kind === "building"
        ? `${step.command}: another checkout is building the shared install for these inputs; this one links it at its next start.`
        : `${step.command}: the shared install for these inputs couldn't be built (${fit.why.split("\n")[0]}), so this checkout starts from the main checkout's.`)
      if (fit.kind === "building") continue
    }
    const [there, here] = await Promise.all([inputsDigest(git, repoRoot, step.inputs), inputsDigest(git, checkout, step.inputs)])
    const fits = there === here
    const stale = fits ? [] : clones ? await lockfilesApart(repoRoot, checkout, step.inputs) : undefined
    if (!stale) {
      result.skipped.push(`${step.command}: ${step.inputs.join(", ")} ${step.inputs.length === 1 ? "differs" : "differ"} from the main checkout's, so it installs here in full.`)
      continue
    }
    if (!fits) result.skipped.push(`${step.command}: ${step.inputs.join(", ")} ${step.inputs.length === 1 ? "differs" : "differ"} from the main checkout's, so it installs here, over a clone of what they agree on.`)
    const matched = await matchedEntries(git, repoRoot, step.outputs ?? [])
    const unsafe = await virtualEnvironments(repoRoot, matched)
    for (const entry of unsafe) result.skipped.push(`${entry} is a Python virtual environment, which names its own folder; it's made here instead.`)
    const already = await presentOnly(matched, (entry) => join(checkout, entry))
    const wanted = matched.filter((entry) => !unsafe.includes(entry) && !already.includes(entry))
    for (const entry of wanted) await checkDestination(checkout, entry)
    const entries: string[] = []
    // Links would be the main checkout's own outputs, which don't fit these inputs; a clone is this checkout's to change.
    if (step.link && fits) {
      for (const entry of wanted) {
        if (await placeLink(repoRoot, checkout, entry).catch(() => false)) entries.push(entry)
      }
      if (entries.length) result.carried.push({ command: step.command, inputs: step.inputs, digest: here, entries })
      continue
    }
    if (wanted.length) {
      const staged = wanted.map((entry) => ({ entry, from: join(repoRoot, entry), temporary: join(staging, randomUUID()) }))
      await mkdir(staging, { recursive: true, mode: 0o700 })
      const cloned = await cloneTrees(staged.map(({ from, temporary }) => [from, temporary]), background)
      for (const [index, { entry, from, temporary }] of staged.entries()) {
        if (!cloned[index]) {
          await rm(temporary, { recursive: true, force: true })
          continue
        }
        try {
          await prepareClone(temporary, from, entry, stale)
        } catch {
          await rm(temporary, { recursive: true, force: true })
          continue
        }
        // The install will make any output we couldn't place.
        if (await landStaged(checkout, entry, temporary).catch(() => false)) entries.push(entry)
      }
      if (entries.length < staged.length) result.skipped.push(`${step.command}: ${staged.length - entries.length} of its outputs couldn't be cloned on this volume.`)
    }
    // Outputs of other inputs are a head start, not a result: the step still runs, and fills in what goes here.
    if (!fits) continue
    if (entries.length) result.carried.push({ command: step.command, inputs: step.inputs, digest: here, entries })
    const whole = matched.length > 0 && !unsafe.length && entries.length === wanted.length && (await presentOnly(matched, (entry) => join(checkout, entry))).length === matched.length
    if (records && whole && main.done[step.command] === there) {
      const current = await records.prepared(checkout)
      // A run under way records its own outcome; claiming it done beneath it would outlive a failure.
      if (!current.pending && current.done[step.command] !== here)
        await records.savePrepared(checkout, { ...current, done: { ...current.done, [step.command]: here } })
    }
  }
  return result
}

/** Committed, value-free templates of an env file. */
const ENV_TEMPLATE = /^\.env\.(example|sample|template|defaults|dist)$/

/** Whether a file holds credentials by its name: env files, key files and the dotfiles that keep registry or database passwords. */
export function holdsCredentials(entry: string): boolean {
  const name = basename(entry).toLowerCase()
  if (ENV_TEMPLATE.test(name)) return false
  return name === ".env" || name.startsWith(".env.") || name === ".dev.vars" || name.startsWith(".dev.vars.")
    || [".envrc", ".npmrc", ".netrc", ".pgpass", "local.settings.json"].includes(name)
    || /\.(pem|key|p12|pfx|jks|keystore)$/.test(name) || /credential|secret|service-account/.test(name)
}

/** How long a new checkout waits on another host building the shared install it needs before leaving it to its first start. */
const SHARED_WAIT_MS = 10 * 60_000

/** Folders a project's own install fills with its packages, by name, whatever the language. */
const DEPENDENCY_FOLDERS = new Set(["node_modules", "bower_components", "jspm_packages", "vendor", "Pods", "Carthage", ".bundle", "elm-stuff", "deps"])

/** What a checkout lacks that the main checkout has and Git ignores: the files it needs that no checkout gets from Git. */
interface MissingEntries {
  credentials: string[]
  dependencies: string[]
}

/** A recipe covers the path itself, its contents or a glob match. Avoid compiling a glob per ignored file for ordinary paths. */
export function recipeCovers(patterns: readonly string[]): (entry: string) => boolean {
  const globs = patterns.filter((pattern) => /[^a-zA-Z0-9_./ -]/.test(pattern))
  return (entry) => patterns.some((pattern) => entry === pattern || entry.startsWith(`${pattern}/`))
    || globs.some((pattern) => matchesGlob(entry, pattern))
}

/**
 * The main checkout's ignored credentials files (by name) and dependency
 * folders that a new checkout wouldn't get from `recipe`, or, with
 * `checkout`, that this checkout doesn't have; less what the recipe leaves
 * to the main checkout. A Python virtual environment is left out: each
 * checkout's install makes its own.
 */
export async function missingEntries(git: Git, main: string, recipe: Pick<Recipe, "carry" | "prepare" | "leave"> | undefined, checkout?: string, listed?: readonly string[]): Promise<MissingEntries> {
  const ignored = listed ?? await ignoredEntries(git, main).catch((): string[] => [])
  const patterns = [...(recipe?.leave ?? []), ...(checkout ? [] : [...(recipe?.carry ?? []).map((entry) => entry.path), ...(recipe?.prepare ?? []).flatMap((step) => step.outputs ?? [])])]
  const covered = recipeCovers(patterns)
  const dependency = (entry: string) => DEPENDENCY_FOLDERS.has(basename(entry))
  const asked = ignored.filter((entry) => (holdsCredentials(entry) || dependency(entry)) && !covered(entry))
  const found = checkout ? await presentOnly(asked, (entry) => join(checkout, entry)) : []
  const missing = asked.filter((entry) => !found.includes(entry))
  const environments = await virtualEnvironments(main, missing.filter(dependency))
  const credentials = missing.filter((entry) => holdsCredentials(entry))
  const dependencies = missing.filter((entry) => dependency(entry) && !environments.includes(entry))
  // A dependency folder inside another names the same install once.
  return { credentials, dependencies: dependencies.filter((entry) => !dependencies.some((outer) => entry.startsWith(`${outer}/`))) }
}

/** The missing entries as a phrase, or nothing when none are. */
export function missingText(missing: MissingEntries): string | undefined {
  const listed = (entries: string[]) => entries.length > 6 ? `${entries.slice(0, 6).join(", ")} and ${entries.length - 6} more` : entries.join(", ")
  const parts = [
    missing.credentials.length ? `${listed(missing.credentials)} (credentials, by ${missing.credentials.length === 1 ? "its name" : "their names"})` : undefined,
    missing.dependencies.length ? `${listed(missing.dependencies)} (installed packages)` : undefined,
  ].filter(Boolean)
  return parts.length ? parts.join(" and ") : undefined
}

/** What `clonefile` manages (85,331 files in 1.4 s, above): what a cloned folder costs each new worktree. */
const CLONED_FILES_PER_SECOND = 60_000
/** A copied folder that costs each new worktree this long is worth a word about linking it. */
const WORTH_LINKING_MS = 1_000
/** How long a save waits to count what it copies; past it, the report leaves the numbers out. */
const COUNT_MS = 5_000

interface Size {
  files: number
  bytes?: number
}

/** How many files the main checkout's `entries` hold and their size, or nothing once counting takes longer than `COUNT_MS`. */
async function sizeOf(repoRoot: string, entries: readonly string[]): Promise<Size | undefined> {
  const paths = entries.map((entry) => join(repoRoot, entry))
  const deadline = Date.now() + COUNT_MS
  const counting = (async () => {
    let files = 0
    const folders: string[] = []
    for (const path of paths) {
      const info = await lstat(path).catch(() => undefined)
      if (info?.isDirectory()) folders.push(path)
      else if (info) files += 1
    }
    while (folders.length) {
      if (Date.now() > deadline) return undefined
      const batch = folders.splice(0, 64)
      for (const [index, found] of (await Promise.all(batch.map((folder) => readdir(folder, { withFileTypes: true }).catch(() => [])))).entries()) {
        for (const item of found) {
          if (item.isDirectory()) folders.push(join(batch[index]!, item.name))
          else files += 1
        }
      }
    }
    return files
  })()
  const sizing = execute("du", ["-skc", ...paths], { timeout: COUNT_MS })
    .then(({ stdout }) => Number(stdout.trim().split("\n").at(-1)?.split("\t")[0]) * 1024, () => undefined)
  const [files, bytes] = await Promise.all([counting, sizing])
  if (files === undefined) return undefined
  return bytes !== undefined && Number.isFinite(bytes) ? { files, bytes } : { files }
}

function sizeText(size: Size): string {
  const files = `${size.files.toLocaleString("en-US")} ${size.files === 1 ? "file" : "files"}`
  if (size.bytes === undefined) return files
  const bytes = size.bytes >= 1e9 ? `${(size.bytes / 1e9).toFixed(1)} GB` : size.bytes >= 1e6 ? `${Math.round(size.bytes / 1e6)} MB` : `${Math.max(1, Math.round(size.bytes / 1e3))} KB`
  return `${files}, ${bytes}`
}

function cloneText(size: Size): string {
  const ms = (size.files / CLONED_FILES_PER_SECOND) * 1000
  return ms < WORTH_LINKING_MS ? "under a second" : `about ${(ms / 1000).toFixed(1)} s`
}

/** Whether Git tracks anything `pattern` names in the main checkout. */
async function tracked(git: Git, repoRoot: string, pattern: string): Promise<boolean> {
  const asked = await gitFor(git, repoRoot, pattern)
  if (!asked) return false
  const spec = /[*?[\]{}]/.test(asked.pattern) ? `:(glob)${asked.pattern}` : asked.pattern
  return (await git.output(asked.cwd, ["ls-files", "-z", "--", spec]).catch(() => "")).length > 0
}

/**
 * What a recipe's `carry` and `outputs` find in the main checkout, for the
 * agent saving it: what each new worktree gets, what that costs, and what
 * links share. A Python virtual environment is refused, since a copy of one
 * quietly runs the main checkout's; so is a link to files Git tracks, which
 * every checkout has on its own branch.
 */
export async function carryReport(git: Git, recipe: Recipe, repoRoot: string): Promise<string[]> {
  const listed = (entries: string[]) => entries.length > 6 ? `${entries.slice(0, 6).join(", ")} and ${entries.length - 6} more` : entries.join(", ")
  const isAre = (entries: readonly unknown[]) => (entries.length === 1 ? "is" : "are")
  const refuse = async (entries: string[]) => {
    const unsafe = await virtualEnvironments(repoRoot, entries)
    if (unsafe.length)
      throw new Error(`Not saved: ${listed(unsafe)} ${unsafe.length === 1 ? "is a Python virtual environment, which names its own folder" : "are Python virtual environments, which name their own folders"}, so a copy would run the main checkout's packages. Leave it out of carry and outputs; the install step (such as uv sync) makes one in each checkout.`)
  }
  const lines: string[] = []
  const wanted = recipe.carry ?? []
  if (wanted.length) {
    const entries = await carriedEntries(git, repoRoot, recipe.carry ?? [])
    await refuse([...entries.keys()])
    for (const { path } of wanted.filter((entry) => entry.link)) {
      if ([...entries.keys()].some((entry) => entry === path || matchesGlob(entry, path))) continue
      if (await tracked(git, repoRoot, path))
        throw new Error(`Not saved: carry links ${path}, which Git tracks, so every checkout has its own on its own branch, and a link would put this Thread's edits in the main checkout's. Mako links only files Git ignores. Leave it out of carry; to read the main checkout's copy, read it at ${join(repoRoot, path)}.`)
    }
    const copies = [...entries].filter(([, link]) => !link).map(([entry]) => entry)
    const links = [...entries].filter(([, link]) => link).map(([entry]) => entry)
    const unmatched = wanted.filter(({ path }) => ![...entries.keys()].some((entry) => entry === path || matchesGlob(entry, path))).map(({ path }) => path)
    if (copies.length) lines.push(`A new worktree gets copies of these from the main checkout before its agent starts: ${listed(copies)}.`)
    const folders = (await Promise.all(copies.map(async (entry) => ((await lstat(join(repoRoot, entry)).catch(() => undefined))?.isDirectory() ? [entry] : [])))).flat()
    for (const [index, size] of (await Promise.all(folders.map((entry) => sizeOf(repoRoot, [entry])))).entries()) {
      if (!size || (size.files / CLONED_FILES_PER_SECOND) * 1000 < WORTH_LINKING_MS) continue
      lines.push(`${folders[index]} is ${sizeText(size)}, and copying it costs each new worktree ${cloneText(size)}. If nothing the app or an agent runs writes into it, {"path": "${folders[index]}", "link": true} shares the main checkout's instead, at once.`)
    }
    if (links.length)
      lines.push(`A new worktree links ${listed(links)} to the main checkout's instead of copying ${links.length === 1 ? "it" : "them"}, so a write into ${links.length === 1 ? "it" : "one"} changes the main checkout's for every Thread. recipe_publish fails if anything writes through the links while it proves the recipe; set "link": false on what the app or an agent writes into.`)
    const credentials = [...entries.keys()].filter(holdsCredentials)
    if (credentials.length)
      lines.push(`${listed(credentials)} ${credentials.length === 1 ? "holds credentials by its name" : "hold credentials by their names"}: Mako brings ${credentials.length === 1 ? "it" : "them"} as ${credentials.length === 1 ? "it is" : "they are"}. Never open, print or copy ${credentials.length === 1 ? "it" : "them"} yourself, and never ask the user to paste a value.`)
    if (unmatched.length)
      lines.push(`carry: nothing Git ignores in the main checkout (${repoRoot}) matches ${unmatched.join(", ")} yet; files Git tracks come with every checkout anyway.`)
  }
  for (const step of recipe.prepare) {
    if (!step.outputs?.length) continue
    const entries = await matchedEntries(git, repoRoot, step.outputs)
    await refuse(entries)
    const when = `when ${step.inputs.join(", ")} ${isAre(step.inputs)} the same there`
    if (!entries.length) lines.push(`${step.command}: nothing Git ignores in the main checkout matches ${step.outputs.join(", ")} yet; once the step has run there, new worktrees get them.`)
    else if (step.link)
      lines.push(`${step.command}: a new worktree's ${listed(entries)} link each entry to the main checkout's ${when}, so it starts without running the step. Nothing may write into them: Mako gives the worktree its own copy before the step runs there, and recipe_publish fails if anything else writes through the links while it proves the recipe. Set "link": false for outputs the app or its builds write into, such as a build cache, or that a tool won't follow out of the project; app_start restart and app_check "full" show the app runs on them.`)
    else {
      const size = await sizeOf(repoRoot, entries)
      lines.push(`${step.command}: ${listed(entries)}${size ? ` (${sizeText(size)})` : ""} ${isAre(entries)} cloned into a new worktree ${when}${size ? `, ${cloneText(size)} each time` : ""}.`)
    }
  }
  const missing = missingText(await missingEntries(git, repoRoot, recipe))
  if (missing)
    lines.push(`A new worktree won't get ${missing}, which the main checkout has and Git ignores. Decide each one: carry a file the app, its checks or an agent reads (copied, so a Thread's change stays its own); a prepare step whose outputs name a dependency folder, so a new worktree links the main checkout's instead of installing; or leave, for one that stays the main checkout's on purpose, such as production keys. recipe_publish proves the recipe in this Thread's checkout, which may have these already, so it can't tell. worktree_status lists every ignored path.`)
  return lines
}

/** What a worktree's links reach in the main checkout: each entry the recipe links, and whether it's a folder. */
export interface LinkReach {
  root: string
  entries: { entry: string; folder: boolean }[]
}

export async function linkReach(git: Git, repoRoot: string, recipe: Recipe): Promise<LinkReach> {
  const root = await realpath(repoRoot).catch(() => repoRoot)
  const patterns = [
    ...(recipe.carry ?? []).filter((entry) => entry.link).map((entry) => entry.path),
    ...recipe.prepare.filter((step) => step.link).flatMap((step) => step.outputs ?? []),
  ]
  const entries = await Promise.all((await matchedEntries(git, repoRoot, patterns)).map(async (entry) => {
    const info = await lstat(join(root, entry)).catch(() => undefined)
    return info && !(await virtualEnvironment(join(root, entry))) ? [{ entry, folder: info.isDirectory() }] : []
  }))
  return { root, entries: entries.flat() }
}

/**
 * Of the changed `paths`, those in what a
 * worktree's links reach in the main checkout, relative to it: written
 * through a link, or in the main checkout where every linked worktree sees
 * it. What each checkout keeps its own doesn't count: a linked folder's
 * mark, and a package folder's caches and package manager state.
 */
export function throughLinks(reach: LinkReach, paths: readonly string[]): string[] {
  const found = paths.filter((path) => reach.entries.some(({ entry, folder }) => {
    const inner = relative(join(reach.root, entry), path)
    if (inner.startsWith("..") || isAbsolute(inner)) return false
    if (!folder) return inner === ""
    const [first] = inner.split(sep)
    return Boolean(first) && first !== LINKED_MARK && !(packageFolder(entry) && first!.startsWith("."))
  }))
  return [...new Set(found.map((path) => relative(reach.root, path)))].sort()
}

/**
 * The names `du` leaves out of a checkout's own size: output folders cloned in
 * share the main checkout's blocks. Only plain names; `du` would read `dist/*`'s
 * `*` as everything.
 */
export function outputNames(recipe: Recipe | undefined): string[] {
  const names = (recipe?.prepare ?? []).flatMap((step) => step.outputs ?? []).map((pattern) => basename(pattern))
  return [...new Set(names.filter((name) => name && !/[*?[\]{}]/.test(name)))]
}

/** A checkout's own size, in the background band, without the named output folders. */
export async function ownBytes(path: string, skipped: readonly string[] = []): Promise<number | null> {
  const skip = skipped.flatMap((name) => onMac() ? ["-I", name] : [`--exclude=${name}`])
  const [command, args] = belowAgents("du", ["-sk", ...skip, path])
  const kilobytes = Number((await execute(command, args).then(({ stdout }) => stdout, () => "")).split("\t")[0])
  return Number.isFinite(kilobytes) && kilobytes > 0 ? kilobytes * 1024 : null
}

/** Deletes a tree in the background band; tens of thousands of files take seconds nobody should wait for. */
export async function removeBelowAgents(path: string): Promise<void> {
  // Windows has no /bin/rm (and would read the path from the drive's root): Node removes it.
  if (onWindows()) return removeTree(path, { force: true, maxRetries: 5 })
  const [command, args] = belowAgents("/bin/rm", ["-rf", path])
  await execute(command, args).catch(() => removeTree(path, { force: true }))
}
