import { realpath } from "node:fs/promises"
import { basename, dirname, isAbsolute, relative } from "node:path"
import { commonDirOf, storedRef, type Git } from "@mako/git"
import { githubRepository } from "../contracts/projects.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog } from "../base/host-log.js"

/**
 * An open pull request beside its base, in Git alone: whether the base merges into it cleanly, the merge commit Mako
 * pushes when it does, and the proof that a newer head is only such merges. Everything is done on commits
 * (`merge-tree`, `commit-tree`), so no checkout's files or index are read or written, whoever works in it. The one
 * thing written to a checkout is a fast-forward of the branch it has out (`follow`), which Git itself refuses where it
 * would touch an uncommitted change.
 */

/** A pull request whose branch is in `origin`, as Git finds it. */
export interface BasePull {
  /** `owner/name`. */
  repository: string
  /** Any folder of the repository; its checkouts share what's read and written here. */
  repo: string
  /** Its head branch and the branch it merges into, without `origin/`. */
  branch: string
  base: string
}

/** How a branch stands against its base, at the two commits it was read at. */
export type BaseStanding = { head: string; tip: string } & (
  /** It holds everything the base has. */
  | { kind: "current" }
  /** The base merges into it without a conflict, as `tree`. */
  | { kind: "clean"; tree: string }
  | { kind: "conflicts"; files: string[] }
)

/** What came of bringing a base into a branch: pushed as `head`, or nothing was, and how the branch stands. */
export type BaseTaken = { kind: "pushed"; head: string; from: string } | BaseStanding | { kind: "moved" }

/** Conflicting files a notice names; the rest are counted. */
const NAMED_FILES = 12
/** Changes on the base a notice names. */
const NAMED_CHANGES = 6
/** Base merges in a row a newer head may be made of and still be proven. */
const PROVEN_MERGES = 24
const NETWORK_MS = 60_000
const OBJECT_ID = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/

const remoteRef = (branch: string) => `refs/remotes/origin/${branch}`

export class PullBases {
  readonly #git: Git
  readonly #push: (cwd: string, commit: string, branch: string, repository: string) => Promise<void>

  /** `push` sends one commit to a branch of `origin`, never forcing, and throws when `origin` refuses it. */
  constructor(git: Git, push: (cwd: string, commit: string, branch: string, repository: string) => Promise<void>) {
    this.#git = git
    this.#push = push
  }

  /** The folder every checkout of `folder`'s repository shares, when its `origin` is `repository`. */
  async repo(folder: string, repository: string): Promise<string | undefined> {
    const remote = githubRepository(await this.#git.output(folder, ["remote", "get-url", "origin"]).catch(() => ""))
    return remote && `${remote.owner}/${remote.name}`.toLowerCase() === repository.toLowerCase() ? commonDirOf(folder) : undefined
  }

  /** The branch and base as last fetched or pushed here, from Git's files where they can say: no process, no network. */
  async tips({ repo, branch, base }: BasePull): Promise<{ head?: string; tip?: string }> {
    const at = async (name: string) => {
      const stored = await storedRef(repo, remoteRef(name)).catch(() => undefined)
      return stored === undefined ? await this.#git.readOutput(repo, ["rev-parse", "--verify", "--quiet", `${remoteRef(name)}^{commit}`]).catch(() => null) || null : stored
    }
    const [head, tip] = await Promise.all([at(branch), at(base)])
    return { ...(head && { head }), ...(tip && { tip }) }
  }

  /** Reads both branches from `origin`; false when it can't, as when either isn't there (a fork's branch, a deleted one). */
  async fetch({ repo, branch, base }: BasePull): Promise<boolean> {
    try {
      await this.#git.run({ cwd: repo, args: ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "origin", ...new Set([base, branch].map((name) => `+refs/heads/${name}:${remoteRef(name)}`))], timeoutMs: NETWORK_MS })
      return true
    } catch (error) {
      hostLog("pull-requests", "a pull request's branches couldn't be fetched", { branch, base, error: errorMessage({ error }) })
      return false
    }
  }

  /** How the branch stands against its base as both were last read; undefined when either is unknown here or Git is too old to say. */
  async standing(pull: BasePull): Promise<BaseStanding | undefined> {
    const { head, tip } = await this.tips(pull)
    if (!head || !tip || !(await this.#git.mergesWithoutCheckout())) return undefined
    const at = { head, tip }
    if (await this.#holds(pull.repo, tip, head)) return { ...at, kind: "current" }
    const merged = await this.#merge(pull.repo, head, tip)
    return "tree" in merged ? { ...at, kind: "clean", tree: merged.tree } : { ...at, kind: "conflicts", files: merged.files }
  }

  /**
   * Merges the base into the branch and pushes it, when both are read now, the branch is still at `head` and Git
   * merges them without a conflict. The commit is the same each time it's made of the same two (its dates are the
   * base's), so one pushed by a host that stopped before writing so is found there and never pushed again. A push the
   * branch moved ahead of is refused by `origin`, and nothing is forced.
   */
  async take(pull: BasePull, head: string): Promise<BaseTaken> {
    if (!(await this.fetch(pull))) return { kind: "moved" }
    const standing = await this.standing(pull)
    if (!standing || standing.head !== head) return { kind: "moved" }
    if (standing.kind !== "clean") return standing
    const when = await this.#git.output(pull.repo, ["show", "-s", "--format=%cI", standing.tip])
    const signed = await this.#git.readOutput(pull.repo, ["config", "--type=bool", "--get", "commit.gpgsign"]).catch(() => "")
    const made = await this.#git.run({
      cwd: pull.repo,
      args: ["commit-tree", ...(signed === "true" ? ["-S"] : []), standing.tree, "-p", head, "-p", standing.tip, "-m", `Merge ${pull.base} into ${pull.branch}`],
      env: { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when },
    })
    const commit = made.stdout.toString("utf8").trim()
    try {
      await this.#push(pull.repo, commit, pull.branch, pull.repository)
    } catch (error) {
      // Refused because it moved, or an answer that was lost: what `origin` has now says which.
      if (!(await this.fetch(pull))) throw error
      const now = (await this.tips(pull)).head
      if (now !== commit) {
        if (now !== head) return { kind: "moved" }
        throw error
      }
    }
    hostLog("pull-requests", "took a base in", { repository: pull.repository, branch: pull.branch, base: pull.base, from: head, head: commit })
    return { kind: "pushed", head: commit, from: head }
  }

  /**
   * Whether `to` is `from` with nothing but clean merges of its base since: each commit has two parents, the second one
   * the base already holds, and exactly the tree Git makes of the two. Read from the commits, never from who wrote them.
   */
  async onlyBaseSince(pull: BasePull, from: string, to: string): Promise<boolean> {
    if (from === to) return true
    if (!OBJECT_ID.test(from) || !OBJECT_ID.test(to) || !(await this.#git.mergesWithoutCheckout()) || !(await this.fetch(pull))) return false
    try {
      let at = to
      for (let merges = 0; merges < PROVEN_MERGES; merges += 1) {
        const [, own, taken, more] = (await this.#git.readOutput(pull.repo, ["rev-list", "--parents", "-n", "1", at])).split(" ")
        if (!own || !taken || more || !(await this.#holds(pull.repo, taken, remoteRef(pull.base)))) return false
        const merged = await this.#merge(pull.repo, own, taken)
        if (!("tree" in merged) || merged.tree !== await this.#git.readOutput(pull.repo, ["rev-parse", `${at}^{tree}`])) return false
        if (own === from) return true
        at = own
      }
    } catch (error) {
      hostLog("pull-requests", "a newer head couldn't be proven a clean merge", { branch: pull.branch, error: errorMessage({ error }) })
    }
    return false
  }

  /**
   * Moves the checkout under `folder` that has the branch out on to what was pushed for it. Only by a fast-forward, so
   * local commits stay as they are, and Git refuses one that would write over an uncommitted or untracked file. True
   * when the checkout holds it after.
   */
  async follow({ repo, branch }: BasePull, folder: string, head: string): Promise<boolean> {
    const checkout = await this.#checkout(repo, branch, folder)
    if (!checkout) return false
    const run = (args: string[]) => this.#git.succeeds(checkout, args)
    if (await run(["merge-base", "--is-ancestor", head, "HEAD"])) return true
    // The repository's own hooks aren't run for it: what they'd do in the checkout is its Thread's to start.
    return run(["-c", "core.hooksPath=/dev/null", "merge", "--ff-only", "--quiet", head])
  }

  /** Whether a checkout under `folder` has the branch out: the pull request is of that folder's work. */
  async hasOut(repo: string, branch: string, folder: string): Promise<boolean> {
    return (await this.#checkout(repo, branch, folder)) !== undefined
  }

  /** Whether the branch has commits here that `origin` doesn't, as last read. */
  async unpushed({ repo, branch }: BasePull): Promise<boolean> {
    const count = await this.#git.readOutput(repo, ["rev-list", "--count", `${remoteRef(branch)}..refs/heads/${branch}`]).catch(() => "0")
    return Number(count) > 0
  }

  /** What changed `files` on the base since the branch last held it, newest first: "#12 Add a flag (abc1234)". */
  async changesTo(pull: BasePull, { head, tip }: { head: string; tip: string }, files: readonly string[]): Promise<string[]> {
    try {
      const from = await this.#git.readOutput(pull.repo, ["merge-base", head, tip])
      const log = await this.#git.readOutput(pull.repo, ["log", "--first-parent", "-n", String(NAMED_CHANGES), "--format=%h%x1f%s%x1f%b%x1e", `${from}..${tip}`, "--", ...files.map((file) => `:(top,literal)${file}`)])
      return log.split("\x1e").flatMap((entry) => {
        const [commit = "", subject = "", body = ""] = entry.trim().split("\x1f")
        return commit ? [changeWords(commit, subject, body)] : []
      })
    } catch {
      return []
    }
  }

  async #checkout(repo: string, branch: string, folder: string): Promise<string | undefined> {
    const listed = await this.#git.readOutput(repo, ["worktree", "list", "--porcelain"]).catch(() => "")
    const within = await realpath(folder).catch(() => folder)
    for (const entry of listed.split(/\n\n+/)) {
      if (!entry.split("\n").includes(`branch refs/heads/${branch}`)) continue
      const path = /^worktree (.+)$/m.exec(entry)?.[1]
      const real = path && await realpath(path).catch(() => undefined)
      if (real && (inside(real, within) || inside(within, real))) return real
    }
    return undefined
  }

  /** Whether `tip` has `commit` in its history; a failure to say throws. */
  async #holds(repo: string, commit: string, tip: string): Promise<boolean> {
    return (await this.#git.run({ cwd: repo, args: ["merge-base", "--is-ancestor", commit, tip], read: true, codes: [0, 1] })).code === 0
  }

  /** The two merged as Git merges them in a checkout of `ours`: the attributes, and so the merge drivers, are that commit's. */
  async #merge(repo: string, ours: string, theirs: string): Promise<{ tree: string } | { files: string[] }> {
    // From the main checkout's folder, where a merge driver named by a relative path is found; nothing there is written.
    const cwd = basename(repo) === ".git" ? dirname(repo) : repo
    const result = await this.#git.run({ cwd, args: ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", ours, theirs], env: { GIT_ATTR_SOURCE: ours }, codes: [0, 1] })
    const [tree = "", ...files] = result.stdout.toString("utf8").split("\0").filter(Boolean)
    return result.code === 0 ? { tree: tree.trim() } : { files: [...new Set(files)] }
  }
}

function inside(path: string, folder: string): boolean {
  const from = relative(folder, path)
  return !from.startsWith("..") && !isAbsolute(from)
}

/** One change on a base in a few words: the pull request that made it when its message names one, else its commit. */
function changeWords(commit: string, subject: string, body: string): string {
  const merged = /^Merge pull request #(\d+) /.exec(subject)
  const squashed = /^(.*)\s\(#(\d+)\)$/.exec(subject)
  const number = merged?.[1] ?? squashed?.[2]
  const title = (merged ? body.split("\n").find((line) => line.trim()) ?? "" : squashed?.[1] ?? subject).trim()
  const short = title.length > 90 ? `${title.slice(0, 89)}…` : title
  return [number && `#${number}`, short, `(${commit})`].filter(Boolean).join(" ")
}

/** Files as a sentence names them: the first dozen, the rest counted. */
export function filesWords(files: readonly string[]): string {
  const more = files.length - NAMED_FILES
  return `${files.slice(0, NAMED_FILES).join(", ")}${more > 0 ? ` and ${more} more` : ""}`
}
