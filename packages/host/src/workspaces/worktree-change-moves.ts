import { randomUUID } from "node:crypto"
import { mkdir, readFile, realpath, rm } from "node:fs/promises"
import { basename, join } from "node:path"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import type { Git } from "@mako/git"
import type { ThreadStore } from "../threads/index.js"
import type { MoveHaste, MoveOutcome, MoveShares } from "../contracts/workspace-moves.js"
import { hostLog } from "../base/host-log.js"
import { projectRepositories } from "../git/index.js"
import { bringStayed, broughtSentence, MovePlanSchema, MoveRefused, moveByAuthor, previewShares, putBack, resumeMove, returnedSentence, stayedPaths, type AdjustHooks, type Adjuster, type MoveLedger, type MovePlan, type StayedPaths } from "./worktree-move.js"
import { membersOf, type Member, type Receipt, type WorktreeReceipts } from "./worktree-receipts.js"

interface WorktreeChangeMovesDeps {
  git: Git
  threads: ThreadStore
  /** Who changed what, once the journal is open (`ThreadWorktreeDeps.ledger`). */
  ledger: () => MoveLedger | undefined
  receipts: WorktreeReceipts
  /** Where move plans are kept, under `moves/`. */
  root: string
  /** Each receipt's `untold`, read without waiting, as a turn is sent; shared with the service, which reads them in. */
  untold: Map<string, string[]>
  /** A test's hook at each step of a move. */
  stepped: () => ((step: string) => void) | undefined
}

/** How many newer commits of the main checkout one move follows before it says the checkout won't stand still. */
const FOLLOWS = 5

/**
 * Moving a checkout's uncommitted changes into a Thread's worktree (`worktree-move.ts` divides and writes them), and
 * bringing or putting back afterwards what the move left or took. The receipt records each move; its plan stays under
 * `<worktrees root>/moves/<id>.json` while what stayed can still be brought.
 */
export class WorktreeChangeMoves {
  private readonly git: Git
  private readonly threads: ThreadStore
  private readonly ledger: () => MoveLedger | undefined
  private readonly receipts: WorktreeReceipts
  private readonly root: string
  private readonly untold: Map<string, string[]>
  private readonly stepped: () => ((step: string) => void) | undefined
  /** By conversation, its move under way: a host's start finishing one cut short and its agent's own retry take turns. */
  private readonly running = new Map<string, Promise<unknown>>()

  constructor(deps: WorktreeChangeMovesDeps) {
    this.git = deps.git
    this.threads = deps.threads
    this.ledger = deps.ledger
    this.receipts = deps.receipts
    this.root = deps.root
    this.untold = deps.untold
    this.stepped = deps.stepped
  }

  /**
   * Move this Thread's uncommitted work from the checkout the worktree was
   * made from into the worktree, which starts at the same commit: each line
   * its last writer is the Thread, its created, deleted and renamed files,
   * and with `bring`, what might be its and what nobody can be named for
   * (`worktree-move.ts`). The main checkout keeps everyone else's. A
   * repeated request answers the same. The main checkout moving to another
   * commit meanwhile is ordinary, since whoever works there updates it all
   * day: the worktree follows it there and the move plans again (`follow`).
   */
  moveChanges(conversationId: string, options: { thread?: string; bring?: boolean; haste?: MoveHaste } = {}): Promise<MoveOutcome> {
    return this.alone(conversationId, () => this.move(conversationId, options))
  }

  /** The changes a move left behind when it failed (`Receipt.unmoved`), brought now; undefined when none did. */
  async finishMove(conversationId: string): Promise<MoveOutcome | undefined> {
    return (await this.receipts.get(conversationId))?.unmoved === undefined ? undefined : this.moveChanges(conversationId)
  }

  private async alone<T>(conversationId: string, work: () => Promise<T>): Promise<T> {
    const before = this.running.get(conversationId)
    const mine = (async () => {
      await before?.catch(() => undefined)
      return work()
    })()
    this.running.set(conversationId, mine)
    try {
      return await mine
    } finally {
      if (this.running.get(conversationId) === mine) this.running.delete(conversationId)
    }
  }

  private async move(conversationId: string, options: { thread?: string; bring?: boolean; haste?: MoveHaste }): Promise<MoveOutcome> {
    const receipt = await this.receipts.get(conversationId)
    if (receipt?.state !== "ready") throw new Error("This conversation has no worktree to move changes into.")
    if (receipt.moved) {
      if ("stash" in receipt.moved) throw this.kept(receipt, receipt.moved.stash)
      return receipt.moved.outcome ?? legacyOutcome(receipt.moved.files)
    }
    if (receipt.moving && "stash" in receipt.moving) {
      // An earlier version's move through a stash was cut short: its changes are in that stash, or already here.
      await this.receipts.save({ ...receipt, moving: undefined, moved: { stash: receipt.moving.stash } })
      throw this.kept(receipt, receipt.moving.stash)
    }
    if (receipt.moving) {
      const finished = await this.finishPlan(receipt)
      if (finished) return finished
    }
    const ledger = this.ledger()
    // Without the journal nobody is named, so the Thread isn't needed to divide anything.
    const thread = options.thread ?? this.threads.journalPlacement(conversationId)?.thread ?? (ledger ? undefined : "")
    if (thread === undefined) throw new Error("Mako doesn't know this conversation's Thread, so it can't tell its changes from others'.")
    if (receipt.based) return this.basedMove(receipt, thread)
    for (let current = receipt, follows = 0; ; follows += 1) {
      try {
        return await this.moveOnce(current, thread, options)
      } catch (error) {
        const followed = error instanceof MoveRefused && follows < FOLLOWS ? await this.follow(current, thread, options.bring ?? false) : undefined
        if (followed?.outcome) return followed.outcome
        current = followed?.receipt ?? current
        if (followed?.again) continue
        await this.receipts.save({ ...current, moving: undefined, unmoved: error instanceof Error ? error.message : String(error) })
        throw error
      }
    }
  }

  /**
   * After a refused move: the worktree brought to the commit the main checkout is on now, for the move to plan again
   * there. The worktree goes only forward, onto commits its branch has nothing beside, and Git refuses to where that
   * would overwrite a file changed in it. Where it can't follow (the checkout went to an unrelated branch) and this
   * Thread changed nothing there, nothing is left to bring and the move is done, its worktree at the commit it was made
   * from (`outcome`). The refusal stands when the checkout hasn't moved, or changes of the Thread's would be left.
   */
  private async follow(receipt: Receipt, thread: string, bring: boolean): Promise<{ receipt: Receipt; again?: boolean; outcome?: MoveOutcome } | undefined> {
    // A branch that was there before the Thread is never carried forward by a move.
    if (receipt.adopted || receipt.members?.some((member) => member.adopted)) return undefined
    const members = membersOf(receipt)
    const heads = new Map<string, string>()
    let stuck = false
    for (const { repoRoot, path, base } of members) {
      const [head, at] = await Promise.all([this.git.output(repoRoot, ["rev-parse", "HEAD"]), this.git.output(path, ["rev-parse", "HEAD"])])
      if (head === base && at === base) continue
      const forward = await this.git.succeeds(path, ["merge-base", "--is-ancestor", at, head]) && (at === head || await this.git.succeeds(path, ["-c", "core.hooksPath=/dev/null", "merge", "--ff-only", "-q", head]))
      if (forward) heads.set(path, head)
      else stuck = true
    }
    if (!heads.size && !stuck) return undefined
    const at = (member: Member): string => heads.get(member.path) ?? member.base
    const followed: Receipt = {
      ...receipt,
      moving: undefined,
      base: receipt.members ? receipt.base : at(members[0]!),
      ...receipt.members && { members: receipt.members.map((member) => ({ ...member, base: at(member) })) },
    }
    if (heads.size) {
      await this.receipts.save(followed)
      this.threads.rebranchWorktree(receipt.path, receipt.branch, heads)
      hostLog("worktree-move", "the worktree followed the main checkout to its newer commit", { conversation: receipt.conversation, repositories: heads.size })
    }
    if (!stuck) return { receipt: followed, again: true }
    if (bring) return { receipt: followed }
    await this.ledger()?.settled(members.map(({ repoRoot }) => repoRoot))
    const shares = await this.threadShares(thread, receipt.source).catch(() => undefined)
    if (!shares || shares.thread.files + (shares.likely?.files ?? 0) > 0) return { receipt: followed }
    return { receipt: followed, outcome: await this.nothingCame(followed, shares) }
  }

  private async moveOnce(receipt: Receipt, thread: string, options: { bring?: boolean; haste?: MoveHaste }): Promise<MoveOutcome> {
    const id = randomUUID()
    await this.receipts.save({ ...receipt, moving: { id } })
    try {
      const plan = await moveByAuthor({
        git: this.git,
        ledger: this.ledger(),
        id,
        thread,
        branch: receipt.branch,
        project: receipt.repoRoot,
        members: membersOf(receipt),
        bring: options.bring ?? false,
        ...options.haste && { by: options.haste.by },
        save: (plan) => (plan ? this.savePlan(plan) : this.dropPlan(id)),
        log: (message, facts) => hostLog("worktree-move", message, { conversation: receipt.conversation, ...facts }),
        stepped: this.stepped(),
      })
      await this.recordMove(receipt, plan)
      return plan.outcome
    } catch (error) {
      await this.receipts.save({ ...receipt, moving: undefined })
      throw error
    }
  }

  /**
   * A move into a worktree made from the base it named: what's uncommitted in the checkout it left was made on another
   * commit, so nothing comes, and what stays is said as a move's outcome. The Thread's own changes there would be lost
   * from its sight, so a move that finds some (made after `wantBranch` looked) is refused, its worktree given back.
   */
  private async basedMove(receipt: Receipt, thread: string): Promise<MoveOutcome> {
    const shares = thread ? await this.threadShares(thread, receipt.source).catch(() => undefined) : undefined
    const own = (shares?.thread.files ?? 0) + (shares?.likely?.files ?? 0)
    if (own) throw new Error(`This Thread changed ${own === 1 ? "a file" : `${own} files`} in ${basename(receipt.source)} after asking to start from ${receipt.from ?? "another commit"}, made on another commit, so it didn't move. Commit them, or move without base.`)
    return this.nothingCame(receipt, shares)
  }

  /** Records a move that brought nothing: what `shares` counts of the source checkout stays there. */
  private async nothingCame(receipt: Receipt, shares: MoveShares | undefined): Promise<MoveOutcome> {
    const none = { files: 0, lines: 0, paths: [] }
    const outcome: MoveOutcome = {
      came: none,
      stayed: { others: shares?.others ?? none, person: shares?.person ?? none, uncertain: shares?.uncertain ?? none, unattributed: shares?.unattributed ?? none },
      split: [],
      brought: false,
      unstaged: [],
    }
    await this.receipts.save({ ...receipt, moving: undefined, unmoved: undefined, moved: { files: 0, outcome } })
    return outcome
  }

  /**
   * How the uncommitted changes of `folder`'s project divide for this
   * conversation's Thread, as a move would take them. The journal isn't
   * asked to settle: this is what it has heard so far.
   */
  async shares(conversationId: string, folder: string): Promise<MoveShares | undefined> {
    const thread = this.threads.journalPlacement(conversationId)?.thread
    return thread ? this.threadShares(thread, folder) : undefined
  }

  /** `shares` for a Thread by its id. */
  async threadShares(thread: string, folder: string): Promise<MoveShares | undefined> {
    const source = await realpath(folder).catch(() => folder)
    const repoRoot = await this.git.output(source, ["rev-parse", "--show-toplevel"]).catch(() => "")
    const found = repoRoot ? { roots: [repoRoot] } : await projectRepositories(this.git, source)
    if (!("roots" in found) || !found.roots.length) return undefined
    return previewShares(this.git, this.ledger(), repoRoot || source, found.roots, thread)
  }

  /** What moving changes into this conversation's worktree did; null before a move, or for one by an earlier version. */
  async moveOutcome(conversationId: string): Promise<MoveOutcome | null> {
    const moved = (await this.receipts.get(conversationId))?.moved
    return moved && "outcome" in moved && moved.outcome ? moved.outcome : null
  }

  /**
   * "Bring these" after a move: what might be the Thread's and what nobody
   * can be named for follow it into the worktree, from where the move left
   * them. Returns the move's outcome now, the files that came, and the files
   * either checkout changed since, which stayed. `by: "agent"`: the Thread's
   * agent asked with worktree_bring and reads what came in its answer, so its
   * next turn isn't told again, unless `tell` (a restart finished it).
   * `only`: just those that stayed, project-relative (`stayed` lists them);
   * every one when left out, as the app's button does.
   */
  async bringStayed(conversationId: string, options: { by?: Adjuster; tell?: boolean; only?: readonly string[] } = {}): Promise<{ outcome: MoveOutcome; came: string[]; left: string[] }> {
    const by = options.by ?? "person"
    const receipt = await this.receipts.get(conversationId)
    const moved = receipt?.moved && "files" in receipt.moved ? receipt.moved : undefined
    if (!receipt || !moved?.outcome) throw new Error("This conversation's worktree has no move whose changes stayed behind.")
    if (moved.outcome.brought) return { outcome: moved.outcome, came: [], left: [] }
    const plan = moved.id ? await this.readPlan(moved.id) : undefined
    if (!plan) throw new Error("Mako no longer has what this move left behind, so nothing more can come from it.")
    const result = await bringStayed(this.git, this.ledger(), plan, receipt.repoRoot, (message, facts) => hostLog("worktree-move", message, { conversation: conversationId, ...facts }), this.adjustHooks(), by, options.only)
    if (result.came.length) this.ledger()?.moved?.({ thread: plan.thread, kind: "bring", files: result.came.length, guessed: 0, offered: 0 })
    await this.keepPlan(result.plan)
    const told = result.came.length > 0 && (by === "person" || options.tell) ? broughtSentence(result.came, by) : undefined
    await this.receipts.save(this.tell({ ...receipt, moved: { ...moved, files: result.plan.outcome.came.files, outcome: result.plan.outcome } }, told))
    return { outcome: result.plan.outcome, came: result.came, left: result.left }
  }

  /** What this conversation's move left that can still be brought, by kind (`stayedPaths`); none before a move. */
  async stayed(conversationId: string): Promise<StayedPaths> {
    const receipt = await this.receipts.get(conversationId)
    const moved = receipt?.moved && "files" in receipt.moved ? receipt.moved : undefined
    const plan = moved?.outcome && !moved.outcome.brought && moved.id ? await this.readPlan(moved.id).catch(() => undefined) : undefined
    return receipt && plan ? stayedPaths(plan, receipt.repoRoot) : { uncertain: [], unattributed: [] }
  }

  /**
   * "Put back" after a move: `paths` (project-relative) that came go back to
   * the main checkout as it had them, and the worktree to its base. Returns
   * the move's outcome now, the files that went back, and the files either
   * checkout changed since, which stayed. `by` and `tell` as `bringStayed`'s.
   */
  async putBack(conversationId: string, paths: readonly string[], options: { by?: Adjuster; tell?: boolean } = {}): Promise<{ outcome: MoveOutcome; returned: string[]; left: string[] }> {
    const by = options.by ?? "person"
    const receipt = await this.receipts.get(conversationId)
    const moved = receipt?.moved && "files" in receipt.moved ? receipt.moved : undefined
    if (!receipt || !moved?.outcome) throw new Error("This conversation's worktree has no move to put files back from.")
    const plan = moved.id ? await this.readPlan(moved.id) : undefined
    if (!plan) throw new Error("Mako no longer has what this move took, so its files can't be put back from here. Its backup ref still holds the main checkout as it was.")
    const result = await putBack(this.git, this.ledger(), plan, receipt.repoRoot, paths, (message, facts) => hostLog("worktree-move", message, { conversation: conversationId, ...facts }), this.adjustHooks(), by)
    const guessed = new Set(plan.outcome.likely?.paths ?? [])
    if (result.returned.length) this.ledger()?.moved?.({ thread: plan.thread, kind: "put-back", files: result.returned.length, guessed: result.returned.filter((path) => guessed.has(path)).length, offered: 0 })
    await this.keepPlan(result.plan)
    const told = result.returned.length > 0 && (by === "person" || options.tell) ? returnedSentence(result.returned, by) : undefined
    await this.receipts.save(this.tell({ ...receipt, moved: { ...moved, files: result.plan.outcome.came.files, outcome: result.plan.outcome } }, told))
    return { outcome: result.plan.outcome, returned: result.returned, left: result.left }
  }

  /**
   * What the person changed in this conversation's worktree since its agent
   * last heard, for the note its next turn opens with. Given once: the
   * receipt forgets them in the background.
   */
  notices(conversationId: string): string[] {
    const lines = this.untold.get(conversationId)
    if (!lines) return []
    this.untold.delete(conversationId)
    void this.receipts.get(conversationId)
      .then((receipt) => receipt && this.receipts.save({ ...receipt, untold: receipt.untold?.filter((line) => !lines.includes(line)) }))
      .catch((error: Error) => hostLog("worktree-move", "couldn't record that the agent heard", { conversation: conversationId, error: error.message }))
    return lines
  }

  /** `receipt` with `line` added to what its agent hasn't heard. */
  private tell(receipt: Receipt, line: string | undefined): Receipt {
    if (!line) return receipt
    const untold = [...(receipt.untold ?? []), line]
    this.untold.set(receipt.conversation, untold)
    return { ...receipt, untold }
  }

  private adjustHooks(): AdjustHooks {
    return { save: (plan) => this.savePlan(plan), stepped: (step) => this.stepped()?.(step) }
  }

  /** A move a stopped host left under way, finished or undone, once nothing else moves this conversation's changes. */
  finishCutShort(conversationId: string): Promise<MoveOutcome | undefined> {
    return this.alone(conversationId, async () => {
      const receipt = await this.receipts.get(conversationId)
      return receipt?.moving && "id" in receipt.moving ? this.finishPlan(receipt) : undefined
    })
  }

  /** A move whose plan was saved, finished or undone; undefined when it never wrote its plan, so nothing was written. */
  private async finishPlan(receipt: Receipt): Promise<MoveOutcome | undefined> {
    const id = receipt.moving && "id" in receipt.moving ? receipt.moving.id : undefined
    const plan = id ? await this.readPlan(id) : undefined
    if (!plan) {
      await this.receipts.save({ ...receipt, moving: undefined })
      return undefined
    }
    try {
      const done = await resumeMove(this.git, this.ledger(), plan, (message, facts) => hostLog("worktree-move", message, { conversation: receipt.conversation, ...facts }))
      await this.recordMove(receipt, done)
      return done.outcome
    } catch (error) {
      await this.dropPlan(plan.id)
      await this.receipts.save({ ...receipt, moving: undefined })
      throw error
    }
  }

  /** Record what the move did. */
  private async recordMove(receipt: Receipt, plan: MovePlan): Promise<void> {
    const { came, likely, stayed } = plan.outcome
    this.ledger()?.moved?.({ thread: plan.thread, kind: "move", files: came.files, guessed: likely?.files ?? 0, offered: stayed.uncertain.files + stayed.unattributed.files })
    await this.keepPlan({ ...plan, step: "done" })
    await this.receipts.save({ ...receipt, moving: undefined, unmoved: undefined, moved: { files: plan.outcome.came.files, id: plan.id, outcome: plan.outcome } })
  }

  /** A done move's plan stays only while what stayed can still be brought, or what came on timing alone put back. */
  private async keepPlan(plan: MovePlan): Promise<void> {
    const bringable = !plan.brought && plan.repositories.some((repository) => repository.bring.length)
    if (bringable || plan.outcome.likely?.files) await this.savePlan(plan)
    else await this.dropPlan(plan.id)
  }

  private kept(receipt: Receipt, stash: string, cause?: unknown): Error {
    const where = receipt.members ? "each repository's own stash" : "the main checkout's stash"
    return new Error(`The worktree couldn't take the changes, so they're kept in ${where} as "${stash}".`, { cause })
  }

  private plans(): string {
    return join(this.root, "moves")
  }

  private async savePlan(plan: MovePlan): Promise<void> {
    await mkdir(this.plans(), { recursive: true, mode: 0o700 })
    await writeFileAtomically(join(this.plans(), `${plan.id}.json`), JSON.stringify(plan), { mode: 0o600 })
  }

  async readPlan(id: string): Promise<MovePlan | undefined> {
    const text = await readFile(join(this.plans(), `${id}.json`), "utf8").catch(() => null)
    return text === null ? undefined : MovePlanSchema.parse(JSON.parse(text))
  }

  private async dropPlan(id: string): Promise<void> {
    await rm(join(this.plans(), `${id}.json`), { force: true })
  }
}

/** What a move by an earlier version told: a count of files, with no word on what stayed. */
function legacyOutcome(files: number): MoveOutcome {
  const none = { files: 0, lines: 0, paths: [] }
  return { came: { files, lines: 0, paths: [] }, stayed: { others: none, person: none, uncertain: none, unattributed: none }, split: [], brought: true, unstaged: [] }
}
