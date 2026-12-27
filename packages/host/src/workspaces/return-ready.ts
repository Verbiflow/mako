import { rmdir } from "node:fs/promises"
import { join, relative, resolve } from "node:path"
import type { Git } from "@mako/git"
import { localWords } from "@mako/protocol/computer-words"
import { hostLog } from "../base/host-log.js"
import { insideOf, kept, within } from "../base/path-style.js"
import { present } from "../base/present.js"
import { sameFolder } from "../base/real-folders.js"
import { githubRepositoryUrl } from "../contracts/cloud-threads.js"
import type { ThreadId } from "../contracts/thread-identity.js"
import { worktreeCheckout, type ThreadWorktree } from "../contracts/thread-worktrees.js"
import type { ThreadStore } from "../threads/index.js"
import { verifyReturningWorktree } from "./move-checkpoint.js"
import { ProjectMissingError, reattachWorktree, removedWorktree, workingCheckout } from "./worktree-reattach.js"
import { membersOf, type WorktreeReceipts } from "./worktree-receipts.js"

/** One repository of a Thread coming back: its worktree here, and what the cloud last had of it. */
export type ReturningMember = { folder: string; repository: string; head?: string; branch?: string }

/** A worktree about to be made again: at `head` on `branch`, with the files of `index`, the tree its old index holds, or of `head`. */
export type RemadeWorktree = { folder: string; repoRoot: string; head: string; branch: string; index?: string }

export type ReadyForReturn = {
  thread: ThreadId
  /** Every repository the cloud has of it, the Thread's first one first. */
  members: ReturningMember[]
  /** The folder the person chose as the project's now: the project's own, or a repository in it. */
  project?: string
  /** Where its project was once, tried when it isn't where it's recorded: a rename undone since. */
  before?: string
  /** Told before a worktree whose folder is gone is made again, so what it no longer holds is never read as the person's doing. */
  remaking?(worktree: RemadeWorktree): Promise<void>
}

type Parts = { git: Git; threads: ThreadStore; receipts: WorktreeReceipts; root: string }
type Place = Pick<ThreadWorktree, "path" | "repoRoot" | "project" | "branch" | "base">
/** The Thread's checkout as it's recorded here: its worktrees, and the folder that holds them when they're several. */
type Recorded = { checkout: string; places: Place[]; attached: boolean }
/** Where its project is now: its folder, and each worktree's repository in it. */
type Moved = { project: string; roots: Map<string, string> }

/**
 * Makes a Thread's worktrees here ready to take it back from the cloud, before the cloud is asked to let it go: as they
 * are when Git reads them; told where their project is now when it moved; made again from it when a folder is gone. A
 * project of several repositories moves whole: every worktree of it goes to its repository in the same project folder,
 * or none does. Throws `ProjectMissingError` when there's no project here to come back into, having changed nothing.
 */
export async function readyForReturn(parts: Parts, input: ReadyForReturn): Promise<void> {
  const { git, threads } = parts
  const recorded = await recordedCheckout(parts, input)
  const moved = recorded && await movedProject(git, recorded, input)
  const changes: Array<() => Promise<void>> = []
  for (const member of input.members) {
    const change = await readyMember(parts, input, member, recorded, moved)
    if (change) changes.push(change)
  }
  for (const change of changes) await change()
  if (!recorded) return
  const { checkout, places } = recorded
  const [first] = places
  const several = places.some(({ path }) => path !== checkout)
  if (moved)
    // One the cloud never had goes to the project's folder with the rest: its files stay as they are.
    for (const { path } of places)
      if (!input.members.some(({ folder }) => sameFolder(folder, path)) && await present(path)) await git.output(moved.roots.get(path)!, ["worktree", "repair", path]).catch(() => "")
  if (!recorded.attached) {
    const roots = places.map((place) => ({ ...place, repoRoot: moved?.roots.get(place.path) ?? place.repoRoot }))
    const project = moved?.project ?? first!.project
    threads.attachWorktree({ path: checkout, thread: input.thread, repoRoot: several ? project : roots[0]!.repoRoot, project, branch: input.members[0]?.branch ?? first!.branch, base: first!.base }, several ? roots.map(({ path, repoRoot, base }) => ({ path, repoRoot, base })) : [])
  } else if (moved) {
    threads.reanchorWorktree(checkout, several ? moved.project : moved.roots.get(checkout)!, moved.project, several ? moved.roots : undefined)
  }
  if (moved || changes.length) hostLog("worktrees", "a Thread's worktrees were made ready to come back into", { checkout, made: changes.length, ...moved && { project: moved.project, was: first!.project } })
}

/** The Thread's checkout of the repositories coming back, by its rows, or by the start's receipt that never got to write them. */
async function recordedCheckout({ threads, receipts }: Parts, { thread, members }: ReadyForReturn): Promise<Recorded | undefined> {
  const [first] = members
  if (!first) return undefined
  const rows = threads.worktrees().filter((worktree) => worktree.thread === thread)
  const row = rows.find(({ path }) => sameFolder(path, first.folder))
  if (row) {
    const checkout = worktreeCheckout(row)
    return { checkout, places: rows.filter((worktree) => worktreeCheckout(worktree) === checkout), attached: true }
  }
  const receipt = (await receipts.list()).find(({ receipt }) =>
    threads.journalPlacement(receipt.conversation)?.thread === thread && membersOf(receipt).some(({ path }) => path === first.folder))?.receipt
  return receipt && { checkout: receipt.path, places: membersOf(receipt).map(({ path, repoRoot, base }) => ({ path, repoRoot, base, project: receipt.source, branch: receipt.branch })), attached: false }
}

/** The repository `folder` is in, as `folder` names it; undefined for one in none. */
async function repositoryAround(git: Git, folder: string): Promise<string | undefined> {
  const up = await git.output(folder, ["rev-parse", "--show-cdup"]).catch(() => undefined)
  return up === undefined ? undefined : up ? resolve(folder, up) : folder
}

const readable = (git: Git, folder: string) => git.succeeds(folder, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).catch(() => false)

/**
 * Where the Thread's project is now, when it isn't where it's recorded: by the folder the person chose, else where it
 * was `before`. Undefined when it's where it was. Throws when the folder chosen isn't its project, or lacks one of its
 * repositories, which no other folder could stand in for.
 */
async function movedProject(git: Git, { checkout, places }: Recorded, input: ReadyForReturn): Promise<Moved | undefined> {
  const { project: chosen, before, members } = input
  const here = await Promise.all(places.map(({ repoRoot }) => readable(git, repoRoot)))
  const linked = await Promise.all(places.map(async ({ path }) => await present(path) && workingCheckout(git, path)))
  // Where it's recorded, and Git reads each of them there: nothing to look for, whatever was chosen.
  if (here.every(Boolean) && (chosen === undefined || linked.every(Boolean))) return undefined
  const several = places.some(({ path }) => path !== checkout)
  const inside = ({ repoRoot, project }: Place) => within(project, repoRoot) ? insideOf(kept(project), kept(repoRoot)) : ""
  /** Its repositories in `folder`; the first one that isn't there, when they aren't all. */
  const look = async (folder: string): Promise<{ moved: Moved } | { found: number; without: string }> => {
    const roots = new Map<string, string>()
    let without: string | undefined
    for (const place of places) {
      const root = several ? join(folder, inside(place)) : folder
      const repository = members.find((member) => sameFolder(member.folder, place.path))?.repository
      const around = await present(root) ? await repositoryAround(git, root) : undefined
      const url = around && githubRepositoryUrl(await git.output(around, ["remote", "get-url", "origin"]).catch(() => ""))
      const right = around !== undefined && sameFolder(around, root) && (repository === undefined || url?.toLowerCase() === repository.toLowerCase()) && await readable(git, root)
      if (right) roots.set(place.path, root)
      else without ??= repository === undefined ? root : repository.replace(/^https:\/\//, "")
    }
    if (without !== undefined) return { found: roots.size, without }
    const [first] = places
    // The Thread may have been started in a folder inside its one repository.
    const project = several ? folder : join(folder, within(first!.repoRoot, first!.project) ? relative(first!.repoRoot, first!.project) : "")
    return { moved: { project, roots } }
  }
  if (chosen === undefined) {
    const was = before === undefined ? undefined : await look(several ? before : await repositoryAround(git, before) ?? before)
    return was && "moved" in was ? was.moved : undefined
  }
  const around = await repositoryAround(git, chosen)
  // The project's own folder, or one of its repositories, which names the project it's in.
  const folders = new Set([...several ? [chosen] : [], ...around === undefined ? [] : [around]])
  if (several && around !== undefined)
    for (const place of places) {
      const rest = `/${inside(place)}`
      if (kept(around).replaceAll("\\", "/").endsWith(rest)) folders.add(around.slice(0, -rest.length))
    }
  let nearest: { found: number; without: string } | undefined
  for (const folder of folders) {
    const looked = await look(folder)
    if ("moved" in looked) return places.every(({ path, repoRoot }) => sameFolder(looked.moved.roots.get(path)!, repoRoot)) ? undefined : looked.moved
    if (!nearest || looked.found > nearest.found) nearest = looked
  }
  const repository = nearest?.without ?? members[0]!.repository.replace(/^https:\/\//, "")
  throw new ProjectMissingError(several && nearest?.found
    ? `${chosen} has only part of this Thread's project: ${repository} isn't there. Put it back beside the others, or choose the folder its project is in now.`
    : `${chosen} isn't a clone of ${repository}, the repository this Thread works in. Choose the folder its project is in now.`, { folder: members[0]!.folder, project: several ? places[0]!.project : places[0]!.repoRoot })
}

/** What makes one repository's worktree ready, once every one of them can be; undefined for one that is. */
async function readyMember(parts: Parts, input: ReadyForReturn, member: ReturningMember, recorded: Recorded | undefined, moved: Moved | undefined): Promise<(() => Promise<void>) | undefined> {
  const { git, root: worktrees } = parts
  const { folder, repository } = member
  const place = recorded?.places.find(({ path }) => sameFolder(path, folder))
  const repoRoot = moved?.roots.get(place?.path ?? folder) ?? place?.repoRoot
  if (await workingCheckout(git, folder)) {
    await verifyReturningWorktree(git, folder, repoRoot ?? folder, repository)
    return undefined
  }
  if (!place || !repoRoot) throw new ProjectMissingError(`Mako has no record of the project ${folder} was made from, so it has nowhere to come back to. It goes on in the cloud.`, { folder })
  if (!await readable(git, repoRoot)) {
    const project = recorded && recorded.places.length > 1 && !await present(place.project) ? place.project : repoRoot
    throw new ProjectMissingError(localWords(`Its project, ${project}, isn't on this Mac anymore: it was moved or deleted. It goes on in the cloud.`), { folder, project })
  }
  await verifyReturningWorktree(git, repoRoot, repoRoot, repository)
  const branch = member.branch ?? place.branch
  // One that holds nothing is as gone as one that isn't there.
  if (await present(folder)) await rmdir(folder).catch(() => undefined)
  if (await present(folder)) {
    if (!moved || await readable(git, place.repoRoot)) {
      // Where its repository is again after it was somewhere else: Git still knows the worktree there.
      await git.output(repoRoot, ["worktree", "repair", folder]).catch(() => "")
      if (!await workingCheckout(git, folder)) throw new Error("Restore the Thread’s original worktree before bringing it back.")
    }
    return async () => {
      await reattachWorktree(git, repoRoot, folder, branch)
      await verifyReturningWorktree(git, folder, repoRoot, repository)
    }
  }
  // Mako's worktrees may be on a disk that's away, with this one's files on it.
  if (within(worktrees, folder) && !await present(worktrees))
    throw new Error(localWords(`${worktrees}, where Mako keeps its worktrees, isn't on this Mac now. If it's on another disk, connect it; if it was deleted, make the folder again. Then bring the Thread back again.`))
  const head = member.head ?? place.base
  if (!branch || !head || await git.output(repoRoot, ["rev-parse", "--verify", `refs/heads/${branch}`]).catch(() => "") !== head)
    throw new Error("Restore the Thread’s original branch and worktree before bringing it back.")
  return async () => {
    const registered = await removedWorktree(git, repoRoot, folder)
    const index = registered && await git.run({ cwd: repoRoot, args: ["write-tree"], env: { GIT_INDEX_FILE: join(registered, "index") } }).then(({ stdout }) => stdout.toString("utf8").trim(), () => undefined)
    await input.remaking?.({ folder, repoRoot, head, branch, ...index && { index } })
    await reattachWorktree(git, repoRoot, folder, branch)
    await verifyReturningWorktree(git, folder, repoRoot, repository)
  }
}
