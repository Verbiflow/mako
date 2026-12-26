import { AdmissionRefusedError } from "../contracts/host-connection.js"
import type { FinDeparture } from "../contracts/agents.js"
import type { ContextTransfer, ConversationControl } from "../contracts/conversation-control.js"
import { pendingQuestion } from "../contracts/live-questions.js"
import { isBusyAgentWork, isBusyNativeAgent } from "../contracts/native-agents.js"
import { backgroundProcesses, processesText } from "../contracts/background-work.js"
import {
  executionRefusal,
  type ClaimReceipt,
  type ExecutionOwner,
  type Handoff,
  type MoveId,
  type Refusal,
  type SessionExecution,
} from "../contracts/thread-execution.js"
import { SessionIdSchema, type Actor, type ThreadId } from "../contracts/thread-identity.js"
import { hostWarn } from "../base/host-log.js"
import type { Dependencies, Resident } from "./live-runtime.js"
import { errorMessage } from "../base/error-message.js"
import type { LiveSnapshot } from "../contracts/live-conversations.js"
import type { JournalFacts, MoveBegan, ThreadStore } from "../threads/index.js"

/** What the move logic may see and do in the conversation host. */
export interface MoveAccess {
  dependencies: Dependencies
  /** A journal this host has in memory; moves never load one. */
  resident(id: string): Resident | undefined
  /** Every journal this host has in memory. */
  residents(): Iterable<Resident>
  control(resident: Resident): ConversationControl
  pending(resident: Resident): ContextTransfer | undefined
  canHibernate(resident: Resident): boolean
  hibernate(resident: Resident, reason: string): Promise<void>
  /** Start work that waited while the Session could not run here. */
  resume(resident: Resident): void
}

/**
 * What a departure weighs. `thread`: everything that holds the Thread here, the Fins it leads that haven't ended among
 * it, since a move would leave them behind. `provider`: only what its own provider holds, for a relocation here, and
 * for a Thread its account already continued elsewhere, whose Fins stay whatever they do.
 */
export type MoveScope = "thread" | "provider"

/** A paused provider gets a short grace period. Its outstanding saves have their own completion and hard deadline. */
export type MoveWait = { waitMs?: number; pauseBy?: number }

/**
 * How long a move waits for what passes in a moment (`settledBlockers`), and how often it looks. A turn's checkpoint
 * of a large worktree on a busy machine outlasted five seconds (a fork's, asked back as its turn ended, 2026-11-29),
 * and a refusal then is one the person has to ask again for nothing: waiting is the move's step going on.
 */
const PASSING_WAIT_MS = 20_000
const PASSING_STEP_MS = 100

/** A resident busy only with what passes in a moment: its turn's checkpoint, its provider starting or closing. */
function passingWork(resident: Resident): boolean {
  return Boolean(resident.opening || resident.waking || resident.closing || resident.checkpointing || resident.rewinding)
}

export class MoveNotQuietError extends Error {
  readonly reasons: string[]
  constructor(reasons: string[]) {
    super(`The Thread can't leave yet: ${reasons.join("; ")}`)
    this.name = "MoveNotQuietError"
    this.reasons = reasons
  }
}

/** What a journal tells the Thread store about itself. */
export function snapshotFacts(snapshot: LiveSnapshot): JournalFacts {
  return {
    conversationId: snapshot.session.id,
    createdAt: snapshot.createdAt,
    harness: snapshot.session.harness,
    threadPath: snapshot.threadPath,
    bindings: snapshot.control?.bindings ?? [{ provider: snapshot.session.harness, nativeId: snapshot.session.nativeId, path: snapshot.threadPath }],
    ancestry: snapshot.control?.ancestry
      ? {
          parentId: snapshot.control.ancestry.parentId, placement: snapshot.control.ancestry.placement,
          ...snapshot.control.ancestry.session && { session: SessionIdSchema.parse(snapshot.control.ancestry.session) },
        }
      : undefined,
    session: snapshot.control?.session ? SessionIdSchema.parse(snapshot.control.session) : undefined,
  }
}

/**
 * Execution ownership in the conversation host (primitive P2). The host runs
 * a journal's provider only while the Thread store says this environment
 * owns its Session; the check and the dispatch happen in one turn of the
 * event loop, so a release can never fall between them. Moving a Thread is
 * begin, release (once every journal is quiet), then the destination's
 * claim; see `ThreadStore` for the record.
 */
export class LiveMoves {
  private readonly access: MoveAccess
  /** The last answer per journal, kept for when the store cannot be read. */
  private readonly seen = new Map<string, SessionExecution>()
  private readonly unreadable = new Set<string>()

  constructor(access: MoveAccess) {
    this.access = access
  }

  /** Without a Thread store every journal runs here, as before ownership existed. */
  execution(snapshot: LiveSnapshot): SessionExecution | undefined {
    const threads = this.access.dependencies.threads
    if (!threads) return undefined
    const id = snapshot.session.id
    try {
      const found = threads.journalExecution(snapshotFacts(snapshot))
      this.seen.set(id, found)
      this.unreadable.delete(id)
      return found
    } catch (error) {
      if (!this.unreadable.has(id))
        hostWarn("threads", "execution owner unreadable; keeping the last answer", { conversation: id, error: errorMessage({ error }) })
      this.unreadable.add(id)
      return this.seen.get(id)
    }
  }

  /** Idle cleanup needs a current owner. A cached answer during a store fault cannot rule out a move. */
  idleOwner(resident: Resident): number | undefined {
    if (!this.access.dependencies.threads) return 0
    const execution = this.execution(resident.snapshot)
    return execution?.state === "here" && !this.unreadable.has(resident.snapshot.session.id) ? execution.generation : undefined
  }

  /** Whether the host may dispatch or spawn for this journal now. */
  executes(resident: Resident): boolean {
    const execution = this.execution(resident.snapshot)
    return !execution || execution.state === "here"
  }

  /**
   * Since when this journal, owned here, waits to hear the account before it runs anything (`Dependencies.ownerCheck`):
   * a prompt, a provider switch or a wake waits, queued. Undefined when it may run. `dispatching`: a turn would run now,
   * which may begin a check when a queued message waited for none yet.
   */
  ownerCheck(resident: Resident, dispatching = false): number | undefined {
    const check = this.access.dependencies.ownerCheck
    const turn = dispatching && resident.snapshot.requests.some((request) => request.status === "queued" && !request.ownerCheck)
    return check ? check(resident.snapshot.session.id, resident.snapshot.createdAt, turn) : undefined
  }

  /** The account was heard, or not in time: each journal with work waiting goes on, wherever its Session runs now. */
  ownerChecked(): void {
    for (const resident of this.access.residents())
      if (this.access.pending(resident) || resident.snapshot.requests.some((request) => request.status === "queued")) this.access.resume(resident)
  }

  /**
   * Queued prompts wait for the move, or for the account's word (`ownerCheck`), and do not keep a provider warm: a
   * continue joined meanwhile releases it with them waiting.
   */
  holdsQueued(resident: Resident): boolean {
    return this.execution(resident.snapshot)?.state === "leaving" || this.ownerCheck(resident) !== undefined
  }

  /** The generation a dispatched prompt records. */
  generation(resident: Resident): number | undefined {
    return this.execution(resident.snapshot)?.generation
  }

  /** New prompts are accepted while the Thread is leaving and refused once it has gone. */
  assertAdmits(resident: Resident): void {
    const execution = this.execution(resident.snapshot)
    const refusal = execution && executionRefusal(execution)
    if (refusal) throw new AdmissionRefusedError(refusal)
  }

  /** A provider switch starts a process, so it waits for the move like a new tab. */
  assertStarts(resident: Resident): void {
    this.assertOpens(snapshotFacts(resident.snapshot))
  }

  /** Opening a journal starts a provider; only a Session that runs here and is not moving may. */
  assertOpens(facts: JournalFacts): void {
    const threads = this.access.dependencies.threads
    if (!threads) return
    let execution: SessionExecution
    try {
      execution = threads.journalExecution(facts)
    } catch (error) {
      hostWarn("threads", "execution owner unreadable; opening as before", { conversation: facts.conversationId, error: errorMessage({ error }) })
      return
    }
    if (execution.state === "here") return
    throw new Error(executionRefusal(execution) ?? "This session is moving. Open it again once the move ends or is cancelled.")
  }

  begin(input: { move: MoveId; thread: ThreadId; target: ExecutionOwner; actor: Actor }): MoveBegan {
    const threads = this.store()
    const began = threads.beginMove(input)
    this.rowsMoved(moveJournalIds(threads, input.move))
    return began
  }

  cancel(input: { operationId: string; move: MoveId; actor: Actor }): void {
    const threads = this.store()
    const journals = moveJournalIds(threads, input.move)
    threads.cancelMove(input)
    this.resume(journals)
    this.rowsMoved(journals)
  }

  /**
   * Give up the Thread once nothing in it is working: close every idle
   * provider, check again with no wait before the store commits, and return
   * the handoff for the destination. Refuses, naming what is still busy,
   * rather than wait; the caller asks again when that settles.
   */
  async release(input: { operationId: string; move: MoveId; actor: Actor; fins?: FinDeparture }, scope: MoveScope = "thread"): Promise<Handoff> {
    const threads = this.store()
    if (threads.moveStatus(input.move)?.phase !== "leaving") return threads.release(input)
    const residents = this.quiet(threads, input.move, scope)
    await Promise.all(residents.map(async (resident) => {
      await resident.hibernating
      if (resident.driver) await this.access.hibernate(resident, "move")
    }))
    const closing = this.quiet(threads, input.move, scope).filter((resident) => resident.driver)
    if (closing.length) throw new MoveNotQuietError(closing.map((resident) => `${label(resident)} is still connected to its provider`))
    const handoff = threads.release(input)
    this.rowsMoved(moveJournalIds(threads, input.move))
    return handoff
  }

  claim(input: { operationId: string; handoff: Handoff; actor: Actor }): ClaimReceipt {
    // Under the account this device is signed in to now, which owns what was that account's where the Thread was.
    const receipt = this.store().claim({ ...input, owner: this.access.dependencies.publicationOwner?.() })
    const journals = input.handoff.sessions.flatMap((session) => session.journals)
    this.resume(journals)
    this.rowsMoved(journals)
    return receipt
  }

  refuse(input: { operationId: string; handoff: Handoff; reason: string; actor: Actor }): Refusal {
    return this.store().refuse(input)
  }

  confirm(input: { operationId: string; receipt: ClaimReceipt; actor: Actor }): void {
    this.store().confirm(input)
  }

  reclaim(input: { operationId: string; refusal: Refusal; actor: Actor }): void {
    const threads = this.store()
    const journals = moveJournalIds(threads, input.refusal.move)
    threads.reclaim(input)
    this.resume(journals)
    this.rowsMoved(journals)
  }

  /**
   * What keeps a Thread from leaving now, as its release would say it, with
   * no move begun: a move asks first so a busy Thread makes nothing in the
   * cloud. Empty when it could go; the release still asks again itself.
   */
  blockers(thread: ThreadId, scope: MoveScope = "thread"): string[] {
    try {
      this.residentsQuiet(this.store().threadSessions(thread), scope)
      return []
    } catch (error) {
      if (error instanceof MoveNotQuietError) return error.reasons
      throw error
    }
  }

  /**
   * What keeps the Thread from leaving, once what passes in a moment has
   * passed: a turn's own checkpoint as it ends, a provider starting or
   * closing, waited for up to `waitMs`. During a handoff, saves can finish until `pauseBy`. Otherwise a turn, an approval, a question or
   * background work is said at once, never waited for. Empty when it could go.
   * A move asks this, so one asked as a turn ends goes once the turn's
   * bookkeeping is done rather than being refused for it.
   */
  async settledBlockers(thread: ThreadId, { waitMs = PASSING_WAIT_MS, pauseBy }: MoveWait = {}, scope: MoveScope = "thread"): Promise<string[]> {
    const deadline = Math.min(Date.now() + waitMs, pauseBy ?? Infinity)
    for (;;) {
      const reasons = this.blockers(thread, scope)
      if (!reasons.length) return []
      const residents = this.store().threadSessions(thread).flatMap((session) => session.journals).flatMap((id) => {
        const resident = this.access.resident(id)
        return resident ? [resident] : []
      })
      const passing = reasons.length === residents.filter((resident) => this.busy(resident, scope)).length &&
        residents.every((resident) => !this.busy(resident, scope) || passingWork(resident))
      if (pauseBy !== undefined) {
        const remaining = pauseBy - Date.now()
        if (remaining <= 0) return reasons
        // A stalled host can wake past the provider grace period with the file reads still queued.
        // Give those reads a chance to finish, then check the entire Thread again before release.
        const saves = residents.flatMap((resident) => [...(resident.checkpointing ?? [])])
        if (saves.length && passing && !residents.some((resident) => resident.rewinding)) {
          let timer: ReturnType<typeof setTimeout> | undefined
          try {
            await Promise.race([Promise.all(saves), new Promise((resolve) => { timer = setTimeout(resolve, remaining) })])
          } finally {
            clearTimeout(timer)
          }
          continue
        }
      } else if (!passing) return reasons
      const left = deadline - Date.now()
      if (left <= 0) return reasons
      await new Promise((resolve) => setTimeout(resolve, Math.min(left, PASSING_STEP_MS)))
    }
  }

  /**
   * Pauses these conversations' providers, as a release does, once none of
   * them works: their journals and bindings stay, and nothing of them runs
   * until something wakes them. Refuses, naming what still works, rather than
   * wait.
   */
  async pauseConversations(journals: readonly string[]): Promise<void> {
    const sessions = [{ journals, natives: [] }]
    const residents = this.residentsQuiet(sessions)
    await Promise.all(residents.map(async (resident) => {
      await resident.hibernating
      if (resident.driver) await this.access.hibernate(resident, "move")
    }))
    const connected = this.residentsQuiet(sessions).filter((resident) => resident.driver)
    if (connected.length) throw new MoveNotQuietError(connected.map((resident) => `${label(resident)} is still connected to its provider`))
  }

  /**
   * The residents of a leaving move, once none of them is working and no
   * other host holds one of its native sessions. Queued prompts are allowed:
   * the move holds them.
   */
  private quiet(threads: ThreadStore, move: MoveId, scope: MoveScope): Resident[] {
    return this.residentsQuiet(threads.moveJournals(move), scope)
  }

  private residentsQuiet(sessions: ReadonlyArray<{ journals: readonly string[]; natives: ReadonlyArray<{ harness: string; nativeId: string }> }>, scope: MoveScope = "thread"): Resident[] {
    const reasons: string[] = []
    const residents: Resident[] = []
    for (const moving of sessions) {
      for (const native of moving.natives) {
        const hold = this.access.dependencies.memory?.heldBy(native.harness, native.nativeId)
        if (hold) reasons.push(`a session in it is open in ${hold.hostLabel}`)
      }
      for (const id of moving.journals) {
        const resident = this.access.resident(id)
        if (!resident) continue
        const busy = this.busy(resident, scope)
        if (busy) reasons.push(`${label(resident)} ${busy}`)
        else residents.push(resident)
      }
    }
    if (reasons.length) throw new MoveNotQuietError([...new Set(reasons)])
    return residents
  }

  /** What holds a Thread's departure, or just its provider's pause (`MoveScope`). */
  busy(resident: Resident, scope: MoveScope = "thread"): string | undefined {
    const { snapshot } = resident
    const control = this.access.control(resident)
    if (resident.opening || resident.waking) return "is starting"
    if (resident.closing) return "is closing"
    if (resident.transferring || this.access.pending(resident)) return "is switching providers"
    if (resident.storageFault) return "is saving its conversation"
    if (resident.checkpointing || resident.rewinding) return "is saving or rewinding its workspace"
    if (snapshot.session.status === "running" || snapshot.requests.some((request) => request.status === "dispatching"))
      return "is running a turn"
    if (snapshot.permissions.length) return "is waiting for an approval"
    if ((control.questions ?? []).some((question) => pendingQuestion(question, control, snapshot.requests)))
      return "is waiting for an answer"
    if (resident.autoContinue) return "is about to continue a dropped turn"
    if ((snapshot.nativeAgents?.agents ?? []).some(isBusyAgentWork)) return "has subagents running"
    // A move ends the processes its provider holds, so it waits for the person to stop them, named, rather than cutting them.
    const processes = backgroundProcesses(snapshot.session, snapshot.nativeAgents)
    if (processes) return `has ${processesText(processes)} running in the background`
    if (snapshot.session.backgroundTasks) return "has background tasks running"
    // A Fin that hasn't ended, wherever it runs and whether or not it's at work: a move's plan says so first, with how
    // many and what clears it (`treeCut`); this holds a release for one started since. Read from their engine as they
    // stand now, never from the roster this conversation holds: only its Thread's newest Session hears its Fins move
    // (`finReaders`), so an older tab's copy keeps a Fin long ended at work, and held the Thread here for good. One the
    // move carries (`Agents.carried`: it reports through the account) goes with it, at work or not.
    const engine = this.access.dependencies.agents?.()
    const fins = engine?.roster(snapshot.session.id) ?? snapshot.nativeAgents?.agents ?? []
    if (scope === "thread" && fins.some((agent) => agent.child && isBusyNativeAgent(agent) && !engine?.carried?.(agent.child.thread))) return "leads Fins that haven't ended, which a move would leave behind"
    if (resident.driver && !resident.hibernating && !this.access.canHibernate(resident)) {
      // A session opens again from its record: one that never finished a turn (its first failed) has none yet.
      const binding = snapshot.control?.bindings.find((each) => each.id === snapshot.control?.activeBindingId)
      if (!binding?.resumed && !snapshot.requests.some((request) => request.status === "completed" || request.status === "interrupted"))
        return "hasn't finished a turn yet, so nothing of it can be carried: send it a message, or close it"
      return "can't pause its provider safely yet"
    }
    return undefined
  }

  /**
   * A move's step changed whose its Sessions are: every one of its conversations' rows says so (`moving` while it goes,
   * as before once it stays), not only those in memory, which `resume` reaches. A tab and a fork made on a machine are
   * closed for the release; taken back after a refused return, their rows said `moving` until something else moved.
   */
  private rowsMoved(journals: readonly string[]): void {
    for (const id of journals) this.access.dependencies.workMoved?.(id)
  }

  private resume(journals: readonly string[]): void {
    for (const id of journals) {
      const resident = this.access.resident(id)
      if (resident) this.access.resume(resident)
    }
  }

  private store(): ThreadStore {
    const threads = this.access.dependencies.threads
    if (!threads) throw new Error("Moving a Thread needs the Thread store, which this host could not open")
    return threads
  }
}

function moveJournalIds(threads: ThreadStore, move: MoveId): string[] {
  return threads.moveJournals(move).flatMap((moving) => moving.journals)
}

function label(resident: Resident): string {
  const title = resident.snapshot.session.title?.trim()
  return title ? `"${title}"` : "a tab"
}
