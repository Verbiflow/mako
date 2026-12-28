import { constants } from "node:fs"
import { basename, join } from "node:path"
import { hostCommand } from "../base/host-command.js"
import { diskFiles as files } from "../base/physical-files.js"
import { onMac } from "../base/platform.js"

// Node's COPYFILE_FICLONE writes every byte on macOS. One process serves the
// whole batch. JSON keeps even newlines in filenames out of the program.
// Open with O_NOFOLLOW | O_NONBLOCK. A zero-byte read rejects directories
// on macOS, even if a directory replaced a file after the walk. Clone that
// same descriptor with AT_FDCWD and CLONE_NOOWNERCOPY.
// Refresh times as cp does so incremental builds notice older replacements.
const cloneBatch = `function run(argv) {
  ObjC.bindFunction("open", ["int", ["char *", "int"]])
  ObjC.bindFunction("close", ["int", ["int"]])
  ObjC.bindFunction("read", ["long", ["int", "void *", "unsigned long"]])
  ObjC.bindFunction("fclonefileat", ["int", ["int", "int", "char *", "unsigned int"]])
  ObjC.bindFunction("lutimes", ["int", ["char *", "void *"]])
  ObjC.bindFunction("lchflags", ["int", ["char *", "unsigned int"]])
  const list = $.NSString.stringWithContentsOfFileEncodingError(argv[0], $.NSUTF8StringEncoding, null)
  for (const [from, to] of JSON.parse(ObjC.unwrap(list))) {
    const fd = $.open(from, 0x104)
    if (fd < 0) throw Error("Could not open input")
    try {
      if (Number($.read(fd, null, 0)) !== 0 || $.fclonefileat(fd, -2, to, 2)) throw Error("Could not clone input")
    } finally {
      $.close(fd)
    }
    if ($.lutimes(to, null)) {
      $.lchflags(to, 0)
      throw Error("Could not refresh clone")
    }
  }
  return "complete"
}`

type Pair = [string, string]

async function cloneInputs(pairs: Pair[], stage: string): Promise<boolean> {
  if (!pairs.length) return true
  const list = join(stage, basename(stage) + ".json")
  await files.writeFile(list, JSON.stringify(pairs), { flag: "wx", mode: 0o600 })
  const result = await hostCommand("/usr/bin/osascript", ["-l", "JavaScript", "-e", cloneBatch, list]).catch(() => null)
  await files.unlink(list)
  return result?.stdout.trim() === "complete"
}

async function cloneDependencies(from: string, to: string, filter: (path: string) => boolean) {
  const pairs: Pair[] = []
  const directories: Pair[] = []
  async function visit(source: string, target: string) {
    if (target !== to) await files.mkdir(target)
    directories.push([source, target])
    for (const entry of await files.readdir(source, { withFileTypes: true })) {
      const path = join(source, entry.name)
      if (!filter(path)) continue
      const dest = join(target, entry.name)
      if (entry.isDirectory()) await visit(path, dest)
      else if (entry.isFile()) pairs.push([path, dest])
      else await files.cp(path, dest, { verbatimSymlinks: true })
    }
  }
  await visit(from, to)
  if (!await cloneInputs(pairs, to)) return false
  for (const [source, target] of directories.reverse())
    await files.chmod(target, (await files.lstat(source)).mode)
  return true
}

/** Only a missing install is optional. Never walk through a linked root. */
export async function hasDependencies(source: string): Promise<boolean> {
  const info = await files.lstat(join(source, "node_modules")).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
    return null
  })
  if (info && !info.isDirectory()) throw new Error("The source node_modules must be a directory, not a file or symbolic link.")
  return info !== null
}

// An install can contain read-only directories. Only relax permissions on
// private trees already discarded, never on a link or its destination.
async function unlockDirectories(path: string): Promise<void> {
  if (!(await files.lstat(path)).isDirectory()) return
  await files.chmod(path, 0o700)
  for (const entry of await files.readdir(path, { withFileTypes: true }))
    if (entry.isDirectory()) await unlockDirectories(join(path, entry.name))
}

export async function discardBuildTree(path: string): Promise<void> {
  const remove = () => files.rm(path, { recursive: true, force: true })
  try {
    await remove()
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || (error.code !== "EACCES" && error.code !== "EPERM")) throw error
    await unlockDirectories(path)
    await remove()
  }
}

/** Keep the previous install intact until links resolve at their final location. */
export async function replaceDependencies(
  source: string,
  checkout: string,
  filter: (path: string) => boolean,
  validate: (stageName: string) => Promise<void>
) {
  const from = join(source, "node_modules")
  const to = join(checkout, "node_modules")
  if (!await hasDependencies(source)) throw new Error("The source node_modules is missing.")
  // Moving a directory between parents rewrites its .. entry on macOS.
  // Keep both renames within the checkout so even a 0555 root can move.
  const tree = await files.mkdtemp(join(checkout, ".deps-"))
  const previous = tree + ".previous"
  let discardPrevious = false
  try {
    if (!onMac() || !await cloneDependencies(from, tree, filter)) {
      await discardBuildTree(tree)
      await files.cp(from, tree, {
        recursive: true,
        verbatimSymlinks: true,
        mode: constants.COPYFILE_FICLONE,
        filter,
      })
    }
    const saved = await files.rename(to, previous).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
      return false
    })
    let published = false
    try {
      await files.rename(tree, to)
      published = true
      await validate(basename(previous))
      discardPrevious = saved
    } catch (error) {
      // A failed rollback must leave the saved install available for recovery.
      if (published) await files.rename(to, tree)
      if (saved) await files.rename(previous, to)
      throw error
    }
  } finally {
    await discardBuildTree(tree)
    if (discardPrevious) await discardBuildTree(previous)
  }
}
