import { relative, sep } from "node:path"
import type { Git } from "@mako/git"
import { MOVE_CHECKPOINT_MAX_BYTES, type MoveCheckpoint } from "@mako/protocol/moves"
import { localWords } from "@mako/protocol/computer-words"
import { startAccess, type CloudStartAccess, type CloudStartPlan } from "../contracts/cloud-start.js"
import { githubRepositoryUrl, type GitHubAccessAnswer } from "../contracts/cloud-threads.js"
import { discoverRepositories, MAX_PROJECT_REPOSITORIES } from "../git/index.js"
import { publicOnGitHub } from "./move-access.js"
import { captureLeaving, checkoutWork, SecretScan, unpushedSecret } from "./cloud-checkpoints.js"

export type CloudStartPlanDeps = {
  git: Git
  /** Whether anyone can clone it (`publicOnGitHub`). */
  isPublic?(url: string): Promise<boolean>
  /** The account's word on a private one; undefined when it can't say. */
  access?(url: string): Promise<GitHubAccessAnswer | undefined>
  now?(): number
}

/** How long a repository's access is taken as read: an open one for ten minutes, a refusal only briefly, so a fix is seen. */
const OPEN_KEPT_MS = 10 * 60_000
const REFUSED_KEPT_MS = 5_000

/**
 * What a cloud start of a folder starts from and leaves here (`CloudStartPlan`), read as Cloud is chosen and again as
 * the folder's Git changes: a few local Git reads, and the repository's access asked of GitHub and the account at most
 * every ten minutes once it's open, so the choice says before the send what the clone would say after it.
 */
export class CloudStartPlans {
  readonly #deps: CloudStartPlanDeps
  readonly #access = new Map<string, { at: number; access: CloudStartAccess; asking?: Promise<CloudStartAccess> }>()
  /** Whether a blob's text looks like a secret, read once per blob across plans and captures. */
  readonly #scan = new SecretScan()

  constructor(deps: CloudStartPlanDeps) {
    this.#deps = deps
  }

  async plan(folder: string): Promise<CloudStartPlan> {
    const read = (args: readonly string[]) => this.#deps.git.output(folder, args).then((out) => out.trim(), () => undefined)
    const root = await read(["rev-parse", "--show-toplevel"])
    if (!root) {
      // A project folder of several repositories: a cloud start clones one, so it says which the folder holds.
      const found = await discoverRepositories(folder, { maxRepositories: MAX_PROJECT_REPOSITORIES + 1 }).catch(() => undefined)
      const repositories = found && !found.limited && found.roots.length <= MAX_PROJECT_REPOSITORIES ? found.roots.map((at) => relative(folder, at).split(sep).join("/")).sort() : []
      return repositories.length ? { kind: "away", why: "project-folder", repositories } : { kind: "away", why: "not-git" }
    }
    const remote = await read(["remote", "get-url", "origin"])
    if (!remote) return { kind: "away", why: "no-remote" }
    const url = githubRepositoryUrl(remote)
    if (!url) {
      const host = hostOf(remote)
      return { kind: "away", why: "other-remote", ...host && { remote: host } }
    }
    // What the machine clones (`folderRepository`): the upstream branch when it's on origin, else origin's default.
    const [upstream, defaultRef, status, access] = await Promise.all([
      read(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]),
      read(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]),
      read(["status", "--porcelain=v1", "--untracked-files=normal", "--ignore-submodules=dirty"]),
      this.#accessOf(url),
    ])
    const base = upstream?.startsWith("origin/") ? upstream : defaultRef?.startsWith("origin/") ? defaultRef : "origin"
    const unpushed = base === "origin" ? 0 : Number(await read(["rev-list", "--count", `${base}..HEAD`])) || 0
    const uncommitted = status ? status.split("\n").filter(Boolean).length : 0
    // A commit goes whole or not at all: one that holds a secret keeps every change here, as it keeps a cloud checkpoint.
    const held = unpushed ? await unpushedSecret(this.#deps.git, root, this.#scan).catch(() => undefined) : undefined
    return { kind: "clones", repository: url.slice("https://github.com/".length), url, base, uncommitted, unpushed, access, ...held && { held } }
  }

  /**
   * The folder's checkout for a cloud start that brings it, captured into `scratch` as a cloud checkpoint takes it
   * (`captureLeaving`): its unpushed commits, its index and its files, with what never leaves this Mac left here
   * (anything Git ignores, files named like secrets or whose text looks like one, dependency and build folders, large
   * untracked files). Refused when an unpushed commit holds a secret.
   */
  async capture(folder: string, scratch: string): Promise<{ checkpoint: MoveCheckpoint; file: string }> {
    const git = this.#deps.git
    const root = (await git.output(folder, ["rev-parse", "--show-toplevel"])).trim()
    const work = await checkoutWork(git, root)
    const held = work.unpushed ? await unpushedSecret(git, root, this.#scan) : undefined
    if (held) throw new Error(localWords(`An unpushed commit holds ${held}, which stays on this Mac, so this folder's changes can't be brought. Remove it from the commit, or start from what's pushed.`))
    const { checkpoint, file } = await captureLeaving(git, root, scratch, work, this.#scan, MOVE_CHECKPOINT_MAX_BYTES)
    return { checkpoint, file }
  }

  /** Whether a machine could clone `url`, kept a while: open for ten minutes, a refusal for a few seconds. */
  #accessOf(url: string): Promise<CloudStartAccess> {
    const now = this.#deps.now?.() ?? Date.now()
    const kept = this.#access.get(url)
    if (kept?.asking) return kept.asking
    if (kept && now - kept.at < (kept.access.kind === "open" ? OPEN_KEPT_MS : REFUSED_KEPT_MS)) return Promise.resolve(kept.access)
    const asking = this.#ask(url).then((access) => {
      this.#access.set(url, { at: this.#deps.now?.() ?? Date.now(), access })
      return access
    })
    this.#access.set(url, { at: now, access: kept?.access ?? { kind: "unknown" }, asking })
    return asking
  }

  async #ask(url: string): Promise<CloudStartAccess> {
    const isPublic = this.#deps.isPublic ?? ((repository: string) => publicOnGitHub(repository))
    if (await isPublic(url).catch(() => false)) return { kind: "open" }
    return startAccess(await this.#deps.access?.(url).catch(() => undefined))
  }
}

/** The host a remote names (`gitlab.com`), for the words; undefined for a path or a URL it can't read. */
function hostOf(remote: string): string | undefined {
  const scp = /^[^@/\s]+@([^:/\s]+):/.exec(remote)
  if (scp) return scp[1]
  try {
    const host = new URL(remote).hostname
    return host || undefined
  } catch {
    return undefined
  }
}
