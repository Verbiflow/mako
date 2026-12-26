import { stat } from "node:fs/promises"
import { basename, dirname, join, relative, resolve, sep } from "node:path"
import { gitFileText, parseGitConfig } from "@mako/git"
import { locateCheckout } from "../base/checkout-location.js"
import { discoverRepositories } from "../git/index.js"
import { isProjectFolderIdentity, PROJECT_FOLDER_REPOSITORIES, repositoryIdentity, type ProjectFolderRecord, type ProjectFolderRecords, type ProjectIdentity } from "../contracts/project-identity.js"
import { drivePath } from "@mako/protocol/local-folder"
import { checkoutKey } from "../contracts/worktree-paths.js"

interface ProjectIdentitiesDeps {
  /**
   * The folder `folder` stands for in its project: the same place in the main checkout, or in the project folder of
   * several repositories, for one in a Thread's worktree (however many worktrees back); `folder` itself otherwise.
   */
  project(folder: string): string
  /** The project folders of several repositories this device's Thread worktrees were made from. */
  projectFolders(): Iterable<string>
  /** The project folders the account recorded (`projects.folders`); none: each is named by what it holds now. */
  recorded?: ProjectFolderBook
  now?(): number
}

/** Where the account keeps project folders' identities, so each keeps one on every device and over time. */
export interface ProjectFolderBook {
  read(): ProjectFolderRecords
  /**
   * Records one project folder (`settleProjectFolder`), fitted to what the account keeps without dropping a record a
   * folder here is named by (`named`, `fittedProjectFolders`); absent where this device can't write them (a cloud machine).
   */
  record?(identity: ProjectIdentity, record: ProjectFolderRecord, named: ReadonlySet<ProjectIdentity>): void
}

/** How many folders' answers are kept: a rail lists a few hundred projects at most. */
const KEPT = 2_000

/** An answer checked this recently is taken as it is: a rail's listing asks for every folder at once. */
const CHECKED_MS = 2_000

/** The most folders of a project folder's walk an answer rests on: the shallowest, where its repositories sit. */
const WALKED_PROOF = 32

/** A path's modification time and size, or none: what changes when the file is rewritten, or a folder's entries do. */
type Stamp = string

/** The files and folders an answer was read from, each with its stamp then: the answer holds while they're the same. */
type Proof = Map<string, Stamp>

/** A config's origin, by its path, with the stamp it was read at. */
type Remote = { stamp: Stamp; url: string | undefined }

/** One folder's answer: a read under way or done, what it rested on, and when that was last found unchanged. */
interface Kept {
  answer: Promise<ProjectIdentity | undefined>
  /** The last answer, kept while the next is read so a listing made without waiting still has it. */
  settled?: ProjectIdentity | null
  proof?: Proof
  /** What the folder was keyed by before it filed under a project folder (`keys`). */
  earlier?: ProjectIdentity[]
  /** The project folders known (and the account's records) when it was read: a change reads every answer again. */
  generation: number
  checkedAt: number
  check?: Promise<boolean>
}

async function stampOf(path: string): Promise<Stamp> {
  return stat(path).then((stats) => `${stats.mtimeMs}:${stats.size}`, () => "none")
}

async function unchanged(proof: Proof): Promise<boolean> {
  const stamps = await Promise.all([...proof].map(async ([path, stamp]) => (await stampOf(path)) === stamp))
  return stamps.every(Boolean)
}

/**
 * Each folder's project identity (`@mako/host/contracts/project-identity`), read from files alone: a checkout's `.git`,
 * its repository's `config` and, for a folder that is no repository, the repositories it holds
 * (`discoverRepositories`, the same look a project folder's worktree takes). A folder in a Thread's worktree is first
 * taken to the folder it stands for in its project (`ProjectIdentitiesDeps.project`), and a folder inside a project
 * folder of several repositories (one this device made worktrees of, or one a Session works in) to that project
 * folder, so its repositories' Threads file under it. A project folder keeps the identity the account recorded for it
 * (`settleProjectFolder`), and a new one is recorded.
 *
 * An answer rests on the files it was read from (`Proof`): each repository's `config` and a linked worktree's `.git`,
 * and the folders a project folder's walk read, whose modification time changes as a repository is added or removed.
 * Asked again more than two seconds later, it's checked by `stat` alone, never a Git process, and read again where one
 * changed. A new project folder found, or the account's records changing, reads every answer again.
 * `peek` answers from what's kept, for a listing made without waiting, and reads or checks it for the next one.
 * `keys` adds what a repository filed under a project folder was keyed by before, so what was kept under it still
 * reaches it: the one rule every consumer of the account's project keys reads (`accountProjects` in the host's core).
 */
export class ProjectIdentities {
  readonly #deps: ProjectIdentitiesDeps
  readonly #kept = new Map<string, Kept>()
  readonly #remotes = new Map<string, Remote>()
  /** Project folders of several repositories that Sessions work in, found by asking about them. */
  readonly #found = new Set<string>()
  #generation = 0
  #records = ""

  constructor(deps: ProjectIdentitiesDeps) {
    this.#deps = deps
    this.#records = JSON.stringify(deps.recorded?.read() ?? {})
  }

  /** `folder`'s identity, or undefined where it has none. */
  identity(folder: string): Promise<ProjectIdentity | undefined> {
    const key = checkoutKey(drivePath(folder))
    const kept = this.#kept.get(key)
    if (!kept || kept.generation !== this.#generation) return this.#read(key, folder, kept).answer
    if (!kept.proof || this.#now() - kept.checkedAt < CHECKED_MS) return kept.answer
    kept.check ??= unchanged(kept.proof).then((same) => {
      kept.check = undefined
      kept.checkedAt = this.#now()
      return same
    })
    return kept.check.then((same) => {
      if (this.#kept.get(key) !== kept) return this.identity(folder)
      return same ? kept.answer : this.#read(key, folder, kept).answer
    })
  }

  /**
   * The keys that reach `folder`'s project: its identity first, which anything new is kept under, then the one it was
   * keyed by before its repository filed under a project folder of several (that repository's own identity). An entry
   * kept under that key (an MCP server, a rule) still reaches the folder's Threads, as it still reaches a clone of the
   * repository on its own. None where the folder has no identity.
   */
  async keys(folder: string): Promise<ProjectIdentity[]> {
    const identity = await this.identity(folder)
    if (!identity) return []
    const earlier = this.#kept.get(checkoutKey(drivePath(folder)))?.earlier ?? []
    return [identity, ...earlier.filter((key) => key !== identity)]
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

  /**
   * What's kept for `folder`: its identity, null for none, or undefined while it hasn't been read. One not read, or due
   * a check, is read or checked now, for the next listing.
   */
  peek(folder: string): ProjectIdentity | null | undefined {
    const kept = this.#kept.get(checkoutKey(drivePath(folder)))
    if (!kept || kept.generation !== this.#generation || (kept.proof && this.#now() - kept.checkedAt >= CHECKED_MS)) void this.identity(folder)
    return kept?.settled
  }

  /** The account's recorded project folders may have changed: every answer is read again if they did. */
  recordsChanged(): void {
    const records = JSON.stringify(this.#deps.recorded?.read() ?? {})
    if (records === this.#records) return
    this.#records = records
    this.#generation++
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  /** Reads `folder` (again), keeping what `previous` settled on until the new answer is in. */
  #read(key: string, folder: string, previous: Kept | undefined): Kept {
    const kept: Kept = { answer: Promise.resolve(undefined), generation: this.#generation, checkedAt: 0 }
    if (previous?.settled !== undefined) kept.settled = previous.settled
    const proof: Proof = new Map()
    const earlier: ProjectIdentity[] = []
    kept.answer = this.#answer(folder, proof, earlier).then((identity) => {
      if (this.#kept.get(key) === kept) {
        kept.settled = identity ?? null
        kept.proof = proof
        if (earlier.length) kept.earlier = earlier
        kept.checkedAt = this.#now()
      }
      return identity
    })
    this.#kept.delete(key)
    this.#kept.set(key, kept)
    if (this.#kept.size > KEPT) this.#kept.delete(this.#kept.keys().next().value!)
    return kept
  }

  async #answer(asked: string, proof: Proof, earlier: ProjectIdentity[]): Promise<ProjectIdentity | undefined> {
    const folder = this.#deps.project(drivePath(asked))
    const checkout = await locateCheckout(folder)
    if (!checkout) return this.#projectFolder(folder, proof)
    const own = checkout.linked?.path ?? dirname(checkout.gitDir)
    if (checkout.linked) proof.set(join(own, ".git"), await stampOf(join(own, ".git")))
    // A linked worktree made outside Mako (a harness's, the person's) is its repository's: the main checkout's place
    // decides whether it sits in a project folder.
    const home = checkout.linked?.repoRoot ?? own
    const url = await this.#remote(checkout.gitDir, proof)
    const inside = relative(own, resolve(folder))
    const repository = url ? repositoryIdentity(url, inside.startsWith("..") ? "" : inside.split(sep).join("/")) : undefined
    const holder = this.#holder(home)
    if (!holder) return repository
    const identity = await this.identity(holder)
    for (const [path, stamp] of this.#kept.get(checkoutKey(drivePath(holder)))?.proof ?? []) proof.set(path, stamp)
    if (identity && repository) earlier.push(repository)
    return identity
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

  /**
   * A folder that is no repository: a project folder when it holds a project's repositories, under the identity the
   * account recorded for it (`settleProjectFolder`), recorded now if it's new or holds a repository it gained.
   */
  async #projectFolder(folder: string, proof: Proof): Promise<ProjectIdentity | undefined> {
    proof.set(folder, await stampOf(folder))
    const found = await discoverRepositories(folder, { maxRepositories: PROJECT_FOLDER_REPOSITORIES + 1 }).catch(() => undefined)
    for (const walked of found?.walked.slice(0, WALKED_PROOF) ?? []) proof.set(walked, await stampOf(walked))
    if (!found?.roots.length || found.limited) return undefined
    const identities = await Promise.all(found.roots.map(async (root) => {
      const checkout = await locateCheckout(root)
      if (checkout?.linked) proof.set(join(root, ".git"), await stampOf(join(root, ".git")))
      const url = checkout && (await this.#remote(checkout.gitDir, proof))
      return url ? repositoryIdentity(url) : undefined
    }))
    const book = this.#deps.recorded
    // Loaded where a project folder is found: most folders asked about are repositories, and a start asks before any is.
    const { settleProjectFolder } = await import("../contracts/project-folders.js")
    const settled = settleProjectFolder(book?.read() ?? {}, identities, basename(folder), this.#now())
    if (!settled) return undefined
    if (settled.record) book?.record?.(settled.identity, settled.record, this.#named(settled.identity))
    this.#foundProjectFolder(folder)
    return settled.identity
  }

  /** The project folders' identities this device's folders are named by now, with `identity`. */
  #named(identity: ProjectIdentity): Set<ProjectIdentity> {
    const named = new Set([identity])
    for (const kept of this.#kept.values()) if (kept.settled && isProjectFolderIdentity(kept.settled)) named.add(kept.settled)
    return named
  }

  /**
   * A newly found project folder: every answer is read again, since a folder in a worktree of one of its repositories
   * stands for a folder inside it without being one. The configs' readings are kept, so it costs a few file checks.
   */
  #foundProjectFolder(folder: string): void {
    if (this.#found.has(folder)) return
    this.#found.add(folder)
    this.#generation++
  }

  /** The origin of the repository whose Git folder is `gitDir`: a linked worktree's is its repository's. */
  async #remote(gitDir: string, proof: Proof): Promise<string | undefined> {
    const common = await gitFileText(join(gitDir, "commondir"))
    const config = join(common ? resolve(gitDir, common) : gitDir, "config")
    const stamp = await stampOf(config)
    proof.set(config, stamp)
    const kept = this.#remotes.get(config)
    if (kept && kept.stamp === stamp) return kept.url
    const text = stamp === "none" ? null : await gitFileText(config)
    const url = parseGitConfig(text ?? "").get("remote.origin.url")?.at(-1)
    this.#remotes.set(config, { stamp, url })
    return url
  }
}
