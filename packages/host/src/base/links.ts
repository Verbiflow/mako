import { link, lstat, realpath, stat, symlink, unlink } from "node:fs/promises"
import { relative, resolve } from "node:path"
import { onWindows } from "./platform.js"

/**
 * Links Mako makes in folders of its own. Windows makes a symbolic link only for an administrator or with Developer
 * Mode on, and refuses anyone else with `EPERM`: a folder is linked by a junction there, and a file by a hard link,
 * which need neither. A plain `symlink` once kept Claude Code from starting at all on an ordinary Windows account.
 */

/** What is at `path` itself, never what a link there leads to; undefined when nothing is. */
export async function entryAt(path: string) {
  try { return await lstat(path, { bigint: true }) }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw error
  }
}

/** Whether following `at` ends at `target`. A junction's `readlink` can spell its target otherwise than it was given. */
export async function pointsTo(at: string, target: string): Promise<boolean> {
  const [actual, wanted] = await Promise.all([at, target].map((path) => realpath(path).catch(() => undefined)))
  return actual !== undefined && wanted !== undefined && relative(actual, wanted) === ""
}

/** The folder `target` linked at `at`: a link there already is kept when it leads to it, and replaced when it doesn't. */
export async function linkDirectory(target: string, at: string): Promise<void> {
  if ((await entryAt(at))?.isSymbolicLink()) {
    if (await pointsTo(at, target)) return
    await unlink(at)
  }
  try { await symlink(resolve(target), at, onWindows() ? "junction" : "dir") }
  catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST" && (await entryAt(at))?.isSymbolicLink() && await pointsTo(at, target))) throw error
  }
}

/** The file `target` linked at `at`, where nothing is. On Windows both names are the one file until either is replaced. */
export async function linkFile(target: string, at: string): Promise<void> {
  if (onWindows()) await link(target, at)
  else await symlink(resolve(target), at)
}

/** `target` linked at `at`, where nothing is, as the folder or file it is. */
export async function linkEntry(target: string, at: string): Promise<void> {
  if (!onWindows()) return symlink(target, at)
  // One that leads nowhere has nothing to link to: a hard link needs its file.
  const info = await stat(target).catch(() => undefined)
  if (info?.isDirectory()) await linkDirectory(target, at)
  else if (info) await linkFile(await realpath(target), at)
}
