import { basename, relative, sep } from "node:path"
import type { Git } from "@mako/git"
import type { FolderSource } from "../contracts/place-checkout.js"
import { discoverRepositories, MAX_PROJECT_REPOSITORIES } from "../git/index.js"

const origin = (git: Git, folder: string) => git.output(folder, ["remote", "get-url", "origin"]).then((text) => text.trim() || undefined, () => undefined)

/**
 * What another device clones to start a Thread of `folder` there (`FolderSource`): the remote of the repository it's
 * in; for a project folder of several repositories, which is none itself, each one's folder inside it and remote, found
 * the way a project folder's worktree finds them (`discoverRepositories`, linked worktrees left out: they share their
 * main checkout's remote); otherwise why there's nothing to clone. Reads Git's files and runs `git` a few times; clones
 * nothing and asks no network.
 */
export async function folderSource(git: Git, folder: string): Promise<FolderSource> {
  const inside = await git.output(folder, ["rev-parse", "--show-toplevel"]).then((text) => text.trim(), () => "")
  if (inside) {
    const remote = await origin(git, folder)
    return remote ? { kind: "repository", remote } : { kind: "none", why: "no-remote" }
  }
  const found = await discoverRepositories(folder, { maxRepositories: MAX_PROJECT_REPOSITORIES + 1 })
  if (!found.roots.length) return { kind: "none", why: found.limited ? "too-many" : "not-git" }
  if (found.limited || found.roots.length > MAX_PROJECT_REPOSITORIES) return { kind: "none", why: "too-many" }
  const members = new Map<string, { path: string; remote?: string }>()
  for (const root of [...found.roots].sort()) {
    const common = await git.output(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).then((text) => text.trim(), () => root)
    if (members.has(common)) continue
    const remote = await origin(git, root)
    members.set(common, { path: relative(folder, root).split(sep).join("/"), ...remote && { remote } })
  }
  return { kind: "project", name: basename(folder), members: [...members.values()] }
}
