import { constants } from "node:fs"
import { join } from "node:path"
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
  const list = join(stage, "inputs.json")
  await files.writeFile(list, JSON.stringify(pairs), { flag: "wx", mode: 0o600 })
  const result = await hostCommand("/usr/bin/osascript", ["-l", "JavaScript", "-e", cloneBatch, list]).catch(() => null)
  return result?.stdout.trim() === "complete"
}

async function cloneDependencies(from: string, to: string, stage: string, filter: (path: string) => boolean) {
  const pairs: Pair[] = []
  const directories: Pair[] = []
  async function visit(source: string, target: string) {
    await files.mkdir(target)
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
  if (!await cloneInputs(pairs, stage)) return false
  for (const [source, target] of directories.reverse())
    await files.chmod(target, (await files.lstat(source)).mode)
  return true
}

/** Publish only a complete tree. A partial clone never becomes the input to the fallback copy. */
export async function replaceDependencies(source: string, checkout: string, filter: (path: string) => boolean) {
  const from = join(source, "node_modules")
  const to = join(checkout, "node_modules")
  const stage = await files.mkdtemp(join(checkout, ".deps-"))
  const tree = join(stage, "node_modules")
  try {
    if (!onMac() || !await cloneDependencies(from, tree, stage, filter)) {
      await files.rm(tree, { recursive: true, force: true })
      await files.cp(from, tree, {
        recursive: true,
        verbatimSymlinks: true,
        mode: constants.COPYFILE_FICLONE,
        filter,
      })
    }
    await files.rm(to, { recursive: true, force: true })
    await files.rename(tree, to)
  } finally {
    await files.rm(stage, { recursive: true, force: true })
  }
}
