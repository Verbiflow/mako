import { realpath } from "node:fs/promises"
import { isAbsolute, join, relative } from "node:path"
import { hostLog } from "../base/host-log.js"
import { present } from "../base/present.js"
import type { ForkInput } from "../contracts/conversation-control.js"
import type { LiveSnapshot } from "../contracts/live-conversations.js"
import type { MoveHaste, MoveOutcome } from "../contracts/workspace-moves.js"
import type { WorkspaceConversations } from "./conversations.js"
import type { ThreadWorktreeService } from "./thread-worktrees.js"

/** How long a move waits for what Mako is finishing in the conversation, such as the checkpoint after a turn. */
const SETTLE_MS = 15_000
/**
 * How long a move that made its worktree waits for a turn the conversation began meanwhile, as long as Mako believes
 * held work (`HELD_WORK_CEILING_MS`); past it, the worktree is given back and the move forks.
 */
const TURN_MS = 6 * 60 * 60_000

export interface ConversationMoveDeps {
  conversations: Pick<WorkspaceConversations, "snapshot" | "relocation" | "relocationWithin" | "relocate" | "resumeMoved" | "fork" | "historyReady">
  worktrees: Pick<ThreadWorktreeService, "joinFolder" | "prepareFork" | "moveChanges" | "attach" | "abandon">
  /** The Thread a conversation's journal is placed in, whose changes move. */
  threadOf?(conversationId: string): string | undefined
  warn(message: string, facts: Record<string, string>): void
}

/** A conversation brought into its Thread's worktree. */
export interface MovedConversation {
  /** The conversation that goes on there: the same one when `relocated`, else its fork. */
  conversation: LiveSnapshot
  /** Uncommitted files of the main checkout that came along. */
  moved: number
  /** What came and what stayed, when the move made the worktree. */
  outcome?: MoveOutcome
  relocated: boolean
  /** Why the checkout's changes stayed behind, when the move went on without them (`partly`). */
  unmoved?: string
  /** Why the harness didn't resume the same session there, when it was tried and the move forked instead. */
  refused?: string
}

/**
 * Bring a conversation into its Thread's worktree, making one (and moving
 * the checkout's changes) when it has none; `project`, a folder around the
 * conversation's, is what the worktree is made of. `enter` puts the
 * conversation, under `owner`'s id, in the folder it gets; when it gives
 * nothing back, a worktree made for it is taken back and nothing moves.
 * `alongside` runs with what `enter` gave once the worktree is the Thread's,
 * at the same time as the changes move: this returns once both have settled,
 * so neither is left running. When the changes couldn't come, `unmoved` says why.
 */
async function intoWorktree<T, A = undefined>(deps: ConversationMoveDeps, id: string, owner: string, project: string | undefined, bring: boolean, enter: (cwd: string) => T | undefined | Promise<T | undefined>, haste?: MoveHaste, alongside?: (entered: T) => Promise<A>): Promise<{ entered: T; moved: number; outcome?: MoveOutcome; unmoved?: Error; beside?: A } | undefined> {
  const source = deps.conversations.snapshot(id)
  if (!source) throw new Error("Open the conversation before moving it into a worktree.")
  // A Thread has one worktree: a Session moving in once it exists joins it, and nothing moves with it.
  const joined = await deps.worktrees.joinFolder(id, owner, source.session.cwd)
  if (joined) {
    const entered = await enter(joined)
    if (entered === undefined) return undefined
    return { entered, moved: 0, ...alongside && { beside: await alongside(entered) } }
  }
  const from = project ?? source.session.cwd
  const worktree = await deps.worktrees.prepareFork(id, owner, from, source.session.title)
  const inside = relative(await realpath(from), await realpath(source.session.cwd))
  const nested = inside && !inside.startsWith("..") && !isAbsolute(inside) ? join(worktree.cwd, inside) : worktree.cwd
  let entered: T | undefined
  try {
    entered = await enter(await present(nested) ? nested : worktree.cwd)
  } catch (error) {
    await deps.worktrees.abandon(owner).catch(() => undefined)
    throw error
  }
  if (entered === undefined) {
    await deps.worktrees.abandon(owner).catch(() => undefined)
    return undefined
  }
  // The conversation is there before anything moves, so a refused one leaves the checkout untouched. The worktree is
  // the Thread's before anything starts in it, so a session resumed alongside launches with the Thread's environment
  // (its ports and data folder are the Thread's app, found by its worktree), not a stray folder's.
  await deps.worktrees.attach(owner)
  const there = entered
  const thread = deps.threadOf?.(id)
  const [moving, beside] = await Promise.allSettled([
    deps.worktrees.moveChanges(owner, { ...thread && { thread }, bring, ...haste && { haste } }),
    (async () => alongside?.(there))(),
  ])
  const unmoved = moving.status === "rejected" ? moving.reason instanceof Error ? moving.reason : new Error(String(moving.reason)) : undefined
  if (beside.status === "rejected") throw unmoved ?? beside.reason
  if (moving.status === "rejected") return { entered: there, moved: 0, unmoved, ...beside.value !== undefined && { beside: beside.value } }
  return { entered: there, moved: moving.value.came.files, outcome: moving.value, ...beside.value !== undefined && { beside: beside.value } }
}

/** Until when a move Mako carries out once the conversation is idle waits on it: a turn's length, or a haste's deadline. */
function turnDeadline(haste?: MoveHaste): number {
  return haste ? haste.by : Date.now() + TURN_MS
}

/**
 * Relocate the conversation into `cwd`, the worktree its move just made. A turn it began while the worktree was made
 * (its queued message, a Fin's next word from its Apex) is waited out, and the worktree, with the branch its agent
 * asked for, is kept for it: given back, the branch went with it, and the fork that followed archived the Session a
 * Fin's work was in (2026-11-18, model-load and transcript-render). A move in haste waits only until its deadline, as
 * its Mac is going off. Undefined when it still can't go as itself.
 */
async function relocateOnceIdle(deps: ConversationMoveDeps, id: string, cwd: string, haste?: MoveHaste): Promise<{ from: string } | undefined> {
  const deadline = turnDeadline(haste)
  let told = false
  for (;;) {
    const from = await deps.conversations.relocate(id, cwd)
    if (from !== undefined) return { from }
    const left = deadline - Date.now()
    if (left <= 0 || deps.conversations.relocation(id).kind !== "wait") return undefined
    if (!told) hostLog("workspace", "the conversation got busy while its worktree was made; it moves once its turn ends", { conversation: id })
    told = true
    if ((await deps.conversations.relocationWithin(id, left)).kind !== "now") return undefined
  }
}

/** What a move says of changes that couldn't come. */
const left = ({ unmoved }: { unmoved?: Error }): Pick<MovedConversation, "unmoved"> => unmoved ? { unmoved: unmoved.message } : {}

/**
 * Move a conversation into its Thread's worktree. As it is, when its harness
 * goes on in another folder (`resume.elsewhere`) and the move goes on from
 * its last answer: the session resumes there before this returns, once the
 * worktree is the Thread's, so it starts with the worktree's environment, and
 * while the changes move, since neither needs the other. Something still
 * going on in it, such as background tasks, refuses the move after a short
 * wait rather than splitting the conversation. Otherwise, or when that resume
 * fails, as a fork from `input`'s point once the changes have arrived (the
 * harness's own fork where it goes on elsewhere, its transcript otherwise),
 * the conversation left as it was in its own folder. With no
 * `input`, as when it has no answer of its own yet, it moves only as itself.
 * `waitTurn`: Mako carries the move out once the conversation is idle (the
 * agent's, or the person's queued while it was busy), so what it is still
 * finishing, or a turn it began while its worktree was made, is waited out
 * rather than refused or forked around. `partly`: the conversation goes on in
 * the worktree even when the changes couldn't come, which `unmoved` says, for
 * an agent that is told and can bring them; otherwise that fails the move.
 */
export async function moveIntoWorktree(deps: ConversationMoveDeps, id: string, input: ForkInput | undefined, project?: string, bring = false, haste?: MoveHaste, waitTurn = false, partly = false): Promise<MovedConversation> {
  /** Fork it into the worktree instead, since it couldn't go as itself because it `why`. */
  const fork = async (why: string, project?: string) => {
    if (!input) throw new Error(`It has no answer of its own to fork from, and it ${why}.`)
    await deps.conversations.historyReady(id)
    const forked = await intoWorktree(deps, id, input.id, project, bring, (cwd) => deps.conversations.fork(id, input, cwd), haste)
    if (!forked) throw new Error("The conversation couldn't be forked into the worktree.")
    if (forked.unmoved && !partly) throw forked.unmoved
    return forked
  }
  const last = deps.conversations.snapshot(id)?.requests.filter((request) => request.status === "completed").at(-1)
  const moves = !input || (input.move && input.point.kind === "run" && input.point.requestId === last?.id)
  const relocation = moves ? await deps.conversations.relocationWithin(id, waitTurn ? Math.max(0, turnDeadline(haste) - Date.now()) : SETTLE_MS) : undefined
  if (relocation?.kind === "wait")
    throw new Error(`This session ${relocation.reason}, so it can't move onto its own branch yet. Move it once that's done.`)
  if (relocation?.kind !== "now") {
    if (relocation) deps.warn("the conversation can't go on in another folder, so it was forked into the worktree", { conversation: id, reason: relocation.reason })
    const forked = await fork(relocation?.reason ?? "was asked to fork", project)
    return { conversation: forked.entered, moved: forked.moved, outcome: forked.outcome, ...left(forked), relocated: false }
  }
  // Only a move Mako carries out once the conversation is idle waits out a turn begun meanwhile (`relocateOnceIdle`); the
  // person's move, chosen while nothing held it, forks at once, as it always did. Made in haste as the Mac goes off, it isn't resumed here to prove it: the cloud resumes it where it goes, and if
  // the Thread stays, its next start here does.
  const prove = haste ? undefined : (entered: { from: string }) => deps.conversations.resumeMoved(id, entered.from)
  const placed = await intoWorktree(deps, id, id, project, bring, async (cwd) => {
    if (waitTurn) return relocateOnceIdle(deps, id, cwd, haste)
    const from = await deps.conversations.relocate(id, cwd)
    return from === undefined ? undefined : { from }
  }, haste, prove)
  if (!placed) {
    deps.warn("the conversation couldn't go on in its worktree as itself, so it was forked there", { conversation: id, reason: "busy before it moved" })
    const forked = await fork("got busy while its worktree was made", project)
    return { conversation: forked.entered, moved: forked.moved, outcome: forked.outcome, ...left(forked), relocated: false }
  }
  if (placed.unmoved && !partly) throw placed.unmoved
  const refused = placed.beside
  const conversation = deps.conversations.snapshot(id)
  if (!refused && conversation) return { conversation, moved: placed.moved, outcome: placed.outcome, ...left(placed), relocated: true }
  const reason = refused ?? "The conversation closed during the move."
  deps.warn("the moved conversation didn't resume in the worktree, so it was forked there", { conversation: id, reason })
  // The worktree is the Thread's now, so the fork joins it; the changes arrived before the refusal was read.
  const forked = await fork("didn't resume there")
  return { conversation: forked.entered, moved: placed.moved, outcome: placed.outcome, ...left(placed), relocated: false, refused: reason }
}
