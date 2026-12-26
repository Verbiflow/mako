import { randomUUID } from "node:crypto"
import { lstat, open, readFile, realpath, rename } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import type { Git } from "@mako/git"
import { removeTree } from "../base/physical-files.js"
import { onWindows } from "../base/platform.js"
import { BUILD_CACHE_MIN_BYTES, CACHE_TAG_MAX_BYTES, CACHE_TAG_SIGNATURE } from "../contracts/done-builds.js"
import type { TreeWalks } from "./tree-walks.js"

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

/** A cache folder found, and the repository whose rules ignore it (none in scratch outside any repository). */
export interface FoundCache {
  path: string
  repository?: { root: string; gitDir: string; head: string }
}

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

/** Whether `folder` is itself, not reached through a link or a junction, and a folder. */
async function ownFolder(folder: string): Promise<boolean> {
  const info = await lstat(folder).catch(() => undefined)
  if (!info?.isDirectory() || info.isSymbolicLink()) return false
  const real = await realpath(folder).catch(() => undefined)
  return real !== undefined && samePath(real, folder)
}

/** The repository at `root`: its own top (not a parent's), its Git folder and its HEAD; undefined when it isn't one. */
export async function repositoryAt(git: GitRun, root: string): Promise<FoundCache["repository"]> {
  const result = await git.run({ cwd: root, args: ["rev-parse", "--show-toplevel", "--absolute-git-dir", "HEAD"], read: true, idle: true }).catch(() => undefined)
  const [top, gitDir, head] = result?.stdout.toString("utf8").trim().split(/\r?\n/) ?? []
  if (!top || !gitDir || !head || !samePath(top, root)) return undefined
  return { root, gitDir, head }
}

/**
 * The tagged caches Git ignores by a rule for the folder itself in the checkout at `root`. Git lists only folders that
 * track nothing (HEAD counted as tracked, so a file taken out of the index still counts), and never a link or a
 * repository; it also lists a folder whose files each happen to be ignored, which `check-ignore` then leaves out.
 */
export async function checkoutCaches(git: GitRun, root: string): Promise<FoundCache[]> {
  const repository = await repositoryAt(git, root)
  if (!repository) return []
  const listed = await git.run({
    cwd: root, read: true, idle: true, maxBytes: 16 * 1024 * 1024,
    args: ["-c", "core.quotePath=false", "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--with-tree=HEAD"],
  }).catch(() => undefined)
  if (!listed || listed.truncated) return []
  const tagged: string[] = []
  for (const entry of listed.stdout.toString("utf8").split("\0")) {
    if (!entry.endsWith("/") || entry.includes("\uFFFD")) continue
    const name = entry.slice(0, -1), folder = join(root, name)
    if (await ownFolder(folder) && await cacheTagged(folder)) tagged.push(name)
  }
  if (!tagged.length) return []
  const checked = await git.run({ cwd: root, read: true, idle: true, args: ["check-ignore", "-z", "--stdin"], input: tagged.map((name) => `${name}\0`).join(""), codes: [0, 1] }).catch(() => undefined)
  const ignored = new Set(checked?.stdout.toString("utf8").split("\0") ?? [])
  return tagged.filter((name) => ignored.has(name)).map((name) => ({ path: join(root, name), repository }))
}

/**
 * The caches in a Thread's scratch: each repository there as `checkoutCaches` finds them, and a tagged folder outside
 * any by its tag alone, unless scratch itself sits in a checkout, whose rules would then have to say.
 */
export async function scratchCaches(git: GitRun, walks: Walks, root: string): Promise<FoundCache[]> {
  if (!await ownFolder(root)) return []
  const found = await walks.taggedFolders(root, SCRATCH_DEPTH, SCRATCH_LIMIT)
  const inCheckout = await git.run({ cwd: root, args: ["rev-parse", "--is-inside-work-tree"], read: true, idle: true }).then(() => true, () => false)
  const caches: FoundCache[] = inCheckout ? [] : found.tagged.map((path) => ({ path }))
  for (const repository of found.repositories) caches.push(...await checkoutCaches(git, repository))
  return caches
}

/**
 * Why `cache` mustn't go, or its bytes when it may: still its own tagged folder, its checkout's HEAD where it was and no
 * Git lock held, and freeing at least `BUILD_CACHE_MIN_BYTES` with no repository inside. Read again just before removal.
 */
export async function cacheQualifies(git: GitRun, walks: Walks, cache: FoundCache): Promise<{ bytes: number } | { kept: string }> {
  if (!await ownFolder(cache.path)) return { kept: "It's a link, or no longer there." }
  if (!await cacheTagged(cache.path)) return { kept: "It's no longer tagged as a cache." }
  if (cache.repository) {
    const now = await repositoryAt(git, cache.repository.root)
    if (now?.head !== cache.repository.head) return { kept: "Its checkout moved on while it was looked at." }
    for (const lock of ["index.lock", "locked"]) if (await lstat(join(cache.repository.gitDir, lock)).then(() => true, () => false)) return { kept: "Git holds a lock on its checkout." }
  }
  const size = await walks.cacheSize(cache.path, CACHE_WALK_LIMIT)
  if (size.nestedGit) return { kept: "It holds a repository." }
  if (size.stopped) return { kept: size.stopped }
  if (size.bytes < BUILD_CACHE_MIN_BYTES) return { kept: "It's too small to be worth a rebuild." }
  return { bytes: size.bytes }
}

const AsideSchema = z.lazy(() => z.object({ version: z.literal(1), aside: z.array(z.string()) }).strict())

/**
 * Removes a cache folder: renamed aside in one step first (a rename needs no free space, so this works on a full disk,
 * where writing anything first would fail), then removed. The folder aside is written down after the rename, as far as
 * the disk lets it, so a removal a crash cut short is finished by the next pass (`finishCutRemovals`).
 */
export async function removeCache(path: string, asideFile: string): Promise<void> {
  const aside = join(dirname(path), `.${basename(path)}.mako-removing-${randomUUID()}`)
  await rename(path, aside)
  await noteAside(asideFile, (list) => [...list, aside]).catch(() => undefined)
  await removeTree(aside)
  await noteAside(asideFile, (list) => list.filter((entry) => entry !== aside)).catch(() => undefined)
}

/** Each folder aside a removal left: removed, if it's still a tagged cache by the name a removal gives it. */
export async function finishCutRemovals(asideFile: string): Promise<void> {
  for (const aside of await readAside(asideFile)) {
    if (ASIDE.test(basename(aside)) && await ownFolder(aside) && await cacheTagged(aside)) await removeTree(aside).catch(() => undefined)
    if (!await lstat(aside).then(() => true, () => false)) await noteAside(asideFile, (list) => list.filter((entry) => entry !== aside)).catch(() => undefined)
  }
}

async function readAside(file: string): Promise<string[]> {
  const text = await readFile(file, "utf8").catch(() => null)
  if (text === null) return []
  try {
    const parsed = AsideSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data.aside : []
  } catch {
    return []
  }
}

async function noteAside(file: string, change: (list: string[]) => string[]): Promise<void> {
  await writeFileAtomically(file, JSON.stringify({ version: 1, aside: change(await readAside(file)) }), { mode: 0o600 })
}
