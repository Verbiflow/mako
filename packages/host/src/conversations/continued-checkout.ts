import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises"
import { dirname, join, relative } from "node:path"
import { z } from "zod"
import type { Git } from "@mako/git"
import { localWords } from "@mako/protocol/computer-words"
import type { ContinueState } from "@mako/protocol/continues"
import type { MoveCheckpoint } from "@mako/protocol/moves"
import { hostLog, hostWarn } from "../base/host-log.js"
import { insideOf, kept, movedPath, within } from "../base/path-style.js"
import { sameFolder } from "../base/real-folders.js"
import { cloudGiven } from "../contracts/cloud-folder.js"
import type { ThreadStore } from "../threads/index.js"
import { bundledCheckpoint, createMoveWorktree, initialCheckout, prepareProjectCheckpoints, ProjectMissingError, verifyMoveCheckpoint, type BeforeReplacement, type CreatedCheckout } from "../workspaces/index.js"
import { onBranchHere, type CloudMovesOptions, type MovePlanSchema } from "./cloud-moves.js"
import { thereOf, type CloudPlace } from "./cloud-place.js"

/**
 * The checkout of a Thread the account continued while this device was off (`CloudMoves.joinContinue`). This device
 * sent nothing itself, so what a move of its own would have written down is worked out as it joins: every repository
 * the Thread works in here, which of them the cloud took, and the checkout each began from there. The follow and the
 * way back read the plan as any move's from then.
 *
 * A continue goes on from the checkpoints this device last left with the account, in the order of the repositories'
 * folders; one that had none goes on from a clone of the first repository alone. The account says which (`applied`,
 * `start`) once the machine has it.
 */

type Plan = z.infer<typeof MovePlanSchema>
type Options = Pick<CloudMovesOptions, "git" | "checkout" | "session" | "planned" | "repositoryOf">
/** Reads one of the cloud Thread's checkpoints into `file`; `scratch`, a folder for the bundles while they're read. */
type Reading = { scratch: string; read(sha256: string, file: string): Promise<void> }

/** One repository of the Thread's: its folder here, and the checkout that folder is a worktree of (or itself). */
export const ContinuedMemberSchema = z.lazy(() => z.object({ path: z.string(), root: z.string() }))
type Member = z.infer<typeof ContinuedMemberSchema>

/** A Thread in the main checkout has no worktree until it comes back: the branch it'll have, and the folder it left. */
export const ContinuedHomeSchema = z.lazy(() => z.object({ branch: z.string(), from: z.string() }))
type Home = z.infer<typeof ContinuedHomeSchema>

export type ContinuedPlace = CloudPlace & { members: Member[]; home?: Home }

/** The hash of a checkpoint that's a commit of this repository alone, as it was checked out: no bundle holds one. */
const UNSENT = "0".repeat(64)
export const bundled = (checkpoint: MoveCheckpoint) => checkpoint.sha256 !== UNSENT

const unnamed = () => new Error(localWords("This Mac can't find the Thread's project folder. If it's on another disk, connect it, then bring the Thread back again."))

const byPath = (left: Member, right: Member) => left.path.localeCompare(right.path)

/**
 * The Thread's repositories here, for a continue the account made at `there`: its own worktrees; or, for a Thread in
 * the main checkout, the ones its own branch would have. The machine holds them at the same paths, unless this device
 * gave it others (`cloudRootOf`) or would name the branch otherwise by now.
 */
export async function continuedPlace(options: Options, conversationId: string, there: string): Promise<ContinuedPlace> {
  const own = options.checkout(conversationId)
  if (own?.worktrees.length) {
    const members = own.worktrees.map(({ path, repoRoot }) => ({ path, root: repoRoot ?? path })).sort(byPath)
    return { ...placeAt(members[0]!.path, members.length > 1 ? own.path : undefined, there), members }
  }
  const cwd = options.session(conversationId)?.cwd
  // A worktree the Thread was started in rather than given: it goes on where it is.
  if (!cloudGiven(there) && cwd && existsSync(there) && (sameFolder(there, cwd) || within(there, cwd))) return { folder: there, members: [{ path: there, root: there }] }
  const planned = await plannedPlace(options, conversationId, there)
  if (planned) return planned
  if (cloudGiven(there)) throw unnamed()
  return { folder: there, members: [{ path: there, root: there }] }
}

/** Where a Thread in the main checkout would have its own branch now, for a machine that holds it at `there`. */
async function plannedPlace(options: Options, conversationId: string, there: string): Promise<ContinuedPlace | undefined> {
  const planned = await options.planned?.(conversationId)
  if (!planned) return undefined
  const members = planned.repositories.map(({ root, folder }) => ({ path: folder, root }))
  if (!members.length) members.push({ path: planned.folder, root: planned.repository })
  return { ...placeAt(planned.folder, planned.project, there), members, home: { branch: planned.branch, from: planned.projectFrom ?? members[0]!.root } }
}

/** `folder` here, held at `there` on the machine: the first repository's, at its place in the project if there's one. */
function placeAt(folder: string, project: string | undefined, there: string): CloudPlace {
  if (there === folder) return { folder, ...project !== undefined && { project } }
  if (project === undefined) return { folder, cloudRoot: there }
  const inside = `/${insideOf(kept(project), kept(folder))}`
  if (!there.endsWith(inside)) throw new Error("The cloud continued it in another folder than this project has.")
  return { folder, project, cloudRoot: there.slice(0, -inside.length) }
}

/** Writes `place` into a joined continue's plan. */
export function putPlace(plan: Plan, { members, home, folder, project, cloudRoot }: ContinuedPlace): void {
  // While both held it at one path a Session's folder was named once: it's the machine's, and here at the same place in this one.
  if (plan.cloudRoot === undefined && cloudRoot !== undefined)
    for (const session of plan.sessions) {
      if (session.cwd === undefined || session.cwdThere !== undefined) continue
      session.cwdThere = session.cwd
      session.cwd = within(cloudRoot, session.cwd) ? movedPath(cloudRoot, project ?? folder, session.cwd) : undefined
    }
  Object.assign(plan, { folder, project, cloudRoot })
  if (!plan.continued) return
  Object.assign(plan.continued, { members, home })
  if (home) plan.branch = home.branch
}

/**
 * What the cloud began each repository from, once the account says (`state`): the plan's checkpoints, its other
 * repositories, and those the cloud never had (`apart`), which stay as they are here. Each checkpoint is read from its
 * bundle, which the account keeps while the continue names it. `project`: the folder the person says the project is in
 * now, for one that moved.
 */
export async function settleContinued(plan: Plan, state: ContinueState | undefined, options: Options & Reading, project?: string): Promise<void> {
  const { git } = options
  const joined = plan.continued
  const members = joined?.members
  if (!joined || !members?.length) return
  const applied = state?.applied ?? []
  if (applied.length > members.length) throw new Error("The cloud continued more repositories than this Thread works in here. Bring back the ones its project had.")
  const repositories = new Map<string, string>()
  const repository = async (member: Member) => {
    const known = repositories.get(member.path)
    if (known) return known
    // The folder chosen is the repository's, or the one around a project's.
    const moved = project === undefined ? undefined : members.length === 1 ? project : plan.project && join(project, relative(plan.project, member.path))
    for (const folder of [member.path, member.root, moved])
      if (folder !== undefined && await readable(git, folder)) {
        if (folder === moved) member.root = moved
        repositories.set(member.path, folder)
        return folder
      }
    const missing = joined.home?.from ?? member.root
    throw new ProjectMissingError(localWords(`Its project, ${missing}, isn't on this Mac anymore: it was moved or deleted. It goes on in the cloud.`), { folder: member.path, project: missing })
  }
  const checkpoints: MoveCheckpoint[] = []
  const scratch = await mkdtemp(join(options.scratch, `${plan.move}-began-`))
  try {
    for (const [at, sha256] of applied.entries()) {
      const member = members[at]!
      const folder = await repository(member)
      const file = join(scratch, `${sha256}.bundle`)
      await options.read(sha256, file)
      const branch = joined.home ? joined.home.branch : await branchOf(git, member.path)
      checkpoints.push({ ...await bundledCheckpoint(git, folder, file, sha256), ...branch && { branch } })
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
  const start = checkpoints[0] ?? state?.start ?? plan.checkpoint
  // Neither said (its machine's answer was lost): the cloud may have any of them, and the way back asks its carry.
  const taken = applied.length || (start ? 1 : members.length)
  const others: Plan["others"] = []
  for (const [at, member] of members.slice(1, taken).entries())
    others.push({ path: member.path, url: (await options.repositoryOf(await repository(member))).url, ...checkpoints[at + 1] && { checkpoint: checkpoints[at + 1] } })
  if (start) plan.checkpoint = start
  plan.others = others
  // Every machine a continue goes to takes a carry: they came later than carries did.
  plan.takesCarry = true
  joined.apart = members.slice(taken).map(({ path }) => path)
  // Asked again while its machine may still say.
  if (start || state?.phase === "continued") joined.whole = true
}

const readable = (git: Git, folder: string) => git.succeeds(folder, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).catch(() => false)

const branchOf = async (git: Git, folder: string) => (await git.output(folder, ["symbolic-ref", "--short", "--quiet", "HEAD"]).catch(() => "")) || undefined

/**
 * Where a Thread in the main checkout comes back to: the worktree planned as it was joined, while nothing took its
 * folder or its branch, else the one its branch would have now.
 */
async function rehome(plan: Plan, home: Home, members: readonly Member[], options: Options): Promise<void> {
  const taken = existsSync(plan.project ?? plan.folder) || (await Promise.all(members.map(({ root }) => options.git.succeeds(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${home.branch}`])))).some(Boolean)
  if (!taken) return
  const place = await plannedPlace(options, plan.asked, thereOf(plan, plan.folder))
  if (!place?.home || place.members.length !== members.length) throw unnamed()
  const paths = new Map(members.map(({ path }, at) => [path, place.members[at]!.path]))
  putPlace(plan, { ...place, home: { ...place.home, from: home.from } })
  plan.others = plan.others.map((other) => ({ ...other, path: paths.get(other.path) ?? other.path }))
  if (plan.continued) plan.continued.apart = plan.continued.apart?.map((path) => paths.get(path) ?? path)
}

/**
 * The worktree of a Thread that was in the main checkout as the account continued it, made as it comes back: each
 * repository on the Thread's branch, reading as the cloud began it, so the way back finds nothing of the person's in it
 * and lays the cloud's work there. The main checkout stays as it is. Kept as the Thread's once whole; one that couldn't
 * be made whole is taken away again, unless something changed in it. Undefined when there's none to make.
 */
export async function makeHome(plan: Plan, options: Options & Reading & { threads: Pick<ThreadStore, "worktrees" | "attachWorktree">; write(plan: Plan): Promise<void> }): Promise<Plan | undefined> {
  const { git, threads } = options
  const joined = plan.continued
  if (!joined?.home || !joined.members?.length || threads.worktrees().some(({ thread }) => thread === plan.thread)) return undefined
  const { members } = joined
  const scratch = await mkdtemp(join(options.scratch, `${plan.move}-home-`))
  /** The worktrees made so far, each with what Mako last left in it. */
  const made: Array<{ member: Member; created: CreatedCheckout; as: BeforeReplacement["checkpoint"] }> = []
  let project: string | undefined
  try {
    // Every checkpoint comes down before anything is made.
    const bundles: Array<string | undefined> = []
    for (const [at, member] of members.entries()) {
      const began = beganFrom(plan, at, member)
      bundles.push(began && bundled(began) ? join(scratch, `${at}.bundle`) : undefined)
      if (began && bundled(began)) await options.read(began.sha256, join(scratch, `${at}.bundle`))
    }
    const { branch: there } = joined.home
    await rehome(plan, joined.home, members, options)
    const { branch } = joined.home
    if (plan.project !== undefined) {
      await mkdir(dirname(plan.project), { recursive: true, mode: 0o700 })
      await mkdir(plan.project, { mode: 0o700 })
      project = plan.project
    }
    const repositories = []
    for (const [at, member] of joined.members.entries()) {
      const { path, root } = member
      const created = await createMoveWorktree(git, root, path)
      const worktree = { member, created, as: initialCheckout(created).checkpoint }
      made.push(worktree)
      // Its branch first: a name Git refuses is refused before any file is laid.
      await git.output(path, ["checkout", "--quiet", "-b", branch])
      worktree.as = { ...worktree.as, branch }
      const other = at === 0 ? undefined : plan.others.find((each) => each.path === path)
      const began = beganFrom(plan, at, member)
      const file = bundles[at]
      if (began && file) {
        const checkpoint = onBranchHere(began, plan, other)
        const before = { created, checkpoint: worktree.as, repoRoot: root, origin: other?.url ?? plan.repository.url }
        for (const lay of (await prepareProjectCheckpoints(git, [{ path, file, checkpoint, before }])).values()) await lay()
        worktree.as = checkpoint
      } else {
        // The account can't say what this one began from. What's here now is Mako's own, all of it that commit's, so the
        // way back weighs it from there.
        const unsaid = at === 0 ? plan : other
        if (unsaid) unsaid.checkpoint = { version: 1, sha256: UNSENT, bytes: 1, ...worktree.as, branch: began?.branch ?? there }
      }
      repositories.push({ path, repoRoot: root, base: worktree.as.head })
    }
    // The project's own folder is around its first repository's, as its worktree's is.
    const [first] = joined.members
    const root = project === undefined ? first!.root : first!.root.slice(0, -`/${insideOf(kept(project), kept(first!.path))}`.length)
    // Named before it's kept: a host that stops between the two makes another beside this one.
    joined.whole = true
    await options.write(plan)
    threads.attachWorktree({ path: project ?? plan.folder, thread: plan.thread, repoRoot: root, project: root, branch, base: repositories[0]!.base }, project === undefined ? [] : repositories)
  } catch (error) {
    for (const { member: { path, root }, created, as } of made.reverse())
      await verifyMoveCheckpoint(git, path, as, created, { discard: true })
        .then(() => git.output(root, ["worktree", "remove", "--force", path]))
        .then(() => as.branch && git.output(root, ["branch", "--quiet", "-D", as.branch]))
        .catch((kept: Error) => hostWarn("returns", "a worktree that couldn't be made whole is kept, since something changed in it", { move: plan.move, folder: path, error: kept.message }))
    if (project !== undefined) await rmdir(project).catch(() => undefined)
    throw error
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
  hostLog("returns", "a Thread continued from the main checkout has its worktree here to come back to", { move: plan.move, folder: project ?? plan.folder, repositories: members.length })
  return plan
}

/** What the plan says the cloud began a member from: the first repository's checkpoint, or the other's. */
const beganFrom = (plan: Plan, at: number, { path }: Member) => (at === 0 ? plan : plan.others.find((each) => each.path === path))?.checkpoint
