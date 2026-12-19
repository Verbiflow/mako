import { ProjectKeySchema, type ProjectKey } from "@mako/protocol/account-rules"
import { preferenceJsonProblem } from "@mako/protocol/preferences"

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
 *   (`settleProjectFolder`). A Thread in any of its repositories, in one of its worktrees, on any device, files under it.
 * - A folder that is neither (no remote, a remote only this device reaches, the home folder, a folder of more
 *   repositories than a project holds) has none, and stays a project of this device alone.
 */
export type ProjectIdentity = string

/** A project folder of more repositories than this is a folder of projects (`MAX_PROJECT_REPOSITORIES`). */
export const PROJECT_FOLDER_REPOSITORIES = 12

/** What a project folder's identity ends with, after the repository that names it. */
const FOLDER_OF = "/.."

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

/** The most project folders the account records (`fittedProjectFolders`). */
export const PROJECT_FOLDER_RECORDS = 64

/**
 * `records` as the account can keep them: at most `PROJECT_FOLDER_RECORDS`, in what one preference holds
 * (`preferenceJsonProblem`, the account's own check). Room is made by dropping, oldest recorded first, those no folder
 * on this device is named by (`named`): a project folder gone from every device is never named again, so the oldest
 * of them are the likeliest gone, and a record another device still names is recorded again when it reads that
 * device's folder, while one this device names would rename its own folders now. Undefined when those this device names
 * don't fit on their own: nothing is written, and its new folder is named as before, unrecorded.
 */
export function fittedProjectFolders(records: ProjectFolderRecords, named: ReadonlySet<ProjectIdentity>): ProjectFolderRecords | undefined {
  const fitted = { ...records }
  const droppable = Object.keys(fitted).filter((identity) => !named.has(identity)).sort((left, right) => fitted[left]!.at - fitted[right]!.at)
  while (Object.keys(fitted).length > PROJECT_FOLDER_RECORDS || preferenceJsonProblem(JSON.stringify(fitted))) {
    const oldest = droppable.shift()
    if (oldest === undefined) return undefined
    delete fitted[oldest]
  }
  return fitted
}

/** A project folder's identity, and its record as the account should hold it now (none: as it holds it). */
export interface SettledProjectFolder {
  identity: ProjectIdentity
  record?: ProjectFolderRecord
}

/**
 * A project folder's identity, sticky across devices and over time (`ProjectFolderRecords`). A recorded project takes
 * the folder when they share a repository and either the folder's repositories are mostly its, or most of its are the
 * folder's (more than half of the smaller set), or the folder has the name the project was first seen in. So a
 * repository added that sorts first, a device holding a subset or a superset, and a member removed all keep the
 * identity; and two projects that share one library repository stay two.
 *
 * Several recorded projects can take one folder (it overlaps each): the one it shares the most repositories with wins,
 * then the one first seen in a folder of its name, then the one recorded first, then the identity that sorts first, so
 * every device holding the same folder agrees. The others are left as they are: a project gains the folder's
 * repositories that no other recorded project holds, and records never merge or rename.
 *
 * A folder no recorded project takes is a new project, named as before (`projectFolderIdentity`) by its first
 * repository not already naming a recorded one; one whose every repository names one joins the project it shares the
 * most with. None when the folder holds no repository with an identity, or more than a project does.
 */
export function settleProjectFolder(records: ProjectFolderRecords, repositories: readonly (ProjectIdentity | undefined)[], name: string | undefined, at: number): SettledProjectFolder | undefined {
  if (!projectFolderIdentity(repositories)) return undefined
  const members = [...new Set(repositories.filter((identity): identity is ProjectIdentity => !!identity && !isProjectFolderIdentity(identity)))].sort()
  const named = name?.toLowerCase()
  const candidates = Object.entries(records).flatMap(([identity, record]) => {
    const shared = members.filter((member) => record.members.includes(member)).length
    const sameName = !!named && record.name?.toLowerCase() === named
    return shared ? [{ identity, record, shared, sameName, takes: 2 * shared > Math.min(members.length, record.members.length) || sameName }] : []
  }).sort((left, right) => right.shared - left.shared || Number(right.sameName) - Number(left.sameName) || left.record.at - right.record.at || (left.identity < right.identity ? -1 : 1))
  const best = candidates.find((candidate) => candidate.takes)
  if (best) {
    const others = new Set(Object.entries(records).flatMap(([identity, record]) => (identity === best.identity ? [] : record.members)))
    const gained = members.filter((member) => !best.record.members.includes(member) && !others.has(member))
    if (!gained.length || best.record.members.length + gained.length > PROJECT_FOLDER_RECORD_MEMBERS) return { identity: best.identity }
    return { identity: best.identity, record: { ...best.record, members: [...best.record.members, ...gained].sort() } }
  }
  const free = members.find((member) => !Object.hasOwn(records, `${member}${FOLDER_OF}`))
  if (free) return { identity: `${free}${FOLDER_OF}`, record: { members, ...name && { name }, at } }
  return { identity: candidates[0]?.identity ?? `${members[0]}${FOLDER_OF}` }
}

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
