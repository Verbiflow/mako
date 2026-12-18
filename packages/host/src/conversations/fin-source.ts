import { createHash } from "node:crypto"
import { realpath, stat } from "node:fs/promises"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import type { Git } from "@mako/git"
import { CommittedFinSourceSchema, finProjectFolders, type CommittedFinSource } from "../contracts/fin-source.js"
import { githubRepositoryUrl } from "../contracts/cloud-threads.js"
import type { InstructionEdits } from "../contracts/children.js"
import { projectRepositories } from "../git/index.js"

/** Fixed failure categories, never Git output (which may contain an authenticated remote). */
export class FinSourceError extends Error {
  readonly reason: "unavailable" | "remote" | "dirty" | "unpublished" | "changed" | "digest" | "checkout" | "cwd" | "unsupported"
  /** In a project folder of several repositories: which one, by its place in the folder. */
  readonly repository: string | undefined
  constructor(reason: FinSourceError["reason"], repository?: string) {
    super(`The Fin's committed source could not be verified (${reason}${repository ? ` in ${repository}` : ""}).`)
    this.reason = reason
    this.repository = repository
  }
}

/** Canonical field order is independent of JSON member order at either host. This is identity, not authority. */
export function sealFinSource(source: Omit<CommittedFinSource, "sha256">): CommittedFinSource {
  const checked = CommittedFinSourceSchema.parse({ ...source, sha256: "0".repeat(64) })
  const repository = (each: CommittedFinSource["repository"]) => ({ url: each.url, ...(each.branch && { branch: each.branch }) })
  // A source of one repository seals as it always did: `project` joins the body only when there is one.
  const project = checked.project && { path: checked.project.path, others: checked.project.others.map(other => ({ path: other.path, repository: repository(other.repository), commit: other.commit })) }
  const body = { version: checked.version, repository: repository(checked.repository), commit: checked.commit, cwd: checked.cwd, ...(project && { project }) }
  return { ...body, sha256: createHash("sha256").update(JSON.stringify(body)).digest("hex") }
}

export function checkedFinSource(source: CommittedFinSource): CommittedFinSource {
  const parsed = CommittedFinSourceSchema.safeParse(source)
  if (!parsed.success || sealFinSource(parsed.data).sha256 !== parsed.data.sha256) throw new FinSourceError("digest")
  return parsed.data
}

/** Each inspection is bounded and output truncation is a refusal, not partial evidence. */
async function read(git: Git, cwd: string, args: readonly string[], codes?: readonly number[]): Promise<string> {
  try {
    const result = await git.run({ cwd, args, codes, read: true, timeoutMs: 15_000, maxBytes: 4 * 1024 ** 2, env: { GIT_TERMINAL_PROMPT: "0" } })
    if (result.truncated) throw new FinSourceError("unavailable")
    return result.stdout.toString("utf8").trim()
  } catch { throw new FinSourceError("unavailable") }
}

async function clean(git: Git, root: string): Promise<void> {
  if (await read(git, root, ["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"])) throw new FinSourceError("dirty")
  const files = await read(git, root, ["ls-files", "--stage", "-v"])
  if (files.split("\n").some(row => /^[a-zS] /.test(row) || /^\S 160000 /.test(row))) throw new FinSourceError("unsupported")
}

/** Whether `cwd` is in a Git work tree: a folder that holds repositories without being one is not. */
async function inRepository(git: Git, cwd: string): Promise<boolean> {
  try {
    const result = await git.run({ cwd, args: ["rev-parse", "--is-inside-work-tree"], codes: [0, 128], read: true, timeoutMs: 15_000, maxBytes: 4096, env: { GIT_TERMINAL_PROMPT: "0" } })
    return result.code === 0 && result.stdout.toString("utf8").trim() === "true"
  } catch { throw new FinSourceError("unavailable") }
}

const inside = (root: string, path: string) => {
  const under = relative(root, path)
  return !(isAbsolute(under) || under === ".." || under.startsWith(`..${sep}`))
}

/**
 * One repository's committed, pushed tip, as a Fin's source names it: its GitHub remote, branch and commit, read with
 * its checkout clean before and after, and the tip on the remote. Uncommitted work is refused, never carried.
 */
async function pinnedTip(git: Git, root: string): Promise<{ repository: CommittedFinSource["repository"]; commit: string }> {
  const commit = await read(git, root, ["rev-parse", "--verify", "HEAD^{commit}"])
  // Keep the logical origin, not a machine-specific url.insteadOf expansion.
  const url = githubRepositoryUrl(await read(git, root, ["config", "--get", "remote.origin.url"]))
  if (!url) throw new FinSourceError("remote")
  await clean(git, root)
  const branch = await read(git, root, ["symbolic-ref", "--quiet", "--short", "HEAD"], [0, 1])
  // Only a published tip is accepted in this first slice. Detached HEAD can match any advertised head/tag.
  const refs = await read(git, root, ["ls-remote", "--heads", "--tags", "origin", ...(branch ? [`refs/heads/${branch}`] : [])])
  if (!refs.split("\n").some(row => row.split(/\s+/)[0] === commit)) throw new FinSourceError("unpublished")
  if (await read(git, root, ["rev-parse", "--verify", "HEAD^{commit}"]) !== commit) throw new FinSourceError("changed")
  if (githubRepositoryUrl(await read(git, root, ["config", "--get", "remote.origin.url"])) !== url) throw new FinSourceError("changed")
  await clean(git, root)
  return { repository: { url, ...(branch && { branch }) }, commit }
}

/** The folders of a repository's work trees that have `branch` checked out, from `git worktree list` (none that Git would prune). */
async function checkedOutAt(git: Git, root: string, branch: string): Promise<string[]> {
  const listing = await read(git, root, ["worktree", "list", "--porcelain"])
  const folders: string[] = []
  for (const block of listing.split(/\n\n+/)) {
    const lines = block.split("\n")
    const folder = lines.find(line => line.startsWith("worktree "))?.slice("worktree ".length)
    if (folder && lines.includes(`branch refs/heads/${branch}`) && !lines.some(line => line === "prunable" || line.startsWith("prunable "))) folders.push(folder)
  }
  return folders
}

/**
 * What a cloud Fin starts from besides its folder's own checkouts (`AgentsStartInput.workspace`): the branch it's
 * asked to work on, or with none, the base it starts from, a branch on the remote (`origin/` or `refs/heads/` before
 * its name is read past). A tag or a bare commit is no base there: a cloud machine clones a branch.
 */
export type FinSourceStart = { branch: string } | { base: string }

/** A base as the branch it names on the remote: `origin/main` and `refs/heads/main` are `main`. */
export function baseBranch(base: string): string {
  return base.replace(/^refs\/heads\//, "").replace(/^(?:refs\/remotes\/)?origin\//, "")
}

/**
 * One repository's pushed tip of `branch`: the branch's commit on its remote, whatever the checkout at `root` has
 * checked out, and the branch here must have nothing its remote lacks, since a Fin started here would have it. `own`,
 * the workspace branch the Fin works on: a work tree with it checked out must be clean too, so work on the Fin's own
 * branch is refused, never dropped. A base isn't the Fin's to carry on: a Fin started here gets a worktree made from
 * its commits too, so uncommitted work in its checkouts stays theirs.
 */
async function branchTip(git: Git, root: string, branch: string, own: boolean): Promise<{ repository: CommittedFinSource["repository"]; commit: string }> {
  const url = githubRepositoryUrl(await read(git, root, ["config", "--get", "remote.origin.url"]))
  if (!url) throw new FinSourceError("remote")
  const refs = await read(git, root, ["ls-remote", "--heads", "origin", `refs/heads/${branch}`])
  const commit = refs.split("\n").map(row => row.split(/\s+/)).find(([, ref]) => ref === `refs/heads/${branch}`)?.[0]
  if (!commit || !/^[0-9a-f]{40,64}$/.test(commit)) throw new FinSourceError("unpublished")
  const cleanWhereCheckedOut = async () => {
    if (own) for (const folder of await checkedOutAt(git, root, branch)) await clean(git, folder)
  }
  await cleanWhereCheckedOut()
  const local = await read(git, root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`], [0, 1])
  // A local branch behind its remote is fine: the Fin starts further on. One with commits the remote lacks is not.
  if (local && local !== commit) {
    const within = (tip: string) => git.run({ cwd: root, args: ["merge-base", "--is-ancestor", local, tip], codes: [0, 1, 128], read: true, timeoutMs: 15_000, maxBytes: 4096, env: { GIT_TERMINAL_PROMPT: "0" } }).then(result => result.code, () => undefined)
    const behind = await within(commit)
    // A remote tip this checkout hasn't fetched can't be walked: the branch as last fetched, holding all of it, says the same.
    if (behind !== 0 && !(behind === 128 && await within(`refs/remotes/origin/${branch}`) === 0)) throw new FinSourceError("unpublished")
  }
  await cleanWhereCheckedOut()
  return { repository: { url, branch }, commit }
}

/**
 * Read the actual Apex checkout. A local-only commit or dirty tree needs a different, explicit source choice. A
 * folder of several repositories that is none itself (a project folder) is the source of each, every one a committed,
 * pushed tip: its first by path is the manifest's repository, the others its `project`, by their places in it.
 *
 * With `start`, each repository's source is instead the pushed tip of the workspace branch the Fin is asked to work on,
 * or with none, of its base (`branchTip`), not the checkout's own: a Fin on a branch of its own never had the Apex's
 * uncommitted work, here or anywhere, so the Apex's other work in its checkout doesn't hold it back.
 */
export async function captureFinSource(git: Git, folder: string, start?: FinSourceStart): Promise<CommittedFinSource> {
  const cwd = await realpath(folder).catch(() => { throw new FinSourceError("cwd") })
  const tipOf = (root: string) => (!start ? pinnedTip(git, root) : "branch" in start ? branchTip(git, root, start.branch, true) : branchTip(git, root, baseBranch(start.base), false))
  if (!(await inRepository(git, cwd))) return captureProject(git, cwd, tipOf)
  const root = await realpath(await read(git, cwd, ["rev-parse", "--show-toplevel"]))
  if (!inside(root, cwd)) throw new FinSourceError("cwd")
  const tip = await tipOf(root)
  return sealFinSource({ version: 1, ...tip, cwd: relative(root, cwd).split(sep).join("/") || "." })
}

async function captureProject(git: Git, cwd: string, tipOf: (root: string) => ReturnType<typeof pinnedTip>): Promise<CommittedFinSource> {
  const found = await projectRepositories(git, cwd).catch(() => undefined)
  if (!found || !("roots" in found)) throw new FinSourceError("unavailable")
  const tips: { path: string; repository: CommittedFinSource["repository"]; commit: string }[] = []
  for (const each of found.roots) {
    const root = await realpath(each).catch(() => { throw new FinSourceError("cwd") })
    const path = relative(cwd, root).split(sep).join("/")
    if (!path || !inside(cwd, root)) throw new FinSourceError("cwd", path || ".")
    try {
      if (await realpath(await read(git, root, ["rev-parse", "--show-toplevel"])) !== root) throw new FinSourceError("cwd")
      tips.push({ path, ...await tipOf(root) })
    } catch (error) {
      throw error instanceof FinSourceError ? new FinSourceError(error.reason, path) : error
    }
  }
  const [first, ...others] = tips
  if (!first) throw new FinSourceError("unavailable")
  // The same repository twice (a clone beside its own worktree) is one the machine can't place twice.
  if (new Set(tips.map(tip => tip.repository.url.toLowerCase())).size !== tips.length) throw new FinSourceError("unsupported")
  return sealFinSource({ version: 1, repository: first.repository, commit: first.commit, cwd: ".", project: { path: first.path, others } })
}

/** One prepared checkout at its pinned tip: its own root, the source's remote and commit, and clean. */
async function verifyCheckout(git: Git, root: string, repository: CommittedFinSource["repository"], commit: string): Promise<void> {
  if (await realpath(await read(git, root, ["rev-parse", "--show-toplevel"])) !== root) throw new FinSourceError("cwd")
  const remote = githubRepositoryUrl(await read(git, root, ["config", "--get", "remote.origin.url"]))
  if (remote !== repository.url || await read(git, root, ["rev-parse", "--verify", "HEAD^{commit}"]) !== commit) throw new FinSourceError("checkout")
  await clean(git, root)
}

/**
 * Normal placement's final source gate. It never switches a shared checkout or silently follows a moved branch. A
 * project's source is verified at every repository: `folder` is where its first was prepared, the others beside it at
 * their places, and its `cwd` is within the project folder.
 */
export async function verifyFinSource(git: Git, folder: string, input: CommittedFinSource): Promise<string> {
  const source = checkedFinSource(input)
  const root = await realpath(folder).catch(() => { throw new FinSourceError("cwd") })
  await verifyCheckout(git, root, source.repository, source.commit)
  let base = root
  if (source.project) {
    const placed = finProjectFolders(root, source)
    if (!placed) throw new FinSourceError("cwd")
    base = placed.root
    for (const other of source.project.others) {
      const at = await realpath(join(base, other.path)).catch(() => { throw new FinSourceError("cwd", other.path) })
      if (at !== join(base, other.path) || !inside(base, at)) throw new FinSourceError("cwd", other.path)
      try { await verifyCheckout(git, at, other.repository, other.commit) }
      catch (error) { throw error instanceof FinSourceError ? new FinSourceError(error.reason, other.path) : error }
    }
  }
  const cwd = await realpath(resolve(base, source.cwd)).catch(() => { throw new FinSourceError("cwd") })
  if (!(await stat(cwd)).isDirectory()) throw new FinSourceError("cwd")
  if (!inside(base, cwd)) throw new FinSourceError("cwd")
  return cwd
}

/** The project's instruction files, as Git pathspecs at any depth: what an agent reads as the project's own rules. */
const INSTRUCTION_PATHSPECS = [
  "CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", "AGENTS.local.md", "AGENTS.override.md", "GEMINI.md",
  ".claude/CLAUDE.md", ".claude/CLAUDE.local.md", ".claude/rules/**", ".cursor/rules/**",
].map((name) => `:(glob)**/${name}`)

/**
 * The instruction files a checkout has changed or new and uncommitted, which a Fin's new worktree, made from commits,
 * won't have: named in its brief (`instructionEditsLine`) so it reads them where they are, never copied in, where it
 * would commit them as its own. In a project folder of several repositories, each one's, by its place in the folder.
 * Ignored ones come with the worktree (`INSTRUCTION_CARRY`). Undefined for none, or a folder Git can't read.
 */
export async function instructionEdits(git: Git, folder: string): Promise<InstructionEdits | undefined> {
  const top = await git.output(folder, ["rev-parse", "--show-toplevel"]).then((text) => text.trim(), () => "")
  const base = top || folder
  const found = top ? { roots: [top] } : await projectRepositories(git, folder)
  if (!("roots" in found)) return undefined
  const files: string[] = []
  for (const root of found.roots) {
    const result = await git.run({ cwd: root, args: ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ...INSTRUCTION_PATHSPECS], read: true, timeoutMs: 15_000, maxBytes: 1024 ** 2, env: { GIT_TERMINAL_PROMPT: "0" } }).catch(() => undefined)
    if (!result || result.truncated) continue
    const records = result.stdout.toString("utf8").split("\0")
    for (let index = 0; index < records.length; index += 1) {
      const record = records[index]!
      if (record.length < 4) continue
      // A rename or copy is followed by the path it came from.
      if (/^[RC]/.test(record)) index += 1
      files.push(relative(base, join(root, record.slice(3))).split(sep).join("/"))
    }
  }
  return files.length ? { folder: base, files: files.sort() } : undefined
}
