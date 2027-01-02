import type { LoginRecovery } from "../contracts/limit-policy.js"
import type { CheckWatch } from "../contracts/turn-waits.js"
import { copyRefusals } from "../contracts/copy-history.js"
import { WorkspaceLog } from "../base/workspace-log.js"
import { readLastSleep } from "../base/machine-sleep.js"
import { readPeerWorkspace, type WorkspacePermission } from "./peer-workspace.js"
import type { HeldWrite, WriteOf } from "../contracts/held-writes.js"
import type { PeerWorkspaceRead, ProjectPreview, ProjectRequest, ProjectSyncScope, SavedWorktreeReply, SavedWorktreeRequest } from "../contracts/synced-project.js"
import { desktopProjectSource, type ProjectSync } from "./project-sync.js"
export { declareProjectMail, ProjectEnrollment, samePin, type MailPin } from "./project-enrollment.js"
export { projectPeerLink } from "./project-peer-link.js"
export { ProjectPeers, projectNotice, type ProjectNotice, registerDesktopPeers } from "./project-peers.js"
export { ProjectSync, publishedProject, publicationMismatch } from "./project-sync.js"
export { ProjectAnswers } from "./project-answers.js"
import { ProjectApexes } from "./project-apex.js"
import { ProjectLinks } from "./project-links.js"
import { ProjectIdentities, type ProjectFolderBook } from "./project-identities.js"
import { checkoutKey, pathInside, projectFolderOf, worktreeIn } from "../contracts/worktree-paths.js"
import type { PromptUpload } from "../contracts/prompt-attachments.js"
import type { JsonValue } from "../contracts/json.js"
import type { LandCancelled } from "../contracts/native-agents.js"
import { cloudFinLimits } from "./fin-capacity.js"
import type { ProjectRules } from "@mako/protocol/account-rules"
import type { GlobalInstructionFile } from "../contracts/cloud-global-instructions.js"
import type { CloudStartPlan } from "../contracts/cloud-start.js"
import type { HeldRedaction } from "@mako/sessions/held-redaction"
import { redactHeld } from "../base/variable-values.js"
import { ModelTraceTargetSchema, ModelTraceTurnSchema, type ModelTraceTarget, type ModelTraceTurn } from "../contracts/model-trace.js"
import { SnapshotBudgetSettingsSchema } from "../contracts/snapshot-budget.js"
import type { SnapshotBudget } from "../workspaces/index.js"
import { SnapshotSettlementReader } from "./live-journal.js"
import { edgeStopped, FIN_WORD, type LimitNoticeChoice, type LimitWaitChoice, type LimitWaitUntil } from "../contracts/agents.js"
import type { WorktreeRestored } from "../contracts/thread-worktrees.js"
import { noteCarried } from "@mako/sessions/record-carried"
import { runsInCloud } from "../contracts/cloud-placement.js"
import { GATEWAY_CLIENT, hostClient, hostHistoryPaging, hostSocketCall, machineCall, NOT_THE_PERSON, shareReader } from "../base/host-client.js"
import type { Foreground } from "../base/foreground.js"
import { markedOrOwned, markedProcesses } from "../base/marked-processes.js"
import { PROCESS_READS } from "./agent-runs.js"
import type { NativeRoutingReading } from "../contracts/native-routing.js"
import { routeAccepted } from "../contracts/model-routes.js"
import type { HostWork } from "../base/event-loop.js"
import { makoRecords } from "@mako/sessions/record-streams"
import type { Git } from "@mako/git"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { isFolder, localFolderPath } from "../base/folder-return.js"
import { basename, join } from "node:path"
import type { Admission } from "../base/admission.js"
import { readPull, RequiredChecks } from "../git/index.js"
import type { PullLander } from "./pull-landings.js"
import type { SessionSettings } from "@mako/sessions/settings"
import type { HostEnvironment } from "../base/host-environment.js"
import { HistoryBases, historyKey, OWNER_BASES_PER_KEY, packHistoryChunk, unpackedRead, type HostMethods } from "../transport/index.js"
import type { MethodTable } from "../base/methods.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { takeUpLeft } from "./left-work.js"
import { CommitAttribution, editPull, openPullsFrom, PullRequestCredit } from "../git/index.js"
import { WorktreeThreadState } from "./worktree-thread-state.js"
import { JournalRetirements } from "./journal-retirements.js"
import { journalIds } from "./journal-files.js"
import { LiveConversations } from "./live-conversations.js"
import { listJournals, type ListedJournal } from "./live-records.js"
import type { Dependencies as LiveDependencies } from "./live-runtime.js"
import { NativeRequests } from "./native-requests.js"
import { SharedConversations, type ConversationRoutingResult } from "./shared-conversations.js"
import { finLocation } from "./fin-location.js"
import { LiveHistoryReader } from "./live-history-reader.js"
import { LiveHistoryReadSchema, type LiveHistoryRead } from "../contracts/live-history.js"
import { createContinuationPlanner, type ContinuationPlanner } from "./continuation.js"
import type { ProjectRead, ProjectEdit, StagingRequest } from "../contracts/project-coordination.js"
import { ProjectCoordinationStore, WorkspaceSnapshots, type ConversationFiles, type Workspaces, type WorkspaceMovers } from "../workspaces/index.js"
import { priceEstimate } from "../usage/index.js"
import type { OwnPrices } from "../contracts/own-prices.js"
import { harnessCloud, harnessLabel, nativeRoutingReadings, resumes, type FinDefaultsStore, type HarnessProfiles, type Harnesses, type WriteHolds } from "../harnesses/index.js"
import { PeerArtifacts } from "./peer-artifacts.js"
import { publishedWork } from "./fin-window.js"
export { namesFin } from "./fin-window.js"
import { peerLocation, readPeerChunk, readPeerHistory, type PeerHistoryAccess } from "./peer-history-access.js"
import { RuntimeDisconnectedError } from "../contracts/host-connection.js"
import { takeResent, type ResentArgument, type ResentChannel } from "../contracts/live-resend.js"
import { decodeRuntimeValue, EncodedAnswer } from "../contracts/runtime-value.js"
import { SessionHeldError, discardChatFolder, newChatFolder, standsForNoProject, type Threads, type ThreadLifecycle } from "../threads/index.js"
import { NativeRuns } from "./native-runs.js"
import { declareAgentMethods, type AgentCallTrust } from "./agent-tools.js"
import { declareApexMethods, declareRoutingMethods } from "./apex-methods.js"
import { ApexRouter, type ApexRouterDeps, type RoutableApex } from "./routing.js"
import { PromptSuggestions, type PromptSuggestionsDeps } from "./prompt-suggestions.js"
import { ApexBelonging, type BelongingThread } from "./apex-belonging.js"
import { threadHandle } from "../contracts/thread-handles.js"
import { threadName } from "../contracts/thread-names.js"
import { RoutingRecords } from "./routing-records.js"
import { SESSION_VARIABLE, ThreadIdSchema } from "../contracts/thread-identity.js"
import { AutomationRoutes } from "./automation-routes.js"
import { Apexes } from "./apexes.js"
import type { RuleProposals } from "./rule-proposals.js"
import type { MemoryMerges } from "./memory-merges.js"
import { placeLink, type DeviceCallSigner } from "./place-link.js"
import { machinePlaceLink, machineTree, type RunnerSigner } from "./apex-cloud.js"
import type { PlaceLink } from "./agent-places.js"
export { deviceNamed } from "./agent-places.js"
import { MachineCloudFins } from "./machine-cloud-fins.js"
export { ApiRunStarts, boundTreeOf, declareApiRunMethods, turnKey } from "./api-runs.js"
export { RunLogs, RunLogStore, RUN_LOG_IDLE_MS, type RunLogPorts } from "./run-logs.js"
export { observedDriverEvents } from "./live-stages.js"
export { JournalBackups } from "./journal-backups.js"
import { accountNotices, deviceTree, type NoticeLink } from "./notice-post.js"
import { deviceMail, machineMail, type AccountApex } from "./apex-mail.js"
import { PlacedCheckouts } from "./placed-checkouts.js"
import { cloneableRemote, PlaceCheckoutInputSchema, type FolderSource, type PlaceCheckout, type PlaceCheckoutInput } from "../contracts/place-checkout.js"
import { folderSource } from "./folder-source.js"
import { PlaceReachInputSchema, type DeviceMoveCheck, type PlaceReach, type PlaceReachInput } from "../contracts/device-move-check.js"
import { ContextRoom } from "./context-room.js"
import { LeadNotes } from "./lead-notes.js"
import { unlandedWork } from "./fin-unlanded.js"
import { captureFinSource, instructionEdits, verifyFinSource } from "./fin-source.js"
import type { AgentCaller, AgentRefused, AgentsDirectInput, AgentsRespondInput, AgentsRedirectInput } from "../contracts/agents.js"
import type { ToolCallTold, ToolRefusals } from "../base/tool-refusals.js"
import { Agents } from "./agents.js"
import type { AgentsDeps, CloudFins } from "./agent-deps.js"
import { continueOn as continuing, type ContinueOn } from "./continue-on.js"
import type { HostJobs } from "../base/host-jobs.js"
import { resumingUnder } from "./live-ledger.js"
import { restorePlan, restoringResume } from "./kept-resume.js"
import type { RestorePlan } from "../contracts/restore-plan.js"
import type { FinCapacity } from "./fin-capacity-host.js"
import { keepAccountsFresh, watchWarmProviders } from "./warm-watch.js"
import { TransferInputSchema } from "../contracts/conversation-control.js"
import type { TurnUndoScope } from "../contracts/turn-review.js"
import type { CloudAccount, HostTelemetry } from "../usage/index.js"
import type { QueuedPromptEdit } from "../contracts/live-queue.js"
import type { RewindInput } from "../contracts/workspace-snapshots.js"
import type { LiveActionInput } from "../contracts/live-actions.js"
import { GoalCommandSchema, type GoalCommand } from "../contracts/live-goals.js"
import { SideQuestionCommandSchema, type SideQuestionCommand } from "../contracts/live-side-questions.js"
import { ReviewTargetSchema, type ReviewTarget } from "../contracts/live-reviews.js"
import type { ForkInput, TransferInput } from "../contracts/conversation-control.js"
import { REWIND_CUT_SHORT, type HostEvent } from "../contracts/host-events-boot.js"
import type { LivePermissionResponse, LiveSessionState, PromptAttachment } from "../contracts/providers-acp.js"
import type { CloudCheckpointItem, CloudPrepareLaunch, CloudPrepareOutcome, CloudProjectsOffer, HandOffCandidate, HandOffChange, HandOffResult, HandOffSettings, ThreadContinueOffer, ThreadContinueOutcome, ThreadHandOff, MoveTarget, ThreadMoveTarget, ThreadMoveOutcome, ThreadReturnOptions, ThreadReturnOutcome } from "../contracts/cloud-threads.js"
import type { ContinueReading } from "../contracts/cloud-continues.js"
import { DEVICE_MOVES_VERSION } from "@mako/protocol/moves"
import { DeviceArrivals, DeviceHandOverInputSchema, DeviceMoveAnswerInputSchema, DeviceMoveRefuseInputSchema, type DeviceHandOverWire, type DeviceMoveAnswerInput, type DeviceMoveRefuseWire } from "./device-moves.js"
import { arriveMove, MoveArrivalInputSchema, MoveReadyInputSchema, MoveStageInputSchema, readyForMove, stageMove, type MoveArrivalDeps, type MoveArrivalWire, type MoveReadyWire, type MoveStageInput } from "./move-arrival.js"
import type { SlotFolders } from "./slot-folders.js"
import { departMove, followMove, MoveDepartureInputSchema, MoveFollowInputSchema, MoveStayInputSchema, stayMove, type MoveDepartureDeps, type MoveDepartureInput, type MoveFollowInput, type MoveStayInput } from "./move-departure.js"
import type { LiveStartOptions } from "../contracts/live-conversations.js"
import type { FileReadPurpose } from "../contracts/git-workspace-search.js"
import type { FileFoldersOptions, FileGrepOptions } from "../contracts/file-index.js"
import type { NativeRequestInput } from "../contracts/native-requests.js"
import { declareTranscriptMethods } from "./transcript-methods.js"
import type { ConversationSettings } from "../contracts/turn-continuation.js"
import type { KeepAwakeSettings, KeepAwakeState } from "../contracts/keep-awake.js"
import type { ThreadHarnessCheck } from "../contracts/cloud-harnesses.js"
import { z } from "zod"
import { archivedByKeys, liveArchiveKeys } from "../contracts/thread-lifecycle.js"
import { defaultHarness, harnessOrder } from "../contracts/harness-defaults.js"

export { CloudConversations, declareThreadListMethods, folderRepository } from "./cloud-conversations.js"
export { cloudFinLimits, memoryKept } from "./fin-capacity.js"
export { deviceCallArgs, placeLink } from "./place-link.js"
export { RuleProposals } from "./rule-proposals.js"
export { MemoryMerges } from "./memory-merges.js"
export type { MemoryProposals } from "./memory-proposals.js"
export { SlotFolders, sameClone, type SlotFolder } from "./slot-folders.js"
export { DeviceArrivals } from "./device-moves.js"
export { PlacedCheckouts } from "./placed-checkouts.js"
export { MachinePeers, machineLand } from "./apex-cloud.js"
export { FinCapacity } from "./fin-capacity-host.js"
export { FinCostModel } from "./fin-cost.js"
export { buildBytes, FinCostSampler, treeBytes } from "./fin-cost-sampler.js"
export { BuildLane } from "./build-lane.js"
export { MemoryHold } from "./memory-hold.js"
export { MacCapacity, finSlots } from "./mac-capacity.js"
export { callThreadOf } from "./live-runtime.js"
export { makoNote } from "./mako-note.js"
export { OwnerFiles } from "./owner-files.js"
export { CheckoutRepositories, ListedRepositories } from "./listed-repositories.js"
export type { ListedJournal } from "./live-records.js"
export { CloudMoves, namedUuid } from "./cloud-moves.js"
export { CloudStartPlans } from "./cloud-start-plan.js"
export { CloudContinues } from "./cloud-continues.js"
export { CloudHandOffs, machineLeaving, SHUTDOWN_HOLD_MS, workingThreads, WorkingSet } from "./cloud-handoffs.js"
export { QuietSessions } from "./quiet-sessions.js"
export { CloudThreadIndex, declareThreadIndexMethods, searchThreadIndex } from "./cloud-thread-index.js"
export { conversationShown, finAsking, ownedSessions, ReportWindow, sessionOrderIn, REPORT_WORK, SessionPublisher, SessionReporter, withThreadNames, type ArchiveSource, type ReportSources, type SessionLink } from "./session-report.js"
export { ApexBelonging, KeptBelongingThreads, belongingThreadsOf, filedByPerson, type BelongingThread } from "./apex-belonging.js"
export { MovesUnderWay } from "./moves-under-way.js"
export { CloudTurnOnFollower, declareTurnOnMethods, TURN_ON_POLL_MS, turnOnOf, type TurnOnReading, type TurnOnSources } from "./cloud-turn-on.js"
export { ReadingPublisher, declareReadingSettings } from "./retained-history.js"
export { declareSessionReview } from "./session-review.js"
export { SessionUploads, SessionUploadLooks, declareSyncMethods, readBackfill, syncStatusOf, uploadScope } from "./session-uploads.js"
export { SYNC_WINDOW_MS, syncTier, windowStart } from "./sync-window.js"
export { CloudReadiness, READY_EVERY_MS, type ReadinessLedger } from "./cloud-readiness.js"
export { checkpointAccount, CloudCheckpoints, checkpointThreads, keptSessions, SWEEP_EVERY_MS } from "./cloud-checkpoints.js"
export { AwayNotes } from "./away-notes.js"
export { SleepHandOff, sleepWatchHelper } from "./sleep-handoff.js"
export { KeepAwake, recountsWork, windowsKeepAwakeHelper } from "./keep-awake.js"
export { ownerHold } from "./owner-check.js"
export { CloudReturns } from "./cloud-returns.js"
export { CloudFollow } from "./cloud-follow.js"
export { CloudWorktrees } from "./cloud-worktrees.js"
export { CloudArchives } from "./cloud-archives.js"
export { CloudImage, HarnessSkewLog, skewText } from "./harness-skew.js"
export { installedReading } from "./kept-resume.js"
export { openMachineTracker, type MachineTracker } from "./machine-tracker.js"
export type { MoveArrivalDeps } from "./move-arrival.js"
export { openArriving } from "./move-arrival.js"
export { declareCloudControlPreviewMethods } from "./cloud-control-previews.js"
export { threadHistoryTools, registerThreadHistoryTools, type ThreadHistoryTools } from "./thread-history.js"
import type { ThreadHistoryTools } from "./thread-history.js"
import { stagedWait } from "../base/live-steps.js"
import { restoreBeforeUse } from "./journal-backups.js"
export { Agents } from "./agents.js"
export type { AccountApex } from "./apex-mail.js"
export { AgentAnswerSchema, declareAgentMethods, registerAgentTools } from "./agent-tools.js"
export { KeylessCalls } from "./keyless-calls.js"
export { AgentAskGate, declareAgentAskMethods } from "./agent-ask-gate.js"
export { ThreadActTool, declareThreadActMethods } from "./thread-act-tool.js"
export { SettingsTool, declareSettingsMethods } from "./settings-tool.js"
export { AppearanceTool, declareAppearanceMethods } from "./appearance-tool.js"
export { HarnessTool, declareHarnessToolMethods } from "./harness-tool.js"
export { AutomationTool, declareAutomationToolMethods } from "./automation-tool.js"
export { ThreadMoveTool, ThreadMoveAnswerSchema, declareThreadMoveMethods, registerThreadTools, threadToolText } from "./thread-move-tool.js"

/** The rewind budget's first pass after the host starts, with Settings › Maintenance's first collection. */
const REWIND_BUDGET_FIRST_MS = 10 * 60_000

/** Live turns and their journals, headless native runs, and who owns each conversation. */
export interface Conversations {
  snapshotBudget?: SnapshotBudget
  live: LiveConversations
  scratchQuietSince(thread: import("../contracts/thread-identity.js").ThreadId): number | undefined
  finishedThreadAt(thread: import("../contracts/thread-identity.js").ThreadId): number | undefined
  /** Headless native runs, one writer per native session. */
  runs: NativeRuns
  /** This Thread continues on that harness: the one way there, whoever asks. */
  continueOn: ContinueOn
  /** The Threads each Thread leads, and the runs they follow; none where the Thread store didn't open. */
  agents?: Agents
  /** Deliberate Apexes, their plans and rules, and the person's layered rules; none where the Thread store didn't open. */
  apexes?: Apexes
  /** Which Apex a draft belongs to, by the person's utility model (`contracts/routing.ts`); with the Apexes. */
  router?: ApexRouter
  /** Where each routed task went and who moved it since (`RoutingRecords`); with the Apexes. */
  routing?: RoutingRecords
  /** Which Apex a Thread of its own belongs to, and an Apex's latest work elsewhere (`ApexBelonging`); with the Apexes. */
  belonging?: ApexBelonging
  /** An automation's `to`, applied as a run starts (`AutomationRoutes`); with the Apexes. */
  automationRoutes?: AutomationRoutes
  /** The next prompt a Thread's empty composer offers (`PromptSuggestions`); none on a host given no switch for it. */
  suggestions?: PromptSuggestions
  native: NativeRequests
  /**
   * What the last host left, taken up after the conversations open: the turns its exit cut short continued
   * (`continueRestartedInSlices`), then its Fins resumed (`Agents.resumeInSlices`), each conversation read in first a
   * slice at a time and after every window's own reads. Nothing waits on it to answer a window; a harness's launch
   * waits on it (`HarnessAccounts.gateLaunches`), so none starts before what the last host left is in place.
   */
  resumed: Promise<void>
  settleJournals(): Promise<void>
  continuation: ContinuationPlanner<unknown>
  /** Replies with their history as pages, for clients that page it. */
  history: LiveHistoryReader
  /** A call about a conversation another host owns is answered there. */
  route(channel: string, args: unknown[]): Promise<ConversationRoutingResult>
  /**
   * This device's checkout of a Git remote, found or cloned (`PlacedCheckouts`): where a Fin placed here, or a Thread
   * another device starts here, works.
   */
  checkouts: PlacedCheckouts
  projectLinks: ProjectLinks
  /** What another device clones to start a Thread of a folder there (`FolderSource`). */
  folderSource(folder: string): Promise<FolderSource>
  /** Each folder's project identity on every device (`project-identities.ts`): the rail, the listing and the index's. */
  projectCoordination: ProjectCoordinationStore
  projectApexes: ProjectApexes
  projectIdentities: ProjectIdentities
  /** What credits Mako, and no harness, on each agent commit and pull request (`commit-attribution.ts`). */
  commitAttribution: CommitAttribution
  /** A harness's id as people read it, as the registry labels it. */
  harnessLabel(harness: string): string
  /** Where each harness stands on an Apex's native spawns, for Diagnostics. */
  nativeRouting(): Promise<NativeRoutingReading[]>
  /**
   * What a reply to the session at `path` will do, for a session its
   * harness deleted that Mako keeps the records of: restore and resume
   * natively, or wait for the update the restore gate asks for. Reads, never
   * writes; the restore applies the same rule (`restoreGate`).
   */
  restorePlan(path: string): Promise<RestorePlan>
  /** Every host's conversations, once the socket can carry their events. */
  share(send: ConstructorParameters<typeof SharedConversations>[1]): void
  /** Stops the conversations; the native requests and the harnesses' own sessions stop after them. */
  stop(): Promise<void>
}

export interface ConversationsDeps {
  /** The project folders the account recorded, which keep their identities on every device (`ProjectIdentities`). */
  recordedProjectFolders?: ProjectFolderBook
  /** The proof a Session's agent is started with (`MAKO_SESSION_PROOF`, `SessionProofs`); none where no key is kept. */
  sessionProof?(session: string): string | undefined
  /** The active account's layers and lessons, or the local files when signed out. */
  rulesRoot?(): string
  /** A signed-in device can recognize its own memory edits without naming the device to a Thread. */
  memoryDevice?(): string | undefined
  memoryDevices?(): Promise<readonly { id: string; name: string }[] | undefined>
  /** The rules file changed here: the account's rules look runs soon. */
  rulesEdited?(): void
  /** The folders whose rules stay on this device, for Settings to say so. */
  rulesStaying?(): readonly string[]
  /** An agent's change to a rule layer, applied or proposed as the person's switch says (`RuleProposals`). */
  ruleProposals?(): RuleProposals | undefined
  /** An agent's merge of the person's lessons, always proposed (`MemoryProposals`). */
  memoryMerges?(): MemoryMerges | undefined
  /** Every saved journal's listing, read ahead on worker threads (`listJournalsAhead`); listed here when none, or one left out. */
  journals?: Promise<ReadonlyMap<string, ListedJournal> | undefined>
  /** The person's variables' values this host holds, hidden in every update a conversation records (`redactHeld`). */
  heldRedaction?(): HeldRedaction | null
  /**
   * The harness processes this host started, each with the conversation that owns it (`ProviderChildren.processes`):
   * what a run an agent's shell started is found under where no process's environment can be read (`lineageMarked`).
   */
  harnessProcesses?(): ReadonlyArray<{ pid: number; owner: string }>
  /** `thread_history`'s tools, built after conversations open: `agents_read`'s `search` reads through them. */
  history?: () => ThreadHistoryTools | undefined
  environment: HostEnvironment
  /** The host has begun to stop: what it takes up as it starts ends at its next step, left for the next host. */
  stopping?(): boolean
  /** Remote routing owns continued conversations, even after the local journal closes. */
  elsewhere?(conversation: string): boolean
  git: Git
  knownCheckout?(folder: string): boolean
  publicationOwner?: () => string | undefined
  checkWebStart?: LiveDependencies["checkWebStart"]
  threads: Threads
  harnesses: Harnesses
  workspaces: Workspaces
  /** Lands a pull request, or takes one out of its queue, as a lead's `land` does (`PullLandings`; built after the conversations). */
  landing?: PullLander
  /** Git for Fins' pull requests beside their bases (built after the conversations). */
  pullBases?: AgentsDeps["pullBases"]
  /** A conversation's app check under way, heard as it ends (`EnvironmentTools.watchCheck`, built after the conversations). */
  watchCheck?(conversation: string, tier: "quick" | "full", onEnd: (words: string) => void, signal: AbortSignal, item: CheckWatch): Promise<boolean>
  /** The person's answer on a device to a conversation's call that waits for it (`RemoteControl.watchAsk`, built after the conversations). */
  watchDeviceAsk?(conversation: string, device: string, ask: string, onEnd: (words: string) => void, signal: AbortSignal): Promise<boolean>
  /** The conversation's app checks under way now (`EnvironmentTools.checksUnderWay`, built after the conversations). */
  checksUnderWay?(conversation: string): Promise<readonly { tier: "quick" | "full"; since: number }[]>
  /** One operation of a conversation's Thread on another of the person's devices (`RemoteControl.call`). */
  deviceCall?: AgentsDeps["deviceCall"]
  /** What a wait would run, asked of the person (`AgentAskGate`, built after the conversations). */
  commandAsk?: AgentsDeps["commandAsk"]
  /** What the conversation's Thread left running on other devices (`RemoteControl.left`). */
  deviceWork?(conversation: string): readonly { key: string; words: string }[]
  telemetry: HostTelemetry
  /** This host's start on its data root, which its epoch carries (`takeHostStart`). */
  start?: import("../base/host-start.js").HostStart
  /** A new conversation was written and placed, before its harness starts (`Dependencies.opened`). */
  opened?(conversationId: string): void
  dispatchHost?: LiveDependencies["dispatchHost"]
  ownProcessesClosed?: LiveDependencies["ownProcessesClosed"]
  /** Since when a conversation of this Mac's waits to hear its account before it runs a turn (`Dependencies.ownerCheck`). */
  ownerCheck?: LiveDependencies["ownerCheck"]
  workspaceBusy?: LiveDependencies["workspaceBusy"]
  emit(event: HostEvent): void
  /** What each agent can call: Mako's tools and Local Control. */
  tools: NonNullable<LiveDependencies["tools"]>
  /** The MCP servers the harnesses have for `cwd`, which a launch hands its agent. */
  mcpSnapshot: NonNullable<LiveDependencies["mcpSnapshot"]>
  revokeTools: NonNullable<LiveDependencies["revokeTools"]>
  rewindWriters?: LiveDependencies["rewindWriters"]
  suspendTools?: LiveDependencies["suspendTools"]
  controlInstructions: NonNullable<LiveDependencies["controlInstructions"]>
  slotHeld: NonNullable<LiveDependencies["slotHeld"]>
  /** A waiting move may go ahead; the moves are made after the conversations. */
  settled(conversationId: string): void
  /** A turn started. */
  turnStarted?(conversationId: string): void
  /** A steer reached the turn a conversation runs. */
  steered?: LiveDependencies["steered"]
  /** A turn ended in `cwd`, failed or stopped included. */
  turnEnded?(conversationId: string, cwd: string): void
  /** A conversation's work moved (running, waiting, finishing, none), with or without a batch (`LiveConversations.noteWork`). */
  workMoved?(conversationId: string): void
  /** Whether a conversation's agent asked to move into its worktree and the move hasn't happened yet. */
  movePending?(conversationId: string): "agent" | "person" | undefined
  /** The `mako` tools a conversation's agent was last listed (`AgentsDeps.toolsListed`). */
  toolsListed?(conversationId: string): ReadonlySet<string> | undefined
  /** Whether the person archived a conversation's Thread, which ends a Fin's work for good. */
  archived?(conversationId: string): boolean
  /** The attribution journal, for counting each turn's changes; undefined until it opens. */
  turnLedger?: LiveDependencies["turnLedger"]
  /** The attribution journal, for reviewing and undoing a turn; undefined until it opens. */
  turnReview?: LiveDependencies["turnReview"]
  /** Whether the host takes new work. */
  admission: Admission
  /** Held while a harness starts, so routine work waits for it. */
  foreground: Foreground
  /** What the host is doing, named (`base/event-loop.ts`): who reads a conversation in is counted to it. */
  work: HostWork
  /** Mako's streams of the live transports (`native-stream.ts`), which an entry's original reads; none on a host that keeps none. */
  streams?: string
  /** The host's write holds, which its harnesses share (`HarnessContext.writeHolds`). */
  writeHolds?: WriteHolds
  /** A cloud machine's host: nobody is at it to sign a harness in. */
  unattended?: boolean
  jobs: HostJobs
  /** Calls this host's own methods, as a client would: a child starts through `mako:live-start`. */
  invoke: HostMethods["invoke"]
  /** The person's model choices for Fins (Settings › Models) and what they use on each harness. */
  finDefaults?: Pick<FinDefaultsStore, "reading"> & Partial<Pick<FinDefaultsStore, "limitApproval">>
  autoResetEnabled?(): boolean
  /** The person's own prices for models no list names (the `usage.prices` preference), as each figure is worked out. */
  prices?(): OwnPrices | undefined
  /** On a cloud machine: the person's rules and lessons for a folder's project, from their account (`ApexesDeps.accountRules`). */
  accountRules?(folder: string): ProjectRules | undefined
  /** The person's own instruction files for cloud machines, once they said so (`AgentsDeps.globalInstructions`). */
  globalInstructions?(): Promise<readonly GlobalInstructionFile[] | undefined>
  /** On a cloud machine: writes a placed Fin's instruction files under its home (`AgentsDeps.carryHome`). */
  carryHome?(files: readonly GlobalInstructionFile[]): Promise<void>
  /** The person's utility model for routing, and where its spend goes; none on a host with no utility models. */
  routing?: Pick<ApexRouterDeps, "model" | "record">
  /** The person's switch for next-prompt suggestions, their utility model and where its spend goes (`PromptSuggestions`). */
  suggestions?: Pick<PromptSuggestionsDeps, "enabled" | "model" | "record">
  /** This host's Threads as its list says them, named (`withThreadNames`): what a Thread's Apex is judged from. */
  belongingThreads?(): readonly BelongingThread[]
  /** This machine's build slots now, for a heavy suite's note (`build-slots-full`). */
  builds?(): { slots: number; holders: string[] }
  /** This device's Fins at once (`FinCapacity`); without it, `DEVICE_CEILING`. */
  finCapacity?: Pick<FinCapacity, "atOnce" | "observe" | "subscribe" | "read"> & Partial<Pick<FinCapacity, "warm" | "look" | "subscribeMemoryPressure" | "lowered">>
  /** Operations this device runs for another place's Threads (`LentHere`): each takes a Fin's place here. */
  lent?: () => number
  projectListing?(session: string): import("@mako/protocol/thread-listing").ListedSession | undefined
  projectRecipient?(conversation: string): import("@mako/protocol/thread-listing").ListedSession | undefined
  /**
   * The Mako account this host is signed in to, through which it reaches the person's other devices: with it a Fin can
   * be placed on one, and one placed here reports to its Apex's device. Without it Fins start here only.
   */
  account?(): Pick<CloudAccount, "projectAccount" | "onThreadListings" | "desktopGitRead" | "deviceId" | "devices" | "session" | "heldCloudFinLimits" | "holdsTreeNotices" | "postTreeNotice" | "treeEdge" | "apiRunBound" | "apiRunHanded" | "carriesTree" | "holdsApexMail" | "postApexMail" | "accountId" | "cloudHarnesses" | "reserveCloudFin" | "startCloudFin" | "cancelCloudFin"> | undefined
  /** The person's Apexes the account lists, every device's and the cloud's, as an Apex reaches them by mail (`AccountApex`). */
  accountApexes?(): readonly AccountApex[]
  /** That list read again where it's read over the network (a cloud machine's, `MachinePeers`), before a send or a list needs it. */
  readAccountApexes?(): Promise<void>
  /** The automations an Apex owns that are paused, and why (`Automations`, once it's open). */
  pausedAutomations?(apex: { thread: string; handle: string; name: string }): readonly { name: string; why: string }[]
  /**
   * On a cloud machine: its link to the account, null until its agent gave one. With it a Fin here posts its notices
   * to the account on the machine's credential (`accountNotices`): a machine has no device's sign-in to reach its
   * Apex's device with.
   */
  machineNotices?(): NoticeLink | null
  treeConsent?: Parameters<typeof deviceTree>[1]
  /** What signs this device's calls on its Fins elsewhere, under the grant that device gave (`placeLink`). */
  deviceSigner?: DeviceCallSigner
  /** A relayed call of a cloud Apex on its Fin here, held to this device's grant (`AgentsDeps.relayedTrust`). */
  relayedTrust?: AgentsDeps["relayedTrust"]
  /** On a cloud machine: what its Apex's calls to its Fins on devices are signed with (`MachineRunner`). */
  machineRunner?: RunnerSigner
  /**
   * The account's cloud Fin calls, given only to a proof's isolated host (`HostConfig.cloudFinProof`): with them cloud
   * Fins open here (`AgentsDeps.cloudFins`); absent, `place: cloud` is refused as it ships.
   */
  cloudFinProof?(): CloudFinAccount | undefined
}

/** What a proof host's cloud Fins ask of its account. */
type CloudFinAccount = Pick<CloudAccount, "cloudHarnesses" | "reserveCloudFin" | "startCloudFin" | "cancelCloudFin">

/**
 * A host's cloud Fins, through the account it's signed in to: each call says why when it isn't. Whether the account
 * starts one is its own word (its plan, its spend ceiling, a cloud that keeps them closed), said in each refusal.
 */
export function accountCloudFins(git: Git, account: () => CloudFinAccount | undefined): CloudFins {
  const call = <Name extends keyof CloudFinAccount>(name: Name): NonNullable<CloudFinAccount[Name]> => {
    const method = account()?.[name]
    if (!method) throw new Error("this host isn't signed in to an account that starts cloud Fins")
    return method
  }
  return {
    harnesses: async () => Object.keys((await call("cloudHarnesses")())?.harnesses ?? {}),
    // Every argument goes through: a start's workspace branch or base is what its source is captured at.
    capture: (folder, start) => captureFinSource(git, folder, start),
    reserve: (start) => call("reserveCloudFin")(start),
    start: (place) => call("startCloudFin")(place),
    cancel: (start) => call("cancelCloudFin")(start),
  }
}

export async function openConversations(deps: ConversationsDeps): Promise<Conversations> {
  const { environment, threads, harnesses, workspaces, emit } = deps
  const { catalog, memory, store } = threads
  const { host } = harnesses
  const dataRoot = environment.dataRoot
  // Agents' commits and pull requests credit Mako, and no harness (`commit-attribution.ts`).
  const commitAttribution = new CommitAttribution(join(dataRoot, "commit-attribution"))
  try {
    commitAttribution.install()
  } catch (error) {
    hostWarn("git", "Mako's commit hooks couldn't be written; agents' commits keep whatever credit their harness gives", { error: error instanceof Error ? error.message : String(error) })
  }
  // A pull request an agent opened or edited with its own `gh` is put right as its turn ends (`pull-request-credit.ts`).
  const pullRequestCredit = new PullRequestCredit({
    pushedBranch: async (cwd) => {
      const branch = await deps.git.output(cwd, ["branch", "--show-current"]).catch(() => "")
      if (!branch) return undefined
      const tracking = await deps.git.output(cwd, ["for-each-ref", "--count=1", "--format=%(refname)", `refs/remotes/*/${branch}`]).catch(() => "")
      return tracking ? branch : undefined
    },
    pulls: (cwd, branch) => openPullsFrom(cwd, branch),
    edit: (cwd, number, body) => editPull(cwd, number, { body }),
    on: () => commitAttribution.settings().on,
    log: (message, facts) => hostLog("git", message, facts),
  })
  // `live` is made below; the reader asks it only once a read arrives.
  const history = new LiveHistoryReader(catalog.page, catalog.entry, deps.streams === undefined ? undefined : { record: catalog.original, streams: deps.streams },
    (id) => live.held(id), (key, id) => live.coldViewReleased(key, id))
  // Every resume, from the rail, a reconnect or a wake, first puts a session its harness deleted back from Mako's records.
  const restoring = restoringResume({
    assess: (binding) => harnesses.assessResume(binding),
    ref: (path) => catalog.ref(path),
    heldElsewhere: (provider, nativeId) => memory?.heldBy(provider, nativeId)?.hostLabel ?? null,
    installed: (harness) => harnesses.updates.restoreRuntime(harness),
    restore: (path, installed) => catalog.restoreKept(path, installed),
    writers: (path) => catalog.recordWriters(path),
    foreign: (path) => catalog.foreignWrites(path),
    label: (harness) => harnessLabel(host, harness),
  })
  const assessResume = resumingUnder(memory ?? undefined, restoring)
  let agents: Agents | undefined
  let apexes: Apexes | undefined
  let router: ApexRouter | undefined
  let routing: RoutingRecords | undefined
  let belonging: ApexBelonging | undefined
  let automationRoutes: AutomationRoutes | undefined
  /**
   * Makes again the Thread worktree conversation `id` is about to run in, at `cwd`, when it's gone (`remakeGone`): one
   * Mako retired from under a finished Fin, or one removed outside Mako, by hand or by `git worktree prune`. It says in
   * the transcript how that went, once, in a quiet line: the person reading the Thread sees where it works now and what
   * the folder lost, or, for a Fin's, why it isn't in a worktree of its own. A failure for any other worktree is said by
   * the hold its messages wait under (`FolderHold`). Undefined, nothing asked of Git, for a folder that's there and no
   * retired worktree held: every start asks.
   */
  const remakeWorktree = (id: string, cwd: string): Promise<WorktreeRestored | undefined> | undefined => {
    const worktrees = workspaces.worktrees
    const retired = threads.store?.retiredWorktrees().some((each) => cwd === each.path || cwd.startsWith(`${each.path}/`)) ?? false
    if (!worktrees || !localFolderPath(cwd) || (!retired && existsSync(cwd))) return undefined
    return worktrees.remakeGone(cwd).then((restored) => {
      if (restored?.kind === "restored")
        live.recordNote(id, "Worktree made again", retired
          ? `Mako removed this worktree after its ${FIN_WORD} finished, and made it again at ${restored.path} ${restored.note}`
          : `This Thread's worktree was removed outside Mako, so Mako made it again at ${restored.path} ${restored.note}`)
      else if (restored && retired) live.recordNote(id, "Worktree couldn't be made again", `Mako removed this worktree after its ${FIN_WORD} finished: ${restored.why} It goes on in its project's folder where its harness resumes there.`)
      return restored
    }, (error) => {
      hostWarn("worktrees", "a Thread's worktree couldn't be made again", { conversation: id, error: error instanceof Error ? error.message : String(error) })
      return undefined
    })
  }
  const workspaceSnapshots = new WorkspaceSnapshots(deps.git, join(dataRoot, "workspace-snapshots"))
  if (workspaces.liveHistory) workspaceSnapshots.followHistory(workspaces.liveHistory)
  const settlement = new SnapshotSettlementReader(join(dataRoot, "conversations"), id => deps.elsewhere?.(id) ?? false, (id) => live.requests(id))
  workspaceSnapshots.followSettlement(() => settlement.read())
  // Hourly, and first a while after the host starts: a store over its budget is brought under it whether or not a turn
  // settles. The first pass came an hour in, so a store an update made evictable waited for work to start it.
  deps.jobs.every("settled rewind snapshot budget", 60 * 60_000, () => workspaceSnapshots.budget.maintain(), { firstAfterMs: REWIND_BUDGET_FIRST_MS })
  const listed = await listJournals(join(dataRoot, "conversations"), await deps.journals)
  // Idle providers stay warm by this machine's memory, where the host reads it; two of them where it doesn't.
  const capacity = deps.finCapacity
  const warmProviders = capacity?.warm && capacity.look && capacity.subscribeMemoryPressure
    ? watchWarmProviders({ jobs: deps.jobs, capacity: { warm: capacity.warm.bind(capacity), look: capacity.look.bind(capacity), subscribeMemoryPressure: capacity.subscribeMemoryPressure.bind(capacity) }, live: () => live })
    : undefined
  let suggestions: PromptSuggestions | undefined
  const contextRoom = new ContextRoom(join(dataRoot, "compaction-points.json"))
  const retirements = store ? new JournalRetirements() : undefined
  const live: LiveConversations = new LiveConversations({
    coldSettled: id => retirements?.state(join(dataRoot, "conversations", id + ".sqlite"))?.finished === true,
    listed,
    contextRoom,
    ...warmProviders,
    ...keepAccountsFresh({ jobs: deps.jobs, accounts: host.accounts, live: () => live }),
    agents: () => agents,
    promptSuggestions: () => suggestions,
    heldModels: (harness) => harnesses.profiles.held(harness)?.models,
    ...(deps.heldRedaction && { heldRedaction: deps.heldRedaction }),
    ...(deps.stopping && { stopping: deps.stopping }),
    ...(deps.builds && { builds: deps.builds }),
    unattended: deps.unattended,
    foreground: deps.foreground,
    work: deps.work,
    turns: deps.telemetry.turns,
    checkpointTimedOut: (waitedMs) => deps.telemetry.checkpointTimedOut(waitedMs),
    ...(deps.writeHolds && { writeHolds: deps.writeHolds }),
    opened: deps.opened,
    ownerCheck: deps.ownerCheck,
    workspaceBusy: deps.workspaceBusy,
    dispatchHost: deps.dispatchHost,
    memory: memory ?? undefined,
    ...(deps.start && { start: deps.start }),
    threads: threads.store ?? undefined,
    publicationOwner: deps.publicationOwner,
    checkWebStart: deps.checkWebStart,
    mcpSnapshot: deps.mcpSnapshot,
    workspaceSnapshots,
    rewindWriters: deps.rewindWriters,
    checkpoint: (path, provider) => {
      const sourceProvider = provider ?? catalog.ref(path)?.harness
      const driver = sourceProvider ? host.liveDrivers.get(sourceProvider) : undefined
      return driver?.resume.kind === "native" ? driver.resume.checkpoint(path) : Promise.resolve(undefined)
    },
    nativePath: (session) => catalog.nativePath(session),
    accountEnv: (binding) => host.accounts.bindingEnv(binding),
    signInState: (harness, account) => host.accounts.signInState(harness, account),
    signInProof: (harness, account) => host.accounts.signInProof(harness, account),
    signInSequence: harness => host.accounts.signInSequence(harness),
    signInEvents: listener => host.accounts.onSignedIn(listener),
    signInAllowed: id => {
      const summary = live.listed().find(summary => summary.session.id === id)
      const placed = threads.store?.journalPlacement(id)
      const edge = placed && threads.store?.edges().of(placed.thread)
      return !edgeStopped(edge) && summary !== undefined && !archivedByKeys(liveArchiveKeys(summary), threads.archives.hidden(), catalog.ref(summary.session.nativePath ?? ""))
    },
    children: catalog.childSource,
    harnessLabel: (harness) => harnessLabel(host, harness),
    resumeVerdict: assessResume,
    ownProcessesClosed: deps.ownProcessesClosed,
    projectFolderOfRemoved: (folder) => threads.origins.projectFolderOfRemoved(folder),
    folderMissing: (folder) => !isFolder(folder),
    restoreWorktree: (id, cwd) => (existsSync(cwd) ? undefined : remakeWorktree(id, cwd)),
    remakeWorktreeFrom: async (id, cwd, chosen) => {
      const made = await workspaces.worktrees?.remakeFrom(cwd, chosen)
      if (made?.kind === "restored") live.recordNote(id, "Worktree made again", `This Thread's project moved to ${chosen}, so Mako made its worktree again from there, at ${made.path} ${made.note}`)
      return made
    },
    settled: (id) => {
      workspaceSnapshots.budget.changed()
      deps.settled(id)
      agents?.moved(id)
    },
    turnStarted: (id) => {
      pullRequestCredit.turnStarted(id)
      deps.turnStarted?.(id)
      agents?.turnStarted(id)
    },
    steered: (id, steer) => deps.steered?.(id, steer),
    turnEnded: (id, cwd) => {
      void pullRequestCredit.turnEnded(id, cwd)
      deps.turnEnded?.(id, cwd)
    },
    workMoved: (id) => deps.workMoved?.(id),
    turnLedger: deps.turnLedger,
    turnReview: deps.turnReview,
    git: deps.git,
    admission: deps.admission,
    appPath: environment.appRoot,
    root: join(dataRoot, "conversations"),
    tools: deps.tools,
    threadEnvironment: (conversationId, title, cwd) =>
      workspaces.environments?.forLaunch(conversationId, title, cwd).then(
        (values) => {
          const session = threads.store?.journalPlacement(conversationId)?.session
          const commits = { hooks: commitAttribution.hooks }
          const sessionProof = session === undefined ? undefined : deps.sessionProof?.(session)
          return values && session ? { ...values, session, ...(sessionProof && { sessionProof }), commits } : values && { ...values, commits }
        },
        (error) => {
          hostWarn("threads", "a Thread's values could not be assigned; its agent starts without them", { conversation: conversationId, error: error instanceof Error ? error.message : String(error) })
          return undefined
        }
      ) ?? Promise.resolve(undefined),
    controlInstructions: deps.controlInstructions,
    slotHeld: deps.slotHeld,
    revokeTools: deps.revokeTools,
    suspendTools: deps.suspendTools,
    driver: (provider) => host.liveDrivers.get(provider),
    startable: (provider) => host.liveDrivers.startable(provider, environment.appRoot),
    accountRemoving: harnesses.accountRemoval.removing,
    history: catalog.page,
    historyPaged: (id, unchanged) => history.paged(id, unchanged),
    historyReleased: (id) => history.released(id),
    historyLoaded: (id) => history.loaded(id),
    historyHeld: () => history.coldBytes(),
    historyShown: (id) => history.shown(id),
    historyHolds: (key) => history.holds(key),
    staleHistory: (path, before) => catalog.page(path, before, undefined, { stale: true }),
    holdHistory: catalog.hold,
    historyAsOf: (path, asOf, before) => catalog.page(path, before, undefined, { asOf }),
    noteCarried: (harness, nativeId, folder) => noteCarried(makoRecords(environment.userRoot), harness, nativeId, folder),
    emit,
    planBuilt: (planId, build) => {
      try { workspaces.planBuilds.record(planId, build) } catch (error) {
        hostWarn("plans", "a built plan could not be recorded", { error: error instanceof Error ? error.message : String(error) })
      }
    },
  })
  if (deps.suggestions) {
    const store = threads.store
    suggestions = new PromptSuggestions({
      ...deps.suggestions,
      held: (conversation) => live.heldForSuggestion(conversation),
      // A Fin, or a run linked under a Thread, is driven by the Thread that leads it, never the person typing.
      personal: (conversation) => {
        const placed = store?.journalPlacement(conversation)
        return !placed || !store?.edges().of(placed.thread)
      },
      native: (harness) => host.liveDrivers.get(harness)?.promptSuggestions,
      shown: (conversation) => history.shown(conversation),
      offer: (conversation, suggestion) => live.offerSuggestion(conversation, suggestion),
    })
  }
  // A rewind the last host died in may have left the workspace part put back: said with the one thing that finishes it.
  await live.recoverRewinds().catch((error) => {
    hostWarn("turn-undo", "a rewind cut short couldn't be recovered", { error: error instanceof Error ? error.message : String(error) })
    emit({ type: "notice", level: "error", message: REWIND_CUT_SHORT, action: { label: "Finish the rewind", does: "recover-rewinds" } })
  })
  // An undo the last host died in the middle of is finished, or put back, from its saved plan.
  await live.resumeUndos().catch((error) => hostWarn("turn-undo", "an undo cut short couldn't be read", { error: error instanceof Error ? error.message : String(error) }))
  // Headless runs report to every window, and claim their session in the ledger while they run.
  const runs = new NativeRuns(host, emit, {
    admission: deps.admission,
    assessResume: (ref) => assessResume({
      id: ref.nativeId, provider: ref.harness, nativeId: ref.nativeId, path: ref.path,
      coveredBlocks: 0, includesBase: false,
    }),
    claimSession: (ref) => {
      if (!memory) throw new Error("Native session ownership is unavailable. Retry after the host reconnects.")
      const owner = randomUUID()
      memory.hold(ref.harness, ref.nativeId, owner)
      return () => memory.release(ref.harness, ref.nativeId, owner)
    },
    // A native reply runs with exactly these settings; the ledger keeps them
    // for a store that records none, the way a live session's report is kept.
    prepared: (ref, settings) => memory?.remember(ref.harness, ref.nativeId, { settings }),
  })
  const continueOn = continuing({
    live,
    resolveLaunch: (provider, cwd, tuning, changedModel, target) => harnesses.profiles.resolveLaunch(provider, cwd, tuning, {
      ...target,
      ...(changedModel && !deps.unattended && hostClient().startsWith(GATEWAY_CLIENT) && { fromDevice: true }),
    }),
    carried: (provider, cwd, tuning) => harnesses.profiles.carried(provider, cwd, tuning),
    resumesUnderAccount: (harness) => host.liveDrivers.get(harness)?.accountContinuation?.kind === "resumes",
    switched: (provider) => deps.telemetry.feature("harness.switched", provider),
  })
  // The person's other devices, reached through the account; a Fin placed here works in this device's checkout of its project.
  // A cloud machine has no device: the account relays its Apex's calls to the Fins it placed on devices (`machinePlaceLink`).
  const away: (PlaceLink & { close?(): void }) | undefined = deps.machineNotices ? machinePlaceLink(deps.machineNotices, fetch, deps.machineRunner) : deps.account && placeLink(deps.account, deps.deviceSigner)
  // A cloud machine's Fins in the cloud, through the account on its credential; its limits read from the start, so its
  // first Fin with no room here finds the cloud's room said.
  const machineFins = deps.machineNotices && !deps.cloudFinProof ? new MachineCloudFins(deps.machineNotices) : undefined
  void machineFins?.read()
  const folderRemote = (folder: string) => deps.git.output(folder, ["remote", "get-url", "origin"]).then((text) => text.trim() || undefined, () => undefined)
  // The project folder a folder stands for: a Thread's worktree of a project folder stands for that folder.
  const projectFolder = (folder: string) => {
    const made = threads.store?.worktrees() ?? []
    const found = worktreeIn(made, folder)
    const named = found ? projectFolderOf(found, folder, made) : folder
    return threads.origins.projectFolder(named) ?? named
  }
  // What another device clones for a folder, a project folder named as the person named it rather than its worktree's branch.
  const sourceOf = async (folder: string): Promise<FolderSource> => {
    const source = await folderSource(deps.git, folder)
    return source.kind === "project" ? { ...source, name: basename(projectFolder(folder)) } : source
  }
  const projectApexes = new ProjectApexes({
    store: () => threads.store ?? undefined,
    account: () => deps.account?.()?.accountId?.(),
    publicationOwner: deps.publicationOwner,
    project: projectFolder,
    archived: deps.archived,
    identity: folder => projectIdentities.identity(folder),
    authority: () => deps.account?.()?.projectAccount?.(),
    recipient: deps.projectRecipient,
    listing: deps.projectListing,
  })
  const projectIdentities = new ProjectIdentities({
    project: projectFolder,
    // A worktree of a project folder holds one checkout of each of its repositories, each with the folder as its project.
    projectFolders: () => (threads.store?.worktrees() ?? []).flatMap((worktree) => pathInside(worktree.project, worktree.repoRoot) && checkoutKey(worktree.project) !== checkoutKey(worktree.repoRoot) ? [worktree.project] : []),
    ...deps.recordedProjectFolders && { recorded: deps.recordedProjectFolders },
  })
  const unwatchProjects = deps.account?.()?.onThreadListings?.(notice => {
    if (notice === "account-changed") projectApexes.reset()
    if (notice === "linked" || notice === "account-changed" || !("event" in notice)) return
    if (notice.event.type === "sessions-listed") projectApexes.listed(notice.event.sessions)
    if (notice.event.type === "sessions-unlisted") projectApexes.unlisted(notice.event.sessions)
  })
  const checkouts = new PlacedCheckouts({
    knownCheckout: deps.knownCheckout,
    desktop: deps.machineNotices ? undefined : deps.account,
    git: deps.git,
    projects: join(environment.userRoot, "projects"),
    worktrees: () => threads.store?.worktrees() ?? [],
    known: () => live.summaries().flatMap(summary => summary.session.cwd ?? []),
    identity: (folder) => projectIdentities.identity(folder),
  })
  // The checks each repository's branches require, read once and kept: a pull request wait settles only once they ran.
  const requiredChecks = new RequiredChecks()
  const personHarnessOrder = async (): Promise<string[]> => {
    const saved = await deps.invoke("mako:harness-order-saved", [])
    return harnessOrder(z.array(z.string()).catch([]).parse(decodeRuntimeValue(saved)), host.profiles.list().map((loader) => loader.provider))
  }
  if (threads.store) {
    const harnessProcesses = deps.harnessProcesses
    agents = new Agents({
      ...(deps.history && { history: deps.history }),
      lastSleep: readLastSleep,
      // A run an agent's shell started is found by its marker where the environment reads, and by its lineage from the
      // conversation's harness where it doesn't (macOS 26's `ps -E` shows none): its Session is the conversation's.
      ...(harnessProcesses && {
        processes: {
          ...PROCESS_READS,
          marked: (variable: string, signal: AbortSignal) => variable !== SESSION_VARIABLE ? markedProcesses(variable, signal) : markedOrOwned(variable, harnessProcesses().flatMap(({ pid, owner }) => {
            const session = threads.store?.journalPlacement(owner)?.session
            return session ? [{ pid, session }] : []
          }), signal),
        },
      }),
      store: () => threads.store ?? undefined,
      catalog,
      jobs: deps.jobs,
      live,
      continueOn,
      startLive: async (harness, cwd, options) => {
        await deps.invoke("mako:live-start", [harness, cwd, options])
      },
      // On a cloud machine a Fin runs only on a harness that runs in the cloud: its fallback, a move and a start there alike.
      harnesses: () => host.liveDrivers.list().map((driver) => driver.provider).filter((harness) => !deps.unattended || runsInCloud(harnessCloud(host, harness))),
      cloud: (harness) => harnessCloud(host, harness),
      runs: (harness) => host.nativeRunners.get(harness) !== undefined,
      harnessLabel: (harness) => harnessLabel(host, harness),
      modes: (harness) => host.liveDrivers.get(harness)?.modes,
      ...(deps.movePending && { movePending: deps.movePending }),
      ...(deps.toolsListed && { toolsListed: deps.toolsListed }),
      ...(deps.archived && { archived: deps.archived }),
      finAccount: (harness) => deps.finDefaults?.reading().chosen[harness]?.account,
      finChoices: async (harness, cwd, account) => {
        const profile = account ? await harnesses.profiles.get(harness, false, cwd, account) : await harnesses.profiles.forSend(harness, cwd)
        const reading = deps.finDefaults?.reading()
        const saved = reading?.chosen[harness]
        const chosen = saved?.model ? { model: saved.model, ...(saved.options && { options: saved.options }) } : undefined
        const used = reading?.used[harness]
        return {
          models: profile.available ? profile.models : [],
          ...(profile.available && profile.settings && { recommended: profile.settings }),
          ...(chosen && { chosen }),
          ...(used && { used }),
        }
      },
      catalogOf: (harness) => harnesses.profiles.held(harness)?.models,
      limited: async (harness) => (await harnesses.accounts.limited(harness)) ?? undefined,
      standing: (harness, account) => harnesses.accounts.heldStanding(harness, account),
      price: (model, tokens, at) => priceEstimate(model, tokens, at, deps.prices?.())?.amount,
      finPolicy: () => deps.finDefaults?.reading().policy,
      ...(deps.globalInstructions && { globalInstructions: deps.globalInstructions }),
      ...(deps.carryHome && { carryHome: deps.carryHome }),
      finLoginName: (harness, choice) => harnesses.accounts.finLoginName(harness, choice),
      accounts: (harness, on, all, model) => harnesses.accounts.standing(harness, on, all, model),
      limitWindow: (harness, account, model, until) => harnesses.accounts.limitWindow(harness, account, model, until),
      connections: async (harness) => {
        const adapter = host.liveDrivers.get(harness)?.modelRoutes
        const named = adapter?.kind === "accepts" ? adapter.model : undefined
        if (adapter?.kind !== "accepts" || !named) return []
        return (await host.modelConnections.snapshot()).connections.map((connection) => ({
          id: connection.id,
          name: connection.name,
          enabled: connection.enabled,
          accepted: routeAccepted(adapter, connection.kind, connection.wire),
          models: connection.models.map((model) => ({ id: model.id, harnessModel: named(connection.id, model.id) })),
        }))
      },
      accountContinuation: (harness) => host.liveDrivers.get(harness)?.accountContinuation,
      ...(!deps.unattended && deps.finDefaults?.limitApproval && {
        limitApproval: () => deps.finDefaults!.limitApproval!(),
        verifyLimitAccount: (harness, account, login, model, source) =>
          harnesses.accounts.verifyLimitAccount(harness, account, login, model, source, deps.autoResetEnabled?.() !== false),
      }),
      runOut: () => deps.finDefaults?.reading().onRunOut ?? "ask",
      harnessOrder: personHarnessOrder,
      exiting: () => deps.admission.closed || deps.stopping?.() === true,
      ...(deps.lent && { lent: deps.lent }),
      ...(deps.finCapacity && {
        finLimit: () => deps.finCapacity!.atOnce(),
        finLowered: () => deps.finCapacity!.lowered?.(),
        capacity: { read: () => deps.finCapacity!.read() },
        observeCapacity: (working: number, mix: Readonly<Record<string, number>>, fins?: readonly { conversation: string; harness: string }[]) => deps.finCapacity!.observe(working, mix, fins),
      }),
      cloudLimits: () => cloudFinLimits(deps.account?.()?.heldCloudFinLimits?.() ?? machineFins?.held()),
      heldPulls: (repoRoot, branch) => workspaces.worktrees?.heldPulls(repoRoot, branch) ?? [],
      heldPullState: (key) => workspaces.worktrees?.heldPullState(key),
      restoreWorktree: (conversation) => {
        const cwd = live.session(conversation)?.cwd
        return cwd === undefined || existsSync(cwd) ? undefined : remakeWorktree(conversation, cwd)
      },
      readPull: (target) => readPull(target, undefined, requiredChecks),
      ...(deps.landing && { landing: deps.landing }),
      ...(deps.pullBases && { pullBases: deps.pullBases }),
      watchCheck: (conversation, tier, onEnd, signal, item) => deps.watchCheck?.(conversation, tier, onEnd, signal, item) ?? Promise.reject(new Error("Watch unavailable")),
      watchDeviceAsk: (conversation, device, ask, onEnd, signal) => deps.watchDeviceAsk?.(conversation, device, ask, onEnd, signal) ?? Promise.reject(new Error("Watch unavailable")),
      checksUnderWay: (conversation) => deps.checksUnderWay?.(conversation) ?? Promise.resolve([]),
      deviceWork: (conversation) => deps.deviceWork?.(conversation) ?? [],
      waitRuns: () => workspaces.waitRuns ?? undefined,
      ...(workspaces.keptServers && { leftServers: workspaces.keptServers }),
      ...(deps.deviceCall && { deviceCall: deps.deviceCall }),
      ...(deps.commandAsk && { commandAsk: deps.commandAsk }),
      changedFiles: async (child, cwd) => {
        const tree = threads.store?.worktrees().find((worktree) => worktree.thread === child)
        const edge = threads.store?.edges().of(child)
        // Worktree Fins have their own worktree folder; cloud/remote Fins run in their own dedicated clone folder (`cwd`).
        const dir = tree?.path ?? (edge?.remote ? cwd : undefined)
        if (!dir) return undefined
        const out = await deps.git.output(dir, ["status", "--porcelain", "-uall"]).catch(() => "")
        if (!out) return []
        return out
          .split("\n")
          .map((line) => line.slice(3).trim())
          .filter(Boolean)
          .map((entry) => (entry.includes(" -> ") ? entry.split(" -> ").at(-1)! : entry))
      },
      unlanded: async (child) => unlandedWork(deps.git, threads.store?.worktrees().filter((worktree) => worktree.thread === child) ?? []),
      ...(away && { away }),
      // A device's own record, read fresh from the account's list, for whether an API run's key reaches it.
      ...(away && !deps.machineNotices && {
        apiRunHere: async () => {
          const [devices, self] = await Promise.all([away.devices(), away.self()])
          const own = devices.find((device) => device.id === self)
          return own && { id: own.id, name: own.name, ...(own.apiRuns !== undefined && { apiRuns: own.apiRuns }) }
        },
        // What the account's runs say binds a placed Fin's lead's tree: a device holds a start to this, not to its word.
        apiRunBound: async (lead) => {
          const answer = await deps.account?.()?.apiRunBound?.(lead)
          if (answer === undefined) throw new Error("This device isn't signed in to Mako.")
          // A gateway from before the check: the start's own binding, at this device's ceiling.
          if (answer === "unserved") return undefined
          return answer.bound ? { bound: answer.bound, access: answer.access } : null
        },
        // Work an API run's tree handed an Apex on this device, told to the account so its answering turn's Fins placed
        // elsewhere are held to the run's key there.
        apiRunHanded: async (handed) => {
          const account = deps.account?.()
          const device = await account?.deviceId()
          if (!account?.apiRunHanded || device === undefined) throw new Error("This device isn't signed in to Mako.")
          const answer = await account.apiRunHanded({ device, ...handed })
          if (answer === "unserved") return "The account doesn't take handed work yet."
          return answer.held ? undefined : answer.why
        },
      }),
      ...(deps.machineNotices && { post: accountNotices(deps.machineNotices) }),
      // A device's own sign-in to the account, for its trees; a cloud machine has none, and posts on its machine's credential.
      // The machine an Apex moved to ends and keeps its Fins' records on its own credential, as its device did.
      ...(deps.machineNotices ? { tree: machineTree(deps.machineNotices) } : deps.account && { tree: deviceTree(deps.account, deps.treeConsent) }),
      // Mail between Apexes on different hosts: a device's on its own sign-in, a machine's on its machine's credential.
      ...(deps.machineNotices ? { mail: machineMail(deps.machineNotices) } : deps.account ? { mail: deviceMail(deps.account) } : {}),
      ...(deps.accountApexes && { accountApexes: deps.accountApexes }),
      ...(deps.readAccountApexes && { readAccountApexes: deps.readAccountApexes }),
      ...(deps.relayedTrust && { relayedTrust: deps.relayedTrust }),
      ...(deps.publicationOwner && { owner: deps.publicationOwner }),
      remoteOf: folderRemote,
      checkoutOf: (remote) => checkouts.find(remote),
      // A Fin started elsewhere from a project folder: this device's own folder of the project, or its repositories cloned.
      folderSource: sourceOf,
      projectIdentity: (folder) => projectIdentities.identity(folder),
      projectCheckoutOf: (project) => checkouts.findSameProject(project),
      verifySource: (folder, source) => verifyFinSource(deps.git, folder, source),
      // A device takes a Thread moved from another (`DeviceArrivals`); a cloud machine takes them from its cloud Thread alone.
      ...(deps.account && !deps.machineNotices && { deviceMoves: DEVICE_MOVES_VERSION }),
      instructionEdits: (folder) => instructionEdits(deps.git, folder),
      notes: new LeadNotes(environment.userRoot),
      contextRoom,
      threadData: (thread) => ThreadIdSchema.safeParse(thread).success ? workspaces.threadData?.path(ThreadIdSchema.parse(thread)) : undefined,
      // Cloud Fins, through the account a device is signed in to (a proof host's own account first), or on a cloud
      // machine through the account on the machine's credential: a Fin there with no room for it goes to a machine of
      // its own, held by the account to the Thread's key where it's an API run's.
      ...((deps.cloudFinProof || (deps.account && !deps.machineNotices)) ? { cloudFins: accountCloudFins(deps.git, () => deps.cloudFinProof?.() ?? deps.account?.()) } : machineFins ? { cloudFins: accountCloudFins(deps.git, () => machineFins) } : {}),
    })
    deps.finCapacity?.subscribe(() => agents?.capacityChanged())
    const engine = agents
    if (workspaces.worktrees) workspaces.worktrees.finPull = (child, url, head, stage, own, at) => engine.observeDelivery(child, url, head, stage, own, at)
    apexes = new Apexes({
      ...(!deps.machineNotices && { projectApexes }),
      store: () => threads.store ?? undefined,
      live,
      agents: () => engine,
      startLive: async (harness, cwd, options) => {
        await deps.invoke("mako:live-start", [harness, cwd, options])
      },
      defaultHarness: async (cwd) => {
        const live = new Set(host.liveDrivers.list().map((driver) => driver.provider))
        const order = (await personHarnessOrder().catch(() => [...live])).filter((harness) => live.has(harness))
        for (const harness of order)
          if ((await harnesses.profiles.forSend(harness, cwd).catch(() => undefined))?.available) return harness
        return defaultHarness(order)
      },
      worktrees: async (conversation, cwd, name) => (await workspaces.worktrees?.plannedCheckout(conversation, cwd, name)) !== undefined,
      ...(deps.archived && { archived: deps.archived }),
      userRoot: environment.userRoot,
      rulesRoot: deps.rulesRoot,
      memoryDevice: deps.memoryDevice,
      memoryDevices: deps.memoryDevices,
      ...(deps.rulesEdited && { rulesEdited: deps.rulesEdited }),
      ...(deps.rulesStaying && { rulesStaying: deps.rulesStaying }),
      emit,
      // The name a conversation's row shows from its harness's own record (its summary), as the rail reads it.
      sessionTitle: (conversation) => {
        const path = live.session(conversation)?.nativePath
        return path ? catalog.ref(path)?.title : undefined
      },
      ...(deps.accountRules && { accountRules: deps.accountRules }),
      roleRules: (role) => deps.finDefaults?.reading().policy[role] || undefined,
      ...(deps.accountApexes && { accountApexes: deps.accountApexes }),
      ...(deps.pausedAutomations && { pausedAutomations: deps.pausedAutomations }),
      ...(deps.ruleProposals && { rules: deps.ruleProposals }),
      ...(deps.memoryMerges && { merges: deps.memoryMerges }),
      ...(away && {
        devices: async () => {
          const [devices, self] = await Promise.all([away.devices(), away.self()])
          return devices.filter((device) => device.id !== self)
        },
      }),
    })
    agents.apexes = apexes
    apexes.migrate()
    const records = new RoutingRecords(join(dataRoot, "routing", "records.json"))
    routing = records
    if (deps.routing) {
      const made = apexes
      const store = () => threads.store ?? undefined
      // The Threads here that lead Fins without a profile: the router reads them by their title and their Fins' work.
      const ledApexes = (): RoutableApex[] => {
        const kept = store()
        if (!kept) return []
        const parents = new Set(kept.edges().all.map((edge) => edge.parent))
        return [...parents].flatMap((thread) => {
          const id = ThreadIdSchema.safeParse(thread).data
          if (!id || kept.edges().of(id) || kept.apex(id)) return []
          const conversation = engine.conversationFor(id)
          const session = conversation ? live.session(conversation) : undefined
          if (!conversation || !session) return []
          const name = threadName(kept.thread(id)?.title ?? undefined, { title: session.title, harness: session.harness }, (harness) => harnessLabel(host, harness))
          return [{ thread: id, handle: threadHandle(id, session.cwd || undefined, kept.handleLength(id)), name, ...(session.cwd && { folder: session.cwd }), conversation }]
        })
      }
      // Its Fins' titles, newest first: the work it took lately, which says more of its area than an old description.
      const recent = (thread: string): string[] => {
        const kept = store()
        if (!kept) return []
        return [...kept.edges().children(thread)].sort((a, b) => b.createdAt - a.createdAt).slice(0, 3)
          .flatMap((edge) => kept.thread(edge.child)?.title ?? edge.asked.brief?.objective?.split(/[.\n]/, 1)[0] ?? [])
      }
      router = new ApexRouter({
        records: () => records,
        apexes: () => made.entries(),
        ledApexes,
        recent,
        working: (conversation) => live.session(conversation)?.status === "running",
        ...deps.routing,
      })
      const routed = router
      belonging = new ApexBelonging({
        store,
        threads: () => deps.belongingThreads?.() ?? [],
        apexes: () => [...made.entries(), ...ledApexes()].map((apex) => ({ ...apex, fins: recent(apex.thread) })),
        route: (ask, options) => routed.route(ask, options),
        attach: async (apex, thread, title) => {
          const led = made.profileOf(apex) ? undefined : { name: ledApexes().find((each) => each.thread === apex)?.name ?? title }
          const gathered = await made.gather(apex, [thread], true, "person", led)
          if ("refused" in gathered) return gathered
          const moved = gathered.moved[0]
          if (moved) return { filed: true, apex, name: led?.name ?? made.profileOf(apex)?.name ?? title, thread, fin: moved.name }
          const stayed = gathered.stayed[0]
          return { refused: stayed?.refused ?? "failed", why: stayed?.why ?? "It didn't move." }
        },
        link: async (apex, capture, title) => {
          const kept = store()
          const conversation = engine.conversationFor(apex)
          const placement = conversation ? kept?.journalPlacement(conversation) : undefined
          const ref = catalog.ref(capture)
          if (!kept || !placement || !ref) return { refused: "not-open", why: "That session isn't on this device any more." }
          const adopted = await engine.runs.adopt({ parentSession: placement.session, ref, origin: "linked", startedBy: kept.person() })
          if ("refused" in adopted) return adopted
          return { filed: true, apex, name: ledApexes().find((each) => each.thread === apex)?.name ?? made.profileOf(apex)?.name ?? title, thread: adopted.child, fin: adopted.name }
        },
        changed: (apex, told) => {
          engine.membersChanged(apex)
          if (told) engine.tellApex(apex, told)
        },
        placed: (thread) => made.placed([thread]),
        path: join(dataRoot, "routing", "belongs.json"),
      })
    }
    {
      const made = apexes
      const fins = agents
      const kept = threads.store
      automationRoutes = new AutomationRoutes({
        apexes: () => made,
        router: () => router,
        records: () => records,
        live,
        startFin: (caller, input) => fins.start(caller, input),
        sessionOf: (thread) => kept?.thread(ThreadIdSchema.parse(thread))?.sessions[0],
      })
    }
  }
  const native = new NativeRequests(join(dataRoot, "native-requests"), {
    read: (path) => catalog.readRef(path),
    running: (path) => runs.state(path)?.status === "running",
    execute: async (ref, text, tuning) => {
      const selected = await harnesses.profiles.resolveNativeLaunch(ref.harness, ref.cwd, tuning)
      await runs.resume(ref, text, { ...selected, captureOutput: true })
      const result = await runs.wait(ref.path)
      if (result.state.status !== "done")
        throw new Error(result.state.error ?? "Native execution did not complete")
    },
    changed: (requests) => emit({ type: "native-requests", requests }),
    // A native request that failed is shown on its own row (`native-requests`); its words are the log's.
    failed: (message) => hostWarn("native", "a native request failed", { error: message }),
    admission: deps.admission,
  })
  let shared: SharedConversations | undefined
  const continuation = createContinuationPlanner({
    assessResume: async (ref) => assessResume({
      id: ref.nativeId, provider: ref.harness, nativeId: ref.nativeId, path: ref.path,
      coveredBlocks: 0, includesBase: false,
    }),
    resolveOwner: async (ref) => shared
      ? shared.resolve(ref.harness, ref.nativeId, Boolean(ref.heldBy || ref.locked || (await catalog.activityNow())[ref.path]))
      : { kind: "unavailable", reason: "Session ownership is unavailable. Retry when the host reconnects." },
    ref: async (path) => catalog.list().find((ref) => ref.path === path) ?? (await catalog.readRef(path)) ?? undefined,
    live: (provider) => {
      const driver = host.liveDrivers.get(provider)
      // A start that fetches Mako's copy first still goes live: a copy not in place yet never routes a reply headless.
      return driver ? { available: host.liveDrivers.startable(provider, environment.appRoot), canResume: resumes(driver) } : null
    },
    nativeInstalled: (provider) => host.nativeRunners.get(provider)?.available() ?? false,
    running: (path) => runs.state(path)?.status === "running",
    external: async (path) => (await catalog.activityNow())[path]?.status ?? null,
    resumeRefusal: () => memory?.resumeRefusal()?.message ?? null,
  })
  // Each journal's settled state, read off the thread and kept until its file changes: the passes that retire scratch,
  // worktrees and records look at every Thread (`JournalRetirements`).
  const retirementThreads = store ? new WorktreeThreadState({
    store, dataRoot, memory,
    elsewhere: (id) => deps.elsewhere?.(id) ?? false,
    fin: (thread) => agents?.finishedThreadAt(thread),
    busy: (id) => live.atWork(id) || Boolean(live.held(id)?.requests.some(request => request.status === "queued" || request.status === "held" || request.status === "dispatching")),
    journal: (path) => retirements?.state(path),
  }) : undefined
  // What the last host left is taken up once the conversations are open, not before: read in as the host started, 45
  // Fins' journals kept every window waiting 12 s for the core (2026-12-02); nor before the first window's desk is
  // answered (`takeUpLeft`). The turns its exit cut short go on, if the person chose so, once their sessions reopen;
  // then its Fins resume.
  const resumer = agents
  const resumed = takeUpLeft(deps.foreground, { continueRestarted: () => live.continueRestartedInSlices(), resumeFins: resumer && (() => resumer.resumeInSlices()) })
  // Read before the first pass looks (a minute after the start), once what the start reads is read.
  void resumed.then(() => {
    const root = join(dataRoot, "conversations")
    retirements?.warm(journalIds(root).map((id) => join(root, `${id}.sqlite`)))
  })
  return {
    snapshotBudget: workspaceSnapshots.budget,
    commitAttribution,
    live,
    resumed,
    settleJournals: async () => retirements?.settled(),
    finishedThreadAt: (thread) => retirementThreads?.finished(thread),
    scratchQuietSince: (thread) => retirementThreads?.quietSince(thread),
    continueOn,
    runs,
    ...(agents && { agents }),
    ...(apexes && { apexes }),
    ...(router && { router }),
    ...(routing && { routing }),
    ...(belonging && { belonging }),
    ...(automationRoutes && { automationRoutes }),
    ...(suggestions && { suggestions }),
    native,
    continuation,
    history,
    route: (channel, args) => shared ? shared.route(channel, args) : Promise.resolve({ handled: false }),
    checkouts,
    projectLinks: new ProjectLinks(environment.userRoot),
    folderSource: sourceOf,
    projectApexes,
    projectIdentities,
    projectCoordination: new ProjectCoordinationStore(join(dataRoot, "project-coordination.sqlite"), {
      owner: () => {
        if (!deps.machineNotices) {
          const account = deps.publicationOwner?.()
          if (!account && hostClient().startsWith(GATEWAY_CLIENT)) throw new Error("Reconnect this account.")
          return account
        }
        const machine = deps.machineNotices()?.machine
        if (!machine) throw new Error("Reconnect this machine to read its project.")
        return "machine:" + machine
      },
      identities: folders => projectIdentities.identities(folders),
      listed: owner => {
        const store = threads.store
        if (!store) return []
        const allowed = owner && !deps.machineNotices ? store.publication(owner).conversations : undefined
        const edges = store.edges()
        const folders = new Map<string, string>()
        return live.summaries().flatMap(({ threadId, session, threadTitle, elsewhere }) => {
          if (!threadId || !session.cwd || elsewhere !== undefined || deps.archived?.(session.id) ||
              (allowed && !allowed.has(session.id))) return []
          const folder = folders.get(session.cwd) ?? projectFolder(session.cwd)
          folders.set(session.cwd, folder)
          return [{ threadId, sessionId: session.id, folder, title: threadTitle ?? session.title ?? "", parentThreadId: edges.of(threadId)?.parent }]
        })
      },
    }),
    harnessLabel: (harness) => harnessLabel(host, harness),
    nativeRouting: () => nativeRoutingReadings(host),
    async restorePlan(path) {
      const ref = catalog.ref(path)
      if (!ref) return { kind: "none" }
      await harnesses.updates.load()
      return restorePlan(ref, catalog.recordWriters(path), harnesses.updates.restoreRuntime(ref.harness))
    },
    share(send) {
      if (!memory) return
      shared = new SharedConversations(memory, send, {
        snapshot: (id) => live.snapshot(id),
        find: (provider, nativeId) => {
          const id = live.connectedSession(provider, nativeId)
          return id ? live.snapshot(id) : null
        },
      })
    },
    async stop() {
      unwatchProjects?.()
      projectApexes.reset()
      shared?.dispose()
      agents?.dispose()
      away?.close?.()
      await live.stop()
      await retirements?.stop()
      for (const driver of host.liveDrivers.list()) driver.stop?.()
      native.stop()
    },
  }
}

interface ConversationMethodsDeps {
  /** The answers and messages held for devices this computer can't reach now, after taking `cancel` back (`HeldWrites`). */
  heldWrites?(cancel?: WriteOf): Promise<HeldWrite[]>
  workspacePermission?: WorkspacePermission
  savedWorktree?(request: SavedWorktreeRequest): Promise<SavedWorktreeReply | null>
  projectSync?: ProjectSync
  /** The current account's publication on a personal device. */
  peerHistory?(): PeerHistoryAccess | undefined
  /** Where the `mako` command's refused calls are kept, beside those of the `mako` server (`mako:tool-told`). */
  toolRefusals?: Pick<ToolRefusals, "heard">
  /** Another device's call on its Fins here, held to the grant this device gave its Apex (`declareAgentMethods`). */
  agentCallTrust?: AgentCallTrust
  /** The values this host holds or held, hidden in what an agent writes through Mako's tools (`redactHeld`). */
  heldRedaction?(): HeldRedaction | null
  shownFile?: import("../media/index.js").TurnMedia["shownFile"]
  /** Whether a resolved path is a copy Mako kept of a file this conversation's records name (`ConversationMedia.kept`). */
  keptMedia?: (conversation: string, real: string) => Promise<boolean>
  conversations: Conversations
  /** Validates each launch's settings against the harness's discovered models. */
  profiles: HarnessProfiles
  threads: Threads
  workspaces: Workspaces
  movers: WorkspaceMovers
  lifecycle: ThreadLifecycle
  telemetry: HostTelemetry
  /** Reads the files a conversation names. */
  files: ConversationFiles
  /** Calls this host's own methods, as a client would. */
  invoke: HostMethods["invoke"]
  /** Calls one, answered here or not at all (`HostMethods.invokeHere`). */
  invokeHere: HostMethods["invokeHere"]
  /** The folder of the tab in front, where a fresh native run starts. */
  workspace(): Promise<string>
  emit(event: HostEvent): void
  /**
   * The mode the person chose for `harness` (`AccessChoiceStore.mode`), which a new session starts in when its start
   * names none, whoever asked for it: a window, the web app or a phone through this Mac's link.
   */
  accessMode?(harness: string): string | undefined
  /** The person started or sent on `harness` with `settings`: what their Fins there run on until they choose otherwise. */
  used?(harness: string, settings: SessionSettings | undefined): void
  /**
   * Mako's copy of `harness` in place for a start (`RuntimeUpdates.ready`): its models are read from it and it's what
   * launches, so a start waits for it, downloading it when nothing else is. Throws why it couldn't be put in place.
   */
  ownCopyReady?(harness: string): Promise<void>
  /** On a cloud machine: what a Thread arriving from a device needs (`mako:move-arrive`). */
  arrival?: MoveArrivalDeps
  /** On a cloud machine: what a Thread going back to its device needs (`mako:move-depart`). */
  departure?: MoveDepartureDeps
  /** On a slot of a person's own machine: the folders moves name, read as the slot's own (`SlotFolders`). */
  slotFolders?: SlotFolders
  /** On a person's device: a Thread arriving from another of the account's devices (`DeviceArrivals`). */
  deviceArrivals?: DeviceArrivals
  /** Brings back a conversation's journal from the account's backup when its file is gone; true once it's on disk (`JournalBackups.restore`). */
  journalRestore?(id: string): Promise<boolean>
}

const FINS_UNAVAILABLE: AgentRefused = { refused: "unavailable", why: "Fins need the Thread store, which didn't open on this host." }

/** Starting, continuing, steering and moving conversations, live or headless. */
export function declareConversationMethods(methods: MethodTable, deps: ConversationMethodsDeps): void {
  const { conversations, profiles, threads, workspaces, movers, lifecycle, telemetry, files, emit } = deps
  const { live, runs, native, continuation, history } = conversations
  const restored = restoreBeforeUse(live, deps.journalRestore)
  const localHost = !deps.arrival && !deps.slotFolders
  const sessionTarget = (id: string, session: LiveSessionState) => ({
    account: live.pinnedAccount(id, session.harness),
    nativeSessionModel: session.nativeId && localHost ? session.settings?.model : undefined,
  })
  declareTranscriptMethods(methods, { snapshot: (id) => live.historySnapshot(id), openThread: (path) => threads.catalog.open(path), label: (harness) => conversations.harnessLabel(harness) })
  const { worktrees, environments } = workspaces
  const worktreeMove = () => {
    if (!movers.worktreeMoves) throw new Error("Worktrees need the Thread store, which didn't open.")
    return movers.worktreeMoves
  }
  methods.handle("mako:snapshot-budget", () => {
    if (!conversations.snapshotBudget) throw new Error("Rewind storage is unavailable on this host.")
    return conversations.snapshotBudget.preview()
  })
  methods.handle("mako:snapshot-budget-set", async (value: import("../contracts/snapshot-budget.js").SnapshotBudgetSettings) => {
    if (!conversations.snapshotBudget) throw new Error("Rewind storage is unavailable on this host.")
    await conversations.snapshotBudget.configure(SnapshotBudgetSettingsSchema.parse(value))
    conversations.snapshotBudget.changed()
    return conversations.snapshotBudget.preview()
  })
  declareAgentMethods(methods, () => conversations.agents, deps.agentCallTrust, (value) => redactHeld(value, deps.heldRedaction?.()))
  // How a call of the `mako` command went, as it tells it after printing the answer: the harness is read from the
  // caller's Session, so the call counts with that conversation's calls through the `mako` server.
  methods.handle("mako:tool-told", (caller: AgentCaller, call: ToolCallTold) => {
    const conversation = caller.kind === "agent" ? threads.store?.conversationsOf(caller.session).at(-1) : undefined
    const harness = conversation === undefined ? undefined : live.session(conversation)?.harness
    deps.toolRefusals?.heard({ door: call.door, tool: call.tool, ...(call.code !== undefined && { code: call.code }), ...(conversation !== undefined && { conversation }), ...(harness && { harness }) })
  })
  declareApexMethods(methods, () => conversations.apexes, () => conversations.router, () => conversations.belonging)
  declareRoutingMethods(methods, { routes: () => conversations.automationRoutes, records: () => conversations.routing, router: () => conversations.router, apexes: () => conversations.apexes })
  methods.handle("mako:thread-continuation-resolve", (path: string) => continuation.resolve(path))
  methods.handle("mako:conversation-settings", () => live.conversationSettings())
  methods.handle("mako:commit-attribution", () => conversations.commitAttribution.settings())
  methods.handle("mako:commit-attribution-set", (change: { on: boolean }) => conversations.commitAttribution.set(change))
  methods.handle("mako:conversation-settings-set", (settings: ConversationSettings) => live.setConversationSettings(settings))
  methods.handle("mako:thread-owner-resolve", (path: string) => continuation.owner(path))
  methods.handle("mako:thread-continuation-plan", (path: string) => continuation.plan(path))
  methods.handle("mako:thread-restore-plan", (path: string) => conversations.restorePlan(path))
  methods.handle("mako:live-locate", (provider: string, nativeId: string) => live.connectedSession(provider, nativeId))
  methods.handle("mako:live-attach", async (path: string) => {
    const result = await continuation.resolve(path)
    if (result.transport === "unavailable") throw new RuntimeDisconnectedError(false)
    return result.transport === "attached" ? result.snapshot : null
  })
  methods.handle("mako:project-apex", (folder: string, account: string | null, expected?: string, link?: string) =>
    conversations.projectApexes.lookup(folder, account, expected, link))
  const startLive = async (harness: string, asked: string, options: LiveStartOptions, checkProject?: () => Promise<void>) => {
    // Only the account router can confirm a listed project. A disconnected router cannot turn it into a local start.
    if (options.listedProject) throw new Error("Reconnect to the project’s device before starting a Thread.")
    if (options.webSource && (options.resume || options.threadPath || options.parent || options.apex || options.apiRun || options.worktree || options.worktreeStart || options.device || options.cloud || options.purpose || !options.initialRequest))
      throw new Error("Open the project again to start a conversation.")
    // On a slot, a conversation begun in the cloud (a new tab of the Thread) names the device's folder: it's the slot's.
    const cwd = deps.slotFolders?.here(asked) ?? asked
    const began = performance.now()
    const trace = (stage: string) => {
      if (process.env.MAKO_STARTUP_TRACE === "1")
        console.info("[mako-startup]", JSON.stringify({ stage, elapsedMs: performance.now() - began }))
    }
    // A resume id is honoured only when the host's own plan reopens that
    // store live; renderer state that says otherwise is stale, not a vote.
    const continueOwned = async (resolved: Awaited<ReturnType<typeof continuation.resolve>>) => {
      if (resolved.transport !== "attached") throw new Error("The conversation owner is not ready")
      if (options.initialRequest) {
        const request = options.initialRequest
        const args = resolved.bindingId
          ? [resolved.conversationId, resolved.bindingId, request.id, request.text, request.attachments, options.tuning]
          : [resolved.conversationId, request.id, request.text, request.attachments, options.tuning]
        await deps.invoke(resolved.bindingId ? "mako:live-continue" : "mako:live-prompt", args)
        return new EncodedAnswer(await deps.invoke("mako:live-snapshot", [resolved.conversationId]))
      }
      if (options.goal !== undefined)
        return new EncodedAnswer(await deps.invoke("mako:live-goal", [resolved.conversationId, { kind: "set", ...options.goal }, options.tuning]))
      if (options.review !== undefined)
        return new EncodedAnswer(await deps.invoke("mako:live-review", [resolved.conversationId, options.review, options.tuning]))
      return resolved.snapshot
    }
    if (options.resume && options.threadPath) {
      const resolved = await continuation.resolve(options.threadPath)
      if (resolved.transport === "attached") return continueOwned(resolved)
      if (resolved.transport === "unavailable") throw new RuntimeDisconnectedError(false)
      if (resolved.transport !== "live" || resolved.provider !== harness || resolved.nativeId !== options.resume)
        throw new Error(resolved.transport === "refused" ? resolved.reason : "This native session cannot be resumed with the selected provider")
    }
    const remembered = options.resume ? threads.memory?.recall(harness, options.resume) : undefined
    // A new Thread in a worktree starts there, and a new Thread outside any
    // project in a chat folder of its own; a resume or a new tab of an
    // existing Thread runs where that Thread already does. Once its
    // worktree is removed, that's the project it was made from.
    const fresh = !options.resume && !options.session
    const landed = live.startFolder(harness, cwd, options)
    const chat = fresh && standsForNoProject(cwd) ? newChatFolder() : undefined
    if (options.worktree && !chat && !worktrees) throw new Error("Worktrees need the Thread store, which didn't open. Choose Project folder to work in the folder itself.")
    const making = options.worktree && fresh && !chat && worktrees
      ? worktrees.prepare(
          options.conversationId,
          cwd,
          options.title ?? options.displayPrompt ?? options.initialRequest?.text,
          options.worktreeStart ?? { kind: "newest" },
          (step) => emit({ type: "worktree-step", conversationId: options.conversationId, step })
        )
      : undefined
    // A conversation already open (a move's, opened as it arrived) answers as it stands: its start reads nothing again.
    const opened = Boolean(live.snapshot(options.conversationId))
    // Mako's copy of the harness is put in place while the worktree is made, since neither needs the other. Its models
    // are what the tuning is read against, so the start waits for it below; a failure is said there, not as it happens.
    const copying = opened ? undefined : deps.ownCopyReady?.(harness)
    void copying?.catch(() => undefined)
    // A worktree whose making fails gives itself back (`ThreadWorktreeService.prepare`).
    const worktree = making && worktrees ? await worktrees.unlessSkipped(options.conversationId, making) : undefined
    if (worktree) {
      trace("worktree")
      emit({ type: "worktree-ready", conversationId: options.conversationId })
    }
    const startCwd = worktree?.cwd ?? chat ?? landed
    try {
      await copying
      trace("copy")
      const device = fresh && !options.parent && deps.deviceArrivals && hostClient().startsWith(GATEWAY_CLIENT)
      const tuning = opened ? options.tuning : await profiles.resolveLaunch(harness, startCwd, options.tuning ?? remembered?.settings, {
        fromDevice: device ? true : undefined, account: options.account,
        // Only a verified resume can use the model the host recorded. A new pin needs its own listing.
        nativeSessionModel: options.threadPath && !options.account && !options.parent && !options.apiRun && localHost
          ? remembered?.settings?.model : undefined,
      })
      trace("profile")
      // A Fin's start is its Apex's choice, and a resume names no new one: neither says what the person uses.
      if (!options.parent && !options.resume) deps.used?.(harness, options.tuning)
      // A resume goes on in the mode its session ran in; a new session starts in the person's, unless its start said one.
      const modeId = options.modeId ?? (options.resume ? undefined : deps.accessMode?.(harness))
      // A Fin its Apex stopped while its worktree and profile were prepared writes no edge: its worktree goes back below.
      if (options.parent && !options.resume && conversations.agents && !conversations.agents.startWanted(options.parent.op)) throw new Error("The Thread that started it stopped it before it started.")
      if (checkProject) await checkProject()
      await live.start(
        harness,
        startCwd,
        { ...options, worktree: undefined, purpose: undefined, tuning, ...modeId !== undefined && { modeId } },
        undefined,
        options.purpose ? { kind: options.purpose, project: cwd } : undefined
      )
    } catch (error) {
      // A refused start gives its worktree back; one with anything in it stays, listed in Settings.
      if (worktree) await worktrees?.abandon(options.conversationId).catch(() => undefined)
      if (chat) discardChatFolder(chat)
      if (!(error instanceof SessionHeldError) || !options.threadPath) throw error
      const resolved = await continuation.resolve(options.threadPath)
      if (resolved.transport !== "attached") throw error
      return continueOwned(resolved)
    }
    trace("accepted")
    if (fresh || options.resume)
      telemetry.threadCreated({ harness, origin: fresh ? "new" : "resume", worktree: Boolean(worktree), ...(options.purpose && { purpose: options.purpose }) })
    if (worktree)
      void worktrees?.attach(options.conversationId).catch((error) =>
        hostWarn("threads", "a worktree could not be recorded against its Thread; the next list attaches it", { conversation: options.conversationId, error: error instanceof Error ? error.message : String(error) }))
    const snapshot = live.snapshot(options.conversationId)
    // The first listing can arrive after this answer. Only the owner knows which worktree was actually made.
    if (worktree && !opened && !options.parent && snapshot?.session.cwd === worktree.cwd && hostClient().startsWith("gateway:desktop:"))
      return { ...snapshot, rail: { project: { folder: cwd }, worktree: { branch: worktree.branch } } }
    return snapshot
  }
  methods.handle("mako:live-start", (harness: string, asked: string, options: LiveStartOptions) => {
    if (options.projectApexAccount === undefined) return startLive(harness, asked, options)
    if (!localHost || hostClient().startsWith(GATEWAY_CLIENT)) throw new Error("Open this project on its computer.")
    return conversations.projectApexes.start(asked, options, (input, check) => startLive(harness, asked, input, check))
  })
  methods.handle("mako:native-receipt", (id: string) => native.receipt(id) ?? null)
  methods.handle("mako:native-dismiss", (id: string) => native.dismiss(id))
  methods.handle("mako:native-edit-queued", (input: QueuedPromptEdit) => native.editQueued(input))
  methods.handle("mako:native-requests", () => native.list())
  methods.handle("mako:native-submit", async (input: NativeRequestInput) => {
    await continuation.assertNative(input.path)
    return native.submit(input)
  })
  methods.handle("mako:live-merge-fork", (id: string, mergeId: string) => live.mergeFork(id, mergeId))
  methods.handle("mako:live-rewind-preview", (id: string, requestId: string, position?: "before" | "after") =>
    live.previewRewind(id, requestId, position)
  )
  methods.handle("mako:live-turn-changes", (id: string, requestId: string, workspace?: string) => live.turnChanges(id, requestId, workspace))
  methods.handle("mako:live-turn-diff", (id: string, requestId: string, path: string, options?: { only?: boolean }) => live.turnDiff(id, requestId, path, options))
  methods.handle("mako:live-turn-hunks", (id: string, requestId: string, path: string, options?: { context?: number }) => live.turnHunks(id, requestId, path, options))
  methods.handle("mako:live-turn-writers", (id: string, requestId: string, path: string) => live.turnWriters(id, requestId, path))
  methods.handle("mako:live-turn-undo-preview", (id: string, scope: TurnUndoScope) => live.turnUndoPreview(id, scope))
  methods.handle("mako:live-turn-undo", (id: string, scope: TurnUndoScope, token: string) => live.turnUndo(id, scope, token))
  methods.handle("mako:live-rewind", async (id: string, input: RewindInput) => {
    const rewound = await live.rewind(id, input)
    telemetry.feature("turn.rewound", live.session(id)?.harness)
    return rewound
  })
  methods.handle("mako:live-rewind-recover", () => live.recoverRewinds())
  // Only the remote router starts transfers. Local messages keep the staged paths they already have.
  const localFiles: (id: string, files: PromptAttachment[], attempt: string) => PromptAttachment[] = (_id, files) => files
  const nothingUploading: (attempt: string) => void = () => undefined
  methods.handle("mako:prepare-prompt-files", localFiles)
  methods.handle("mako:cancel-prompt-files", nothingUploading)
  methods.handle("mako:prompt-upload", (input: PromptUpload) => live.uploadPrompt(input))
  methods.handle("mako:live-prompt-versions", (id: string) => live.promptVersions(id))
  methods.handle("mako:unopened-conversations", () => live.unopened())
  methods.handle("mako:live-action", async (id: string, input: LiveActionInput) => {
    // A steer's files are kept before it goes into the turn, as a message's are (`holdAttachments`).
    if (input.kind !== "steer" || !input.attachments?.length) return live.act(id, input)
    await live.holdAttachments(input.id, input.attachments)
    try {
      return await live.act(id, input)
    } finally {
      live.releaseAttachments(input.id)
    }
  })
  // A separate method advertises atomic queued steering to clients whose UI
  // can update while the shared host remains alive. Keep live-action for
  // existing clients and receipts written before this capability was named.
  methods.handle("mako:live-steer-queued", (id: string, input: Extract<LiveActionInput, { kind: "steer-queued" }>) => live.act(id, input))
  methods.handle("mako:live-action-acknowledge", (id: string, actionId: string) => live.acknowledgeAction(id, actionId))
  /**
   * The person's move onto the Thread's own branch (`input.move`): the conversation that goes on there, moved or
   * forked, or, when its Thread was busy and the move is queued to go once it's done (`WorkspaceMoves.choose`), the
   * conversation itself as it stands, still in its own folder. The desk reads that as queued; the move's card above the
   * composer cancels it, and the `workspace-moved` event says where it went.
   */
  const personMove = async (id: string, input: ForkInput) => {
    const chosen = await movers.moves.choose(id, input, (told) => worktreeMove().carry(id, { lead: true, tell: told, input }))
    if ("moved" in chosen) return chosen.moved
    const unmoved = live.snapshot(id)
    if (!unmoved) throw new Error("The conversation closed before it could move onto its own branch.")
    return unmoved
  }
  methods.handle("mako:live-fork", async (id: string, input: ForkInput) => {
    const fork = !input.worktree ? await live.historyReady(id).then(() => live.fork(id, input))
      : input.move ? await personMove(id, input)
        : (await worktreeMove().move(id, input)).conversation
    telemetry.feature("thread.forked", live.session(id)?.harness)
    return fork
  })
  methods.handle("mako:live-capture", (id: string, path: string) => live.capture(id, path))
  methods.handle("mako:live-transfer", async (id: string, input: TransferInput) => {
    const parsed = TransferInputSchema.parse(input)
    await live.holdAttachments(parsed.id, parsed.attachments)
    try {
      const transferred = await conversations.continueOn(id, { kind: "words", input: parsed })
      if (!transferred) throw new Error("This conversation is no longer available")
      return transferred
    } finally {
      live.releaseAttachments(parsed.id)
    }
  })
  methods.handle("mako:live-edit-queued", async (id: string, input: QueuedPromptEdit, intent?: "queue") => {
    if (intent === "queue") throw new Error(copyRefusals.returned)
    if (input.change.kind !== "edit" || !input.change.attachments?.length) return live.editQueued(id, input)
    // An edit can attach a new file. Keep its bytes under their hash just as a newly admitted prompt does.
    const key = randomUUID()
    await live.holdEditAttachments(id, input.requestId, key, input.change.attachments)
    try {
      return live.editQueued(id, input, key)
    } finally {
      live.releaseAttachments(key)
    }
  })
  methods.handle("mako:live-clear-queue", (id: string) => live.clearQueue(id))
  methods.handle("mako:live-sign-in-readiness", (id: string) => live.signInReadiness(id))
  methods.handle("mako:live-sign-in-resume", (id: string, anyway: boolean) => live.resumeSignIn(id, anyway))
  methods.handle("mako:live-folder-remake", (id: string) => live.folderRemake(id))
  methods.handle("mako:live-folder-choose", (id: string, folder: string) => live.folderChoose(id, folder))
  methods.handle("mako:live-earlier", (id: string) => live.earlier(id))
  methods.handle("mako:live-bind", (id: string, path: string) => live.bind(id, path))
  const localFin = (parent: string, thread: string) => {
    const placement = threads.store?.journalPlacement(parent)
    const location = placement && conversations.agents ? finLocation(placement, conversations.agents.roster(parent), thread) : null
    return peerLocation(deps.peerHistory, parent, location)
  }
  const workspaceLog = new WorkspaceLog()
  const artifacts = new PeerArtifacts({
    fin: localFin,
    access: deps.peerHistory,
    shown: deps.shownFile,
    toolImage: (id, path) => live.toolImage(id, path, history.imageRow(id, path)),
    snapshot: id => live.historySnapshot(id),
    data: thread => deps.workspaces.threadData?.path(thread),
    scratch: thread => deps.workspaces.scratch?.path(thread),
    parent: thread => threads.store?.edges().of(thread)?.parent,
    hide: text => redactHeld(text, deps.heldRedaction?.()),
  })
  methods.handle("mako:read-live-file", (id: string, path: string, purpose?: FileReadPurpose) => {
    const session = live.session(id)
    if (!session) throw new Error("That conversation is unavailable")
    const dataDir = environments ? () => environments.fileDataDir({ conversationId: id, cwd: session.cwd }) : undefined
    // Only a cloud machine has arrival. A desktop serves transcript copies here, even inside the checkout.
    const remote = hostClient().startsWith(GATEWAY_CLIENT)
    const kept = async (real: string) => live.keptPrompt(id, real) ?? Boolean(await deps.keptMedia?.(id, real))
    if (!remote) return files.read(session.cwd, path, dataDir, purpose, false, kept)
    if (deps.arrival) return workspaceLog.file("workspace", () => files.read(session.cwd, path, dataDir, purpose, true, kept))
    // Mako's copies of what a turn made are the person's to read on their other devices, not a shared page's viewer's.
    return workspaceLog.file("transcript", () => readPeerHistory(deps.peerHistory, id, () =>
      files.read(session.cwd, path, undefined, purpose, "transcript", shareReader() ? undefined : kept, artifacts.lookup(id, path, purpose))))
  })
  /** A conversation's folder, browsed from wherever its window is: another device's Files view. */
  const folderIndex = (id: string) => {
    const session = live.session(id)
    if (!session) throw new Error("That conversation is unavailable")
    return files.index(session.cwd)
  }
  methods.handle("mako:live-files-folders", (id: string, paths: string[], options?: FileFoldersOptions) => folderIndex(id).folders(paths, options))
  methods.handle("mako:live-files-find", (id: string, query: string, limit?: number) => folderIndex(id).find(query, limit))
  methods.handle("mako:live-files-grep", (id: string, query: string, options?: FileGrepOptions) => folderIndex(id).grep(query, options))
  // Only the desk's router can resolve a Fin on another host.
  const noRemoteFin: (parent: string, thread: string) => null = () => null
  methods.handle("mako:remote-fin", noRemoteFin)
  methods.handle("mako:live-fin", localFin)
  methods.handle("mako:live-snapshot", (id: string) => readPeerHistory(deps.peerHistory, id, async published => {
    await restored(id)
    const snapshot = await live.refreshedSnapshot(id)
    if (!snapshot || !published) return snapshot
    return publishedWork(hostHistoryPaging() ? history.capture(snapshot) : snapshot, published)
  }))
  methods.handle("mako:live-context-breakdown", (id: string) => live.contextBreakdown(id))
  // What the model saw in a turn: this computer's desk alone may ask (`LOCAL_ONLY` in `transport/callers.ts`).
  // Its readers load on the first trace asked for: few ask, and every start would carry them.
  methods.handle("mako:model-trace", async (target: ModelTraceTarget, turn: ModelTraceTurn) =>
    (await import("./model-trace.js")).readModelTrace(ModelTraceTargetSchema.parse(target), ModelTraceTurnSchema.parse(turn), {
      live: (id) => live.session(id) ?? undefined,
      saved: (path) => threads.catalog.ref(path),
      capability: (harness) => live.modelTrace(harness),
      hide: (value) => redactHeld(value, deps.heldRedaction?.()),
    })
  )
  // A window showing the Thread asks once its turn settles; one turn is asked about once, whoever asks.
  methods.handle("mako:live-suggest", (id: string) => conversations.suggestions?.ask(id) ?? null)
  // The newest pages each reader on another device was sent, which it names to have the next one packed against.
  const packedFor = new HistoryBases(undefined, OWNER_BASES_PER_KEY)
  methods.handle("mako:live-read", async (id: string, request: LiveHistoryRead) => {
    // The hint is how this answer crosses, never part of the read: nothing past here sees it.
    const { input, pack } = unpackedRead(LiveHistoryReadSchema.parse(request))
    const restoring = restored(id)
    if (restoring) await restoring
    const frame = await readPeerChunk(deps.peerHistory, id, input, (published, grant, scope) =>
      history.read(id, input, () => live.windowSnapshot(id), (passive, pageRequests) => live.coldView(id, { passive, pageRequests }),
        (view, known) => artifacts.offer(id, view, known), published, grant, scope))
    return pack ? packHistoryChunk(frame, input, pack, historyKey(hostClient(), id, input), packedFor) : frame
  })
  methods.handle("mako:live-state", (id: string) => live.session(id) ?? null)
  methods.handle("mako:live-continue", async (id: string, bindingId: string,
    requestId: string, text: string, attachments?: PromptAttachment[], tuning?: SessionSettings) => {
    const restoring = restored(id)
    if (restoring) await restoring
    const snapshot = live.snapshot(id)
    const binding = snapshot?.control?.bindings.find((item) => item.id === bindingId)
    if (!snapshot || !binding) throw new Error("The selected native session is unavailable")
    // Which binding is active is read as it's admitted: a move may land while the selection resolves.
    // A reply with no files reaches `continueOn` in this same turn, as it always did; one with files keeps them first.
    if (attachments?.length) await live.holdAttachments(requestId, attachments)
    try {
      const continued = await conversations.continueOn(id, { kind: "reply", reply: { bindingId, provider: binding.provider, requestId, text, ...(attachments && { attachments }), tuning: tuning ?? binding.tuning } })
      if (!continued) throw new Error("The selected native session is unavailable")
      return continued
    } finally {
      live.releaseAttachments(requestId)
    }
  })
  // `options.actor`: Mako's own words a move carries (a wait the move ended), drawn and read as Mako's, never the
  // person's. A host that answers `mako:move-ready` with `promptActor` takes it; the device sends none to one that doesn't.
  methods.handle("mako:live-prompt", async (id: string, requestId: string, text: string, attachments?: PromptAttachment[], tuning?: SessionSettings, options?: "queue" | "project" | { actor?: { kind: "service"; name: "turn-wait" } }, carried?: { project?: string; bindingId?: string; displayText?: string; hold?: "stop" | { at: number; after: string; since?: number } }) => {
    const checkProject = () => {
      if (options === "project") conversations.projectApexes.admit(id, carried?.project)
    }
    checkProject()
    const restoring = restored(id)
    if (restoring) await restoring
    const moving = conversations.agents?.pendingAccount(id)
    if (moving) {
      const result = await moving
      if ("refused" in result) throw new Error(result.why)
    }
    const session = live.session(id)
    if (!session) throw new Error("This conversation is no longer available")
    if (options === "queue") throw new Error(copyRefusals.returned)
    deps.used?.(session.harness, tuning)
    // The settings and the attachments' files are readied together; the message is admitted in one turn after both.
    const held = live.holdAttachments(requestId, attachments)
    const changed = tuning?.model && tuning.model !== session.settings?.model && deps.deviceArrivals && hostClient().startsWith(GATEWAY_CLIENT)
    const ready = Promise.all([stagedWait(id, "launch settings", () => profiles.resolveLaunch(session.harness, session.cwd, tuning, {
      ...sessionTarget(id, session), fromDevice: changed ? true : undefined,
    })), held]).then(([selected]) => selected)
    return live.admitInOrder(id, ready,
      (selected) => {
        checkProject()
        return live.submit(id, requestId, text, attachments, selected, options === "project" ? carried?.bindingId : undefined, carried?.displayText, options === "project" ? undefined : options?.actor,
          carried?.hold === "stop" ? { pause: "stop" } : carried?.hold ? { wake: carried.hold } : {})
      })
      .finally(() => live.releaseAttachments(requestId))
  })
  // A message or steer whose answer was lost, sent again once its sender's link is back: taken only by the process the
  // first went to, which answers a repeat by its id as it answered the first (`live-resend.ts`). It goes in as the
  // sender's own call would, with the same checks of who sent it, and only here: a conversation that moved away since
  // has its owner elsewhere, which may lack the first's receipt.
  methods.handle("mako:live-resend", (id: string, epoch: string, channel: ResentChannel, carried: ResentArgument[]) =>
    takeResent(live.epoch, id, epoch, carried, (args) => deps.invokeHere(channel, args, hostClient()), (requestId) => live.took(id, requestId)))
  // A message whose history its provider refused goes on in a new session with the conversation ("Continue with history").
  methods.handle("mako:live-continue-with-history", (id: string, requestId: string) => live.continueWithHistory(id, requestId) ?? null)
  // A failed message sent again at a time: a usage limit's reset.
  methods.handle("mako:live-hold-until", (id: string, requestId: string, input: { after: string; at: number }) =>
    live.holdUntil(id, requestId, input))
  // A turn Mako cut short, continued here as Mako: a handoff's turn on the machine it went to, or here when it stayed;
  // or one that ran as its device's cloud checkpoint was taken, on the machine a continue made of it (`machine-lost`:
  // the agent told its last step may not have finished). `stopped`: the background work the handoff stopped.
  methods.handle("mako:live-continue-turn", (id: string, requestId: string, input: { reason: "handed-off" | "machine-lost"; continues: string; stopped?: string[] }) =>
    live.continueTurn(id, { requestId, reason: input.reason, continues: input.continues, ...input.stopped?.length && { stopped: input.stopped }, actor: { kind: "service", name: "handoff" } }))
  methods.handle("mako:live-permission", (id: string, requestId: string, response: LivePermissionResponse) =>
    live.permission(id, requestId, response)
  )
  // What this host holds for devices it can't reach, for a window that stopped waiting or came back; taking one back first.
  methods.handle("mako:held-writes", (cancel?: WriteOf) => deps.heldWrites?.(cancel) ?? [])
  methods.handle("mako:live-mode", (id: string, modeId: string) => live.setMode(id, modeId))
  // Cancel the wait at admission. By the time the provider answers a newer turn may have armed another.
  const stopped = (id: string) => conversations.agents?.threadStopped(id, "stop")
  methods.handle("mako:live-cancel", (id: string) => live.cancel(id, "person", stopped))
  methods.handle("mako:live-cancel-request", (id: string, requestId: string | null) =>
    live.cancelCurrent(id, requestId, stopped))
  methods.handle("mako:live-stop-agent", (id: string, nativeId: string) => live.stopNativeAgent(id, nativeId))
  // Pause all, the person's: every turn here stops and every message waits, until Resume (all, or an Apex's own).
  methods.handle("mako:pause-all", async (): Promise<number> => (machineCall() ? 0 : live.pauseAll()))
  methods.handle("mako:pause-all-resume", (conversations?: string[]): number => (machineCall() ? 0 : live.resumeAll(conversations)))
  methods.handle("mako:pause-all-state", (): { at: number } | null => live.pauseAllState())
  // "Do this first" on a Fin's row, the person's alone: it's served as Now until its work ends.
  methods.handle("mako:agents-first", (conversation: string, nativeId: string): boolean => (machineCall() ? false : conversations.agents?.first(conversation, nativeId) ?? false))
  // Cancel on the row of a Fin whose pull request Mako is landing, the person's from any of their devices.
  methods.handle("mako:agents-land-cancel", async (conversation: string, nativeId: string): Promise<LandCancelled> => {
    if (machineCall() || !conversations.agents) return { late: "This host can't stop it." }
    return conversations.agents.cancelLanding(conversation, nativeId)
  })
  methods.handle("mako:live-goal", async (id: string, command: GoalCommand, tuning?: SessionSettings) => {
    const session = live.session(id)
    if (!session) throw new Error("This conversation is no longer available")
    const selected = tuning && await profiles.resolveLaunch(session.harness, session.cwd, tuning, sessionTarget(id, session))
    return live.goal(id, GoalCommandSchema.parse(command), selected)
  })
  methods.handle("mako:live-side-question", (id: string, command: SideQuestionCommand) =>
    live.sideQuestion(id, SideQuestionCommandSchema.parse(command)))
  methods.handle("mako:live-review", async (id: string, target: ReviewTarget, tuning?: SessionSettings) => {
    const session = live.session(id)
    if (!session) throw new Error("This conversation is no longer available")
    const selected = tuning && await profiles.resolveLaunch(session.harness, session.cwd, tuning, sessionTarget(id, session))
    return live.review(id, ReviewTargetSchema.parse(target), selected)
  })
  methods.handle("mako:live-close", (id: string) => {
    conversations.agents?.closed(id)
    return live.close(id)
  })
  methods.handle("mako:live-prewarm", (id: string) => live.prewarm(id))
  /**
   * Where no person's Mac starts cloud conversations (a cloud machine, the fixture desk): nothing is made ahead. On a
   * person's Mac the cloud router answers first (`CloudConversations.prepare`); these parameters are its.
   */
  const prepareNowhere: (folder: string, composingMs: number, launch?: CloudPrepareLaunch) => CloudPrepareOutcome = () => "none"
  methods.handle("mako:cloud-prepare", prepareNowhere)
  const offerNowhere: (folders: string[]) => CloudProjectsOffer = () => "none"
  methods.handle("mako:cloud-offer-projects", offerNowhere)
  /** Where no person's Mac starts cloud conversations, a folder starts nowhere but here; on a Mac, `CloudStartPlans` answers first. */
  const planNowhere: (folder: string) => CloudStartPlan = () => ({ kind: "away", why: "not-git" })
  methods.handle("mako:cloud-start-plan", planNowhere)
  /** Where no person's Mac moves Threads to the cloud (a cloud machine, the fixture desk); on a Mac, `CloudMoves` answers first. */
  const moveNowhere: (conversationId: string, move: string, handOff?: ThreadHandOff, to?: ThreadMoveTarget) => ThreadMoveOutcome = () => ({ kind: "kept-here", reason: "This Mako doesn't move Threads to the cloud." })
  methods.handle("mako:thread-move", moveNowhere)
  /** Where no person's Mac moves Threads to the cloud, nothing is weighed and the move itself says why it stays; on a Mac, `CloudMoves.harnessCheck` answers first. */
  const weighNothing: (conversationId: string) => ThreadHarnessCheck = () => ({ kind: "moves" })
  methods.handle("mako:thread-harness-check", weighNothing)
  /** Where no person's Mac continues another device's Threads in the cloud; on a Mac, `CloudContinues` answers first. */
  const continueNowhere: (conversationId: string, op: string) => ThreadContinueOutcome = () => ({ kind: "failed", reason: "This Mako doesn't continue Threads in the cloud." })
  methods.handle("mako:thread-continue", continueNowhere)
  const offerNoContinue: (conversationId: string) => ThreadContinueOffer = () => ({ offer: { offer: false, why: "no-cloud", detail: "This Mako doesn't continue Threads in the cloud." }, waiting: 0 })
  methods.handle("mako:thread-continue-offer", offerNoContinue)
  const noContinues: () => ContinueReading[] = () => []
  methods.handle("mako:continue-readings", noContinues)
  /** A cloud Thread's machine: on a person's Mac `CloudConversations` answers first; elsewhere there's none to say. */
  const noMachine: (conversationId: string, until?: number | null) => null = () => null
  methods.handle("mako:cloud-thread-machine", noMachine)
  methods.handle("mako:cloud-keep-awake", noMachine)
  const noDesktop: (conversationId: string, on?: boolean) => null = () => null
  methods.handle("mako:cloud-desktop", noDesktop)
  methods.handle("mako:cloud-machine-time", () => null)
  /** Handing agents at work to the cloud: on a person's Mac `CloudHandOffs` answers first; elsewhere there's nothing to hand. */
  const nothingToHand: () => HandOffCandidate[] = () => []
  methods.handle("mako:handoff-candidates", nothingToHand)
  const handNothing: (handOff: string, why: "quit") => HandOffResult[] = () => []
  methods.handle("mako:handoff", handNothing)
  const noHandOffs: HandOffSettings = { onSleep: false, checkpoints: false, unavailable: "This Mako doesn't hand agents to the cloud." }
  methods.handle("mako:handoff-settings", () => noHandOffs)
  const setNoHandOffs: (onSleep: boolean) => HandOffSettings = () => noHandOffs
  methods.handle("mako:handoff-settings-set", setNoHandOffs)
  const changeNoHandOffs: (change: HandOffChange) => HandOffSettings = () => noHandOffs
  methods.handle("mako:handoff-settings-change", changeNoHandOffs)
  const holdsNothing: () => string[] = () => []
  methods.handle("mako:handoff-away-held", holdsNothing)
  const runNothingHere: (conversationId: string) => number = () => 0
  methods.handle("mako:handoff-run-here", runNothingHere)
  /** This Mac's cloud checkpoints: on a person's Mac `CloudCheckpoints` answers first; elsewhere none are kept. */
  const keepsNone: () => CloudCheckpointItem[] = () => []
  methods.handle("mako:cloud-checkpoints", keepsNone)
  const deletesNone: (thread?: string) => boolean = () => false
  methods.handle("mako:cloud-checkpoints-delete", deletesNone)
  /** Keeping this Mac awake while agents work: on a person's Mac `KeepAwake` answers first; elsewhere there's no Mac to keep. */
  const noKeepAwake: KeepAwakeState = { settings: { on: false, lidClosed: false }, hold: { kind: "rest" }, unavailable: "This Mako doesn't keep a Mac awake." }
  methods.handle("mako:keep-awake", () => noKeepAwake)
  const setNoKeepAwake: (change: Partial<KeepAwakeSettings>) => KeepAwakeState = () => noKeepAwake
  methods.handle("mako:keep-awake-set", setNoKeepAwake)
  /** Where no person's Mac brings Threads back (a cloud machine, the fixture desk); on a Mac, `CloudReturns` answers first. */
  const returnNowhere: (conversationId: string, move: string, options?: ThreadReturnOptions) => ThreadReturnOutcome = () => ({ kind: "stayed", reason: "This Mako doesn't bring Threads back from the cloud." })
  methods.handle("mako:thread-return", returnNowhere)
  const checkNowhere: (conversationId: string, to: MoveTarget) => DeviceMoveCheck = () => ({ kind: "kept", reason: "This Mako moves Threads to the cloud, not to another device." })
  methods.handle("mako:thread-move-check", checkNowhere)
  /**
   * This device's checkout of a project's remote, found or cloned (`PlacedCheckouts`), asked by another of the person's
   * devices before it starts a Thread here (`LiveStartOptions.device`): the folder the start then names. The same
   * checkout a Fin placed here works in, so a clone under way for one is the other's too. The person's, never a
   * machine's: a cloud Thread's agent starts nothing on their computers this way.
   */
  methods.handle("mako:place-checkout", async (input: PlaceCheckoutInput): Promise<PlaceCheckout> => {
    if (machineCall()) throw new Error(NOT_THE_PERSON)
    const asked = PlaceCheckoutInputSchema.parse(input)
    if ("project" in asked) {
      if (!asked.project.members.every((member) => cloneableRemote(member.remote))) return { refused: "A repository of that project has a remote that's a folder on another computer, so it can't be cloned here." }
      return conversations.checkouts.findSameProject(asked.project)
    }
    if (!cloneableRemote(asked.remote)) return { refused: "That project's remote is a folder on another computer, so it can't be cloned here." }
    return conversations.checkouts.find(asked.remote)
  })
  /**
   * Whether this device could work in a project's remote, asked by another of the person's devices before it moves a
   * Thread here (`CloudMoves.check`): a checkout it has, or its Git reaching the remote. Clones nothing.
   */
  methods.handle("mako:place-reach", async (input: PlaceReachInput): Promise<PlaceReach> => {
    if (machineCall()) throw new Error(NOT_THE_PERSON)
    const { remote } = PlaceReachInputSchema.parse(input)
    if (!cloneableRemote(remote)) return { refused: "That project's remote is a folder on another computer, so it can't be cloned here." }
    return conversations.checkouts.reach(remote)
  })
  const sync = deps.projectSync
  const project = sync?.desktop
  methods.handle("mako:peer-workspace", async (request: PeerWorkspaceRead, proof?: JsonValue) => {
    if (!project || !deps.workspacePermission || !deps.peerHistory || !threads.store) throw new Error("Open this project on its computer.")
    return readPeerWorkspace(request, proof, {
      git: project.git, files, artifacts, store: threads.store, access: deps.peerHistory, permission: deps.workspacePermission,
      current: async () => await project.current(request, request.cwd) === true && live.session(request.source.conversation)?.cwd === request.cwd,
    })
  })
  methods.handle("mako:project-source", async (request: ProjectRequest, identity?: "candidate" | "paired" | "sync") => {
    if (!project || !deps.peerHistory || !threads.store) throw new Error("The project is no longer available.")
    return desktopProjectSource(project, conversations.projectLinks, deps.peerHistory, threads.store, request, identity)
  })
  const desktopOnly = () => !hostClient().startsWith("gateway:") && !hostSocketCall()?.sessionProof
  methods.handle("mako:project-apex-draft", (folder: string, account: string | null) => {
    if (!localHost || !desktopOnly()) throw new Error("Open this draft on its original device.")
    return conversations.projectApexes.localDraft(folder, account)
  })
  methods.handle("mako:project-apex-release", (folder: string, account: string | null, choice?: string) => {
    if (!localHost || !desktopOnly()) throw new Error("Open project details on the device that owns this Apex.")
    return conversations.projectApexes.release(folder, account, choice)
  })
  methods.handle("mako:saved-worktree", async (request: SavedWorktreeRequest) => {
    const started = performance.now()
    const result = desktopOnly() && deps.savedWorktree ? await deps.savedWorktree(request) : null
    const stage = result?.kind === "file" && result.from === "base" ? "base" : "saved"
    workspaceLog.note(request.file ? "file-open" : "worktree-copy", stage, result ? "ok" : "skipped", result ? undefined : "unavailable", { started })
    return result
  })
  methods.handle("mako:project-hints", async (scope: ProjectSyncScope) => {
    if (!sync || !desktopOnly()) return []
    sync.check(scope)
    return conversations.projectLinks.hints(scope)
  })
  methods.handle("mako:project-sync", async (scope: ProjectSyncScope, enabled?: boolean) => {
    if (!sync || !desktopOnly()) throw new Error("Open the project on this desktop.")
    return sync.setting(scope, enabled)
  })
  methods.handle("mako:project-link", async (request: ProjectRequest, local: string) => {
    if (!project || !sync || !desktopOnly()) return null
    const proof = await sync.source(request).catch(() => undefined)
    if (!proof) return null
    return conversations.projectLinks.resolve(project.git, local, proof,
      () => project.destination(proof), mode => sync.ask(proof, mode, true), project.folders).catch(() => null)
  })
  methods.handle("mako:project-here", async (request: ProjectRequest, approved?: ProjectPreview) => {
    if (!project || !sync || !desktopOnly()) throw new Error("Reconnect the project’s device to check its repositories.")
    return sync.here(request, approved)
  })
  /** What another device would clone of a folder: what a new Thread's place picker says of starting it there, and what the
   * web app and the phone ask before setting this device's project up on another. */
  methods.handle("mako:folder-source", async (folder: string): Promise<FolderSource> => {
    // The person's, from their own windows or devices: a cloud Thread's agent reads no folder of theirs this way.
    if (machineCall()) throw new Error(NOT_THE_PERSON)
    return conversations.folderSource(folder)
  })
  methods.handle("mako:project-staging", (request: StagingRequest) => conversations.projectCoordination.staging?.(request) ?? null)
  methods.handle("mako:project-coordination", (request: ProjectRead) => conversations.projectCoordination.read(request.threadId))
  methods.handle("mako:project-coordinate", (request: ProjectEdit) => conversations.projectCoordination.change(request.threadId, request.change))
  /** Folders' project identities, null where one has none: what the rail groups by and the account keeps choices by. */
  methods.handle("mako:project-identities", async (folders: string[]): Promise<Record<string, string | null>> => conversations.projectIdentities.identities(folders))
  /**
   * Before a device releases a Thread: on a cloud machine, once its folder is cloned; on another device of the account
   * (`from`), once the Thread's worktree is found or made there (`DeviceArrivals.ready`).
   */
  methods.handle("mako:move-ready", async (input: MoveReadyWire) => {
    const parsed = MoveReadyInputSchema.parse(input)
    if (parsed.from) {
      if (!deps.deviceArrivals) throw new Error(deps.arrival ? "A cloud machine takes a Thread from its cloud Thread, not from a device." : "This Mako takes no Thread from another device.")
      return deps.deviceArrivals.ready(parsed)
    }
    const arrival = deps.arrival
    if (!arrival) throw new Error("Only a cloud machine's host takes a Thread's move.")
    const slot = deps.slotFolders
    if (!slot) return readyForMove(arrival, parsed)
    const ready = await readyForMove(arrival, await slot.ready(parsed))
    // A slot whose folder isn't the device's takes no carry, so the device sends the checkout alone.
    if (slot.takesCarry()) return ready
    const alone: Awaited<ReturnType<typeof readyForMove>> = { ...ready }
    delete alone.carry
    return alone
  })
  /** Before a device releases a Thread: on a cloud machine, what was sent ahead staged here, so the hand-over is short. */
  methods.handle("mako:move-stage", async (input: MoveStageInput) => {
    const parsed = MoveStageInputSchema.parse(input)
    const devices = deps.deviceArrivals
    if (devices && await devices.knows(parsed.move)) return devices.stage(parsed)
    const arrival = deps.arrival
    if (!arrival) throw new Error("Only a cloud machine's host takes a Thread's move.")
    return stageMove(arrival, deps.slotFolders ? await deps.slotFolders.stage(parsed) : parsed)
  })
  /** A Thread arriving from a device: on a cloud machine, its checkout applied and its sessions' records written here. */
  methods.handle("mako:move-arrive", async (input: MoveArrivalWire) => {
    const arrival = deps.arrival
    if (!arrival) throw new Error("Only a cloud machine's host takes a Thread's move.")
    const parsed = MoveArrivalInputSchema.parse(input)
    return arriveMove(arrival, deps.slotFolders ? await deps.slotFolders.arrive(parsed) : parsed)
  })
  /** A Thread going back to its device: on a cloud machine, paused, its checkout and its sessions' records sent up. */
  methods.handle("mako:move-depart", async (input: MoveDepartureInput) => {
    const departure = deps.departure
    if (!departure) throw new Error("Only a cloud machine's host sends a Thread back.")
    const parsed = MoveDepartureInputSchema.parse(input)
    return departMove(departure, deps.slotFolders ? await deps.slotFolders.depart(parsed) : parsed)
  })
  /** A Thread's checkout on its cloud machine as it stands, for its device's worktree to follow: read, never released. */
  methods.handle("mako:move-follow", async (input: MoveFollowInput) => {
    const departure = deps.departure
    if (!departure) throw new Error("Only a cloud machine's host sends a Thread's checkout to follow.")
    const parsed = MoveFollowInputSchema.parse(input)
    return followMove(departure, deps.slotFolders ? await deps.slotFolders.follow(parsed) : parsed)
  })
  /** A Thread staying on its cloud machine after its departure: the device cancelled the return or gave it back. */
  methods.handle("mako:move-stay", (input: MoveStayInput) => {
    const departure = deps.departure
    if (!departure) throw new Error("Only a cloud machine's host takes a Thread back.")
    return stayMove(departure, MoveStayInputSchema.parse(input))
  })
  methods.handle("mako:move-bytes", (input: { move: string; scope: string; command: JsonValue }) => {
    if (!deps.deviceArrivals) throw new Error("Only a device can receive these move files.")
    return deps.deviceArrivals.bytes(input)
  })
  /** A Thread from another device of the account, handed over to carry through here (`DeviceArrivals.handOver`). */
  methods.handle("mako:move-hand-over", (input: DeviceHandOverWire) => {
    const devices = deps.deviceArrivals
    if (!devices) throw new Error("This Mako takes no Thread from another device.")
    return devices.handOver(DeviceHandOverInputSchema.parse(input))
  })
  /** This device's answer to a move from another, as its Thread store keeps it: claimed, refused, or none yet (null). */
  methods.handle("mako:move-answer", (input: DeviceMoveAnswerInput) => {
    const devices = deps.deviceArrivals
    if (!devices) throw new Error("This Mako takes no Thread from another device.")
    return devices.answer(DeviceMoveAnswerInputSchema.parse(input))
  })
  /** A move from another device refused here before it's claimed, or its claim if that came first. */
  methods.handle("mako:move-refuse", (input: DeviceMoveRefuseWire) => {
    const devices = deps.deviceArrivals
    if (!devices) throw new Error("This Mako takes no Thread from another device.")
    return devices.refuse(DeviceMoveRefuseInputSchema.parse(input))
  })
  methods.handle("mako:thread-run", (path: string) => runs.state(path))
  methods.handle("mako:thread-abort-run", async (path: string) => {
    const token = runs.stopToken(path)
    if (token) await lifecycle.stop({ kind: "native", path, token })
  })
  methods.handle("mako:provider-residency", () => live.residency())
  methods.handle("mako:agents-diagnostics", () => conversations.agents?.diagnostics() ?? null)
  /** What a conversation's Thread and its Fins spent, for the composer meter's popover (`Agents.threadSpend`); null with no Fins. */
  methods.handle("mako:agents-thread-spend", async (conversation: string) => (await conversations.agents?.threadSpend(conversation)) ?? null)
  /** The person moving a message their Apex passed on to another of its Fins (`Agents.redirect`). */
  methods.handle("mako:agents-redirect", (conversation: string, input: AgentsRedirectInput) =>
    conversations.agents?.redirect(conversation, input) ?? FINS_UNAVAILABLE)
  /** The person sending a task another Apex handed this one back to it, past the handback rule (`Agents.sendBack`). */
  methods.handle("mako:apex-send-back", async (conversation: string, request: string) =>
    machineCall() ? { refused: "access", why: NOT_THE_PERSON } satisfies AgentRefused : (await conversations.agents?.sendBack(conversation, request)) ?? FINS_UNAVAILABLE)
  /** The person writing to one of an Apex's Fins from the Apex's conversation, with no Apex turn (`Agents.direct`). */
  methods.handle("mako:agents-direct", (conversation: string, input: AgentsDirectInput) =>
    conversations.agents?.direct(conversation, input) ?? FINS_UNAVAILABLE)
  /** The person answering what one of an Apex's Fins asks them, from the Apex's Thread on any device (`Agents.respond`). */
  methods.handle("mako:agents-next-place", async (conversation: string, notice?: string) => {
    const next = await conversations.agents?.limitMoves.nextPlace(conversation, notice)
    return next ? { label: next.label, harness: next.harness, ...(next.choice && { choice: next.choice }) } : null
  })
  methods.handle("mako:agents-continue-next", async (conversation: string, id: string, choice?: LimitNoticeChoice) => await conversations.agents?.limitMoves.continueNext(conversation, id, choice) ?? false)
  methods.handle("mako:agents-wait-until", (conversation: string, id: string, until: LimitWaitUntil, choice: LimitWaitChoice) => conversations.agents?.limitMoves.waitUntil(conversation, id, until, choice) ?? false)
  /** Where a Thread a limit moved goes back to at the reset, when the person chose wait or ask (`Agents.backPlace`). */
  methods.handle("mako:agents-back-place", async (conversation: string) => await conversations.agents?.limitMoves.backPlace(conversation) ?? null)
  methods.handle("mako:agents-go-back", async (conversation: string) => await conversations.agents?.limitMoves.goBackNow(conversation) ?? false)
  /** Every place the person can click to from a limit, for a Thread or a tree's notice (`Agents.limitPlaces`). */
  methods.handle("mako:agents-limit-places", async (conversation: string, notice?: string) => await conversations.agents?.limitMoves.limitPlaces(conversation, notice) ?? null)
  /** The person's click on a Thread held by a limit, to one of those places (`Agents.continueAt`). */
  methods.handle("mako:agents-continue-at", async (conversation: string, id: string, place?: string) => await conversations.agents?.limitMoves.continueAt(conversation, id, place) ?? false)
  /** The person moving a Thread to another of its harness's accounts, limit or not (`Agents.switchAccount`). */
  methods.handle("mako:agents-switch-account", async (conversation: string, id: string, account: string, recovery?: LoginRecovery) => await conversations.agents?.limitMoves.switchAccount(conversation, id, account, recovery) ?? false)
  /** Before a message goes: whether its account is out, until when, and one with room (`Agents.accountRoom`). */
  methods.handle("mako:agents-account-room", async (harness: string, account?: string) => await conversations.agents?.limitMoves.accountRoom(harness, account) ?? null)
  methods.handle("mako:agents-respond", (conversation: string, input: AgentsRespondInput) =>
    conversations.agents?.respond(conversation, input) ?? FINS_UNAVAILABLE)
  methods.handle("mako:native-routing", () => conversations.nativeRouting())
  /** A window shows a conversation, visible and focused, or no longer does: its Apex's results go at once meanwhile (`ThreadViewers`). */
  methods.handle("mako:thread-watched", (conversation: string, watched: boolean): void => conversations.agents?.threadWatched(hostClient(), conversation, watched))
  /** The person's Stop waiting on a conversation's waiting line: the wait it names ends, waking no one (`Agents.stopWaiting`). */
  methods.handle("mako:live-wait-stop", (conversation: string, wait: string) =>
    conversations.agents?.stopWaiting(conversation, wait) ?? false)
}
export { MachineTool, declareMachineToolMethods } from "./machine-tool.js"
export { historyAccess } from "./history-access.js"
