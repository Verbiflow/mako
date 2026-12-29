import { randomBytes } from "node:crypto"
import { present } from "../base/present.js"
import { dirname, join, relative, resolve, sep } from "node:path"
import { commonDirOf, fileStamp, PARALLEL_CHECKOUT, personalGitConfigFiles, type Git } from "@mako/git"
import { sameFolder } from "../base/real-folders.js"
import { endChildInput } from "@mako/sessions/child-input"
import { hostCommand } from "../base/host-command.js"
import type { ReturnProjectMissing } from "../contracts/cloud-threads.js"
import { disk, diskFiles } from "../base/physical-files.js"

// The disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs` opens an `.asar` it meets (every
// `node_modules/electron` holds one) as a folder, and keeps it open.
const { constants } = disk
const { access, lstat, mkdir, opendir, readdir, readFile, readlink, rename, rm, writeFile } = diskFiles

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
  return await present(join(folder, ".git")) && git.succeeds(folder, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])
}

/**
 * The Git directory of `folder`, a worktree of `repoRoot` whose folder is gone: it still holds its index. Undefined when
 * the repository doesn't know it. Throws, given `branch`, unless there's exactly one and it's whole on that branch.
 */
export async function removedWorktree(git: Git, repoRoot: string, folder: string, branch?: string): Promise<string | undefined> {
  const common = await git.output(repoRoot, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
  const entries = join(common, "worktrees")
  const matches: string[] = []
  for (const entry of await readdir(entries, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT") return []
    throw error
  })) {
    if (!entry.isDirectory()) continue
    const dir = join(entries, entry.name)
    const link = (await readFile(join(dir, "gitdir"), "utf8")).trimEnd()
    if (sameFolder(resolve(dir, link), join(folder, ".git"))) matches.push(dir)
  }
  const [dir] = matches
  if (dir && branch !== undefined) {
    if (matches.length !== 1 || !sameFolder(resolve(dir, (await readFile(join(dir, "commondir"), "utf8")).trimEnd()), common) ||
        (await readFile(join(dir, "HEAD"), "utf8")).trimEnd() !== "ref: refs/heads/" + branch || !(await present(join(dir, "index"))))
      throw new Error("Restore the original worktree registration before bringing the Thread back.")
  }
  return dir
}

/**
 * Makes `folder` a worktree of `repoRoot` again, keeping whatever files it holds: told where its repository is now when
 * the repository moved (`git worktree repair`), or added to it afresh when the repository doesn't know it (a fresh
 * clone, or a worktree Git pruned). A missing folder requires the verified original branch. Only an existing
 * folder explicitly reconnected to a new clone can fall back to detached HEAD, keeping its files as changes.
 */
export async function reattachWorktree(git: Git, repoRoot: string, folder: string, branch: string | undefined): Promise<void> {
  if (await present(join(folder, ".git"))) {
    await git.output(repoRoot, ["worktree", "repair", folder]).catch(() => "")
    if (await workingCheckout(git, folder)) return
  }
  // A removed folder can still own an index. Reconnect that exact Git directory
  // without pruning this or any other worktree's registration.
  if (!(await present(folder))) {
    if (!branch) throw new Error("Restore the original worktree branch first.")
    const dir = await removedWorktree(git, repoRoot, folder, branch)
    await mkdir(dirname(folder), { recursive: true, mode: 0o700 })
    await mkdir(folder, { mode: 0o700 })
    if (dir) {
      await writeFile(join(folder, ".git"), "gitdir: " + dir + "\n", { flag: "wx" })
    } else {
      await git.output(repoRoot, ["worktree", "add", "--quiet", "--no-checkout", folder, branch])
      await git.output(folder, ["read-tree", "HEAD"])
    }
    await git.output(folder, ["checkout-index", "--all"])
    return
  }
  const onBranch = branch !== undefined
    && (await git.succeeds(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]))
    && !(await git.output(repoRoot, ["worktree", "list", "--porcelain"])).split("\n").includes(`branch refs/heads/${branch}`)
  // Added without its files, which would hold the repository's turn while they're written (`Git.run`); filled after.
  const add = (path: string) =>
    git.output(repoRoot, ["worktree", "add", "--quiet", "--no-checkout", ...onBranch && branch ? [path, branch] : ["--detach", path, "HEAD"]])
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
 * identical keeps the checkout. A clean retirement can also leave empty directories that Git never recorded.
 */
export async function restoredFilesMatch(git: Git, path: string, tree: string, allowEmptyFolders = false, checkKeeps = false): Promise<boolean> {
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
    if (checkKeeps && (entry.name === ".keep" || entry.name.endsWith(".owner.json"))) return false
    const saved = expected.get(file)
    if (!saved && allowEmptyFolders && entry.isDirectory()) continue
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
