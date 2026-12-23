import { createHash, type Hash } from "node:crypto"
import { existsSync, readFileSync, readdirSync, type Dirent } from "node:fs"
import { readFile, readdir } from "node:fs/promises"
import { join, relative } from "node:path"

/**
 * What a development host runs: the app's entry build and each local package's compiled output, those that are built.
 * A host started from the packages alone (`npm run dev:host`, a test's) has no `dist-electron`, and hashing one that
 * isn't there ended its start.
 */
export function devHostBuildDirectories(root: string): string[] {
  const packages = join(root, "packages")
  const compiled = existsSync(packages)
    ? readdirSync(packages, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((entry) => join(packages, entry.name, "dist"))
    : []
  return [join(root, "dist-electron"), ...compiled].filter((directory) => existsSync(directory))
}

/** Who has a development host's build in hand: the launcher that compares it puts it here when it starts the host. */
export const DEV_HOST_BUILD_ENV = "MAKO_DEV_BUILD"

const sorted = (entries: Dirent[]) => entries.sort((a, b) => a.name.localeCompare(b.name))
const executable = (entry: Dirent) => entry.isFile() && /\.(?:c?js|mjs|json)$/.test(entry.name)
const hashed = (hash: Hash, root: string, path: string, bytes: Buffer) =>
  hash.update(relative(root, path)).update("\0").update(String(bytes.length)).update("\0").update(bytes)

/**
 * Every executable file a development host may load, by content: a no-op rebuild keeps it, and source edits alone
 * aren't executable. It reads the whole build (tens of MB), so a host never computes it before it answers.
 */
export function devHostBuild(root: string): string {
  const hash = createHash("sha256")
  const visit = (directory: string): void => {
    for (const entry of sorted(readdirSync(directory, { withFileTypes: true }))) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (executable(entry)) hashed(hash, root, path, readFileSync(path))
    }
  }
  for (const directory of devHostBuildDirectories(root)) visit(directory)
  return hash.digest("hex")
}

/** `devHostBuild` read a file at a time off the loop, for a host that wasn't handed its build. */
export async function devHostBuildLater(root: string): Promise<string> {
  const hash = createHash("sha256")
  const visit = async (directory: string): Promise<void> => {
    for (const entry of sorted(await readdir(directory, { withFileTypes: true }))) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) await visit(path)
      else if (executable(entry)) hashed(hash, root, path, await readFile(path))
    }
  }
  for (const directory of devHostBuildDirectories(root)) await visit(directory)
  return hash.digest("hex")
}
