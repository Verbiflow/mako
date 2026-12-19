import { lstat, opendir, stat } from "node:fs/promises"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { gitFileText, parseGitConfig } from "@mako/git"
import { projectKey, type ProjectKey } from "@mako/protocol/account-rules"
import { githubRepositoryUrl } from "../contracts/cloud-threads.js"
import { isProjectContainer } from "../contracts/synced-project.js"

/**
 * Which project a rule folder is, for the account's rules (`RulesAccount`), read from files alone: the repository's
 * own `config` (its `origin`) and where the folder sits in its checkout, never a Git process. A look asks for every
 * folder the person's rules name (well over a hundred on a Mac that has been used a while), and two Git processes a
 * folder held the event loop 100 to 300 ms each look and up to six seconds under load. Each folder's answer is kept
 * with its config's modification time and read again only when that changes.
 *
 * A project folder that holds several repositories and is none itself is named by one of them: `<repository>/..`,
 * the folder that holds a clone of it, so the same project folder on another device takes its rules. Only a folder
 * Mako itself opens on another device as one project counts (`projectOrigins`): inside the home folder and not the
 * home folder, a disk or the Chats folder, holding two to twelve repositories at its top, each with a GitHub `origin`.
 * A folder of more, or one holding a repository that isn't on GitHub, is a folder of projects, not one project. The
 * member it's named by is the least repository by name, whatever order the folder lists them in, and stays while it's a
 * member, so a repository added later never moves the folder's rules away. A folder that is neither has no project and
 * keeps its rules on this device.
 */
export type RulesProjectOf = (folder: string, known?: ProjectKey | null) => Promise<ProjectKey | undefined>

/** The most repositories a project folder holds, as `MAX_PROJECT_REPOSITORIES` says; more is a folder of projects. */
const MEMBERS = 12
/** The fewest: a folder holding one repository is a folder around that repository, not a project of several. */
const FEWEST = 2
/** Where a project folder looks for its repositories: its own entries, one level down, as Mako's project folders hold them. */
const ENTRIES = 400

type Repository = { root: string; config: string; gitMarker: string }
type Kept = { mtime: number; url: string | undefined }

export interface RulesProjectsDeps {
  /** The person's home folder: a project folder is inside it, never it. */
  home?: string
  /** Other folders that hold other chats' repositories (the Chats folder), never one project. */
  excluded?(folder: string): boolean
}

export class RulesProjects {
  readonly #deps: RulesProjectsDeps
  /** Each config's GitHub repository, by its path, with the modification time it was read at. */
  readonly #remotes = new Map<string, Kept>()
  /** How many configs were read (not answered from what's kept): what a test reads to know the cache held. */
  reads = 0

  constructor(deps: RulesProjectsDeps = {}) {
    this.#deps = deps
  }

  readonly projectOf: RulesProjectOf = async (folder, known) => {
    const repository = await repositoryAt(folder)
    if (repository) {
      const url = await this.#remote(repository.config)
      if (!url) return undefined
      return projectKey(url, posix(relative(repository.root, resolve(folder))))
    }
    if (!this.#mayHoldProject(resolve(folder))) return undefined
    return this.#projectFolder(folder, known)
  }

  /** Whether Mako would open `folder` on another device as a project of several repositories (`projectOrigins`). */
  #mayHoldProject(folder: string): boolean {
    if (isProjectContainer(folder) || this.#deps.excluded?.(folder)) return false
    const home = this.#deps.home && resolve(this.#deps.home)
    if (!home) return true
    const inside = relative(home, folder)
    return inside !== "" && !inside.startsWith("..") && !isAbsolute(inside)
  }

  async #projectFolder(folder: string, known: ProjectKey | null | undefined): Promise<ProjectKey | undefined> {
    const members: string[] = []
    let entries = 0
    try {
      for await (const entry of await opendir(folder)) {
        if (++entries > ENTRIES) return undefined
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue
        const child = join(folder, entry.name)
        const marker = await lstat(join(child, ".git")).catch(() => undefined)
        if (!marker) continue
        const repository = await repositoryAt(child)
        const url = repository && repository.root === resolve(child) ? await this.#remote(repository.config) : undefined
        const key = url && projectKey(url, "")
        // A repository another device couldn't clone makes this a folder of projects, as Mako's own project folders go.
        if (!key) return undefined
        members.push(key)
        if (members.length > MEMBERS) return undefined
      }
    } catch {
      return undefined
    }
    if (members.length < FEWEST) return undefined
    return projectFolderKey(members, known)
  }

  async #remote(config: string): Promise<string | undefined> {
    const mtime = await stat(config).then((stats) => stats.mtimeMs, () => -1)
    const kept = this.#remotes.get(config)
    if (kept && kept.mtime === mtime) return kept.url
    this.reads++
    const text = mtime < 0 ? null : await gitFileText(config)
    const url = githubRepositoryUrl(parseGitConfig(text ?? "").get("remote.origin.url")?.at(-1) ?? "")
    this.#remotes.set(config, { mtime, url })
    return url
  }
}

/**
 * A project folder's key, from the repositories it holds (each `projectKey(url, "")`) and the key it had: the one place
 * its identity is made, with `isProjectFolderKey` the one place it's read, so a shared project identity can take
 * their place alone. `<repository>/..`, named by the least repository, kept while that one is still a member.
 */
export function projectFolderKey(members: readonly ProjectKey[], known?: ProjectKey | null): ProjectKey {
  const held = known && isProjectFolderKey(known) ? known.slice(0, -"/..".length) : undefined
  const anchor = held && members.includes(held) ? held : [...members].sort()[0]!
  return `${anchor}/..`
}

/** Whether `project` names a project folder of several repositories (`projectFolderKey`) rather than one repository. */
export function isProjectFolderKey(project: ProjectKey): boolean {
  return project.endsWith("/..")
}

/** The checkout `folder` is in, found by its `.git` (a folder, or a linked worktree's file naming one), or undefined. */
async function repositoryAt(folder: string): Promise<Repository | undefined> {
  let at = resolve(folder)
  for (let depth = 0; depth < 64; depth++) {
    const gitMarker = join(at, ".git")
    const marker = await lstat(gitMarker).catch(() => undefined)
    if (marker?.isDirectory()) return { root: at, config: join(gitMarker, "config"), gitMarker }
    if (marker?.isFile()) {
      const gitDir = await linkedGitDir(at, gitMarker)
      return gitDir ? { root: at, config: join(await commonDir(gitDir), "config"), gitMarker } : undefined
    }
    const up = dirname(at)
    if (up === at) return undefined
    at = up
  }
  return undefined
}

/** A linked worktree's `.git` file says where its Git folder is: `gitdir: <path>`, relative to the checkout or not. */
async function linkedGitDir(root: string, marker: string): Promise<string | undefined> {
  const text = await gitFileText(marker)
  const named = text ? /^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim() : undefined
  if (!named) return undefined
  return isAbsolute(named) ? named : resolve(root, named)
}

/** A worktree's Git folder names the repository's shared one in `commondir`; a main checkout's is its own. */
async function commonDir(gitDir: string): Promise<string> {
  const named = await gitFileText(join(gitDir, "commondir"))
  return named ? (isAbsolute(named) ? named : resolve(gitDir, named)) : gitDir
}

function posix(path: string): string {
  return sep === "/" ? path : path.split(sep).join("/")
}
