import { existsSync } from "node:fs"
import { relative, sep } from "node:path"
import { parseStatus, type Git } from "@mako/git"
import { worktreeCheckout, type ThreadWorktree } from "../contracts/thread-worktrees.js"

/** What a Fin changed in its own worktree that its project's main branch doesn't have, each file by its path in `folder`. */
export interface UnlandedWork {
  /** The folder it worked in: its worktree, or with several repositories the one that holds each one's. */
  folder: string
  gone: boolean
  /** Undefined where Git couldn't say. */
  committed?: readonly string[]
  /** What's on no branch, so merging the branch doesn't bring it. Undefined where it's gone or Git couldn't say. */
  uncommitted?: readonly string[]
}

/** Read from Git now, writing nothing there: the index isn't even refreshed. Undefined for a Fin with no worktree here. */
export async function unlandedWork(git: Git, worktrees: readonly ThreadWorktree[]): Promise<UnlandedWork | undefined> {
  const [first] = worktrees
  if (!first) return undefined
  const folder = worktreeCheckout(first)
  const read = await Promise.all(worktrees.map(async (tree) => {
    const inside = relative(folder, tree.path).split(sep).join("/")
    const named = (path: string) => (inside ? `${inside}/${path}` : path)
    const here = existsSync(tree.path)
    const output = async (cwd: string, args: string[]) => {
      const { stdout, truncated } = await git.run({ cwd, args, read: true })
      if (truncated) throw new Error("Git listed more than it could give")
      return stdout
    }
    const [committed, uncommitted] = await Promise.all([
      // Its own commits alone: a branch that merged its base in holds the base's changes too.
      output(here ? tree.path : tree.repoRoot, ["log", "-z", "--first-parent", "--no-merges", "--name-only", "--format=", `${tree.base}..${tree.branch}`, "--not", "--remotes=origin/HEAD"])
        .then((listed) => listed.toString("utf8").split(/[\0\n]/).filter(Boolean).map(named), () => undefined),
      here
        ? output(tree.path, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--no-renames"])
          .then((listed) => parseStatus(listed).entries.map(({ path, index, worktree }) => `${named(path)}${(worktree ?? index) === "deleted" ? " (deleted)" : ""}`), () => undefined)
        : undefined,
    ])
    return { here, committed, uncommitted }
  }))
  const all = (lists: (readonly string[] | undefined)[]) => (lists.every((list) => list !== undefined) ? [...new Set(lists.flat())] : undefined)
  const committed = all(read.map((tree) => tree.committed))
  const uncommitted = all(read.map((tree) => tree.uncommitted))
  return { folder, gone: read.every(({ here }) => !here), ...(committed && { committed }), ...(uncommitted && { uncommitted }) }
}
