import type { BuildGate } from "./contracts/build-gate.js"
import { recentWorktree, worktreeActivity } from "./contracts/sync-window.js"
import type { JsonValue } from "./contracts/json.js"
import type { PeerAgent } from "./transport/index.js"
import { ApiRunStarts, RunLogs, RunLogStore, boundTreeOf, cloudFinLimits, declareApiRunMethods, turnKey, type AccountApex, type ListedJournal } from "./conversations/index.js"
import { apiRunUnreachable } from "@mako/protocol/device-runs"
import { cloneableRemote } from "./contracts/place-checkout.js"
import { untilStopped, type HostStopping } from "./base/host-stopping.js"
import { randomBytes, randomUUID } from "node:crypto"
import { recipesOverHttp } from "@mako/protocol/recipes-http"
import { SkillProposalSchema } from "./contracts/skill-tool.js"
import { HookProposalSchema, McpProposalSchema, RuleProposalSchema } from "./contracts/config-kinds.js"
import { ProposalCards, RemovalHold, type ConfigProposalsDeps } from "./base/config-proposals.js"
import { ProseGuard } from "./base/prose-guard.js"
import { skillsBlock, unloadedSkills } from "./contracts/skill-reach.js"
import { machineUsagePath } from "@mako/protocol/account-usage"
import type { RecordsLink } from "@mako/sessions/record-sync"
import { z } from "zod"
import { decodeRuntimeValue, encodeRuntimeValue, type EncodedValue, type RuntimeEvent } from "./contracts/runtime-value.js"
import { within } from "./base/path-style.js"
import { physicalFootprints } from "./base/process-footprint.js"
import { sessionAccessTier } from "./contracts/access.js"
import { closedFinished, listedUnderApex } from "./contracts/agents.js"
import type { LiveStartOptions } from "./contracts/live-conversations.js"
import { FinTargetSchema } from "./contracts/fin-tuning.js"
import { machinePullsPath, type CloudRun, type CloudRunStart, type CloudRunStarted } from "@mako/protocol/automations-cloud"
import { harnessOrder } from "./contracts/harness-defaults.js"
import { listedFins } from "./contracts/children.js"
import { githubRepositoryUrl, type CloudCheckpointItem, type HandOffChange, type MoveTarget, type ThreadMoveTarget, type ThreadHandOff, type ThreadReturnOptions, type ThreadReturnOutcome } from "./contracts/cloud-threads.js"
import { existsSync, watch, type FSWatcher } from "node:fs"
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { controlArtifactsRoot, controlRecordingsRoot } from "@mako/control/program/artifacts"
import { homedir, tmpdir, userInfo } from "node:os"
import { VOCABULARIES } from "@mako/sessions/harnesses"
import type { GlobalInstructionFile } from "./contracts/cloud-global-instructions.js"
import { join, resolve } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { hostLabel, type HostConfig } from "./host-config.js"
import type { HostMethods, RoutedCall, startWebHost } from "./transport/index.js"
import type { HostJobs, JobDemand } from "./base/host-jobs.js"
import type { Foreground } from "./base/foreground.js"
import { heavy } from "./base/heavy-packages.js"
import { CommandGroupLedger, endLeftCommandGroups } from "./base/command-groups.js"
import { localStageRead } from "./base/staged-attachments.js"
import { stagedAttachmentsFolder } from "./base/host-environment.js"
import { processKeychain } from "./base/keychain.js"
import { heldPrintsWriter, redactHeld, VariableValues } from "./base/variable-values.js"
import type { HostWork } from "./base/event-loop.js"
import { Admission } from "./base/admission.js"
import { readPower, type PowerReading } from "./base/power.js"
import { readNetworkCost, type NetworkCost } from "./base/network-cost.js"
import { SessionIdSchema, ThreadIdSchema, type ThreadId } from "./contracts/thread-identity.js"
import { threadArchiveKey, type ArchiveAnswer, type ArchiveCommand, type CloudArchiveOutcome } from "./contracts/thread-lifecycle.js"
import type { ArchivedThread, ListedSession } from "@mako/protocol/thread-listing"
import type { LiveSummary } from "./contracts/live-conversations.js"
import type { Domain } from "./base/host-domains.js"
import { workspaceLog } from "./base/workspace-log.js"
import { hostLog, hostWarn, logsRoot } from "./base/host-log.js"
import { SyncAreas, syncArea } from "./base/sync-areas.js"
import { ToolRefusals } from "./base/tool-refusals.js"
import { errorMessage } from "./base/error-message.js"
import type { PullRequest } from "./contracts/git-workspace-search.js"
import { declareDeviceHarnessMethods, fetchOwnCopies, HARNESS_BUILDS_VARIABLE, followAutoResets, HostWarmer, MachineAccounts, noteTurnEnd, OneShotRoutes, PinnedBuilds, pinnedBuildsRoot, readPlaceHarnesses, warmPieces, type HelperOrigin } from "./harnesses/index.js"
import { HeapWatch, afterCollections, readHeap } from "./base/heap-watch.js"
import { cloudUrl } from "./base/build-identity.js"
import { NativeUnknown } from "./base/native-unknown.js"
import { StreamMismatches } from "./base/stream-mismatches.js"
import type { HostChannel } from "./contracts/host-call-inputs.js"
import { detachedSecrets, type HostSecretStore } from "./base/host-secrets.js"
import type { SessionProofs } from "./base/session-proof.js"
import { ATTRIBUTION_SETTLE_MS, declareAttributionMethods, harnessStores, openAttribution, writtenPaths, type Attribution } from "./attribution/index.js"
import { PEER_FILES_DENIED } from "./contracts/host-connection.js"
import { childProcessReader, SharedWatcherChild, CheckoutLeave, cloudHasAll, cloneRepository, MediaRenditions, OwnedFiles, readSignedFile, readWindowFile, WorkspaceClients, WatchedTrees, Automations, AutomationStore, AutomationCloud, planAutomationStart, reserveStanding, automationUuid, type AutomationStartPorts, AutomationNotStartedError, type AutomationLaunch, type AutomationsDeps, type AutomationThreadReading, childBackend, probeDelivery, administratorPrompt, declareFileEventsMethods, FileEventsServiceWatch, readFseventsd, WatchReadings, type FileHistory, watchTree, watchOutsideGitDir, ConversationFiles, ArtifactPreviews, checkoutConversations, openWorkspaces, openWorkspaceMovers, declareRemoteAppMethods, ViewHints, declareViewHints, BuildSlots, freeMemory, declareWorkspaceMethods, RecipeAccounts, CloudCarriedFiles, declareCarriedFilesMethods, CloudGlobalInstructions, declareGlobalInstructionsMethods, placeGlobalInstructions, declareEnvironmentSetupMethods, EnvironmentSetups, declareCheckoutRefreshMethods, CheckoutRefreshes, ProjectVariables, VariableAsks, MachineVariableAsks, type VariableAsking, declareProjectVariablesMethods, readProjectRecipe, projectRecipe, recipePath, runBaseSetup, RecipeApprovals, declareRecipeApprovalMethods, failedWords, threadArchived, DEFAULT_WORKTREE_RETENTION, answeredElsewhere, ElsewhereBoards, openElsewhereWords, type HostPool, type AgentHost, type WorkspaceMovers, declareSetupMethods, SetupViews, UserAutomations, SHIPPED_GATES, FIX_CHECKS, PullChecks, PULL_CHECKS_EVERY_MS, threadNow, reportOf, pullRepository, readLooseEndsGate, readFriction, readMemoryTidy, automationUsageOf } from "./workspaces/index.js"
import { chatsRoot } from "./base/chats.js"
import { isUserAutomations, USER_AUTOMATIONS } from "./contracts/automations.js"
import { ProposalFile } from "./base/proposal-file.js"
import { LiveHistory } from "./workspaces/index.js"
import { accountCall, GATEWAY_CLIENT, hostClient, hostSocketCall, withHostClient } from "./base/host-client.js"
import { ProviderChildren, readMakoProcesses } from "./base/provider-children.js"
import { commonDirOf } from "@mako/git"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { syncdLogPath } from "@mako/sessions/process-log"
import { makoRecords, streamsRoot } from "@mako/sessions/record-streams"
import { keptOutputsIn, makoViews, type ThreadRef } from "@mako/sessions"
import { threadToken } from "@mako/sessions/thread-references"
import { unreadCounts } from "@mako/sessions/unread-index"
import { watchNetwork } from "./base/network-watch.js"
import { watchWake } from "./base/wake.js"
import { busySinceLastAsk } from "./base/machine-load.js"
import { Advertiser, ADVERTISE_EVERY_MS, linkAdvertisement } from "./base/advertiser.js"
import { deviceProbe, probeCapabilities, type SimulatorFacts } from "./base/capabilities.js"
import { LentHere } from "./base/lent.js"
import { operationWords } from "@mako/protocol/borrow-words"
import { setupStep } from "./contracts/simulator-setup.js"
import { declareTelemetryMethods, declareCloudAccountMethods, DesktopHistory, HistoryIndex, type CloudAccount, type MachineGatewayLink, MachineWorkspace, declareUsageMethods, declareStorageMethods, declareFootprintMethods, readProcessTable, HelperRuns, helperRunsRoot, LeftoverFiles, MakoStorage, ColdRecords, RecordRepacks, UpdateBuildCopies, spendWatch, describeThisDevice, UsageDigestUpload, digestFollowsReadings, Lending, LEND_BEAT_MS, MachineSetups, hostBuildCheckout, machineSetupCache, setUpBuild, declareMachineSetupMethods, DeviceSlots, declareDeviceSlotMethods, declareMachineThreadsChoice, DeviceWake, declareDeviceWakeMethods, systemStirUp, systemTurnOn, WAKE_FACTS_EVERY_MS, wakePortsOf, macIdleSeconds, readMacBanners } from "./usage/index.js"
import { createHarnessHost, machinePreferences, MachineRules, CliReadings, threadHarnesses, openHarnesses, declareHarnessMethods, liveToolEffects, mcpSetupFailures, liveCallBounds, installCloudSignIns, CloudSignInSync, AccessChoiceStore, declareAccessChoiceMethods, PreferenceStore, declarePreferenceMethods, FinDefaultsStore, declareFinDefaultMethods, CallNotes, conversationGateAnswer, ToolDelivery, PendingNotes, WriteHolds, harnessCloud, harnessLabel, type CloudSignInPlace, type PrefetchOutcome, type ProjectTrust } from "./harnesses/index.js"
import type { CloudAccountSignIn, CloudSignIn, CloudSignInInstall, CloudWantedAccount } from "./contracts/cloud-sign-ins.js"
import type { CarriedFile, MachineDesktopAnswer, MachineRefresh, PreparedSetup } from "./contracts/machine-agent.js"
import type { GitHubPerson } from "./contracts/github-person.js"
import { machineOffer, presentMachine, processMachine } from "./base/machine.js"
import { hostPlatform, nodePlatform, onLinux, onMac, onWindows, systemName } from "./base/platform.js"
import { readLoginPath } from "./base/login-path.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import type { KeepAwakeSettings } from "./contracts/keep-awake.js"
import type { LifecycleWork } from "./contracts/app-lifecycle.js"
import { conversationNamed, doneEndsAtWork, turnCarrier, openThreads, declareThreadMethods, declareUnreadRecordMethods, IssueLinks, ISSUE_WATCH_EVERY_MS, ThreadTitler, ThreadIndex, type ThreadStore } from "./threads/index.js"
import type { Control, ControlService } from "./control/index.js"
import type { SimulatorAgent, SimulatorCaller, SimulatorsListed } from "./contracts/simulators.js"
import type { JsonObject } from "./contracts/json.js"
import type { ApexFinCall } from "@mako/protocol/apex-cloud"
import type { Json } from "@mako/protocol"
import { agentCallTrust, MachineRunner, openDeviceTrust, relayedTrust, declareDeviceTrustMethods, remoteCallDigest, type AccountDevice, type RemoteCaller } from "./control/load.js"
import { accountBorrowing, BorrowedSimulators, ControlResidency, ControlSessions, SimulatorTools, controlLine, controlLoad, controlVideoMedia, machineDeviceReach, reconcileDeviceCalls, Vault, type RemoteControl, type RemoteControlDeps } from "./control/load.js"
import type { MediaHandler } from "@mako/protocol"
import { workspaceWrites } from "./base/workspace-writes.js"
import { SyncRecorder } from "./contracts/sync-readings.js"
import { RuleProposals, MemoryMerges, AgentAskGate, AutomationTool, HarnessTool, MachineTool, SettingsTool, AppearanceTool, declareAppearanceMethods, declareAutomationToolMethods, declareHarnessToolMethods, declareMachineToolMethods, declareSettingsMethods, FinCapacity, FinCostModel, FinCostSampler, BuildLane, buildBytes, buildLeave, MacCapacity, ThreadActTool, declareAgentAskMethods, declareThreadActMethods, finSlots, openConversations, openMachineTracker, type MachineTracker, type MoveArrivalDeps, openArriving, declareConversationMethods, ProjectSync, ProjectAnswers, publishedProject, publicationMismatch, declareCloudControlPreviewMethods, CloudArchives, CloudContinues, CloudConversations, CloudFollow, CloudHandOffs, machineLeaving, SHUTDOWN_HOLD_MS, CloudWorktrees, CloudMoves, CloudReadiness, CloudStartPlans, checkpointAccount, CloudCheckpoints, checkpointThreads, SWEEP_EVERY_MS, type ReadinessLedger, AwayNotes, CloudReturns, HarnessSkewLog, skewText, READY_EVERY_MS, folderRepository, namedUuid, SleepHandOff, sleepWatchHelper, KeepAwake, windowsKeepAwakeHelper, recountsWork, WorkingSet, ReadingPublisher, declareReadingSettings, QuietSessions, historyAccess, conversationShown, finAsking, ownedSessions, type ArchiveSource, ReportWindow, SessionPublisher, MovesUnderWay, SessionUploads, SessionUploadLooks, declareSessionReview, declareSyncMethods, CloudTurnOnFollower, OwnerFiles, declareTurnOnMethods, CheckoutRepositories, ListedRepositories, TURN_ON_POLL_MS, ownerHold, readBackfill, windowStart, installedReading, registerThreadHistoryTools, threadHistoryTools, type ThreadHistoryTools, registerAgentTools, AgentAnswerSchema, callThreadOf, ThreadMoveTool, ThreadMoveAnswerSchema, declareThreadMoveMethods, registerThreadTools, makoNote, type Conversations, sessionOrderIn, placeLink, deviceCallArgs, MachinePeers, machineLand, withThreadNames, belongingThreadsOf, SlotFolders, sameClone, type SlotFolder, keptSessions, DeviceArrivals, deviceNamed, JournalBackups, CloudThreadIndex, declareThreadIndexMethods, searchThreadIndex } from "./conversations/index.js"
import { openTools, startConversationMcp, watchPluginChanges, declareToolMethods, McpSignIns, declareMcpSignInMethods, retireLegacyMcpServers, type LegacyMcpOutcome, McpProxy, SkillAccount, SkillTool, declareSkillToolMethods, skillBackups, RulesAccount, accountRulesRoot, McpProposals, McpListAccount, followedServers, McpTool, McpOAuth, ThreadServers, declareMcpToolMethods, HookTool, declareHookToolMethods, declareConfigProposalMethods, CREDENTIAL_TEXT, type ConversationMcp, type MakoTools } from "./tools/index.js"
import { hostCommand } from "./base/host-command.js"
import { AccountLandLeases, declareDiffCommentMethods, declareGitMethods, GitHubRateLimitError, githubApi, githubIssueSource, hostGit, LandLeases, machinePullRequestsAs, readIssue, readPull, registerIssueTools, RequiredChecks, UtilityRunWhen } from "./git/index.js"
import { ARTIFACTS_WORK, branchDiff, ConversationMedia, declareConversationMediaMethods, declareMediaMethods, declareRunArtifactMethods, deviceArtifactAccount, MachineArtifacts, machineArtifactAccount, machineArtifactPlaces, registerShowTool, RunArtifacts, TurnMedia, turnChanges, turnOf, turnWrites, unsavedPaths } from "./media/index.js"
import { loginShell, terminalShell } from "./base/login-shell.js"
import { declareApplicationMethods, declarePlaceUpdateMethods, declareTraceMethods, DeviceFollow, openLinuxHostUpdates, Updates, type Application } from "./application/index.js"
import { devHostBuildDirectories } from "./base/dev-host-build.js"
import type { HostOwner } from "./create-host.js"
import { backgroundWork } from "./contracts/background-work.js"
import { withChildren } from "./contracts/native-agents.js"
import { projectFolder, projectFolderOf, worktreeIn } from "./contracts/worktree-paths.js"
import { projectKeyOf, type ProjectFolderRecord, type ProjectIdentity } from "./contracts/project-identity.js"
import { PREFERENCE_SCHEMAS } from "./contracts/preferences.js"
import { localWords } from "@mako/protocol/computer-words"

type WebHost = Awaited<ReturnType<typeof startWebHost>>

/** How long after start the held messages the last host left are first looked at for their time. */
const HELD_WAKES_AFTER_START_MS = 2_000
/** How long after the core opens the host starts loading what a first launch loads (`HostWarmer`): past a window's opening calls. */
const WARM_AFTER_READY_MS = 1_000
/** A project whose checkout this host couldn't read, or let go of, is asked about again at most this often. */
const HEAD_ASK_AGAIN_MS = 60_000
/** How long after the core opens the Thread index starts reading: its first look stays out of the window's first answers. */
const THREAD_INDEX_START_MS = 3_000
/**
 * How long attribution's read of the catalog stands with nothing said to move it (`cataloguedRows`): a safety net, not a
 * refresh. Rows the catalog moves are put in place, placements move it, and a folder's worktree origin is read once and
 * kept (`WorktreeOrigins.of`; only a missing folder is looked for again, and its session's next write moves its row).
 * At 30 s it was the one thing still listing the catalog whole: every 30 s, about 170 ms, on a quiet host.
 */
const CATALOGUED_FRESH_MS = 10 * 60_000
/** A Fin's notice on its way to the account, as a cloud machine's work lists it: nothing a person stops, and never a wait. */
/** The path `mako:open-in-editor` and `mako:reveal` open, first of their arguments. */
const OPENED_PATH = z.lazy(() => z.tuple([z.string()]).rest(z.unknown()))
const NOTICE_WORK: LifecycleWork = { id: "notice:post", token: "notice:post", title: "Sending a Fin's report to the Thread that started it", provider: "", cwd: "", status: "finishing", stoppable: false }
/** How often automations look at what's due: a schedule fires within this of its minute. */
const AUTOMATIONS_TICK_MS = 30_000
const SavedOrderSchema = z.lazy(() => z.array(z.string()).catch([]))
/** What a failed command leaves on its error: its exit code, or that it was stopped for time. */
const CommandExitSchema = z.lazy(() => z.object({ code: z.number().int(), stdout: z.string().default(""), stderr: z.string().default("") }).loose())
const CommandKilledSchema = z.lazy(() => z.object({ killed: z.literal(true) }).loose())
/** A proof's Apex call's answer, as the device it reached gave it (`mako:device-trust-proof-call`). */
const ProofAnswer = z.json()
/** A host call's answer as Settings' own calls give it: any JSON, or none. */
const HostAnswerSchema = z.lazy(() => z.json().optional())
/** A return another device answered (`ThreadReturnOutcome`), read only as far as its kind and why. */
const RelayedReturnSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("back") }).loose(),
  z.object({ kind: z.literal("stayed"), reason: z.string() }).loose(),
  z.object({ kind: z.literal("unsettled"), reason: z.string(), waitsOn: z.enum(["cloud", "here"]) }).loose(),
]))

/** What the host gives its core: the socket, the method table, and the domains that load on their own. */
/** When a stop still running says where it is: well before the 15 s a machine's agent or a test waits for it. */
const STOP_SLOW_MS: readonly number[] = [2_000, 10_000]

export interface CoreShell {
  config: HostConfig
  /** Every saved journal's listing, begun on worker threads as the core's modules loaded (`listJournalsAhead`). */
  journals?: Promise<ReadonlyMap<string, ListedJournal> | undefined>
  /** On a cloud machine: asks its agent to make the Thread's folder again, false where it can't be asked. */
  retryMachineWorkspace?(): boolean
  /** On a cloud machine: asks its agent to place the project's carried files from the account's store again, and waits. */
  refreshMachineCarried?(): Promise<void>
  /** On a cloud machine: reports its Sessions on its runtime's link now (`MachineRuntime.reportSessions`). */
  reportMachineSessions?(): void
  /** On a cloud machine: passing state for the Threads its runtime runs (`MachineRuntime.passing`). */
  machinePassing?(event: RuntimeEvent): void
  /** On a cloud machine: whether its pull requests go as its person, asked now (`MachineRuntime.githubPerson`); undefined elsewhere. */
  machineGitHubPerson?(): Promise<GitHubPerson | undefined>
  /** On a cloud machine: its desktop for its agents' computer use, started if it isn't (`MachineRuntime.desktop`). */
  machineDesktop?(): Promise<MachineDesktopAnswer>
  owner: HostOwner
  methods: HostMethods
  stopping: HostStopping
  jobs: HostJobs
  /** Held while a harness starts: routine work waits for it. */
  foreground: Foreground
  /** On while any client is subscribed to events; work that only tells subscribers pauses without one. */
  subscribed: JobDemand
  secrets: HostSecretStore
  /** What each Thread's agent proves its Session with (`MAKO_SESSION_PROOF`). */
  sessionProofs?: SessionProofs
  /**
   * Browser and computer use, the host's control domain: built by `Core.openControl` at its first use, which is an
   * agent's launch, a call to one of its methods, or the desktop app attaching. A host none of those reach never
   * imports it.
   */
  control: Domain<Control>
  web(): WebHost | undefined
  /** Set once stopping begins; events stop going out from then on. */
  closing(): boolean
  /** Stops answering on the socket and removes this host's runtime directory. */
  closeSocket(): void
  /** The host's named work, for its event loop watch. */
  work: HostWork
}

/** The domains every window uses, built together, and what the socket asks of them. */
export interface Core {
  route(channel: HostChannel, args: unknown[]): Promise<RoutedCall>
  presentHistory<Result>(value: Result): Result
  /** What a window on this Mac reads: a signed file, or a path in its open workspace (`readWindowFile`). */
  file(request: Request, client?: string): Promise<Response>
  /** What the gateway's link reads: only a file whose signed URL this host issued (`readSignedFile`). */
  signedFile(request: Request): Promise<Response>
  disconnected(client: string): void
  /** The conversations whose harness processes are among `pids`, with the access each runs on (`peerRefusal`). */
  peerAgents(pids: readonly number[]): PeerAgent[]
  /** The conversation a Session of this host's runs in. */
  conversationOfSession(session: string): string | undefined
  /** Whether a Session runs here and its Thread isn't archived: a proof of one that doesn't proves nothing. */
  sessionLive(session: string): boolean
  desktop: NonNullable<Parameters<typeof startWebHost>[7]>
  /** Builds browser and computer use and declares its methods: the control domain's load, once (`CoreShell.control`). */
  openControl(): Promise<Control>
  /** A window's call to control whose answer is known before control loads (`HostMethodsOptions.knownUnloaded`). */
  knownWithoutControl(channel: HostChannel, args: unknown[]): EncodedValue | undefined
  /**
   * On a cloud machine: the sign-ins its agent was given, written where each harness reads them, and the accounts its
   * Thread is pinned to as the agent was given them by name (`MachineAccounts`). `wanted` hears what those accounts are.
   */
  installCloudSignIns(signIns: readonly CloudSignIn[], place: CloudSignInPlace, accounts?: readonly CloudAccountSignIn[], wanted?: (accounts: CloudWantedAccount[]) => void): Promise<CloudSignInInstall[]>
  /** On a cloud machine: loads what every start loads, before its image's snapshot; answers what it loaded. */
  warm(): Promise<string[]>
  /** On a cloud machine: the folder its agent prepared, where every client's tabs open. */
  openMachineWorkspace(path: string, folder?: string): Promise<void>
  /** On a cloud machine: why its agent couldn't make the Thread's folder, for whatever needs it to say. */
  machineWorkspaceFailed(problem: string, reason: string): void
  /** On a cloud machine: the project's carried files its agent placed in the checkout, with the variables each defines. */
  machineCarriedFiles(files: readonly CarriedFile[]): void
  /** On a cloud machine: the live video of its previews its Threads' clients watch. */
  media: MediaHandler
  /**
   * On a cloud machine: the gateway it works through, as its agent linked it. Its records are kept in step with its
   * Thread's there (`ThreadCatalog.syncRecords`), and its project's recipe with the account's (`RecipeAccounts`).
   */
  machineLinked(link: MachineGatewayLink | null): Promise<void>
  /**
   * On a cloud machine made to replace a lost one: its Thread's save of an earlier generation restored, before its
   * runtime connects (`restoreSave`); undefined when there was nothing to restore.
   */
  restoreMachineSave(link: MachineGatewayLink, generation: number): Promise<{ from: number; ms: number } | undefined>
  /** On a cloud machine: its tracker's saves, told whether anything works and asked for the save a turn's end waits for. */
  machineSaves: { working(busy: boolean): void; settle(why: string): Promise<void> } | undefined
  /** On a cloud machine: its recordings and artifacts, held to their caps. */
  machineArtifacts: MachineArtifacts | undefined
  /** On a project base's builder: what a start in `path` does first, done before its snapshot, with the recipe's setup. */
  prepareFolder(path: string, setup?: { version?: number; recipe?: unknown }): Promise<PreparedSetup | undefined>
  /** On a cloud machine: the recipe's refresh in its workspace, as it opens and as the machine wakes. */
  refreshMachine(path: string, why: string): Promise<MachineRefresh | undefined>
  /** On a cloud machine as it boots: what `harness`'s start runs first, run ahead (`startPrefetch`). */
  prefetchStart(harness: string): Promise<PrefetchOutcome | undefined>
  /** Then, once its sign-in is installed: what its start asks its service first (`startPrefetch.signedIn`). */
  prefetchSignedIn(harness: string): Promise<{ ms: number } | undefined>
  /** Work that holds a profile host up: turns, native runs, transfers. */
  activeWork(): boolean
  /** An agent using the desk browser, which also holds a profile host up. */
  deskBrowsing(): boolean
  /** That work, item by item, as the lifecycle lists it: what keeps a cloud machine running. */
  work(): LifecycleWork[]
  /** What tells the account's list of this host's Sessions, and relays a watched conversation to another device. */
  sessions: SessionPublisher
  lifecycleBlocked(): boolean
  /** Everything the core holds, released in order, with the socket. */
  stop(): Promise<void>
}

/** How long a hibernated provider's Local Control session waits for it to wake. */

/** Each step of the core's opening as it ends, with how long it took since the last (`steps`), logged once it's open. */
function stepTimer() {
  const steps: string[] = []
  let at = performance.now()
  const step = (stage: string) => {
    if (process.env.MAKO_RUNTIME_TRACE === "1") console.info("[mako-runtime]", stage)
    const now = performance.now()
    steps.push(`${stage} ${Math.round(now - at)}`)
    at = now
  }
  return { step, steps }
}

/**
 * Threads, Conversations and the domains they're built with, in dependency
 * order, with their methods declared. It loads once the socket listens.
 */
/** Parts of the core built further down `openCore`; reached before then only through `?.`, by a caller that came early. */
interface LateParts {
  /** The build lane (`BuildLane`), which opens with capacity after the harnesses: until then a build goes as it always did. */
  builds?: BuildGate
  conversations?: Conversations
  /** Every Thread at any age, which every search surface asks (`ThreadIndex`). */
  threadIndex?: ThreadIndex
  /** Mako's own harness builds (`PinnedBuilds`), on a host that runs them. */
  pinnedBuilds?: PinnedBuilds
  /** What tells the account this place's usage (`UsageDigestUpload`). */
  usageDigest?: UsageDigestUpload
  /** `thread_history`'s tools, which `agents_read`'s search uses. */
  history?: ThreadHistoryTools
  /** This Mac's Sessions' uploads look again now: changed rows went to the account (`SessionPublisher.rowsSent`). */
  uploadsLook?: () => void
  /** What this Mac can serve another place and its room, said to borrowing's brokers (`Advertiser`). */
  advertiser?: Advertiser
  /** The session leases this Mac serves another place's Threads (`Lending`). */
  lending?: Lending
  movers?: WorkspaceMovers
  agentServers?: ConversationMcp
  controlService?: ControlService
  /** Calls to the person's other devices from this host's Threads, once control opened. */
  remoteControl?: RemoteControl
  cloud?: CloudAccount
  /** What a turn made, copied to the account as it ends, for a Thread that keeps its artifacts. */
  runArtifacts?: RunArtifacts
  cloudConversations?: CloudConversations
  cloudReturns?: CloudReturns
  cloudMoves?: CloudMoves
  /** Agents' and shells' moves of a Thread between this Mac and the cloud (`thread_move`). */
  threadMoves?: ThreadMoveTool
  threadActs?: ThreadActTool
  settingsTool?: SettingsTool
  appearanceTool?: AppearanceTool
  harnessTool?: HarnessTool
  machineSetups?: MachineSetups
  /** The account's other devices brought along to this host's build (`DeviceFollow`); none on a cloud machine. */
  deviceFollow?: DeviceFollow
  deviceSlots?: DeviceSlots
  machineTool?: MachineTool
  automationTool?: AutomationTool
  skillTool?: SkillTool
  mcpProposals?: McpProposals
  ruleProposals?: RuleProposals
  memoryMerges?: MemoryMerges
  hookTool?: HookTool
  mcpTool?: McpTool
  mcpOAuth?: McpOAuth
  mcpProxy?: McpProxy
  threadServers?: ThreadServers
  proposalCards?: ProposalCards
  agentAsks?: AgentAskGate
  /** The worktrees here of Threads that run in the cloud, following them at each turn's end. */
  cloudFollow?: CloudFollow
  /** Keeps Threads at work ready to move, and takes their checkpoints as they write (`CloudReadiness`). */
  readiness?: CloudReadiness
  checkpoints?: CloudCheckpoints
  /** Counts again, once a burst, whether agents work here (`atWork`). */
  recountWork?: (all?: boolean) => void
  /** The Threads at work, kept as conversations change (`WorkingSet`). */
  working?: WorkingSet
  /** The Sessions a going-away's note the account took, waiting for its word once this Mac is back (`AwayNotes`). */
  awayNotes?: AwayNotes
  /** This host's Sessions on the account's list: told again when one is archived here. */
  sessions?: SessionPublisher
  /** The event logs of the public API runs on this device, which their trees' batches go into (`RunLogs`). */
  runLogs?: RunLogs
  /** The keys of the account's archived cloud Threads' Sessions, told to every window (`ThreadArchives.account`). */
  archivedKeys?: () => void
  /** Whether a conversation of this host's is archived here, by its owner's own word. */
  archivedHere?: (conversationId: string) => boolean
  automations?: Automations
  /** A fast model's yes or no on an automation trigger's `runWhen`, once the utility models are open. */
  runWhen?: UtilityRunWhen
  /** The person's utility models, which routing and next-prompt suggestions ask; open once Git's methods are declared. */
  utility?: Pick<ReturnType<typeof declareGitMethods>, "resolve" | "suggestsPrompts">
  recordHelperRun?: (run: import("./contracts/usage-ledger.js").HelperRun) => void
  /** Titles a Thread from its first exchange, once the utility models are open (`ThreadTitler`). */
  titles?: ThreadTitler
  /** Threads linked to GitHub issues: links from the person's messages and agents' `issue_link`, and the closings that mark them Done. */
  issueLinks?: IssueLinks
  updates?: Updates
  /** The host's own lifecycle, once its methods are declared: a Linux machine's update installs through it. */
  lifecycle?: Application["lifecycle"]
  attribution?: Attribution
  /** On a cloud machine: its tracker (`openMachineTracker`), made once the conversations are. */
  machineTracker?: MachineTracker
  keepAwake?: KeepAwake
  /** Waking the account's devices from this one (`usage/device-wake.ts`): a person's own Mac's or machine's host. */
  deviceWake?: DeviceWake
  /** Turning the cloud on, as one line: told when what it reads changes. */
  projectSync?: ProjectSync
  turnOn?: CloudTurnOnFollower
  /** The file system's history, for fseventsd's restart to end reads across it. */
  fileHistory?: FileHistory
  checkpointHistory?: FileHistory
}

/** Whether this process's home is the one its user's account has, not one a test or a proof made for it. */
function inPersonsHome(): boolean {
  try {
    return resolve(homedir()) === resolve(userInfo().homedir)
  } catch {
    return true
  }
}

export async function openCore(shell: CoreShell): Promise<Core> {
  const { step: trace, steps: coreSteps } = stepTimer()
  const { config, owner, methods, jobs, secrets } = shell
  const { environment, fixtureDesk } = config
  const { crashes } = owner
  // Mako's own harness builds (`docs/pinned-harness-builds.md`), which every host of the person shares under the user
  // root; named in the environment before any harness is looked for, so every resolver, worker and child finds the same
  // copies. An isolated host (a test's, a proof's) runs them only where it's told where they are (`MAKO_HARNESS_BUILDS`,
  // as a proof, the Linux images and their install do), and otherwise the installs it finds, as tests expect; `none`
  // says so outright.
  const pinnedRoot = pinnedBuildsRoot() ?? (environment.isolated || process.env[HARNESS_BUILDS_VARIABLE] === "none" ? undefined : join(environment.userRoot, "harness-builds"))
  if (pinnedRoot) process.env[HARNESS_BUILDS_VARIABLE] = pinnedRoot
  const web = () => shell.web()
  // Every probe that only reads the machine (`ps`, `lsof`, `sysctl`) runs in the watcher child from here on
  // (`hostProbe`), so none spawns on the loop; it starts at the first ask and reads the apps' processes too. The watches
  // share the child (`watchChild`): one process for both.
  const watcherChild = new SharedWatcherChild()
  const probes = childProcessReader(watcherChild)
  shell.stopping.probes = probes
  const git = hostGit(config.gitTrace ?? false)
  const admission = new Admission()
  const machine = processMachine()
  // The record store, and every stream a driver writes into it, are the user root's: an isolated host keeps its own.
  const records = makoRecords(environment.userRoot)
  const views = makoViews(environment.userRoot)
  const streams = streamsRoot(records)
  // A turn's checkpoint holds its agent's writes, where the harness waits for Mako before each tool; one for the host.
  const writeHolds = new WriteHolds()
  // The groups agents' commands lead, kept so the next host ends those an agent left when this one dies (`CommandGroups`).
  const commandGroups = fixtureDesk ? undefined : new CommandGroupLedger(environment.dataRoot)
  // The person's trust in a project for a harness, kept in their account by repository (`ProjectTrust`): what keeps and
  // reads it is made below, with the account's rules.
  let projectTrustIn: Omit<ProjectTrust, "cloud"> | undefined
  const projectTrust: ProjectTrust = {
    cloud: config.machineAgentFd !== undefined,
    trusted: async (folder, harness) => projectTrustIn?.trusted(folder, harness),
    keep: (folder, harness) => projectTrustIn?.keep(folder, harness),
  }
  const late: LateParts = {}
  const buildGate: BuildGate = {
    enter: async (conversation, command, budgetMs, signal) => late.builds?.enter(conversation, command, budgetMs, signal) ?? { kind: "room", waitedMs: 0 },
    ended: (conversation, command) => late.builds?.ended(conversation, command),
  }
  const providerHost = createHarnessHost({
    dataRoot: environment.dataRoot,
    userRoot: environment.userRoot,
    appRoot: environment.appRoot,
    secrets,
    stores: new NativeStores(fixtureDesk),
    openUrl: (url) => presentMachine(machine).openUrl(url),
    work: shell.work,
    streams,
    writeHolds,
    builds: buildGate,
    ...commandGroups && { commandGroups },
    ...!fixtureDesk && { projectTrust },
  })
  // Agents' commands find what the person's terminal finds: every launch starts from the login shell's PATH, read
  // beside the core's load. A cloud machine's image sets its own; Windows' apps have the person's from the registry.
  const loginPath = config.machineAgentFd === undefined && !onWindows() && !fixtureDesk ? readLoginPath(loginShell) : undefined
  if (loginPath) providerHost.accounts.launchOnLoginPath(loginPath)
  const unknown = new NativeUnknown(logsRoot(environment.dataRoot))
  const mismatches = new StreamMismatches(logsRoot(environment.dataRoot), streams)
  const toolRefusals = new ToolRefusals(logsRoot(environment.dataRoot))
  let conversationsOpen!: (conversations: Conversations) => void
  const conversationsOpened = new Promise<Conversations>((resolve) => { conversationsOpen = resolve })
  /**
   * The account's key for a folder's project, the identity the rail groups by (`ProjectIdentities`), for everything the
   * account keeps by project: MCP servers, rules, automations, the history index and Thread places. Asked before the
   * conversations are open, it waits for them rather than reading Git another way.
   */
  async function accountProject(folder: string) {
    return projectKeyOf(await (late.conversations ?? await conversationsOpened).projectIdentities.identity(folder))
  }
  /**
   * Every key of the account's that reaches a folder's project: its key (`accountProject`) first, then the one its
   * repository had before it filed under a project folder of several (`ProjectIdentities.keys`), so what the account
   * keeps under that one still reaches it.
   */
  async function accountProjects(folder: string) {
    return (await (late.conversations ?? await conversationsOpened).projectIdentities.keys(folder)).flatMap((key) => projectKeyOf(key) ?? [])
  }
  /** A folder's project as Thread places name it: its key, else its repository's common folder here. */
  const folderProject = async (folder: string) => await accountProject(folder) ?? commonDirOf(resolve(folder))
  /** The same for the MCP list, with the keys that reach it too (`accountProjects`). */
  const folderProjects = async (folder: string) => {
    const keys = await accountProjects(folder)
    return keys.length ? keys : [commonDirOf(resolve(folder))]
  }
  /**
   * What this host says of itself in every frame on its runtime link, beside what it lends: that it runs cloud Threads
   * in its slots, and whether its person has that on (`DeviceSlots.capability`). Said on each link as it enrols too,
   * or a device back on a new link takes no Thread until its next hourly word.
   */
  const ownCapabilities = () => (late.deviceSlots ? [late.deviceSlots.capability()] : [])
  /** On a cloud machine, the gateway it's linked through; a laptop has none and reaches the account as itself. */
  let machineLink: MachineGatewayLink | null = null
  /** On a cloud machine: the account's Apexes, read on its credential, since it has no list of its own. */
  const machinePeers = config.machineAgentFd === undefined ? undefined : new MachinePeers(() => machineLink)
  /**
   * Device grants (`@mako/protocol/device-trust`): this device's key, the person's key list, and every call from
   * elsewhere checked under the person's protection mode before it runs. A cloud machine is no device of the person's
   * and a fixture desk has no account: neither has them.
   */
  const deviceTrust = config.machineAgentFd === undefined && !fixtureDesk ? openDeviceTrust({
    userRoot: environment.userRoot,
    appRoot: environment.appRoot,
    packaged: environment.packaged,
    // A host isolated in a scratch home (a test's, a proof's) keeps its key in a file of its own, never the login keychain.
    keychain: process.env.MAKO_SECRET_KEY_FILE || process.env.MAKO_DEVICE_KEY_FILE ? undefined : processKeychain(() => heavy.keyring.load("keychain")),
    account: () => late.cloud,
    prompt: (prompt) => {
      const desktop = control.current()?.desktop
      return desktop?.answers("device-grant-request") ? desktop.ask("device-grant-request", prompt).catch(() => undefined) : Promise.resolve(undefined)
    },
    changed: () => {
      emit({ type: "device-trust-changed" })
      late.cloudConversations?.refreshWorktrees()
      late.projectSync?.recent.signerChanged()
    },
  }) : undefined
  /** On a cloud machine: the key its calls to the person's devices are signed with, and its Thread's grants (`MachineRunner`). */
  const machineRunner = config.machineAgentFd === undefined ? undefined : new MachineRunner(() => machineLink)
  /** On a cloud machine: the Thread's folder its agent makes, asked for again by a move or a start that finds it unmade. */
  const machineWorkspace = new MachineWorkspace(() => shell.retryMachineWorkspace?.() ?? false, undefined, (path) => existsSync(join(path, ".git")))
  /** On a cloud machine: the account's sign-ins as last installed here; undefined until the agent gave a set. */
  let machineSignIns: readonly CloudSignInInstall[] | undefined
  /** On a cloud machine: what the account's store gave its checkout, which meets a recipe's named secrets there. */
  let machineCarried: readonly CarriedFile[] = []
  /**
   * The account's authority for a project's recipe versions: a machine's Thread's repository, under its credential;
   * on a laptop, the checkout's GitHub repository, as its signed-in device. None for a project the account can't
   * know (no GitHub origin) or a laptop signed out: its recipe stays this computer's alone.
   */
  const recipes = new RecipeAccounts(async (checkout) => {
    const linked = machineLink
    if (linked) {
      const base = new URL(`/v1/machines/${encodeURIComponent(linked.machine)}/recipes`, linked.gatewayUrl).toString()
      return recipesOverHttp({ id: base, base, authorization: () => `Bearer ${linked.credential}` })
    }
    const cloud = late.cloud
    const gateway = cloudUrl(environment)
    if (!cloud || !gateway || !(await cloud.token())) return undefined
    const repository = githubRepositoryUrl(await git.output(checkout, ["remote", "get-url", "origin"]).catch(() => ""))
    if (!repository) return undefined
    const base = new URL("/v1/recipes", gateway).toString()
    return recipesOverHttp({ id: `${base}?repository=${repository}`, base, repository, authorization: async () => `Bearer ${(await cloud.token()) ?? ""}` })
  }, { log: (message, fields) => hostLog("recipes", message, fields) })

  const spent = spendWatch(
    (id) => late.conversations?.live.session(id)?.harness,
    (harness, throttle, later) => providerHost.accounts.usage.spent(harness, throttle, later),
    (harness, refused, end) => {
      void providerHost.accounts.limitOffer(harness, refused)
        .then((offer) => { if (offer) emit({ type: "account-limit", offer }) })
        .catch((error) => hostWarn("accounts", "limit offer failed", { harness, error: error instanceof Error ? error.message : String(error) }))
      // The account's cooldown, for every Thread on it: a refusal on its limit steps it, a turn that ran ends it.
      const session = late.conversations?.live.session(end.conversation)
      const launched = session?.executionContext?.account
      if (launched?.kind === "configured") void noteTurnEnd(providerHost.accounts, harness, launched.name, session?.settings?.model, end)
    },
    (event) => emit(event),
  )
  function emit(event: HostEvent, client?: string): void {
    if (shell.closing()) return
    // What waits for a conversation's next batch is this machine's windows' alone: no other device, no outlet, no
    // reader of the batches hears it, and the batch that follows says the same to all of them.
    if (event.type === "live-ahead") {
      web()?.windowEvent(event)
      return
    }
    const limits = spent(event)
    if (limits) emit(limits)
    if (event.type === "account-usage-spent") late.usageDigest?.spent()
    if (event.type === "workspace-moves") late.conversations?.live.workspaceSettled()
    // A row's change can move only its own session's file: only conversations bound to it look again.
    if (event.type === "threads") late.conversations?.live.discoverNativePaths()
    else if (event.type === "thread-ref") late.conversations?.live.discoverNativePaths({ harness: event.ref.harness, nativeId: event.ref.nativeId })
    if (event.type === "thread-run" && event.run.status !== "running") late.conversations?.native.ready(event.run.path)
    // Git status is recomputed after every turn and on focus, which is exactly
    // when HEAD could have moved — so the commit trigger rides on it rather than
    // running a watcher of its own.
    // Selecting a child repository is not a commit in the parent workspace.
    if (event.type === "git" && !event.git.repositories?.length && event.git.head) void late.automations?.noticeHead(event.git.cwd, event.git.head)
    // Turns, tool calls and background work starting and ending: who was running when a file changed.
    if (event.type === "live-batch") {
      late.attribution?.live(event.batch)
      // On a cloud machine, the same reading says when to save the Thread.
      late.machineTracker?.observe(event.batch)
    }
    // A conversation another device watches goes to it as it changes (`SessionPublisher`), and its row, a Session
    // archived here or a Thread renamed here changes what every device lists.
    late.sessions?.own(event)
    late.threadIndex?.heard(event)
    // A batch of a public API run's tree here goes into the run's log in the account, as a cloud run's machine's does.
    late.runLogs?.own(event)
    // The account and the agents' sign-ins say each change here; turning the cloud on reads them again then.
    if (event.type === "cloud-account") late.projectSync?.refresh()
    if (event.type === "cloud-account" || event.type === "cloud-sign-ins") {
      void late.turnOn?.changed()
      late.uploadsLook?.()
    }
    if (recountsWork(event)) {
      late.keepAwake?.changed()
      // A batch says its own conversation's work, which its flush has counted; a sign-out can change any of them.
      late.recountWork?.(event.type !== "live-batch")
    }
    web()?.event(event, client)
  }
  const viewHints = new ViewHints(emit)
  declareViewHints(methods, viewHints)
  const previews = new ArtifactPreviews(() => providerHost.artifactPreviews.list())
  const watchReadings = new WatchReadings((message, fields) => hostLog("watch", message, fields))
  // Every tree watch goes through one backend, which says what each hears to whoever follows files without watching.
  const watchedTrees = new WatchedTrees()
  const watchChild = childBackend(watcherChild, watchReadings)
  // Where the system keeps no journal of file changes (no FSEvents), turns' checkpoints follow on from what the live
  // watches heard (`LiveHistory`), which hears every watch in the child for what may have dropped an event.
  const liveHistory = onMac() ? undefined : new LiveHistory(git, new WatchReadings((message, fields) => hostLog("checkpoints", message, fields)))
  const watchBackend = watchedTrees.over(liveHistory ? liveHistory.over(watchChild) : watchChild)
  // A window's first answer (`mako:boot`) waits for its first tab's watch, which waited for this child to start once the
  // core had loaded: it starts now, beside the core's load. A host no window opens lets it go in half a minute.
  if (config.machineAgentFd === undefined) watchChild.warm()
  const conversationFiles = new ConversationFiles(git, previews, (root, changed, gone, dropped) => watchTree(git, watchBackend, root, changed, gone, dropped),
    (folder, changed) => watchOutsideGitDir(folder, changed, watchBackend))
  // On while an agent works here (a turn, an approval or question waiting, background work) or this Mac serves another
  // place's: what keeps the Mac awake, readies Threads to move and hands them off on sleep looks only then.
  // The person's messages that name issues link their Thread to them as the turn they started runs (`IssueLinks`).
  const linkMentionedIssues = (conversationId: string) => {
    const held = late.issueLinks && late.conversations?.live.held(conversationId)
    if (held) late.issueLinks?.requests(conversationId, held.requests)
  }
  const atWork = shell.jobs.demand("agents work here")
  const fileEvents = new FileEventsServiceWatch({
    mac: onMac(),
    readDaemon: readFseventsd,
    privileged: administratorPrompt,
    probe: () => probeDelivery(),
    pollingLags: () => watchReadings.pollingLags(),
    recover: () => {
      watchBackend.recover()
      late.fileHistory?.recover?.()
      late.checkpointHistory?.recover?.()
    },
    activity: () => ({ ...watchReadings.totals(), turnsRunning: (late.conversations?.live.summaries() ?? []).filter(({ session }) => session.status === "running").length }),
    emit: (service) => emit({ type: "file-events-service", service }),
    log: (message, fields) => hostLog("watch", message, fields),
    historyFile: join(environment.dataRoot, "file-events", "fseventsd.jsonl"),
    evidenceRoot: crashes.directory,
    history: () => late.fileHistory,
    uid: process.getuid?.() ?? -1,
    machineBusy: busySinceLastAsk(),
    noticeFile: join(environment.dataRoot, "file-events", "notice.json"),
  })
  watchReadings.follow(fileEvents)
  // Its health matters while file changes are being followed for someone: a window, the CLI, or agents at work.
  if (onMac()) shell.jobs.every("read fseventsd's health", 60_000, () => fileEvents.tick(), { firstAfterMs: 5_000, needs: [shell.subscribed, atWork] })
  declareFileEventsMethods(methods, fileEvents)
  // A proof's host also makes an Apex's call on another device through the account, signed as an Apex's is.
  const proofLink = deviceTrust && !environment.packaged && process.env.MAKO_DEVICE_TRUST_PROOF === "1"
    ? placeLink(() => late.cloud, (device, call) => deviceTrust.trust.callerAuth(device, call))
    : undefined
  declareDeviceTrustMethods(methods, () => deviceTrust?.trust, proofLink && (async (device, channel, apex) => {
    const self = (await late.cloud?.deviceId()) ?? ""
    const answer = await proofLink.call({ kind: "device", device, name: device }, channel, [{ kind: "apex", device: self, thread: apex, session: apex, access: "full" }, channel === "mako:agents-list" ? { scope: "children" } : { child: apex }])
    return ProofAnswer.parse(answer ?? null)
  }))
  const staged = stagedAttachmentsFolder(environment.userRoot)
  const workspaceClients = new WorkspaceClients(emit, { git, previews, watch: watchBackend, attachments: staged })
  /** Start the first tab once, however many callers race for it. */
  const ready = (): Promise<HostPool> => workspaceClients.ready(hostClient())
  /**
   * Run against the tab in front.
   *
   * Every command from the UI is aimed at the conversation on screen — that is
   * the only one with a composer pointed at it — so tab routing does not need to
   * reach the handlers. Background tabs keep streaming; they just take no orders.
   */
  const withHost = async <T>(run: (host: AgentHost) => T | Promise<T>): Promise<T> => run((await ready()).active)
  const renditions = new MediaRenditions({ folder: join(environment.dataRoot, "thumbnails") })
  // Pictures and pages a cloud Thread, another device or another host here read: fetched from it, kept here.
  const ownerFiles = new OwnerFiles({ gateway: () => late.cloud?.gateway(), token: async () => late.cloud?.token() })
  const owned = new OwnedFiles({ folder: join(environment.dataRoot, "owned-files"), fetch: (owner, url, init) => ownerFiles.fetch(owner, url, init) })
  const workspace = async () => (await ready()).active.workspace

  trace("host ready")
  const children = new ProviderChildren(environment.dataRoot)
  // A liveness check of one of this host's own running children is answered from its record, with no process listing.
  shell.stopping.spawnedAt = (pid) => children.observedStart(pid)
  // What decoders and spawners report is this host's from here until it stops.
  const unfollow = [unknown.follow(), mismatches.follow(), children.follow()]
  // Agents an earlier host left running are ended before this one starts any.
  await children.reap().catch((error) => {
    hostWarn("children", "reap failed", { error: error instanceof Error ? error.message : String(error) })
  })
  trace("earlier agents reaped")
  if (commandGroups) endLeftCommandGroups(commandGroups, shell.jobs)
  const threads = openThreads({
    environment,
    readOnly: fixtureDesk,
    ledger: {
      pid: process.pid,
      startedAt: Math.round(performance.timeOrigin),
      label: hostLabel(config),
      socket: config.socket,
      launch: {
        dataRoot: environment.dataRoot, executable: config.executable,
        args: environment.packaged ? [] : [environment.appRoot], cwd: process.cwd(), profile: environment.profile,
        liveAssetsTouch: true,
      },
    },
    harnesses: threadHarnesses(providerHost),
    readFile: (cwd, path, dataDir, purpose) => conversationFiles.read(cwd, path, dataDir, purpose),
    emit,
    jobs: shell.jobs,
    subscribed: shell.subscribed,
    atWork,
  })
  const { catalog, store } = threads
  trace("threads opened")
  /** The key of the public API run whose tree a conversation's Thread is in; undefined for the person's own Threads. */
  const apiRunOfConversation = (conversationId: string) => {
    const opened = threads.store
    const thread = opened?.journalPlacement(conversationId)?.thread
    return opened && thread ? boundTreeOf(opened, thread) : undefined
  }
  /** The binding a conversation's Thread has through its tree, kept on the Thread itself: it goes with it anywhere now. */
  const pinApiRun = (conversationId: string) => {
    const bound = apiRunOfConversation(conversationId)
    const thread = threads.store?.journalPlacement(conversationId)?.thread
    if (bound && thread) threads.store?.keepApiRun(thread, bound)
    return bound
  }
  // On a cloud Thread's machine its simulators are a Mac of the person's, borrowed under a session lease through the
  // machine's own routes to the account's broker.
  const borrowedSimulators = config.machineAgentFd === undefined
    ? undefined
    : new BorrowedSimulators({ port: accountBorrowing(() => machineLink, undefined, shell.stopping.signal), shots: join(environment.dataRoot, "simulators", "borrowed") })
  // Browser and computer use loads at its first use (`openControlNow`, below): what follows reaches it through its
  // domain, loading it where the call is a use of it and reading it only if loaded where it isn't.
  const control = shell.control
  /** A Session's Thread, conversation, title and project folder, which simulators' claims and consent read. */
  const simulatorAgent = (session: string): SimulatorAgent | undefined => {
    const parsed = SessionIdSchema.safeParse(session)
    const placed = parsed.success && store ? store.sessionPlacement(parsed.data) : undefined
    if (!store || !placed) return undefined
    const conversation = store.conversationsOf(placed.session).at(-1)
    const live = conversation ? late.conversations?.live.session(conversation) : undefined
    if (!live) return undefined
    const title = store.thread(placed.thread)?.title ?? live.title
    const project = projectFolder(store.worktrees(), live.cwd)
    return { thread: placed.thread, session: placed.session, folder: live.cwd, ...(project && { project }), ...(conversation && { conversation }), ...(title && { title }) }
  }
  // What an agent's launch takes of control, held here so a launch loads none of it: each agent's Local Control
  // session, which listens from its launch and starts a worker at its first computer or browser call, reaching the
  // driver through control then; and the simulator tools its `mako` server may offer. Control takes both as its own
  // when it loads.
  // On a cloud machine every session's driver comes at its agent's first computer use, through its machine agent,
  // which starts the machine's desktop then and holds it to the Thread's Desktop switch (`Control.wantNative`).
  const cloudMachine = config.machineAgentFd !== undefined
  const controlSessions = new ControlSessions(
    async (bindingId, signal) => (cloudMachine ? undefined : (await control.load("an agent's first computer or browser call")).grantDriver(bindingId, signal)),
    undefined,
    undefined,
    (bindingId) => control.current()?.revokeDriver(bindingId),
    cloudMachine ? async (bindingId, signal) => (await control.load("an agent's first computer use")).wantNative(bindingId, signal) : undefined
  )
  const simulatorTools = new SimulatorTools(simulatorAgent, borrowedSimulators !== undefined)
  // A Linux machine whose launcher runs its host from a layout updates itself, and installs once its turns end.
  const linuxUpdates = fixtureDesk || config.machineAgentFd !== undefined ? undefined : openLinuxHostUpdates(environment.appRoot, {
    changed: () => late.updates?.desktopChanged(),
    installWhenIdle: async () => {
      const lifecycle = late.lifecycle
      const operation = lifecycle?.snapshot().operation
      if (!lifecycle || (operation && operation.kind !== "idle" && operation.kind !== "error")) return
      await lifecycle.command({ kind: "wait", action: "install" })
      hostLog("updates", "the host's update installs once its turns end")
    },
  })
  const appUpdates = new Updates({
    environment,
    git,
    emit,
    ...(linuxUpdates && { linux: linuxUpdates }),
    // An automatic install waits while the person is at the Mac.
    idleSeconds: macIdleSeconds,
    prefetch: async (next) => {
      await late.pinnedBuilds?.prefetch(next)
    },
    // Whose each uncommitted file of the update's source is: the person sees another Thread's half-done work before building it.
    writers: (paths) => {
      const threadTitle = (id: string) => {
        const parsed = ThreadIdSchema.safeParse(id)
        return (parsed.success ? store?.thread(parsed.data)?.title : undefined) || "an untitled Thread"
      }
      const found = late.attribution?.rewindWriters(paths, 0)
      if (!found) return undefined
      return Object.fromEntries(Object.entries(found).map(([path, writers]) => [path, writers.flatMap((writer) =>
        writer.kind === "thread" ? [threadTitle(writer.thread)] : writer.kind === "person" ? ["you"] : [])]))
    },
    desktop: {
      // The desktop app's own updater: there is one only while a desktop is attached, which loads control.
      state: () => control.current()?.desktop.update(),
      check: async () => (await control.load("the desktop's update check")).desktop.ask("update-check", {}),
      install: async () => (await control.load("the desktop's update")).desktop.ask("update-install", {}).then(() => {}),
    },
  })
  late.updates = appUpdates
  // Every host's record of the agents it starts, found through the session ledger, this host's own root always.
  const makoProcesses = () => readMakoProcesses([environment.dataRoot, ...threads.memory?.hostDataRoots() ?? []])
  const harnesses = openHarnesses({ host: providerHost, appRoot: environment.appRoot, userRoot: environment.userRoot, catalog, live: () => late.conversations?.live, emit, jobs: shell.jobs, subscribed: shell.subscribed, windowStream: (client) => web()?.windowStream(client), makoProcesses, foreground: shell.foreground })
  const tools = openTools(harnesses.tools, environment.dataRoot, () => shell.foreground.idle(), environment.userRoot, commonDirOf, (fixtureDesk ? detachedSecrets() : secrets).secrets, folderProjects)
  const pinnedBuilds = pinnedRoot === undefined || fixtureDesk ? undefined : new PinnedBuilds({ root: pinnedRoot, progress: (progress) => harnesses.updates.progressed(progress) })
  if (pinnedBuilds) harnesses.updates.useBuilds(pinnedBuilds)
  late.pinnedBuilds = pinnedBuilds
  const conversationsIn = (path: string, status: (value: string) => boolean) => (late.conversations?.live.listed() ?? [])
    .filter(({ session }) => status(session.status) && (session.cwd === path || session.cwd.startsWith(`${path}/`)))
    .map(({ session }) => `“${session.title || "Untitled conversation"}”`)
  const watchedOrAtWork = shell.jobs.demand("a client is subscribed or agents work here")
  const followNeeded = () => watchedOrAtWork.set(shell.subscribed.on || atWork.on)
  shell.subscribed.onChange(followNeeded)
  atWork.onChange(followNeeded)
  followNeeded()
  // A project's environment variables in the account: Settings lists, writes and deletes them, and a Thread here of a
  // project the person turned on here gets their values for its processes, in memory. Only a person's own Mac; a cloud
  // machine's host reads its agent's placed values only to hide them in what it records.
  const variableValues = new VariableValues(heldPrintsWriter(records, environment.dataRoot))
  // What it writes beside its records (streams, unknown records, its log) masks them too, not only what it captures.
  shell.stopping.maskVersion = () => variableValues.maskVersion()
  shell.stopping.masked = (text) => variableValues.redaction()?.maskText(text) ?? text
  const projectVariables = fixtureDesk || config.machineAgentFd !== undefined
    ? undefined
    : new ProjectVariables({
        git,
        values: variableValues,
        account: () => ProjectVariables.deviceAccount(late.cloud),
        repositoryOf: async (folder) => (await folderRepository(git, folder)).url,
      })
  if (config.machineAgentFd !== undefined && onLinux()) variableValues.followPlaced()
  // The person's approvals of committed recipes, kept with the account's preferences (`recipes.approved`): a cloud
  // machine reads them to run a committed recipe only as they approved it, and never writes them.
  const recipeApprovals = new RecipeApprovals(git, {
    read: () => preferences.value("recipes.approved"),
    ...config.machineAgentFd === undefined
      ? { write: async (next) => { await preferences.set("recipes.approved", next) } }
      : { refresh: () => preferences.sync() },
  })
  const workspaces = openWorkspaces({
    git,
    probes,
    ...(projectVariables && { variables: (checkout: string, thread: ThreadId) => projectVariables.prepare(checkout, thread) }),
    dataRoot: environment.dataRoot,
    recipes,
    approvals: recipeApprovals,
    // A recipe runs as its place says: a cloud machine's host is started by the machine's agent.
    where: { place: config.machineAgentFd === undefined ? "local" : "cloud", platform: onMac() ? "mac" : hostPlatform() === "linux" ? "linux" : "other" },
    readOnly: fixtureDesk,
    store,
    jobs,
    subscribed: shell.subscribed,
    turnsNear: watchedOrAtWork,
    emit,
    inUse: async (path) => conversationsIn(path, (status) => status !== "closed"),
    finished: (thread) => late.conversations?.finishedThreadAt(thread),
    archived: (id) => late.archivedHere?.(id),
    scratchOwner: (thread) => {
      const quietAt = late.conversations?.scratchQuietSince(thread)
      return quietAt === undefined ? undefined : { quietAt, finishedAt: late.conversations?.finishedThreadAt(thread) }
    },
    // The account as cold Threads' worktrees reach it: only on the cloud plan, signed in on this device.
    coldAccount: () => {
      const cloud = late.cloud
      const { sendDeviceCheckpoint, deviceCheckpointBytes, readDeviceCheckpoint } = cloud ?? {}
      if (!cloud || !sendDeviceCheckpoint || !deviceCheckpointBytes || !readDeviceCheckpoint) return undefined
      return {
        unavailable: async () => {
          const blocked = await (cloud.cloudBlocked?.() ?? Promise.resolve("signed-out" as const)).catch(() => "signed-out" as const)
          return blocked === "no-cloud" ? "Cold Threads go to your Mako cloud on the cloud plan." : blocked ? localWords("This Mac isn't signed in to the Mako cloud.") : undefined
        },
        send: async (checkpoint, file) => { await sendDeviceCheckpoint(checkpoint, file) },
        heldBytes: (sha256) => deviceCheckpointBytes(sha256),
        read: (sha256, file) => readDeviceCheckpoint(sha256, file),
      }
    },
    retirementUsers: async (path, thread) => (late.conversations?.live.listed() ?? [])
      .filter(({ session }) => (session.connection === "connected" || session.connection === "starting" || session.status === "running" || session.status === "starting") && (session.cwd === path || session.cwd.startsWith(`${path}/`) || (thread !== undefined && store?.journalPlacement(session.id)?.thread === thread)))
      .map(() => "an open provider"),
    working: async (path) => conversationsIn(path, (status) => status === "running"),
    workingFolders: async () => (late.conversations?.live.listed() ?? []).filter(({ session }) => session.status === "running").map(({ session }) => session.cwd),
    conversations: checkoutConversations({
      summaries: () => late.conversations?.live.summaries() ?? [],
      relocation: (id) => late.conversations?.live.relocation(id) ?? { kind: "never", reason: "isn't open" },
      relocate: async (id, cwd) => late.conversations?.live.relocate(id, cwd),
    }),
    cleanup: (path) => late.movers?.appTools?.cleanup(path),
    // A move's division of a checkout is read on the journal's reader: on this thread, 553 changed files held it 558 ms.
    ledger: () => {
      const attribution = late.attribution
      return attribution && {
        settled: (checkouts) => attribution.settled(checkouts),
        track: (checkout) => attribution.track(checkout),
        head: (repository) => attribution.head(repository),
        mako: (write) => attribution.mako(write),
        readBack: (checkout, budgetMs) => attribution.readBack(checkout, budgetMs),
        moved: (move) => attribution.moved(move),
        partition: (checkout, thread, options) => attribution.partitionOffLoop(checkout, thread, options),
        shares: (checkout, thread) => attribution.sharesOffLoop(checkout, thread),
      }
    },
    watchReadings,
    watch: watchBackend,
    ...liveHistory && { liveHistory },
    trees: watchedTrees,
    daemonRestarts: fileEvents,
  })
  trace("harnesses and workspaces opened")
  late.fileHistory = workspaces.fileHistory
  late.checkpointHistory = workspaces.checkpointHistory
  // Who changed what in every checkout a Thread works in. It catches up on its own, after the host is up.
  const unfollowEffects = fixtureDesk ? undefined : liveToolEffects.subscribe((reported) => {
    late.attribution?.effects(reported.conversation, reported.call)
    // The same report says which files the call wrote: two Threads of one Shiver writing the same one is their Apex's to hear.
    late.conversations?.agents?.wrote(reported.conversation, reported.call)
    // A call that may have written: the Thread's checkpoint follows a few seconds later, when it's kept ready.
    if (reported.call.status !== "refused" && reported.call.effects.some((effect) => effect.kind !== "read")) {
      late.readiness?.wrote(reported.conversation)
      late.checkpoints?.wrote(reported.conversation)
    }
    // And the worktree it wrote in has its uncommitted files counted again for the rail, once the writes settle.
    if (reported.call.status !== "refused") workspaces.worktrees?.wrote(writtenPaths(reported.call.effects, reported.cwd))
  })
  const unfollowBounds = fixtureDesk ? undefined : liveCallBounds.subscribe((bounds) => late.attribution?.bounds(bounds))
  // MCP servers a harness couldn't start, each with the one thing that fixes it (the harness's own sign-in where it has
  // one, else Settings › Integrations), for the rail and Settings › Integrations. A conversation no longer draws them.
  const mcpSignIns = new McpSignIns({
    login: (harness, server) => harnesses.tools.mcpSources.get(harness)?.login?.(server),
    run: async (harness, args) => {
      const command = harnesses.tools.mcpSources.get(harness)?.command(process.env)
      if (!command) throw new Error(`${harness} has no command to sign an MCP server in`)
      // The harness opens the person's browser and waits for its answer; five minutes is long enough to sign in.
      await hostCommand(command, args, { timeout: 5 * 60_000 })
    },
    emit: (reading) => emit({ type: "mcp-sign-ins", reading }),
  })
  const unfollowMcpSetup = fixtureDesk ? undefined : mcpSetupFailures.subscribe((failure) => mcpSignIns.reported(failure))
  declareMcpSignInMethods(methods, mcpSignIns)
  // The catalog as attribution reads it, at every record and every footprint: placed whole once, then kept until the
  // catalog says something moved or a placement in the Thread store did (`placementVersion`; the store's `version`
  // moves on every write, which threw it away at each), and at most `CATALOGUED_FRESH_MS`, for what moves without
  // either (a worktree's origin). Placed again at each read, it was a tenth of the host's allocation.
  let catalogued: { rows: ThreadRef[]; stores: readonly string[] | undefined; version: string | undefined; at: number } | undefined
  // A row the catalog says moved is placed again alone and put in its place: a Fin writing its transcript moves its row
  // many times a minute, and each threw the whole list away. Activity isn't in the rows; anything else lists anew.
  if (!fixtureDesk) catalog.subscribe((event) => {
    if (!catalogued || event.type === "thread-activity") return
    if (event.type !== "thread-ref") {
      catalogued = undefined
      return
    }
    const held = catalogued
    const fresh = catalog.thread({ path: event.ref.path })
    const at = held.rows.findIndex((row) => row.path === event.ref.path)
    if (fresh && at >= 0) held.rows = held.rows.map((row, index) => index === at ? fresh : row)
    else if (fresh) {
      held.rows = [...held.rows, fresh]
      held.stores = undefined
    } else if (at >= 0) {
      held.rows = held.rows.filter((_, index) => index !== at)
      held.stores = undefined
    }
  })
  const cataloguedRows = () => {
    if (!catalogued || catalogued.version !== store?.placementVersion() || Date.now() - catalogued.at > CATALOGUED_FRESH_MS) {
      const rows = catalog.list()
      // Read after the list: what placing it remembered for the first time is in the version it's kept under.
      catalogued = { rows, stores: undefined, version: store?.placementVersion(), at: Date.now() }
    }
    return catalogued
  }
  if (!fixtureDesk) void openAttribution({
    dataRoot: environment.dataRoot,
    userRoot: environment.userRoot,
    defaultDataRoot: environment.defaultDataRoot,
    label: environment.profile ? `${environment.appName} (${environment.profile})` : environment.appName,
    git,
    watch: (root, changed, gone, dropped) => watchTree(git, watchBackend, root, changed, gone, dropped),
    history: workspaces.fileHistory,
    deliveryLagMs: () => watchReadings.lagMs(),
    watchGitDir: (folder, moved) => watchOutsideGitDir(folder, moved, watchBackend),
    jobs,
    stores: () => {
      const held = cataloguedRows()
      return held.stores ??= harnessStores(held.rows.map((ref) => ref.path))
    },
    children: catalog.childSource,
    catalogued: () => cataloguedRows().rows,
    running: () => catalog.activity(),
    placement: (conversation) => store?.journalPlacement(conversation),
    session: (conversation) => {
      const live = late.conversations?.live
      const session = live?.session(conversation)
      return session && { cwd: session.cwd, harness: session.harness, record: (live?.held(conversation) ?? live?.snapshot(conversation))?.threadPath ?? undefined }
    },
  }).then((attribution) => {
    if (shell.closing()) void attribution.close()
    else {
      late.attribution = attribution
      late.conversations?.live.journalOpened()
    }
  }, (error: Error) => hostWarn("attribution", "the journal could not open; changes aren't attributed this run", { error: error.message }))
  const wake = watchWake(shell.jobs, (source) => {
    hostLog("host", "woke", { source })
    fileEvents.woke()
    late.cloud?.wake()
    late.sessions?.showsChanged()
    late.uploadsLook?.()
    late.cloudConversations?.wake()
    late.awayNotes?.back("wake")
    late.conversations?.agents?.woke()
  }, { needs: [shell.subscribed, atWork] })
  // Before any harness launches: whether the machine slept while nothing watched (a Fin placed here from another device
  // while the app was closed), so the wake's work, the shared sign-ins' refresh first, runs before the harness starts;
  // then the sign-ins' own wait, once there are shared sign-ins to wait for.
  let signInsInStep: (() => Promise<void>) | undefined
  // On a cloud machine, an account a launch is pinned to is the sign-in the machine was given by that name.
  const machineAccounts = config.machineAgentFd === undefined ? undefined : new MachineAccounts()
  if (machineAccounts) providerHost.accounts.onMachine(machineAccounts)
  providerHost.accounts.gateLaunches(async () => {
    wake.check()
    await signInsInStep?.()
    // And what the last host left, in place first (`Conversations.resumed`): the account a Fin's binding was moved to,
    // the turns its exit cut short, its Fins' paused messages. The core opens without waiting for it. A host stopping
    // meanwhile launches nothing: a launch held here as it stopped kept its stop waiting for the resume, 60 s and more.
    const resumed = late.conversations?.resumed
    if (resumed) await untilStopped(resumed, shell.stopping.signal)
  })
  const telemetry = await declareTelemetryMethods(methods, {
    environment,
    crashes,
    unknown,
    mismatches,
    unread: () => unreadCounts({ views, records }).groups,
    fixture: fixtureDesk,
    token: () => late.cloud?.token() ?? Promise.resolve(undefined),
    account: () => late.cloud?.id() ?? Promise.resolve(undefined),
    attended: () => (web()?.clients().length ?? 0) > 0,
    inventory: async () => ({
      // What is held, never a discovery: the heartbeat once started six CLIs to count them.
      harnesses: (await harnesses.profiles.snapshots()).filter((profile) => profile.available).map((profile) => profile.id),
      runtimes: harnesses.updates.snapshot(),
      threads: catalog.list().length,
    }),
  })
  trace("telemetry declared")
  declareUnreadRecordMethods(methods, { views, records, live: () => unknown.kinds(), since: Date.now(), streams })
  // This host's Sessions on the account's list, and a watched conversation's live updates to another device.
  // The rows the sync window may take, read again only once the catalog says its list changed: a sweep finds nothing new
  // otherwise, and a session being written (a terminal's at work) changes its own row in place rather than every row
  // being read again.
  let windowRows: ReportWindow | undefined
  const reportWindow = () => (windowRows ??= ReportWindow.read(catalog, windowStart(Date.now())))
  /** Moves with everything the catalog says, so what reads its paths knows they may have. */
  let catalogMoves = 0
  // The Threads moving to the cloud from here, said on their rows from the move's first step.
  const movesUnderWay = new MovesUnderWay()
  // What each project on the list has checked out, as the rail shows it beside the project: read once a project is
  // listed, then followed (a branch switched anywhere arrives as a `checkout-heads` event, which reports again).
  const headsAsked = new Map<string, number>()
  const checkoutRepositories = new CheckoutRepositories({
    ask: (folder) => folderRepository(git, folder),
    listed: () => late.sessions?.listed(),
  })
  const repositories = new ListedRepositories({ read: (folder) => checkoutRepositories.read(folder), changed: () => late.sessions?.changed(), againMs: HEAD_ASK_AGAIN_MS, jobs: shell.jobs, needed: watchedOrAtWork })
  const listedHead = (project: string) => {
    const known = workspaces.checkoutHeads.known(project)
    if (known !== undefined) return known
    const asked = headsAsked.get(project)
    if (asked === undefined || Date.now() - asked > HEAD_ASK_AGAIN_MS) {
      headsAsked.set(project, Date.now())
      void workspaces.checkoutHeads.read([project]).then(() => late.sessions?.projectsMoved([project]), () => undefined)
    }
    return undefined
  }
  // What a conversation's turn left running: its provider's work as memory holds it, and its Thread's Fins as they stand
  // now. Only its Thread's newest Session hears them move (`finReaders`), so an older one's roster keeps them as they were.
  const heldWork = (id: string) => {
    const held = late.conversations?.live.held(id)
    if (!held) return undefined
    const agents = late.conversations?.agents
    return backgroundWork(held.session, agents ? withChildren(held.nativeAgents, agents.roster(id)) : held.nativeAgents)?.count
  }
  // The account owns new work through re-enrollment. Only its current device can send it.
  const publicationOwner = () => {
    const origin = late.cloud?.cloudOrigin?.()
    const account = late.cloud?.accountId?.()
    return origin && account ? JSON.stringify([origin, account]) : undefined
  }
  const enrollment = () => late.cloud?.sessionEnrollment?.()
  const deviceInventory = !fixtureDesk && config.machineAgentFd === undefined
  // What proves a launch from before Mako recorded who started it was this account's: launched after this sign-in began.
  const launchProof = () => {
    const owner = publicationOwner()
    const state = late.cloud?.sessionAccount?.()?.state
    if (!owner || state?.status !== "signed-in" || state.kept === "fixture" || state.account.id !== late.cloud?.accountId?.()) return
    const enrolledAt = Date.parse(state.device.createdAt)
    return Number.isFinite(enrolledAt) ? { owner, enrolledAt } : undefined
  }
  const journalRoot = join(environment.dataRoot, "conversations")
  let launchesLooked: string | undefined
  /** Own what this sign-in proves, once per sign-in and again after the person confirms Sessions, when the desk is idle. */
  const ownLaunches = (again = false) => {
    const proof = deviceInventory ? launchProof() : undefined
    const key = proof && JSON.stringify(proof)
    if (!proof || (!again && launchesLooked === key)) return
    launchesLooked = key
    void shell.foreground.idle().then(() => {
      const store = threads.store
      if (!store || JSON.stringify(launchProof()) !== key) return
      const started = performance.now()
      const plan = store.ownLaunches({ ...proof, journalHere: id => existsSync(join(journalRoot, `${id}.sqlite`)) }, { again })
      if (!plan) return
      hostLog("threads", "owned launches made before their owner was recorded", {
        owned: plan.owned.length, ms: Math.round(performance.now() - started), ...plan.kept,
      })
      if (plan.owned.length) sessions.changed()
    }).catch(error => hostWarn("threads", "earlier launches will be looked at again at the next start", { error: String(error) }))
  }
  const publication = () => {
    const store = threads.store
    if (!store) throw new Error("The Thread store is not ready.")
    ownLaunches()
    return store.publication(publicationOwner() ?? "")
  }
  const historyIndex = deviceInventory ? new HistoryIndex(environment.dataRoot) : undefined
  const quietSessions = new QuietSessions(() => late.cloud, accountProject, Date.now, historyIndex)
  // Every Thread of this device, at any age, as a row of the account's index: found from any device while this one sleeps.
  const cloudThreadIndex = deviceInventory ? new CloudThreadIndex({
    account: () => late.cloud,
    project: accountProject,
    cold: (harness, nativeId) => !!reportWindow().native(harness, nativeId)?.cold,
    journals: journalRoot,
    file: join(environment.dataRoot, "thread-index-sent-v1.json"),
  }) : undefined
  // Replace the same Threads as the live list. The upload inventory also needs activity outside its cut.
  const unlisted = new Map<string, ReturnType<typeof ownedSessions>>()
  let archiveReadings: ArchiveSource[] = []
  // Incremental reports select the same account as the whole inventory.
  const reportedRows = (conversations?: ReadonlySet<string>, paths?: ReadonlySet<string>) => {
    const live = late.conversations?.live
    const store = threads.store
    // Until the catalog's first discovery is in, its rows would say this Mac has no sessions but Mako's own.
    if (!live || !store || !catalog.ready()) return undefined
    const activity = catalog.activity()
    const made = store.worktrees()
    const window = reportWindow()
    const affected = conversations && paths ? window.affected(conversations, paths, store) : undefined
    if (conversations && !affected) return undefined
    const only = affected?.only
    const allowed = deviceInventory ? publication() : undefined
    const state = late.cloud?.sessionAccount?.()?.state
    const make = () => ownedSessions({
      archive: !only && deviceInventory && state?.status === "signed-in" && state.account.entitlements.includes("cloud") ? {
        native: missing => {
          const paths = window.olderPaths(missing)
          return paths.size ? catalog.reviewRows(paths) : []
        },
        parent: thread => {
          const edge = store.edges().of(thread)
          if (listedUnderApex(edge) && !edge.placed) return { thread: edge.parent, session: edge.parentSession }
        },
      } : undefined,
      publication: allowed,
      unlisted: deviceInventory ? rows => {
        if (affected) for (const thread of affected.threads) unlisted.delete(thread)
        else unlisted.clear()
        for (const row of rows) {
          const held = unlisted.get(row.thread)
          if (held) held.push(row)
          else unlisted.set(row.thread, [row])
        }
      } : undefined,
      summaries: () => live.summaries(only),
      native: () => affected?.natives ?? window.rows,
      activity: (path) => activity[path],
      // A few rows' making asks of its own conversations alone (`workOf`, as the lifecycle lists each): the lifecycle's
      // other work is named with a prefix (`native:`, `request:`, `capture:`), never as a conversation, and its whole
      // snapshot scans every conversation in memory.
      work: () => only ? [...only].flatMap((id) => live.workOf(id) ?? []) : application.lifecycle.snapshot().work,
      waitingOn: (id) => live.waitingOn(id),
      hidden: () => threads.archives.hidden(),
      lastMoved: (id) => live.lastMoved(id),
      placement: (id) => store.journalPlacement(id),
      sessionOrder: (placed) => sessionOrderIn(store.thread(placed.thread)?.sessions, placed.session),
      childThread: (thread) => listedUnderApex(store.edges().of(thread)),
      executions: (ids) => store.executionsOf(ids),
      titles: (ids) => store.titlesOf(ids),
      marks: (ids) => store.marksOf(ids),
      forks: (ids) => store.forksOf(ids),
      moving: (thread) => movesUnderWay.of(thread),
      // One list for the whole making, indexed once (`worktreeIn`): looked through for every row, twice, it was 600
      // rows by 108 worktrees a report, 50 to 113 ms of the loop twenty times in five minutes.
      worktree: (folder) => {
        const found = worktreeIn(made, folder)
        const project = found && projectFolderOf(found, folder, made)
        return found && project ? { project, branch: found.worktree.branch } : undefined
      },
      origin: (folder) => threads.origins.projectFolder(folder),
      head: listedHead,
      identity: (folder) => late.conversations?.projectIdentities.peek(folder),
      repository: (folder) => repositories.of(folder),
      background: heldWork,
      asking: (id) => finAsking(late.conversations?.agents?.personAsk(id)),
      asked: (id) => live.askWaiting(id),
      roster: (id) => late.conversations?.agents?.roster(id),
      apex: (thread, id) => late.conversations?.apexes?.listed(thread, id),
      now: Date.now,
    }, only || config.machineAgentFd !== undefined ? undefined : (quiet, archive, readings) => {
      // Keep one archive entry per Session, but back up each verified native identity it ran under.
      // A Mako Thread's own Session, however old, is read too: from its harness's file, or its journal once that's gone.
      archiveReadings = [...readings ?? [], ...archive?.filter(row => row.kind === "journal" && !row.parent) ?? []]
      void quietSessions.update(quiet, allowed?.review, archive).catch(() => hostWarn("history", "Older Session metadata will be checked again on the next full report."))
      if (archive) void cloudThreadIndex?.update(archive)
    })
    // The folders a whole making asks for are the ones read again (`listing`); a few rows' making leaves them as they are.
    const rows = only ? make() : repositories.listing(make)
    return rows && { rows, threads: affected?.threads ?? new Set<string>() }
  }
  const sessions = new SessionPublisher({
    watchChanged: id => late.conversations?.live.idleChanged(id),
    ...deviceInventory && { publication, enrollment, behind: row => late.cloudConversations?.listingBehind(row), held: () => late.cloudConversations?.listedHere() },
    appsFollowing: () => late.movers?.sampler?.remoteConversations(),
    appPosition: () => viewHints.position("apps"),
    ...shell.machinePassing && { threadPassing: shell.machinePassing },
    rows: () => reportedRows()?.rows,
    rowsOf: reportedRows,
    // What a list shows of one conversation, read as each of its batches comes, by the rule its row is made with: a
    // batch that moved it is reported at once. It reads only what memory holds.
    shown: (id) => {
      const live = late.conversations?.live
      const session = live?.session(id)
      if (!live || !session) return undefined
      const held = live.held(id)
      return conversationShown({
        session,
        working: live.workOf(id)?.status,
        waitingOn: (conversation) => live.waitingOn(conversation),
        background: heldWork(id),
        // Read off its listing line, which keeps it until its requests or actions change: no batch scans them again.
        promptedAt: held ? live.listedOne(id)?.promptedAt : undefined,
        allowedFins: deviceInventory ? publication().threads : undefined,
        asking: (conversation) => finAsking(late.conversations?.agents?.personAsk(conversation)),
        asked: (conversation) => live.askWaiting(conversation),
        fins: (conversation) => listedFins(late.conversations?.agents?.roster(conversation)),
      })
    },
    // Changes and reconcile deadlines report on the link this host serves then: a Mac's account link, or a cloud
    // machine's runtime link.
    reportNow: config.machineAgentFd === undefined ? () => late.cloud?.reportSessions?.() : () => shell.reportMachineSessions?.(),
    // A Mac's runtime link, silent while it sends what another device watches, is asked whether it's alive.
    sent: config.machineAgentFd === undefined ? () => late.cloud?.liveSent?.() : undefined,
    // Its Sessions' uploads follow the list: they look again once changed rows went.
    rowsSent: () => late.uploadsLook?.(),
    work: shell.work,
    foreground: shell.foreground,
    label: (harness) => harnessLabel(providerHost, harness),
  })
  catalog.subscribe((event) => {
    catalogMoves += 1
    if (event.type === "thread-ref") {
      if (!windowRows?.update(event.ref)) windowRows = undefined
      // Whether this Mac keeps that session may have changed: the account's rows for it are looked at again, those alone.
      late.cloudConversations?.nativeChanged([event.ref])
      // Its row in the account's list too.
      sessions.nativeChanged(event.ref.path)
    } else if (event.type === "threads" || event.type === "thread-removed") {
      windowRows = undefined
      late.cloudConversations?.nativeChanged()
      // A catalog row of an archived cloud Thread's Session (one this Mac had before it moved) shows archived too.
      late.archivedKeys?.()
      sessions.changed()
    }
    // A session written or gone quiet: its own row, as `activity` says it.
    else if (event.type === "thread-activity") {
      if (!windowRows?.hasPath(event.path)) windowRows = undefined
      sessions.nativeChanged(event.path)
    }
  })
  late.sessions = sessions
  // A Thread's worktree added, moved home or forgotten: its rows say the project and worktree they're in, and every row
  // of a Thread there may change, so the list is worked out again. Rare: a start, an abandon, a move.
  threads.store?.onWorktrees(() => sessions.changed())
  // How this Mac's sync goes, for Diagnostics: what it follows of other devices' work, the account's list, and what it
  // sends of its own watched conversations.
  const syncReadings = new SyncRecorder()
  syncReadings.ownerFrom(() => sessions.readings())
  // Where each sync area stands (`mako:sync-areas`), from what the areas report while this host runs.
  const syncAreas = new SyncAreas()
  shell.stopping.signal.addEventListener("abort", syncAreas.follow(), { once: true })
  // The account's list of Threads, as a sync area: each event heard is a success with no line; a gap is one.
  const threadList = syncArea("thread-list", "The account's list of Threads")
  syncReadings.listFollowed((event) => "seq" in event
    ? threadList.heard({ seq: event.seq })
    : threadList.outcome({ op: "follow list", outcome: "pending", reason: event.gap.why, fields: { after: event.gap.after, seq: event.gap.seq } }))
  // The publisher owns its pending-row and reconcile deadlines; the link tells it when it is served or gone.
  // The heap, watched so a host filling up says who with while it still can: an out-of-memory report has no
  // JavaScript stack. The line names what memory holds and who read it in; the whole readout goes beside the log.
  const mb = (bytes: number | undefined) => Math.round((bytes ?? 0) / 1_048_576)
  const heap = new HeapWatch(readHeap, (change, level, reading) => {
    const memory = late.conversations?.live.residency().memory
    const fields = {
      level, usedMB: mb(reading.used), limitMB: mb(reading.limit), rssMB: mb(reading.rss),
      conversations: memory?.loaded ?? 0, conversationMB: mb(memory?.bytes), pinnedMB: mb(memory?.pinnedBytes),
      loads: (memory?.loads ?? []).slice(0, 5).map((load) => `${load.by}=${load.count}`).join(", "),
      held: (memory?.held ?? []).slice(0, 5).map((held) => `${held.conversation.slice(0, 8)}:${mb(held.bytes)}MB${held.by ? ` by ${held.by}` : ""}`).join(", "),
    }
    if (change === "easing") return hostLog("memory", "the heap eased", fields)
    hostWarn("memory", "the heap is under pressure", fields)
    const readout = { at: new Date().toISOString(), change, level, heap: reading, memory, jobs: shell.jobs.list() }
    void writeFile(join(logsRoot(environment.dataRoot), "memory-pressure.json"), JSON.stringify(readout, null, 2)).catch((error: Error) =>
      hostWarn("memory", "the memory readout couldn't be written", { error: error.message }))
  }, (reading) => {
    // Every few minutes at any level: what V8 holds against its limit and of the process, and what conversations hold.
    const memory = late.conversations?.live.residency().memory
    hostLog("memory", "the heap", { usedMB: mb(reading.used), limitMB: mb(reading.limit), rssMB: mb(reading.rss), conversations: memory?.loaded ?? 0, conversationMB: mb(memory?.bytes) })
  })
  // Read after collections rather than on a timer: an idle host allocates nothing, so nothing wakes it for this.
  const stopHeapWatch = afterCollections(10_000, () => void heap.tick())
  shell.stopping.signal.addEventListener("abort", stopHeapWatch, { once: true })
  // This Mac's Sessions in the sync window, kept in step in the account, the ones at work first: as Mako draws each, so
  // another device reads one with this Mac off, and as its harness wrote it, so it continues anywhere. A cloud machine
  // keeps its Thread's records instead; a fixture desk sends nothing.
  let uploads: SessionUploads | undefined
  let lookForPages: (() => void) | undefined
  // The work its looks run as, on a change and on the slow reconcile alike.
  const UPLOADS_WORK = localWords("keep this Mac's Sessions in the account")
  // The reconcile: what changes without an event (the catalog's progress, the power, a link given late).
  const UPLOADS_RECONCILE_MS = 60_000
  // The first retry of a look that left something undone; each after waits twice as long, up to the reconcile.
  const UPLOADS_RETRY_MS = 5_000
  if (!fixtureDesk && config.machineAgentFd === undefined) {
    uploads = new SessionUploads({
      rows: () => sessions.listed(),
      unlisted: () => [...unlisted.values()].flat(),
      archive: () => archiveReadings,
      enrollment,
      natives: () => publication().natives,
      path: (harness, nativeId) => reportWindow().path(harness, nativeId),
      journal: (conversation) => {
        const path = join(environment.dataRoot, "conversations", `${conversation}.sqlite`)
        return existsSync(path) ? path : undefined
      },
      agents: () => threads.store?.childSessions() ?? new Map(),
      fins: () => {
        const edges = threads.store?.edges()
        return reportWindow().fins(threads.archives.hidden(), child => {
          const edge = edges?.of(child)
          return listedUnderApex(edge) ? edge.parent : undefined
        })
      },
      scopeVersion: () => (threads.store ? `${threads.store.version()}:${catalogMoves}` : undefined),
      links: async () => {
        const cloud = late.cloud
        const blocked = cloud?.cloudBlocked ? await cloud.cloudBlocked() : "signed-out"
        if (!cloud || blocked) return { state: "off", reason: blocked ?? "signed-out" }
        const device = await cloud.deviceId()
        if (!device) return { state: "off", reason: "signed-out" }
        return { state: "on", copies: await cloud.deviceRecords(device), originals: await cloud.deviceOriginals(device) }
      },
      power: readPower,
      scope: (scope) => catalog.scopeSync(scope),
      copies: (link) => catalog.syncCopies(link),
      originals: (link) => catalog.syncOriginals(link),
      status: () => catalog.syncStatus(),
      hold: (path) => catalog.hold(path),
      backfill: () => readBackfill(records),
      now: Date.now,
      statusChanged: status => {
        if (status.state === "synced" && status.lastSuccessAt && quietSessions.uploaded(status.lastSuccessAt)) sessions.changed()
        void late.turnOn?.changed()
        viewHints.changed("sync", ["status"])
      },
    })
    const ticking = uploads
    // As the account's list changes (`rowsSent`), never two at once, and a look after one that ran meanwhile; a slow
    // reconcile for what changes without an event (the catalog's progress, the power, a link given late). A look that
    // left something undone, or failed, goes again on its own, 5 s after, doubling to the reconcile's minute.
    const looks = new SessionUploadLooks({
      look: () => {
        // A local hint needs no compute grant. Skip this pass entirely while a start holds the foreground.
        if (!shell.foreground.busy && !shell.stopping.signal.aborted) checkoutRepositories.prepare()
        return ticking.tick()
      },
      needsRetry: () => ticking.needsRetry(),
      run: (work) => shell.work.run(UPLOADS_WORK, work),
      warn: (error, repeats) => hostWarn("sync", "this device's Sessions couldn't be looked at", { error, ...(repeats && { repeats }) }),
      retryMs: UPLOADS_RETRY_MS,
      mostMs: UPLOADS_RECONCILE_MS,
    })
    // A retry armed as the host stops never runs.
    shell.stopping.signal.addEventListener("abort", () => looks.stop(), { once: true })
    const look = () => {
      lookForPages?.()
      return looks.look()
    }
    late.uploadsLook = () => void look()
    // The reconcile runs while someone watches or agents work, when something can change unannounced; a host with
    // neither changes nothing to send, and one coming back looks at once. A sign-in looks then too (`emit`).
    shell.jobs.every(UPLOADS_WORK, UPLOADS_RECONCILE_MS, look, { needs: [shell.subscribed, atWork] })
    catalog.onLinkDue((form) => {
      if (form === "copies" || form === "originals")
        void ticking.renew().catch((error: Error) => hostWarn("sync", "this device's links couldn't be renewed", { error: error.message }))
    })
  }
  declareSessionReview(methods, {
    place: { home: homedir(), userRoot: environment.userRoot, kept: keptOutputsIn(environment.userRoot) },
    journalRoot,
    account: () => late.cloud?.sessionAccount?.(),
    owner: publicationOwner,
    enrollment,
    store: () => deviceInventory && catalog.ready() ? threads.store : null,
    native: () => catalog.reviewRows(),
    waitForReview: id => late.conversations?.live.waitForReview(id),
    reviewRevision: summary => late.conversations?.live.reviewRevision(summary),
    summaries: () => late.conversations?.live.summaries() ?? [],
    hidden: () => threads.archives.hidden(),
    moving: thread => Boolean(movesUnderWay.of(thread)),
    changed: () => {
      ownLaunches(true)
      sessions.changed()
    },
  })
  declareSyncMethods(methods, uploads, syncReadings)
  declareThreadIndexMethods(methods, () => late.cloud)
  // The person's access choice per harness, which a start from any surface reads: their account's, kept here too for
  // a start without the network, and alone on a Mac that isn't signed in. A cloud machine acts for no person's account.
  const accessChoices = new AccessChoiceStore({
    file: join(environment.userRoot, "access-choices.json"),
    modes: (harness) => providerHost.liveDrivers.get(harness)?.modes,
    account: async () => {
      const cloud = late.cloud
      if (config.machineAgentFd !== undefined || !cloud?.accessChoices || !cloud.chooseAccess) return undefined
      const id = await cloud.id().catch(() => undefined)
      if (!id) return undefined
      const { accessChoices: read, chooseAccess: write } = cloud
      return {
        read: async () => {
          const answer = await read()
          return answer ? { account: id, ...answer } : undefined
        },
        write: async (choices, fill) => {
          const answer = await write(choices, fill)
          return answer ? { account: id, ...answer } : undefined
        },
      }
    },
    announce: (choices) => emit({ type: "access-choices", choices }),
    log: (message, fields) => hostLog("access", message, fields),
  })
  declareAccessChoiceMethods(methods, accessChoices)
  // The preferences that follow the person's account (theme, Fin settings, harness order): the account's, kept here
  // too so this Mac works without the network, and alone on a Mac that isn't signed in. What reads one (the Fin
  // settings, the harness order) hears every change.
  const preferenceListeners = new Set<() => void>()
  const preferences = new PreferenceStore({
    file: join(environment.userRoot, "preferences.json"),
    announce: (values) => {
      emit({ type: "preferences", values })
      for (const listener of preferenceListeners) {
        try {
          listener()
        } catch {
          // A failed mirror must never interrupt sign-out or leave another listener on the old account.
          hostWarn("preferences", "a local preference listener couldn't apply the change")
        }
      }
    },
    log: (message, fields) => hostLog("preferences", message, fields),
  })
  declarePreferenceMethods(methods, preferences)
  // A cloud machine writes the person's instruction files under its home: those a move or a Fin carried, and the
  // account's copy its rules read names, whichever it heard of later (`homePlacedAt`, this machine's clock).
  let homePlacedAt = 0
  const placeHome = async (files: readonly GlobalInstructionFile[], at: number) => {
    if (at <= homePlacedAt) return
    homePlacedAt = at
    await placeGlobalInstructions(homedir(), files)
  }
  // A cloud machine reads the person's rules and lessons for each project from their account, never writing them, and
  // with them the person's own instruction files when they keep them there.
  const machineRules = config.machineAgentFd === undefined ? undefined : new MachineRules({
    link: () => machineLink,
    home: (home) => placeHome(home.files, home.at),
    projectOf: accountProject,
  })
  // A cloud machine takes the trust the person gave on any device, and keeps the one given on its card.
  if (machineRules) projectTrustIn = {
    trusted: (folder, harness) => machineRules.trusted(folder, harness),
    keep: (folder, harness) => void machineRules.keepTrust(folder, harness).catch((error: Error) => hostWarn("apexes", "the person's trust wasn't kept in the account; this machine keeps it", { harness, error: error.message })),
  }
  /** One look of the skills' account follow: what a new skill of the person's needs to reach every harness (`SkillTool`). */
  let followSkills: (() => Promise<void>) | undefined
  let bindMcp: ((current?: () => PreferenceStore) => void) | undefined
  /** The account's rules look (`RulesAccount`), and how an edit here asks for it soon. */
  let rulesAccount: RulesAccount | undefined
  let rulesEdited: (() => void) | undefined
  /** Hears the account say its rules or skills changed (`rules-changed`, `skills-changed`), or that it may have unsaid. */
  const followedChanged = new Set<(what: "rules" | "skills", revision?: number) => void>()
  let refreshMcp = () => preferences.syncForMove()
  const rulesScope = () => config.machineAgentFd === undefined ? late.cloud?.rules?.scope() : undefined
  const rulesRoot = () => accountRulesRoot(environment.userRoot, rulesScope())
  // A cloud machine serves the servers on its person's account list as a Mac does, read-only: definitions only, their
  // values and sign-ins staying on the person's devices.
  if (config.machineAgentFd !== undefined && tools.mcpList) tools.mcpList.followed = () => followedServers(preferences.value("mcp.list"), homedir())
  if (config.machineAgentFd === undefined) {
    const listed = tools.mcpList
    if (listed) {
      let listAccount: McpListAccount | undefined
      let retireLegacy: (() => Promise<LegacyMcpOutcome>) | undefined
      bindMcp = (current) => {
        listAccount = McpListAccount.bind(listed, current && {
          owner: current().owner,
          read: () => current().value("mcp.list") ?? {},
          write: (list) => current().setAndConfirm("mcp.list", list),
          home: homedir(),
        })
        // The account's older list, served to every device until 2026-12-18, is cleared once and its copies here that
        // can't run here are removed (`retireLegacyMcpServers`).
        retireLegacy = current && (() => retireLegacyMcpServers({
          read: () => current().value("mcp.servers"),
          clear: async () => {
            await current().set("mcp.servers", null)
            return current().value("mcp.servers") === undefined
          },
          authoring: tools.authoring,
          home: homedir(),
          file: join(environment.userRoot, "preferences", current().owner, "mcp-servers-retired.json"),
          oldFile: join(environment.userRoot, "mcp-account.json"),
        }))
      }
      const listChanged = shell.jobs.demand("Mako's MCP list changed here")
      const followList = async () => {
        listChanged.set(false)
        await listAccount?.follow()
      }
      shell.jobs.every("retire the account's older MCP list", 60 * 60_000, async () => void (await retireLegacy?.()), { firstAfterMs: 30_000 })
      refreshMcp = async () => {
        if (!listAccount) throw new Error("Couldn’t refresh MCP definitions.")
        await listAccount.followForMove(() => preferences.syncForMove())
      }
      listed.changed = () => listChanged.set(true)
      // Another device's edit arrives as the account's `preferences-changed`: this list takes it now, not at the next look.
      let listHeardAt = preferences.editedAt("mcp.list")
      preferenceListeners.add(() => {
        const at = preferences.editedAt("mcp.list")
        if (at === listHeardAt) return
        listHeardAt = at
        listChanged.set(true)
      })
      shell.jobs.every("follow the account's MCP list soon", 5_000, followList, { needs: [listChanged] })
      shell.jobs.every("follow the account's MCP list", 10 * 60_000, followList, { firstAfterMs: 100_000 })
    }
    // The skills that carry no secret follow the account the same way, their files kept once by their SHA-256.
    const skillAccount = new SkillAccount({
      store: {
        list: async () => late.cloud?.skills?.list(),
        write: async (skills, expected) => (await late.cloud?.skills?.write(skills, expected)) ?? false,
        put: async (sha256, bytes) => void (await late.cloud?.skills?.put(sha256, bytes)),
        get: async (sha256) => {
          const store = late.cloud?.skills
          if (!store) throw new Error("This device isn't signed in to Mako")
          return store.get(sha256)
        },
      },
      sync: tools.skillSync,
      discover: () => tools.skills.discover(homedir()),
      agentsRoot: join(homedir(), ".agents", "skills"),
      file: join(environment.userRoot, "skill-account.json"),
      owner: () => {
        const scope = late.cloud?.rules?.scope()
        return scope && `${scope.cloud} ${scope.account}`
      },
    })
    const lookSkills = async (why: string) => {
      await skillAccount.follow(await tools.skills.discover(homedir()), why)
      // What the follow installed is read at the next note, as a skill written by hand is by then.
      tools.skillSnapshots.changed()
    }
    followSkills = () => lookSkills("edit")
    // As rules: on the account's word, and every ten minutes in case a word was missed.
    let skillsWhy = "poll"
    const skillsSoon = shell.jobs.demand("the account's skills changed")
    followedChanged.add((what, revision) => {
      if (what !== "skills" || !skillAccount.stale(revision)) return
      skillsWhy = revision === undefined ? "linked" : "event"
      skillsSoon.set(true)
    })
    shell.jobs.every("follow the account's skills soon", 3_000, async () => {
      skillsSoon.set(false)
      const why = skillsWhy
      skillsWhy = "poll"
      await lookSkills(why)
    }, { needs: [skillsSoon] })
    shell.jobs.every("follow the account's skills", 10 * 60_000, () => lookSkills("poll"), { firstAfterMs: 120_000 })
    // The person's rules and the lessons agents saved follow it too, each project by its portable identity, the one the
    // rail groups by (`accountProject`), read from files and never a Git process a folder.
    const rules = new RulesAccount({
      scope: rulesScope,
      store: {
        read: async () => late.cloud?.rules?.read(),
        write: async (written) => {
          const store = late.cloud?.rules
          if (!store) throw new Error("This device isn't signed in to Mako")
          return store.write(written)
        },
      },
      rules: {
        read: () => late.conversations?.apexes?.personRulesFile(),
        change: (change) => late.conversations?.apexes?.changePersonRules(change),
        folders: () => late.conversations?.apexes?.ruleFolders() ?? [],
      },
      projectOf: accountProject,
      earlierOf: async (folder) => (await accountProjects(folder)).slice(1),
      trusted: (folder) => providerHost.liveDrivers.list().flatMap((driver) => (driver.projectTrusted?.(folder) ? [driver.provider] : [])),
      file: join(environment.userRoot, "rules-account.json"),
      legacy: join(environment.userRoot, "rule-layers.json"),
    })
    rulesAccount = rules
    projectTrustIn = {
      trusted: async () => undefined,
      keep: (folder, harness) => void rules.keepTrust(folder, harness).catch((error: Error) =>
        hostWarn("apexes", "the person's trust wasn't kept in the account yet", { harness, error: error.message })),
    }
    // A look runs when the account says its rules changed, a few seconds after an edit here, and every ten minutes in
    // case an event was missed (a cloud that doesn't say them, a link that was down).
    let rulesWhy = "poll"
    const rulesSoon = shell.jobs.demand("the person's rules changed")
    const followRules = (why: string) => {
      rulesWhy = why
      rulesSoon.set(true)
    }
    rulesEdited = () => followRules("edit")
    followedChanged.add((what, revision) => {
      if (what === "rules" && rules.stale(revision)) followRules(revision === undefined ? "linked" : "event")
    })
    shell.jobs.every("follow the account's rules soon", 3_000, async () => {
      rulesSoon.set(false)
      const why = rulesWhy
      rulesWhy = "poll"
      await rules.follow(why)
    }, { needs: [rulesSoon] })
    shell.jobs.every("follow the account's rules", 10 * 60_000, async () => void (await rules.follow()), { firstAfterMs: 150_000 })
  }
  // What the person's Fins run on, by harness, and what they use there themselves: read by every window and the web
  // app. What follows the account comes from it; this device's own number of Fins and last-used models stay here.
  const finDefaults = new FinDefaultsStore(join(environment.userRoot, "fin-defaults.json"), preferences)
  // How many Fins this device runs at once: from its hardware and what a Fin costs here, unless the person sets a number.
  const finCapacity = new FinCapacity({
    read: (() => { const mac = new MacCapacity(); return () => mac.read() })(),
    costs: new FinCostModel(join(environment.userRoot, "fin-cost.json")),
    sampler: new FinCostSampler({ table: readProcessTable, owned: () => children.processes().map(({ pid, owner }) => ({ pid, owner })), footprints: physicalFootprints }),
    own: () => finDefaults.reading().limit,
    ...(finSlots() !== undefined && { fixed: finSlots()! }),
  })
  // What this Mac runs for another place's Threads under borrowing's leases: each holds one of its Fins' places.
  const lent = new LentHere()
  lent.subscribe(() => {
    late.conversations?.agents?.capacityChanged()
    late.advertiser?.roomChanged()
    // A lease served or ended starts or ends work this Mac stays awake for.
    void late.keepAwake?.refresh()
    late.recountWork?.()
  })
  // The sessions this Mac lends as their source: asks it can answer itself, each lease the broker issues it, beats
  // for them on its runtime link, and every way one ends. A cloud machine and a fixture desk lend nothing.
  const lending = config.machineAgentFd === undefined && !fixtureDesk
    ? new Lending({
        device: async () => late.cloud?.deviceId().catch(() => undefined),
        answer: async (ask, answer) => late.cloud?.borrow?.answer(ask, answer),
        leases: async () => (await late.cloud?.borrow?.leases()) ?? null,
        serve: async (ask) => {
          if (ask.resource.kind !== "operation" || ask.ref !== "ios-simulator") return { answer: "unavailable", reason: "not-found" }
          // Only a Mac runs iOS simulators: elsewhere the answer is no without control to read it from.
          if (!onMac()) return { answer: "unavailable", reason: "not-found" }
          const listed = await (await control.load("a simulator asked of this Mac")).simulators.list({ kind: "person" })
          const here = "refused" in listed ? undefined : listed.hosts.find((host) => host.kind === "local")
          return here?.platforms.ios.ready ? { answer: "yes", version: "ready" } : { answer: "unavailable", reason: "not-found" }
        },
        beat: (lease, progress, streams) => late.cloud?.beat?.(lease, progress, streams) ?? false,
        streams: (lease) => (lease.resource.ref === "ios-simulator" ? [{ name: "screen", kind: "video" }] : []),
        lent,
        upload: async (lease, file, name) => {
          if (!late.cloud?.borrow) throw new Error(localWords("This Mac isn't signed in to Mako."))
          return late.cloud.borrow.artifact(lease, name, file, (await stat(file)).size)
        },
        words: (lease) => ({ what: operationWords(lease.resource.ref), for: lease.borrower.place.kind === "machine" ? "a cloud Thread" : "a Thread on another device" }),
        // A claim is made under a lease by control, loaded: without it there is none to let go.
        ended: (lease) => control.current()?.simulators.releaseLease(lease.id),
        log: (message, fields) => hostLog("borrowing", message, fields),
      })
    : undefined
  late.lending = lending
  // Beats only while it serves a lease: with nothing lent there's nothing to keep alive.
  const lendsNow = shell.jobs.demand(localWords("this Mac lends something"))
  lent.subscribe(() => lendsNow.set(lent.count() > 0))
  if (lending) shell.jobs.every(localWords("beat for what this Mac lends"), LEND_BEAT_MS, () => lending.beat(), { needs: [lendsNow] })
  declareFinDefaultMethods(methods, finDefaults, () => {
    const reading = finCapacity.reading()
    return lent.count() ? { ...reading, lent: lent.words() } : reading
  }, () => finCapacity.changed(), {
    reading: () => cloudFinLimits(late.cloud?.heldCloudFinLimits?.()),
  })
  // Every check run holds one of the builds capacity keeps room for, and the rest wait their turn.
  const buildSlots = new BuildSlots(() => finCapacity.builds())
  finCapacity.subscribe(() => buildSlots.changed())
  // A build an agent starts from its shell takes a slot at its call's gate (`BuildLane`): at once while memory has
  // room for it beside the running builds, the app checks' among them, else once a slot frees or its bound passes.
  const buildLane = new BuildLane({
    room: async (holders) => {
      const [memory, rows] = await Promise.all([freeMemory(), holders.length ? readProcessTable().catch(() => []) : []])
      const used = buildBytes(rows, children.processes(), holders.map((held) => held.conversation))
      const machine = finCapacity.buildReading()
      const checks = buildSlots.reading().holders.length
      return {
        ...memory && { freeBytes: memory.freeBytes },
        peakBytes: machine.peakBytes,
        leaveBytes: buildLeave(memory?.totalBytes ?? machine.totalBytes),
        pressed: machine.pressed,
        slots: machine.slots,
        running: [...holders.map((held) => ({ usedBytes: used.get(held.conversation) ?? 0 })), ...Array.from({ length: checks }, () => ({}))],
      }
    },
    others: () => buildSlots.reading().holders.length,
    waits: (conversationId, wait) => emit({ type: "build-wait", conversationId, wait: wait ?? null }),
  })
  late.builds = buildLane
  // A build call's end as its stream shows it frees its slot, for a harness whose hooks don't say after a call (Codex).
  // One started in the background holds its memory on, which the next look at free memory reads.
  const unfollowBuilds = liveToolEffects.subscribe(({ conversation, call }) => {
    for (const effect of call.effects) if (effect.kind === "command" && !effect.background) buildLane.ended(conversation, effect.command)
  })
  // A device's own host writes its API runs' events into their logs in the account; a cloud machine's Thread hears all
  // of its events anyway, and a fixture desk runs none.
  const runLogStore = fixtureDesk || config.machineAgentFd !== undefined ? undefined : new RunLogStore(join(environment.dataRoot, "cloud", "run-logs"))
  if (runLogStore) {
    late.runLogs = new RunLogs(runLogStore, {
      threadOf: (conversation) => threads.store?.journalPlacement(conversation)?.thread,
      ancestors: (thread) => threads.store?.ancestors(thread) ?? [],
      emit: (log, event, correlationId, compact) => late.cloud?.runLogEmit?.(log, event, correlationId, compact) ?? false,
      release: (log) => late.cloud?.runLogRelease?.(log) ?? false,
    })
    shell.jobs.every("let go of idle API run logs", 60_000, () => late.runLogs?.sweep())
  }
  let preferencesReady = false
  const announceFinDefaults = () => {
    const reading = finCapacity.reading()
    emit({ type: "fin-defaults", reading: { ...finDefaults.reading(), capacity: lent.count() ? { ...reading, lent: lent.words() } : reading, cloud: cloudFinLimits(late.cloud?.heldCloudFinLimits?.()) } })
    late.conversations?.agents?.capacityChanged()
  }
  late.cloud = declareCloudAccountMethods(methods, {
    ...(runLogStore && { runLogs: { numbers: runLogStore, owed: runLogStore, held: () => runLogStore.held() } }),
    deviceTrust: () => deviceTrust?.trust,
    // A device's own host is reached directly on its network and tailnet; a fixture desk's and a cloud machine's never
    // are. `MAKO_DIRECT_ROUTES=0` turns them off; `MAKO_DIRECT_ADDRESSES` names the addresses a proof's hosts listen on
    // (loopback), so two hosts on one Mac reach each other without the firewall asking about a development build.
    ...(config.machineAgentFd === undefined && !fixtureDesk && {
      directRoutes: directRoutesOf(process.env),
      watchNetwork: (changed, signal) => watchNetwork(() => sleepWatchHelper(environment), changed, signal),
    }),
    // A machine this Mac set up over SSH leaves with its device: Mako comes off it too (`MachineSetups.uninstall`).
    peerRemoved: (deviceId) => late.cloudConversations?.revoked(deviceId),
    removed: (deviceId) => void late.machineSetups?.uninstall(deviceId).catch(() => undefined),
    liveVersions: () => late.deviceFollow?.versions(),
    banners: () => readMacBanners(environment),
    watched: shell.subscribed,
    // A phone or another Mac watching a preview here gets live video of it, as a cloud machine's clients do.
    media: controlVideoMedia(() => control.current()?.previews),
    waitingForAccount: () => cloudConversations?.waitingForAccount() === true || late.awayNotes?.any() === true,
    finLimitsChanged: announceFinDefaults,
    projectReadChanged: () => late.projectSync?.recent.signerChanged(),
    ...(lending && {
      lending: {
        // Each link is told again as it enrols, and with what's lent that this host takes its Fins' notices from the account.
        advertisement: () => {
          const current = late.advertiser?.current()
          return current && linkAdvertisement(current, ownCapabilities())
        },
        frames: {
          asked: (ask) => void lending.asked(ask),
          lent: (lease) => void lending.lent(lease),
          ended: (lease, why) => lending.ended(lease, why),
        },
        enrolled: () => void lending.sync(),
      },
    }),
    accessChoices: {
      heard: (answer) => void late.cloud?.id().then((account) => account && accessChoices.heard({ account, ...answer }), () => undefined),
      again: () => void accessChoices.sync(),
    },
    preferences: config.machineAgentFd === undefined ? {
      bind: (account) => {
        preferences.bind(account)
        bindMcp?.(preferences.bound())
        if (account && preferencesReady) void preferences.sync()
      },
      linked: () => preferences.linked(),
      heard: (answer) => preferences.heard(answer, false),
      again: () => void preferences.sync(),
    } : undefined,
    sessions,
    signedFiles: (request) => withHostClient("gateway:files", () => readSignedFile(request, renditions, owned)),
    jobs: shell.jobs,
    environment,
    secrets: fixtureDesk ? detachedSecrets() : secrets,
    machine,
    emit,
    fixture: fixtureDesk,
    signedIn: () => void telemetry.signedIn(),
    signedOut: () => telemetry.signedOut(),
    request: (call) => telemetry.cloudRequest(call),
    // A host isolated from the person's Mako (a test's, a proof's) that still runs in their own home would read their
    // harnesses' sign-ins, the Keychain's among them, to send to an account that isn't theirs: it shares none. One in
    // a home of its own (`scratchHostHome`) reads only that home's.
    harnessSignIns:
      fixtureDesk || config.machineAgentFd !== undefined || (environment.isolated && inPersonsHome())
        ? undefined
        : (options) => {
            const sync = new CloudSignInSync({
              ...options,
              accounts: providerHost.accounts,
              capabilities: providerHost.accountCapabilities,
              // Read behind whatever is starting, once it's idle (`HarnessProfiles.refresh`).
              arrived: (harness) => void harnesses.profiles.refresh(harness).catch(() => undefined),
            })
            signInsInStep = () => sync.inStep()
            return sync
          },
  })
  // Reading this Mac's sessions needs neither the saved account nor the conversation journals.
  // Start once the catalog listeners are in place so both reads overlap the reader's startup.
  catalog.start()
  trace("catalog starting")
  // What this Mac chose while it wasn't heard goes to the account, and the account's choices come back.
  void accessChoices.sync()
  // The saved credential selects the local cache before any compatibility mirror runs. No network answer is needed.
  if (config.machineAgentFd === undefined) await late.cloud.account?.()
  finDefaults.offerFromFile()
  // Mako never moves work on at a limit by itself: what an older build left saying it should reads ask, here and there.
  finDefaults.retireContinue()
  preferenceListeners.add(() => { finDefaults.retireContinue(); finDefaults.followAccount(announceFinDefaults) })
  finDefaults.followAccount(() => {})
  preferencesReady = true
  void preferences.sync()
  // A machine hears no account stream: it reads the account's preferences again now and then, and as its link comes up.
  if (config.machineAgentFd !== undefined) shell.jobs.every("read the account's preferences", 5 * 60_000, () => preferences.sync(), { firstAfterMs: 5 * 60_000 })
  // A project's carried files (its recipe's `carry`) kept in the account's secret store, with its person's word, for its
  // cloud Threads: brought up to date before one is made or a Thread moves there. Only a person's own Mac sends them.
  const carriedFiles = fixtureDesk || config.machineAgentFd !== undefined
    ? undefined
    : new CloudCarriedFiles({
        file: join(environment.dataRoot, "cloud", "carried-files.json"),
        git,
        account: async () => {
          const cloud = late.cloud
          const id = await cloud?.id().catch(() => undefined)
          if (!cloud?.carriedFiles || !id || (await cloud.cloudBlocked?.().catch(() => "signed-out" as const))) return undefined
          return { id, store: cloud.carriedFiles }
        },
        repositoryOf: async (folder) => (await folderRepository(git, folder)).url,
        recipe: (checkout) => readProjectRecipe(git, checkout, workspaces.recipes, recipeApprovals),
      })
  declareCarriedFilesMethods(methods, carriedFiles)
  declareRecipeApprovalMethods(methods, recipeApprovals)
  // The person's own instruction files (each harness's for every project), for cloud machines: off until they say so,
  // once. Only a person's own Mac sends them; a machine writes what comes under its home.
  const globalInstructions = fixtureDesk || config.machineAgentFd !== undefined
    ? undefined
    : new CloudGlobalInstructions({
        file: join(environment.dataRoot, "cloud", "global-instructions.json"),
        home: homedir(),
        userPaths: () => VOCABULARIES.flatMap((vocabulary) => vocabulary.concepts.instructions.user),
        // The account's copy, for Threads started in the cloud: kept while the person has them on and this Mac is signed in.
        account: async () => {
          const cloud = late.cloud
          if (!cloud?.homeInstructions || (await cloud.cloudBlocked?.().catch(() => "signed-out" as const))) return undefined
          return cloud.homeInstructions
        },
        watch: watchChild,
      })
  declareGlobalInstructionsMethods(methods, globalInstructions)
  globalInstructions?.start()
  const carryHome = config.machineAgentFd === undefined ? undefined : (files: readonly GlobalInstructionFile[]) => placeHome(files, Date.now())
  declareProjectVariablesMethods(methods, projectVariables)
  // A checkout's recipe refresh, run and read the one way: as a cloud machine opens its checkout or wakes, and from the
  // machine's controls. The account's newest version first, as a start here reads it.
  const checkoutRefreshes = new CheckoutRefreshes({
    recipe: async (checkout) => {
      const root = workspaces.recipes
      if (root) await recipes.forRead(await recipePath(git, root, checkout), checkout).catch(() => undefined)
      return projectRecipe(git, checkout, root, recipeApprovals)
    },
    refresh: workspaces.refresh,
  })
  declareCheckoutRefreshMethods(methods, fixtureDesk ? undefined : checkoutRefreshes)
  // Settings › Projects & Git › Environment: the recipe's setup and refresh, and the project's cloud snapshot builds.
  declareEnvironmentSetupMethods(methods, fixtureDesk || config.machineAgentFd !== undefined ? undefined : new EnvironmentSetups({
    app: async (folder) => {
      const desk = late.movers?.appTools?.desk
      if (!desk) throw new Error("This Mako can't run apps.")
      return desk.setup(folder)
    },
    rollbackTarget: async (folder) => late.movers?.appTools?.desk.rollbackTarget(folder),
    rollback: async (folder) => {
      const desk = late.movers?.appTools?.desk
      if (!desk) throw new Error("This Mako can't run apps.")
      return desk.rollback(folder)
    },
    repository: async (folder) => folderRepository(git, folder).catch(() => undefined),
    cloud: async () => {
      const cloud = late.cloud
      const blocked = cloud ? await cloud.cloudBlocked?.().catch(() => "signed-out" as const) : "signed-out"
      if (blocked) return { kind: "off", why: blocked }
      return cloud?.setupBuilds ? { kind: "on", store: cloud.setupBuilds } : { kind: "off", why: "no-cloud" }
    },
    lastRefresh: (checkout) => workspaces.refresh.last(checkout),
  }))
  // What a cloud start of a folder starts from and leaves here, read as Cloud is chosen beside the composer.
  const cloudStartPlans = new CloudStartPlans({ git, access: async (url) => late.cloud?.githubAccess?.(url) })
  /** The account's archived cloud Threads, as its list last said them; undefined until a list is read this run. */
  let accountArchived: { account: string; archived: ReadonlyMap<string, ArchivedThread> } | undefined
  // A cloud machine runs its conversations itself; only a person's own Mac starts them on one.
  const cloudConversations: CloudConversations | undefined = fixtureDesk || config.machineAgentFd !== undefined
    ? undefined
    : new CloudConversations({
        savedWorktreeChanged: () => emit({ type: "saved-worktree-changed" }),
        holdsWorktreeValue: bytes => (variableValues.redaction()?.mask(bytes) ?? bytes) !== bytes,
        workspaceKnown: (account, local) => !!late.conversations && deviceTrust?.trust.workspaceKnown(account, local) === true,
        workspaceGrant: (source, local) => deviceTrust?.access.elsewhere()
          ? deviceTrust.trust.workspaceGrant(source.account, local, source.device, source.thread) : undefined,
        signWorkspace: async (device, call) => deviceTrust?.trust.callerAuth(device, call),
        staged,
        account: () => late.cloud,
        harnessCloud: {
          of: (harness) => harnessCloud(providerHost, harness),
          label: (harness) => harnessLabel(providerHost, harness),
          order: () => providerHost.harnesses.list().map((harness) => harness.provider),
        },
        readings: syncReadings,
        liveLag: (heard) => telemetry.liveLag(heard),
        file: join(environment.dataRoot, "cloud", "conversations.json"),
        peerFolder: join(environment.dataRoot, "cloud"),
        emit: (event) => {
          if (!shell.closing()) web()?.conversationEvent(event)
        },
        repositoryOf: (cwd) => folderRepository(git, cwd),
        folderSource: async (folder) => (late.conversations ?? await conversationsOpened).folderSource(folder),
        projectIdentity: async (folder) => (late.conversations ?? await conversationsOpened).projectIdentities.identity(folder),
        startPlan: (folder) => cloudStartPlans.plan(folder),
        capture: async (folder) => {
          const scratch = await mkdtemp(join(tmpdir(), "mako-bring-"))
          const done = () => rm(scratch, { recursive: true, force: true })
          try {
            const { checkpoint, file } = await cloudStartPlans.capture(folder, scratch)
            return { checkpoint, file, done }
          } catch (error) {
            await done()
            throw error
          }
        },
        carried: async (folder, why, repository) => {
          const [revision] = await Promise.all([carriedFiles?.revision(folder, why, repository), globalInstructions?.sync(why)])
          return revision
        },
        // Every tab showing that conversation's folder reads its Git again, on the machine.
        changed: (conversationId) => {
          for (const tab of workspaceClients.everyTab()) tab.elsewhereChanged(conversationId)
        },
        turnEnded: (conversationId, threadId) => {
          late.cloudFollow?.turnEnded(threadId)
          void late.automations?.turnEnded(conversationId)
        },
        // Work that starts in a Done Thread ends its Done here too, wherever the Thread runs: every place is equal.
        workStarted: (_conversationId, threadId, carrier) => doneEndsAtWork({ store: threads.store, emit }, threadId, carrier),
        threads: () => threads.store ?? undefined,
        returning: (cloudThread) => late.cloudReturns?.returning(cloudThread),
        peerHistory: () => peerHistory(),
        hasJournal: id => !!late.conversations?.live.session(id),
        keepsNative: (harness, nativeId, folder) => catalog.keepsNative(harness, nativeId, folder),
        // A message that waited in the account for one of this Mac's Sessions while it was off: sent here now, under
        // its own ID, through the same call a window's send makes, so it runs once however often it's heard.
        continued: (session, listed) => late.cloudMoves?.joinContinue(session, listed),
        ownerChecked: (outcome) => {
          // Not heard: this Mac may have been quiet to its account all the while, which may have continued any Thread it
          // keeps a cloud checkpoint of. Those Sessions wait for its word with no timer, as after a crash, before what
          // the check held runs here; the person can still run one here.
          if (outcome === "gave-up") late.awayNotes?.hold(keptSessions(checkpointsFile))
          late.conversations?.live.moves.ownerChecked()
          late.conversations?.live.workspaceSettled()
          // Sessions a going-away named, which the account may have continued: whose they are is asked now, never given up on.
          // The account's link checked again is this Mac back.
          late.awayNotes?.back("link")
          void late.awayNotes?.ask()
          // Turns paused as this Mac went off, for a Thread still here, go on now (`CloudMoves.unpark`).
          void late.cloudMoves?.unpark().catch((error: Error) => hostWarn("moves", "turns paused as this Mac went off couldn't go on yet", { error: error.message }))
        },
        takeWaiting: async (message, claim, guard) => {
          const store = threads.store
          const live = late.conversations?.live
          if (!store || !live || !catalog.ready()) return "later"
          const session = SessionIdSchema.safeParse(message.session)
          if (!session.success) return "not-mine"
          const owns = () => {
            const execution = store.execution(session.data)
            const place = store.journalPlacement(message.conversation)
            return guard.current() && execution?.state === "here" && execution.generation === guard.generation &&
              place?.session === session.data && place.thread === guard.thread
          }
          // Materialize a terminal Session before claiming, so even a lost grant has a local journal to check.
          if (!live.listedOne(message.conversation)) {
            if (guard.recovering || !guard.current()) return "not-mine"
            const ref = reportWindow().rows.find(row => row.sessionId === message.session)
            if (!ref) return "not-mine"
            await methods.invoke("mako:live-capture", [message.conversation, ref.path])
          }
          if (!owns()) return "not-mine"
          const receipt = live.waitingReceipt(message, guard.recovering)
          if (receipt === "recorded") return "recorded"
          if (receipt !== "missing" || guard.recovering) return "not-mine"
          if (!(await claim())) return "refused"
          if (!owns()) return "not-mine"
          const target = live.session(message.conversation)
          if (!target) return "not-mine"
          // Recheck placement in the admission turn, after launch settings and any earlier sends have settled.
          return live.admitInOrder(message.conversation, harnesses.profiles.resolveLaunch(target.harness, target.cwd, undefined), tuning => {
            if (!owns()) return "not-mine" as const
            const existing = live.waitingReceipt(message, false)
            if (existing === "recorded") return "recorded" as const
            if (existing === "conflict") return "not-mine" as const
            live.submit(message.conversation, message.id, message.text, [], tuning, undefined, message.displayText)
            if (live.waitingReceipt(message, false) !== "recorded") throw new Error("The waiting message needs a journal receipt.")
            return "taken" as const
          })
        },
        // Another device's Session while that device is off: read from the copy it keeps in the account.
        copies: {
          page: async (device, harness, nativeId, before, limit) => {
            const cloud = late.cloud
            return cloud ? catalog.copyPage(await cloud.deviceRecords(device), harness, nativeId, before, limit) : null
          },
        },
        archivedChanged: (account, archived) => {
          accountArchived = { account, archived }
          late.archivedKeys?.()
        },
        turnOnChanged: () => void late.turnOn?.changed(),
      })
  // The keys those Threads' Sessions are archived by here. Until the account's list is read this run, and while the
  // catalog can't yet say which of its rows are theirs, the ones kept from before stand (`ThreadArchives.account`).
  late.archivedKeys = () => {
    if (!accountArchived) return
    const keys = new Set<string>()
    const sessionIds = new Set<string>()
    for (const archived of accountArchived.archived.values())
      for (const row of archived.sessions) {
        keys.add(threadArchiveKey({ kind: "live", id: row.conversation }))
        if (row.nativeId) keys.add(threadArchiveKey({ kind: "native", provider: row.harness, nativeId: row.nativeId }))
        sessionIds.add(row.session)
      }
    if (sessionIds.size && !catalog.ready()) return
    if (sessionIds.size) for (const ref of catalog.list()) if (ref.sessionId && sessionIds.has(ref.sessionId)) keys.add(threadArchiveKey({ kind: "file", path: ref.path }))
    const snapshot = threads.archives.account(accountArchived.account, keys)
    if (snapshot) emit({ type: "thread-archives", snapshot })
  }
  late.cloudConversations = cloudConversations
  if (cloudConversations && deviceTrust) void deviceTrust.access.setting().then(() => cloudConversations.refreshWorktrees())
  // The repositories a cloud folder's board named: a pull request opened from it is read on its machine.
  const cloudBoards = new ElsewhereBoards()
  // Turning the cloud on, as one line every window shows: read again as what owns each step says it changed (above),
  // never by asking them on a timer. Only a base being made and a machine made ahead say nothing as they change: the
  // slow tick looks at those, while one is under way and a window is there to see it.
  const turnOnUnderWay = shell.jobs.demand("turning the cloud on waits on the cloud")
  const turnOn = cloudConversations && uploads && new CloudTurnOnFollower({
    file: join(environment.dataRoot, "cloud", "turn-on.json"),
    emit: (state) => {
      if (!shell.closing()) emit({ type: "cloud-turn-on", turnOn: state })
    },
    watching: () => shell.subscribed.on,
    underWay: (on) => turnOnUnderWay.set(on),
    sources: {
      account: async () => late.cloud?.account?.(),
      signIns: async () => late.cloud?.signIns?.(),
      sync: async () => uploads.status(),
      projects: (accountId) => cloudConversations.offeredProjects(accountId),
      standings: async (repositories) => (await late.cloud?.baseStandings?.(repositories)) ?? null,
      askBases: (repositories) => cloudConversations.askBasesAgain(repositories),
      checkPlan: async () => void (await late.cloud?.checkPlan?.()),
      firstThread: () => cloudConversations.firstCloudThread(),
      machine: (repository) => cloudConversations.preparedMachine(repository),
      now: Date.now,
    },
  })
  declareTurnOnMethods(methods, turnOn)
  if (turnOn) {
    const following = turnOn
    late.turnOn = following
    shell.jobs.every("look again at the cloud turning on", TURN_ON_POLL_MS, () => following.poll(), { needs: [turnOnUnderWay] })
    void following.changed()
  }
  void cloudConversations?.start().catch((error: Error) => hostWarn("cloud-conversations", "couldn't follow the cloud conversations", { error: error.message }))
  // Every Thread this device has heard of, at any age, for every search surface (`docs/thread-index.md`). Its two
  // workers read the journals and the Thread store and answer searches; it starts once the window's first answers are out.
  const threadIndex = new ThreadIndex({
    path: join(environment.dataRoot, "thread-index.sqlite"),
    ...threads.store && { store: threads.store.path },
    journals: join(environment.dataRoot, "conversations"),
    device: () => threads.store?.deviceId,
    catalogRows: () => catalog.indexRows(),
    catalogRef: (path) => catalog.thread({ path }),
    archived: () => threads.archives.hidden(),
    placement: (conversation) => threads.store?.journalPlacement(conversation)?.thread,
    listed: () => cloudConversations?.listedRows() ?? [],
    // Every device's Threads of any age, by their words, from the account's Thread index (`CloudThreadIndex`).
    cloudSearch: async (text) => (await searchThreadIndex(late.cloud, { text }))?.rows ?? [],
  })
  late.threadIndex = threadIndex
  threadIndex.declare(methods)
  setTimeout(() => threadIndex.start(), THREAD_INDEX_START_MS).unref()
  late.cloud?.onThreadListings?.(() => threadIndex.listingChanged())
  shell.stopping.signal.addEventListener("abort", () => void threadIndex.stop(), { once: true })
  const workspaceSettled = () => late.conversations?.live.workspaceSettled()
  workspaces.refresh.settled = workspaceSettled
  const movePending = (id: string) => {
    const answer = late.movers?.moves.answerFor(id)
    return answer === "asking" || answer === "allowed" || answer === "moving"
  }
  const residency = new ControlResidency({
    sessions: controlSessions,
    grants: () => late.agentServers,
    // Minted when a session is first used, by control's service, which loads then.
    browserAtFirstUse: async () => {
      await control.load("an agent's first computer or browser call")
      if (!late.controlService) throw new Error("Local Control's service isn't listening")
      return late.controlService
    },
    browser: () => late.controlService,
    journal: (conversationId) => join(logsRoot(environment.dataRoot), "local-control", `${conversationId}.jsonl`),
    notice: (message) => hostWarn("control", "a control session's notice", { message }),
  })
  // Where a Thread's title and next-prompt suggestion are asked: its own harness on its own account, another harness
  // the person is signed into, then their API connection (`OneShotRoutes`, docs/access-and-steering.md).
  const oneShotRoutes = new OneShotRoutes({
    oneShots: providerHost.oneShots,
    order: () => harnessOrder(SavedOrderSchema.parse(preferences.value("harnessOrder")), providerHost.profiles.list().map((loader) => loader.provider)),
    signedIn: (harness) => harnesses.profiles.held(harness) !== undefined,
    catalog: (harness) => harnesses.profiles.held(harness)?.models ?? [],
    launch: async (harness, account) => {
      const launch = await providerHost.accounts.launch(harness, process.env, { holder: { kind: "utility" }, ...(account !== undefined && { account }) })
      return { env: launch.env, ...(launch.hold && { hold: launch.hold }) }
    },
    connection: async (onUsage) => {
      const resolved = await late.utility?.resolve("commit", undefined, onUsage).catch(() => undefined)
      return resolved?.kind === "ready" ? resolved.model : undefined
    },
  })
  /** The harness and account a conversation runs on, which its helper calls go to first. */
  const helperOrigin = (conversation: string): HelperOrigin | undefined => {
    const session = late.conversations?.live.session(conversation)
    if (!session) return undefined
    const account = session.executionContext?.account
    return { harness: session.harness, ...(account?.kind === "configured" && account.managed && { account: account.name }) }
  }
  // A project folder's identity is the account's once a device records it, so another device holding some of its
  // repositories, or this one after it gains another, keeps it (`settleProjectFolder`). A cloud machine only reads them.
  const recordProjectFolder = async (identity: ProjectIdentity, record: ProjectFolderRecord, named: ReadonlySet<ProjectIdentity>) => {
    if (isDeepStrictEqual(preferences.value("projects.folders")?.[identity], record)) return
    const { fittedProjectFolders } = await import("./contracts/project-folders.js")
    const held = preferences.value("projects.folders") ?? {}
    const fitted = fittedProjectFolders({ ...held, [identity]: record }, named)
    const next = fitted && PREFERENCE_SCHEMAS["projects.folders"].safeParse(fitted).data
    // Unrecorded, the folder is named as before. Never the person's edit, so never said to them (`UNSAID_PREFERENCES`).
    if (!next) return hostLog("project-identities", "a project folder couldn't be recorded", { outcome: "skipped", reason: fitted ? "unreadable" : "full" })
    preferences.change("projects.folders", next)
  }
  preferenceListeners.add(() => late.conversations?.projectIdentities.recordsChanged())
  const opened = await openConversations({
    recordedProjectFolders: {
      read: () => preferences.value("projects.folders") ?? {},
      ...config.machineAgentFd === undefined && { record: (identity, record, named) => void recordProjectFolder(identity, record, named) },
    },
    knownCheckout: folder => checkoutRepositories.hasCheckout(folder),
    ownProcessesClosed: (id, withinMs) => children.closed(id, withinMs),
    ...deviceInventory && { publicationOwner },
    // Rebuild the selected row after profile and attachment reads. A project can outlive the Session that named it.
    checkWebStart: async (source, cwd, beside) => {
      const changed = "The checkout changed. Choose the project again before starting a conversation."
      const enrolled = enrollment()
      if (beside) {
        if (!workspaces.worktrees) throw new Error(changed)
        await workspaces.worktrees.checkSessionFolder(source.session, cwd)
      }
      if (deviceInventory) {
        if (!enrolled || !source.device || source.device !== await late.cloud?.deviceId() ||
            enrolled !== enrollment() || source.account !== late.cloud?.accountId?.()) throw new Error("Reconnect to the project’s device.")
      } else if (source.device || !beside || config.machineAgentFd === undefined) throw new Error(changed)
      const paths = new Set<string>()
      if (!threads.store?.journalPlacement(source.conversation)) {
        const native = reportWindow().rows.find((ref) => ref.sessionId === source.session)
        if (!native) throw new Error(changed)
        paths.add(native.path)
      }
      const row = reportedRows(new Set([source.conversation]), paths)?.rows.find((each) => each.session === source.session)
      if (!row || row.move || row.state === "moving" || row.thread !== source.thread || row.conversation !== source.conversation ||
          row.generation !== source.generation || row.folder !== source.folder || row.worktree?.branch !== source.branch ||
          (beside ? row.folder : row.project?.folder) !== cwd) throw new Error(changed)
    },
    sessionProof: (session) => shell.sessionProofs?.prove(session),
    rulesRoot,
    rulesEdited: () => rulesEdited?.(),
    rulesStaying: () => rulesAccount?.staying() ?? [],
    ruleProposals: () => late.ruleProposals,
    memoryMerges: () => late.memoryMerges,
    heldRedaction: () => variableValues.redaction(),
    harnessProcesses: () => children.processes(),
    history: () => late.history,
    // Routing asks the person's utility model, which opens with Git's methods below: until then, nothing to offer.
    routing: {
      model: async (onUsage) => {
        const resolved = await late.utility?.resolve("commit", undefined, onUsage).catch(() => undefined)
        return resolved?.kind === "ready" ? resolved.model : undefined
      },
      record: (run) => late.recordHelperRun?.(run),
    },
    // Next-prompt suggestions read the person's switch and utility model as routing does: until they open, none is
    // made, and a harness that suggests by itself isn't asked to.
    suggestions: {
      enabled: async () => (await late.utility?.suggestsPrompts().catch(() => false)) === true,
      model: (onUsage, conversation) => oneShotRoutes.model(onUsage, helperOrigin(conversation)),
      record: (run) => late.recordHelperRun?.(run),
    },
    // What a Thread's Apex is judged from: the list as it last went to the account, or made now on a Mac with none.
    belongingThreads: () => belongingThreadsOf(late.sessions?.named() ?? withThreadNames(sessions.inventory() ?? [], (harness) => harnessLabel(providerHost, harness))),
    elsewhere: (id) => late.cloudConversations?.has(id) ?? false,
    watchCheck: (conversation, tier, onEnd) => late.movers?.appTools?.watchCheck(conversation, tier, onEnd) ?? Promise.resolve(false),
    watchDeviceAsk: (conversation, device, ask, onEnd) => late.remoteControl?.watchAsk(conversation, device, ask, onEnd) ?? Promise.resolve(false),
    checksUnderWay: (conversation) => late.movers?.appTools?.checksUnderWay(conversation) ?? Promise.resolve([]),
    deviceWork: (conversation) => late.remoteControl?.left(conversation) ?? [],
    ...(owner.start && { start: owner.start }),
    stopping: () => shell.closing(),
    streams,
    writeHolds,
    // A person's own device reaches their others through the account; a fixture desk reaches none.
    ...(!fixtureDesk && { account: () => late.cloud }),
    // The person's Apexes on every device and in the cloud, as the account lists them, for mail between them. A cloud
    // machine has no list: it reads them from the account on its credential (`MachinePeers`).
    ...(!fixtureDesk && (machinePeers
      ? { accountApexes: () => machinePeers.list(), readAccountApexes: () => machinePeers.read() }
      : { accountApexes: () => accountApexesOf(late.cloudConversations) })),
    // An Apex's own automations that stopped: its turn's note says which, and why.
    pausedAutomations: (apex) => late.automations?.pausedFor(apex) ?? [],
    // A cloud machine has no device's sign-in: a Fin on it posts its notices to the account on the machine's credential.
    ...(config.machineAgentFd !== undefined && { machineNotices: () => machineLink }),
    ...(machineRunner && { machineRunner }),
    // A cloud Apex's relayed call on its Fin here: held to the grant this device gave that Apex, and written down.
    ...(deviceTrust && { relayedTrust: (call: ApexFinCall, label: string) => relayedTrust(deviceTrust, call, label, accountCall() ?? call.caller.thread) }),
    // This device's own calls on its Fins elsewhere, signed under the grant that device gave.
    ...(deviceTrust && {
      treeConsent: { load: async () => { await deviceTrust.access.setting() }, allowed: () => deviceTrust.access.elsewhere() },
      deviceSigner: (device: string, call: { thread: string; apex?: string; action: string; digest: string }) => deviceTrust.trust.callerAuth(device, call),
    }),
    // Only a proof's isolated host opens cloud Fins (`HostConfig.cloudFinProof`); every other host refuses `place: cloud`.
    ...(!fixtureDesk && config.cloudFinProof && { cloudFinProof: () => late.cloud }),
    finDefaults,
    prices: () => preferences.value("usage.prices"),
    ...(machineRules && { accountRules: (folder: string) => machineRules.of(folder) }),
    ...(globalInstructions && { globalInstructions: () => globalInstructions.carried() }),
    ...(carryHome && { carryHome }),
    finCapacity,
    lent: () => lent.count(),
    builds: () => buildSlots.reading(),
    invoke: (channel, args, client, history, correlationId) => methods.invoke(channel, args, client, history, correlationId),
    // A new conversation is on the account's list before its harness has started: its row alone is made.
    opened: (id) => late.sessions?.conversationMoved(id),
    // Back from away, a conversation begun before then runs nothing until the account says its Session is still this
    // Mac's; one whose continue this Mac joins runs nothing until the join ends.
    ownerCheck: ownerHold({ account: () => cloudConversations, moves: () => late.cloudMoves, session: (conversationId) => threads.store?.journalPlacement(conversationId)?.session, away: (session) => late.awayNotes?.holds(session) }),
    // A cloud machine's harnesses run on the account's sign-ins: nobody is there to sign one in.
    unattended: config.machineAgentFd !== undefined,
    dispatchHost: () => ({
      kind: !cloudMachine ? "device" : process.env.MAKO_MACHINE_SLOT === "1" ? "slot" : "cloud",
      system: systemName(),
      signedIn: cloudMachine ? undefined : late.cloud?.currentDevice?.(),
    }),
    environment,
    git,
    threads,
    harnesses,
    workspaces,
    telemetry,
    emit,
    foreground: shell.foreground,
    work: shell.work,
    jobs: shell.jobs,
    mcpSnapshot: (cwd, starting) => tools.mcp.discover(cwd, starting),
    ...(shell.journals && { journals: shell.journals }),
    // A launch takes its session and its servers without control. On a Mac the simulator tools its `mako` server
    // offers follow the setup line, which control reads: it loads first there, as it has by then anyway.
    tools: async (bindingId, conversationId) => {
      // The line is read as control loads, and has been long before most launches: one that comes first waits for it.
      if (onMac()) await (await control.load("an agent's launch")).simulatorSetup.read().catch(() => undefined)
      const tools = await residency.tools(bindingId, conversationId)
      providerHost.liveDrivers.toolDelivery.set(bindingId, new ToolDelivery(tools))
      return tools
    },
    controlInstructions: makoNote({
      cloudMachine: config.machineAgentFd !== undefined,
      launchedWith: (conversationId) => {
        const launched = workspaces.environments?.launchedWith(conversationId)
        if (launched) void workspaces.processes?.touch(launched.app).catch(() => {})
        return launched
      },
      delivery: (bindingId) => providerHost.liveDrivers.toolDelivery.get(bindingId),
      controlLine: (bindingId) => {
        const session = controlSessions.get(bindingId)
        return session && controlLine(session)
      },
      ownSlot: (conversationId, bindingId) => {
        const harness = late.conversations?.live.session(conversationId)?.harness
        const slot = harness === undefined ? undefined : harnesses.host.liveDrivers.get(harness)?.makoInstructions
        return harness === undefined ? undefined : slot !== undefined && slot.holds?.(bindingId) !== false
      },
      layer: (conversationId) => {
        const harness = late.conversations?.live.session(conversationId)?.harness
        return harness === undefined ? undefined : harnesses.host.liveDrivers.get(harness)?.layer
      },
      projectFiles: async (conversationId, bindingId) => {
        const session = late.conversations?.live.session(conversationId)
        return session && (await harnesses.host.liveDrivers.projectFiles(session.harness, session.cwd, bindingId))?.block
      },
      // Read from what's kept (`SkillSnapshots`): a prompt reads no skill folder while nothing was written.
      skills: async (conversationId) => {
        const session = late.conversations?.live.session(conversationId)
        if (!session) return undefined
        const thread = threads.store?.journalPlacement(conversationId)?.thread
        const data = thread && workspaces.threadData?.path(thread)
        const [snapshot, own] = await Promise.all([tools.skillSnapshots.folder(session.cwd), data ? tools.skillSnapshots.thread(data) : []])
        return skillsBlock(unloadedSkills(snapshot, own, session.harness))
      },
      notices: async (conversationId, signal) => {
        const returned = await late.cloudReturns?.notices(conversationId, signal) ?? []
        signal.throwIfAborted()
        return [...(workspaces.worktrees?.notices(conversationId) ?? []), ...returned]
      },
    }),
    revokeTools: (bindingId, conversationId) => {
      providerHost.liveDrivers.toolDelivery.delete(bindingId)
      return residency.revoke(bindingId, conversationId)
    },
    rewindWriters: (paths, since) => late.attribution?.rewindWriters(paths, since),
    suspendTools: (bindingId, conversationId) => {
      providerHost.liveDrivers.toolDelivery.delete(bindingId)
      return residency.suspend(bindingId, conversationId)
    },
    settled: (id) => {
      // First, so what reads the working Threads next sees this conversation as its batch left it.
      late.working?.observe(id)
      late.readiness?.settled(id)
      late.movers?.moves.settled(id)
      late.movers?.leaves.settled(id)
      late.threadMoves?.settled(id)
    },
    // What a turn left in its worktree is read again for the rail, as its own event rather than a window's poll.
    // A turn's start reaches the account at once: a continue while this Mac is off goes on with it (`CloudCheckpoints.started`).
    turnStarted: (id) => {
      late.checkpoints?.started(id)
      // Its prompt is searchable as the turn runs, not only once it ends.
      late.threadIndex?.journalChanged(id)
      linkMentionedIssues(id)
      // A Thread's first turn is titled from its first message as it runs, not after it.
      late.titles?.turnStarted(id)
      // Work that starts in a Done Thread ends its Done; the message its turn carries says whose work it is.
      doneEndsAtWork({ store: threads.store, emit }, threads.store?.journalPlacement(id)?.thread, turnCarrier(late.conversations?.live.held(id)?.requests))
    },
    // So does a steer into a turn running: the person's, or an agent's, is work too.
    steered: (id, steer) => doneEndsAtWork({ store: threads.store, emit }, threads.store?.journalPlacement(id)?.thread, steer),
    turnEnded: (id, cwd) => {
      // Read again as it ends, for a message the turn's start didn't hold yet; one read before isn't read twice.
      linkMentionedIssues(id)
      // A run's Thread ended its turn: its run settles with what it said.
      void late.automations?.turnEnded(id)
      late.checkpoints?.ended(id)
      late.runArtifacts?.turnEnded(id)
      late.titles?.turnEnded(id)
      late.threadIndex?.journalChanged(id)
      workspaces.worktrees?.turnEnded(cwd)
      workspaces.retention?.changed()
      workspaces.scratch?.changed()
      workspaces.threadData?.changed()
    },
    // Its row in the account's list says whether it works: said as its work moves, checkpoint and close included.
    workMoved: (id) => late.sessions?.conversationMoved(id),
    movePending,
    watchedElsewhere: id => sessions.watching(id),
    workspaceBusy: (id, cwd) => {
      const thread = threads.store?.journalPlacement(id)?.thread
      return Boolean((thread && movesUnderWay.of(thread)) || movePending(id) || workspaces.refresh.running(cwd))
    },
    archived: (id) => late.archivedHere?.(id) ?? false,
    // Each turn's changes, counted by the attribution journal once it opens.
    turnLedger: () => {
      const attribution = late.attribution
      return attribution && {
        placement: (conversation) => threads.store?.journalPlacement(conversation),
        // A turn's count waits only for what was heard: never for checkouts rescanned whole after lost events.
        flushed: (checkout) => attribution.heard(checkout ? [checkout] : []),
        countTurn: (thread, turn, state) => attribution.countTurn(thread, turn, state),
        settledThrough: (at) => attribution.settledThrough(at),
        settledAfter: (at, withinMs) => attribution.settledAfter(at, withinMs),
        counted: (summary, session) => attribution.counted(summary, session),
        turnsChangedAfter: (thread, after) => attribution.turnsChangedAfter(thread, after),
        settleMs: ATTRIBUTION_SETTLE_MS,
      }
    },
    // A turn's review and its undo, from the same journal.
    turnReview: () => {
      const attribution = late.attribution
      return attribution && {
        placement: (conversation) => threads.store?.journalPlacement(conversation),
        settled: () => attribution.settled(),
        blob: (ref) => attribution.blob(ref),
        turnWriters: (thread, turn, file, shown) => attribution.turnWriters(thread, turn, file, shown),
        turnOnly: (thread, turn, file) => attribution.turnOnly(thread, turn, file),
        undoPlan: (thread, scope, checkout) => attribution.undoPlan(thread, scope, checkout),
        running: (checkout) => attribution.running(checkout),
        mako: (write) => attribution.mako(write),
      }
    },
    admission,
  })
  trace("conversations opened")
  late.conversations = opened
  conversationsOpen(opened)
  cloudConversations?.registerWorktreeProjects(git, opened.projectLinks)
  // An account's limit has room again (a reading shows it, or a turn ran on it): what waits on it goes now, not at its reset.
  providerHost.accounts.cooldowns.onRoom((harness, account, model) => opened.live.roomBack(harness, account, model))
  // A limit that would hold work for hours spends the account's reset by itself, while the person leaves that on.
  followAutoResets(providerHost.accounts, {
    enabled: () => preferences.value("limits.autoReset") !== false,
    used: ({ harness, account, reset, until }) => emit({ type: "account-auto-reset", harness, name: account, reset, until }),
  })
  // Mako's bot as the account's gateway names it, which agents' commits credit (`commit-attribution.ts`); a Mac signed
  // out, or a gateway that can't say, keeps the one the host knows.
  void late.cloud?.githubAuthorship?.().then((read) => { if (read?.bot) opened.commitAttribution.identify(read.bot) }, () => undefined)
  // Reachable again (its runtime's link is back), this device asks the places holding its Fins how they stand, which
  // tells them it hears: the notices they kept for it come now, not at their next retry.
  late.cloud?.onRuntimeLinked?.(() => opened.agents?.knock())
  // A project's recipe mirror is brought up to date on the account's word that it changed, not every few seconds a read asks.
  late.cloud?.onRecipesChanged?.((repository) => recipes.heard(repository))
  late.cloud?.onFollowedChanged?.((what, revision) => {
    for (const listener of followedChanged) listener(what, revision)
  })
  const { live, runs, native } = opened
  // What this Mac can serve another place (its OS, Xcode, simulators, emulators, GPU, CLIs) and its room, said to the
  // account's broker on its runtime link and to its own: on a change, as the link enrols, and hourly. Only what the
  // person lends is said, by the grants that stand here and at the account. A cloud machine and a fixture desk lend nothing.
  if (config.machineAgentFd === undefined && !fixtureDesk) {
    const simulatorFacts = async (): Promise<SimulatorFacts | undefined> => {
      // Only a Mac has Xcode and iOS simulators to say: elsewhere there are none, as control's own reading would find.
      if (!onMac()) return undefined
      const { simulators, simulatorSetup } = await control.load(localWords("what this Mac can serve"))
      const [listed, setup] = await Promise.all([simulators.list({ kind: "person" }), simulatorSetup.read()])
      if ("refused" in listed) return undefined
      const here = listed.hosts.find((host) => host.kind === "local")
      if (!here) return undefined
      const xcode = setupStep(setup, "xcode")?.xcode?.version
      return { ios: here.platforms.ios, simulators: listed.simulators.filter((simulator) => simulator.hostId === here.id), ...(xcode && { xcode }) }
    }
    const brokers = async () => {
      const saved = await secrets.borrowing()
      return [workspaces.worktrees?.borrowing.borrowing, saved].filter((broker) => broker !== undefined)
    }
    const clis = new CliReadings({ installed: () => harnesses.updates.snapshot(), processes: providerHost.discovery })
    const advertiser = new Advertiser({
      probe: () => probeCapabilities(deviceProbe(simulatorFacts, () => clis.read())),
      lending: async () => {
        const [here, account] = await Promise.all([
          brokers().then((found) => Promise.all(found.map((broker) => broker.grants()))),
          late.cloud?.borrow?.grants().catch(() => null),
        ])
        return [...here.flat(), ...(account ?? [])]
      },
      devices: async () => {
        const [found, account] = await Promise.all([brokers(), late.cloud?.deviceId().catch(() => undefined)])
        return [...found.map((broker) => broker.device), ...(account ? [account] : [])]
      },
      room: () => {
        const capacity = finCapacity.reading()
        return { slots: { used: opened.agents?.workingHere() ?? 0, of: capacity.atOnce }, load: capacity.why }
      },
      sinks: [
        (advertisement) => late.cloud?.advertise?.(linkAdvertisement(advertisement, ownCapabilities())) ?? false,
        async ({ capabilities, slots }) => {
          await Promise.all((await brokers()).map((broker) => broker.advertise(capabilities, slots)))
        },
      ],
      log: (message, fields) => hostLog("borrowing", message, fields),
    })
    late.advertiser = advertiser
    jobs.every(localWords("advertise what this Mac can serve"), ADVERTISE_EVERY_MS / 12, () => advertiser.probe(), { firstAfterMs: 10_000 })
    // Its room moves only while agents work here (its Fins' places, and the capacity the room watch reads then): looked
    // at every 15 s then, and once as work starts or ends. An idle Mac's room stands still and says nothing.
    jobs.every(localWords("advertise this Mac's room"), 15_000, () => advertiser.roomChanged(), { needs: [atWork] })
    atWork.onChange(() => advertiser.roomChanged())
    jobs.every(localWords("advertise what this Mac can serve, hourly"), ADVERTISE_EVERY_MS / 4, () => advertiser.due())
  }
  // A message held until a time (a usage limit's reset) sends itself within a tick of it, across restarts.
  // Held messages' times: one timer, armed for the soonest (`LiveConversations.armWakes`), once the host has started.
  // What waited on the last host's own reading of a session is read again at once (`readAgainAfterRestart`).
  setTimeout(() => {
    live.armWakes()
    void live.readAgainAfterRestart()
  }, HELD_WAKES_AFTER_START_MS).unref()
  /** Filled once the handoffs exist: the cloud Thread each Thread at work keeps ready, which its move takes. */
  let readinessOnce: CloudReadiness | undefined
  // What the cloud's machines run, beside this Mac's builds of a Thread's harnesses as it moves: logged, never weighed.
  // Pinned builds are the same on the Mac and in the cloud only while both are on one Mako; the image follows main, so
  // a difference is said here by name rather than left to surface as a session that goes on from the transcript there.
  const harnessSkewLog = cloudConversations && new HarnessSkewLog({
    account: () => late.cloud,
    installed: (harness) => harnesses.updates.restoreRuntime(harness),
    skewed: (skew, cloud) => hostWarn("moves", "this Mako's harness builds aren't the ones the cloud's machines run: a session one side's build can't read goes on there from Mako's transcript", {
      image: cloud.image, revision: cloud.revision.slice(0, 12), skew: skewText(skew),
    }),
  })
  // A person's Mac moves its Threads to the cloud (`mako:thread-move`); a machine takes them (`mako:move-arrive`).
  // A Thread the account continued while this Mac was away: its changes leave the main checkout only if every file is as
  // the cloud has it; otherwise they stay, and its row says so (`CheckoutLeave`).
  const checkoutLeave = new CheckoutLeave(join(environment.dataRoot, "cloud", "leaving"), git, (message, facts) => hostLog("leaving", message, facts))
  void checkoutLeave.resume(undefined).catch((error: Error) => hostWarn("leaving", "a rewrite of the project folder cut short couldn't be settled", { error: error.message }))
  /** The conversations of these Sessions, as a window shows them. */
  const heldConversations = (sessions: readonly string[]) => sessions.flatMap((session) => {
    const id = SessionIdSchema.safeParse(session)
    const thread = id.success ? threads.store?.sessionPlacement(id.data)?.thread : undefined
    return (thread ? threads.store?.threadSessions(thread) ?? [] : []).filter((each) => each.session === session).flatMap((each) => each.journals)
  })
  const leaveProjectFolder = async (session: string, op: string) => {
    const id = SessionIdSchema.safeParse(session)
    const thread = id.success ? threads.store?.sessionPlacement(id.data)?.thread : undefined
    // With what the note this continue came from carried (by its op), and nothing a later note recorded.
    const acknowledged = thread && (await late.readiness?.acknowledged(thread, op))
    const attribution = late.attribution
    if (!thread || !acknowledged || !attribution) return
    const repositories = acknowledged.acknowledged.map((each) => ({ root: each.root, versions: each.versions ?? [] }))
    // Only if the cloud has all of it, by its word: its machine applied (`applied`) the first repository's very checkpoint
    // and every other repository's with a change of the Thread's, and the going-away note it came from (by its op, never a
    // later note's) carried each. A continue on a clone, a repository the note left out or acknowledged since, or an
    // account that doesn't say what it applied: taking them out here could lose them, so all of it stays.
    const state = await late.cloud?.continueState?.(session, op).catch(() => undefined)
    const why = cloudHasAll(acknowledged.acknowledged.map((each) => ({ root: each.root, sha256: each.checkpoint.sha256, changes: each.versions?.length ?? 0 })), acknowledged.noted, state?.applied)
    const fromOurs = why === undefined
    const left = fromOurs
      ? await checkoutLeave.leave(thread, repositories[0]!.root, repositories, {
        heard: () => attribution.heard(repositories.map((each) => each.root)),
        partition: (checkout, of) => attribution.partitionOffLoop(checkout, of),
        mako: (write) => attribution.mako(write),
      })
      : { kind: "stayed" as const, paths: repositories.flatMap((each) => each.versions.map((version) => version.path)).sort() }
    if (!fromOurs) hostLog("leaving", "a Thread the cloud took keeps its changes in the project folder: the cloud doesn't have all of them", { thread, op, why, applied: state?.applied?.length ?? "none" })
    // Nothing of the Thread's sits in the project folder unannounced: its row says what stayed, and the commits the cloud took.
    const unpushed = acknowledged.acknowledged.reduce((sum, each) => sum + each.unpushed, 0)
    if (left.kind === "stayed" || unpushed) {
      const paths = left.kind === "stayed" ? left.paths : []
      for (const conversation of threads.store?.threadSessions(thread).flatMap((each) => each.journals) ?? []) emit({ type: "checkout-stayed", conversation, paths, unpushed })
    }
  }
  /** The person's other devices, for a Thread's move to one: each call to that device's host over the account's link. */
  const devicesLink = placeLink(() => late.cloud)
  shell.stopping.signal.addEventListener("abort", () => devicesLink.close(), { once: true })
  // Another of the person's devices' harnesses, as the composer offers them for a new Thread started there.
  declareDeviceHarnessMethods(methods, (device, channel, args) => devicesLink.call({ kind: "device", device, name: device }, channel, args))
  const cloudMoves = cloudConversations && new CloudMoves({
    harnessCloud: {
      of: (harness) => harnessCloud(providerHost, harness),
      label: (harness) => harnessLabel(providerHost, harness),
      order: () => providerHost.harnesses.list().map((harness) => harness.provider),
    },
    fileHistory: () => late.fileHistory,
    awayHeld: (session) => late.awayNotes?.holds(session),
    joinedAway: (session, op) => void leaveProjectFolder(session, op).catch((error: Error) => hostWarn("leaving", "a Thread the cloud took couldn't leave the project folder; its changes stay", { session, error: error.message })),
    folder: join(environment.dataRoot, "cloud", "moves"),
    git,
    account: () => late.cloud,
    threads: () => threads.store ?? undefined,
    moves: live.moves,
    tree: (thread, planning) => late.conversations?.agents?.treePlace(thread, planning) ?? {},
    movableFins: (thread) => late.conversations?.agents?.movableFins(thread) ?? [],
    checkMovingFins: (parent, selected, device, following) => {
      const agents = late.conversations?.agents
      if (!agents) throw new Error("Reconnect this device to move the Fins.")
      agents.checkMovingFins(parent, selected, device, following)
    },
    prepareTree: async (thread, destination) => {
      const agents = late.conversations?.agents
      if (!agents) throw new Error("Reconnect this device to move the Thread with its Fins.")
      return agents.prepareTree(thread, destination)
    },
    resumeTree: (thread) => late.conversations?.agents?.resumeTree(thread),
    // A move waits a moment for the account to record the Fins its Thread just started elsewhere.
    treeSettled: async (thread) => late.conversations?.agents?.treeSettled(thread),
    // An Apex's Fins that report through the account go with it, once the cloud's machines take a tree (link 36).
    carriesTree: () => late.cloud?.carriesTree?.() === true,
    carriedTree: (thread) => redactHeld(late.conversations?.agents?.carriedTree(thread), variableValues.redaction()),
    session: (id) => live.session(id),
    checkout: (id) => workspaces.worktrees?.threadCheckout(id),
    // A Thread in the main checkout goes onto its own branch first, as the person's "Move to its own branch" does, its
    // companions following; its agent isn't told, since nothing starts a turn on the way to the cloud.
    ownBranch: async (id, options) => {
      const haste = options?.haste
      const movers = late.movers
      const worktreeMoves = movers?.worktreeMoves
      if (!movers || !worktreeMoves) throw new Error("Worktrees need the Thread store, which didn't open.")
      const { moved, following } = await movers.moves.moveNow(id, () => worktreeMoves.carry(id, { lead: true, tell: false, ...options?.asItself && { asItself: true }, ...haste && { haste } }), haste)
      await following
      return moved.session.id
    },
    // Where that branch's worktree would be now, made nothing of: a Thread at work there is kept ready at it.
    planned: async (id) => late.movers?.worktreeMoves?.planned(id),
    // What it carries besides its checkout: the paths outside it the journal ties to it, and its file history.
    outside: (thread) => late.attribution?.outside(thread).filter((entry) => entry.evidence === "strong").map(({ path, access, secret }) => ({ path, access, secret })) ?? [],
    history: (thread) => late.attribution?.threadHistory(thread),
    // Its plan and rules, and the profile of the Apex it is: on the machine it keeps and reads the same notes.
    // An Apex's notes are its agent's words: what it wrote of a held value goes as the value's name.
    notes: (thread) => redactHeld(late.conversations?.apexes?.carriedNotes(thread), variableValues.redaction()),
    ...(globalInstructions && { globalInstructions: () => globalInstructions.carried() }),
    archived: (conversationId) => late.archivedHere?.(conversationId) ?? false,
    repositoryOf: (cwd) => folderRepository(git, cwd),
    sendRecords: (link, paths) => catalog.sendRecords(link, paths),
    cloud: cloudConversations,
    // Another of the account's devices: its host through the account, and a conversation followed here as its own.
    devices: {
      recordsRoot: records,
      sign: async (device, call) => deviceTrust?.trust.callerAuth(device, call),
      call: (device, channel, args) => devicesLink.call({ kind: "device", device: device.id, name: device.name ?? device.id }, channel, deviceCallArgs(args)),
      adopt: (conversation) => cloudConversations.adoptAway(conversation),
    },
    remembered: (harness, nativeId) => threads.memory?.recall(harness, nativeId),
    live: {
      handOff: (conversationId) => live.handOff(conversationId),
      continueTurn: (conversationId, input) => void live.continueTurn(conversationId, input),
      waitingPrompts: (conversationId) => live.waitingPrompts(conversationId),
      carried: (conversationId, requestIds, to) => live.carried(conversationId, requestIds, to),
      leaveContinuations: (conversationId) => live.leaveContinuations(conversationId),
      waitsDeparting: (conversationId, since) => late.conversations?.agents?.waitsDeparting(conversationId, since) ?? [],
      waitsStayed: (conversationId, since) => late.conversations?.agents?.waitsStayed(conversationId, since),
      pinnedAccount: (conversationId, harness) => live.pinnedAccount(conversationId, harness, "move"),
    },
    step: (conversationId, move, step) => {
      // Every device's list says the move from its first step; its window and a device watching it hear each step.
      if (movesUnderWay.stepped(threads.store?.journalPlacement(conversationId)?.thread, move, step)) late.sessions?.showsChanged()
      emit({ type: "thread-move-step", conversationId, move, step })
    },
    // However it ended, a throw included: no list says a move that nothing here runs.
    ended: (move) => {
      if (movesUnderWay.ended(move)) late.sessions?.showsChanged()
      // A continue joined, or not: what its Sessions held goes on where they run now.
      live.moves.ownerChecked()
      live.workspaceSettled()
    },
    newCloudThread: () => `t-${randomBytes(8).toString("hex")}`,
    ready: { take: (thread, folder, repository) => readinessOnce?.take(thread, folder, repository) ?? Promise.resolve(undefined) },
    carried: async (folder, why, repository) => {
      await carriedFiles?.revision(folder, why, repository)
    },
    syncMcp: refreshMcp,
    ...harnessSkewLog && { skew: (moving: readonly string[]) => harnessSkewLog.note(moving) },
    nativeVersion: (harness) => harnesses.updates.restoreRuntime(harness).version,
    finEdge: (child) => threads.store?.edges().of(child),
    interchangeable: (harness) => harnesses.updates.restoreRuntime(harness).interchangeable,
  })
  late.cloudMoves = cloudMoves || undefined
  /** What this Mac last kept in the account of each Thread (`CloudCheckpoints`). */
  const checkpointsFile = join(environment.dataRoot, "cloud", "checkpoints.json")
  if (cloudMoves) {
    const unpark = () => void cloudMoves.unpark().catch((error: Error) => hostWarn("moves", "turns paused as this Mac went off couldn't go on yet", { error: error.message }))
    // Asking the account goes on only while Sessions are held from a going-away; on at the start until a look says.
    const awayHeld = shell.jobs.demand(localWords("Sessions held as this Mac went away"))
    awayHeld.set(true)
    late.awayNotes = new AwayNotes({
      file: join(environment.dataRoot, "cloud", "away.json"),
      owner: () => {
        const cloud = late.cloud
        return cloud?.owner && ((ask) => cloud.owner!(ask))
      },
      deviceId: async () => late.cloud?.deviceId(),
      join: (session, listed) => cloudMoves.joinContinue(session, listed),
      released: unpark,
      claimed: (session) => {
        const id = SessionIdSchema.safeParse(session)
        const execution = id.success ? threads.store?.execution(id.data) : undefined
        return execution?.state === "here" ? execution.generation : undefined
      },
      changed: (sessions) => {
        awayHeld.set(sessions.length > 0)
        emit({ type: "away-held", conversations: heldConversations(sessions) })
        late.cloud?.checkAccountWaiting?.()
      },
    })
    // Whatever stopped this Mac last (a crash, a dead battery included), the account may have continued any Thread it
    // kept a cloud checkpoint of: those Sessions run nothing here until it says whose they are.
    late.awayNotes.hold(keptSessions(checkpointsFile))
    late.cloud?.checkAccountWaiting?.()
    // Asked again while any waits and the account couldn't answer: on the account's next link too, through the owner check.
    shell.jobs.every(localWords("ask the account whose the Sessions held as this Mac went away are"), 30_000, async () => {
      // A going-away that didn't happen (this Mac still runs long after) is over: asking goes on.
      late.awayNotes?.lapse()
      if (late.awayNotes?.any() && !cloudConversations?.ownerCheck(false)) await late.awayNotes.ask()
      awayHeld.set(late.awayNotes?.any() === true)
    }, { needs: [awayHeld] })
  }
  void cloudMoves?.settle().catch((error: Error) => hostWarn("moves", "moves a stopped host left couldn't be settled", { error: error.message }))
  // The one owner of each cloud Thread's worktree here: the way back and the follow both write it through this.
  const cloudWorktrees = new CloudWorktrees(() => threads.store?.worktrees())
  // And brings them back (`mako:thread-return`): a machine sends them (`mako:move-depart`).
  const cloudReturns = cloudConversations && new CloudReturns({
    folder: join(environment.dataRoot, "cloud", "returns"),
    moves: join(environment.dataRoot, "cloud", "moves"),
    git,
    account: () => late.cloud,
    threads: () => threads.store ?? undefined,
    claim: (input) => live.moves.claim(input),
    receiveRecords: (link, sessions) => {
      const installed: Record<string, ReturnType<typeof installedReading>> = {}
      for (const { harness } of sessions) installed[harness] = installedReading(harnesses.updates.restoreRuntime(harness))
      return catalog.receiveRecords(link, sessions, installed, { keepOutdated: true })
    },
    stageRecords: (link, sessions) => catalog.stageRecords(link, sessions),
    ready: async (input) => {
      const worktrees = workspaces.worktrees
      if (!worktrees) throw new Error("Mako's worktrees didn't open, so a Thread can't come back into one.")
      await worktrees.readyForReturn(input)
    },
    cloud: cloudConversations,
    capture: async (conversationId, path, within) => void (await live.capture(conversationId, path, within)),
    step: (conversationId, move, step) => emit({ type: "thread-return-step", conversationId, move, step }),
    rememberMode: (harness, nativeId, modeId) => threads.memory?.remember(harness, nativeId, { modeId }),
    outside: join(environment.dataRoot, "cloud", "outside"),
    followed: {
      laid: async (cloudThread, path) => late.cloudFollow?.laid(cloudThread, path),
      forget: async (cloudThread) => late.cloudFollow?.forget(cloudThread),
    },
    carryHistory: async (history) => {
      const attribution = late.attribution
      if (!attribution) return false
      await attribution.carryThreadHistory(history)
      return true
    },
    carryTree: (thread, tree) => {
      late.conversations?.agents?.adoptTree(tree, thread)
      late.conversations?.agents?.resumeTree(thread)
    },
    carryNotes: (thread, notes) => late.conversations?.apexes?.adoptNotes(thread, notes),
    worktrees: cloudWorktrees,
    // A cloud Thread another device moved there, or one begun there, taken here as an arrival is
    // (docs/device-network.md): cloned through this device's one checkout finder, in a worktree made for it.
    ...config.machineAgentFd === undefined && !fixtureDesk && {
      take: {
        cloudThreadOf: (conversationId) => cloudConversations.cloudThreadOf({ conversationId }),
        rows: (cloudThread) => [...cloudConversations.listedRows()].filter((row) => row.runsOn.kind === "cloud" && row.runsOn.threadId === cloudThread),
        checkout: (remote) => {
          const checkouts = late.conversations?.checkouts
          if (!checkouts) throw new Error("This device's conversations haven't opened yet.")
          return checkouts.find(remote)
        },
        arrivalFolder: (repoRoot, name) => {
          const worktrees = workspaces.worktrees
          if (!worktrees) throw new Error("Worktrees need the Thread store, which didn't open.")
          return worktrees.arrivalFolder(repoRoot, name)
        },
        attachWorktree: (input, repositories) => {
          const store = threads.store
          if (!store) throw new Error("The Thread store closed.")
          store.attachWorktree(input, repositories)
        },
        arrived: (conversationIds) => cloudConversations.arrived(conversationIds),
        projectCheckout: (name, members) => {
          const checkouts = late.conversations?.checkouts
          if (!checkouts) throw new Error("This device's conversations haven't opened yet.")
          return checkouts.findProject(name, members)
        },
      },
    },
  })
  late.cloudReturns = cloudReturns
  /**
   * A cloud Thread going to another of the person's devices, which takes it (docs/device-network.md): that device's own
   * return, relayed through the account. Its answer is the return's, as that device ends it; one this device didn't
   * hear says so, and asking again joins the return there.
   */
  const returnOn = async (device: { device: string; name: string }, conversationId: string, move: string): Promise<ThreadReturnOutcome> => {
    try {
      const value = await devicesLink.call({ kind: "device", device: device.device, name: device.name }, "mako:thread-return", deviceCallArgs([conversationId, move]))
      const outcome = RelayedReturnSchema.safeParse(value)
      if (!outcome.success) return { kind: "unsettled", reason: `${device.name} answered in a way this device doesn't read. Update Mako on both, then ask again.`, waitsOn: "cloud" }
      // SAFETY: the schema checked the kind and what each kind must say; the rest (`landed`, `missing`) is the other host's
      // own `ThreadReturnOutcome`, passed on as it said it for the window to show.
      return outcome.data as ThreadReturnOutcome
    } catch (error) {
      return { kind: "unsettled", reason: `Mako couldn't hear ${device.name}: ${errorMessage({ error })}. Ask again to follow the move there.`, waitsOn: "cloud" }
    }
  }
  /** A device the person named for a return (`ThreadReturnOptions.to`): this one, another, or why none is. */
  const returnTarget = async (name: string): Promise<{ here: true } | { device: string; name: string } | { why: string }> => {
    const [devices, self] = await Promise.all([devicesLink.devices(), devicesLink.self()])
    if (!self) return { why: "This device isn't signed in to Mako, so it can't reach your other devices." }
    const named = deviceNamed(devices, self, name)
    if ("why" in named) return named
    return named.here ? { here: true } : { device: named.device.id, name: named.device.name }
  }
  // The worktree here of a Thread in the cloud follows it at each turn's end, until the person changes it here.
  late.cloudFollow = cloudConversations && new CloudFollow({
    folder: join(environment.dataRoot, "cloud", "follow"),
    moves: join(environment.dataRoot, "cloud", "moves"),
    git,
    readCheckpoint: async (cloudThread, sha256, file) => {
      const account = late.cloud
      if (!account) throw new Error(localWords("This Mac signed out of Mako Cloud."))
      await account.readCheckpoint(cloudThread, sha256, file)
    },
    callThread: (cloudThread, channel, args) => cloudConversations.callThread(cloudThread, channel, args),
    returning: (cloudThread) => late.cloudReturns?.returning(cloudThread) !== undefined,
    worktrees: cloudWorktrees,
    stopped: (cloudThread, state) => emit({ type: "thread-follow-stopped", conversations: cloudConversations.threadConversations(cloudThread).map((each) => each.conversationId), folders: state.edited?.folders ?? [], at: state.edited?.at ?? Date.now() }),
  })
  // Another device's Thread, read here from its copy while that device is off, continued in the cloud from this Mac.
  const cloudContinues = cloudConversations && new CloudContinues({
    account: () => late.cloud,
    listed: (conversationId) => cloudConversations.listedRow(conversationId),
    rows: () => cloudConversations.listedRows(),
    waiting: (session) => cloudConversations.listedWaiting(session),
    step: (conversationId, op, step) => emit({ type: "thread-continue-step", conversationId, op, step }),
  })
  // What an agent below full access asks the person, for every tool that acts for them.
  late.agentAsks = new AgentAskGate(live.asks)
  const agentAsks = late.agentAsks
  // An agent's request for variables: the person's card takes each value, and the agent hears only the names.
  // On a cloud machine the card writes to the account by the project's repository, and the account places the values here.
  const tellAgent = async (conversation: string, key: string, text: string) => {
    const agents = late.conversations?.agents
    if (!agents) throw new Error("This host's agents aren't open.")
    await agents.noteFromMako(conversation, namedUuid(key), text)
  }
  const variableAsks: VariableAsking | undefined = projectVariables
    ? new VariableAsks({
        variables: projectVariables,
        ask: (conversation, want, same) => agentAsks.ask(conversation, want, same),
        tell: tellAgent,
        // The values are in the account now: the harness starts again on them before the agent's next message.
        refresh: (conversation) => live.refreshEnvironment(conversation),
      })
    : config.machineAgentFd !== undefined && !fixtureDesk
      ? new MachineVariableAsks({
          ask: (conversation, want, same) => agentAsks.ask(conversation, want, same),
          tell: tellAgent,
          repositoryOf: async (folder) => (await folderRepository(git, folder)).url,
        })
      : undefined
  // The same three moves for an agent's `thread_move` and `mako thread move`: its own Thread, or the person's named one.
  // An agent's ask is answered on the path a harness's approval is, by whoever answers: one answer for each.
  live.asks.answering = async (conversation, ask, allow) => { await late.agentAsks?.answer(conversation, ask, allow) }
  late.threadMoves = new ThreadMoveTool({
    conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
    named: (ref) => (threads.store ? conversationNamed(threads.store, ref) : { conversation: ref }),
    place: (id) => {
      if (live.session(id) && !cloudConversations?.has(id)) return "here"
      const row = cloudConversations?.listedRow(id)
      return row ? (row.runsOn.kind === "cloud" ? "cloud" : "device") : cloudConversations?.has(id) ? "cloud" : undefined
    },
    tier: (id) => sessionAccessTier(live.session(id)),
    busy: (id) => {
      const snapshot = live.snapshot(id)
      return Boolean(snapshot && (snapshot.session.status === "starting" || snapshot.session.status === "running" || snapshot.requests.some((request) => request.status === "queued" || request.status === "dispatching")))
    },
    ownWorktree: (id) => workspaces.worktrees?.threadCheckout(id) !== undefined,
    machine: config.machineAgentFd !== undefined,
    apiRunRefusal: async (id, to) => {
      const bound = apiRunOfConversation(id)
      if (!bound) return undefined
      if (to === "cloud") return apiRunUnreachable(bound, { kind: "cloud" })
      const listed = await late.cloud?.devices?.().catch(() => undefined)
      const device = to === "here" ? listed?.devices.find((each) => each.id === listed.current) : listed?.devices.find((each) => each.id === to.device)
      const deviceId = to === "here" ? device?.id ?? "" : to.device
      return apiRunUnreachable(bound, { kind: "device", id: deviceId, name: device?.name ?? (to === "here" ? "this device" : to.name ?? to.device), ...(device?.apiRuns !== undefined && { apiRuns: device.apiRuns }) })
    },
    moves: () => cloudMoves && cloudReturns && cloudContinues ? {
      move: (id, move, handOff, to) => cloudMoves.move(id, move, handOff, to ? { to } : {}),
      refusal: (id) => cloudMoves.refusal(id),
      treeKeeps: (id) => cloudMoves.treeKeepsSettled(id),
      check: (id, to) => cloudMoves.check(id, to),
      bringBack: (id, move) => cloudReturns.bringBack(id, move),
      bringTo: (id, move, to) => returnOn(to, id, move),
      continue: (id, op) => cloudContinues.press(id, op),
    } : undefined,
    // A device the move names, among the account's (`deviceNamed`), as a Fin's place is found.
    device: async (name) => {
      const [devices, self] = await Promise.all([devicesLink.devices(), devicesLink.self()])
      if (!self) return { why: "This device isn't signed in to Mako, so it can't reach your other devices." }
      const named = deviceNamed(devices, self, name)
      if ("why" in named) return named
      return named.here ? { here: true as const } : { device: named.device.id, name: named.device.name }
    },
    gate: late.agentAsks,
  })
  // Rename, Archive and Restore for an agent's `thread` and `mako thread`, through the calls the app's menu makes.
  late.threadActs = new ThreadActTool({
    conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
    named: (ref) => (threads.store ? conversationNamed(threads.store, ref) : { conversation: ref }),
    threadOf: (id) => threads.store?.journalPlacement(id)?.thread,
    apexNamed: (ref) => late.conversations?.apexes?.named(ref),
    tier: (id) => sessionAccessTier(live.session(id)),
    invoke: async (channel, args) => z.json().optional().parse(decodeRuntimeValue(await methods.invoke(channel, args))),
    gate: late.agentAsks,
    pinApiRun: (id) => pinApiRun(id),
  })
  late.settingsTool = new SettingsTool({
    conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
    tier: (id) => sessionAccessTier(live.session(id)),
    // Most of Settings' changes answer nothing.
    invoke: async (channel, args) => z.json().optional().parse(decodeRuntimeValue(await methods.invoke(channel, args))),
    harnesses: () => providerHost.profiles.list().map((loader) => loader.provider),
    gate: late.agentAsks,
  })
  // An agent's `appearance_get` and `appearance_set`: the person's palette, through the preference Settings writes.
  late.appearanceTool = new AppearanceTool({
    conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
    titleOf: (id) => live.listedOne(id)?.threadTitle,
    invoke: async (channel, args) => HostAnswerSchema.parse(decodeRuntimeValue(await methods.invoke(channel, args))),
  })
  late.harnessTool = new HarnessTool({
    conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
    tier: (id) => sessionAccessTier(live.session(id)),
    invoke: async (channel, args) => z.json().optional().parse(decodeRuntimeValue(await methods.invoke(channel, args))),
    machine: config.machineAgentFd !== undefined,
    gate: late.agentAsks,
  })
  // Add a machine over SSH, from Settings › Devices or an agent's `machine` tool: from a person's Mac, never a cloud machine.
  if (config.machineAgentFd === undefined) {
    const approving = new Set<string>()
    late.machineSetups = new MachineSetups({
      buildRoot: () => hostBuildCheckout(environment.dataRoot),
      cloud: () => late.cloud?.gateway()?.origin,
      cacheRoot: machineSetupCache(environment.dataRoot),
      // The harnesses installed on this Mac, which a machine gets unless the person names others.
      harnesses: async () => {
        const updates = InstalledHarnessesSchema.catch({}).parse(decodeRuntimeValue(await methods.invoke("mako:harness-updates", [])))
        return Object.entries(updates).flatMap(([harness, info]) => (info.installed ? [harness] : []))
      },
      changed: (setup) => {
        emit({ type: "machine-setup", setup })
        // Its approval page opens once, where the person is; the code is on every surface that shows the setup.
        if (setup.state.step === "approve" && !setup.auto && !approving.has(setup.id) && machine.kind !== "absent") {
          approving.add(setup.id)
          void presentMachine(machine).openUrl(setup.state.page).catch(() => {})
        }
      },
      log: (message, fields) => hostLog("machine-setup", message, fields),
    })
    late.machineTool = new MachineTool({
      conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
      tier: (id) => sessionAccessTier(live.session(id)),
      setups: () => late.machineSetups,
      wake: () => late.deviceWake,
    })
  }
  // A Linux machine of the person's set up to take cloud Threads: each runs in a slot here (`DeviceSlots`), never on a
  // Mac or a cloud machine, and nowhere unless its setup turned it on.
  // On where Mako set the machine up (`MAKO_DEVICE_SLOTS=1`, written by its setup), and wherever its person turns it on.
  const slotsHostRoot = onLinux() && config.machineAgentFd === undefined ? hostBuildCheckout(environment.dataRoot) : undefined
  if (slotsHostRoot) {
    const slots = new DeviceSlots({ home: join(homedir(), ".mako-host"), hostRoot: slotsHostRoot, byDefault: process.env.MAKO_DEVICE_SLOTS === "1", log: (message, fields) => hostLog("device-slots", message, fields) })
    late.deviceSlots = slots
    void slots.load().then(() => slots.restore()).catch((error: Error) => hostWarn("device-slots", "the slots didn't start again", { error: error.message }))
    shell.stopping.register("device slots", () => slots.stop())
  }
  // Agents' config proposals of every kind but automations': one lifecycle's deps, one run of removals, one Inbox card.
  const proposalDeps: ConfigProposalsDeps = {
    asks: { raise: (conversation, want) => late.agentAsks!.ask(conversation, want, (open) => open.kind === "proposal" && want.kind === "proposal" && open.proposal === want.proposal).id, settle: (conversation, ask) => void live.asks.settle(conversation, ask) },
    tell: async (conversation, request, text) => {
      const agents = late.conversations?.agents
      if (!agents) throw new Error("This host's agents aren't open.")
      await agents.noteFromMako(conversation, request, text)
    },
    uuid: automationUuid,
    now: () => Date.now(),
  }
  const removals = new RemovalHold(() => Date.now())
  const proposalCards = new ProposalCards()
  // What the turn's sender and the Thread's stored words say of a change an agent would make at once.
  const proseGuard = new ProseGuard({
    requests: (id) => live.held(id)?.requests,
    active: (id) => live.activeRequest(id),
    // The runs at work in it and its newest: the turns an automation began, whose words are its prompt.
    automationRequests: (id) => new Set([...automationStore.runsOf(id), automationStore.runByConversation(id)].flatMap((run) => (run?.thread ? [run.thread.request] : []))),
    reads: (id) => late.conversations?.apexes?.proseOf(id) ?? { rules: [], memories: [] },
  })
  late.skillTool = new SkillTool({
    conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
    cwdOf: (id) => live.session(id)?.cwd,
    harnessOf: (id) => live.session(id)?.harness,
    titleOf: (id) => live.listedOne(id)?.threadTitle,
    threadFolder: async (id) => {
      const thread = threads.store?.journalPlacement(id)?.thread
      return thread ? workspaces.threadData?.ensure(thread) : undefined
    },
    discover: (cwd) => tools.skills.discover(cwd),
    agentsRoot: join(homedir(), ".agents", "skills"),
    backups: skillBackups(environment.dataRoot),
    addTools: () => preferences.value("agents.addTools") === true,
    spread: async () => followSkills?.(),
    changed: (conversation) => {
      tools.skillSnapshots.changed()
      void live.skillsChanged(conversation).catch((error: Error) => hostWarn("skills", "a running session didn't take a skill written for it; its next launch does", { conversation, error: error.message }))
    },
    store: new ProposalFile(join(environment.dataRoot, "proposals", "skill.json"), SkillProposalSchema),
    proposals: proposalDeps,
    removals,
    guard: proseGuard,
  })
  const skillTool = late.skillTool
  proposalCards.add("skill", { ready: () => skillTool.ready(), view: (proposal) => skillTool.view(proposal) })
  const mcpList = tools.mcpList
  if (mcpList) {
    const servers = new McpProposals({
      list: mcpList,
      store: new ProposalFile(join(environment.dataRoot, "proposals", "mcp.json"), McpProposalSchema),
      proposals: proposalDeps,
    })
    late.mcpProposals = servers
    proposalCards.add("mcp", { ready: () => servers.ready(), view: (proposal) => servers.view(proposal) })
    const threadData = () => {
      const data = workspaces.threadData
      if (!data) throw new Error("This host keeps no Thread data folders.")
      return data
    }
    const listSecrets = (fixtureDesk ? detachedSecrets() : secrets).secrets
    // Sign-ins to the servers that ask for one: only the person's button starts one, in their default browser.
    const oauth = new McpOAuth({
      secrets: listSecrets,
      openUrl: async (url) => {
        if (machine.kind === "absent") return hostLog("tools", "no browser here; an MCP server's sign-in page waits for whoever opens it", { reason: machine.reason })
        await presentMachine(machine).openUrl(url)
      },
      endpoint: () => late.mcpProxy?.endpoint(),
    })
    late.mcpOAuth = oauth
    mcpList.signOut = (key) => oauth.signOut(key)
    mcpList.signedIn = (key) => oauth.signedIn(key)
    late.threadServers = new ThreadServers((thread) => threadData().path(ThreadIdSchema.parse(thread)), listSecrets)
    late.threadServers.signOut = (key) => oauth.signOut(key)
    const mcpTool = new McpTool({
      conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
      cwdOf: (id) => live.session(id)?.cwd,
      titleOf: (id) => live.listedOne(id)?.threadTitle,
      harnessOf: (id) => live.session(id)?.harness,
      threadOf: (id) => threads.store?.journalPlacement(id)?.thread,
      threadFolder: async (id) => {
        const thread = threads.store?.journalPlacement(id)?.thread
        return thread ? workspaces.threadData?.ensure(thread) : undefined
      },
      threads: late.threadServers,
      list: mcpList,
      oauth,
      onMachine: config.machineAgentFd !== undefined,
      proposals: servers,
      discover: (cwd) => tools.mcp.discoverKept(cwd),
      addServers: () => preferences.value("agents.addServers") === true,
      removals,
      ask: (conversation, want, same) => late.agentAsks!.ask(conversation, want, same),
      tell: async (conversation, key, text) => {
        const agents = late.conversations?.agents
        if (!agents) throw new Error("This host's agents aren't open.")
        await agents.noteFromMako(conversation, automationUuid(key), text)
      },
      guard: (conversation, change) => proseGuard.check(conversation, change),
    })
    late.mcpTool = mcpTool
    servers.approved = (proposal, server) => {
      const cwd = proposal.cwd ?? live.session(proposal.by.conversation)?.cwd
      return cwd ? mcpTool.askValues(proposal.by.conversation, cwd, server) : Promise.resolve([])
    }
  }
  const ruleProposals = new RuleProposals({
    read: (layer, folder) => {
      const layers = late.conversations?.apexes?.personLayers(folder)
      return layer === "you" ? layers?.you ?? "" : layer === "you-folder" ? layers?.youFolder ?? "" : layers?.folder ?? ""
    },
    write: (layer, text, folder) => late.conversations?.apexes?.saveRule(layer, text, folder ? { folder } : {}) ?? { refused: "unavailable", why: "This host's Apexes aren't open." },
    editRules: () => preferences.value("agents.editRules") === true,
    titleOf: (id) => live.listedOne(id)?.threadTitle,
    harnessOf: (id) => live.session(id)?.harness,
    secret: (text) => CREDENTIAL_TEXT.test(text),
    store: new ProposalFile(join(environment.dataRoot, "proposals", "rule.json"), RuleProposalSchema),
    proposals: proposalDeps,
  })
  late.ruleProposals = ruleProposals
  proposalCards.add("rule", { ready: () => ruleProposals.ready(), view: (proposal) => ruleProposals.view(proposal) })
  const memoryMerges = new MemoryMerges({
    kept: () => late.conversations?.apexes?.keptMemories() ?? [],
    save: (input) => late.conversations?.apexes?.saveMemory(input) ?? { refused: "unavailable", why: "This host's Apexes aren't open." },
    titleOf: (id) => live.listedOne(id)?.threadTitle,
    harnessOf: (id) => live.session(id)?.harness,
    proposals: proposalDeps,
  }, join(environment.dataRoot, "proposals", "memory.json"))
  late.memoryMerges = memoryMerges
  proposalCards.add("memory", {
    ready: async () => (await memoryMerges.load()).ready(),
    view: async (proposal) => (await memoryMerges.load()).view(proposal),
    pending: () => memoryMerges.pending(),
  })
  const hookTool = new HookTool({
    conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
    cwdOf: (id) => live.session(id)?.cwd,
    harnessOf: (id) => live.session(id)?.harness,
    titleOf: (id) => live.listedOne(id)?.threadTitle,
    label: (harness) => harnesses.tools.label(harness),
    authoring: tools.authoring,
    editHooks: () => preferences.value("agents.editHooks") === true,
    guard: (conversation, change) => proseGuard.check(conversation, change),
    removals,
    store: new ProposalFile(join(environment.dataRoot, "proposals", "hook.json"), HookProposalSchema),
    proposals: proposalDeps,
  })
  late.hookTool = hookTool
  proposalCards.add("hook", { ready: () => hookTool.ready(), view: (proposal) => hookTool.view(proposal) })
  late.proposalCards = proposalCards
  shell.jobs.every("expire agents' config proposals", 60_000, async () => proposalCards.expire(Date.now()))
  late.automationTool = new AutomationTool({
    conversationOf: (session) => threads.store?.conversationsOf(session).at(-1),
    tier: (id) => sessionAccessTier(live.session(id)),
    folderOf: (id) => live.session(id)?.cwd,
    titleOf: (id) => live.listedOne(id)?.threadTitle,
    harnessOf: (id) => live.session(id)?.harness,
    frontFolder: () => workspaceClients.everyTab()[0]?.workspace,
    automations: () => late.automations,
    gate: late.agentAsks,
    apexOf: (id) => {
      const thread = threads.store?.journalPlacement(id)?.thread
      return thread ? late.conversations?.apexes?.list().find((apex) => apex.thread === thread) : undefined
    },
    guard: proseGuard,
  })
  // A proposal the person declines from its card is recorded as declined, and its agent hears so.
  late.agentAsks.declined = async (id, want, ask) => {
    if (want.kind === "variables") await (want.server ? late.mcpTool?.declined(id, want, ask) : variableAsks?.declined(id, want, ask))
    if (want.kind !== "proposal") return
    if (want.of === "automation") await late.automations?.decide(want.proposal, false, "ask")
    else await proposalCards.decide(want.of, want.proposal, false, "ask")
  }
  late.agentAsks.runs = {
    automation: (id, want, ask) => late.automationTool?.allowed(id, want, ask),
    harness: async (_id, want) => late.harnessTool?.allowed(want.action, want.harness),
    setting: async (_id, want) => void (await late.settingsTool?.run(want.setting)),
    move: (id, want) => late.threadMoves?.allowed(id, want),
    back: (id) => late.threadMoves?.allowedBack(id),
    rename: async (id, want) => void (await late.threadActs?.run(id, want)),
    archive: async (id, want) => void (await late.threadActs?.run(id, want)),
    restore: async (id, want) => void (await late.threadActs?.run(id, want)),
    file: async (id, want) => void (await late.threadActs?.run(id, want)),
    unfile: async (id, want) => void (await late.threadActs?.run(id, want)),
    variables: async (id, want, ask) => {
      // A server's values, kept for it alone: the card wrote them through `mako:mcp-secret-provide`.
      if (want.server) {
        if (!late.mcpTool) throw new Error("This host keeps no MCP servers of its own.")
        return late.mcpTool.provided(id, want, ask)
      }
      if (!variableAsks) throw new Error("This Mako keeps no project variables.")
      await variableAsks.provided(id, want, ask)
    },
  }
  // And archives them, from here, whichever device they came from: the cloud ends them and keeps what they ran.
  const cloudArchives = cloudConversations && new CloudArchives({
    folder: join(environment.dataRoot, "cloud", "archives"),
    account: () => late.cloud,
    cloud: cloudConversations,
    step: (step) => emit({ type: "cloud-archive-step", step }),
  })
  void cloudArchives?.settle().catch((error: Error) => hostWarn("archives", "archives a stopped host left couldn't be settled", { error: error.message }))
  void cloudReturns?.settle().catch((error: Error) => hostWarn("returns", "returns a stopped host left couldn't be settled", { error: error.message }))
  // Agents at work go to the cloud when the person quits and asks, and as this Mac sleeps when they let it.
  const handOffUnavailable = async (): Promise<string | undefined> => {
    const blocked = late.cloud ? await (late.cloud.cloudBlocked?.() ?? late.cloud.id().then((id) => (id ? undefined : "signed-out" as const))).catch(() => "signed-out" as const) : "signed-out"
    if (blocked === "signed-out") return "Sign in to Mako Cloud to hand agents to the cloud."
    if (blocked === "no-cloud") return "Your Mako account doesn't have the cloud yet."
    return undefined
  }
  // Who works here, kept as each conversation changes: a flush counts its own conversation, never all of them.
  const working = new WorkingSet({
    live,
    get threads() { return threads.store ?? undefined },
    cloud: (id) => cloudConversations?.has(id) ?? false,
  })
  late.working = working
  // Never the journal's full settle (rescans held the loop for seconds, #583), nor a partition on this thread.
  const readinessLedger = (): ReadinessLedger | undefined => {
    const attribution = late.attribution
    return attribution && {
      heard: (checkouts) => attribution.heard(checkouts),
      settled: (checkouts) => attribution.heard(checkouts ?? []).then(() => undefined),
      track: (checkout) => attribution.track(checkout),
      head: (repository) => attribution.head(repository),
      partition: (checkout, thread) => attribution.partitionOffLoop(checkout, thread),
      fingerprint: (checkout, thread) => attribution.checkpointFingerprint(checkout, thread),
    }
  }
  const cloudHandOffs = cloudMoves && new CloudHandOffs({
    file: join(environment.dataRoot, "cloud", "handoff.json"),
    working: () => working.threads(),
    moves: cloudMoves,
    unavailable: handOffUnavailable,
    // A sleep or a shutdown: each Thread paused and parked here, its last changes sent, and the account told this Mac
    // went away, so it may continue them while the Mac is quiet. The quit sheet still moves them.
    goingAway: {
      flush: async (working, by) => late.readiness?.flush(working, by),
      checkpoint: async (thread) => late.readiness?.noteCheckpoint(thread),
      others: async (thread) => (await late.readiness?.noteOthers(thread)) ?? [],
      project: async (thread) => late.readiness?.noteProject(thread),
      projectFrom: async (thread) => late.readiness?.noteProjectFrom(thread),
      going: () => late.awayNotes?.going(),
      answered: () => late.awayNotes?.answered(),
      noted: async (sent) => late.readiness?.noted(sent),
      refused: async (note, threads) => late.readiness?.refused(note, threads),
      quiet: async (note, record) => {
        if (!late.cloud?.quiet) throw new Error(localWords("This Mac isn't signed in to Mako Cloud."))
        return late.cloud.quiet(note, record)
      },
      accepted: async (note, sessions) => late.awayNotes?.noted(note, sessions),
      goneQuiet: (why) => late.cloud?.leaving?.(why),
      // The account takes a note only for Sessions it lists as this Mac's and idle: read here until the paused turns are.
      rows: async () => {
        const cloud = late.cloud
        const [device, listed] = await Promise.all([cloud?.deviceId(), cloud?.sessionListings?.()])
        if (!device || !listed) throw new Error(localWords("This Mac's rows can't be read from the account now."))
        return new Map(listed.sessions.filter((row) => row.runsOn.kind === "device" && row.runsOn.deviceId === device).map((row) => [row.session, row.state]))
      },
    },
    changed: (settings) => {
      emit({ type: "handoff-settings", settings })
      void sleepHandOff?.refresh()
    },
    account: () => {
      const cloud = late.cloud
      const { checkpointPolicy, autoContinue, setAutoContinue } = cloud ?? {}
      return checkpointPolicy && autoContinue && setAutoContinue ? { checkpointPolicy, autoContinue, setAutoContinue } : undefined
    },
    checkpoints: () => {
      const checkpoints = late.checkpoints
      return checkpoints ? checkpoints.anyKept().then((anyKept) => ({ anyKept, held: checkpoints.held() })) : undefined
    },
  })
  const sleepHandOff = cloudHandOffs && onMac() ? new SleepHandOff({
    helper: () => sleepWatchHelper(environment),
    enabled: async () => (await cloudHandOffs.onSleep()) && !(await handOffUnavailable()),
    handOff: async (handOff, releaseBy) => void (await cloudHandOffs.handOff(handOff, "sleep", releaseBy)),
    woke: () => wake.notify("resume"),
  }) : undefined
  // Threads at work kept ready to move while handing off on sleep is on: a move then sends only the last seconds.
  if (cloudHandOffs && cloudMoves) {
    const readiness = new CloudReadiness({
      file: join(environment.dataRoot, "cloud", "ready.json"),
      git,
      scratch: join(environment.dataRoot, "cloud", "ready"),
      account: () => late.cloud,
      enabled: async () => (await cloudHandOffs.onSleep()) && !(await handOffUnavailable()),
      working: () => working.threads(),
      workingOf: (conversationId) => working.of(conversationId),
      revision: (conversationId) => live.held(conversationId)?.revision,
      places: () => threads.store?.worktreesRevision(),
      leaving: (thread) => cloudMoves.leaving(thread),
      plan: (conversationId) => cloudMoves.readyPlan(conversationId),
      sendRecords: (link, paths) => catalog.sendRecords(link, paths),
      newCloudThread: () => `t-${randomBytes(8).toString("hex")}`,
      ledger: readinessLedger,
    })
    readinessOnce = readiness
    late.readiness = readiness
    shell.jobs.every("keep Threads at work ready to move", READY_EVERY_MS, () => readiness.refresh(), { needs: [atWork] })
  }
  // A cloud checkpoint of every Thread with unpushed work, idle ones included, so Continue in the cloud goes on from it
  // while this Mac is off: the person's choice, else the account's default.
  if (cloudHandOffs && cloudMoves) {
    let power: { reading: Promise<PowerReading>; at: number } | undefined
    let network: { reading: Promise<NetworkCost | undefined>; at: number } | undefined
    const checkpoints = new CloudCheckpoints({
      file: checkpointsFile,
      git,
      scratch: join(environment.dataRoot, "cloud", "checkpoints"),
      account: () => checkpointAccount(late.cloud),
      off: () => cloudHandOffs.checkpointsOffBecause(),
      // The list the account's report keeps (`inventory`), not one made again for each checkpoint.
      threads: () => checkpointThreads(sessions.inventory() ?? [], (conversation) => live.activeRequest(conversation)),
      threadOf: (conversation) => threads.store?.journalPlacement(conversation)?.thread,
      plan: (conversation) => cloudMoves.readyPlan(conversation),
      ledger: readinessLedger,
      optedOut: (folder) => cloudHandOffs.checkpointsOff(folder),
      // Read at most once a minute: each reading runs `pmset` twice.
      power: () => {
        if (!power || Date.now() - power.at > 60_000) power = { reading: readPower(), at: Date.now() }
        return power.reading
      },
      // Read at most once a minute too, through the sleep watch helper (`NWPathMonitor`).
      network: () => {
        if (!network || Date.now() - network.at > 60_000) network = { reading: onMac() ? sleepWatchHelper(environment).then(readNetworkCost) : Promise.resolve(undefined), at: Date.now() }
        return network.reading
      },
      // The first one kept, or a Thread held for a secret in its unpushed commits or let go: windows hear it.
      changed: () => void cloudHandOffs.checkpointsChanged(),
    })
    late.checkpoints = checkpoints
    shell.jobs.every("keep cloud checkpoints of Threads changed outside a turn", SWEEP_EVERY_MS, () => checkpoints.sweep())
  }
  // This Mac kept awake while its agents work: a turn or a subagent, never a wait on the person, a Fin that sits open, or
  // a process a turn left running (a dev server can run all week; `providerWorks`).
  const keepAwake = cloudConversations && (onMac() || onWindows()) ? new KeepAwake({
    file: join(environment.dataRoot, "keep-awake.json"),
    helper: () => (onWindows() ? windowsKeepAwakeHelper(environment) : sleepWatchHelper(environment)),
    working: () => working.threads(true).length,
    serving: () => lent.count(),
    changed: (state) => emit({ type: "keep-awake", state }),
  }) : undefined
  late.keepAwake = keepAwake
  // Waking the account's devices from this one, and this one from them (`usage/device-wake.ts`): a person's own Mac or
  // machine says how it's woken and sends the packets; a fixture desk and a cloud machine do neither.
  const deviceWake = config.machineAgentFd === undefined && !fixtureDesk ? new DeviceWake({
    account: () => late.cloud,
    callDevice: (device, channel, args) => devicesLink.call({ kind: "device", device, name: device }, channel, args),
    ...(wakePortsOf(process.env) && { ports: wakePortsOf(process.env)! }),
    ...(keepAwake && process.env.MAKO_SCREENLESS !== "1" && { holdFor: (ms: number) => keepAwake.holdFor(ms) }),
    ...(systemTurnOn() && { turnOn: systemTurnOn()! }),
    ...(systemStirUp() && { stirUp: systemStirUp()! }),
  }) : undefined
  late.deviceWake = deviceWake
  declareDeviceWakeMethods(methods, deviceWake)
  if (deviceWake) shell.jobs.every(localWords("tell the account how this device is woken"), WAKE_FACTS_EVERY_MS, () => deviceWake.report().catch((error: Error) => hostWarn("wake", "the account wasn't told how this device is woken", { error: error.message })), { firstAfterMs: 20_000 })
  // Who works, counted once a burst: as a batch says it may have changed, a lease starts or ends, and at the minute's
  // recount while any works, which catches what no batch says (a conversation closed, or gone to the cloud).
  let recountQueued = false
  let recountAll = false
  // `all` reads every conversation again: at the start, at the minute's recount, and when what changed names none.
  const recountWork = (all = false) => {
    if (all) working.recount()
    atWork.set(working.threads().length + lent.count() > 0)
  }
  late.recountWork = (all = false) => {
    recountAll ||= all
    if (recountQueued) return
    recountQueued = true
    setImmediate(() => {
      recountQueued = false
      const every = recountAll
      recountAll = false
      recountWork(every)
    })
  }
  recountWork(true)
  if (keepAwake) {
    void keepAwake.refresh()
    // While agents work, a helper that failed is tried again within a minute; with none, nothing is held to keep.
    shell.jobs.every(localWords("keep this Mac awake while agents work"), 60_000, () => {
      recountWork(true)
      return keepAwake.refresh()
    }, { needs: [atWork] })
  }
  // The person's choice and their sign-in can change it; a minute is soon enough to start or stop listening, and only
  // while agents work is there anything to hand off. Work starting looks at once.
  if (sleepHandOff) {
    void sleepHandOff.refresh()
    shell.jobs.every("watch whether to hand off on sleep", 60_000, () => sleepHandOff.refresh(), { needs: [atWork] })
    atWork.onChange((on) => {
      if (on) void sleepHandOff.refresh()
    })
  }
  // Automations (`workspaces/automations.ts`): every open project's, and every one with an automation on, on one job.
  const automationsFolder = join(environment.dataRoot, "automations")
  const pullRequiredChecks = new RequiredChecks()
  const automationStore = new AutomationStore(automationsFolder)
  // Linked to the person's Mako account (`AutomationCloud`): only a person's own Mac registers, never a cloud machine's
  // host or the fixture desk, and only while the account's link is heard, so a Mac signed out or offline asks nothing.
  let automationCloud: AutomationCloud | undefined
  let automationThreads: { close(): void } | undefined
  // The person's own automations, the shipped defaults among them: only on their own device, never a cloud machine's host
  // or the fixture desk. Their runs and gates work in a Chats folder of their own.
  const userAutomations = config.machineAgentFd === undefined && !fixtureDesk ? new UserAutomations(automationsFolder, { timezone: () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" }) : undefined
  const automationFolder = (project: string) => (isUserAutomations(project) ? join(chatsRoot(), "Automations") : project)
  const workspaceAutomations = new Automations({
    store: automationStore,
    ...(userAutomations && { user: userAutomations }),
    usageOf: (conversation, request) => automationUsageOf(live.held(conversation)?.requests ?? [], request),
    archive: async (conversation) => {
      await methods.invoke("mako:thread-archive", [{ id: randomUUID(), target: { kind: "live", id: conversation }, archived: true }])
    },
    fold: async (conversation, since, request) => live.foldQuiet(conversation, since, request),
    claims: () => automationCloud?.claims,
    // The name `device:<name>` matches: the one this device has in the account, else this Mac's own.
    deviceName: async () => (await late.cloud?.deviceName?.().catch(() => undefined)) ?? (await describeThisDevice(environment.version)).name,
    changed: (project) => void automationCloud?.sync(project),
    hooks: () => automationCloud,
    switches: () => automationCloud,
    forward: () => automationCloud?.forward,
    cloudStart: (launch) => startCloudRun(launch),
    // A cloud machine's host: what its agents propose is applied on the person's Mac, which reads it from here.
    relaysProposals: config.machineAgentFd !== undefined,
    scheduler: { start: (due) => shell.jobs.every("automations due", AUTOMATIONS_TICK_MS, () => due(Date.now()), { firstAfterMs: 10_000 }) },
    emit,
    openProjects: () => [...new Set(workspaceClients.everyTab().map((tab) => tab.workspace))],
    legacyLaunches: join(environment.dataRoot, "automation-launches"),
    startThread: (launch) => startAutomationThread(launch),
    externalTurn: (owner, key) => late.conversations?.automationRoutes?.externalTurn(owner, key),
    threadOf: (conversation, request, exact) => automationThreadOf(conversation, request, exact),
    stopThread: async (conversation, request) => {
      if (!request) return live.cancel(conversation)
      const target = live.held(conversation)?.requests.find(each => each.id === request)
      if (target?.status === "queued" || target?.status === "held") {
        live.editQueued(conversation, { requestId: request, expectedText: target.text, change: { kind: "remove" } })
        return
      }
      await live.cancelCurrent(conversation, request)
    },
    runGate: async (project, command, timeoutMs) => {
      // A shipped default's gate is a read this host answers itself, the same read `mako diagnostics` makes, so it
      // never depends on the command being on the login shell's PATH.
      if (isUserAutomations(project) && SHIPPED_GATES.some((gate) => gate === command.trim())) {
        try {
          const now = Date.now()
          // Each Thread a gate names carries its ref, the way thread_history reads one, so the run is granted exactly those.
          const summaries = live.summaries()
          const refOf = (conversation: string) => {
            const session = summaries.find((summary) => summary.session.id === conversation)?.session
            return session?.nativeId ? threadToken(session.harness, session.nativeId).slice(1) : undefined
          }
          if (command.includes("loose-ends")) {
            // GitHub is read for what waits on the Threads' own pull requests, within its day's budget and conditionally.
            const ownPulls = workspaces.worktrees ? new Set(workspaces.worktrees.pullsHeld().map((each) => each.worktree)) : undefined
            const { reading, printed } = await readLooseEndsGate({ userRoot: environment.userRoot, dataRoot: environment.dataRoot, now, ...(ownPulls && { ownPulls }) }, refOf)
            // What it asked GitHub, as counts only: a budget can be read from the log.
            if (reading.github) hostLog("automations", "loose ends read GitHub", reading.github)
            return { exit: reading.items.length ? 0 : 1, stdout: JSON.stringify(printed), stderr: "" }
          }
          if (command.includes("memories")) {
            const root = rulesRoot()
            const reading = await readMemoryTidy(root)
            if (root !== rulesRoot()) return { exit: 1, stdout: "", stderr: "" }
            return { exit: reading.groups.length ? 0 : 1, stdout: JSON.stringify(reading), stderr: "" }
          }
          const reading = await readFriction(environment.dataRoot, now - 7 * 24 * 3_600_000, now)
          for (const thread of reading.threads) {
            const ref = refOf(thread.conversation)
            if (ref) thread.ref = ref
          }
          return { exit: reading.enough ? 0 : 1, stdout: JSON.stringify(reading), stderr: "" }
        } catch (error) {
          return { error: error instanceof Error ? error.message : String(error) }
        }
      }
      if (isUserAutomations(project)) {
        project = automationFolder(project)
        await mkdir(project, { recursive: true })
      }
      try {
        // The person's terminal shell (their login shell; on Windows pwsh, Windows PowerShell or cmd.exe), its command run as written.
        const shell = terminalShell()
        const cmd = onWindows() && /cmd\.exe$/i.test(shell.file)
        const words = !onWindows() ? ["-lc", command] : cmd ? ["/d", "/s", "/c", `"${command}"`] : ["-NoLogo", "-NoProfile", "-Command", command]
        const { stdout, stderr } = await hostCommand(shell.file, words, { cwd: project, timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsVerbatimArguments: cmd })
        return { exit: 0, stdout, stderr }
      } catch (error) {
        const exited = CommandExitSchema.safeParse(error).data
        if (exited) return { exit: exited.code, stdout: exited.stdout, stderr: exited.stderr }
        return { error: CommandKilledSchema.safeParse(error).success ? `it ran past ${Math.round(timeoutMs / 1000)} seconds` : error instanceof Error ? error.message : String(error) }
      }
    },
    head: async (project) => {
      const read = await hostCommand("git", ["log", "-1", "--format=%H%x00%s"], { cwd: project, timeout: 10_000 }).catch(() => undefined)
      const [head, subject] = read?.stdout.trim().split("\0") ?? []
      if (!head) return undefined
      const branch = await hostCommand("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd: project, timeout: 10_000 }).then((each) => each.stdout.trim(), () => undefined)
      return { head, ...(branch && { branch }), ...(subject && { subject }) }
    },
    runWhen: { judge: (input) => late.runWhen ? late.runWhen.judge(input) : Promise.resolve({ unavailable: "This host has no utility model." }) },
    tell: async (conversation, request, text) => {
      const agents = late.conversations?.agents
      if (!agents) throw new Error("This host's agents aren't open.")
      await agents.noteFromMako(conversation, request, text)
    },
    asks: {
      raise: (conversation, want) => {
        const gate = late.agentAsks
        if (!gate) throw new Error("This host can't ask the person yet.")
        return gate.ask(conversation, want, (open) => open.kind === "proposal" && want.kind === "proposal" && open.proposal === want.proposal).id
      },
      settle: (conversation, ask) => void live.asks.settle(conversation, ask),
    },
    draftSource: (conversationId) => {
      const session = live.session(conversationId)
      const first = live.held(conversationId)?.requests.find((request) => !request.actor || request.actor.kind === "person")
      if (!session?.cwd || !first?.text.trim()) return undefined
      const tier = sessionAccessTier(session)
      const model = session.settings?.model
      return {
        cwd: session.cwd,
        prompt: first.text,
        ...(session.harness && { harness: session.harness }),
        ...(model && { model }),
        ...(tier && tier !== "deny" && { access: tier }),
        ...(live.listedOne(conversationId)?.threadTitle && { title: live.listedOne(conversationId)!.threadTitle! }),
      }
    },
  })
  const standingJournal = (id: string, automation: string) => {
    const placed = threads.store?.journalPlacement(id)
    const session = live.session(id)
    if (!placed && !session && !cloudConversations?.has(id)) return undefined
    const execution = placed && threads.store?.execution(placed.session)
    if (!placed || !session || execution?.state !== "here") return "unavailable" as const
    return {
      ...placed, generation: execution.generation, harness: session.harness, mode: session.currentMode, model: session.settings?.model,
      received(request: string, occurrence: string) {
        const snapshot = live.held(id) ?? live.snapshot(id)
        return !!snapshot && (snapshot.requests.some(each => each.id === request) ||
          !!snapshot.goal?.objective.includes(` (${automation}), run ${occurrence}, on `))
      },
    }
  }
  /** How a run's Thread stands: here from its requests, in the cloud from its listing's attention. */
  const automationThreadOf = (conversation: string, request: string, exact = false): AutomationThreadReading => {
    const standing = automationStore.standingRun(conversation, request)
    if (standing) {
      const journal = standingJournal(conversation, standing.run.automation)
      const witness = standing.witness
      if (!journal || journal === "unavailable" || !witness || (witness.thread && witness.thread !== journal.thread) ||
          (witness.session ? witness.session !== journal.session : journal.generation !== 1) ||
          !journal.received(request, standing.run.occurrence)) return { state: "unknown" }
    }
    const held = live.held(conversation)
    if (!held) {
      if (exact || standing) return { state: "unknown" }
      const listed = cloudConversations?.summaries().find((summary) => summary.session.id === conversation)
      if (!listed) return { state: "unknown" }
      if (listed.session.status === "running" || listed.session.status === "starting") return { state: "working" }
      if (listed.attention?.kind === "failed") return { state: "ended", status: "failed", summary: "Its Thread failed in the cloud." }
      if (listed.attention?.kind === "finished") return { state: "ended", status: "done", summary: "Its Thread finished in the cloud; its last reply is there." }
      return { state: "working" }
    }
    // A proposal it filed waits on the person alone and doesn't hold its agent (`AgentAskWant`'s proposal): its run ends
    // with its turn, and the proposal waits in the Inbox. A run that filed one was otherwise held until its timeout.
    const asked = live.pendingAsk(conversation)
    if (live.atWork(conversation) || (asked && !asked.review)) return { state: "working" }
    const requests = held.requests
    const at = requests.findIndex((each) => each.id === request)
    // A goal's start sends no message of its own: its newest is the run's.
    if (exact && at < 0) return { state: "unknown" }
    const own = at >= 0 ? requests[at] : requests.at(-1)
    if (!own) return { state: "working" }
    const later = requests.slice((at >= 0 ? at : requests.length - 1) + 1)
    if (!exact && later.some((each) => each.status === "queued" || each.status === "dispatching" || each.status === "held")) return { state: "working" }
    const last = exact ? own : later.at(-1) ?? own
    if (exact && last.status === "uncertain") return { state: "unknown" }
    const reply = live.turnReply(conversation, last.id)?.text.trim() ?? ""
    switch (last.status) {
      case "completed": {
        // A turn that ended on its Fins or a wait paused the run: the turn they wake carries it on, and ends it.
        const on = late.conversations?.agents?.waitingOn(conversation)
        if (on) return { state: "waiting", on }
        return { state: "ended", status: /\?\s*$/.test(reply) ? "needs-input" : "done", summary: reply || "Its Thread finished without a reply." }
      }
      case "failed":
      case "canceled":
      case "interrupted":
      case "uncertain":
        return { state: "ended", status: "failed", ...(last.status === "canceled" && { cancelled: true }), summary: last.error ?? (reply || `Its turn ended ${last.status}.`) }
      default:
        return { state: "working" }
    }
  }
  /** What the start of an automation's run reads of this host (`planAutomationStart`). */
  const automationStartPorts: AutomationStartPorts = {
    harnesses: () => {
      const drivers = new Set(providerHost.liveDrivers.list().map((driver) => driver.provider))
      return harnessOrder(SavedOrderSchema.parse(preferences.value("harnessOrder")), providerHost.profiles.list().map((loader) => loader.provider)).filter((each) => drivers.has(each))
    },
    modes: (harness) => providerHost.liveDrivers.get(harness)?.modes,
    profile: (harness, cwd) => harnesses.profiles.forSend(harness, cwd),
    reading: () => finDefaults.reading(),
    label: (harness) => harnessLabel(providerHost, harness),
  }
  /** A run's Thread, started as `agents_start` starts a Fin's, but at the top: no Apex, the person's own. */
  const startAutomationThread = async (launch: AutomationLaunch): ReturnType<AutomationsDeps["startThread"]> => {
    if (fixtureDesk) throw new AutomationNotStartedError("The fixture desk runs no automations.")
    const { definition } = launch
    // The person's own automations work in their Chats folder: made the first time one runs. A run for a pull request
    // works in its checkout: its worktree as it is, or a new one on its branch.
    const checkout = launch.run.checkout
    const project = checkout?.folder ?? automationFolder(launch.project)
    if (!checkout && project !== launch.project) await mkdir(project, { recursive: true })
    const { start } = definition
    // Run by a public API run's agent: a Thread of its own, here, bound to the run's key before its harness runs, and only
    // where the key allows. A standing Thread or an Apex it's routed to is the person's own, which no key binds.
    const cause = launch.run.cause
    const bound = cause.kind === "agent" ? apiRunOfConversation(cause.conversation) : undefined
    if (bound) {
      if (launch.standing) throw new AutomationNotStartedError(`It runs in its standing Thread, which is the person's own; an API run (key "${bound.name}") runs only automations that start a Thread of their own.`)
      if (start.place === "cloud") throw new AutomationNotStartedError(`Its place is the cloud, where an automation's Thread can't keep an API run's limits yet (key "${bound.name}"). Run it from the person's Mako, or set its place to here.`)
      const listed = await late.cloud?.devices?.().catch(() => undefined)
      const own = listed?.devices.find((each) => each.id === listed.current)
      const why = config.machineAgentFd === undefined ? apiRunUnreachable(bound, { kind: "device", id: own?.id ?? "", name: own?.name ?? "this device", ...(own?.apiRuns !== undefined && { apiRuns: own.apiRuns }) }) : apiRunUnreachable(bound, { kind: "cloud" })
      if (why) throw new AutomationNotStartedError(why)
    }
    // Its `to` first: an Apex here that takes it, by its definition or the router's word, or a Thread of its own.
    const routed = bound ? undefined : await late.conversations?.automationRoutes?.route({ project: launch.project, definition, run: launch.run, conversationId: launch.conversationId, requestId: launch.requestId, text: launch.text, ...(launch.branch && { branch: launch.branch }) })
    if (routed?.kind === "apex") return { conversation: routed.conversation, to: routed.to }
    if (launch.run.external) throw new AutomationNotStartedError("The approved Apex could not take this request here.")
    const to = routed?.to
    const planned = await planAutomationStart(automationStartPorts, {
      cwd: project,
      start,
      title: `${definition.name} · ${launch.run.occurrence}`,
      conversationId: launch.conversationId,
      requestId: launch.requestId,
      text: launch.text,
      ...(definition.limits.tokenBudget && { tokenBudget: definition.limits.tokenBudget }),
      ...(launch.grants?.length && { grants: launch.grants }),
    })
    const target = launch.standing ? await reserveStanding(automationStore, launch.run, planned, id => standingJournal(id, definition.id)) : undefined
    target?.check()
    const conversationId = target?.conversationId ?? launch.conversationId
    if (target?.submit) {
      live.submit(conversationId, launch.requestId, launch.text, [], undefined, undefined, undefined, undefined, launch.grants?.length ? { grants: launch.grants } : {})
      return { conversation: conversationId, ...(to && { to }) }
    }
    const workspace = checkout ? (checkout.worktree ? { branch: checkout.branch } : undefined) : start.workspace
    const branch = launch.branch
    const options: LiveStartOptions = {
      ...planned.options,
      conversationId,
      ...(workspace && {
        worktree: true,
        // A pull request's head branch, fetched and tracking the remote's when only the remote has it.
        ...(checkout?.worktree && checkout.pull ? { worktreeStart: { kind: "pull" as const, number: checkout.pull, branch: checkout.branch, cross: false } } : branch ? { worktreeStart: { kind: "branch" as const, branch } } : workspace.base ? { worktreeStart: { kind: "from" as const, ref: workspace.base } } : {}),
      }),
      ...(start.place === "cloud" && { cloud: {} }),
      ...(bound && { apiRun: bound }),
    }
    telemetry.feature("automation.ran", planned.harness)
    await methods.invoke("mako:live-start", [planned.harness, project, options])
    target?.started()
    return { ...(target && { conversation: conversationId }), ...(start.place === "cloud" && { place: "cloud" }), ...(to && { to }) }
  }
  /** A cloud run's start on this machine's host (`mako:automations-cloud-start`): the same mapping as a run on the person's Mac. */
  const startCloudRun = async (asked: CloudRunStart): Promise<CloudRunStarted> => {
    if (fixtureDesk) throw new AutomationNotStartedError("The fixture desk runs no automations.")
    const planned = await planAutomationStart({ ...automationStartPorts, cloud: (harness) => harnessCloud(providerHost, harness) }, {
      cwd: asked.cwd,
      start: { access: asked.access, ...(asked.harness && { harness: asked.harness }), ...(asked.model && { model: asked.model }), ...(asked.reasoning && { reasoning: asked.reasoning }), ...(asked.rule !== undefined && { rule: asked.rule }) },
      ...(asked.ruled && { ruled: FinTargetSchema.parse(asked.ruled) }),
      title: asked.title,
      conversationId: asked.conversationId,
      requestId: asked.requestId,
      text: asked.text,
      ...(asked.tokenBudget && { tokenBudget: asked.tokenBudget }),
    })
    telemetry.feature("automation.ran", planned.harness)
    await methods.invoke("mako:live-start", [planned.harness, asked.cwd, planned.options])
    return { harness: planned.harness, modeId: planned.options.modeId ?? "", access: planned.access }
  }
  // A public API run on this device (`mako:api-run-start`), asked by the account as its key: this device's own record
  // must say it accepts API runs; then the same plan as an automation's run here, in a worktree of its checkout.
  declareApiRunMethods(methods, new ApiRunStarts({
    self: async () => {
      if (fixtureDesk || config.machineAgentFd !== undefined) return undefined
      const listed = await late.cloud?.devices?.()
      const own = listed?.devices.find((device) => device.id === listed.current)
      return own && { name: own.name, apiRuns: own.apiRuns === true }
    },
    checkout: async (remote) => {
      if (!cloneableRemote(remote)) return { refused: "That project's remote is a folder on another computer, so it can't be cloned here." }
      const checkouts = late.conversations?.checkouts
      if (!checkouts) throw new Error("This device's conversations aren't open yet; the account asks again.")
      return checkouts.find(remote)
    },
    plan: (input) => planAutomationStart(automationStartPorts, input),
    start: async (harness, folder, options) => {
      await methods.invoke("mako:live-start", [harness, folder, options])
    },
    running: (conversationId) => {
      const session = late.conversations?.live.session(conversationId)
      const access = sessionAccessTier(session)
      return session ? { harness: session.harness, modeId: session.currentMode ?? session.launchMode ?? "", ...(access && { access }), folder: session.cwd } : undefined
    },
    thread: (conversationId) => threads.store?.journalPlacement(conversationId)?.thread,
    bind: (thread, bound) => {
      if (!threads.store) throw new Error("This device's Thread store didn't open, so an API run's key can't be kept on its Thread.")
      threads.store.keepApiRun(thread, bound)
    },
    bindTurn: (request, bound) => {
      if (!threads.store) throw new Error("This device's Thread store didn't open, so a key's turn can't be held to it.")
      threads.store.keepApiRun(turnKey(request), bound)
    },
    prompt: async (conversationId, requestId, text) => {
      await methods.invoke("mako:live-prompt", [conversationId, requestId, text])
    },
    asked: (conversationId, requestId) => late.conversations?.live.held(conversationId)?.requests.some((request) => request.id === requestId) === true,
    ...(late.runLogs && { logs: late.runLogs }),
  }))
  late.automations = workspaceAutomations
  // Fix failing checks: the person's own device watches the pull requests their Threads opened: its own Threads', from
  // what the worktree summaries already read of GitHub, and, linked to their account, every other one the account's set
  // names. It tells the Thread that opened one when its checks fail, or runs it when that Thread is gone, each failed
  // head claimed in the account first (`PullChecks`). Never a cloud machine's host or the fixture desk.
  const threadWorktrees = workspaces.worktrees
  const newestConversation = (thread: string) => {
    const id = ThreadIdSchema.safeParse(thread)
    const record = id.success ? threads.store?.thread(id.data) : undefined
    return record?.sessions.flatMap((session) => threads.store?.conversationsOf(session).slice(-1) ?? []).at(-1)
  }
  // A pull request a Thread here opened or pushed to, as the account's set hears of it: its head is what was pushed.
  const reportOpenedPull = async (conversationId: string, pull: PullRequest, root: string): Promise<void> => {
    const repository = pullRepository(pull.url)
    if (!repository || pull.state !== "open") return
    const head = (await git.output(root, ["rev-parse", "HEAD"]).catch(() => "")).trim()
    const thread = threads.store?.journalPlacement(conversationId)?.thread
    const report = reportOf(repository, { number: pull.number, title: pull.title, url: pull.url, branch: pull.head, state: pull.draft ? "draft" : "open", head, checks: null }, thread, conversationId)
    if (!report) return
    const linked = machineLink
    if (config.machineAgentFd === undefined || !linked) {
      pullChecks?.opened(report)
      return
    }
    const response = await fetch(new URL(machinePullsPath(linked.machine), linked.gatewayUrl), {
      method: "PUT",
      headers: { authorization: `Bearer ${linked.credential}`, "content-type": "application/json" },
      body: JSON.stringify({ pulls: [report] }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    })
    // An account from before the set (404) keeps none: the person's devices watch only their own.
    if (!response.ok && response.status !== 404) throw new Error(`The account answered ${response.status}`)
    hostLog("automations", "reported an opened pull request to the account", { pull: `${repository}#${pull.number}`, status: response.status })
  }
  // A checkout of a pull request's repository a new worktree can be made from: one this device has, else a clone.
  const pullCheckout = async (repository: string): Promise<string | undefined> => {
    const checkouts = late.conversations?.checkouts
    if (!checkouts) return undefined
    const found = await checkouts.find(`https://github.com/${repository}.git`)
    if ("refused" in found) hostWarn("automations", "a pull request's repository couldn't be checked out here", { repository, why: found.refused })
    return "folder" in found ? found.folder : undefined
  }
  const pullChecks = userAutomations && threadWorktrees ? new PullChecks({
    pulls: () => threadWorktrees.pullsHeld(),
    refresh: () => void threadWorktrees.summaries().catch(() => undefined),
    read: (target) => readPull({ ...(target.repository && { repository: target.repository }), number: target.number, cwd: target.cwd }, undefined, pullRequiredChecks),
    automation: () => workspaceAutomations.pullChecks(),
    conversation: newestConversation,
    thread: (thread, reported) => threadNow(thread, reported, {
      known: (each) => {
        const id = ThreadIdSchema.safeParse(each)
        return id.success && threads.store?.thread(id.data) !== undefined
      },
      held: newestConversation,
      archivedHere: (conversation) => late.archivedHere?.(conversation) ?? false,
      archivedInCloud: (each) => cloudConversations?.archiveOf(each) !== undefined,
      // Another place's: the account's list says whether its turn runs.
      elsewhere: (conversation) => {
        if (!cloudConversations?.has(conversation) || live.session(conversation)) return undefined
        const status = cloudConversations.summaries().find((summary) => summary.session.id === conversation)?.session.status
        return status === "running" || status === "starting" ? "working" : "idle"
      },
      here: (conversation) => (live.session(conversation) ? (live.atWork(conversation) ? "working" : "idle") : undefined),
    }),
    tell: async (conversation, request, text) => {
      // A Thread that runs elsewhere takes it as Mako's line there, as a move carries a wait's note.
      if (cloudConversations?.has(conversation) && !live.session(conversation)) {
        const routed = await cloudConversations.route("mako:live-prompt", [conversation, request, text, [], undefined, { actor: { kind: "service", name: "turn-wait" } }])
        if (!routed.handled) throw new Error("The Thread's place couldn't take the message.")
        return
      }
      const agents = late.conversations?.agents
      if (!agents) throw new Error("This host's agents aren't open.")
      await agents.noteFromMako(conversation, request, text)
    },
    run: (definition, failure) => workspaceAutomations.pullChecksFailed(definition, failure),
    exists: (folder) => stat(folder).then(() => true, () => false),
    checkout: (repository) => pullCheckout(repository),
    // Linked, and Fix failing checks registered with the account: the account's set and its claims. Otherwise this
    // device's own Threads' pull requests alone, as before the account held them.
    account: () => {
      const api = late.cloud?.accountHeard?.() ? late.cloud.automations : undefined
      if (!api?.pulls || !api.reportPulls || !api.claimPull || automationStore.local(USER_AUTOMATIONS, FIX_CHECKS.id).cloudRegistered !== true) return undefined
      const { pulls, reportPulls, claimPull } = api
      return {
        pulls: () => pulls(),
        report: (reported) => reportPulls(reported),
        claim: async (claim) => {
          const answer = await claimPull(claim)
          return answer.ok ? { claimed: true } : { held: answer.why }
        },
      }
    },
    readFolder: automationsFolder,
    requestId: (key) => namedUuid(`pull-checks\n${key}`),
    path: join(automationsFolder, "pull-checks.json"),
    now: () => Date.now(),
  }) : undefined
  if (pullChecks) shell.jobs.every("watch the checks of pull requests the person's Threads opened", PULL_CHECKS_EVERY_MS, () => pullChecks.tick(), { firstAfterMs: 60_000 })
  // A routed run the person moves follows its new message, or starts as a Thread of its own.
  if (late.conversations?.automationRoutes) late.conversations.automationRoutes.runs = workspaceAutomations
  if (!fixtureDesk && config.machineAgentFd === undefined) {
    const automationsLinked = shell.jobs.demand("an automation is registered with the cloud account")
    const threads = placeLink(() => late.cloud)
    const linked = new AutomationCloud({
      api: () => (late.cloud?.accountHeard?.() ? late.cloud.automations : undefined),
      signedIn: () => late.cloud?.automations?.accountId?.() !== undefined,
      threadCall: (thread, channel, args, passive) => threads.call({ kind: "cloud", thread }, channel, args, { passive }),
      automations: workspaceAutomations,
      store: automationStore,
      // A rule a cloud run follows is the person's, here: what it names goes with the registration.
      ruleTarget: (rule) => finDefaults.reading().policy?.rules[rule - 1]?.target,
      // Each device that approved it registers it under its own name: the places its order reaches.
      device: async () => {
        const id = await late.cloud?.deviceId().catch(() => undefined)
        const name = (await late.cloud?.deviceName?.().catch(() => undefined)) ?? (await describeThisDevice(environment.version)).name
        return { ...(id && { id }), name }
      },
      demand: automationsLinked,
      ...(pullChecks && { pullOffered: (run: CloudRun) => pullChecks.offered(run) }),
      // The project's stable key, its identity (`accountProject`), never this Mac's path; a cloud run clones its repository.
      repository: async (project) => {
        const url = githubRepositoryUrl(await git.output(project, ["remote", "get-url", "origin"]).catch(() => ""))
        const key = url && await accountProject(project)
        if (!url || !key) return undefined
        const branch = (await git.output(project, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]).catch(() => "")).trim().replace(/^origin\//, "")
        return { key, repository: { url, ...(branch && { branch }) } }
      },
    })
    automationCloud = linked
    automationThreads = threads
    const carryOn = () => void linked.sync().then(() => linked.feed()).catch((error: Error) => hostWarn("automations", "the cloud account's runs couldn't be read", { error: error.message }))
    shell.jobs.every("automations' cloud runs", AUTOMATIONS_TICK_MS, () => linked.sync().then(() => linked.feed()), { needs: [automationsLinked] })
    late.cloud?.onAutomationsChanged?.(carryOn)
    late.cloud?.onRuntimeLinked?.(carryOn)
    void workspaceAutomations.start().then(carryOn, () => undefined)
  }
  void harnesses.accounts.completePendingRemovals().catch((error) =>
    hostWarn("accounts", "pending removals could not be read", { error: error instanceof Error ? error.message : String(error) })
  )
  trace("journals ready")
  const lifecycle = declareThreadMethods(methods, {
    ...deviceInventory && { publicationOwner },
    threads,
    live,
    native,
    nativeStops: { token: (path) => runs.stopToken(path), abort: (path, token) => runs.abort(path, token) },
    homes: workspaces.environments,
    emit,
    archivedThread: ({ conversationId, sessionId }) => {
      control.current()?.simulators.releaseThread({ ...(conversationId && { conversation: conversationId }), ...(sessionId && { session: sessionId }) })
      if (conversationId) void late.conversations?.agents?.archived(conversationId)
      workspaces.retention?.changed()
      workspaces.scratch?.changed()
      workspaces.threadData?.changed()
    },
    regenerateTitle: async (thread) => {
      if (!late.titles) throw new Error("This Mako doesn't generate titles: its Thread store is read-only here.")
      return late.titles.regenerate(thread)
    },
  })
  late.archivedHere = (conversationId) => lifecycle.archived({ kind: "live", id: conversationId })
  /** Archives a cloud Thread, or brings an archived one back here, as its window asked. */
  const archiveInCloud = async (cloudThread: string, command: ArchiveCommand): Promise<CloudArchiveOutcome> => {
    if (!cloudArchives || !cloudReturns || !cloudConversations) throw new Error("This host doesn't archive cloud Threads")
    const archived = cloudConversations.archiveOf(cloudThread)
    if (command.archived) return archived ? { kind: "archived", thread: cloudThread } : cloudArchives.archive(cloudThread, command.id, command.anyway === true)
    if (!archived) return { kind: "restored", thread: cloudThread }
    emit({ type: "cloud-archive-step", step: { thread: cloudThread, kind: "bringing" } })
    const back = await cloudReturns.restore(archived)
    return back.kind === "back" ? { kind: "restored", thread: cloudThread } : { kind: "refused", thread: cloudThread, reason: back.reason }
  }
  const workspaceMovers = openWorkspaceMovers({
    appChanged: () => viewHints.changed("apps"),
    outputChanged: fields => viewHints.changed("output", fields),
    watchOutputs: watchBackend,
    windowStream: (client) => web()?.windowStream(client),
    git,
    buildSlots,
    leaseOf: (id) => late.conversations?.agents?.leaseOf(id),
    pullRequestCredit: (body) => late.conversations?.commitAttribution.credit(body) ?? body,
    hidden: (text) => redactHeld(text, variableValues.redaction()),
    dataRoot: environment.dataRoot,
    workspaces,
    // On a cloud machine a named secret is met by its environment or by a file the account's store gave the checkout.
    hasSecret: (name) => process.env[name] !== undefined || machineCarried.some((file) => file.names.includes(name)),
    recipes,
    live,
    store,
    lifecycle,
    launch: (harness, cwd, tuning) => harnesses.profiles.resolveLaunch(harness, cwd, tuning),
    movedPaths: async (thread, from, to) => late.attribution?.movedPaths(thread, from, to),
    checkWaitMs: (harness) => harnesses.tools.mcpSources.get(harness)?.callWaitMs,
    jobs: shell.jobs,
    person: shell.machineGitHubPerson,
    pullRequestsAs: config.machineAgentFd === undefined ? undefined : () => machinePullRequestsAs(),
    // Each pull request a Thread opens is reported to the person's account, from wherever it runs, so Fix failing checks
    // watches it on every device and in the cloud: this device's watch reports it, a cloud machine with its credential.
    pullOpened: (conversationId, pull, root) => void reportOpenedPull(conversationId, pull, root).catch((error: Error) => hostWarn("automations", "an opened pull request couldn't be reported to the account", { error: error.message })),
    variables: { projects: projectVariables, asks: variableAsks, onMachine: config.machineAgentFd !== undefined },
    // One lander at a time on a base across the account, on a machine's credential or this device's sign-in; this
    // host's own lease where the account holds none.
    land: new AccountLandLeases({
      local: new LandLeases(),
      account: () => {
        if (config.machineAgentFd !== undefined) return machineLand(() => machineLink)
        const cloud = late.cloud
        const ask = cloud?.landLease
        return cloud && ask && { open: () => cloud.holdsLandLeases?.() === true, ask: (asked) => ask.call(cloud, asked) }
      },
    }),
    emit,
    warn: (message, facts) => hostWarn("workspace", message, facts),
  })
  declareDiffCommentMethods(methods, workspaceMovers.diffComments)
  declareRemoteAppMethods(methods, {
    apps: workspaceMovers.appTools?.desk,
    sampler: workspaceMovers.sampler,
    cwd: (id) => live.session(id)?.cwd,
    position: () => viewHints.position("apps"),
    confirm: (conversation) => sessions.appReady(conversation),
  })
  if (workspaceMovers.outputHints) shell.stopping.register("app output watches", () => workspaceMovers.outputHints!.close())
  late.movers = workspaceMovers
  const history = threadHistoryTools({
    saved: (id, harness) => desktopHistory.reference(id, harness),
    project: {
      local: (id, input) => opened.history.read(id, input, async () => live.loaded(id) ? live.windowSnapshot(id) : null, () => live.coldView(id, { releasing: true })),
      origin: (folder) => threads.origins.projectFolder(folder),
      lastMoved: (id) => live.lastMoved(id),
      hide: (text) => redactHeld(text, variableValues.redaction()),
      ...(cloudConversations && deviceTrust && { places: {
        cloud: () => late.cloud,
        listed: () => accountArchived && { ...accountArchived, rows: cloudConversations.listedRows() },
        link: devicesLink,
        projectKey: folderProject,
        paired: (device, key, caller, apex) => !!deviceTrust.trust.deviceToolCaller(device, key, caller, apex),
      } }),
    },
    conversations: () => live.summaries(),
    snapshot: (id) => live.historySnapshot(id),
    resident: (id) => live.loaded(id),
    cold: (id) => live.coldSearch(id),
    store: () => threads.store,
    archived: (id) => late.archivedHere?.(id) ?? false,
    threadIndex: async (query) => late.threadIndex?.search(query),
    catalog: threads.catalog,
    dispatchCaller: (caller) => {
      if (cloudMachine || apiRunOfConversation(caller) || !late.cloud?.accountHeard?.() || late.archivedHere?.(caller)) return
      const current = late.cloud.currentDevice?.()
      const placed = threads.store?.journalPlacement(caller)
      const execution = placed && threads.store?.execution(placed.session)
      if (current && placed && execution?.state === "here")
        return { ...current, thread: placed.thread, session: placed.session, generation: execution.generation }
    },
    bundle: { live: (conversation) => live.transcriptBundle(conversation), native: (path) => threads.catalog.transcriptArtifact(path) },
  })
  late.history = history
  const mediaRoot = join(environment.dataRoot, "media")
  const turnMedia = new TurnMedia(mediaRoot)
  const machineArtifacts = config.machineAgentFd === undefined ? undefined : new MachineArtifacts({
    places: machineArtifactPlaces({ artifacts: controlArtifactsRoot(), recordings: controlRecordingsRoot(), media: mediaRoot }),
  })
  machineArtifacts?.schedule(shell.jobs)
  // Each routing note once per conversation, for the harnesses whose hooks post to the conversation server.
  const callNotes = new CallNotes()
  const pendingNotes = new PendingNotes()
  // The servers on Mako's list (and a Thread's own) reach harnesses through this endpoint; it's also where an MCP
  // server's sign-in redirects back to (`McpOAuth`).
  const mcpProxy = tools.mcpList && new McpProxy({
    list: tools.mcpList,
    cwd: (conversationId) => live.session(conversationId)?.cwd,
    threadList: (conversationId) => {
      const thread = threads.store?.journalPlacement(conversationId)?.thread
      return thread && workspaces.threadData ? late.threadServers?.of(thread) : undefined
    },
    ...(late.mcpOAuth && { oauth: late.mcpOAuth }),
    signInNeeded: (conversationId, server, own) => late.mcpTool?.signInNeeded(conversationId, server, own),
    onMachine: config.machineAgentFd !== undefined,
    // The stdio servers the host starts find their commands where a harness's launch would.
    ...(loginPath && { path: async () => {
      await loginPath.fresh()
      return loginPath.merge(process.env.PATH)
    } }),
  })
  late.mcpProxy = mcpProxy
  // A fixture desk's store is read-only and its Threads aren't the person's: it links none, and watches none.
  const issueLinks = threads.store && !fixtureDesk ? openIssueLinks(threads.store, shell.jobs, shell.subscribed, emit) : undefined
  late.issueLinks = issueLinks
  late.agentServers = await startConversationMcp(live, (bindingId, operation, signal, steps) => controlSessions.request(bindingId, operation, signal, steps), [
    ...workspaceMovers.agentTools,
    ...(issueLinks ? [(server, conversationId, conversation) => registerIssueTools(server, {
      threadOf: (id) => threads.store?.journalPlacement(id)?.thread,
      cwd: (id) => live.session(id)?.cwd,
      repository: (cwd) => githubIssueSource().repository(cwd),
      read: async (cwd, repository, number) => (await readIssue(githubApi, cwd, repository, number))?.reading ?? null,
      link: (thread, issue) => issueLinks.link(thread, issue),
      unlink: (thread, repository, number) => issueLinks.unlink(thread, repository, number),
    }, conversationId, conversation === undefined ? undefined : late.conversations?.agents?.toolRole(conversation))] satisfies MakoTools[] : []),
    (server, conversationId) => registerThreadHistoryTools(server, history, conversationId),
    (server, conversationId) => registerShowTool(server, { media: turnMedia, cwd: (id) => live.session(id)?.cwd, thread: (id) => threads.store?.journalPlacement(id)?.thread }, conversationId),
    // A top-level Thread isn't listed agents_report, which it could never call (`ROLE_HIDES`).
    (server, conversationId, conversation) => registerAgentTools(server, {
      invoke: async (channel, args) => AgentAnswerSchema.parse(decodeRuntimeValue(await methods.invoke(channel, args))),
      caller: () => {
        const session = threads.store?.journalPlacement(conversationId())?.session
        return session ? { kind: "agent", session } : { kind: "person" }
      },
      filled: () => ({ cwd: live.session(conversationId())?.cwd }),
    }, conversation === undefined ? undefined : late.conversations?.agents?.toolRole(conversation)),
    // Always as the Thread's agent: a conversation without a Session is refused, never taken for the person.
    (server, conversationId, conversation) => registerThreadTools(server, {
      invoke: async (channel, args) => ThreadMoveAnswerSchema.parse(decodeRuntimeValue(await methods.invoke(channel, args))),
      caller: () => ({ kind: "agent", session: threads.store?.journalPlacement(conversationId())?.session ?? "" }),
    }, conversation === undefined ? undefined : late.conversations?.agents?.toolRole(conversation), conversation !== undefined && automationStore.runsOf(conversation).length > 0),
    (server, conversationId) => simulatorTools.register(server, {
      invoke: async (channel, args) => decodeRuntimeValue(await methods.invoke(channel, args)),
      caller: () => {
        const session = threads.store?.journalPlacement(conversationId())?.session
        return session ? { kind: "agent", session } : undefined
      },
    }),
  ], async (conversationId, event, body, binding, waitMs) => {
    const cwd = live.session(conversationId)?.cwd
    if (!cwd) return event === "hook" ? undefined : {}
    const thread = callThreadOf(threads.store ?? undefined, conversationId, cwd, workspaces.environments?.launchedWith(conversationId), buildSlots.reading(), late.conversations?.agents?.startRetries(conversationId))
    // The harness's tools that start agents, where it decides each call: refused on this Thread, whatever its role.
    const harness = live.session(conversationId)?.harness
    const declared = harness === undefined ? undefined : harnesses.host.liveDrivers.get(harness)?.nativeRouting
    const spawns = declared?.kind === "per-call" ? declared.spawns : undefined
    // A call that goes and may write waits for its turn's checkpoint to hold the workspace, where the turn holds writes.
    // A hook that names its event (agy's) also gets a note for the model's next request, and a Fin's turn about to end
    // with no report is sent back once to make one.
    const delivery = providerHost.liveDrivers.toolDelivery.get(binding)
    return conversationGateAnswer(event, body, { thread: delivery?.calls(thread) ?? thread, conversation: conversationId, binding, notes: callNotes, pending: pendingNotes, holds: writeHolds, finStop: () => late.conversations?.agents?.finStop(conversationId), ...spawns && { spawns }, builds: { gate: buildLane, waitMs } })
  }, (conversationId, steps) => emit({ type: "tool-steps", conversationId, steps }), (conversationId) => workspaces.environments?.launchedWith(conversationId)?.scratchDir,
  mcpProxy, { heard: (call) => toolRefusals.heard(call), harnessOf: (conversationId) => live.session(conversationId)?.harness })
  trace("conversation tools ready")
  /**
   * The control domain's load: the modules a turn at a time, as the core's own load (`CORE_IMPORTS`), then control
   * built, its service listening for agents' browser access, and its methods declared. Control starts reading the
   * simulators' setup as it's built; the load doesn't wait for that, which on a Mac asks Xcode and can take half a
   * minute, with the desktop app's attaching waiting on the load.
   */
  /** The person's other devices over the account, once control opened it (`placeLink`): "Run cloud Threads here" goes there. */
  let machineThreadsLink: ReturnType<typeof placeLink> | undefined
  const openControlNow = async (): Promise<Control> => {
    for (const load of controlLoad) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      await load()
    }
    const { openControl, declareControlMethods, RemoteControl } = await import("./control/index.js")
    const opened = openControl({ ...config, sessions: controlSessions, simulatorTools,
      ...(mcpProxy && !cloudMachine && !fixtureDesk && { deviceMcp: mcpProxy.deviceTools() }),
      ...(deviceTrust && { deviceTrust, deviceAnswers: secrets.deviceAnswers }), ...(deviceWake && { wakePeer: async (device: string) => void await deviceWake.send(device) }), ...(cloudMachine && shell.machineDesktop && { desktopOnDemand: shell.machineDesktop }) }, machine, shell.jobs, emit, () => late.updates?.desktopChanged(), simulatorAgent, {
      leaseOf: (via, thread) => late.lending?.leaseOf(via, thread, "ios-simulator")?.id,
      used: (lease, verb) => late.lending?.used(lease, verb),
      artifact: async (lease, file, name) => {
        if (!late.lending) throw new Error(localWords("This Mac lends nothing"))
        return late.lending.artifact(lease, file, name)
      },
    }, borrowedSimulators)
    // The person's other devices, from a Thread's control session: listed from the account, each call to that
    // device's host over the account's link (`RemoteControl`, `mako:control-remote`).
    const deviceLink = config.machineAgentFd === undefined && !fixtureDesk ? placeLink(() => late.cloud) : undefined
    machineThreadsLink = deviceLink
    // A cloud Thread's machine reaches them through the account, on its own credential (`@mako/protocol/device-control`).
    const reach: Pick<RemoteControlDeps, "devices" | "call"> | undefined = deviceLink ? {
      devices: async () => {
        const devices = late.cloud?.devices
        if (!late.cloud || !devices) throw new Error(localWords("Sign this Mac in to your account to reach your other devices."))
        return devices.call(late.cloud)
      },
      call: async (device, channel, args) => (await deviceLink.call({ kind: "device", device: device.id, name: device.name }, channel, args)) ?? null,
    } : config.machineAgentFd !== undefined && !fixtureDesk ? machineDeviceReach(() => machineLink, machineRunner) : undefined
    // A cloud machine keeps copies of a device's sign-ins in memory alone, none past this host (`Vault`).
    const vault = config.machineAgentFd !== undefined && onLinux() ? new Vault("/dev/shm/mako-vault") : undefined
    if (vault) {
      void vault.wipe()
      shell.stopping.signal.addEventListener("abort", () => void vault.wipe(), { once: true })
    }
    // The calling Thread's Apex here: itself when it is one, else the Apex it runs under; a grant may stand for it.
    const apexOf = (conversationId: string) => {
      const thread = threads.store?.journalPlacement(conversationId)?.thread
      if (!thread) return undefined
      return threads.store?.apex(thread) ? thread : threads.store?.edges().of(thread)?.parent
    }
    const remoteControl = reach && new RemoteControl({
      // A desktop signs each call with its own runner, under the grant the device gave the Thread (`DeviceTrustHost`).
      ...(deviceTrust && {
        authorize: async (conversationId: string, device: AccountDevice, caller: RemoteCaller, command: JsonObject) => {
          const apex = apexOf(conversationId)
          return deviceTrust.trust.callerAuth(device.id, { thread: caller.thread, ...(apex && { apex }), action: String(command.action), digest: await remoteCallDigest(caller, command) })
        },
      }),
      ...reach,
      activeRequest: (id) => live.activeRequest(id),
      ...(deviceWake && {
        // A desktop wake can route through another account device. Only the cloud list filters peers for API runs.
        wake: async (device: string, conversationId: string) => {
          if (!apiRunOfConversation(conversationId)) await deviceWake.wake(device)
        },
      }),
      store: opened.transfers,
      ...(vault && { vault }),
      caller: (conversationId) => {
        const thread = threads.store?.journalPlacement(conversationId)?.thread
        const session = live.session(conversationId)
        if (!thread || !session) return undefined
        return { thread, label: threads.store?.apex(thread)?.name ?? threads.store?.thread(thread)?.title ?? session.title ?? "a Thread", tier: sessionAccessTier(session) ?? "ask" }
      },
      dataDir: (conversationId) => workspaces.environments?.launchedWith(conversationId)?.threadDataDir,
      quietSince: (deviceId) => cloudConversations?.deviceQuietSince(deviceId),
      // An API run's tree reaches only the devices its key names that accept API runs, as the account says now.
      apiRunRefusal: async (conversationId, device) => {
        const bound = apiRunOfConversation(conversationId)
        if (!bound) return undefined
        const now = (await reach.devices().catch(() => undefined))?.devices.find((each) => each.id === device.id)
        return apiRunUnreachable(bound, { kind: "device", id: device.id, name: device.name, ...(now?.apiRuns !== undefined && { apiRuns: now.apiRuns }) })
      },
    })
    if (remoteControl) late.remoteControl = remoteControl
    late.controlService = await opened.startService((conversationId, bindingId) => live.authorizeAgent(conversationId, bindingId), remoteControl && {
      devices: () => remoteControl.list().then((devices) => devices.map((device) => ({ ...device }))),
      device: (conversationId, name, command, signal) => remoteControl.call(conversationId, name, command, signal),
    })
    declareControlMethods(methods, opened, environment.appRoot, config.executable)
    return opened
  }

  const files = declareWorkspaceMethods(methods, {
    workspaces,
    movers: workspaceMovers,
    live,
    automations: workspaceAutomations,
    withHost,
    windowShown: (client, shown) => web()?.windowShown(client, shown) ?? false,
    session: {
      liveSummaries: () => cloudConversations ? cloudConversations.summaries(live.summaries()) : live.summaries(),
      archives: () => threads.archives.snapshot(),
      ready,
      withHost,
      platform: nodePlatform(),
      machine: () => machineOffer(machine),
      sourceRoot: config.development ? environment.appRoot : undefined,
      onWorkspaceChanged: (cwd) => workspaceAutomations.opened(cwd),
      elsewhere: async (conversation, cwd) => cloudConversations?.folder(conversation, cwd),
      unmadeFolder: () => machineWorkspace.unmade(),
    },
    emit,
    machine,
  })
  declareAttributionMethods(methods, () => late.attribution)
  declareMediaMethods(methods, turnMedia)
  const helperRuns = new HelperRuns(helperRunsRoot(environment.dataRoot))
  const utilityWork = declareGitMethods(methods, {
    worktrees: workspaces.worktrees,
    ...(threads.store && { issueThreads: (repository: string, number: number) => threads.store?.issueThreads(repository, number) ?? [] }),
    ...(pullChecks && { fixingPulls: () => pullChecks.fixing() }),
    withHost,
    git,
    environment,
    secrets,
    recordHelperRun: helperRuns.record,
    person: shell.machineGitHubPerson,
    accountGitHub: async () => (await late.cloud?.githubTokenForDevice?.()) ?? null,
    connectAccountGitHub: async (token) => {
      const connect = late.cloud?.connectGitHub
      if (!connect) throw new Error(localWords("This Mac isn't signed in to Mako Cloud"))
      return connect(token)
    },
    harnessOrder: {
      read: () => preferences.value("harnessOrder"),
      owner: () => preferences.owner,
      save: async (order) => void (await preferences.set("harnessOrder", order === null ? null : [...order])),
      offer: (order, at) => preferences.offer("harnessOrder", order === undefined ? undefined : [...order], at),
    },
  })
  late.runWhen = new UtilityRunWhen(utilityWork)
  late.utility = utilityWork
  late.recordHelperRun = helperRuns.record
  // A fixture desk's store is read-only and its Threads aren't the person's, so it titles none.
  if (store && !fixtureDesk) {
    // The title its harness's own record gives the conversation's session: by the path its listing names, else (one
    // just read in, whose session hasn't said its path yet) by the session it's bound to.
    const conversationTitle = (id: string) => {
      const bound = live.nativeIds(id)[0]
      const path = live.listedOne(id)?.session.nativePath ?? (bound && catalog.nativePath({ harness: bound.provider, nativeId: bound.nativeId }))
      return path ? catalog.ref(path)?.title : undefined
    }
    late.titles = new ThreadTitler({
      store,
      enabled: () => utilityWork.namesThreads(),
      model: (onUsage, conversation) => oneShotRoutes.model(onUsage, helperOrigin(conversation)),
      named: (conversation, title) => void live.nameSession(conversation, title),
      held: (id) => live.held(id),
      nativeTitle: conversationTitle,
      sourceTitle: (thread) => {
        const origin = store.threadOrigin(ThreadIdSchema.parse(thread))
        if (!origin || origin.gone) return undefined
        // The name its row shows: its own, else its first conversation's, as the rail reads it.
        const first = store.thread(origin.from)?.sessions[0]
        const conversation = first ? store.conversationsOf(first)[0] : undefined
        return store.titleEntry(origin.from)?.title ?? (conversation ? conversationTitle(conversation) : undefined) ?? origin.fromTitle
      },
      firstRequest: (id) => {
        const request = live.firstRequest(id)
        const cwd = live.listedOne(id)?.session.cwd
        return request && { request, ...(cwd && { cwd }) }
      },
      emit: (titles) => emit({ type: "thread-titles", titles }),
      record: helperRuns.record,
    })
    // Threads the split made before they were named apart: once the catalog has every row's title, each that still
    // reads like the Thread it came from is named from its own first message. Done once a start, after which the job
    // ends rather than wake the host every minute for nothing; new ones are named as their turns end.
    const retitled = shell.jobs.every("name Threads that read like the one they came from", 60_000, async () => {
      if (!catalog.ready()) return
      await catalog.railPlaced()
      retitled()
      await late.titles?.retitleDerived(store.derivedUntitled())
    }, { firstAfterMs: 30_000 })
  }
  declareHarnessMethods(methods, { harnesses, workspace, emit, cloudMachine })
  declareSetupMethods(
    methods,
    new SetupViews({
      recipe: async (folder) => late.movers?.appTools?.desk.setup(folder),
      ...(carriedFiles && {
        carried: {
          view: (folder) => carriedFiles.view(folder),
          decide: (folder, allowed) => carriedFiles.decide(folder, allowed ? "allowed" : "declined"),
          keep: (folder, path, keep) => carriedFiles.keep(folder, path, keep),
        },
      }),
      cloudSignIns: {
        state: async () => late.cloud?.signIns?.(),
        share: async (sharing) => {
          await methods.invoke("mako:cloud-sign-ins-share", [sharing])
        },
      },
      accounts: () => harnesses.accounts.catalog(),
      keys: () => providerHost.modelConnections.snapshot(),
      device: async () => ({ id: await late.cloud?.deviceId().catch(() => undefined), name: (await describeThisDevice(environment.version)).name }),
      label: (harness) => harnessLabel(providerHost, harness),
      borrowing: {
        local: async () => {
          const checkouts = workspaces.worktrees?.borrowing.borrowing
          const saved = fixtureDesk ? undefined : await secrets.borrowing()
          return [checkouts, saved].filter((broker) => broker !== undefined)
        },
        account: {
          snapshot: async (since) => (await late.cloud?.borrow?.snapshot(since)) ?? null,
          answer: async (ask, answer) => {
            if (!late.cloud?.borrow) throw new Error(localWords("This Mac isn't signed in to Mako."))
            const decided = await late.cloud.borrow.answer(ask, answer)
            // The person's yes to a session this Mac serves: it's served from now, before the link says so.
            if (decided && "lease" in decided) await late.lending?.lent(decided.lease)
          },
          revoke: async (grant) => {
            if (!late.cloud?.borrow) throw new Error(localWords("This Mac isn't signed in to Mako."))
            await late.cloud.borrow.revoke(grant)
          },
        },
        secretVersion: (kind, name) => (fixtureDesk ? Promise.resolve(undefined) : secrets.secretVersion(kind, name)),
        asker: (thread) => {
          const parsed = ThreadIdSchema.safeParse(thread)
          const title = parsed.success ? threads.store?.thread(parsed.data)?.title : undefined
          return title ? { thread, title, fin: false } : undefined
        },
      },
    })
  )
  declareCloudControlPreviewMethods(methods, () => cloudConversations?.controlPreviews)
  // What a first launch loads into the host, loaded once nobody waits on a start: for the harnesses used on this
  // device, and never a harness's own process (`host-warmup.ts`).
  const warmer = new HostWarmer(() => warmPieces({
    drivers: providerHost.liveDrivers.list(),
    used: Object.keys(finDefaults.reading().used),
    cwd: environment.appRoot,
    shared: [{ name: "Mako's MCP servers", load: async () => late.agentServers?.warm() }],
  }), { busy: () => shell.foreground.busy, idle: () => shell.foreground.idle(), stopped: () => shell.stopping.signal.aborted })
  const warmLaunch = (why: string) => void warmer.warm(why).catch((error: Error) => hostWarn("warmup", "a first launch's loads weren't made ahead", { error: error.message }))
  declareToolMethods(methods, { tools, control: (reason) => control.load(reason), workspace, dataRoot: environment.dataRoot, machine, warmLaunch: () => warmLaunch("a new conversation's first message is being written") })
  const usage = declareUsageMethods(methods, {
    dataRoot: environment.dataRoot,
    userRoot: environment.userRoot,
    worker: new URL("./usage-worker.js", import.meta.url),
    strictStores: fixtureDesk,
    prices: () => preferences.value("usage.prices"),
  })
  // What this place spent, told to the account so every device shows every place: a cloud machine on its credential.
  const usageDigest = new UsageDigestUpload({
    read: usage.read,
    limits: () => providerHost.accounts.usage.held(),
    destination: () => {
      if (config.machineAgentFd === undefined) return late.cloud?.usageDestination?.()
      const linked = machineLink
      if (!linked) return undefined
      return {
        name: "Cloud machine",
        since: 0,
        send: async (digest) => {
          const response = await fetch(new URL(machineUsagePath(linked.machine), linked.gatewayUrl), {
            method: "PUT",
            headers: { authorization: `Bearer ${linked.credential}`, "content-type": "application/json" },
            body: JSON.stringify(digest),
            redirect: "error",
            signal: AbortSignal.timeout(15_000),
          })
          if (response.status === 404) return "unserved"
          if (!response.ok) throw new Error(`The account answered ${response.status}`)
          return "sent"
        },
      }
    },
    log: (message, fields) => hostLog("usage", message, fields),
  })
  // A price of the person's own changes what this place's figures say: the account hears them again once it settles.
  let pricesSaid = JSON.stringify(preferences.value("usage.prices") ?? null)
  preferenceListeners.add(() => {
    const said = JSON.stringify(preferences.value("usage.prices") ?? null)
    if (said === pricesSaid) return
    pricesSaid = said
    usageDigest.spent()
  })
  late.usageDigest = usageDigest
  if (config.machineAgentFd === undefined) late.cloud?.onThreadListings?.((notice) => {
    if (notice === "account-changed") {
      usageDigest.changed()
      emit({ type: "apex-rules" })
    }
    if (notice === "linked") usageDigest.linked()
  })
  // While another device shows the account's usage, what this host reads reaches the account within seconds, and a
  // round read for its look at once.
  digestFollowsReadings(usageDigest, { onChange: (listener) => providerHost.accounts.usage.onChange(listener), onShownRound: (listener) => providerHost.accounts.onShownRound(listener) }, harnesses.usageViewers)
  // Only an enrolled desktop can verify its quiet Sessions for local cleanup.
  const coldRecords = fixtureDesk || config.machineAgentFd !== undefined ? null : new ColdRecords({
    unavailable: async () => {
      const blocked = late.cloud?.cloudBlocked ? await late.cloud.cloudBlocked().catch(() => "signed-out" as const) : "signed-out"
      return blocked === "no-cloud" ? "Cold Threads' records go to your Mako cloud on the cloud plan." : blocked ? localWords("This Mac isn't signed in to the Mako cloud.") : undefined
    },
    hotDays: async () => (await workspaces.retention?.settings().catch(() => undefined))?.days ?? DEFAULT_WORKTREE_RETENTION.days,
    sessions: () => catalog.retentionRows().map(ref => ({
      harness: ref.harness, path: ref.path, thread: ref.threadId, nativeId: ref.nativeId, updatedAt: ref.updatedAt,
      archived: !!((ref.archived && !ref.cold) || ref.copyOnly || ref.nativeArchived),
    })),
    quietAt: (thread) => {
      const id = ThreadIdSchema.safeParse(thread)
      if (!id.success || !store) return undefined
      // A harness's own Session, which no conversation of Mako's is in: quiet since its harness last wrote it.
      if (!(store.threadConversations([id.data]).get(id.data) ?? []).flat().length) return null
      return late.conversations?.scratchQuietSince(id.data)
    },
    leadsOpenFins: (thread) => store?.edges().children(thread).some((edge) => edge.closedAt === undefined) ?? false,
    // Another app working it or waiting on its person; one merely open holds nothing back.
    running: (path) => { const status = catalog.activity()[path]?.status; return status === "active" || status === "needs-input" },
    title: (thread) => { const id = ThreadIdSchema.safeParse(thread); return id.success ? store?.thread(id.data)?.title : undefined },
    installed: harness => installedReading(harnesses.updates.restoreRuntime(harness)),
    evict: (sessions, evict) => catalog.evictCold(sessions, evict),
    stateFile: join(environment.dataRoot, "cold-records.json"),
  })
  // Spread recovery checks over time. Avoid large reads on battery or during a power-saving session.
  if (coldRecords) shell.jobs.every("take cold Threads' records to the account", 2 * 60_000, async () => {
    if (!coldRecords.due() || !catalog.ready() || !enrollment()) return
    const power = await readPower()
    if (!power.lowPower && !power.onBattery) await coldRecords.run()
  }, { firstAfterMs: 2 * 60_000 })
  // Closed journals go to the account, so a journal lost here comes back (`docs/cold-journal-safety.md`); none is pruned.
  const journalBackups = !deviceInventory ? null : new JournalBackups({
    root: join(environment.dataRoot, "conversations"),
    stateFile: join(environment.dataRoot, "journal-backups.json"),
    owned: () => enrollment() && publicationOwner() && threads.store ? publication().conversations : undefined,
    open: (id) => late.conversations?.live.loaded(id) ?? true,
    link: async () => {
      const cloud = late.cloud
      const blocked = cloud?.cloudBlocked ? await cloud.cloudBlocked().catch(() => "signed-out" as const) : "signed-out"
      if (!cloud || blocked) return { off: blocked || "signed-out" }
      const device = await cloud.deviceId()
      if (!device) return { off: "signed-out" }
      const { id, base, authorization } = await cloud.deviceOriginals(device)
      return { id, base, authorization }
    },
  })
  if (journalBackups) {
    shell.stopping.signal.addEventListener("abort", () => journalBackups.stop(), { once: true })
    shell.jobs.every("back up closed journals to the account", 15 * 60_000, async () => {
      if (!catalog.ready() || !enrollment()) return
      const power = await readPower()
      if (!power.lowPower && !power.onBattery) await journalBackups.pass()
    }, { firstAfterMs: 5 * 60_000 })
  }
  const storageRoots = [environment.userRoot, environment.dataRoot]
  const makoCollectors = [new RecordRepacks(records), new LeftoverFiles(storageRoots), new UpdateBuildCopies((idleMs) => appUpdates.pruneIdleCopies(idleMs))]
  /**
   * A Thread whose sessions a collector may take out of their harness's store once Mako's records hold them: archived,
   * a Fin closed as finished, or finished; the session comes back from the records with its next message.
   */
  const endedThread = (thread: ThreadId) => store !== null &&
    (threadArchived(store, late.archivedHere, thread) || closedFinished(store.edges().of(thread)) || late.conversations?.finishedThreadAt(thread) !== undefined)
  const storage = new MakoStorage({
    roots: storageRoots,
    collectors: () => [...harnesses.host.storage.list(), ...makoCollectors],
    context: {
      ended: async (provider) => {
        // As long as a finished Thread's worktree is kept: the person's one setting for how long ended work stays at hand.
        const days = (await workspaces.retention?.settings().catch(() => null))?.days ?? DEFAULT_WORKTREE_RETENTION.days
        const sessions = !store ? [] : catalog.list().flatMap((ref) => {
          if (ref.harness !== provider || ref.archived || ref.copyOnly) return []
          const thread = store.placedThread(ref)
          return thread !== undefined && endedThread(thread) ? [{ nativeId: ref.nativeId, path: ref.path }] : []
        })
        return { sessions, quietMs: days * 24 * 60 * 60_000 }
      },
      hold: (path) => catalog.hold(path),
    },
    // Each store judges its own folders; the fixture desk's workspaces have none.
    // Cold records go before the cold tier's worktrees, under one store: they own their items (`ColdRecords.owns`).
    reclaimers: () => [workspaces.scratch, workspaces.threadData, workspaces.appData, workspaces.retention, late.conversations?.snapshotBudget, coldRecords, workspaces.cold]
      .filter((reclaimer) => reclaimer !== null && reclaimer !== undefined),
    budgetFile: join(environment.userRoot, "storage-budget.json"),
    emit,
  })
  // The fixture desk writes no store and stands in for no one's disk.
  if (!fixtureDesk) storage.schedule(shell.jobs)
  declareStorageMethods(methods, storage)
  declareFootprintMethods(methods, () => ({ watching: watchReadings.reading(), rescans: late.attribution?.rescans() ?? null, journalWriter: late.attribution?.writerMemory(), attributionFailure: late.attribution?.failure() }))
  // Every launch runs Mako's own copy, its vendor's updater off; a start gets it ready first: at once when it's in place,
  // else after the download under way, else after one it begins (`RuntimeUpdates.ready`), so a start never finds no
  // copy and the harness counts as startable while its copy comes (`LiveDrivers.startable`). On the Mac and on a cloud
  // machine alike: a machine runs what a Mac on the same release runs.
  if (pinnedBuilds) harnesses.host.liveDrivers.fetchOwnCopies((provider) => harnesses.updates.fetchesOwnCopy(provider))
  harnesses.host.accounts.launchOwnCopies(async (provider, env, starting) => {
    if (!pinnedBuilds) return env
    if (starting) await harnesses.updates.ready(provider)
    return pinnedBuilds.launch(provider, env, starting, harnesses.host.updateSources.get(provider)?.pinned?.environment)
  })
  /** On a cloud machine: what a Thread arriving from a device needs (`mako:move-arrive`), and a lost machine's restore. */
  const arrival: MoveArrivalDeps | undefined = config.machineAgentFd === undefined ? undefined : {
    git,
    records: () => machineRecords(machineLink),
    workspace: () => workspaceClients.homePath(),
    workspaceProblem: () => machineWorkspace.problem,
    workspaceSettled: () => machineWorkspace.settled(),
    refreshMcp: () => preferences.syncForMove(),
    // On a slot, a lost machine's save names the clone of the slot that ran it.
    ...(process.env.MAKO_MACHINE_SLOT === "1" && { savedFolder: (folder: string) => sameClone(folder, workspaceClients.homePath()) }),
    receive: (link, sessions, installed) => catalog.receiveRecords(link, sessions, installed, { keepOutdated: true }),
    stage: (link, sessions) => catalog.stageRecords(link, sessions),
    installed: (harness) => installedReading(harnesses.updates.restoreRuntime(harness)),
    learnSpan: (harness, span) => harnesses.updates.learnSpan(harness, span),
    open: (session) => openArriving(live, (harness, folder, tuning) => harnesses.profiles.resolveLaunch(harness, folder, tuning), session),
    take: (handoff, adopt) => {
      const store = threads.store
      if (!store) throw new Error("This machine's Thread store isn't open.")
      store.takeArrival({ operationId: namedUuid(`mako move\0${handoff.move}\0arrive`), handoff, adopt, actor: store.person() })
    },
    // The launch settings a session's start resolves (a harness's model catalog, which OpenCode reads by starting a
    // whole server): read now, in the folder, with the session's own settings, so the hand-over's start finds them.
    warm: async (harness, folder, tuning) => {
      await harnesses.profiles.resolveLaunch(harness, folder, tuning)
    },
    takeFin: (edge) => {
      const kept = threads.store?.keepEdge(edge)
      if (!kept || kept.child !== edge.child || kept.parent !== edge.parent || kept.op !== edge.op || kept.parentSession !== edge.parentSession ||
          kept.closedAt !== undefined || kept.remote?.device !== edge.remote?.device || kept.remote?.access !== edge.remote?.access)
        throw new Error("The moving Fin conflicts with a Thread already on this machine.")
    },
    signedIn: (harness) => machineSignIns?.some((install) => install.harness === harness && install.status === "installed"),
    refreshCarried: async () => shell.refreshMachineCarried?.(),
    label: (harness) => opened.harnessLabel(harness),
    scratch: join(environment.dataRoot, "moves"),
    ahead: new Map(),
    launching: new Map(),
    carryHistory: async (history) => {
      const attribution = late.attribution
      if (!attribution) return false
      await attribution.carryThreadHistory(history)
      return true
    },
    carryTree: (tree, parent) => late.conversations?.agents?.adoptTree(tree, parent) ?? 0,
    carryNotes: (thread, notes) => late.conversations?.apexes?.adoptNotes(thread, notes),
    ...(carryHome && { carryHome }),
    clone: (repository) => cloneRepository(git, repository),
  }
  /**
   * On a person's device: a Thread arriving from another of the account's devices (docs/device-network.md), as a cloud
   * machine takes one, its bytes read from that device's originals and its answer kept in this device's store.
   */
  const deviceArrivalsAhead = new Map<string, Promise<void>>()
  const deviceArrivalsLaunching = new Map<string, Promise<void>>()
  const deviceArrivals = config.machineAgentFd !== undefined || fixtureDesk ? undefined : new DeviceArrivals({
    folder: join(environment.dataRoot, "moves", "devices"),
    departures: join(environment.dataRoot, "cloud", "moves"),
    repositoryOf: async (path) => (await folderRepository(git, path)).url,
    ...(deviceTrust && { finAccess: { load: async () => { await deviceTrust.access.setting() }, allowed: () => deviceTrust.access.elsewhere() } }),
    git,
    threads: () => threads.store ?? undefined,
    files: {
      recordsRoot: records,
      account: () => late.cloud,
      explicit: (remotes, allowed) => late.conversations?.checkouts.explicit(remotes, allowed),
      authorize: async (from, thread, digest, proof) => {
        if (!deviceTrust || !(await deviceTrust.access.setting()).elsewhere) throw new Error("This device isn't accepting moves.")
        for (const signed of [proof?.auth, proof?.hybrid]) {
          if (signed && (signed.cert.issuer.kind !== "device" || signed.cert.issuer.device !== from)) throw new Error("The move signature belongs to another device.")
        }
        const result = await deviceTrust.trust.check({
          via: "desktop:" + from, thread, action: "mako:move-bytes", label: "Move this Thread", needs: "files", carried: proof, digest: async () => digest,
        })
        if (!result.run || result.refusal === "grant-revoked") throw new Error("This device refused the move. Check device access.")
        return result.trust === "granted" || result.trust === "issued" ? result.grant : undefined
      },
      allowed: async grant => {
        if (!deviceTrust || !(await deviceTrust.access.setting()).elsewhere) return false
        if (!grant) return await deviceTrust.access.protection() !== "enforce"
        await deviceTrust.trust.open()
        return deviceTrust.trust.operationAllowed(grant)
      },
    },
    arrival: async ({ from, folder, take, local }) => {
      const cloud = late.cloud
      if (!cloud) throw new Error(localWords("This Mac isn't signed in to Mako."))
      const link = local?.link ?? await cloud.deviceOriginals(from)
      const name = (await cloud.deviceName?.()) ?? "this device"
      return {
        git,
        records: () => link,
        workspace: () => folder,
        workspaceProblem: () => undefined,
        workspaceSettled: async () => ({ path: folder }),
        refreshMcp,
        receive: (records, sessions, installed) => catalog.receiveRecords(records, sessions, installed, { keepOutdated: true }),
        stage: (records, sessions) => catalog.stageRecords(records, sessions),
        installed: (harness) => installedReading(harnesses.updates.restoreRuntime(harness)),
        learnSpan: (harness, span) => harnesses.updates.learnSpan(harness, span),
        open: (session) => openArriving(live, (harness, folder, tuning) => harnesses.profiles.resolveLaunch(harness, folder, tuning, { fromDevice: true }), session),
        take,
        warm: async (harness, at, tuning) => {
          await harnesses.profiles.resolveLaunch(harness, at, tuning, { fromDevice: true })
        },
        signedIn: () => undefined,
        label: (harness) => opened.harnessLabel(harness),
        place: `on ${name}`,
        scratch: join(environment.dataRoot, "moves"),
        ahead: deviceArrivalsAhead,
        launching: deviceArrivalsLaunching,
        carryHistory: async (history) => {
          const attribution = late.attribution
          if (!attribution) return false
          await attribution.carryThreadHistory(history)
          return true
        },
        carryTree: (tree, parent) => late.conversations?.agents?.adoptTree(tree, parent) ?? 0,
        carryNotes: (thread, notes) => late.conversations?.apexes?.adoptNotes(thread, notes),
        clone: (repository) => cloneRepository(git, repository),
      }
    },
    // The one checkout finder this device has (`Conversations.checkouts`): a Thread started here and a Fin placed here
    // ask it too, so a project asked for by two at once is cloned once.
    checkout: (remote, access, peer) => {
      const checkouts = late.conversations?.checkouts
      if (!checkouts) throw new Error("This device's conversations haven't opened yet.")
      return checkouts.find(remote, access, peer)
    },
    projectFiles: (root) => {
      const worktrees = workspaces.worktrees
      if (!worktrees) throw new Error("Worktrees need the Thread store, which didn't open.")
      return worktrees.borrowing.forArrival(root, workspaces.recipes, recipeApprovals)
    },
    arrivalFolder: (repoRoot, name) => {
      const worktrees = workspaces.worktrees
      if (!worktrees) throw new Error("Worktrees need the Thread store, which didn't open.")
      return worktrees.arrivalFolder(repoRoot, name)
    },
    projectCheckout: (name, members, access, peer) => {
      const checkouts = late.conversations?.checkouts
      if (!checkouts) throw new Error("This device's conversations haven't opened yet.")
      return checkouts.findProject(name, members, access, peer)
    },
    // By the rule `mako:place-harnesses` says it to the device that weighs the move, so a harness it was told is ready
    // here is taken, and one it was told isn't refuses before that device releases anything.
    harness: async (harness) => {
      const driver = harnesses.host.liveDrivers.get(harness)
      const placed = (await readPlaceHarnesses(harnesses, config.machineAgentFd === undefined)).harnesses.find((each) => each.harness === harness)
      const installed = placed?.installed ?? driver?.available(homedir()) ?? false
      return {
        label: opened.harnessLabel(harness),
        installed,
        ready: placed?.ready ?? installed,
        defaultReady: harnesses.host.accountCapabilities.get(harness)?.mode !== "selectable" ||
          !!placed?.accounts.some((account) => account.name === "default" && !account.signedOut),
        resumesElsewhere: driver?.resume?.kind === "native" && driver.resume.elsewhere !== undefined,
      }
    },
    defaultReady: async (harness) => harnesses.host.accountCapabilities.get(harness)?.mode !== "selectable" ||
      harnesses.accounts.deviceAccountReady(harness, "default"),
    received: (conversation, request) => {
      const snapshot = live.snapshot(conversation)
      return !!snapshot && (snapshot.requests.some(row => row.id === request) ||
        snapshot.control?.transfers.some(transfer => transfer.input.id === request) === true)
    },
    invoke: async (channel, args, client) => void await methods.invoke(channel, args, client ?? "move"),
    arrived: async (conversations) => cloudConversations?.arrived(conversations),
    name: async () => (await late.cloud?.deviceName?.()) ?? "this device",
  })
  /** The Thread's files outside its folder that this machine's journal ties to it, with strong evidence: what a carry takes. */
  const threadOutside = (thread: ThreadId) => late.attribution?.outside(thread).filter((entry) => entry.evidence === "strong").map(({ path, access, secret }) => ({ path, access, secret })) ?? []
  const threadHistory = (thread: ThreadId) => late.attribution?.threadHistory(thread)
  const threadTree = (thread: ThreadId) => redactHeld(late.conversations?.agents?.carriedTree(thread), variableValues.redaction())
  /** The Thread's notes files on this machine, which go back with it. */
  const threadNotes = (thread: ThreadId) => redactHeld(late.conversations?.apexes?.carriedNotes(thread), variableValues.redaction())
  /** On a cloud machine: its tracker, which saves the Thread as it changes and restores a lost machine's save. */
  const machineTracker = arrival && openMachineTracker({
    reconcile: (gateway) => async (conversation, operations) => {
      const thread = threads.store?.journalPlacement(conversation)?.thread
      return thread ? reconcileDeviceCalls(gateway, thread, operations) : operations
    },
    git,
    dataRoot: environment.dataRoot,
    jobs: shell.jobs,
    gateway: () => machineLink ?? undefined,
    records: (gateway) => machineRecords(gateway)!,
    workspace: () => workspaceClients.homePath(),
    live: {
      summaries: () => live.summaries(),
      activeRequest: (id) => live.activeRequest(id),
      continueTurn: (conversationId, input) => void live.continueTurn(conversationId, input),
    },
    remembered: (harness, nativeId) => threads.memory?.recall(harness, nativeId),
    store: () => threads.store ?? undefined,
    sendRecords: (link, paths) => catalog.sendRecords(link, paths),
    redactFin: (edge) => redactHeld(edge, variableValues.redaction()),
    arrival,
    carry: { git, scratch: join(environment.dataRoot, "moves"), outside: threadOutside, history: threadHistory, tree: threadTree, notes: threadNotes },
  })
  // Mako's own writes to the checkout (a person's edit through Files, a Git action): saved as a tool call's are.
  late.machineTracker = machineTracker
  const unwatchSaves = machineTracker && workspaceWrites.subscribe((write) => {
    if (write.paths.length) machineTracker?.saves.changed("Mako wrote files")
  })
  // Another device's turn media: only what each conversation's own records name, read from its kept copies alone.
  const conversationMedia = new ConversationMedia(turnMedia, async (conversation) => {
    const snapshot = await opened.live.historySnapshot(conversation)
    return snapshot ? { harness: snapshot.session.harness, entries: [...snapshot.base?.entries ?? [], ...snapshot.blocks] } : null
  })
  declareConversationMediaMethods(methods, conversationMedia)
  /** A Thread's newest conversation on this host, when it has one here. */
  const conversationOfThread = (thread: string): string | undefined => {
    const id = ThreadIdSchema.safeParse(thread)
    const record = id.success ? threads.store?.thread(id.data) : undefined
    return record?.sessions.flatMap((session) => threads.store?.conversationsOf(session).slice(-1) ?? []).at(-1)
  }
    late.runArtifacts = new RunArtifacts({
    media: turnMedia,
    scratch: join(environment.dataRoot, "artifacts-out"),
    sources: {
      // A machine's own Thread is the one at the top here, with nobody above it; any other is a Fin it runs.
      account: config.machineAgentFd !== undefined ? machineArtifactAccount(() => machineLink, (thread) => !threads.store?.edges().of(thread)?.parent) : deviceArtifactAccount(() => late.cloud),
      thread: (conversation) => threads.store?.journalPlacement(conversation)?.thread,
      parent: (thread) => threads.store?.edges().of(thread)?.parent,
      turn: async (conversation, window) => {
        const thread = threads.store?.journalPlacement(conversation)?.thread
        const snapshot = thread ? await opened.live.historySnapshot(conversation) : null
        return snapshot && thread ? turnOf(thread, conversation, snapshot.session.harness, snapshot.blocks, snapshot.session.cwd ?? undefined, window) : undefined
      },
      atWork: (conversation) => live.session(conversation)?.status === "running",
      reported: (thread, since) => (threads.store?.reportsOf(thread) ?? []).filter((report) => report.at >= since).flatMap((report) => report.artifacts ?? [])
        .flatMap((artifact) => (artifact.kind === "file" || artifact.kind === "screenshot" || artifact.kind === "test-run") ? [{ path: artifact.ref, kind: artifact.kind, ...(artifact.sha256 && { sha256: artifact.sha256 }), ...(artifact.label && { label: artifact.label }) }] : []),
      diff: (cwd) => branchDiff(git, cwd),
      unsaved: (cwd, paths) => unsavedPaths(git, cwd, paths),
      // A cloud machine's /tmp holds only what its own Threads made; a person's computer's holds everything's.
      changed: (cwd, startedAt) => turnChanges(git, cwd, startedAt, config.machineAgentFd !== undefined ? ["/tmp"] : []),
      finsHere: (thread) => (threads.store?.edges().children(thread) ?? []).flatMap((edge) => {
        const conversation = conversationOfThread(edge.child)
        const cwd = conversation ? live.session(conversation)?.cwd : undefined
        if (!cwd) return []
        return [{ thread: edge.child, createdAt: edge.createdAt, ...(edge.closedAt !== undefined && { closedAt: edge.closedAt }), reads: [cwd, ...(config.machineAgentFd !== undefined ? ["/tmp"] : [])] }]
      }),
      namedBy: async (thread, since) => {
        const conversation = conversationOfThread(thread)
        const snapshot = conversation ? await opened.live.historySnapshot(conversation) : null
        return snapshot ? turnWrites(snapshot.blocks.filter((entry) => (entry.at ?? 0) >= since), since) : []
      },
    },
  })
  declareRunArtifactMethods(methods, late.runArtifacts)
  // What a host before this one left to copy goes up now, from the parts the account holds.
  void late.runArtifacts.restore().catch((error: Error) => hostWarn("artifacts", "the turns left to copy weren't read back", { error: errorMessage({ error }) }))
  const peerHistory = () => {
    const store = threads.store
    const current = enrollment()
    if (!store || !current || !publicationOwner()) return
    return { store, enrollment: current, published: publication(), hidden: threads.archives.hidden(), summary: (id: string) => live.listedOne(id) }
  }
  const desktopHistory = new DesktopHistory({
    index: historyIndex,
    access: () => {
      const store = threads.store
      if (!store || !publicationOwner() || !catalog.ready()) return () => undefined
      return historyAccess({
        store, published: publication(), hidden: threads.archives.hidden(),
        summary: id => live.listedOne(id),
        moving: thread => !!movesUnderWay.of(thread),
        native: (harness, nativeId) => {
          const path = reportWindow().historyPath(harness, nativeId)
          return path ? catalog.reviewRows(new Set([path]))[0] : undefined
        },
      })
    },
    cloud: () => deviceInventory ? late.cloud : undefined,
    listed: () => cloudConversations?.listedRows() ?? [],
    folder: client => {
      const tab = workspaceClients.opened(client)?.active
      return tab?.elsewhere ? undefined : tab?.workspace
    },
    project: accountProject,
  })
  desktopHistory.declare(methods)

  const reading = new ReadingPublisher({
    cloud: deviceInventory ? late.cloud : undefined, access: peerHistory, reported: () => sessions.listed(),
    listed: () => cloudConversations?.listedRows() ?? [], stopping: shell.stopping.signal,
    read: (id, input) => opened.history.read(id, input, () => live.windowSnapshot(id), (passive) => live.coldView(id, { passive }), undefined, publication()),
  })
  const readingLooks = new SessionUploadLooks({
    look: () => reading.look(), needsRetry: () => reading.pending(),
    warn: () => hostWarn("peer-reading", "Could not check recent reading copies."),
    retryMs: UPLOADS_RETRY_MS, mostMs: UPLOADS_RECONCILE_MS,
  })
  const scheduleReading = () => void readingLooks.look()
  declareReadingSettings(methods, reading, scheduleReading)
  if (deviceInventory) {
    const stop = late.cloud?.onThreadListings?.(notice => {
      if (desktopHistory.invalidate(notice)) emit({ type: "cloud-history-invalidated" })
      if (notice === "linked" || notice !== "account-changed" && "event" in notice && notice.event.type === "sessions-listed")
        scheduleReading()
    })
    shell.stopping.signal.addEventListener("abort", () => { stop?.(); readingLooks.stop() }, { once: true })
    lookForPages = scheduleReading
  }
  if (deviceInventory && cloudConversations) {
    let catalog: ReturnType<typeof sessions.listed>
    let folders = new Set<string>()
    const sync = new ProjectSync({
      account: () => late.cloud?.sessionAccount?.()?.state,
      watch: recent => cloudConversations.watchRecentProjects(recent),
      changed: conversation => emit({ type: "project-sync-changed", conversation }),
      relist: () => cloudConversations.relist(),
      mismatch: async (request, cwd) => {
        const device = await late.cloud?.deviceId()
        const why = publicationMismatch(request, late.cloud?.accountId?.(), device, sessions.listed(), cwd)
        // The account still lists what this device no longer publishes: the account trails this device, not the reader.
        const held = why === "unlisted" && [...cloudConversations.listedRows()].some(row => row.session === request.source.session &&
          row.runsOn.kind === "device" && row.runsOn.deviceId === device && row.generation === request.source.generation)
        return held ? "unlisted-account-lists" : why
      },
      git,
      destination: request => cloudConversations.projectDevice(request),
      folders: () => {
        const latest = sessions.listed()
        if (catalog !== latest) {
          catalog = latest
          folders = new Set(latest?.flatMap(row => row.project && !row.move && row.state !== "moving" ? [row.project.folder] : []))
        }
        return folders
      },
      read: (request, identity) => devicesLink.call({ kind: "device", device: request.source.device, name: request.source.device }, "mako:project-source", deviceCallArgs(identity ? [request, identity] : [request])),
      current: async (request, cwd) => {
        const device = await late.cloud?.deviceId()
        return publishedProject(request, late.cloud?.accountId?.(), device, sessions.listed(), cwd)
      },
    }, opened.projectLinks, opened.checkouts, new ProjectAnswers(join(environment.userRoot, "project-links", "answers.json")))
    late.projectSync = sync
    sync.refresh()
    shell.stopping.signal.addEventListener("abort", () => { delete late.projectSync; sync.close() }, { once: true })
  }
  declareConversationMethods(methods, {
    toolRefusals,
    ...late.projectSync && { projectSync: late.projectSync },
    ...cloudConversations && { savedWorktree: request => cloudConversations.readSavedWorktree(request) },
    ...deviceInventory && { peerHistory },
    ...journalBackups && { journalRestore: (id: string) => journalBackups.restore(id) },
    workspacePermission: async (device, thread, digest, proof, snapshot) => {
      const denied = PEER_FILES_DENIED
      if (!deviceTrust || !(await deviceTrust.access.setting()).elsewhere) throw new Error(denied)
      for (const signed of [proof?.auth, proof?.hybrid]) {
        if (signed && (signed.cert.issuer.kind !== "device" || signed.cert.issuer.device !== device)) throw new Error(denied)
      }
      const result = await deviceTrust.trust.check({
        via: "desktop:" + device, thread, action: "mako:peer-workspace", label: "Read this Thread’s files",
        needs: "files", carried: proof, digest: async () => digest, existingOnly: !!snapshot,
      })
      if (!result.run || result.refusal === "grant-revoked") throw new Error(denied)
      const caller = (proof?.hybrid ?? proof?.auth)?.cert.issuer
      if (caller?.kind !== "device") throw new Error(denied)
      const grant = result.trust === "granted" || result.trust === "issued" ? result.grant : undefined
      if (snapshot) {
        const { request: { source, folder }, grant: id, branch, activity } = snapshot
        if (result.trust !== "granted" || !grant || grant.id !== id || grant.account !== source.account ||
            grant.device !== source.device || grant.scope.kind !== "thread" || grant.scope.thread !== thread) throw new Error(denied)
        const enabled = await cloudConversations?.worktreePermission(snapshot.request)
        const allowed = async () => {
          if (!enabled?.() || await cloudHandOffs?.checkpointsOff(folder)) {
            workspaceLog(git).note("worktree-snapshot", "source", "skipped", enabled ? "opt-out" : "unavailable")
            return false
          }
          if (!deviceTrust.trust.deviceToolCaller(device, caller.key, thread)) return false
          const now = Date.now()
          return recentWorktree(activity, now) && deviceTrust.access.elsewhere() &&
            deviceTrust.trust.operationAllowed(grant) && sessions.listed()?.some(row =>
              row.session === source.session && row.worktree?.branch === branch && worktreeActivity(row) === activity) === true
        }
        return Object.assign(allowed, { history: late.checkpointHistory, holds: (bytes: Buffer) => (variableValues.redaction()?.mask(bytes) ?? bytes) !== bytes })
      }
      return async () => (await deviceTrust.access.setting()).elsewhere &&
        (grant ? deviceTrust.trust.operationAllowed(grant) : await deviceTrust.access.protection() !== "enforce") &&
        deviceTrust.trust.pairedCaller(device, caller.key)
    },
    heldRedaction: () => variableValues.redaction(),
    // An Apex on another of the person's devices on its Fins here: held to this device's grant first.
    ...(deviceTrust && {
      agentCallTrust: (via: string, channel: string, args: Json[]) => agentCallTrust(deviceTrust, via, channel, args, (apex) => {
        const named = accountApexesOf(late.cloudConversations).find((each) => each.thread === apex)?.name
        return named ? `Apex ${named}` : "a Thread on another of your devices"
      }),
    }),
    shownFile: (conversation, path) => turnMedia.shownFile(conversation, path),
    keptMedia: (conversation, real) => conversationMedia.kept(conversation, real),
    conversations: opened,
    profiles: harnesses.profiles,
    ownCopyReady: (harness) => harnesses.updates.ready(harness),
    threads,
    workspaces,
    movers: workspaceMovers,
    lifecycle,
    telemetry,
    files: conversationFiles,
    invoke: (channel, args, client, history, correlationId) => methods.invoke(channel, args, client, history, correlationId),
    workspace,
    emit,
    accessMode: (harness) => accessChoices.mode(harness),
    used: (harness, settings) => {
      try {
        finDefaults.use(harness, settings)
      } catch (error) {
        hostWarn("agents", "the model the person used couldn't be kept for their Fins", { harness, error: error instanceof Error ? error.message : String(error) })
      }
    },
    ...(deviceArrivals && { deviceArrivals }),
    ...(arrival && {
      arrival,
      // A slot on a person's own machine (its agent says so as it starts the host): moves name the device's folder,
      // and its clone is the slot's own.
      ...(process.env.MAKO_MACHINE_SLOT === "1" && {
        slotFolders: new SlotFolders(
          () => slotFolderOf(machineWorkspace.made),
          async () => {
            const settled = await machineWorkspace.settled()
            return "path" in settled ? slotFolderOf(settled) : undefined
          },
          (harness) => {
            const resume = harnesses.host.liveDrivers.get(harness)?.resume
            return resume?.kind === "native" && resume.elsewhere !== undefined
          },
        ),
      }),
      departure: {
        git,
        records: () => machineRecords(machineLink),
        workspace: () => workspaceClients.homePath(),
        workspaceProblem: () => machineWorkspace.problem,
        blockers: (thread) => live.moves.settledBlockers(thread),
        threads: () => threads.store ?? undefined,
        moves: live.moves,
        native: (conversationId) => {
          const session = live.snapshot(conversationId)?.session
          return session?.harness && session.nativeId && session.nativePath ? { harness: session.harness, nativeId: session.nativeId, path: session.nativePath } : undefined
        },
        send: (link, paths) => catalog.sendRecords(link, paths),
        scratch: join(environment.dataRoot, "moves"),
        outside: threadOutside,
        history: threadHistory,
        tree: threadTree,
        notes: threadNotes,
      },
    }),
  })
  // A hand-over from another device that a stopped host left under way goes on where it stood.
  void deviceArrivals?.resume().catch((error: Error) => hostWarn("moves", "hand-overs from other devices couldn't be taken up again", { error: error.message }))
  declareThreadMoveMethods(methods, () => late.threadMoves)
  declareThreadActMethods(methods, () => late.threadActs)
  declareSettingsMethods(methods, () => late.settingsTool)
  declareAppearanceMethods(methods, () => late.appearanceTool)
  declareHarnessToolMethods(methods, () => late.harnessTool)
  declareMachineToolMethods(methods, () => late.machineTool)
  declareMachineSetupMethods(methods, () => late.machineSetups)
  declareDeviceSlotMethods(methods, () => late.deviceSlots, () => late.advertiser?.again())
  // Settings › Devices' "Run cloud Threads here", for another of the person's machines, said to its host; declared on
  // every host, answered where it reaches the person's other devices.
  declareMachineThreadsChoice(methods, () => machineThreadsLink && ((device, channel, args) => machineThreadsLink!.call({ kind: "device", device, name: device }, channel, args)))
  declareAutomationToolMethods(methods, () => late.automationTool)
  declareSkillToolMethods(methods, () => late.skillTool)
  declareHookToolMethods(methods, () => late.hookTool)
  declareMcpToolMethods(methods, () => late.mcpTool)
  declareConfigProposalMethods(methods, () => late.proposalCards)
  declareAgentAskMethods(methods, () => late.agentAsks)
  // `mako-host trace` and Diagnostics: this device's logs, and those of the person's paired desktops that are online.
  const stopTracing = declareTraceMethods(methods, {
    logs: [{ path: owner.logPath, source: "host" }, { path: syncdLogPath(), source: "syncd" }],
    devices: async () => late.cloud?.devices?.(),
    call: (device, channel, args) => devicesLink.call({ kind: "device", device: device.id, name: device.name }, channel, args),
    trust: () => deviceTrust?.trust,
    areas: syncAreas,
  })
  shell.stopping.signal.addEventListener("abort", stopTracing, { once: true })
  const application: Application = declareApplicationMethods(methods, {
    live,
    native,
    nativeRuns: { lifecycleWork: () => runs.lifecycleWork(), abort: (path, token) => runs.abort(path, token) },
    admission,
    updates: appUpdates,
    wake,
    leaving: (source) => {
      hostLog("host", "leaving", { source })
      return machineLeaving(source, {
        handOffs: cloudHandOffs || undefined,
        flush: (by) => late.checkpoints?.flush(by),
        enabled: async () => cloudHandOffs ? (await cloudHandOffs.onSleep()) && !(await handOffUnavailable()) : false,
        quiet: (why) => late.cloud?.leaving?.(why),
      })
    },
    jobs: shell.jobs,
    subscribed: shell.subscribed,
    emit,
    clients: () => web()?.clients() ?? [],
    finish: (action, install) => {
      install?.()
      void owner.lifecycle.stop({ kind: "request", action })
    },
    crashes,
    logPath: owner.logPath,
  })
  late.lifecycle = application.lifecycle
  // The account's other devices brought along to this host's build by themselves (`DeviceFollow`): a machine this Mac
  // set up over SSH set up again, any other device asked for its update, as this host starts, as a device comes back
  // online, and on a half-hour backstop. Never on a cloud machine, whose image the cloud keeps.
  const callDevice = (device: string, channel: string, args: JsonValue[]) => devicesLink.call({ kind: "device", device, name: device }, channel, args)
  const setups = late.machineSetups
  const deviceFollow = config.machineAgentFd === undefined && !fixtureDesk
    ? new DeviceFollow({
        self: () => ({ version: environment.version, build: environment.build.makoBuild?.id }),
        devices: async () => {
          const cloud = late.cloud
          if (!cloud?.devices || (await cloud.cloudBlocked?.().catch(() => "signed-out" as const)) === "signed-out") return undefined
          return cloud.devices()
        },
        ...setups && {
          machines: {
            known: () => setups.machines(),
            build: () => setups.build(),
            running: (device) => setups.running(device),
            again: (device, name) => setups.again(device, name, true),
            settled: (id) => setups.settled(id),
            stop: (id) => void setups.stop(id),
          },
        },
        call: callDevice,
        file: join(environment.dataRoot, "device-follow.json"),
        // Windows read it while Settings › Devices or a place picker shows (`mako:device-follow`).
        changed: () => {},
        log: (message, fields) => hostLog("device-follow", message, fields),
      })
    : undefined
  if (deviceFollow) {
    late.deviceFollow = deviceFollow
    // The first tick sweeps every device: this host just started, maybe on a new build.
    shell.jobs.every("bring the account's other devices along", 60_000, () => deviceFollow.tick(), { firstAfterMs: 45_000 })
    late.cloud?.onThreadListings?.((heard) => {
      if (heard === "linked") return void deviceFollow.sweep()
      // A device back online (the account no longer holds it quiet) is looked at then, not at the next backstop.
      const back = heard !== "account-changed" && "event" in heard && heard.event.type === "device-quiet" && heard.event.since === null ? heard.event.deviceId : undefined
      if (back) void deviceFollow.sweep([back])
    })
  }
  // This device's update, asked from another of the person's devices; and another's, asked from here (the place picker).
  declarePlaceUpdateMethods(
    methods,
    {
      updates: appUpdates,
      lifecycle: application.lifecycle,
      self: { version: environment.version, build: environment.build.makoBuild?.id ?? setUpBuild(environment.appRoot), revision: environment.build.makoBuild?.revision, builtAt: environment.build.makoBuild?.builtAt },
      ...deviceFollow && { follow: () => deviceFollow.state() },
    },
    callDevice,
  )
  opened.share((event) => {
    sessions.event("event", event)
    if (!shell.closing()) web()?.conversationEvent(event)
  })

  // The plugins folder is followed for the windows, which are told when it changes: while one is subscribed, and not
  // otherwise, as a watch nobody hears kept the watcher's child alive on a host with no window and no project. A
  // window that subscribes after a while with none is told once, having heard nothing of what changed meanwhile.
  if (!fixtureDesk) {
    let plugins: ReturnType<typeof watchPluginChanges> | undefined
    let unheard = false
    const follow = (subscribed: boolean) => {
      if (subscribed && !plugins) {
        const watching = watchPluginChanges(environment.dataRoot, emit, (root, changed) =>
          watchBackend(root, [], { events: changed, dropped: changed, gone: changed, muted: (muted) => { if (!muted) changed() } }, { kind: "directory" }))
        plugins = watching
        void watching.ready.catch((error) => {
          if (!shell.closing()) hostWarn("plugins", "plugin changes could not be followed", { error: error instanceof Error ? error.message : String(error) })
        })
        if (unheard) emit({ type: "plugins-changed" })
        unheard = false
      } else if (!subscribed && plugins) {
        const ending = plugins
        plugins = undefined
        unheard = true
        void ending.close().catch(() => {})
      }
    }
    const unfollow = shell.subscribed.onChange(follow)
    follow(shell.subscribed.on)
    // Register before readiness: a stop during subscription still joins the late release.
    shell.stopping.register("plugin calls", () => {
      unfollow()
      return plugins?.close()
    })
  }
  const builds = config.development ? watchOwnBuild(devHostBuildDirectories(environment.appRoot), emit) : []
  appUpdates.start()
  linuxUpdates?.start((name, everyMs, run, firstAfterMs) => shell.jobs.every(name, everyMs, run, { firstAfterMs }))
  trace("updates ready")
  // The last host's readings paint first; this host's own run a few seconds
  // behind startup, and hourly for the public versions.
  await harnesses.updates.load()
  trace("harness versions read")
  // A machine reads its harnesses' versions as it warms (`warm`), before its image's snapshot: the next reading is due
  // in an hour, not seconds into a copy's first start.
  if (!fixtureDesk) harnesses.updates.start(shell.jobs, config.machineAgentFd !== undefined ? { firstAfterMs: 60 * 60_000 } : {})
  // Mako's copy of each harness the person already uses (theirs is installed, or Mako ran an older copy here), put in
  // place once startup has settled, one at a time; and copies no Mako here runs any more, gone.
  if (pinnedBuilds) shell.jobs.every("harness-builds", 6 * 60 * 60_000, () => fetchOwnCopies(pinnedBuilds, harnesses.updates), { firstAfterMs: 20_000 })
  void workspaceAutomations.start().catch((error: Error) => hostWarn("automations", "automations couldn't start", { error: error.message }))
  void telemetry.started(shell.jobs, performance.now())

  // One pre-drain phase for every owner that can wait on a process, a peer or the network.
  // Local stores stay open until both these cancellations and the calls using them have settled.
  const outside = {
    "provider connection checks": async () => { await Promise.all(providerHost.connections.list().map((connection) => connection.stop?.())) },
    "account sign-ins": () => harnesses.logins.stop(),
    "native starts": () => runs.stop(),
    "profile discovery": () => harnesses.profiles.stop(),
    "provider discovery": () => providerHost.discovery.stop(),
    "live conversations": () => opened.stop(),
    "Git commands": () => git.close(),
    "application updates": () => application.dispose(),
    "cloud continuations": () => cloudContinues?.close(),
    "cloud calls": () => late.cloud?.stop(),
    "builds": () => { for (const build of builds) build.close() },
    // Control closes the sessions with the rest of what it runs; never loaded, they are closed here.
    "browser and computer calls": async () => {
      const opened = await control.started()?.catch(() => undefined)
      if (opened) return opened.stop()
      await controlSessions.close()
    },
    "file calls": () => files.stop(),
    "workspace automations": () => {
      workspaceAutomations.stop()
      automationCloud?.stop()
      automationThreads?.close()
    },
    "harness updates": () => harnesses.updates.stop(),
    "catalog calls": () => catalog.stop(),
    "thread titles": () => late.titles?.close(),
  } satisfies Record<string, () => void | Promise<void>>
  for (const [name, cancel] of Object.entries(outside)) shell.stopping.register(name, cancel)
  // A moment after the host answers its first clients, so a window's opening calls aren't behind a package's load.
  setTimeout(() => warmLaunch("the host is ready"), WARM_AFTER_READY_MS).unref()
  trace("methods declared")
  hostLog("domains", "core steps", { steps: coreSteps.join(", ") })

  return {
    route: async (channel, args) => {
      // A window whose folder is a conversation's on its machine reads and changes it there, and is told what only
      // this Mac can do.
      const attachment = localStageRead(staged, channel, args)
      if (attachment) return { handled: true, value: encodeRuntimeValue(await withHost(host => host.readStaged(attachment))) }
      const tab = workspaceClients.opened(hostClient())?.active
      const elsewhere = tab?.elsewhere
      if (tab && elsewhere) {
        // The peer owns the path. Never watch a local file of the same name.
        if (channel === "mako:watch-file") return { handled: true, value: undefined }
        // Its folder opens in an editor or Finder only where this Mac keeps a copy: the worktree of a Thread moved from
        // here, which follows each cloud turn.
        const opened = channel === "mako:open-in-editor" || channel === "mako:reveal" ? OPENED_PATH.safeParse(args) : undefined
        if (opened?.success && within(tab.workspace, opened.data[0])) {
          const cloudThread = await cloudConversations?.cloudThreadOf({ conversationId: elsewhere.conversation })
          if (cloudThread === undefined || !(await late.cloudFollow?.state(cloudThread))) throw new Error(openElsewhereWords(elsewhere.where))
        }
        if (answeredElsewhere(channel, args, tab.workspace) || ((channel === "mako:board-pull" || channel === "mako:board-issue") && cloudBoards.opens(args, tab.workspace))) {
          const answered = await elsewhere.call(channel, args)
          if (tab.elsewhere !== elsewhere || workspaceClients.opened(hostClient())?.active !== tab)
            throw new Error("The active project changed. Try again in the selected Thread.")
          // Its Thread came back: the folder is this Mac's again, and this host answers it.
          if (answered !== "here") {
            if (channel === "mako:project-board") cloudBoards.heard(tab.workspace, answered.value)
            return { handled: true, value: answered.value }
          }
        }
      }
      if (channel === "mako:thread-archive" && cloudArchives && cloudConversations && cloudReturns) {
        // A cloud Thread's archive is its own object's, never a key here: archived or restored there, for every device.
        // SAFETY: the dispatcher parsed this call's arguments with `mako:thread-archive`'s schema before routing it.
        const [command] = args as [ArchiveCommand]
        const identity = lifecycle.identity(command.target)
        const cloudThread = await cloudConversations.cloudThreadOf(identity)
        if (cloudThread) {
          const cloud = await archiveInCloud(cloudThread, command)
          return { handled: true, value: encodeRuntimeValue({ ...threads.archives.snapshot(), cloud } satisfies ArchiveAnswer) }
        }
        // Another device's Session is archived by that device: its list drops it everywhere, and nothing here keeps it.
        if (identity.conversationId && (await cloudConversations.archiveOnOwner(identity.conversationId, command)))
          return { handled: true, value: encodeRuntimeValue(threads.archives.snapshot() satisfies ArchiveAnswer) }
      }
      if (channel === "mako:thread-return" && cloudReturns) {
        // SAFETY: the dispatcher parsed this call's arguments with `mako:thread-return`'s schema before routing it.
        const [conversationId, move, options] = args as [string, string, ThreadReturnOptions | undefined]
        // Toward another of the person's devices: relayed there, and that device takes the Thread.
        const target = options?.to ? await returnTarget(options.to.name) : undefined
        if (target && "why" in target) return { handled: true, value: encodeRuntimeValue({ kind: "stayed", reason: target.why } satisfies ThreadReturnOutcome) }
        if (target && "device" in target) return { handled: true, value: encodeRuntimeValue(await returnOn(target, conversationId, move)) }
        return { handled: true, value: encodeRuntimeValue(await cloudReturns.bringBack(conversationId, move, options?.project !== undefined ? { project: options.project } : {})) }
      }
      if (channel === "mako:thread-harness-check" && cloudMoves) {
        // SAFETY: the dispatcher parsed this call's arguments with `mako:thread-harness-check`'s schema before routing it.
        const [conversationId] = args as [string]
        return { handled: true, value: encodeRuntimeValue(await cloudMoves.harnessCheck(conversationId)) }
      }
      if (cloudContinues) {
        if (channel === "mako:thread-continue-offer") {
          // SAFETY: the dispatcher parsed this call's arguments with `mako:thread-continue-offer`'s schema before routing it.
          const [conversationId] = args as [string]
          return { handled: true, value: encodeRuntimeValue(await cloudContinues.offer(conversationId)) }
        }
        if (channel === "mako:thread-continue") {
          // SAFETY: the dispatcher parsed this call's arguments with `mako:thread-continue`'s schema before routing it.
          const [conversationId, op] = args as [string, string]
          return { handled: true, value: encodeRuntimeValue(await cloudContinues.press(conversationId, op)) }
        }
        if (channel === "mako:continue-readings") return { handled: true, value: encodeRuntimeValue(cloudContinues.readings()) }
      }
      if (keepAwake) {
        if (channel === "mako:keep-awake") return { handled: true, value: encodeRuntimeValue(await keepAwake.state()) }
        if (channel === "mako:keep-awake-set") {
          // SAFETY: the dispatcher parsed this call's arguments with `mako:keep-awake-set`'s schema before routing it.
          const [change] = args as [Partial<KeepAwakeSettings>]
          return { handled: true, value: encodeRuntimeValue(await keepAwake.set(change)) }
        }
      }
      if (cloudConversations && (channel === "mako:cloud-thread-machine" || channel === "mako:cloud-keep-awake")) {
        // SAFETY: the dispatcher parsed this call's arguments with the channel's schema before routing it.
        const [conversationId, until] = args as [string, number | null | undefined]
        const machine = channel === "mako:cloud-keep-awake" ? await cloudConversations.keepAwake(conversationId, until ?? null) : await cloudConversations.threadMachine(conversationId)
        return { handled: true, value: encodeRuntimeValue(machine ?? null) }
      }
      if (cloudConversations && channel === "mako:cloud-machine-time") return { handled: true, value: encodeRuntimeValue(await cloudConversations.machineTime()) }
      if (cloudConversations && channel === "mako:cloud-desktop") {
        // SAFETY: the dispatcher parsed this call's arguments with `mako:cloud-desktop`'s schema before routing it.
        const [conversationId, on] = args as [string, boolean | undefined]
        return { handled: true, value: encodeRuntimeValue((await cloudConversations.desktop(conversationId, on)) ?? null) }
      }
      // A Thread another device runs is moved by that device, wherever to: asked of it through the account.
      if (channel === "mako:thread-move" || channel === "mako:thread-move-check") {
        const owner = await cloudConversations?.route(channel, args)
        if (owner?.handled) return owner
      }
      if (channel === "mako:thread-move-check" && cloudMoves) {
        // SAFETY: the dispatcher parsed this call's arguments with `mako:thread-move-check`'s schema before routing it.
        const [conversationId, to] = args as [string, MoveTarget]
        return { handled: true, value: encodeRuntimeValue(await cloudMoves.check(conversationId, to)) }
      }
      if (channel === "mako:thread-move" && cloudMoves) {
        // SAFETY: the dispatcher parsed this call's arguments with `mako:thread-move`'s schema before routing it.
        const [conversationId, move, handOff, to] = args as [string, string, ThreadHandOff | undefined, ThreadMoveTarget | undefined]
        if (!to?.withFins) late.agentAsks?.retire(conversationId, "move")
        const desktopRead = !hostClient().startsWith(GATEWAY_CLIENT) && !hostSocketCall()?.sessionProof
        return { handled: true, value: encodeRuntimeValue(await cloudMoves.move(conversationId, move, handOff, to ? { to, desktopRead } : {})) }
      }
      if (cloudHandOffs) {
        if (channel === "mako:handoff-candidates") return { handled: true, value: encodeRuntimeValue(await cloudHandOffs.candidates()) }
        if (channel === "mako:handoff-settings") return { handled: true, value: encodeRuntimeValue(await cloudHandOffs.settings()) }
        if (channel === "mako:handoff-settings-set") {
          // SAFETY: the dispatcher parsed this call's arguments with `mako:handoff-settings-set`'s schema before routing it.
          const [onSleep] = args as [boolean]
          return { handled: true, value: encodeRuntimeValue(await cloudHandOffs.setOnSleep(onSleep)) }
        }
        if (channel === "mako:handoff-settings-change") {
          // SAFETY: the dispatcher parsed this call's arguments with `mako:handoff-settings-change`'s schema before routing it.
          const [change] = args as [HandOffChange]
          const settings = await cloudHandOffs.change(change)
          // Turned off: what this Mac kept in the account goes with it.
          if (change.checkpoints === false) void late.checkpoints?.forgetAll().catch((error: Error) => hostWarn("checkpoints", "cloud checkpoints weren't all let go as they were turned off", { error: error.message }))
          return { handled: true, value: encodeRuntimeValue(settings) }
        }
        if (channel === "mako:cloud-checkpoints") {
          const listed = (await late.checkpoints?.list())?.threads ?? []
          // The account's Threads are this host's by ID: each one's title, from this store when it keeps it.
          const ids = listed.map((each) => ThreadIdSchema.safeParse(each.thread).data)
          const titles = threads.store?.titlesOf(ids.filter((id) => id !== undefined))
          const items: CloudCheckpointItem[] = listed.map((each, at) => {
            const title = ids[at] && titles?.get(ids[at])?.title
            return { thread: each.thread, ...title && { title }, at: each.at, bytes: each.bytes, changed: each.changed, unpushed: each.unpushed, left: each.left }
          })
          return { handled: true, value: encodeRuntimeValue(items) }
        }
        if (channel === "mako:cloud-checkpoints-delete") {
          // SAFETY: the dispatcher parsed this call's arguments with `mako:cloud-checkpoints-delete`'s schema before routing it.
          const [thread] = args as [string | undefined]
          if (thread) await late.checkpoints?.forget(thread, true)
          else await late.checkpoints?.forgetAll()
          return { handled: true, value: encodeRuntimeValue(true) }
        }
        if (channel === "mako:handoff-away-held") {
          // A window opening after startup missed the steps that restored these holds. Only that window needs them.
          for (const held of cloudMoves?.heldMoves() ?? []) web()?.event({ type: "thread-move-step", ...held }, hostClient())
          return { handled: true, value: encodeRuntimeValue(heldConversations(late.awayNotes?.held() ?? [])) }
        }
        if (channel === "mako:handoff-run-here") {
          // SAFETY: the dispatcher parsed this call's arguments with `mako:handoff-run-here`'s schema before routing it.
          const [conversationId] = args as [string]
          const thread = threads.store?.journalPlacement(conversationId)?.thread
          const sessions = thread ? (threads.store?.threadSessions(thread) ?? []).map((each) => each.session) : []
          return { handled: true, value: encodeRuntimeValue((await late.awayNotes?.runHere(sessions)) ?? 0) }
        }
        if (channel === "mako:handoff") {
          // SAFETY: the dispatcher parsed this call's arguments with `mako:handoff`'s schema before routing it.
          const [handOff, why] = args as [string, "quit"]
          return { handled: true, value: encodeRuntimeValue(await cloudHandOffs.handOff(handOff, why)) }
        }
      }
      const cloud = await cloudConversations?.route(channel, args)
      return cloud?.handled || cloud?.local ? cloud : opened.route(channel, args)
    },
    presentHistory: (value) => opened.history.present(value),
    file: (request, client = "web") => withHostClient(client, () => readWindowFile(request, withHost, renditions, owned)),
    signedFile: (request) => withHostClient("gateway:files", () => readSignedFile(request, renditions, owned)),
    peerAgents: (pids) => {
      const lineage = new Set(pids)
      return children.processes().flatMap((child) => {
        if (!lineage.has(child.pid)) return []
        const session = live.session(child.owner)
        // A harness process of a conversation this host runs, at its access; one it can't read is held to asking.
        const bound = apiRunOfConversation(child.owner)
        return session ? [{ conversation: child.owner, access: sessionAccessTier(session) ?? "ask", ...(bound && { apiRun: bound.name }) }] : []
      })
    },
    conversationOfSession: (session) => threads.store?.conversationsOf(session).at(-1),
    sessionLive: (session) => {
      const conversation = threads.store?.conversationsOf(session).at(-1)
      return conversation !== undefined && late.archivedHere?.(conversation) !== true
    },
    disconnected: (client) => {
      workspaceMovers.outputHints?.reconcile()
      desktopHistory.disconnect(client)
      cloudConversations?.disconnected(client)
      void workspaceClients.release(client)
    },
    // The desktop app attaching is a use of control, whose channel answers it: the request waits for the load.
    desktop: (request, response) => {
      void control.load("the desktop app attached").then((opened) => opened.desktop.attach(request, response), () => {
        response.writeHead(503, { connection: "close" }).end()
      })
    },
    openControl: openControlNow,
    // Every window asks which simulators there are as it opens, to offer its Simulator panel or not. Only a Mac runs
    // any, and only a cloud Thread's machine borrows one: anywhere else there are none for the person, which a window
    // hears without control loading to say so. An agent's own asking, and another device's, go to control.
    knownWithoutControl: (channel, args) => {
      if (channel !== "mako:simulators-list" || onMac() || borrowedSimulators) return undefined
      // SAFETY: the dispatcher parsed this call's arguments with `mako:simulators-list`'s schema before asking.
      const [caller] = args as [SimulatorCaller]
      if (caller.kind !== "person" || caller.via) return undefined
      return encodeRuntimeValue({ hosts: [], simulators: [], consent: "allowed" } satisfies SimulatorsListed)
    },
    /**
     * On a cloud machine, before it says it's ready: every heavy package a start loads, and each harness's version,
     * which runs its binary. A snapshot taken after, as the machine image's is, wakes with all of it loaded: modules
     * in the host's memory, binaries in the page cache. A copy's start loaded them cold, a second or more each.
     */
    warm: async () => {
      const loads = Object.entries(heavy).filter(([key]) => key !== "keyring").map(([, lazy]) => lazy.load("warm the machine").then(() => lazy.name))
      const loaded = (await Promise.allSettled(loads)).flatMap((result) => (result.status === "fulfilled" ? [result.value] : []))
      await harnesses.updates.refresh().catch(() => undefined)
      // And every harness's MCP servers, two listed by running their CLIs. Not the harnesses' binaries whole: a copy
      // restores memory as it's touched, and one harness's handshake on a copy of an image that held every binary took
      // 1.4 to 3.0 s, against 0.4 to 2.6 s on one that didn't (2026-10-20).
      await tools.mcp.discover(homedir()).catch(() => undefined)
      return [...loaded, "harness versions", "MCP servers"]
    },
    installCloudSignIns: async (signIns, place, accounts, wanted) => {
      if (wanted) machineAccounts?.connect(wanted)
      const placed = machineAccounts ? machineAccounts.given(signIns, accounts) : signIns
      const installed = await installCloudSignIns(providerHost.accountCapabilities, placed, place)
      machineAccounts?.installed(installed)
      machineSignIns = installed
      // What each harness can run as just changed: Settings and new Threads read it again, once no start is waiting.
      // A start reads its own harness's profile under its new sign-in itself. On a machine, sign-ins come as it
      // enrols, just before its first start, and every harness's discovery at once doubled that start (2026-10-20).
      void shell.foreground.idle().then(() => harnesses.profiles.all(true)).catch(() => undefined)
      // Work a harness held on a sign-out goes on with what the account just gave: a machine can't renew an access token
      // the account's refresher retired, and waiting for the person to press Resume was "log in again" (2026-11-30).
      for (const install of installed)
        if (install.status === "installed") void late.conversations?.live.signInsRenewed(install.harness).catch((error: Error) => hostWarn("machine", "held work didn't go on with the account's sign-in", { harness: install.harness, error: error.message }))
      return installed
    },
    prefetchStart: async (harness) => {
      // Beside the harness's own: what every start loads into the host first, Mako's MCP servers.
      void late.agentServers?.warm().catch((error: Error) => hostWarn("machine", "Mako's MCP servers weren't warmed", { error: error.message }))
      return harnesses.host.liveDrivers.runAhead(harness, (await harnesses.tools.account(harness)).env, homedir())
    },
    prefetchSignedIn: async (harness) => harnesses.host.liveDrivers.signedInAhead(harness, (await harnesses.tools.account(harness)).env),
    /**
     * Every harness's MCP servers as a start in `path` reads them. Codex and Grok list theirs by running their CLIs,
     * 1.5 to 3.5 s on a copy (2026-10-20); a copy of a base made after this finds the listing in its host's memory,
     * and its user root's file (`mcpListingsPath`), kept while nothing either CLI reads has changed.
     */
    prepareFolder: async (path, setup) => {
      await tools.mcp.discover(path)
      // Asked for (protocol 13), the setup's base steps, so every Thread started from the snapshot finds them done.
      if (!setup) return undefined
      const processes = workspaces.processes
      const asked: Parameters<typeof runBaseSetup>[0] = { git, path, env: process.env, approvals: recipeApprovals }
      if (setup.version !== undefined && setup.recipe !== undefined) asked.given = { version: setup.version, recipe: setup.recipe }
      if (processes) asked.done = { read: async (checkout) => (await processes.prepared(checkout)).done, save: (checkout, done) => processes.savePrepared(checkout, { done }) }
      return runBaseSetup(asked)
    },
    refreshMachine: async (path, why) => {
      const run = await checkoutRefreshes.run(path, why)
      if (!run) return undefined
      const refreshed: MachineRefresh = { at: new Date(run.at).toISOString(), why, ok: run.ok, ms: run.ms }
      const failed = failedWords(run)
      if (failed) refreshed.failed = failed
      return refreshed
    },
    machineLinked: async (link) => {
      machineLink = link
      if (link) usageDigest.linked()
      // Linked, or its credential renewed: the notices a Fin here kept for its Apex go now, not at their next retry.
      if (link) late.conversations?.agents?.accountLinked()
      if (link) machinePeers?.linked()
      preferences.bind(machinePreferences(() => machineLink))
      if (link) void preferences.sync()
      if (link) machineRules?.linked()
      await catalog.syncRecords(machineRecords(link) ?? null)
    },
    restoreMachineSave: async (link, generation) => machineTracker?.restore(link, generation),
    machineSaves: machineTracker && {
      working: (busy) => machineTracker?.saves.working(busy),
      settle: (why) => machineTracker?.saves.settle(why) ?? Promise.resolve(),
    },
    machineArtifacts,
    machineWorkspaceFailed: (problem, reason) => machineWorkspace.failed(problem, reason),
    machineCarriedFiles: (files) => {
      machineCarried = files
    },
    openMachineWorkspace: async (path, folder) => {
      // The person's rules for the project, read before its Thread's first turn.
      void machineRules?.read(path)
      await workspaceClients.home(path)
      await workspaceAutomations.opened(path)
      machineWorkspace.opened(path, folder)
    },
    media: controlVideoMedia(() => control.current()?.previews),
    activeWork: () => application.lifecycle.snapshot().work.length > 0,
    deskBrowsing: () => control.current()?.deskBrowsing() ?? false,
    // A Fin's notice on its way to the account is work too, though no turn runs: its machine isn't paused mid-post.
    // So is a turn's artifacts going up: the machine pauses only once they're kept (`RunArtifacts`).
    work: () => [...application.lifecycle.snapshot().work, ...(late.conversations?.agents?.posting() ? [NOTICE_WORK] : []), ...(late.runArtifacts?.copying() ? [ARTIFACTS_WORK] : [])],
    sessions,
    lifecycleBlocked: () => application.lifecycle.blocked,
    async stop() {
      // A stop that runs long says where it is and what it waits on, so a host killed for it leaves the reason logged.
      let step = "waiting for a handoff under way"
      // A shutdown's handoff goes on as the system stops the host: what it still sends to the cloud, its hold at most.
      await cloudHandOffs?.underWay(Date.now() + SHUTDOWN_HOLD_MS)
      step = "closing the record of changes"
      /** What the stop's drain still waits on, by name, for the line a slow one writes. */
      const waiting = new Set<string>()
      const named = <T>(name: string, work: Promise<T>) => {
        waiting.add(name)
        return work.finally(() => waiting.delete(name))
      }
      const slow = STOP_SLOW_MS.map((ms) => setTimeout(() => hostWarn("lifecycle", "stopping is slow", {
        ms, step, on: shell.work.openWork?.().join(", ") || "no named work",
        ...waiting.size && { waiting: [...waiting].join(", ") },
        ...shell.stopping.stillStopping().length && { cancelling: shell.stopping.stillStopping().join(", ") },
      }), ms))
      try {
        jobs.stop()
        // Settings scans are among the calls we drain. Cancel them before waiting for those calls.
        workspaces.retention?.close()
        machineTracker?.saves.stop()
        unwatchSaves?.()
        const callsDrained = methods.close()
        const outsideDrained = shell.stopping.stop()
        void outsideDrained.catch(() => {})
        wake.stop()
        repositories.stop()
        sleepHandOff?.stop()
        keepAwake?.stop()
        step = "waiting for the calls under way and the providers' drains"
        const drained = await Promise.allSettled([named("calls under way", callsDrained), named("outside work", outsideDrained), named("telemetry", telemetry.close()), named("usage", (usageDigest.close(), usage.close()))])
        // Turn-end marks, effects and bounds still arrive while outside work and host calls drain.
        unfollowEffects?.()
        unfollowBounds?.()
        unfollowBuilds()
        unfollowMcpSetup?.()
        mcpSignIns.close()
        step = "closing the record of changes"
        await late.attribution?.close().catch((error: Error) => hostWarn("attribution", "the journal did not close cleanly", { error: error.message }))
        const failedDrains = drained.flatMap(result => result.status === "rejected" ? [result.reason] : [])
        if (failedDrains.length) throw new AggregateError(failedDrains, "Host calls or outside work did not drain cleanly", { cause: failedDrains[0] })
        // Deliver their stopping answers before the socket's generic reconnect farewell.
        await new Promise<void>((resolve) => setImmediate(resolve))
        shell.closeSocket()
        step = "closing the conversations"
        sessions.close()
        const cloudKept = cloudConversations?.dispose()
        late.agentServers?.close()
        threads.close()
        await workspaces.close()
        await secrets.close?.()
        conversationFiles.close()
        turnMedia.close()
        void workspaceClients.dispose()
        // What an owner left running ends with the host rather than outliving it; children that exited while stopping
        // have left the registry by now.
        step = "ending what providers left running"
        await children.end()
        for (const stop of unfollow) stop()
        step = "writing what it kept"
        await Promise.all([unknown.flush(), mismatches.flush(), cloudKept])
      } finally {
        sessions.close()
        for (const timer of slow) clearTimeout(timer)
      }
      hostLog("lifecycle", "stopped")
    },
  }
}

/** Where a cloud machine's Thread's session records are kept at the gateway, as the machine reaches them. */
function machineRecords(link: MachineGatewayLink | null): RecordsLink | undefined {
  if (!link) return undefined
  const records = new URL(`/v1/machines/${encodeURIComponent(link.machine)}/records`, link.gatewayUrl).toString()
  return { id: records, base: records, authorization: `Bearer ${link.credential}` }
}

/**
 * Answers "is the host I am talking to current?" without guessing: in dev,
 * the moment a rebuild of this host lands on disk, every window says so. The
 * renderer hot-reloads through Vite; the host cannot, and pretending
 * otherwise is how stale builds get debugged for an hour.
 */
function watchOwnBuild(directories: readonly string[], emit: (event: HostEvent) => void): FSWatcher[] {
  let told = false
  const rebuilt = (_change: string, file: string | null) => {
    if (told || !file?.endsWith(".js")) return
    told = true
    setTimeout(() => emit({ type: "notice", level: "info", message: "Mako's engine was rebuilt — run Restart Mako from the palette to load it." }), 500)
  }
  return directories.flatMap((directory) => {
    try {
      return [watch(directory, { recursive: true }, rebuilt)]
    } catch (error) {
      hostWarn("host", "own build not watched", { directory, error: error instanceof Error ? error.message : String(error) })
      return []
    }
  })
}

/**
 * The deliberate Apexes the account lists (`ListedSession.apex`), each with where it runs as the list says it: a
 * device by its name where this host knows it, or the cloud, and since when its device has been quiet.
 */
function accountApexesOf(cloud: { listedRows(): Iterable<ListedSession>; summaries(): LiveSummary[] } | undefined): AccountApex[] {
  if (!cloud) return []
  const summaries = new Map(cloud.summaries().map((summary) => [summary.session.id, summary]))
  return [...cloud.listedRows()].flatMap((row): AccountApex[] => {
    if (!row.apex) return []
    const summary = summaries.get(row.session)
    const description = row.apex.description ?? row.apex.purpose
    return [{
      session: row.session,
      thread: row.thread,
      name: row.apex.name,
      ...(description && { description }),
      place: row.runsOn.kind === "cloud" ? { kind: "cloud" } : { kind: "device", device: row.runsOn.deviceId, ...(summary?.elsewhere && { name: summary.elsewhere }) },
      ...(summary?.quietSince !== undefined && { quietSince: summary.quietSince }),
      working: row.state === "working",
      ...(row.project?.folder && { folder: row.project.folder }),
    }]
  })
}

/** Each harness's installed version as `mako:harness-updates` reads it, for a machine set up from here. */
const InstalledHarnessesSchema = z.lazy(() => z.record(z.string(), z.object({ installed: z.string().optional() }).loose()))

/** The slot's folder from the agent's word: where the clone is, and the folder moves name for it, when it said one. */
function slotFolderOf(made: { path: string; asked?: string } | undefined): SlotFolder | undefined {
  return made?.asked === undefined ? undefined : { asked: made.asked, path: made.path }
}


/**
 * Threads linked to GitHub issues, and the watch that marks one Done as its issues close (`IssueLinks`). Each issue
 * is read in the home folder, where `gh` uses the signed-in login, as a conditional REST GET (`readIssue`); a rate
 * limit holds the issue until GitHub says. The job needs a window watching and a link to watch.
 */
function openIssueLinks(store: ThreadStore, jobs: HostJobs, subscribed: JobDemand, emit: (event: HostEvent) => void): IssueLinks {
  const linked = jobs.demand("a Thread is linked to a GitHub issue")
  const links = new IssueLinks({
    store,
    read: async (repository, number) => {
      try {
        return (await readIssue(githubApi, homedir(), repository, number))?.reading ?? null
      } catch (error) {
        if (error instanceof GitHubRateLimitError) return { limitedUntil: error.retryAt }
        throw error
      }
    },
    emit,
    watching: (on) => linked.set(on),
    now: Date.now,
  })
  jobs.every("linked GitHub issues", ISSUE_WATCH_EVERY_MS / 4, () => links.tick(), { needs: [subscribed, linked] })
  links.refresh()
  return links
}

/** This device's direct routes as its environment sets them: off, or on the addresses a proof names, or its own. */
function directRoutesOf(env: NodeJS.ProcessEnv) {
  const named = env.MAKO_DIRECT_ADDRESSES?.split(",").map((address) => address.trim()).filter(Boolean)
  return { off: env.MAKO_DIRECT_ROUTES === "0", ...(named?.length && { addresses: () => named }) }
}
