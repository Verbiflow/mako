import { basename, dirname, join, resolve } from "node:path"
import type { Git } from "@mako/git"
import { diskFiles } from "../base/physical-files.js"
import { Protection } from "./done-retirement.js"

const { lstat, mkdtemp, readdir, realpath, rename } = diskFiles
const files = new Set(["HEAD", "ORIG_HEAD", "commondir", "gitdir", "index", "COMMIT_EDITMSG", "FETCH_HEAD"])
const blocked = () => new Protection("The checkout has private Git files, settings, refs or locks.")

/** A linked checkout has two trees. Git removes the second one recursively, even without --force. */
export async function retirementAdmin(git: Git, checkout: string) {
  const [directory, shared] = await Promise.all([
    git.readOutput(checkout, ["rev-parse", "--absolute-git-dir"]),
    git.readOutput(checkout, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
  ])
  const folder = resolve(directory), common = resolve(shared)
  if (!directory || !shared || dirname(folder) !== join(common, "worktrees") || await realpath(folder) !== folder)
    throw blocked()
  const info = await lstat(folder, { bigint: true })
  if (!info.isDirectory()) throw blocked()
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isFile() && files.has(entry.name)) continue
    if (!entry.isDirectory() || (entry.name !== "logs" && entry.name !== "refs")) throw blocked()
    for (const nested of await readdir(join(folder, entry.name), { withFileTypes: true })) {
      if (entry.name === "logs" && nested.name === "HEAD" && nested.isFile()) continue
      if (entry.name === "refs" && nested.name === "worktree" && nested.isDirectory() &&
        !(await readdir(join(folder, entry.name, nested.name))).length) continue
      throw blocked()
    }
  }
  return { folder, common, identity: `${info.dev}:${info.ino}:${info.birthtimeNs}` }
}

/** Take the registration out of Git's namespace intact. A late writer can still hold a handle there. */
export async function preserveRegistration(admin: Awaited<ReturnType<typeof retirementAdmin>>) {
  const saved = await mkdtemp(join(admin.common, "mako-retired-"))
  if (await realpath(saved) !== saved || await realpath(admin.folder) !== admin.folder) throw blocked()
  const target = join(saved, basename(admin.folder))
  await rename(admin.folder, target)
  const info = await lstat(target, { bigint: true })
  if (!info.isDirectory() || admin.identity !== `${info.dev}:${info.ino}:${info.birthtimeNs}`) throw blocked()
}
