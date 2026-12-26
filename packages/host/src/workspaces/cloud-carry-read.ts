import { join } from "node:path"
import type { Git } from "@mako/git"
import { ignoredEntries, matchedEntries } from "./worktree-carry.js"
import { disk, diskFiles } from "../base/physical-files.js"

// The disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs` opens an `.asar` it meets (every
// `node_modules/electron` holds one) as a folder, and keeps it open.
const { constants } = disk
const { lstat, open, opendir, realpath } = diskFiles

export class CarryError extends Error {}

export function carryError(error: Error | undefined): CarryError {
  return error instanceof CarryError ? error : new CarryError("Couldn’t refresh project files. Check In Mako Cloud under Settings → Projects & Git and reconnect before trying again.")
}

const unsafe = () => new CarryError("Check the project’s carry list. Use regular files inside the main checkout and remove links or unreadable paths.")
export const CARRIED_FILE_MAX_BYTES = 256 * 1024
export const CARRIED_FILES_MAX = 40

export function checkPath(path: string) {
  if (path.length > 300 || /[\\:\0]/.test(path) || path.split("/").some((part) => !part || /[. ]$/.test(part) || part.toLowerCase() === ".git")) throw unsafe()
}

/** Git can omit a literal below an ignored folder, including one behind a dangling link. Check every component. */
async function inspect(root: string, path: string) {
  checkPath(path)
  let current = root
  const parts = path.split("/")
  for (const [index, part] of parts.entries()) {
    current = join(current, part)
    const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw unsafe()
    })
    if (!info) return
    if (info.isSymbolicLink() || (!info.isDirectory() && (index < parts.length - 1 || !info.isFile() || info.nlink !== 1))) throw unsafe()
    if (index === parts.length - 1) {
      if (await realpath(current) !== current) throw unsafe()
      return info
    }
  }
}

/** A large ignored tree must never produce a truncated list that looks like permission to delete the rest. */
export async function copyPaths(git: Git, project: string, patterns: string[]) {
  if (!patterns.length) return []
  for (const pattern of patterns) {
    checkPath(pattern)
    const parts = pattern.split("/")
    const wildcard = parts.findIndex((part) => /[*?[\]{}]/.test(part))
    const prefix = wildcard === -1 ? pattern : parts.slice(0, wildcard).join("/")
    if (prefix) await inspect(project, prefix)
  }
  const found = new Set<string>()
  let visited = 0
  const walk = async (path: string) => {
    if (++visited > 2000) throw new CarryError("Narrow the project’s carry list to the files it needs in Mako Cloud.")
    const info = await inspect(project, path)
    if (!info) throw unsafe()
    if (info.isFile()) found.add(path)
    else {
      for await (const entry of await opendir(join(project, path))) await walk(`${path}/${entry.name}`)
    }
  }
  for (const path of await matchedEntries(git, project, patterns, ignoredEntries(git, project))) await walk(path)
  return [...found].sort()
}

/** Check the opened file against the checkout before and after a bounded read, including on hosts without O_NOFOLLOW. */
export async function copyBytes(project: string, path: string) {
  const before = await inspect(project, path)
  if (!before?.isFile()) throw unsafe()
  if (before.size > CARRIED_FILE_MAX_BYTES) return
  const file = await open(join(project, path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const same = (info: typeof before) => info.isFile() && info.dev === before.dev && info.ino === before.ino && info.size === before.size && info.ctimeMs === before.ctimeMs
    if (!same(await file.stat())) throw unsafe()
    const bytes = Buffer.alloc(before.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset)
      if (!bytesRead) throw unsafe()
      offset += bytesRead
    }
    const after = await inspect(project, path)
    if (!after || !same(after) || !same(await file.stat())) throw unsafe()
    return bytes
  } finally {
    await file.close()
  }
}
