import { existsSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { mkdir, rmdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import { GitError, type Git } from "@mako/git"

/**
 * Taking away a worktree Mako made and the Thread won't use after all. Something may be written in it at any moment, by
 * the person or a program, so it's never removed on the word of a check made earlier: with its index held, it's
 * checked, moved aside, where nothing that knew its path can write, checked again there, and only then removed. One that
 * holds anything else stays, back at its own path. `busy`: something else holds its index, so nothing was checked at all. A
 * lock whose host is dead is taken over (`withIndexWriteLock`); one nobody can say that of is left alone.
 */
export async function discardWorktree(git: Git, input: {
  path: string
  repoRoot: string
  /** Throws unless what's at `folder` is only what Mako left there. */
  check(folder: string): Promise<void>
  /** Where it's about to be moved, in a folder made for it, for a caller that must find both again if this host stops meanwhile. */
  moving?(folder: string): Promise<void>
  /** It's locked under a mark of Mako's (`createMoveWorktree`), which Git then moves and removes only when told twice. */
  marked?: true
  /** How long to wait for a program that holds its index and runs still: the lock's own wait when it isn't said. */
  waitMs?: number
}): Promise<{ kept: string; error: Error; busy?: true } | undefined> {
  const { path, repoRoot, check } = input
  const force = input.marked ? ["--force", "--force"] : []
  let location = path
  try {
    const repository = await git.openRepository(path)
    if (!repository) throw new Error("Git doesn't read the worktree.")
    const privateFolder = join(dirname(path), `.mako-discard-${randomBytes(4).toString("hex")}`)
    const isolated = join(privateFolder, "checkout")
    try {
      await repository.withLockedIndex(async () => {
        await check(path)
        await input.moving?.(isolated)
        await mkdir(privateFolder, { mode: 0o700 })
        try {
          await git.output(repoRoot, ["worktree", "move", ...force, path, isolated])
        } finally {
          if (existsSync(isolated)) location = isolated
        }
        try {
          await check(isolated)
        } catch (error) {
          if (!existsSync(path)) {
            await git.output(repoRoot, ["worktree", "move", ...force, isolated, path])
            location = path
          }
          throw error
        }
        await git.output(repoRoot, ["worktree", "remove", ...force.length ? force : ["--force"], isolated])
      }, input.waitMs)
    } finally {
      await rmdir(privateFolder).catch(() => undefined)
    }
    return undefined
  } catch (error) {
    return { kept: location, error: error instanceof Error ? error : new Error(String(error)), ...error instanceof GitError && error.command === "index" && { busy: true } }
  }
}

/** A worktree of `repoRoot` locked under `mark`, wherever it is now, and the branch it's on, if any. */
type MarkedWorktree = { path: string; branch?: string }

/** The worktrees of `repoRoot` that were made under `mark` (`createMoveWorktree`). */
export async function markedWorktrees(git: Git, repoRoot: string, mark: string): Promise<MarkedWorktree[]> {
  const found: MarkedWorktree[] = []
  for (const entry of (await git.output(repoRoot, ["worktree", "list", "--porcelain", "-z"])).split("\0\0")) {
    const lines = entry.split("\0")
    const value = (name: string) => lines.find((line) => line.startsWith(`${name} `))?.slice(name.length + 1)
    const path = value("worktree")
    if (path === undefined || value("locked") !== mark) continue
    const branch = value("branch")?.replace("refs/heads/", "")
    found.push({ path, ...branch !== undefined && { branch } })
  }
  return found
}
