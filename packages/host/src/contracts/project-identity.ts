import { ProjectKeySchema, type ProjectKey } from "@mako/protocol/account-rules"

/**
 * A project's identity on every device: what the rail groups Threads under, what the account keeps a pin, a hide or a
 * place by (`projectNameToken`), what another device's listing says a Session's project is (`ListedProject.identity`)
 * and what the account's Thread index and rules know a project by (`projectKeyOf`). It never depends on a folder's name
 * or path, on the order a folder lists its entries, or on the device.
 *
 * - A repository is its origin remote's address without the scheme, user, port or `.git`, lower-cased
 *   (`github.com/acme/shop`), then the folder inside it, if any (`github.com/acme/shop/web`): https and ssh spellings,
 *   with or without `.git`, in any case, are one project.
 * - A project folder of several repositories, which is no repository itself (Mako's project folders, whose worktrees
 *   hold a checkout of each), is named when first seen by the first of its repositories in order of their identities,
 *   with `/..` after it (`github.com/acme/api/..`): the folder that holds a clone of that repository. The account
 *   records it, so it keeps that name when it gains or loses a repository and on a device holding only some of them
 *   (`settleProjectFolder`, `contracts/project-folders.ts`). A Thread in any of its repositories, in one of its worktrees, on any device, files under it.
 * - A folder that is neither (no remote, a remote only this device reaches, the home folder, a folder of more
 *   repositories than a project holds) has none, and stays a project of this device alone.
 */
export type ProjectIdentity = string

/** A project folder of more repositories than this is a folder of projects (`MAX_PROJECT_REPOSITORIES`). */
export const PROJECT_FOLDER_REPOSITORIES = 12

/** What a project folder's identity ends with, after the repository that names it. */
export const FOLDER_OF = "/.."

/**
 * A repository's identity from its remote (`git remote get-url origin`). None for a remote only this device reaches (a
 * path on its disk, or a loopback address), which would name another project, or nothing, elsewhere.
 */
export function portableProjectName(remote: string): ProjectIdentity | undefined {
  const text = remote.trim()
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)([^\s]+)$/.exec(text)
  let host: string
  let path: string
  if (scp && !/^[a-zA-Z]$/.test(scp[1]!)) {
    host = scp[1]!
    path = scp[2]!
  } else {
    let url: URL
    try {
      url = new URL(text)
    } catch {
      return undefined
    }
    if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol)) return undefined
    host = url.hostname
    path = url.pathname
  }
  host = host.toLowerCase().replace(/^\[|\]$/g, "")
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.startsWith("127.") || host === "::1" || host === "0.0.0.0") return undefined
  const parts = path.replace(/\.git\/?$/i, "").split("/").filter(Boolean)
  if (!parts.length || parts.some((part) => part === "." || part === "..")) return undefined
  return `${host}/${parts.join("/")}`.toLowerCase()
}

/**
 * A folder inside a repository: the repository's identity, then the folder's path inside it (`git rev-parse
 * --show-prefix`, any separator), in its own case. The repository's own folder is the repository.
 */
export function repositoryIdentity(remote: string, inside = ""): ProjectIdentity | undefined {
  const repository = portableProjectName(remote)
  if (!repository) return undefined
  const parts = inside.split(/[\\/]/).filter(Boolean)
  if (parts.some((part) => part === "." || part === "..")) return undefined
  return parts.length ? `${repository}/${parts.join("/")}` : repository
}

/**
 * A project folder's identity from the identities of the repositories it holds (`repositoryIdentity` of each one's own
 * folder), in any order: the first of them, sorted, with `/..` after it. None when it holds none, or more than a
 * project does (`PROJECT_FOLDER_REPOSITORIES`).
 */
export function projectFolderIdentity(repositories: readonly (ProjectIdentity | undefined)[]): ProjectIdentity | undefined {
  const named = [...new Set(repositories.filter((identity): identity is ProjectIdentity => !!identity && !isProjectFolderIdentity(identity)))].sort()
  if (!named.length || repositories.length > PROJECT_FOLDER_REPOSITORIES) return undefined
  return `${named[0]}${FOLDER_OF}`
}

/**
 * A project folder's identity as the account recorded it (`projects.folders`), so the project keeps it on every device
 * and over time: the repositories its folders held (`members`, their identities, sorted), the name of the folder it was
 * first seen in, and when it was first recorded.
 */
export interface ProjectFolderRecord {
  members: ProjectIdentity[]
  name?: string
  at: number
}

/** The account's recorded project folders, by identity. */
export type ProjectFolderRecords = Record<ProjectIdentity, ProjectFolderRecord>

/** The most repositories one record keeps: a project's folders over time, beyond the twelve one folder holds. */
export const PROJECT_FOLDER_RECORD_MEMBERS = 2 * PROJECT_FOLDER_REPOSITORIES

/** The most project folders the account records (`fittedProjectFolders`, `contracts/project-folders.ts`). */
export const PROJECT_FOLDER_RECORDS = 64

/** Whether an identity names a project folder of several repositories, not a repository. */
export function isProjectFolderIdentity(identity: ProjectIdentity): boolean {
  return identity.endsWith(FOLDER_OF)
}

/**
 * What a heading calls a project it has no folder of this device's for: its repository's name, or the folder inside it
 * (`shop` for `github.com/acme/shop`, `web` for `github.com/acme/mono/web`), never a branch's or worktree's folder. A
 * project folder's identity names only its first repository, so it says none and the folder's own name stays.
 */
export function projectIdentityName(identity: ProjectIdentity): string | undefined {
  return isProjectFolderIdentity(identity) ? undefined : identity.split("/").at(-1) || undefined
}

/**
 * The account's key for a project (`@mako/protocol/account-rules`, `ProjectKeySchema`), which the account's rules and
 * its Thread index know a project by: the identity itself, for a project on GitHub; none for one elsewhere.
 */
export function projectKeyOf(identity: ProjectIdentity | undefined): ProjectKey | undefined {
  return identity ? ProjectKeySchema.safeParse(identity).data : undefined
}

/** An existing conversation opens at its listed Session. A first send uses the local draft. */
export interface ProjectBinding {
  replacement?: string
  admission?: string
  localDraft?: string
  link?: string
  conversation: string
  first?: string
  thread?: string
  ownerSession?: string
}

/** Only a verified local listing gives the desktop a choice it can confirm. */
export type ProjectRelease =
  | { kind: "owner"; choice: string }
  | { kind: "elsewhere" | "unlinked" | "released" }
