import { TidyStorageReview } from "./tidy-storage.js"
import { declareDoneMethods } from "./done-methods.js"
import { inspectDoneScratch } from "./done-scratch.js"
import { checkoutRecovery, inspectDone } from "./done-checkout.js"
import { DoneRetirement } from "./done-retirement.js"
import type { ThreadMarkEntry } from "../contracts/thread-marks.js"
import type { PullRequest } from "../contracts/git-workspace-search.js"
import { RecipeRefresh } from "./setup-runs.js"
import type { PriorityClass } from "../contracts/leases.js"
import { AppDataRetention } from "./app-data-retention.js"
import { ColdWorktrees } from "./cold-worktrees.js"
import { openFilePaths, windowsTreeFiles, type OpenFiles } from "./open-files.js"
import { ColdCheckpoints, retiredCounts, savedWorktrees, type ColdAccountReader } from "./cold-checkpoint-store.js"
import { turnOf } from "../base/poll-answers.js"
import { ThreadScratch, threadArchived, SCRATCH_PASS_MS, threadDataAncestorsClosed } from "./thread-scratch.js"
import { declareThreadScratchMethods } from "./thread-scratch-methods.js"
import { FOOTPRINT_PASS_MS, footprintOwners, ThreadFootprints } from "./thread-footprints.js"
import { footprintNoticeWords } from "../contracts/thread-footprint.js"
import { AppOutputHints } from "./app-output-hints.js"
import type { BuildSlots } from "./build-slots.js"
import { sessionAccessTier } from "../contracts/access.js"
import { closedFinished, edgeStopped } from "../contracts/agents.js"
import type { GitHubPerson } from "../contracts/github-person.js"
import type { PullRequestsAs } from "../contracts/github-authorship.js"
import type { Git } from "@mako/git"
import { realpathSync } from "node:fs"
import { present } from "../base/present.js"
import { rm, stat, statfs } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { declareSessionMethods, type SessionMethodsDeps } from "./session-methods.js"
import type { MethodTable } from "../base/methods.js"
import type { HostJobs, JobDemand } from "../base/host-jobs.js"
import { TreeWalks } from "./tree-walks.js"
import { WorktreeRetention, WORKTREE_RETENTION_MS } from "./worktree-retention.js"
import { SUMMARY_PASS_MS } from "./thread-worktrees.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { onMac, onWindows } from "../base/platform.js"
import type { ThreadStore, ThreadLifecycle } from "../threads/index.js"
import { portListening, ThreadEnvironments } from "./thread-environment.js"
import { processTable, ThreadProcesses } from "./thread-processes.js"
import { WaitRuns } from "./wait-runs.js"
import type { KeptServers } from "./kept-servers.js"
export { KeptServers } from "./kept-servers.js"
export { pause, tail, type WaitRuns, type WaitTry } from "./wait-runs.js"
import { SAMPLER_TICK_MS, SAMPLER_UNWATCHED_MS, ThreadAppSampler } from "./app-sampler.js"
import type { MoveLedger } from "./worktree-move.js"
export type { PlannedCheckout } from "./thread-worktrees.js"
import { ThreadWorktreeService, type CheckoutConversations } from "./thread-worktrees.js"
import { moveHold, moveSource, ThreadWorktreeMoves } from "./thread-worktree-moves.js"
import { WorkspaceMoves } from "./moves.js"
import { WorktreeLeaves } from "./worktree-leaves.js"
import { moveablePlace, registerWorkspaceTools, repositoryPlace, workspaceTools } from "./tools.js"
import { projectRecipe, type RecipeAccounts, type RecipeWhere } from "./thread-recipe.js"
import type { RecipeApprovals } from "./recipe-approvals.js"
export { BuildSlots } from "./build-slots.js"
export { freeMemory } from "../base/machine-load.js"
export { InstructionFiles } from "./instruction-files.js"
export { RecipeAccounts } from "./thread-recipe.js"
export { declareRecipeApprovalMethods, RecipeApprovals } from "./recipe-approvals.js"
import { CheckoutHeadService } from "./checkout-heads.js"
import { PlanBuilds } from "./plan-builds.js"
import { beginTrace, listeningPorts, TraceRefresh } from "./app-probe.js"
import { AgentPorts } from "./agent-ports.js"
import { hostStopping } from "../base/host-scope.js"
import { childProcessReader, type ProcessReader, type WatchBackend } from "./watch-backend.js"
import { LinkWrites } from "./link-writes.js"
import type { LiveHistory } from "./live-history.js"
import type { WatchedTrees } from "./watched-trees.js"
export { WatchedTrees } from "./watched-trees.js"
export { threadArchived } from "./thread-scratch.js"
export { tidyReviewer } from "./tidy-finished-work.js"
export { sessionRetentionDays } from "./worktree-retention.js"
import { commandEnvironment, environmentTools, registerEnvironmentTools, type EnvironmentTools } from "./environment-tools.js"
import { registerVariableTools, type ProjectVariables, type VariableAsking } from "./project-variables.js"
import { spareInstaller } from "./spare-install.js"
import { isSpareCheckout, ownBytes } from "./worktree-carry.js"
import { CheckoutBorrowing } from "./checkout-borrowing.js"
import { SharedInstalls } from "./shared-installs.js"
import { AppKeySchema, type AppKey } from "../contracts/thread-environments.js"
import { pathInside } from "../contracts/worktree-paths.js"
import { scratchBudgetBytes } from "../contracts/storage.js"
import { worktreeCheckout, type SavedWorktree, type WorktreeSummary } from "../contracts/thread-worktrees.js"
import { ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import { listExternalEditors, openInExternalEditor } from "./editors.js"
import { revealAction } from "./reveal-policy.js"
import { presentMachine, type MachineCapability } from "../base/machine.js"
import { declareAutomationMethods, type Automations } from "./automations.js"
import { declareFileMethods, type WatchedFile } from "./file-methods.js"
import { declareWorktreeMethods } from "./worktree-methods.js"
import { declareMoveMethods } from "./move-methods.js"
import { declarePlanBuildMethods } from "./plan-build-methods.js"
import { declareCheckoutHeadMethods } from "./checkout-head-methods.js"
import { declareProjectMethods, ProjectFolders } from "./project-folders.js"
import { makeChatProject, type ChatProjectRequest } from "./chat-projects.js"
import { declareThreadAppMethods } from "./app-methods.js"
import { declareProjectSettingsMethods, ProjectSettingsStore, type ProjectSettingsDeps } from "./project-settings.js"
import { DiffComments, diffCommentTools, forgetGitHubReads, listBranchPulls, listPullHeads, pullRequestTools, registerDiffCommentTools, registerPullRequestTools, type LandBook, type PullRequestTools } from "../git/index.js"
import type { MakoTools } from "../tools/index.js"
import type { WorkspaceConversations } from "./conversations.js"
import type { AgentHost } from "./agent-host.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { MoveOutcome } from "../contracts/workspace-moves.js"
import type { ThreadWorktreeMoveDeps } from "./thread-worktree-moves.js"

export { ArtifactPreviews, type ProviderArtifactPreview } from "./artifact-previews.js"
export { Automations, AutomationNotStartedError, automationUsageOf, automationUuid, decisionNote, gateContext, type AutomationLaunch, type AutomationScheduler, type AutomationThreadReading, type AutomationsDeps, type RunWhenJudge, type ThreadDraftSource } from "./automations.js"
export { AutomationStore } from "./automation-store.js"
export { AutomationCloud, type AutomationCloudApi } from "./automation-cloud.js"
export { planAutomationStart, reserveStanding, standingTarget, type AutomationStartInput, type AutomationStartPorts, type StandingSession } from "./automation-start.js"
export { parseAutomationFile, readAutomationFile } from "./automation-file.js"
export { UserAutomations, type UserAutomationReading } from "./user-automations.js"
export { FIX_CHECKS, SHIPPED_DEFAULTS, SHIPPED_GATES, shippedWidens } from "./automation-defaults.js"
export { PullChecks, PULL_CHECKS_EVERY_MS, reportOf, pullRepository, threadNow } from "./pull-checks.js"
export type { LooseEnd, LooseEndsInput, LooseEndsReading, PrintedLooseEnds } from "./loose-ends.js"
import type { LooseEndsInput, LooseEndsReading, PrintedLooseEnds } from "./loose-ends.js"
export type { FrictionReading } from "./agent-friction.js"
import type { FrictionReading } from "./agent-friction.js"
export type { MemoryTidyReading } from "./memory-tidy.js"
import type { MemoryTidyReading } from "./memory-tidy.js"
export { checkoutConversations } from "./checkout-conversations.js"
export { WorkspaceClients } from "./clients.js"
export { discardWorktree, markedWorktrees } from "./discard-worktree.js"
export { verifyOnlyFrom, verifyReturningWorktree, createMoveWorktree, CreatedCheckoutSchema, initialCheckout, type CreatedCheckout, type BeforeReplacement, applyMoveCheckpoint, bundledCheckpoint, checkMoveBundle, prepareMoveCheckpoint, prepareProjectCheckpoints, type ProjectCheckpoint, captureMoveCheckpoint, MoveCheckpointError, readBlobs, verifyMoveCheckpoint, type CapturedBefore, type CaptureScreen, type CheckpointTrees, type ScreenedBlob } from "./move-checkpoint.js"
export { CheckoutLeave, cloudHasAll, type LeaveLedger, type LeaveOutcome, type LeftRepository } from "./leave-checkout.js"
export { captureThreadCheckpoint, threadFingerprint, ThreadCheckpointRefused, type ThreadCheckpoint, type ThreadCheckpointInput } from "./thread-checkpoint.js"
export { captureCarry, cloneRepository, openCarry, placeOutside, checkProjectFiles, placeProjectFiles, planOutsideReturn, readOutside, readProjectFiles, returnOutside, type CarriedNotes, type OpenedCarry, type OutsideCandidate, type OutsideReturned, type ProjectFiles } from "./move-carry.js"
export { sameCheckout, unchangedSince } from "./move-merge.js"
export { ProjectMissingError, reattachWorktree } from "./worktree-reattach.js"
export type { ReadyForReturn, RemadeWorktree } from "./return-ready.js"
export { carryError } from "./cloud-carry-read.js"
export { CloudCarriedFiles, declareCarriedFilesMethods } from "./cloud-carried-files.js"
export { CloudGlobalInstructions, declareGlobalInstructionsMethods, placeGlobalInstructions } from "./cloud-global-instructions.js"
export { ProjectVariables, VariableAsks, MachineVariableAsks, declareProjectVariablesMethods, registerVariableTools, type VariableAsking, type VariablesStore } from "./project-variables.js"
export { declareSetupMethods, SetupViews, type SetupViewDeps } from "./setup-view.js"
export { projectRecipe, readProjectRecipe, recipePath, type ProjectRecipeRead } from "./thread-recipe.js"
export { failedWords, RecipeRefresh, runBaseSetup, type BaseSetup, type SetupRun } from "./setup-runs.js"
export { declareEnvironmentSetupMethods, EnvironmentSetups } from "./environment-setup.js"
export { declareCheckoutRefreshMethods, CheckoutRefreshes } from "./checkout-refresh.js"
export { confinedRoots, secretPath } from "./confined-read.js"
export { answeredElsewhere, argsThere, ElsewhereBoards, namesFolder, openElsewhereWords, type ElsewhereFolder } from "./elsewhere.js"
export type { Relocation, WorkspaceConversations } from "./conversations.js"
export { readSignedFile, readWindowFile } from "./file-readers.js"
export { imageThumbnail } from "./file-media.js"
export { fileIdentity, filePreviewUrl } from "./file-previews.js"
export { openConfined } from "./confined-read.js"
export type { FileOwner } from "./file-previews.js"
export { OwnedFiles, ownerFileRead } from "./owned-files.js"
export { MediaRenditions } from "./media-renditions.js"
export { ConversationFiles, MissingWorkspaceFile } from "./files.js"
export type { AgentHost, TabServices } from "./agent-host.js"
export type { HostPool } from "./pool.js"
export { SnapshotBudget } from "./snapshot-budget.js"
export { WorkspaceSnapshots, type CheckpointComparison } from "./snapshots.js"
export { applyThreadEnvironment, CLOUD_MACHINE_INSTRUCTIONS, threadEnvironmentInstructions } from "./thread-environment.js"
export { childBackend, probeDelivery, SharedWatcherChild } from "./watch-backend.js"
export { LiveHistory, type FileHistory } from "./live-history.js"
export { administratorPrompt, declareFileEventsMethods, FileEventsServiceWatch, readFseventsd } from "./file-events-service.js"
export { childProcessReader, type ProcessReader } from "./watch-backend.js"
export { ViewHints, declareViewHints } from "./view-hints.js"
export { WatchReadings } from "./watch-readings.js"
export { watchTree } from "./tree-watcher.js"
export { watchOutsideGitDir } from "./git-dir-watch.js"
export type { MoveLedger } from "./worktree-move.js"
export { MovePlanSchema, MoveRefused, resumeMove, rewriteInPlace, type InPlaceFile, type MovePlan } from "./worktree-move.js"

/** A long quiet, not a short timer: a stopped app keeps its files and data, and restarting it for nothing costs more than it frees. */
const THREAD_APP_IDLE_MS = 6 * 60 * 60 * 1000
/** Worktrees, spares, checkouts, recipes, and each Thread's apps and their processes. */
export interface Workspaces {
  /** What the live watches heard, for checkpoints; none on a Mac, where each looks at the working tree itself. */
  liveHistory: LiveHistory | undefined
  checkoutHeads: CheckoutHeadService
  planBuilds: PlanBuilds
  /** Each Thread's values and data folder; beside the Thread store, so a Thread keeps one whichever host starts its agents. */
  environments: ThreadEnvironments | null
  /** Each running app's records, so any host sees and stops the processes another host started. */
  processes: ThreadProcesses | null
  /** The commands and conditions Threads wait on, beside the Thread store as their waits are. */
  waitRuns: WaitRuns | null
  /** The servers agents left running by hand, kept while their Threads are open. */
  keptServers: KeptServers | undefined
  /** Beside the Thread store, so every profile sharing the store shares its worktrees. */
  worktrees: ThreadWorktreeService | null
  /** What the person set for each project in Settings › Projects & Git (the branch its new Threads start from). */
  projectSettings: ProjectSettingsDeps | null
  /** Automatic retirement is off until the person enables it in Settings, but for the worktrees of Fins closed as finished. */
  retention: WorktreeRetention | null
  scratch: ThreadScratch | null
  threadData: ThreadScratch | null
  /** Each Thread's own files here (scratch, data, worktree), measured while it works. */
  footprints: ThreadFootprints | null
  tidyStorage?: TidyStorageReview
  done?: DoneRetirement
  /** Historical build totals only. */
  doneBuilds: string | undefined
  /** What agents left in `thread-data/<app key>` before scratch had a root of its own; Settings › Maintenance removes it. */
  appData: AppDataRetention | null
  /** Cold Threads' worktrees, kept as checkpoints on this Mac (and the account on the cloud plan). */
  cold: ColdWorktrees | null
  /** Retired worktrees kept for their Thread's next message, as Settings lists them. */
  saved: (() => Promise<SavedWorktree[]>) | null
  /** The recipe Mako keeps for each project, one file per repository, outside every checkout. */
  recipes: string | undefined
  /** Each checkout's last run of its recipe's refresh steps, one at a time per checkout. */
  refresh: RecipeRefresh
  /** Where recipes run here: this computer or a cloud machine. */
  where: RecipeWhere | undefined
  /** The person's approvals of committed recipes, which every reader that runs a recipe's commands passes. */
  approvals: RecipeApprovals | undefined
  /** Whose app a key is, in words: a Worktree Thread's, or a folder's that Threads share. */
  whoseApp(app: AppKey): string | undefined
  /** The Worktree Thread an app belongs to, for the Room. */
  appOwner(app: AppKey): { id: string; title: string } | undefined
  close(): Promise<void>
}

interface WorkspacesDeps {
  git: Git
  dataRoot: string
  /** Where recipes run here: this computer or a cloud machine, and what it is (`recipeIn`). */
  where?: RecipeWhere
  /** The account's authority for projects it keeps the recipes of. */
  recipes?: RecipeAccounts
  /** The person's approvals of committed recipes: a committed recipe runs only as they approved it. */
  approvals?: RecipeApprovals
  /** The servers agents left running by hand, kept while their Threads are open. */
  keptServers?: KeptServers
  /** A fixture desk stops no one's apps. */
  readOnly: boolean
  store: ThreadStore | null
  jobs: HostJobs
  /** On while a client is subscribed: the summaries' own pass runs only for someone who'd hear it. */
  subscribed?: JobDemand
  emit(event: HostEvent): void
  /** What holds a worktree: its conversations and terminals, as a person would name them. */
  inUse(path: string): Promise<string[]>
  /** Fail-closed terminal/provider reading for automatic retirement. */
  retirementUsers?(path: string, thread?: ThreadId): Promise<string[]>
  checkoutOwner?(thread: ThreadId): ThreadMarkEntry | undefined
  currentMark?(thread: ThreadId, held?: (mark: ThreadMarkEntry, reason: string) => void): ThreadMarkEntry | undefined
  settleJournals?(): Promise<void>
  archived?(conversation: string): boolean | undefined
  scratchOwner?(thread: ThreadId): { quietAt: number; finishedAt?: number } | undefined
  /** The account, for a second copy of cold Threads' checkpoints (`ColdCheckpoints`); read at each pass. */
  coldAccount?(): ColdAccountReader | undefined
  finished?(thread: ThreadId): number | undefined
  /** Conversations mid-turn in a worktree. */
  working(path: string): Promise<string[]>
  /** Every folder a conversation is mid-turn in. */
  workingFolders(): Promise<string[]>
  /** The Threads with a conversation mid-turn. */
  workingThreads?(): ThreadId[]
  /** What holds a removed worktree, and its conversations going on in the main checkout. */
  conversations: CheckoutConversations
  /** The recipe's cleanup for a worktree about to be removed, once the app tools exist. */
  cleanup(path: string): Promise<string | undefined> | undefined
  /** Who changed what, once the journal is open: a move into a worktree takes only the Thread's own lines. */
  ledger?: () => MoveLedger | undefined
  /** Every native and tree watch shares this host-owned child. */
  watch: WatchBackend
  /** The folders the host's tree watches hear, for the worktrees' summaries to take their file events from. */
  trees?: WatchedTrees
  /** Anywhere but a Mac, what the host's live watches heard, for checkpoints (`LiveHistory`). */
  liveHistory?: LiveHistory
  /** The host's probe child (`childProcessReader`), which reads the apps' processes too; one of its own without it. */
  probes?: ProcessReader
  /** Brings a Thread's variables into this host's memory before its processes start (`ProjectVariables.prepare`). */
  variables?: (checkout: string, thread: ThreadId) => Promise<Record<string, string>>
}

/** Loose ends' gate (`loose-ends.ts`), reading GitHub too: loaded at its first run, not as the host starts. */
export async function readLooseEndsGate(input: Omit<LooseEndsInput, "github">, refOf: (conversation: string) => string | undefined): Promise<{ reading: LooseEndsReading; printed: PrintedLooseEnds }> {
  const [{ readLooseEnds, printedLooseEnds }, { ghLooseEndsGitHub }] = await Promise.all([import("./loose-ends.js"), import("./loose-ends-github.js")])
  const reading = await readLooseEnds({ ...input, github: ghLooseEndsGitHub() })
  return { reading, printed: printedLooseEnds(reading, refOf) }
}

/** Agent friction's gate (`agent-friction.ts`): loaded at its first run, not as the host starts. */
export async function readFriction(dataRoot: string, since: number, until: number): Promise<FrictionReading> {
  return (await import("./agent-friction.js")).readFriction(dataRoot, since, until)
}

/** Tidy memories' gate (`memory-tidy.ts`): loaded at its first run, not as the host starts. */
export async function readMemoryTidy(userRoot: string): Promise<MemoryTidyReading> {
  return (await import("./memory-tidy.js")).readMemoryTidy(userRoot)
}

export function openWorkspaces(deps: WorkspacesDeps): Workspaces {
  const { git } = deps
  const { store, emit } = deps
  const checkoutHeads = new CheckoutHeadService((heads) => emit({ type: "checkout-heads", heads }))
  const planBuilds = new PlanBuilds({
    file: join(deps.dataRoot, "plan-builds.json"),
    announce: (builds) => emit({ type: "plan-builds", builds }),
  })
  // The system's own answer, as `realpath` from fs/promises gives where Thread scratch compares against this: on
  // Windows the other one keeps a short name (`RUNNER~1`) the system expands, and every Thread's data and scratch
  // folder was then refused as linked.
  const shared = store ? realpathSync.native(dirname(store.path)) : undefined
  const recipes = shared ? join(shared, "recipes") : undefined
  const buildCaches = shared ? join(shared, "build-cache") : undefined
  let scratch: ThreadScratch | null = null
  let threadData: ThreadScratch | null = null
  let tidyStorage: TidyStorageReview | undefined
  let footprints: ThreadFootprints | null = null
  let appData: AppDataRetention | null = null
  const environments = store && shared
    ? new ThreadEnvironments({ git, store, dataRoot: join(shared, "thread-data"), scratch: (thread) => {
      if (!scratch) throw new Error("Thread scratch ownership is unavailable.")
      return scratch.ensure(thread)
    }, threadData: {
      path: (thread) => join(shared, "thread-data", "owned", thread, "data"),
      ensure: (thread) => {
        if (!threadData) throw new Error("Thread data ownership is unavailable.")
        return threadData.ensure(thread)
      },
    }, recipesRoot: recipes, buildCacheRoot: buildCaches, where: deps.where, recipes: deps.recipes, ...(deps.approvals && { approvals: deps.approvals }), ...(deps.variables && { variables: deps.variables }) })
    : null
  const whoseApp = (app: AppKey): string | undefined => {
    const thread = ThreadIdSchema.safeParse(app)
    if (thread.success) {
      const title = store?.thread(thread.data)?.title
      return title ? `the Thread “${title}”` : undefined
    }
    const folder = processes?.checkoutOf(app)
    if (folder && isSpareCheckout(folder)) return "the install of a checkout kept ready for a new Thread"
    return folder ? `the ${basename(folder)} folder` : undefined
  }
  const appOwner = (app: AppKey) => {
    const thread = ThreadIdSchema.safeParse(app)
    const found = thread.success ? store?.thread(thread.data) : undefined
    return found ? { id: found.id, title: found.title || "Untitled Thread" } : undefined
  }
  // Starts its child at the first ask.
  const reader = deps.probes ?? childProcessReader()
  const processes = shared
    ? new ThreadProcesses({
        root: join(shared, "thread-environments"),
        listening: portListening,
        whose: whoseApp,
        cameUp: (folder, at) => beginTrace(folder, at),
        // `ps` in a child of its own, for the sampler's looks (`ThreadAppSampler`), so its spawn leaves the loop, and
        // the matching of its rows to the apps' runs with it (`readMembers`).
        readTable: () => reader.table(),
        readMembers: (runs, self) => reader.members(runs, self),
      })
    : null
  if (processes) {
    if (!deps.readOnly)
      deps.jobs.every("stop thread apps unused for six hours", 10 * 60_000, async () => {
        const stopped = await processes.stopIdle(THREAD_APP_IDLE_MS)
        if (stopped.length) hostLog("threads", "stopped apps unused for six hours", { threads: stopped.join(", ") })
        await deps.keptServers?.stopIdle(THREAD_APP_IDLE_MS)
      })
  }
  const waitRuns = environments && shared && !deps.readOnly
    ? new WaitRuns({ root: join(shared, "wait-commands"), environment: (conversation, cwd) => environments.forShell(conversation, cwd) })
    : null
  if (waitRuns) void waitRuns.open(deps.jobs).catch((error: Error) => hostWarn("waits", "the commands Threads wait on weren't read", { error: error.message }))
  const borrowing = shared ? CheckoutBorrowing.open(git, deps.readOnly ? undefined : join(shared, "borrowing")) : undefined
  if (borrowing && !deps.readOnly) deps.jobs.every("keep what worktrees borrowed", 60 * 60_000, () => borrowing.keep())
  // One install per lockfile for every worktree here, beside the worktrees so a clone of one shares their volume.
  const installs = shared && !deps.readOnly ? new SharedInstalls(join(shared, "installs"), { env: () => commandEnvironment() }) : undefined
  if (installs) deps.jobs.every("remove shared installs no checkout uses", 6 * 60 * 60_000, async () => {
    await installs.prune()
  })
  // What the person set for each project in Settings › Projects & Git, beside the Thread store so every profile reads the same.
  const projectSettings = shared ? new ProjectSettingsStore(join(shared, "project-settings.json")) : null
  const worktrees = store && shared
    ? new ThreadWorktreeService({ git, root: join(shared, "worktrees"), threads: store, inUse: deps.inUse, working: deps.working, environment: processes && environments ? {
        stop: async (thread, path) => {
          await Promise.all([processes.stop(AppKeySchema.parse(thread)), deps.keptServers?.endIn(path)])
        },
        cleanup: async (thread, path) => {
          const done = await deps.cleanup(path)?.catch((error: Error) => `cleanup couldn't run: ${error.message}`)
          if (done) hostLog("threads", "worktree cleanup", { thread, path, result: done })
        },
        discard: async (thread, path) => {
          await processes.discard(AppKeySchema.parse(thread))
          await processes.forgetPrepared(path)
          await rm(environments.dataDir(AppKeySchema.parse(thread)), { recursive: true, force: true })
        },
      } : undefined, setup: processes ? {
        recipe: (checkout) => projectRecipe(git, checkout, recipes, deps.approvals),
        prepared: (checkout) => processes.prepared(checkout),
        savePrepared: (checkout, prepared) => processes.savePrepared(checkout, prepared),
        forgetPrepared: (checkout) => processes.forgetPrepared(checkout),
        borrowing,
        ...(installs && { installs }),
        spareInstall: spareInstaller({
          git,
          processes,
          ...(installs && { installs }),
          recipe: (checkout) => projectRecipe(git, checkout, recipes, deps.approvals),
          env: (values) => ({ ...commandEnvironment(), ...values }),
        }),
      } : undefined, conversations: deps.conversations, ledger: deps.ledger, workingFolders: deps.workingFolders, pullsVisible: () => deps.subscribed?.on ?? true, pullsChanged: async repoRoot => {
        await forgetGitHubReads(repoRoot)
        emit({ type: "github-changed" })
      }, watch: deps.watch, looking: {
        // A row asks for its worktree's branch as it's drawn (`CheckoutHeadService`), so what's followed there is what windows show.
        shown: (path) => checkoutHeads.known(path) !== undefined,
        heard: (path) => deps.trees?.covers(path) ?? false,
      }, chosenBase: (repoRoot) => projectSettings ? projectSettings.baseBranch(repoRoot) : Promise.resolve(undefined) })
    : null
  // A worktree's files changing is heard from the tree watches the host already keeps, never from one of its own.
  if (worktrees) deps.trees?.follow((root, paths) => worktrees.filesHeard(root, paths))
  const openFiles: OpenFiles = onWindows() ? Object.assign(windowsTreeFiles, { scoped: true }) : async () => {
    const { stdout, stderr } = await reader.run("lsof", ["-nP", "-F0n", "-u", String(process.getuid?.())], { timeout: 10_000, maxBuffer: 32 * 1024 * 1024 })
    if (stderr.trim() || !stdout.trim()) throw new Error("Open-file inspection was incomplete.")
    return openFilePaths(stdout)
  }

  // A handle opened after the first inspection follows the checkout into its private holding folder.
  const checkoutGuard = (path: string, thread: ThreadId, activity: () => number | undefined) => {
    const at = activity()
    return async (hold: string) => {
      if (at === undefined || !deps.retirementUsers || (await openFiles(hold)).some(file => pathInside(hold, file) || pathInside(path, file)) ||
        (await deps.retirementUsers(path, thread)).length || (await deps.retirementUsers(hold, thread)).length || activity() !== at)
        throw new Error("The Thread resumed or its checkout is open. Its files were kept.")
    }
  }
  // The retention passes' walks of whole trees share one worker, off the main thread.
  const walks = new TreeWalks()
  const usingCheckout = async (path: string, thread?: ThreadId) => {
    if (!deps.retirementUsers || !processes) throw new Error("Live-use checks are unavailable.")
    const users = await deps.retirementUsers(path, thread)
    for (const app of await processes.activeRead()) {
      const checkout = processes.checkoutOf(app.app)
      if (!checkout || pathInside(path, checkout)) users.push("a running app")
    }
    for (const server of await deps.keptServers?.running() ?? [])
      if (!server.folder || pathInside(path, server.folder)) users.push("a server an agent left running")
    return users
  }
  const retention = !deps.readOnly && store && shared && worktrees ? new WorktreeRetention({
    file: join(shared, "worktree-retention.json"),
    root: worktrees.root,
    worktrees: () => store.worktrees(),
    finished: (thread) => deps.finished?.(thread),
    closedFinished: (thread) => closedFinished(store.edges().of(thread)),
    archived: (thread) => threadArchived(store, deps.archived, thread),
    title: (thread) => store.thread(thread)?.title,
    using: usingCheckout,
    repository: (worktree, refresh) => worktrees.retirementRepository(worktree, refresh),
    fetch: (common) => worktrees.retirementFetch(common),
    openFiles,
    remove: async (path, finished, person, check) => {
      const member = store.worktrees().find((row) => worktreeCheckout(row) === path)
      if (!member) throw new Error("The checkout is no longer registered.")
      // Read again as it goes: a Fin opened since, or a Thread brought back, is no longer one whose worktree is Mako's
      // to retire by itself.
      if (finished && !person && !closedFinished(store.edges().of(member.thread)) && !threadArchived(store, deps.archived, member.thread))
        throw new Error("The Fin was opened again or the Thread brought back; its checkout was kept.")
      await worktrees.remove(member.path, finished ? "finished" : true, undefined, checkoutGuard(path, member.thread, () => deps.finished?.(member.thread)), { checkPolicy: check })
    },
    walks,
  }) : null
  const changed = (id: ThreadId) => {
    footprints?.changed(id)
    tidyStorage?.invalidate()
  }
  const done = deps.where?.place === "local" && retention && store && shared && worktrees ? new DoneRetirement({
    root: shared,
    checkoutOwner: thread => deps.checkoutOwner?.(thread),
    recovery: thread => checkoutRecovery(store, worktrees.root, thread),
    current: (thread, held) => deps.currentMark?.(thread, held),
    scratch: async (thread, mark) => {
      if (!scratch) throw new Error("Scratch is unavailable.")
      return inspectDoneScratch({
        store, scratch, worktrees, openFiles, archived: deps.archived,
        finished: id => deps.finished?.(id),
        settled: async () => deps.settleJournals?.(),
        using: async (path, id) => Boolean((await usingCheckout(path, id)).length || (await deps.working(path)).length),
        changed,
      }, thread, mark)
    },
    inspect: (thread, mark, review) => inspectDone({
      root: shared, store, worktrees, retention, openFiles,
      finished: id => deps.finished?.(id),
      archived: deps.archived,
      settled: async () => deps.settleJournals?.(),
      using: async (path, id) => Boolean((await usingCheckout(path, id)).length || (await deps.working(path)).length),
      kept: async id => (await scratch?.settings())?.kept.includes(id) ?? true,
      changed,
      allocated: async path => {
        const result = await walks.footprint({ worktree: path })
        return result.partial || result.lengths ? null : result.parts.worktree
      },
    }, thread, mark, review),
  }) : undefined
  if (!deps.readOnly && shared && store) {
    const owned = {
      walks,
      settings: join(shared, "scratch-retention.json"),
      owner: (thread: ThreadId) => deps.scratchOwner?.(thread),
      archived: (thread: ThreadId) => threadArchived(store, deps.archived, thread),
      fin: (thread: ThreadId) => store.edges().of(thread) !== undefined,
      title: (thread: ThreadId) => store.thread(thread)?.title,
      using: (path: string, thread: ThreadId) => {
        if (!deps.retirementUsers) throw new Error("Live-use checks are unavailable.")
        return deps.retirementUsers(path, thread)
      },
      openFiles,
      // Allocation totals overcount APFS clones. Unknown exclusive bytes stay unknown in the UI.
      privateBytes: async () => null,
    }
    scratch = new ThreadScratch({ ...owned, root: join(shared, "thread-data"), registry: join(shared, "scratch-owners"),
      // Allocated bytes count a clone in full, so the budget errs toward freeing; each root is walked on the worker.
      budget: async () => { const disk = await statfs(shared); return scratchBudgetBytes(disk.blocks * disk.bsize) },
      allocated: (path) => walks.allocatedBytes([path]) })
    threadData = new ThreadScratch({ ...owned,
      // A settled turn is not the end of a person's Thread: its data goes once it is archived, a Fin's once it finished.
      owner: (thread) => deps.scratchOwner?.(thread),
      ancestorsClosed: (thread) => threadDataAncestorsClosed(store, deps.archived, thread),
      kind: "data", root: join(shared, "thread-data", "owned"), registry: join(shared, "thread-data-owners") })
    const scratchDays = async () => (await (scratch ?? threadData)?.settings())?.idleDays ?? 3
    appData = new AppDataRetention({
      root: join(shared, "thread-data"),
      title: (thread) => store.thread(thread)?.title,
      known: (thread) => store.thread(thread) !== undefined,
      owner: (thread) => deps.scratchOwner?.(thread),
      archived: (thread) => threadArchived(store, deps.archived, thread),
      fin: (thread) => store.edges().of(thread) !== undefined,
      ancestorsClosed: (thread) => threadDataAncestorsClosed(store, deps.archived, thread),
      whose: (app) => whoseApp(app),
      runningApps: async () => {
        if (!processes) throw new Error("Running apps are unavailable.")
        return (await processes.activeRead()).map((running) => running.app)
      },
      using: async (path) => {
        if (!deps.retirementUsers) throw new Error("Live-use checks are unavailable.")
        return deps.retirementUsers(path)
      },
      openFiles,
      idleDays: scratchDays,
      removing: async () => (await (scratch ?? threadData)?.settings())?.mode === "remove",
      registered: (thread) => present(join(shared, "scratch-owners", `${thread}.json`)),
      walks,
    })
  }
  if (scratch && threadData && store && shared) {
    const owned = scratch, data = threadData
    // Resolve aliases once per pass, even when many quiet Threads need a metadata check.
    const checkouts = new Map<ThreadId, string>()
    footprints = new ThreadFootprints({
      file: join(shared, "thread-footprints.json"),
      threads: async () => {
        const ids = await footprintOwners(shared)
        const rows = store.worktrees()
        checkouts.clear()
        for (const row of rows) {
          ids.add(row.thread)
          if (!checkouts.has(row.thread)) checkouts.set(row.thread, worktreeCheckout(row))
        }
        return [...ids]
      },
      roots: (thread) => ({ scratch: owned.path(thread), data: data.path(thread), worktree: checkouts.get(thread) }),
      working: () => deps.workingThreads?.() ?? [],
      ended: (thread) => store.edges().of(thread)?.closedAt !== undefined || threadArchived(store, deps.archived, thread),
      title: (thread) => store.thread(thread)?.title,
      measure: (roots) => walks.footprint(roots),
    })
    const measuring = footprints
    if (deps.where?.place === "local" && buildCaches && environments) {
      let kept = new Set<ThreadId>()
      let working = new Set<ThreadId>()
      let edges = store.edges()
      let actions = store.pendingActionThreads()
      tidyStorage = new TidyStorageReview({
        root: buildCaches,
        position: join(shared, "tidy-storage-position"),
        footprints: async () => {
          kept = new Set((await owned.settings()).kept)
          working = new Set(deps.workingThreads?.())
          edges = store.edges()
          actions = store.pendingActionThreads()
          return measuring.list(false)
        },
        measure: path => walks.cache(path),
        consumers: () => environments.cacheUsers(),
        copies: async thread => {
          const item = await done?.previewScratch(thread)
          return item?.generation ? item.allocatedBytes ?? undefined : undefined
        },
        registrations: () => {
          const saved = new Map(store.retiredWorktrees().map(row => [row.path, row.thread]))
          return new Map(store.worktrees().map(row => [row.thread, {
            project: basename(row.project), name: edges.of(row.thread)?.name,
            reserved: saved.get(worktreeCheckout(row)) === row.thread,
          }]))
        },
        parent: thread => edges.of(thread)?.parent,
        closed: thread => closedFinished(edges.of(thread)),
        title: thread => store.thread(thread)?.title,
        done: thread => deps.currentMark?.(thread)?.status === "done",
        hold: async ({ thread, parts }) => {
          if (kept.has(thread)) return "Kept in retention settings."
          if (working.has(thread)) return "Work is active."
          if (!await measuring.current(thread)) {
            measuring.changed(thread)
            return "Files changed or are missing. The previous size needs a new measurement."
          }
          const reason = (parts.scratch ? await owned.storageHold(thread) : undefined) ??
            (parts.data ? await data.storageHold(thread) : undefined)
          if (reason) return reason
          const seen = new Set<ThreadId>()
          let id = thread
          while (true) {
            if (seen.has(id) || seen.size >= 64) return "An ancestor is unknown."
            seen.add(id)
            if (actions.has(id)) return "A related Thread has a pending follow-up."
            if (working.has(id)) return "An ancestor is active."
            const edge = edges.of(id)
            if (!edge) break
            if (edge.remote || edge.placed) return "A related owner is elsewhere."
            if (!closedFinished(edge)) return "A Fin in this chain is still open or unfinished."
            id = edge.parent
          }
          if (id !== thread && !deps.finished?.(id)) return "The parent is open or its completion is unknown."
          if (!deps.scratchOwner?.(thread)) return "Active, elsewhere or ownership unknown."
        },
      })
    }
    // The person hears once per pass of the Threads that reached a step: one calm notice, whatever the number, with the
    // one place that shows each root and removes what they choose. Nothing is removed for them (#2920).
    deps.jobs.every("measure working Threads' footprints", FOOTPRINT_PASS_MS, async () => {
      const crossed = await measuring.pass()
      if (crossed.length) emit({ type: "notice", level: "info", message: footprintNoticeWords(crossed), action: { label: "Review storage", does: "open-storage" } })
    }, { firstAfterMs: 2 * 60_000 })
  }
  const doneBuilds = shared && join(shared, "done-builds.json")
  // Reconsider registered worlds left by a crash once conversations have opened, then hourly; with them, what Threads
  // left in their data folders before scratch had a place of its own, once it's expendable now.
  if (scratch) deps.jobs.every("retire owned Thread scratch", SCRATCH_PASS_MS, async () => { await scratch?.run(); await threadData?.run(); await appData?.run() }, { firstAfterMs: 60_000 })
  if (retention && !deps.readOnly) deps.jobs.every("retire finished Thread worktrees", WORKTREE_RETENTION_MS, async () => { await retention.run() })
  // Checkpoints are kept on this Mac first, so a quiet Thread's worktree goes without the cloud plan, and in the account too when it can.
  const checkpoints = shared ? new ColdCheckpoints(join(shared, "cold-checkpoints", "held"), () => deps.coldAccount?.()) : undefined
  const cold = worktrees && store && shared && retention && checkpoints && !deps.readOnly ? new ColdWorktrees({
    root: worktrees.root,
    worktrees: () => store.worktrees(),
    settings: () => retention.settings(),
    quietAt: (thread) => deps.scratchOwner?.(thread)?.quietAt,
    leadsOpenFins: (thread) => store.edges().children(thread).some((edge) => edge.closedAt === undefined),
    title: (thread) => store.thread(thread)?.title,
    using: (path) => {
      if (!deps.retirementUsers) throw new Error("Live-use checks are unavailable.")
      return deps.retirementUsers(path)
    },
    openFiles,
    account: () => checkpoints,
    capture: (worktree, folder) => worktrees.coldCapture(worktree, folder),
    reanchor: () => worktrees.reanchorStranded(),
    retired: () => retiredCounts(store.retiredWorktrees(), checkpoints),
    size: (path) => ownBytes(path),
    retire: async (path, checkpoints, check) => {
      const member = store.worktrees().find((row) => worktreeCheckout(row) === path)
      if (!member) throw new Error("The checkout is no longer registered.")
      await worktrees.remove(member.path, "finished", checkpoints, checkoutGuard(path, member.thread, () => deps.scratchOwner?.(member.thread)?.quietAt), { checkPolicy: check })
    },
    scratch: join(shared, "cold-checkpoints"),
    retries: join(shared, "cold-worktree-retries.json"),
  }) : null
  if (worktrees && checkpoints) worktrees.followColdCheckpoints((sha256, file) => checkpoints.read(sha256, file))
  // Hourly, a few at a time. Checkpoints no retired worktree names any longer go a week after they were kept.
  if (cold && checkpoints && store) deps.jobs.every("take cold Threads' worktrees to the account", WORKTREE_RETENTION_MS, async () => {
    await cold.run()
    await checkpoints.sweep(new Set(store.retiredWorktrees().flatMap((row) => (row.repositories ?? [row]).flatMap((member) => member.checkpoint ? [member.checkpoint.sha256] : []))))
  }, { firstAfterMs: 30 * 60_000 })
  // Windows hear the summaries as they change, rather than each asking every half minute: each one as it's read
  // (`worktree-summary-changes`), and the whole list too while a window that knows only that form may be listening.
  // What no event of its own says (a pull request on GitHub) a pass of the host's says, each worktree asked of Git
  // only where what it was read at moved (`readListed`).
  if (worktrees) {
    worktrees.followSummaries((summaries) => emit({ type: "worktree-summaries", summaries }))
    worktrees.followSummaryChanges((changes) => {
      emit({ type: "worktree-summary-changes", ...changes })
      if (!deps.readOnly) recordPullChanges(deps.store, changes.changed, emit, worktrees.finPull)
      retention?.changed()
      scratch?.changed()
      threadData?.changed()
    })
    worktrees.followSizes(() => emit({ type: "worktree-sizes" }))
    deps.jobs.every("say the worktrees' summaries as they change", SUMMARY_PASS_MS, () => void worktrees.summaries().catch(() => undefined), deps.subscribed ? { needs: [deps.subscribed] } : {})
  }
  if (worktrees) {
    const tidy = () => worktrees.tidy()
    void tidy().catch((error: Error) => hostWarn("threads", "spare worktrees could not be tidied", { error: error.message }))
    // Spares a project stopped wanting go after a day even while the host keeps running.
    deps.jobs.every("tidy spare worktrees", 60 * 60_000, tidy)
  }
  return {
    checkoutHeads,
    planBuilds,
    environments,
    processes,
    waitRuns,
    keptServers: deps.keptServers,
    worktrees,
    projectSettings: worktrees && projectSettings ? {
      git,
      store: projectSettings,
      automatic: (repoRoot) => worktrees.automaticStart(repoRoot),
      resolves: (repoRoot, ref) => worktrees.resolves(repoRoot, ref),
    } : null,
    recipes,
    refresh: new RecipeRefresh({ root: join(deps.dataRoot, "refresh") }),
    retention,
    scratch,
    threadData,
    footprints,
    tidyStorage,
    done,
    doneBuilds,
    appData,
    cold,
    saved: store && checkpoints ? () => savedWorktrees(store.retiredWorktrees(), checkpoints, (thread) => store.thread(thread)?.title) : null,
    where: deps.where,
    approvals: deps.approvals,
    whoseApp,
    appOwner,
    liveHistory: deps.liveHistory,
    close: async () => {
      await done?.close()
      retention?.close()
      scratch?.close()
      threadData?.close()
      checkoutHeads.close()
      await worktrees?.closeSummaries()
      await borrowing?.borrowing.close()
      await deps.liveHistory?.close()
      await walks.close()
    },
  }
}

/** The Thread's Sessions moving into its worktree, and agents' app tools; made once the conversations are open. */
export interface WorkspaceMovers {
  worktreeMoves: ThreadWorktreeMoves | undefined
  moves: WorkspaceMoves
  leaves: WorktreeLeaves
  appTools: EnvironmentTools | undefined
  /** The apps' marks, looked at once for every window and pushed when they change. */
  sampler: ThreadAppSampler | undefined
  outputHints: AppOutputHints | undefined
  /** The `mako` server's tools: the Thread's worktree, its app and recipe, its pull request and its diff's comments. */
  agentTools: MakoTools[]
  /** The pull request tools themselves, for a merge Mako makes for a lead (`PullLandings`). */
  pulls: PullRequestTools
  /** The comments on each conversation's and folder's diff, which windows read and write (`declareDiffCommentMethods`). */
  diffComments: DiffComments
}

interface WorkspaceMoversDeps {
  /** A pull request body an agent wrote, as it goes to GitHub (`CommitAttribution.credit`). */
  pullRequestCredit?(body: string): string
  /** A pull request a Thread here opened or pushed to (`pull_request_open`), as the account's set of the person's hears of it. */
  pullOpened?(conversationId: string, pull: PullRequest, root: string): void
  appChanged?: () => void
  outputChanged?: (fields: string[]) => void
  /** The host's live file watches: an app's output files, and what is written through a checkout's links. */
  watch?: WatchBackend
  /** Connected windows, excluding observers, which may own app sampling demand. */
  windowStream?: (client: string) => string | undefined
  /**
   * Whether a secret a recipe names (`secretNames`) has a value here, checked before a cloud start: in this host's
   * environment, or on a cloud machine in a carried file the account's secret store gave its checkout.
   */
  hasSecret?(name: string): boolean
  /** The account's authority for projects it keeps the recipes of. */
  recipes?: RecipeAccounts
  git: Git
  dataRoot: string
  workspaces: Workspaces
  live: WorkspaceConversations
  store: ThreadStore | null
  lifecycle: ThreadLifecycle
  launch: ThreadWorktreeMoveDeps["launch"]
  movedPaths: NonNullable<ThreadWorktreeMoveDeps["movedPaths"]>
  /** How long a harness's MCP calls may wait, for an app check to fit inside one. */
  checkWaitMs(harness: string): number | undefined
  /** The host's build slots, which every check run takes one of while it runs. */
  buildSlots?: BuildSlots
  /** A conversation's class and the Apex it serves, for what it waits on (`Agents.leaseOf`). */
  leaseOf?(conversationId: string): { priority: PriorityClass; group: string } | undefined
  jobs: HostJobs
  emit(event: HostEvent): void
  warn(message: string, facts: Record<string, string | number | boolean | undefined>): void
  /** On a cloud machine: whether its pull requests go as its person, asked now; undefined elsewhere. */
  person?(): Promise<GitHubPerson | undefined>
  /** On a cloud machine: who its pull requests go as, as its agent last wrote it; undefined elsewhere. */
  pullRequestsAs?(): Promise<PullRequestsAs | undefined>
  /** The turns at each base, the account's where it holds them (`AccountLandLeases`); this host's own when absent. */
  land?: LandBook
  /** A project's variables, for the agents' `environment_variables` tool: names only. `onMachine`: a cloud machine's host. */
  /** `asks`: an agent's request for values only the person gives. */
  variables?: { projects: ProjectVariables | undefined; asks: VariableAsking | undefined; onMachine: boolean }
  /** Text an agent gives Mako to publish (a pull request's title and body) with the values this host holds hidden. */
  hidden?(text: string): string
}

export function openWorkspaceMovers(deps: WorkspaceMoversDeps): WorkspaceMovers {
  const { git } = deps
  const { workspaces, live, store, emit } = deps
  const { worktrees, environments, processes } = workspaces
  const worktreeMoves = worktrees ? new ThreadWorktreeMoves({
    conversations: live,
    worktrees,
    threadOf: (id) => store?.journalPlacement(id)?.thread,
    archived: (id) => deps.lifecycle.controls({ kind: "live", id }).archived,
    stopped: (id) => {
      const thread = store?.journalPlacement(id)?.thread
      const edge = thread ? store?.edges().of(thread) : undefined
      return edge !== undefined && edgeStopped(edge)
    },
    archive: (id) => emit({ type: "thread-archives", snapshot: deps.lifecycle.archive({ id: crypto.randomUUID(), target: { kind: "live", id }, archived: true }) }),
    moved: (event) => emit(event),
    launch: deps.launch,
    movedPaths: deps.movedPaths,
    warn: deps.warn,
  }) : undefined
  const worktreeMove = (): ThreadWorktreeMoves => {
    if (!worktreeMoves) throw new Error("Worktrees need the Thread store, which didn't open.")
    return worktreeMoves
  }
  const moves = new WorkspaceMoves({
    file: join(deps.dataRoot, "workspace-moves.json"),
    asked: join(deps.dataRoot, "workspace-moves-asked.json"),
    source: (id) => moveSource(live, id),
    companions: (id) => worktreeMoves?.companions(id) ?? [],
    place: (id, cwd) => moveablePlace(git, worktrees, id, worktreeMoves?.project(id) ?? cwd),
    // An allowed move goes now its Thread is idle (the agent's, or the person's queued while it was busy): a turn it
    // begins while its worktree is made is waited out.
    move: async (id, { bring, tell, input }) => (await worktreeMove().carry(id, { lead: true, tell, bring, waitTurn: true, ...input && { input, queued: true } })).session.id,
    follow: async (id, told, lead, haste) => { await worktreeMove().carry(id, { lead: false, tell: told, after: lead, ...haste && { haste } }) },
    announce: (state) => emit({ type: "workspace-moves", moves: state }),
    tier: (id) => sessionAccessTier(live.session(id)),
    takeUp: (id, at) => worktreeMove().takeUp(id, at),
    failed: (id, message, asked) => {
      hostWarn("moves", "a workspace move failed", { conversation: id, error: message, asked })
      // Its agent goes on from what it hears; the person's own move is theirs to try again.
      if (asked) return worktreeMove().stays(id, message).catch((error: Error) => hostWarn("moves", "an agent couldn't be told its move failed", { conversation: id, error: error.message }))
      emit({ type: "notice", level: "error", message: "The Thread didn't move to its own branch; it goes on where it was." })
    },
  })
  const leaves = new WorktreeLeaves({
    quiet: (id) => live.relocation(id).kind !== "wait",
    remove: async (path) => {
      if (!worktrees) throw new Error("Worktrees need the Thread store, which didn't open.")
      await worktrees.remove(path)
    },
    removed: () => worktreesChanged(worktrees, emit),
    failed: (message) => {
      hostWarn("worktrees", "a worktree couldn't be removed", { error: message })
      emit({ type: "notice", level: "error", message: "A worktree couldn't be removed; it stays where it is." })
    },
  })
  // The sampler is made from the tools, which tell it when the line for memory moves.
  const sampling: SamplerSlot = {}
  const appTools = environments && processes ? environmentTools({
    git,
    changed: () => sampling.sampler?.changed(),
    borrowing: worktrees?.borrowing,
    ...(worktrees?.installs && { installs: worktrees.installs }),
    cwd: (id) => live.session(id)?.cwd,
    environment: (id, cwd) => environments.forConversation(id, live.session(id)?.title, cwd),
    launchedWith: (id) => environments.launchedWith(id),
    conversation: (id) => {
      const session = live.session(id)
      return session && {
        title: session.title || "Untitled conversation",
        harness: session.harness,
        working: session.status === "running",
        checkWaitMs: deps.checkWaitMs(session.harness),
      }
    },
    folder: (cwd, claim) => environments.forFolder(cwd, claim),
    ...(deps.variables?.projects && { variables: deps.variables.projects }),
    processes,
    ...(deps.buildSlots && { buildSlots: deps.buildSlots }),
    ...(deps.leaseOf && { leaseOf: deps.leaseOf }),
    traces: new TraceRefresh(),
    recipesRoot: workspaces.recipes,
    ...(workspaces.approvals && { approvals: workspaces.approvals }),
    tier: (id) => sessionAccessTier(live.session(id)),
    refresh: workspaces.refresh,
    where: workspaces.where,
    hasSecret: deps.hasSecret,
    recipes: deps.recipes,
    whose: workspaces.whoseApp,
    ...(onMac() && deps.watch && { linkWrites: new LinkWrites(deps.watch) }),
    owner: workspaces.appOwner,
    ...(workspaces.keptServers && { servers: workspaces.keptServers }),
    agents: new AgentPorts({
      providers: () => hostStopping()?.groups?.startedFor() ?? new Map(),
      read: async () => {
        const [rows, listening] = await Promise.all([processTable(), listeningPorts()])
        return { rows, listening }
      },
    }),
  }) : undefined
  // One look at every app for every window, pushed when it changes, with the trace and each running copy's memory peak
  // (toward its project's "about N at once") on the same looks.
  // The sampler ticks a second while a reader watches the apps, and only at the trace's times while one may run
  // with nobody reading (`ThreadAppSampler.needed`); with neither, not at all.
  const appsWatched = deps.jobs.demand("Thread apps watched")
  const appsRunning = deps.jobs.demand("Thread apps may run")
  appsRunning.set(true)
  const sampler = appTools && processes ? new ThreadAppSampler({
    needed: ({ watched, running }) => {
      appsWatched.set(watched)
      appsRunning.set(running && !watched)
    },
    invalidated: deps.appChanged,
    demandChanged: () => outputHints?.reconcile(true),
    connection: deps.windowStream,
    look: () => appTools.look(),
    trace: appTools.traceApps,
    memory: async () => { await processes.memory() },
    publish: (marks) => {
      emit({ type: "thread-app-marks", marks })
      deps.appChanged?.()
    },
  }) : undefined
  const outputHints = sampler && processes && deps.watch ? new AppOutputHints({
    wanted: () => sampler.outputWanted(),
    watch: (app, listener) => processes.watchOutputFiles(app, deps.watch!, listener),
    changed: fields => deps.outputChanged?.(fields),
    warn: message => deps.warn(message, {}),
  }) : undefined
  if (sampler) sampling.sampler = sampler
  if (sampler && processes) {
    processes.onChange(() => sampler.changed())
    workspaces.keptServers?.onChange(() => sampler.changed())
    const tick = async () => { outputHints?.reconcile(); await sampler.tick() }
    deps.jobs.every("sample thread apps", SAMPLER_TICK_MS, tick, { needs: [appsWatched] })
    deps.jobs.every("trace and measure running thread apps", SAMPLER_UNWATCHED_MS, tick, { needs: [appsRunning] })
  }
  const diffComments = new DiffComments({ root: join(deps.dataRoot, "diff-comments"), emit })
  const { tools, pulls } = agentTools(deps, moves, leaves, appTools, diffComments)
  return { worktreeMoves, moves, leaves, appTools, sampler, outputHints, diffComments, agentTools: tools, pulls }
}

/** Where the apps' sampler is kept once made, for the tools made before it. */
interface SamplerSlot {
  sampler?: ThreadAppSampler
}

/** An agent's tool changed a branch or its pull request, or a worktree went: windows read both again at once. */
function worktreesChanged(worktrees: Workspaces["worktrees"], emit: (event: HostEvent) => void): void {
  forgetGitHubReads()
  worktrees?.forgetPulls()
  emit({ type: "worktrees-changed" })
  emit({ type: "github-changed" })
}

function agentTools({ git, workspaces, live, store, emit, person, pullRequestsAs, land, pullRequestCredit, pullOpened, variables, hidden }: WorkspaceMoversDeps, moves: WorkspaceMoves, leaves: WorktreeLeaves, appTools: EnvironmentTools | undefined, comments: DiffComments) {
  const { worktrees } = workspaces
  const cwd = (id: string) => live.session(id)?.cwd
  const changed = () => worktreesChanged(worktrees, emit)
  const adjusted = (conversationId: string, outcome: MoveOutcome) => {
    emit({ type: "workspace-move-adjusted", conversationId, outcome })
    changed()
  }
  const workspace = workspaceTools({ git, cwd, worktrees, moves, leaves, changed, adjusted, pullsOf: listBranchPulls, recipesRoot: workspaces.recipes, ...(workspaces.approvals && { approvals: workspaces.approvals }) })
  const place = async (id: string) => {
    const folder = cwd(id)
    if (!folder) throw new Error("Mako isn't running this conversation.")
    return repositoryPlace(git, worktrees, id, folder)
  }
  const pulls = pullRequestTools({
    git,
    place,
    changed,
    person,
    pullRequestsAs,
    ...(land && { land }),
    ...(pullRequestCredit && { credit: pullRequestCredit }),
    ...(hidden && { hidden }),
    ...(pullOpened && { opened: pullOpened }),
    observed: (id, url, head, stage, own) => {
      const child = store?.journalPlacement(id)?.thread
      if (child) workspaces.worktrees?.finPull?.(child, url, head, stage, own)
    },
    threadOf: (id) => store?.journalPlacement(id)?.thread,
    turnOf: (id) => turnOf(live.snapshot(id)?.requests),
    title: (id) => {
      const thread = store?.journalPlacement(id)?.thread
      return (thread && store?.apex(thread)?.name) || live.session(id)?.title || undefined
    },
  })
  const commented = diffCommentTools({ comments, git, cwd, harness: (id) => live.session(id)?.harness, place })
  const tools: MakoTools[] = [
    (server, conversationId) => registerWorkspaceTools(server, workspace, conversationId),
    ...(appTools ? [(server, conversationId) => registerEnvironmentTools(server, appTools, conversationId)] satisfies MakoTools[] : []),
    (server, conversationId) => registerPullRequestTools(server, pulls, conversationId, (id) => sessionAccessTier(live.session(id)) === "full"),
    (server, conversationId) => registerDiffCommentTools(server, commented, conversationId),
    ...(variables ? [(server, conversationId) => registerVariableTools(server, { onMachine: variables.onMachine, cwd, thread: (id) => store?.journalPlacement(id)?.thread, variables: variables.projects, asks: variables.asks }, conversationId)] satisfies MakoTools[] : []),
  ]
  return { tools, pulls }
}

interface WorkspaceMethodsDeps {
  workspaces: Workspaces
  movers: WorkspaceMovers
  live: WorkspaceConversations
  automations: Automations
  withHost<T>(run: (host: AgentHost) => T | Promise<T>): Promise<T>
  /** What a window loads first, and its tabs. */
  session: SessionMethodsDeps
  emit(event: HostEvent): void
  /** The machine the host runs on, which opens, reveals and picks what people ask for. */
  machine: MachineCapability
  windowStream?: (client: string) => string | undefined
  /** A window saying whether it's on screen, for what's sent to it only to be painted; false when it has no stream here. */
  windowShown?: (client: string, shown: boolean) => boolean
}

/** The files people open, the editors and folders they reach for, worktrees, moves, apps and automations. */
export function declareWorkspaceMethods(methods: MethodTable, { workspaces, movers, live, automations, withHost, session, emit, machine, windowStream, windowShown }: WorkspaceMethodsDeps): WatchedFile {
  declareSessionMethods(methods, session)
  const files = declareFileMethods(methods, { withHost, emit, machine })
  methods.handle("mako:pick-folder", (defaultPath?: string) => presentMachine(machine).chooseFolder("Choose a project folder", defaultPath))
  declareProjectMethods(methods, new ProjectFolders({ emit }))
  /** A chat's folder made a project: moved out of Chats, `git init`, its conversations going on there. */
  methods.handle("mako:chat-make-project", (request: ChatProjectRequest): Promise<{ path: string }> => makeChatProject(live, request))
  methods.handle("mako:external-editors", () => listExternalEditors())
  methods.handle("mako:open-in-editor", (path: string, editor?: string) =>
    withHost(async (h) => {
      const absolute = await h.resolvePath(path)
      await openInExternalEditor(machine, absolute, editor)
    })
  )
  methods.handle("mako:reveal", (path: string, place?: "folder") =>
    withHost(async (h) => {
      // Documents open in their default app; anything the default handler
      // would run (bundles, executables, `.command`) is only shown in Finder.
      // The path may come from anywhere, including an agent's answer.
      // `folder`: shown in Finder whatever it is.
      const absolute = await h.resolvePath(path)
      const info = await stat(absolute)
      const present = presentMachine(machine)
      if (place !== "folder" && revealAction(absolute, info) === "open" && (await present.open(absolute))) return
      await present.reveal(absolute)
    })
  )
  declareAutomationMethods(methods, automations)
  declareDoneMethods(methods, workspaces.done, windowStream)
  declareWorktreeMethods(methods, workspaces.worktrees, { heads: listPullHeads, branches: listBranchPulls }, workspaces.retention, workspaces.saved)
  declareProjectSettingsMethods(methods, workspaces.projectSettings)
  declareThreadScratchMethods(methods, workspaces.scratch, workspaces.threadData)
  declareMoveMethods(methods, movers.moves, (target) => moveHold(live, movers.worktreeMoves, movers.moves, target), workspaces.worktrees, (conversationId, outcome) => emit({ type: "workspace-move-adjusted", conversationId, outcome }))
  declarePlanBuildMethods(methods, workspaces.planBuilds)
  declareCheckoutHeadMethods(methods, workspaces.checkoutHeads)
  declareThreadAppMethods(methods, movers.appTools?.desk, movers.sampler, apps => movers.outputHints?.ready(apps) ?? false, windowShown)
  return files
}

export { declareRemoteAppMethods } from "./app-methods.js"

/**
 * A Thread whose worktree's pull request merged is Done (`ThreadStore.markPullMerged`): once per pull request, so a
 * Thread the person moved back stays where they put it as the same merge is read again.
 */
function recordPullChanges(store: ThreadStore | null, changed: readonly WorktreeSummary[], emit: (event: HostEvent) => void, observe: ThreadWorktreeService["finPull"]): void {
  if (!store || !changed.some(summary => summary.pull)) return
  const trees = new Map(store.worktrees().map(tree => [tree.path, tree]))
  const marks = changed.flatMap(({ path, pull }) => {
    const tree = trees.get(path)
    if (!tree || !pull) return []
    if (tree.branch === pull.branch) {
      const stage = pull.state !== "open" ? pull.state : pull.checks === "running" ? "checks" : pull.checks === "failed" ? "failed" : "open"
      observe?.(tree.thread, pull.url, pull.head, stage, true)
    }
    const entry = pull.state === "merged" ? store.markPullMerged(tree.thread, pull.url) : undefined
    return entry ? [entry] : []
  })
  if (marks.length) emit({ type: "thread-marks", marks })
}
export { ProjectCoordinationStore } from "./project-coordination.js"
