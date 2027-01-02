import { PROMPT_FILE_BYTES, type PromptUpload } from "../contracts/prompt-attachments.js"
import { carriedPlanReturn, launchAccessChange } from "../contracts/access.js"
import { bindAttachments } from "./prompt-chips.js"
import type { WaitingMessage } from "@mako/protocol/waiting"
import type { DeviceReceipt } from "@mako/protocol/device-control"
import { compactionRecovering, CONTINUED_RETIRED_MOVE, resumable, retiredMove, type ResumeVerdict } from "../contracts/conversation-control.js"
import { withinFolder } from "../base/real-folders.js"
import { answersAnotherThread } from "./thread-replies.js"
import { z } from "zod"
import type { FolderRecovery, PromptVersions, PromptVersionsByRequest } from "../contracts/live-conversations.js"
import { randomBytes, randomUUID } from "node:crypto"
import type { UnopenedConversation } from "../contracts/unopened-conversations.js"
import type { FileHandle } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { Admission } from "../base/admission.js"
import { NativeVerificationPendingError } from "../contracts/native-verification.js"
import { goesOnWithHistory } from "../contracts/provider-failure.js"
import { AdmissionRefusedError, RuntimeDisconnectedError } from "../contracts/host-connection.js"
import { errorMessage, type FailureBoundary } from "../base/error-message.js"
import { disconnectedContext } from "../base/execution-context.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { asBackground } from "../base/interactive-gate.js"
import type { AccountRemovalSession } from "../contracts/accounts.js"
import type { LifecycleBackground, LifecycleWork } from "../contracts/app-lifecycle.js"
import { backgroundProcesses, backgroundWork, onlyProcesses, processLabel } from "../contracts/background-work.js"
import type { ContextTransfer, ForkInput, ProviderBinding, TransferInput } from "../contracts/conversation-control.js"
import type { ThreadMove } from "./continue-on.js"
import { ASLEEP_AFTER_MS } from "../contracts/session-choice.js"
import type { LiveActionInput } from "../contracts/live-actions.js"
import { GoalCommandSchema, type GoalCommand } from "../contracts/live-goals.js"
import type { SideQuestionCommand } from "../contracts/live-side-questions.js"
import { makoReviewPrompt, reviewDisplayText, ReviewTargetSchema, type ReviewTarget } from "../contracts/live-reviews.js"
import {
  LIVE_AHEAD_MS,
  LIVE_FRAME_MS,
  requestsDelta,
  compactLiveBatch,
  rosteredLiveBatch,
  actionPatchedLiveBatch,
  basePatchedLiveBatch,
  type BatchPageLimit,
  sessionDelta,
  sharedFields,
  sharedSession,
  startNamesThread,
  traceOf,
  type InterruptionReason,
  type LiveBatch,
  type LiveDriverEvent,
  type LiveRequest,
  type LiveSnapshot,
  type LiveStartOptions,
  type LiveSummary,
  type SignInReadiness,
  type SignInResume,
  type TurnContinuation,
} from "../contracts/live-conversations.js"
import { QueuedPromptEditSchema, type QueuedPromptEdit } from "../contracts/live-queue.js"
import { digestAsks, edgeStopped } from "../contracts/agents.js"
import { childStateOf, finGroup, openAsk, DIGEST_WAITS, rollup, WAKE_COALESCE_MS, WAKES_PER_MINUTE } from "../contracts/children.js"
import { latestPendingQuestion, retireQuestionsForInput, type PendingAsk } from "../contracts/live-questions.js"
import { isActiveNativeAgent, isBusyAgentWork, isBusyProviderWork, sameProviderWork, withChildren } from "../contracts/native-agents.js"
import type { ProviderHold, ProviderResidencySnapshot } from "../contracts/provider-residency.js"
import type { ContextBreakdown, LivePermissionResponse, LiveSessionState, PromptAttachment } from "../contracts/providers-acp.js"
import { releaseSignIn, signInPause } from "../contracts/sign-in-hold.js"
import { ActorSchema, type Actor } from "../contracts/thread-identity.js"
import { admittedInPlace, type ConversationSettings } from "../contracts/turn-continuation.js"
import type { StartPurpose } from "../contracts/thread-purposes.js"
import type { RewindInput } from "../contracts/workspace-snapshots.js"
import type { Relocation } from "../workspaces/index.js"
import { changedEntryStart, compactLiveUpdates, deliverLiveUpdates, queueLiveUpdate, reduceLiveUpdates } from "@mako/sessions/live-content"
import type { DirectRoute } from "@mako/sessions/events"
import { bareCommand } from "@mako/sessions/tool-identity"
import { questionWaiting, requestWaiting, type Waiting } from "@mako/protocol/attention"
import { askedWaiting } from "../contracts/agent-asks.js"
import type { SessionSettings } from "@mako/sessions/settings"
import { resumes, type ModelTraceCapability, type VerifiedSignIn } from "../harnesses/index.js"
import { LiveAccounts } from "./live-accounts.js"
import { LiveCompactions } from "./live-compactions.js"
import { LiveActions, type SteerInput, type SteerSender } from "./live-actions.js"
import { LiveApprovals } from "./live-approvals.js"
import { LiveModels } from "./live-models.js"
import { LiveAsks } from "./live-asks.js"
import { toolImageMime } from "./tool-images.js"
import { LiveAssets, promptFingerprint } from "./live-assets.js"
import { namedUuid } from "./cloud-moves.js"
import { LiveAutoContinue } from "./live-auto-continue.js"
import { stoppedWork } from "./interrupted-turn.js"
import { LiveCheckpoints } from "./live-checkpoints.js"
import { LiveTurnChanges } from "./live-turn-changes.js"
import { LiveTurnReview } from "./live-turn-review.js"
import type { TurnUndoScope } from "../contracts/turn-review.js"
import { LiveClosing } from "./live-closing.js"
import { LiveDispatch, nextQueued } from "./live-dispatch.js"
import { latchedByStop, readsAgainAtOnce, RESET_MARGIN_MS, retimed, type RequestRetry } from "../contracts/delivery-retry.js"
import { waitedWords } from "../contracts/fin-fallback.js"
import { scopeCovers } from "../contracts/limit-cooldown.js"
import type { WaitingPrompt } from "./move-messages.js"
import { arriving, goesNext, goingFirst, holdDue, holdOf, keepsLine, released, sooner, transferDue } from "../contracts/request-hold.js"
import { driverEvents, LiveEvents } from "./live-events.js"
import { LiveForks } from "./live-forks.js"
import { LiveGoals, turnReply, type TurnReply } from "./live-goals.js"
import { LiveSideQuestions } from "./live-side-questions.js"
import { LiveHibernation } from "./live-hibernation.js"
import { JournalWriteError, LiveRequestSchema, promptFile, storedRequest, type ColdJournal } from "./live-journal.js"
import { JournalReclaims } from "./journal-reclaim.js"
import { LiveLaunches, nativeStart } from "./live-launches.js"
import { syncMemory } from "./live-ledger.js"
import { LiveMoves } from "./live-moves.js"
import { LiveQuestions } from "./live-questions.js"
import type { ColdView } from "./live-history-reader.js"
import { advancePrefix } from "./peer-history-prefix.js"
import { LiveRecords, wakeAt, type ColdOptions, type ColdRefusal, type UnloadedChildren } from "./live-records.js"
import { LiveFolderHolds } from "./live-folder-holds.js"
import { isPaged } from "./paged-entries.js"
import { LiveRelocations } from "./live-relocations.js"
import { LiveRestarts } from "./live-restarts.js"
import { ContextBundles, prepareLiveContext } from "./live-context.js"
import { activeBinding, atRest, conversationControl, launched, sameNativeSession, type Dependencies, type LiveAccess, type ProviderStop, type Resident, STOPPED_FOR } from "./live-runtime.js"
import { flushFrameMs } from "./answer-pace.js"
import { emittedBatches, liveStages } from "./live-stages.js"
import { stagedCall, stagedWait } from "../base/live-steps.js"
import { LiveSources, settled, updateBinding, type SettledBases } from "./live-sources.js"
import { LiveThreads } from "./live-threads.js"
import { suggestionTurn, type PromptSuggestion } from "../contracts/prompt-suggestions.js"
import { holdSwitches, LiveTransfers, reconnectError, withdrawGone } from "./live-transfers.js"

/** A fork point made from just before a prompt (`ForkInput.point`, as a journal keeps it). */
const BeforeRunSchema = z.lazy(() => z.object({ kind: z.literal("before-run"), requestId: z.string() }))

/** How long after the host starts it moves journals' copies of their history onto records (`LiveSources.settleBases`). */
const SETTLE_AFTER_START_MS = 60_000
/** The most entries a batch carries of a changed base: a window's page (`carriesBase`). */
const BATCH_BASE_ENTRIES = 512
/** What of a page a batch can carry: at most a window's page of entries, none read back from the journal. */
const BATCH_PAGE_LIMIT: BatchPageLimit = { most: BATCH_BASE_ENTRIES, carries: (entry) => !isPaged(entry) }
const SETTLE_EVERY_MS = 15 * 60_000
/** How often Mako tries again to write a conversation it couldn't save (`saveAgain`): soon after space comes back. */
const SAVE_AGAIN_MS = 5_000
/** The longest a timer waits; a held message due later is armed for again when this fires. */
const MAX_TIMER_MS = 2_147_483_647
/**
 * A conversation's work's status alone, as `residentWork` says it, read with an early exit and nothing built: it's asked
 * after every flush of every working conversation (`noteWork`).
 */
function residentWorkStatus(resident: Resident): LifecycleWork["status"] | undefined {
  if (resident.transferring || resident.opening || resident.rewinding || resident.closing) return "finishing"
  // A turn running beside a closing checkpoint's publication is running, and the person can stop it.
  if (resident.checkpointing && resident.snapshot.session.status !== "running") return "finishing"
  if (!resident.driver) return undefined
  const { snapshot } = resident
  if (snapshot.permissions.length) return "waiting"
  let busy = false
  let working = false
  for (const agent of snapshot.nativeAgents?.agents ?? []) {
    // A process its turn left running (a dev server) isn't the Thread at work: `residentBackground` lists it.
    if (!isBusyAgentWork(agent)) continue
    if (agent.state.kind === "waiting") return "waiting"
    busy = true
    if (agent.state.kind === "working") working = true
  }
  // The harness's level counts processes and agents alike; with no agent of its at work, what it counts is processes
  // (`backgroundProcesses`). Read as running, a Codex dev server held a restart for good on 2026-12-18.
  if (snapshot.session.status === "running" || working) return "running"
  if (busy || snapshot.requests.some((request) => request.status === "dispatching" || request.status === "queued")) return "queued"
  return undefined
}

/** The processes a conversation's ended turn left running, as a restart lists them apart from turns; undefined while none, or while it works. */
function residentBackground(resident: Resident): LifecycleBackground | undefined {
  if (!resident.driver || residentWorkStatus(resident)) return undefined
  const { session, nativeAgents } = resident.snapshot
  const processes = backgroundProcesses(session, nativeAgents)
  if (!processes) return undefined
  return {
    id: session.id,
    title: session.title || "Untitled conversation",
    provider: session.harness,
    cwd: session.cwd,
    processes: processes.named.map((agent) => ({ id: agent.nativeId, label: processLabel(agent) })),
    unnamed: processes.unnamed,
  }
}

/** What a conversation in memory is working on, as the lifecycle lists it; undefined while it works on nothing. */
function residentWork(resident: Resident): LifecycleWork | undefined {
  const status = residentWorkStatus(resident)
  if (!status) return undefined
  const { snapshot } = resident
  const finishing = status === "finishing"
  const requests = snapshot.requests.filter((request) => request.status === "dispatching" || request.status === "queued")
  const native = snapshot.nativeAgents?.agents.filter(isBusyProviderWork) ?? []
  return { id: snapshot.session.id, token: `${resident.generation}:${requests.map((request) => request.id).join(":")}:${JSON.stringify(native.map((agent) => [agent.nativeId, agent.nativeRunId ?? agent.observedAt]))}`, title: snapshot.session.title || "Untitled conversation", provider: snapshot.session.harness, cwd: snapshot.session.cwd, status, stoppable: !finishing }
}

const startingWork = (id: string): LifecycleWork => ({ id, token: id, title: "Starting an agent", provider: "", cwd: "", status: "finishing", stoppable: false })

/** A continuation of a turn a usage limit cut: it can wait days, so it holds no place, and takes one again to go on. */
function limitCut(request: LiveRequest): boolean {
  return request.continues !== undefined && request.retry?.cause === "rate-limited"
}

/**
 * The reset a held message waited for, when it was a usage limit's with a known reset: a retry its limit named the
 * reset of, or a message the person put off until one (`wake`, after a turn the limit failed). `since` is when the wait
 * began. A limit that names no reset is tried on the steps, and says nothing as each try goes.
 */
function limitReset(request: LiveRequest, requests: readonly LiveRequest[]): { until: number; since: number } | undefined {
  const hold = holdOf(request)
  if (hold?.kind === "retry") return hold.retry.cause === "rate-limited" && hold.retry.until !== undefined ? { until: hold.retry.until, since: hold.retry.since } : undefined
  if (hold?.kind !== "until" || hold.wake.after === DIGEST_WAITS) return undefined
  const after = hold.wake.after
  return requests.find((each) => each.id === after)?.failure === "rate-limited" ? { until: hold.wake.at, since: request.createdAt ?? hold.wake.at } : undefined
}

/**
 * `next` with the mode Plan replaced kept from `previous` (`carriedPlanReturn`): a driver's report replaces the session
 * whole, and only the host keeps that mode across a hibernation, a restart or a report that doesn't say it.
 */
function withPlanReturn(previous: LiveSessionState, next: LiveSessionState): LiveSessionState {
  const planReturn = carriedPlanReturn(previous, next)
  if (planReturn === next.planReturn) return next
  const kept = { ...next }
  if (planReturn === undefined) delete kept.planReturn
  else kept.planReturn = planReturn
  return kept
}

/**
 * How long Stop waits for a harness to end its turn before Mako ends it: the turn reads as stopped, the binding's
 * process is closed and the queue goes on, its next message opening the session again. A harness's own Stop answers in
 * well under a second (`scripts/probe-steer-semantics.ts`); one that doesn't (Codex waiting on a turn's end it never
 * reports) held every queued message behind it with no limit.
 */
export const STOP_DEADLINE_MS = 10_000

/** A conversation read cold for a search, or why it isn't (`LiveConversations.coldSearch`). */
type ColdSearch = { journal: ColdJournal; snapshot: LiveSnapshot; still: () => boolean } | { refused: ColdRefusal }

interface PendingStop {
  request: string | null
  attempt?: string
  result?: Promise<boolean>
}

/** Owns durable conversation intent and observation. Providers still own execution. */
export class LiveConversations {
  private readonly cancelling = new WeakMap<Resident, PendingStop>()
  private readonly stops = new Map<string, { requestId: string; result: Promise<boolean> }>()
  /** By conversation: when the last message that arrived for it is admitted or refused (`admitInOrder`). */
  private readonly arrivals = new Map<string, Promise<void>>()
  private settleTimer?: ReturnType<typeof setTimeout>
  private readonly dependencies: Dependencies
  private readonly admission: Admission
  private readonly assets: LiveAssets
  private readonly threads: LiveThreads
  private readonly records: LiveRecords
  // Only a known display change can carry the last reviewed revision.
  // A new snapshot for any other reason starts a new chain.
  private readonly reviewRevisions = new WeakMap<LiveSnapshot, number>()
  private readonly checkpoints: LiveCheckpoints
  private readonly counts: LiveTurnChanges
  private readonly turnReview: LiveTurnReview
  private readonly questions: LiveQuestions
  private readonly approvals: LiveApprovals
  /** What its agents ask the person through Mako's tools (`ThreadMoveTool`). */
  readonly models: LiveModels
  readonly asks: LiveAsks
  private readonly compactions: LiveCompactions
  private readonly actions: LiveActions
  private readonly transfers: LiveTransfers
  private readonly bundles: ContextBundles
  /** Each conversation's Stops so far (`stopMark`). */
  private readonly stopped = new Map<string, number>()
  /**
   * Pause all, the person's (design §21): when, and the messages it paused in each conversation, which Resume sends on.
   * While it stands, a message from anyone but the person waits paused as it arrives, so the mailboxes keep holding.
   */
  private pausedAll: { at: number; held: Map<string, Set<string>> } | undefined
  private readonly sources: LiveSources
  private readonly launches: LiveLaunches
  private readonly hibernation: LiveHibernation
  private readonly accounts: LiveAccounts
  private readonly relocations: LiveRelocations
  /** Messages waiting for their conversation's folder, and the folders followed for them. */
  private readonly folderHolds: LiveFolderHolds
  private readonly forks: LiveForks
  private readonly autoContinue: LiveAutoContinue
  private readonly goals: LiveGoals
  private readonly sideQuestions: LiveSideQuestions
  private readonly events: LiveEvents
  private readonly dispatch: LiveDispatch
  private readonly closing: LiveClosing
  private readonly restarts: LiveRestarts
  /** Which Sessions this environment may run, and moving Threads to another. */
  readonly moves: LiveMoves
  /**
   * One generation per host life. Every batch and snapshot carries it so a
   * renderer can tell a revision numbered by this host from one numbered by
   * the host before it, and re-snapshot instead of merging across the seam.
   * With its start on its data root (`Dependencies.start`): `g<generation>.<data root>.<48 random bits>`, which a
   * window orders by generation where both are of one data root (`olderThan`), so a reply of the host before, answered
   * late, never takes back what this one said, whatever any clock says. Without one, and in a build before this, 72
   * random bits, which no window orders: a reply it can't place is read again rather than taken.
   */
  readonly epoch: string
  /** The one timer for held messages' times (`armWakes`): when it fires, and the timer. */
  private wakeTimer: { at: number; timer: ReturnType<typeof setTimeout> } | undefined
  private wakesStopped = false
  private stopSignInEvents?: () => void
  private readonly reclaims = new JournalReclaims((key) => this.dependencies.historyHolds?.(key) ?? false)

  constructor(dependencies: Dependencies) {
    this.dependencies = dependencies
    this.epoch = dependencies.start
      ? `g${dependencies.start.generation}.${dependencies.start.root}.${randomBytes(6).toString("base64url")}`
      : randomBytes(9).toString("base64url")
    this.admission = dependencies.admission ?? new Admission()
    this.assets = new LiveAssets(join(dependencies.root, "assets"))
    this.restarts = new LiveRestarts(dependencies.root, dependencies.emit)
    this.threads = new LiveThreads(dependencies)
    this.records = new LiveRecords(dependencies, {
      recovered: (previous, snapshot) => {
        const cut = snapshot.requests.find((request) => (request.status === "uncertain" || request.status === "interrupted") && request.pause !== "stop" && request.interruption?.reason === "host-crashed" && previous.requests.some((old) => old.id === request.id && old.status === "dispatching"))
        if (!cut) return
        const waiting = previous.requests.flatMap((request) => request.status === "queued" && request.inputDigest ? [{ id: request.id, inputDigest: request.inputDigest }] : [])
        const always = this.inTree(snapshot.session.id) || answersAnotherThread(dependencies.threads, snapshot.session.id, snapshot.requests, cut.id)
        this.restarts.leave([{ conversationId: snapshot.session.id, requestId: cut.id, waiting, ...(always && { always: true as const }) }])
      },
      busy: (resident) => {
        const id = resident.snapshot.session.id
        return Boolean(this.transfers.pending(resident)) || this.launches.starting(id) || this.sources.refreshing(id) || this.stops.has(id) || this.finsAtWork(id)
      },
      flush: (resident) => this.flush(resident),
      storageFailed: (resident, boundary) => this.storageFailed(resident, boundary),
      reviewed: snapshot => this.reviewRevisions.get(snapshot),
      loaded: (resident, reviewed, children) => {
        if (reviewed !== undefined) this.reviewRevisions.set(resident.snapshot, reviewed)
        // Read once nothing the person waits on reads a history: what reads it in for its own work rarely shows it.
        this.sources.readBaseLater(resident)
        this.counts.loaded(resident)
        this.dependencies.historyLoaded?.(resident.snapshot.session.id)
        // A journal keeps no children: their engine says how they are now, and a window that holds the last revision
        // hears what moved while none was in memory.
        if (this.takeChildren(resident, children)) this.schedule(resident)
        // Nor its wait: the Thread store says whether one is armed now.
        if (this.takeWait(resident)) this.schedule(resident)
        // A switch that waited behind another when the last host ended goes on, as it was asked to.
        if (this.transfers.pending(resident)?.behind) queueMicrotask(() => this.dispatch.drain(resident))
        if (resident.snapshot.control?.compactionRecovery) queueMicrotask(() => { this.compactions.resume(resident); this.dispatch.drain(resident) })
      },
      compact: (path) => this.reclaims.reclaim(path),
      paged: (id, unchanged) => this.dependencies.historyPaged?.(id, unchanged),
      released: (id) => {
        this.sources.cancelLaterRead(id)
        // Let go of: its work is read again, from memory, when it's next loaded.
        this.workSaid.delete(id)
        this.dependencies.historyReleased?.(id)
      },
    })
    this.moves = new LiveMoves({
      dependencies,
      resident: (id) => this.records.get(id),
      residents: () => this.records.values(),
      control: conversationControl,
      pending: (resident) => this.transfers.pending(resident),
      canHibernate: (resident) => this.hibernation.canHibernate(resident),
      hibernate: (resident, reason) => this.hibernation.hibernate(resident, reason),
      resume: (resident) => {
        if (!resident.driver && resident.snapshot.session.connection === "hibernated" &&
            resident.snapshot.requests.some((request) => request.status === "queued"))
          void this.hibernation.wake(resident)
        else {
          this.dispatch.drain(resident)
          this.idleChanged(resident.snapshot.session.id)
        }
      },
    })
    this.bundles = new ContextBundles(dependencies.children, dependencies.harnessLabel)
    const observe = (event: LiveDriverEvent) => this.events.observe(event)
    const access: LiveAccess = {
      stopMark: id => this.stopMark(id),
      restartAllowed: (id, requestId) => this.dependencies.signInAllowed?.(id) !== false && this.restarts.left().some((turn) => turn.conversationId === id && turn.requestId === requestId),
      restartContinued: (id, requestId) => this.restartContinued(id, requestId),
      reconcileCut: (resident, continues, verdict) => this.reconcileCut(resident, continues, verdict),
      dependencies,
      reclaims: this.reclaims,
      epoch: this.epoch,
      bundles: this.bundles,
      admission: this.admission,
      moves: this.moves,
      bindingOwners: this.records.owners,
      resident: (id) => this.records.get(id),
      residents: () => this.records.values(),
      require: (id) => this.records.require(id),
      load: (id) => this.records.load(id),
      loadSliced: (id) => this.records.loadSliced(id),
      request: (id, requestId) => this.records.request(id, requestId),
      add: (resident) => this.records.add(resident),
      restoreBase: (resident, base) => this.displayChange(resident, { base }),
      control: conversationControl,
      flush: (resident, committed) => this.flush(resident, committed),
      noteWork: (resident) => this.noteWork(resident),
      keep: (resident) => this.keep(resident),
      schedule: (resident) => this.schedule(resident),
      storageFailed: (resident, boundary) => this.storageFailed(resident, boundary),
      stamp: (snapshot) => this.stamp(snapshot),
      snapshot: (id) => this.snapshot(id),
      summaries: () => this.summaries(),
      actor: (explicit) => this.threads.actor(explicit),
      register: (snapshot, actor, creator, registeredThread) => this.threads.register(snapshot, actor, creator, registeredThread),
      markPurpose: (conversationId, purpose, options) => this.threads.markPurpose(conversationId, purpose, options),
      markTitle: (conversationId, title) => this.threads.markTitle(conversationId, title),
      markApex: (conversationId, apex) => this.threads.markApex(conversationId, apex),
      markApiRun: (conversationId, bound) => this.threads.markApiRun(conversationId, bound),
      startingSession: (session) => this.threads.startingSession(session),
      sameSession: (conversationId, ref) => this.threads.sameSession(conversationId, ref, () => {
        const snapshot = this.records.load(conversationId)?.snapshot
        return snapshot?.base?.ref ?? snapshot?.baseSource
      }),
      announceGroup: (thread) => this.threads.announceGroup(thread),
      observe,
      takeUpdates: (resident, updates) => this.events.take(resident, updates),
      driverEvents: (resident, bindingId) => driverEvents(resident, bindingId, observe),
      nativeStart,
      driverAttachments: attachments => this.assets.forDriver(attachments),
      retainAttachments: (attachments, key) => this.assets.retainPrompt(attachments, key),
      holdAttachments: (key, attachments) => this.assets.hold(key, attachments),
      reconcileQuestions: (resident) => this.questions.reconcile(resident),
      pending: (resident) => this.transfers.pending(resident),
      admit: (resident, request) => this.admit(resident, request),
      transfer: (id, input, actor, continues) => this.transfer(id, input, actor, continues),
      reconnectQueued: (id, first, stillDecided) => this.reconnectQueued(id, first, stillDecided),
      continueWithHistory: (id, requestId, actor, note) => this.continueWithHistory(id, requestId, actor, note),
      drain: (resident) => this.dispatch.drain(resident),
      close: (id) => this.closing.close(id),
      launch: (...launch) => this.launches.launch(...launch),
      discoverNativePath: (resident) => this.sources.discoverNativePath(resident),
      readBase: (resident) => this.sources.readBase(resident),
      release: (id) => this.records.release(id),
      hasActiveWork: () => this.hasActiveWork(),
      isWorking: (id) => { const work = this.workOf(id); return work !== undefined && work.status !== "waiting" },
      locateNativePath: (resident) => this.sources.locateNativePath(resident),
      nativeRewound: (resident, run) => this.sources.nativeRewound(resident, run),
      canHibernate: (resident, preparing, recoverAccount) => this.hibernation.canHibernate(resident, preparing, recoverAccount),
      hibernate: (resident, reason) => this.hibernation.hibernate(resident, reason),
      goOn: (resident) => this.release(resident),
      scheduleHibernation: (resident, enforceWarmLimit) => this.hibernation.scheduleHibernation(resident, enforceWarmLimit),
      clearHibernationTimer: (resident, clearSince) => this.hibernation.clearHibernationTimer(resident, clearSince),
      reopen: (resident) => this.hibernation.reopen(resident),
      reopens: (resident) => this.hibernation.reopens(resident),
      wake: (resident) => this.hibernation.wake(resident),
      residencyChanged: (resident) => {
        this.hibernation.scheduleHibernation(resident)
        this.relocations.changed(resident)
      },
      homeFromRemovedWorktree: (resident) => this.relocations.homeFromRemovedWorktree(resident),
      returnFromRemovedWorktree: (resident) => this.relocations.returnFromRemovedWorktree(resident),
      restoreRetiredWorktree: (resident) => this.relocations.restoreRetiredWorktree(resident),
      remakeWorktree: (resident, cwd) => this.relocations.remake(resident, cwd),
      folderHolds: (resident) => this.folderHolds.sync(resident),
      failedStart: (resident, boundary, resuming) => this.accounts.failedStart(resident, boundary, resuming),
      signInHold: (resident) => this.accounts.signInHold(resident),
      retireFromAccount: (resident) => this.accounts.retireFromAccount(resident),
      switchAccount: (resident, request) => this.accounts.switchAccount(resident, request),
      accountSwitchWait: (resident) => this.accounts.accountSwitchWait(resident),
      scheduleAutoContinue: (resident, settled) => {
        this.autoContinue.continueFailed(resident, settled)
        this.autoContinue.schedule(resident, settled)
      },
      declineAutoContinue: (resident, keepProviderWait) => this.autoContinue.decline(resident, keepProviderWait),
      goalSettled: (resident, settled) => this.goals.settled(resident, settled),
      turnSettled: (resident, settled) => this.dependencies.agents?.()?.settled(resident.snapshot.session.id, settled),
      goalObserved: (resident, goal) => this.goals.observe(resident, goal),
      goalSpent: (resident) => this.goals.spent(resident),
    }
    this.counts = new LiveTurnChanges({ ledger: () => dependencies.turnLedger?.(), flush: (resident) => access.keep(resident) })
    this.checkpoints = new LiveCheckpoints(access, (id, input) => this.fork(id, input), this.counts)
    this.turnReview = new LiveTurnReview({
      git: dependencies.git,
      ledger: () => dependencies.turnReview?.(),
      request: (id, requestId) => this.records.request(id, requestId),
      cwd: (id) => this.records.session(id)?.cwd,
      checkpoints: (id, requestId) => {
        try {
          return this.checkpoints.turn(id, requestId)
        } catch {
          // Checkpoints pruned since: the journal draws the turn.
          return undefined
        }
      },
      busy: (folder) => [...this.records.values()].some(({ snapshot, checkpointing }) =>
        (checkpointing || snapshot.session.status === "running" || snapshot.requests.some((request) => request.status === "dispatching")) &&
        (withinFolder(snapshot.session.cwd, folder) || withinFolder(folder, snapshot.session.cwd))),
      plans: join(dependencies.root, "undos"),
      undone: (id, pick, undone) => {
        const resident = this.records.require(id)
        const marked = pick(resident.snapshot.requests)
        if (!marked.size) return
        resident.snapshot = { ...resident.snapshot, requests: resident.snapshot.requests.map((request) => (marked.has(request.id) ? { ...request, undone } : request)) }
        access.flush(resident)
      },
    })
    this.approvals = new LiveApprovals(access)
    this.models = new LiveModels(access)
    this.asks = new LiveAsks(access)
    this.questions = new LiveQuestions(access, {
      // An answer goes to the session that asked, on the binding it read as active with nothing awaited since: never a switch.
      continue: (id, bindingId, requestId, text, displayText) => {
        if (conversationControl(this.records.require(id)).activeBindingId !== bindingId) throw new Error("This question is no longer available on the current session")
        this.continueBinding(id, bindingId, requestId, text, [], undefined, displayText)
      },
      steer: (id, input) => this.act(id, input, "native"),
    })
    this.actions = new LiveActions(access, (id, running, input) => this.steerByRestart(id, running, input), () => this.compactions, (id, queued) => this.steerHarnessTurn(id, queued))
    this.transfers = new LiveTransfers(access)
    this.compactions = new LiveCompactions(access, {
      compact: (id, action, recovery) => this.actions.submit(id, { kind: "compact", id: action }, "native", recovery),
      replace: (resident, recovery) => { this.moves.assertStarts(resident); this.transfers.replaceCompaction(resident, recovery) },
      restartAllowed: id => this.restarts.settings().continueAfterRestart || this.inTree(id),
      refresh: (resident, recovery) => this.sources.refreshCompaction(resident, recovery),
    })
    this.sources = new LiveSources(access)
    this.launches = new LiveLaunches(access)
    this.hibernation = new LiveHibernation(access, (resident) => this.idleHold(resident))
    this.accounts = new LiveAccounts(access)
    this.relocations = new LiveRelocations(access)
    this.folderHolds = new LiveFolderHolds(access, { release: (resident) => this.release(resident), relocate: (id, cwd) => this.relocations.relocate(id, cwd) })
    this.forks = new LiveForks(access)
    this.autoContinue = new LiveAutoContinue(access)
    this.goals = new LiveGoals(access, {
      submit: (id, message) => this.submit(id, message.requestId ?? randomUUID(), message.text, [], message.tuning, undefined, message.displayText, message.actor, { goal: message.goal, verbatim: message.verbatim, ...(message.grants && { grants: message.grants }) }),
      stop: (id) => this.cancel(id, "goal-budget"),
    })
    this.sideQuestions = new LiveSideQuestions(access)
    const { actions, approvals, questions, checkpoints, assets, transfers, records } = this
    this.events = new LiveEvents(access, { compactions: this.compactions, actions, approvals, questions, checkpoints, assets })
    this.dispatch = new LiveDispatch(access, { actions, checkpoints, transfers, models: this.models })
    this.closing = new LiveClosing(access, { records, actions, approvals, transfers, restarts: this.restarts })
    this.threads.registerJournals(records.open())
    this.stopSignInEvents = dependencies.signInEvents?.(receipt => this.recoverSignedIn(receipt))
    queueMicrotask(() => {
      this.recoverSignedIn()
      this.folderHolds.followListed(this.records.listing())
      void this.readIn(this.records.listing().filter(summary => summary.hasCompactionRecovery).map(summary => summary.session.id), "read in conversations recovering a compaction")
        .catch(error => hostWarn("live", "compaction recovery journals could not be read", { error: errorMessage({ error }) }))
    })
    if (dependencies.holdHistory) this.scheduleSettle(SETTLE_AFTER_START_MS)
  }

  private recoverSignedIn(receipt?: VerifiedSignIn): void {
    if (this.wakesStopped) return
    void this.accounts.recoverSignIns(receipt).catch(error => {
      hostWarn("live", "held sign-ins could not be reconciled", { error: errorMessage({ error }) })
    })
  }

  /** The sweep a minute after the host starts, then every `SETTLE_EVERY_MS`: a turn writes its conversation's copy back until its session holds the turn. */
  private scheduleSettle(delay: number): void {
    this.settleTimer = setTimeout(() => {
      // Background work: between journals it lets a person's calls go first (`asBackground`).
      void asBackground(() => this.sources.settleBases())
        .catch((error) => hostWarn("live", "journals' copies of their history stay for now", { error: errorMessage({ error }) }))
        .finally(() => { if (!this.admission.closed) this.scheduleSettle(SETTLE_EVERY_MS) })
    }, delay)
    this.settleTimer.unref?.()
  }

  /** Once every compaction of a journal this host closed has ended. */
  async journalsCompacted(): Promise<void> {
    await this.records.releasesSettled()
    await this.reclaims.settled()
  }

  /** The host's sweep, now; `pauseMs` between journals, waiting at most `waitMs` for work to end before each. */
  settleHistoryCopies(pauseMs?: number, waitMs?: number): Promise<SettledBases> {
    return this.sources.settleBases(pauseMs, waitMs)
  }

  /**
   * Whether any conversation runs, starts or stops anything. One that only waits on the person (an approval, or a
   * native agent asking: `waiting`) does nothing until they answer, which can be hours: the sweep waited 14 h behind one.
   */
  hasActiveWork(): boolean { return this.lifecycleWork().some((item) => item.status !== "waiting") }

  residency(): ProviderResidencySnapshot {
    return this.hibernation.snapshot(this.records.memory())
  }

  lifecycleBackground(): LifecycleBackground[] {
    return [...this.records.values()].flatMap((resident) => residentBackground(resident) ?? [])
  }

  lifecycleWork(): LifecycleWork[] {
    const work: LifecycleWork[] = [...this.records.values()].flatMap((resident) => {
      const item = residentWork(resident)
      const apex = item && this.apexOf(item.id)
      return item ? (apex ? { ...item, lead: apex } : item) : []
    })
    for (const id of this.launches.startingIds()) if (!work.some((item) => item.id === id)) work.push(startingWork(id))
    for (const path of this.sources.capturing()) work.push({ id: `capture:${path}`, token: path, title: "Saving a conversation", provider: "", cwd: path, status: "finishing", stoppable: false })
    return work
  }

  /** The Apex's conversation of a Fin's, as the lifecycle names it; undefined for a conversation that isn't a Fin's. */
  private apexOf(id: string): LifecycleWork["lead"] {
    const threads = this.dependencies.threads
    const placed = threads?.journalPlacement(id)
    const edge = placed && threads?.edges().of(placed.thread)
    if (!edge) return undefined
    const apex = threads?.conversationsOf(edge.parentSession).at(-1)
    return apex ? { id: apex, title: this.records.get(apex)?.snapshot.session.title || "Untitled conversation" } : undefined
  }

  /** One conversation's work, as `lifecycleWork` lists it; undefined while it has none. Reads only memory. */
  workOf(id: string): LifecycleWork | undefined {
    const resident = this.records.get(id)
    return (resident && residentWork(resident)) ?? (this.launches.starting(id) ? startingWork(id) : undefined)
  }

  /** An archive ends waits even after a turn has returned. Check the stored wait even for an unloaded Session. */
  blocksArchive(id: string): boolean {
    if (this.atWork(id) || this.workOf(id) || this.dependencies.threads?.hasPendingTurnWait(id)) return true
    const held = this.held(id)
    const work = backgroundWork(held?.session, held?.nativeAgents)
    return Boolean(work && (work.unnamed || !onlyProcesses(work)))
  }

  closeForExit(ids?: string[]): Promise<void> {
    return this.closing.closeForExit(ids)
  }

  /** Whether Mako's exit now would cut this conversation's running turn and the next start go on with it by itself. */
  continuesAfterExit(id: string): boolean {
    const resident = this.records.get(id)
    return resident !== undefined && this.closing.continuesAfterExit(resident)
  }

  /** The listing's line for every conversation, without its Fins: what a job that looks often reads. */
  listed(): LiveSummary[] {
    return this.records.listing()
  }

  /** The listing's line for one conversation, loaded or not, without its Fins; none of the others' is made. */
  listedOne(id: string): LiveSummary | undefined {
    return this.records.summary(id)
  }

  /** Every conversation's summary as a list shows it, or those of `only` alone, each looked up by its ID (`listingOf`). */
  summaries(only?: ReadonlySet<string>): LiveSummary[] {
    const agents = this.dependencies.agents?.()
    const listing = only ? this.records.listingOf(only) : this.records.listing()
    const away = this.threads.runningElsewhere(listing.map((summary) => summary.session.id))
    return listing.map((summary) => {
      const children = agents ? rollup(agents.roster(summary.session.id)) : undefined
      const elsewhere = away.get(summary.session.id)
      return { ...summary, epoch: this.epoch, ...this.threads.placement(summary.session.id), ...(children?.total && { children }), ...(elsewhere && { elsewhere }) }
    })
  }

  /** A connected driver is authoritative even if a ledger write failed earlier. */
  connectedSession(provider: string, nativeId: string): string | null {
    for (const { snapshot } of this.records.values()) {
      const session = snapshot.session
      if (session.connection === "connected" && session.harness === provider && session.nativeId === nativeId) {
        syncMemory(this.dependencies.memory, session, session)
        return session.id
      }
    }
    return null
  }

  /** What a harness lets Mako read of what its model saw (`ModelTraceCapability`); undefined for one not installed here. */
  modelTrace(harness: string): ModelTraceCapability | undefined {
    return this.dependencies.driver(harness)?.modelTrace
  }

  /** The connected session's context by category; `null` when its harness does not itemize it or nothing is connected. */
  async contextBreakdown(id: string): Promise<ContextBreakdown | null> {
    const resident = this.records.load(id)
    const bindingId = resident && conversationControl(resident).activeBindingId
    const breakdown = resident?.driver?.contextBreakdown
    if (breakdown?.kind !== "itemized" || !bindingId || resident?.snapshot.session.connection !== "connected") return null
    return breakdown.read(bindingId)
  }

  /**
   * A skill this conversation's agent reaches was written: its connected session takes it, where its harness can
   * (`skillsChanged`). A conversation not in memory or not connected reads it at its next launch.
   */
  async skillsChanged(id: string): Promise<void> {
    const resident = this.records.get(id)
    const bindingId = resident && conversationControl(resident).activeBindingId
    const changed = resident?.driver?.skillsChanged
    if (!changed || !bindingId || resident.snapshot.session.connection !== "connected") return
    await changed(bindingId)
  }

  /** The session as the listing has it, without reading an unloaded conversation's transcript back. */
  session(id: string): LiveSessionState | undefined {
    return this.records.session(id)
  }

  /** The harness Sessions the conversation is bound to, from what's already listed: this never reads it in. */
  nativeIds(id: string): readonly { provider: string; nativeId: string }[] {
    return this.records.nativeIds(id)
  }

  /** The first message the conversation sent that wasn't taken back, never reading the conversation in. */
  firstRequest(id: string): LiveRequest | undefined {
    return this.records.firstRequest(id)
  }

  /** A recovered claim is evidence of a possible delivery, never permission to start work. */
  waitingReceipt(message: WaitingMessage, recovering: boolean): "missing" | "recorded" | "conflict" {
    const { conversation, id, text } = message
    const actor = this.threads.actor()
    const read = () => storedRequest(this.dependencies.root, conversation, id)
    const matches = (request: LiveRequest) => request.id === id && request.text === text && !request.attachments.length &&
      request.displayText === message.displayText && !request.targetBindingId && request.actor?.kind === "person" &&
      actor?.kind === "person" && request.actor.principal === actor.principal
    const saved = read()
    if (saved) return matches(saved) ? "recorded" : "conflict"
    const resident = this.records.require(conversation)
    const before = resident.snapshot
    if (before.requests.some(request => request.id === id) ||
        before.control?.transfers.some(transfer => transfer.input.id === id) ||
        before.control?.actions?.some(action => action.input.id === id)) return "conflict"
    if (!recovering) return "missing"
    this.admission.assert()
    this.moves.assertAdmits(resident)
    // Use the same non-executable result and recovery controls as an interrupted admission. No dispatch or restart.
    const request: LiveRequest = {
      id, text, displayText: message.displayText, attachments: [], actor, createdAt: Date.parse(message.at), status: "uncertain",
      error: "Delivery was interrupted. Check this conversation before sending another message.",
    }
    resident.snapshot = { ...before, requests: [...before.requests, request] }
    try {
      this.flush(resident)
    } catch (error) {
      resident.snapshot = before
      throw error
    }
    const receipt = read()
    return receipt && matches(receipt) ? "recorded" : "conflict"
  }

  /** What memory holds of the conversation now; `undefined` for one only on disk, which this never reads in. */
  held(id: string): LiveSnapshot | undefined {
    return this.records.get(id)?.snapshot
  }

  /** Whether Pause all stands, and since when. */
  pauseAllState(): { at: number } | null {
    return this.pausedAll ? { at: this.pausedAll.at } : null
  }

  /**
   * Pause all (design §21): every turn at work here stops as the person's Stop stops it, and every message waiting
   * pauses (`stopHolds`); until Resume, what anyone but the person sends waits too. Nothing is dropped: Resume sends on
   * exactly what this paused. How many conversations it stopped or paused.
   */
  async pauseAll(): Promise<number> {
    const held = this.pausedAll?.held ?? new Map<string, Set<string>>()
    this.pausedAll = { at: this.pausedAll?.at ?? Date.now(), held }
    let touched = 0
    // A snapshot: records come and go across each await below.
    for (const resident of Array.from(this.records.values())) {
      const id = resident.snapshot.session.id
      const before = new Set(resident.snapshot.requests.filter((request) => request.pause === "stop").map((request) => request.id))
      const working = this.atWork(id)
      if (working) await this.cancel(id, "person").catch((error: Error) => hostLog("live", "pause all: a turn didn't stop", { conversation: id, error: error.message }))
      else this.stopHolds(id)
      const now = this.records.get(id)?.snapshot.requests.filter((request) => request.pause === "stop" && !before.has(request.id)).map((request) => request.id) ?? []
      if (now.length) held.set(id, new Set([...(held.get(id) ?? []), ...now]))
      if (working || now.length) touched += 1
    }
    hostLog("live", "pause all", { conversations: touched })
    this.dependencies.emit({ type: "pause-all", paused: { at: this.pausedAll.at } })
    return touched
  }

  /**
   * Resume after Pause all: the messages it paused go on, in `conversations` (an Apex and its Fins) or everywhere, which
   * also lifts the pause on what arrives. A message the person stopped or paused themselves stays as they left it.
   */
  resumeAll(conversations?: readonly string[]): number {
    const paused = this.pausedAll
    if (!paused) return 0
    let resumed = 0
    for (const [id, ids] of paused.held) {
      if (conversations && !conversations.includes(id)) continue
      if (this.records.get(id)) {
        try {
          this.resumeHeld(id, [...ids])
          resumed += 1
        } catch (error) {
          hostLog("live", "resume all: a conversation didn't resume", { conversation: id, error: error instanceof Error ? error.message : String(error) })
          continue
        }
      }
      paused.held.delete(id)
    }
    if (!conversations) this.pausedAll = undefined
    hostLog("live", "resume all", { conversations: resumed, ...(conversations && { only: conversations.length }) })
    this.dependencies.emit({ type: "pause-all", paused: this.pausedAll ? { at: this.pausedAll.at } : null })
    return resumed
  }

  /** No in-memory requests is not evidence of completion. A cold or changed journal waits for its reader. */
  coldSettled(id: string): boolean {
    return this.dependencies.coldSettled?.(id) === true
  }

  /** The requests of a conversation this host holds in memory; undefined for one only its journal has. */
  requests(id: string): readonly LiveRequest[] | undefined {
    return this.records.get(id)?.snapshot.requests
  }

  /**
   * Whether this host runs a turn of `id` or is sending it one: its harness runs a turn, a message is being sent, the
   * message next in line goes once its harness is up (`nextQueued`), or Mako continues a turn cut short. A message
   * nothing here will send (behind a paused one, behind a failed turn, waiting for this Mac's account, or with no
   * harness and none opening) is not work, however long it waits.
   */
  atWork(id: string): boolean {
    const resident = this.records.get(id)
    if (!resident) return false
    const { session, requests } = resident.snapshot
    if (session.status === "running" || session.status === "starting" || requests.some((request) => request.status === "dispatching") || resident.autoContinue) return true
    // A message waiting to go again goes by itself: work, as a continuation Mako scheduled is. A turn a usage limit cut is
    // the exception: it can wait days, so the Fin reads as its failure says, and holds no place meanwhile.
    // A queued automatic transfer already owns the place its continuation took, even before the provider starts.
    const transfer = this.transfers.pending(resident)
    if (transfer?.continues?.auto || transfer?.retry || requests.some((request) => holdOf(request)?.kind === "retry" && !limitCut(request))) return true
    const next = session.status === "failed" ? undefined : nextQueued(resident.snapshot)
    if (!next || next.ownerCheck) return false
    return Boolean(resident.driver || resident.starting || resident.opening || resident.waking || resident.hibernating || resident.transferring)
  }

  /**
   * Sends on the messages `ids` that a stop or an exit paused, `first` ahead of them when it waits too: a Fin's
   * Apex resuming it, which nobody would press Resume for. A message waiting on a sign-in or a usage limit stays, and
   * so does one the person paused to edit (`editing`).
   */
  resumeHeld(id: string, ids: readonly string[], first?: string): void {
    const resident = this.records.require(id)
    const resuming = new Set(ids)
    const requests = resident.snapshot.requests.map((request) =>
      resuming.has(request.id) && holdOf(request)?.kind === "paused" ? released(request) : request)
    const previous = resident.snapshot
    resident.snapshot = { ...previous, requests: first === undefined ? requests : [...goingFirst(requests, first)] }
    try {
      this.flush(resident)
    } catch (error) {
      resident.snapshot = previous
      throw error
    }
    this.release(resident)
  }

  /**
   * An unsent message of `id` says `text` now, carrying `digest`, its place and its hold kept: an Apex's digest a
   * notice joined before it went (`AgentWakes`). With no notices left it's taken back. False when it went meanwhile.
   * `free`: one held for its Fins still at work (`RequestWake.since`) is held no longer, and its time is now, which the
   * one timer sends as it sends any whose time came.
   */
  rewriteWaiting(id: string, requestId: string, text: string, digest: NonNullable<LiveRequest["digest"]>, free = false): boolean {
    const resident = this.records.get(id)
    const request = resident?.snapshot.requests.find((candidate) => candidate.id === requestId)
    if (!resident || !request || (request.status !== "queued" && request.status !== "held")) return false
    const freed = free && request.wake?.after === DIGEST_WAITS && request.wake.since !== undefined
    // A question joining a digest the budget holds takes it along, within the burst's window (`digestAsks`).
    const wake = freed ? { at: Math.min(request.wake!.at, Date.now()), after: DIGEST_WAITS }
      : request.wake?.after === DIGEST_WAITS && digestAsks(digest.notices) ? { ...request.wake, at: Math.min(request.wake.at, Date.now() + WAKE_COALESCE_MS) } : request.wake
    const next: LiveRequest = digest.notices.length
      ? { ...request, wake, text, digest: { ...digest, ...(request.digest?.resting && { resting: true as const, ...(request.digest.nextTry !== undefined && { nextTry: request.digest.nextTry }) }) }, inputDigest: promptFingerprint(text, request.attachments, request.tuning) }
      : { ...request, status: "canceled" }
    const previous = resident.snapshot
    resident.snapshot = { ...previous, requests: previous.requests.map((candidate) => (candidate === request ? next : candidate)) }
    try {
      this.flush(resident)
    } catch (error) {
      resident.snapshot = previous
      throw error
    }
    return true
  }

  /**
   * Folds an automation's quiet run out of `id`'s transcript (`LiveRequest.quiet`): its message (`request`, else the
   * first admitted since `since`, the run's start) and what followed it, unless the person wrote among them, when the
   * exchange is theirs and stays. The run's message is admitted as the person's, so it's known by its id. Nothing is
   * removed: the journal, its usage and the harness's own context keep the run, so the next run still knows it. How
   * many it folded.
   */
  foldQuiet(id: string, since: number, request?: string): number {
    const resident = this.records.get(id) ?? this.records.load(id)
    if (!resident) return 0
    const previous = resident.snapshot
    const run = previous.requests.filter((each) => (each.createdAt ?? 0) >= since && each.status !== "queued" && each.status !== "held" && each.status !== "dispatching")
    const own = run.find((each) => each.id === request) ?? run[0]
    if (!own || run.some((each) => each !== own && (!each.actor || each.actor.kind === "person"))) return 0
    const folded = new Set(run.filter((each) => !each.quiet).map((each) => each.id))
    if (!folded.size) return 0
    resident.snapshot = { ...previous, requests: previous.requests.map((each) => (folded.has(each.id) ? { ...each, quiet: true as const } : each)) }
    try {
      this.flush(resident)
    } catch (error) {
      resident.snapshot = previous
      throw error
    }
    return folded.size
  }

  /**
   * A Stop of `id`, the person's or an Apex's of its Fin: every message waiting there pauses, and one that was to go by
   * itself (again, or at a time) stops being so, so nothing sends until a deliberate resume (`resumeHeld`, Resume),
   * across a restart too. A message waiting for a sign-in keeps its own hold and takes the mark, so a move that lifts
   * that hold leaves it paused (`arriving`). A switch not yet committed is held, or with no message retired (`holdSwitches`). Read in if it isn't loaded. How many it
   * paused (`docs/delivery-queue.md`).
   */
  stopHolds(id: string): number {
    this.stopped.set(id, this.stopMark(id) + 1)
    const resident = this.records.load(id)
    // Waiting, or being sent now: a send whose refusal comes back after the Stop is caught by its mark too (`flush`).
    // One being edited takes the mark under its edit, so saving the edit doesn't send it.
    const stops = (request: LiveRequest) => request.pause !== "stop" &&
      (request.status === "queued" || request.status === "dispatching" || request.status === "held" ||
        ((request.status === "interrupted" || request.status === "uncertain") && (request.interruption?.reason === "host-quit" || request.interruption?.reason === "host-crashed")) ||
        Boolean(request.signIn && request.status !== "canceled"))
    if (!resident) return 0
    const previous = resident.snapshot
    const compactionWithdrawn = this.compactions.withdraw(resident, "stop")
    // A switch not yet committed is queued work, held like any message; a committed one's message is in the queue
    // already. Holding moves no generation, so the source binding's events still count (`holdSwitches`).
    const { snapshot, held, retired } = holdSwitches(resident.snapshot)
    const count = resident.snapshot.requests.filter(stops).length + held + retired.length
    if (!count && !compactionWithdrawn) return 0
    resident.snapshot = { ...snapshot, requests: snapshot.requests.map((request) => stops(request)
      ? { ...request, pause: "stop" as const, ...(request.status === "queued" || request.status === "held") && { status: "held" as const, retry: undefined, wake: undefined } }
      : request) }
    try {
      this.flush(resident)
    } catch (error) {
      resident.snapshot = previous
      throw error
    }
    for (const transfer of retired) this.transfers.tell(transfer)
    return count
  }

  /**
   * How many Stops `id` has had on this host. What takes this before it waits and reads it after knows whether a Stop
   * came meanwhile, whatever the conversation looks like by then: idle is what a Stop leaves.
   */
  stopMark(id: string): number {
    return this.stopped.get(id) ?? 0
  }

  /** Whether a message to its running turn lands at the agent's next step (`steer` with `step`), not at the turn's end. */
  steersAtStep(id: string): boolean {
    const steering = this.records.get(id)?.driver?.steering
    return steering?.kind === "supported" && steering.lands === "step"
  }

  /**
   * How this conversation's harness takes a message into its running turn: when its agent hears one (`SteerCapability.hears`),
   * and whether it answers every steer it holds once that turn ends. Undefined where it takes none.
   */
  steering(id: string): { hears: string; answersOnEnd: boolean } | undefined {
    const steering = this.records.get(id)?.driver?.steering
    return steering?.kind === "supported" ? { hears: steering.hears, answersOnEnd: steering.answersOnEnd === true } : undefined
  }

  /** Whether conversation `id` took `requestId`: as a message, a steer or a transfer, each kept by its id. */
  took(id: string, requestId: string): boolean {
    const resident = this.records.get(id)
    if (!resident) return false
    const control = conversationControl(resident)
    return resident.snapshot.requests.some((request) => request.id === requestId) ||
      control.transfers.some((transfer) => transfer.input.id === requestId) ||
      !!control.actions?.some((action) => action.input.id === requestId && action.state.kind !== "not-accepted")
  }

  /** What the agent said at the end of a request's turn, and how the request ended; undefined for one not in memory. */
  turnReply(id: string, requestId: string): (TurnReply & { request?: LiveRequest }) | undefined {
    const resident = this.records.get(id)
    if (!resident) return undefined
    return { ...turnReply(resident, requestId), request: resident.snapshot.requests.find((request) => request.id === requestId) }
  }

  /** The conversation a driver's binding speaks for: a hand-off's new session is another binding of the same one. */
  ownerOf(bindingId: string): string {
    return this.records.owners.get(bindingId) ?? bindingId
  }

  /** Lets go of conversation `id` now when nothing is using it, as the memory budget would; false when it can't. */
  letGo(id: string): boolean {
    return this.records.release(id)
  }

  /** Whether the conversation is in memory; one only on disk runs nothing, and `snapshot` would read it in. */
  loaded(id: string): boolean {
    return this.records.has(id)
  }

  /**
   * What a conversation waits on, as every surface says it (`requestWaiting`): its first request of the person (a
   * question, even one asked as an approval, or an approval), else its latest open question. Memory keeps whatever
   * waits, so one only on disk waits on nothing, and isn't read back in to find out.
   */
  waitingOn(id: string): Waiting | undefined {
    const resident = this.records.get(id)
    // An open approval, question or agent's ask keeps a conversation in memory (`LiveRecords.pinned`).
    if (!resident) return undefined
    const permission = resident.snapshot.permissions[0]
    // A command as its person would type it: Codex asks about `/bin/zsh -lc '…'`, which says nothing more.
    if (permission) return requestWaiting(permission, bareCommand)
    const question = latestPendingQuestion(conversationControl(resident), resident.snapshot.requests)
    const asked = question?.native.questions.find((item) => !question.answered?.includes(item.id))
    return asked ? questionWaiting(asked.question) : askedWaiting(resident.snapshot.control?.asks)
  }

  /** The listing keeps a saved ask across a restart. Only answering it needs the journal. */
  askWaiting(id: string): Waiting | undefined {
    const summary = this.records.summary(id)
    return summary?.waitingFor && summary.waitingOn !== undefined ? { for: summary.waitingFor, line: summary.waitingOn } : undefined
  }

  /** What `waitingOn` names, whole, so an answer can reach it through `permission`. */
  pendingAsk(id: string): PendingAsk | undefined {
    const resident = this.records.get(id)
    if (!resident) return undefined
    const permission = resident.snapshot.permissions[0]
    if (permission)
      return {
        request: permission.id,
        kind: permission.questions?.length ? "question" : "approval",
        options: permission.options,
        questions: permission.questions ?? [],
        ...(permission.feedbackOption && { feedbackOption: permission.feedbackOption }),
        ...(permission.gone && { gone: true as const }),
      }
    const question = latestPendingQuestion(conversationControl(resident), resident.snapshot.requests)
    const open = question?.native.questions.filter((item) => !question.answered?.includes(item.id)) ?? []
    if (question && open.length) return { request: question.id, kind: "question", options: [], questions: open }
    return resident.snapshot.control?.asks?.length ? this.asks.pending(id) : undefined
  }

  /** Only recorded work moves a conversation. A revision can change for a suggestion or a restored roster. */
  lastMoved(id: string): number | undefined {
    return this.records.lastMoved(id)
  }

  snapshot(id: string): LiveSnapshot | null {
    const resident = this.records.load(id)
    if (!resident) return null
    this.flush(resident)
    return this.stamp(resident.snapshot)
  }

  toolImage(id: string, path: string, index?: number) {
    if (!this.records.session(id)) return
    return toolImageMime(this.dependencies.root, id, path, index, this.held(id)?.blocks)
  }

  /** The sender may preview a file this conversation actually received, never another conversation's assets. */
  keptPrompt(id: string, real: string) {
    if (!this.assets.owns(real)) return undefined
    if (!this.records.session(id)) return false
    const file = promptFile(this.dependencies.root, id, real, this.records.get(id)?.snapshot)
    if (!file) return false
    return async (held: FileHandle) => {
      const bytes = await this.assets.readRetained(file, PROMPT_FILE_BYTES, held)
      return Buffer.isBuffer(bytes) ? bytes : undefined
    }
  }

  refreshedSnapshot(id: string): Promise<LiveSnapshot | null> {
    return this.sources.refreshedSnapshot(id)
  }

  /** What a window opening conversation `id` reads: its newest history first while the rest is read (`LiveSources.windowSnapshot`). */
  windowSnapshot(id: string): Promise<LiveSnapshot | null> {
    return this.sources.windowSnapshot(id)
  }

  /**
   * The last cold view of conversation `id`'s journal (file `key`) was let go: a compaction it put off goes now, unless
   * the conversation is in memory again, whose journal's close decides it.
   */
  coldViewReleased(key: string, id: string): void {
    if (this.records.has(id)) return
    void this.reclaims.released(key)
  }

  /**
   * Conversation `id` read where its journal lies, for a window or a search, when nothing holds it in memory
   * (`LiveRecords.cold`); `releasing` reads one still being let go of, as a search does.
   */
  async coldView(id: string, options: ColdOptions = {}): Promise<ColdView | undefined> {
    const cold = await this.records.cold(id, options)
    if (!cold) return undefined
    const { journal, snapshot } = cold
    const source = snapshot.baseSource
    const base = !source ? null : options.passive ? await this.sources.passiveBase(snapshot, journal) : await this.sources.newestBase(source)
    const still = () => cold.still() && (!options.passive || journal.current())
    if ((source && !base) || !still()) {
      journal.close()
      options.refused?.(!cold.still() ? { kind: "busy" } : { kind: "structural", why: "its session's record couldn't be read" })
      return undefined
    }
    // Its Fins, as reading it in adds them (`takeChildren`): the engine's, never the journal's.
    const read = base ? { ...snapshot, base } : snapshot
    const current = () => {
      const agents = this.dependencies.agents?.()?.roster(id)
      const nativeAgents = agents ? withChildren(snapshot.nativeAgents, agents) : snapshot.nativeAgents
      return this.stamp(nativeAgents === read.nativeAgents ? read : { ...read, nativeAgents })
    }
    let checking: Promise<boolean> | undefined
    const recheck = async () => {
      if (!still()) return undefined
      if (base) {
        checking ??= this.sources.passiveBase(snapshot, journal, base).then(Boolean).finally(() => { checking = undefined })
        if (!await checking) return undefined
      }
      return still() ? current() : undefined
    }
    return { journal, still, snapshot: current(), ...options.passive && { recheck } }
  }

  /**
   * Conversation `id` for a search, read where its journal lies (`coldView`, one still being let go of too), or why it
   * isn't: something under way that passes, or what the journal is, with its session's own record where that holds it.
   */
  async coldSearch(id: string): Promise<ColdSearch> {
    let refusal: ColdRefusal | undefined
    const view = await this.coldView(id, { releasing: true, refused: (why) => { refusal = why } })
    return view ?? { refused: refusal ?? { kind: "busy" } }
  }

  relocate(id: string, cwd: string, options?: { closed?: boolean; making?: boolean }): Promise<string | undefined> {
    return this.relocations.relocate(id, cwd, options)
  }

  resumeMoved(id: string, from: string): Promise<string | undefined> {
    return this.relocations.resumeMoved(id, from)
  }

  relocation(id: string): Relocation {
    return this.relocations.relocation(id)
  }

  relocationWithin(id: string, ms: number): Promise<Relocation> {
    return this.relocations.relocationWithin(id, ms)
  }

  /**
   * The person gave this conversation's Thread new variables: its provider starts again on them before its next message
   * (`LiveDispatch.refreshEnvironment`). A conversation not loaded here reads them at its next start anyway.
   */
  refreshEnvironment(id: string): "next-message" | "next-start" {
    const resident = this.records.get(id)
    return resident ? this.dispatch.refreshEnvironment(resident) : "next-message"
  }

  /** A move, checkout refresh or shell finished. Revisit only providers whose deadline waited for it. */
  workspaceSettled(): void {
    for (const resident of this.records.values()) {
      if (resident.idleSince !== undefined && !resident.idleTimer) this.idleChanged(resident.snapshot.session.id)
    }
  }

  /** A viewer or Fin changed. Never load a journal or wake a process to reconsider an idle deadline. */
  idleChanged(id: string): void {
    const resident = this.records.get(id)
    if (!resident?.driver || resident.hibernating || !atRest(resident.snapshot.session)) return
    this.hibernation.scheduleHibernation(resident)
  }

  /**
   * Work that an automatic release must leave alone, and which, the first found (`ProviderHold`). A coordinated move or
   * account change has its own admission.
   *
   * Fins at work don't hold their Apex's provider: an Apex at rest waits for their results, which come as messages, and
   * each message wakes it (`expect` while a digest waits out its window, or its own submit). Held for them, a lead's
   * CLI sat idle for hours outside the warm limit, fifteen at once on one Mac. Its conversation stays in memory for
   * them (`busy`), and a window that starts showing it wakes it ahead (`Agents.threadWatched`).
   *
   * Another device following its stream doesn't hold it either. A window that shows it focused says so wherever it
   * runs (`mako:thread-watched` goes to the conversation's own host, the `watched` hold), and one that writes to it
   * wakes it ahead (`mako:live-prewarm`). A subscription alone said neither: a desk left open on another device kept
   * an Apex's CLI, and a finished Fin's, up for hours.
   */
  private idleHold(resident: Resident): ProviderHold | undefined {
    const { snapshot } = resident
    const { id } = snapshot.session
    if (this.records.stopping()) return "host-stopping"
    if (this.dependencies.memory?.resumeRefusal()) return "cannot-resume"
    if (resident.storageFault) return "storage-fault"
    if (resident.starting || resident.cancelling || resident.modeChanging || resident.accountSwitching || resident.signInResume ||
      this.arrivals.has(id) || this.transfers.pending(resident)) return "changing"
    // An answer on its way to the harness keeps its process. One left uncertain doesn't: idle release waits for a turn
    // to end, after which no harness sends word of an answer from it, and holding for that word kept the process warm
    // for as long as the conversation stayed open.
    if (snapshot.control?.approvalResponses?.some(answer => !answer.nativeDecision && answer.origin.bindingId === snapshot.control?.activeBindingId &&
      answer.state.kind === "dispatching")) return "approval-answer"
    if (this.actions.blocks(resident)) return "action"
    if (latestPendingQuestion(conversationControl(resident), snapshot.requests)) return "waiting-on-person"
    if (snapshot.requests.some(request => request.status === "queued" || request.status === "uncertain" || holdOf(request)?.kind === "edit")) return "queued"
    return undefined
  }

  hibernateIfIdle(id: string, reason?: string): boolean {
    return this.hibernation.hibernateIfIdle(id, reason)
  }

  prewarm(id: string): "waking" | "kept-warm" | "unchanged" {
    return this.hibernation.prewarm(id)
  }

  /**
   * A message is on its way to this conversation: an agent's send still being prepared (no `request` yet), or the
   * digest `request` waiting out its burst's window. A hibernated provider wakes now, as it does while the person
   * types (`prewarm`), so its restart overlaps the wait instead of following it, and a warm one restarts its idle
   * window. Nothing is sent by this. It leaves the conversation alone wherever the message wouldn't then go: what
   * `prewarm` refuses (closing, archived, a sign-in pause), a host that takes no new work, a rewind, a switch or a move
   * that refuses or holds a message, a message ahead that keeps the line, and a digest that's paused, held past its
   * window, or over its minute's budget (`LiveDispatch.overBudget`). A conversation whose folder is gone is left too:
   * its message's own path makes a retired worktree again and says how that went.
   */
  expect(id: string, request?: string): "waking" | "kept-warm" | "unchanged" {
    if (this.records.stopping() || this.admission.closed) return "unchanged"
    let resident: Resident | undefined
    try {
      resident = this.records.load(id)
    } catch {
      // A journal that can't be read refuses the message too, and says so there.
      return "unchanged"
    }
    if (!resident || resident.rewinding || this.transfers.pending(resident) || this.moves.holdsQueued(resident)) return "unchanged"
    try {
      this.moves.assertAdmits(resident)
    } catch {
      return "unchanged"
    }
    if (!resident.driver && !existsSync(resident.snapshot.session.cwd)) return "unchanged"
    const now = Date.now()
    const { requests } = resident.snapshot
    if (requests.some((asked) => {
      const hold = holdOf(asked)
      return hold !== undefined && keepsLine(hold)
    })) return "unchanged"
    if (request !== undefined) {
      const digest = requests.find((asked) => asked.id === request)
      const hold = digest && holdOf(digest)
      const windowed = hold?.kind === "until" && hold.wake.after === DIGEST_WAITS && hold.wake.at - now <= WAKE_COALESCE_MS
      if (!digest || !(digest.status === "queued" || windowed)) return "unchanged"
      if (requests.filter((asked) => asked.digest?.sentAt !== undefined && asked.digest.sentAt > now - 60_000 && asked.nativeDelivery?.evidence.kind !== "not-accepted").length >= WAKES_PER_MINUTE) return "unchanged"
    }
    return this.hibernation.prewarm(id, true)
  }

  /** The harnesses with a provider idle and warm now (`LiveHibernation.warmHarnesses`). */
  warmHarnesses(): Set<string> {
    return this.hibernation.warmHarnesses()
  }

  /** How many providers are idle and warm now (`LiveHibernation.warmCount`). */
  warmProviders(): number {
    return this.hibernation.warmCount()
  }

  /** The machine was read short of memory: the idle providers past the number now kept warm hibernate at once. */
  memoryPressed(): void {
    this.hibernation.enforceWarmLimit("memory-pressure")
  }

  setArchived(id: string, archived: boolean): void {
    // A conversation not in memory is read in only when it has a compaction to withdraw, as its listing says:
    // archiving otherwise reads no journal (a report over the host's conversations must load none of them).
    const pending = archived && !this.records.has(id) && Boolean(this.records.summary(id)?.hasCompactionRecovery)
    const resident = this.records.has(id) || pending ? this.records.load(id) : undefined
    if (archived && resident && this.compactions.withdraw(resident, "archive")) this.flush(resident)
    this.hibernation.setArchived(id, archived)
  }

  /** The snapshot as this host numbers it; the renderer merges batches only onto the same epoch. */
  private stamp(snapshot: LiveSnapshot): LiveSnapshot {
    const placed = this.threads.placement(snapshot.session.id)
    return snapshot.epoch === this.epoch && snapshot.threadId === placed.threadId && snapshot.sessionId === placed.sessionId &&
      snapshot.parent?.thread === placed.parent?.thread && snapshot.parent?.session === placed.parent?.session
      ? snapshot
      // Out of its Apex, its old `parent` goes too.
      : { ...snapshot, epoch: this.epoch, parent: undefined, ...placed }
  }

  /** `within`: the folder it goes on in here, when its records name one outside it (`LiveSources.capture`). */
  capture(id: string, path: string, within?: string): Promise<LiveSnapshot> {
    return this.sources.capture(id, path, within)
  }

  async start(provider: string, cwd: string, options: LiveStartOptions, by?: Actor, purpose?: StartPurpose): Promise<LiveSessionState> {
    if (options.goal !== undefined) GoalCommandSchema.parse({ kind: "set", ...options.goal })
    if (options.review !== undefined) ReviewTargetSchema.parse(options.review)
    // A Fin's brief is its Apex's words, not the person's.
    const actor = by ?? (options.parent && !options.resume ? ActorSchema.parse(options.parent.startedBy) : undefined)
    const state = await this.launches.start(provider, cwd, options, actor, purpose)
    if (options.initialRequest) this.firstMessage(options, actor)
    if (options.goal !== undefined) this.goals.begin(options.conversationId, options.goal, { requestId: options.goalRequestId, actor: this.threads.actor(actor), tuning: options.tuning, ...(options.goalGrants?.length && { grants: options.goalGrants }) })
    if (options.review !== undefined) this.review(options.conversationId, options.review, options.tuning, actor)
    return state
  }

  /**
   * A conversation over a session whose records are here but that no process opens yet: taken hibernated, its binding
   * naming the native session at `threadPath`, its history read from there. Its next message wakes it, and the wake
   * weighs the session as every resume does (`restoringResume`): it resumes natively where the harness here may read
   * it, else it goes on in a new session of the same harness handed Mako's transcript, the line above the reply
   * saying why. A move's arrival takes a session another build wrote this way (`ArrivingSession.transcript`), so the
   * Thread goes on rather than failing its first start.
   */
  startHibernated(provider: string, cwd: string, options: LiveStartOptions & { resume: string; threadPath: string }): Promise<LiveSessionState> {
    return this.launches.start(provider, cwd, options, undefined, undefined, true)
  }

  /**
   * Once the conversation's start has settled: resolves when its harness is ready, rejects with why it couldn't
   * start. A conversation that started earlier answers how it stands.
   */
  async opened(id: string): Promise<LiveSessionState> {
    const resident = this.records.require(id)
    await resident.openingOperation?.catch(() => undefined)
    const session = resident.snapshot.session
    if (session.status === "failed") throw new Error(session.error ?? "Its harness didn't start.")
    return session
  }

  /**
   * A conversation started without a message, as a cloud Thread's harness is started while its person writes, takes
   * its first one from the start that brings it: under that start's request ID, so a repeated start sends it once,
   * with the start's title when it has none. The start ahead had the start's harness, folder and mode; a caller whose
   * choice changed starts another conversation. A conversation that already holds requests keeps its own.
   */
  private firstMessage(options: LiveStartOptions, actor?: Actor): void {
    const request = options.initialRequest
    const resident = this.records.require(options.conversationId)
    if (!request || resident.snapshot.requests.length) return
    if (options.title && !resident.snapshot.session.title) {
      resident.snapshot = { ...resident.snapshot, session: { ...resident.snapshot.session, title: options.title } }
      this.threads.register(resident.snapshot, actor)
    }
    // The name the start gave its Thread is the Thread's, as a start that made it names it (`LiveLaunches.open`).
    const named = startNamesThread(options)
    if (named) this.threads.markTitle(options.conversationId, named)
    this.submit(options.conversationId, request.id, request.text, request.attachments, options.tuning, undefined, options.displayPrompt, actor)
  }

  /** Where a start in `cwd` runs (`LiveLaunches.folder`). */
  startFolder(provider: string, cwd: string, options: Pick<LiveStartOptions, "conversationId" | "resume" | "session" | "webSource">): string {
    return this.launches.folder(provider, cwd, options)
  }

  signInReadiness(id: string): Promise<SignInReadiness | null> {
    return this.accounts.signInReadiness(id)
  }

  /** On a machine: the account gave `harness` its sign-in again; work held on its sign-out goes on (`LiveAccounts.signInsRenewed`). */
  signInsRenewed(harness: string): Promise<void> {
    return this.accounts.signInsRenewed(harness)
  }

  resumeSignIn(id: string, anyway?: boolean, actor?: Actor): Promise<SignInResume> {
    return this.accounts.resumeSignIn(id, anyway, actor)
  }

  accountSessions(bindingIds: readonly string[]): AccountRemovalSession[] {
    return this.accounts.accountSessions(bindingIds)
  }

  retireAccountSessions(bindingIds: readonly string[]): void {
    this.accounts.retireAccountSessions(bindingIds)
  }

  observe(event: LiveDriverEvent): void {
    this.events.observe(event)
  }

  /**
   * Keeps a message's attachments before it is admitted: hashed and copied off this thread (`LiveAssets.hold`), so
   * admitting it, which runs in one turn, only takes the kept files by the message's ID. A caller that doesn't is
   * still served; its files are then copied as it's admitted.
   */
  holdAttachments(requestId: string, attachments: readonly PromptAttachment[] | undefined): Promise<void> {
    return attachments?.length ? this.assets.hold(requestId, attachments) : Promise.resolve()
  }

  /** Files another device uploaded, as this host's own copies: for a message that may be asked of more than one turn. */
  async keepUploads(requestId: string, attachments: readonly PromptAttachment[]): Promise<PromptAttachment[]> {
    await this.assets.hold(requestId, attachments)
    return this.assets.retainPrompt([...attachments], requestId)
  }

  uploadPrompt(input: PromptUpload) {
    return this.assets.upload(input)
  }

  cleanUploads(): Promise<void> {
    return this.assets.cleanUploads()
  }

  holdEditAttachments(id: string, requestId: string, key: string, files: PromptAttachment[]) {
    const previous = this.records.require(id).snapshot.requests.find(request => request.id === requestId)
    return this.assets.hold(key, files, previous?.attachments)
  }

  /** Lets go of what `holdAttachments` kept for a message that was admitted or refused. */
  releaseAttachments(requestId: string): void {
    this.assets.release(requestId)
  }

  /**
   * A message is admitted in the order messages for its conversation arrived, whatever each waits on first. A send
   * resolves its model's settings before `submit` (a folder's real path, the account's environment, at worst a
   * discovery), and that takes longer for one send than the next: a phone's message overtook the laptop's sent a moment
   * before it, and a person's second message could overtake their first. Each send's wait starts as it arrives, so
   * they overlap; only admission waits for the ones ahead. One refused lets the next go.
   */
  admitInOrder<Ready, Admitted>(id: string, ready: Promise<Ready>, admit: (ready: Ready) => Admitted): Promise<Admitted> {
    // Its refusal is this send's own answer, read once the sends ahead are in; until then nothing else watches it.
    ready.catch(() => undefined)
    const ahead = this.arrivals.get(id)
    const admitted = (ahead ? ahead.then(() => ready) : ready).then(admit)
    const settled = admitted.then(() => undefined, () => undefined)
    this.arrivals.set(id, settled)
    void settled.then(() => {
      if (this.arrivals.get(id) !== settled) return
      this.arrivals.delete(id)
      this.idleChanged(id)
    })
    return admitted
  }

  continueBinding(id: string, bindingId: string, requestId: string, text: string,
    attachments: PromptAttachment[] = [], tuning?: SessionSettings, displayText?: string, actor?: Actor): LiveSnapshot {
    const resident = this.records.require(id)
    const control = conversationControl(resident)
    const binding = control.bindings.find((item) => item.id === bindingId)
    if (!binding) throw new AdmissionRefusedError("The selected native session is no longer part of this conversation")
    const existing = resident.snapshot.requests.find((item) => item.id === requestId)
    const transfer = control.transfers.find((item) => item.input.id === requestId)
    if (transfer || (!existing && (control.activeBindingId !== bindingId || (!resident.driver && !resident.hibernating && resident.snapshot.session.connection !== "hibernated"))))
      return this.transfer(id, { id: requestId, bindingId, provider: binding.provider, text, attachments, tuning, displayText }, actor)
    this.submit(id, requestId, text, attachments, tuning, bindingId, displayText, actor)
    return resident.snapshot
  }

  submit(
    id: string,
    requestId: string,
    text: string,
    attachments: PromptAttachment[] = [],
    tuning?: SessionSettings,
    targetBindingId?: string,
    displayText?: string,
    actor?: Actor,
    marks: Pick<LiveRequest, "goal" | "review" | "verbatim" | "wake" | "digest" | "pause" | "grants" | "notification" | "expects" | "preserveQuestions"> = {}
  ): LiveRequest {
    // Settings may finish resolving after stop cleared the residents. A replay's earlier admission may be durable;
    // callers must read its receipt from the next host under the same ID, not treat this as a definitive refusal.
    if (this.records.stopping()) throw new RuntimeDisconnectedError(true, id)
    if (liveStages.heard) liveStages.publish({ stage: "submit", conversation: id, request: requestId })
    this.admission.assert()
    const resident = this.records.require(id)
    if (resident.rewinding)
      throw new AdmissionRefusedError("Wait for the workspace rewind to finish before sending")
    // A request whose process has gone can't be answered; a new message is what the person did instead.
    if (resident.snapshot.permissions.some((permission) => permission.gone))
      resident.snapshot = { ...resident.snapshot, permissions: resident.snapshot.permissions.filter((permission) => !permission.gone) }
    this.flush(resident)
    // A retune (`moveOn`) rides the next message that names no model of its own, once.
    const retuned = tuning ? undefined : resident.retuned
    tuning ??= retuned
    const request = LiveRequestSchema.parse({
      actor: this.threads.actor(actor),
      id: requestId,
      createdAt: Date.now(),
      admissionOrder: resident.snapshot.requests.reduce((last, request) => Math.max(last, request.admissionOrder ?? 0), resident.snapshot.requests.length) + 1,
      text,
      attachments,
      tuning,
      targetBindingId,
      displayText,
      status: "queued",
      ...marks,
      nativeDelivery: undefined,
    })
    const inputDigest = promptFingerprint(
      request.text,
      request.attachments,
      request.tuning
    )
    const existing = resident.snapshot.requests.find(
      (candidate) => candidate.id === request.id
    )
    if (existing) {
      if (existing.targetBindingId !== targetBindingId)
        throw new AdmissionRefusedError("This request ID was already accepted for a different native session")
      if (
        existing.inputDigest
          ? existing.inputDigest !== inputDigest
          : existing.text !== text ||
            JSON.stringify(existing.attachments) !==
              JSON.stringify(attachments) ||
            JSON.stringify(existing.tuning) !== JSON.stringify(tuning)
      )
        throw new AdmissionRefusedError(
          "This request ID was already accepted with different content"
        )
      if (existing.status === "queued") this.release(resident)
      return existing
    }
    // A message is taken once under its ID, as a steer into a turn or as a message of its own (`steerTo` in the window).
    if (conversationControl(resident).actions?.some((action) => action.input.id === requestId && action.state.kind !== "not-accepted"))
      throw new AdmissionRefusedError("This message already went into the running turn.")
    this.moves.assertAdmits(resident)
    if (this.transfers.pending(resident))
      throw new AdmissionRefusedError("A provider switch is pending. Wait for it to settle before sending another message.")
    if (targetBindingId && conversationControl(resident).activeBindingId !== targetBindingId)
      throw new AdmissionRefusedError("The selected native session changed before this message was accepted")
    if (!text.trim() && !attachments.length)
      throw new AdmissionRefusedError("A prompt cannot be empty")
    if (retuned && resident.retuned === retuned) resident.retuned = undefined
    if (resident.snapshot.session.status === "closed") this.reopenClosed(resident)
    const rested = (request.createdAt ?? Date.now()) - (resident.snapshot.requests.at(-1)?.createdAt ?? Number.POSITIVE_INFINITY)
    if (rested > ASLEEP_AFTER_MS) hostLog("residency", "a message reaches a session asleep a day or more", { conversation: id, request: requestId, restedMs: rested })
    // A new message supersedes a pending continuation, except for a service outage's timed retry: queuing more work
    // cannot make its service available or bypass its backoff. An explicit Stop, Resume or move still controls it.
    this.autoContinue.decline(resident, true)
    if (resident.snapshot.requests.some((request) => goesNext(request, true)))
      resident.snapshot = { ...resident.snapshot, requests: resident.snapshot.requests.map((request) => (goesNext(request, true) ? released(request) : request)) }
    if (marks.goal?.step !== "continue") this.goals.decline(resident)
    resident.composing = false
    this.hibernation.clearHibernationTimer(resident)
    const pause = signInPause(resident.snapshot.requests)
    if (pause) {
      // Work paused on a sign-out goes together, on Resume; nothing launches before.
      request.inputDigest = inputDigest
      return this.admit(resident, { ...request, status: "held", signIn: pause.hold })
    }
    // Pause all stands: what anyone but the person sends waits, paused, for their Resume.
    if (this.pausedAll && request.actor?.kind !== "person" && !request.pause) {
      request.pause = "stop"
      this.pausedAll.held.set(id, new Set([...(this.pausedAll.held.get(id) ?? []), request.id]))
    }
    // A message for later, or one its sender's stop paused (a stopped Fin's news), waits here, held, whatever the
    // process is doing; `wakeDue` releases the one, the Fin's resume the other.
    if (request.wake || request.pause) {
      request.inputDigest = inputDigest
      return this.admit(resident, { ...request, status: "held" })
    }
    if (compactionRecovering(conversationControl(resident).compactionRecovery)) {
      request.inputDigest = inputDigest
      const accepted = this.admit(resident, request)
      this.compactions.resume(resident)
      return accepted
    }
    if (resident.hibernating || (!resident.driver && this.hibernation.reopens(resident))) {
      request.inputDigest = inputDigest
      const accepted = this.admit(resident, request)
      void this.hibernation.wake(resident)
      return accepted
    }
    if (!resident.driver) {
      const snapshot = this.transfer(id, {
        id: requestId,
        provider: resident.snapshot.session.harness,
        bindingId: targetBindingId,
        text,
        attachments,
        tuning,
        displayText,
        ...marks.grants && { grants: marks.grants },
        ...marks.notification && { notification: marks.notification },
      }, actor, undefined, marks.preserveQuestions)
      const transfer = snapshot.control?.transfers.find(item => item.input.id === requestId)
      if (!transfer) throw new RuntimeDisconnectedError(true, id)
      return { ...request, text: transfer.input.text, displayText: transfer.input.displayText, attachments: transfer.input.attachments, inputDigest }
    }
    request.inputDigest = inputDigest
    return this.admit(resident, request)
  }

  /**
   * A message to a closed conversation carries it on: it opens again under
   * its native session, as a sleeping one wakes, and in its project folder
   * when its worktree was removed. One with nothing to resume refuses the
   * message, since nothing would ever send it.
   */
  private reopenClosed(resident: Resident): void {
    const binding = activeBinding(resident)
    if (!binding?.nativeId) throw new Error("This conversation was closed before it started a session. Start a new conversation to carry on.")
    // A Close still under way finishes first, and the message waits for it: refused, the person had to send it again.
    const closing = resident.closing && launched(binding) ? resident.closeOperation : undefined
    if (closing) {
      const after = () => { if (resident.snapshot.requests.some((request) => request.status === "queued")) this.release(resident) }
      void closing.then(after, after)
      return
    }
    if (resident.closing || resident.driver) throw new Error("This conversation is still closing. Send again in a moment.")
    // A session whose records were never located opens through a transfer instead, which finds them or hands a new
    // session of its harness the conversation (`LiveTransfers.perform`): a wake could only fail.
    const replacing = this.compactions.reopen(resident)
    const connection = !replacing && launched(binding) ? "hibernated" : "disconnected"
    resident.snapshot = { ...resident.snapshot, session: { ...resident.snapshot.session, status: "ready", connection, error: undefined } }
    hostLog("residency", "a closed conversation reopens for a new message", { conversation: resident.snapshot.session.id })
  }

  /**
   * Sends a failed request's message again at `at`, as a new request held
   * until then: the person's "Resume at 3:40 PM" after a usage limit. The
   * failed record stays; the new one repeats its words, attachments and
   * tuning, and a repeated id answers with the first acceptance.
   */
  holdUntil(id: string, requestId: string, input: { after: string; at: number }, actor?: Actor): LiveRequest {
    const failed = this.records.require(id).snapshot.requests.find((request) => request.id === input.after)
    if (!failed || failed.status !== "failed") throw new Error("That message is no longer waiting to be sent again.")
    if (!Number.isFinite(input.at) || input.at <= 0) throw new Error("A send time is required.")
    return this.submit(id, requestId, failed.text, failed.attachments, failed.tuning, undefined, failed.displayText, actor, { wake: { at: input.at, after: failed.id } })
  }

  /**
   * The attribution journal opened: each turn in memory that ended while it
   * wasn't open, or whose count it held, is counted now, as when its
   * conversation loads.
   */
  journalOpened(): void {
    for (const resident of this.records.values()) this.counts.loaded(resident)
  }

  /**
   * One timer for every held message's time, armed for the soonest: each commit that gives a message a time arms it
   * earlier (`flush`), and each time it fires it sends what's due and arms for the next (`wakeDue`). Undefined `at`
   * reads the soonest from every conversation's listing, as the host's start does.
   */
  armWakes(at = this.soonestWake()): void {
    if (at === undefined || this.wakesStopped || (this.wakeTimer && this.wakeTimer.at <= at)) return
    if (this.wakeTimer) clearTimeout(this.wakeTimer.timer)
    const timer = setTimeout(() => {
      this.wakeTimer = undefined
      try {
        this.wakeDue()
      } catch (error) {
        hostWarn("live", "held messages' times couldn't be read; tried again", { error: errorMessage({ error }) })
        this.armWakes(Date.now() + (this.dependencies.saveAgainMs ?? SAVE_AGAIN_MS))
      }
    }, Math.min(Math.max(0, at - Date.now()), MAX_TIMER_MS))
    timer.unref?.()
    this.wakeTimer = { at, timer }
  }

  /** The soonest time a held message anywhere goes, after `after`: one that was due and couldn't go waits for a later arming. */
  private soonestWake(after = Number.NEGATIVE_INFINITY): number | undefined {
    let soonest: number | undefined
    for (const summary of this.records.listing())
      if (summary.wakeAt !== undefined && summary.wakeAt > after && (soonest === undefined || summary.wakeAt < soonest)) soonest = summary.wakeAt
    return soonest
  }

  /**
   * `harness`'s `account` has room again for `model` (undefined: the account's own limit, for every model): a reading
   * shows it, or a turn ran on it (`AccountCooldowns.onRoom`). Every message held on a rate limit in a conversation on
   * that account (its binding's pin, else the account it last launched on) goes now rather than at its reset, through
   * the one release its time would have made (`wakeDue`), so a second word of the same room sends nothing more. The
   * conversations read are only those holding something with a time. Returns those it sent.
   */
  roomBack(harness: string, account: string, model: string | undefined, now = Date.now()): string[] {
    const woken: string[] = []
    for (const summary of this.records.listing()) {
      if (summary.wakeAt === undefined || summary.wakeAt <= now || summary.session.harness !== harness) continue
      let resident: Resident | undefined
      try {
        resident = this.records.load(summary.session.id)
      } catch {
        continue
      }
      if (!resident || resident.closing) continue
      const binding = activeBinding(resident)
      const launched = resident.snapshot.session.executionContext?.account
      const on = binding?.provider === harness ? binding.account ?? (launched?.kind === "configured" ? launched.name : undefined) : undefined
      if (on !== account || (model !== undefined && !scopeCovers(model, resident.snapshot.session.settings?.model))) continue
      // Never sooner than a time the person chose from the limit card (`RequestRetry.chosen`).
      const goesAt = (retry: NonNullable<LiveRequest["retry"]>) => Math.max(now, retry.chosen ?? now)
      const due = resident.snapshot.requests.filter((request) => request.status === "held" && request.pause !== "stop" && request.retry?.cause === "rate-limited" && goesAt(request.retry) < request.retry.at)
      if (!due.length) continue
      const ids = new Set(due.map((request) => request.id))
      const previous = resident.snapshot
      try {
        resident.snapshot = { ...previous, requests: previous.requests.map((request) => ids.has(request.id) && request.retry ? { ...request, retry: { ...request.retry, at: goesAt(request.retry) } } : request) }
        this.flush(resident)
      } catch (error) {
        resident.snapshot = previous
        hostWarn("live", "an account's room came back, and a held message's time couldn't be moved; it goes at its reset", { conversation: summary.session.id, error: errorMessage({ error }) })
        continue
      }
      woken.push(summary.session.id)
    }
    if (woken.length) {
      hostLog("live", "an account's limit has room again; what waited on it goes now", { harness, conversations: woken.length })
      this.wakeDue(now)
    }
    return woken
  }

  /**
   * The person's choice of when what a limit holds in `id` goes, from the limit card's Wait menu (`retimed`): every
   * message there held on a rate limit (or only `requests`), not a Stop's. Kept in the journal, so a restart keeps it; a
   * later choice replaces an earlier one, and the same one again changes nothing. The ids it retimed.
   */
  retimeLimitWait(id: string, until: { kind: "reset" } | { kind: "at"; at: number }, requests?: ReadonlySet<string>, now = Date.now()): string[] {
    const resident = this.records.load(id)
    if (!resident || resident.closing) return []
    const previous = resident.snapshot
    const changed = new Map<string, LiveRequest>()
    for (const request of previous.requests) {
      if (request.status !== "held" || request.pause === "stop" || request.retry?.cause !== "rate-limited" || (requests && !requests.has(request.id))) continue
      const retry = retimed(request.retry, until, now)
      if (retry.at !== request.retry.at || retry.chosen !== request.retry.chosen) changed.set(request.id, { ...request, retry })
    }
    const matched = previous.requests.filter((request) => request.status === "held" && request.pause !== "stop" && request.retry?.cause === "rate-limited" && (!requests || requests.has(request.id))).map((request) => request.id)
    if (!changed.size) return matched
    resident.snapshot = { ...previous, requests: previous.requests.map((request) => changed.get(request.id) ?? request) }
    try {
      this.flush(resident)
    } catch (error) {
      resident.snapshot = previous
      throw error
    }
    hostLog("live", "the person chose when a limit's wait goes", { conversation: id, requests: changed.size, ...(until.kind === "at" ? { at: new Date(until.at).toISOString() } : { at: "reset" }) })
    return matched
  }

  /** Remake worktree, for messages waiting on a Thread worktree that's gone (`LiveFolderHolds.remake`). */
  folderRemake(id: string): Promise<FolderRecovery> {
    return this.folderHolds.remake(id)
  }

  /** Choose folder, for messages waiting on a folder that moved: `folder` is where it is now (`LiveFolderHolds.choose`). */
  folderChoose(id: string, folder: string): Promise<FolderRecovery> {
    return this.folderHolds.choose(id, folder)
  }

  /**
   * As a host starts: what waited to go again on the last host's own reading of a session (`readsAgainAtOnce`: who
   * held it, whether it reopened as saved, whether its start answered) goes at once instead of at the time that host
   * gave it. The process that held it went with that host, and a newer build may read it otherwise. A usage limit's
   * reset, a network's or a provider's wait, and a time the person chose keep theirs. The conversations read are only
   * those holding something with a later time; each is read in a slice at a time. Returns those it moved.
   */
  async readAgainAfterRestart(now = Date.now()): Promise<string[]> {
    const moved: string[] = []
    let listing: LiveSummary[]
    try {
      listing = this.records.listing()
    } catch (error) {
      hostWarn("live", "a restart couldn't list held messages to read again; they go at their times", { error: errorMessage({ error }) })
      return moved
    }
    for (const summary of listing) {
      if (summary.wakeAt === undefined || summary.wakeAt <= now || this.records.stopping()) continue
      const resident = await this.records.loadSliced(summary.session.id).catch(() => undefined)
      if (!resident || resident.closing) continue
      const sooner = (retry: RequestRetry | undefined) => retry && retry.at > now && retry.chosen === undefined && readsAgainAtOnce(retry.cause) ? { ...retry, at: now } : undefined
      const requests = resident.snapshot.requests.map((request) => {
        const retry = request.status === "held" && request.pause !== "stop" ? sooner(request.retry) : undefined
        return retry ? { ...request, retry } : request
      })
      const transfer = this.transfers.pending(resident)
      const transferRetry = sooner(transfer?.retry)
      if (requests.every((request, index) => request === resident.snapshot.requests[index]) && !transferRetry) continue
      const previous = resident.snapshot
      resident.snapshot = { ...previous, requests }
      if (transfer && transferRetry) resident.snapshot = withTransfer(resident.snapshot, { ...transfer, retry: transferRetry })
      try {
        this.flush(resident)
      } catch (error) {
        resident.snapshot = previous
        hostWarn("live", "a restart couldn't bring a held message forward; it goes at its time", { conversation: summary.session.id, error: errorMessage({ error }) })
        continue
      }
      moved.push(summary.session.id)
    }
    if (moved.length) {
      hostLog("live", "a restart reads again at once what waited on the last host's reading of a session", { conversations: moved.length })
      this.wakeDue()
    }
    return moved
  }

  /**
   * Releases every held request whose time has come, in conversations loaded
   * or not; run by the host's `held-wakes` job. A released request goes as a
   * Resume would: queued, and the session reopened when its process went.
   */
  wakeDue(now = Date.now()): string[] {
    const due = this.records.listing().filter((summary) => summary.wakeAt !== undefined && summary.wakeAt <= now).map((summary) => summary.session.id)
    let failed = false
    try {
      // One conversation's failure (its journal unwritable) is its own: the rest go, and it's tried again.
      for (const id of due) if (!this.wakeOne(id, now)) failed = true
    } finally {
      const next = this.soonestWake(now)
      const again = failed ? Date.now() + (this.dependencies.saveAgainMs ?? SAVE_AGAIN_MS) : undefined
      this.armWakes(next === undefined ? again : again === undefined ? next : Math.min(next, again))
      // A verified sign-in may be waiting only for a Fin's execution place; Agents drains through this same wake.
      this.recoverSignedIn()
    }
    return due
  }

  /** Sends what of `id` was due at `now`; false when its journal couldn't take the release, which then waits to be tried again. */
  private wakeOne(id: string, now: number): boolean {
    let resident: Resident | undefined
    try {
      resident = this.records.load(id)
    } catch (error) {
      hostWarn("live", "a held message's time came, and its conversation couldn't be read", { conversation: id, error: errorMessage({ error }) })
      return false
    }
    // A session Mako's exit closed reopens for what was due, as for a new message (`release`); one the person closed
    // holds nothing with a time (`close`).
    if (!resident || resident.closing) return true
    // A retry goes again keeping its count, so a failure after it waits longer (`nextRetry`).
    // A turn a usage limit cut gave up its place, so it takes one again to go on (`Agents.mayWake`): with no room it waits.
    const ready = resident.snapshot.requests.filter((request) => {
      const hold = holdOf(request)
      const at = hold && holdDue(hold)
      return at !== undefined && at <= now && (!limitCut(request) || this.dependencies.agents?.()?.mayWake?.(id) !== false)
    })
    const previous = resident.snapshot
    try {
      // A reconnect waiting to go again goes at its time too: its gate opens now (`LiveTransfers.start`).
      const transfer = this.transfers.pending(resident)
      const transferDue = Boolean(transfer?.retry && transfer.retry.at <= now)
      if (transfer?.retry && transferDue) this.transfers.save(resident, { ...transfer, retry: { ...transfer.retry, at: Math.min(transfer.retry.at, Date.now()) } })
      const recovery = conversationControl(resident).compactionRecovery
      if (recovery?.state.kind === "reconcile" && recovery.state.at <= now) this.compactions.resume(resident)
      if (!ready.length) {
        if (transferDue) this.release(resident)
        return true
      }
      const ids = new Set(ready.map((request) => request.id))
      const session = resident.snapshot.session
      resident.snapshot = {
        ...resident.snapshot,
        session: session.status === "failed" ? { ...session, status: "ready", error: undefined } : session,
        requests: resident.snapshot.requests.map((request) => ids.has(request.id) ? released(request) : request),
      }
      this.flush(resident)
    } catch (error) {
      // Nothing goes that isn't written: the release is undone, storage recovery runs, and the timer tries it again.
      resident.snapshot = previous
      this.storageFailed(resident, { error })
      return false
    }
    // A usage limit waited out leaves one line saying so, once, however many messages its reset sends.
    const waited = ready.map((request) => limitReset(request, previous.requests)).find((reset) => reset !== undefined)
    if (waited) {
      // A reset that came early (`roomBack`) is said at the time it came, as its room did.
      const early = waited.until > now
      const words = waitedWords(early ? now : waited.until, waited.since)
      this.recordNote(id, words.label, early ? "the account had room again before its reset" : words.detail)
    }
    for (const request of ready) {
      const hold = holdOf(request)
      hostLog("live", "a held message's time came", {
        conversation: id, request: request.id,
        hold: hold?.kind === "retry" ? "provider-retry" : hold?.kind === "resting" ? "resting-digest"
          : hold?.kind === "until" ? hold.wake.after === DIGEST_WAITS ? "digest" : "scheduled" : hold?.kind ?? "unknown",
        ...(hold?.kind === "retry" && { cause: hold.retry.cause, attempt: hold.retry.attempt }),
      })
    }
    try {
      this.release(resident)
    } catch (error) {
      hostWarn("live", "a held message's time came, and its session couldn't reopen", { conversation: id, error: errorMessage({ error }) })
    }
    return true
  }

  /** Record a new request in the journal and start it when the session is free. */
  private admit(resident: Resident, request: LiveRequest): LiveRequest {
    const sources = request.attachments
    request.attachments = this.assets.retainPrompt(sources, request.id)
    bindAttachments(request, sources)
    const previousSnapshot = resident.snapshot
    this.models.admit(resident, request)
    const control = request.continues?.auto || request.preserveQuestions ? conversationControl(resident) : retireQuestionsForInput(conversationControl(resident), request.id)
    // A fork's first request is the version of the prompt it was made before: kept with its ancestry, and indexed.
    const ancestry = control.ancestry
    const first = ancestry && ancestry.firstRequest === undefined && !request.continues?.auto && !resident.snapshot.requests.length ? { ...ancestry, firstRequest: request.id } : undefined
    resident.snapshot = {
      ...resident.snapshot,
      control: first ? { ...control, ancestry: first } : control,
      requests: admittedInPlace(resident.snapshot.requests, request),
    }
    // Rejected acceptance must never become a later executable request.
    try {
      this.flush(resident)
    } catch (error) {
      resident.snapshot = previousSnapshot
      throw error
    }
    if (first) {
      const indexed = this.records.forks.get(resident.snapshot.session.id)
      if (indexed) indexed.firstRequest = request.id
    }
    if (liveStages.heard) liveStages.publish({ stage: "admitted", conversation: resident.snapshot.session.id, request: request.id })
    this.dispatch.drain(resident)
    return request
  }

  authorizeAgent(id: string, bindingId: string): void {
    const resident = this.records.require(id)
    if (
      conversationControl(resident).activeBindingId !== bindingId ||
      !resident.driver ||
      resident.snapshot.session.status !== "running"
    )
      throw new Error(
        "This provider no longer owns an active turn in this conversation"
      )
  }

  async mergeFork(id: string, mergeId: string): Promise<LiveSnapshot> {
    await this.historyReady(id)
    return this.forks.merge(id, mergeId)
  }

  /** `cwd` places the fork's Session in another folder: a worktree the host made for it. Callers wait for `historyReady` first. */
  fork(id: string, input: ForkInput, cwd?: string): LiveSnapshot {
    return this.forks.fork(id, input, cwd)
  }

  /**
   * Once the history the journal names by source is read (`LiveSources.readBase`);
   * what reads the history whole or tells its harness something waits for it.
   */
  async historyReady(id: string): Promise<void> {
    const resident = this.records.has(id) ? this.records.load(id) : await this.records.loadSliced(id)
    if (resident) await this.sources.readBase(resident)
  }

  /** `snapshot` once its history is read. */
  async historySnapshot(id: string): Promise<LiveSnapshot | null> {
    await this.historyReady(id)
    return this.snapshot(id)
  }

  /** Tell every window what a Thread's tabs are now, after a Session joined it. */
  announceGroup(thread: string): void {
    this.threads.announceGroup(thread)
  }

  async previewRewind(
    id: string,
    requestId: string,
    position: "before" | "after" = "after"
  ) {
    if (this.actions.blocks(this.records.require(id)))
      throw new Error("Resolve the pending provider action before rewinding")
    await this.historyReady(id)
    return this.checkpoints.preview(id, requestId, position)
  }

  /** A turn's files, from its request's record (or, for a turn from before it, its checkpoints): any turn, loaded or not. */
  turnChanges(id: string, requestId: string, workspace?: string) {
    return this.turnReview.files(id, requestId, workspace)
  }

  turnDiff(id: string, requestId: string, path: string, options?: { only?: boolean }) {
    return this.turnReview.diff(id, requestId, path, options)
  }

  /** A turn's diff of one file as stretches, bounded, with its writers when another writer shares a change. */
  turnHunks(id: string, requestId: string, path: string, options?: { context?: number }) {
    return this.turnReview.hunks(id, requestId, path, options)
  }

  /** Who wrote each changed line of a turn's diff of one file. */
  turnWriters(id: string, requestId: string, path: string) {
    return this.turnReview.writers(id, requestId, path)
  }

  turnUndoPreview(id: string, scope: TurnUndoScope) {
    return this.turnReview.undoPreview(id, scope)
  }

  turnUndo(id: string, scope: TurnUndoScope, token: string) {
    this.admission.assert()
    return this.turnReview.undo(id, scope, token)
  }

  /** At start: undos a host died in the middle of are finished or put back. */
  resumeUndos() {
    return this.turnReview.resume()
  }

  async rewind(id: string, input: RewindInput) {
    this.admission.assert()
    if (this.actions.blocks(this.records.require(id)))
      throw new Error("Resolve the pending provider action before rewinding")
    await this.historyReady(id)
    return this.checkpoints.rewind(id, input)
  }

  /** A provider action. A steer the person sends lands at once (`SteerSender`); an agent's goes as its harness takes it. */
  act(id: string, input: LiveActionInput, sender: SteerSender = "person") {
    this.admission.assert()
    return this.actions.submit(id, input, sender)
  }

  acknowledgeAction(id: string, actionId: string): Promise<void> {
    return this.actions.acknowledge(id, actionId)
  }

  /**
   * The versions of each of `id`'s prompts that has more than one (`PromptVersions`), by request. A fork made from just
   * before a prompt (a rewind to `before-run`) holds that prompt's next version as its first request, and a fork of
   * that fork from just before its first request the next again: so a prompt's versions are a tree, rooted where the
   * chain of such forks starts, read whole and ordered by when each was made. Read from the fork index alone, so a
   * version whose conversation isn't loaded still counts.
   */
  promptVersions(id: string): PromptVersionsByRequest {
    const requests = this.records.get(id)?.snapshot.requests
    const forks = this.records.forks
    if (!requests?.length || !forks.size) return {}
    const beforeRun = (point: string) => {
      const parsed = BeforeRunSchema.safeParse((() => { try { return JSON.parse(point) } catch { return undefined } })())
      return parsed.success ? parsed.data.requestId : undefined
    }
    // A fork made before this build kept no first request: the one on screen still says its own.
    const firstOf = (conversation: string) => forks.get(conversation)?.firstRequest ?? this.records.get(conversation)?.snapshot.requests[0]?.id
    // Decode each fork point once for both directions, however many later prompts its Thread holds.
    const parentOf = new Map<string, { conversation: string; requestId: string }>()
    const childrenOf = new Map<string, string[]>()
    const edited = new Set<string>()
    for (const [child, fork] of forks) {
      const at = beforeRun(fork.point)
      if (!at) continue
      const key = `${fork.parentId}\0${at}`
      parentOf.set(child, { conversation: fork.parentId, requestId: at })
      if (fork.parentId === id) edited.add(at)
      const children = childrenOf.get(key)
      if (children) children.push(child)
      else childrenOf.set(key, [child])
    }
    // Only an edited prompt or this fork's first request can have another version.
    const first = parentOf.has(id) && firstOf(id)
    if (first) edited.add(first)
    if (!edited.size) return {}
    const versionsOf = (conversation: string, requestId: string): PromptVersions | undefined => {
      // Up to where the chain starts: while this is a before-run fork's first request, its parent's prompt came first.
      let root = { conversation, requestId }
      for (let hops = 0; hops < 64; hops++) {
        const parent = parentOf.get(root.conversation)
        if (!parent || firstOf(root.conversation) !== root.requestId) break
        root = parent
      }
      // Down the tree: each version's forks from just before its prompt, each holding the next.
      const found = new Set<string>()
      const walk = (node: { conversation: string; requestId: string }) => {
        for (const child of childrenOf.get(`${node.conversation}\0${node.requestId}`) ?? []) {
          if (found.has(child)) continue
          found.add(child)
          const next = firstOf(child)
          if (next) walk({ conversation: child, requestId: next })
        }
      }
      walk(root)
      if (!found.size) return undefined
      const edits = [...found].sort((left, right) => (forks.get(left)?.createdAt ?? 0) - (forks.get(right)?.createdAt ?? 0))
      const conversations = [root.conversation, ...edits]
      return { conversations, at: Math.max(0, conversations.indexOf(conversation)) }
    }
    const answers: PromptVersionsByRequest = {}
    for (const request of requests) {
      if (!edited.has(request.id)) continue
      const versions = versionsOf(id, request.id)
      if (versions) answers[request.id] = versions
    }
    return answers
  }

  /** A journal restored from the account's backup, listed now (`LiveRecords.adopt`) so it reads as any saved one. */
  adoptRestored(id: string): void {
    const facts = this.records.adopt(id)
    if (facts) this.threads.registerJournals([facts])
  }

  /** Saved conversations this host couldn't open as it started; their journals are kept. */
  unopened(): readonly UnopenedConversation[] {
    return this.records.unopened
  }

  recoverRewinds() {
    return this.checkpoints.recover()
  }

  transfer(id: string, input: TransferInput, actor?: Actor, continues?: TurnContinuation, preserveQuestions?: true): LiveSnapshot {
    this.admission.assert()
    const resident = this.records.require(id)
    if (resident.rewinding)
      throw new Error(
        "Wait for the workspace rewind to finish before switching providers"
      )
    this.moves.assertStarts(resident)
    return this.transfers.accept(id, input, this.threads.actor(actor), continues, undefined, preserveQuestions)
  }

  /**
   * A hibernated session whose record its harness keeps closed, or has no record of, goes on where a resend to it would:
   * its own reconnect transfer, on its harness and account, with its record weighed again there (`reconnects`): closed or
   * lost goes on as a new session with the whole conversation, and one that never ran a turn starts in its own binding.
   * Its queue goes as it stands, `first` carrying the transcript, every row keeping its ID. Undefined when it's no longer
   * decided (a Stop since, another binding, the row gone). Before, the wake failed the message ("Send the message
   * again"), and the resend went this way anyway.
   */
  reconnectQueued(id: string, first: string, stillDecided: () => boolean): LiveSnapshot | undefined {
    this.admission.assert()
    const resident = this.records.require(id)
    if (resident.rewinding) return undefined
    this.moves.assertStarts(resident)
    const wanted = () => !resident.snapshot.requests.some((request) => request.status === "held" && request.pause === "stop") && stillDecided()
    if (!wanted()) return undefined
    const binding = activeBinding(resident)
    // A new session runs on what the conversation ran on: the first message's model, else the session's, and its mode.
    const tuning = resident.snapshot.requests.find((request) => request.id === first)?.tuning ?? resident.snapshot.session.settings ?? binding?.tuning
    const modeId = resident.snapshot.session.currentMode ?? binding?.modeId
    return this.transfers.accept(id, {
      id: randomUUID(),
      provider: binding?.provider ?? resident.snapshot.session.harness,
      text: "",
      attachments: [],
      ...(binding?.account && { account: binding.account }),
      ...(tuning && { tuning }),
      ...(modeId && { modeId }),
    }, this.threads.actor(), undefined, { wanted, first, reconnects: true })
  }

  /**
   * A message its harness refused because the model API rejected the session's saved history (`transcript-rejected`),
   * or because the harness no longer has the session (`session-lost`), goes again in a new native session on the same
   * harness and account, handed the whole conversation: the person's "Continue with history", or Mako's own once after
   * a switch to another account resumed a session the provider won't take under it (`docs/multiple-accounts.md`, the
   * switch rule), and once for a lost session, which nothing else gets past. The message goes as a copy that continues
   * the refused one, first in its queue; the transcript says it once. Asked again, nothing more: undefined when
   * there's no such failure, or a switch is already pending.
   */
  continueWithHistory(id: string, requestId: string, actor?: Actor, note?: { label: string; detail: string }): LiveSnapshot | undefined {
    this.admission.assert()
    const resident = this.records.require(id)
    if (resident.rewinding) return undefined
    this.moves.assertStarts(resident)
    const failed = resident.snapshot.requests.find((request) => request.id === requestId)
    const copy = namedUuid(`with-history:${requestId}`)
    if (resident.snapshot.requests.some((request) => request.id === copy)) return resident.snapshot
    if (!failed || failed.status !== "failed" || !goesOnWithHistory(failed.failure) || this.transfers.pending(resident)) return undefined
    const binding = activeBinding(resident)
    const provider = binding?.provider ?? resident.snapshot.session.harness
    const request = LiveRequestSchema.parse({
      actor: failed.actor,
      id: copy,
      createdAt: Date.now(),
      text: failed.text,
      ...(failed.displayText !== undefined && { displayText: failed.displayText }),
      attachments: failed.attachments,
      tuning: failed.tuning,
      notification: failed.notification,
      preserveQuestions: failed.preserveQuestions,
      status: "queued",
      continues: { requestId, reason: failed.interruption?.reason ?? "connection-lost", auto: false },
    })
    request.inputDigest = promptFingerprint(request.text, request.attachments, request.tuning)
    const previous = resident.snapshot
    resident.snapshot = { ...previous, requests: [...previous.requests, request] }
    try {
      this.flush(resident)
    } catch (error) {
      resident.snapshot = previous
      throw error
    }
    const tuning = failed.tuning ?? resident.snapshot.session.settings ?? binding?.tuning
    const modeId = resident.snapshot.session.currentMode ?? binding?.modeId
    // A quiet switch to the harness it's on starts a session of its own, the conversation handed over (`anew`).
    const moved = this.transfers.accept(id, {
      id: namedUuid(`with-history-switch:${requestId}`),
      provider,
      text: "",
      attachments: [],
      ...(binding?.account && { account: binding.account }),
      ...(tuning && { tuning }),
      ...(modeId && { modeId }),
    }, this.threads.actor(actor), undefined, { wanted: () => resident.snapshot.requests.some((each) => each.id === copy && each.status === "queued"), first: copy })
    if (note) this.recordNote(id, note.label, note.detail)
    hostLog("transfer", "a refused history goes on in a new session with the conversation", { conversation: id, harness: provider, request: requestId })
    return moved
  }

  /**
   * The admission of `continueOn`'s move: the Thread goes to `to` with its queue as it stands, and every waiting message
   * stays a row and goes there once it lands (`arriving`). On another harness, or another account where the session
   * can't go, that's a quiet switch: nothing is sent, and the transcript goes with whichever row goes first. `stays`: the
   * session goes on where it is, so it lands now, its binding pinned to the account; the next send takes it there.
   * Undefined when it's no longer decided: `wanted` is read here, and again with nothing awaited before a switch commits.
   */
  moveOn(id: string, move: ThreadMove, stays: boolean, actor?: Actor, stillDecided?: () => boolean): LiveSnapshot | undefined {
    this.admission.assert()
    const resident = this.records.require(id)
    if (resident.rewinding)
      throw new Error("Wait for the workspace rewind to finish before moving this Thread")
    this.moves.assertStarts(resident)
    const wanted = () => !(move.unlessStopped && resident.snapshot.requests.some((request) => request.status === "held" && request.pause === "stop")) && (stillDecided?.() ?? true)
    if (!wanted()) return undefined
    const { to } = move
    if (!stays && move.recoverSignIn && signInPause(resident.snapshot.requests)?.cut) return undefined
    if (!stays) return this.transfers.accept(id, { id: move.id, provider: to.harness, text: "", attachments: [], ...(to.tuning && { tuning: to.tuning }), ...(to.modeId && { modeId: to.modeId }), ...(to.account && { account: to.account }) }, this.threads.actor(actor), undefined, { wanted, approvedLogin: to.approvedLogin, ...(move.first !== undefined && { first: move.first }) })
    const previous = resident.snapshot
    const control = conversationControl(resident)
    // A move that names a model on the harness it's on retunes the session: its binding and settings take it, so a
    // reopening launches on it, and the next message that names none carries it into the process running now.
    const retune = to.tuning
    // A session re-pinned to another account remembers the one it ran on: if the provider refuses its history under the
    // new one, its message goes on once in a new session with the conversation (`continueWithHistory`).
    const pinned = (binding: ProviderBinding): ProviderBinding => binding.id !== control.activeBindingId ? binding
      : { ...binding, ...(to.account && { account: to.account, approvedLogin: to.approvedLogin }), ...(to.account && binding.nativeId && to.account !== (binding.account ?? binding.accountFrom) && { accountFrom: binding.account ?? "default" }), ...(retune && { tuning: retune }) }
    // Dispatch can retire the old process for proven-unsent input only once the sign-in failure is cleared.
    const held = to.account && signInPause(previous.requests)
    const recovering = held && held.hold.account !== to.account
    const pause = move.recoverSignIn && recovering && held
    const requests = pause ? releaseSignIn(previous.requests, this.accounts.signInContinuation(resident, pause, actor)) : previous.requests
    resident.snapshot = {
      ...previous,
      requests: arriving(requests, { harness: to.harness, account: to.account, tuning: to.tuning }, false, move.first),
      session: {
        ...previous.session,
        ...(recovering && previous.session.status === "failed" && { status: "ready" as const, error: undefined, failureEvidence: undefined }),
        ...(retune && { settings: retune }),
      },
      control: { ...control, bindings: to.account || retune ? control.bindings.map(pinned) : control.bindings },
    }
    try {
      this.flush(resident)
    } catch (error) {
      resident.snapshot = previous
      throw error
    }
    if (retune) {
      resident.retuned = retune
      hostLog("transfer", "a Thread is retuned on its harness", { conversation: id, harness: to.harness, model: retune.model ?? "" })
    }
    // Changing a pin alone must not reopen an idle session. A queued message still
    // starts it here, including one freed from a hold by arriving above.
    if (!to.account || nextQueued(resident.snapshot) || this.transfers.pending(resident) || compactionRecovering(control.compactionRecovery))
      this.release(resident)
    return resident.snapshot
  }

  /**
   * A pin from before the binding kept one (a Fin started on another account, kept on its edge alone) comes onto its
   * binding, so what a launch reads is the same. A binding with a pin of its own, or on another harness, keeps to it.
   */
  adoptPin(id: string, harness: string, account: string): void {
    const resident = this.records.load(id)
    const binding = resident && activeBinding(resident)
    if (!resident || binding?.provider !== harness || binding.account !== undefined) return
    const control = conversationControl(resident)
    const previous = resident.snapshot
    resident.snapshot = { ...previous, control: { ...control, bindings: control.bindings.map((each) => (each.id === binding.id ? { ...each, account } : each)) } }
    try {
      this.flush(resident)
    } catch (error) {
      resident.snapshot = previous
      throw error
    }
  }

  /** The account `id` is pinned to on `harness`, whatever is selected: a move's, on its binding, for a Fin and an Apex alike. */
  pinnedAccount(id: string, harness: string, purpose?: "move"): string | undefined {
    const pin = this.records.pinnedAccount(id, harness)
    if (pin === null && purpose === "move")
      throw new Error("Mako can’t verify this tab’s account. Reconnect the tab and check its account before moving.")
    return pin ?? undefined
  }

  /** An explicit export keeps the full bundle, including child transcripts. */
  async transcriptBundle(id: string): Promise<{ file: string } | null> {
    const snapshot = await this.historySnapshot(id)
    if (!snapshot) return null
    return prepareLiveContext({ snapshot, root: join(this.dependencies.root, "context"), fromBlock: 0, includesBase: true, bundles: this.bundles })
  }

  /** Once the switch `transferId` has gone or can't go (`LiveTransfers.settled`). */
  switchSettled(transferId: string): Promise<ContextTransfer> {
    return this.transfers.settled(transferId)
  }

  /** Each conversation's native file as the catalog lists it now, or (`only`) those bound to one session's alone. */
  discoverNativePaths(only?: { harness: string; nativeId: string }): void {
    this.sources.discoverNativePaths(only)
  }

  editQueued(id: string, input: QueuedPromptEdit, attachmentKey?: string): LiveSnapshot {
    const command = QueuedPromptEditSchema.parse(input)
    const resident = this.records.require(id)
    const request = resident.snapshot.requests.find(
      (item) => item.id === command.requestId
    )
    if (!request) throw new Error("This queued message is no longer available.")
    if (command.change.kind === "remove" && request.status === "canceled")
      return resident.snapshot
    if (request.status !== "queued" && request.status !== "held")
      throw new Error(
        "This message has already started. Your queued edit was not applied."
      )
    if (request.text !== command.expectedText) {
      if (
        command.change.kind === "edit" &&
        request.text === command.change.text
      )
        return resident.snapshot
      throw new Error(
        "This queued message changed. Review its latest text before editing."
      )
    }
    if (
      command.change.kind === "edit" &&
      !command.change.text.trim() &&
      !(command.change.attachments ?? request.attachments).length
    )
      throw new Error("A message cannot be empty.")
    let next: LiveRequest
    switch (command.change.kind) {
      case "remove":
        next = { ...request, status: "canceled", signIn: undefined, editing: undefined }
        break
      case "pause":
        next = { ...request, status: "held", wake: undefined, retry: undefined, editing: true }
        break
      // A message waiting on a sign-out keeps waiting; only the session's Resume releases it. One waiting to go again goes
      // once now keeping its count, as at its own time (`wakeOne`): a refusal then waits the next step, and Mako gives up
      // when it would have. Cleared, each press started the steps again from the first, and a person pressing Send now
      // twelve times in three seconds ran twelve wakes that each failed at once.
      case "resume":
        next = released(request)
        break
      // The person's "Wait": its next attempt moves to their time, never before a reset its limit named.
      // The person's "Wait" for a Thread's own wait: kept as their choice (`retimed`), so nothing sends it sooner, not
      // an early reset nor a refusal's next attempt; a time at the reset is the reset again, Mako's own.
      case "at": {
        const now = Date.now()
        if (request.retry) {
          const atReset = request.retry.until !== undefined && command.change.at <= request.retry.until + RESET_MARGIN_MS
          next = { ...request, status: "held", retry: retimed(request.retry, atReset ? { kind: "reset" } : { kind: "at", at: command.change.at }, now) }
        } else if (request.wake) next = { ...request, status: "held", wake: { ...request.wake, at: Math.max(command.change.at, now) } }
        else throw new Error("This message isn't waiting for a time.")
        break
      }
      // The person's words stand, and a Stop's hold with them: saving an edit isn't a resume.
      case "edit":
        next = {
          ...request,
          status: request.signIn || request.pause === "stop" ? "held" : "queued",
          wake: undefined,
          retry: undefined,
          editing: undefined,
          text: command.change.text,
          // The files the composer it was edited in carries now, kept here as a new message's are (`admit`).
          attachments: command.change.attachments ? this.assets.retainPrompt(command.change.attachments, attachmentKey) : request.attachments,
          displayText: undefined,
          nativeDelivery: undefined,
          nativePrompt: undefined,
        }
        bindAttachments(next, command.change.attachments)
        break
    }
    const previous = resident.snapshot
    resident.snapshot = {
      ...previous,
      requests: previous.requests.map((item) =>
        item.id === request.id ? next : item
      ),
    }
    // Send now on a message behind a reconnect waiting to go again goes for the reconnect too, keeping its count: its
    // time alone gated it (`LiveTransfers.start`), and the press reopened nothing until then.
    const transfer = command.change.kind === "resume" ? this.transfers.pending(resident) : undefined
    if (transfer?.retry && transfer.retry.at > Date.now()) resident.snapshot = withTransfer(resident.snapshot, { ...transfer, retry: { ...transfer.retry, at: Date.now() } })
    try {
      this.flush(resident)
    } catch (error) {
      resident.snapshot = previous
      throw error
    }
    if (command.change.kind !== "pause" && command.change.kind !== "at") this.release(resident)
    return resident.snapshot
  }

  /**
   * A message waiting here may go: sent now if the harness is connected, or once a sleeping conversation wakes. A
   * restart leaves its conversations asleep with their queues paused, and Resume, or the message asked for again, has
   * to wake it: draining alone found no harness and sent nothing. An update's exit closes them, and a closed one
   * opens again for the message as for a new one (`reopenClosed`): waking alone leaves a closed conversation shut.
   */
  private release(resident: Resident): void {
    if (resident.snapshot.session.status === "closed" && !resident.closing && !resident.driver && launched(activeBinding(resident)))
      this.reopenClosed(resident)
    if (compactionRecovering(conversationControl(resident).compactionRecovery)) { this.compactions.resume(resident); return }
    if (resident.hibernating || (!resident.driver && this.hibernation.reopens(resident))) void this.hibernation.wake(resident)
    // A conversation whose first start failed before any session existed starts again for what waited for it.
    else if (!resident.driver && !launched(activeBinding(resident)) && this.launches.relaunch(resident)) return
    else this.dispatch.drain(resident)
  }

  /**
   * Hands a conversation's work to another machine, here: its running turn stopped as `handed-off` (its waiting
   * messages held, to go with it) and any background work it left stopped. Answers the turn to continue where it
   * lands: the one it stopped, or, when only background work ran, the turn that left it running; with what of that
   * work it stopped, as the harness listed it, so the continuation can name it. Undefined when nothing was at work.
   * The Thread's move then waits for it to settle and continues it there (`continueTurn`).
   */
  async handOff(id: string): Promise<{ requestId: string; stopped: string[] } | undefined> {
    const resident = this.records.get(id)
    const active = this.activeRequest(id)
    const stopped = resident ? stoppedWork(resident.snapshot, active !== undefined) : []
    if (active) {
      await this.stopRequest(id, active, "handed-off", stopped)
      return { requestId: active, stopped }
    }
    if (!resident || !stopped.length) return undefined
    // The turn that left it running: the newest that ran, which the continuation follows on from.
    const left = [...resident.snapshot.requests].reverse().find((request) => request.status !== "canceled" && request.status !== "queued" && request.status !== "held")
    await this.cancel(id, "handed-off")
    return left ? { requestId: left.id, stopped } : undefined
  }

  conversationSettings(): ConversationSettings {
    return this.restarts.settings()
  }

  setConversationSettings(settings: ConversationSettings): ConversationSettings {
    return this.restarts.set(settings)
  }

  /** A committed continuation releases only the unchanged messages this exit paused, behind itself. */
  private restartContinued(id: string, requestId: string): void {
    const left = this.restarts.left().find((turn) => turn.conversationId === id && turn.requestId === requestId)
    const resident = this.records.get(id)
    const continuation = resident?.snapshot.requests.find((request) => request.continues?.requestId === requestId)
    const source = resident?.snapshot.requests.find((request) => request.id === requestId)
    if (!left || !resident || (!continuation && source?.status !== "completed") || this.dependencies.signInAllowed?.(id) === false) return
    if (source?.pause !== "stop" && (source?.status === "completed" || continuation?.status !== "canceled")) {
      const waiting = left.waiting ?? []
      const ids = new Set(resident.snapshot.requests.flatMap((request) => {
        const hold = holdOf(request)
        return hold?.kind === "paused" && hold.by === "mako" &&
          (request === continuation || waiting.some((row) => row.id === request.id && row.inputDigest === request.inputDigest)) ? [request.id] : []
      }))
      const previous = resident.snapshot
      const requests = previous.requests.map((request) => ids.has(request.id) ? released(request) : request)
      resident.snapshot = { ...previous, requests: continuation ? [...goingFirst(requests, continuation.id)] : requests }
      try { this.flush(resident) } catch (error) { resident.snapshot = previous; throw error }
    }
    this.restarts.handed(resident.snapshot)
  }

  private inTree(id: string): boolean {
    const threads = this.dependencies.threads
    const placement = threads?.journalPlacement(id)
    if (!threads || !placement) return false
    // A Fin closed as finished counts as before it closed: only a stop takes its Apex out of the tree.
    return threads.edges().of(placement.thread) !== undefined || threads.edges().children(placement.thread).some((edge) => !edgeStopped(edge))
  }

  private ordinaryCrashIds(): readonly string[] {
    return this.restarts.settings().continueAfterRestart
      ? this.records.unsettledIds().filter((id) => !this.inTree(id) && this.dependencies.signInAllowed?.(id) !== false) : []
  }

  /**
   * An uncertain crash is read before any replacement executor is opened. Transport acceptance is not completion. Who may
   * have the session open is the caller's `verdict`, read once for its own start: this once probed again beside it.
   */
  private async reconcileCut(resident: Resident, continues: TurnContinuation | undefined, verdict: () => Promise<ResumeVerdict | undefined>): Promise<boolean> {
    if (!continues?.auto || continues.reason !== "host-crashed") return true
    const id = resident.snapshot.session.id
    const source = resident.snapshot.requests.find((request) => request.id === continues.requestId)
    if (!source || source.pause === "stop" || source.status === "completed" || source.status === "canceled") return false
    const binding = activeBinding(resident)
    const run = source.nativeRun
    const driver = binding && this.dependencies.driver(binding.provider)
    if (!binding?.nativeId || !binding.path || (run && run.bindingId !== binding.id) || driver?.resume.kind !== "native")
      throw new NativeVerificationPendingError("The saved native context could not be verified. No continuation was sent.")
    const generation = resident.generation
    const stopped = this.stopMark(id)
    const owned = () => this.records.get(id) === resident && resident.generation === generation &&
      this.stopMark(id) === stopped && !resident.closing && !this.admission.closed &&
      (this.restarts.settings().continueAfterRestart || this.inTree(id) || answersAnotherThread(this.dependencies.threads, id, resident.snapshot.requests, source.id)) &&
      sameNativeSession(activeBinding(resident), binding) && this.moves.executes(resident) &&
      this.dependencies.signInAllowed?.(id) !== false &&
      resident.snapshot.requests.some((request) => request.id === source.id && request.pause !== "stop" &&
        (request.status === "uncertain" || request.status === "interrupted") && request.nativeRun?.runId === run?.runId && (!request.nativeRun || request.nativeRun.bindingId === binding.id))
    if (!owned()) return false
    const read = await verdict()
    if (!owned()) return false
    // A record its harness keeps closed, or no longer has, goes on in a new session handed the conversation: the caller's
    // own reading of the same verdict decides that, and the cut turn is never replayed there.
    if (read?.kind === "closed" || (read?.kind === "unavailable" && read.lost === true)) return true
    if (!read || !resumable(read, "moved")) throw reconnectError(read)
    const outcome = run && driver.resume.readTurn ? await driver.resume.readTurn({ binding, runId: run.runId })
      : { kind: "unknown" as const, reason: "The native source was read, but this dispatch has no exact retained native turn correspondence." }
    if (!owned()) return false
    if (outcome.kind === "unavailable") throw new NativeVerificationPendingError(outcome.reason)
    if (outcome.kind === "unfinished" || outcome.kind === "unknown") return true
    const shown = await this.sources.refreshCompletedCut(id, source)
    if (!owned()) return false
    // A completion without a readable result must not leave an empty "done" conversation. The verified native
    // continuation can inspect that context and return its result; it still never replays the uncertain original.
    if (!shown) return true
    resident.snapshot = { ...resident.snapshot, session: { ...resident.snapshot.session, status: "ready", error: undefined }, requests: resident.snapshot.requests.map((request) =>
      request.id === source.id ? { ...request, status: "completed" as const, interruption: undefined, error: undefined, failure: undefined } : request) }
    this.flush(resident)
    hostLog("live", "native record confirmed a crashed turn finished; no continuation sent", { conversation: id, request: source.id, harness: binding.provider })
    return false
  }

  /**
   * Continues the turns the host before this one cut short as it quit,
   * restarted or updated, when the person chose so (`LiveRestarts`): each
   * is scheduled as a dropped connection's is (`LiveAutoContinue.schedule`),
   * reopening its session, so its footer says Mako is continuing it.
   */
  continueRestarted(only?: string): void {
    if (!only) for (const id of this.ordinaryCrashIds()) this.records.load(id)
    for (const { conversationId, requestId } of this.restarts.left()) {
      if (only && only !== conversationId) continue
      if (!only && this.dependencies.agents?.()?.deferRestart?.(conversationId, () => this.continueRestarted(conversationId))) continue
      try {
        const resident = this.records.load(conversationId)
        if (!resident) continue
        const source = resident.snapshot.requests.find((request) => request.id === requestId)
        if (source?.pause === "stop" || source?.status === "completed" || source?.status === "canceled") {
          if (source?.status === "completed") {
            this.restartContinued(conversationId, requestId)
            if (resident.snapshot.requests.some((request) => request.status === "queued")) this.release(resident)
          } else this.restarts.finish(conversationId, requestId)
          continue
        }
        if (resident.snapshot.requests.some((request) => request.continues?.requestId === requestId)) {
          // Its admission was written before the last host could release the exact exit-paused queue.
          this.restartContinued(conversationId, requestId)
          if (resident.snapshot.requests.some((request) => request.status === "queued")) this.release(resident)
          continue
        }
        if (resident.snapshot.control?.transfers.some((transfer) => transfer.continues?.requestId === requestId)) continue
        this.autoContinue.schedule(resident, requestId, true)
        if (resident.autoContinue) this.flush(resident)
      } catch (error) {
        hostWarn("live", "a turn Mako's exit cut short wasn't continued; it waits for Continue turn", { conversation: conversationId, error: errorMessage({ error }) })
      }
    }
  }

  /**
   * `continueRestarted`, each conversation read in first a slice at a time
   * (`readIn`): what a host starting calls. A host that stops meanwhile
   * continues nothing and leaves the turns where they were, for the next.
   */
  async continueRestartedInSlices(): Promise<void> {
    if (await this.readIn([...new Set([...this.restarts.left().map((turn) => turn.conversationId), ...this.ordinaryCrashIds()])], "read in turns a restart cut short")) this.continueRestarted()
  }

  /**
   * Reads conversations in from their journals a slice at a time, one after
   * another (`LiveRecords.loadSliced`), for work that then reads them at
   * once: read whole as a host started, a day of Fins' journals held its loop
   * for 4.8 s. Other work runs between two journals too: a read that ends
   * within its slice resolves without letting it, and ten small journals
   * read back to back held the loop as long as reading them at once. One
   * that can't be read is left to the read that follows, which fails as it
   * would have. False when the host began to stop before all were read: it
   * ends at its next step, and what was to follow doesn't.
   */
  async readIn(ids: Iterable<string>, label = "read conversations in for their work"): Promise<boolean> {
    const work = this.dependencies.work
    const read = async () => {
      for (const id of ids) {
        if (this.records.stopping()) return false
        // A window reading a conversation goes first: a host starting read 45 Fins in while 16 windows opened, and
        // each window's journal and newest page waited behind them. Waited on only so long (`WINDOWS_FIRST_MS`).
        await this.sources.windowsDone()
        await this.records.loadSliced(id).catch(() => undefined)
        await new Promise((resolve) => setImmediate(resolve))
      }
      return !this.records.stopping()
    }
    // Named, so the conversations it reads in are counted to it and a bulk of them says who (`LiveRecords.noteLoad`).
    return work?.run ? work.run(label, read) : read()
  }

  /** Whether `id` is switching provider or reopening its session (`transfer`): a message waits for it to settle. */
  switching(id: string): boolean {
    const resident = this.records.load(id)
    return resident ? Boolean(this.transfers.pending(resident)) : false
  }

  /** Whether `id` holds work for a sign-in, without reading its journal in when it's on disk. */
  leftSignInHold(id: string): boolean {
    return this.records.leftSignInHold(id)
  }

  /** Whether `id`'s last request that ran was cut short (`cutLast`), without reading its journal in when it's on disk. */
  turnCut(id: string): boolean {
    return this.records.turnCut(id)
  }

  /** When `id` last took up work or was sent some that waits (`workTakenAt`), without reading its journal in when it's on disk. */
  tookWorkAt(id: string): number | undefined {
    return this.records.tookWorkAt(id)
  }

  /** The turn a Fin still needs help continuing, without opening its transcript. */
  strandedRequest(id: string): string | undefined {
    return this.records.strandedRequest(id)
  }

  /** Whether the host before this one left a message of `id` waiting, paused or running: an exit pauses them, a crash cuts the turn. */
  leftUnsettled(id: string): boolean {
    return this.records.leftUnsettled(id)
  }

  /** Continues a turn cut short, as Mako, now; see `LiveAutoContinue.continueNow`. `brief`: the Fin's brief it carries again. */
  continueTurn(id: string, input: { requestId: string; reason: InterruptionReason; continues: string; operations?: DeviceReceipt[]; stopped?: readonly string[]; stayed?: boolean; actor: Actor; brief?: string; since?: number }): LiveSnapshot {
    this.autoContinue.continueNow(id, input)
    return this.records.require(id).snapshot
  }

  /** The messages waiting here, queued or held, in order: what goes with a Thread that moves. */
  waitingPrompts(id: string): WaitingPrompt[] {
    const resident = this.records.load(id)
    return (resident?.snapshot.requests ?? [])
      .filter((request) => (request.status === "queued" || request.status === "held") && !request.continues)
      .map((request) => {
        const { id, text, attachments, tuning, displayText } = request
        const hold = holdOf(request)
        // Only a timer travels as a timer. A hold tied to this device needs an explicit Resume there.
        return { id, text, attachments, tuning, displayText, ...attachments.length && { assets: this.assets },
          ...hold && { hold: hold.kind === "until" ? hold.wake : hold.kind === "paused" && hold.by === "mako" ? "mako" as const : "stop" as const } }
      })
  }

  /**
   * The continue this Mac joins took its Session: Mako's own continuations of a turn here (a crash's, an exit's, a dropped
   * connection's, each `continues.auto`) go no further, since the cloud has that turn, or, its checkpoint from before it,
   * the person was told it doesn't go on by itself. Unsettled switches carrying one are retired with why, waiting ones
   * canceled, and a continuation still to be scheduled let go. The person's own messages are carried, not dropped.
   * How many it let go; asked again, none.
   */
  leaveContinuations(id: string): number {
    const resident = this.records.load(id)
    if (!resident) return 0
    const before = resident.snapshot
    this.autoContinue.decline(resident)
    const control = resident.snapshot.control
    const own = (continues: TurnContinuation | undefined) => continues?.auto === true
    const retired = (control?.transfers ?? []).filter((transfer) => (transfer.state.kind === "queued" || transfer.state.kind === "preparing") && own(transfer.continues))
    const waiting = resident.snapshot.requests.filter((request) => (request.status === "queued" || request.status === "held") && own(request.continues))
    if (!retired.length && !waiting.length && resident.snapshot === before) return 0
    const ids = new Set(waiting.map((request) => request.id))
    const gone = new Set(retired.map((transfer) => transfer.input.id))
    resident.snapshot = {
      ...resident.snapshot,
      requests: resident.snapshot.requests.map((request) => (ids.has(request.id) ? { ...request, status: "canceled" as const } : request)),
      ...control && { control: { ...control, transfers: control.transfers.map((transfer) => (gone.has(transfer.input.id) ? retiredMove(transfer, CONTINUED_RETIRED_MOVE) : transfer)) } },
    }
    this.flush(resident)
    for (const transfer of resident.snapshot.control?.transfers.filter((each) => gone.has(each.input.id)) ?? []) this.transfers.tell(transfer)
    hostLog("live", "the cloud took this Thread: Mako's own continuations of a turn here go no further", { conversation: id, retired: retired.length, canceled: waiting.length })
    return retired.length + waiting.length
  }

  /** Waiting messages sent on with their Thread, by id: they run there, never here. Asked again, it changes nothing. */
  carried(id: string, requestIds: readonly string[], to: "cloud"): void {
    const resident = this.records.load(id)
    if (!resident) return
    const ids = new Set(requestIds)
    if (!resident.snapshot.requests.some((request) => ids.has(request.id) && (request.status === "queued" || request.status === "held"))) return
    resident.snapshot = {
      ...resident.snapshot,
      requests: resident.snapshot.requests.map((request) =>
        ids.has(request.id) && (request.status === "queued" || request.status === "held")
          ? { ...request, status: "canceled", signIn: undefined, carried: { at: Date.now(), to } }
          : request
      ),
    }
    this.flush(resident)
  }

  clearQueue(id: string): LiveSnapshot {
    const resident = this.records.require(id)
    resident.snapshot = {
      ...resident.snapshot,
      requests: resident.snapshot.requests.map((request) =>
        request.status === "queued" || request.status === "held"
          ? {
              ...request,
              status: "canceled",
              signIn: undefined,
            }
          : request
      ),
    }
    this.flush(resident)
    return resident.snapshot
  }

  earlier(id: string): Promise<LiveSnapshot> {
    return this.sources.earlier(id)
  }

  bind(id: string, path: string): Promise<LiveSnapshot> {
    return this.sources.bind(id, path)
  }

  async permission(
    id: string,
    requestId: string,
    response: LivePermissionResponse
  ): Promise<void> {
    // An agent's ask through Mako's tools is answered on the path a harness's approval is (`agents_answer`, the person).
    if (this.asks.open(id).some(ask => ask.id === requestId)) return this.asks.answer(id, requestId, response)
    if (conversationControl(this.records.require(id)).questions?.some(question => question.id === requestId)) {
      await this.questions.answer(id, requestId, response)
      return
    }
    await this.approvals.respond(id, requestId, response)
  }

  activeRequest(id: string): string | null {
    const resident = this.records.get(id)
    if (!resident?.driver) return null
    return resident.snapshot.requests.find((request) => request.status === "dispatching" || (resident.opening && request.status === "queued"))?.id ?? null
  }

  /**
   * Stops the running request. `why`: who asked, as the host log says it (`stopProvider`) and the turn reads
   * (`STOPPED_FOR`): only the person's Stop settles as `stopped`. `handed-off`: Mako stops it to hand the Thread to
   * another machine, which continues it (`continueTurn`); its queued messages are held, to go with it, and the
   * interruption keeps the background work that stops with it (`stopped`).
   */
  stopRequest(id: string, requestId: string, why: ProviderStop = "person", stopped: string[] = []): Promise<boolean> {
    const previous = this.stops.get(id)
    if (previous?.requestId === requestId) return previous.result
    if (this.activeRequest(id) !== requestId) return Promise.resolve(false)
    const resident = this.records.require(id)
    const snapshot = resident.snapshot
    // stopHolds has already paused the queue for a person's Stop. Anything queued during the goal pause
    // came later and must go through. A direct stopRequest still pauses the queue itself.
    if (why !== "person" || !snapshot.requests.some(request => request.id === requestId && request.pause === "stop")) {
      const pause = why === "person" ? { pause: "stop" as const } : {}
      resident.snapshot = { ...snapshot, requests: snapshot.requests.map((request) => request.status === "queued" && request.id !== requestId ? { ...request, status: "held", ...pause } : request) }
      try { this.flush(resident) } catch (error) { resident.snapshot = snapshot; return Promise.reject(error) }
    }
    const opening = resident.opening
    // A turn Mako already stopped because it couldn't save it stays Mako's, whoever presses Stop after.
    if (resident.stopping !== requestId || resident.stoppingFor !== "not-saved") {
      resident.stopping = requestId
      resident.stoppingFor = STOPPED_FOR[why]
      resident.stoppingWork = stopped.length ? stopped : undefined
    }
    const result = this.cancelRequest(id, requestId, why).then(async () => { if (opening) await this.close(id); return true }).catch((error) => { this.stops.delete(id); throw error })
    this.stops.set(id, { requestId, result })
    return result
  }

  /**
   * Stops the running turn and sends this message as the next one, ahead of what was queued, which follows it in
   * order; with no turn running it goes as the next message, like any. Answers whether it stopped a turn.
   */
  interrupt(id: string, requestId: string, text: string, attachments: PromptAttachment[], actor?: Actor, grants?: string[], notification?: true): boolean {
    const running = this.activeRequest(id)
    this.submit(id, requestId, text, attachments, undefined, undefined, undefined, actor, { ...grants && { grants }, ...notification && { notification } })
    if (!running) return false
    this.stopFor(id, running, requestId, "person")
    return true
  }

  /**
   * The person's "interrupt and send" (`LiveActionInput.interrupt`): the running turn stops and the words go as the next
   * message, ahead of what was queued, and the stop reads as `steered`, so that message tells the agent what the
   * stopped turn left (`pendingInterruption`).
   */
  private steerByRestart(id: string, running: string, input: Extract<SteerInput, { kind: "steer" }>): SteerInput {
    const request = this.submit(id, input.id, input.text, input.attachments, undefined, undefined, input.displayText)
    this.stopFor(id, running, input.id, "steer")
    return { ...input, text: request.text, displayText: request.displayText, attachments: request.attachments }
  }

  /**
   * "Send now" on a queued message while a turn its harness started by itself runs (`HARNESS_TURN`) with no run to
   * steer: the message goes first in line, held or not, the moment the turn ends, by itself. Before, the window found no
   * Mako turn to steer and said the message stayed queued, in red, for the person to press again (2026-11-30, Claude
   * Code woken by a background command's end).
   */
  private steerHarnessTurn(id: string, queued: string): void {
    const resident = this.records.require(id)
    const requests = resident.snapshot.requests.map((request) => request.id === queued ? { ...request, status: "queued" as const, pause: undefined } : request)
    const own = requests.find((request) => request.id === queued)
    const rest = requests.filter((request) => request.id !== queued)
    const ahead = rest.findIndex((request) => request.status === "queued" || request.status === "held")
    resident.snapshot = { ...resident.snapshot, requests: own && ahead !== -1 ? [...rest.slice(0, ahead), own, ...rest.slice(ahead)] : requests }
    this.flush(resident)
  }

  /**
   * The message a stop was for goes once the stop settled. A Stop that had to end its harness's process (Claude Code's,
   * where its CLI couldn't end the turn and keep it) left nothing to send it to: its session opens again under its
   * native ID, as a message to a sleeping one does.
   */
  private sendAfterStop(id: string): void {
    const resident = this.records.get(id)
    if (!resident?.snapshot.requests.some((request) => request.status === "queued")) return
    if (!resident.driver && !resident.opening && this.hibernation.reopens(resident)) void this.hibernation.wake(resident)
    else this.dispatch.drain(resident)
  }

  /** Stops `running` and sends `requestId` next, ahead of what was queued, which follows it in order. */
  private stopFor(id: string, running: string, requestId: string, why: ProviderStop): void {
    const resident = this.records.require(id)
    const waiting = new Set(resident.snapshot.requests.filter((request) => request.status === "queued" && request.id !== requestId).map((request) => request.id))
    void this.stopRequest(id, running, why).then(
      () => this.sendAfterStop(id),
      (error) => hostWarn("live", "an interrupt couldn't stop the turn; its message waits for the turn's end", { conversation: id, why, error: errorMessage({ error }) }))
    // The stop held what was queued, as the person's Stop does; an interrupt sends it on, its own message first. That
    // order is kept in memory alone (the journal keeps requests as they came): it must hold only until this message
    // starts, and a host that restarts holds its queue anyway.
    const requests = resident.snapshot.requests.map((request) =>
      request.id === requestId || (waiting.has(request.id) && request.status === "held") ? { ...request, status: "queued" as const, pause: undefined } : request)
    const own = requests.find((request) => request.id === requestId)
    const rest = requests.filter((request) => request.id !== requestId)
    const ahead = rest.findIndex((request) => request.status === "queued" || request.status === "held")
    resident.snapshot = { ...resident.snapshot, requests: own && ahead !== -1 ? [...rest.slice(0, ahead), own, ...rest.slice(ahead)] : requests }
    this.flush(resident)
  }

  async cancelRequest(id: string, requestId: string, why: ProviderStop = "person"): Promise<void> {
    const resident = this.records.require(id)
    if (this.checkpoints.cancelBeforeDispatch(resident, requestId)) return
    const request = resident.snapshot.requests.find(
      (request) => request.id === requestId
    )
    if (request?.status === "dispatching") {
      await this.cancelDriver(resident, why)
      return
    }
    const pending = this.transfers.unsettled(resident, requestId)
    if (pending) {
      if (pending.state.kind === "preparing") resident.generation += 1
      this.transfers.save(resident, {
        ...pending,
        state: { kind: "failed", error: "The remote request was canceled" },
      })
    }
    if (request?.status === "queued" || (pending && request?.status === "held")) {
      resident.snapshot = {
        ...resident.snapshot,
        requests: resident.snapshot.requests.map((candidate) =>
          candidate.id === requestId
            ? {
                ...candidate,
                status: "interrupted",
                error: "The remote request was canceled",
              }
            : candidate
        ),
      }
      this.flush(resident)
    }
    this.dispatch.drain(resident)
  }

  /**
   * The driver's Stop, which ends the session's background work wherever
   * its `backgroundStop` says so. What ran in the background when Stop was
   * asked is then stopped, not lost: a process Stop closes can't report its
   * tasks' ends, and its disconnect alone would read as "status unavailable".
   */
  private async cancelDriver(resident: Resident, why: ProviderStop): Promise<void> {
    const binding = conversationControl(resident).activeBindingId
    const driver = resident.driver
    if (!driver) return
    const running = new Set((resident.snapshot.nativeAgents?.agents ?? [])
      .filter((agent) => agent.bindingId === binding && agent.background && isActiveNativeAgent(agent))
      .map((agent) => agent.nativeId))
    // A driver's Stop can address its entire session, even after awaiting a lease or lazy engine.
    // Keep new input queued until that call returns. A new message is never part of the earlier Stop.
    resident.cancelling = (resident.cancelling ?? 0) + 1
    try {
      await this.stopProvider(resident, why)
    } finally {
      resident.cancelling -= 1
      if (!resident.cancelling && !this.records.isReleased(resident)) {
        this.dispatch.drain(resident)
        this.idleChanged(resident.snapshot.session.id)
      }
    }
    if (driver.backgroundStop.kind !== "ends-on-stop" || !running.size || this.records.isReleased(resident)) return
    const roster = resident.snapshot.nativeAgents
    if (!roster) return
    const at = Date.now()
    let changed = false
    const agents = roster.agents.map((agent) => {
      if (agent.bindingId !== binding || !running.has(agent.nativeId) || (isActiveNativeAgent(agent) ? false : agent.state.kind !== "unknown")) return agent
      changed = true
      return { ...agent, stoppable: false, observedAt: at, settledAt: at, state: { kind: "canceled" as const } }
    })
    if (!changed) return
    resident.snapshot = { ...resident.snapshot, nativeAgents: { ...roster, agents } }
    this.flush(resident)
  }

  /**
   * Stops one roster entry its provider can stop alone (a background
   * command, monitor or agent), leaving the session and the rest of its
   * work running. False when there is nothing to stop: the entry ended,
   * belongs to an earlier process, or its provider can't stop one alone.
   */
  async stopNativeAgent(id: string, nativeId: string): Promise<boolean> {
    const resident = this.records.require(id)
    const child = resident.snapshot.nativeAgents?.agents.find((candidate) => candidate.child?.stopId === nativeId && candidate.stoppable)?.child
    if (child) return (await this.dependencies.agents?.()?.stopChild(id, child.thread, nativeId)) ?? false
    const binding = conversationControl(resident).activeBindingId
    const agent = resident.snapshot.nativeAgents?.agents.find((candidate) =>
      !candidate.child && candidate.nativeId === nativeId && candidate.bindingId === binding && candidate.stoppable && isActiveNativeAgent(candidate))
    const stop = resident.driver?.stopNativeAgent
    if (!agent || !stop) return false
    hostLog("live", "stop one task", { conversation: id, provider: agent.provider, work: agent.work ?? "agent" })
    await stop(binding, nativeId)
    return true
  }

  /**
   * The conversation's children moved: a loaded conversation's roster takes
   * them from their engine, which keeps each entry's identity while it's
   * unchanged. A start or an end goes out at once, progress with the frame.
   * Only its Thread's newest Session's conversations are told (`finReaders`):
   * one memory let go of is read back in, so its windows hear the move as it
   * happens; it then stays while its Fins are at work (`finsAtWork`).
   */
  childrenChanged(id: string, progressOnly = false): void {
    const resident = this.records.get(id)
    if (!resident) return this.readForChildren(id)
    if (this.records.isReleased(resident) || !this.takeChildren(resident)) return
    if (progressOnly) this.schedule(resident)
    else {
      this.keep(resident)
      this.idleChanged(id)
    }
  }

  private readForChildren(id: string): void {
    void this.records.loadSliced(id).then((resident) => {
      if (resident && !this.records.isReleased(resident) && (this.takeChildren(resident) || resident.timer)) this.keep(resident)
    }).catch((error) => hostWarn("live", "a conversation whose Fins moved couldn't be read in", { conversation: id, error: errorMessage({ error }) }))
  }

  /**
   * Whether any of the conversation's Fins is at work, queued or waiting on the person, and it hears them: its roster
   * still moves. An older Session of the Thread hears none of it, so its Fins don't hold it in memory.
   */
  private finsAtWork(id: string): boolean {
    const agents = this.dependencies.agents?.()
    if (agents?.showsFins && !agents.showsFins(id)) return false
    return (agents?.roster(id) ?? []).some((agent) => {
      const group = finGroup(agent)
      return group === "working" || group === "queued" || group === "needs" || Boolean(openAsk(childStateOf(agent)))
    })
  }

  /**
   * Keeps in the conversation the person's message it sent straight to one of
   * its Fins (`Agents.direct`): an event its harness never sees, so no turn
   * starts. Kept once under the message's request; false when the
   * conversation isn't on this host.
   */
  recordDirect(id: string, direct: DirectRoute, text: string): boolean {
    const resident = this.records.load(id)
    if (!resident) return false
    this.keep(resident)
    if (resident.snapshot.blocks.some((block) => block.type === "event" && block.direct?.request === direct.request)) return true
    queueLiveUpdate(resident, { kind: "event", label: `You wrote to ${direct.to} directly`, body: text, direct })
    this.keep(resident)
    return true
  }

  /**
   * The words a waiting request goes with, as a move says what happened above them (`Agents.moveOn`), only while it still
   * says `was`: a request no longer waiting, or that someone edited since, stays as it is, and the answer is false.
   */
  rewordWaiting(id: string, requestId: string, was: string, text: string, displayText?: string): boolean {
    const resident = this.records.get(id)
    const waiting = resident?.snapshot.requests.find((request) => request.id === requestId)
    if (!resident || !waiting || (waiting.status !== "queued" && waiting.status !== "held") || waiting.text !== was) return false
    const previous = resident.snapshot
    const said: LiveRequest = { ...waiting, text, displayText, inputDigest: promptFingerprint(text, waiting.attachments, waiting.tuning) }
    resident.snapshot = { ...previous, requests: previous.requests.map((request) => (request === waiting ? said : request)) }
    try {
      this.flush(resident)
    } catch (error) {
      resident.snapshot = previous
      throw error
    }
    return true
  }

  /**
   * A line Mako writes into a conversation that no harness's record holds, as `recordDirect` does: a Fin's move to
   * another account or harness when its own ran out, and in its Apex's, a Fin's move or the person's stop of it
   * (`membershipLine`). Said once unless `again`: the same words again change nothing; a stop is its own each time.
   */
  recordNote(id: string, label: string, detail: string, again = false): boolean {
    const resident = this.records.load(id)
    if (!resident) return false
    this.keep(resident)
    if (!again && reduceLiveUpdates(resident.snapshot.blocks, resident.updates).some((block) => block.type === "event" && block.label === label && block.detail === detail)) return true
    queueLiveUpdate(resident, { kind: "event", label, detail })
    this.keep(resident)
    return true
  }

  /**
   * The conversation's armed wait changed (armed, an item met, fired, ended): its windows' waiting line reads it
   * again, at once. One not in memory reads it when it's next loaded.
   */
  waitChanged(id: string): void {
    const resident = this.records.get(id)
    if (!resident || this.records.isReleased(resident) || !this.takeWait(resident)) return
    this.keep(resident)
  }

  /**
   * What memory holds of a conversation now, for a suggestion (`PromptSuggestions`): one only on disk, or unloaded, is
   * not read in for one.
   */
  heldForSuggestion(id: string): LiveSnapshot | undefined {
    const resident = this.records.get(id)
    return resident && !this.records.isReleased(resident) ? resident.snapshot : undefined
  }

  /**
   * Names the conversation's native session `title`, its Thread's generated title, where its harness can
   * (`sessionTitle`): its own list then shows the same name. A session that isn't running is left as it is.
   */
  async nameSession(id: string, title: string): Promise<void> {
    const resident = this.records.get(id)
    if (!resident || this.records.isReleased(resident) || !resident.driver) return
    const harness = activeBinding(resident)?.provider ?? resident.snapshot.session.harness
    const capability = this.dependencies.driver(harness)?.sessionTitle
    if (capability?.kind !== "native") return
    await capability.set(conversationControl(resident).activeBindingId, title).catch((error) =>
      hostWarn("live", "the harness's session wasn't named", { conversation: id, harness, error: error instanceof Error ? error.name : "unknown" }))
  }

  /**
   * Offers `suggestion` in the conversation's empty composer, if the turn it follows is still its latest with nothing
   * waiting (`suggestionTurn`): the re-check every late answer goes through. False when it no longer stands.
   */
  offerSuggestion(id: string, suggestion: PromptSuggestion): boolean {
    const resident = this.records.get(id)
    if (!resident || this.records.isReleased(resident) || suggestionTurn(resident.snapshot) !== suggestion.after) return false
    if (resident.snapshot.suggestion?.text === suggestion.text && resident.snapshot.suggestion.after === suggestion.after) return true
    this.displayChange(resident, { suggestion })
    this.keep(resident)
    return true
  }

  /** Whether the snapshot took a change of its wait's line. */
  private takeWait(resident: Resident): boolean {
    const turnWait = this.dependencies.agents?.()?.turnWaitLine?.(resident.snapshot.session.id)
    if (turnWait === resident.snapshot.turnWait) return false
    if (turnWait && resident.snapshot.turnWait && JSON.stringify(turnWait) === JSON.stringify(resident.snapshot.turnWait)) return false
    this.displayChange(resident, { turnWait })
    return true
  }

  /** Only extend an unbroken chain from a saved snapshot for a change the journal omits. */
  private displayChange(resident: Resident, change:
    Pick<LiveSnapshot, "turnWait" | "suggestion" | "nativeAgents"> | { base: NonNullable<LiveSnapshot["base"]> }): void {
    const previous = resident.snapshot
    const next = { ...previous, ...change }
    const revision = this.reviewRevisions.get(previous) ?? (previous === resident.journalSnapshot ? previous.revision : undefined)
    if (revision !== undefined) this.reviewRevisions.set(next, revision)
    resident.snapshot = next
  }

  /** Only resident conversations can have pending writes. Never load one for review. */
  waitForReview(id: string): Promise<void> | undefined {
    return this.records.get(id)?.journal.waitForWrites()
  }

  /** The revision a local review can bind to. A pending edit might not yet have
   * changed the listing or the journal. Refuse it even if both still agree. */
  reviewRevision(summary: LiveSummary): number | undefined {
    if (summary.epoch !== this.epoch) return
    const resident = this.records.get(summary.session.id)
    if (!resident) return this.records.unloadedReview(summary.session.id, summary.revision) ?? summary.revision
    const { snapshot, journalSnapshot, storageFault, updates } = resident
    if (storageFault || updates.length || !journalSnapshot || journalSnapshot.revision !== summary.revision ||
      snapshot.revision !== summary.revision || this.records.isReleased(resident)) return
    const revision = this.reviewRevisions.get(snapshot)
    return snapshot === journalSnapshot ? revision ?? summary.revision : revision
  }

  /** Whether the roster took a change of its children. */
  private takeChildren(resident: Resident, previous?: UnloadedChildren): boolean {
    const agents = this.dependencies.agents?.()?.roster(resident.snapshot.session.id)
    if (!agents) return false
    const snapshot = resident.snapshot
    const nativeAgents = withChildren(snapshot.nativeAgents, agents)
    if (!previous && nativeAgents === snapshot.nativeAgents) return false
    // Restoring the very same Fin objects isn't an edit. Advancing the revision here tells peers to read
    // the parent again after every sweep, which advances it again. Only the engine supplies the entries.
    const sameWork = sameProviderWork(snapshot.nativeAgents, nativeAgents)
    if (previous?.revision === snapshot.revision && sameWork && snapshot === resident.journalSnapshot &&
        previous.entries.length === agents.length && previous.entries.every((entry, index) => entry.deref() === agents[index])) {
      this.displayChange(resident, { nativeAgents })
      resident.journalSnapshot = resident.snapshot
      return false
    }
    // Even removing the last Fin must reach readers. Their previous roster isn't the journal's provider-only one.
    if (previous) resident.resendRoster = true
    // A full roster can displace provider work. That changes the saved parent.
    if (sameWork) this.displayChange(resident, { nativeAgents })
    else resident.snapshot = { ...resident.snapshot, nativeAgents }
    return true
  }

  /** Stop: the person's (`mako:live-cancel`) unless `why` names Mako's own reason. */
  async cancel(id: string, why: ProviderStop = "person", accepted?: (id: string) => void): Promise<void> {
    await this.cancelAt(id, why, undefined, accepted)
  }

  /** A separate method keeps an older host from dropping the guard. Null explicitly targets work between turns. */
  cancelCurrent(id: string, requestId: string | null, accepted?: (id: string) => void): Promise<boolean> {
    if (requestId !== null && !requestId?.trim()) return Promise.resolve(false)
    return this.cancelAt(id, "person", requestId, accepted)
  }

  private async cancelAt(id: string, why: ProviderStop, expected: string | null | undefined, accepted?: (id: string) => void): Promise<boolean> {
    // A running request always has a resident. A late Stop must not read in a journal and trigger recovery.
    const resident = expected === undefined ? this.records.require(id)
      : expected === null ? this.records.load(id) : this.records.get(id)
    if (!resident) return false
    const running = resident.snapshot.requests.filter(request => request.status === "dispatching")
    const request = running[0]?.id ?? null
    if (expected !== undefined) {
      if (running.length > 1 || request !== expected) return false
      if (request === null && (resident.snapshot.session.status === "running" || resident.opening)) return false
      if (request !== null && !resident.driver) return false
    }

    const attempt = resident.lastDispatch
    const previous = this.cancelling.get(resident)
    if (previous?.request === request && previous.attempt === attempt) return previous.result ?? false
    const sent = this.stops.get(id)
    if (sent?.requestId === request && running[0]?.pause === "stop") return sent.result

    // Own the target before a flush can notify a listener or the goal can yield. A duplicate joins this Stop.
    const held: PendingStop = { request, attempt }
    this.cancelling.set(resident, held)
    const binding = conversationControl(resident).activeBindingId
    const generation = resident.generation
    const driver = resident.driver
    const current = () => this.records.get(id) === resident && resident.generation === generation && resident.driver === driver &&
      resident.lastDispatch === attempt && conversationControl(resident).activeBindingId === binding
    const stop = async () => {
      this.models.cancel(resident)
      if (why === "person") this.stopHolds(id)
      accepted?.(id)
      // Stop in the wait before Mako continues a dropped turn is the answer as it is pressed: the goal's pause below
      // awaits the harness, and the wait running out meanwhile sent the continuation after the Stop.
      const declined = request === null && Boolean(resident.autoContinue)
      if (declined) {
        this.autoContinue.decline(resident)
        this.flush(resident)
      }
      const pause = resident.snapshot.goal?.status === "active"
        ? await stagedWait(id, "goal pause", () => this.goals.stopping(resident))
        : undefined
      // The target can finish while a native goal pauses. Never look up a replacement to cancel.
      if (!current() || this.activeRequest(id) !== request) return false
      if (expected !== undefined && resident.snapshot.requests.some(row => row.status === "dispatching" && row.id !== request)) return false
      if (request !== null) {
        if (!await this.stopRequest(id, request, why)) return false
      } else await this.cancelBetweenTurns(resident, why, declined)
      if (current()) await pause?.()
      return true
    }
    try {
      held.result = stop()
      return await held.result
    } finally {
      if (this.cancelling.get(resident) === held) this.cancelling.delete(resident)
    }
  }

  /** Goal commands: Mako's loop on a harness without a goal of its own, the harness's own otherwise. */
  goal(id: string, command: GoalCommand, tuning?: SessionSettings, actor?: Actor, message?: { requestId: string; grants?: string[] }): Promise<LiveSnapshot> {
    return this.goals.command(id, command, { actor: this.threads.actor(actor), tuning, ...message })
  }

  /**
   * A code review of the target, as a turn of the conversation: the
   * harness's own review, or Mako's review prompt on a harness without one.
   * It queues behind a running turn like any message.
   */
  review(id: string, target: ReviewTarget, tuning?: SessionSettings, actor?: Actor): LiveSnapshot {
    const resident = this.records.require(id)
    const provider = activeBinding(resident)?.provider ?? resident.snapshot.session.harness
    const review = this.dependencies.driver(provider)?.review
    if (!review) throw new Error("This conversation's agent isn't available")
    const shown = reviewDisplayText(target)
    const text = review.kind === "mako" ? makoReviewPrompt(target, review.reviewer)
      : review.start.via === "message" ? review.start.text(target)
        : shown
    this.submit(id, randomUUID(), text, [], tuning, undefined, shown, actor,
      { review: target, ...(review.kind === "native" && { verbatim: true }) })
    return this.snapshot(id) ?? resident.snapshot
  }

  /** A question beside the turn, answered without interrupting it or joining the conversation. */
  async sideQuestion(id: string, command: SideQuestionCommand): Promise<LiveSnapshot> {
    await this.historyReady(id)
    return this.sideQuestions.command(id, command)
  }

  /** `declined`: this Stop already declined the continuation Mako was waiting to send, as it was pressed. */
  private async cancelBetweenTurns(resident: Resident, why: ProviderStop, declined: boolean): Promise<void> {
    // Stop on a request whose process has gone puts it away: there is no turn left to stop.
    if (resident.snapshot.permissions.some((permission) => permission.gone)) {
      resident.snapshot = { ...resident.snapshot, permissions: resident.snapshot.permissions.filter((permission) => !permission.gone) }
      this.flush(resident)
      return
    }
    // Stop during the wait before Mako continues a dropped turn is the user's
    // answer: leave the turn where it stopped, and say so.
    if (declined) return
    if (resident.autoContinue) {
      this.autoContinue.decline(resident)
      this.flush(resident)
      return
    }
    if (this.checkpoints.cancelBeforeDispatch(resident)) return
    await this.cancelDriver(resident, why)
  }

  async setMode(id: string, modeId: string): Promise<void> {
    const resident = this.records.require(id)
    // A later choice replaces one still waiting for its process to come to rest; the earlier caller's choice was taken.
    const waiting = resident.relaunch
    resident.relaunch = undefined
    waiting?.settle()
    if (this.recordMode(resident, modeId)) return
    if (!resident.driver) throw new Error("The provider is disconnected")
    const driver = resident.driver
    // A message behind this change waits for the harness's answer (`Resident.modeChanging`), taken or refused: refused,
    // the session is where every window shows it, and the change's own caller says so.
    resident.modeChanging = (resident.modeChanging ?? 0) + 1
    try {
      try {
        await stagedCall(id, "driver.setMode", () => driver.setMode(conversationControl(resident).activeBindingId, modeId))
      } catch (error) {
        // A level the harness reads only at launch: its process starts again on it, once it can without cutting work short.
        if (!(error instanceof Error) || !launchAccessChange(error) || !resumes(this.dependencies.driver(activeBinding(resident)?.provider ?? ""))) throw error
        await new Promise<void>((resolve, reject) => {
          resident.relaunch = { modeId, settle: (failure) => failure === undefined ? resolve() : reject(failure) }
          this.relaunchAtRest(resident)
        })
      }
    } finally {
      resident.modeChanging -= 1
      if (!resident.modeChanging) {
        this.dispatch.drain(resident)
        this.idleChanged(id)
      }
    }
  }

  /** An unconnected session takes `modeId` at its next launch: recorded, and true. False while a process runs. */
  private recordMode(resident: Resident, modeId: string): boolean {
    const { connection, status, modes, nativeId, harness } = resident.snapshot.session
    if (resident.driver || (connection !== "hibernated" && connection !== "disconnected") || status === "closed") return false
    if (modes.length > 0 && !modes.some((mode) => mode.id === modeId)) throw new Error("That agent mode is unavailable")
    resident.snapshot = { ...resident.snapshot, session: { ...resident.snapshot.session, currentMode: modeId } }
    this.flush(resident)
    if (nativeId) this.dependencies.memory?.remember(harness, nativeId, { modeId })
    return true
  }

  /**
   * A launch-only level waiting on its process (`Resident.relaunch`): once nothing runs, waits or asks there, the process
   * closes as a hibernation does and the level is recorded for the next launch, which a message waiting behind the
   * change wakes at once. Asked as each change is written, so a turn's end, an answered card or the process's exit
   * each settle it.
   */
  private relaunchAtRest(resident: Resident): void {
    const relaunch = resident.relaunch
    if (!relaunch || resident.hibernating) return
    if (resident.driver && !this.hibernation.canHibernate(resident, false, true)) return
    resident.relaunch = undefined
    const conversation = resident.snapshot.session.id
    void (async () => {
      // Asked from inside a write: record nothing until it has finished.
      await Promise.resolve()
      if (resident.driver) {
        hostLog("live", "a session starts again on a launch-only access level", { conversation, mode: relaunch.modeId })
        await this.hibernation.hibernate(resident, "access-change")
      }
      if (!this.recordMode(resident, relaunch.modeId))
        throw new Error("The session couldn't start again on that access level. Choose it again.")
    })().then(() => {
      relaunch.settle()
      if (resident.snapshot.session.connection === "hibernated" && resident.snapshot.requests.some((request) => request.status === "queued"))
        this.hibernation.wake(resident).catch((error) =>
          hostWarn("live", "a session couldn't wake on its new access level", { conversation, error: errorMessage({ error }) }))
    }, relaunch.settle)
  }

  /**
   * Close withdraws restart recovery and cancels held retries and schedules. Sign-in holds keep their Stop behavior;
   * ordinary queued messages remain queued for reopening. Mako's own exit uses `closeForExit`, which retains the
   * held retries and schedules for the next host.
   */
  close(id: string): Promise<void> {
    // Read in if it isn't: right after a restart its journal may not be loaded yet, and its times must still stop.
    const resident = this.records.load(id)
    this.restarts.discard(id)
    const relaunch = resident?.relaunch
    if (relaunch) {
      resident.relaunch = undefined
      relaunch.settle(new Error("The conversation closed before its access could change."))
    }
    if (resident && this.compactions.withdraw(resident, "close")) this.flush(resident)
    if (resident?.snapshot.requests.some(request => request.signIn && request.status !== "canceled")) this.stopHolds(id)
    if (resident?.snapshot.requests.some((request) => request.status === "held" && (request.retry || request.wake))) {
      resident.snapshot = {
        ...resident.snapshot,
        requests: resident.snapshot.requests.map((request) => request.status === "held" && (request.retry || request.wake) ? { ...request, retry: undefined, wake: undefined } : request),
      }
      this.flush(resident)
    }
    return this.closing.close(id)
  }

  /** Starts shutdown now; await completion before removing the root or handing it to another host. */
  stop(): Promise<void> {
    this.accounts.stop()
    this.stopSignInEvents?.()
    this.folderHolds.stop()
    this.stopSignInEvents = undefined
    clearTimeout(this.settleTimer)
    this.wakesStopped = true
    clearTimeout(this.wakeTimer?.timer)
    this.wakeTimer = undefined
    return this.closing.stop()
  }

  /**
   * A change goes out in the next batch: at once (the next turn of the event loop) when the conversation hasn't
   * flushed for a frame, else when the frame since its last flush has passed. So the first token of a burst isn't held,
   * and a stream goes at most every `BATCH_MS`, in batches every window, watching device and the journal share. A long
   * answer going on waits longer (`flushFrameMs`), and a change that can't wait brings its batch back to the frame.
   */
  private schedule(resident: Resident): void {
    const now = performance.now()
    // A long answer going on waits for a reader's pace; anything else comes back to the frame (`flushFrameMs`).
    const frame = flushFrameMs(BATCH_MS, resident.snapshot.blocks, resident.updates, resident.snapshot !== resident.journalSnapshot)
    // A turn's first words go at once: its own status flushes (running, the prompt's row, its delivery) have just
    // started a frame, which its first token once waited out, 46 to 51 ms in every turn measured. Only the first:
    // what follows keeps the frame, however many status changes land beside it.
    const first = !resident.saidWords && resident.updates.some(carriesWords)
    const due = resident.flushedAt === undefined || first ? now : resident.flushedAt + frame
    // Until the batch goes, this machine's windows hear what waits for it, unless it goes within their own frame.
    if (Math.min(due, resident.timer ? resident.timerDue ?? now : due) - now >= LIVE_AHEAD_MS) this.ahead(resident)
    if (resident.timer) {
      if (due >= (resident.timerDue ?? now)) return
      clearTimeout(resident.timer)
    }
    resident.timerDue = due
    resident.timer = setTimeout(() => {
      try {
        this.flush(resident)
      } catch (error) {
        this.storageFailed(resident, { error })
      }
    }, Math.max(0, due - now))
  }

  /**
   * Says the text that waits for the conversation's next batch to this machine's windows, at most once a paint frame
   * (`LIVE_AHEAD_MS`), the first of a burst at once. The batch stream is untouched by it: the journal, the gateway's
   * link and every watching device get the batches they always did, on the frame and the long answer's pace, and a
   * window gets them too, each carrying what was said ahead of it.
   */
  private ahead(resident: Resident): void {
    if (resident.aheadTimer) return
    const wait = resident.aheadAt === undefined ? 0 : resident.aheadAt + LIVE_AHEAD_MS - performance.now()
    if (wait <= 0) return this.sayAhead(resident)
    resident.aheadTimer = setTimeout(() => {
      resident.aheadTimer = undefined
      this.sayAhead(resident)
    }, wait)
    resident.aheadTimer.unref?.()
  }

  private sayAhead(resident: Resident): void {
    resident.aheadAt = performance.now()
    if (!resident.updates.length || this.records.isReleased(resident)) return
    // Only what goes on with the last block, as the compact form reads it (`more`): text a window can add to the
    // block it holds and take back for the batch, with nothing else of the conversation to keep in step.
    let more = ""
    for (const update of compactLiveUpdates(resident.snapshot.blocks, resident.updates)) {
      if (update.kind !== "more") return
      more += update.text
    }
    if (!more || more.length === resident.aheadSaid) return
    resident.aheadSaid = more.length
    this.dependencies.emit({ type: "live-ahead", ahead: { id: resident.snapshot.session.id, revision: resident.snapshot.revision, epoch: this.epoch, more } })
  }

  /** See `LiveAccess.keep`. */
  private keep(resident: Resident): void {
    try {
      this.flush(resident)
    } catch (error) {
      if (!(error instanceof JournalWriteError)) throw error
      this.storageFailed(resident, { error })
    }
  }

  /** What each conversation's work was last said to be (`noteWork`), so only a move is said. */
  private readonly workSaid = new Map<string, string>()

  private noteWork(resident: Resident): void {
    const id = resident.snapshot.session.id
    const status = residentWorkStatus(resident) ?? "none"
    if (this.workSaid.get(id) === status) return
    this.workSaid.set(id, status)
    this.dependencies.workMoved?.(id)
  }

  /** Commits what changed to the journal and tells every window, in one batch. */
  private flush(resident: Resident, committed?: () => void): void {
    try {
      this.write(resident, committed)
      this.restarts.handed(resident.snapshot)
    } finally {
      this.noteWork(resident)
      this.actions.changed(resident)
    }
  }

  private write(resident: Resident, committed?: () => void): void {
    const recoveringStorage = resident.storageFault
    this.compactions.settled(resident)
    resident.snapshot = withdrawGone(resident.snapshot)
    if (this.records.isReleased(resident)) {
      hostWarn("residency", "a write reached an unloaded conversation and was dropped", { conversation: resident.snapshot.session.id })
      return
    }
    const session = resident.snapshot.session
    if (session.executionContext?.identity.kind === "pending" &&
      (session.status === "closed" || session.connection === "hibernated" || session.connection === "disconnected")) {
      resident.snapshot = { ...resident.snapshot, session: { ...session, executionContext: disconnectedContext(session.executionContext) } }
      if (!resident.opening) updateBinding(this.dependencies, resident, resident.snapshot.session)
    }
    if (resident.timer) clearTimeout(resident.timer)
    resident.timer = null
    resident.timerDue = undefined
    // A Stop's latch holds whatever its requests became since, in the one place every change is written.
    const latched = latchedByStop(resident.snapshot.requests)
    if (latched !== resident.snapshot.requests) resident.snapshot = { ...resident.snapshot, requests: latched }
    // A suggestion goes with the turn it followed: a message sent or waiting, or a later turn, takes it away.
    const suggested = resident.snapshot.suggestion
    if (suggested && suggestionTurn(resident.snapshot) !== suggested.after) resident.snapshot = { ...resident.snapshot, suggestion: undefined }
    const previous = resident.journalSnapshot ?? resident.snapshot
    if (
      !resident.updates.length &&
      resident.journalSnapshot === resident.snapshot
    )
      return
    const delivered = resident.snapshot.blocks
    const delivery = deliverLiveUpdates(delivered, resident.updates)
    const updates = delivery.updates
    if (delivery.withdrawn.length) {
      const lowered = withdrawnUnder(resident.snapshot, delivery.withdrawn)
      if (resident.snapshot.base && lowered.baseCoveredBlocks !== resident.snapshot.baseCoveredBlocks) resident.withdrawnUnderBase = true
      resident.snapshot = lowered
    }
    const snapshot = {
      ...sharedFields(previous, resident.snapshot),
      session: sharedSession(previous.session, withPlanReturn(previous.session, resident.snapshot.session)),
      blocks: delivery.blocks,
      revision: resident.snapshot.revision + 1,
      activityAt: resident.activityAt,
    }
    resident.journal.commit(snapshot, previous, previous.blocks === resident.snapshot.blocks ? delivery.grown : undefined)
    // Streaming updates are applied outside the snapshot. Never carry review
    // evidence across a coalesced delta, a missed revision or a failed write.
    const reviewed = this.reviewRevisions.get(resident.snapshot)
    if (reviewed !== undefined && !recoveringStorage && !resident.updates.length && snapshot.blocks === previous.blocks &&
      snapshot.activityAt === previous.activityAt && snapshot.revision === previous.revision + 1)
      this.reviewRevisions.set(snapshot, reviewed)
    if (snapshot.requests !== previous.requests || snapshot.control !== previous.control) this.armWakes(sooner(wakeAt(snapshot.requests), transferDue(snapshot.control)))
    if (snapshot.requests !== previous.requests) this.folderHolds.sync(resident)
    resident.flushedAt = performance.now()
    resident.storageFault = false
    if (recoveringStorage) queueMicrotask(() => { this.recoverSignedIn(); this.compactions.resume(resident) })
    // Whether the turn has said any of its words yet, as of this flush: a turn's start forgets the last turn's.
    for (const update of resident.updates) {
      if (update.kind === "user" || update.kind === "provider-turn") resident.saidWords = false
      else if (carriesWords(update)) resident.saidWords = true
    }
    resident.updates = []
    resident.aheadSaid = undefined
    resident.pendingCharacters = 0
    resident.snapshot = snapshot
    resident.journalSnapshot = snapshot
    committed?.()
    resident.usedAt = this.dependencies.now?.() ?? Date.now()
    this.records.scheduleSweep()
    this.records.pageAllNow(resident)
    syncMemory(this.dependencies.memory, previous.session, snapshot.session)
    if (previous.requests !== snapshot.requests) this.dependencies.turns?.(previous, snapshot)
    if (previous.control !== snapshot.control || previous.threadPath !== snapshot.threadPath)
      this.threads.register(snapshot, undefined)
    const resendRoster = resident.resendRoster
    resident.resendRoster = false
    const changedRoster = previous.nativeAgents !== snapshot.nativeAgents ? snapshot.nativeAgents : undefined
    const batch: LiveBatch = {
        id: snapshot.session.id,
        revision: snapshot.revision,
        epoch: this.epoch,
        updates,
        changedFrom: changedEntryStart(previous.blocks, snapshot.blocks),
        blockCount: snapshot.blocks.length,
        nativeAgents: resendRoster ? snapshot.nativeAgents ?? { agents: [], limited: false } : changedRoster,
        goal: previous.goal !== snapshot.goal ? (snapshot.goal ?? null) : undefined,
        side: previous.side !== snapshot.side ? (snapshot.side ?? null) : undefined,
        turnWait: previous.turnWait !== snapshot.turnWait ? (snapshot.turnWait ?? null) : undefined,
        suggestion: previous.suggestion !== snapshot.suggestion ? (snapshot.suggestion ?? null) : undefined,
        historyFailure: previous.historyFailure !== snapshot.historyFailure ? (snapshot.historyFailure ?? null) : undefined,
        harnessTurns: previous.harnessTurns !== snapshot.harnessTurns ? snapshot.harnessTurns : undefined,
        spentThrough: previous.spentThrough !== snapshot.spentThrough ? (snapshot.spentThrough ?? null) : undefined,
        control:
          previous.control !== snapshot.control ? snapshot.control : undefined,
        ...previous.base !== snapshot.base && (carriesBase(snapshot.base) ? { base: snapshot.base } : { historyChanged: true }),
        baseCoveredBlocks: previous.baseCoveredBlocks !== snapshot.baseCoveredBlocks
          ? (snapshot.baseCoveredBlocks ?? 0) : undefined,
        threadPath:
          previous.threadPath !== snapshot.threadPath
            ? (snapshot.threadPath ?? null)
            : undefined,
        ...sessionDelta(previous.session, snapshot.session),
        permissions:
          previous.permissions !== snapshot.permissions
            ? snapshot.permissions
            : undefined,
        ...requestsDelta(previous.requests, snapshot.requests),
        activityAt: activityMoved(previous.activityAt, snapshot.activityAt) ? snapshot.activityAt : undefined,
        nativeActivity:
          previous.nativeActivity !== snapshot.nativeActivity
            ? (snapshot.nativeActivity ?? null)
            : undefined,
    }
    advancePrefix(previous, snapshot, batch.changedFrom)
    // A sampled batch says when it left and carries a trace every hop logs (`traceOf`).
    const trace = traceOf(batch, () => randomUUID().slice(0, 13))
    if (trace) {
      batch.emittedAt = Date.now()
      batch.trace = trace
    }
    // Readers hold `previous`; its updates were reduced against the blocks it held only when nothing replaced them since.
    const compact = compactLiveBatch(batch, { blocks: previous.blocks === delivered ? delivered : [], requests: previous.requests, ...(previous.control && { control: previous.control }) })
    const rostered = resendRoster ? undefined : rosteredLiveBatch(compact, previous.nativeAgents)
    // Its readers hold `previous.base`: a turn's end that added to the page sends what it added (`BasePatch`), a page
    // too large to go whole too, where only its newest entries changed: a long conversation's page holds paged entries,
    // and its every reader read the conversation again each time a read of its record moved it.
    const patched = basePatchedLiveBatch(rostered ?? compact, previous.base,
      batch.historyChanged && snapshot.base ? { page: snapshot.base, carried: BATCH_PAGE_LIMIT } : undefined)
    const actionPatched = actionPatchedLiveBatch(patched ?? rostered ?? compact, previous.control)
    emittedBatches.publish(batch)
    this.dependencies.emit({ type: "live-batch", batch, compact, ...(rostered && { rostered }), ...(patched && { patched }), ...(actionPatched && { actionPatched }) })
    this.relocations.changed(resident)
    if (resident.relaunch) this.relaunchAtRest(resident)
    // A permission, question or edit can end between turns. Restore the idle deadline on that change alone.
    if (atRest(session) && !resident.idleTimer && (recoveringStorage || previous.permissions !== snapshot.permissions ||
      previous.control !== snapshot.control || previous.requests !== snapshot.requests)) this.idleChanged(session.id)
    if (previous.session.status !== "running" && snapshot.session.status === "running") {
      this.dependencies.promptSuggestions?.()?.turnStarted(snapshot.session.id)
      this.dependencies.turnStarted?.(snapshot.session.id)
    }
    // A turn that ended, as it ended, failed included: what its record holds is all it will.
    if (previous.session.status === "running" && settled(snapshot.session.status)) {
      void this.sources.checkpointIdle(resident)
      this.dependencies.turnEnded?.(snapshot.session.id, snapshot.session.cwd)
      this.dependencies.promptSuggestions?.()?.turnEnded(snapshot.session.id)
    }
  }

  /**
   * Every Stop Mako sends a provider goes through here, said in the host log with why, so a turn a harness reports
   * interrupted is never left unexplained: the person's Stop, a handoff, a goal at its budget, or a conversation
   * Mako can't save.
   */
  private async stopProvider(resident: Resident, why: ProviderStop, error?: string): Promise<void> {
    const driver = resident.driver
    if (!driver) return
    const id = resident.snapshot.session.id
    const request = this.activeRequest(id)
    const fields = {
      conversation: id,
      provider: activeBinding(resident)?.provider ?? resident.snapshot.session.harness,
      why,
      ...(request && { request }),
      ...(error !== undefined && { error }),
    }
    if (why === "not-saved") hostWarn("live", "Mako stops the provider's turn", fields)
    else hostLog("live", "Mako stops the provider's turn", fields)
    const bindingId = conversationControl(resident).activeBindingId
    const cancel = stagedCall(id, "driver.cancel", () => driver.cancel(bindingId))
    const deadlineMs = this.dependencies.stopDeadlineMs ?? STOP_DEADLINE_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), deadlineMs) })
    try {
      if (await Promise.race([cancel, late]) !== "late") return
    } finally {
      clearTimeout(timer)
    }
    // What the harness answers later finds its turn ended and its process let go.
    cancel.catch(() => {})
    if (resident.driver !== driver || this.records.isReleased(resident)) return
    hostWarn("live", "the provider didn't end its turn within Stop's deadline; Mako ends it and closes its process", { ...fields, deadlineMs })
    const session = resident.connections.get(bindingId)?.session ?? resident.snapshot.session
    // Fenced first: anything the process still says of this binding is no longer the conversation's.
    resident.bindingGenerations.set(bindingId, (resident.bindingGenerations.get(bindingId) ?? 0) + 1)
    // As the harness would say it had its process ended: the turn settles stopped, the process is closed
    // (`releaseExited`), and the next message opens the session again.
    this.events.observe({ type: "live-session", session: { ...session, id: bindingId, status: "ready", connection: "disconnected", lastStop: "interrupted", error: undefined, failureEvidence: undefined } })
  }

  /**
   * The conversation's journal couldn't be written, so its turn is stopped rather than left to go on with nothing
   * saved. The turn it stops settles as Mako's (`not-saved`) with what failed as its error, whoever's Stop follows;
   * what isn't saved stays in memory, and the next commit that works writes it.
   */
  private storageFailed(resident: Resident, boundary: FailureBoundary): void {
    if (resident.storageFault) return
    resident.storageFault = true
    const error = errorMessage(boundary)
    // Its row says so in the conversation (`not-saved`), and saving goes again by itself; a full disk has its own notice.
    const requestId = resident.snapshot.requests.find((request) => request.status === "dispatching")?.id
    hostWarn("live", "a conversation couldn't be saved; its turn stops", { request: requestId, error })
    if (resident.driver && requestId && resident.stopping !== requestId) {
      resident.stopping = requestId
      resident.stoppingFor = STOPPED_FOR["not-saved"]
      resident.stoppingError = error
      resident.stoppingWork = undefined
    }
    void this.stopProvider(resident, "not-saved", error).catch(() => {})
    this.saveAgain(resident)
  }

  /**
   * Tries an unsaved conversation's journal again until a commit works, which writes what memory kept and tells every
   * window, the stopped turn included. Nothing else would: the stopped provider says nothing more, and space coming
   * back on a disk is no event Mako hears. It ends once a commit works, or the conversation leaves this host.
   */
  private saveAgain(resident: Resident): void {
    resident.savingAgain = setTimeout(() => {
      resident.savingAgain = undefined
      if (!resident.storageFault || this.records.get(resident.snapshot.session.id) !== resident) return
      try {
        this.flush(resident)
      } catch {
        this.saveAgain(resident)
      }
    }, this.dependencies.saveAgainMs ?? SAVE_AGAIN_MS)
    resident.savingAgain.unref?.()
  }
}

/**
 * A streaming conversation's batches go at most once a window's paint frame (`LIVE_FRAME_MS`), the first of a burst at
 * once: each batch on 2026-10-28's 16 ms, and on 33 ms after it, was mostly sent to be painted over, on every hop to
 * every device, and written to the journal.
 */
const BATCH_MS = LIVE_FRAME_MS

/** Whether an update is the agent's own words, an answer's text or its thinking. */
function carriesWords(update: LiveBatch["updates"][number]): boolean {
  return update.kind === "text" || update.kind === "thinking"
}

/**
 * Whether a batch says when the conversation last showed work: when it moved into another second. It moves with every
 * token, and what reads it waits a minute for quiet (`QUIET_AFTER_MS`), so a second late costs nothing; said each
 * time, it was in nearly every batch to every device.
 */
function activityMoved(before: number | undefined, after: number | undefined): boolean {
  return after !== undefined && (before === undefined || Math.floor(after / 1_000) !== Math.floor(before / 1_000))
}

/**
 * Whether a batch carries a changed base whole. A long one goes as the
 * notice that the history changed, which every reader answers by reading it
 * again through the history protocol: serialised whole into the event, a
 * history of 150MB, most of it paged (`paged-entries.ts`), was read back
 * and written as one string on the loop, and every window but an old one
 * took that notice instead anyway (`historyChangedNotice`, past 512KB).
 */
function carriesBase(base: LiveSnapshot["base"]): boolean {
  return !base || (base.entries.length <= BATCH_PAGE_LIMIT.most && base.entries.every(BATCH_PAGE_LIMIT.carries))
}

/** `snapshot` with its waiting `transfer` replaced, flushed by the caller: `LiveTransfers.save` tells nobody of one unsettled. */
function withTransfer(snapshot: LiveSnapshot, transfer: ContextTransfer): LiveSnapshot {
  const control = snapshot.control
  if (!control) return snapshot
  return { ...snapshot, control: { ...control, transfers: control.transfers.map((candidate) => candidate.input.id === transfer.input.id ? transfer : candidate) } }
}

/**
 * `snapshot` with what its base and each binding cover gone down by the blocks a batch withdrew under them, as the
 * batch moves the blocks after those into their places: a count left where it was hid the blocks that moved under it,
 * an opening notice for good and the next turn's prompt until that turn ended.
 */
function withdrawnUnder(snapshot: LiveSnapshot, withdrawn: readonly number[]): LiveSnapshot {
  const under = (count: number) => {
    let gone = 0
    while (gone < withdrawn.length && withdrawn[gone]! < count) gone++
    return count - gone
  }
  const covered = snapshot.baseCoveredBlocks === undefined ? undefined : under(snapshot.baseCoveredBlocks)
  const control = snapshot.control
  const lowered = control?.bindings.some((binding) => under(binding.coveredBlocks) !== binding.coveredBlocks)
  if (covered === snapshot.baseCoveredBlocks && !lowered) return snapshot
  return {
    ...snapshot,
    ...covered !== snapshot.baseCoveredBlocks && { baseCoveredBlocks: covered },
    ...lowered && control && { control: { ...control, bindings: control.bindings.map((binding) => ({ ...binding, coveredBlocks: under(binding.coveredBlocks) })) } },
  }
}
