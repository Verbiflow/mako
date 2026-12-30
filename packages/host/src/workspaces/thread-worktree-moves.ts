import { randomUUID } from "node:crypto"
import type { SessionSettings } from "@mako/sessions/settings"
import type { ForkInput } from "../contracts/conversation-control.js"
import { pathInside } from "../contracts/worktree-paths.js"
import type { MovedPaths } from "../contracts/file-references.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { LiveSnapshot } from "../contracts/live-conversations.js"
import type { Actor } from "../contracts/thread-identity.js"
import { moveIntoWorktree, type ConversationMoveDeps, type MovedConversation } from "./conversation-move.js"
import type { WorkspaceConversations } from "./conversations.js"
import type { MoveHaste, MoveOutcome, WorkspaceMoveHold, WorkspaceMoveTarget } from "../contracts/workspace-moves.js"
import { outcomeSentences } from "./worktree-move.js"
import type { MoveSource, WorkspaceMoves } from "./moves.js"
import type { PlannedCheckout } from "./thread-worktrees.js"

type WorkspaceMoved = Extract<HostEvent, { type: "workspace-moved" }>

export interface ThreadWorktreeMoveDeps {
  conversations: ConversationMoveDeps["conversations"] & Pick<WorkspaceConversations, "session" | "summaries" | "submit">
  worktrees: ConversationMoveDeps["worktrees"] & {
    /** The Thread's checkout, once its worktree is made (`ThreadWorktreeService`). */
    threadCheckout(conversationId: string): { path: string } | undefined
    /** The worktree a move onto its own branch would make now, with nothing made (`ThreadWorktreeService.plannedCheckout`). */
    plannedCheckout?(conversationId: string, cwd: string, name: string | undefined): Promise<PlannedCheckout | undefined>
    ofConversation(conversationId: string): { branch: string } | undefined
  }
  /** The Thread a conversation's journal is placed in. */
  threadOf(conversationId: string): string | undefined
  archived(conversationId: string): boolean
  /** Whether it's a Fin that was stopped: nothing of Mako's starts its turns again. */
  stopped?(conversationId: string): boolean
  /** Archive a conversation a move forked from. */
  archive(conversationId: string): void
  moved(event: WorkspaceMoved): void
  /** The tuning a carry-on turn starts with, resolved as a launch would. */
  launch(harness: string, cwd: string, tuning: SessionSettings | undefined): Promise<SessionSettings | undefined>
  /** Files the Thread used whose paths changed beyond its checkout's root (`Attribution.movedPaths`); undefined while its journal isn't open. */
  movedPaths?(thread: string, from: string, to: string): Promise<MovedPaths | undefined>
  warn(message: string, facts: Record<string, string>): void
}

/** How long the notice waits for the paths that changed; the agent is told without them past this. */
const MOVED_PATHS_MS = 3_000

/** Who tells an agent how its move went. */
const MOVES_ACTOR: Actor = { kind: "service", name: "workspace" }

/** Whether a message came from here: an agent hearing where its move left it. */
const toldOfMove = (actor: Actor | undefined): boolean => actor?.kind === "service" && actor.name === "workspace"

/**
 * The part of a move's notice that a root's change doesn't say: the old
 * root's paths are the new root's now, except for files renamed since the
 * agent used them and files that stayed behind.
 */
export function movedPathsNotice(paths: MovedPaths): string {
  const lines = [`Paths under ${paths.root.from} are under ${paths.root.to} now.`]
  if (paths.renamed.length) lines.push("", "Renamed since you last used them:", ...paths.renamed.map(({ was, now }) => `- ${was} is ${now} now`))
  if (paths.stayed.length) lines.push("", `Still only in ${paths.root.from}, not on this branch:`, ...paths.stayed.map((path) => `- ${path}`))
  if (paths.more) lines.push(`…and ${paths.more} more.`)
  return lines.join("\n")
}

/** The settings its last finished turn ran on. */
const lastTuning = ({ requests }: LiveSnapshot): SessionSettings | undefined => requests.filter((request) => request.status === "completed").at(-1)?.tuning

/**
 * A conversation as `WorkspaceMoves` weighs it: busy with a turn, or waiting
 * on what else holds its move. One that is only on disk runs nothing, so it
 * isn't read in to be asked.
 */
export function moveSource(conversations: Pick<WorkspaceConversations, "session" | "loaded" | "snapshot" | "relocation" | "turnCut">, id: string): MoveSource | undefined {
  const stored = conversations.session(id)
  if (!stored || stored.status === "closed") return undefined
  const source: MoveSource = { cwd: stored.cwd, harness: stored.harness, busy: false }
  if (stored.title) source.title = stored.title
  if (conversations.turnCut(id)) source.cut = true
  if (!conversations.loaded(id)) return source
  const snapshot = conversations.snapshot(id)
  if (!snapshot || snapshot.session.status === "closed") return undefined
  const { session, requests } = snapshot
  source.busy = session.status === "starting" || session.status === "running" ||
    requests.some((request) => request.status === "queued" || request.status === "dispatching")
  const relocation = conversations.relocation(id)
  if (relocation.kind === "wait") source.waiting = relocation.reason
  return source
}

/**
 * What the person's move of the Thread on screen meets now: the Session
 * there when it is live and still open here, else the Thread's Sessions
 * around the folder the viewer shows.
 */
export function moveHold(
  conversations: Pick<WorkspaceConversations, "session">,
  thread: ThreadWorktreeMoves | undefined,
  moves: Pick<WorkspaceMoves, "hold">,
  target: WorkspaceMoveTarget,
): WorkspaceMoveHold {
  const lead = target.conversation && conversations.session(target.conversation) ? target.conversation : undefined
  const companions = !thread ? [] : lead ? thread.companions(lead) : thread.around(target.thread, target.cwd)
  return moves.hold(lead, companions)
}

/**
 * Moving a Thread's Sessions into its worktree, one at a time; when each
 * goes is `WorkspaceMoves`'s to decide.
 */
export class ThreadWorktreeMoves {
  private readonly deps: ThreadWorktreeMoveDeps

  constructor(deps: ThreadWorktreeMoveDeps) {
    this.deps = deps
  }

  /**
   * The Thread's other open Sessions editing in the same checkout as this
   * one, in a folder around it or inside it. Archived ones, such as those a
   * move left behind, and those in the Thread's worktree already stay put.
   */
  companions(id: string): string[] {
    const thread = this.deps.threadOf(id)
    const cwd = this.deps.conversations.session(id)?.cwd
    return thread && cwd ? this.around(thread, cwd, id) : []
  }

  /** `companions` of a Session of `thread` in `cwd`, `lead` when it is live; the viewer shows one that isn't yet. */
  around(thread: string, cwd: string, lead?: string): string[] {
    const members = this.deps.conversations.summaries()
      .filter(({ session }) => session.id !== lead && session.status !== "closed" && this.deps.threadOf(session.id) === thread &&
        !this.deps.archived(session.id))
    const anchor = lead ?? members[0]?.session.id
    const worktree = anchor ? this.deps.worktrees.threadCheckout(anchor)?.path : undefined
    return members
      .filter(({ session }) => (pathInside(cwd, session.cwd) || pathInside(session.cwd, cwd)) && !(worktree && pathInside(worktree, session.cwd)))
      .map(({ session }) => session.id)
  }

  /** Where a Thread's move starts from: the outermost folder among this Session's and its companions', so the worktree is the whole project's. */
  project(id: string): string | undefined {
    const cwd = this.deps.conversations.session(id)?.cwd
    if (!cwd) return undefined
    return this.companions(id)
      .map((other) => this.deps.conversations.session(other)?.cwd ?? cwd)
      .reduce((outer, folder) => pathInside(folder, outer) ? folder : outer, cwd)
  }

  /**
   * The worktree this conversation's move onto its own branch, as the Session it begins with, would make now: from the
   * folder around it and its companions (`project`), named by its title, as `carry` makes it. Nothing is made.
   */
  planned(id: string, project?: string): Promise<PlannedCheckout | undefined> {
    const session = this.deps.conversations.session(id)
    if (!session || !this.deps.worktrees.plannedCheckout) return Promise.resolve(undefined)
    return this.deps.worktrees.plannedCheckout(id, project ?? this.project(id) ?? session.cwd, session.title)
  }

  /** Move one conversation into its Thread's worktree (`conversation-move.ts`); `bring` takes the changes that stay otherwise too. */
  move(id: string, input: ForkInput | undefined, project?: string, bring = false, haste?: MoveHaste, waitTurn = false, partly = false): Promise<MovedConversation> {
    return moveIntoWorktree(this.deps, id, input, project, bring, haste, waitTurn, partly)
  }

  /**
   * Carry one of a Thread's Sessions into its worktree, once its turn and its
   * companions' ended. The `lead` is the Session the move began with: the
   * worktree is made around its folder and its companions', and the others
   * join it, following `after`, where the lead goes on. A fork leaves the
   * Session it came from archived. `tell` sends its agent, which had asked
   * to move, a message to carry on there; the rest start no turn. The
   * person's own move (`input`) is announced by the window that made it,
   * which also archives what it leaves, unless it was `queued` while the
   * Thread was busy: then nothing waits for it, so it is announced here as an
   * agent's is, and a fork from an answer goes on from the latest one, so the
   * turn it waited out comes too. `bring`: the person chose to bring
   * what might be the Thread's and what nobody can be named for too. `asItself`: it goes as the same session or not
   * at all, never as a fork, as a handoff's paused turn needs to go on in that session. `waitTurn`: the agent asked to
   * move and this is Mako moving it, so a turn it begins while the worktree is made is waited out (`moveIntoWorktree`).
   */
  async carry(id: string, how: { lead: boolean; tell: boolean; after?: string; input?: ForkInput; queued?: boolean; bring?: boolean; asItself?: boolean; haste?: MoveHaste; waitTurn?: boolean }): Promise<LiveSnapshot> {
    const source = this.deps.conversations.snapshot(id)
    if (!source) throw new Error("The conversation closed before it could move onto its own branch.")
    const title = source.session.title || "Untitled conversation"
    const last = source.requests.filter((request) => request.status === "completed").at(-1)
    const chosen = how.queued && how.input?.point.kind === "run" && last ? { ...how.input, point: { kind: "run" as const, requestId: last.id } } : how.input
    const input = chosen ?? (how.asItself || !last ? undefined : {
      id: randomUUID(),
      provider: source.session.harness,
      point: { kind: "run", requestId: last.id },
      thread: "parent",
      worktree: true,
      move: true,
    } satisfies ForkInput)
    // With no answer to fork from, it can still go as itself.
    // An agent that hears where it is hears too that its changes couldn't come, and goes on; anyone else's move fails.
    const { conversation, moved, outcome, relocated, unmoved } = await this.move(id, input, how.lead ? this.project(id) : undefined, how.bring, how.haste, how.waitTurn, how.tell).catch((error: Error) => {
      if (input) throw error
      if (how.asItself) throw new Error(`It couldn't go onto its own branch as the same session. ${error.message}`)
      throw new Error(how.lead
        ? `The agent's turn didn't finish, so it didn't move onto its own branch. ${error.message} Move it from the composer once it has an answer.`
        : `“${title}” stayed in the main checkout. ${error.message}`)
    })
    const branch = this.deps.worktrees.ofConversation(conversation.session.id)?.branch
    if (!how.input || how.queued) {
      if (!relocated) this.deps.archive(id)
      const event: WorkspaceMoved = { type: "workspace-moved", from: id, to: conversation.session.id, changed: moved, told: how.tell }
      if (branch) event.branch = branch
      if (outcome) event.outcome = outcome
      if (how.after) Object.assign(event, { lead: how.after, title })
      this.deps.moved(event)
    }
    if (!how.tell) return conversation
    await this.arrived(conversation, { from: source.session.cwd, moved, outcome, unmoved, tuning: last?.tuning })
    return conversation
  }

  /** Tells the agent it's in the worktree now, what came with it and what didn't, and to carry on there. */
  private async arrived({ session }: LiveSnapshot, { from, moved = 0, outcome, unmoved, tuning }: { from?: string; moved?: number; outcome?: MoveOutcome; unmoved?: string; tuning?: SessionSettings }): Promise<void> {
    const { id, cwd, harness } = session
    const branch = this.deps.worktrees.ofConversation(id)?.branch
    const came = unmoved ? ` None of the project folder's uncommitted changes came with you, and they're there as they were: ${unmoved} If any are yours, worktree_bring with stayed: true tries again.`
      : outcome ? ` ${outcomeSentences(outcome).join(" ")}` : moved ? ` The ${moved === 1 ? "uncommitted file" : `${moved} uncommitted files`} from the project folder came with you.` : ""
    const paths = from === undefined ? undefined : await this.movedPaths(id, from, cwd)
    const changed = paths ? `\n\n${movedPathsNotice(paths)}\n\n` : " "
    await this.tell(id, harness, cwd, `You're on this Thread's own branch now${branch ? `, ${branch}` : ""}, in ${cwd}.${came}${changed}Work there from now on, and carry on where you left off.`, tuning)
  }

  /**
   * An agent that ended its turn to move hears that it didn't, why, and what to do: nothing else would start its next
   * turn, and a Fin left there read as done while its lead waited.
   */
  async stays(id: string, why: string): Promise<void> {
    const snapshot = this.deps.conversations.snapshot(id)
    if (!snapshot || this.deps.archived(id)) return
    const { cwd, harness } = snapshot.session
    await this.tell(id, harness, cwd, `You weren't moved onto this Thread's own branch: ${why} You're still in ${cwd}, and your changes are as you left them. Carry on where you left off: call worktree_move again if the work needs its own branch, or do it here if it doesn't. If neither works, say what stops you; a Fin reports it with agents_report as blocked.`, lastTuning(snapshot))
  }

  /**
   * A host stopped with this agent's move, asked for at `at`, not yet answered. Told already, nothing is said again. One
   * that got into its worktree goes on there, whatever of its changes was left coming now; any other hears it stayed.
   */
  async takeUp(id: string, at: number): Promise<void> {
    const snapshot = this.deps.conversations.snapshot(id)
    if (!snapshot || this.deps.archived(id)) return
    if (snapshot.requests.some(({ actor, createdAt }) => toldOfMove(actor) && (createdAt ?? 0) >= at)) return
    await this.deps.worktrees.attach(id)
    const checkout = this.deps.worktrees.threadCheckout(id)
    if (!checkout || !pathInside(checkout.path, snapshot.session.cwd)) return this.stays(id, "Mako restarted before the move was made.")
    const came = await this.deps.worktrees.moveChanges(id).then((outcome) => ({ outcome }), (error: Error) => ({ unmoved: error.message }))
    await this.arrived(snapshot, { ...came, tuning: lastTuning(snapshot) })
  }

  private async tell(id: string, harness: string, cwd: string, text: string, tuning: SessionSettings | undefined): Promise<void> {
    if (this.deps.stopped?.(id)) return
    // The next turn starts whatever becomes of its settings: without them it runs on the session's own.
    const settings = await this.deps.launch(harness, cwd, tuning).catch((error: Error) => {
      this.deps.warn("an agent heard of its move without its last turn's settings", { conversation: id, reason: error.message })
      return undefined
    })
    this.deps.conversations.submit(id, randomUUID(), text, [], settings, undefined, undefined, MOVES_ACTOR)
  }

  /** What changed for the moved conversation's paths, or nothing when that isn't known in time. */
  private async movedPaths(id: string, from: string, to: string): Promise<MovedPaths | undefined> {
    const thread = this.deps.threadOf(id)
    if (!thread || !this.deps.movedPaths || from === to) return undefined
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), MOVED_PATHS_MS) })
    const found = this.deps.movedPaths(thread, from, to).catch((error: Error) => {
      this.deps.warn("the move notice went without the paths that changed", { conversation: id, reason: error.message })
      return undefined
    })
    return Promise.race([found, late]).finally(() => clearTimeout(timer))
  }
}
