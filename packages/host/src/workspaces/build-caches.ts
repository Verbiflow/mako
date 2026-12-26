import { randomUUID } from "node:crypto"
import { lstat, open, readFile, realpath, rename } from "node:fs/promises"
import { basename, dirname, join, relative, resolve, sep } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import type { Git } from "@mako/git"
import { removeTree } from "../base/physical-files.js"
import { onWindows } from "../base/platform.js"
import { BUILD_CACHE_MIN_BYTES, CACHE_TAG_MAX_BYTES, CACHE_TAG_SIGNATURE } from "../contracts/done-builds.js"
import type { CacheSize, TreeWalks } from "./tree-walks.js"

/*
 * Build caches Mako may remove (`contracts/done-builds.ts`), recognised as T3 Code recognises them: a folder its own
 * tool tagged as a cache (https://bford.info/cachedir/), which, in a Git checkout, Git ignores by a rule naming that
 * folder itself. Nothing is chosen by its name alone: a `target` without a tag, or one Git tracks or ignores only file
 * by file, stays.
 */

/** A cache's walk reads at most this many entries; one bigger is kept, since a `.git` past the limit can't be ruled out. */
const CACHE_WALK_LIMIT = 2_000_000
/** Scratch is looked through this many folders down, at most this many folders a pass. */
const SCRATCH_DEPTH = 4
const SCRATCH_LIMIT = 20_000
/** The name a folder takes while it's removed, beside where it was; a pass finishes one a crash cut short. */
const ASIDE = /^\..+\.mako-removing-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

type GitRun = Pick<Git, "run">
type Walks = Pick<TreeWalks, "cacheSize" | "taggedFolders">

/** A checkout's repository as it stood when a cache in it was found; each removal checks it still stands so. */
export interface CacheRepository { root: string; gitDir: string; commonDir: string; head: string }

/** A cache folder found, and the repository whose rules ignore it (none in scratch outside any repository). */
export interface FoundCache {
  path: string
  repository?: CacheRepository
}

/** A folder itself, as the disk knows it: a folder made in its place, or reached by another way, isn't it. */
export interface FolderIdentity { device: string; inode: string; born?: string }

/** Whether `folder` holds a cache directory tag: a regular file of 4 KB or less that starts with the signature. */
export async function cacheTagged(folder: string): Promise<boolean> {
  const tag = join(folder, "CACHEDIR.TAG")
  const info = await lstat(tag).catch(() => undefined)
  if (!info?.isFile() || info.size > CACHE_TAG_MAX_BYTES) return false
  const file = await open(tag, "r").catch(() => undefined)
  if (!file) return false
  try {
    const start = Buffer.alloc(CACHE_TAG_SIGNATURE.length)
    const { bytesRead } = await file.read(start, 0, start.length, 0)
    return bytesRead === start.length && start.toString("latin1") === CACHE_TAG_SIGNATURE
  } finally {
    await file.close()
  }
}

/** The same folder as Git or the system names it: forward slashes and a drive's case don't make another one. */
function samePath(a: string, b: string): boolean {
  const left = resolve(a), right = resolve(b)
  return onWindows() ? left.toLowerCase() === right.toLowerCase() : left === right
}

/** Whether `folder` is itself, not reached through a link or a junction (its own or a parent's), and a folder. */
async function ownFolder(folder: string): Promise<boolean> {
  const info = await lstat(folder).catch(() => undefined)
  if (!info?.isDirectory() || info.isSymbolicLink()) return false
  const real = await realpath(folder).catch(() => undefined)
  return real !== undefined && samePath(real, folder)
}

/** The folder at `path` as the disk knows it; undefined for a link, a file or nothing. */
export async function folderIdentity(path: string): Promise<FolderIdentity | undefined> {
  const info = await lstat(path, { bigint: true }).catch(() => undefined)
  if (!info?.isDirectory() || info.isSymbolicLink()) return undefined
  return { device: String(info.dev), inode: String(info.ino), ...info.birthtimeNs > 0n && { born: String(info.birthtimeNs) } }
}

const sameIdentity = (a: FolderIdentity | undefined, b: FolderIdentity) => a?.device === b.device && a.inode === b.inode && a.born === b.born

/**
 * The repository at `root`: its own top (not a parent's), its Git folders and its HEAD; undefined when it isn't one or
 * Git can't say. With `main`, only a linked worktree of the repository at `main`: a folder replaced by a clone of its
 * own, or by the main checkout, isn't the worktree Mako made there.
 */
export async function repositoryAt(git: GitRun, root: string, main?: string): Promise<CacheRepository | undefined> {
  const read = (cwd: string) => git.run({ cwd, args: ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir", "HEAD"], read: true, idle: true })
    .then((result) => result.stdout.toString("utf8").trim().split(/\r?\n/), () => [])
  const [top, gitDir, commonDir, head] = await read(root)
  if (!top || !gitDir || !commonDir || !head || !samePath(top, root)) return undefined
  if (main !== undefined) {
    const [, , mainCommon] = await read(main)
    if (!mainCommon || !samePath(mainCommon, commonDir) || samePath(gitDir, commonDir)) return undefined
  }
  return { root, gitDir, commonDir, head }
}

/** A path inside `root` as Git's pathspecs name it, taken literally. */
const gitName = (root: string, path: string) => relative(root, path).split(sep).join("/")

/**
 * The tagged caches Git ignores by a rule for the folder itself in the checkout at `root` (a linked worktree of `main`,
 * when given). Git lists only folders that track nothing (HEAD counted as tracked, so a file taken out of the index
 * still counts), and never a link or a repository; it also lists a folder whose files each happen to be ignored, which
 * `check-ignore` then leaves out.
 */
export async function checkoutCaches(git: GitRun, root: string, main?: string): Promise<FoundCache[]> {
  const repository = await repositoryAt(git, root, main)
  if (!repository) return []
  const tagged: string[] = []
  for (const name of await ignoredFolders(git, root)) {
    const folder = join(root, name)
    if (await ownFolder(folder) && await cacheTagged(folder)) tagged.push(name)
  }
  const ignored = await ignoredByOwnRule(git, root, tagged)
  return tagged.filter((name) => ignored.has(name)).map((name) => ({ path: join(root, name), repository }))
}

/** The folders Git lists as wholly untracked and ignored, in all of `root` or only at `only`. */
async function ignoredFolders(git: GitRun, root: string, only?: string): Promise<string[]> {
  const listed = await git.run({
    cwd: root, read: true, idle: true, maxBytes: 16 * 1024 * 1024,
    args: ["-c", "core.quotePath=false", "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--with-tree=HEAD", ...only === undefined ? [] : ["--", `:(literal)${only}`]],
  }).catch(() => undefined)
  if (!listed || listed.truncated) return []
  return listed.stdout.toString("utf8").split("\0").flatMap((entry) => entry.endsWith("/") && !entry.includes("\uFFFD") ? [entry.slice(0, -1)] : [])
}

/** Which of `names` a rule ignores by naming the folder itself. */
async function ignoredByOwnRule(git: GitRun, root: string, names: readonly string[]): Promise<Set<string>> {
  if (!names.length) return new Set()
  const checked = await git.run({ cwd: root, read: true, idle: true, args: ["check-ignore", "-z", "--stdin"], input: names.map((name) => `${name}\0`).join(""), codes: [0, 1] }).catch(() => undefined)
  return new Set(checked?.stdout.toString("utf8").split("\0") ?? [])
}

/** The cache walk of the folder at `path`, told whether it's tagged as a cache now: only then may a clone in it go. */
async function measure(walks: Walks, path: string): Promise<CacheSize> {
  return walks.cacheSize(path, CACHE_WALK_LIMIT, { tagged: await cacheTagged(path) })
}

/** Whether `folder` is in a Git work tree: undefined when Git can't say, which keeps what's there. */
async function inWorkTree(git: GitRun, folder: string): Promise<boolean | undefined> {
  const result = await git.run({ cwd: folder, args: ["rev-parse", "--is-inside-work-tree"], read: true, idle: true, codes: [128] }).catch(() => undefined)
  if (!result) return undefined
  if (result.code === 0) return true
  return /not a git repository/i.test(result.stderr) ? false : undefined
}

/**
 * The caches in a Thread's scratch: each repository there as `checkoutCaches` finds them, and a tagged folder outside
 * any by its tag alone, unless scratch itself sits in a checkout, whose rules would then have to say, or Git can't say.
 */
export async function scratchCaches(git: GitRun, walks: Walks, root: string): Promise<FoundCache[]> {
  if (!await ownFolder(root)) return []
  const found = await walks.taggedFolders(root, SCRATCH_DEPTH, SCRATCH_LIMIT)
  const caches: FoundCache[] = await inWorkTree(git, root) === false ? found.tagged.map((path) => ({ path })) : []
  for (const repository of found.repositories) caches.push(...await checkoutCaches(git, repository))
  return caches
}

/**
 * Why `cache` mustn't go now, or nothing when it still may: its own tagged folder, its checkout the same repository at
 * the same HEAD with no Git lock held, and Git still ignoring the whole folder by a rule of its own, nothing in it
 * tracked; outside a checkout, still outside every one. Quick: read again just before the folder is moved aside.
 */
export async function cacheStands(git: GitRun, cache: FoundCache): Promise<string | undefined> {
  if (!await ownFolder(cache.path)) return "It's a link, or no longer there."
  if (!await cacheTagged(cache.path)) return "It's no longer tagged as a cache."
  const repository = cache.repository
  if (!repository) return await inWorkTree(git, dirname(cache.path)) === false ? undefined : "It's in a checkout now."
  const now = await repositoryAt(git, repository.root)
  if (!now || now.head !== repository.head || !samePath(now.gitDir, repository.gitDir) || !samePath(now.commonDir, repository.commonDir)) return "Its checkout moved on while it was looked at."
  for (const lock of ["index.lock", "locked"]) if (await lstat(join(repository.gitDir, lock)).then(() => true, () => false)) return "Git holds a lock on its checkout."
  const name = gitName(repository.root, cache.path)
  if (!(await ignoredFolders(git, repository.root, name)).includes(name) || !(await ignoredByOwnRule(git, repository.root, [name])).has(name)) return "Git no longer ignores all of it."
  return undefined
}

/**
 * Why `cache` mustn't go, or its bytes and identity when it may: `cacheStands`, and freeing at least
 * `BUILD_CACHE_MIN_BYTES` with no repository inside and every folder in it read.
 */
export async function cacheQualifies(git: GitRun, walks: Walks, cache: FoundCache): Promise<{ bytes: number; identity: FolderIdentity } | { kept: string }> {
  const kept = await cacheStands(git, cache)
  if (kept) return { kept }
  const identity = await folderIdentity(cache.path)
  if (!identity) return { kept: "It's a link, or no longer there." }
  const size = await measure(walks, cache.path)
  if (size.nestedGit) return { kept: "It holds a repository." }
  if (size.stopped) return { kept: size.stopped }
  if (size.bytes < BUILD_CACHE_MIN_BYTES) return { kept: "It's too small to be worth a rebuild." }
  return { bytes: size.bytes, identity }
}

const AsideSchema = z.lazy(() => z.object({
  version: z.literal(1),
  aside: z.array(z.object({ path: z.string(), device: z.string(), inode: z.string(), born: z.string().optional() }).strict()),
}).strict())
type Aside = z.infer<typeof AsideSchema>["aside"][number]

/**
 * Removes a cache folder: renamed aside in one step first (a rename needs no free space, so this works on a full disk,
 * where writing anything first would fail), then removed. `last` runs just before the rename and throws to keep it.
 * What was renamed must be the folder measured (`identity`), still tagged, and, walked again now that nothing reaches
 * it by its old name, hold no repository moved in since it was measured; otherwise it's put back. The folder aside is
 * written down after that with its identity, as far as the disk lets it, so a removal a crash cut short is finished by
 * the next pass (`finishCutRemovals`), and only for that same folder. It's looked at once more just before removal:
 * one put in its place during the walk is left where it is.
 */
export async function removeCache(path: string, identity: FolderIdentity, asideFile: string, walks: Walks, last: () => void): Promise<void> {
  const aside = join(dirname(path), `.${basename(path)}.mako-removing-${randomUUID()}`)
  const stillIt = async () => sameIdentity(await folderIdentity(aside), identity) && await ownFolder(aside) && await cacheTagged(aside)
  if (!sameIdentity(await folderIdentity(path), identity)) throw new Error("The folder was replaced while it was looked at.")
  last()
  await rename(path, aside)
  // What the rename took was at the folder's place a moment ago: if it isn't the folder measured, it goes back there.
  if (!await stillIt()) {
    const back = await rename(aside, path).then(() => "it was put back", () => `it was left at ${aside}`)
    throw new Error(`The folder changed as it was moved aside; ${back}.`)
  }
  const changed = await measure(walks, aside).then((size) => size.nestedGit ? "holds a repository now" : size.stopped ? "couldn't be read through again" : undefined, () => "couldn't be read through again")
  const record: Aside = { path: aside, ...identity }
  if (!changed) await noteAside(asideFile, (list) => [...list, record]).catch(() => undefined)
  // Looked at once more as the walk and the note end, just before the removal: a folder put in its place during
  // either is someone else's, and is neither removed nor moved.
  if (!await stillIt()) {
    await noteAside(asideFile, (list) => list.filter((entry) => entry.path !== aside)).catch(() => undefined)
    throw new Error(`The folder aside was replaced while it was walked; what's at ${aside} now is kept.`)
  }
  if (changed) {
    const back = await rename(aside, path).then(() => "it was put back", () => `it was left at ${aside}`)
    throw new Error(`The folder ${changed}; ${back}.`)
  }
  await removeTree(aside)
  await noteAside(asideFile, (list) => list.filter((entry) => entry.path !== aside)).catch(() => undefined)
}

/**
 * Each folder aside a removal left: removed when it's still the very folder that removal moved aside (by its name and
 * identity, birth time included, since an inode alone is reused at once on ext4), not a link, with no repository
 * inside, and still that folder once the walk that says so ends. Its tag may be gone, taken by the removal cut short;
 * then a build script's clone left in it keeps it, as anything untagged does.
 * A record no longer naming that folder, or one from a disk that keeps no birth time, is dropped and the folder kept.
 */
export async function finishCutRemovals(asideFile: string, walks: Walks): Promise<void> {
  for (const record of await readAside(asideFile)) {
    const still = async () => record.born !== undefined && sameIdentity(await folderIdentity(record.path), record) && ASIDE.test(basename(record.path)) && await ownFolder(record.path)
    let drop = !await still()
    if (!drop) {
      const size = await measure(walks, record.path).catch(() => undefined)
      if (!size || size.stopped) continue
      if (size.nestedGit || !await still()) drop = true
      else drop = await removeTree(record.path).then(() => true, () => false)
    }
    if (drop) await noteAside(asideFile, (list) => list.filter((entry) => entry.path !== record.path)).catch(() => undefined)
  }
}

async function readAside(file: string): Promise<Aside[]> {
  const text = await readFile(file, "utf8").catch(() => null)
  if (text === null) return []
  try {
    const parsed = AsideSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data.aside : []
  } catch {
    return []
  }
}

async function noteAside(file: string, change: (list: Aside[]) => Aside[]): Promise<void> {
  await writeFileAtomically(file, JSON.stringify({ version: 1, aside: change(await readAside(file)) }), { mode: 0o600 })
}
