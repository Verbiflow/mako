import { randomBytes } from "node:crypto"
import { constants, existsSync } from "node:fs"
import { access, lstat, mkdir, opendir, readlink, rename, rm } from "node:fs/promises"
import { dirname, join, relative, resolve, sep } from "node:path"
import { commonDirOf, fileStamp, PARALLEL_CHECKOUT, personalGitConfigFiles, type Git } from "@mako/git"
import { endChildInput } from "@mako/sessions/child-input"
import { hostCommand } from "../base/host-command.js"
import type { ReturnProjectMissing } from "../contracts/cloud-threads.js"

/**
 * A Thread's worktree that can't take the Thread back, because the project it was made from isn't on this Mac (moved or
 * deleted), or the folder chosen in its place isn't a clone of the same repository. Thrown before anything changes.
 */
export class ProjectMissingError extends Error {
  readonly missing: ReturnProjectMissing
  constructor(message: string, missing: ReturnProjectMissing) {
    super(message)
    this.name = "ProjectMissingError"
    this.missing = missing
  }
}

/** Whether Git reads `folder` as a checkout of its own: its `.git` there, and the repository it names there too. */
export async function workingCheckout(git: Git, folder: string): Promise<boolean> {
  // `.git` rather than asking Git alone, which would answer for a repository around a folder that lost its own.
  return existsSync(join(folder, ".git")) && git.succeeds(folder, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])
}

/**
 * Makes `folder` a worktree of `repoRoot` again, keeping whatever files it holds: told where its repository is now when
 * the repository moved (`git worktree repair`), or added to it afresh when the repository doesn't know it (a fresh
 * clone, or a worktree Git pruned) or the folder is gone. On `branch` when the repository has it and no other
 * checkout holds it; detached at the repository's HEAD otherwise. What it holds is laid over it after, so the files it
 * starts with don't matter: an existing folder's are kept as changes, and its index reads as its HEAD.
 */
export async function reattachWorktree(git: Git, repoRoot: string, folder: string, branch: string | undefined): Promise<void> {
  if (existsSync(join(folder, ".git"))) {
    await git.output(repoRoot, ["worktree", "repair", folder]).catch(() => "")
    if (await workingCheckout(git, folder)) return
  }
  // An entry for a worktree whose folder is gone, or that names another folder, holds its branch: it goes first.
  await git.output(repoRoot, ["worktree", "prune"]).catch(() => "")
  const onBranch = branch !== undefined
    && (await git.succeeds(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]))
    && !(await git.output(repoRoot, ["worktree", "list", "--porcelain"])).split("\n").includes(`branch refs/heads/${branch}`)
  // Added without its files, which would hold the repository's turn while they're written (`Git.run`); filled after.
  const add = (path: string) =>
    git.output(repoRoot, ["worktree", "add", "--quiet", "--no-checkout", ...onBranch && branch ? [path, branch] : ["--detach", path, "HEAD"]])
  if (!existsSync(folder)) {
    await mkdir(dirname(folder), { recursive: true, mode: 0o700 })
    await add(folder)
    await fillWorktree(git, folder)
    return
  }
  // The folder stays where the Thread's sessions know it: a worktree is added beside it unchecked out, its `.git` moved
  // in, and the repository told where it is now.
  const beside = `${folder}.mako-reattach-${randomBytes(4).toString("hex")}`
  try {
    await add(beside)
    await rename(join(beside, ".git"), join(folder, ".git"))
    await git.output(repoRoot, ["worktree", "repair", folder])
    await git.output(folder, ["reset", "--quiet"])
  } finally {
    await rm(beside, { recursive: true, force: true })
  }
  if (!(await workingCheckout(git, folder))) throw new Error(`Git couldn't make ${folder} a worktree of ${repoRoot} again.`)
}

/**
 * A checkpoint can itself have staged, untracked and ignored files. Compare every entry with its work tree,
 * including ignored directories, and hash the bytes without Git filters. A conversion that can't be proved
 * identical keeps the checkout. This runs only on a failed restore.
 */
export async function restoredFilesMatch(git: Git, path: string, tree: string): Promise<boolean> {
  const expected = new Map<string, string>()
  const entries = await git.readOutput(path, ["ls-tree", "-rtz", tree])
  for (const entry of entries.split("\0").slice(0, -1)) {
    const tab = entry.indexOf("\t")
    expected.set(entry.slice(tab + 1), entry.slice(0, tab))
  }
  const files: string[] = []
  const ids: string[] = []
  for await (const entry of await opendir(path, { recursive: true })) {
    const file = relative(path, join(entry.parentPath, entry.name)).split(sep).join("/")
    if (file === ".git" && entry.isFile()) continue
    const saved = expected.get(file)
    if (!saved || file.includes("\n") || file.includes("\r") || file.includes("\uFFFD")) return false
    expected.delete(file)
    if (entry.isDirectory()) {
      if (!saved.startsWith("040000 tree ")) return false
    } else if (entry.isSymbolicLink()) {
      const target = await readlink(join(path, file), { encoding: "buffer" })
      const oid = await git.text({ cwd: path, args: ["hash-object", "--stdin"], input: target, read: true })
      if (saved !== `120000 blob ${oid}`) return false
    } else if (entry.isFile()) {
      const mode = (await lstat(join(path, file))).mode & 0o100 ? "100755" : "100644"
      if (!saved.startsWith(`${mode} blob `)) return false
      files.push(`./${file}\n`)
      ids.push(saved.slice(saved.lastIndexOf(" ") + 1))
    } else return false
  }
  if (expected.size) return false
  if (!files.length) return true
  const hashes = await git.run({ cwd: path, args: ["hash-object", "--no-filters", "--stdin-paths"], input: files.join(""), read: true })
  return !hashes.truncated && hashes.stdout.toString("utf8") === `${ids.join("\n")}\n`
}

/**
 * Writes a worktree added `--no-checkout` (its HEAD set, its index empty), then runs the repository's post-checkout
 * hook as `worktree add` would have: projects install their own hooks or generate code there (husky), and a Mako
 * worktree must get what any other checkout does. Outside the repository's write turn, both: they take as long as the
 * files, filters and hook do.
 */
export async function fillWorktree(git: Git, path: string): Promise<void> {
  await git.output(path, [...PARALLEL_CHECKOUT, "reset", "--hard", "-q"])
  await runPostCheckout(git, path)
}

/**
 * The post-checkout hook, run as `worktree add` runs it (`builtin/worktree.c`): in the new worktree, with `<null>
 * <HEAD> 1`, and `GIT_DIR` and `GIT_WORK_TREE` unset so it finds the repository from there. Found by `rev-parse
 * --git-path`, which honours `core.hooksPath`, and run only when it's there and executable, as Git does. Not through
 * `git hook run`, which Git before 2.36 lacks (Xcode 13's tools ship 2.32, Ubuntu 22.04 2.34). A hook that fails fails
 * the start, as it failed `worktree add`.
 */
/** How long the post-checkout hook may run, as any Git command may (`Git.run`'s default), before it's stopped. */
const HOOK_TIMEOUT_MS = 120_000

// Per `Git`, so per host: where each repository's worktrees find the hook, as Git named it, by the stamps of the
// configuration that can move it (`core.hooksPath`).
const hookPaths = new WeakMap<Git, Map<string, { stamp: string; named: string }>>()

/**
 * Where a linked worktree's post-checkout hook is, as `rev-parse --git-path` names it: the repository's own `hooks`
 * folder, or `core.hooksPath`, which names the same thing for every linked worktree of a repository (a path of its
 * own, or one inside each checkout). Asked once per repository while its configuration and the person's stand, where
 * every new worktree asked again.
 */
async function postCheckoutHook(git: Git, path: string): Promise<string> {
  const common = commonDirOf(path)
  const stamp = (await Promise.all([join(common, "config"), ...personalGitConfigFiles()].map((file) => fileStamp(file)))).join("\n")
  let known = hookPaths.get(git)
  if (!known) hookPaths.set(git, known = new Map())
  const held = known.get(common)
  if (held?.stamp === stamp) return held.named
  const named = await git.output(path, ["rev-parse", "--git-path", "hooks/post-checkout"])
  // A main checkout names its own `.git` folder from where it stands, which no other checkout can use.
  if (!named.startsWith(".git/")) known.set(common, { stamp, named })
  return named
}

async function runPostCheckout(git: Git, path: string): Promise<void> {
  const hook = resolve(path, await postCheckoutHook(git, path))
  if (!(await access(hook, constants.X_OK).then(() => true, () => false))) return
  const head = await git.output(path, ["rev-parse", "HEAD"])
  const env = { ...git.environment() }
  delete env.GIT_DIR
  delete env.GIT_WORK_TREE
  // Git gives a hook no input (`/dev/null`): its stdin ends at once, so a hook that reads it never waits on it. And it
  // has the time any Git command has. `hostCommand` rejects with the command's output on the error.
  const running = hostCommand(hook, ["0".repeat(head.length), head, "1"], { cwd: path, env, maxBuffer: 16 * 1024 * 1024, timeout: HOOK_TIMEOUT_MS })
  endChildInput(running.child)
  await running.catch((error: Error & { stderr?: string }) => {
    const said = error.stderr?.trim().split("\n")[0]
    throw new Error(`The repository's post-checkout hook failed in ${path}${said ? `: ${said}` : ""}`, { cause: error })
  })
}
