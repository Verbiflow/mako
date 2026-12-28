import { drivePath } from "@mako/protocol/local-folder"
import type { PathMap } from "@mako/protocol/attribution"
import { kept, movedPath, normalizedPath, within } from "../base/path-style.js"
import { realPath } from "../base/real-folders.js"
import { cloudRootOf } from "../contracts/cloud-folder.js"

/**
 * A moved Thread's checkout in its two places: here, and on its cloud machine. They share one path unless the cloud
 * can't make this device's (`cloudRootOf`), and then only this device knows both. What it sends names the machine's
 * folders, and what comes back is read into its own.
 */
export type CloudPlace = {
  /** The first repository's folder here. */
  folder: string
  /** The folder here around a project's repositories, when the Thread works in several. */
  project?: string
  /** Where the machine holds `project`, or `folder` without one; absent when it's the same path. */
  cloudRoot?: string
}

/**
 * A saved move of a Thread to the cloud with its `cloudRoot`: as it was recorded, or worked out again (`rootOf`) for a
 * record a Mako from before it wrote back without it. The recorded one goes first: a repository can be renamed since.
 */
export function placedInCloud<Plan extends CloudPlace & { repository: { url: string }; to?: unknown }>(plan: Plan, rootOf = cloudRootOf): Plan {
  if (plan.to !== undefined || plan.cloudRoot !== undefined) return plan
  const { folder, project, repository } = plan
  let cloudRoot: string
  try {
    cloudRoot = rootOf({ folder, ...project !== undefined && { project }, repository: repository.url })
  } catch {
    // No cloud machine was ever made for it: it isn't on GitHub.
    return plan
  }
  return cloudRoot === (project ?? folder) ? plan : { ...plan, cloudRoot }
}

/**
 * One spelling of a folder here, with no `..` in it: a Windows drive's without its extended prefix, with `\` and a
 * capital letter, and a network share's own folder without the `\` Node ends it with, as Git names it.
 */
const plain = (path: string) => normalizedPath(kept(drivePath(path))).replace(/^(\\\\[^\\]+\\[^\\]+)\\$/, "$1")

/** Where the machine holds `path`, a folder of the checkout here. */
export function thereOf(place: CloudPlace, path: string): string {
  if (place.cloudRoot === undefined) return path
  const root = plain(place.project ?? place.folder)
  if (!within(root, plain(path))) throw new Error(`${path} is outside this Thread's folder, so its cloud machine has no place for it.`)
  return movedPath(root, place.cloudRoot, plain(path))
}

/**
 * Where the machine holds `cwd`, a folder a Session works in here. `members`: the checkout's repositories. Windows and
 * most Macs open a folder in any case and through a link, and the machine only by its name as Git has it, so what's
 * inside a repository goes as the disk spells it.
 */
export function sessionThere(place: CloudPlace, members: readonly string[], cwd: string): string {
  if (place.cloudRoot === undefined) return cwd
  return onDisk(place, members, cwd) ?? thereOf(place, cwd)
}

/** Where the machine holds `cwd`, as this disk spells it; undefined for a folder that isn't in the checkout. */
function onDisk(place: CloudPlace, members: readonly string[], cwd: string, onThisDisk = realPath): string | undefined {
  const at = plain(onThisDisk(cwd))
  for (const folder of [...members, place.project ?? place.folder]) {
    const real = plain(onThisDisk(folder))
    if (within(real, at)) return movedPath(real, thereOf(place, folder), at)
  }
  return undefined
}

/**
 * Where each Session opens on the machine, by its ID, for a Thread kept ready whose folder has another path there: what a
 * note and a cloud checkpoint name. A Thread in the main checkout works there until its own branch is made, so its
 * Sessions are read against that. One in a folder that isn't in the checkout is left out: the machine has no place for it.
 */
export function sessionFoldersThere(plan: CloudPlace & { projectFrom?: string; repositories?: readonly { root: string }[]; others?: readonly string[] }, sessions: readonly { session: string; cwd: string }[], onThisDisk = realPath): Record<string, string> {
  if (plan.cloudRoot === undefined) return {}
  const roots = plan.repositories?.map((each) => each.root)
  const place: CloudPlace = roots?.[0] === undefined ? plan : { folder: roots[0], cloudRoot: plan.cloudRoot, ...plan.project !== undefined && { project: mirroredFolder(plan) } }
  const members = roots ?? [plan.folder, ...plan.others ?? []]
  return Object.fromEntries(sessions.flatMap(({ session, cwd }) => {
    const folder = onDisk(place, members, cwd, onThisDisk)
    return folder === undefined ? [] : [[session, folder]]
  }))
}

/** The folder here the Thread's Sessions work in, which what the machine holds mirrors: the main checkout's until its own branch is made. */
export function mirroredFolder(plan: { folder: string; projectFrom?: string; repositories?: readonly { root: string }[] }): string {
  return plain(plan.projectFrom ?? plan.repositories?.[0]?.root ?? plan.folder)
}

/** The folders of the checkout here, by where the machine holds each. */
export function placesHere(place: CloudPlace, folders: readonly string[]): Map<string, string> {
  return new Map(folders.map((folder) => [thereOf(place, folder), folder]))
}

/** Where a path of the checkout here is there; the folder's own spelling and the disk's both count. */
export function mapThere(place: CloudPlace): PathMap {
  if (place.cloudRoot === undefined) return []
  const root = plain(place.project ?? place.folder)
  return [...new Set([root, plain(realPath(root))])].map((from) => ({ from, to: place.cloudRoot! }))
}

/** Where a path of the machine's checkout is here. */
export function mapHere(place: CloudPlace): PathMap {
  return place.cloudRoot === undefined ? [] : [{ from: place.cloudRoot, to: plain(place.project ?? place.folder) }]
}

/** Where `path`, one of the machine's, is here: in the checkout here when it's in the machine's, else as it is. */
export function hereOf(place: CloudPlace, path: string): string {
  const [checkout] = mapHere(place)
  return checkout && within(checkout.from, path) ? movedPath(checkout.from, checkout.to, path) : path
}
