import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { ChildStartSchema, listedUnderApex, type ChildStart } from "../contracts/agents.js"
import type { LiveSnapshot, LiveStartOptions, LiveSummary } from "../contracts/live-conversations.js"
import type { ApexStart } from "../contracts/apexes.js"
import type { ApiRunBound } from "@mako/protocol/device-runs"
import { CLOUD_FOLDER_WHERE } from "../contracts/listed-conversations.js"
import { SessionIdSchema, ThreadIdSchema, type Actor, type SessionId } from "../contracts/thread-identity.js"
import type { StartPurpose } from "../contracts/thread-purposes.js"
import type { JournalFacts, SourceRef } from "../threads/index.js"
import { threadIdentity } from "@mako/sessions"
import { snapshotFacts } from "./live-moves.js"
import type { Dependencies } from "./live-runtime.js"

type CapturedRef = NonNullable<LiveSnapshot["base"]>["ref"]

/**
 * A host's conversations in the Thread store: each journal registers into a
 * Session, and each request takes its actor's principal from it. Without the
 * store conversations run as before and carry no Thread identity.
 */
export class LiveThreads {
  private readonly dependencies: Pick<Dependencies, "threads" | "emit" | "agents">
  /** What each journal last told the Thread store, so a flush registers only news. */
  private readonly registered = new Map<string, string>()
  private placementWarned = false

  constructor(dependencies: Pick<Dependencies, "threads" | "emit" | "agents">) {
    this.dependencies = dependencies
  }

  /** The initiator of an admitted request: the local person unless a caller inside the host says otherwise. */
  actor(explicit?: Actor): Actor | undefined {
    return explicit ?? this.dependencies.threads?.person()
  }

  /**
   * Each host offers its journals to the Thread store at start, oldest
   * first. A journal registered before keeps its Session, so a restart
   * changes nothing; one written by a host without the store joins the
   * Session its paths and native IDs name. A store a newer Mako changed
   * takes none: this host's journals wait on disk, and the first start of a
   * build that can write the store registers them.
   */
  registerJournals(journals: JournalFacts[]): void {
    const threads = this.dependencies.threads
    if (!threads?.writable || !journals.length) return
    try {
      threads.registerJournals(journals, { kind: "service", name: "migration" })
      for (const facts of journals) this.registered.set(facts.conversationId, registrationKey(facts))
    } catch (error) {
      hostWarn("threads", "journal registration failed", { error: errorMessage({ error }) })
    }
  }

  /** Register a journal when it is created or its bindings name something new. */
  register(snapshot: LiveSnapshot, actor: Actor | undefined, creator?: string, registeredThread?: string): void {
    const threads = this.dependencies.threads
    if (!threads?.writable) return
    const facts = snapshotFacts(snapshot)
    const key = registrationKey(facts)
    if (this.registered.get(facts.conversationId) === key) return
    try {
      const thread = registeredThread ?? threads.registerJournal(facts, actor ?? { kind: "service", name: "catalog" }, creator).thread
      const first = !this.registered.has(facts.conversationId)
      this.registered.set(facts.conversationId, key)
      if (first && facts.session) this.announceGroup(thread)
    } catch (error) {
      hostWarn("threads", "journal registration failed", { conversation: facts.conversationId, error: errorMessage({ error }) })
    }
  }

  /**
   * Only a new Thread is started for a purpose; a resume or a `+` tab joins
   * one that already is what it is. Written before the provider spawns, so
   * the row shows it from the first frame; a failure leaves it unmarked.
   */
  markPurpose(conversationId: string, purpose: StartPurpose, options: LiveStartOptions): void {
    const threads = this.dependencies.threads
    if (!threads?.writable || options.resume || options.session !== undefined) return
    try {
      const placed = threads.journalPlacement(conversationId)
      if (!placed) throw new Error("the conversation has no Thread yet")
      threads.markPurpose(placed.thread, purpose.kind, purpose.project)
      this.dependencies.emit({ type: "thread-purposes", purposes: threads.purposes() })
    } catch (error) {
      hostWarn("threads", "a Thread's purpose could not be recorded", { conversation: conversationId, purpose: purpose.kind, error: errorMessage({ error }) })
    }
  }

  /**
   * The name a new Thread was started under (`startNamesThread`) is the Thread's own, kept in the store as the name
   * Mako gave it: every device's list and the desk say it, it goes with the Thread when it moves, and no generated
   * title replaces it. A Session's title alone is its harness's, and isn't carried on: a Codex session keeps none, and
   * a Session the person switched to another harness or that a move resumed elsewhere names nothing of its own.
   */
  markTitle(conversationId: string, title: string): void {
    const threads = this.dependencies.threads
    if (!threads?.writable) return
    try {
      const placed = threads.journalPlacement(conversationId)
      if (!placed) throw new Error("the conversation has no Thread yet")
      const kept = threads.keepThreadTitle(placed.thread, title)
      if (kept) this.dependencies.emit({ type: "thread-titles", titles: [kept] })
    } catch (error) {
      hostWarn("threads", "a Thread's name could not be recorded", { conversation: conversationId, error: errorMessage({ error }) })
    }
  }

  /**
   * A child's edge, under the Thread its start just made. A start that can't
   * write it fails: a child with no edge would be a Thread of its own.
   */
  markParent(conversationId: string, parent: ChildStart): void {
    const threads = this.dependencies.threads
    if (!threads?.writable) throw new Error("A child Thread needs the Thread store, which can't be written.")
    const placed = threads.journalPlacement(conversationId)
    if (!placed) throw new Error("The child's conversation has no Thread yet.")
    const asked = ChildStartSchema.parse(parent)
    const edge = threads.keepEdge({ ...asked, child: placed.thread, createdAt: Date.now() })
    if (edge.op !== asked.op) throw new Error("That Thread already has a parent.")
    hostLog("agents", "edge written", { op: asked.op, child: placed.thread, parent: asked.parent, name: edge.name })
    // The Fin is its edge from now: what shows it waiting changes this moment, not when its start answers.
    this.dependencies.agents?.()?.edgeWritten?.(asked.op)
  }

  /**
   * A public API run's binding (`LiveStartOptions.apiRun`), under the Thread its start just made, before its harness
   * runs. It must be kept: a run whose tree its key couldn't bind doesn't start.
   */
  markApiRun(conversationId: string, bound: ApiRunBound): void {
    const threads = this.dependencies.threads
    const placed = threads?.journalPlacement(conversationId)
    if (!threads || !placed) throw new Error("This API run's conversation has no Thread in the Thread store, so its key's limits couldn't be kept on it; it didn't start.")
    threads.keepApiRun(placed.thread, bound)
    hostLog("agents", "an API run's Thread is bound to its key", { conversation: conversationId, thread: placed.thread, key: bound.key, places: bound.places.join(" ") })
  }

  /** A deliberate Apex's profile, under the Thread its start just made, before its harness runs. */
  markApex(conversationId: string, apex: ApexStart): void {
    const placed = this.dependencies.threads?.journalPlacement(conversationId)
    if (!placed) throw new Error("The Apex's conversation has no Thread yet.")
    this.dependencies.agents?.()?.apexMade?.(placed.thread, apex)
  }

  /**
   * A `+` tab's Session, checked before the journal exists: a tab left open
   * after its Session was merged away fails here and leaves no conversation.
   */
  startingSession(session: string): string {
    const id = SessionIdSchema.parse(session)
    if (this.dependencies.threads && !this.dependencies.threads.sessionPlacement(id))
      throw new Error("This tab's session no longer exists. Open a new tab and send again; your draft is kept.")
    return id
  }

  /**
   * Whether an existing journal is the same Session as the row being opened.
   * Two stores can share a native ID (a Cursor agent and its `chats/` copy);
   * the Thread store tells them apart. Without it, a journal captured from a
   * catalog row still names that row's identity (`captured`); one started
   * here does not, and its native ID decides.
   */
  sameSession(conversationId: string, ref: SourceRef, captured: () => CapturedRef | undefined): boolean {
    const threads = this.dependencies.threads
    if (!threads) {
      const source = captured()
      return !source || source.harness !== ref.harness || threadIdentity(source) === threadIdentity(ref)
    }
    try {
      const placed = threads.place(ref, { kind: "service", name: "catalog" })
      return threads.journalPlacement(conversationId)?.session === placed.session
    } catch (error) {
      hostWarn("threads", "capture ownership fell back to the native ID", { conversation: conversationId, error: errorMessage({ error }) })
      return true
    }
  }

  /**
   * The Thread and Session a window files this conversation under. Read at
   * the edge and never written into the journal: a merge or a move changes
   * it, and the store is the one place that knows.
   */
  placement(id: string): Pick<LiveSummary, "threadId" | "sessionId" | "parent"> {
    try {
      const threads = this.dependencies.threads
      const placed = threads?.journalPlacement(id)
      const edge = placed && threads?.edges().of(placed.thread)
      return placed ? { threadId: placed.thread, sessionId: placed.session, ...(listedUnderApex(edge) && { parent: { thread: edge.parent, session: edge.parentSession } }) } : {}
    } catch (error) {
      if (!this.placementWarned) hostWarn("threads", "a conversation's Thread could not be read; it is served without one", { conversation: id, error: errorMessage({ error }) })
      this.placementWarned = true
      return {}
    }
  }

  /**
   * Where each of these conversations runs, for those whose Session the Thread store says runs elsewhere now (a cloud
   * Thread, or another device a move took it to):
   * the one record a move or a return changes, and the one the account's list is held to (`#listable`), so every
   * window reads the same place from it rather than from whichever summary of the conversation reached it last.
   */
  runningElsewhere(ids: readonly string[]): Map<string, string> {
    const away = new Map<string, string>()
    const threads = this.dependencies.threads
    if (!threads || !ids.length) return away
    try {
      const sessions = new Map<string, SessionId>()
      for (const id of ids) {
        const placed = threads.journalPlacement(id)
        const session = placed && SessionIdSchema.safeParse(placed.session)
        if (session?.success) sessions.set(id, session.data)
      }
      const executions = threads.executionsOf(new Set(sessions.values()))
      for (const [id, session] of sessions) {
        const execution = executions.get(session)
        if (execution?.state !== "elsewhere") continue
        // Moved to another device: the account's list names it, and says the rest once it hears of the move.
        away.set(id, execution.owner.kind === "cloud" ? CLOUD_FOLDER_WHERE : "another device")
      }
    } catch (error) {
      if (!this.placementWarned) hostWarn("threads", "where conversations run could not be read; they are served as this computer's", { error: errorMessage({ error }) })
      this.placementWarned = true
    }
    return away
  }

  /** Tell every window what a Thread's tabs are now, after a Session joined it. */
  announceGroup(thread: string): void {
    const threads = this.dependencies.threads
    if (!threads) return
    try {
      this.dependencies.emit({ type: "thread-group", change: { thread, group: threads.group(ThreadIdSchema.parse(thread)) ?? null } })
      this.dependencies.agents?.()?.sessionsChanged?.(thread)
    } catch (error) {
      hostWarn("threads", "a Thread's tabs could not be announced", { thread, error: errorMessage({ error }) })
    }
  }
}

function registrationKey(facts: JournalFacts): string {
  return JSON.stringify([
    facts.threadPath ?? null,
    facts.ancestry?.parentId ?? null,
    facts.bindings.map((binding) => [binding.provider, binding.nativeId ?? null, binding.path ?? null]),
  ])
}
