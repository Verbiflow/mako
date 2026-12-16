import { lstat, realpath } from "node:fs/promises"
import { join, relative, sep } from "node:path"
import { isDeepStrictEqual } from "node:util"
import type { Git } from "@mako/git"
import { z } from "zod"
import { onWindows } from "../base/platform.js"
import type { Json } from "@mako/protocol"
import { ProjectSlotSchema } from "@mako/protocol/handoff-project"
import { nameOf } from "../base/path-style.js"
import { hostClient, hostSocketCall } from "../base/host-client.js"
import { githubRepositoryUrl } from "../contracts/cloud-threads.js"
import { linkableLocalFolder } from "../contracts/local-folder.js"
import type { ProjectHere, ProjectPreview, ProjectRequest } from "../contracts/synced-project.js"
import { projectFolderOf, worktreeIn } from "../contracts/worktree-paths.js"
import { discoverRepositories, MAX_PROJECT_REPOSITORIES } from "../git/index.js"
import type { ThreadStore } from "../threads/index.js"
import { readPeerHistory, type PeerHistoryAccess } from "./peer-history-access.js"
import type { PlacedCheckouts } from "./placed-checkouts.js"

const changed = "The project changed. Reopen it and check its repositories."
const unavailable = "Start on the original device or choose a local folder. This project needs a GitHub origin for every repository to open here."

// A repository goes at its own relative path. Reject Windows aliases even when reading the list on another OS.
const portable = (part: string) => /^[a-z0-9_][a-z0-9._ -]*$/i.test(part) && !/[. ]$/.test(part) &&
  !/^(con|aux|prn|nul|com[1-9]|lpt[1-9])($|\.)/i.test(part)
const Repositories = z.lazy(() => z.array(z.object({
  path: z.string().max(1024).refine(path => !path || path.split("/").every(portable)),
  remote: z.string().transform(url => ({ url })).pipe(ProjectSlotSchema.pick({ url: true })).transform(member => member.url),
}).strict()).min(1).max(MAX_PROJECT_REPOSITORIES).refine(rows => {
  const paths = rows.map(row => row.path.toLowerCase())
  return (!paths.includes("") || paths.length === 1) && new Set(rows.map(row => row.remote)).size === rows.length &&
    paths.every((path, at) => !paths.some((other, index) => index !== at && (path === other || path.startsWith(other + "/"))))
}))

/** Git's upward search must never turn a subfolder into the repository that surrounds it. */
export async function projectOrigins(git: Git, folder: string): Promise<ProjectPreview["repositories"]> {
  if (!linkableLocalFolder(folder, onWindows())) throw new Error(unavailable)
  const base = await realpath(folder)
  const found = await discoverRepositories(base, { maxRepositories: MAX_PROJECT_REPOSITORIES })
  if (found.limited || !found.roots.length) throw new Error(unavailable)
  const members = []
  for (const root of found.roots) {
    if (!(await lstat(join(root, ".git"))).isDirectory() || await realpath(root) !== root) throw new Error(unavailable)
    const origin = await git.output(root, ["remote", "get-url", "origin"]).catch(() => "")
    members.push({ path: relative(base, root).split(sep).join("/"), remote: githubRepositoryUrl(origin) })
  }
  const result = Repositories.safeParse(members)
  if (!result.success) throw new Error(unavailable)
  return result.data.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
}

/** Only a published Session can name the project. Resolve a split through its actual worktree owner. */
export async function readProjectSource(git: Git, access: () => PeerHistoryAccess | undefined, store: ThreadStore, request: ProjectRequest) {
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
    if (found && found.worktree.thread !== store.placeOf(placed.thread)) throw new Error(changed)
    if ((found ? projectFolderOf(found, cwd, made) : cwd) !== folder) throw new Error(changed)
  }
  return readPeerHistory(access, source.conversation, async () => {
    check()
    const result = await projectOrigins(git, folder)
    check()
    return result
  })
}

interface GitAccess {
  read(input: { remote: string; folder: string; operation: "clone" | "fetch"; commit?: string }): Promise<boolean>
}

/** Optional on a desktop without account Git access. Ordinary Git and already present checkouts still work. */
interface ProjectCheckouts {
  explicit?(remotes: readonly string[]): GitAccess | undefined
  find(remote: string, access?: GitAccess): ReturnType<PlacedCheckouts["find"]>
  findProject(name: string, members: ProjectPreview["repositories"], access?: GitAccess): ReturnType<PlacedCheckouts["findProject"]>
}

export async function projectHere(git: Git, checkouts: ProjectCheckouts, request: ProjectRequest, approved: ProjectPreview | undefined,
  destination: () => Promise<string>, read: () => Promise<Json | undefined>): Promise<ProjectHere> {
  if (hostClient().startsWith("gateway:") || hostSocketCall()?.sessionProof) throw new Error(changed)
  const device = await destination()
  const result = Repositories.safeParse(await read())
  if (!result.success || await destination() !== device) throw new Error(changed)
  const repositories = result.data
  const preview = { device, repositories, github: !!checkouts.explicit }
  if (!approved) return { preview }
  if (!isDeepStrictEqual(approved, preview)) throw new Error(changed)
  const access = checkouts.explicit?.(repositories.map(row => row.remote))
  const first = repositories[0]!
  const name = nameOf(request.folder)
  if (first.path && !portable(name)) throw new Error(unavailable)
  const found = first.path ? await checkouts.findProject(name, repositories, access) : await checkouts.find(first.remote, access)
  if ("refused" in found) throw new Error("Git couldn’t open every repository here. Check access or start on the original device.")
  if (!isDeepStrictEqual(await projectOrigins(git, found.folder), repositories) || await destination() !== device) throw new Error(changed)
  return found
}
