import type { LoginRecovery } from "./limit-policy.js"
import type { ProjectMailRequest, ProjectMailView, ProjectCoordination, ProjectRead, ProjectEdit, StagingRequest, StagingView } from "./project-coordination.js"
import type { LimitApproval } from "./limit-policy.js"
import type { LandCancelled } from "./native-agents.js"
import type { CloudHistoryAnswer, CloudHistoryRequest } from "./cloud-history.js"
import type { ThreadIndexAnswer, ThreadIndexOlder, ThreadIndexOpen, ThreadIndexPage, ThreadIndexQuery } from "./thread-index.js"
import type { ProjectHere, ProjectPreview, ProjectRequest, ProjectSyncScope, SavedWorktreeReply, SavedWorktreeRequest } from "./synced-project.js"
import type { DeviceMcpAct, DeviceMcpRow } from "./device-mcp.js"
import type { WakeFacts, WakeWaited } from "@mako/protocol/wake"
import type { BackupEntry, BackupRestore } from "./backup-history.js"
import type { DeviceAccessView } from "./device-access.js"
import type { CloudStartPlan } from "./cloud-start.js"
import type { FolderSource } from "./place-checkout.js"
import type { PlaceHarnesses, PlaceInstall } from "./place-harnesses.js"
import type { DeviceFollowState, PlaceUpdate } from "./place-update.js"
import type { PlaceSignInInput, PlaceSignInStarted, PlaceSignInWaited } from "./place-sign-in.js"
import type { DeviceMoveCheck } from "./device-move-check.js"
import type { DeviceTrustAct, DeviceTrustActed, DeviceTrustView } from "./device-trust.js"
import type { MachineSetupCall, MachineSetupInput } from "./machine-setups.js"
import type { AccountUsageAnswer } from "@mako/protocol/account-usage"
import type { ThreadDesktop } from "@mako/protocol/machine-time"
import type { ManagedShare, OutputListing, OutputShareStart, ShareAudience, ShareListing } from "@mako/protocol/shares"
import type { ApiKey, ApiKeyCreate, ApiKeyCreated } from "@mako/protocol/public-api"
import type { CloudMachineTimeView, CloudThreadMachineView } from "./cloud-machines.js"
import type { CheckoutRefreshView } from "./checkout-refresh.js"
import type { SnapshotBudgetReport, SnapshotBudgetSettings } from "./snapshot-budget.js"
import type { AccountRoom, LimitNoticeChoice, LimitPlaces, LimitWaitChoice, LimitWaitUntil } from "./agents.js"
import type { CooldownReading } from "./limit-cooldown.js"
import type { ThreadScratchReport, ThreadScratchSettings } from "./thread-scratch.js"
import type { RemoteAppDemand, RemoteAppReply, RemoteAppSnapshot } from "./remote-app.js"
import type { FileFindResults, FileFolders, FileFoldersOptions, FileGrepOptions, FileGrepResults } from "./file-index.js"
import type { PromptVersionsByRequest } from "./live-conversations.js"
import type { UnopenedConversation } from "./unopened-conversations.js"
import type { AgentAskAnswer } from "./agent-asks.js"
import type { GitRemoteInput, GitRemoteResult, ExternalEditor, FileContents, FileReadPurpose, GitCommitEntry, GitCommitFile, GitDiff, GitFile, GitHubStatus, GitStatus, GitPushInput, PullRequest, SearchOptions, SearchResults, StagedFile, WorkspaceFile } from "./git-workspace-search.js"
import type { TurnFileHunks, TurnFileWriters, TurnUndoPreview, TurnUndoResult, TurnUndoScope } from "./turn-review.js"
import type { DiffComment, DiffCommentOwner, DiffCommentWrite } from "./diff-comments.js"
import type { AuthoringApplied, AuthoringCatalog, AuthoringChange, AuthoringPlan, AuthoringTarget, AuthoringView } from "./native-authoring.js"
import type {
  ThreadTarget,
  ThreadControls,
  ThreadArchiveSnapshot,
  ArchiveAnswer,
  ArchiveCommand,
  StopTarget,
} from "./thread-lifecycle.js"
import type { ThreadGroup } from "./thread-groups.js"
import type { SetupAct, SetupActOutcome, SetupView } from "./setup.js"
import type { ThreadPurpose } from "./thread-purposes.js"
import type { ThreadOrigin } from "./thread-origins.js"
import type { ThreadSplit } from "./thread-splits.js"
import type { ThreadMarkChange, ThreadMarkEntry } from "./thread-marks.js"
import type { CheckoutPreview, CheckoutReceipt, DonePreview, DoneReceipt } from "./done-preview.js"
import type { DoneBuildsPass, DoneBuildsReport } from "./done-builds.js"
import type { ThreadTitleEntry } from "./thread-titles.js"
import type { ProjectAppSetup } from "./project-app.js"
import type { WorktreeRetentionEdit, WorktreeRetentionReport, ThreadWorktrees, WorktreeBranch, WorktreeInventory, WorktreePull, WorktreeReview, WorktreeStartPoint, WorktreeSummariesHeld, WorktreeSummary, WorktreeRemoval, WorktreeRestored, WorktreeUpdate } from "./thread-worktrees.js"
import type { MergeMethod } from "./git-actions.js"
import type { PullRequestSearchRequest, PullRequestSearchResult } from "./pull-request-search.js"
import type { IssueSearchRequest, IssueSearchResult } from "./issue-search.js"
import type { BoardIssueDetail, BoardIssueRequest } from "./thread-issues.js"
import type { Board, BoardPullDetail, BoardPullRequest, BoardRequest } from "./project-pulls.js"
import type { ChatFolders } from "./chat-folders.js"
import type { ChangeUsage, LostVersion, ThreadChangeSummary } from "./thread-changes.js"
import type { FileReferenceSource, FileResolution } from "./file-references.js"
import type { MediaChecks, MediaConfirmation, PageBundleAction, PageBundleResult } from "./turn-media.js"
import type { MoveOutcome, WorkspaceMoveAnswer, WorkspaceMoveHold, WorkspaceMoveTarget, WorkspaceMoves } from "./workspace-moves.js"
import type { PlanBuild, PlanBuildClaim, PlanBuildTarget, PlanBuilds } from "./plan-builds.js"
import type { AccessChoices } from "./access-choices.js"
import type { JsonValue } from "./json.js"
import type { PreferenceName, PreferenceSnapshot, PreferenceValues } from "./preferences.js"
import type { ProjectSettingsChange, ProjectSettingsView } from "./project-settings.js"
import type { FinDefault, FinChoicesReading, FinPolicy, RoleRules, RunOut } from "./fin-tuning.js"
import type { CheckoutHeads } from "./checkout-heads.js"
import type { CloneAccepted, CloneRequest, CreateProjectRequest, FolderBrowse, FolderBrowseRequest, FoundCheckouts, FoundCheckoutsRequest } from "./projects.js"
import type { AppActionOutcome, AppMark, AppOutputChunk, AppOutputCursor, AppOutputKey, AppProbeView, AppSamplingDemand, AppSamplingReply, RoomView, ThreadAppView } from "./thread-app.js"
import type { ViewHintsStatus } from "./view-hints.js"
import type { ThreadPlacement } from "./thread-identity.js"
import type {
  LifecycleState,
  LifecycleCommand,
  UpdateBuildFrom,
  CheckoutUpdate,
  UpdateInstallation,
} from "./app-lifecycle.js"
import type { QueuedPromptEdit } from "./live-queue.js"
import type { GoalCommand } from "./live-goals.js"
import type { SideQuestionCommand } from "./live-side-questions.js"
import type { ReviewTarget } from "./live-reviews.js"
import type {
  CommitGenerationInput,
  CommitGenerationResult,
  UtilityConnection,
  UtilityConnectionInput,
  UtilityModelSettings,
  UtilityProvider,
  UtilityCatalogInput,
  UtilityCatalog,
} from "./utility-models.js"
import type { THREAD_TITLES, UtilityTask } from "./utility-work.js"
import type { ConnectionModel, LocalModelServer, ModelConnectionCheck, ModelConnectionCheckInput, ModelConnectionInput, ModelConnectionsSnapshot, ModelConnectionTest, ModelConnectionView } from "./model-connections.js"
import type { RewindInput, RewindPreview } from "./workspace-snapshots.js"
import type {
  DesktopNotification,
  NotificationDelivery,
  NotificationPermission,
} from "./notifications.js"
import type { NoticeRoute } from "./notice-route.js"
import type { LiveAction, LiveActionInput } from "./live-actions.js"
import type { SessionSettings } from "@mako/sessions/settings"
import type { EntryOriginal } from "@mako/sessions/record-original"
import type { RecordRef } from "@mako/sessions/entries"
import type { NativeRequest, NativeRequestInput } from "./native-requests.js"
import type { ForkInput, TransferInput } from "./conversation-control.js"
import type { HarnessDescriptor, ContextBreakdown, HarnessProfile, LivePermissionResponse, PromptAttachment } from "./providers-acp.js"
import type { LiveStartOptions, LiveSnapshot, LiveSummary, LiveRequest, SignInReadiness, SignInResume, FolderRecovery } from "./live-conversations.js"
import type { ConversationSettings } from "./turn-continuation.js"
import type { KeepAwakeSettings, KeepAwakeState } from "./keep-awake.js"
import type { LiveHistoryRead, LiveHistoryChunk } from "./live-history.js"
import type { ProviderConnection, ProviderConnectionAction } from "./provider-connection.js"
import type { CloudAccount, CloudBrowserSession, CloudDevice } from "./cloud-account.js"
import type { SyncStatus } from "./sync-status.js"
import type { SyncReadings } from "./sync-readings.js"
import type { SyncAreasReading } from "./sync-areas.js"
import type { TraceAnswer, TraceRequest } from "./log-trace.js"
import type { MakoFootprint } from "./mako-footprint.js"
import type { FileEventsService } from "./file-events-service.js"
import type { McpSignIns } from "./mcp-sign-ins.js"
import type { CloudTurnOn } from "./cloud-turn-on.js"
import type { SetupFix, SimulatorSetup } from "./simulator-setup.js"
import type { SimulatorsActInput, SimulatorsActResult, SimulatorsListed, SimulatorsOpenInput, SimulatorsOpenResult, SimulatorsReleaseInput, SimulatorsReleaseResult, SimulatorsWatchInput, SimulatorsWatchResult } from "./simulators.js"
import type { CloudSignInHarness, CloudSignInsState } from "./cloud-sign-ins.js"
import type { GitHubCliInstall, GitHubCloudAccount, GitHubDisconnect, GitHubDisconnectResult, GitHubConnectAnswer, GitHubDevicePoll, GitHubDeviceStart, GitHubSignInEnd, GitHubSignInStart } from "./github-sign-in.js"
import type { SignInHolders } from "./sign-in-holders.js"
import type { CarriedFilesView } from "./cloud-carried-files.js"
import type { GlobalInstructionsView } from "./cloud-global-instructions.js"
import type { ProjectVariableOwner, ProjectVariableRemove, ProjectVariableTarget, ProjectVariablesView, ProjectVariableWrite, VariablePut } from "./project-variables.js"
import type { EnvironmentSetupView } from "./environment-setup.js"
import type { GitHubTokenListing } from "./github-person.js"
import type { CloudAccessAnswer, CloudAccessTest, CloudConnection, CloudConnectionInput } from "./cloud-access.js"
import type { CommitAuthor, GitHubAuthorship } from "./github-authorship.js"
import type { GitHubAccessAnswer } from "./cloud-threads.js"
import type { ThreadHarnessCheck } from "./cloud-harnesses.js"
import type { CloudCheckpointItem, CloudPrepareLaunch, CloudPrepareOutcome, CloudProjectsOffer, HandOffCandidate, HandOffChange, HandOffResult, HandOffSettings, ThreadContinueOffer, ThreadContinueOutcome, ThreadHandOff, MoveTarget, ThreadMoveTarget, ThreadMoveOutcome, ThreadReturnOptions, ThreadReturnOutcome } from "./cloud-threads.js"
import type { ContinueReading } from "./cloud-continues.js"
import type { TelemetryChoice, TelemetryState } from "./telemetry.js"
import type { HarnessUpdateInfo } from "./harness-updates.js"
import type { UsageSummary } from "./automations-usage-updates.js"
import type { UpdateState } from "./update-state.js"
import type { NotebookAction, NotebookReview, AutomationDraft, AutomationOutput, AutomationElsewhere, AutomationHook, AutomationProjectReading, AutomationProposal, AutomationRun, AutomationRunNowResult, AutomationRunOf, AutomationsReading, AutomationTemplate } from "./automations.js"
import type { ConfigProposalView, ProposalKind } from "./config-proposals.js"
import type { Entry, ModelInfo, SessionState, SessionSummary, Thread, ThreadFileContext, ThreadPage, ThreadRef, ThreadRunState, ThinkingLevel } from "./conversation-session.js"
import type { StorageBudgetSettings, StorageReport } from "./storage.js"
import type { BootPayload, ExternalThreadActivity, HostEvent, TabSnapshot } from "./host-events-boot.js"
import type { Capabilities, IntegrationCatalogSnapshot, MakoComputerPermissions, McpListChange, McpRegistrySnapshot, McpSyncPreview, McpSyncTarget, SkillReference, SkillRegistrySnapshot, SkillSyncPreview, SkillSyncTarget } from "./mcp-skills-integrations.js"
import type { ContinuationPlan, ContinuationResolution } from "./thread-continuation.js"
import type { RestorePlan } from "./restore-plan.js"
import type { UnreadReport } from "./unread-records.js"
import type { StoreFormats } from "./store-formats.js"

import type { CrashReport } from "./crash-report.js"
import type { TranscriptDepth, TranscriptDocument, TranscriptSource } from "./transcript-document.js"
import type { ProviderResidencySnapshot } from "./provider-residency.js"
import type { AgentsAnswered, ThreadSpend } from "./agent-tools.js"
import type { AgentRefused, AgentsDiagnostics, AgentsDirected, AgentsDirectInput, AgentsRedirected, AgentsRedirectInput, AgentsRespondInput, ApexSentBack } from "./agents.js"
import type { NativeRoutingReading } from "./native-routing.js"
import type { ApexChange, ApexCreateInput, ApexCreateResult, ApexEntry, ApexGatherResult, ApexPlanReading, ApexReleaseResult, ApexProfileResult, BetweenRow, ApexRefused, ApexRulesReading, ApexSuggestions, Remembered, RuleLayer } from "./apexes.js"
import type { Memory } from "./memory.js"
import type { ClusterProposal, RouteAnswer, RouteAsk, RouteMove, RouteMoved, RoutedSend, RoutingRecord } from "./routing.js"
import type { ApexBelongs, ApexElsewhere, ApexFiled, ApexUnfiled } from "./apex-belonging.js"
import type { SessionReaderHistory } from "./session-reader.js"
import type { AccountHarness, AccountLogin, AccountLoginKind, AccountLoginResult, AccountProvider, AccountRemovalOutcome, AccountRemovalPlan, AccountUsage, AccountCatalog, ResetCreditOutcome } from "./accounts.js"

export interface BridgeTransport {
  nativeWindowVideo?: boolean
  invoke<Result>(channel: string, ...args: unknown[]): Promise<Result>
  onEvent(listener: (event: HostEvent) => void): () => void
  pathForFile(file: File): string | null
  resolveFileUrl(url: string): string
}

/**
 * Electron's wrapper around anything a host handler throws:
 * `Error invoking remote method 'mako:read-live-file': Error: ENOENT …`.
 */
const HOST_INVOKE_PREFIX =
  /^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/

/** Keep the same refusal and message for both decoded and text replies. */
export async function withHostErrors<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask()
  } catch (error) {
    if (error instanceof Error && HOST_INVOKE_PREFIX.test(error.message))
      error.message = error.message.replace(HOST_INVOKE_PREFIX, "")
    throw error
  }
}

/**
 * A host's refusal of a call for having more arguments than it takes, as its argument schema words it (a tuple that
 * is "too big"). Nothing else a call can be refused for reads this way: not a call the gateway keeps to this Mac's own
 * windows, not a host that is closing.
 */
const TOO_MANY_ARGUMENTS = /"code":\s*"too_big"|Too big: expected array to have/

/** The same wire methods are used by Electron preload and the local web desk. */
export function createMakoBridge(transport: BridgeTransport) {
  /**
   * A host error reaches the UI as the host's own sentence.
   *
   * The viewer, the toasts and the recovery notices print `error.message`,
   * and over Electron IPC that message arrives behind an internal channel
   * name — a reader who clicked a file in an answer was shown
   * `Error invoking remote method 'mako:read-live-file': Error: ENOENT …`
   * where a sentence about their file belonged. The local web transport
   * already throws the host's message alone, so unwrapping here is also what
   * makes the two clients say the same thing.
   *
   * The error object itself is never replaced: `host-call-recovery.ts` and the web
   * transport decide what to do by `instanceof`, so only the message is
   * rewritten, and only when the prefix is actually there.
   */
  const invokeTrustedHost = <Result>(channel: string, ...args: unknown[]): Promise<Result> =>
    withHostErrors(() => transport.invoke<Result>(channel, ...args))

  // An older desk has no scope. Keep its argument list intact instead of sending a null slot.
  const scopeArgument = (scope?: string) => scope === undefined ? [] : [scope]

  /** This connection's host refused `mako:worktree-summaries` for having an argument: it's from before the form that takes one. */
  let summariesTakeNoForm = false

  function threadContexts(paths: string[]): Promise<Array<ThreadFileContext | null>> {
    return invokeTrustedHost("mako:thread-contexts", paths)
  }

  const api = {
    nativeWindowVideo: transport.nativeWindowVideo === true,
    boot: () => invokeTrustedHost<BootPayload>("mako:boot"),
    threadArchives: () =>
      invokeTrustedHost<ThreadArchiveSnapshot>("mako:thread-archives"),
    threadGroups: () => invokeTrustedHost<ThreadGroup[]>("mako:thread-groups"),
    threadPurposes: () => invokeTrustedHost<ThreadPurpose[]>("mako:thread-purposes"),
    threadOrigin: (thread: string) => invokeTrustedHost<ThreadOrigin | null>("mako:thread-origin", thread),
    threadSplits: () => invokeTrustedHost<ThreadSplit[]>("mako:thread-splits"),
    threadTitles: () => invokeTrustedHost<ThreadTitleEntry[]>("mako:thread-titles"),
    /** `title: null` drops the Thread's name, its own or a generated one: the row shows its first Session's title. */
    renameThread: (operationId: string, thread: string, title: string | null, original?: string) =>
      invokeTrustedHost<ThreadTitleEntry>("mako:thread-rename", operationId, thread, title, original),
    /** Asks the Thread's generated title again, never over a name somebody chose; null when none came back. */
    regenerateThreadTitle: (thread: string) => invokeTrustedHost<ThreadTitleEntry | null>("mako:thread-title-regenerate", thread),
    threadMarks: () => invokeTrustedHost<ThreadMarkEntry[]>("mako:thread-marks"),
    /** A Thread's workflow status (`status: null` clears it) or Mark as unread; `operationId` makes a repeat change nothing again. */
    markThread: (operationId: string, thread: string, change: ThreadMarkChange) =>
      invokeTrustedHost<ThreadMarkEntry>("mako:thread-mark", operationId, thread, change),
    /** Moves a chat's folder (`folder`, under Mako's Chats) to `to`, makes it a Git repository, and its conversations go on there. */
    makeChatProject: (request: { folder: string; to: string }) =>
      invokeTrustedHost<{ path: string }>("mako:chat-make-project", request),
    importThreadTitles: (entries: Array<{ thread: string; title: string }>) =>
      invokeTrustedHost<ThreadTitleEntry[]>("mako:thread-titles-import", entries),
    worktrees: () => invokeTrustedHost<ThreadWorktrees>("mako:worktrees"),
    checkoutHeads: (folders: string[]) => invokeTrustedHost<CheckoutHeads>("mako:checkout-heads", folders),
    threadApp: (cwd: string, target?: string) => invokeTrustedHost<ThreadAppView>("mako:thread-app", cwd, target),
    startThreadApp: (cwd: string, target?: string) => invokeTrustedHost<AppActionOutcome>("mako:thread-app-start", cwd, target),
    /** Without `server`, the app; with one, that server an agent left running (`KeptServerView`). */
    stopThreadApp: (cwd: string, server?: string) => invokeTrustedHost<void>("mako:thread-app-stop", cwd, ...(server === undefined ? [] : [server])),
    restartThreadApp: (cwd: string, target?: string) => invokeTrustedHost<AppActionOutcome>("mako:thread-app-restart", cwd, target),
    checkThreadApp: (cwd: string, tier: "quick" | "full", target?: string, steps?: string[]) =>
      invokeTrustedHost<AppActionOutcome>("mako:thread-app-check", cwd, tier, target, steps),
    makeRoomForThreadApp: (cwd: string, target?: string) => invokeTrustedHost<AppActionOutcome>("mako:thread-app-make-room", cwd, target),
    takeTurnForThreadApp: (cwd: string, target?: string) => invokeTrustedHost<AppActionOutcome>("mako:thread-app-take-turn", cwd, target),
    threadAppOutput: (cwd: string, key: AppOutputKey, cursor?: AppOutputCursor) =>
      invokeTrustedHost<AppOutputChunk>("mako:thread-app-output", cwd, key, cursor),
    threadAppMarks: () => invokeTrustedHost<AppMark[]>("mako:thread-app-marks"),
    followThreadApps: (demand?: AppSamplingDemand) => invokeTrustedHost<AppSamplingReply>("mako:thread-app-demand", demand),
    /** Tells the host whether anyone can see this window; a host before this refuses the call, and goes on sending everything. */
    windowShown: (shown: boolean) => invokeTrustedHost<boolean>("mako:window-shown", shown),
    followConversationApp: (conversation: string, demand: RemoteAppDemand) => invokeTrustedHost<RemoteAppReply>("mako:conversation-app-demand", conversation, demand),
    /** This window shows `conversation`, visible and focused, or no longer does (`ThreadViewers`): said as it starts and each minute. */
    threadWatched: (conversation: string, watched: boolean) => invokeTrustedHost<void>("mako:thread-watched", conversation, watched),
    conversationApp: (conversation: string, view: string) => invokeTrustedHost<RemoteAppSnapshot>("mako:conversation-app", conversation, view),
    viewHints: () => invokeTrustedHost<ViewHintsStatus | null>("mako:view-hints"),
    probeThreadApp: (cwd: string) => invokeTrustedHost<AppProbeView>("mako:thread-app-probe", cwd),
    threadAppRoom: () => invokeTrustedHost<RoomView>("mako:thread-app-room"),
    stopThreadApps: (apps: string[]) => invokeTrustedHost<void>("mako:thread-app-stop-apps", apps),
    projectAppSetup: (cwd: string) => invokeTrustedHost<ProjectAppSetup>("mako:project-app-setup", cwd),
    /** Approves a project's committed recipe as its card showed it (`RecipeApprovalView`). */
    approveRecipe: (project: string, fingerprint: string) => invokeTrustedHost<void>("mako:recipe-approve", project, fingerprint),
    chatFolders: (paths: string[]) => invokeTrustedHost<ChatFolders>("mako:chat-folders", paths),
    removeWorktree: (path: string) => invokeTrustedHost<ThreadWorktrees>("mako:worktree-remove", path),
    bringBackWorktree: (path: string) => invokeTrustedHost<WorktreeRestored | null>("mako:worktree-bring-back", path),
    wantWorktree: (cwd: string) => invokeTrustedHost<void>("mako:worktree-want", cwd),
    worktreeStartPoint: (cwd: string, fetch: boolean) => invokeTrustedHost<WorktreeStartPoint | null>("mako:worktree-start-point", cwd, fetch),
    worktreeBranches: (cwd: string) => invokeTrustedHost<WorktreeBranch[]>("mako:worktree-branches", cwd),
    /** Settings › Projects & Git: what the person set for one project, and what it reads from Git. */
    projectSettings: (folder: string) => invokeTrustedHost<ProjectSettingsView>("mako:project-settings", folder),
    saveProjectSettings: (folder: string, change: ProjectSettingsChange) => invokeTrustedHost<ProjectSettingsView>("mako:project-settings-save", folder, change),
    worktreePulls: (cwd: string) => invokeTrustedHost<WorktreePull[] | null>("mako:worktree-pulls", cwd),
    // What the host holds, at once, with what it's still reading; `focus` when the window asks because it came to
    // the front. A host from before that form takes no argument: it refuses the call for having one, which this
    // connection learns once and then asks the plain way, for the list alone. Any other refusal is the answer.
    worktreeSummaries: async (why?: "focus"): Promise<WorktreeSummary[] | WorktreeSummariesHeld> => {
      if (summariesTakeNoForm) return invokeTrustedHost<WorktreeSummary[]>("mako:worktree-summaries")
      try {
        return await (why ? invokeTrustedHost<WorktreeSummariesHeld>("mako:worktree-summaries", "changes", why) : invokeTrustedHost<WorktreeSummariesHeld>("mako:worktree-summaries", "changes"))
      } catch (error) {
        if (!(error instanceof Error) || !TOO_MANY_ARGUMENTS.test(error.message)) throw error
        summariesTakeNoForm = true
        return invokeTrustedHost<WorktreeSummary[]>("mako:worktree-summaries")
      }
    },
    worktreeUpdate: (path: string) => invokeTrustedHost<WorktreeUpdate>("mako:worktree-update", path),
    worktreeRemoval: (path: string) => invokeTrustedHost<WorktreeRemoval>("mako:worktree-removal", path),
    skipWorktree: (conversationId: string) => invokeTrustedHost<void>("mako:worktree-skip", conversationId),
    snapshotBudget: () => invokeTrustedHost<SnapshotBudgetReport>("mako:snapshot-budget"),
    setSnapshotBudget: (settings: SnapshotBudgetSettings) => invokeTrustedHost<SnapshotBudgetReport>("mako:snapshot-budget-set", settings),
    threadScratch: () => invokeTrustedHost<ThreadScratchReport>("mako:thread-scratch"),
    setThreadScratch: (settings: ThreadScratchSettings) => invokeTrustedHost<ThreadScratchReport>("mako:thread-scratch-set", settings),
    worktreeRetention: () => invokeTrustedHost<WorktreeRetentionReport>("mako:worktree-retention"),
    setWorktreeRetention: (settings: WorktreeRetentionEdit) => invokeTrustedHost<WorktreeRetentionReport>("mako:worktree-retention-set", settings),
    worktreeInventory: () => invokeTrustedHost<WorktreeInventory>("mako:worktree-inventory"),
    storage: (measure: boolean) => invokeTrustedHost<StorageReport>("mako:storage", measure),
    freeStorage: () => invokeTrustedHost<StorageReport>("mako:storage-free"),
    planStorage: () => invokeTrustedHost<StorageReport>("mako:storage-plan"),
    reclaimStorage: (consent: "now" | "approve", ids: string[]) => invokeTrustedHost<StorageReport>("mako:storage-reclaim", consent, ids),
    previewFinCheckout: (thread: string) => invokeTrustedHost<CheckoutPreview>("mako:done-checkout-preview", thread),
    approveFinCheckout: (thread: string, generation: string) => invokeTrustedHost<CheckoutReceipt>("mako:done-checkout-approve", thread, generation),
    approveDoneScratch: (thread: string, generation: string) => invokeTrustedHost<DoneReceipt>("mako:done-scratch-approve", thread, generation),
    previewDone: (threads: string[]) => invokeTrustedHost<DonePreview[]>("mako:done-preview", threads),
    doneBuilds: () => invokeTrustedHost<DoneBuildsReport>("mako:done-builds"),
    freeDoneBuilds: () => invokeTrustedHost<DoneBuildsPass>("mako:done-builds-free"),
    setStorageBudget: (settings: StorageBudgetSettings) => invokeTrustedHost<StorageReport>("mako:storage-budget-set", settings),
    worktreeReview: (path: string) => invokeTrustedHost<WorktreeReview>("mako:worktree-review", path),
    worktreeReviewDiffs: (path: string) => invokeTrustedHost<{ diffs: GitDiff[]; truncated: number }>("mako:worktree-review-diffs", path),
    mergeWorktree: (path: string) => invokeTrustedHost<{ branch: string; into: string }>("mako:worktree-merge", path),
    workspaceMoves: () => invokeTrustedHost<WorkspaceMoves>("mako:workspace-moves"),
    workspaceMoveHold: (target: WorkspaceMoveTarget) => invokeTrustedHost<WorkspaceMoveHold>("mako:workspace-move-hold", target),
    answerWorkspaceMove: (id: string, answer: WorkspaceMoveAnswer) => invokeTrustedHost<void>("mako:workspace-move-answer", id, answer),
    forgetWorkspaceMoves: (project: string) => invokeTrustedHost<void>("mako:workspace-move-forget", project),
    bringWithWorkspaceMove: (id: string, bring: boolean) => invokeTrustedHost<void>("mako:workspace-move-bring", id, bring),
    threadChanges: (thread: string) => invokeTrustedHost<ThreadChangeSummary | null>("mako:thread-changes", thread),
    changeUsage: () => invokeTrustedHost<ChangeUsage | null>("mako:change-usage"),
    resolveFileReferences: (source: FileReferenceSource, spellings: string[]) =>
      invokeTrustedHost<FileResolution[] | null>("mako:resolve-file-references", source, spellings),
    resolveTurnMedia: (checks: MediaChecks) => invokeTrustedHost<MediaConfirmation[]>("mako:resolve-turn-media", checks),
    liveTurnMedia: (id: string, checks: MediaChecks) => invokeTrustedHost<MediaConfirmation[]>("mako:live-turn-media", id, checks),
    chooseFileReference: (source: FileReferenceSource, spelling: string, path: string) =>
      invokeTrustedHost<void>("mako:choose-file-reference", source, spelling, path),
    lostVersions: (target: { thread: string } | { path: string }) => invokeTrustedHost<LostVersion[]>("mako:lost-versions", target),
    restoreVersion: (root: string, entry: number) => invokeTrustedHost<{ path: string }>("mako:restore-version", root, entry),
    workspaceMoveOutcome: (conversationId: string) => invokeTrustedHost<MoveOutcome | null>("mako:workspace-move-outcome", conversationId),
    bringStayedChanges: (conversationId: string) => invokeTrustedHost<{ outcome: MoveOutcome; left: string[] }>("mako:workspace-move-bring-stayed", conversationId),
    putBackMovedFiles: (conversationId: string, paths: string[]) => invokeTrustedHost<{ outcome: MoveOutcome; left: string[] }>("mako:workspace-move-put-back", conversationId, paths),
    /** The person's access choice per harness (`contracts/access-choices.ts`), which every start reads. */
    accessChoices: () => invokeTrustedHost<AccessChoices>("mako:access-choices"),
    chooseAccess: (harness: string, mode: string) => invokeTrustedHost<AccessChoices>("mako:access-choose", harness, mode),
    /** A window's own copy from before the host kept them, handed over once: taken only where no choice is made. */
    adoptAccessChoices: (modes: Record<string, string>) => invokeTrustedHost<AccessChoices>("mako:access-adopt", modes),
    /** The preferences that follow the person's account (`contracts/preferences.ts`), as they're in effect now. */
    preferences: () => invokeTrustedHost<PreferenceSnapshot>("mako:preferences"),
    /** The file the preferences are kept in for this account, made when nothing is kept yet: Settings' Open settings file. */
    preferencesFile: () => invokeTrustedHost<string>("mako:preferences-file"),
    /** The person changed one here (null: back to Mako's default): in effect at once, and the account's once it takes it. */
    setPreference: (name: PreferenceName, value: JsonValue | null, scope?: string) => invokeTrustedHost<PreferenceValues>("mako:preference-set", name, value, ...scopeArgument(scope)),
    /** Every deliberate Apex (`contracts/apexes.ts`), as the rail, the Overview and the addressee picker read them. */
    apexes: () => invokeTrustedHost<ApexEntry[]>("mako:apexes"),
    /** A new Apex, its Thread started in its folder on its harness: from the New Apex form or the palette. */
    createApex: (input: ApexCreateInput) => invokeTrustedHost<ApexCreateResult>("mako:apex-create", input),
    /** Make this an Apex: the conversation's top-level Thread, with its history. */
    promoteApex: (conversation: string, change: ApexChange) => invokeTrustedHost<ApexProfileResult>("mako:apex-promote", conversation, change),
    updateApex: (thread: string, change: ApexChange) => invokeTrustedHost<ApexProfileResult>("mako:apex-update", thread, change),
    /** The Apex's proposed description (`ApexProfile.proposed`): the person uses it, or dismisses it. */
    useApexProposal: (thread: string) => invokeTrustedHost<ApexProfileResult>("mako:apex-describe-use", thread),
    dismissApexProposal: (thread: string) => invokeTrustedHost<ApexProfileResult>("mako:apex-describe-dismiss", thread),
    /** Back to a Thread: it keeps everything; Threads moved into it go back to being their own. */
    demoteApex: (thread: string) => invokeTrustedHost<{ released: string[] } | ApexRefused>("mako:apex-demote", thread),
    /** Move into Apex: existing Threads become its Fins; `confirm` once the person agreed to what the first answer named. */
    gatherIntoApex: (apex: string, threads: string[], confirm?: boolean) => invokeTrustedHost<ApexGatherResult>("mako:apex-gather", apex, threads, confirm),
    /** Remove from Apex: one of an Apex's Fins is a Thread of its own again; its Apex is told. */
    releaseFromApex: (thread: string) => invokeTrustedHost<ApexReleaseResult>("mako:apex-release", thread),
    apexSeen: (thread: string) => invokeTrustedHost<void>("mako:apex-seen", thread),
    apexPlan: (thread: string) => invokeTrustedHost<ApexPlanReading>("mako:apex-plan-read", thread),
    /** An Apex's messages with the other Apexes in the last week, newest first. */
    apexBetween: (thread: string) => invokeTrustedHost<BetweenRow[]>("mako:apex-between", thread),
    routeToApex: (ask: RouteAsk) => invokeTrustedHost<RouteAnswer>("mako:apex-route", ask),
    /** The Apex a Thread of its own belongs to, as the router judged its name once (`ApexBelonging`), or null. */
    apexBelongs: (thread: string) => invokeTrustedHost<ApexBelongs | null>("mako:apex-belongs", thread),
    /** Threads placed under an Apex that the person worked in since they last worked it, newest first. */
    apexElsewhere: (apex: string) => invokeTrustedHost<ApexElsewhere[]>("mako:apex-elsewhere", apex),
    /** "Part of <Apex>": a Thread of its own becomes one of its Fins, history and all. */
    fileUnderApex: (thread: string, apex: string) => invokeTrustedHost<ApexFiled>("mako:apex-file", thread, apex),
    /** Undo: a Thread the person filed is a Thread of its own again. */
    unfileFromApex: (thread: string) => invokeTrustedHost<ApexUnfiled>("mako:apex-unfile", thread),
    /** It isn't that Apex's: not offered again. */
    dismissApexBelongs: (thread: string) => invokeTrustedHost<void>("mako:apex-belongs-dismiss", thread),
    /** Where the routed tasks in a conversation came from and went (`RoutingRecords.of`): the lines that say why here. */
    routingOf: (conversation: string) => invokeTrustedHost<RoutingRecord[]>("mako:routing-of", conversation),
    /** The composer's routed send, or a chip the person took off: kept for the line in its Thread and the router's recent. */
    routingSent: (send: RoutedSend) => invokeTrustedHost<RoutingRecord | null>("mako:routing-sent", send),
    /** The person sends a routed task elsewhere: another Apex, or a Thread of its own. */
    routingMove: (key: string, move: RouteMove) => invokeTrustedHost<RouteMoved>("mako:routing-move", key, move),
    /** Unowned work that shares a topic, as proposals for a new Apex. */
    routingClusters: () => invokeTrustedHost<ClusterProposal[]>("mako:routing-clusters"),
    routingMute: (key: string) => invokeTrustedHost<void>("mako:routing-mute", key),
    /** Threads that keep starting Fins, offered as Apexes, and Apexes whose Fins work in several projects. */
    apexSuggestions: () => invokeTrustedHost<ApexSuggestions>("mako:apex-suggestions"),
    /** × on a suggestion: quiet for good. */
    quietApexSuggestion: (key: string) => invokeTrustedHost<void>("mako:apex-suggestion-quiet", key),
    /** A description for the Apex a cluster proposes, drafted by the utility model; null without one. */
    routingClusterDraft: (key: string) => invokeTrustedHost<string | null>("mako:routing-cluster-draft", key),
    draftApexDescription: (conversation: string) => invokeTrustedHost<string | null>("mako:apex-describe-draft", conversation),
    saveApexPlan: (thread: string, text: string) => invokeTrustedHost<ApexPlanReading | ApexRefused>("mako:apex-plan-save", thread, text),
    /** The person answers a question the Apex's plan asks them: their words go to the Apex, and the line leaves Needs you. */
    answerApexPlan: (thread: string, section: string, item: number, answer: string) => invokeTrustedHost<ApexPlanReading | ApexRefused>("mako:apex-plan-answer", thread, section, item, answer),
    checkApexPlan: (thread: string, section: string, item: number, done: boolean) => invokeTrustedHost<ApexPlanReading | ApexRefused>("mako:apex-plan-check", thread, section, item, done),
    /** Every layer of rules as the Apex reads them, or as one of its Fins does: the context preview. */
    apexRules: (thread: string, as: "apex" | "fin") => invokeTrustedHost<ApexRulesReading | ApexRefused>("mako:apex-rules-read", thread, as),
    saveRuleLayer: (layer: RuleLayer, text: string, at: { thread?: string; folder?: string }) => invokeTrustedHost<{ chars: number } | ApexRefused>("mako:apex-rule-save", layer, text, at),
    ruleLayers: (folder?: string) => invokeTrustedHost<{ you: string; youFolder: string; folder: string; memories: Memory[] }>("mako:rule-layers", folder),
    forgetMemory: (id: string) => invokeTrustedHost<boolean>("mako:memory-forget", id),
    /** Everything agents are told to remember on this device: Settings › Rules & skills. */
    remembered: () => invokeTrustedHost<Remembered>("mako:remembered"),
    /** Settings › Rules & skills: what Mako's writes replaced, newest first. */
    backups: () => invokeTrustedHost<BackupEntry[]>("mako:backups"),
    /** Writes a kept copy back over what's there now, which is kept in turn. */
    restoreBackup: (id: string) => invokeTrustedHost<BackupRestore>("mako:backup-restore", id),
    /** A lesson the person edited, or put back after Forget, kept by its id. */
    putMemory: (memory: Memory) => invokeTrustedHost<boolean>("mako:memory-put", memory),
    /** Settings › Models by harness, and the model the person last used on each (`contracts/fin-tuning.ts`). */
    finDefaults: () => invokeTrustedHost<FinChoicesReading>("mako:fin-defaults"),
    /** Fins on `harness` run on `settings`, or with null, on what the person uses there. */
    chooseFinDefault: (harness: string, settings: FinDefault | null, scope?: string) => invokeTrustedHost<FinChoicesReading>("mako:fin-default-choose", harness, settings, ...scopeArgument(scope)),
    /** The person's rules for which work goes to which harness and model, saved whole. */
    saveFinPolicy: (policy: FinPolicy, scope?: string) => invokeTrustedHost<FinChoicesReading>("mako:fin-policy-save", policy, ...scopeArgument(scope)),
    /** The person's standing rules for every agent of one role, saved alone: everything else in the policy stays. */
    saveRoleRules: (role: RoleRules, text: string, scope?: string) => invokeTrustedHost<FinChoicesReading>("mako:fin-role-rules-save", role, text, ...scopeArgument(scope)),
    /** When a plan runs out mid-work, for every Thread, Apex and Fin: Settings › Models' row (the desk's or the web's). */
    limitApproval: (scope: string, edit?: LimitApproval) => invokeTrustedHost<LimitApproval>("mako:limit-approval", scope, ...(edit ? [edit] : [])),
    chooseRunOut: (choice: RunOut, scope?: string) => invokeTrustedHost<FinChoicesReading>("mako:fin-on-run-out", choice, ...scopeArgument(scope)),
    planBuilds: () => invokeTrustedHost<PlanBuilds>("mako:plan-builds"),
    recordPlanBuild: (planId: string, build: PlanBuild) => invokeTrustedHost<void>("mako:plan-build-record", planId, build),
    claimPlanBuild: (claimId: string, planId: string, target: PlanBuildTarget, seen: number | null) =>
      invokeTrustedHost<PlanBuildClaim>("mako:plan-build-claim", claimId, planId, target, seen),
    releasePlanBuild: (claimId: string) => invokeTrustedHost<void>("mako:plan-build-release", claimId),
    threadCreateSession: (operationId: string, thread: string) =>
      invokeTrustedHost<ThreadPlacement>("mako:thread-create-session", operationId, thread),
    threadControls: (target: ThreadTarget) =>
      invokeTrustedHost<ThreadControls>("mako:thread-controls", target),
    archiveThread: (command: ArchiveCommand) =>
      invokeTrustedHost<ArchiveAnswer>("mako:thread-archive", command),
    stopThread: (target: StopTarget) =>
      invokeTrustedHost<boolean>("mako:thread-stop", target),

    /* Cross-harness threads: every coding agent's sessions on this machine. */
    threads: (filter?: { cwd?: string; harness?: string }) =>
      invokeTrustedHost<{
        ready: boolean
        threads: ThreadRef[]
        activity: Record<string, ExternalThreadActivity>
      }>("mako:threads", filter),
    openThread: (path: string) =>
      invokeTrustedHost<Thread | null>("mako:thread-open", path),
    transcriptDocument: (source: TranscriptSource, depth: TranscriptDepth) =>
      invokeTrustedHost<TranscriptDocument>("mako:transcript-document", source, depth),
    readThreadFile: (threadPath: string, filePath: string, purpose?: FileReadPurpose) =>
      invokeTrustedHost<FileContents>("mako:thread-file", threadPath, filePath, purpose),
    pageThread: (path: string, before?: number, limit?: number) =>
      invokeTrustedHost<ThreadPage | null>(
        "mako:thread-page",
        path,
        before,
        limit
      ),
    /** The newest exchanges of a large record, before its full page is read. */
    previewThread: (path: string) =>
      invokeTrustedHost<ThreadPage | null>("mako:thread-preview", path),
    /** The whole entry a viewer page trimmed (`outputLength`, `rawOmitted`), by its id. */
    threadEntry: (path: string, id: string) =>
      invokeTrustedHost<Entry | null>("mako:thread-entry", path, id),
    /** The bytes a saved entry was read from, by its id: the harness's record, or Mako's copy of it. */
    threadOriginal: (path: string, id: string) =>
      invokeTrustedHost<EntryOriginal | null>("mako:thread-original", path, id),
    threadContexts,
    followThread: (path: string, fromByte: number) =>
      invokeTrustedHost<void>("mako:thread-follow", path, fromByte),
    unfollowThread: () => invokeTrustedHost<void>("mako:thread-unfollow"),
    harnessDescriptors: () =>
      invokeTrustedHost<HarnessDescriptor[]>("mako:harness-descriptors"),
    resolveContinuation: (path: string) =>
      invokeTrustedHost<ContinuationResolution>("mako:thread-continuation-resolve", path),
    resolveOwner: (path: string) =>
      invokeTrustedHost<Extract<ContinuationResolution, { transport: "attached" }> | null>("mako:thread-owner-resolve", path),
    continuationPlan: (path: string) =>
      invokeTrustedHost<ContinuationPlan>("mako:thread-continuation-plan", path),
    /** Records Mako couldn't read, by harness, version, kind and reason, saved and live (`UnreadReport`). */
    unreadRecords: () => invokeTrustedHost<UnreadReport>("mako:unread-records"),
    /** Each shared store's format for this build: which this one only reads because a newer Mako changed it (`StoreFormats`). */
    storeFormats: () => invokeTrustedHost<StoreFormats>("mako:store-formats"),
    /** The stream lines a live record came in, as Show original reads them. */
    streamOriginal: (frame: RecordRef) => invokeTrustedHost<EntryOriginal>("mako:stream-original", frame),
    /** What a reply to a session Mako keeps the records of will do: restore it natively, or wait for an update (`RestorePlan`). */
    restorePlan: (path: string) =>
      invokeTrustedHost<RestorePlan>("mako:thread-restore-plan", path),
    rememberThreadMode: (path: string, modeId: string) =>
      invokeTrustedHost<ThreadRef | null>("mako:thread-remember-mode", path, modeId),
    threadRun: (path: string) =>
      invokeTrustedHost<ThreadRunState | null>("mako:thread-run", path),
    /** Every Thread at any age, by its name and what was said in it (`ThreadIndex`). */
    threadIndexSearch: (query: ThreadIndexQuery) => invokeTrustedHost<ThreadIndexAnswer>("mako:thread-index-search", query),
    /** The Threads older than the oldest a window lists, newest first: the rail's "Older Threads". */
    threadIndexOlder: (query: ThreadIndexOlder) => invokeTrustedHost<ThreadIndexPage>("mako:thread-index-older", query),
    /** How to open a hit the window doesn't list. */
    threadIndexOpen: (thread: string) => invokeTrustedHost<ThreadIndexOpen>("mako:thread-index-open", thread),
    harnessTuning: (harness: string, cwd?: string, force?: boolean, account?: string) =>
      invokeTrustedHost<HarnessProfile>(
        "mako:harness-tuning",
        harness,
        cwd,
        force,
        ...account === undefined ? [] : [account]
      ),
    abortThreadRun: (path: string) =>
      invokeTrustedHost<void>("mako:thread-abort-run", path),

    /* Interactive foreign agents (ACP). */
    /** How the person set conversations to behave: whether Mako continues the turns its own restart cut short. */
    conversationSettings: () => invokeTrustedHost<ConversationSettings>("mako:conversation-settings"),
    setConversationSettings: (settings: ConversationSettings) => invokeTrustedHost<ConversationSettings>("mako:conversation-settings-set", settings),
    /** Whether agents' commits and pull requests credit Mako (Settings › Projects & Git). */
    commitAttribution: () => invokeTrustedHost<{ on: boolean }>("mako:commit-attribution"),
    setCommitAttribution: (change: { on: boolean }) => invokeTrustedHost<{ on: boolean }>("mako:commit-attribution-set", change),
    liveStart: (harness: string, cwd: string, options: LiveStartOptions) =>
      invokeTrustedHost<LiveSnapshot>("mako:live-start", harness, cwd, options),
    nativeReceipt: (id: string) =>
      invokeTrustedHost<NativeRequest | null>("mako:native-receipt", id),
    nativeDismiss: (id: string) =>
      invokeTrustedHost<void>("mako:native-dismiss", id),
    nativeEditQueued: (input: QueuedPromptEdit) =>
      invokeTrustedHost<NativeRequest[]>("mako:native-edit-queued", input),
    nativeRequests: () =>
      invokeTrustedHost<NativeRequest[]>("mako:native-requests"),
    nativeSubmit: (input: NativeRequestInput) =>
      invokeTrustedHost<NativeRequest>("mako:native-submit", input),
    liveMergeFork: (id: string, mergeId: string) =>
      invokeTrustedHost<LiveSnapshot>("mako:live-merge-fork", id, mergeId),
    liveRewindPreview: (
      id: string,
      requestId: string,
      position?: "before" | "after"
    ) =>
      invokeTrustedHost<RewindPreview>(
        "mako:live-rewind-preview",
        id,
        requestId,
        position
      ),
    liveAction: (id: string, input: LiveActionInput) =>
      invokeTrustedHost<LiveAction>(input.kind === "steer-queued" ? "mako:live-steer-queued" : "mako:live-action", id, input),
    liveAcknowledgeAction: (id: string, actionId: string) =>
      invokeTrustedHost<void>("mako:live-action-acknowledge", id, actionId),
    liveTurnChanges: (id: string, requestId: string, workspace?: string) =>
      invokeTrustedHost<{ root: string; files: GitFile[] }>("mako:live-turn-changes", id, requestId, workspace),
    liveTurnDiff: (id: string, requestId: string, path: string, options?: { only?: boolean }) =>
      invokeTrustedHost<GitDiff>("mako:live-turn-diff", id, requestId, path, options),
    liveTurnHunks: (id: string, requestId: string, path: string, options?: { context?: number }) =>
      invokeTrustedHost<TurnFileHunks>("mako:live-turn-hunks", id, requestId, path, options),
    liveTurnWriters: (id: string, requestId: string, path: string) =>
      invokeTrustedHost<TurnFileWriters | null>("mako:live-turn-writers", id, requestId, path),
    /** An owner's diff comments, on the host running its conversation (`DiffComments`). */
    diffComments: (owner: DiffCommentOwner) => invokeTrustedHost<DiffComment[]>("mako:diff-comments", owner),
    diffCommentWrite: (owner: DiffCommentOwner, change: DiffCommentWrite) =>
      invokeTrustedHost<DiffComment[]>("mako:diff-comment-write", owner, change),
    liveTurnUndoPreview: (id: string, scope: TurnUndoScope) =>
      invokeTrustedHost<TurnUndoPreview>("mako:live-turn-undo-preview", id, scope),
    liveTurnUndo: (id: string, scope: TurnUndoScope, token: string) =>
      invokeTrustedHost<TurnUndoResult>("mako:live-turn-undo", id, scope, token),
    liveRewind: (id: string, input: RewindInput) =>
      invokeTrustedHost<LiveSnapshot>("mako:live-rewind", id, input),
    liveRecoverRewinds: () =>
      invokeTrustedHost<LiveSnapshot[]>("mako:live-rewind-recover"),
    /** A conversation's edited prompts' versions, by request: the conversation each was first sent in, then each fork. */
    livePromptVersions: (id: string) => invokeTrustedHost<PromptVersionsByRequest>("mako:live-prompt-versions", id),
    /** Saved conversations this host couldn't open as it started; their journals are kept for recovery. */
    unopenedConversations: () => invokeTrustedHost<UnopenedConversation[]>("mako:unopened-conversations"),
    liveFork: (id: string, input: ForkInput) =>
      invokeTrustedHost<LiveSnapshot>("mako:live-fork", id, input),
    liveCapture: (id: string, path: string) =>
      invokeTrustedHost<LiveSnapshot>("mako:live-capture", id, path),
    liveTransfer: (id: string, input: TransferInput) =>
      invokeTrustedHost<LiveSnapshot>("mako:live-transfer", id, input),
    liveEditQueued: (id: string, input: QueuedPromptEdit, intent?: "queue") =>
      invokeTrustedHost<LiveSnapshot>("mako:live-edit-queued", id, input, ...intent ? [intent] : []),
    liveClearQueue: (id: string) =>
      invokeTrustedHost<LiveSnapshot>("mako:live-clear-queue", id),
    liveSignInReadiness: (id: string) =>
      invokeTrustedHost<SignInReadiness | null>("mako:live-sign-in-readiness", id),
    liveSignInResume: (id: string, anyway: boolean) =>
      invokeTrustedHost<SignInResume>("mako:live-sign-in-resume", id, anyway),
    /** Remake worktree, for messages waiting on a Thread's worktree that's gone; then they go. */
    liveFolderRemake: (id: string) => invokeTrustedHost<FolderRecovery>("mako:live-folder-remake", id),
    /** Choose folder: where a conversation's missing folder (or its worktree's project) is now; then what waited goes. */
    liveFolderChoose: (id: string, folder: string) => invokeTrustedHost<FolderRecovery>("mako:live-folder-choose", id, folder),
    liveEarlier: (id: string) =>
      invokeTrustedHost<LiveSnapshot>("mako:live-earlier", id),
    liveBind: (id: string, path: string) =>
      invokeTrustedHost<LiveSnapshot>("mako:live-bind", id, path),
    readLiveFile: (id: string, path: string, purpose?: FileReadPurpose) =>
      invokeTrustedHost<FileContents>("mako:read-live-file", id, path, purpose),
    /** The same, of a conversation's folder, answered by the host it runs on. */
    liveFilesFolders: (id: string, paths: string[], options?: FileFoldersOptions) => invokeTrustedHost<FileFolders>("mako:live-files-folders", id, paths, options),
    liveFilesFind: (id: string, query: string, limit?: number) => invokeTrustedHost<FileFindResults>("mako:live-files-find", id, query, limit),
    liveFilesGrep: (id: string, query: string, options?: FileGrepOptions) => invokeTrustedHost<FileGrepResults>("mako:live-files-grep", id, query, options),
    liveAttach: (path: string) =>
      invokeTrustedHost<LiveSnapshot | null>("mako:live-attach", path),
    remoteFin: (parent: string, thread: string) =>
      invokeTrustedHost<LiveSummary | null>("mako:remote-fin", parent, thread),
    liveSnapshot: (id: string) =>
      invokeTrustedHost<LiveSnapshot | null>("mako:live-snapshot", id),
    liveContextBreakdown: (id: string) =>
      invokeTrustedHost<ContextBreakdown | null>("mako:live-context-breakdown", id),
    /** What the model saw in a turn; answered only to this computer's desk. */
    modelTrace: (target: import("./model-trace.js").ModelTraceTarget, turn: import("./model-trace.js").ModelTraceTurn) =>
      invokeTrustedHost<import("./model-trace.js").ModelTraceAnswer>("mako:model-trace", target, turn),
    liveSuggest: (id: string) =>
      invokeTrustedHost<import("./prompt-suggestions.js").PromptSuggestion | null>("mako:live-suggest", id),
    liveRead: (id: string, input: LiveHistoryRead) =>
      invokeTrustedHost<LiveHistoryChunk>("mako:live-read", id, input),
    preparePromptFiles: (id: string, files: PromptAttachment[], attempt: string) => invokeTrustedHost<PromptAttachment[]>("mako:prepare-prompt-files", id, files, attempt),
    cancelPromptFiles: (attempt: string) => invokeTrustedHost<void>("mako:cancel-prompt-files", attempt),
    liveContinue: (id: string, bindingId: string, requestId: string, text: string, attachments?: PromptAttachment[], tuning?: SessionSettings) =>
      invokeTrustedHost<LiveSnapshot>("mako:live-continue", id, bindingId, requestId, text, attachments, tuning),
    livePrompt: (
      id: string,
      requestId: string,
      text: string,
      attachments?: PromptAttachment[],
      tuning?: SessionSettings,
      intent?: "queue",
      project?: string,
      bindingId?: string
    ) =>
      invokeTrustedHost<LiveRequest>("mako:live-prompt", id, requestId, text, attachments, tuning, ...project ? ["project", { project, bindingId }] : intent ? [intent] : []),
    /** A message whose history its provider refused goes on in a new session on the same harness and account, the conversation handed over; null when it can't now. */
    liveContinueWithHistory: (id: string, requestId: string) => invokeTrustedHost<LiveSnapshot | null>("mako:live-continue-with-history", id, requestId),
    liveHoldUntil: (id: string, requestId: string, input: { after: string; at: number }) =>
      invokeTrustedHost<LiveRequest>("mako:live-hold-until", id, requestId, input),
    livePermission: (
      id: string,
      requestId: string,
      response: LivePermissionResponse
    ) =>
      invokeTrustedHost<void>("mako:live-permission", id, requestId, response),
    /** The answers and messages this host holds for devices it can't reach now, after taking `cancel` back if it's one. */
    heldWrites: (cancel?: import("./held-writes.js").WriteOf) =>
      invokeTrustedHost<import("./held-writes.js").HeldWrite[]>("mako:held-writes", ...cancel ? [cancel] : []),
    liveSetMode: (id: string, modeId: string) =>
      invokeTrustedHost<void>("mako:live-mode", id, modeId),
    liveCancel: (id: string) => invokeTrustedHost<void>("mako:live-cancel", id),
    /** Stop exactly this dispatch, or explicitly idle work. Never fall back to a conversation-wide Stop. */
    liveCancelRequest: async (id: string, requestId: string | null) => {
      // A missing tuple member would otherwise travel through JSON as an explicit null.
      if (requestId !== null && !requestId?.trim()) return false
      return await invokeTrustedHost<boolean>("mako:live-cancel-request", id, requestId) === true
    },
    liveStopAgent: (id: string, nativeId: string) => invokeTrustedHost<boolean>("mako:live-stop-agent", id, nativeId),
    /** Pause all: every turn on this host stops and every message waits, until Resume. How many conversations it touched. */
    pauseAll: () => invokeTrustedHost<number>("mako:pause-all"),
    /** Resume after Pause all: everything, or only `conversations` (an Apex and its Fins). */
    resumeAll: (conversations?: string[]) => invokeTrustedHost<number>("mako:pause-all-resume", conversations),
    pauseAllState: () => invokeTrustedHost<{ at: number } | null>("mako:pause-all-state"),
    /** "Do this first" on a Fin's row: served as Now until its work ends. False when it's no Fin there. */
    agentsFirst: (conversation: string, nativeId: string) => invokeTrustedHost<boolean>("mako:agents-first", conversation, nativeId),
    /** Cancel on a Fin's row while Mako lands its pull request: stopped, or why it's too late. */
    agentsLandCancel: (conversation: string, nativeId: string) => invokeTrustedHost<LandCancelled>("mako:agents-land-cancel", conversation, nativeId),
    liveGoal: (id: string, command: GoalCommand, tuning?: SessionSettings) =>
      invokeTrustedHost<LiveSnapshot>("mako:live-goal", id, command, tuning),
    liveSideQuestion: (id: string, command: SideQuestionCommand) =>
      invokeTrustedHost<LiveSnapshot>("mako:live-side-question", id, command),
    liveReview: (id: string, target: ReviewTarget, tuning?: SessionSettings) =>
      invokeTrustedHost<LiveSnapshot>("mako:live-review", id, target, tuning),
    liveClose: (id: string) => invokeTrustedHost<void>("mako:live-close", id),
    /** The user started writing here: wake it now so its restart overlaps the typing. */
    livePrewarm: (id: string) => invokeTrustedHost<"waking" | "kept-warm" | "unchanged">("mako:live-prewarm", id),
    /** The user started writing a new conversation in `cwd`: prepare what its launch reads. */
    launchPrewarm: (cwd: string) => invokeTrustedHost<void>("mako:launch-prewarm", cwd),
    /**
     * The user is writing a new cloud conversation's first message in `cwd`, for `composingMs` so far: its Thread is
     * made ahead, its machine starting and cloning meanwhile, and once it's ready, `launch`'s harness started there;
     * asked again as they go on.
     */
    cloudPrepare: (cwd: string, composingMs: number, launch?: CloudPrepareLaunch) =>
      invokeTrustedHost<CloudPrepareOutcome>("mako:cloud-prepare", cwd, composingMs, launch),
    /** What a cloud start of `folder` starts from and leaves here, read as Cloud is chosen and again as its Git changes. */
    cloudStartPlan: (folder: string) => invokeTrustedHost<CloudStartPlan>("mako:cloud-start-plan", folder),
    savedWorktree: (request: SavedWorktreeRequest) => invokeTrustedHost<SavedWorktreeReply | null>("mako:saved-worktree", request),
    projectHints: (scope: ProjectSyncScope) => invokeTrustedHost<number[]>("mako:project-hints", scope),
    projectSync: (scope: ProjectSyncScope, enabled?: boolean) => invokeTrustedHost<boolean>("mako:project-sync", scope, enabled),
    projectLink: (request: ProjectRequest, local: string) => invokeTrustedHost<string | null>("mako:project-link", request, local),
    projectHere: (request: ProjectRequest, approved?: ProjectPreview) => invokeTrustedHost<ProjectHere>("mako:project-here", request, approved),
    folderSource: (folder: string) => invokeTrustedHost<FolderSource>("mako:folder-source", folder),
    projectMail: (request: ProjectMailRequest) => invokeTrustedHost<ProjectMailView>("mako:project-mail", request),
    projectStaging: (request: StagingRequest) => invokeTrustedHost<StagingView | null>("mako:project-staging", request),
    projectCoordination: (request: ProjectRead) => invokeTrustedHost<ProjectCoordination>("mako:project-coordination", request),
    projectCoordinate: (request: ProjectEdit) => invokeTrustedHost<ProjectCoordination>("mako:project-coordinate", request),
    projectApexDraft: (folder: string, account: string | null) => invokeTrustedHost<string>("mako:project-apex-draft", folder, account),
    projectApexRelease: (folder: string, account: string | null, choice?: string) => invokeTrustedHost<import("./project-identity.js").ProjectRelease>("mako:project-apex-release", folder, account, choice),
    projectApex: (folder: string, account: string | null, expected?: string, link?: string) => invokeTrustedHost<import("./project-identity.js").ProjectBinding>("mako:project-apex", folder, account, expected, link),
    projectIdentities: (folders: string[]) => invokeTrustedHost<Record<string, string | null>>("mako:project-identities", folders),
    deviceHarnesses: (device: string) => invokeTrustedHost<PlaceHarnesses>("mako:device-harnesses", device),
    deviceHarnessInstall: (device: string, harness: string) => invokeTrustedHost<PlaceInstall>("mako:device-harness-install", device, harness),
    deviceSignIn: (device: string, input: PlaceSignInInput) => invokeTrustedHost<PlaceSignInStarted | null>("mako:device-sign-in", device, input),
    deviceSignInWait: (device: string, id: string) => invokeTrustedHost<PlaceSignInWaited>("mako:device-sign-in-wait", device, id),
    /**
     * Moves the Thread of `conversationId` to the cloud under `move`, a fresh id; asked again with the same id it
     * answers how that move went. Its steps arrive as `thread-move-step` events.
     */
    threadMove: (conversationId: string, move: string, handOff?: ThreadHandOff, to?: ThreadMoveTarget) => invokeTrustedHost<ThreadMoveOutcome>("mako:thread-move", conversationId, move, handOff, to),
    /** What the agent of a conversation asked the person (`AgentAsk`) is answered on the host running it. */
    answerAgentAsk: (conversationId: string, id: string, allow: boolean) => invokeTrustedHost<AgentAskAnswer>("mako:agent-ask-answer", conversationId, id, allow),
    /** What the Thread of a conversation's harnesses here and in the cloud mean for moving it either way, before it moves. */
    threadHarnessCheck: (conversationId: string) => invokeTrustedHost<ThreadHarnessCheck>("mako:thread-harness-check", conversationId),
    /** What moving a Thread to another of the person's devices would meet there, weighed before anything moves. */
    threadMoveCheck: (conversationId: string, to: MoveTarget) => invokeTrustedHost<DeviceMoveCheck>("mako:thread-move-check", conversationId, to),
    /** This Mac's Threads whose agents are working, each with why it couldn't go to the cloud now, if it couldn't. */
    handOffCandidates: () => invokeTrustedHost<HandOffCandidate[]>("mako:handoff-candidates"),
    /** Hands every Thread at work to the cloud as one handoff named `handOff`; each move's steps arrive as `thread-move-step`. */
    handOff: (handOff: string, why: "quit") => invokeTrustedHost<HandOffResult[]>("mako:handoff", handOff, why),
    /** Whether agents at work go to the cloud as this Mac sleeps, and whether it can. */
    handOffSettings: () => invokeTrustedHost<HandOffSettings>("mako:handoff-settings"),
    setHandOffOnSleep: (onSleep: boolean) => invokeTrustedHost<HandOffSettings>("mako:handoff-settings-set", onSleep),
    /** Cloud checkpoints of every Thread with unpushed work, and moving Threads to the cloud when this Mac goes offline, turned on or off. */
    changeHandOffSettings: (change: HandOffChange) => invokeTrustedHost<HandOffSettings>("mako:handoff-settings-change", change),
    /** The Thread of a conversation held since this Mac went away runs here now, whatever the account did meanwhile; answers how many of its Sessions it let go. */
    runHandedOffHere: (conversationId: string) => invokeTrustedHost<number>("mako:handoff-run-here", conversationId),
    /** The conversations whose Thread waits for the account's word since this Mac went away, as `away-held` says them. */
    awayHeldConversations: () => invokeTrustedHost<string[]>("mako:handoff-away-held"),
    cloudCheckpoints: () => invokeTrustedHost<CloudCheckpointItem[]>("mako:cloud-checkpoints"),
    deleteCloudCheckpoints: (thread?: string) => invokeTrustedHost<boolean>("mako:cloud-checkpoints-delete", thread),
    /** Whether this Mac is kept awake while agents work, the person's choice for it, and what's held now. */
    keepAwake: () => invokeTrustedHost<KeepAwakeState>("mako:keep-awake"),
    setKeepAwake: (change: Partial<KeepAwakeSettings>) => invokeTrustedHost<KeepAwakeState>("mako:keep-awake-set", change),
    /**
     * Brings the Thread of a conversation back from the cloud under `move`; its steps arrive as `thread-return-step`
     * events. `options.project`: the folder its project is in now, when the one its worktree was made from moved.
     */
    threadReturn: (conversationId: string, move: string, options?: ThreadReturnOptions) => invokeTrustedHost<ThreadReturnOutcome>("mako:thread-return", conversationId, move, options),
    /** What the account says Continue in the cloud would take for another device's Thread that's off, before the press. */
    threadContinueOffer: (conversationId: string) => invokeTrustedHost<ThreadContinueOffer>("mako:thread-continue-offer", conversationId),
    /**
     * Continues another device's Thread in the cloud while that device is off, under `op`, a fresh UUID; asked again
     * with the same op it joins that continue. Its steps arrive as `thread-continue-step` events.
     */
    threadContinue: (conversationId: string, op: string) => invokeTrustedHost<ThreadContinueOutcome>("mako:thread-continue", conversationId, op),
    /** The account has the cloud: this Mac's recent project folders, newest first, offered once for project bases. */
    cloudOfferProjects: (folders: string[]) => invokeTrustedHost<CloudProjectsOffer>("mako:cloud-offer-projects", folders),

    /* Provider transports with their own sign-in. */
    providerConnections: (refresh?: boolean) =>
      invokeTrustedHost<ProviderConnection[]>("mako:provider-connections", refresh),
    providerConnectionAction: (provider: string, action: ProviderConnectionAction) =>
      invokeTrustedHost<ProviderConnection>("mako:provider-connection-action", provider, action),

    /* This Mac's Mako account; the host pushes `cloud-account` events as it changes. */
    cloudAccount: () => invokeTrustedHost<CloudAccount>("mako:cloud-account"),
    /* What every place of the account spent, and its plans, as each last said; null with no account or a cloud without them. */
    accountUsagePlaces: () => invokeTrustedHost<AccountUsageAnswer | null>("mako:account-usage-places"),
    /* Where an ask that needs the person goes from this Mac now, and why; null where the host never holds one for its banner. */
    noticeRoute: () => invokeTrustedHost<NoticeRoute | null>("mako:notice-route"),
    cloudMachineTime: () => invokeTrustedHost<CloudMachineTimeView | null>("mako:cloud-machine-time"),
    cloudThreadMachine: (conversationId: string) => invokeTrustedHost<CloudThreadMachineView | null>("mako:cloud-thread-machine", conversationId),
    cloudKeepAwake: (conversationId: string, until: number | null) => invokeTrustedHost<CloudThreadMachineView | null>("mako:cloud-keep-awake", conversationId, until),
    /* A cloud Thread's Desktop switch: read (`on` undefined) or set; null from a cloud without it. */
    cloudDesktop: (conversationId: string, on?: boolean) => invokeTrustedHost<ThreadDesktop | null>("mako:cloud-desktop", conversationId, on),
    checkoutRefresh: (folder: string) => invokeTrustedHost<CheckoutRefreshView>("mako:checkout-refresh", folder),
    checkoutRefreshLog: (folder: string) => invokeTrustedHost<string>("mako:checkout-refresh-log", folder),
    checkoutRefreshRun: (folder: string) => invokeTrustedHost<CheckoutRefreshView>("mako:checkout-refresh-run", folder),
    /* How this device's Sessions stand in the account: what's there, what's catching up, and what failed. */
    readingSettings: (account: string, device: string, change?: { on: boolean; previous: string | null }) =>
      invokeTrustedHost<import("./sync-status.js").ReadingStatus | null>("mako:reading-settings", account, device, change),
    reviewSessions: () => invokeTrustedHost<import("./sync-status.js").SessionReview | null>("mako:review-sessions"),
    confirmSessions: (choices: string[]) => invokeTrustedHost<boolean>("mako:confirm-sessions", choices),
    syncStatus: () => invokeTrustedHost<SyncStatus>("mako:sync-status"),
    syncReadings: () => invokeTrustedHost<SyncReadings>("mako:sync-readings"),
    /** A page of every device's Threads from the account's index, newest first; null without Mako Cloud. */
    accountThreadIndex: (search: Omit<import("@mako/protocol/thread-index").ThreadIndexQuery, "account" | "limit">) =>
      invokeTrustedHost<import("@mako/protocol/thread-index").ThreadIndexResults | null>("mako:account-thread-index", search),
    /** Each sync area's last outcome: when it last did its work, what waits, and what fails and why. */
    syncAreas: () => invokeTrustedHost<SyncAreasReading>("mako:sync-areas"),
    /** Every log line naming an id, or an area's, here and on the person's paired desktops, in one timeline. */
    trace: (request: TraceRequest) => invokeTrustedHost<TraceAnswer>("mako:trace", request),
    /** Reads the account's list again now, when nothing else will (Diagnostics' "read-again" fix); resolves as that read ends. */
    threadListReadAgain: () => invokeTrustedHost<void>("mako:thread-list-read-again"),
    /** Reads a Session this Mac couldn't read into its records again, now: whether it was read. */
    syncReadAgain: (harness: string, nativeId: string) => invokeTrustedHost<boolean>("mako:sync-read-again", harness, nativeId),
    /** What Mako itself costs this Mac now: its processes, its file watching and its rescans, for Diagnostics. */
    makoFootprint: () => invokeTrustedHost<MakoFootprint>("mako:mako-footprint"),
    /** macOS's file-change service as this host reads it; the host pushes `file-events-service` as it changes. */
    fileEventsService: () => invokeTrustedHost<FileEventsService>("mako:file-events-service"),
    /** The MCP servers that need the person's sign-in; the host pushes `mcp-sign-ins` as they change. */
    mcpSignIns: () => invokeTrustedHost<McpSignIns>("mako:mcp-sign-ins"),
    /** Signs one in its harness's own way: a command Mako runs, or a page the window opens (`McpSignIn.url`). */
    mcpSignIn: (harness: string, server: string) => invokeTrustedHost<McpSignIns>("mako:mcp-sign-in", harness, server),
    /** Restarts fseventsd through macOS's password dialog, evidence first, and answers with how it went. */
    fileEventsRestart: () => invokeTrustedHost<FileEventsService>("mako:file-events-restart"),
    /** "Not now", or closing the restart's outcome: not said again this episode or today unless it gets worse. */
    fileEventsDismiss: () => invokeTrustedHost<FileEventsService>("mako:file-events-dismiss"),
    /** Each continue in the cloud this Mac pressed or its list says, latest first, for Diagnostics. */
    continueReadings: () => invokeTrustedHost<ContinueReading[]>("mako:continue-readings"),
    cloudTurnOn: () => invokeTrustedHost<CloudTurnOn>("mako:cloud-turn-on"),
    cloudTurnOnCheck: () => invokeTrustedHost<CloudTurnOn>("mako:cloud-turn-on-check"),
    cloudTurnOnRetryBases: () => invokeTrustedHost<CloudTurnOn>("mako:cloud-turn-on-retry-bases"),
    /** Settings › Integrations' setup line; `refresh` reads it again from Xcode's tools. */
    simulatorSetup: (refresh?: boolean) => invokeTrustedHost<SimulatorSetup>("mako:simulator-setup", refresh),
    simulatorSetupPress: (fix: SetupFix, input?: { folder?: string; allowed?: boolean }) => invokeTrustedHost<SimulatorSetup>("mako:simulator-setup-press", fix, input),
    simulatorsList: () => invokeTrustedHost<SimulatorsListed>("mako:simulators-list", { kind: "person" }),
    /** The person, from the panel: opening one takes it over from whichever Thread drives it. */
    simulatorsOpen: (input: SimulatorsOpenInput) => invokeTrustedHost<SimulatorsOpenResult>("mako:simulators-open", { kind: "person" }, input),
    simulatorsAct: (input: SimulatorsActInput) => invokeTrustedHost<SimulatorsActResult>("mako:simulators-act", { kind: "person" }, input),
    simulatorsRelease: (input: SimulatorsReleaseInput) => invokeTrustedHost<SimulatorsReleaseResult>("mako:simulators-release", { kind: "person" }, input),
    /** A viewer's next packets of a simulator's screen, as a base64 `ControlVideoBatch`; waits up to two seconds for one. */
    simulatorsWatch: (input: SimulatorsWatchInput) => invokeTrustedHost<SimulatorsWatchResult>("mako:simulators-watch", { kind: "person" }, input),
    cloudSignIn: () => invokeTrustedHost<CloudAccount>("mako:cloud-sign-in"),
    cloudSignInCancel: () => invokeTrustedHost<CloudAccount>("mako:cloud-sign-in-cancel"),
    cloudHistory: (request: CloudHistoryRequest) => invokeTrustedHost<CloudHistoryAnswer>("mako:cloud-history", request),
    cloudDevices: () => invokeTrustedHost<{ devices: CloudDevice[]; current: string }>("mako:cloud-devices"),
    cloudDeviceRemove: (id: string) => invokeTrustedHost<CloudAccount>("mako:cloud-device-remove", id),
    /** Wakes one of the account's devices asleep, from this Mac or the device on its network, and waits for it to answer (`@mako/protocol/wake`). */
    wakeDevice: (device: string) => invokeTrustedHost<WakeWaited>("mako:wake-device", device),
    /** How this Mac could be woken from the account's other devices, read from its system; null where it can't be. */
    wakeFacts: () => invokeTrustedHost<WakeFacts | null>("mako:wake-facts"),
    /** Turns this Mac's Wake for network access on, macOS asking for the person's password once. */
    wakeTurnOn: () => invokeTrustedHost<WakeFacts>("mako:wake-turn-on"),
    deviceApiRunsSet: (device: string, accept: boolean) => invokeTrustedHost<{ accept: boolean }>("mako:device-api-runs-set", device, accept),
    deviceThreadsSet: (device: string, on: boolean) => invokeTrustedHost<{ on: boolean; byDefault: boolean } | null>("mako:device-threads-set", device, on),
    /** Whether Threads elsewhere may use this device, and what they did here (Settings › Devices). */
    deviceMcp: (act: DeviceMcpAct) => invokeTrustedHost<DeviceMcpRow[]>("mako:device-mcp", act),
    deviceAccess: () => invokeTrustedHost<DeviceAccessView>("mako:device-access"),
    deviceAccessSet: (elsewhere: boolean) => invokeTrustedHost<DeviceAccessView>("mako:device-access-set", elsewhere),
    deviceTrust: () => invokeTrustedHost<DeviceTrustView>("mako:device-trust"),
    deviceTrustAct: (act: DeviceTrustAct) => invokeTrustedHost<DeviceTrustActed>("mako:device-trust-act", act),
    /** `mako:machine-setups`, `-setup-start` and `-setup-stop`, one member so the desk's start set carries one line. */
    // SAFETY: `MachineSetupCall` pairs each call with its channel's argument and answer, and the host's schema checks both.
    machineSetup: ((call = "setups", ...args: Array<MachineSetupInput | string | undefined>) => invokeTrustedHost(`mako:machine-${call}`, ...args.filter((arg) => arg !== undefined))) as MachineSetupCall,
    /* Mako's update on another of the person's devices, asked of its own updater over the account (`PlaceUpdate`). */
    deviceUpdate: (device: string) => invokeTrustedHost<PlaceUpdate>("mako:device-update", device),
    deviceFollow: () => invokeTrustedHost<DeviceFollowState>("mako:device-follow"),
    /*
     * Shared Threads (`@mako/protocol/shares`): the account's links, one conversation shared or its share stopped, from
     * any device; and what a shared conversation's earlier turns made kept by the host running it (`keepMade`).
     */
    shares: () => invokeTrustedHost<ManagedShare[]>("mako:shares"),
    shareOutput: (start: OutputShareStart) => invokeTrustedHost<OutputListing>("mako:share-output", start),
    shareThread: (conversation: string, audience?: ShareAudience) => invokeTrustedHost<ShareListing>("mako:share-thread", conversation, audience),
    changeShare: (token: string, audience: ShareAudience) => invokeTrustedHost<ShareListing>("mako:share-change", token, audience),
    stopShare: (token: string) => invokeTrustedHost<ManagedShare>("mako:share-stop", token),
    /*
     * The account's API keys (`@mako/protocol/public-api`): listed, made and revoked by the person. A key's secret comes
     * back once, in the answer to `apiKeyMake`, for the window that asked to show it.
     */
    apiKeys: () => invokeTrustedHost<ApiKey[]>("mako:api-keys"),
    apiKeyMake: (create: ApiKeyCreate) => invokeTrustedHost<ApiKeyCreated>("mako:api-key-make", create),
    apiKeyRevoke: (id: string) => invokeTrustedHost<void>("mako:api-key-revoke", id),
    pageBundle: (conversation: string, version: string, action: PageBundleAction) => invokeTrustedHost<PageBundleResult>("mako:live-page-bundle", conversation, version, action),
    keepMade: (conversation: string) => invokeTrustedHost<void>("mako:live-keep-made", conversation),
    /* The browsers signed in to the account on the cloud's pages, and signing them out. */
    cloudBrowserSessions: () => invokeTrustedHost<CloudBrowserSession[]>("mako:cloud-browser-sessions"),
    cloudBrowserSessionEnd: (id: string) => invokeTrustedHost<void>("mako:cloud-browser-session-end", id),
    cloudBrowserSessionsEnd: () => invokeTrustedHost<number>("mako:cloud-browser-sessions-end"),
    cloudSignOut: () => invokeTrustedHost<CloudAccount>("mako:cloud-sign-out"),
    /* Whether this Mac's harness sign-ins are shared with the account's cloud machines; `cloud-sign-ins` events follow it. */
    cloudSignIns: (mode?: "current") => invokeTrustedHost<CloudSignInsState>("mako:cloud-sign-ins", ...(mode ? [mode] : [])),
    cloudSignInsOfflineRenewal: (approval: string, enabled: boolean) => invokeTrustedHost<CloudSignInsState>("mako:cloud-sign-ins-offline-renewal", approval, enabled),
    cloudSignInsShare: (sharing: boolean, enrollment?: string) => invokeTrustedHost<CloudSignInsState>("mako:cloud-sign-ins-share", sharing, ...(enrollment === undefined ? [] : [enrollment])),
    /* Signs this Mac's harness in with the sign-in the account already has from another device. */
    cloudSignInsTake: (harness: CloudSignInHarness) => invokeTrustedHost<CloudSignInsState>("mako:cloud-sign-ins-take", harness),
    /* Which of the account's devices hold each sign-in, and taking one back from a device. */
    cloudSignInHolders: () => invokeTrustedHost<SignInHolders>("mako:cloud-sign-in-holders"),
    cloudSignInTakeBack: (harness: string, deviceId: string) => invokeTrustedHost<void>("mako:cloud-sign-in-take-back", harness, deviceId),
    /* "Open pull requests as me": who the account's own GitHub token belongs to, saving one (checked by the cloud first) and removing it. */
    githubToken: () => invokeTrustedHost<GitHubTokenListing | null>("mako:github-token"),
    githubTokenSave: (token: string, repository?: string) => invokeTrustedHost<GitHubTokenListing>("mako:github-token-save", token, repository),
    githubTokenRemove: () => invokeTrustedHost<void>("mako:github-token-remove"),
    /* Cloud access: each project's cloud logins as the account keeps them, setting one cloud's, removing it and testing it. */
    cloudAccess: () => invokeTrustedHost<CloudAccessAnswer>("mako:cloud-access"),
    cloudAccessConnect: (target: CloudConnectionInput) => invokeTrustedHost<CloudConnection>("mako:cloud-access-connect", target),
    cloudAccessSave: (id: string, target: CloudConnectionInput) => invokeTrustedHost<CloudConnection>("mako:cloud-access-save", id, target),
    cloudAccessRemove: (id: string) => invokeTrustedHost<void>("mako:cloud-access-remove", id),
    cloudAccessTest: (id: string, repository?: string) => invokeTrustedHost<CloudAccessTest>("mako:cloud-access-test", id, ...(repository === undefined ? [] : [repository])),
    /* Who cloud commits and pull requests are authored as, and choosing it. */
    githubAuthorship: () => invokeTrustedHost<GitHubAuthorship | null>("mako:github-authorship"),
    githubAuthorshipSave: (as: CommitAuthor) => invokeTrustedHost<GitHubAuthorship>("mako:github-authorship-save", as),
    /* Whether a cloud machine could clone a repository: what a move kept here for its access asks again. */
    githubAccess: (repository: string) => invokeTrustedHost<GitHubAccessAnswer | undefined>("mako:github-access", repository),
    /* A project's carried files (its recipe's `carry`) in Mako Cloud: what goes, the person's word, a file kept on this Mac. */
    cloudCarriedFiles: (folder: string) => invokeTrustedHost<CarriedFilesView>("mako:cloud-carried-files", folder),
    cloudCarriedFilesDecide: (folder: string, allowed: boolean) => invokeTrustedHost<CarriedFilesView>("mako:cloud-carried-files-decide", folder, allowed),
    cloudCarriedFilesKeep: (folder: string, path: string, keep: boolean) => invokeTrustedHost<CarriedFilesView>("mako:cloud-carried-files-keep", folder, path, keep),
    /* The person's own instruction files on cloud machines: which go, which stay and why, and their word, once. */
    cloudGlobalInstructions: () => invokeTrustedHost<GlobalInstructionsView>("mako:cloud-global-instructions"),
    cloudGlobalInstructionsDecide: (allowed: boolean) => invokeTrustedHost<GlobalInstructionsView>("mako:cloud-global-instructions-decide", allowed),
    projectVariables: (folder: string) => invokeTrustedHost<ProjectVariablesView>("mako:project-variables", folder),
    projectVariablesWrite: (folder: string, write: ProjectVariableWrite, target?: ProjectVariableTarget) => invokeTrustedHost<ProjectVariablesView>("mako:project-variables-write", folder, write, ...(target ? [target] : [])),
    /** A value an agent asked for, typed on its card: written to the account by the repository or Thread its ask named, never read back. */
    variablesPut: (put: VariablePut, owner: ProjectVariableOwner) => invokeTrustedHost<void>("mako:variables-put", put, owner),
    /** A value an agent's MCP server asked for, typed on its card: kept for that server alone (a Thread's own with `thread`), never read back. */
    provideMcpSecret: (server: string, secret: string, value: string, thread?: string) => invokeTrustedHost<void>("mako:mcp-secret-provide", server, secret, value, thread),
    /** The person's Sign in to a server on Mako's list that signs in with OAuth: opens their default browser, answers once it's finished. */
    signInMcpServer: (server: string, thread?: string) => invokeTrustedHost<{ signedIn: boolean; why?: string }>("mako:mcp-list-sign-in", server, thread),
    signOutMcpServer: (server: string, thread?: string) => invokeTrustedHost<void>("mako:mcp-list-sign-out", server, thread),
    /** Try again on a stdio server that waits after failed starts (`McpServerRecord.waiting`): the next launch starts it. */
    retryMcpServer: (server: string) => invokeTrustedHost<void>("mako:mcp-retry", server),
    projectVariablesRemove: (folder: string, remove: ProjectVariableRemove, target?: ProjectVariableTarget) => invokeTrustedHost<ProjectVariablesView>("mako:project-variables-remove", folder, remove, ...(target ? [target] : [])),
    projectVariablesHere: (folder: string, on: boolean, target?: ProjectVariableTarget) => invokeTrustedHost<ProjectVariablesView>("mako:project-variables-here", folder, on, ...(target ? [target] : [])),
    /** Settings › Projects & Git › Environment: the project's setup, refresh and cloud snapshot builds. */
    environmentSetup: (folder: string) => invokeTrustedHost<EnvironmentSetupView>("mako:environment-setup", folder),
    environmentSetupLog: (folder: string, build: string) => invokeTrustedHost<string>("mako:environment-setup-log", folder, build),
    environmentSetupRollback: (folder: string) => invokeTrustedHost<EnvironmentSetupView>("mako:environment-setup-rollback", folder),
    environmentSetupRebuild: (folder: string) => invokeTrustedHost<EnvironmentSetupView>("mako:environment-setup-rebuild", folder),
    environmentSetupTest: (folder: string, ref: string) => invokeTrustedHost<EnvironmentSetupView>("mako:environment-setup-test", folder, ref),
    /* A project's Setup: what each place has for it and where each thing stands, and the person's taps on it. */
    setup: (folder: string) => invokeTrustedHost<SetupView>("mako:setup", folder),
    setupAct: (folder: string, act: SetupAct) => invokeTrustedHost<SetupActOutcome>("mako:setup-act", folder, act),
    /** Starts the harness's own sign-in for Mako Cloud to keep; wait, paste and cancel as an account sign-in. */

    /* What this install reports to Mako, and what the person allows. */
    telemetry: () => invokeTrustedHost<TelemetryState>("mako:telemetry"),
    chooseTelemetry: (choice: Partial<TelemetryChoice>) => invokeTrustedHost<TelemetryState>("mako:telemetry-choose", choice),

    /* Harness accounts: several logins per CLI. */
    accounts: (harness?: string) => harness === undefined ? invokeTrustedHost<AccountCatalog>("mako:accounts") : invokeTrustedHost<AccountCatalog>("mako:accounts", harness),
    startAccountLogin: (harness: AccountHarness, renew?: string) =>
      invokeTrustedHost<AccountLogin>("mako:account-login-start", harness, renew),
    startAccountKindLogin: (harness: AccountHarness, kind: AccountLoginKind) =>
      invokeTrustedHost<AccountLogin>("mako:account-kind-login-start", harness, kind),
    waitAccountLogin: (id: string) =>
      invokeTrustedHost<AccountLoginResult>("mako:account-login-wait", id),
    submitAccountLoginCode: (id: string, code: string) =>
      invokeTrustedHost<void>("mako:account-login-code", id, code),
    cancelAccountLogin: (id: string) =>
      invokeTrustedHost<void>("mako:account-login-cancel", id),
    addAccountKey: (harness: AccountHarness, key: string) => invokeTrustedHost<void>("mako:account-add-key", harness, key),
    checkAccountKey: (harness: AccountHarness, key: string) =>
      invokeTrustedHost<{ models: ConnectionModel[]; truncated: boolean }>("mako:account-check-key", harness, key),
    captureAccount: (harness: AccountHarness, name: string) =>
      invokeTrustedHost<void>("mako:account-capture", harness, name),
    selectAccount: (harness: AccountHarness, name: string | null) =>
      invokeTrustedHost<void>("mako:account-select", harness, name),
    removeAccount: (harness: AccountHarness, name: string) =>
      invokeTrustedHost<AccountRemovalOutcome>("mako:account-remove", harness, name),
    accountRemovalPlan: (harness: AccountHarness, name: string) =>
      invokeTrustedHost<AccountRemovalPlan>("mako:account-removal-plan", harness, name),
    keepAccount: (harness: AccountHarness, name: string) =>
      invokeTrustedHost<boolean>("mako:account-keep", harness, name),
    accountUsage: (harness: AccountProvider, name: string) =>
      invokeTrustedHost<AccountUsage>("mako:account-usage", harness, name),
    /** This window shows a usage surface, said as one opens and each minute while it shows, or shows none now (`UsageViewers`). */
    usageShown: (shown: boolean) => invokeTrustedHost<void>("mako:usage-shown", shown),
    /** What an account's limits hold it to now (`HarnessAccounts.cooldowns`): out until a reset, checking again, or a throttle; per model where one model's. */
    accountCooldowns: (harness: AccountProvider, name: string) =>
      invokeTrustedHost<{ model?: string; reading: CooldownReading }[]>("mako:account-cooldowns", harness, name),
    useResetCredit: (harness: AccountProvider, name: string, attempt: string, credit?: string) =>
      invokeTrustedHost<ResetCreditOutcome>("mako:account-reset", harness, name, attempt, credit),

    /* Model connections: gateways, local servers and endpoints, kept once and served through OpenCode. */
    modelConnections: () => invokeTrustedHost<ModelConnectionsSnapshot>("mako:model-connections"),
    checkModelConnection: (input: ModelConnectionCheckInput) =>
      invokeTrustedHost<ModelConnectionCheck>("mako:model-connection-check", input),
    addModelConnection: (input: ModelConnectionInput) =>
      invokeTrustedHost<ModelConnectionView>("mako:model-connection-add", input),
    enableModelConnection: (id: string, enabled: boolean) =>
      invokeTrustedHost<void>("mako:model-connection-enable", id, enabled),
    removeModelConnection: (id: string) =>
      invokeTrustedHost<void>("mako:model-connection-remove", id),
    testModelConnection: (id: string) =>
      invokeTrustedHost<ModelConnectionTest>("mako:model-connection-test", id),
    localModelServers: () =>
      invokeTrustedHost<LocalModelServer[]>("mako:model-connection-local"),

    /* The Agents settings section. */
    harnessProfiles: (force?: boolean) =>
      invokeTrustedHost<HarnessProfile[]>("mako:harness-profiles", force),
    harnessAvailability: () =>
      invokeTrustedHost<Record<string, boolean>>("mako:harness-availability"),
    harnessUpdates: (refresh?: boolean) =>
      invokeTrustedHost<Record<string, HarnessUpdateInfo>>("mako:harness-updates", refresh),
    runHarnessUpdate: (provider: string) =>
      invokeTrustedHost<HarnessUpdateInfo>("mako:harness-update", provider),
    removeHarnessDownload: (provider: string, version: string) =>
      invokeTrustedHost<HarnessUpdateInfo>("mako:harness-remove-download", provider, version),
    reinstallHarnessDownload: (provider: string) =>
      invokeTrustedHost<HarnessUpdateInfo>("mako:harness-reinstall-download", provider),
    runHarnessInstall: (provider: string) =>
      invokeTrustedHost<HarnessUpdateInfo>("mako:harness-install", provider),
    daemonStatus: () =>
      invokeTrustedHost<{
        pid: number
        startedAt: number
        sessions: number
      } | null>("mako:daemon-status"),
    daemonLogin: () => invokeTrustedHost<boolean | null>("mako:daemon-login"),
    setDaemonLogin: (enabled: boolean) =>
      invokeTrustedHost<void>("mako:daemon-login-set", enabled),

    controlPreviewSource: (conversationId: string, sourceId?: string) =>
      invokeTrustedHost<string | null>(
        "mako:control-preview-source",
        conversationId, ...(sourceId ? [sourceId] : [])
      ),
    appshotWindows: () =>
      invokeTrustedHost<import("@mako/control-runtime/contracts").AppshotWindow[]>(
        "mako:appshot-windows"
      ),
    captureAppshot: (target: import("@mako/control-runtime/contracts").AppshotTarget) =>
      invokeTrustedHost<import("@mako/control-runtime/contracts").Appshot>(
        "mako:appshot-capture",
        target
      ),
    /** The window the person is in, never one of `exclude`'s (Mako's own). */
    appshotFrontWindow: (request: import("@mako/control-runtime/contracts").AppshotFrontRequest) =>
      invokeTrustedHost<import("@mako/control-runtime/contracts").AppshotWindow>("mako:appshot-front", request),
    /** Hold the Appshot shortcut in this client, or let it go (`null`); answers whether it holds it. */
    setAppshotShortcut: (shortcut: import("./appshot-shortcut.js").AppshotShortcut | null) =>
      invokeTrustedHost<import("./appshot-shortcut.js").AppshotShortcutState>("mako:appshot-shortcut", shortcut),
    /** Show a capture's flash and card outside the desk, for a person whose Mako is behind another app. */
    appshotFeedback: (feedback: import("./appshot-shortcut.js").AppshotFeedback) =>
      invokeTrustedHost<void>("mako:appshot-feedback", feedback),
    controlPreview: (
      conversationId: string,
      watching: boolean,
      watcher = "panel",
      box?: { width: number; height: number },
      /** The frame this viewer holds: the host answers once a newer one is there, or after a second. */
      after?: string,
      /** The desk page (`page`) this viewer paints from its desktop's own capture: the host sends it no frames of it. */
      paints?: string
    ) =>
      invokeTrustedHost<import("@mako/control-runtime/contracts").ControlPreview | null>(
        "mako:control-preview",
        conversationId,
        watching,
        watcher,
        ...(paints !== undefined && after !== undefined ? [box, after, paints] : after !== undefined ? [box, after] : box ? [box] : [])
      ),
    /**
     * A capture of the desk page a conversation's preview shows (`page`), which the desktop that made it names for
     * this window (a `chromeMediaSource: "tab"` id); none when the preview no longer shows it, or another app made it.
     */
    controlPreviewPage: (conversationId: string, page: string, sourceId?: string) =>
      invokeTrustedHost<string | null>("mako:control-preview-page", conversationId, page, ...(sourceId ? [sourceId] : [])),
    /**
     * A tapped tab's next frame newer than `after` (a sequence), from the host's frame server: a frame packet
     * (`decodeFramePacket`), `none` when no newer one came within a second, or `ended`.
     */
    controlPreviewFrame: (stream: string, key: string, after: number) =>
      invokeTrustedHost<Uint8Array<ArrayBuffer> | "none" | "ended">("mako:control-preview-frame", stream, key, after),
    /** A viewer's next packets of a cloud conversation's preview video, as a `ControlVideoBatch`'s bytes; waits up to a second for one. */
    controlVideo: (conversationId: string, viewer: string, box?: { width: number; height: number }, sourceId?: string) =>
      invokeTrustedHost<Uint8Array<ArrayBuffer>>("mako:control-video", conversationId, viewer, ...(sourceId ? [box ?? null, sourceId] : box ? [box] : [])),
    /** A window's next packets of another device's screen under its key (`screenViewOpen`), as a `ControlVideoBatch`'s bytes; waits up to a second for one. */
    screenViewRead: (device: string, source: import("./screen-view.js").ScreenViewSource, key: string, viewer: string, box?: { width: number; height: number }) =>
      invokeTrustedHost<Uint8Array<ArrayBuffer>>("mako:screen-view-read", device, source, key, viewer, box ?? null),
    /** A key for a window to show and drive a screen: the one call of its reads and input that says who asks. */
    screenViewOpen: (device: string, source: import("./screen-view.js").ScreenViewSource) =>
      invokeTrustedHost<string>("mako:screen-view-open", device, source),
    /** A window's pointer and keys on the screen it shows, under its key (`screenViewOpen`), sent once to the device. */
    screenViewInput: (device: string, source: import("./screen-view.js").ScreenViewSource, key: string, events: readonly import("./screen-view.js").ScreenInputEvent[]) =>
      invokeTrustedHost<void>("mako:screen-view-input", device, source, key, events),
    /** A window stopped showing another device's screen: the watch ends once no window shows it. */
    screenViewLeave: (device: string, source: import("./screen-view.js").ScreenViewSource, viewer: string) =>
      invokeTrustedHost<void>("mako:screen-view-leave", device, source, viewer),
    elementPickTargets: () =>
      invokeTrustedHost<import("./element-picks.js").ElementPickTargets>("mako:element-pick-targets"),
    elementPickSource: (conversation: string, source: string) =>
      invokeTrustedHost<boolean>("mako:element-pick-source", conversation, source),
    freezeElementPick: (request: import("./element-picks.js").ElementPickRequest) =>
      invokeTrustedHost<import("./element-picks.js").FrozenFrame>("mako:element-pick-freeze", request),
    checkElementFrame: (id: string) =>
      invokeTrustedHost<import("./element-picks.js").FreezeStatus>("mako:element-pick-check", id),
    startElementPick: (request: import("./element-picks.js").ElementPickRequest) =>
      invokeTrustedHost<import("./element-picks.js").ElementPickState>("mako:element-pick-start", request),
    waitElementPick: (id: string, waitMs: number) =>
      invokeTrustedHost<import("./element-picks.js").ElementPickState>("mako:element-pick-wait", id, waitMs),
    cancelElementPick: (id: string) =>
      invokeTrustedHost<import("./element-picks.js").ElementPickState | null>("mako:element-pick-cancel", id),
    /** Bring the window this desk is in to the front, when the person comes back to it from another app. */
    surfaceWindow: () => invokeTrustedHost<void>("mako:surface-window"),
    computerPermissions: () =>
      invokeTrustedHost<MakoComputerPermissions>("mako:computer-permissions"),
    prepareBrowserExtension: () =>
      invokeTrustedHost<
        import("./browser-extension.js").BrowserExtensionSetup
      >("mako:browser-extension-setup"),
    browserControlStatus: () =>
      invokeTrustedHost<import("@mako/control-runtime/contracts").BrowserControlStatus[]>(
        "mako:browser-control-status"
      ),
    preferBrowser: (browser: string | null) =>
      invokeTrustedHost<import("@mako/control-runtime/contracts").BrowserControlStatus[]>(
        "mako:browser-control-prefer",
        browser
      ),
    connectBrowser: (browser: string) =>
      invokeTrustedHost<import("@mako/control-runtime/contracts").BrowserControlStatus[]>(
        "mako:browser-control-connect",
        browser
      ),
    disconnectBrowser: (browser: string) =>
      invokeTrustedHost<import("@mako/control-runtime/contracts").BrowserControlStatus[]>(
        "mako:browser-control-disconnect",
        browser
      ),
    requestComputerPermissions: () =>
      invokeTrustedHost<MakoComputerPermissions>(
        "mako:computer-permissions-request"
      ),
    /** Take away what Mako put on a Linux desktop for computer use (KWin's capture entry, GNOME's Shell helper). */
    revokeComputerPermissions: () =>
      invokeTrustedHost<MakoComputerPermissions>(
        "mako:computer-permissions-revoke"
      ),
    computerDriver: () =>
      invokeTrustedHost<import("./mcp-skills-integrations.js").CuaDriverStatus>(
        "mako:computer-driver"
      ),
    updateComputerDriver: () =>
      invokeTrustedHost<import("./mcp-skills-integrations.js").CuaDriverStatus>(
        "mako:computer-driver-update"
      ),

    /* MCP discovery is read-only; sync is always an explicit settings action. */
    integrations: () =>
      invokeTrustedHost<IntegrationCatalogSnapshot>("mako:integrations"),
    discoverMcp: () =>
      invokeTrustedHost<McpRegistrySnapshot>("mako:mcp-discover"),
    nativeAuthoringCatalog: () => invokeTrustedHost<AuthoringCatalog>("mako:native-authoring-catalog"),
    nativeAuthoringView: (target: AuthoringTarget) => invokeTrustedHost<AuthoringView>("mako:native-authoring-view", target),
    previewNativeAuthoring: (target: AuthoringTarget, change: AuthoringChange) => invokeTrustedHost<AuthoringPlan>("mako:native-authoring-preview", target, change),
    applyNativeAuthoring: (target: AuthoringTarget, change: AuthoringChange, revision: string | null) =>
      invokeTrustedHost<AuthoringApplied>("mako:native-authoring-apply", target, change, revision),
    /** Adds, replaces, switches or removes a server on Mako's own list, which every harness gets; answers the servers again. */
    changeMcpList: (change: McpListChange) =>
      invokeTrustedHost<McpRegistrySnapshot>("mako:mcp-list-change", change),
    previewMcpSync: (serverId: string, target: McpSyncTarget) =>
      invokeTrustedHost<McpSyncPreview>(
        "mako:mcp-sync-preview",
        serverId,
        target
      ),
    applyMcpSync: (serverId: string, target: McpSyncTarget) =>
      invokeTrustedHost<McpRegistrySnapshot>(
        "mako:mcp-sync-apply",
        serverId,
        target
      ),

    discoverSkills: () =>
      invokeTrustedHost<SkillRegistrySnapshot>("mako:skills-discover"),
    /** The `$skill` names in a message, resolved for the provider that will answer it. */
    resolveSkillReferences: (names: string[], harness: string) =>
      invokeTrustedHost<SkillReference[]>(
        "mako:skills-resolve",
        names,
        harness
      ),
    previewSkillSync: (skillId: string, target: SkillSyncTarget) =>
      invokeTrustedHost<SkillSyncPreview>(
        "mako:skills-sync-preview",
        skillId,
        target
      ),
    previewSkillRemove: (skillId: string, target: SkillSyncTarget) =>
      invokeTrustedHost<SkillSyncPreview>(
        "mako:skills-remove-preview",
        skillId,
        target
      ),
    applySkillSync: (skillId: string, targets: SkillSyncTarget[]) =>
      invokeTrustedHost<SkillRegistrySnapshot>(
        "mako:skills-sync-apply",
        skillId,
        targets
      ),

    /* Tabs. Session-scoped calls below always address the active tab. */
    openTab: (options?: { cwd?: string; sessionPath?: string }) =>
      invokeTrustedHost<TabSnapshot>("mako:open-tab", options),
    closeTab: (id: string) =>
      invokeTrustedHost<{
        tabs: string[]
        activeId: string
        opened?: TabSnapshot
      }>("mako:close-tab", id),
    activateTab: (id: string) =>
      invokeTrustedHost<boolean>("mako:activate-tab", id),

    listSessions: (cwd?: string, scope?: "workspace" | "all") =>
      invokeTrustedHost<SessionSummary[]>("mako:list-sessions", cwd, scope),
    openSession: (path: string) =>
      invokeTrustedHost<SessionState>("mako:open-session", path),
    newSession: () => invokeTrustedHost<SessionState>("mako:new-session"),
    /** `conversation`: the live conversation whose folder this is; one on a cloud machine is read there. */
    setCwd: (cwd: string, conversation?: string) =>
      invokeTrustedHost<TabSnapshot>("mako:set-cwd", cwd, conversation),
    setName: (name: string) => invokeTrustedHost<void>("mako:set-name", name),

    prompt: (
      text: string,
      mode?: "steer" | "followUp",
      images?: Array<{ mimeType: string; data: string }>
    ) => invokeTrustedHost<void>("mako:prompt", text, mode, images),
    abort: () => invokeTrustedHost<void>("mako:abort"),
    clearQueue: () => invokeTrustedHost<void>("mako:clear-queue"),
    navigateTree: (targetId: string) =>
      invokeTrustedHost<SessionState>("mako:navigate-tree", targetId),
    fork: (entryId: string, position: "before" | "at" = "before") =>
      invokeTrustedHost<
        | { cancelled: true }
        | { cancelled: false; text?: string; tab: TabSnapshot }
      >("mako:fork", entryId, position),
    compact: (instructions?: string) =>
      invokeTrustedHost<void>("mako:compact", instructions),
    setAutoCompaction: (enabled: boolean) =>
      invokeTrustedHost<void>("mako:set-auto-compaction", enabled),

    listModels: () => invokeTrustedHost<ModelInfo[]>("mako:list-models"),
    setModel: (provider: string, id: string) =>
      invokeTrustedHost<void>("mako:set-model", provider, id),
    setThinking: (level: ThinkingLevel) =>
      invokeTrustedHost<void>("mako:set-thinking", level),

    capabilities: () => invokeTrustedHost<Capabilities>("mako:capabilities"),
    setActiveTools: (names: string[]) =>
      invokeTrustedHost<void>("mako:set-active-tools", names),
    runCommand: (name: string, args?: string) =>
      invokeTrustedHost<void>("mako:run-command", name, args),

    createWorkspaceText: (cwd: string, path: string, text: string) =>
      invokeTrustedHost<string>("mako:create-workspace-text", cwd, path, text),
    listFiles: () => invokeTrustedHost<WorkspaceFile[]>("mako:list-files"),
    /** The Files view's folders of this window's workspace, from the host's index of it. */
    filesFolders: (paths: string[], options?: FileFoldersOptions) => invokeTrustedHost<FileFolders>("mako:files-folders", paths, options),
    filesFind: (query: string, limit?: number) => invokeTrustedHost<FileFindResults>("mako:files-find", query, limit),
    filesGrep: (query: string, options?: FileGrepOptions) => invokeTrustedHost<FileGrepResults>("mako:files-grep", query, options),
    readFile: (path: string) =>
      invokeTrustedHost<FileContents>("mako:read-file", path),
    watchFile: (path: string) =>
      invokeTrustedHost<void>("mako:watch-file", path),
    unwatchFile: () => invokeTrustedHost<void>("mako:unwatch-file"),
    search: (query: string, options?: SearchOptions) =>
      invokeTrustedHost<SearchResults>("mako:search", query, options),

    selectGitRepository: (cwd: string, root: string) => invokeTrustedHost<GitStatus>("mako:git-select-repository", cwd, root),
    gitRemote: (input: GitRemoteInput) => invokeTrustedHost<GitRemoteResult>("mako:git-remote", input),
    gitStatus: () => invokeTrustedHost<GitStatus>("mako:git-status"),
    gitDiff: (path: string) =>
      invokeTrustedHost<GitDiff>("mako:git-diff", path),
    gitDiffAll: () =>
      invokeTrustedHost<{ diffs: GitDiff[]; truncated: number }>(
        "mako:git-diff-all"
      ),
    gitStage: (paths: string[]) =>
      invokeTrustedHost<void>("mako:git-stage", paths),
    gitUnstage: (paths: string[]) =>
      invokeTrustedHost<void>("mako:git-unstage", paths),
    /** Puts the files back as HEAD has them; what they held is kept in Git's stash. */
    gitDiscard: (paths: string[]) =>
      invokeTrustedHost<{ stash: string }>("mako:git-discard", paths),
    gitRestoreDiscarded: (stash: string) =>
      invokeTrustedHost<void>("mako:git-restore-discarded", stash),
    gitChangedSince: (ref: string) =>
      invokeTrustedHost<{ base: string; files: GitFile[] } | null>("mako:git-changed-since", ref),
    gitDefaultBranch: () =>
      invokeTrustedHost<string | null>("mako:git-default-branch"),
    gitSinceDiff: (base: string, path: string) =>
      invokeTrustedHost<GitDiff>("mako:git-since-diff", base, path),
    gitStageAll: () => invokeTrustedHost<void>("mako:git-stage-all"),
    gitUnstageAll: () => invokeTrustedHost<void>("mako:git-unstage-all"),
    /** Makes the workspace's folder a Git repository (`git init`), for a project that isn't one yet. */
    gitInit: () => invokeTrustedHost<void>("mako:git-init"),
    gitCommit: (message: string, options?: { amend?: boolean }) =>
      invokeTrustedHost<void>("mako:git-commit", message, options),
    gitPush: (input: GitPushInput) =>
      invokeTrustedHost<void>("mako:git-push", input),
    gitLog: (limit?: number) =>
      invokeTrustedHost<GitCommitEntry[]>("mako:git-log", limit),
    gitCommitFiles: (hash: string) =>
      invokeTrustedHost<GitCommitFile[]>("mako:git-commit-files", hash),
    gitCommitFileDiff: (hash: string, path: string) =>
      invokeTrustedHost<GitDiff>("mako:git-commit-file-diff", hash, path),
    gitCommitDiffAll: (hash: string) =>
      invokeTrustedHost<{ diffs: GitDiff[]; truncated: number }>(
        "mako:git-commit-diff-all",
        hash
      ),
    generateCommitMessage: (input: CommitGenerationInput) =>
      invokeTrustedHost<CommitGenerationResult>(
        "mako:git-generate-message",
        input
      ),
    cancelCommitGeneration: (requestId: string) =>
      invokeTrustedHost<void>("mako:git-cancel-generation", requestId),
    utilityModelSettings: () =>
      invokeTrustedHost<UtilityModelSettings>("mako:utility-model-settings"),
    /** What does a small task: `auto` or a model `utilityModelSettings` lists; for `THREAD_TITLES` or `PROMPT_SUGGESTIONS`, `on` or `off`. */
    chooseUtilityModel: (task: UtilityTask | typeof THREAD_TITLES | typeof import("./prompt-suggestions.js").PROMPT_SUGGESTIONS, choice: string) =>
      invokeTrustedHost<void>("mako:utility-choice", task, choice),
    /** The order Mako tries harnesses in for setup and commit messages; empty goes back to Mako's. */
    saveHarnessOrder: (order: string[], scope?: string) =>
      invokeTrustedHost<void>("mako:harness-order", order, ...scopeArgument(scope)),
    /** The harness order the person saved; empty until they reorder. */
    savedHarnessOrder: () =>
      invokeTrustedHost<string[]>("mako:harness-order-saved"),
    utilityModelCatalog: (input: UtilityCatalogInput) =>
      invokeTrustedHost<UtilityCatalog>("mako:utility-model-catalog", input),
    connectUtilityModel: (input: UtilityConnectionInput) =>
      invokeTrustedHost<UtilityConnection>("mako:utility-model-connect", input),
    disconnectUtilityModel: (provider: UtilityProvider) =>
      invokeTrustedHost<void>("mako:utility-model-disconnect", provider),
    stageFile: (name: string, base64: string) =>
      invokeTrustedHost<StagedFile>("mako:stage-file", name, base64),
    /** One piece of a file with no path, at most `STAGED_PART_BYTES` of it; `into` is what the piece before answered. */
    stageFilePart: (name: string, base64: string, into?: { path: string; offset: number }) =>
      invokeTrustedHost<StagedFile>("mako:stage-file-part", name, base64, into),
    stageFilePath: (sourcePath: string) =>
      invokeTrustedHost<StagedFile>("mako:stage-file-path", sourcePath),
    /** The OS path behind a dropped/picked File — the fast lane for staging. */
    pathForFile: transport.pathForFile,
    resolveFileUrl: transport.resolveFileUrl,
    listPlugins: () =>
      invokeTrustedHost<Array<{ id: string; source: string; error?: string }>>(
        "mako:list-plugins"
      ),
    pluginsDir: () => invokeTrustedHost<string>("mako:plugins-dir"),
    writePlugin: (id: string, source: string) =>
      invokeTrustedHost<void>("mako:write-plugin", id, source),
    deletePlugin: (id: string) =>
      invokeTrustedHost<void>("mako:delete-plugin", id),
    revealPlugins: () => invokeTrustedHost<void>("mako:reveal-plugins"),

    defaultCommitPrompt: () =>
      invokeTrustedHost<string>("mako:default-commit-prompt"),

    /* GitHub, via the `gh` CLI. See packages/host/src/git/github.ts for why. */
    githubStatus: () => invokeTrustedHost<GitHubStatus>("mako:github-status"),
    /* Signs `gh` in on this Mac through GitHub's device page: the code to enter, then the end once GitHub confirms. */
    githubSignIn: () => invokeTrustedHost<GitHubSignInStart>("mako:github-sign-in"),
    /* Installs the GitHub CLI for the person: Homebrew where it's there, else GitHub's own release. */
    githubCliInstall: () => invokeTrustedHost<GitHubCliInstall>("mako:github-cli-install"),
    githubSignInFinished: () => invokeTrustedHost<GitHubSignInEnd>("mako:github-sign-in-finished"),
    githubSignInCancel: () => invokeTrustedHost<void>("mako:github-sign-in-cancel"),
    /* Signs gh in with the GitHub token the person's account already holds: no code to enter. */
    githubSignInAccount: () => invokeTrustedHost<GitHubSignInEnd>("mako:github-sign-in-account"),
    /* Connect GitHub for the cloud: this Mac's gh sign-in tells the account who the person is on GitHub, once. */
    githubConnect: () => invokeTrustedHost<GitHubConnectAnswer>("mako:github-connect"),
    /* Connect GitHub through Mako's GitHub App: who the cloud knows, a code to enter on GitHub, and how it stands. */
    githubAccount: () => invokeTrustedHost<GitHubCloudAccount | null>("mako:github-account"),
    githubDisconnect: (expected: GitHubDisconnect) => invokeTrustedHost<GitHubDisconnectResult>("mako:github-disconnect", expected),
    githubDeviceStart: () => invokeTrustedHost<GitHubDeviceStart>("mako:github-device-start"),
    githubDevicePoll: (flow: string) => invokeTrustedHost<GitHubDevicePoll>("mako:github-device-poll", flow),
    githubDeviceCancel: (flow: string) => invokeTrustedHost<void>("mako:github-device-cancel", flow),
    pullRequest: () =>
      invokeTrustedHost<PullRequest | null>("mako:pull-request"),
    pullRequests: (limit?: number) =>
      invokeTrustedHost<PullRequest[]>("mako:pull-requests", limit),
    /** Any pull request of the workspace's GitHub repository by number, title, head branch or author. */
    pullRequestSearch: (request: PullRequestSearchRequest) =>
      invokeTrustedHost<PullRequestSearchResult>("mako:pull-request-search", request),
    /** Any issue of the workspace's GitHub repository by number, title, label or author. */
    issueSearch: (request: IssueSearchRequest) => invokeTrustedHost<IssueSearchResult>("mako:issue-search", request),
    pullBranches: () => invokeTrustedHost<string[]>("mako:pull-branches"),
    /** Projects' pull requests or issues across their GitHub repositories, each repository read on its own. */
    projectBoard: (request: BoardRequest) => invokeTrustedHost<Board>("mako:project-board", request),
    /** One pull request a board listed: its words, checks, reviews and files. */
    boardPull: (request: BoardPullRequest) => invokeTrustedHost<BoardPullDetail>("mako:board-pull", request),
    /** One issue a board listed: its words, labels and assignees, and the Threads linked to it. */
    boardIssue: (request: BoardIssueRequest) => invokeTrustedHost<BoardIssueDetail>("mako:board-issue", request),
    createPull: (options: {
      title: string
      body: string
      base?: string
      draft?: boolean
      /** As Mako's App this once, where the person opens pull requests as themselves and chose that after a refusal. */
      as?: "app"
    }) => invokeTrustedHost<PullRequest | null>("mako:create-pull", options),
    mergePull: (strategy: MergeMethod, as?: "app") =>
      invokeTrustedHost<PullRequest | null>("mako:merge-pull", strategy, as),
    /** How many failed GitHub Actions runs were re-run. */
    rerunChecks: () => invokeTrustedHost<number>("mako:rerun-checks"),
    /** A GitHub owner's public avatar as a data URL (`owner` or `owner/name`; only the owner is used), kept by the host. */
    repoAvatar: (owner: string) =>
      invokeTrustedHost<string | undefined>("mako:repo-avatar", owner),
    /** A logo or icon file the project keeps in its folder, as a data URL (`git/project-image.ts`); undefined for none. */
    projectImage: (folder: string) => invokeTrustedHost<string | undefined>("mako:project-image", folder),
    userAvatar: () => invokeTrustedHost<string | undefined>("mako:user-avatar"),

    usage: () => invokeTrustedHost<UsageSummary>("mako:usage"),
    /** `contracts/automations.ts`: one project's automations, or every project's. */
    automations: (project?: string) => invokeTrustedHost<AutomationsReading>("mako:automations-read", project),
    automationOutputs: (project: string, id: string) => invokeTrustedHost<AutomationOutput[]>("mako:automations-outputs", project, id),
    automationOutput: (series: string, revision: number) => invokeTrustedHost<string>("mako:automations-output", series, revision),
    automationRuns: (project: string, id?: string, limit?: number) => invokeTrustedHost<AutomationRun[]>("mako:automations-runs", project, id, limit),
    /** The person's own edit, applied at once; `replaces` is the id it had, when renamed. */
    saveAutomation: (project: string, definition: JsonValue, replaces?: string, approve?: string) => invokeTrustedHost<AutomationProjectReading>("mako:automations-save", project, definition, replaces, approve),
    deleteAutomation: (project: string, id: string) => invokeTrustedHost<AutomationProjectReading>("mako:automations-delete", project, id),
    setAutomationEnabled: (project: string, id: string, enabled: boolean, approve?: string) => invokeTrustedHost<AutomationProjectReading>("mako:automations-enabled", project, id, enabled, approve),
    /** The switch of one whose definition is only on another device, by its project's key in the account. */
    setAutomationElsewhere: (key: string, id: string, enabled: boolean) => invokeTrustedHost<AutomationElsewhere[]>("mako:automations-elsewhere", key, id, enabled),
    runAutomation: (project: string, id: string, clientKey: string, approve?: string) => invokeTrustedHost<AutomationRunNowResult>("mako:automations-run-now", project, id, clientKey, approve),
    /** An occurrence waiting for its preferred device, run now on this one or in the cloud. */
    runWaitingAutomation: (project: string, id: string, occurrence: string, place: "here" | "cloud") => invokeTrustedHost<AutomationRunNowResult>("mako:automations-run-waiting", project, id, occurrence, place),
    decideAutomationProposal: (proposal: string, approve: boolean) => invokeTrustedHost<AutomationProposal>("mako:automations-decide", proposal, approve),
    /** An agent's skill proposal as its card shows it; null once the host keeps no such proposal. */
    configProposal: (of: Exclude<ProposalKind, "automation">, proposal: string) => invokeTrustedHost<ConfigProposalView | null>("mako:config-proposal", of, proposal),
    decideConfigProposal: (of: Exclude<ProposalKind, "automation">, proposal: string, approve: boolean) => invokeTrustedHost<ConfigProposalView | null>("mako:config-proposal-decide", of, proposal, approve),
    draftAutomation: (conversationId: string) => invokeTrustedHost<AutomationDraft>("mako:automations-draft", conversationId),
    automationTemplates: () => invokeTrustedHost<AutomationTemplate[]>("mako:automations-templates"),
    /** The run a Thread is, by its conversation, however old: for "Run of <name>"; null for a Thread no automation started. */
    automationRunOf: (conversation: string) => invokeTrustedHost<AutomationRunOf | null>("mako:automations-run-of", conversation),
    /** A webhook for an automation's trigger, made in the account or its secret rotated: the secret is shown this once. */
    automationNotebook: (project: string, id: string, fingerprint: string, action: NotebookAction, token?: string) => invokeTrustedHost<NotebookReview>("mako:automations-notebook", project, id, fingerprint, action, token),
    automationHook: (name: string, provider?: AutomationHook["provider"], rotate?: boolean, secret?: string) => invokeTrustedHost<AutomationHook>("mako:automations-hook", name, provider, rotate, secret),

    lifecycleState: () =>
      invokeTrustedHost<LifecycleState>("mako:lifecycle-state"),
    lifecycleCommand: (command: LifecycleCommand) =>
      invokeTrustedHost<LifecycleState>("mako:lifecycle-command", command),
    quitClient: () => invokeTrustedHost<void>("mako:quit-client"),
    /** This window's link to its host, lost: try it again now rather than at its next backoff. Answered by the client. */
    reconnectHost: () => invokeTrustedHost<void>("mako:reconnect-host"),
    /** Quit this client, drafts saved, and open it again: it attaches to its host, or starts one. Answered by the client. */
    checkoutUpdate: (action: "state" | "build" | "switch") => invokeTrustedHost<CheckoutUpdate>("mako:checkout-update", action),
    restartClient: () => invokeTrustedHost<void>("mako:restart-client"),
    acknowledgeShutdown: (requestId: string) =>
      invokeTrustedHost<void>("mako:shutdown-ack", requestId),
    installationState: () =>
      invokeTrustedHost<UpdateInstallation>("mako:installation-state"),
    selectUpdateSource: (path: string) =>
      invokeTrustedHost<UpdateInstallation>("mako:select-update-source", path),
    /** Fetches the source checkout's upstream and reads where the checkout stands; `force` fetches even within a minute of the last. */
    checkUpdateSource: (force: boolean) =>
      invokeTrustedHost<UpdateInstallation>("mako:check-update-source", force),
    /** Builds an update from `from`, or from what the source's reading recommends. */
    buildUpdate: (from?: UpdateBuildFrom) => invokeTrustedHost<void>("mako:build-update", ...from ? [from] : []),
    /** Measures a built update's performance again, after a Mac too busy to measure it. */
    measureUpdateAgain: () => invokeTrustedHost<void>("mako:measure-update-again"),
    /** Turns building and installing the upstream by itself on or off (Settings › Maintenance). */
    setUpdateAutomatic: (on: boolean) => invokeTrustedHost<UpdateInstallation>("mako:set-update-automatic", on),
    updateState: () => invokeTrustedHost<UpdateState>("mako:update-state"),
    checkUpdates: () => invokeTrustedHost<UpdateState>("mako:check-updates"),
    installUpdate: () => invokeTrustedHost<void>("mako:install-update"),
    /** Quit and come back on the current build; conversations reopen from their journals. */
    relaunch: () => invokeTrustedHost<void>("mako:relaunch"),
    openPreviewWindow: () =>
      invokeTrustedHost<void>("mako:open-preview-window"),

    /* Crash reports. Local only — see base/crash.ts. */
    crashes: () => invokeTrustedHost<CrashReport[]>("mako:crashes"),
    crashesDir: () => invokeTrustedHost<string>("mako:crashes-dir"),
    /** The host's own log of provider starts, failures and exits; empty when no host log is open. */
    hostLogPath: () => invokeTrustedHost<string>("mako:host-log-path"),
    providerResidency: () =>
      invokeTrustedHost<ProviderResidencySnapshot>(
        "mako:provider-residency"
      ),
    /** The host's Fins and each tree's budgets; null without the Thread store. */
    agentsDiagnostics: () =>
      invokeTrustedHost<AgentsDiagnostics | null>("mako:agents-diagnostics"),
    /** What a conversation's Thread and every Fin under it spent, as memory holds it; null for a Thread with no Fins. */
    agentsThreadSpend: (conversation: string) =>
      invokeTrustedHost<ThreadSpend | null>("mako:agents-thread-spend", conversation),
    /** Moves a message an Apex passed on to one of its Fins to another of them, as the person's own. */
    agentsRedirect: (conversation: string, input: AgentsRedirectInput) =>
      invokeTrustedHost<AgentsRedirected | AgentRefused>("mako:agents-redirect", conversation, input),
    /** Sends a task another Apex handed this conversation's Apex back to it, as the person's decision. */
    apexSendBack: (conversation: string, request: string) =>
      invokeTrustedHost<ApexSentBack | AgentRefused>("mako:apex-send-back", conversation, request),
    /** Sends the person's message from an Apex's conversation straight to one of its Fins, with no Apex turn. */
    agentsDirect: (conversation: string, input: AgentsDirectInput) =>
      invokeTrustedHost<AgentsDirected | AgentRefused>("mako:agents-direct", conversation, input),
    /** Where a Thread held by a limit could go on, for its card (`Agents.nextPlace`). */
    agentsNextPlace: (conversation: string, notice?: string) =>
      invokeTrustedHost<{ label: string; harness: string; choice?: LimitNoticeChoice } | null>("mako:agents-next-place", conversation, ...notice === undefined ? [] : [notice]),
    agentsContinueNext: (conversation: string, id: string, choice?: LimitNoticeChoice) =>
      invokeTrustedHost<boolean>("mako:agents-continue-next", conversation, id, ...choice === undefined ? [] : [choice]),
    /**
     * A tree's limit notice's Wait menu: when its waiting Fins (one, or all it showed) go, at the reset or not before a
     * time (`LimitWaitUntil`). A Thread's own wait is `liveEditQueued`'s `{ kind: "at" }`. `id` names the press.
     */
    agentsWaitUntil: (conversation: string, id: string, until: LimitWaitUntil, choice: LimitWaitChoice) =>
      invokeTrustedHost<boolean>("mako:agents-wait-until", conversation, id, until, choice),
    /** Where a Thread a limit moved can go back to (wait or ask), and when its plan resets. */
    agentsBackPlace: (conversation: string) => invokeTrustedHost<{ label: string; at: number } | null>("mako:agents-back-place", conversation),
    /** The person's "Back to Claude" once the plan reset. */
    agentsGoBack: (conversation: string) => invokeTrustedHost<boolean>("mako:agents-go-back", conversation),
    /** Every place the person can click to from a limit, best first; with `notice`, a tree's, with its waiting Fins. */
    agentsLimitPlaces: (conversation: string, notice?: string) =>
      invokeTrustedHost<LimitPlaces | null>("mako:agents-limit-places", conversation, ...notice === undefined ? [] : [notice]),
    /** A Thread held by a limit goes on at `place` (`LimitPlace.place`; none, the first): the person's click. */
    agentsContinueAt: (conversation: string, id: string, place?: string) =>
      invokeTrustedHost<boolean>("mako:agents-continue-at", conversation, id, ...place === undefined ? [] : [place]),
    /** A Thread between turns moves to another account of its harness and stays there. */
    agentsSwitchAccount: (conversation: string, id: string, account: string, recovery?: LoginRecovery) => invokeTrustedHost<boolean>("mako:agents-switch-account", conversation, id, account, ...(recovery ? [recovery] : [])),
    /** Whether `harness`'s account (`account`, else the selected one) is out now, and one with room: the line before sending. */
    agentsAccountRoom: (harness: string, account?: string) =>
      invokeTrustedHost<AccountRoom | null>("mako:agents-account-room", harness, ...account === undefined ? [] : [account]),
    /** The person's Stop waiting: the conversation's wait it names ends, waking no one. */
    liveWaitStop: (conversation: string, wait: string) =>
      invokeTrustedHost<boolean>("mako:live-wait-stop", conversation, wait),
    agentsRespond: (conversation: string, input: AgentsRespondInput) =>
      invokeTrustedHost<AgentsAnswered | AgentRefused>("mako:agents-respond", conversation, input),
    /** Where each harness stands on an Apex's native spawns: its control, unverified on this version, or words alone. */
    nativeRouting: () =>
      invokeTrustedHost<NativeRoutingReading[]>("mako:native-routing"),
    /** Each time the reader serving the session list was lost or adopted, and its own log's path. */
    sessionReaderHistory: () =>
      invokeTrustedHost<SessionReaderHistory>("mako:session-reader-history"),
    clearCrashes: () => invokeTrustedHost<void>("mako:clear-crashes"),
    reportCrash: (
      kind: "renderer-error" | "renderer-rejection",
      payload: { message: string; stack?: string; source?: string }
    ) => invokeTrustedHost<void>("mako:report-crash", kind, payload),

    /** The folder the person picks in the system's chooser, opened at `defaultPath` when given; null if they cancel. */
    pickFolder: (defaultPath?: string) =>
      defaultPath === undefined ? invokeTrustedHost<string | null>("mako:pick-folder") : invokeTrustedHost<string | null>("mako:pick-folder", defaultPath),
    /** The folders under a path being typed, and what the path itself is. */
    browseFolders: (request: FolderBrowseRequest) => invokeTrustedHost<FolderBrowse>("mako:folders-browse", request),
    /** The Git checkouts the host found under home; a newer scan arrives as `folders-found`. */
    foundCheckouts: (request: FoundCheckoutsRequest) => invokeTrustedHost<FoundCheckouts>("mako:folders-found", request),
    /** Clones a GitHub repository with this Mac's own Git and credentials; progress arrives as `project-clone`. */
    cloneProject: (request: CloneRequest) => invokeTrustedHost<CloneAccepted>("mako:project-clone", request),
    cancelClone: (id: string) => invokeTrustedHost<void>("mako:project-clone-cancel", id),
    /** Makes a new project folder, a Git repository when asked. */
    createProject: (request: CreateProjectRequest) => invokeTrustedHost<{ path: string }>("mako:project-create", request),
    externalEditors: () =>
      invokeTrustedHost<ExternalEditor[]>("mako:external-editors"),
    openInEditor: (path: string, editor?: string) =>
      invokeTrustedHost<void>("mako:open-in-editor", path, editor),
    /** Opens a document in its default app and shows anything else in Finder; `folder`: shows it in Finder either way. */
    revealPath: (path: string, place?: "folder") => invokeTrustedHost<void>("mako:reveal", path, place),
    openUrl: (url: string) => invokeTrustedHost<void>("mako:open-url", url),
    copy: (text: string) => invokeTrustedHost<void>("mako:copy", text),

    /*
     * Desktop notifications and the app-icon badge. These are answered by the
     * client process that owns the window (or the web bridge in a browser),
     * never by the shared host: a banner belongs to the desk you are looking
     * away from, and a badge to the icon in its dock.
     */
    notify: (notification: DesktopNotification) =>
      invokeTrustedHost<NotificationDelivery>("mako:notify", notification),
    dismissNotification: (subject: string) =>
      invokeTrustedHost<void>("mako:notify-dismiss", subject),
    setBadgeCount: (count: number) =>
      invokeTrustedHost<void>("mako:set-badge-count", count),
    notificationPermission: () =>
      invokeTrustedHost<NotificationPermission>("mako:notification-permission"),
    requestNotificationPermission: () =>
      invokeTrustedHost<NotificationPermission>(
        "mako:request-notification-permission"
      ),
    /** System Settings at this app's notifications; false where there's none to open (a browser). */
    openNotificationSettings: () =>
      invokeTrustedHost<boolean>("mako:open-notification-settings"),

    /** Subscribe to host events. Returns a disposer. */
    onEvent: transport.onEvent,
  }
  return api
}

type CurrentBridge = ReturnType<typeof createMakoBridge>
/** A window may still be running an earlier preload. Missing guarded Stop never authorizes an unguarded one. */
export type MakoBridge = Omit<CurrentBridge, "liveCancelRequest"> & Partial<Pick<CurrentBridge, "liveCancelRequest">>
