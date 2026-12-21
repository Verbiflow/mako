import "./scratch-git.mjs"
import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { commonDirOf, Git } from "@mako/git"
import type { PullReading } from "@mako/host/contracts/pull-waits"
import { PullBases, type BasePull } from "@mako/host/git/index"
import { pushCommit } from "@mako/host/git/pull-requests"

/**
 * A pull request as real repositories: an `origin` in a folder, the clone a Fin's worktree is made from, and someone
 * else working on `origin` itself. What GitHub says of it (`reading`) is read from that `origin`.
 */

export function sh(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Someone", "-c", "user.email=someone@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
}

export function succeeds(cwd: string, ...args: string[]): boolean {
  try {
    sh(cwd, ...args)
    return true
  } catch {
    return false
  }
}

/** The network and GitHub stand in one local folder here, which `origin`'s address can't name as github.com. */
export class LocalBases extends PullBases {
  fetches = 0
  /** Nothing can be read from `origin`. */
  offline = false
  override async repo(folder: string): Promise<string | undefined> {
    return commonDirOf(folder)
  }
  override async fetch(pull: BasePull): Promise<boolean> {
    this.fetches += 1
    return !this.offline && super.fetch(pull)
  }
}

export class PullRepos {
  readonly origin: string
  /** Where someone else works: a checkout of `origin` itself, so what's committed there is on GitHub without a push. */
  readonly other: string
  readonly home: string
  readonly worktree: string
  readonly bases: LocalBases
  /** Whether the repository asks for a branch to have its base's latest before it merges. */
  strict = false
  checks: PullReading["checks"] = [{ name: "unit", state: "passed" }]
  /** What GitHub says besides, or instead of what `origin` holds. */
  patch: Partial<PullReading> = {}
  /** Mako's own pushes, oldest first. */
  readonly pushes: string[] = []
  /** Runs once as Mako is about to push, before it does; and once it has. */
  beforePush: (() => void | Promise<void>) | undefined
  afterPush: (() => void | Promise<void>) | undefined

  constructor(dir: string, readonly repository: string, readonly number: number, files: Record<string, string> = { "a.txt": "one\ntwo\nthree\n", "b.txt": "b\n" }) {
    this.origin = join(dir, "origin.git")
    this.other = join(dir, "other")
    this.home = join(dir, "home")
    this.worktree = join(dir, "fin")
    mkdirSync(dir, { recursive: true })
    sh(dir, "init", "--quiet", "--bare", "-b", "main", this.origin)
    sh(this.origin, "config", "receive.denyCurrentBranch", "ignore")
    sh(this.origin, "worktree", "add", "--quiet", "--orphan", "-b", "main", this.other)
    this.commit("Start", files)
    sh(dir, "clone", "--quiet", this.origin, this.home)
    sh(this.home, "config", "user.name", "Someone")
    sh(this.home, "config", "user.email", "someone@example.com")
    sh(this.home, "worktree", "add", "--quiet", "-b", "fin/work", this.worktree, "origin/main")
    const git = new Git()
    this.bases = new LocalBases(git, async (cwd, commit, branch, repo) => {
      const before = this.beforePush
      this.beforePush = undefined
      await before?.()
      await pushCommit(git, cwd, commit, branch, repo)
      this.pushes.push(commit)
      const after = this.afterPush
      this.afterPush = undefined
      await after?.()
    })
  }

  /** What GitHub says of a pull request from `branch` into `base`. */
  reading(): PullReading {
    const branch = this.patch.branch ?? "fin/work"
    const base = this.patch.base ?? "main"
    const merges = succeeds(this.origin, "merge-tree", "--write-tree", branch, base)
    const current = succeeds(this.origin, "merge-base", "--is-ancestor", base, branch)
    return { state: "open", url: `https://github.com/${this.repository}/pull/${this.number}`, head: this.head(branch), branch, base, author: "fin-bot", checks: this.checks, reviews: [],
      ...(!merges ? { merge: "conflicts" as const } : this.strict && !current ? { merge: "behind" as const } : {}), ...this.patch }
  }

  /** Someone lands on `branch`: another pull request, as GitHub merges it. */
  commit(title: string, files: Record<string, string>, branch = "main"): void {
    if (readFileSync(join(this.origin, "worktrees/other/HEAD"), "utf8").trim() !== `ref: refs/heads/${branch}`) sh(this.other, "checkout", "-q", branch)
    for (const [file, text] of Object.entries(files)) writeFileSync(join(this.other, file), text)
    sh(this.other, "add", "-A")
    sh(this.other, "commit", "-q", "-m", title)
  }

  /** The Fin commits and pushes. */
  work(files: Record<string, string>): string {
    for (const [file, text] of Object.entries(files)) writeFileSync(join(this.worktree, file), text)
    sh(this.worktree, "add", "-A")
    sh(this.worktree, "commit", "-q", "-m", "The Fin's work")
    sh(this.worktree, "push", "-q", "origin", "HEAD:refs/heads/fin/work")
    return this.head()
  }

  /** The Fin merges the base in, settling what conflicts with `files`, and pushes. */
  takeIn(files: Record<string, string> = {}): string {
    sh(this.worktree, "fetch", "-q", "origin")
    if (succeeds(this.worktree, "merge", "-q", "--no-edit", "origin/main")) sh(this.worktree, "push", "-q", "origin", "HEAD:refs/heads/fin/work")
    else this.work(files)
    return this.head()
  }

  /** Read from the file: nothing here packs its refs, and a process for each would be most of a script's time. */
  head(branch = "fin/work"): string {
    return readFileSync(join(this.origin, "refs/heads", branch), "utf8").trim()
  }
}
