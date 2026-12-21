import { execFile, execFileSync } from "node:child_process"
import { constants, copyFileSync, existsSync, lstatSync, rmSync, statSync, utimesSync } from "node:fs"
import * as promises from "node:fs/promises"
import { copyFile, lstat, rm, stat, utimes } from "node:fs/promises"
import { promisify } from "node:util"
import { onMac } from "./platform.js"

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

/** The arguments that clone `from`, following a link as `copyFile` does, and never write over a file at `to`. */
const cloning = (from: string, to: string) => ["-c", "-n", from, to]

/**
 * Copies the file at `from` to `to`, where nothing is yet (EEXIST otherwise). The copy is a file made now, whatever
 * the age of the one it's cloned from: a sweep of old temporaries would otherwise take it.
 */
export async function cloneFile(from: string, to: string): Promise<void> {
  if (onMac() && (await stat(from)).size >= CLONE_FROM_BYTES && !(await lstat(to).catch(() => null))) {
    try {
      await run("/bin/cp", cloning(from, to))
      const now = new Date()
      await utimes(to, now, now)
      return
    } catch {
      // The copy below makes it, or says why it can't be made. A clone of a file the person locked in the Finder is
      // locked too, which is one way here.
      await run("/usr/bin/chflags", ["nouchg", to]).catch(() => undefined)
      await rm(to, { force: true })
    }
  }
  await copyFile(from, to, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
}

/** `cloneFile` for a caller that can't wait. */
export function cloneFileSync(from: string, to: string): void {
  if (onMac() && statSync(from).size >= CLONE_FROM_BYTES && !lstatSync(to, { throwIfNoEntry: false })) {
    try {
      runSync("/bin/cp", cloning(from, to))
      const now = new Date()
      utimesSync(to, now, now)
      return
    } catch {
      if (existsSync(to)) runSync("/usr/bin/chflags", ["nouchg", to])
      rmSync(to, { force: true })
    }
  }
  copyFileSync(from, to, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
}

/**
 * Copies the folder at `from`, links as they are, to `to`, where nothing is yet. `files` does what `cp` can't: an
 * Electron process copying an app gives its unpatched file system, which reads an archive as the file it is.
 */
export async function cloneFolder(from: string, to: string, files: Pick<typeof promises, "cp" | "rm"> = promises): Promise<void> {
  if (existsSync(to)) throw Object.assign(new Error(`${to} exists already.`), { code: "EEXIST" })
  if (onMac()) {
    try {
      await run("/bin/cp", ["-c", "-R", from, to])
      return
    } catch {
      await files.rm(to, { recursive: true, force: true })
    }
  }
  await files.cp(from, to, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
}
