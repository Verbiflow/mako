import { projectNameToken } from "@mako/host/contracts/rail-choices"
import { isProjectFolderIdentity, projectIdentityName, type ProjectFolderRecords, type ProjectIdentity } from "@mako/host/contracts/project-identity"
import { getMako, hasBridge } from "@/lib/bridge"
import { createStore } from "@/state/store"

/**
 * Each project folder's identity on every device (`@mako/host/contracts/project-identity`: its repository's remote, or
 * a project folder of several repositories by the first of them) and what the rail does with it:
 * - folders of one project are one heading (`same`): a worktree or clone this device didn't map to its project,
 *   another device's folder of the project, a repository inside a project folder of several. The heading is a folder
 *   of this device's where there is one, so a new Thread there starts here.
 * - the account keeps a pin, a hide or a place by the identity's token (`projectNameToken`), so it follows the person
 *   to every device with a clone of the repository.
 * - a project folder the account recorded with a name (`projects.folders`) is headed by that name on every device,
 *   whatever its folder is called here, so one project never reads as two.
 * A folder is asked about once. One with no identity is a project of this device alone: its choices stay here
 * (`rail-projects.ts` says so when they do).
 */
export interface ProjectNames {
  /** Heading folder key → token, for each project with an identity. */
  tokens: ReadonlyMap<string, string>
  /** Folder key → the heading folder key of the same project, for each folder listed under another's heading. */
  same: ReadonlyMap<string, string>
  /** Heading folder key → its project's identity. */
  identities: ReadonlyMap<string, ProjectIdentity>
  /**
   * Heading folder key → what the heading says where its folder's own name won't do: the name the account recorded for
   * a project folder (`projects.folders`), on every device; else, for a project with no folder of this device's, its
   * identity's name (`projectIdentityName`), since another device's folder can be a worktree named for its branch.
   */
  names: ReadonlyMap<string, string>
}

/** Another device's folder as its rows list it: the device, and the identity its owner said, where it said one. */
export interface ElsewhereFolder {
  device: string
  identity?: ProjectIdentity
}

export const projectNamesStore = createStore<ProjectNames>({ tokens: new Map(), same: new Map(), identities: new Map(), names: new Map() })

/** Folder key → its identity; null where it has none or it's being read. Undefined while it hasn't been asked about. */
const named = new Map<string, ProjectIdentity | null>()
const reading = new Set<string>()
/** Each identity's token, made once. */
const tokenOf = new Map<ProjectIdentity, string>()

/** This device's folders the rail lists now, and other devices' folders with the identity their owners said. */
let listed: ReadonlySet<string> = new Set()
let elsewhere: ReadonlyMap<string, ElsewhereFolder> = new Map()
/** The name the account recorded for each project folder (`projects.folders`), by its identity. */
let recorded: ReadonlyMap<ProjectIdentity, string> = new Map()

/**
 * The rail lists `folders` of this device now, each not asked about yet is asked for its identity, and `others`, other
 * devices' folders with the identity their owners listed, where they listed one.
 */
export function learnProjectNames(folders: Iterable<string>, others: ReadonlyMap<string, ElsewhereFolder> = new Map()): void {
  listed = new Set(folders)
  elsewhere = others
  const asking = [...listed].filter((folder) => !named.has(folder))
  for (const folder of asking) {
    named.set(folder, null)
    reading.add(folder)
  }
  if (asking.length) void identitiesOf(asking).then((found) => {
    for (const folder of asking) {
      reading.delete(folder)
      named.set(folder, found[folder] ?? null)
    }
    return Promise.all(Object.values(found).flatMap((identity) => identity && !tokenOf.has(identity) ? [projectNameToken(identity).then((token) => tokenOf.set(identity, token))] : []))
  }).then(publish)
  for (const { identity } of others.values()) if (identity && !tokenOf.has(identity)) void projectNameToken(identity).then((token) => (tokenOf.set(identity, token), publish()))
  publish()
}

/** The account's recorded project folders (`projects.folders`), as each host snapshot of its preferences says them. */
export function learnProjectFolderNames(records: ProjectFolderRecords | undefined): void {
  const next = new Map(Object.entries(records ?? {}).flatMap(([identity, { name }]) => (name ? [[identity, name] as const] : [])))
  if (sameMap(recorded, next)) return
  recorded = next
  publish()
}

/** The host reads them from the folders' Git files (`ProjectIdentities`). */
async function identitiesOf(folders: string[]): Promise<Record<string, ProjectIdentity | null>> {
  return hasBridge() ? getMako().projectIdentities(folders).catch(() => ({})) : {}
}

/** Of a project's folders, the one its heading is: this device's before another's, then the shortest, then by name. */
function heading(folders: readonly { folder: string; here: boolean }[]): string {
  return [...folders].sort((a, b) => Number(b.here) - Number(a.here) || a.folder.length - b.folder.length || a.folder.localeCompare(b.folder))[0]!.folder
}

/**
 * Each of another device's folders with the identity it files under: its owner's, or, for one listed without an
 * identity or as a repository, the project folder of several repositories holding it that the same device listed, the
 * nearest. That is the rule its owner's host files by (`ProjectIdentities`); a row reaches here without it while its
 * owner hasn't read it, from a link or the account's list before identities (link version 43), or from the copy the
 * account keeps.
 */
function elsewhereIdentities(): [string, ProjectIdentity | undefined][] {
  const theirs = [...elsewhere].filter(([folder]) => !listed.has(folder))
  const holders = theirs.filter(([, { identity }]) => identity && isProjectFolderIdentity(identity))
  return theirs.map(([folder, { device, identity }]) => {
    if (identity && isProjectFolderIdentity(identity)) return [folder, identity]
    const holder = holders
      .filter(([held, them]) => them.device === device && folder.startsWith(`${held}/`))
      .sort(([left], [right]) => right.length - left.length)[0]
    return [folder, holder?.[1].identity ?? identity]
  })
}

function publish(): void {
  const projects = new Map<ProjectIdentity, { folder: string; here: boolean }[]>()
  const add = (folder: string, identity: ProjectIdentity | null | undefined, here: boolean) => {
    if (!identity) return
    const held = projects.get(identity)
    if (held) held.push({ folder, here })
    else projects.set(identity, [{ folder, here }])
  }
  for (const folder of listed) add(folder, named.get(folder), true)
  for (const [folder, identity] of elsewhereIdentities()) add(folder, identity, false)
  const tokens = new Map<string, string>()
  const same = new Map<string, string>()
  const identities = new Map<string, ProjectIdentity>()
  const names = new Map<string, string>()
  for (const [identity, folders] of projects) {
    const head = heading(folders)
    for (const { folder } of folders) if (folder !== head) same.set(folder, head)
    identities.set(head, identity)
    const name = recorded.get(identity) ?? (folders.some(({ here }) => here) ? undefined : projectIdentityName(identity))
    if (name) names.set(head, name)
    const token = tokenOf.get(identity)
    if (token) tokens.set(head, token)
  }
  const held = projectNamesStore.get()
  if (sameMap(held.tokens, tokens) && sameMap(held.same, same) && sameMap(held.identities, identities) && sameMap(held.names, names)) return
  projectNamesStore.set({ tokens, same, identities, names })
}

function sameMap(left: ReadonlyMap<string, string>, right: ReadonlyMap<string, string>): boolean {
  return left.size === right.size && [...right].every(([key, value]) => left.get(key) === value)
}

/** Whether `folder`'s identity was read and gave none the account can keep its choices by. */
export function unnamedProject(folder: string): boolean {
  return named.has(folder) && !reading.has(folder) && !projectNamesStore.get().tokens.has(folder)
}
