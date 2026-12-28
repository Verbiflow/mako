import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises"
import { dirname, join, relative } from "node:path"
import { z } from "zod"
import type { Git } from "@mako/git"
import { localWords } from "@mako/protocol/computer-words"
import type { ContinueState } from "@mako/protocol/continues"
import type { MoveCheckpoint } from "@mako/protocol/moves"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { away, present } from "../base/present.js"
import { insideOf, kept, movedPath, within } from "../base/path-style.js"
import { sameFolder, withinFolder } from "../base/real-folders.js"
import { cloudGiven } from "../contracts/cloud-folder.js"
import { decodeRuntimeValue, type EncodedValue } from "../contracts/runtime-value.js"
import type { ThreadStore } from "../threads/index.js"
import { CloudAccountError } from "../usage/index.js"
import { bundledCheckpoint, createMoveWorktree, discardWorktree, initialCheckout, markedWorktrees, prepareProjectCheckpoints, ProjectMissingError, verifyMoveCheckpoint, verifyOnlyFrom, type BeforeReplacement, type CreatedCheckout } from "../workspaces/index.js"
import { onBranchHere, type CloudMovesOptions, type MovePlanSchema } from "./cloud-moves.js"
import { placesHere, thereOf, type CloudPlace } from "./cloud-place.js"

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

/**
 * A Thread in the main checkout has no worktree until it comes back: the branch it'll have, and the folder it left.
 * `there`: the branch the machine has it on, which something here may have taken since, so it comes back to another.
 * `making`: its worktrees while they're made, written before the first is, so one a stopped host left is found again:
 * their folders, a project's own first, and their branch. `bases`, once every one of them is whole: each one's commit.
 * `aside`, the folders each was moved into to be taken away. `busy`: the branches Mako gave those that couldn't be looked
 * at then, since something else held them: each still has its mark, and is taken away once it can be.
 */
export const ContinuedHomeSchema = z.lazy(() => z.object({
  branch: z.string(),
  from: z.string(),
  there: z.string().optional(),
  making: z.object({ project: z.string().optional(), folders: z.array(z.string()), branch: z.string(), bases: z.array(z.string()).optional(), aside: z.array(z.string()).optional() }).optional(),
  busy: z.array(z.string()).optional(),
}))
type Home = z.infer<typeof ContinuedHomeSchema>

/**
 * What the going-away note this continue came from carried of the Thread, as this device recorded it when it left
 * (`CloudReadiness.gave`): each checkpoint in the note's order, and the repository here it's of, where that's still
 * known. `project`, `from` and `branch`: the worktree the Thread would have had, and the folder it worked in.
 */
export const ContinuedGaveSchema = z.lazy(() => z.object({
  project: z.string().optional(),
  from: z.string().optional(),
  branch: z.string().optional(),
  repositories: z.array(z.object({ sha256: z.string(), path: z.string().optional(), root: z.string().optional(), url: z.string().optional() })).min(1),
}))
export type ContinuedGave = z.infer<typeof ContinuedGaveSchema>

/** The repositories the cloud's machine has, as its answer to a follow (`mako:move-follow`) names them. */
const HeldAnswerSchema = z.lazy(() => z.object({ repositories: z.array(z.object({ path: z.string() })), all: z.literal(true).optional() }))

/** A machine that can send back, or name, only the first of its project's repositories; its next start is on a newer Mako. */
export const onlyFirst = () =>
  new Error("The cloud's machine started this Thread with an older Mako, which can send back only the first of its project's repositories. The Thread goes on there, with all of them. Bring it back once the machine has started again.")

/**
 * The repositories the cloud's machine has, by their folders there, by its answer to a follow. `may`: how many it may
 * have. One that names fewer must say those are `all`: an older machine names the first whatever it has, and what's in
 * the others would go with the machine as the return ends it.
 */
export function heldThere(answer: EncodedValue, may: number): string[] {
  const { repositories, all } = HeldAnswerSchema.parse(decodeRuntimeValue(answer))
  if (!all && repositories.length < may) throw onlyFirst()
  return repositories.map(({ path }) => path)
}

export type ContinuedPlace = CloudPlace & { members: Member[]; home?: Home }

/** The hash of a checkpoint that's a commit of this repository alone, as it was checked out: no bundle holds one. */
export const UNSENT = "0".repeat(64)
export const bundled = (checkpoint: MoveCheckpoint) => checkpoint.sha256 !== UNSENT

const byPath = (left: Member, right: Member) => left.path.localeCompare(right.path)

/** The project isn't here now: said with where it was, so the person can connect its disk or choose where it is. */
function gone(folder: string, project?: string): ProjectMissingError {
  const reason = project === undefined
    ? localWords("This Mac can't find the Thread's project folder. If it's on another disk, connect it, then bring the Thread back again.")
    : localWords(`Its project, ${project}, isn't on this Mac now. If it's on another disk, connect it; if it moved, choose the folder it's in. It goes on in the cloud.`)
  return new ProjectMissingError(reason, { folder, ...project !== undefined && { project } })
}

/** A project that's here without a repository the cloud has of it, which nothing but that repository can take back. */
export const withoutOne = (repository: string, project: string) =>
  new Error(localWords(`The cloud has work in ${repository}, which isn't in ${project} on this Mac now. Put it back there, then bring the Thread back again.`))

/** What a place is worked out from: the Thread, its first repository's folder on the machine, and what's known of it here. */
type Asking = {
  conversationId: string
  there: string
  /** The first repository, as the account names it. */
  url: string
  gave?: ContinuedGave
  /** The folder it left, once known, whatever that's called now. */
  from?: string
  /** The folder the person says its project is in now. */
  project?: string
}

export const askingOf = (plan: Plan, project?: string): Asking => ({
  conversationId: plan.asked, there: thereOf(plan, plan.folder), url: plan.repository.url, gave: plan.continued?.gave, from: plan.continued?.home?.from, project,
})

/**
 * The Thread's repositories here as they are now, the one the machine is made for first, for a continue the account made
 * at `there`: its own worktrees; or, for a Thread in the main checkout, the ones its own branch would have. The machine
 * holds them at the same paths, unless this device gave it others (`cloudRootOf`) or would name the branch otherwise by
 * now. Throws `ProjectMissingError` while its project isn't here.
 */
export async function continuedPlace(options: Options, asking: Asking): Promise<ContinuedPlace> {
  const { conversationId, there } = asking
  const own = options.checkout(conversationId)
  if (own?.worktrees.length) {
    const members = own.worktrees.map(({ path, repoRoot }) => ({ path, root: repoRoot ?? path })).sort(byPath)
    return placeAt(members, members.length > 1 ? own.path : undefined, asking)
  }
  const cwd = options.session(conversationId)?.cwd
  // A worktree the Thread was started in rather than given: it goes on where it is.
  if (!cloudGiven(there) && cwd && existsSync(there) && (sameFolder(there, cwd) || within(there, cwd))) return { folder: there, members: [{ path: there, root: there }] }
  const planned = await plannedPlace(options, asking)
  if (planned) return planned
  if (cloudGiven(there) || asking.from !== undefined) throw gone(there, asking.from)
  // Nor is it the folder the machine has: the Thread worked in a project that isn't here, on another disk perhaps.
  if (options.planned && cwd && !existsSync(cwd) && !within(there, cwd)) throw gone(there, cwd)
  return { folder: there, members: [{ path: there, root: there }] }
}

/** Where a Thread in the main checkout would have its own branch now, for a machine that holds it at `there`. */
async function plannedPlace(options: Options, asking: Asking): Promise<ContinuedPlace | undefined> {
  const { conversationId, gave, project } = asking
  const planned = await options.planned?.(conversationId, project)
  if (!planned) {
    if (project !== undefined) throw notItsProject(asking, project)
    return recordedPlace(asking)
  }
  const members = planned.repositories.map(({ root, folder }) => ({ path: folder, root }))
  if (!members.length) members.push({ path: planned.folder, root: planned.repository })
  const now = planned.projectFrom ?? members[0]!.root
  const from = asking.from ?? (project === undefined ? now : gave?.from ?? gave?.repositories[0]?.root ?? options.session(conversationId)?.cwd ?? now)
  const place = placeAt(members, planned.project, asking, now)
  if (project !== undefined && !await isClone(options, place.members[0]!.root, asking.url)) throw notItsProject(asking, project)
  return { ...place, home: { branch: planned.branch, from } }
}

const isClone = async (options: Options, root: string, url: string) =>
  (await options.repositoryOf(root).then((repository) => repository.url, () => undefined))?.toLowerCase() === url.toLowerCase()

const notItsProject = ({ there, from, url }: Asking, project: string) =>
  new ProjectMissingError(`${project} isn't the project of ${repositoryName(url)} this Thread works in. Choose the folder its project is in now.`, { folder: there, ...from !== undefined && { project: from } })

const repositoryName = (url: string) => url.replace(/^https:\/\/(github\.com\/)?/, "")

/** The place as it stood when this device left, by its own record of the note, for a project nothing can be read of now. */
function recordedPlace(asking: Asking): ContinuedPlace | undefined {
  const { gave } = asking
  const members: Member[] = []
  for (const { path, root } of gave?.repositories ?? []) if (path !== undefined && root !== undefined) members.push({ path, root })
  if (!gave?.branch || !members.length || members.length !== gave.repositories.length) return undefined
  return { ...placeAt(members, gave.project, asking), home: { branch: gave.branch, from: asking.from ?? gave.from ?? members[0]!.root } }
}

/** `members` in `project` here, for a machine that holds the first of them at `there`; that one is found and put first. */
function placeAt(members: Member[], project: string | undefined, { there, gave, url }: Asking, now = project): CloudPlace & { members: Member[] } {
  const inside = (path: string) => project === undefined ? "" : `/${insideOf(kept(project), kept(path))}`
  const root = gave?.repositories[0]?.root
  const at = (path: string) => there === path || project === undefined || there.endsWith(inside(path))
  const first = members.find((member) => root !== undefined && sameFolder(member.root, root) && at(member.path))
    ?? members.find(({ path }) => path === there)
    ?? members.filter(({ path }) => at(path)).sort((left, right) => right.path.length - left.path.length)[0]
  if (!first) throw withoutOne(repositoryName(url), now ?? there)
  const folder = first.path
  const cloudRoot = there === folder ? undefined : project === undefined ? there : there.slice(0, -inside(folder).length)
  return { folder, ...project !== undefined && { project }, ...cloudRoot !== undefined && { cloudRoot }, members: [first, ...members.filter((member) => member !== first)] }
}

/** Writes `place` into a joined continue's plan. */
export function putPlace(plan: Plan, { members, home, folder, project, cloudRoot }: ContinuedPlace): void {
  // A Session's folder was named as the machine's while both were one path: it's at the same place in this one here.
  if (plan.cloudRoot === undefined && cloudRoot !== undefined)
    for (const session of plan.sessions)
      if (session.cwd !== undefined && session.cwdThere === undefined) {
        session.cwdThere = session.cwd
        session.cwd = within(cloudRoot, session.cwd) ? movedPath(cloudRoot, project ?? folder, session.cwd) : undefined
      }
  Object.assign(plan, { folder, project, cloudRoot })
  if (!plan.continued) return
  const { home: was, gave } = plan.continued
  const there = gave?.branch ?? was?.there ?? was?.branch ?? home?.branch
  Object.assign(plan.continued, { members, home: home && { ...home, ...there !== undefined && { there }, ...was?.making && { making: was.making }, ...was?.busy && { busy: was.busy } } })
  if (home) plan.branch = home.branch
}

/**
 * What the cloud began each repository from, once the account says (`state`): the plan's checkpoints, its other
 * repositories, and those the cloud never had (`apart`), which stay as they are here. Each checkpoint is matched to its
 * repository by this device's record of what it gave, else by what the bundle builds on, never by its place in a list
 * that a repository added or removed since has shifted. Each is read from its bundle, which the account keeps while the
 * continue names it. `project`: the folder the person says the project is in now, for one that moved.
 */
export async function settleContinued(plan: Plan, state: ContinueState | undefined, options: Options & Reading, project?: string): Promise<void> {
  const { git } = options
  const joined = plan.continued
  const members = joined?.members
  if (!joined || !members?.length) return
  const { home, gave } = joined
  const repositories = new Map<string, string>()
  /** A folder Git reads the member's repository in. A Thread's own worktree reads only while its repository is where it was. */
  const repository = async (member: Member) => {
    const known = repositories.get(member.path)
    if (known) return known
    const moved = home || project === undefined ? undefined : members.length === 1 ? project : plan.project && join(project, relative(plan.project, member.path))
    for (const folder of home ? [member.root] : [member.path, member.root, moved])
      if (folder !== undefined && await readable(git, folder)) {
        if (folder === moved) member.root = moved
        repositories.set(member.path, folder)
        return folder
      }
    if (home && existsSync(home.from)) throw withoutOne(member.root, home.from)
    throw gone(member.path, home?.from ?? member.root)
  }
  const scratch = await mkdtemp(join(options.scratch, `${plan.move}-began-`))
  const checkpoints = new Map<Member, MoveCheckpoint>()
  /** Each checkpoint's repository, in their order. */
  const began = async (hashes: readonly string[]) => {
    for (const [at, sha256] of hashes.entries()) {
      const file = join(scratch, `${sha256}.bundle`)
      await options.read(sha256, file)
      const free = members.filter((member) => !checkpoints.has(member))
      const member = at === 0 ? members[0]! : recordedMember(plan, sha256, free) ?? await bundleMember(git, file, free, repository)
      if (!member) throw withoutOne("another repository of this project", home?.from ?? plan.project ?? members[0]!.root)
      const folder = await repository(member)
      const branch = home ? home.there ?? home.branch : await branchOf(git, member.path)
      checkpoints.set(member, { ...await bundledCheckpoint(git, folder, file, sha256), ...branch && { branch } })
    }
  }
  try {
    if (state?.applied?.length) await began(state.applied)
    // The machine has the Thread but its answer was lost, so the account can't say what it began from. A machine that was
    // handed checkpoints either applies every one or takes nothing, so it began from what the note carried.
    else if (state?.phase === "continued" && !state.start && gave) await began(gave.repositories.map(({ sha256 }) => sha256)).catch((error: Error) => {
      if (!(error instanceof CloudAccountError) || error.status !== 404) throw error
      // The account keeps none of it any more: what each began from stays unknown (`planReturnMerge`).
      checkpoints.clear()
      hostWarn("returns", "the account no longer keeps what a continue began from", { move: plan.move })
    })
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
  // One a worktree was made from for want of better (`makeHome`) says nothing of what the cloud has.
  const start = checkpoints.get(members[0]!) ?? state?.start ?? (plan.checkpoint && bundled(plan.checkpoint) ? plan.checkpoint : undefined)
  // Neither said nor recorded: the cloud may have any of them, and the way back asks its carry.
  const taken = checkpoints.size ? [...checkpoints.keys()] : start ? members.slice(0, 1) : members
  const others: Plan["others"] = []
  for (const member of taken.slice(1)) {
    const checkpoint = checkpoints.get(member)
    others.push({ path: member.path, url: (await options.repositoryOf(await repository(member))).url, ...checkpoint && { checkpoint } })
  }
  if (start) plan.checkpoint = start
  plan.others = others
  // Every machine a continue goes to takes a carry: they came later than carries did.
  plan.takesCarry = true
  joined.members = [...taken, ...members.filter((member) => !taken.includes(member))]
  joined.apart = members.filter((member) => !taken.includes(member)).map(({ path }) => path)
  // Asked again while it isn't known: what it works in here may change before it comes back.
  if (start) joined.whole = true
}

/** The repository this device recorded giving `sha256` of; throws when it recorded one that's not among `free` now. */
function recordedMember(plan: Plan, sha256: string, free: readonly Member[]): Member | undefined {
  const gave = plan.continued?.gave
  const recorded = gave?.repositories.find((each) => each.sha256 === sha256)
  if (!recorded?.root) return undefined
  const { root, path } = recorded
  const inside = gave?.project !== undefined && path !== undefined ? insideOf(kept(gave.project), kept(path)) : undefined
  // The project may have been renamed since: the repository is then at the same place in it.
  const member = free.find((each) => sameFolder(each.root, root))
    ?? free.find((each) => inside !== undefined && plan.project !== undefined && insideOf(kept(plan.project), kept(each.path)) === inside)
  if (!member) throw withoutOne(root, plan.continued?.home?.from ?? dirname(root))
  return member
}

/** The repository of `free` a bundle is of: one that has the commit it was made on, else one that has all it builds on. */
async function bundleMember(git: Git, file: string, free: readonly Member[], repository: (member: Member) => Promise<string>): Promise<Member | undefined> {
  const reads = new Map<Member, string>()
  for (const member of free) await repository(member).then((folder) => reads.set(member, folder), () => undefined)
  const [any] = reads.values()
  if (any === undefined) return undefined
  const heads = (await git.output(any, ["bundle", "list-heads", file])).split("\n").map((line) => line.split(" ")[0] ?? "").filter(Boolean)
  for (const [member, folder] of reads)
    for (const head of heads) if (await git.succeeds(folder, ["cat-file", "-e", `${head}^{commit}`])) return member
  for (const [member, folder] of reads) if (await git.succeeds(folder, ["bundle", "verify", "--quiet", file])) return member
  return undefined
}

const readable = (git: Git, folder: string) => git.succeeds(folder, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).catch(() => false)

const branchOf = async (git: Git, folder: string) => (await git.output(folder, ["symbolic-ref", "--short", "--quiet", "HEAD"]).catch(() => "")) || undefined

type Making = Options & Reading & {
  threads: Pick<ThreadStore, "worktrees" | "attachWorktree">
  write(plan: Plan): Promise<void>
  /** The repositories the cloud's machine has, by their folders there. */
  holds(plan: Plan): Promise<string[]>
}

/**
 * Where a Thread in the main checkout comes back to, as its project is now: a worktree of a name nothing has taken, in
 * the folder its project is in, with whatever repositories that holds. Each one the cloud has must be there.
 */
async function rehome(plan: Plan, options: Options, project?: string): Promise<void> {
  const joined = plan.continued
  if (!joined?.home) return
  const { from } = joined.home
  const place = await continuedPlace(options, askingOf(plan, project))
  const inside = (around: string | undefined, path: string) => around === undefined ? "" : insideOf(kept(around), kept(path))
  const before = plan.project
  const paths = new Map<string, string>()
  const given: Member[] = []
  for (const path of [plan.folder, ...plan.others.map((other) => other.path)]) {
    const root = joined.members?.find((member) => member.path === path)?.root
    const now = place.members.find((member) => inside(place.project, member.path) === inside(before, path))
    if (!now || !await readable(options.git, now.root)) throw existsSync(from) && root !== undefined ? withoutOne(root, from) : gone(path, from)
    given.push(now)
    paths.set(path, now.path)
  }
  putPlace(plan, place)
  plan.others = plan.others.map((other) => ({ ...other, path: paths.get(other.path) ?? other.path }))
  const apart = place.members.filter((member) => !given.includes(member))
  joined.members = [...given, ...apart]
  joined.apart = apart.map(({ path }) => path)
}

/**
 * Nothing says what the cloud began from, so its machine says which repositories it has (`held`): those come back, and any
 * other stays as it is here. Asked before anything is made, so one that's missing here can still be put back.
 */
function takeHeld(plan: Plan, held: readonly string[]): void {
  const joined = plan.continued
  if (!joined?.home || !joined.members) return
  const { from } = joined.home
  const members = joined.members
  const here = placesHere(plan, members.map(({ path }) => path))
  const taken = members.slice(0, 1)
  for (const path of held) {
    const member = members.find((each) => each.path === here.get(path))
    if (!member) throw withoutOne(join(from, insideOf(plan.cloudRoot ?? plan.project ?? plan.folder, path)), from)
    if (!taken.includes(member)) taken.push(member)
  }
  const apart = members.filter((member) => !taken.includes(member))
  plan.others = plan.others.filter((other) => taken.some(({ path }) => path === other.path))
  joined.members = [...taken, ...apart]
  joined.apart = apart.map(({ path }) => path)
}

/** The words Git keeps a worktree locked under while it's being made for this return, which name it as this move's. */
const markOf = (plan: Plan) => `Mako is making this for a Thread coming back (${plan.move})`

/**
 * The worktree of a Thread that was in the main checkout as the account continued it, made as it comes back: each
 * repository on the Thread's branch, reading as the cloud began it, so the way back finds nothing of the person's in it
 * and lays the cloud's work there. The main checkout stays as it is. Kept as the Thread's once whole; what couldn't be
 * made whole is taken away again, unless something changed in it. Undefined when there's none to make.
 */
export async function makeHome(plan: Plan, options: Making, project?: string): Promise<Plan | undefined> {
  const { git, threads } = options
  const joined = plan.continued
  if (!joined?.home || !joined.members?.length) return undefined
  const known = () => threads.worktrees().some(({ thread }) => thread === plan.thread)
  await finishHome(plan, options)
  if (known()) return plan
  await rehome(plan, options, project)
  if (joined.home.making) {
    // Left in a project that has moved since: found now that where it is was said.
    await finishHome(plan, options)
    if (known()) return plan
    await rehome(plan, options, project)
  }
  if (!(plan.checkpoint && bundled(plan.checkpoint))) takeHeld(plan, await options.holds(plan))
  const members = joined.members
  const { branch, there = branch } = joined.home
  const scratch = await mkdtemp(join(options.scratch, `${plan.move}-home-`))
  /** The worktrees made so far, each with what Mako last left in it. */
  const made = new Map<string, { created: CreatedCheckout; as: BeforeReplacement["checkpoint"] }>()
  try {
    // Every checkpoint comes down before anything is made.
    const bundles: Array<string | undefined> = []
    for (const [at, member] of members.entries()) {
      const began = beganFrom(plan, at, member)
      bundles.push(began && bundled(began) ? join(scratch, `${at}.bundle`) : undefined)
      if (began && bundled(began)) await options.read(began.sha256, join(scratch, `${at}.bundle`))
    }
    // Said before it's done: a host that stops from here on finds what it left (`finishHome`).
    joined.home.making = { ...plan.project !== undefined && { project: plan.project }, folders: members.map(({ path }) => path), branch }
    await options.write(plan)
    if (plan.project !== undefined) {
      await mkdir(dirname(plan.project), { recursive: true, mode: 0o700 })
      await mkdir(plan.project, { mode: 0o700 })
    }
    const bases: string[] = []
    for (const [at, member] of members.entries()) {
      const { path, root } = member
      const created = await createMoveWorktree(git, root, path, { mark: markOf(plan) })
      const worktree = { created, as: initialCheckout(created).checkpoint }
      made.set(path, worktree)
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
      bases.push(worktree.as.head)
    }
    joined.whole = true
    joined.home.making.bases = bases
    await options.write(plan)
  } catch (error) {
    // What can't be taken away now is still written down (`making`), for the next try.
    const kept = await clearHome(plan, options, made).catch((left: Error) => {
      hostWarn("returns", "a worktree that couldn't be made whole isn't taken away yet; the way back tries again", { move: plan.move, error: left.message })
      return []
    })
    if (!kept.length) throw error
    throw new Error(`${errorMessage({ error })} Files changed meanwhile are kept in ${kept.join(", ")}.`, { cause: error })
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
  await finishHome(plan, options)
  hostLog("returns", "a Thread continued from the main checkout has its worktree here to come back to", { move: plan.move, folder: plan.project ?? plan.folder, repositories: members.length })
  return plan
}

/**
 * Ends the making of a Thread's worktree wherever it was left (`making`), by this host or one that stopped: whole, it's
 * kept as the Thread's, with anything written in it since; otherwise what was made of it is taken away again. Called as
 * the host starts and before each try, so nothing of a try that was cut short stays behind.
 */
export async function finishHome(plan: Plan, options: Omit<Making, "read" | "scratch" | "holds">): Promise<void> {
  const { git, threads } = options
  const joined = plan.continued
  const making = joined?.home?.making
  if (joined?.home?.busy && !making) await clearBusy(plan, options)
  if (!joined?.home || !making) return
  const members = joined.members ?? []
  const known = () => threads.worktrees().some(({ thread }) => thread === plan.thread)
  const { bases } = making
  // One in a project that isn't here now is found once it is.
  if (!known() && !(await Promise.all(members.map(({ root }) => readable(git, root)))).every(Boolean)) return
  if (!known() && bases) {
    const marked = await marksOf(plan, git)
    if (members.every(({ path }) => marked.some((each) => sameFolder(each.path, path)))) {
      const [first] = members
      const { project } = making
      const root = projectRoot(first!, project)
      threads.attachWorktree({ path: project ?? plan.folder, thread: plan.thread, repoRoot: root, project: root, branch: making.branch, base: bases[0]! },
        project === undefined ? [] : members.map(({ path, root: repoRoot }, at) => ({ path, repoRoot, base: bases[at]! })))
    }
  }
  if (!known()) {
    await clearHome(plan, options)
    return
  }
  for (const { path, root } of await marksOf(plan, git)) if (members.some((member) => sameFolder(member.path, path))) await git.output(root, ["worktree", "unlock", path])
  delete joined.home.making
  await options.write(plan)
}

/** Mako's own folder of worktrees, around each project's, by the folder of one of its worktrees or projects of them. */
const worktreesAround = (folder: string) => dirname(dirname(folder))

/** The project's own folder, around its first repository's as `project`, its worktrees' folder, is around that one's. */
const projectRoot = ({ path, root }: Member, project: string | undefined) =>
  project === undefined ? root : root.slice(0, -`/${insideOf(kept(project), kept(path))}`.length)

/** Where a joined continue's project was as its Thread left: the folder it worked in, or the one its worktrees were of. */
export function projectBefore({ continued, project }: Plan): string | undefined {
  const [first] = continued?.members ?? []
  return continued?.home?.from ?? (first && first.root !== first.path ? projectRoot(first, project) : undefined)
}

/** The worktrees made for this return in each of its repositories, by the words they're locked under, wherever they are. */
async function marksOf(plan: Plan, git: Git): Promise<Array<{ path: string; root: string; branch?: string }>> {
  const found = await Promise.all((plan.continued?.members ?? []).map(async ({ root }) =>
    (await markedWorktrees(git, root, markOf(plan))).map((each) => ({ ...each, root }))))
  return found.flat()
}

/**
 * Takes away what was made of a worktree that isn't whole: each repository's, its branch while it's still where Mako put
 * it, and the folders around them. One with anything else in it stays, unlocked, and is answered. `made`: what this host
 * made of it itself, which is checked exactly; what a stopped one left may be half written, and is checked for anything
 * that isn't Mako's.
 */
async function clearHome(plan: Plan, { git, write }: Pick<Making, "git" | "write">, made: ReadonlyMap<string, { created: CreatedCheckout; as: BeforeReplacement["checkpoint"] }> = new Map()): Promise<string[]> {
  const joined = plan.continued
  const making = joined?.home?.making
  if (!joined?.home || !making) return []
  const members = joined.members ?? []
  const kept: string[] = []
  const worktrees = worktreesAround(making.project ?? making.folders[0]!)
  const marked = await marksOf(plan, git)
  /** Its own, and those of earlier tries something held. */
  const branches = [...new Set([making.branch, ...joined.home.busy ?? []])]
  for (const [at, member] of members.entries())
    for (const worktree of marked.filter((each) => each.root === member.root)) {
      // Its whole disk may be away, with files in it.
      if (!await present(worktree.path) && await away(worktrees)) throw new Error(`${worktrees} isn't here now.`)
      const latest = sameFolder(worktree.path, member.path)
      const left = await takeAway(plan, git, at, member, worktree, branches, { whole: latest ? made.get(member.path) : undefined, moving: async (isolated) => {
        making.aside = [...making.aside ?? [], dirname(isolated)]
        await write(plan)
      } })
      if (left?.busy) joined.home.busy = branches
      else if (left) kept.push(left.kept)
      else if (!latest) await dropAround(worktree.path, worktrees)
    }
  for (const folder of making.aside ?? []) await rmdir(folder).catch(() => undefined)
  for (const folder of making.folders) await dropEmpty(folder, making.project)
  delete joined.home.making
  await write(plan)
  return kept
}

/**
 * Takes away one of this return's marked worktrees and its branch, unless there's anything in it that isn't Mako's: that
 * one is answered, where it is, and its mark goes. One that something else holds keeps its mark (`busy`). `branches`:
 * the ones Mako gave it, so one put on another since is someone's. `whole`: how this host left it, checked exactly.
 */
async function takeAway(
  plan: Plan, git: Git, at: number, { path, root }: Member, worktree: { path: string; branch?: string }, branches: readonly string[],
  { whole, moving, waitMs }: { whole?: { created: CreatedCheckout; as: BeforeReplacement["checkpoint"] }; moving?(isolated: string): Promise<void>; waitMs?: number },
): Promise<{ kept: string; busy?: true } | undefined> {
  const head = await git.output(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).catch(() => undefined)
  const began = beganFrom(plan, at, { path, root })
  const states = [...head ? [{ head, index: head, work: head }] : [], ...began && bundled(began) ? [began] : []]
  // The repository may have moved since, which the worktree's own link to it doesn't know yet.
  if (!whole) await git.output(root, ["worktree", "repair", worktree.path]).catch(() => undefined)
  const gone = !existsSync(worktree.path)
  // One deleted since holds nothing: only Git's record of it is left.
  if (gone) await git.output(root, ["worktree", "remove", "--force", "--force", worktree.path])
  const left = gone ? undefined : await discardWorktree(git, {
    path: worktree.path, repoRoot: root, marked: true, moving, waitMs,
    check: async (folder) => {
      if (worktree.branch !== undefined && !branches.includes(worktree.branch)) throw new Error("It's on another branch.")
      await (whole ? verifyMoveCheckpoint(git, folder, whole.as, whole.created, { discard: true }) : verifyOnlyFrom(git, folder, states))
    },
  })
  if (left) {
    if (!left.busy) await git.output(root, ["worktree", "unlock", left.kept]).catch(() => undefined)
    hostWarn("returns", left.busy ? "a worktree that couldn't be made whole is held by something else; it's taken away later" : "a worktree that couldn't be made whole is kept, since something changed in it", { move: plan.move, folder: left.kept, error: left.error.message })
    return left
  }
  // Only from where Mako put it: a branch that moved since has someone's commits.
  if (worktree.branch !== undefined) for (const { head: tip } of states) {
    if (!await git.succeeds(root, ["update-ref", "-d", `refs/heads/${worktree.branch}`, tip])) continue
    await git.output(root, ["config", "--remove-section", `branch.${worktree.branch}`]).catch(() => undefined)
    break
  }
  return undefined
}

/**
 * Takes away the worktrees something held as they were to be (`busy`), which have their mark still. One held yet, or on
 * a disk that's away, is left for the next start or return: none of them waits for it.
 */
async function clearBusy(plan: Plan, { git, threads, write }: Pick<Making, "git" | "threads" | "write">): Promise<void> {
  const home = plan.continued?.home
  const branches = home?.busy
  if (!home || !branches) return
  const members = plan.continued?.members ?? []
  const worktrees = worktreesAround(plan.project ?? plan.folder)
  if (await away(worktrees) || !(await Promise.all(members.map(({ root }) => readable(git, root)))).every(Boolean)) return
  const own = threads.worktrees().map(({ path }) => path)
  let busy = false
  const marked = await marksOf(plan, git)
  for (const [at, member] of members.entries())
    for (const worktree of marked) {
      if (worktree.root !== member.root || own.some((path) => sameFolder(path, worktree.path))) continue
      const left = await takeAway(plan, git, at, member, worktree, branches, { waitMs: 0 })
      if (left?.busy) busy = true
      if (!left) await dropAround(worktree.path, worktrees)
    }
  if (busy) return
  delete home.busy
  await write(plan)
}

/** Removes `folder` and each one around it up to `project`, while they're empty. */
async function dropEmpty(folder: string, project: string | undefined): Promise<void> {
  for (let at = folder; at === folder || project !== undefined && within(project, at); at = dirname(at))
    if (!await rmdir(at).then(() => true, (error: NodeJS.ErrnoException) => error.code === "ENOENT")) return
}

/** Removes the folders around an earlier try's worktree, taken away, up to Mako's own folder of them (`worktrees`), while they're empty. */
async function dropAround(path: string, worktrees: string): Promise<void> {
  for (let at = dirname(path); !sameFolder(at, worktrees) && withinFolder(at, worktrees); at = dirname(at))
    if (!await rmdir(at).then(() => true, (error: NodeJS.ErrnoException) => error.code === "ENOENT")) return
}

/** What the plan says the cloud began a member from: the first repository's checkpoint, or the other's. */
const beganFrom = (plan: Plan, at: number, { path }: Member) => (at === 0 ? plan : plan.others.find((each) => each.path === path))?.checkpoint
