import { WorktreeHold } from "./worktree-hold.js"
import { createHash } from "node:crypto"
import { isAbsolute, join, sep } from "node:path"
import { relativeInFolder } from "../base/real-folders.js"
import { z } from "zod"
import type { Git } from "@mako/git"
import { MOVE_CHECKPOINT_MAX_BYTES, type MoveCheckpoint } from "@mako/protocol/moves"
import { PROJECT_CHECKOUT_FILE, projectCheckoutText, type ThreadWorktree } from "../contracts/thread-worktrees.js"
import { copyBytes } from "./cloud-carry-read.js"
import { captureMoveCheckpoint, MoveCheckpointError, verifyReturningWorktree, type CheckpointTrees, type KeptIndex } from "./move-checkpoint.js"
import { rebuildable, type Rebuildable } from "./worktree-rebuildable.js"
import { diskFiles } from "../base/physical-files.js"

// The disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs` opens an `.asar` it meets (every
// `node_modules/electron` holds one) as a folder, and keeps it open.
const { lstat, opendir, realpath } = diskFiles

type Repository = Pick<ThreadWorktree, "path" | "repoRoot">
/** Older saved checkpoints can list files they omitted. New ones must cover every entry. */
interface ColdLeftOut {
  entries: Array<{ path: string; why: Rebuildable }>
  count: number
}
const tooLarge = () => new MoveCheckpointError("too-large", "This checkout's ignored files exceed the checkpoint size limit. It stays local.")
export interface ColdCapture {
  checkpoint: MoveCheckpoint
  file: string
  /** The ignored entries the checkpoint leaves out, as Git lists them, each with why an install or a build makes it again. */
  leftOut: ColdLeftOut
  verify(): Promise<void>
}

// Keep machine-specific proof off the wire and out of the durable checkpoint.
// The same object travels to the last verification after Git moves the folder.
const proofs = new WeakMap<MoveCheckpoint, { trees: CheckpointTrees; identity: string; ignored: string; kept?: KeptIndex }>()
const changed = () => new WorktreeHold("verification")

async function identity(git: Git, { path, repoRoot }: Repository): Promise<string> {
  if (path === repoRoot || await realpath(path) !== path || await realpath(repoRoot) !== repoRoot ||
      !(await lstat(join(path, ".git"))).isFile()) throw changed()
  await verifyReturningWorktree(git, path, repoRoot)
  const config = await git.run({ cwd: path, args: ["config", "--null", "--list"], read: true, maxBytes: 1024 * 1024 })
  if (config.truncated) throw changed()
  // Never log Git settings or persist them with the bundle. A worktree move
  // keeps the directory itself and its source, but changes its absolute path.
  const hash = createHash("sha256").update(config.stdout)
  for (const folder of [path, repoRoot]) {
    const info = await lstat(folder, { bigint: true })
    if (!info.isDirectory() || !info.ino) throw changed()
    hash.update(`\0${info.dev}:${info.ino}`)
  }
  return hash.digest("hex")
}

/** Preserve whitespace in NUL-delimited paths. A partial list cannot authorize removal. */
async function listing(git: Git, path: string, flags: string[]): Promise<string[]> {
  const result = await git.run({
    cwd: path, args: ["-c", "core.fsmonitor=false", "ls-files", "--others", "--exclude-standard", "-z", ...flags],
    read: true, maxBytes: 8 * 1024 * 1024,
  })
  const text = result.stdout.toString("utf8")
  if (result.truncated || text.includes("\uFFFD") || (text && !text.endsWith("\0"))) throw changed()
  const entries = text.split("\0", 100_001)
  if (entries.length > 100_000) throw changed()
  return entries.slice(0, -1)
}

// An ignored folder can be a checkout of its own. Bound what's kept before
// the checkpoint takes it, and never follow directory links.
async function checkIgnored(path: string, entries: string[]) {
  let left = 20_000, bytes = MOVE_CHECKPOINT_MAX_BYTES
  const visit = async (file: string): Promise<void> => {
    if (--left < 0) throw tooLarge()
    const info = await lstat(file)
    if (info.isDirectory()) {
      for await (const entry of await opendir(file)) {
        if (entry.name.toLowerCase() === ".git" || entry.name.includes("\uFFFD")) throw changed()
        await visit(join(file, entry.name))
      }
    } else {
      if (!info.isSymbolicLink() && !info.isFile()) throw changed()
      bytes -= info.size
      if (bytes < 0) throw tooLarge()
    }
  }
  for (const entry of entries) await visit(join(path, entry.replace(/\/$/, "")))
}

/** Read the full list at every retirement check. A partial Git answer cannot prove there are no ignored files. */
export function ignoredEntries(git: Git, path: string): Promise<string[]> {
  return listing(git, path, ["--ignored", "--directory"])
}

export async function verifyRetiringIndex(git: Git, path: string): Promise<void> {
  // A gitlink represents a commit, never the files in its working directory.
  // Git add also skips assume-unchanged and sparse entries. Keep those checkouts.
  for (const item of await listing(git, path, ["--stage", "-v"])) {
    if (item.startsWith("? ") && !item.endsWith("/")) continue
    if (item.startsWith("M ")) throw new MoveCheckpointError("conflicts", "Resolve the Git conflicts before retiring this checkout.")
    if (!item.startsWith("H ") || item.startsWith("H 160000 ")) throw changed()
  }
}

/** An exclusion from the checkpoint is a reason to keep the checkout, even after a move aside. */
async function ignoredFiles(git: Git, { path }: Repository, outputs: readonly string[]): Promise<string[]> {
  await verifyRetiringIndex(git, path)
  const own = await ignoredEntries(git, path)
  if (own.some((entry) => rebuildable(entry, outputs))) throw new WorktreeHold("ignored-entry")
  await checkIgnored(path, own)
  return own.map(entry => ":(literal)" + entry.replace(/\/$/, ""))
}

/** One local bundle. Verification recomputes the ignored selection as well
 * as Git's trees, without updating the live index or publishing another copy. */
export async function captureColdRepository(git: Git, worktree: Repository, folder: string, outputs: readonly string[]): Promise<ColdCapture> {
  try {
    const before = await identity(git, worktree)
    const own = await ignoredFiles(git, worktree, outputs)
    // Each verification starts from this capture's files index, so one that finds nothing changed writes no index.
    const { checkpoint, file, trees, kept } = await captureMoveCheckpoint(git, worktree.path, folder, MOVE_CHECKPOINT_MAX_BYTES, undefined, undefined, own, [], { keep: true })
    if (await identity(git, worktree) !== before) throw changed()
    Object.freeze(checkpoint)
    proofs.set(checkpoint, { trees, identity: before, ignored: own.join("\0"), ...kept && { kept } })
    return { checkpoint, file, leftOut: { entries: [], count: 0 }, verify: () => verifyColdRepository(git, worktree, folder, outputs, checkpoint) }
  } catch (error) {
    if (error instanceof MoveCheckpointError || error instanceof WorktreeHold) throw error
    throw changed()
  }
}

export async function verifyColdRepository(git: Git, worktree: Repository, folder: string, outputs: readonly string[], checkpoint: MoveCheckpoint): Promise<void> {
  try {
    const proof = proofs.get(checkpoint)
    if (!proof || await identity(git, worktree) !== proof.identity) throw changed()
    const own = await ignoredFiles(git, worktree, outputs)
    if (own.join("\0") !== proof.ignored) throw changed()
    const previous = { checkpoint, trees: proof.trees, verifyOnly: true, ...proof.kept && { kept: proof.kept } }
    const result = await captureMoveCheckpoint(git, worktree.path, folder, MOVE_CHECKPOINT_MAX_BYTES, undefined, previous, own)
    if (!result.reused || await identity(git, worktree) !== proof.identity) throw changed()
  } catch (error) {
    if (error instanceof WorktreeHold) throw error
    throw changed()
  }
}

const ProjectMarker = z.lazy(() => z.object({ project: z.string().min(1) }))

/**
 * Whether `bytes` are Mako's own project marker, to the byte, naming an absolute project path. A Fin started from
 * another checkout names that checkout, so which path it names isn't compared. Only such a marker is disposable.
 */
export function isProjectMarker(bytes: Buffer): boolean {
  let named: ReturnType<typeof ProjectMarker.safeParse>
  try {
    named = ProjectMarker.safeParse(JSON.parse(bytes.toString()))
  } catch {
    return false
  }
  if (!named.success) return false
  const { project } = named.data
  return isAbsolute(project) && !project.includes("\0") && bytes.equals(Buffer.from(projectCheckoutText(project)))
}

async function projectMarker(path: string): Promise<boolean> {
  if ((await lstat(join(path, PROJECT_CHECKOUT_FILE))).size > 16 * 1024) return false
  const bytes = await copyBytes(path, PROJECT_CHECKOUT_FILE)
  return bytes !== undefined && isProjectMarker(bytes)
}

/**
 * Capture takes one repository at a time, but removal takes the enclosing
 * folder too. Inspect only the directories leading to those repositories.
 * Anything else, including a link, an install or an empty folder, stays local.
 */
export async function coveredCheckout(path: string, members: readonly Pick<ThreadWorktree, "path">[]): Promise<boolean> {
  if (await realpath(path) !== path) return false
  if (members.length === 1 && members[0]?.path === path) return true
  if (members.length > 2000) return false
  const repositories = new Set<string>()
  const parents = new Set([path])
  for (const member of members) {
    const suffix = relativeInFolder(path, member.path)
    if (!suffix) return false
    if (member.path.includes("\uFFFD")) return false
    repositories.add(member.path)
    let parent = path
    for (const part of suffix.split(sep).slice(0, -1)) {
      parent = join(parent, part)
      parents.add(parent)
      if (parents.size > 2000) return false
    }
  }
  if (repositories.size !== members.length) return false
  for (const parent of parents) {
    if (repositories.has(parent) || (parent !== path && await realpath(parent) !== parent)) return false
    for await (const entry of await opendir(parent)) {
      if (parent === path && entry.name === PROJECT_CHECKOUT_FILE && entry.isFile() && await projectMarker(path)) continue
      const child = join(parent, entry.name)
      if (!entry.isDirectory() || (!parents.has(child) && !repositories.delete(child))) return false
    }
  }
  return repositories.size === 0
}
