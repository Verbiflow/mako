import type { Git, RunOptions } from "@mako/git"
import type { PrivateStore } from "./move-checkpoint.js"
import type { MoveCheckpoint } from "@mako/protocol/moves"
import { localWords } from "@mako/protocol/computer-words"

/**
 * A Thread's worktree coming back from the cloud after the person changed it here meanwhile. `base` is the checkout
 * this Mac last sent or laid there; `mine`, the worktree as the return found it (kept before anything was laid); and
 * `theirs`, the machine's, whose objects have arrived. Plan the worktree as a three-way merge before changing any
 * files, so the same guarded checkout handles a merge and a plain return. What only one side changed keeps that
 * side, what both changed alike stays, and a file both changed differently holds Git's conflict markers, `this Mac`
 * against `the cloud`, for whoever resolves it. The index stays the machine's, so its staged work is still staged.
 * Commits the person made here on the Thread's branch meanwhile are kept on `<branch>-mac`, never lost: when that branch
 * holds an earlier way back's commits, on `<branch>-mac-2` and on, whichever the result names.
 *
 * Only the saved branch belongs in the checkout. The merge labels live in the preparation's private Git directory.
 */
export type ReturnMerge = {
  tree: string
  /** Files the person changed here that the merge kept, conflicts included. */
  merged: string[]
  /** Files both sides changed differently, now holding conflict markers. */
  conflicts: string[]
  /** The branch the person's own commits here were kept on, when there were any. */
  mine?: string
  /**
   * What the cloud began from isn't known, so which side left something out is a guess: `mine` then holds the worktree as
   * it was here, its files in no commit too, for whoever checks what came of it.
   */
  guessed?: true
}

const TIMEOUT_MS = 5 * 60_000
const REFS = "refs/mako/merge"

async function run(git: Git, options: RunOptions): Promise<string> {
  const result = await git.run({ timeoutMs: TIMEOUT_MS, maxBytes: 16 * 1024 * 1024, ...options, args: ["-c", "core.fsmonitor=false", ...options.args] })
  if (result.truncated) throw new Error(`git ${options.args[0] ?? ""} wrote more than 16 MB`)
  return result.stdout.toString("utf8")
}

/** Whether the worktree reads as the checkout this Mac last sent: the same HEAD, index and files, which capture makes the same commits. */
export function unchangedSince(base: MoveCheckpoint, mine: MoveCheckpoint): boolean {
  return base.head === mine.head && base.index === mine.index && base.work === mine.work
}

/**
 * Whether `mine`, a capture of `checkout` here with its trees, reads as `base`: the same HEAD, index and files, whoever
 * its commits name. A cloud machine's Git names every commit as the Thread's person (its wrapper sets the identity on
 * each call, Mako's own captures too), so a checkout laid from the machine and captured here again differs by commit,
 * never by tree: compared by commit alone, every lay read as the person's edit, following stopped, and the way back
 * merged for nothing. `base`'s objects are read here (a checkpoint laid here has them); one that can't be read differs.
 */
export async function sameCheckout(git: Git, checkout: string, base: MoveCheckpoint, mine: { checkpoint: MoveCheckpoint; trees?: { index: string; work: string } }): Promise<boolean> {
  if (unchangedSince(base, mine.checkpoint)) return true
  if (!mine.trees || base.head !== mine.checkpoint.head) return false
  const read = await git.run({ cwd: checkout, args: ["rev-parse", `${base.index}^{tree}`, `${base.work}^{tree}`], codes: [0, 128], timeoutMs: TIMEOUT_MS })
  if (read.code !== 0) return false
  const [index, work] = read.stdout.toString("utf8").trim().split("\n")
  return index === mine.trees.index && work === mine.trees.work
}

/**
 * The branch the person's commits at `head` are kept on: `name`, unless it holds commits `head` doesn't (an earlier way
 * back's), then `name-2`, `name-3`… the first that's free or that `head` only moves forward. A branch is never moved
 * off a commit it had.
 */
async function keptBranch(git: Git, checkout: string, name: string, head: string): Promise<string> {
  for (let n = 1; n <= 100; n += 1) {
    const branch = n === 1 ? name : `${name}-${n}`
    const ref = `refs/heads/${branch}`
    const at = (await run(git, { cwd: checkout, args: ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], codes: [0, 1] })).trim()
    if (at && at !== head) {
      const ancestor = await git.run({ cwd: checkout, args: ["merge-base", "--is-ancestor", at, head], codes: [0, 1], timeoutMs: TIMEOUT_MS })
      if (ancestor.code !== 0) continue
    }
    // Moved only from what was just read, so a branch made meanwhile is never written over.
    const moved = await git.run({ cwd: checkout, args: ["update-ref", ref, head, at], codes: [0, 128], timeoutMs: TIMEOUT_MS })
    if (moved.code === 0) return branch
  }
  throw new Error(localWords(`No branch beside ${name} was free to keep this Mac's commits on.`))
}

/**
 * `base` absent: nothing here knows the checkout the cloud began from, so both sides are weighed from the last commit they
 * share. Work in no commit that both began from then reads as each side's own, and one side's undoing of it as the other
 * side's addition: nothing written is lost, but something undone may be back (`ReturnMerge.guessed`).
 */
export type MergeInput = { base?: MoveCheckpoint; mine: MoveCheckpoint; bundles: { base?: string; mine: string } }

/** The last commit the checkout here and the machine's share, as a checkout of it. */
async function sharedCheckout(git: Git, checkout: string, mine: MoveCheckpoint, theirs: MoveCheckpoint): Promise<Pick<MoveCheckpoint, "head" | "work" | "branch">> {
  const shared = (await run(git, { cwd: checkout, args: ["merge-base", mine.head, theirs.head], codes: [0, 1] })).trim()
  if (!shared) throw new Error(localWords("This Mac's branch and the cloud's share no commit, so Mako can't merge them."))
  return { head: shared, work: shared }
}

/** Only compute the result. A forced second checkout here could discard changes made during the return. */
export async function planReturnMerge(git: Git, checkout: string, store: PrivateStore, input: MergeInput & { theirs: MoveCheckpoint }): Promise<ReturnMerge> {
  const { mine, theirs } = input
  // Keep the merge tree in this repository for checkout and restart, but isolate the
  // labels so a second Thread returning into another worktree cannot change them.
  for (const file of [input.bundles.base, input.bundles.mine])
    if (file) await run(git, { cwd: checkout, args: ["bundle", "unbundle", file] })
  const base = input.base ?? await sharedCheckout(git, checkout, mine, theirs)
  const env = { GIT_DIR: store.carry, GIT_OBJECT_DIRECTORY: store.env.GIT_ALTERNATE_OBJECT_DIRECTORIES }
  await run(git, { cwd: checkout, env, args: ["update-ref", "--stdin"], input: Buffer.from(
    `create ${REFS}/this-mac ${mine.work}\ncreate ${REFS}/cloud ${theirs.work}\n`,
  ) })
  let kept: string | undefined
  const guessed = !input.base
  if (mine.head !== base.head || guessed) {
    // The person committed (or checked out) here meanwhile: those commits stay theirs, on a branch of their own.
    // Weighed from a guess, everything that was here does.
    const [workTree, headTree] = (await run(git, { cwd: checkout, args: ["rev-parse", `${mine.work}^{tree}`, `${mine.head}^{tree}`] })).split("\n")
    kept = await keptBranch(git, checkout, `${theirs.branch ?? base.branch ?? "mako"}-mac`, guessed && workTree !== headTree ? mine.work : mine.head)
  }
  const merged = await git.run({
    cwd: checkout, env,
    args: ["-c", "core.fsmonitor=false", "merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", `--merge-base=${base.work}`, "mako/merge/this-mac", "mako/merge/cloud"],
    codes: [0, 1],
    timeoutMs: TIMEOUT_MS,
  })
  const [tree = "", ...rest] = merged.stdout.toString("utf8").split("\0")
  const conflicts = merged.code === 1 ? [...new Set(rest.filter(Boolean))] : []
  const changed = (await run(git, { cwd: checkout, args: ["diff", "--name-only", "-z", "--no-renames", base.work, mine.work] })).split("\0").filter(Boolean)
  if (merged.truncated || !tree) throw new Error("Git did not return the complete merge.")
  return { tree, merged: changed, conflicts, ...kept && { mine: kept }, ...guessed && { guessed } }
}
