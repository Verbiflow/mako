import { lstat, realpath } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join, normalize, relative, sep } from "node:path"
import { isDeepStrictEqual } from "node:util"
import type { Git } from "@mako/git"
import { z } from "zod"
import type { SignerWait } from "./recent-projects.js"
import { UnlistedProjectSigner, checkoutFailure, projectOutput } from "../base/project-clone.js"
import { chatsRoot } from "../base/chats.js"
import { CHATS_FOLDER, personalRunsFolder } from "../contracts/chat-folders.js"
import { locateCheckout } from "../base/checkout-location.js"
import { onWindows } from "../base/platform.js"
import type { Json } from "@mako/protocol"
import { ProjectSlotSchema } from "@mako/protocol/handoff-project"
import { checkName } from "../base/portable-names.js"
import { nameOf } from "../base/path-style.js"
import { WorkspaceRefusal } from "../base/workspace-log.js"
import { hostClient, hostSocketCall } from "../base/host-client.js"
import { githubRepositoryUrl } from "../contracts/cloud-threads.js"
import { linkableLocalFolder } from "../contracts/local-folder.js"
import { PROJECT_GITHUB_VERIFICATION_REQUIRED, PROJECT_SIGNER_UNLISTED, isProjectContainer, reservedCheckout, type ProjectHere, type ProjectPreview, type ProjectRequest } from "../contracts/synced-project.js"
import { projectFolderOf, worktreeIn } from "../contracts/worktree-paths.js"
import { discoverRepositories, MAX_PROJECT_REPOSITORIES } from "../git/index.js"
import { verifyReturningWorktree } from "../workspaces/index.js"
import type { ThreadStore } from "../threads/index.js"
import { readPeerHistory, type PeerHistoryAccess } from "./peer-history-access.js"
import { checkProjectSlots } from "./device-project.js"
import type { ClonePermission, PlacedCheckouts } from "./placed-checkouts.js"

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
  try {
    checkProjectSlots(rows.filter(row => row.path).map(row => normalize(row.path)))
  } catch {
    return false
  }
  return (!paths.includes("") || paths.length === 1) && new Set(rows.map(row => row.remote)).size === rows.length &&
    paths.every((path, at) => !paths.some((other, index) => index !== at && (path === other || path.startsWith(other + "/"))))
}))

/** Git's upward search must never turn a subfolder into the repository that surrounds it. */
export async function projectOrigins(git: Git, folder: string, side: "source" | "destination" = "source", signal?: AbortSignal): Promise<ProjectPreview["repositories"]> {
  if (!linkableLocalFolder(folder, onWindows())) throw new Error(unavailable)
  signal?.throwIfAborted()
  // A published Session and the OS can spell the same home differently.
  // Resolve both before discovery turns unrelated repositories into slots.
  const home = homedir()
  if (isProjectContainer(folder) || personalRunsFolder(folder, chatsRoot()) || !linkableLocalFolder(home, onWindows())) throw new Error(unavailable)
  const [base, personal] = await Promise.all([realpath(folder), realpath(home)])
  if (!relative(personal, base) || dirname(base) === base || personalRunsFolder(base, join(personal, ...CHATS_FOLDER)))
    throw new Error(unavailable)
  const found = await discoverRepositories(base, { maxRepositories: MAX_PROJECT_REPOSITORIES })
  if (found.limited || !found.roots.length) throw new Error(unavailable)
  const members = []
  for (const root of found.roots) {
    signal?.throwIfAborted()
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
    const origin = await projectOutput(git, root, ["remote", "get-url", "--all", "origin"], signal).catch(() => "")
    if (origin.includes("\n")) throw new Error(unavailable)
    const remote = githubRepositoryUrl(origin)
    if (signal) {
      // A global URL rewrite cannot supply a different repository's approval.
      const raw = await projectOutput(git, root, ["config", "--local", "--get-all", "remote.origin.url"], signal)
      if (raw.includes("\n") || githubRepositoryUrl(raw)?.toLowerCase() !== remote?.toLowerCase()) throw new Error(changed)
    }
    members.push({ path: relative(base, root).split(sep).join("/"), remote })
  }
  const result = Repositories.safeParse(members)
  if (!result.success) throw new Error(unavailable)
  return result.data.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
}

/** Only a published Session can name the project. Resolve a split through its actual worktree owner. */
export async function withPublishedProject<T>(access: () => PeerHistoryAccess | undefined, store: ThreadStore, request: ProjectRequest, read: (cwd: string, place: string) => Promise<T>) {
  const { source, folder } = request
  if (!hostClient().startsWith("gateway:desktop:")) throw new WorkspaceRefusal(changed, "stale-placement")
  const check = () => {
    const held = access()
    const placed = held?.store.journalPlacement(source.conversation)
    const cwd = held?.summary(source.conversation)?.session.cwd
    if (!placed || !cwd || placed.thread !== source.thread || placed.session !== source.session) throw new WorkspaceRefusal(changed, "stale-placement")
    const execution = store.execution(placed.session)
    if (execution?.state !== "here" || execution.generation !== source.generation) throw new WorkspaceRefusal(changed, "stale-placement")
    const made = store.worktrees()
    const found = worktreeIn(made, cwd)
    const place = store.placeOf(placed.thread)
    if (found && found.worktree.thread !== place) throw new WorkspaceRefusal(changed, "stale-placement")
    if ((found ? projectFolderOf(found, cwd, made) : cwd) !== folder) throw new WorkspaceRefusal(changed, "stale-placement")
    return { cwd, place }
  }
  return readPeerHistory(access, source.conversation, async () => {
    const { cwd, place } = check()
    const result = await read(cwd, place)
    const after = check()
    if (after.cwd !== cwd || after.place !== place) throw new WorkspaceRefusal(changed, "stale-placement")
    return result
  })
}

export function readProjectSource(git: Git, access: () => PeerHistoryAccess | undefined, store: ThreadStore, request: ProjectRequest) {
  return withPublishedProject(access, store, request, () => projectOrigins(git, request.folder))
}

type Destination = () => Promise<string>
type Read = () => Promise<Json | undefined>
type Approved = (preview: ProjectPreview) => Promise<ClonePermission>

async function inspect(checkouts: PlacedCheckouts, request: ProjectRequest, destination: Destination, read: Read, signal?: AbortSignal) {
  if (hostClient().startsWith("gateway:") || hostSocketCall()?.sessionProof) throw new Error(changed)
  if (reservedCheckout(request.folder)) throw new Error(unavailable)
  signal?.throwIfAborted()
  const device = await destination()
  if (!device || device === request.source.device) throw new Error(changed)
  signal?.throwIfAborted()
  const result = Repositories.safeParse(await read())
  if (!result.success || await destination() !== device) throw new Error(changed)
  signal?.throwIfAborted()
  return { device, repositories: result.data, github: checkouts.canRead(request.source.account) }
}

async function place(git: Git, checkouts: PlacedCheckouts, request: ProjectRequest, preview: ProjectPreview,
  destination: Destination, read: Read, approved: Approved, signal?: AbortSignal) {
  const { device, repositories } = preview
  const name = nameOf(request.folder)
  if (repositories[0]!.path && !portable(name)) throw new Error(unavailable)
  const canClone = await approved(preview)
  const current = async () => !signal?.aborted && await destination() === device &&
    (!canClone || isDeepStrictEqual(await approved(preview), canClone)) && !signal?.aborted
  const verify = async (folder: string) => {
    if (!isDeepStrictEqual(await projectOrigins(git, folder, "destination", signal), repositories)) throw new Error(changed)
  }
  const found = await checkouts.openProject(request, preview, name, current, {
    signal, canClone,
    verify: async folder => {
      // A long clone may outlive the published Session or its repository selection.
      if (!isDeepStrictEqual(await inspect(checkouts, request, destination, read, signal), preview)) throw new Error(changed)
      await verify(folder)
    },
  })
  if ("refused" in found) {
    if (found.refused === PROJECT_SIGNER_UNLISTED || found.refused === PROJECT_GITHUB_VERIFICATION_REQUIRED)
      throw new Error(found.refused)
    throw new Error(checkoutFailure(found.refused) ?? "Git couldn’t open every repository here. Check access or start on the original device.")
  }
  await verify(found.folder)
  if (!await current() || checkouts.canRead(request.source.account) !== preview.github) throw new Error(changed)
  return found
}

/** A recent project can reuse an exact local checkout without permission to create another.
 * First sync and a later explicit approval are separate choices. A refusal leaves the explicit review available. */
export async function prepareSyncedProject(git: Git, checkouts: PlacedCheckouts, request: ProjectRequest,
  destination: Destination, read: Read, approved: Approved, signal: AbortSignal = new AbortController().signal,
  signer?: { resume?: SignerWait; wait?(missing: SignerWait): void }) {
  let preview: ProjectPreview | undefined
  try {
    preview = await inspect(checkouts, request, destination, read, signal)
    const resume = signer?.resume
    if (resume && !isDeepStrictEqual(resume.preview, preview)) return
    const permission: Approved = async next => {
      const allowed = await approved(next)
      if (!resume) return allowed
      if (!allowed || allowed === "public" || !resume.eligible() ||
          (allowed.githubId && allowed.githubId !== resume.githubId)) throw new Error(changed)
      return { githubId: resume.githubId }
    }
    const { folder } = await place(git, checkouts, request, preview, destination, read, permission, signal)
    return { folder, repositories: preview.repositories }
  } catch (error) {
    if (preview && error instanceof UnlistedProjectSigner && !signal.aborted)
      signer?.wait?.({ preview, githubId: error.githubId, eligible: error.eligible })
    return undefined
  }
}

export async function projectHere(git: Git, checkouts: PlacedCheckouts, request: ProjectRequest, approved: ProjectPreview | undefined,
  destination: Destination, read: Read, githubId: string | null = null): Promise<ProjectHere> {
  const preview = await inspect(checkouts, request, destination, read)
  if (!approved) return { preview }
  if (!isDeepStrictEqual(approved, preview)) throw new Error(changed)
  return place(git, checkouts, request, preview, destination, read, async () => preview.github ? { githubId } : "public")
}
