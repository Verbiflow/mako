import { existsSync } from "node:fs"
import { mkdtemp, rmdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { Git } from "@mako/git"

/**
 * Taking away a worktree Mako made and the Thread won't use after all. Something may be written in it at any moment, by
 * the person or a program, so it's never removed on the word of a check made earlier: with its index held, it's
 * checked, moved aside, where nothing that knew its path can write, checked again there, and only then removed. One that
 * holds anything else stays, back at its own path.
 */
export async function discardWorktree(git: Git, input: {
  path: string
  repoRoot: string
  /** Throws unless what's at `folder` is only what Mako left there. */
  check(folder: string): Promise<void>
  /** Where it's about to be moved, for a caller that must find it again if this host stops meanwhile. */
  moving?(folder: string): Promise<void>
  /** It's locked under a mark of Mako's (`createMoveWorktree`), which Git then moves and removes only when told twice. */
  marked?: true
}): Promise<{ kept: string; error: Error } | undefined> {
  const { path, repoRoot, check } = input
  const force = input.marked ? ["--force", "--force"] : []
  let location = path
  try {
    await check(path)
    const repository = await git.openRepository(path)
    if (!repository) throw new Error("Git doesn't read the worktree.")
    const privateFolder = await mkdtemp(join(dirname(path), ".mako-discard-"))
    const isolated = join(privateFolder, "checkout")
    try {
      await repository.withLockedIndex(async () => {
        await check(path)
        await input.moving?.(isolated)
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
      })
    } finally {
      await rmdir(privateFolder).catch(() => undefined)
    }
    return undefined
  } catch (error) {
    return { kept: location, error: error instanceof Error ? error : new Error(String(error)) }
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
