import type { ForkInput } from "../contracts/conversation-control.js"
import { isActiveNativeAgent } from "../contracts/native-agents.js"
import {
  RewindInputSchema,
  type RewindInput,
  type RewindPlan,
  type RewindPreview,
  type RunSnapshots,
} from "../contracts/workspace-snapshots.js"
import type { CheckpointComparison } from "../workspaces/index.js"
import type { LiveRequest, LiveSnapshot } from "../contracts/live-conversations.js"
import { activeBinding, type LiveAccess, type Resident } from "./live-runtime.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { join } from "node:path"
import type { LiveTurnChanges } from "./live-turn-changes.js"
import { liveStages, type CheckpointBoundary } from "./live-stages.js"

/**
 * How long a turn's held writes wait for its checkpoint to hold the workspace before they go without it, and how long
 * a capture may take to hold it before it counts as slow (`SLOW_CAPTURES`). Behind a slow save of the last turn's
 * checkpoint, in a checkout under constant builds, a capture once took 127 s. The capture still runs (its run is what
 * the turn's end checkpoints against), but what it holds after the agent first wrote is never the turn's `before`.
 */
export const BEFORE_CHECKPOINT_WAIT_MS = 10_000

/**
 * Where nothing holds a turn's writes, a tool the harness reports within this long after the checkpoint held the
 * workspace may have started before it: the report crosses the harness's own event queue and a pipe after the tool
 * began, and the tool may write at once.
 */
export const FIRST_TOOL_GRACE_MS = 500

/** Captures of one folder in a row that took longer than the wait, after which its turns take no checkpoint before them. */
const SLOW_CAPTURES = 2

/** Turns kept open for reading their files; each holds one object reader. */
const OPEN_TURNS = 4
/**
 * A closing capture's read of the live files: still reading, fixed (and when), or overlapped by the next turn's agent;
 * `read` settles once it no longer reads.
 */
type ClosingCapture = { state: "reading" | "fixed" | "overlapped"; at?: number; read: Promise<void> }
/** The dispatching turn as its checkpoint judges it (`begin`): what a report of its tools does, and what its submission waits on. */
interface TurnStart {
  request: string
  /** Its writes are held, so its first one is known exactly. */
  held: boolean
  /** Its harness reported a tool or an agent of its own at `at` (`acted`). */
  acted(at: number): void
  /** Its message runs the person's code as it is submitted, with no tool to hold or report (`beforeSubmission`). */
  submits(): Promise<void>
}

/** Captures run boundaries beside dispatch, never ahead of it; rewind creates an idle
 * historical fork so no irreversible provider rollback participates in recovery. */
export class LiveCheckpoints {
  private readonly preparing = new Set<string>()
  /** Before publication may finish after its closing capture, without holding the next send. */
  private readonly saving = new Map<string, Promise<void>>()
  /** Captures of each conversation still reading its live files, before their read is fixed: `checkpointReading` while any is. */
  private readonly reads = new WeakMap<Resident, number>()
  /** A closing payload may finish later; only its live-file read must precede the next agent's writes. */
  private readonly endings = new WeakMap<Resident, Set<ClosingCapture>>()
  /** Each conversation's dispatching turn, as its checkpoint judges it. */
  private readonly starting = new WeakMap<Resident, TurnStart>()
  /** Each folder's captures in a row that took longer than the wait (`SLOW_CAPTURES`); a capture in time forgets it. */
  private readonly slow = new Map<string, number>()
  /** The turns last read, newest last, by their two checkpoints. */
  private readonly turns = new Map<string, CheckpointComparison>()
  private readonly host: LiveAccess
  private readonly fork: (id: string, input: ForkInput) => LiveSnapshot
  private readonly changes: LiveTurnChanges
  constructor(
    host: LiveAccess,
    fork: (id: string, input: ForkInput) => LiveSnapshot,
    changes: LiveTurnChanges
  ) {
    this.host = host
    this.fork = fork
    this.changes = changes
  }

  /**
   * The turn's message goes once the workspace is known to be checkpointable (`assertAvailable`, a few reads): its
   * "before" checkpoint is taken beside it (`begin`), never ahead of it. A rewind left unfinished in the workspace
   * fails the start, before the agent is told anything.
   */
  async prompt(
    resident: Resident,
    request: LiveRequest,
    run: () => Promise<void>
  ): Promise<void> {
    const snapshots = this.host.dependencies.workspaceSnapshots
    const conversation = resident.snapshot.session.id
    if (!snapshots) {
      if (liveStages.heard) liveStages.publish({ stage: "gate", conversation, request: request.id, kind: "none" })
      return run()
    }
    const generation = resident.generation
    this.preparing.add(request.id)
    try {
      await snapshots.assertAvailable(resident.snapshot.session.cwd)
    } catch (error) {
      this.host.residencyChanged(resident)
      throw error
    } finally {
      this.preparing.delete(request.id)
    }
    if (
      generation !== resident.generation ||
      resident.snapshot.requests.find((item) => item.id === request.id)?.status !== "dispatching"
    ) {
      this.host.drain(resident)
      this.host.residencyChanged(resident)
      return
    }
    const kind = this.begin(resident, request, snapshots)
    if (liveStages.heard) liveStages.publish({ stage: "gate", conversation, request: request.id, kind })
    try {
      return await run()
    } catch (error) {
      this.host.residencyChanged(resident)
      throw error
    }
  }

  /**
   * The dispatching turn `request` reported a tool or an agent of its own at work. Where nothing holds its writes, the
   * first report is the earliest Mako knows it may have written (`begin`'s `watched`).
   */
  acted(resident: Resident, request: string): void {
    const turn = this.starting.get(resident)
    if (turn?.request === request) turn.acted(Date.now())
  }

  /**
   * Before a message that runs the person's code as it is submitted goes (`ProviderLiveDriver.firstWrite.submitRuns`):
   * nothing holds or reports what that code writes, so the message waits as a held write does, for the checkpoint to
   * hold the workspace, at most `checkpointWaitMs`.
   */
  beforeSubmission(resident: Resident, request: string): Promise<void> | undefined {
    const turn = this.starting.get(resident)
    return turn?.request === request ? turn.submits() : undefined
  }

  /**
   * Closing captures still reading as the next turn's agent may write could hold its edits; so could one fixed within
   * `grace` before, where the write is known only from the harness's report of it.
   */
  private overlapEndings(resident: Resident, at: number, grace = 0): void {
    for (const ending of this.endings.get(resident) ?? [])
      if (ending.state === "reading" || (ending.state === "fixed" && at < (ending.at ?? 0) + grace)) ending.state = "overlapped"
  }

  /** The binding whose writes this turn's checkpoint can hold, when its harness waits for Mako before each tool. */
  private writeHolding(resident: Resident): { holds: NonNullable<LiveAccess["dependencies"]["writeHolds"]>; binding: string } | undefined {
    const holds = this.host.dependencies.writeHolds
    const binding = activeBinding(resident)
    const firstWrite = binding && this.host.dependencies.driver(binding.provider)?.firstWrite
    if (!holds || !binding || !firstWrite || !holds.attends(binding.id)) return undefined
    // A command still running takes the agent's input with no hook between: nothing could hold that write.
    if (firstWrite.openCommands && resident.snapshot.nativeAgents?.agents.some((agent) => agent.work === "command" && isActiveNativeAgent(agent))) return undefined
    return { holds, binding: binding.id }
  }

  /** A checkpoint of the conversation's workspace begins; what it returns ends it. */
  private hold(resident: Resident): () => void {
    const pending = resident.checkpointing ??= new Set<Promise<void>>()
    let finish!: () => void
    const capture = new Promise<void>((resolve) => { finish = resolve })
    pending.add(capture)
    return () => {
      if (!pending.delete(capture)) return
      if (!pending.size) delete resident.checkpointing
      finish()
      this.host.noteWork(resident)
    }
  }

  /**
   * A closing capture's read of the workspace's live files begins: until what it returns is called (its read is fixed,
   * or the capture ended), what the person sends into a running turn waits (`LiveActions.submit`). Its publication after
   * that holds only moves, rewinds and residency (`hold`).
   */
  private reading(resident: Resident): () => void {
    this.reads.set(resident, (this.reads.get(resident) ?? 0) + 1)
    resident.checkpointReading = true
    let open = true
    return () => {
      if (!open) return
      open = false
      const left = (this.reads.get(resident) ?? 1) - 1
      this.reads.set(resident, left)
      resident.checkpointReading = left > 0
    }
  }

  /**
   * The request's `before`, as the journal keeps it; `unset`, only where it has none yet. One sent back to wait
   * (queued, held or canceled, its run abandoned) keeps none: its next send takes its own.
   */
  private setBefore(resident: Resident, request: string, before: RunSnapshots["before"], unset = false): void {
    const { status, snapshots } = resident.snapshot.requests.find((item) => item.id === request) ?? {}
    if (status === undefined || status === "queued" || status === "held" || status === "canceled") return
    resident.snapshot = {
      ...resident.snapshot,
      requests: resident.snapshot.requests.map((item) =>
        item.id === request && !(unset && item.snapshots?.before) ? { ...item, snapshots: { ...item.snapshots, before } } : item
      ),
    }
    this.host.flush(resident)
    // Sent again, it starts from its new checkpoint: the one its first send kept is no turn's now.
    if (snapshots?.before?.kind === "ready") this.refused(resident, snapshots.before.snapshot.id)
  }

  /**
   * A checkpoint taken for a turn of the conversation, once the turn has or hasn't taken it: one that no request names
   * can never be rewound to, and `WorkspaceSnapshots.unname` says so while it's known.
   */
  private refused(resident: Resident, point: string): void {
    const names = (boundary: RunSnapshots["before"] | undefined) => boundary?.kind === "ready" && boundary.snapshot.id === point
    if (resident.snapshot.requests.some(({ snapshots }) => names(snapshots?.before) || names(snapshots?.after))) return
    void this.host.dependencies.workspaceSnapshots?.unname(point).catch((error) =>
      hostWarn("checkpoints", "a checkpoint no turn took couldn't be marked", { conversation: resident.snapshot.session.id, error: errorMessage({ error }) }))
  }

  /** A message whose turn never ran waits again: its run closes, and the checkpoint before it goes with it. */
  unsent(resident: Resident, requestId: string): void {
    const point = this.host.dependencies.workspaceSnapshots?.abandonRun(requestId)
    if (point) this.refused(resident, point)
  }

  /**
   * Starts the turn's "before" checkpoint as its message goes, and says how it is judged. The capture is the last
   * checkpoint again when nothing changed since (`WorkspaceSnapshots.beginRun`), which is most turns, so it holds the
   * workspace in the time a few reads take; otherwise it reads what changed.
   * - `held`: the harness holds the agent's writes (`writeHolding`) until the capture holds the workspace, at most
   *   `checkpointWaitMs`. The checkpoint is the turn's `before` unless a write was let go first (`TurnHold.wrote`).
   * - `watched`: nothing holds them. The checkpoint is the turn's `before` unless the harness reported a tool or an agent
   *   of the turn's (`acted`) before the capture held the workspace, or within `FIRST_TOOL_GRACE_MS` after.
   * - `skipped`: the folder's last `SLOW_CAPTURES` captures each took longer than the wait. The turn has no `before`,
   *   and nothing waits; its end is checkpointed as ever, and a closing capture in time ends the skipping.
   * A turn with no `before` can't be rewound to its start; every other boundary stands.
   */
  private begin(
    resident: Resident,
    request: LiveRequest,
    snapshots: NonNullable<LiveAccess["dependencies"]["workspaceSnapshots"]>
  ): CheckpointBoundary {
    const cwd = resident.snapshot.session.cwd
    const generation = resident.generation
    const conversation = resident.snapshot.session.id
    const wait = this.host.dependencies.checkpointWaitMs ?? BEFORE_CHECKPOINT_WAIT_MS
    if ((this.slow.get(cwd) ?? 0) >= SLOW_CAPTURES) {
      this.setBefore(resident, request.id, {
        kind: "unavailable", timedOut: true,
        reason: `Not taken: this folder's last ${SLOW_CAPTURES} checkpoints each took over ${Math.round(wait / 1000)} s to hold the workspace`,
      })
      hostLog("checkpoints", "a turn went with no checkpoint before it: its folder's last captures were slow", { conversation, request: request.id })
      // The previous turn's closing capture may still read as this agent writes.
      this.starting.set(resident, {
        request: request.id, held: false,
        acted: (at) => this.overlapEndings(resident, at, FIRST_TOOL_GRACE_MS),
        submits: async () => this.overlapEndings(resident, Date.now()),
      })
      void snapshots.openRun(request.id, cwd).catch((error) =>
        hostWarn("checkpoints", "a turn's run couldn't be opened for its closing checkpoint", { conversation, request: request.id, error: errorMessage({ error }) }))
      return "skipped"
    }
    const release = this.hold(resident)
    const began = Date.now()
    // A closing capture of the turn before still reading may read after this turn's own capture: what this agent writes
    // before that read is fixed would be the earlier turn's `after`, so its writes wait for that read too.
    const reading = [...this.endings.get(resident) ?? []].filter((ending) => ending.state === "reading")
    let priorRead = reading.length === 0
    const endingsRead = Promise.all(reading.map((ending) => ending.read)).then(() => { priorRead = true })
    let heldAt: number | undefined
    /** When the agent may first have written before the checkpoint held the workspace, and how Mako knows. */
    let went: { at: number; by: "write" | "tool" } | undefined
    let frozen = () => {}
    const held = new Promise<void>((resolve) => (frozen = () => {
      if (heldAt === undefined) {
        heldAt = Date.now()
        const slow = heldAt - began > wait
        if (slow) this.slow.set(cwd, (this.slow.get(cwd) ?? 0) + 1)
        else this.slow.delete(cwd)
      }
      resolve()
    }))
    const wentFirst = (by: "write" | "tool", at: number) => {
      if (went) return
      went = { at, by }
      hostWarn("checkpoints", by === "write" ? "a turn's first write went before its checkpoint held the workspace" : "a turn's agent used a tool before its checkpoint surely held the workspace", { conversation, request: request.id, afterMs: at - began })
      try {
        this.host.dependencies.checkpointTimedOut?.(at - began)
      } catch {
        // Diagnostics must never prevent or delay provider dispatch.
      }
      if (generation === resident.generation)
        this.setBefore(resident, request.id, { kind: "unavailable", timedOut: true, reason: firstReason(by) }, true)
    }
    // What a write waits on: this turn's checkpoint holding the workspace and the turn before's closing read fixed, at
    // most the wait. A turn that writes nothing keeps both however long the captures take.
    const writable = Promise.all([held, endingsRead])
    const fixed = () => heldAt !== undefined && priorRead
    let open = () => {}
    const writes = new Promise<void>((resolve) => (open = resolve))
    const timer = setTimeout(open, wait)
    void writable.finally(() => {
      clearTimeout(timer)
      open()
    })
    /** A write let go before both were fixed: whichever wasn't can hold it. */
    const wrote = () => {
      const at = Date.now()
      this.overlapEndings(resident, at)
      if (heldAt === undefined) wentFirst("write", at)
    }
    const holding = this.writeHolding(resident)
    if (holding) {
      const unhold = holding.holds.hold(holding.binding, { until: writes, frozen: fixed, wrote })
      void writable.finally(unhold)
      this.starting.set(resident, {
        request: request.id, held: true,
        acted: () => {},
        submits: () => holding.holds.beforeWrite(holding.binding),
      })
    } else {
      this.starting.set(resident, {
        request: request.id, held: false,
        acted: (at) => {
          this.overlapEndings(resident, at, FIRST_TOOL_GRACE_MS)
          if (heldAt === undefined || at < heldAt + FIRST_TOOL_GRACE_MS) wentFirst("tool", at)
        },
        submits: async () => {
          await writes
          if (!fixed()) wrote()
        },
      })
    }
    const kind: CheckpointBoundary = holding ? "held" : "watched"
    // Its own capture's, so a later send of the request (sent back to wait, then sent again) keeps the boundary it takes.
    let saved: Promise<void> | undefined = undefined
    saved = (async () => {
      try {
        let before: RunSnapshots["before"]
        let captured: string | undefined
        try {
          const snapshot = await snapshots.beginRun(request.id, cwd, frozen)
          captured = snapshot.id
          // A tool reported just after the capture held the workspace may have started before it.
          if (kind === "watched" && !went && heldAt !== undefined) await pause(heldAt + FIRST_TOOL_GRACE_MS - Date.now())
          before = went ? { kind: "unavailable", timedOut: true, reason: firstReason(went.by) } : { kind: "ready", snapshot }
        } catch (error) {
          before = { kind: "unavailable", reason: errorMessage({ error }) }
        }
        // Each turn's checkpoint says how long it took to hold the workspace and to be saved, so a slow one is seen.
        hostLog("checkpoints", "a turn's checkpoint was saved", {
          conversation, request: request.id, kind: before.kind, boundary: kind, heldMs: heldAt === undefined ? null : heldAt - began,
          savedMs: Date.now() - began, ...went && { wentFirst: went.by, wentAfterMs: went.at - began },
        })
        // The immutable boundary belongs to this request even if Stop/wake advanced its session generation while
        // packing; a request removed by rewind keeps no late boundary, and a later send of it takes its own.
        if (this.saving.get(request.id) === saved) this.setBefore(resident, request.id, before)
        if (captured) this.refused(resident, captured)
      } catch (error) {
        this.host.storageFailed(resident, { error })
        throw error
      } finally {
        frozen()
        release()
      }
    })()
    const saving = saved
    this.saving.set(request.id, saving)
    void saving.finally(() => {
      if (this.saving.get(request.id) === saving) this.saving.delete(request.id)
    }).catch(() => undefined)
    return kind
  }

  cancelBeforeDispatch(resident: Resident, requestId?: string): boolean {
    const request = resident.snapshot.requests.find(
      (item) =>
        (!requestId || requestId === item.id) && this.preparing.has(item.id)
    )
    if (!request) return false
    resident.snapshot = {
      ...resident.snapshot,
      requests: resident.snapshot.requests.map((item) =>
        item.id === request.id
          ? {
              ...item,
              status: "interrupted",
              error: "Canceled before provider dispatch",
            }
          : item
      ),
    }
    this.host.flush(resident)
    return true
  }

  /** A request's turn ended: its "after" checkpoint is captured, and the journal counts what it changed. */
  settle(resident: Resident, requestId: string): void {
    this.changes.ended(resident, requestId)
    if (this.starting.get(resident)?.request === requestId) this.starting.delete(resident)
    const snapshots = this.host.dependencies.workspaceSnapshots
    if (!snapshots) return
    const release = this.hold(resident)
    const reading = this.reading(resident)
    const endings = this.endings.get(resident) ?? new Set<ClosingCapture>()
    this.endings.set(resident, endings)
    let readOver = () => {}
    const ending: ClosingCapture = { state: "reading", read: new Promise<void>((resolve) => (readOver = resolve)) }
    endings.add(ending)
    /** Its read of the live files is fixed, or it ended: the person's steer and the next agent's held writes may go. */
    const read = () => {
      reading()
      readOver()
    }
    const cwd = resident.snapshot.session.cwd
    const began = Date.now()
    let captured: string | undefined
    void snapshots
      .endRun(requestId, () => {
        read()
        if (ending.state !== "reading") return
        const at = Date.now()
        // A folder whose turns go with no checkpoint before them takes them again once one holds it in time.
        if (at - began <= (this.host.dependencies.checkpointWaitMs ?? BEFORE_CHECKPOINT_WAIT_MS)) this.slow.delete(cwd)
        ending.state = "fixed"
        ending.at = at
      })
      .then(
        async (snapshot): Promise<NonNullable<RunSnapshots["after"]>> => {
          captured = snapshot.id
          // A next turn whose writes aren't held is known to write only by its harness's report, which may come late.
          const next = this.starting.get(resident)
          if (ending.state === "fixed" && next && !next.held) await pause((ending.at ?? 0) + FIRST_TOOL_GRACE_MS - Date.now())
          return ending.state === "overlapped" ? {
            kind: "unavailable",
            reason: "The next turn started before this closing checkpoint held the workspace, so it may hold the next turn's edits",
          } : ({
            kind: "ready",
            snapshot,
          })
        },
        (error): NonNullable<RunSnapshots["after"]> => ({
          kind: "unavailable",
          reason: errorMessage({ error }),
        })
      )
      .then(async (after) => {
        // The next turn may write now. A move still needs both boundaries on this request, even if the
        // closing pack finished first or Stop moved the session to another generation.
        read()
        this.host.drain(resident)
        const baseline = this.saving.get(requestId)
        if (baseline) await baseline.catch(() => undefined)
        resident.snapshot = {
          ...resident.snapshot,
          requests: resident.snapshot.requests.map((item) =>
            item.id === requestId && item.snapshots
              ? { ...item, snapshots: { ...item.snapshots, after } }
              : item
          ),
        }
        // Release after the journal commits but before the last batch reports the turn at rest.
        // On failure the storage fault must block departure before the capture lets go.
        this.host.flush(resident, release)
        if (captured) this.refused(resident, captured)
      })
      .catch((error) => this.host.storageFailed(resident, { error }))
      .finally(() => {
        endings.delete(ending)
        if (!endings.size) this.endings.delete(resident)
        read()
        release()
        // Whatever moved the generation meanwhile (a wake, a relaunch) drained while this held the queue: what waits goes now.
        // On 2026-11-11 a steer's message sat 15 minutes after Claude's stop woke its session during a slow snapshot.
        this.host.drain(resident)
        this.host.residencyChanged(resident)
      })
  }

  private target(id: string, requestId: string, position: "before" | "after") {
    const resident = this.host.require(id)
    if (
      resident.checkpointing ||
      resident.rewinding ||
      resident.opening ||
      resident.transferring ||
      resident.snapshot.session.status === "running" ||
      resident.snapshot.requests.some(
        (request) =>
          request.status === "queued" || request.status === "dispatching"
      )
    )
      throw new Error(
        "Wait for this conversation's pending work to finish before rewinding"
      )
    const request = resident.snapshot.requests.find(
      (item) => item.id === requestId
    )
    const boundary = request?.snapshots?.[position]
    if (
      (position === "after" && request?.status !== "completed") ||
      boundary?.kind !== "ready"
    )
      throw new Error(`This turn has no workspace checkpoint at that point${boundary?.kind === "unavailable" ? `: ${boundary.reason}` : ""}`)
    return { resident, snapshot: boundary.snapshot }
  }

  async preview(
    id: string,
    requestId: string,
    position: "before" | "after"
  ): Promise<RewindPreview> {
    const snapshots = this.host.dependencies.workspaceSnapshots
    if (!snapshots) throw new Error("Workspace checkpoints are unavailable")
    const { snapshot } = this.target(id, requestId, position)
    const preview = await snapshots.preview(snapshot.id)
    // Whose each file is: a rewind takes back everyone's changes since the checkpoint, the person's and other Threads' too.
    try {
      const scope = preview.target.scope
      const writers = this.host.dependencies.rewindWriters?.(preview.changedFiles.map((path) => join(scope, path)), snapshot.createdAt)
      if (writers) preview.writers = Object.fromEntries(preview.changedFiles.flatMap((path) => {
        const found = writers[join(scope, path)]
        return found ? [[path, found]] : []
      }))
    } catch (error) {
      hostWarn("rewind", "whose files a rewind takes back could not be read", { error: errorMessage({ error }) })
    }
    return preview
  }

  /**
   * One finished turn's two checkpoints, compared, with the folder they
   * saved; undefined unless both were saved. Read from the request as its
   * conversation keeps it, so a conversation nobody has open is read
   * without loading it.
   */
  turn(id: string, requestId: string): { scope: string; comparison: CheckpointComparison } | undefined {
    const snapshots = this.host.dependencies.workspaceSnapshots
    if (!snapshots) return undefined
    const request = this.host.request(id, requestId)
    const before = request?.snapshots?.before
    const after = request?.snapshots?.after
    if (before?.kind !== "ready" || after?.kind !== "ready") return undefined
    const comparison = this.compare(snapshots, before.snapshot.id, after.snapshot.id)
    return { scope: comparison.root, comparison }
  }

  private compare(snapshots: NonNullable<LiveAccess["dependencies"]["workspaceSnapshots"]>, before: string, after: string): CheckpointComparison {
    const key = `${before}:${after}`
    // Each read keeps both checkpoints past the next prune, so reading never finds a store gone.
    const trees = snapshots.trees(before, after)
    const open = this.turns.get(key)
    if (open) {
      this.turns.delete(key)
      this.turns.set(key, open)
      return open
    }
    const turn = snapshots.compare(trees)
    this.turns.set(key, turn)
    for (const [oldest, kept] of this.turns) {
      if (this.turns.size <= OPEN_TURNS) break
      kept.close()
      this.turns.delete(oldest)
    }
    return turn
  }

  async rewind(id: string, input: RewindInput): Promise<LiveSnapshot> {
    const snapshots = this.host.dependencies.workspaceSnapshots
    if (!snapshots) throw new Error("Workspace checkpoints are unavailable")
    const command = RewindInputSchema.parse(input)
    const position = command.position ?? "after"
    const { resident, snapshot } = this.target(id, command.requestId, position)
    const plan: RewindPlan = {
      sourceId: id,
      fork: {
        id: command.id,
        provider: resident.snapshot.session.harness,
        point: {
          kind: position === "before" ? "before-run" : "run",
          requestId: command.requestId,
        },
      },
      targetId: snapshot.id,
      expectedId: command.expectedId,
    }
    resident.rewinding = true
    try {
      const { keptAsIs } = await snapshots.restore(plan, () => {
        this.fork(id, plan.fork)
      })
      // The window said which before the person chose (`RewindPreview.keptAsIs`); the log keeps it with the rewind.
      if (keptAsIs.length) hostLog("rewind", "a rewind left files as they were", { files: keptAsIs.length })
      return this.host.require(command.id).snapshot
    } finally {
      resident.rewinding = false
      this.host.noteWork(resident)
    }
  }

  async recover(): Promise<LiveSnapshot[]> {
    const snapshots = this.host.dependencies.workspaceSnapshots
    if (!snapshots) return []
    const restored: LiveSnapshot[] = []
    for (const plan of snapshots.pending()) {
      if (plan.fork.point.kind === "native")
        throw new Error("Unsupported saved rewind point")
      const { resident, snapshot } = this.target(
        plan.sourceId,
        plan.fork.point.requestId,
        plan.fork.point.kind === "before-run" ? "before" : "after"
      )
      if (snapshot.id !== plan.targetId)
        throw new Error("The saved rewind does not match the source answer")
      resident.rewinding = true
      try {
        await snapshots.restore(plan, () => {
          this.fork(plan.sourceId, plan.fork)
        })
        restored.push(this.host.require(plan.fork.id).snapshot)
      } finally {
        resident.rewinding = false
        this.host.noteWork(resident)
      }
    }
    return restored
  }
}

/** Why a turn has no `before`: its agent may have changed the workspace before the checkpoint held it. */
function firstReason(by: "write" | "tool"): string {
  return by === "write"
    ? "The agent first wrote before the checkpoint held the workspace, so it may hold the turn's own edits"
    : "The agent started a tool before the checkpoint surely held the workspace, so it may hold the turn's own edits"
}

function pause(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve()
}
