import { preferenceJsonProblem } from "@mako/protocol/preferences"
import { FOLDER_OF, isProjectFolderIdentity, PROJECT_FOLDER_RECORDS, PROJECT_FOLDER_RECORD_MEMBERS, projectFolderIdentity, type ProjectFolderRecord, type ProjectFolderRecords, type ProjectIdentity } from "./project-identity.js"

// What a project folder's recorded identity is settled and kept by (`@mako/host/contracts/project-identity`): asked only
// once a project folder is found or recorded, so it's loaded then, not with every start.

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
