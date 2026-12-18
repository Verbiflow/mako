import { lstat, readFile, realpath } from "node:fs/promises"
import { isAbsolute, join, relative, sep } from "node:path"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { checkName, nameKey } from "../base/portable-names.js"
import { PROJECT_CHECKOUT_FILE, projectCheckoutText } from "../contracts/thread-worktrees.js"
import { discoverRepositories } from "../git/index.js"

type Project = { root: string; members: readonly { path: string; repoRoot: string }[] }

/** The sender can name repository slots, never the receiver's marker, recipe or Git metadata.
 * Two distinct parents on a case-sensitive sender cannot share one destination directory. */
export function checkProjectSlots(paths: readonly string[]): void {
  const spellings = new Map<string, string>()
  for (const path of paths) {
    let prefix = ""
    for (const part of path.split(sep)) {
      checkName(part)
      if ([".GIT", ".MAKO", nameKey(PROJECT_CHECKOUT_FILE)].includes(nameKey(part)) || /~[0-9]+(?:\.|$)/.test(part))
        throw new Error("Choose repository names outside the project's settings and Git folders.")
      prefix += "/" + part
      const key = nameKey(prefix)
      if (spellings.has(key) && spellings.get(key) !== prefix) throw new Error("Choose distinct folder names for the project's repositories.")
      spellings.set(key, prefix)
    }
  }
}

function absent(error: NodeJS.ErrnoException): undefined {
  if (error.code !== "ENOENT") throw error
}

/** Reject links even when the last component happens to resolve inside the project. */
export async function checkProjectFolder(root: string, path: string): Promise<void> {
  if (root === path) return
  const inside = relative(root, path)
  if (!inside || isAbsolute(inside)) throw new Error("Choose a folder inside the project.")
  checkProjectSlots([inside])
  let at = root
  for (const part of inside.split(sep)) {
    at = join(at, part)
    const item = await lstat(at).catch(absent)
    if (!item) return
    if (!item.isDirectory()) throw new Error("Restore the project's original folders before moving this Thread.")
  }
}

/** A checkout lookup can use a subset of a larger project. A recipe applies to the whole project,
 * so its complete layout must match the worktrees before this Thread can use that recipe. */
export async function checkProjectSource({ root, members }: Project, here: string): Promise<void> {
  const changed = "The destination project layout changed. Restore the matching repositories before moving this Thread."
  if (!(await lstat(root)).isDirectory() || await lstat(join(root, PROJECT_CHECKOUT_FILE)).catch(absent)) throw new Error(changed)
  const found = await discoverRepositories(root)
  if (found.limited || found.roots.length !== members.length) throw new Error(changed)
  for (const row of members) {
    if (!found.roots.includes(row.repoRoot) || join(here, relative(root, row.repoRoot)) !== row.path ||
        !(await lstat(join(row.repoRoot, ".git"))).isDirectory()) throw new Error(changed)
  }
}

export async function checkProjectLayout(project: Project, here: string): Promise<void> {
  await checkProjectLinks(project, here, "optional")
  await checkProjectSource(project, here)
}

export async function checkProjectLinks(project: Project, here: string, marker: "optional" | "required"): Promise<void> {
  if (!(await lstat(here)).isDirectory() || await lstat(join(here, ".git")).catch(absent) ||
      await realpath(project.root) === await realpath(here)) throw new Error("Restore the project's original worktrees before moving the Thread.")
  for (const row of project.members) await checkProjectFolder(here, row.path)
  await checkMarker(project.root, here, marker)
}

/** Publish only after the claim. A retry can use an identical local marker but never replace a file. */
export async function checkMarker(root: string, here: string, mode: "optional" | "publish" | "required" = "optional"): Promise<void> {
  const file = join(here, PROJECT_CHECKOUT_FILE)
  const expected = projectCheckoutText(root)
  if (mode === "publish") {
    try {
      await writeFileAtomically(file, expected, { exclusive: true, durable: true })
      return
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
    }
  }
  const info = await lstat(file).catch(absent)
  if (!info && mode === "optional") return
  if (!info?.isFile() || info.size !== Buffer.byteLength(expected) || await readFile(file, "utf8") !== expected)
    throw new Error("Restore the original project marker before moving this Thread.")
}
