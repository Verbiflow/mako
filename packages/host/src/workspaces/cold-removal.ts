import { preserveRegistration, retirementAdmin } from "./retirement-admin.js"
import { createHash } from "node:crypto"
import { dirname, join } from "node:path"
import type { Git } from "@mako/git"
import { PROJECT_CHECKOUT_FILE, type RetiredRepository, type RetiredWorktree } from "../contracts/thread-worktrees.js"
import { copyBytes } from "./cloud-carry-read.js"
import { isProjectMarker } from "./cold-worktree-checkpoint.js"
import { movedRegistration, retirementTree, visitRetirement } from "./retirement-tree.js"
import { pruneEmpty } from "./worktree-move.js"
import { sourcePresent, verifySource } from "./worktree-sources.js"
import { diskFiles } from "../base/physical-files.js"

// The disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs` opens an `.asar` it meets (every
// `node_modules/electron` holds one) as a folder, and keeps it open.
const { lstat, mkdir, readdir, realpath, rename, rmdir, unlink } = diskFiles

/** The folder is also the crash guard. It lives outside the trash and spare sweeps. */
export function coldHolding(path: string): string {
  const id = createHash("sha256").update(path).digest("hex").slice(0, 24)
  return join(dirname(path), `.mako-retiring-${id}`)
}

async function absent(path: string): Promise<boolean> {
  return lstat(path).then(() => false, error => error.code === "ENOENT")
}

export async function retirementPending(path: string): Promise<boolean> {
  return !await absent(coldHolding(path))
}

async function identity(path: string): Promise<string> {
  const info = await lstat(path, { bigint: true })
  if (!info.isDirectory()) throw new Error("The checkout changed during retirement.")
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`
}

interface Move {
  member: RetiredRepository
  aside: string
  tree: Awaited<ReturnType<typeof retirementTree>>
  id: string
  admin: Awaited<ReturnType<typeof retirementAdmin>>
}

interface Checks {
  reserve(): void
  undo(): void
  verify(member: RetiredRepository, aside: string): Promise<void>
  beforeDelete?(hold: string): Promise<void>
  checkPolicy?(): Promise<void>
  recheck?(hold: string): Promise<void>
  current(): boolean
  finish(): Promise<void>
}

/**
 * Only remove a private, confirmed move. The original path can be recreated at
 * any time. If Git's answer is lost, keep both paths and the retirement record.
 * Never sweep an uncertain move as trash, including on the next host start.
 */
export async function removeRetiringCheckout(git: Git, record: RetiredWorktree, checks: Checks): Promise<void> {
  const { path, repositories } = record
  const hold = coldHolding(path)
  const shell = join(hold, "project")
  const marker = join(shell, PROJECT_CHECKOUT_FILE)
  // Mako's own marker, whichever checkout it names: a Fin's checkout made from another Thread's names that one, and
  // asking for the project folder's name instead failed every such retirement at its last step, each pass again.
  // The coverage check's own test (`isProjectMarker`), on the bytes, at both reads: a marker changed between them stays.
  const markerBytes = async () => {
    const info = await lstat(marker)
    if (!info.isFile() || info.size > 16 * 1024) return undefined
    const bytes = await copyBytes(shell, PROJECT_CHECKOUT_FILE).catch(() => undefined)
    return bytes !== undefined && isProjectMarker(bytes) ? bytes : undefined
  }
  let found: Buffer | undefined
  const moved: Move[] = []
  const pinned: RetiredRepository[] = []
  const interrupted = `Check the saved files at ${hold} and ${path} before continuing. Mako could not finish retiring this checkout.`
  await mkdir(hold, { mode: 0o700 })
  let reserved = false, deleting = false, shellMoved = false
  try {
    checks.reserve()
    reserved = true
    if (!checks.current()) throw new Error(interrupted)
    for (const member of repositories ?? [record]) {
      const aside = join(hold, String(moved.length))
      const id = await identity(member.path)
      const tree = await retirementTree(member.path)
      const admin = await retirementAdmin(git, member.path)
      await git.output(member.repoRoot, ["worktree", "move", member.path, aside])
      moved.push({ member, aside, id, tree, admin })
      await movedRegistration(aside, tree)
    }
    if (repositories) {
      // Only empty slot parents and Mako's own exact marker can go with a
      // project. Loose files outside any Git worktree have no checkpoint.
      for (const { member } of moved) await pruneEmpty(path, dirname(member.path))
      await rename(path, shell)
      shellMoved = true
      const files = await readdir(shell)
      found = files.length === 1 && files[0] === PROJECT_CHECKOUT_FILE ? await markerBytes() : undefined
      if (found === undefined) throw new Error("Files outside the repositories keep this project checkout.")
    }
    for (const { member, aside, id } of moved) {
      // Verification also checks the moved registration against this source.
      if (await identity(aside) !== id || !await sourcePresent(git, member.repoRoot)) throw new Error(interrupted)
      await checks.verify(member, aside)
    }
    for (const { member } of moved) {
      if (!member.pinned) continue
      // Never replace a previous retirement's ref, even on another host.
      await git.output(member.repoRoot, ["update-ref", member.pinned, member.head, ""])
      pinned.push(member)
    }
    for (const { aside, tree } of moved) await visitRetirement(aside, tree, false)
    await checks.beforeDelete?.(hold)
    // Check every repository before committing any part of a project to retirement.
    for (const { aside, admin } of moved) {
      const current = await retirementAdmin(git, aside)
      if (current.folder !== admin.folder || current.identity !== admin.identity) throw new Error(interrupted)
    }
    // Reading every Git registration can take time. Recheck the choice once
    // for the whole checkout while every repository can still move back.
    await checks.checkPolicy?.()
    for (const { aside, id, tree, admin } of moved) {
      if (checks.recheck) {
        await checks.recheck(hold)
        const current = await retirementAdmin(git, aside)
        if (current.folder !== admin.folder || current.identity !== admin.identity) throw new Error(interrupted)
      }
      if (await identity(aside) !== id || !await absent(path) || !checks.current()) throw new Error(interrupted)
      deleting = true
      await preserveRegistration(admin)
      await visitRetirement(aside, tree, true)
    }
    if (shellMoved) {
      const again = await markerBytes()
      if (found === undefined || again === undefined || !again.equals(found)) throw new Error(interrupted)
      await unlink(marker)
      await rmdir(shell)
    }
    // A restore must not attach fresh rows while the old rows are being
    // detached. Release the guard only when the entire handoff has finished.
    if (!await absent(path) || !checks.current()) throw new Error(interrupted)
    await checks.finish()
    if (!await absent(path)) throw new Error(interrupted)
    await rmdir(hold)
  } catch (failure) {
    try {
      if (deleting) throw failure
      if (shellMoved) {
        if (!await absent(path)) throw failure
        await rename(shell, path)
      }
      for (const { member, aside, id } of moved.reverse()) {
        if (await identity(aside) !== id || !await absent(member.path)) throw failure
        await mkdir(dirname(member.path), { recursive: true, mode: 0o700 })
        if (await realpath(dirname(member.path)) !== dirname(member.path) || !await absent(member.path)) throw failure
        await git.output(member.repoRoot, ["worktree", "move", aside, member.path])
      }
      // A failed move may have completed. Only an empty hold and the original
      // registrations back in place let us drop our own reservation.
      if (reserved) {
        if ((await readdir(hold)).length) throw failure
        for (const member of repositories ?? [record]) await verifySource(git, member)
        for (const member of pinned) await git.output(member.repoRoot, ["update-ref", "-d", member.pinned!, member.head])
        checks.undo()
      }
      await rmdir(hold)
    } catch (cause) {
      throw new Error(interrupted, { cause })
    }
    throw failure
  }
}
