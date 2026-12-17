import { lstat, realpath } from "node:fs/promises"
import { dirname, join, relative, sep } from "node:path"
import { isDeepStrictEqual } from "node:util"
import type { Git } from "@mako/git"
import { z } from "zod"
import { checkoutFailure } from "../base/project-clone.js"
import { locateCheckout } from "../base/checkout-location.js"
import { onWindows } from "../base/platform.js"
import type { Json } from "@mako/protocol"
import { ProjectSlotSchema } from "@mako/protocol/handoff-project"
import { checkName } from "../base/portable-names.js"
import { nameOf } from "../base/path-style.js"
import { hostClient, hostSocketCall } from "../base/host-client.js"
import { githubRepositoryUrl } from "../contracts/cloud-threads.js"
import { linkableLocalFolder } from "../contracts/local-folder.js"
import type { ProjectHere, ProjectPreview, ProjectRequest } from "../contracts/synced-project.js"
import { projectFolderOf, worktreeIn } from "../contracts/worktree-paths.js"
import { discoverRepositories, MAX_PROJECT_REPOSITORIES } from "../git/index.js"
import { verifyReturningWorktree } from "../workspaces/index.js"
import type { ThreadStore } from "../threads/index.js"
import { readPeerHistory, type PeerHistoryAccess } from "./peer-history-access.js"
import type { PlacedCheckouts } from "./placed-checkouts.js"

const changed = "The project changed. Reopen it and check its repositories."
const unavailable = "Start on the original device or choose a local folder. This project needs a GitHub origin for every repository to open here."

// A repository goes at its own relative path. Reject Windows aliases even when reading the list on another OS.
function portable(part: string) {
  if (!/^[a-z0-9_][a-z0-9._ -]*$/i.test(part)) return false
  try {
    checkName(part)
    return true
  } catch {
    return false
  }
}

const Repositories = z.lazy(() => z.array(z.object({
  path: z.string().max(1024).refine(path => !path || path.split("/").every(portable)),
  remote: z.string().transform(url => ({ url })).pipe(ProjectSlotSchema.pick({ url: true })).transform(member => member.url),
}).strict()).min(1).max(MAX_PROJECT_REPOSITORIES).refine(rows => {
  const paths = rows.map(row => row.path.toLowerCase())
  return (!paths.includes("") || paths.length === 1) && new Set(rows.map(row => row.remote)).size === rows.length &&
    paths.every((path, at) => !paths.some((other, index) => index !== at && (path === other || path.startsWith(other + "/"))))
}))

/** Git's upward search must never turn a subfolder into the repository that surrounds it. */
export async function projectOrigins(git: Git, folder: string, side: "source" | "destination" = "source"): Promise<ProjectPreview["repositories"]> {
  if (!linkableLocalFolder(folder, onWindows())) throw new Error(unavailable)
  const base = await realpath(folder)
  const found = await discoverRepositories(base, { maxRepositories: MAX_PROJECT_REPOSITORIES })
  if (found.limited || !found.roots.length) throw new Error(unavailable)
  const members = []
  for (const root of found.roots) {
    if (await realpath(root) !== root) throw new Error(unavailable)
    const marker = await lstat(join(root, ".git"))
    if (!marker.isDirectory()) {
      // A published project can itself be a linked checkout. Never follow an arbitrary
      // member pointer, a submodule or a Thread's .git file copied into the project.
      if (side !== "source" || root !== base || !marker.isFile()) throw new Error(unavailable)
      const checkout = await locateCheckout(root)
      if (!checkout?.linked) throw new Error(unavailable)
      const main = await realpath(checkout.linked.repoRoot)
      const registration = await realpath(checkout.gitDir)
      if (dirname(registration) !== join(main, ".git", "worktrees")) throw new Error(unavailable)
      await verifyReturningWorktree(git, root, main)
    }
    const origin = await git.output(root, ["remote", "get-url", "origin"]).catch(() => "")
    members.push({ path: relative(base, root).split(sep).join("/"), remote: githubRepositoryUrl(origin) })
  }
  const result = Repositories.safeParse(members)
  if (!result.success) throw new Error(unavailable)
  return result.data.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
}

/** Only a published Session can name the project. Resolve a split through its actual worktree owner. */
export async function withPublishedProject<T>(access: () => PeerHistoryAccess | undefined, store: ThreadStore, request: ProjectRequest, read: (cwd: string, place: string) => Promise<T>) {
  const { source, folder } = request
  if (!hostClient().startsWith("gateway:desktop:")) throw new Error(changed)
  const check = () => {
    const held = access()
    const placed = held?.store.journalPlacement(source.conversation)
    const cwd = held?.summary(source.conversation)?.session.cwd
    if (!placed || !cwd || placed.thread !== source.thread || placed.session !== source.session) throw new Error(changed)
    const execution = store.execution(placed.session)
    if (execution?.state !== "here" || execution.generation !== source.generation) throw new Error(changed)
    const made = store.worktrees()
    const found = worktreeIn(made, cwd)
    const place = store.placeOf(placed.thread)
    if (found && found.worktree.thread !== place) throw new Error(changed)
    if ((found ? projectFolderOf(found, cwd, made) : cwd) !== folder) throw new Error(changed)
    return { cwd, place }
  }
  return readPeerHistory(access, source.conversation, async () => {
    const { cwd, place } = check()
    const result = await read(cwd, place)
    const after = check()
    if (after.cwd !== cwd || after.place !== place) throw new Error(changed)
    return result
  })
}

export function readProjectSource(git: Git, access: () => PeerHistoryAccess | undefined, store: ThreadStore, request: ProjectRequest) {
  return withPublishedProject(access, store, request, () => projectOrigins(git, request.folder))
}

export async function projectHere(git: Git, checkouts: PlacedCheckouts, request: ProjectRequest, approved: ProjectPreview | undefined,
  destination: () => Promise<string>, read: () => Promise<Json | undefined>): Promise<ProjectHere> {
  if (hostClient().startsWith("gateway:") || hostSocketCall()?.sessionProof) throw new Error(changed)
  const device = await destination()
  const result = Repositories.safeParse(await read())
  if (!result.success || await destination() !== device) throw new Error(changed)
  const repositories = result.data
  const preview = { device, repositories, github: checkouts.canRead(request.source.account) }
  if (!approved) return { preview }
  if (!isDeepStrictEqual(approved, preview)) throw new Error(changed)
  const name = nameOf(request.folder)
  if (repositories[0]!.path && !portable(name)) throw new Error(unavailable)
  const found = await checkouts.openProject(request, preview, name, async () => await destination() === device)
  if ("refused" in found) throw new Error(checkoutFailure(found.refused) ?? "Git couldn’t open every repository here. Check access or start on the original device.")
  if (!isDeepStrictEqual(await projectOrigins(git, found.folder, "destination"), repositories) || await destination() !== device) throw new Error(changed)
  return found
}
