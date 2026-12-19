import { lstat, realpath, readFile } from "node:fs/promises"
import { join, normalize, resolve } from "node:path"
import type { Git } from "@mako/git"
import { sameFolder } from "../base/real-folders.js"
import { worktreeCheckout, type RetiredWorktree, type ThreadWorktree } from "../contracts/thread-worktrees.js"
import { checkoutKey, nearestCheckout } from "../contracts/worktree-paths.js"
import type { ThreadStore } from "../threads/index.js"
import { verifyReturningWorktree } from "./move-checkpoint.js"

/** A parent can be a single checkout or one slot of a project. Keep the edges
 * while a child is retired too. Lookup never searches the disk for candidates. */
export class WorktreeSources {
  private version?: string
  private used?: Set<string>
  private readonly retired = new Map<string, RetiredWorktree>()
  private readonly active = new Map<string, ThreadWorktree[]>()
  private readonly threads: ThreadStore

  constructor(threads: ThreadStore) {
    this.threads = threads
  }

  private refresh(): void {
    const version = this.threads.version()
    if (version === this.version) return
    this.used = undefined
    this.active.clear()
    this.retired.clear()
    for (const row of this.threads.retiredWorktrees()) {
      this.retired.set(checkoutKey(row.path), row)
      for (const member of row.repositories ?? []) this.retired.set(checkoutKey(member.path), row)
    }
    this.version = version
  }

  private index(): Set<string> {
    this.refresh()
    if (!this.used) {
      const used = new Set<string>()
      for (const row of this.threads.worktrees()) {
        const path = checkoutKey(worktreeCheckout(row))
        const group = this.active.get(path)
        if (group) group.push(row)
        else this.active.set(path, [row])
        used.add(checkoutKey(row.repoRoot))
        used.add(checkoutKey(row.project))
      }
      for (const row of new Set(this.retired.values())) {
        used.add(checkoutKey(row.project))
        for (const member of row.repositories ?? [row]) used.add(checkoutKey(member.repoRoot))
      }
      this.used = used
    }
    return this.used
  }

  registered(checkout: string): readonly ThreadWorktree[] {
    this.index()
    return this.active.get(checkoutKey(checkout)) ?? []
  }

  dependency(checkout: string, members: readonly { path: string }[]): string | undefined {
    const used = this.index()
    if (used.has(checkoutKey(checkout)) || members.some(member => used.has(checkoutKey(member.path))))
      return "Another Thread needs this checkout as its project. Keep it until that Thread no longer depends on it."
    return undefined
  }

  retiredAt(folder: string): RetiredWorktree | undefined {
    this.refresh()
    return nearestCheckout(this.retired, normalize(folder))
  }
}

/** A path can now name an enclosing repository, another clone or a link to a
 * different checkout of the same repository. None can vouch for ignored files. */
export async function sourcePresent(git: Git, folder: string): Promise<boolean> {
  const physical = await realpath(folder).catch(() => undefined)
  if (!physical || checkoutKey(physical) !== checkoutKey(folder) || !await lstat(join(folder, ".git")).then(info => !info.isSymbolicLink(), () => false)) return false
  const [root, dir, common, head] = (await git.readOutput(folder,
    ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir", "--verify", "--quiet", "HEAD^{commit}"]).catch(() => "")).split("\n")
  if (!dir || !common || !head || !sameFolder(root, folder)) return false
  if (sameFolder(dir, common)) return true
  const back = await readFile(join(dir, "gitdir"), "utf8").catch(() => "")
  return Boolean(back && sameFolder(resolve(dir, back.trimEnd()), join(folder, ".git")))
}

export class UnavailableSource extends Error {}

export async function verifySource(git: Git, member: { path: string; repoRoot: string }): Promise<void> {
  const { path, repoRoot } = member
  if (sameFolder(path, repoRoot) || checkoutKey(await realpath(path)) !== checkoutKey(path) || !await sourcePresent(git, repoRoot))
    throw new UnavailableSource(`Restore the original project at ${repoRoot} before retiring this checkout.`)
  await verifyReturningWorktree(git, path, repoRoot)
}
