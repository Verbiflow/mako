import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { realpath } from "node:fs/promises"
import { basename, dirname, isAbsolute, matchesGlob, relative } from "node:path"
import { z } from "zod"
import { locateCheckout } from "../base/checkout-location.js"
import { checkoutStatuses, discoverRepositories, projectRepositories, type ReachableRepository, type RepositoryPlace } from "../git/index.js"
import type { ThreadCheckout, ThreadWorktreeService, WorktreeWanted } from "./thread-worktrees.js"
import { toolText } from "../base/tool-text.js"
import type { WorkspaceMoves } from "./moves.js"
import type { WorktreeLeaves } from "./worktree-leaves.js"
import type { Git } from "@mako/git"
import { checkoutPattern, projectRoot, projectRecipe } from "./thread-recipe.js"
import { ignoredEntries, missingEntries, type BringEntry } from "./worktree-carry.js"
import { CheckoutBorrowing } from "./checkout-borrowing.js"
import { gitActionPrompt } from "../contracts/git-actions.js"
import type { ThreadWorktree, WorktreeBranchPull, WorktreeUpdate } from "../contracts/thread-worktrees.js"
import type { MoveOutcome, MoveShare, MoveShares } from "../contracts/workspace-moves.js"

type Worktrees = Pick<ThreadWorktreeService, "threadCheckout" | "ahead" | "merge" | "removal" | "remove" | "review" | "update" | "summary" | "shares" | "wantBranch"> & Partial<Pick<ThreadWorktreeService, "setTarget" | "borrowing" | "moveOutcome" | "bringStayed" | "putBack" | "stayed" | "otherThreadWorktree">>

interface Deps {
  git: Git
  cwd(conversationId: string): string | undefined
  worktrees: Worktrees | null
  moves: Pick<WorkspaceMoves, "ask" | "answerFor">
  /** Removals of the worktree an agent works in, once its turn ends. */
  leaves?: Pick<WorktreeLeaves, "ask">
  /** The Thread's worktree or its branch changed, or the worktree went away; windows read them again. */
  changed(): void
  /** The agent brought what its move left, or put files back: the card above its composer shows the move as it is now. */
  adjusted?(conversationId: string, outcome: MoveOutcome): void
  /** A repository's recent pull requests, for the worktree's own. */
  pullsOf?: (repoRoot: string) => Promise<WorktreeBranchPull[] | null>
  recipesRoot?: string
}

interface BranchState {
  commitsSinceBranching?: number
  startedFrom?: string
  /** The branch this Thread's work goes into, where it named one (`worktree_update {base}`). */
  target?: string
  behind?: { from: string; commits: number }
  landedIn?: string
  pullRequest?: { number: number; state: WorktreeBranchPull["state"]; url: string; checks?: NonNullable<WorktreeBranchPull["checks"]> }
}

export interface WorkspaceStatus {
  editsIn: "this Thread's worktree" | "another Thread's worktree" | "a worktree made outside Mako" | "the main checkout" | "a folder outside Git"
  folder: string
  /** A project folder holding several repositories: each one's folder inside it. */
  repositories?: string[]
  branch?: string
  uncommittedFiles?: number
  outsideWorktree?: { folder: string; mainCheckout: string }
  /** Another Thread's worktree, made by Mako (a Fin started in its Apex's): worktree_move leaves it for one of this Thread's own. */
  otherThreadWorktree?: { folder: string; branch: string }
  threadWorktree?: BranchState & {
    folder: string
    branch: string
    mainCheckout: string
    /** A project folder of several repositories: each one's name (its folder inside `folder`, as the pull request tools take it), its worktree, and how its branch stands. */
    repositories?: (BranchState & { repository: string; folder: string; mainCheckout: string })[]
  }
  move?: "asking" | "allowed" | "declined" | "moving"
  /** In this Thread's worktree, what its move left to check: see `AfterMove`. */
  afterMove?: AfterMove
  /**
   * In the main checkout: whose its uncommitted changes are, each line by
   * its last writer. worktree_move takes `thisThread`; the rest stays, and
   * `mightBeThisThread` and `notAttributed` follow when brought: by the
   * person in the app, or the agent with worktree_bring `stayed`.
   */
  changes?: {
    thisThread: ChangeCount & { paths: string[] }
    otherThreads: ChangeCount
    user: ChangeCount
    mightBeThisThread: ChangeCount & { paths: string[] }
    notAttributed: ChangeCount & { paths: string[] }
  }
  ignoredInMain?: IgnoredInMain
}

/**
 * The main checkout's ignored paths. By default a count and only what an
 * agent acts on: what the recipe's carry names, and the credentials files and
 * installed-package folders this checkout lacks. `paths` lists them all, only
 * when asked.
 */
export interface IgnoredInMain {
  folder: string
  count: number
  carried?: string[]
  missing?: string[]
  paths?: string[]
  omitted?: number
  all?: string
}

/**
 * What the move into this Thread's worktree left for its agent to check, as
 * the card above the composer shows it to the person: files that came on
 * timing alone (`tookOnTiming`), which worktree_bring `putBack` returns, and
 * changes that stayed in the main checkout because they might be this
 * Thread's or nobody can be named for them, which worktree_bring `stayed`
 * brings. Absent once there's nothing left to check.
 */
export interface AfterMove {
  tookOnTiming?: ChangeCount & { paths: string[] }
  stayedInMain?: { mightBeThisThread: ChangeCount & { paths: string[] }; notAttributed: ChangeCount & { paths: string[] } }
  putBack?: string[]
}

/** `outcome` as worktree_status reports it; undefined when there's nothing left to check. */
export function afterMoveOf(outcome: MoveOutcome): AfterMove | undefined {
  const listed = (share: MoveShare) => ({ files: share.files, lines: share.lines, paths: share.paths.slice(0, LISTED_CHANGES) })
  const after: AfterMove = {}
  if (outcome.likely?.files) after.tookOnTiming = listed(outcome.likely)
  const { uncertain, unattributed } = outcome.stayed
  if (!outcome.brought && uncertain.files + unattributed.files) after.stayedInMain = { mightBeThisThread: listed(uncertain), notAttributed: listed(unattributed) }
  if (!after.tookOnTiming && !after.stayedInMain) return undefined
  if (outcome.returned?.length) after.putBack = outcome.returned.slice(0, LISTED_CHANGES)
  return after
}

/** Changed files and lines (added plus removed; 0 when Mako couldn't count them). */
interface ChangeCount {
  files: number
  lines: number
}

const LISTED_CHANGES = 20

/** `MoveShares` as worktree_status reports them. */
function changesOf(shares: MoveShares): NonNullable<WorkspaceStatus["changes"]> {
  const count = ({ files, lines }: MoveShare): ChangeCount => ({ files, lines })
  const listed = (share: MoveShare) => ({ ...count(share), paths: share.paths.slice(0, LISTED_CHANGES) })
  return {
    thisThread: listed(shares.thread),
    otherThreads: count(shares.others),
    user: count(shares.person),
    mightBeThisThread: listed(shares.uncertain),
    notAttributed: listed(shares.unattributed),
  }
}

export interface WorkspaceTools {
  status(conversationId: string, options?: { ignored?: boolean }): Promise<WorkspaceStatus>
  move(conversationId: string, wanted?: WorktreeWanted): Promise<string>
  /** `base`: the branch this Thread's work goes into from now on, kept for Update, a pull request's base and the diff. */
  update(conversationId: string, base?: string): Promise<string>
  merge(conversationId: string): Promise<string>
  remove(conversationId: string): Promise<string>
  bring(conversationId: string, entries?: BringEntry[]): Promise<string>
  /** "Bring these" after the move, as the card above the composer does it. */
  bringStayed(conversationId: string): Promise<string>
  /** "Put back" after the move: `paths`, project-relative, go back to the main checkout as it had them. */
  putBack(conversationId: string, paths: readonly string[]): Promise<string>
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`

/** Whether `path` is `folder` or inside it, symlinks resolved. */
export async function within(folder: string, path: string): Promise<boolean> {
  const inside = relative(await realpath(folder).catch(() => folder), await realpath(path).catch(() => path))
  return !inside.startsWith("..") && !isAbsolute(inside)
}

async function uncommitted(git: Git, cwd: string): Promise<number | undefined> {
  // An agent acts on this count: read as of now.
  const status = await checkoutStatuses(git).read(cwd, { fresh: true }).catch(() => undefined)
  return status === undefined ? undefined : status.split("\n").filter(Boolean).length
}

async function uncommittedAcross(git: Git, roots: readonly string[]): Promise<number> {
  const counts = await Promise.all(roots.map((root) => uncommitted(git, root)))
  return counts.reduce<number>((sum, count) => sum + (count ?? 0), 0)
}

const IGNORED_LISTED = 200
/** How many carried or missing entries worktree_status names by default. */
const IGNORED_NAMED = 20

/**
 * Ignored entries short enough to list. Past `limit`, folders show as one
 * `folder/**` pattern, which worktree_bring takes as it is: from the top,
 * the folder holding the fewest entries opens first while the list still
 * fits, so a short list like the env files shows whole and a folder of
 * thousands of recordings stays one line.
 */
export function foldIgnored(entries: readonly string[], limit: number): string[] {
  if (entries.length <= limit) return [...entries].sort()
  const isEntry = new Set(entries)
  const children = new Map<string, Set<string>>()
  const size = new Map<string, number>()
  for (const entry of entries) {
    for (let child = entry, parent = dirname(entry); ; child = parent, parent = dirname(parent)) {
      size.set(parent, (size.get(parent) ?? 0) + 1)
      children.set(parent, (children.get(parent) ?? new Set()).add(child))
      if (parent === ".") break
    }
  }
  const listed = new Set<string>()
  const folded = new Set<string>()
  const show = (node: string) => {
    while (!isEntry.has(node) && children.get(node)?.size === 1) node = [...children.get(node)!][0]!
    listed.add(node)
    if (!isEntry.has(node)) folded.add(node)
  }
  const open = (folder: string) => {
    listed.delete(folder)
    folded.delete(folder)
    for (const child of children.get(folder) ?? []) show(child)
  }
  open(".")
  for (;;) {
    const next = [...folded].sort((a, b) => size.get(a)! - size.get(b)!)
      .find((folder) => listed.size - 1 + children.get(folder)!.size <= limit)
    if (!next) break
    open(next)
  }
  return [...listed].map((node) => folded.has(node) ? `${node}/**` : node).sort()
}

/** Uncommitted files across the repositories a folder outside Git holds; undefined when it holds none. */
async function uncommittedIn(git: Git, folder: string): Promise<number | undefined> {
  const { roots } = await discoverRepositories(folder)
  return roots.length ? uncommittedAcross(git, roots) : undefined
}

/**
 * The repositories a conversation's pull request tools reach from `cwd`:
 * this Thread's worktrees when it edits in its checkout, the repository
 * `cwd` is in, or each repository of a project folder holding several.
 * Each is named by its folder in the project, as worktree_status lists it.
 */
export async function repositoryPlace(git: Git, worktrees: (Pick<ThreadWorktreeService, "threadCheckout" | "startedFrom"> & Partial<Pick<ThreadWorktreeService, "target">>) | null, conversationId: string, cwd: string): Promise<RepositoryPlace> {
  const checkout = worktrees?.threadCheckout(conversationId)
  // A pull request goes into the Thread's target branch where it named one, else where its branch started.
  const into = async (path: string) => (await worktrees!.target?.(path).catch(() => undefined)) ?? (await worktrees!.startedFrom(path).catch(() => null))
  const listed = checkout && (await within(checkout.path, cwd))
    ? await Promise.all(checkout.worktrees.map(async (worktree) => ({ name: named(checkout, worktree), root: worktree.path, startedFrom: await into(worktree.path) })))
    : undefined
  if (checkout && listed) return { folder: checkout.path, repositories: listed, here: await inside(listed, cwd) }
  const top = await git.output(cwd, ["rev-parse", "--show-toplevel"]).catch(() => "")
  if (top) {
    const only = { name: basename(top), root: top, startedFrom: null }
    return { folder: top, repositories: [only], here: only }
  }
  const found = await projectRepositories(git, cwd)
  if ("refusal" in found) throw new Error(`${cwd} isn't in a Git repository, nor a project folder of a few, so it has no branch for a pull request. Work in a repository's folder.`)
  const folder = await realpath(cwd).catch(() => cwd)
  const repositories = found.roots.map((root) => ({ name: relative(folder, root) || basename(root), root, startedFrom: null }))
  return { folder, repositories, here: await inside(repositories, cwd) }
}

async function inside(repositories: readonly ReachableRepository[], cwd: string): Promise<ReachableRepository | undefined> {
  for (const repository of repositories) if (await within(repository.root, cwd)) return repository
  return undefined
}

/** The repository a project checkout's worktree holds, as a person names it: its folder inside the checkout. */
function named(checkout: Pick<ThreadCheckout, "path">, worktree: Pick<ThreadWorktree, "path">): string {
  return relative(checkout.path, worktree.path) || basename(worktree.path)
}

/** The same folder's project root and uncommitted files, for a move's request. */
export async function moveablePlace(git: Git, worktrees: Worktrees | null, conversationId: string, cwd: string) {
  if (!worktrees) return { refused: "Worktrees need the Thread store, which didn't open." }
  const current = worktrees.threadCheckout(conversationId)
  if (current && (await within(current.path, cwd)))
    return { refused: `This Session already edits in this Thread's worktree, ${current.path}, on ${current.branch}.` }
  const linked = (await locateCheckout(cwd))?.linked
  // Another Thread's worktree (a Fin started in its Apex's) is a checkout it moves out of, taking only its own changes,
  // as a Fin started with a workspace is made from it. Only one Mako didn't make is the agent's own to keep.
  if (linked && !(await worktrees.otherThreadWorktree?.(conversationId, cwd)))
    return { refused: `This Session already edits in a worktree made outside Mako, ${linked.path}, of the main checkout ${linked.repoRoot}.` }
  const repository = await git.output(cwd, ["rev-parse", "--show-toplevel"]).catch(() => "")
  // A project folder holding several repositories moves onto one branch in every one.
  const changed = repository ? await uncommitted(git, repository) : await uncommittedIn(git, cwd)
  const project = repository || (changed === undefined ? "" : await realpath(cwd).catch(() => cwd))
  if (!project) return { refused: "This folder isn't in a Git repository and holds none, so there's no branch to move onto." }
  if (current) return { project, joins: current.branch, changed: 0 }
  const shares = await worktrees.shares(conversationId, project).catch(() => undefined)
  return shares ? { project, changed: changed ?? 0, shares } : { project, changed: changed ?? 0 }
}

/**
 * `main`'s ignored paths as worktree_status reports them: with `all`, every
 * path (folded past `IGNORED_LISTED`); otherwise their count, the ones the
 * recipe's carry names, and the credentials files and installed-package
 * folders `checkout` lacks (or, from the main checkout, that a new worktree
 * wouldn't get).
 */
export async function ignoredInMain(git: Git, main: string, checkout: string | undefined, all: boolean, recipesRoot?: string): Promise<IgnoredInMain | undefined> {
  const entries = await ignoredEntries(git, main).catch((): string[] => [])
  if (!entries.length) return undefined
  const report: IgnoredInMain = { folder: main, count: entries.length }
  if (all) {
    const folded = foldIgnored(entries, IGNORED_LISTED)
    report.paths = folded.slice(0, IGNORED_LISTED)
    if (folded.length > IGNORED_LISTED) report.omitted = folded.length - IGNORED_LISTED
    return report
  }
  const recipe = await projectRecipe(git, checkout ?? main, recipesRoot).catch(() => undefined)
  const patterns = (recipe?.carry ?? []).map((entry) => entry.path)
  const named = (entry: string) => patterns.some((pattern) => entry === pattern || entry.startsWith(`${pattern}/`) || matchesGlob(entry, pattern))
  // A carry entry inside an ignored folder is named as the recipe names it.
  const inside = patterns.filter((pattern) => entries.some((entry) => pattern.startsWith(`${entry}/`)))
  const carried = foldIgnored([...new Set([...entries.filter(named), ...inside])], IGNORED_NAMED)
  const lacking = await missingEntries(git, main, recipe, checkout).catch(() => ({ credentials: [], dependencies: [] }))
  const missing = [...lacking.credentials, ...lacking.dependencies]
  if (carried.length) report.carried = carried
  if (missing.length) report.missing = missing.length > IGNORED_NAMED ? [...missing.slice(0, IGNORED_NAMED), `and ${missing.length - IGNORED_NAMED} more`] : missing
  report.all = "worktree_status with ignored: true lists every path"
  return report
}

export function workspaceTools(deps: Deps): WorkspaceTools {
  const { git } = deps
  const borrowing = deps.worktrees?.borrowing ?? CheckoutBorrowing.inMemory(git)
  const cwdOf = (conversationId: string) => {
    const cwd = deps.cwd(conversationId)
    if (!cwd) throw new Error("Mako isn't running this conversation.")
    return cwd
  }
  const threadCheckout = (conversationId: string) => {
    const checkout = deps.worktrees?.threadCheckout(conversationId)
    if (!checkout) throw new Error("This Thread has no worktree; it edits in the main checkout.")
    return checkout
  }
  /** Keeps `base` as each worktree's target, saying what was kept where; refused where no repository has it. */
  const target = async (checkout: ThreadCheckout, base: string): Promise<string[]> => {
    const branch = base.trim().replace(/^origin\//, "")
    const lines: string[] = []
    const missing: string[] = []
    for (const worktree of checkout.worktrees) {
      const where = checkout.worktrees.length > 1 ? `${named(checkout, worktree)}: ` : ""
      try {
        if (!deps.worktrees?.setTarget) throw new Error("Worktrees need the Thread store, which didn't open.")
        const kept = await deps.worktrees.setTarget(worktree.path, branch)
        lines.push(kept.kept === null
          ? `${where}${branch} is where new Threads start, so this branch goes by it again.`
          : `${where}This Thread's work now goes into ${branch}: Update merges from it, pull_request_open opens against it and the Changes diff is read against it.${kept.found === "local" ? ` origin/${branch} isn't fetched here, so it's the local ${branch}: push it before opening a pull request against it.` : ""}`)
      } catch (error) {
        missing.push(`${where}${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (!lines.length) throw new Error(missing.join("\n"))
    return [...lines, ...missing]
  }
  /** Bring `paths` (project-relative) of what the move left, as the agent's own: what came, what changed since, and what it says. */
  const adjust = async (conversationId: string, paths: readonly string[]) => {
    const worktrees = await inOwnWorktree(conversationId, "bringing what its move left into it")
    const { outcome, came, left } = await worktrees.bringStayed!(conversationId, { by: "agent", only: paths })
    if (came.length) deps.adjusted?.(conversationId, outcome)
    return {
      brought: came.length ? came : undefined,
      changedSince: left.length ? left : undefined,
      said: came.length
        ? `Moved ${plural(came.length, "file")} from the main checkout into this worktree, with a backup of the main checkout before it under refs/mako/moves/. Mako couldn't tell whether they were this Thread's work: review them before committing.${left.length ? " The ones under changedSince changed in either checkout since the move, so they stayed as they are." : ""}`
        : left.length ? "Nothing came: each file changed in either checkout since the move, so they stayed as they are." : "Nothing came.",
    }
  }
  /** The worktree service, once this Session is known to edit in this Thread's worktree. */
  const inOwnWorktree = async (conversationId: string, doing: string) => {
    const cwd = cwdOf(conversationId)
    const current = deps.worktrees?.threadCheckout(conversationId)
    if (!current || !(await within(current.path, cwd))) throw new Error(`This Session must edit in this Thread's worktree before ${doing}. worktree_status says where it edits.`)
    const worktrees = deps.worktrees!
    if (!worktrees.bringStayed || !worktrees.putBack || !worktrees.stayed) throw new Error("Worktrees need the Thread store, which didn't open.")
    return worktrees
  }
  const branchState = async (path: string): Promise<BranchState> => {
    const state: BranchState = {}
    const [ahead, summary] = await Promise.all([
      deps.worktrees?.ahead(path).catch(() => undefined),
      deps.worktrees?.summary(path, deps.pullsOf).catch(() => undefined),
    ])
    if (ahead !== undefined) state.commitsSinceBranching = ahead
    if (summary?.startedFrom) state.startedFrom = summary.startedFrom
    if (summary?.target) state.target = summary.target
    if (summary?.behind?.commits) state.behind = summary.behind
    if (summary?.landing.kind === "merged") state.landedIn = summary.landing.into
    if (summary?.pull) {
      const { number, state: pullState, url, checks } = summary.pull
      state.pullRequest = checks ? { number, state: pullState, url, checks } : { number, state: pullState, url }
    }
    return state
  }
  return {
    async status(conversationId, options = {}) {
      const cwd = cwdOf(conversationId)
      const current = deps.worktrees?.threadCheckout(conversationId)
      const onIt = current ? await within(current.path, cwd) : false
      const several = current && current.path !== current.worktrees[0]?.path ? current : undefined
      const [project, branch, inRepository, checkout] = await Promise.all([
        deps.git.output(cwd, ["rev-parse", "--show-toplevel"]).catch(() => ""),
        deps.git.output(cwd, ["branch", "--show-current"]).catch(() => ""),
        uncommitted(deps.git, cwd),
        onIt ? null : locateCheckout(cwd),
      ])
      const borrowed = checkout?.linked ? await deps.worktrees?.otherThreadWorktree?.(conversationId, cwd) : undefined
      const roots = project ? [] : (await discoverRepositories(cwd)).roots
      const changed = inRepository ?? (roots.length ? await uncommittedAcross(deps.git, roots) : undefined)
      // A project folder of several repositories is its own main checkout: worktree_move gives it one worktree per repository.
      const projectFolder = !onIt && roots.length ? await realpath(cwd).catch(() => cwd) : ""
      const status: WorkspaceStatus = {
        editsIn: onIt ? "this Thread's worktree" : borrowed ? "another Thread's worktree" : checkout?.linked ? "a worktree made outside Mako" : project || projectFolder ? "the main checkout" : "a folder outside Git",
        folder: cwd,
      }
      if (projectFolder) status.repositories = roots.map((root) => relative(cwd, root) || basename(root))
      if (borrowed) status.otherThreadWorktree = { folder: borrowed.path, branch: borrowed.branch }
      else if (checkout?.linked) status.outsideWorktree = { folder: checkout.linked.path, mainCheckout: checkout.linked.repoRoot }
      if (branch) status.branch = branch
      const main = onIt && current ? current.project : project ? checkout?.linked?.repoRoot ?? project : projectFolder
      if (main) {
        const ignored = await ignoredInMain(git, main, onIt && current ? current.path : undefined, options.ignored === true, deps.recipesRoot)
        if (ignored) status.ignoredInMain = ignored
      }
      if (changed !== undefined) status.uncommittedFiles = changed
      if (changed && !onIt && (!checkout?.linked || borrowed) && (project || projectFolder)) {
        const shares = await deps.worktrees?.shares(conversationId, project || projectFolder).catch(() => undefined)
        if (shares) status.changes = changesOf(shares)
      }
      if (several) {
        status.threadWorktree = {
          folder: several.path,
          branch: several.branch,
          mainCheckout: several.project,
          repositories: await Promise.all(several.worktrees.map(async (worktree) => ({ repository: named(several, worktree), folder: worktree.path, mainCheckout: worktree.repoRoot, ...await branchState(worktree.path) }))),
        }
      } else if (current?.worktrees[0]) {
        const [worktree] = current.worktrees
        status.threadWorktree = { folder: worktree.path, branch: worktree.branch, mainCheckout: worktree.repoRoot, ...await branchState(worktree.path) }
      }
      const move = deps.moves.answerFor(conversationId)
      if (move) status.move = move
      if (onIt) {
        const outcome = await deps.worktrees?.moveOutcome?.(conversationId).catch(() => null)
        const after = outcome && afterMoveOf(outcome)
        if (after) status.afterMove = after
      }
      return status
    },
    async move(conversationId, wanted = {}) {
      if (wanted.branch || wanted.base) {
        if (!deps.worktrees) throw new Error("Worktrees aren't available here.")
        await deps.worktrees.wantBranch(conversationId, cwdOf(conversationId), wanted)
      }
      const asked = await deps.moves.ask(conversationId)
      const named = [wanted.branch && `on ${wanted.branch}`, wanted.base && `from ${wanted.base}`].filter(Boolean).join(" ")
      return named ? `The worktree's branch: ${named}. ${asked}` : asked
    },
    async bring(conversationId, entries) {
      const cwd = cwdOf(conversationId)
      const current = deps.worktrees?.threadCheckout(conversationId)
      if (!current || !(await within(current.path, cwd))) throw new Error("This Session must edit in this Thread's worktree before bringing files into it. worktree_status says where it edits.")
      const checkout = current.path
      // An entry naming a file its move left (worktree_status afterMove) brings that file's changes, as Bring these would.
      const left = entries?.length && deps.worktrees?.stayed ? await deps.worktrees.stayed(conversationId) : undefined
      const stayed = new Set(left ? [...left.uncertain, ...left.unattributed] : [])
      const moving = entries?.filter((entry) => stayed.has(entry.path)) ?? []
      const linked = moving.find((entry) => entry.link)
      if (linked) throw new Error(`${linked.path} holds changes the move left in the main checkout; it comes as a change, never linked. Leave link out for it.`)
      const ignored = entries?.filter((entry) => !stayed.has(entry.path))
      const fromMove = moving.length ? await adjust(conversationId, moving.map((entry) => entry.path)) : undefined
      if (fromMove && !ignored?.length) return toolText(fromMove)
      const main = await projectRoot(git, checkout)
      const recipe = await projectRecipe(git, checkout, deps.recipesRoot)
      const wanted = ignored ?? recipe?.carry ?? []
      const result = await borrowing.bring(conversationId, main, checkout, wanted)
      return toolText({ ...fromMove, mainCheckout: main, worktree: checkout, ...result })
    },
    async bringStayed(conversationId) {
      const worktrees = await inOwnWorktree(conversationId, "bringing what its move left into it")
      const { uncertain, unattributed } = await worktrees.stayed!(conversationId)
      const result = uncertain.length ? await adjust(conversationId, uncertain) : { said: unattributed.length ? "Nothing that might be this Thread's is left in the main checkout." : "Nothing is left in the main checkout from this Thread's move." }
      return toolText(unattributed.length ? {
        ...result,
        notAttributed: unattributed.slice(0, LISTED_CHANGES),
        ...unattributed.length > LISTED_CHANGES && { more: unattributed.length - LISTED_CHANGES },
        next: "notAttributed stayed: nobody can be named for those changes, so they may be the user's own. Read each in the main checkout, and bring the ones that are this Thread's work by naming them in entries.",
      } : result)
    },
    async putBack(conversationId, paths) {
      const worktrees = await inOwnWorktree(conversationId, "putting files back from it")
      const { outcome, returned, left } = await worktrees.putBack!(conversationId, paths, { by: "agent" })
      if (returned.length) deps.adjusted?.(conversationId, outcome)
      const unknown = paths.filter((path) => !returned.includes(path) && !left.includes(path))
      return toolText({
        putBack: returned.length ? returned : undefined,
        changedSince: left.length ? left : undefined,
        notFromTheMove: unknown.length ? unknown : undefined,
        said: returned.length
          ? `Put ${plural(returned.length, "file")} back in the main checkout as it had ${returned.length === 1 ? "it" : "them"} before the move; this worktree has ${returned.length === 1 ? "it" : "them"} as the branch does.`
          : "Nothing went back.",
        next: unknown.length ? "notFromTheMove lists paths this move didn't bring; worktree_status afterMove lists what it did, relative to the project folder." : undefined,
      })
    },
    async update(conversationId, base) {
      const checkout = threadCheckout(conversationId)
      const targeted = base === undefined ? [] : await target(checkout, base)
      const said = (words: string) => [...targeted, words].join("\n")
      if (checkout.worktrees.length === 1) {
        const [worktree] = checkout.worktrees
        let result: WorktreeUpdate
        try {
          result = await deps.worktrees!.update(worktree!.path)
        } catch (error) {
          // The target is kept whatever stops the merge: the next Update merges from it.
          if (targeted.length) return said(`Not updated: ${error instanceof Error ? error.message : String(error)}`)
          throw error
        }
        if (result.kind === "current") return said(`${worktree!.branch} already has everything in ${result.from}.`)
        deps.changed()
        if (result.kind === "updated") return said(`Merged ${plural(result.commits, "commit")} from ${result.from} into ${worktree!.branch}. Run the checks before going on.`)
        return toolText({
          ...targeted.length && { target: targeted },
          stopped: `The merge is in progress in ${worktree!.path}.`,
          conflicts: result.files,
          next: `${gitActionPrompt({ kind: "resolve", branch: worktree!.branch, from: result.from, files: result.files })} \`git merge --abort\` puts the branch back as it was.`,
        })
      }
      // Each repository updates on its own: one refused or stopped on conflicts doesn't hold the others back.
      const done: string[] = []
      const refused: string[] = []
      const stopped: { repository: string; folder: string; conflicts: string[]; next: string }[] = []
      let moved = false
      for (const worktree of checkout.worktrees) {
        const repository = named(checkout, worktree)
        let result: WorktreeUpdate
        try {
          result = await deps.worktrees!.update(worktree.path)
        } catch (error) {
          refused.push(`${repository}: ${error instanceof Error ? error.message : String(error)}`)
          continue
        }
        if (result.kind === "current") done.push(`${repository}: ${worktree.branch} already has everything in ${result.from}.`)
        else {
          moved = true
          if (result.kind === "updated") done.push(`${repository}: merged ${plural(result.commits, "commit")} from ${result.from} into ${worktree.branch}.`)
          else stopped.push({
            repository,
            folder: worktree.path,
            conflicts: result.files,
            next: `${gitActionPrompt({ kind: "resolve", branch: worktree.branch, from: result.from, files: result.files, repository })} \`git merge --abort\` there puts its branch back as it was.`,
          })
        }
      }
      if (moved) deps.changed()
      if (!stopped.length && !done.length) {
        if (targeted.length) return said(`Nothing was updated.\n${refused.join("\n")}`)
        throw new Error(`Nothing was updated.\n${refused.join("\n")}`)
      }
      const checks = moved ? "Run the checks before going on." : undefined
      if (!stopped.length && !refused.length) return [...targeted, ...done, ...(checks ? [checks] : [])].join("\n")
      return toolText({
        ...targeted.length && { target: targeted },
        done: done.length ? done : undefined,
        refused: refused.length ? refused : undefined,
        stopped: stopped.length ? stopped : undefined,
        next: stopped.length ? "Each stopped merge stays in progress in its repository's folder; resolve them there, then run the checks." : checks,
      })
    },
    async merge(conversationId) {
      const checkout = threadCheckout(conversationId)
      if (checkout.worktrees.length === 1) {
        const [worktree] = checkout.worktrees
        const merged = await deps.worktrees!.merge(worktree!.path)
        deps.changed()
        return `Merged ${merged.branch} into ${merged.into} in the main checkout, ${worktree!.repoRoot}. The branch and this Thread's worktree are still there.`
      }
      // Every repository with work is checked before any is merged, so a refusal leaves them all as they were.
      const reviews = await Promise.all(checkout.worktrees.map(async (worktree) => ({ worktree, review: await deps.worktrees!.review(worktree.path) })))
      const working = reviews.filter(({ review }) => review.commits > 0)
      if (!working.length) throw new Error(`Nothing is committed on ${checkout.branch} in any of the project's repositories.`)
      const refused = working.flatMap(({ worktree, review }) => review.merge.ok ? [] : [`${named(checkout, worktree)}: ${review.merge.reason}`])
      if (refused.length) throw new Error(`Nothing was merged. ${refused.join(" ")}`)
      const merged: string[] = []
      for (const [index, { worktree }] of working.entries()) {
        try {
          const done = await deps.worktrees!.merge(worktree.path)
          merged.push(`${named(checkout, worktree)} into ${done.into}`)
        } catch (error) {
          // The check can pass and Git still stop: the main checkout changed in between. Say what's merged and what isn't.
          if (merged.length) deps.changed()
          const left = working.slice(index + 1).map((rest) => named(checkout, rest.worktree))
          throw new Error([
            merged.length ? `Merged ${checkout.branch} in ${merged.join(", ")}.` : "Nothing was merged.",
            `${named(checkout, worktree)}: ${error instanceof Error ? error.message : String(error)}`,
            left.length ? `Not merged yet: ${left.join(", ")}.` : "",
          ].filter(Boolean).join(" "), { cause: error })
        }
      }
      deps.changed()
      return `Merged ${checkout.branch} in ${merged.join(", ")}. The branch and this Thread's worktree are still there.`
    },
    async remove(conversationId) {
      const checkout = threadCheckout(conversationId)
      const [first] = checkout.worktrees
      const kept = `Its branch, ${checkout.branch}, is kept with everything committed on it${checkout.worktrees.length > 1 ? " in each repository" : ""}.`
      const cwd = deps.cwd(conversationId)
      if (deps.leaves && cwd && (await within(checkout.path, cwd))) {
        const { held } = await deps.worktrees!.removal(first!.path, conversationId)
        if (held) throw new Error(held)
        deps.leaves.ask(conversationId, first!.path)
        const main = checkout.path === first!.path ? first!.repoRoot : checkout.project
        return `When this turn ends, Mako moves this conversation, and this Thread's others in the worktree, to the same folder in the main checkout, ${main}, and removes the worktree, ${checkout.path}. ${kept} Finish this turn now and make no further edits in the worktree; from the next message you work in the main checkout.`
      }
      await deps.worktrees!.remove(first!.path)
      deps.changed()
      return `Removed this Thread's worktree, ${checkout.path}. ${kept}`
    },
  }
}

async function reply(work: () => Promise<string>) {
  try {
    return { content: [{ type: "text" as const, text: await work() }] }
  } catch (error) {
    return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] }
  }
}

/**
 * The worktree tools on a conversation's `mako` server. They act
 * on the calling conversation's Thread only. Mako adds no approval of its
 * own (a move is refused on a read-only access, `WorkspaceMoves`): the
 * harness's permission for MCP tools decides, and Mako's checks only keep the
 * work safe.
 */
export function registerWorkspaceTools(server: McpServer, tools: WorkspaceTools, conversationId: () => string): void {
  const none = z.object({}).strict()
  server.registerTool(
    "worktree_status",
    {
      description:
        "Call when you're unsure which checkout your edits land in, and before moving, bringing files, updating, merging or removing. Says whether this Session edits in the main checkout, in this Thread's worktree, in another Thread's worktree (a Fin started in its Apex's, which worktree_move leaves for one of its own), or in a worktree made outside Mako. A project folder holding several repositories is a main checkout too, with its repositories listed. Returns the folder with its branch and uncommitted files, and, in the main checkout, whose those changes are: how many changed files and lines are this Thread's (each line counts for its last writer), other Threads', the user's, might be this Thread's, or not attributed (changed before Mako tracked the checkout); this Thread's worktree with the commits on its branch, where it started, how far behind the branch new Threads start from it is, whether its work has landed in the main checkout's branch, and its pull request with one word for its checks (for a project folder holding several repositories, the worktree holds one per repository on the same branch, each listed with these under its name, which the pull_request_* tools take as repository); where a move you asked for stands, and in the worktree what it left to check (afterMove); and the originating main checkout's ignored paths: a count, those the recipe's carry names, and credentials and package folders this checkout lacks; ignored: true lists all, a big folder as folder/**.",
      inputSchema: z.object({ ignored: z.boolean().optional() }).strict(),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ ignored }) => reply(async () => toolText(await tools.status(conversationId(), { ignored: ignored === true })))
  )
  server.registerTool(
    "worktree_bring",
    {
      description: "Bring files from the originating main checkout into this Thread's existing worktree. After a move into it (worktree_status's afterMove): stayed: true brings the changes it left that might be this Thread's, once you've read them; files nobody could be named for may be the user's, so name each that's this Thread's in entries; putBack returns files it took that aren't. Ignored files: call when the recipe's carry changed after the worktree was created, when this Thread needs a one-off local file or output, or to make a linked entry this worktree's own before changing it. Leave entries out to bring the recipe's carry as it says, or name relative paths or patterns without changing the recipe. Copies by default, cloning large folders on supported volumes; link: true shares an entry with the main checkout, so a write there changes both. Copying an entry that's linked here makes it this worktree's own, keeping what was made in it here; other existing entries stay untouched. No file values are read or returned. Refuses outside paths and Python virtual environments. worktree_status lists the main checkout's ignored paths. Use prepare outputs for dependency folders whose matching inputs Mako should check.",
      inputSchema: z.object({
        entries: z.array(z.object({ path: checkoutPattern, link: z.boolean().optional() }).strict()).max(20).optional(),
        stayed: z.literal(true).optional(),
        putBack: z.array(z.string().min(1).max(1_000)).min(1).max(1_000).optional(),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ entries, stayed, putBack }) => reply(() => {
      if ([entries, stayed, putBack].filter((one) => one !== undefined).length > 1) throw new Error("Pass one of entries, stayed and putBack per call.")
      if (stayed) return tools.bringStayed(conversationId())
      if (putBack) return tools.putBack(conversationId(), putBack)
      return tools.bring(conversationId(), entries)
    })
  )
  server.registerTool(
    "worktree_move",
    {
      description:
        "Call when the user asks for this work on its own branch or in a worktree, or when you'd otherwise make a worktree or a copy of the checkout to keep work apart. Asks to move this Thread into its own worktree, so your edits stay out of the main checkout; for a project folder holding several repositories, that's one worktree per repository on one branch. Use this instead of `git worktree add`, `git checkout -b`, copying the checkout, a `--worktree` flag or a worktree tool of your own: Mako, its Changes panel and the recipe's checks see only this Thread's checkouts. Pass branch to name the new branch (the user's name for it, such as `alt`; Mako names one when left out) and base to start it from another commit, branch or tag, which needs a checkout with nothing uncommitted. Mako shows the branch in the app and brings the conversation along with this Thread's own uncommitted changes: each line whose last writer is this Thread, and the files it created, deleted or renamed. Other Threads' and the user's changes stay in the main checkout, so a checkout holding others' work is no reason not to move; lines that might be this Thread's and changes nobody can be named for stay, and after the move worktree_bring brings the ones you find are this Thread's. worktree_status says beforehand which is which. Afterwards Mako offers merging or a pull request. This Session and the Thread's other Sessions in this checkout move together, into the same worktree. Returns at once, saying what will come and what will stay. It goes without asking, as your own work, except on a read-only access, where it's refused. The move happens once your turn and theirs have ended, and the message you get in the worktree lists what came and what stayed.",
      inputSchema: z.object({
        branch: z.string().min(1).max(200).optional().describe("The new branch's name; it must not exist yet."),
        base: z.string().min(1).max(200).optional().describe("The commit, branch or tag to start it from; the checkout's own commit when left out."),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ branch, base }) => reply(() => tools.move(conversationId(), { ...branch && { branch }, ...base && { base } }))
  )
  server.registerTool(
    "worktree_update",
    {
      description:
        "Call when the user asks to update this branch from main, when your work needs what main has now, or before opening a pull request when worktree_status says the branch is behind. Fetches, then merges what the branch new Threads start from has (main, or origin/main when only it moved), or this Thread's target, into this Thread's worktree branch; the same Update the user has in the Git sidebar. base: when this work goes into another branch (a release branch, a branch it's stacked on), name it once: it's kept as the target for Update, pull_request_open's base and the Changes diff, then this merges from it; main's name clears it. Never rebases or force-pushes. Refused with uncommitted changes to tracked files, during another merge or rebase, or off the branch. When it stops on conflicts, the merge stays in progress and the result lists the files and how to finish it. A project folder holding several repositories updates each one's branch on its own: the result names each repository with what happened, and one that's refused or stops on conflicts doesn't keep the others from updating.",
      inputSchema: z.object({ base: z.string().min(1).max(200).optional().describe("The branch this Thread's work goes into from now on.") }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    ({ base }) => reply(() => tools.update(conversationId(), base))
  )
  server.registerTool(
    "worktree_merge",
    {
      description:
        "Call when the user asks to merge this Thread's work, or on full access when merging is the next step of its work. Merges the branch of this Thread's worktree into the branch the main checkout has out. Mako merges only when it's safe (everything on the branch committed, the main checkout clean and idle, no conflicts); otherwise it says what's in the way and changes nothing. A project folder holding several repositories merges every repository with commits together: each is checked first, and one that can't merge keeps all of them from merging. This merges on this computer; a pull request merges on GitHub with pull_request_merge. The branch and the worktree stay.",
      inputSchema: none,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    () => reply(() => tools.merge(conversationId()))
  )
  server.registerTool(
    "worktree_remove",
    {
      description:
        "Call when the user asks to clean up this Thread's worktree or to go back to the main checkout. Removes its folder. Called from inside the worktree, it removes it once your turn ends, and this Thread's conversations there go on in the same folder of the main checkout. Refused while anything else runs in it or anything in it is uncommitted. The branch stays with everything committed on it.",
      inputSchema: none,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    () => reply(() => tools.remove(conversationId()))
  )
}
