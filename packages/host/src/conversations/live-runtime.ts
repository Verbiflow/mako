import type { InstructionTiming } from "./send-timing.js"
import type { DispatchHost } from "./dispatch-origin.js"
import type { Git } from "@mako/git"
import type { HeldRedaction } from "@mako/sessions/held-redaction"
import type { Admission } from "../base/admission.js"
import { onWindows } from "../base/platform.js"
import type { Foreground } from "../base/foreground.js"
import type { HostWork } from "../base/event-loop.js"
import { errorMessage, type FailureBoundary } from "../base/error-message.js"
import { dirname } from "node:path"
import { hostWarn } from "../base/host-log.js"
import { currentRecordPath } from "@mako/sessions/record-files"
import type { PromptAttachment, LiveSessionState } from "../contracts/providers-acp.js"
import type {
  AccountSwitchWait,
  LiveBatch,
  InterruptionReason,
  LiveDriverEvent,
  LiveRequest,
  LiveSnapshot,
  LiveStartOptions,
  LiveSummary,
  SignInHold,
  SignInResume,
  TurnContinuation,
} from "../contracts/live-conversations.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { McpRegistrySnapshot } from "../contracts/mcp-skills-integrations.js"
import type { ChildSource, ThreadPage } from "@mako/sessions"
import type { SessionModel, SessionSettings } from "@mako/sessions/settings"
import type {
  ProviderBinding,
  ResumeVerdict,
  ContextTransfer,
  ConversationControl,
  TransferInput,
} from "../contracts/conversation-control.js"
import type {
  AdmittedLiveDriver,
  ConversationTools,
  WriteHolds,
} from "../harnesses/index.js"
import type { ControlInstructions, ControlSaid, ReminderCadence } from "./control-cadence.js"
import type { RoleRuleLines } from "../contracts/fin-tuning.js"
import type { LiveJournal } from "./live-journal.js"
import type { JournalReclaims } from "./journal-reclaim.js"
import type { LiveMoves } from "./live-moves.js"
import type { NativeSourceIdentity, SessionMemory, SourceRef, ThreadStore } from "../threads/index.js"
import type { ThreadEnvironment } from "../contracts/thread-environments.js"
import type { RoutedThread } from "../contracts/native-routing.js"
import type { CallThread } from "../contracts/native-calls.js"
import { checkoutOf, worktreeAt } from "../contracts/worktree-paths.js"
import type { Actor } from "../contracts/thread-identity.js"
import type { StartPurpose } from "../contracts/thread-purposes.js"
import type { WorkspaceSnapshots } from "../workspaces/index.js"
import type { FileWriters } from "../contracts/workspace-snapshots.js"
import type { TurnSteps } from "./interrupted-turn.js"
import type { ContextBundles } from "./live-context.js"
import type { PlanBuild } from "../contracts/plan-builds.js"
import type { ResidencyBudget } from "../contracts/residency.js"
import type { GoalObservation } from "../contracts/live-goals.js"
import type { TurnLedger } from "./live-turn-changes.js"
import type { TurnReviewLedger } from "./live-turn-review.js"

export interface ProviderConnection {
  driver: AdmittedLiveDriver
  session: LiveSessionState
}

/**
 * Why Mako stops a provider's turn, as the host log says it: the person's Stop, a handoff of the Thread to another
 * machine, a goal at its token budget, a conversation Mako can't save, or the person's message steered into a turn
 * whose harness would have held it (`steer`).
 */
export type ProviderStop = "person" | "handed-off" | "goal-budget" | "not-saved" | "steer"

/** How each Stop Mako sends ends the turn it stops: only the person's own reads as `stopped`. */
export const STOPPED_FOR = {
  person: "stopped",
  "handed-off": "handed-off",
  "goal-budget": "goal-budget",
  "not-saved": "not-saved",
  steer: "steered",
} as const satisfies Record<ProviderStop, InterruptionReason>
export type StoppedFor = (typeof STOPPED_FOR)[ProviderStop]

export interface Resident {
  /** The work that read this conversation in from disk (`HostWork.current`), for the memory readout. */
  loadedBy?: string
  /**
   * Why its gone worktree couldn't be made again before its last start (`restoreWorktree`), for the hold its messages
   * then wait under (`FolderHold`): `project` when it's the project it's made from that's gone.
   */
  folderRemake?: { path: string; why: string; project?: string }
  closing?: boolean
  closeOperation?: Promise<void>
  checkpointing?: Set<Promise<void>>
  /**
   * A checkpoint is reading the workspace's live files, before its read is fixed (`LiveCheckpoints.reading`): the part of
   * `checkpointing` that what the person sends into a running turn waits for.
   */
  checkpointReading?: boolean
  /** Turns whose changes the attribution journal is still settling: the conversation stays in memory to keep their count. */
  counting?: number
  rewinding?: boolean
  connections: Map<string, ProviderConnection>
  bindingGenerations: Map<string, number>
  transferring: boolean
  /**
   * Where the transfer under way stands, by its id. A Stop holds it back only while it's `preparing` or `opening`;
   * once its destination is `committed` (the conversation's state, written, names it the binding), it completes
   * through `closing` the source to `done`, and a Stop pauses its message with the rest of the queue, so the
   * conversation always has a binding it can use (`docs/delivery-queue.md`).
   */
  transferPhase?: { id: string; phase: "preparing" | "opening" | "committed" | "closing" | "done" }
  transferOperation?: Promise<void>
  /**
   * The binding a transfer is opening, which the conversation doesn't listen
   * to yet, and what its harness said while it opened that the conversation
   * draws (`drawnWhileOpening`): taken in when the transfer goes on with it.
   */
  transferOpening?: { bindingId: string; said: LiveBatch["updates"] }
  snapshot: LiveSnapshot
  journalSnapshot?: LiveSnapshot
  /** The last published roster included Fins the journal omits. Send the next roster whole. */
  resendRoster?: boolean
  journal: LiveJournal
  driver: AdmittedLiveDriver | null
  storageFault?: boolean
  /** The next try at a journal it couldn't write, while `storageFault` holds (`saveAgain`). */
  savingAgain?: ReturnType<typeof setTimeout>
  generation: number
  opening: boolean
  openingOperation?: Promise<void>
  /** A driver start still in its native setup; Close cancels it instead of waiting it out. */
  starting?: { driver: AdmittedLiveDriver; bindingId: string }
  /** Cleanup of bindings whose process exited by itself; a start of the same binding waits for it. */
  exited?: Map<string, Promise<void>>
  pendingCharacters: number
  updates: LiveBatch["updates"]
  /** See `LiveSnapshot.activityAt`; the next flush publishes it. */
  activityAt?: number
  timer: ReturnType<typeof setTimeout> | null
  /** When `timer` flushes (`performance.now()`), so a change that can't wait as long brings it sooner. */
  timerDue?: number
  /** When it last flushed (`performance.now()`): the next change waits until a batch's frame has passed since. */
  flushedAt?: number
  /** Whether the turn under way has flushed any of its words: its first text or thinking goes at once (`schedule`). */
  saidWords?: boolean
  /**
   * Whether a batch withdrew blocks the base covered since a merge last landed: the base still holds them, so a refresh
   * reads the record again though a block stands past what it covers (`refreshedSnapshot`).
   */
  withdrawnUnderBase?: boolean
  /** The timer that says what waits ahead of its batch to this machine's windows (`LiveAhead`), and when it last did. */
  aheadTimer?: ReturnType<typeof setTimeout>
  aheadAt?: number
  /** How much waiting text was last said ahead, so the same text isn't said twice. */
  aheadSaid?: number
  displayPrompt?: string
  /** When anything last loaded or changed it; the memory budget lets the oldest go first. */
  usedAt?: number
  /** When this ready provider became eligible to leave the bounded warm pool. */
  idleSince?: number
  idleTimer?: ReturnType<typeof setTimeout>
  /**
   * A resting provider something holds looks again once per idle window (`LiveHibernation.recheckHeld`), so a hold that
   * ends without word of it doesn't keep the process for good.
   */
  holdRecheck?: ReturnType<typeof setTimeout>
  /** The person started writing. Pressure gives them the same idle window as the timer. */
  composing?: boolean
  /** Intentional transport teardown; prompts accepted during it wake afterwards. */
  hibernating?: Promise<void>
  /**
   * The Thread's values its provider last started with, and what they were read for. A wake starts with them again,
   * unread, only while `until` hasn't passed: the end of the idle window the provider was hibernated inside (the warm
   * pool's limit or memory pressure closed it), when the process the wake replaces would still be running on them.
   */
  startedWith?: StartedWith
  /**
   * A model, reasoning or fast its own harness's session takes from the next message on (a move to the harness it's on,
   * `moveOn`): the process running now was started on what it had, so the next message that names none carries this.
   */
  retuned?: SessionSettings
  /**
   * How many access changes the harness hasn't answered yet (`LiveConversations.setMode`). Nothing is dispatched while
   * one is on its way: a message that arrives behind a change to a narrower level never starts its turn under the
   * wider one the session is leaving.
   */
  modeChanging?: number
  /**
   * A launch-only access level chosen while the process worked (`LiveConversations.setMode`): once it comes to rest it
   * closes and the mode is recorded for its next launch, and only then is the choice answered. It counts in
   * `modeChanging` meanwhile, so nothing goes under the level the person left.
   */
  relaunch?: { modeId: string; settle: (error?: Error) => void }
  /** Drivers may await a session lease before they can interrupt it. No successor may start in that interval. */
  cancelling?: number
  /** Changes even when the next dispatch ends before an earlier Stop gets its answer. */
  lastDispatch?: string
  /** One coalesced resume for every prompt that arrives while hibernated. */
  waking?: Promise<void>
  /**
   * This host closed binding `bindingId`'s process itself, every close confirmed, and its record read `checkpoint` once
   * it had (`LiveHibernation.hibernateNow`): what lets the next wake skip the ownership probe (`ownershipVerdict`).
   */
  closedCleanly?: { bindingId: string; checkpoint: string }
  /** At most one automatic account reopen for an input proven unsent. */
  accountRefreshRequest?: string
  /** A message the harness refused because a turn of its own ran (`TurnInProgressError`), and how often in a row. */
  turnInProgress?: { request: string; refusals: number }
  /** Set while an input waiting for an account switch retires and reopens this session. */
  accountSwitching?: boolean
  /**
   * The person gave its Thread new variables (`LiveConversations.refreshEnvironment`): its provider starts again on them
   * before its next message, at the first moment it can close without cutting work short.
   */
  freshEnvironment?: boolean
  /** The Resume of work paused on a sign-out while it runs; a second press shares it. */
  signInResume?: Promise<SignInResume>
  retireWhenIdle?: boolean
  /** The scheduled continuation of a turn that ended on a dropped connection, while it is pending. */
  autoContinue?: { requestId: string; timer: ReturnType<typeof setTimeout>; restarted: boolean }
  /** Mako's goal loop's next continuation, while it waits. */
  goalContinue?: ReturnType<typeof setTimeout>
  /** The turn whose tokens the goal is counting, and the goal's count before it. */
  goalTurn?: { request: string; before: number }
  /**
   * The side answer the driver is writing, until its call returns, which
   * can be after Stop showed it stopped; its process stays open meanwhile,
   * and the next question waits for `driving`.
   */
  sideAnswer?: { exchange: string; controller: AbortController; driving: Promise<void> }
  /**
   * The request the user pressed Stop on, until it settles. However its
   * driver ends it (an acknowledged cancel, a closed process, a failed
   * result), it settles stopped and is never continued automatically.
   */
  stopping?: string
  /**
   * Why `stopping` was stopped (`STOPPED_FOR`): the user's Stop, Mako handing the Thread to another machine, a goal at
   * its token budget, or a turn Mako couldn't save (`stoppingError` says what failed).
   */
  stoppingFor?: StoppedFor
  stoppingError?: string
  /** The background work a handoff stops with the turn (`Interruption.stopped`), until the turn settles. */
  stoppingWork?: string[]
  /** The running turn's steps and results in the order they arrived; see `TurnSteps`. */
  steps?: TurnSteps
  /**
   * The standing lines of Mako's note its process last heard (`standingLines`). Forgotten when the harness compacts
   * or rewinds its history and when a send fails, so the next prompt carries them all again.
   */
  controlSaid?: ControlSaid
  /** Only the answer to this dispatch may advance the receipt. */
  pendingNote?: { attemptId: string; generation: number; said: ControlSaid }
}


/** What a provider's start read that a wake of the same session can start with again (`Resident.startedWith`). */
interface StartedWith {
  bindingId: string
  cwd: string
  title: string | undefined
  environment: ThreadEnvironment
  until?: number
}

/** Notes the Thread's values a provider is about to start with; one that got none keeps nothing. */
export function noteStartedWith(resident: Resident, bindingId: string, cwd: string, title: string | undefined, environment: ThreadEnvironment | undefined): void {
  resident.startedWith = environment && { bindingId, cwd, title, environment }
}

/** A launch's native routing (`ProviderStartOptions.nativeRouting`): only a Thread given Mako's tools has `agents_start` to route to. */
export function launchRouting(dependencies: Pick<Dependencies, "agents">, session: string, tools: ConversationTools | undefined): (() => RoutedThread) | undefined {
  const agents = dependencies.agents
  if (!tools?.makoUrl || !agents) return undefined
  return () => ({ role: agents()?.leadsFins(session) ? "lead" : "thread" })
}

/** Next-prompt suggestions as live conversations reach them (`conversations/prompt-suggestions.ts`). */
export interface LivePromptSuggestions {
  /** Whether a harness that suggests by itself is asked to for this conversation, read as it launches. */
  launches(conversation: string): Promise<boolean>
  /** Its harness suggested `text` after a turn. */
  harnessSuggested(conversation: string, text: string): void
  /** A turn of the conversation started: an ask still out for the turn before is dropped. */
  turnStarted(conversation: string): void
  /** A turn of the conversation ended: a harness Mako asks is asked now if a window shows the Thread. */
  turnEnded(conversation: string): void
}

/** A launch's `ProviderStartOptions.promptSuggestions`: read as the harness starts, so a Fin's launch is never asked. */
export function launchSuggestions(dependencies: Pick<Dependencies, "promptSuggestions">, conversation: string): (() => Promise<boolean>) | undefined {
  if (!dependencies.promptSuggestions) return undefined
  return async () => (await dependencies.promptSuggestions?.()?.launches(conversation)) === true
}

/**
 * A launch's ask before its turn ends (`ProviderStartOptions.finStop`): only a Thread given Mako's tools may have
 * `agents_report` to call, and `finStop` asks only one whose listing had it.
 */
export function launchFinStop(dependencies: Pick<Dependencies, "agents">, conversation: string, tools: ConversationTools | undefined): (() => string | undefined) | undefined {
  const agents = dependencies.agents
  if (!tools?.makoUrl || !agents) return undefined
  return () => agents()?.finStop?.(conversation)
}

/** What a compacted Thread hears of its notes at its next tool call (`ProviderStartOptions.keptNotes`). */
export function launchKeptNotes(dependencies: Pick<Dependencies, "agents">, conversation: string, binding: string): (() => string | undefined) | undefined {
  const agents = dependencies.agents
  return agents && (() => agents()?.keptNotes?.(conversation, binding)?.take())
}

/**
 * A launch's native calls (`ProviderStartOptions.nativeCalls`): only a Thread
 * given Mako's tools has them to route to. Read at each call, so a
 * worktree_move or a recipe published mid-session counts from then on.
 */
export function launchCalls(dependencies: Pick<Dependencies, "threads" | "builds" | "agents">, conversation: string, cwd: string, tools: ConversationTools | undefined, environment: ThreadEnvironment | undefined): (() => CallThread) | undefined {
  if (!tools?.makoUrl) return undefined
  return () => ({
    ...callThreadOf(dependencies.threads, conversation, cwd, environment, dependencies.builds?.(), dependencies.agents?.()?.startRetries?.(conversation)),
    computer: Boolean(tools.computerUrl && !tools.computerUnavailable),
  })
}

/** The Thread a conversation's calls run in, as routing reads it now: its folder, its worktree and main checkout, its recipe. */
export function callThreadOf(store: Pick<ThreadStore, "journalPlacement" | "worktrees"> | undefined, conversation: string, cwd: string, environment: ThreadEnvironment | undefined, builds?: CallThread["builds"], startRetries?: readonly string[]): CallThread {
  const recipe = environment?.recipe
  const thread = store?.journalPlacement(conversation)?.thread
  const found = thread ? worktreeAt(store.worktrees().filter((worktree) => worktree.thread === thread), cwd) : undefined
  const checkout = found && checkoutOf(found.worktree)
  return {
    folder: cwd,
    ...found && checkout && { worktree: checkout, main: checkout === found.worktree.path ? found.worktree.repoRoot : found.worktree.project },
    ...recipe?.kind === "ready" && { recipe: { kind: "ready" as const, processes: recipe.processes.map((process) => process.name) } },
    // A committed recipe waiting for approval isn't "no recipe": setting up another would only stand in its place.
    ...recipe?.kind === "none" && !recipe.unapproved && { recipe: { kind: "none" as const } },
    ...onWindows() && { shell: "unknown" as const },
    ...builds && { builds },
    ...startRetries?.length && { startRetries },
  }
}

/** What a conversation's Fins are to its turns and its roster (`Agents`). */
export interface ConversationChildren {
  /** A Fin's edge was just written, under the op its start named: it leaves the line of those waiting (`queueRefresh`). */
  edgeWritten?(op: string): void
  /** A Thread's Sessions changed (an Apex's `+`): Mako's check-in leaves a conversation that no longer leads its Fins. */
  sessionsChanged?(thread: string): void
  /** The words that send a Fin back to report before its turn ends, where its harness asks (`Agents.finStop`), or undefined to let it end. */
  finStop?(conversation: string): string | undefined
  /** Its harness compacted the conversation's context (`Agents.compacted`). */
  compacted?(conversation: string, how: "said" | "seen"): void
  /** What a compacted conversation has to hear of its notes, once (`Agents.keptNotes`). */
  keptNotes?(conversation: string, binding: string): { key: string; take(): string | undefined } | undefined
  keptNotesAnswered?(conversation: string, attempt: string): void
  /** A start made its Thread a deliberate Apex (`LiveStartOptions.apex`): its profile and files are written before it runs. */
  apexMade?(thread: string, apex: import("../contracts/apexes.js").ApexStart): void
  /** The keys of this conversation's starts refused for overlap lately (`Agents.startRetries`): their retries ask nobody. */
  startRetries?(conversation: string): readonly string[]
  /** Whether a move of its Apex takes this Fin's record with it (`Agents.carried`): then it holds no release. */
  carried?(child: string): boolean
  /** When the last window's current look lapses. */
  watchedUntil?(conversation: string): number | undefined
  /** The conversation's Fins as roster entries, the same array until one of them changes. */
  roster(conversation: string): readonly import("../contracts/native-agents.js").NativeAgent[]
  /** The conversation's armed wait as its waiting line reads (`turnWaitLine`), the same object until it changes. */
  turnWaitLine?(conversation: string): import("../contracts/turn-waits.js").TurnWaitLine | undefined
  /** Whether the conversation hears its Thread's Fins move: its Thread's newest Session's. Its Fins hold no other. */
  showsFins?(conversation: string): boolean
  /** Stops one of them, by its Thread: false when it isn't the conversation's or has nothing running. */
  stopChild(conversation: string, child: string, stopId: string): Promise<boolean>
  /** One of the conversation's requests settled. */
  settled(conversation: string, request: string): void
  /** The live engine stamped activity in the conversation (`Resident.activityAt`): output, a step. Called for every stamp, so it must cost next to nothing. */
  active?(conversation: string): void
  /** Its harness took input: a message as its turn, or a steer into the turn it runs. */
  inputDelivered?(conversation: string, input: Pick<LiveRequest, "id" | "text" | "actor"> & Partial<Pick<LiveRequest, "digest" | "continues" | "goal" | "preserveQuestions">>, delivery: "turn" | "steer"): void
  /** Whether the conversation's Thread leads Fins (`Agents.leadsFins`). */
  leadsFins(conversation: string): boolean
  /** The person's front door, or the precedence of newer instructions that overtook an agent's queued message. */
  frontDoor(conversation: string, request: Pick<LiveRequest, "actor"> & Partial<Pick<LiveRequest, "id" | "nativeDelivery">>, includeGuidance?: boolean, whole?: boolean, forgot?: boolean, reminders?: ReminderCadence): string[]
  /** The person's standing rules the conversation reads, as standing lines of Mako's note by name (`roleRuleLines`). */
  ruleLines(conversation: string): RoleRuleLines & import("../contracts/apexes.js").ApexStandingLines
  /** Whether a turn of the conversation a usage limit cut may go on now: a Fin's takes a place as anything else does. */
  mayWake?(conversation: string): boolean
  /** Hold a local Fin's automatic restart until it has a place. */
  deferRestart?(conversation: string, resume: () => void): boolean
  /**
   * At a request's handoff: whether a message Mako sent a Fin by itself (a pull request's outcome) still holds. False
   * refuses it with nothing sent; any other request is always admitted.
   */
  admits?(conversation: string, request: Pick<LiveRequest, "id" | "actor">): boolean
}

/** `provider`'s driver, where a new session of it can start here (`Dependencies.startable`). */
export function startableDriver(dependencies: Pick<Dependencies, "driver" | "startable" | "appPath">, provider: string): AdmittedLiveDriver | undefined {
  const driver = dependencies.driver(provider)
  if (!driver) return undefined
  return (dependencies.startable ? dependencies.startable(provider) : driver.available(dependencies.appPath)) ? driver : undefined
}

/** What a launch on `harness` reads its account from, each time: the binding's pin (`LiveConversations.pinnedAccount`), else the selected account. */
export function launchAccount(resident: Resident, harness: string, pending?: { id: string; account?: string; approvedLogin?: string }) {
  const pin = () => {
    const binding = activeBinding(resident)
    if (pending && resident.transferPhase?.id === pending.id && resident.transferPhase.phase === "opening") return pending
    return binding?.provider === harness ? binding : undefined
  }
  return { pinnedAccount: () => pin()?.account, approvedLogin: () => pin()?.approvedLogin }
}
export interface Dependencies {
  /** The retirement reader has checked the current journal and found no unfinished work. */
  coldSettled?(id: string): boolean
  /** Other work sharing this provider's checkout or machine. */
  workspaceBusy?(id: string, cwd: string): boolean
  /** The person's variables' values this host holds: hidden in every update a conversation takes (`LiveEvents.take`). */
  heldRedaction?(): HeldRedaction | null
  /** How full each context is, and where its harness compacts (`context-room.ts`). */
  contextRoom?: Pick<import("./context-room.js").ContextRoom, "observe" | "forget">
  /** The models a harness offers as its catalog last read them; undefined while it hasn't been read. */
  heldModels?(harness: string): readonly SessionModel[] | undefined
  /** This host's start on its data root (`takeHostStart`), which its epoch carries; none, an epoch no window orders. */
  start?: import("../base/host-start.js").HostStart
  /** The host has begun to stop, though these conversations haven't yet (a stop while the host still starts): reads in slices end. */
  stopping?(): boolean
  /** This machine's build slots now, for the note a heavy suite started while each is in use hears (`build-slots-full`). */
  builds?(): CallThread["builds"]
  /** Nobody is at this host to sign a harness in: every start is unattended (`ProviderStartOptions.unattended`). */
  unattended?: boolean
  /** Held while a harness starts, so the host's routine work waits for it (`base/foreground.ts`). */
  foreground?: Pick<Foreground, "hold" | "started">
  /**
   * What the host is doing, named: who reads a conversation in from disk is counted to it (`LiveRecords`); `run` names
   * the conversations' own work that reads them in (the sweep moving journals' copies, a resume's reads at start).
   */
  work?: Pick<HostWork, "current"> & Partial<Pick<HostWork, "run">>
  /**
   * Whether a window shows conversation `id` now (`LiveHistoryReader.shown`): one on screen stays in memory, as the
   * residency rule has it, so the work that reads others in never makes its next read start over.
   */
  historyShown?(id: string): boolean
  /** `starting`: the harness whose start waits on it, which waits for that harness's own listing alone (`McpRegistry.discover`). */
  mcpSnapshot?(cwd: string, starting?: string): Promise<McpRegistrySnapshot>
  workspaceSnapshots?: WorkspaceSnapshots
  /** How long a turn's held writes wait for its checkpoint to hold the workspace, and how long a capture may take before it's slow (`BEFORE_CHECKPOINT_WAIT_MS`). */
  checkpointWaitMs?: number
  /** A checkpoint missed dispatch: bounded diagnostic telemetry, never part of sending. */
  checkpointTimedOut?(waitedMs: number): void
  /**
   * Where a turn's checkpoint holds its agent's writes, on a harness that holds them (`ProviderLiveDriver.firstWrite`):
   * the message then goes at once instead of waiting for the checkpoint.
   */
  writeHolds?: WriteHolds
  /** Who changed each of these files (absolute) since `since`, as the attribution journal knows; undefined while it isn't open. */
  rewindWriters?(paths: readonly string[], since: number): FileWriters | undefined
  appPath: string
  tools?(
    bindingId: string,
    conversationId: string
  ): ConversationTools | undefined | Promise<ConversationTools | undefined>
  /** The Thread's values for an agent process about to start; never blocks the start when they can't be had. */
  threadEnvironment?(conversationId: string, title?: string, cwd?: string): Promise<ThreadEnvironment | undefined>
  /** The Threads each conversation's Thread leads (`Agents`). */
  agents?(): ConversationChildren | undefined
  /** Next-prompt suggestions (`PromptSuggestions`), once they're open. */
  promptSuggestions?(): LivePromptSuggestions | undefined
  /**
   * The lines of Mako's note ahead of a prompt: Local Control and the values
   * the conversation's process started with, which its process hears once
   * and then as they change (`standingLines`), and notices, each said once.
   * The note wraps them with anything Mako has to tell about the conversation itself.
   */
  controlInstructions?(bindingId: string, conversationId: string, thread: Pick<RoutedThread, "role">, timing?: InstructionTiming): ControlInstructions | Promise<ControlInstructions>
  /** What this process put in a slot of its harness's own that a compaction leaves standing (`ToolDelivery.slot`), by fingerprint. */
  slotHeld?(bindingId: string): ReadonlyMap<string, string> | undefined
  revokeTools?(bindingId: string, conversationId: string): void | Promise<void>
  /** The provider hibernates: its grants end, and what its agent built in Local Control waits for it to wake. Without this, `revokeTools`. */
  suspendTools?(bindingId: string, conversationId: string): void | Promise<void>
  root: string
  /**
   * What each saved journal says of its conversation, read before the conversations are made (`listJournals`): `open`
   * lists from it and opens only a journal it doesn't have. Without it, `open` reads every journal as it runs.
   */
  listed?: ReadonlyMap<string, import("./live-records.js").ListedJournal>
  checkpoint?(path: string, provider?: string): Promise<string | undefined>
  /** Where the catalog lists the session with this identity now; `nativePath` is kept when it still lists it there. */
  nativePath?(identity: NativeSourceIdentity): string | undefined
  /** The environment of the account a binding ran on, to find its native session; host-only. */
  accountEnv?(binding: ProviderBinding): Promise<NodeJS.ProcessEnv>
  /** The account a harness has selected and a digest of `account`'s credentials. Without it, work paused on a sign-out waits to be resumed by hand. */
  signInState?(harness: string, account: string): Promise<{ selected: string; credential: string }>
  /** Opaque, durable receipt of a provider-verified login. Principal equality alone is not renewed authentication. */
  signInProof?(harness: string, account: string): import("../harnesses/index.js").VerifiedSignIn | undefined
  signInSequence?(harness: string): number | undefined
  signInEvents?(listener: (receipt: import("../harnesses/index.js").VerifiedSignIn) => void): () => void
  /** The archive/ownership boundary, checked again before automatic release. */
  signInAllowed?(id: string): boolean
  /** Who has a saved binding's native session and whether its record moved; see `ResumeVerdict`. */
  resumeVerdict?(binding: ProviderBinding): Promise<ResumeVerdict>
  /**
   * Resolves true once this host's own provider processes for binding `id` have exited, false after `withinMs`
   * (`ProviderChildren.closed`): a wake waits on it before asking who has the session open, so it never sees its own.
   */
  ownProcessesClosed?(id: string, withinMs: number): Promise<boolean>
  /** Whether `cwd` isn't a folder on this computer now: a connected provider there sleeps before a prompt (`leaveRemovedFolder`). */
  folderMissing?(cwd: string): boolean
  /** The same folder in the project a since-removed worktree holding `cwd` was made from; undefined while `cwd` is there. */
  projectFolderOfRemoved?(cwd: string): string | undefined
  /**
   * Makes again the Thread worktree `cwd` is in when it's gone, before conversation `id` starts there
   * (`ThreadWorktreeService.remakeGone`): one retired from under a finished Fin, or one removed outside Mako. Undefined,
   * with nothing awaited, for a folder that's there: every start asks. Settles whether or not it could: a start in a
   * folder still gone goes on, and its messages wait for the folder with what this said (`FolderHold`).
   */
  restoreWorktree?(id: string, cwd: string): Promise<import("../contracts/thread-worktrees.js").WorktreeRestored | undefined> | undefined
  /**
   * The same for a worktree whose project moved, once the person chose where it is now (`ThreadWorktreeService.remakeFrom`):
   * the worktree's record moves to `chosen` and the worktree is made again from there.
   */
  remakeWorktreeFrom?(id: string, cwd: string, chosen: string): Promise<import("../contracts/thread-worktrees.js").WorktreeRestored | undefined>
  /** The conversation changed in a way that may let a waiting move go ahead (`LiveConversations.relocation`); called on the write path. */
  settled?(conversationId: string): void
  /** A turn began: the conversation went to running. */
  turnStarted?(conversationId: string): void
  /** A steer reached the turn the conversation runs, from `steer.actor` (none: the person's). */
  steered?(conversationId: string, steer: Pick<LiveRequest, "actor">): void
  /** A turn ended in `cwd`, failed or stopped included. */
  turnEnded?(conversationId: string, cwd: string): void
  /** The attribution journal, which counts what each turn changed (`LiveTurnChanges`); undefined until it opens. */
  turnLedger?(): TurnLedger | undefined
  /** The attribution journal as a turn's review and its undo read it (`LiveTurnReview`); undefined until it opens. */
  turnReview?(): TurnReviewLedger | undefined
  /** Git, for an undo's writer and its backup. */
  git?: Git
  driver(provider: string): AdmittedLiveDriver | undefined
  /**
   * Whether a new session of `provider` can start here (`LiveDrivers.startable`): its driver runs now, or its start
   * fetches Mako's copy first. Without it, a driver that runs now.
   */
  startable?(provider: string): boolean
  /**
   * The catalog's listing and reader of native sessions: a handoff carries
   * the child agents they started, and reads again an imported history that
   * older code decoded.
   */
  children?: ChildSource
  /** A harness's id as people read it (the registry's label), in the transcripts a handoff writes and the note it sends. */
  harnessLabel?(harness: string): string
  history(path: string, before?: number): Promise<ThreadPage | null>
  /** `history` from the view an earlier build decoded of the unchanged record; null when there is none (`ThreadPageOptions.stale`). */
  staleHistory?(path: string, before?: number): Promise<ThreadPage | null>
  /**
   * Captures the session at `path` into the record store now: true once its
   * records are there, so a journal may keep the source in place of a copy
   * of its history (`LiveSnapshot.baseSource`).
   */
  holdHistory?(path: string): Promise<boolean>
  /**
   * Notes that the session `nativeId` was given the transcript folder `folder`
   * (`record-carried.ts`), so the record store keeps it as that session's own
   * and a restore writes it back where its first turn names it.
   */
  noteCarried?(harness: string, nativeId: string, folder: string): Promise<void>
  /** The session at `path` as Mako's record store had captured it by `asOf` (`ThreadPageOptions.asOf`). */
  historyAsOf?(path: string, asOf: number, before?: number): Promise<ThreadPage | null>
  emit(event: HostEvent): void
  /** A plan approval was answered with its approve choice and the agent confirmed it; see `PlanBuild`. */
  planBuilt?(planId: string, build: PlanBuild): void
  /** A commit changed the conversation's requests; called on the write path, so it must be cheap and never throw. */
  turns?(previous: LiveSnapshot, next: LiveSnapshot): void
  /**
   * A new conversation's journal was written and placed in its Thread, before its harness starts: nothing else says so
   * until its first batch, which waits for the harness. Cheap, and never throws.
   */
  opened?(conversationId: string): void
  /**
   * Since when this conversation, begun at `createdAt`, waits to hear the account before it runs a turn here: after
   * this Mac was away, the account may have continued or moved its Session meanwhile (`OwnerCheck`), or a continue
   * is being joined now (`CloudMoves.joining`). Undefined when it may run. Asked before every dispatch, so it must be
   * cheap; once it's undefined again, `LiveMoves.ownerChecked` runs what waited. `turn`: a turn would run now from a
   * message no check held yet, which a link down on this Mac's side holds until the account is tried.
   */
  ownerCheck?(conversationId: string, createdAt: number, turn: boolean): number | undefined
  /**
   * The per-user ledger of settings, access mode and live holds per native
   * session. Written from every flush that changes what a connected session
   * reports; consulted before a resume so two hosts never open one store.
   */
  memory?: SessionMemory
  /**
   * The per-user Thread store: every journal registers into a Session, and
   * requests take their actor's principal from it. Without it conversations
   * run as before and carry no Thread identity.
   */
  threads?: ThreadStore
  dispatchHost?(): DispatchHost
  /** Only a fresh launch can establish the account that may publish a local journal. */
  publicationOwner?: () => string | undefined
  checkWebStart?(source: NonNullable<LiveStartOptions["webSource"]>, cwd: string, beside: boolean): Promise<void>
  /**
   * Whether the account this binding's process runs on is being removed: the
   * session then lets go of it as soon as it is idle. Called on every idle
   * check, so it must be cheap when nothing is being removed.
   */
  accountRemoving?(bindingId: string): boolean
  /** Whether the host takes new work; closed while it stops its agents to quit, restart or install. */
  admission?: Admission
  /** Test override for `AUTO_CONTINUE_DELAY_MS`, the wait before Mako continues a dropped turn itself. */
  autoContinueDelayMs?: number
  /** Test override for `GOAL_CONTINUE_DELAY_MS`, the wait before Mako's goal loop continues. */
  goalContinueDelayMs?: number
  /** Test override for `SAVE_AGAIN_MS`, how often Mako tries again to save a conversation it couldn't. */
  saveAgainMs?: number
  /** Test override for `APPROVAL_DELIVERY_MS`, how long an answer's handover to the harness may take. */
  approvalDeliveryMs?: number
  /** Test override for `STOP_DEADLINE_MS`, how long Stop waits for a harness before Mako ends the turn itself. */
  stopDeadlineMs?: number
  /** Test override for ready provider residency. */
  providerIdleMs?: number
  /** Test override for the number of ready transports retained for fast reuse: a fixed number in place of `warmLimit`. */
  providerWarmLimit?: number
  /**
   * How many idle providers this machine keeps warm now, from its memory and what a provider holds (`warmLimit` in
   * `warm-limit.ts`). Read at every decision, so it must be cheap; without it, `PROVIDER_WARM_LIMIT`.
   */
  warmLimit?(): number
  /** How many idle providers stay warm after a decision: past the floor, the host reads the machine's memory while they do. */
  warmKept?(count: number): void
  /** A provider came to rest warm: the host keeps what its next message's admission reads of the account fresh while one is. */
  cameToRest?(): void
  /** Test override for `CONVERSATION_MEMORY` and the wait before a sweep. */
  conversationMemory?: ResidencyBudget & { sweepMs: number }
  /** How long a journal in memory goes unused before its connection closes (`DORMANT_MS`); a test's shorter. */
  dormantMs?: number
  /**
   * Entries of conversation `id` were paged (`paged-entries.ts`), or the
   * conversation was let go: whatever outside the host's records holds its
   * entries (the history reader's views) holds the paged ones, or lets them go.
   */
  historyPaged?(id: string, unchanged?: LiveSnapshot): void
  historyReleased?(id: string): void
  /** Conversation `id` was read into memory: a view read where its journal lies (`ColdJournal`) is let go. */
  historyLoaded?(id: string): void
  /** What windows' cold views of journals hold, counted in the conversations' memory budget. */
  historyHeld?(): number
  /** Whether a window's cold view holds journal file `key`, which then isn't compacted (`JournalReclaims`). */
  historyHolds?(key: string): boolean
  /** Test clock for deterministic residency decisions. */
  now?: () => number
  /** A conversation's work moved (running, waiting, finishing, none), with or without a batch: its row is told now. */
  workMoved?(conversation: string): void
}

/**
 * What the parts of a host's conversations reach each other through. Each
 * part takes the members it uses (`Pick<LiveAccess, ...>`), so its type says
 * what it depends on; `LiveConversations` wires them.
 */
export interface LiveAccess {
  stopMark(id: string): number
  restartAllowed(id: string, requestId: string): boolean
  restartContinued(id: string, requestId: string): void
  /**
   * Before opening a crashed turn's continuation, reconcile that exact turn from its native record. False means no send.
   * `verdict`: who may have the session open, as the caller reads it for its own start, so the two never probe twice.
   */
  reconcileCut(resident: Resident, continues: TurnContinuation | undefined, verdict: () => Promise<ResumeVerdict | undefined>): Promise<boolean>
  dependencies: Dependencies
  /** Compacts the journals this host closes with much of them free. */
  reclaims: JournalReclaims
  /** See `LiveConversations.epoch`. */
  epoch: string
  bundles: ContextBundles
  admission: Admission
  moves: LiveMoves
  /** The conversation each binding's driver events belong to. */
  bindingOwners: Map<string, string>
  /** A conversation in memory; never reads one in. */
  resident(id: string): Resident | undefined
  residents(): Iterable<Resident>
  require(id: string): Resident
  load(id: string): Resident | undefined
  /** `load`, reading a journal from disk a slice at a time (`LiveRecords.loadSliced`). */
  loadSliced(id: string): Promise<Resident | undefined>
  /** A request as its conversation keeps it, without loading a conversation that isn't (`LiveRecords.request`). */
  request(id: string, requestId: string): LiveRequest | undefined
  /** Keeps a new conversation, its journal already written. */
  add(resident: Resident): void
  /** Fill a missing page solely from the whole record the journal already names. */
  restoreBase(resident: Resident, base: ThreadPage): void
  control(resident: Resident): ConversationControl
  /** A checkpoint can release its move hold after the journal commits and before readers see the batch. */
  flush(resident: Resident, committed?: () => void): void
  /**
   * Its work may have moved without a write (a checkpoint released, a start or a close settled, a driver let go): the
   * account's row of it hears so (`Dependencies.workMoved`) when its work's status did move.
   */
  noteWork(resident: Resident): void
  /**
   * A flush of what the conversation observed, which goes on whether or not the journal takes it: when it can't, memory
   * keeps it for the next commit that works (`storageFailed`). A flush that must be saved before Mako acts (a prompt
   * sent, an answer given) is `flush`, which throws.
   */
  keep(resident: Resident): void
  /** A flush within the frame, so a burst of text shares one write. */
  schedule(resident: Resident): void
  storageFailed(resident: Resident, boundary: FailureBoundary): void
  stamp(snapshot: LiveSnapshot): LiveSnapshot
  snapshot(id: string): LiveSnapshot | null
  summaries(): LiveSummary[]
  actor(explicit?: Actor): Actor | undefined
  register(snapshot: LiveSnapshot, actor: Actor | undefined, creator?: string, registeredThread?: string): void
  markPurpose(conversationId: string, purpose: StartPurpose, options: LiveStartOptions): void
  /** The name a new Thread was started under, kept as its own (`LiveThreads.markTitle`). */
  markTitle(conversationId: string, title: string): void
  markApex(conversationId: string, apex: import("../contracts/apexes.js").ApexStart): void
  markApiRun(conversationId: string, bound: import("@mako/protocol/device-runs").ApiRunBound): void
  startingSession(session: string): string
  /** Whether an existing journal is the same Session as the row being opened; see `LiveThreads.sameSession`. */
  sameSession(conversationId: string, ref: SourceRef): boolean
  announceGroup(thread: string): void
  observe(event: LiveDriverEvent): void
  /** Updates into the conversation as its active binding's are taken in (`LiveEvents.take`). */
  takeUpdates(resident: Resident, updates: LiveBatch["updates"]): void
  driverEvents(
    resident: Resident,
    bindingId: string
  ): (event: LiveDriverEvent) => void
  nativeStart(
    resident: Resident,
    driver: AdmittedLiveDriver,
    bindingId: string,
    start: () => Promise<LiveSessionState>
  ): Promise<LiveSessionState>
  driverAttachments(attachments: PromptAttachment[]): Promise<{ files: PromptAttachment[]; unattached: string[] }>
  /** `key`: the request the attachments were held for ahead of this (`LiveAssets.hold`), whose kept files are taken. */
  retainAttachments(attachments: PromptAttachment[], key?: string): PromptAttachment[]
  /** Keep a request's attachments off this turn, for `retainAttachments` under the same key. */
  holdAttachments(key: string, attachments: readonly PromptAttachment[]): Promise<void>
  reconcileQuestions(resident: Resident): Promise<void> | undefined
  pending(resident: Resident): ContextTransfer | undefined
  /** Record a new request in the journal and start it when the session is free. */
  admit(resident: Resident, request: LiveRequest): LiveRequest
  transfer(id: string, input: TransferInput, actor?: Actor, continues?: TurnContinuation): LiveSnapshot
  /** A hibernated session's queue goes on through its own reconnect, as a resend would (`LiveConversations.reconnectQueued`). */
  reconnectQueued(id: string, first: string, stillDecided: () => boolean): LiveSnapshot | undefined
  /** A history its harness refused goes on in a new session with the conversation (`LiveConversations.continueWithHistory`). */
  continueWithHistory(id: string, requestId: string, actor?: Actor, note?: { label: string; detail: string }): LiveSnapshot | undefined
  /** Send the next queued prompt once nothing holds it back. */
  drain(resident: Resident): void
  close(id: string): Promise<void>
  launch(
    resident: Resident,
    driver: AdmittedLiveDriver,
    provider: string,
    cwd: string,
    options: LiveStartOptions,
    modeId: string | undefined,
    tuning: SessionSettings | undefined
  ): void
  discoverNativePath(resident: Resident): void
  /** See `LiveSources.readBase`. */
  readBase(resident: Resident): Promise<void>
  /** Lets go of a conversation now when nothing is using it (`LiveRecords.release`). */
  release(id: string): boolean
  /** Whether any conversation runs, starts or stops anything, not only waits on the person (`LiveConversations.hasActiveWork`). */
  hasActiveWork(): boolean
  /** Whether conversation `id` itself runs, starts or stops anything, not only waits on the person. */
  isWorking(id: string): boolean
  /** `discoverNativePath`, then the driver's own lookup by native ID when the catalog doesn't list the session. */
  locateNativePath(resident: Resident): Promise<void>
  nativeRewound(resident: Resident, run: string): void
  canHibernate(resident: Resident, preparing?: boolean, recoverAccount?: boolean): boolean
  hibernate(resident: Resident, reason: string): Promise<void>
  /**
   * What waits goes on, as a message asked for again would: a sleeping conversation wakes, one whose first start
   * failed starts again, else the queue drains (`LiveConversations.release`).
   */
  goOn(resident: Resident): void
  scheduleHibernation(resident: Resident, enforceWarmLimit?: boolean): void
  clearHibernationTimer(resident: Resident, clearSince?: boolean): void
  /** Reconnect an idle conversation whose native session can resume, as a follow-up would. */
  reopen(resident: Resident): Promise<void>
  /** Whether an unconnected conversation resumes on wake; a disconnected one with a recorded session becomes hibernated. */
  reopens(resident: Resident): boolean
  wake(resident: Resident): Promise<void>
  residencyChanged(resident: Resident): void
  /** The project folder a conversation whose worktree was removed goes on in, when its harness resumes a session there. */
  homeFromRemovedWorktree(resident: Resident): string | undefined
  /** Before a native start: a conversation whose worktree was removed goes on in the project folder it was made from. */
  returnFromRemovedWorktree(resident: Resident): void
  /** Before that: the worktree Mako retired from under a finished Fin is made again where it was; undefined when there's none to make. */
  restoreRetiredWorktree(resident: Resident): Promise<void> | undefined
  /** The same for a start under way, in the folder it starts in (`LiveLaunches.launch`). */
  remakeWorktree(resident: Resident, cwd: string): Promise<void> | undefined
  /** Follows a conversation's folder holds (`LiveFolderHolds.sync`): called on the write path whenever its requests change. */
  folderHolds(resident: Resident): void
  failedStart(resident: Resident, boundary: FailureBoundary, resuming: boolean): LiveRequest[]
  signInHold(resident: Resident): SignInHold
  retireFromAccount(resident: Resident): Promise<void>
  switchAccount(resident: Resident, request: LiveRequest): Promise<void>
  accountSwitchWait(resident: Resident): AccountSwitchWait | undefined
  /** A turn ended: Mako continues it after a dropped connection, or when its next attempt is due after a failure that clears by itself. */
  scheduleAutoContinue(resident: Resident, settled: string): void
  declineAutoContinue(resident: Resident, keepProviderWait?: boolean): void
  /** A turn ended; Mako's goal loop decides whether the agent keeps going. */
  goalSettled(resident: Resident, settled: string): void
  /** A turn ended: a child's end is its parent's to hear, and a parent's end delivers what waited for it. */
  turnSettled(resident: Resident, settled: string): void
  goalObserved(resident: Resident, goal: GoalObservation | null): void
  /** The running turn's usage changed; a goal whose tokens Mako counts follows it. */
  goalSpent(resident: Resident): void
}

/** The conversation's bindings and transfers; a journal from before them has its session as its only binding. */
export function conversationControl(resident: Resident): ConversationControl {
  return (
    resident.snapshot.control ?? {
      merges: [],
      activeBindingId: resident.snapshot.session.id,
      bindings: [
        {
          id: resident.snapshot.session.id,
          provider: resident.snapshot.session.harness,
          nativeId: resident.snapshot.session.nativeId,
          path: resident.snapshot.threadPath,
          coveredBlocks: resident.snapshot.blocks.length,
          includesBase: true,
        },
      ],
      transfers: [],
    }
  )
}

/**
 * Whether a session's process waits for nothing but the next message: ready, or failed out of its turn (an account
 * that signed out, a provider error). A failed one's idle process held a whole CLI for a day on one Mac; it hibernates
 * as a ready one does and keeps its failure, and its next message or sign-in wakes it.
 */
export function atRest(session: Pick<LiveSessionState, "status">): boolean {
  return session.status === "ready" || session.status === "failed"
}

export function activeBinding(resident: Resident): ProviderBinding | undefined {
  const control = conversationControl(resident)
  return control.bindings.find(
    (binding) => binding.id === control.activeBindingId
  )
}

/**
 * Whether a binding read again after a wait still names the session it did. A binding is replaced whenever what Mako
 * keeps on it moves, so the object itself says nothing: noting how far a record goes (`checkpointIdle`) once dropped
 * every continuation of a Grok turn a crash cut short, and its lead was asked to continue it instead.
 */
export function sameNativeSession(now: ProviderBinding | undefined, before: ProviderBinding): boolean {
  return now?.id === before.id && now.nativeId === before.nativeId && now.path === before.path
}

/**
 * The active binding's harness said it has no such session (`session-lost`): marked so its next start reads it as lost
 * and goes on in a new session handed the whole conversation (`ProviderBinding.lost`). The binding marked, for the
 * caller to flush; undefined when there's no session to lose or it was lost already, so a loss is acted on once.
 */
export function markSessionLost(resident: Resident): ProviderBinding | undefined {
  const control = conversationControl(resident)
  const binding = activeBinding(resident)
  if (!binding?.nativeId || binding.lost) return undefined
  const lost: ProviderBinding = { ...binding, lost: true }
  resident.snapshot = { ...resident.snapshot, control: { ...control, bindings: control.bindings.map((each) => (each.id === binding.id ? lost : each)) } }
  return lost
}

/** Whether a binding's native session exists, stored against the folder it ran in. */
export function launched(binding: ProviderBinding | undefined): binding is ProviderBinding & { nativeId: string; path: string } {
  return Boolean(binding?.nativeId && binding.path)
}

/**
 * A binding whose session Mako started and that never ran a turn: never resumed nor seeded, never located, never
 * checkpointed, and no request of the conversation ran on it (`nativeRun`, stamped as its harness reports a run). Its
 * harness may have written nothing (Claude writes a session's file with its first turn), so there's no record to
 * resume, and nothing of it to lose.
 */
export function neverRan(binding: ProviderBinding, requests: readonly LiveRequest[]): boolean {
  return !binding.resumed && !binding.seeded && !binding.path && !binding.checkpoint && !requests.some((request) => request.nativeRun?.bindingId === binding.id)
}

/** A conversation as it is held in memory once its journal is open, with nothing connected. */
export function residentOf(snapshot: LiveSnapshot, journal: LiveJournal, state: Partial<Resident> = {}): Resident {
  return {
    snapshot,
    journalSnapshot: snapshot,
    journal,
    driver: null,
    connections: new Map(),
    bindingGenerations: new Map(),
    transferring: false,
    generation: 0,
    opening: false,
    pendingCharacters: 0,
    updates: [],
    timer: null,
    ...state,
  }
}

/**
 * Lets go of the conversation's processes whose close failed (`AdmittedLiveDriver.lingering`), and answers the bindings
 * it let go. Execution admission keeps closing such a process until it's gone and takes no input for it meanwhile, so a
 * conversation that held on to one would refuse every message it was sent (2026-12-10, until the host restarted).
 * Without it the conversation rests on its native session: the next message wakes it, and that start waits until the
 * process is gone, so two never write one session. A driver that reports nothing lingering keeps what it has.
 */
export function letGoLingering(resident: Resident): string[] {
  const active = conversationControl(resident).activeBindingId
  const lingering = (driver: AdmittedLiveDriver, bindingId: string) => Boolean(driver.lingering?.(bindingId))
  const gone = [...resident.connections].filter(([bindingId, connection]) => lingering(connection.driver, bindingId)).map(([bindingId]) => bindingId)
  const opening = resident.driver && !resident.connections.has(active) && lingering(resident.driver, active)
  if (opening) gone.push(active)
  for (const bindingId of gone) {
    resident.connections.delete(bindingId)
    // What the process still says is no longer the conversation's; a start of the binding listens afresh.
    resident.bindingGenerations.set(bindingId, (resident.bindingGenerations.get(bindingId) ?? 0) + 1)
  }
  if (!gone.includes(active)) return gone
  resident.driver = null
  resident.opening = false
  resident.snapshot = { ...resident.snapshot, session: { ...resident.snapshot.session, connection: "disconnected" } }
  return gone
}

/** How long a start waits for Mako's own process for its session to exit before it reads who has it open anyway. */
const OWN_CLOSE_MS = 5_000

/**
 * Waits for Mako's own processes for `binding` to be gone before anything asks who has its session open: a close
 * resolves before its process has exited, and a probe meanwhile saw Mako's own process as another program's. A process
 * whose close failed is closed again and waited for (`AdmittedLiveDriver.lingering`), as a start waits; one still
 * exiting is waited for `OWN_CLOSE_MS` at most (`ownProcessesClosed`).
 */
export async function ownProcessesGone(dependencies: Pick<Dependencies, "driver" | "ownProcessesClosed">, binding: ProviderBinding, conversation: string): Promise<void> {
  await dependencies.driver(binding.provider)?.lingering?.(binding.id)
  if (dependencies.ownProcessesClosed && !await dependencies.ownProcessesClosed(binding.id, OWN_CLOSE_MS))
    hostWarn("residency", "Mako's own process for a session hadn't exited in time; who has it open is read anyway", { conversation, harness: binding.provider })
}

/** Withdraw what a binding's agent could call in Mako; a failure is logged and never blocks the close. */
export async function revokeTools(dependencies: Pick<Dependencies, "revokeTools" | "suspendTools">, bindingId: string, conversationId: string, suspend = false): Promise<void> {
  try {
    await (suspend && dependencies.suspendTools ? dependencies.suspendTools(bindingId, conversationId) : dependencies.revokeTools?.(bindingId, conversationId))
  } catch (error) {
    hostWarn("residency", "control grant revocation failed", {
      conversation: conversationId,
      binding: bindingId,
      error: errorMessage({ error }),
    })
  }
}

/**
 * The path a binding records for a session: the catalog's when it lists that
 * session, the reported one otherwise. A driver can name its file through an
 * account's store, a symlink to the one the catalog lists. Either is taken
 * under the encoding its file is in now: Codex compresses an idle rollout in
 * place as `.jsonl.zst`, and restores it when the thread resumes.
 */
export function bindingPath(dependencies: Pick<Dependencies, "nativePath">, session: Omit<NativeSourceIdentity, "nativePath">, reported: string | undefined): string | undefined {
  const path = dependencies.nativePath?.({ ...session, nativePath: reported }) ?? reported
  return path && (currentRecordPath(path) ?? path)
}

/**
 * The transcript folders a conversation's switches gave the session `bindingId`
 * opened, for the record store to keep with it once it has a native id.
 */
function carriedFoldersOf(snapshot: Pick<LiveSnapshot, "control">, bindingId: string): string[] {
  return (snapshot.control?.transfers ?? []).flatMap((transfer) =>
    transfer.state.kind === "accepted" && transfer.state.bindingId === bindingId && (transfer.state.manifest.includesBase || transfer.state.manifest.toBlock > transfer.state.manifest.fromBlock)
      ? [dirname(transfer.state.manifest.file)]
      : [])
}

/** Notes each folder `bindingId`'s session was given, now that it has a native id; a failure costs only the copy the store would have kept. */
export function noteCarriedFolders(dependencies: Pick<Dependencies, "noteCarried">, snapshot: Pick<LiveSnapshot, "control" | "session">, binding: { id: string; provider: string; nativeId?: string }): void {
  const note = dependencies.noteCarried
  if (!note || !binding.nativeId) return
  for (const folder of carriedFoldersOf(snapshot, binding.id))
    void note(binding.provider, binding.nativeId, folder).catch((error) =>
      hostWarn("transfer", "a session's transcript could not be noted for the record store", { conversation: snapshot.session.id, harness: binding.provider, error: errorMessage({ error }) }))
}
