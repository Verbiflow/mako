import { execFile, execFileSync } from "node:child_process"
import { type CopyOptions, constants, copyFileSync, existsSync, linkSync, lstatSync, rmSync, statSync, utimesSync } from "node:fs"
import * as promises from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { basename, dirname, join, resolve } from "node:path"
import { getSystemErrorName, promisify } from "node:util"
import { onMac, onWindows } from "./platform.js"

/**
 * How every package copies a file it doesn't want to write again: a copy-on-write clone where the volume makes one
 * (APFS, Btrfs, XFS), an ordinary copy elsewhere. Node's `COPYFILE_FICLONE` is only a clone on Linux. On macOS it
 * writes every byte and says nothing (libuv 1.52 asks the kernel only for the data; `COPYFILE_FICLONE_FORCE` fails
 * with ENOSYS), and a session's 12 MB view was written whole for each line added to it. `cp -c` clones there.
 */

/** Smaller files are copied in-process: starting `cp` takes a few milliseconds. */
const CLONE_FROM_BYTES = 256 * 1024

const run = promisify(execFile)
const runSync = (command: string, args: string[]) => execFileSync(command, args, { stdio: "ignore" })

// libuv asks Linux for FICLONE and copies on unsupported pairs. On Windows it
// delegates to CopyFileW. In either case let the OS decide for each file.
const exclusive = constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL

// cp -n can follow a dangling destination or lose a race to another writer.
// Publish only a finished, independent copy, never link the source. Once
// published, the temporary name is only ever unlinked.
const temporary = (to: string) => join(dirname(to), `.copy-${randomUUID()}`)
const cloning = (from: string, part: string) => ["-c", resolve(from), resolve(part)]

function canCopyInstead(error: Error): boolean {
  return "code" in error &&
    (error.code === "EPERM" || error.code === "ENOTSUP" || error.code === "EOPNOTSUPP" || error.code === "EXDEV" || error.code === "ENOSYS")
}

/** Copy into a new file or fail with EEXIST. CopyFileW and Mac clones can
 * keep an old timestamp, so refresh it before anyone can replace the file. */
export async function cloneFile(from: string, to: string, files = promises): Promise<void> {
  if (!onWindows() && (!onMac() || (await files.stat(from)).size < CLONE_FROM_BYTES))
    return copyNewFile(from, to, files)
  const part = temporary(to)
  if (onWindows()) await copyNewFile(from, part, files)
  try {
    if (onMac()) await run("/bin/cp", cloning(from, part))
    const now = new Date()
    try {
      await files.utimes(part, now, now)
    } catch (error) {
      if (!onMac() || !(error instanceof Error) || !canCopyInstead(error)) throw error
      // A Finder lock can be copied too. Clear it only on our discarded copy.
      await run("/usr/bin/chflags", ["nouchg", resolve(part)]).catch(() => undefined)
      await copyNewFile(from, to, files)
      return
    }
    try {
      await files.link(part, to)
    } catch (error) {
      if (!(error instanceof Error) || !canCopyInstead(error)) throw error
      // Windows copies the refreshed timestamp along with the bytes.
      await copyNewFile(part, to, files)
    }
  } finally {
    await files.rm(part, { force: true })
  }
}

/** In-process path for small files and files left over after a Mac batch. */
export async function copyNewFile(from: string, to: string, files: typeof promises): Promise<void> {
  await files.copyFile(from, to, exclusive)
}

/** `cloneFile` for a caller that can't wait. */
export function cloneFileSync(from: string, to: string): void {
  if (!onWindows() && (!onMac() || statSync(from).size < CLONE_FROM_BYTES))
    return copyFileSync(from, to, exclusive)
  const part = temporary(to)
  if (onWindows()) copyFileSync(from, part, exclusive)
  try {
    if (onMac()) runSync("/bin/cp", cloning(from, part))
    const now = new Date()
    try {
      utimesSync(part, now, now)
    } catch (error) {
      if (!onMac() || !(error instanceof Error) || !canCopyInstead(error)) throw error
      if (existsSync(part)) runSync("/usr/bin/chflags", ["nouchg", resolve(part)])
      copyFileSync(from, to, exclusive)
      return
    }
    try {
      linkSync(part, to)
    } catch (error) {
      if (!(error instanceof Error) || !canCopyInstead(error)) throw error
      copyFileSync(part, to, exclusive)
    }
  } finally {
    rmSync(part, { force: true })
  }
}

/** Recursive fallback in a caller-owned stage. Each file gets its own chance to share blocks. */
export async function copyTree(from: string, to: string, files: Pick<typeof promises, "cp">, filter?: CopyOptions["filter"]) {
  await files.cp(from, to, {
    recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true, mode: exclusive, filter,
  })
}

// Node's POSIX rename replaces an empty directory, even one made between
// an exclusive mkdir and the rename. Ask the OS to refuse replacement in
// the move itself. Darwin's RENAME_EXCL is 4. Save errno before returning.
const renameExclusive = `function run(argv) {
  ObjC.bindFunction("renamex_np", ["int", ["char *", "char *", "unsigned int"]])
  ObjC.bindFunction("unlink", ["int", ["char *"]])
  ObjC.bindFunction("__error", ["int *", []])
  if (argv.length === 9) {
    if (argv[6] !== "publish") {
      ObjC.bindFunction("geteuid", ["unsigned int", []])
      // On Darwin acl_get_file returns a null pointer and ENOENT for no extended ACL.
      // Read the pointer as a machine word to distinguish zero from an opaque JXA Ref.
      ObjC.bindFunction("acl_get_file", ["unsigned long", ["char *", "int"]])
      const directory = $.NSFileManager.defaultManager.attributesOfItemAtPathError(".", null)
      if (ObjC.unwrap(directory.objectForKey($.NSFileOwnerAccountID)) !== Number($.geteuid()) ||
          ObjC.unwrap(directory.objectForKey($.NSFilePosixPermissions)) !== 448) return 13
      const error = $.__error()
      error[0] = 0
      const acl = $.acl_get_file(".", 256)
      if (Number(acl) !== 0 || error[0] !== 2) return 13
      if (argv[7] !== "") {
        const item = $.NSFileManager.defaultManager.attributesOfItemAtPathError(argv[0], null)
        const modified = item.objectForKey($.NSFileModificationDate).timeIntervalSince1970
        if (ObjC.unwrap(item.objectForKey($.NSFileSize)) !== Number(argv[7]) || Math.abs(modified - Number(argv[8])) > 0.000001) return 5
      }
    }
    const matches = (path, dev, ino) => {
      const attrs = $.NSFileManager.defaultManager.attributesOfItemAtPathError(path, null)
      return attrs && ObjC.unwrap(attrs.objectForKey($.NSFileSystemNumber).stringValue) === dev &&
        ObjC.unwrap(attrs.objectForKey($.NSFileSystemFileNumber).stringValue) === ino
    }
    if (!matches(".", argv[2], argv[3]) || !matches(argv[0], argv[4], argv[5])) return 5
  }
  const errno = $.__error()
  const result = argv.length === 9 && argv[1] === "" ? $.unlink(argv[0]) : $.renamex_np(argv[0], argv[1], 4)
  return result === 0 ? 0 : errno[0]
}`

export async function applyMacEntry(tree: string, to: string, expected?: { operation: "publish" | "capture" | "remove"; parent: import("node:fs").BigIntStats; source: import("node:fs").BigIntStats }): Promise<void> {
  const args = expected
    ? [expected.operation === "remove" ? "" : "./" + basename(to), String(expected.parent.dev), String(expected.parent.ino), String(expected.source.dev), String(expected.source.ino), expected.operation, expected.source.isFile() ? String(expected.source.size) : "", String(Number(expected.source.mtimeNs) / 1e9)]
    : [resolve(to)]
  const { stdout } = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", renameExclusive, expected?.operation === "remove" ? "./" + basename(tree) : resolve(tree), ...args], { cwd: expected ? dirname(resolve(to)) : undefined })
  if (stdout.trim() === "0") return
  const errno = Number(stdout)
  const code = Number.isSafeInteger(errno) && errno > 0 ? getSystemErrorName(-errno) : "EIO"
  throw Object.assign(new Error(`Cannot ${expected?.operation === "remove" ? "remove" : "publish"} ${to} (${code}).`), { code })
}

/**
 * Mac updater only. Copies the folder at `from`, links as they are, to `to`, where nothing is yet. `files` does what `cp` can't: an
 * Electron process copying an app gives its unpatched file system, which reads an archive as the file it is.
 */
export async function cloneFolder(from: string, to: string, files = promises): Promise<void> {
  // A no-clobber mv can silently fall back to ordinary rename on Linux.
  // Refuse before staging where we have no exclusive directory operation.
  if (!onMac()) throw Object.assign(new Error("Exclusive folder publication requires macOS."), { code: "ENOTSUP" })
  if (lstatSync(to, { throwIfNoEntry: false })) throw Object.assign(new Error(`${to} exists already.`), { code: "EEXIST" })
  const stage = await files.mkdtemp(join(dirname(to), ".copy-"))
  const tree = join(stage, "tree")
  try {
    try {
      await run("/bin/cp", ["-c", "-R", resolve(from), resolve(tree)])
    } catch {
      await files.rm(tree, { recursive: true, force: true })
      await copyTree(from, tree, files)
    }
    await applyMacEntry(tree, to)
  } finally {
    await files.rm(stage, { recursive: true, force: true })
  }
}
