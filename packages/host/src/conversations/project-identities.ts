import { stat } from "node:fs/promises"
import { dirname, join, relative, resolve, sep } from "node:path"
import { gitFileText, parseGitConfig } from "@mako/git"
import { locateCheckout } from "../base/checkout-location.js"
import { discoverRepositories } from "../git/index.js"
import { PROJECT_FOLDER_REPOSITORIES, projectFolderIdentity, repositoryIdentity, type ProjectIdentity } from "../contracts/project-identity.js"
import { checkoutKey, drivePath } from "../contracts/worktree-paths.js"

export interface ProjectIdentitiesDeps {
  /**
   * The folder `folder` stands for in its project: the same place in the main checkout, or in the project folder of
   * several repositories, for one in a Thread's worktree (however many worktrees back); `folder` itself otherwise.
   */
  project(folder: string): string
  /** The project folders of several repositories this device's Thread worktrees were made from. */
  projectFolders(): Iterable<string>
}

/** How many folders' answers are kept: a rail lists a few hundred projects at most. */
const KEPT = 2_000

/** A config's origin, by its path, with the modification time it was read at. */
type Remote = { mtime: number; url: string | undefined }

/**
 * Each folder's project identity (`@mako/host/contracts/project-identity`), read from files alone: a checkout's `.git`,
 * its repository's `config` and, for a folder that is no repository, the repositories it holds
 * (`discoverRepositories`, the same look a project folder's worktree takes). A folder in a Thread's worktree is first
 * taken to the folder it stands for in its project (`ProjectIdentitiesDeps.project`), and a folder inside a project
 * folder of several repositories (one this device made worktrees of, or one a Session works in) to that project
 * folder, so its repositories' Threads file under it.
 *
 * Answers are kept until the repository's config changes, or until a project folder holding the folder is found.
 * `peek` answers from what's kept, for a listing made without waiting, and reads what isn't for the next one.
 */
export class ProjectIdentities {
  readonly #deps: ProjectIdentitiesDeps
  readonly #answers = new Map<string, Promise<ProjectIdentity | undefined>>()
  readonly #settled = new Map<string, ProjectIdentity | null>()
  readonly #remotes = new Map<string, Remote>()
  /** Project folders of several repositories that Sessions work in, found by asking about them. */
  readonly #found = new Set<string>()

  constructor(deps: ProjectIdentitiesDeps) {
    this.#deps = deps
  }

  /** `folder`'s identity, or undefined where it has none. */
  identity(folder: string): Promise<ProjectIdentity | undefined> {
    const key = checkoutKey(drivePath(folder))
    let answer = this.#answers.get(key)
    if (!answer) {
      answer = this.#read(folder).then((identity) => {
        if (this.#answers.get(key) === answer) this.#settled.set(key, identity ?? null)
        return identity
      })
      this.#answers.set(key, answer)
      if (this.#answers.size > KEPT) {
        const oldest = this.#answers.keys().next().value!
        this.#answers.delete(oldest)
        this.#settled.delete(oldest)
      }
    }
    return answer
  }

  /**
   * Several folders' identities, null where one has none. The project folders among them are found before the rest
   * are answered, so a repository inside one files under it whatever order the folders come in.
   */
  async identities(folders: readonly string[]): Promise<Record<string, ProjectIdentity | null>> {
    await Promise.all(folders.map((folder) => this.identity(folder)))
    // A project folder found among them read again what was answered inside it: those are asked once more.
    const answers = await Promise.all(folders.map((folder) => this.identity(folder)))
    return Object.fromEntries(folders.map((folder, index) => [folder, answers[index] ?? null]))
  }

  /** What's kept for `folder`: its identity, null for none, or undefined while it hasn't been read (it is read now). */
  peek(folder: string): ProjectIdentity | null | undefined {
    const key = checkoutKey(drivePath(folder))
    const settled = this.#settled.get(key)
    if (settled === undefined && !this.#answers.has(key)) void this.identity(folder)
    return settled
  }

  async #read(asked: string): Promise<ProjectIdentity | undefined> {
    const folder = this.#deps.project(drivePath(asked))
    const checkout = await locateCheckout(folder)
    if (!checkout) return this.#projectFolder(folder)
    const own = checkout.linked?.path ?? dirname(checkout.gitDir)
    // A linked worktree made outside Mako (a harness's, the person's) is its repository's: the main checkout's place
    // decides whether it sits in a project folder.
    const home = checkout.linked?.repoRoot ?? own
    const holder = this.#holder(home)
    if (holder) return this.identity(holder)
    const url = await this.#remote(checkout.gitDir)
    const inside = relative(own, resolve(folder))
    return url ? repositoryIdentity(url, inside.startsWith("..") ? "" : inside.split(sep).join("/")) : undefined
  }

  /** The project folder of several repositories holding `root`, nearest first, of those known here. */
  #holder(root: string): string | undefined {
    const known = new Map<string, string>()
    for (const folder of [...this.#deps.projectFolders(), ...this.#found]) known.set(checkoutKey(drivePath(folder)), folder)
    if (!known.size) return undefined
    for (let at = dirname(resolve(root)); dirname(at) !== at; at = dirname(at)) {
      const found = known.get(checkoutKey(at))
      if (found) return found
    }
    return undefined
  }

  /** A folder that is no repository: a project folder when it holds a project's repositories. */
  async #projectFolder(folder: string): Promise<ProjectIdentity | undefined> {
    const found = await discoverRepositories(folder, { maxRepositories: PROJECT_FOLDER_REPOSITORIES + 1 }).catch(() => undefined)
    if (!found?.roots.length || found.limited) return undefined
    const identities = await Promise.all(found.roots.map(async (root) => {
      const checkout = await locateCheckout(root)
      const url = checkout && (await this.#remote(checkout.gitDir))
      return url ? repositoryIdentity(url) : undefined
    }))
    const identity = projectFolderIdentity(identities)
    if (identity) this.#foundProjectFolder(folder)
    return identity
  }

  /**
   * A newly found project folder: every answer is read again, since a folder in a worktree of one of its repositories
   * stands for a folder inside it without being one. The configs' readings are kept, so it costs a few file checks.
   */
  #foundProjectFolder(folder: string): void {
    if (this.#found.has(folder)) return
    this.#found.add(folder)
    this.#answers.clear()
    this.#settled.clear()
  }

  /** The origin of the repository whose Git folder is `gitDir`: a linked worktree's is its repository's. */
  async #remote(gitDir: string): Promise<string | undefined> {
    const common = await gitFileText(join(gitDir, "commondir"))
    const config = join(common ? resolve(gitDir, common) : gitDir, "config")
    const mtime = await stat(config).then((stats) => stats.mtimeMs, () => -1)
    const kept = this.#remotes.get(config)
    if (kept && kept.mtime === mtime) return kept.url
    const text = mtime < 0 ? null : await gitFileText(config)
    const url = parseGitConfig(text ?? "").get("remote.origin.url")?.at(-1)
    this.#remotes.set(config, { mtime, url })
    return url
  }
}
