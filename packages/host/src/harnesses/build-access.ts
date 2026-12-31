import { lstatSync, mkdirSync, readFileSync } from "node:fs"
import { join, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { FileLockBusyError, withFileLock } from "../base/file-lock.js"
import type { PinnedArtifact } from "../contracts/harness-builds.js"

export const BuildFileSchema = z.lazy(() => z.object({ harness: z.string(), version: z.string(), target: z.string(), sha256: z.string(), executable: z.string(), installedAt: z.number(), ms: z.number().optional() }))

export function directory(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true
}

export function verifiedBuild(root: string, harness: string, version: string, expected?: { target: string; artifact: PinnedArtifact }): boolean {
  try {
    const parent = join(root, harness)
    const folder = join(parent, version)
    const file = join(folder, "build.json")
    if (!directory(root) || !directory(parent) || !directory(folder) || !lstatSync(file).isFile()) return false
    const record = BuildFileSchema.parse(JSON.parse(readFileSync(file, "utf8")))
    if (record.harness !== harness || record.version !== version) return false
    if (!expected) return true
    const { artifact, target } = expected
    if (record.target !== target || record.sha256 !== artifact.sha256 || record.executable !== artifact.executable) return false
    let path = folder
    for (const part of artifact.executable.split(/[\\/]/)) {
      if (!part || part === "." || part === ".." || !directory(path)) return false
      path = join(path, part)
    }
    return path.startsWith(folder + sep) && lstatSync(path).isFile()
  } catch {
    return false
  }
}

function lockPath(root: string, harness: string, kind: "change" | "use"): string {
  if (!/^[a-z0-9_-]+$/i.test(harness)) throw new Error("Unknown harness")
  mkdirSync(root, { recursive: true })
  const path = join(root, `.${harness}-${kind}.lock`)
  const lock = lstatSync(path, { throwIfNoEntry: false })
  const parent = lstatSync(join(root, harness), { throwIfNoEntry: false })
  if (!directory(root) || (lock && (!lock.isFile() || lock.nlink !== 1)) || (parent && !parent.isDirectory()))
    throw new Error("Mako’s download folder has changed. Check the folder and try again.")
  return path
}

/** Each live driver holds a SQLite read transaction until its process closes. Other hosts can
 * start sessions too. Only removal and collection need exclusive use. A crash drops the lease. */
export function holdBuild(root: string, harness: string): () => void {
  const db = new DatabaseSync(lockPath(root, harness, "use"))
  try {
    db.exec("BEGIN; SELECT * FROM sqlite_schema")
    return () => db.close()
  } catch {
    db.close()
    throw new Error("Mako is removing this download. Try again when it finishes.")
  }
}

export async function changeBuild<T>(root: string, harness: string, exclusive: boolean, work: () => Promise<T>): Promise<T> {
  try {
    return await withFileLock(lockPath(root, harness, "change"), () => exclusive
      ? withFileLock(lockPath(root, harness, "use"), work, { waitMs: 0 })
      : work(), { waitMs: exclusive ? 0 : 30_000 })
  } catch (error) {
    if (!(error instanceof FileLockBusyError)) throw error
    throw new Error("This download is in use. Finish active sessions and downloads in all Mako profiles on this device, then try again.", { cause: error })
  }
}
