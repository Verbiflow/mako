import type { BigIntStats } from "node:fs"
import { join } from "node:path"
import { diskFiles } from "../base/physical-files.js"

interface Entry {
  stamp: string
  children?: Map<string, Entry>
}

function changed(): Error {
  return new Error("Files changed during retirement or need recovery. Check the saved files before continuing.")
}

export function recoveryFolder(name: string): boolean {
  return name.includes(".mako-removing-") || name.startsWith(".retired-packages-") || /^\.(mako|scratch|data|app-data)-retiring-/.test(name)
}

// Moving the root changes its ctime. Descendants keep theirs, including a file overwritten in place
// with the same size and mtime. Read links as leaves and refuse mounts and special files.
function stamp(info: BigIntStats, root: boolean): string {
  if (!info.isDirectory() && !info.isFile() && !info.isSymbolicLink()) throw changed()
  return [info.dev, info.ino, info.birthtimeNs, info.mode, info.size, info.mtimeNs, root ? "" : info.ctimeNs].join(":")
}

export async function retirementTree(path: string): Promise<Entry> {
  const root = await diskFiles.lstat(path, { bigint: true })
  if (!root.isDirectory() && !root.isFile()) throw changed()
  // Bound the host's memory even for scratch full of tiny files.
  let remaining = 500_000
  async function read(folder: string, info: BigIntStats): Promise<Entry> {
    if (--remaining < 0 || info.dev !== root.dev) throw changed()
    const entry: Entry = { stamp: stamp(info, folder === path) }
    if (info.isDirectory()) {
      entry.children = new Map()
      for (const name of await diskFiles.readdir(folder)) {
        if (name.includes("\uFFFD") || recoveryFolder(name)) throw changed()
        const child = join(folder, name)
        entry.children.set(name, await read(child, await diskFiles.lstat(child, { bigint: true })))
      }
    }
    return entry
  }
  return read(path, root)
}

/** Git rewrites the registration during a move. Its contents are verified against the source afterwards. */
export async function movedRegistration(path: string, tree: Entry): Promise<void> {
  const info = await diskFiles.lstat(join(path, ".git"), { bigint: true })
  if (!info.isFile() || !tree.children?.has(".git")) throw changed()
  // Keep the registration readable until the other files have gone.
  tree.children.delete(".git")
  tree.children.set(".git", { stamp: stamp(info, false) })
}

/** Check the whole move before deleting anything. Check each entry again as it goes. Never recursively
 * delete a name that appeared after inspection. Even a last instant addition keeps its directory. */
export async function visitRetirement(path: string, tree: Entry, remove: boolean): Promise<void> {
  const root = await diskFiles.realpath(path)
  async function visit(folder: string, expected: string, entry: Entry): Promise<void> {
    const info = await diskFiles.lstat(folder, { bigint: true })
    if (stamp(info, folder === path) !== entry.stamp) throw changed()
    if (!entry.children) {
      if (remove) await diskFiles.unlink(folder)
      return
    }
    if (!info.isDirectory() || await diskFiles.realpath(folder) !== expected) throw changed()
    const names = await diskFiles.readdir(folder)
    if (names.length !== entry.children.size || names.some(name => !entry.children?.has(name))) throw changed()
    for (const [name, child] of entry.children) await visit(join(folder, name), join(expected, name), child)
    if (remove) await diskFiles.rmdir(folder)
  }
  await visit(path, root, tree)
}
