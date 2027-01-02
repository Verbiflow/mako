import type { StagingView } from "@mako/host/contracts/project-coordination"
import { TIDY_REASONS } from "@mako/host/contracts/tidy"
import type { DonePreview } from "@mako/host/contracts/done-preview"
import { noFallback, type LimitApproval } from "@mako/host/contracts/limit-policy"
import type { PinTarget } from "@/lib/frozen-pins"
import type { LifecycleBackground, LifecycleState, LifecycleWork } from "@mako/host/contracts/app-lifecycle"
import { suggestionTurn, type PromptSuggestion } from "@mako/host/contracts/prompt-suggestions"
import { mockModelTrace } from "./mock-model-trace"
import { mockIndexOlder, mockIndexOpen, mockIndexSearch } from "./mock-thread-index"
import type { ThreadIndexOlder, ThreadIndexQuery } from "@mako/host/contracts/thread-index"
import type { ProposalKind } from "@mako/host/contracts/config-proposals"
import type { AccountUsageAnswer } from "@mako/protocol/account-usage"
import { getMako } from "@/lib/bridge"
import { harnessLabel } from "@/lib/harness-label"
import { movedWords } from "@mako/host/contracts/fin-fallback"
import { limitWindowName } from "@mako/host/contracts/limit-window"
import { mockBoard, mockIssueDetail, mockPullDetail } from "@/dev/mock-board"
import type { AccountRoom, LimitNoticeChoice, LimitWaitChoice, LimitWaitUntil } from "@mako/host/contracts/agents"
import type { CooldownReading } from "@mako/host/contracts/limit-cooldown"
import { fixtureHarnesses } from "./harness-fixtures"
import type { ToolStep } from "@mako/host/contracts/tool-steps"
import type { HarnessUpdates } from "@mako/host/contracts/harness-updates"
import { FileIndexCore, type FileFoldersOptions, type FileGrepResults } from "@mako/host/contracts/file-index"
import { mockAppshots } from "./mock-appshots"
import { mockAuthoring } from "./mock-authoring"
import { encodeControlVideoBatch } from "@mako/control-runtime/contracts"
import { planContinuation } from "@mako/host/contracts/thread-continuation"
import { workDefault } from "@mako/host/contracts/harness-defaults"
import { TREE_BUDGET, unwrapReviewed, unwrapReviewedNote, type AgentRefused, type AgentsDirected, type AgentsDirectInput, type AgentsRespondInput, type ChildState } from "@mako/host/contracts/agents"
import type { AgentsAnswered } from "@mako/host/contracts/agent-tools"
import { fixtureUsageSummary } from "./usage-fixture"
import type { CheckoutHead } from "@mako/host/contracts/checkout-heads"
import type { HandOffCandidate, HandOffChange, HandOffResult, HandOffSettings, MoveCarried, ThreadContinueOffer, ThreadContinueOutcome, ThreadContinueStep, ThreadHandOff, ThreadMoveStep, ThreadReturnOptions, ThreadReturnStep } from "@mako/host/contracts/cloud-threads"
import { ContinueRecorder } from "@mako/host/contracts/cloud-continues"
import type { ContinueOffer } from "@mako/protocol/continues"
import type { ConversationSettings } from "@mako/host/contracts/turn-continuation"
import { KEEP_AWAKE_BATTERY_FLOOR, type KeepAwakeHold, type KeepAwakeSettings, type KeepAwakeState } from "@mako/host/contracts/keep-awake"
import type { TurnUndoScope } from "@mako/host/contracts/turn-review"
import type { WorkspaceMoves } from "@mako/host/contracts/workspace-moves"
import type { PlanBuilds } from "@mako/host/contracts/plan-builds"
import type { AccessChoices } from "@mako/host/contracts/access-choices"
import { readPreference, type PreferenceSnapshot, type PreferenceValues } from "@mako/host/contracts/preferences"
import { CLOUD_SPEND_DEFAULT_CENTS, type FinChoicesReading } from "@mako/host/contracts/fin-tuning"
import { SessionIdSchema, ThreadIdSchema, type ThreadId, type ThreadPlacement } from "@mako/host/contracts/thread-identity"
import type { ThreadOrigin } from "@mako/host/contracts/thread-origins"
import type { ThreadGroup } from "@mako/host/contracts/thread-groups"
import type { ProjectSettingsChange, ProjectSettingsView } from "@mako/host/contracts/project-settings"
import { worktreeSlug, type ThreadWorktree, type WorktreeStart, type WorktreeReview, type WorktreeStartPoint, type WorktreeSummary, type WorktreeUpdate } from "@mako/host/contracts/thread-worktrees"
import { RAIL_PURPOSES, RAIL_RUNS, RAIL_SUMMARIES, RAIL_THREAD_GROUPS, RAIL_WORKTREES, railProject, railInventory, railRef, railSuiteRemoval } from "./mock-rail-worktrees"
import { mockStorage } from "./mock-storage"
import type { DoneBuildsReport } from "@mako/host/contracts/done-builds"
import { mockProjects } from "./mock-projects"
import { mockApexes, mockBelonging, mockGathers, mockReleases } from "./mock-apexes"
import type { ThreadPurpose } from "@mako/host/contracts/thread-purposes"
import type { ThreadTitleEntry } from "@mako/host/contracts/thread-titles"
import type { ThreadMarkChange, ThreadMarkEntry } from "@mako/host/contracts/thread-marks"
import type { GitHubCloudAccount } from "@mako/host/contracts/github-sign-in"
import { REWIND_POINT_GONE, type FileWriters, type RewindPreview, type WorkspaceSnapshot } from "@mako/host/contracts/workspace-snapshots"
import type { UtilityModelOption, UtilityTask, UtilityTaskState, UtilityWorkChoices, UtilityWorkSettings } from "@mako/host/contracts/utility-work"
import type { NativeRequestInput, NativeRequest } from "@mako/host/contracts/native-requests"
import type { ForkInput, TransferInput } from "@mako/host/contracts/conversation-control"
import { PROVIDER_FAILURE_KINDS, type ProviderFailureKind } from "@mako/host/contracts/provider-failure"
import type { ContextBreakdown, Entry, GitStatus, ThreadRef, LivePermissionRequest, LiveSessionMode, LiveSnapshot, LiveStartOptions, LiveRequest, NativeAgent, PullRequest, UpdateState, UtilityConnection, UtilityProviderInfo } from "@/lib/types"
import type { LivePermissionResponse, PromptAttachment } from "@mako/host/contracts/providers-acp"
import type { AttachmentContent } from "@mako/sessions"
import type { ConversationGoal, GoalCommand } from "@mako/host/contracts/live-goals"
import type { SideConversation, SideExchange, SideQuestionCommand } from "@mako/host/contracts/live-side-questions"
import { reviewDisplayText, type ReviewTarget } from "@mako/host/contracts/live-reviews"
import { REVIEW_FENCE, type ReviewReport } from "@mako/sessions/review"
import { confirmAccount, type ExecutionContext } from "@mako/host/contracts/execution-context"
import { apiKeyLabel, type AccountRemovalOutcome, type AccountRemovalWait } from "@mako/host/contracts/accounts"
import type { FolderRecovery, SignInHold, SignInReadiness } from "@mako/host/contracts/live-conversations"
import type { FolderHold } from "@mako/host/contracts/folder-hold"
import { continueTurnPrompt } from "@mako/host/contracts/turn-continuation"
import { z } from "zod"
import type { SessionSettings } from "@mako/sessions/settings"
import { reduceLiveUpdates, type LiveUpdate } from "@mako/sessions/live-content"
import { turnFailedEvent } from "@mako/sessions/events"
import type { RecordRef } from "@mako/sessions/entries"
import type { RestorePlan } from "@mako/host/contracts/restore-plan"
import type { ThreadHarnessCheck } from "@mako/host/contracts/cloud-harnesses"
import type { UnreadReport } from "@mako/host/contracts/unread-records"
import type { StoreFormats } from "@mako/host/contracts/store-formats"
import type { FileEventsSample, FileEventsService } from "@mako/host/contracts/file-events-service"
import type { McpSignIns } from "@mako/host/contracts/mcp-sign-ins"
import type { EntryOriginal, OriginalPart } from "@mako/sessions/record-original"
import type { LiveHistoryAddress, LiveHistoryRead } from "@mako/host/contracts/live-history"
import { ENVIRONMENT_SETUP_PROMPT } from "@mako/host/contracts/thread-environments"
import { playSetupTurn } from "./mock-setup-turn"
import { MOCK_GITHUB_USER_ID, MOCK_MACHINES, mockCloudAccount } from "./mock-cloud-account"
import { mockCarriedFiles, mockGlobalInstructions } from "./mock-carried-files"
import { mockProjectVariables } from "./mock-project-variables"
import { mockEnvironmentSetup } from "./mock-environment-setup"
import { mockCloudStart } from "./mock-cloud-start"
import { mockSetup } from "./mock-setup"
import { mockSimulators } from "./mock-simulators"
import { mockGitHubToken } from "./mock-github-token"
import { mockCloudAccess } from "./mock-cloud-access"
import { mockApiKeys } from "./mock-api-keys"
import { mockModelConnections } from "./mock-model-connections"
import { matchPullRequests, pullSearchLimit, type PullRequestListing } from "@mako/host/contracts/pull-request-search"
import { matchIssues, type IssueListing } from "@mako/host/contracts/issue-search"
import { mockSetupMoment } from "./mock-thread-app"
import { skillDeliveryFor } from "@mako/host/contracts/skill-reach"
import type { AccountLogin, AccountLoginKind, AccountLoginResult, AccountProviderInfo, AccountRemovalPlan, AccountRemovalSession, AccountUsage, HarnessAccount, ResetCreditOutcome } from "@mako/host/contracts/accounts"
import type { ThreadFileContext } from "@mako/host/contracts/conversation-session"
import type {
  LiveSessionState,
  BootPayload,
  HostEvent,
  SessionMeta,
} from "@/lib/types"
import {
  GIT,
  INTEGRATIONS,
  MCP,
  MESSAGES,
  META,
  MODELS,
  SKILLS,
  TREE,
  mockMcpListChange,
  sessions,
} from "./mock-fixtures"
import { mockDiffComments } from "./mock-diff-comments"
import { mockBackups } from "./mock-backups"
import {
  createCapabilities,
  mockThreads,
} from "./mock-runtime-fixtures"
import { automationRefs, automationSnapshots, automationSummaries, mockAutomations, mockConfigProposals, RUN_THREADS } from "./mock-automations"
import { mockCloudMachine } from "./mock-cloud-machine"
import { busyRefs, busySnapshot, busySummaries, BUSY_SESSIONS, BUSY_THREAD, BUSY_TITLE } from "./mock-busy-thread"
import { LONG_CONVERSATION, LONG_THREAD, LONG_TITLE, longReader, longRefs, longSnapshot, longSummary } from "./mock-long-thread"
import { cloudOpenRefusal, cloudThreadScene, cloudThreadSnapshot, cloudThreadSummary } from "./mock-cloud-thread"
import { mockCheckpointChange, mockCheckpointSettings, mockCloudCheckpoints, mockDeleteCloudCheckpoints } from "./mock-cloud-checkpoints"
import { openAsk } from "@mako/host/contracts/children"
import { PORT_QUESTION, WAKE_QUESTIONS, WAKE_QUESTIONS_TITLE } from "./mock-questions"
import type { LiveInputQuestion } from "@mako/host/contracts/live-questions"
import { ELSEWHERE_ROWS, ONE_PROJECT_RECORDS, ONE_PROJECT_ROWS, oneProjectScene, PROJECT_IDENTITY_SCENE, projectIdentityCloudHistory, projectIdentityRefs, sceneIdentity } from "./mock-project-identity"
import { AWAY_DEVICE_SCENE, AWAY_FOLDER, AWAY_IDENTITY, AWAY_LOCAL, awayDeviceRefs, awayFile, awayDeviceSnapshot, awayDeviceSummaries, awayRepairing } from "./mock-away-device"
import { apexWorktrees, apexWorktreeSummaries, benchChild, benchApexes, CHURN, apexRefs, apexSnapshots, apexSummaries, apexThreadSpend, APEX_CONVERSATION, APEX_THREAD, APEX_TITLE } from "./mock-apex-thread"

/** What the mock host suggests after the cloud Thread's turn (`?app=cloud-thread&prompt-suggestion`). */
const MOCK_PROMPT_SUGGESTION = "Run the full suite and open a pull request"

/** The repository's pull requests as the `#` menu finds them. */
/** A row the fixture didn't place gets the Thread id the host's store would give it: one per path, the same every read. */
function withThreadId(ref: ThreadRef): ThreadRef {
  if (ref.threadId) return ref
  let hash = 0x811c9dc5
  for (const char of ref.path) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0
  const hex = hash.toString(16).padStart(8, "0")
  return { ...ref, threadId: `${hex}-0000-4000-8000-${hex}${hex.slice(0, 4)}` }
}

/** The fixture GitHub owner's avatar: a mark on its own ground, as an owner's logo is. */
const ACME_AVATAR = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#24292f"/><path d="M32 12 52 50H12Z" fill="#f6f8fa"/><path d="M32 30 41 47H23Z" fill="#24292f"/></svg>')}`
/** The fixture's `mako` keeps a logo in its folder (`projectImage`): a fin on the sea, as a repository's own picture. */
const REPOSITORY_LOGO = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#0e2a3a"/><path d="M14 14c20 3 31 17 38 36H14c5-8 8-22 0-36Z" fill="#e6f3f7"/><path d="M14 50h38L21 30c0 7-2 14-7 20Z" fill="#5fc4d6"/></svg>')}`
const HARBOR_AVATAR = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#0b5c6b"/><circle cx="32" cy="32" r="16" fill="#e8f4f6"/></svg>')}`

const MOCK_PULLS: PullRequestListing[] = [
  { number: 812, title: "Retry billing webhooks with backoff", state: "open", draft: false, url: "https://github.com/you/mako/pull/812", head: "mako/billing-webhooks", base: "main", author: "you", updatedAt: "2026-10-12T09:10:00Z" },
  { number: 806, title: "Queue payments behind the retry budget", state: "open", draft: true, url: "https://github.com/you/mako/pull/806", head: "mako/payments-queue", base: "main", author: "ada", updatedAt: "2026-10-11T16:40:00Z" },
  { number: 798, title: "Set up the API's local database", state: "merged", draft: false, url: "https://github.com/you/mako/pull/798", head: "mako/set-up-api", base: "main", author: "you", updatedAt: "2026-10-09T12:00:00Z" },
  { number: 781, title: "Drop the legacy webhook signer", state: "closed", draft: false, url: "https://github.com/you/mako/pull/781", head: "fix/retry-budget", base: "main", author: "grace", updatedAt: "2026-10-02T08:30:00Z" },
]

const MOCK_ISSUES: IssueListing[] = [
  { number: 820, title: "Billing webhooks stall after an outage", state: "open", url: "https://github.com/you/mako/issues/820", author: "ada", labels: ["bug"], updatedAt: "2026-10-12T11:20:00Z" },
  { number: 815, title: "Retry budget for payment retries", state: "open", url: "https://github.com/you/mako/issues/815", author: "you", labels: ["payments"], updatedAt: "2026-10-11T09:00:00Z" },
  { number: 790, title: "Webhook signer rotation", state: "closed", url: "https://github.com/you/mako/issues/790", author: "grace", labels: [], updatedAt: "2026-10-03T15:00:00Z" },
]

const SETUP_WORKTREE_ROOT = "/Users/you/.mako/worktrees"

/** The fixture projects' checkouts: one on its default branch, one mid-feature, one mid-rebase. */
export const MOCK_HEADS = new Map<string, CheckoutHead>([
  ["/Users/you/mako", { kind: "branch", name: "main" }],
  ["/Users/you/api", { kind: "branch", name: "billing-webhook-retries" }],
  ["/Users/you/site", { kind: "rebasing", name: "pricing-table" }],
])

async function mockThreadContexts(paths: string[]): Promise<Array<ThreadFileContext | null>> {
  return paths.map((path) => {
    const file = `/mock/transcripts/${encodeURIComponent(path)}/transcript.md`
    return {
      kind: "file" as const,
      file,
      note: `<mako_transcript>\nThis conversation's history (Codex, 1 turn) is in ${file}.\n</mako_transcript>`,
      title: "Referenced conversation",
      harness: "codex",
      turns: 1,
      digest: "0".repeat(64),
      losses: [],
    }
  })
}

/**
 * A fake agent host for design work.
 *
 * Load the dev server with `?mock` and the desk boots against fixtures instead
 * of a real agent, so layout, density, and motion can be judged in a browser
 * without spending tokens. Dev-only; never bundled into a production build.
 */

/** What the page staged, so a pasted or reloaded attachment reads back the words it was given. */
const STAGED_TEXT = new Map<string, string>()
const STAGED_MEDIA = new Map<string, string>()

/**
 * A sent file as the host keeps it (`LiveAssets.retainPrompt`): a copy of its own named by its content, so the
 * message's attachments name another path than the staged one its words' context block names, and that copy reads
 * back as the staged file did.
 */
function keptLikeTheHost(attachments: readonly PromptAttachment[]): PromptAttachment[] {
  return attachments.map((attachment) => {
    if (!attachment.path || attachment.path.startsWith("/tmp/mako-assets/")) return attachment
    let hash = 0
    for (const char of attachment.path) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
    const kept = `/tmp/mako-assets/${hash.toString(16).padStart(8, "0")}-${attachment.name}`
    const text = STAGED_TEXT.get(attachment.path)
    if (text !== undefined) STAGED_TEXT.set(kept, text)
    const media = STAGED_MEDIA.get(attachment.path)
    if (media !== undefined) STAGED_MEDIA.set(kept, media)
    return { ...attachment, path: kept }
  })
}

/** A message's attachments as the host draws them with its words (`LiveDispatch`'s user update). */
function drawnAttachments(attachments: readonly PromptAttachment[]): AttachmentContent[] {
  return attachments.map((attachment) => ({
    type: "attachment", name: attachment.name, mimeType: attachment.mimeType,
    source: attachment.path ? { kind: "file", path: attachment.path }
      : attachment.data ? { kind: "inline", data: attachment.data } : { kind: "unavailable", reason: "Attachment bytes were not retained" },
  }))
}
/** A file staged in pieces (`stageFilePart`), as base64 so far, by its path. */
const STAGED_PARTS = new Map<string, string>()

const utilityChoices: UtilityWorkChoices = { commit: "auto" }
/** Whether a fixture hands agents to the cloud as the Mac sleeps. */
/** The fixture's hand-off choices: projects kept out of cloud checkpoints by folder. */
type MockHandOff = { value: boolean; checkpoints: boolean; offline: boolean; off: string[] }
const mockHandOffOnSleep: MockHandOff = { value: true, checkpoints: true, offline: false, off: [] }
/** The fixture's hand-off settings: cloud checkpoints on (the account's default) and moving when offline off. */
const mockHandOffSettings = (): HandOffSettings => mockCheckpointSettings({ onSleep: mockHandOffOnSleep.value, checkpoints: mockHandOffOnSleep.checkpoints, offline: mockHandOffOnSleep.offline, ...mockHandOffOnSleep.off.length && { checkpointsOff: mockHandOffOnSleep.off } })
/**
 * Keeping the fixture's Mac awake: on, as on a new Mac. `?awake=3` has three agents at work, `?awake=lid:3` with the lid
 * held too, `?awake=battery:3` on a battery below the floor, `?awake=failed:3` with nothing held; nothing works without it.
 */
interface MockKeepAwake { settings: KeepAwakeSettings }
const mockKeepAwakeScene = new URLSearchParams(globalThis.location?.search).get("awake") ?? ""
const mockKeepAwake: MockKeepAwake = { settings: { on: true, lidClosed: mockKeepAwakeScene.startsWith("lid:") } }
function mockKeepAwakeState(): KeepAwakeState {
  const agents = Number(mockKeepAwakeScene.split(":").at(-1) || 0)
  const hold: KeepAwakeHold = !mockKeepAwake.settings.on || agents === 0
    ? { kind: "rest" }
    : mockKeepAwakeScene.startsWith("battery:")
      ? { kind: "low-battery", agents, percent: 14, floor: KEEP_AWAKE_BATTERY_FLOOR }
      : mockKeepAwakeScene.startsWith("failed:")
        ? { kind: "failed", agents }
        : { kind: mockKeepAwake.settings.lidClosed ? "lid" : "idle", agents }
  return { settings: mockKeepAwake.settings, hold }
}
/** The fixture's conversation settings, off as on a new Mac. */
interface MockConversationSettings { value: ConversationSettings }
const mockCommitAttribution = { value: { on: true } }
const mockConversationSettings: MockConversationSettings = { value: { continueAfterRestart: false } }
/**
 * `?return=project-gone`: the way back is refused before
 * the cloud is asked, the project the worktree was made from gone from this Mac, until the folder it moved to is
 * chosen (the folder chooser answers `MOCK_MOVED_PROJECT`). `?return=names`: the cloud added a file whose name differs
 * only by case from another's, which a Windows computer can't hold; brought back once more, it comes.
 * `?return=unsettled-cloud` and `?return=unsettled-here`: the first way back is left unsettled, waiting on the cloud's answer or on this Mac's own work; asked again, it comes.
 * `?return=guessed`: nothing could say what the cloud began from, so what came back is the person's to check. `?return=apart`:
 * its work came back to a worktree its conversation can't go on in.
 * `?return=merged`: the person changed its worktree here meanwhile, so it comes back merged, one file in conflict and
 * one outside the worktree the person changed meanwhile, whose cloud copy is kept for them to compare.
 */
const mockReturnScene = { value: new URLSearchParams(globalThis.location?.search).get("return") ?? "" }
/** Where the fixture's project moved to, as the person chooses it in the folder chooser. */
/** The limit a Thread's own account is out on in the accounts scene, as the host names it. */
const MOCK_LIMIT_WINDOW = limitWindowName({ windowMinutes: 300 })
const MOCK_MOVED_PROJECT = "/Users/you/Code/billing-api"
const MOCK_RETURN_WORKTREE = "/Users/you/.mako/worktrees/billing-api-3f2a91c0/retry-billing-webhooks"

/** The fixture's Continue in the cloud: another Mac's Thread, read here from its copy while that Mac is off. */
export const MOCK_CONTINUE_DEVICE = "5f0d0000-0000-4000-8000-00000000d0d0"
const MOCK_CONTINUE_BY = "5f0d0000-0000-4000-8000-00000000d0d1"
export const MOCK_CONTINUE_THREAD = "7c0a0000-0000-4000-8000-0000000c0c01"
export const MOCK_CONTINUE_SESSION = "7c0a0000-0000-4000-8000-0000000c0c02"
export const MOCK_CONTINUE_CONVERSATION = "7c0a0000-0000-4000-8000-0000000c0c03"
const MOCK_CONTINUE_CLOUD_THREAD = "7c0a0000-0000-4000-8000-0000000c0c04"
const MOCK_CONTINUE_OFFER = () => ({
  offer: true as const,
  thread: MOCK_CONTINUE_THREAD,
  from: MOCK_CONTINUE_DEVICE,
  since: new Date(Date.now() - 25 * 60_000).toISOString(),
  ...mockContinueCheckpoint(Date.now() - 25 * 60_000),
  folder: "/Users/ada/src/payments",
  repository: { url: "https://github.com/ada/payments", branch: "mako/retry-backoff" },
  sessions: [{ session: MOCK_CONTINUE_SESSION, harness: "codex", title: "Retry failed charges with backoff", freshness: { originalsAt: new Date(Date.now() - 26 * 60_000).toISOString(), behind: new URLSearchParams(globalThis.location?.search).get("continue") === "behind" } }],
})
const mockContinues = new ContinueRecorder()
/**
 * `?checkpoint=`: the Mac keeps a cloud checkpoint the continue goes on from (`@mako/protocol/device-checkpoints`):
 * `fresh`, taken 40 s before it went quiet; `working`, 8 s before, with a turn running; `older`, 12 min before, two
 * files left on the Mac. Without it, the branch as pushed.
 */
function mockContinueCheckpoint(since: number): Pick<ContinueOffer & { offer: true }, "checkpoint"> {
  const scene = new URLSearchParams(globalThis.location?.search).get("checkpoint")
  const taken = (before: number) => ({ at: new Date(since - before - 900).toISOString(), heardAt: new Date(since - before).toISOString() })
  if (scene === "fresh") return { checkpoint: { ...taken(40_000), changed: 3, unpushed: 2, left: 0, running: false } }
  if (scene === "working") return { checkpoint: { ...taken(8_000), changed: 5, unpushed: 0, left: 0, running: true } }
  if (scene === "older") return { checkpoint: { ...taken(12 * 60_000), changed: 1, unpushed: 4, left: 2, leftWhy: ["secret", "too-large"], running: false } }
  return {}
}
/** `?move=access`: whether the fixture's GitHub App has been given the private repository yet. */
let mockGitHubLinked: GitHubCloudAccount | null = null
let mockDeviceAskedAt = 0
let mockAccessGranted = false
const MOCK_PROVIDERS: UtilityProviderInfo[] = [
  { id: "google", name: "Google", description: "Gemini with a Google AI Studio API key" },
  { id: "openai", name: "OpenAI", description: "GPT models with an OpenAI API key" },
  { id: "anthropic", name: "Anthropic", description: "Claude with an Anthropic API key" },
  { id: "openai-compatible", name: "OpenAI-compatible", description: "OpenRouter, local models, or your own endpoint" },
]
// The mock drafts a message, so it starts with the key it drafts with; `?mock&keys=0` starts with none.
const MOCK_GITHUB_AVATAR = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-0.5 -0.5 6 6" shape-rendering="crispEdges"><rect x="-0.5" y="-0.5" width="6" height="6" fill="#f0f0f0"/><path fill="#3fae8c" d="${[
    [0, 0], [4, 0], [1, 1], [3, 1], [2, 1], [0, 2], [4, 2], [2, 2], [1, 3], [3, 3], [0, 4], [4, 4], [2, 4],
  ].map(([x, y]) => `M${x} ${y}h1v1h-1z`).join("")}"/></svg>`
)}`

let mockConnections: UtilityConnection[] = new URLSearchParams(globalThis.location?.search).get("keys") === "0"
  ? []
  : [{ provider: "google", model: "gemini-3.8-flash", name: "Gemini 3.8 Flash", contextTokens: 1_048_576 }]

let mockHarnessOrder: string[] = []
/** `harness:name` of fixture accounts signed in again, whose usage reads again. */
const mockRenewed = new Set<string>()
/** When each `harness:name` login was last signed in: Mako's own sign-in, or the fixture event standing in for a terminal's. */
const mockSignedInAt = new Map<string, number>()
if ("addEventListener" in globalThis)
  window.addEventListener("mako:fixture-terminal-login", (event) => {
    const harness = z.string().safeParse(event instanceof CustomEvent ? event.detail : undefined)
    if (harness.success) mockSignedInAt.set(`${harness.data}:default`, Date.now())
  })
/** Automatic resolves to the first connection, as the host's `UtilityWork` does. */
function mockUtilityWork(): UtilityWorkSettings {
  const options: UtilityModelOption[] = mockConnections.map((connection) => ({
    id: `${connection.provider}/${connection.model}`,
    label: connection.name ?? connection.model,
    via: MOCK_PROVIDERS.find((provider) => provider.id === connection.provider)?.name ?? connection.provider,
    source: connection.provider,
  }))
  const state = (task: UtilityTask): UtilityTaskState => {
    const choice = utilityChoices[task]
    const resolved = choice === "auto" ? options[0] : options.find((option) => option.id === choice)
    return { choice, options, resolved, reason: resolved ? undefined : "Connect an API key in Settings › Git to generate commit messages." }
  }
  return { commit: state("commit"), titles: utilityChoices.titles !== false, suggestions: utilityChoices.suggestions !== false }
}

/** What the mock "person" picks: the fixture pricing page's trial button, drawn here for its crop. */
function mockPick() {
  const canvas = document.createElement("canvas")
  canvas.width = 123
  canvas.height = 55
  const context = canvas.getContext("2d")
  if (context) {
    context.fillStyle = "#ffffff"
    context.fillRect(0, 0, 123, 55)
    context.fillStyle = "#24211e"
    context.beginPath()
    context.roundRect(8, 8, 107, 39, 8)
    context.fill()
    context.fillStyle = "#ffffff"
    context.font = "550 15px -apple-system, sans-serif"
    context.fillText("Start a trial", 22, 33)
  }
  const data = canvas.toDataURL("image/png").split(",")[1] ?? ""
  return {
    url: "http://rail-re-render-audit.thread.localhost:20140/pricing",
    title: "Pricing · Fixture app",
    comment: "Make this the primary colour",
    send: false,
    elements: [{
      tag: "button",
      selector: "article[aria-label=\"Team plan\"] button.cta",
      role: "button",
      name: "Start a trial",
      html: "<button type=\"button\" class=\"cta\">\n  Start a trial\n</button>",
      styles: "padding: 8px 14px\nborder-radius: 8px\nbackground-color: rgb(36, 33, 30)\ncolor: rgb(255, 255, 255)",
      box: { x: 628, y: 226, width: 107, height: 39 },
      component: "PlanCard",
      source: { file: "src/PlanCard.tsx", line: 13, column: 7 },
      label: "PlanCard",
      image: { data, mimeType: "image/png" as const },
      frame: false,
    }],
  }
}

const MOCK_NOTIFICATIONS = new URLSearchParams(globalThis.location?.search).get("notifications")
const MOCK_NOTIFICATION_PERMISSION = MOCK_NOTIFICATIONS === "blocked" ? "denied" : MOCK_NOTIFICATIONS === "granted" ? "granted" : "unsupported"

/** Each start on another device the mock was asked for, on `window.__mockDeviceStarts` for a check to read. */
const mockDeviceStarts: Array<{ device: string; harness: string; cwd: string; worktree: boolean; cloud: boolean; tuning?: unknown; account?: string }> = []
Object.assign(globalThis, { __mockDeviceStarts: mockDeviceStarts })

/**
 * What Restart would wait for or stop (`?lifecycle=`): `background`, a server an agent left running with nothing at work;
 * `turn-and-background`, the same beside a running turn. Absent, nothing.
 */
function mockLifecycle(kind: string | null): LifecycleState {
  const server: LifecycleBackground = { id: "mock-studio", title: "Review the release candidate", provider: "codex", cwd: "/Users/someone/projects/review-studio", processes: [{ id: "exec-3d5c5855", label: "Review Studio on port 20053" }], unnamed: 0 }
  const turn: LifecycleWork = { id: "mock-turn", token: "mock-turn", title: "Tidy the release notes", provider: "claude", cwd: "/Users/someone/projects/mako", status: "running", stoppable: true }
  if (kind === "background") return { work: [], background: [server], revision: "fixture", operation: { kind: "idle" } }
  if (kind === "turn-and-background") return { work: [turn], background: [server], revision: "fixture", operation: { kind: "idle" } }
  return { work: [], revision: "fixture", operation: { kind: "idle" } }
}

async function mockTurnMedia(checks: readonly unknown[]) {
  return checks.map(() => ({ kind: "dropped" as const, reason: "The browser mock has no filesystem" }))
}

/**
 * The mock host's repair of the account's list as the host runs it (`#afterRepair`): `stall` ends its read of the list
 * with the repair incomplete (`live-repair`); a read during a stalled repair reads the list again, which stalls again
 * unless the scene said it `heal`s, when it completes the repair (`complete`) before the read is answered.
 */
function mockRepair(emit: (event: HostEvent) => void, complete: () => void) {
  let stalled = false
  let heals = false
  return {
    stall() {
      stalled = true
      emit({ type: "live-repair", stalled: true })
    },
    heal() {
      heals = true
    },
    read() {
      if (!stalled) return
      emit({ type: "live-repair", stalled: false })
      if (!heals) return emit({ type: "live-repair", stalled: true })
      stalled = heals = false
      complete()
    },
    /** The repair completed by itself: a read of the list begun since. */
    over() {
      if (stalled) emit({ type: "live-repair", stalled: false })
      stalled = heals = false
    },
  }
}
let awayRepair: ReturnType<typeof mockRepair> | undefined

export function installMockBridge() {
  const params = new URLSearchParams(globalThis.location?.search)
  if (params.get("github") === "linked")
    mockGitHubLinked = { id: "9100224", login: "previous", source: "linked", linkedAt: new Date().toISOString() }
  const pickStarted = new Map<string, number>()
  const listeners = new Set<(event: HostEvent) => void>()
  const emit = (event: HostEvent) =>
    listeners.forEach((listener) => listener(event))
  // `?events`: a UI check sends host events as the host would (another device's Thread listed), through the window's own path.
  if (new URLSearchParams(globalThis.location?.search).has("events")) Reflect.set(globalThis, "makoMockHost", { emit })
  // A screenshot check can hold a move's phase until both themes have drawn it, rather than racing its timer.
  let holdMovePhase = false
  let releaseMovePhase: (() => void) | undefined
  const nextMovePhase = () => {
    if (!releaseMovePhase) throw new Error("No mock move phase is waiting")
    const release = releaseMovePhase
    releaseMovePhase = undefined
    release()
  }
  const waitMovePhase = () => new Promise<void>((resolve) => {
    if (holdMovePhase) releaseMovePhase = resolve
    else setTimeout(resolve, 900)
  })
  if (new URLSearchParams(globalThis.location?.search).has("move-steps")) Reflect.set(globalThis, "mockMovePhases", {
    hold: () => { holdMovePhase = true },
    next: nextMovePhase,
    run: () => {
      holdMovePhase = false
      if (releaseMovePhase) nextMovePhase()
    },
  })
  /**
   * `?app=rail&since=commits|behind|pull|landed`: the tab works in the
   * billing-webhooks worktree, with commits main lacks; `behind` adds 4 from
   * origin/main whose Update stops on a conflict, `pull` has its pull request
   * open, `failing` has it open with two checks failing, `landed` has its work in main. Merging lands it; opening a pull
   * request opens one.
   */
  const since = "location" in window ? new URLSearchParams(window.location.search).get("since") : null
  const sinceWorktree = since === "commits" || since === "behind" || since === "pull" || since === "failing" || since === "landed" ? RAIL_WORKTREES[0] : undefined
  let sinceLanded = since === "landed"
  const sincePull = (number: number): PullRequest => ({
    number, title: "Retry billing webhooks with backoff", body: "", state: "open", draft: false,
    url: `https://github.com/you/api/pull/${number}`, head: RAIL_WORKTREES[0].branch, base: "main",
    additions: 60, deletions: 9, files: 2, mergeable: "clean", reviewDecision: "required",
    checks: [{ name: "test", state: "passed" }, { name: "lint", state: "running" }], reviews: [],
  })
  let sinceOpen: PullRequest | null = since === "pull" ? sincePull(812)
    : since === "failing" ? { ...sincePull(812), checks: [{ name: "test", state: "failed" }, { name: "typecheck", state: "failed" }, { name: "lint", state: "passed" }] }
    : null
  const removedWorktrees = new Set<string>()
  const listedWorktrees = () => ({
    root: SETUP_WORKTREE_ROOT,
    worktrees: [...(setupWorktree ? [setupWorktree] : []), ...madeWorktrees, ...(scene === "rail" ? RAIL_WORKTREES : []), ...(scene === "apex" ? apexWorktrees() : [])].filter((worktree) => !removedWorktrees.has(worktree.path)),
  })
  let meta = { ...META }
  if (sinceWorktree) meta.cwd = sinceWorktree.path
  const capabilities = createCapabilities()
  let sinceConflict = false
  const sinceBehind = () => ({ from: "origin/main", commits: since === "behind" && !sinceConflict && !sinceLanded ? 4 : 0 })
  const gitStatus = (): GitStatus => sinceWorktree
    ? {
        ...GIT,
        cwd: sinceWorktree.path,
        root: sinceWorktree.path,
        branch: sinceWorktree.branch,
        ahead: 0,
        behind: 0,
        operation: sinceConflict ? "merge" : undefined,
        files: sinceConflict
          ? [{ path: "src/billing/retry.ts", status: "conflicted", staged: false, insertions: null, deletions: null, binary: false }]
          : [],
      }
    : openedCwd ? { ...GIT, cwd: openedCwd, root: openedCwd } : GIT
  // The folder `setCwd` last opened: its status is read there, as `setCwd` answered it.
  let openedCwd: string | undefined

  const nativeRequests: NativeRequest[] = []
  const projectChats = new Map<string, string>()
  const liveSnapshots = new Map<string, LiveSnapshot>()
  /** Each folder the away-device scene's desk asked another device to prove its link for. */
  const linkAsks: string[] = []
  let mockPaused: { at: number } | null = null
  const respondCalls: Array<AgentsRespondInput & { conversation: string }> = []
  const continueCalls: string[] = []
  const shiverContinueCalls: { conversation: string; request: string; choice: LimitNoticeChoice }[] = []
  const waitUntilCalls: { conversation: string; request: string; until: LimitWaitUntil; choice: LimitWaitChoice }[] = []
  let shiverLimitRoom = true
  /** Multiple accounts' scenes (`docs/multiple-accounts.md`): the line before sending, the tree's accounts, the clicks. */
  let mockRoom: AccountRoom | null = null
  /** What each account's limits hold it to, as a scene sets it (`accountCooldowns`). */
  const mockCooldowns = new Map<string, { model?: string; reading: CooldownReading }[]>()
  // `?limit=out`: Codex's account in use is out for three hours, so Settings › Accounts offers the one with room.
  if (new URLSearchParams(globalThis.location?.search).get("limit") === "out")
    mockCooldowns.set("codex:personal", [{ reading: { state: "out", until: Date.now() + 3 * 3_600_000 } }])
  let treeOnAccount = false
  /** The host names the limit a Thread's own account is out on (`LimitPlaces.window`), as its reading or cooldown does. */
  let limitWindowNamed = false
  const switchCalls: { conversation: string; account: string }[] = []
  /** A Thread a limit moved, offered back at its reset (`agentsBackPlace`), as a test sets it. */
  const mockBacks = new Map<string, { label: string; at: number }>()
  const backCalls: string[] = []
  let shiverNextCalls = 0
  const shiverWait = crypto.randomUUID()
  /** Sessions whose work is paused because the account signed out mid-turn, as the host pauses them. */
  const signInPauses = new Map<string, SignInHold>()
  /** Messages that already waited for this Mac to hear its account. */
  const ownerChecked = new Set<string>()
  const emitRequests = (id: string, next: LiveSnapshot, updates: LiveUpdate[] = []) => {
    liveSnapshots.set(id, next)
    acpSessions.set(id, next.session)
    emit({ type: "live-batch", batch: { id, revision: next.revision, updates, session: next.session, requests: next.requests } })
  }
  /** What waited for a mock folder goes, as the host sends it once the folder is back. */
  const releaseMockFolder = (id: string, note?: string): FolderRecovery => {
    const snapshot = liveSnapshots.get(id)
    if (!snapshot) return { kind: "back" }
    const updates: LiveUpdate[] = []
    const requests = snapshot.requests.map((request): LiveRequest => {
      if (!request.folder) return request
      const rest = { ...request }
      delete rest.folder
      updates.push(...mockReply(snapshot.session, request, snapshot.session.settings).updates)
      return { ...rest, status: "completed" }
    })
    emitRequests(id, { ...snapshot, session: { ...snapshot.session, status: "ready", connection: "connected" }, revision: snapshot.revision + 1, requests, blocks: reduceLiveUpdates(snapshot.blocks, withHarness(snapshot.session.harness, updates)) }, updates)
    return note ? { kind: "back", note } : { kind: "back" }
  }
  const signInReadiness = (id: string): SignInReadiness | null => {
    const hold = signInPauses.get(id)
    if (!hold) return null
    const selected = fixtureAccounts().find((account) => account.harness === hold.harness && account.active && !account.missing)
    if (selected && selected.name !== hold.account) return "ready"
    return (mockSignedInAt.get(`${hold.harness}:${hold.account}`) ?? 0) > hold.at ? "ready" : "signed-out"
  }
  /** The fixture's logins, read by live sessions to launch and switch accounts as the host does. */
  let fixtureAccounts: () => HarnessAccount[] = () => []
  /** What a session launched now runs as: the harness's selected login, confirmed where the harness reports one. */
  const accountContext = (harness: string): ExecutionContext | undefined => {
    const selected = fixtureAccounts().find((account) => account.harness === harness && account.active && !account.missing)
    if (!selected || selected.source === "model-provider") return undefined
    const reports = harness === "claude" || harness === "codex" || harness === "cursor"
    // The Claude login named "account-team" stays signed in natively as someone
    // else, so the fixture can show a session refusing to run as the wrong person.
    const principal = selected.name === "account-team" ? "personal@example.com" : selected.email
    const identity: ExecutionContext["identity"] = reports && principal
      ? { kind: "reported", principal, backend: "subscription", via: "fixture" }
      : { kind: "unavailable", reason: "The fixture harness does not report an identity." }
    return {
      transport: "fixture",
      runtime: { kind: "unavailable", reason: "Fixture." },
      account: { kind: "configured", name: selected.name, managed: selected.source === "mako" },
      identity,
      credential: { kind: "unavailable", reason: "Fixture." },
      confirmation: confirmAccount(identity, selected.email),
      service: { kind: "unavailable", reason: "Fixture." },
      store: { kind: "unavailable", reason: "Fixture." },
    }
  }
  /** What follows the window's first read of the boot, once: a scene's batches the host says after it. */
  const afterBoot: Array<() => void> = []
  const boot: BootPayload = {
    live: [],
    tabs: [
      {
        id: "tab-1",
        session: { meta, messages: MESSAGES, tree: TREE },
        git: gitStatus(),
        capabilities,
      },
    ],
    activeTabId: "tab-1",
    models: MODELS,
    platform: "darwin",
  }

  const update = (patch: Partial<SessionMeta>) => {
    meta = { ...meta, ...patch }
    emit({ type: "meta", meta })
  }

  // Tabs in the browser mock are cosmetic: there is no second runtime to run,
  // so a new tab is another view of the same fixture. Enough to lay out the
  // strip against, not enough to pretend it is the real thing.
  let tabCount = 1
  let acpCount = 0
  const acpSessions = new Map<string, LiveSessionState>()
  const mockTab = (id: string) => ({
    id,
    session: { meta, messages: MESSAGES, tree: TREE },
    git: gitStatus(),
    capabilities,
  })

  // Node tests install the bridge on a bare `window` with no address.
  const remoteApex = new URLSearchParams(globalThis.location?.search).get("apex") === "remote"
  const scene = "location" in window ? new URLSearchParams(window.location.search).get("app") : null
  const setupScene = scene === "setup" || scene === "setup-here" || scene === "setup-fallback"
  const benchScene = benchApexes(scene === "apex" ? Number(new URLSearchParams(window.location.search).get("apexes") ?? 0) : 0, 20)
  /**
   * `?app=kept`: sessions their harness deleted, at the top of the rail: one
   * whose records Mako's record store kept, and one only Mako's copy keeps
   * (`ThreadRef.copyOnly`), as the archive's migration leaves them.
   */
  const keptScene = scene === "kept"
  /** `?app=busy`: a long Thread of four Sessions, its first waiting on three agents and twenty-two commands. */
  const automationMock = mockAutomations(emit)
  /** An agent's ask taken out of its conversation, as the host settles it once answered or decided. */
  const settleAgentAsk = (conversationId: string, ask: string) => {
    const snapshot = liveSnapshots.get(conversationId)
    if (!snapshot?.control?.asks?.some((each) => each.id === ask)) return
    const control = { ...snapshot.control, asks: snapshot.control.asks.filter((each) => each.id !== ask) }
    const next = { ...snapshot, revision: snapshot.revision + 1, control }
    liveSnapshots.set(conversationId, next)
    emit({ type: "live-batch", batch: JSON.parse(JSON.stringify({ id: conversationId, revision: next.revision, updates: [], control })) })
  }
  /** `?app=automations`: the Threads automations ran and the Thread proposing a change, live, its proposal in the Inbox. */
  if (scene === "automations") {
    for (const snapshot of automationSnapshots()) {
      liveSnapshots.set(snapshot.session.id, snapshot)
      acpSessions.set(snapshot.session.id, snapshot.session)
    }
    boot.live.push(...automationSummaries())
    // The proposer's ask, as the host's control-only batch says it once the window listens: a moment after the window
    // has read the boot, which lists the Thread. Timed from the mock's start, a slow page read the boot after it and
    // the batch went to a Thread the window didn't hold yet, so the ask never showed.
    afterBoot.push(() => setTimeout(() => {
      const snapshot = liveSnapshots.get(RUN_THREADS.proposer.conversation)
      if (!snapshot?.control) return
      const next = { ...snapshot, revision: snapshot.revision + 1 }
      liveSnapshots.set(snapshot.session.id, next)
      emit({ type: "live-batch", batch: JSON.parse(JSON.stringify({ id: snapshot.session.id, revision: next.revision, updates: [], control: snapshot.control })) })
    }, 600))
  }
  /** `?app=cloud-thread`: a Thread already in the cloud (`mock-cloud-thread`). */
  if (cloudThreadScene() || scene === "synced-project") {
    const snapshot = cloudThreadSnapshot()
    const summary = cloudThreadSummary()
    if (scene === "synced-project" && summary.threadId && summary.sessionId) {
      const source = { account: "u1", device: MOCK_MACHINES.online, generation: 1, conversation: summary.session.id, thread: summary.threadId, session: summary.sessionId }
      snapshot.session.cwd = summary.session.cwd = "/home/example/worktrees/payments"
      snapshot.elsewhere = summary.elsewhere = "build-box"
      const folder = new URLSearchParams(window.location.search).has("shared") ? "/Users/you/api" : "/home/example/store"
      snapshot.rail = summary.rail = { source, project: { folder }, worktree: { branch: "payments" } }
    }
    liveSnapshots.set(snapshot.session.id, snapshot)
    acpSessions.set(snapshot.session.id, snapshot.session)
    boot.live.push(summary)
  }
  // `?remote=same`: build-box lists a Thread in its own folder of this desk's `/Users/you/mako` project, which it keeps
  // under another name, so a new Thread there starts in that folder (`identityOwners`). Tests under Node load the
  // mock with no location, as the other scenes read it.
  if (new URLSearchParams(globalThis.location?.search).get("remote") === "same") {
    const snapshot = cloudThreadSnapshot()
    const summary = cloudThreadSummary()
    if (summary.threadId && summary.sessionId) {
      const source = { account: "u1", device: MOCK_MACHINES.online, generation: 1, conversation: summary.session.id, thread: summary.threadId, session: summary.sessionId }
      snapshot.session.cwd = summary.session.cwd = "/home/example/monorepo/mako"
      snapshot.elsewhere = summary.elsewhere = "build-box"
      snapshot.rail = summary.rail = { source, project: { folder: "/home/example/monorepo", identity: "github.com/acme/mako" } }
    }
    liveSnapshots.set(snapshot.session.id, snapshot)
    acpSessions.set(snapshot.session.id, snapshot.session)
    boot.live.push(summary)
  }
  // `?app=project-identity`: another device lists a Thread from its own checkout of the scene's project, and one from
  // a worktree of a project this device has no clone of, its folder named for the branch.
  if (scene === PROJECT_IDENTITY_SCENE) {
    for (const there of oneProjectScene() ? ONE_PROJECT_ROWS : ELSEWHERE_ROWS) {
      const snapshot = cloudThreadSnapshot()
      const summary = cloudThreadSummary()
      if (there.own) {
        snapshot.session = summary.session = { ...snapshot.session, id: there.own.conversation, nativeId: there.own.nativeId }
        snapshot.threadId = summary.threadId = there.own.thread
        snapshot.sessionId = summary.sessionId = there.own.session
        snapshot.threadPath = summary.threadPath = `/mock/project-identity/${there.own.conversation}.jsonl`
      }
      if (summary.threadId && summary.sessionId) {
        const source = { account: "u1", device: MOCK_MACHINES.online, generation: 1, conversation: summary.session.id, thread: summary.threadId, session: summary.sessionId }
        snapshot.session.cwd = summary.session.cwd = there.cwd
        snapshot.session.title = summary.session.title = summary.threadTitle = there.title
        snapshot.elsewhere = summary.elsewhere = there.device ?? "Studio PC"
        snapshot.rail = summary.rail = { source, project: { folder: there.folder, ...there.identity && { identity: there.identity } } }
      }
      liveSnapshots.set(snapshot.session.id, snapshot)
      acpSessions.set(snapshot.session.id, snapshot.session)
      boot.live.push(summary)
    }
  }
  if (scene === AWAY_DEVICE_SCENE) {
    const search = new URLSearchParams(window.location.search)
    const identity = search.has("identity") ? AWAY_IDENTITY : undefined
    // Each Studio Thread as the host would answer it now: live while the Studio is there, its copy while it's away.
    const listed = (quietSince?: number) => {
      const summaries = awayDeviceSummaries(quietSince, identity)
      for (const summary of summaries) liveSnapshots.set(summary.session.id, awayDeviceSnapshot(summary))
      return summaries
    }
    boot.live.push(...listed(search.has("quiet") ? Date.now() - 20 * 60_000 : undefined))
    awayRepairing(search.has("repairing"), search.has("missing-chart"))
    const repaired = () => {
      awayRepairing(false)
      emit({ type: "live-listed", summaries: listed(), ownerBack: true })
    }
    awayRepair = mockRepair(emit, repaired)
    Reflect.set(window, "awayScene", {
      away: () => emit({ type: "live-listed", summaries: listed(Date.now()) }),
      back: () => emit({ type: "live-listed", summaries: listed(), ownerBack: true }),
      repaired: () => {
        awayRepair?.over()
        repaired()
      },
      stall: () => awayRepair?.stall(),
      heal: () => awayRepair?.heal(),
      linkAsks,
    })
  }
  /** `?app=long-thread`: one Thread of 2,400 questions, read a page at a time (`mock-long-thread`). */
  const longThread = scene === "long-thread" ? longSnapshot() : undefined
  let longRepairing = longThread !== undefined && new URLSearchParams(window.location.search).has("repairing")
  const longRepaired = () => {
    longRepairing = false
    if (longThread) emit({ type: "live-listed", summaries: [longSummary(longThread)], ownerBack: true })
  }
  const longRepair = mockRepair(emit, longRepaired)
  const longRead = longThread && longReader(longThread, () => {
    if (longRepairing) longRepair.read()
    return longRepairing
  })
  if (longThread) {
    liveSnapshots.set(LONG_CONVERSATION, longThread)
    boot.live.push(longSummary(longThread))
    Reflect.set(window, "longScene", {
      repair: () => {
        longRepairing = true
      },
      repaired: () => {
        longRepair.over()
        longRepaired()
      },
      stall: () => longRepair.stall(),
      heal: () => longRepair.heal(),
      // A batch of the long Thread's, which a window holding no view of it can't merge.
      batch: () => emit({ type: "live-batch", batch: { id: LONG_CONVERSATION, revision: longThread.revision + 1, updates: [] } }),
      // The long Thread moves on two revisions, and only the batch of the second arrives: one a window holding its
      // view can't merge, which asks for the view again, where it's now.
      gap: () => {
        longThread.revision += 2
        emit({ type: "live-batch", batch: { id: LONG_CONVERSATION, revision: longThread.revision, epoch: longThread.epoch, updates: [] } })
        return longThread.revision
      },
      // This desk's host restarts during the repair: the new one reads the list whole and never refused anything, so it
      // names nothing.
      restarted: () => {
        longRepairing = false
        emit({ type: "host-disconnected", message: "The host stopped." })
        emit({ type: "host-reconnected" })
      },
    })
    if (new URLSearchParams(window.location.search).has("release"))
      void import("@/state/live-residency").then(({ watchLiveResidency }) => watchLiveResidency(undefined, 64 * 1024))
  }
  if (scene === "busy") {
    BUSY_SESSIONS.forEach((entry, index) => liveSnapshots.set(entry.conversation, busySnapshot(index)))
    boot.live.push(...busySummaries())
  }
  /**
   * `?app=apex`: "Mobile polish" and its twelve Fins in every state, each started one with its own conversation.
   * `window.apexScene.setChildren` moves its roster as the host's batches would, for the click-through and the bench;
   * `churn` moves one Fin a tick. `&apexes=50` adds that many more Apexes of twenty Fins each, for the rail's bench.
   */
  if (scene === "apex") {
    for (const snapshot of [...apexSnapshots(), ...benchScene.snapshots]) {
      liveSnapshots.set(snapshot.session.id, snapshot)
      acpSessions.set(snapshot.session.id, snapshot.session)
    }
    if (remoteApex) {
      boot.platform = "win32"
      boot.live.push({ ...apexSummaries().at(-1)!, elsewhere: "Studio Mac", elsewhereKind: "desktop" })
    } else boot.live.push(...apexSummaries(), ...benchScene.summaries)
    const setChildren = (agents: NativeAgent[]) => {
      const snapshot = liveSnapshots.get(APEX_CONVERSATION)
      if (!snapshot) return
      const nativeAgents = { agents, limited: false }
      const next = { ...snapshot, revision: snapshot.revision + 1, nativeAgents }
      liveSnapshots.set(APEX_CONVERSATION, next)
      // Through JSON, as the host's batch crosses to the window: every entry a new object, unchanged ones equal.
      emit({ type: "live-batch", batch: JSON.parse(JSON.stringify({ id: APEX_CONVERSATION, revision: next.revision, updates: [], nativeAgents })) })
    }
    Reflect.set(window, "apexScene", {
      setChildren,
      /** `count` Fins, one of them moving to its next state every `every` ms; returns the stop. */
      churn(count: number, every: number) {
        const steps = Array.from({ length: count }, (_, index) => index % CHURN.length)
        const agents = steps.map((step, index) => benchChild(index, CHURN[step]!))
        setChildren(agents)
        let turn = 0
        const timer = setInterval(() => {
          const index = turn++ % count
          steps[index] = (steps[index]! + 1) % CHURN.length
          agents[index] = benchChild(index, CHURN[steps[index]!]!)
          setChildren([...agents])
        }, every)
        return () => clearInterval(timer)
      },
      children: () => liveSnapshots.get(APEX_CONVERSATION)?.nativeAgents?.agents ?? [],
      /** The person's answers to Fins' asks, as the Apex's host heard them. */
      responds: () => [...respondCalls],
      continues: () => [...continueCalls],
      /** What the line before sending reads: an account out until `until`, and one with room. */
      accountRoom(room: AccountRoom | null) {
        mockRoom = room
        return true
      },
      /** A tree's limit offers another account of its harness ("work") before the next harness, with three Fins waiting. */
      treeOnAccount(value: boolean) {
        treeOnAccount = value
        // The notice's count is the host's list of waits, the three the places name (`noticeWaits`).
        setChildren((liveSnapshots.get(APEX_CONVERSATION)?.nativeAgents?.agents ?? []).map(agent => ({ ...agent, ...(agent.child && { child: { ...agent.child, ...(agent.child.limitNotice?.waiting && { limitNotice: { ...agent.child.limitNotice, waiting: { ...agent.child.limitNotice.waiting, count: value ? 3 : 2 } } }) } }) })))
        return true
      },
      /** The account's reading names the limit it hit ("5-hour limit"): the host carries it to the line and the move's words. */
      limitWindow(value: boolean) {
        limitWindowNamed = value
        return true
      },
      switches: () => [...switchCalls],
      /** An account held by its limits, as the host's cooldown reads it; empty readings let it go. */
      cooldown(harness: string, name: string, readings: { model?: string; reading: CooldownReading }[]) {
        mockCooldowns.set(`${harness}:${name}`, readings)
        return true
      },
      /** A limit moved `conversation`; its plan resets at `at`, and the person chose wait or ask. */
      limitBack(conversation: string, label: string, at: number) {
        mockBacks.set(conversation, { label, at })
      },
      backs: () => [...backCalls],
      /** A message arrives in a conversation as its harness took it (another Apex's mail, say), and its turn ends. */
      prompt(conversation: string, text: string, requestId: string = crypto.randomUUID()) {
        pushLive(conversation, [{ kind: "user", requestId, text, at: Date.now() }, { kind: "text", id: crypto.randomUUID(), text: "On it." }], true)
        return true
      },
      /** Move into Apex and Remove from Apex, as this window asked its host. */
      gathers: () => [...mockGathers()],
      releases: () => [...mockReleases()],
      /** A line of Mako's in a transcript, as `recordNote` writes one: a move for a limit, say. */
      note(conversation: string, label: string, detail: string) {
        pushLive(conversation, [{ kind: "event", label, detail }])
      },
      shiverContinues: () => [...shiverContinueCalls],
      waitChoices: () => [...waitUntilCalls],
      shiverReads: () => shiverNextCalls,
      shiverLimitRoom(value: boolean) {
        shiverLimitRoom = value
        setChildren((liveSnapshots.get(APEX_CONVERSATION)?.nativeAgents?.agents ?? []).map(agent => ({ ...agent, ...(agent.child && { child: { ...agent.child } }) })))
      },
      /**
       * The Apex's own turn starts or ends, as a wake or a settle would: ending it also settles its own still-
       * dispatching request (the digest it was reading), so the Shiver card draws in its place, the Fins in the
       * roster untouched.
       */
      setRunning(running: boolean) {
        const snapshot = liveSnapshots.get(APEX_CONVERSATION)
        if (!snapshot) return
        const session: LiveSessionState = { ...(acpSessions.get(APEX_CONVERSATION) ?? snapshot.session), status: running ? "running" : "ready" }
        acpSessions.set(APEX_CONVERSATION, session)
        const requests = running ? snapshot.requests : snapshot.requests.map((request) => (request.status === "dispatching" ? { ...request, status: "completed" as const } : request))
        const next = { ...snapshot, session, requests, revision: snapshot.revision + 1 }
        liveSnapshots.set(APEX_CONVERSATION, next)
        emit({ type: "live-batch", batch: { id: APEX_CONVERSATION, revision: next.revision, updates: [], session, requests } })
      },
    })
  }
  /** `?app=slow-start`: a start the host takes 26 s to accept, as a cloud Thread's might, with its steps, to see the wait. */
  const slowStart = scene === "slow-start"
  /** `+` drafts' placements by operation, each Session's Thread, and where each Thread came from (`threadOrigin`). */
  const placements = new Map<string, ThreadPlacement>()
  const sessionThreads = new Map<string, ThreadId>()
  const origins = new Map<string, ThreadOrigin>()
  /** An Apex's conversations once `+` gave it a second, its newest live. */
  const apexGroups = new Map<string, ThreadGroup>()
  /** Every shared store in this build's own format. */
  const ownStores: StoreFormats = {
    stores: [
      { store: "threads", access: "write", build: 1, writableBy: 1, readableBy: 1 },
      { store: "session-memory", access: "write", build: 1, writableBy: 1, readableBy: 1 },
      { store: "records", access: "write", build: 2, writableBy: 2, readableBy: 2 },
      { store: "unread", access: "write", build: 1, writableBy: 1, readableBy: 1 },
      { store: "outputs", access: "write", build: 1, writableBy: 1, readableBy: 1 },
      { store: "archive", access: "write", build: 1, writableBy: 1, readableBy: 1 },
    ],
  }
  /**
   * `?app=fseventsd`: macOS's file-change service degraded as it was seen
   * after a month up, 10.5 GB resident and the canary 2.6 s late; Restart it
   * walks the steps and ends restarted. `?app=fseventsd-restarted` opens on
   * that outcome. Any other scene reads a healthy service.
   */
  let mockFileEvents = mockFileEventsService(scene)
  /**
   * The MCP servers the mock's harnesses couldn't start: one signed in by Codex's command, a claude.ai connector, a
   * Claude server needing sign-in it offers no way to start, and one Codex couldn't reach.
   */
  let mockMcpSignIns: McpSignIns = { servers: [
    { harness: "claude", server: "claude.ai Gmail", reason: "sign-in required", way: "page", url: "https://claude.ai/settings/connectors", reportedAt: Date.now() },
    { harness: "codex", server: "todoist", reason: "sign-in required", way: "command", reportedAt: Date.now() },
    { harness: "claude", server: "linear", reason: "sign-in required", way: "settings", reportedAt: Date.now() },
    { harness: "codex", server: "paper", reason: "could not connect", way: "settings", reportedAt: Date.now() },
  ] }
  const setMcpSignIns = (next: McpSignIns) => {
    mockMcpSignIns = next
    emit({ type: "mcp-sign-ins", reading: next })
  }
  const setFileEvents = (next: FileEventsService) => {
    mockFileEvents = next
    emit({ type: "file-events-service", service: next })
  }
  /** Every record the mock desk's sessions hold decoded. */
  const unreadReport = (): UnreadReport => ({ rows: [], sessions: 0, records: 0, unattributed: 0, liveSince: Date.now() })
  const keptThreads = (): ThreadRef[] => keptScene ? [
    { harness: "claude", nativeId: "cl-kept-copy", path: "/mock/claude-kept-copy.jsonl", cwd: "/Users/you/api", title: "Plan the billing ledger migration", model: "claude-opus-5", updatedAt: new Date(Date.now() - 60_000).toISOString(), archived: true, copyOnly: true, locked: false },
    { harness: "codex", nativeId: "cx-kept-records", path: "/mock/codex-kept-records.jsonl", cwd: "/Users/you/api", title: "Audit the webhook signatures", model: "gpt-5.2-codex", updatedAt: new Date(Date.now() - 120_000).toISOString(), archived: true, locked: false },
  ] : []
  /** `?start=behind|ahead|diverged|level|alone|detached|offline` picks how the project folder's branch stands. */
  const mockStartPoint = (): WorktreeStartPoint => {
    const kind = ("location" in window ? new URLSearchParams(window.location.search).get("start") : null) ?? "behind"
    const commit = "4f1c2a9e0b7d3c5a8e6f1b2d9c0a7e3f5b8d1c2a"
    const fetched = { at: Date.now(), failed: kind === "offline" ? "Couldn't reach origin; using what was fetched last." : null }
    const base = { commit, branch: "main", upstream: "origin/main", fetched }
    if (kind === "ahead") return { ...base, from: "main", standing: { kind: "ahead", ahead: 2 } }
    if (kind === "diverged") return { ...base, from: "main", standing: { kind: "diverged", ahead: 2, behind: 3 } }
    if (kind === "level" || kind === "offline") return { ...base, from: "main", standing: { kind: "level" } }
    if (kind === "alone") return { ...base, from: "main", upstream: null, fetched: null, standing: { kind: "alone" } }
    if (kind === "detached") return { from: commit.slice(0, 7), commit, branch: null, upstream: null, fetched: null, standing: { kind: "detached" } }
    return { ...base, from: "origin/main", standing: { kind: "behind", behind: 4 } }
  }
  /** The setup Thread's worktree, once its Session has started in one. */
  let setupWorktree: ThreadWorktree | undefined
  /** `?making=slow|fast`: a new Thread on its own branch gets a worktree, slowly through each step or at once from a spare. */
  const making = "location" in window ? new URLSearchParams(window.location.search).get("making") : null
  const madeWorktrees: ThreadWorktree[] = []
  const worktreeSkips = new Map<string, () => void>()
  /** Settings › Projects & Git: the branch each project's new Threads start from, as chosen here. */
  const projectBases = new Map<string, string>()
  const projectSettingsOf = (folder: string): ProjectSettingsView => {
    const baseBranch = projectBases.get(folder) ?? null
    // Two projects of one owner and one of another's: the rail gives an owner's picture only to a project alone under it.
    const cloud = folder === "/Users/you/api" ? "acme/api" : folder === "/Users/you/mako" ? "acme/mako" : folder === "/Users/you/site" ? "harbor/site" : null
    return { folder, repository: folder, baseBranch, automatic: "origin/main", missing: false, cloud }
  }
  const makeWorktree = async (conversationId: string, cwd: string, thread: ThreadId, name: string | undefined, start: WorktreeStart | undefined): Promise<ThreadWorktree | undefined> => {
    const began = performance.now()
    let skipped = false
    const skip = new Promise<void>((resolve) => worktreeSkips.set(conversationId, () => {
      skipped = true
      resolve()
    }))
    const pause = (ms: number) => Promise.race([new Promise((resolve) => setTimeout(resolve, ms)), skip])
    if (making === "slow") {
      emit({ type: "worktree-step", conversationId, step: "checkout" })
      await pause(3_200)
      if (!skipped) emit({ type: "worktree-step", conversationId, step: "carry" })
      if (!skipped) await pause(1_400)
    } else await pause(380)
    worktreeSkips.delete(conversationId)
    if (skipped) return undefined
    const point = mockStartPoint()
    const adopted = start?.kind === "pull" ? (start.cross ? `pr-${start.number}` : start.branch) : start?.kind === "branch" ? start.branch.replace(/^origin\//, "") : undefined
    const slug = worktreeSlug(adopted?.replace(/[/_.]+/g, " ") ?? name ?? "")
    const worktree: ThreadWorktree = {
      path: `${SETUP_WORKTREE_ROOT}/${slug}`,
      thread,
      repoRoot: cwd,
      project: cwd,
      branch: adopted ?? `mako/${slug}`,
      base: point.commit,
      createdAt: Date.now(),
      start: {
        from: adopted ? null : start?.kind === "from" ? start.ref : point.from,
        adopted: Boolean(adopted),
        tookMs: Math.round(performance.now() - began),
        copied: 2,
        spare: making !== "slow",
      },
    }
    madeWorktrees.push(worktree)
    emit({ type: "worktree-ready", conversationId })
    return worktree
  }
  /** Threads started for a purpose, as the host records them on start. */
  const purposes: ThreadPurpose[] = scene === "rail" ? [...RAIL_PURPOSES] : []
  /** Threads renamed in this page, as the Thread store keeps them. */
  const titles = new Map<string, ThreadTitleEntry>()
  const staging = new Map<string, StagingView>()
  /** The person's marks on Threads (`mako:thread-marks`), as the host's store keeps them. */
  const marks = new Map<string, ThreadMarkEntry>()
  // An indexed result must have the same identity as the rail row it can also match.
  const indexedThreads = () => mockThreads().threads.map(ref => withThreadId(scene === "rail" ? railRef(ref) : ref))
  const doneBuildsScene = new URLSearchParams(globalThis.location?.search).has("done-builds")
  /** The first project's three oldest Threads, as `?done-builds` marks them Done. */
  const doneBuildsThreads = () => {
    const threads = mockThreads().threads.map(withThreadId)
    const cwd = threads[0]?.cwd
    return threads.filter((ref) => ref.cwd === cwd).slice(-3).flatMap((ref) => ref.threadId ?? [])
  }
  const tidy = new URLSearchParams(globalThis.location?.search).get("tidy")
  let previewUnavailable = tidy === "refresh"
  const approvals = new Map<string, string>()
  if (tidy !== null) {
    const names = ["Trace the webhook delay", "Update keyboard shortcuts", "Polish the export dialog"]
    for (const [index, summary] of automationSummaries().slice(1, 4).entries()) {
      const thread = summary.threadId!
      summary.threadTitle = names[index]!
      if ((tidy === "offline" || tidy === "refresh" || tidy === "remote") && index === 2) {
        summary.elsewhere = "Studio"
        if (tidy !== "remote") summary.quietSince = Date.now()
      }
      boot.live.push(summary)
      titles.set(thread, { thread, title: names[index]!, source: "user" })
      const createdAt = Date.now() - index
      marks.set(thread, {
        thread, status: null, statusAt: null, by: null, unreadAt: null,
        tidy: { thread, id: crypto.randomUUID(), createdAt, activity: summary.promptedAt ?? summary.createdAt, reason: TIDY_REASONS[index]! },
      })
    }
  }
  /** What Done Threads' build output came to: their Cargo targets freed, and a Fin's held while its starting Thread works. */
  const doneBuildsReport: DoneBuildsReport = doneBuildsScene
    ? (() => {
      const [first, second, third] = doneBuildsThreads()
      return {
        at: Date.now() - 3 * 60_000,
        freed: [first, second].flatMap((thread, index) => thread ? [{ thread, bytes: [38.4, 21.7][index]! * 1024 ** 3, at: Date.now() - 4 * 24 * 3_600_000 }] : []),
        held: third ? [{ thread: third, title: "Port the renderer to wgpu", bytes: 6.2 * 1024 ** 3, folders: 1, hold: "starter working" as const, reason: "The Thread that started it is working." }] : [],
        freeing: false,
      }
    })()
    : { at: null, freed: [], held: [], freeing: false }
  if (scene === "busy") titles.set(BUSY_THREAD, { thread: BUSY_THREAD, title: BUSY_TITLE, source: "user" })
  if (scene === "long-thread") titles.set(LONG_THREAD, { thread: LONG_THREAD, title: LONG_TITLE, source: "user" })
  if (scene === "apex") titles.set(APEX_THREAD, { thread: APEX_THREAD, title: APEX_TITLE, source: "user" })
  /** The rail scene's runs are reported once, as the host would after the catalog. */
  let railRunsSent = false
  /**
   * One harness at each version standing: Codex below its oldest, OpenCode between oldest and tested, Devin at tested
   * and Grok newer than tested; and Antigravity as Mako's own copy at tested while its vendor has shipped a newer build.
   */
  let removedDownload = false
  const mockRuntimeReadings = (): HarnessUpdates => ({
    antigravity: removedDownload ? {
      provider: "antigravity",
      download: "removed",
      checkedAt: Date.now(),
      installs: "1.5.15",
      install: { command: "mako-harness-build", label: "Reinstall", args: [], summary: "Downloads Mako’s copy of Antigravity on this device." },
    } : {
      provider: "antigravity",
      download: "removable",
      binary: "/Users/you/.mako/harness-builds/antigravity/1.5.15/antigravity",
      installed: "1.5.15",
      latest: "1.5.15",
      newerRelease: "1.5.16",
      channel: "managed",
      managedBy: "Mako",
      checkedAt: Date.now() - 90_000,
      releaseCheckedAt: Date.now() - 90_000,
      versions: { oldest: "1.5.15", tested: "1.5.15", standing: "tested" },
    },
    codex: {
      provider: "codex",
      binary: "/Users/you/.nvm/versions/node/v24.19.0/bin/codex",
      installed: "0.140.0",
      latest: "0.159.3",
      channel: "npm",
      update: {
        label: "Update with npm",
        command: "npm",
        args: ["install", "-g", "--allow-scripts=@openai/codex", "@openai/codex@0.159.3"],
      },
      checkedAt: Date.now() - 90_000,
      latestCheckedAt: Date.now() - 90_000,
      // A feature floor no harness declares today, so the review picker's unavailable line can be seen.
      versions: { oldest: "0.146.0", tested: "0.159.3", standing: "below-oldest", needs: { review: "0.155.0" } },
    },
    opencode: {
      provider: "opencode",
      label: "OpenCode 2",
      binary: "/Users/you/.nvm/versions/node/v24.19.0/bin/opencode",
      installed: "2.0.20",
      latest: "2.0.27",
      channel: "npm",
      update: {
        label: "Update with npm",
        command: "npm",
        args: ["install", "-g", "--allow-scripts=@opencode/cli", "@opencode/cli@2.0.27"],
      },
      checkedAt: Date.now() - 90_000,
      latestCheckedAt: Date.now() - 90_000,
      versions: { oldest: "2.0.0", tested: "2.0.27", standing: "supported" },
    },
    grok: {
      provider: "grok",
      binary: "/Users/you/.grok/bin/grok",
      installed: "1.0.52",
      latest: "1.0.46",
      channel: "self",
      checkedAt: Date.now() - 90_000,
      latestCheckedAt: Date.now() - 90_000,
      versions: { tested: "1.0.46", standing: "newer" },
    },
    claude: {
      binary: "/Users/you/.local/bin/claude",
      installed: "2.1.266",
      latest: "2.1.266",
      channel: "self",
      update: { label: "Update Claude Code", command: "/Users/you/.local/bin/claude", args: ["update"] },
      checkedAt: Date.now() - 90_000,
      latestCheckedAt: Date.now() - 90_000,
    },
    cursor: {
      binary: "/Users/you/.local/bin/cursor-agent",
      installed: "2026.09.10-fd3934a",
      channel: "self",
      update: { label: "Update Cursor Agent", command: "/Users/you/.local/bin/cursor-agent", args: ["update"] },
      checkedAt: Date.now() - 90_000,
    },
    devin: {
      provider: "devin",
      binary: "/Library/Application Support/Zed/external_agents/registry/devin/bin/devin",
      installed: "3000.10.23",
      channel: "managed",
      managedBy: "Zed",
      checkedAt: Date.now() - 90_000,
      versions: { tested: "3000.10.23", standing: "tested" },
    },
  })
  /** When each harness's account was last switched: its next asked discovery takes as long as a real one. */
  const accountSwitchedAt = new Map<string, number>()
  // The host gives every profile Mako's default for new conversations.
  const profiles = () =>
    MOCK_PROFILES.map((profile) => ({ ...profile, settings: workDefault(fixtureHarnesses.find((entry) => entry.provider === profile.id)?.defaults, profile.models) ?? profile.settings })).map((profile) =>
      scene === "setup-fallback" && profile.id === "codex" ? { ...profile, available: false, error: "Not signed in" }
        // `?app=listing-failed`: OpenCode is signed in and its models didn't load, as on Windows before its pid check took the job helper.
        : scene === "listing-failed" && profile.id === "opencode" ? { ...profile, available: false, models: [], listingFailed: true as const, error: "OpenCode API does not belong to the launched process" }
        : profile
    )
  /** A scripted turn's next updates, delivered the way the host batches them. */
  /** A prompt names the harness it went to, as the host's dispatch stamps it, so each turn keeps its own agent's name after a switch. */
  const withHarness = (harness: string, updates: LiveUpdate[]): LiveUpdate[] =>
    updates.map((update) => update.kind === "user" && !update.provider ? { ...update, provider: harness } : update)
  const pushLive = (id: string, sent: LiveUpdate[], finished = false) => {
    const snapshot = liveSnapshots.get(id)
    if (!snapshot) return
    const updates = withHarness(snapshot.session.harness, sent)
    const session: LiveSessionState = finished ? { ...snapshot.session, status: "ready" } : snapshot.session
    const requests = finished ? snapshot.requests.map((request) => ({ ...request, status: "completed" as const })) : snapshot.requests
    const next = { ...snapshot, session, requests, revision: snapshot.revision + 1, blocks: reduceLiveUpdates(snapshot.blocks, updates) }
    liveSnapshots.set(id, next)
    acpSessions.set(id, session)
    emit({ type: "live-batch", batch: { id, revision: next.revision, updates, session, requests } })
  }
  /** `?app=rewind`: a changed turn's rewind shows whose each file is; `&checkpoint=refused`, why there is none; `&checkpoint=gone`, that it was removed. */
  const checkpointScene = "location" in window ? new URLSearchParams(window.location.search).get("checkpoint") : null
  const rewindScene = scene !== "rewind" ? undefined : checkpointScene === "refused" ? "refused" : "shared"
  /**
   * `?app=streams`: each streamed update names the stream line it came
   * from, and a turn's record lands when the next prompt is sent, merged
   * the way a host merges them: record entries that keep their stream
   * frames, then the live turn. The fixture's native lines are the values
   * themselves, as `threadOriginal`'s are.
   */
  const streamsScene = scene === "streams"
  /** The views snapshots were presented with, by token: each fixed as it was read, as the host's are. */
  const views = new Map<string, LiveSnapshot>()
  /** A snapshot as the host presents it, with the view its entries are read from. */
  const presented = (snapshot: LiveSnapshot): LiveSnapshot => {
    if (!streamsScene) return snapshot
    const held = [...views].find(([, view]) => view.session.id === snapshot.session.id && view.revision === snapshot.revision)
    const token = held?.[0] ?? crypto.randomUUID()
    views.set(token, snapshot)
    return { ...snapshot, history: { token, blockStart: 0, blockEnd: snapshot.blocks.length, turnStart: 0, earlierRequests: [], before: null } }
  }
  const presentedRead = (snapshot: LiveSnapshot, input: LiveHistoryRead) => {
    if (input.kind === "original") {
      const view = views.get(input.token)
      if (!view || view.session.id !== snapshot.session.id) throw new Error("This history view expired. Open the conversation again to refresh it.")
      return mockOriginal(view, input.at)
    }
    if (input.kind === "snapshot" && input.ifCurrent && views.has(input.ifCurrent.token) && input.epoch !== undefined &&
        input.epoch === snapshot.epoch && input.ifCurrent.revision === snapshot.revision)
      return { kind: "unchanged" as const, token: input.ifCurrent.token, revision: snapshot.revision, epoch: input.epoch }
    return presented(snapshot)
  }
  /** Each stream and record file's text, by the name its refs give. */
  const mockFiles = new Map<string, string>()
  const utf8Bytes = (text: string) => new TextEncoder().encode(text).length
  const appendLine = (file: string, value: { at: string; message: LiveUpdate } | Omit<Entry, "stream">): [number, number] => {
    const before = mockFiles.get(file) ?? ""
    const line = `${JSON.stringify(value)}\n`
    mockFiles.set(file, before + line)
    const from = utf8Bytes(before)
    return [from, from + utf8Bytes(line)]
  }
  const framed = (id: string, harness: string, updates: LiveUpdate[]): LiveUpdate[] => !streamsScene ? updates : updates.map((update) => {
    if (update.kind === "retract") return update
    const file = `mako-streams:${harness}/mock-${id}.jsonl`
    return { ...update, stream: { file, ranges: [appendLine(file, { at: new Date().toISOString(), message: update })] } }
  })
  /** The record of every turn before the next one, with the stream frames each entry was drawn from. */
  const landRecord = (id: string, snapshot: LiveSnapshot): Pick<LiveSnapshot, "base" | "baseCoveredBlocks" | "baseLiveStart"> => {
    const path = `/Users/you/.${snapshot.session.harness}/sessions/mock-${id}.jsonl`
    const known = snapshot.base?.entries ?? []
    const landed = snapshot.blocks.slice(snapshot.baseCoveredBlocks ?? 0).map((block, index): Entry => {
      const { stream, ...said } = block
      return { ...block, id: `${id}:record:${known.length + index}`, record: { file: path, ranges: [appendLine(path, said)] }, ...stream && { stream } }
    })
    const entries = [...known, ...landed]
    const ref: ThreadRef = snapshot.base?.ref ?? { harness: snapshot.session.harness, nativeId: `mock-${id}`, path, cwd: snapshot.session.cwd, title: snapshot.session.title }
    return { base: { ref, entries, start: 0, total: entries.length, hasEarlier: false }, baseCoveredBlocks: snapshot.blocks.length, baseLiveStart: 0 }
  }
  /** What the host reads for "Show original": the record lines a saved entry names and the stream lines any entry names. */
  const mockOriginal = (snapshot: LiveSnapshot, at: LiveHistoryAddress): EntryOriginal => {
    const entry = at.kind === "live" ? snapshot.blocks[at.index] : snapshot.base?.entries.find((each) => each.id === at.id)
    if (!entry) throw new Error("That retained history item is unavailable.")
    const read = (ref: RecordRef): OriginalPart[] => (ref.ranges ?? []).map(([from, to]) => {
      const name = ref.file ?? ""
      const file = name.startsWith("mako-streams:") ? `/Users/you/.mako/records/streams/${name.slice("mako-streams:".length)}` : name
      const bytes = new TextEncoder().encode(mockFiles.get(name) ?? "").subarray(from, to)
      return bytes.length ? { kind: "range", file, from, to, text: new TextDecoder().decode(bytes) } : { kind: "missing", file, reason: "The stream file is gone." }
    })
    return { kept: false, parts: at.kind === "base" && entry.record ? read(entry.record) : [], ...entry.stream && { stream: read(entry.stream) } }
  }
  /** Side answers being written, by conversation: the word timers Stop and close cancel. */
  const sideAnswers = new Map<string, ReturnType<typeof setTimeout>[]>()
  const setSide = (id: string, side: SideConversation | undefined) => {
    const current = liveSnapshots.get(id)
    if (!current) throw new Error("This conversation is no longer available")
    const updated: LiveSnapshot = { ...current, side, revision: current.revision + 1 }
    liveSnapshots.set(id, updated)
    emit({ type: "live-batch", batch: { id, revision: updated.revision, side: side ?? null, updates: [] } })
    return updated
  }
  const changeExchange = (id: string, exchange: string, change: (current: SideExchange) => SideExchange) => {
    const side = liveSnapshots.get(id)?.side
    if (side) setSide(id, { ...side, exchanges: side.exchanges.map((entry) => entry.id === exchange ? change(entry) : entry) })
  }
  const stopSideAnswer = (id: string) => {
    for (const timer of sideAnswers.get(id) ?? []) clearTimeout(timer)
    sideAnswers.delete(id)
  }
  /** A turn that runs the suite for a while, so the composer shows a running turn to ask beside. */
  const playSuiteTurn = (id: string) => {
    pushLive(id, [{ kind: "text", id: "suite-say", text: "Running the rail's tests before I touch the status bar." }, { kind: "tool", id: "suite", title: "npm test -- rail", toolKind: "execute", status: "in_progress", input: '{"command":"npm test -- rail"}' }])
    setTimeout(() => pushLive(id, [
      { kind: "tool-update", id: "suite", status: "completed", output: "48 passed" },
      { kind: "text", id: "suite-done", text: "All 48 rail tests pass." },
    ], true), 24_000)
  }

  /**
   * A type check that waits for a build slot (`build-wait`): two builds already hold this Mac's memory, so the build
   * lane holds it for eight seconds until one ends, then it runs and passes. `memory`: it waits for memory instead.
   */
  const playBuildWaitTurn = (id: string, memory = false) => {
    const command = "npm run typecheck"
    pushLive(id, [{ kind: "text", id: "typecheck-say", text: "Type checking before I open the pull request." }, { kind: "tool", id: "typecheck", title: command, toolKind: "execute", status: "in_progress", input: JSON.stringify({ command }) }])
    const since = Date.now()
    emit({ type: "build-wait", conversationId: id, wait: { conversation: id, command, since, until: since + 180_000, running: memory ? 0 : 2, ...memory && { memory: true } } })
    setTimeout(() => emit({ type: "build-wait", conversationId: id, wait: null }), 8_000)
    setTimeout(() => pushLive(id, [
      { kind: "tool-update", id: "typecheck", status: "completed", output: "All TypeScript projects passed in separate bounded processes" },
      { kind: "text", id: "typecheck-done", text: "The type check passes." },
    ], true), 20_000)
  }

  /**
   * A `mako-computer` js call that clicks through a page for a while, its steps sent as the host sends them
   * (`tool-steps`): the whole state at most every 250 ms, and `null` once it answers.
   */
  const playBrowserTurn = (id: string) => {
    const code = 'const tab = await control.openTab({url:"http://localhost:5173/settings"})\nfor (const field of ["name","email","plan"]) await tab.locator({label:field}).fill("x")\nwhile (!(await tab.observe()).includes("Saved")) await control.wait(400)\nreturn await tab.screenshot()'
    pushLive(id, [{ kind: "text", id: "browse-say", text: "I'll fill the settings form and wait for it to save." }, { kind: "tool", id: "browse", name: "mcp__mako-computer__js", title: "mako-computer: js", toolKind: "other", status: "in_progress", input: JSON.stringify({ code, title: "Fill the settings form" }) }])
    const plan: ToolStep[][] = [
      [{ call: "openTab", phase: "running" }],
      [{ call: "openTab", phase: "done" }, { call: "fill", phase: "running" }],
      [{ call: "openTab", phase: "done" }, { call: "fill", phase: "done", times: 3 }, { call: "observe", phase: "running" }],
      [{ call: "openTab", phase: "done" }, { call: "fill", phase: "done", times: 3 }, { call: "observe", phase: "done" }, { call: "wait", phase: "running" }],
    ]
    const total = (steps: ToolStep[]) => steps.reduce((sum, step) => sum + (step.times ?? 1), 0)
    plan.forEach((steps, index) => setTimeout(() => emit({ type: "tool-steps", conversationId: id, steps: { steps, total: total(steps) } }), 300 + index * 700))
    // Then it polls: observe and wait in turn, the same two steps over and over, until the page says Saved.
    for (let round = 1; round <= 6; round++) {
      const steps: ToolStep[] = [{ call: "openTab", phase: "done" }, { call: "fill", phase: "done", times: 3 }, { call: "observe", phase: "done" }, { call: "wait", phase: "done" }]
      for (let i = 0; i < round; i++) steps.push({ call: "observe", phase: "done" }, { call: "wait", phase: i === round - 1 ? "running" : "done" })
      setTimeout(() => emit({ type: "tool-steps", conversationId: id, steps: { steps: steps.slice(-12), total: total(steps) } }), 300 + (plan.length + round) * 700)
    }
    setTimeout(() => {
      emit({ type: "tool-steps", conversationId: id, steps: null })
      pushLive(id, [
        { kind: "tool-update", id: "browse", status: "completed", output: "Saved. Screenshot: /tmp/settings.png" },
        { kind: "text", id: "browse-done", text: "The settings form saves." },
      ], true)
    }, 300 + (plan.length + 8) * 700)
  }

  const startLiveReview = (id: string, target: ReviewTarget): LiveSnapshot => {
    const snapshot = liveSnapshots.get(id)
    if (!snapshot) throw new Error("This conversation is no longer available")
    const requestId = crypto.randomUUID()
    const shown = reviewDisplayText(target)
    const native = ["claude", "codex", "opencode"].includes(snapshot.session.harness)
    const request: LiveRequest = { id: requestId, text: shown, displayText: shown, attachments: [], review: target, status: "dispatching", ...(native && { verbatim: true }) }
    const session: LiveSessionState = { ...snapshot.session, status: "running" }
    liveSnapshots.set(id, { ...snapshot, session, requests: [...snapshot.requests, request] })
    acpSessions.set(id, session)
    pushLive(id, [{ kind: "user", requestId, text: shown }])
    playReviewTurn(id, snapshot.session.harness, snapshot.session.cwd)
    return liveSnapshots.get(id)!
  }

  /** A review turn: it reads the diff, then reports as the harness does. */
  const playReviewTurn = (id: string, harness: string, cwd: string) => {
    const report = mockReviewReport(harness === "codex" ? cwd : undefined)
    const reading: LiveUpdate[] = [
      { kind: "tool", id: "review-diff", title: "git diff", toolKind: "execute", status: "in_progress", input: '{"command":"git diff"}' },
    ]
    const read: LiveUpdate[] = [{ kind: "tool-update", id: "review-diff", status: "completed", output: " src/net/retry.ts     | 41 +++++++----\n src/upload/queue.ts  | 12 ++--\n 2 files changed, 37 insertions(+), 16 deletions(-)" }]
    const reported: LiveUpdate[] = harness === "codex"
      ? [
          { kind: "tool", id: "review", title: "Code review", toolKind: "review", status: "in_progress" },
          { kind: "tool-update", id: "review", status: "completed", details: [{ type: "review", ...report }] },
        ]
      : harness === "claude"
        ? [
            { kind: "tool", id: "review", title: "ReportFindings", toolKind: "review", status: "completed", details: [{ type: "review", ...report }] },
            { kind: "text", id: "review-say", text: report.findings.map((finding) => `- \`${finding.path}:${finding.line}\` — ${finding.title}`).join("\n") },
          ]
        : harness === "opencode"
          ? [{ kind: "text", id: "review-say", text: [
              "Two problems in the diff:",
              "",
              "- **Retries ignore the server's `Retry-After`** (`src/net/retry.ts:42`). `retry.ts` backs off on its own schedule, so a 429 that asks for 30 seconds is retried after 2.",
              "- **A canceled upload is sent again** (`src/upload/queue.ts:88`). `cancel()` clears the timer but leaves the entry in `pending`.",
            ].join("\n") }]
          : [{ kind: "text", id: "review-say", text: `I read the diff and the code around it.\n\n\`\`\`${REVIEW_FENCE}\n${JSON.stringify(report, null, 2)}\n\`\`\`` }]
    pushLive(id, reading)
    setTimeout(() => pushLive(id, read), 900)
    setTimeout(() => pushLive(id, reported, true), 2_200)
  }

  /** The scripted setup turn, played in the conversation that was asked, wherever it runs. */
  const beginSetup = (id: string, title: string, harness: string, cwd: string) => {
    mockSetupMoment({ at: "started", conversation: id, title, harness, cwd })
    playSetupTurn(
      (updates) => pushLive(id, updates),
      () => pushLive(id, [], true)
    )
  }

  const archivedThreads = new Set<string>()
  let archiveRevision = 0
  let workspaceMoves: WorkspaceMoves = { requests: [], alwaysAllowed: [] }
  let planBuilds: PlanBuilds = {}
  let accessChoices: AccessChoices = {}
  let preferenceValues: PreferenceSnapshot = scene === PROJECT_IDENTITY_SCENE && oneProjectScene() ? { "projects.folders": ONE_PROJECT_RECORDS, "rail.grouping": "project" } : { localScope: "mock" }
  // Every mock window of this page is one host's: a preference set in one is announced in each, as the host announces it.
  // A page's alone: in Node (the tests that load this mock) an open channel would hold the process up.
  const preferenceWindows = "document" in globalThis ? new BroadcastChannel("mako.mock.preferences") : undefined
  preferenceWindows?.addEventListener("message", (event: MessageEvent<PreferenceValues>) => {
    preferenceValues = event.data
    emit({ type: "preferences", values: preferenceValues })
  })
  // Codex's Fins chosen in Settings › Models; the rest as the person uses each harness.
  let approval: LimitApproval = noFallback
  let finChoices: FinChoicesReading = {
    chosen: { codex: { model: "gpt-6.1-sol", options: { effort: "high", fast: true } } },
    used: { claude: { model: "claude-opus-5-5", options: { effort: "high" } }, cursor: { model: "composer-2.5", options: { fast: true } }, devin: { model: "swe-2", options: { effort: "max" } } },
    // The person's rules, as someone who keeps the frontend on Claude would write them.
    policy: {
      rules: [
        { id: "rule-frontend", when: "UI, CSS and anything someone looks at: components, motion, visual polish", target: { harness: "claude", settings: { model: "claude-opus-5-5", options: { effort: "high" } } } },
        { id: "rule-backend", when: "Anything that isn't frontend: APIs, migrations, the host, tests", target: { harness: "codex", settings: { model: "gpt-6.1-sol", options: { effort: "high" } } } },
        { id: "rule-quick", when: "Quick lookups, renames and one-line fixes", target: { harness: "cursor", settings: { model: "composer-2.5", options: { fast: true } } } },
      ],
      otherwise: { harness: "claude" },
      // Settings › Rules & skills's scene (`&memory`): the person's rules for each role, as their account keeps them.
      ...(new URLSearchParams(globalThis.location?.search).has("memory") && {
        forApexes: "Keep the plan short. Say what needs me in one line, first.",
        forLeads: "Ask me before starting more than four Fins.",
        forFins: "Open pull requests as drafts. Never merge.",
      }),
    },
    ...(new URLSearchParams(globalThis.location?.search).has("memory") && { roleRulesAt: { forApexes: Date.now() - 8 * 86_400_000, forFins: Date.now() - 2 * 86_400_000 } }),
    capacity: { atOnce: 17, why: "14 cores, 36 GB · a Fin ≈ 0.35 core, 0.8 GB · room for 1 build", measured: false },
    // The account's default cloud plan: 8 at once, its daily spend the person's ceiling (`cloud.dailySpendCents`).
    cloud: { atOnce: 8, running: 2, dailySpendCents: CLOUD_SPEND_DEFAULT_CENTS, spentTodayCents: 340, reservedTodayCents: 38 },
    onRunOut: "ask",
    onRunOutChosen: true,
  }
  let mockTelemetry = { usage: true, errors: true }
  const projects = mockProjects(emit)
  async function cancelLive(id: string) {
    const session = acpSessions.get(id)
    if (!session) return
    const next: LiveSessionState = {
      ...session,
      status: "ready",
      lastStop: "canceled",
      backgroundTasks: 0,
    }
    acpSessions.set(id, next)
    const snapshot = liveSnapshots.get(id)
    if (snapshot) {
      const waiting = snapshot.requests.find((request) => request.status === "queued" && request.accountSwitch)
      const requests = snapshot.requests.filter(request => request !== waiting)
        .map(request => request.status === "dispatching" ? { ...request, status: "interrupted" as const } : request)
      const updated = {
        ...snapshot,
        session: next,
        permissions: [],
        requests,
        revision: snapshot.revision + 1,
      }
      liveSnapshots.set(id, updated)
      emit({
        type: "live-batch",
        batch: { id, revision: updated.revision, session: next, permissions: [], updates: [], requests },
      })
      // Stopping the background work frees the session; the waiting message switches it and sends.
      if (waiting) {
        await new Promise((resolve) => setTimeout(resolve, 600))
        await window.mako!.livePrompt(id, waiting.id, waiting.text, waiting.attachments)
      }
    }
  }

  const mail = new Map<string, boolean>()
  window.mako = {
    ...((scene === "rail" || scene === "apex") && { localWindow: true }),
    projectMail: async request => {
      if (new URLSearchParams(globalThis.location?.search).has("mailError")) throw new Error("Reconnect this project.")
      const project = railProject(request.threadId)?.projectId ?? request.threadId
      if (request.action !== "read") mail.set(project, request.action === "enable")
      const enabled = mail.get(project) ?? true
      return { revision: String(enabled), enabled, restricted: false }
    },
    ...mockApexes(emit),
    ...mockBelonging(),
    boot: async () => {
      for (const then of afterBoot.splice(0)) then()
      return boot
    },
    threadArchives: async () => ({
      revision: archiveRevision,
      keys: [...archivedThreads],
    }),
    threadControls: async () => ({
      archived: false,
      stop: null,
      external: false,
    }),
    threadGroups: async () => [...(scene === "rail" ? RAIL_THREAD_GROUPS : []), ...apexGroups.values()],
    threadPurposes: async () => [...purposes],
    threadTitles: async () => [...titles.values()],
    threadMarks: async () => {
      // `?done-builds`: a project's three Threads Done four days, folded into its "N done" line.
      if (doneBuildsScene && !marks.size) for (const thread of doneBuildsThreads()) marks.set(thread, { thread, status: "done", statusAt: Date.now() - 4 * 24 * 3_600_000, by: "pull", unreadAt: null })
      return [...marks.values()]
    },
    previewDone: async (threads: string[]): Promise<DonePreview[]> => {
      if (tidy === "error" || previewUnavailable) {
        previewUnavailable = false
        throw new Error("Preview unavailable")
      }
      return threads.map(thread => {
        const eligible = titles.get(thread)?.title !== "Polish the export dialog"
        const mark = marks.get(thread)
        const at = tidy === "remote" && !eligible ? null : mark?.statusAt
        const scratch = at ? { state: "retired" as const, at, freeBefore: null, freeAfter: null, reason: "Only verified benchmark fixtures were removed." } : undefined
        const checkout = at ? {
          state: eligible ? "retired" as const : "kept" as const, at, freeBefore: null, freeAfter: null,
          reason: eligible ? "The commits and restore record remain." : "Ignored files may contain local changes.",
        } : undefined
        const request = mark?.doneRequest
        const held = tidy === "held" && titles.get(thread)?.title === "Update keyboard shortcuts"
        return {
          thread, eligible, allocatedBytes: eligible ? 256 * 1024 ** 2 : null,
          scratch: {
            eligible: true, allocatedBytes: 16 * 1024 ** 2, reason: "Only managed temporary files remain.",
            receipt: held ? undefined : scratch,
          },
          reason: eligible ? "No unique changes found." : "Local changes protect this worktree.",
          receipt: held ? undefined : checkout,
          cleanup: request && checkout ? held
            ? { request, state: "held", reason: "The owner still lists ended Fins. Review the related Threads on the owning device." }
            : { request, state: "claimed", checkout, scratch } : undefined,
        }
      })
    },
    previewFinCheckout: async () => { throw new Error("No local checkout in this preview.") },
    approveFinCheckout: async () => { throw new Error("No local checkout in this preview.") },
    approveDoneScratch: async () => { throw new Error("No disposable fixtures in this preview.") },
    doneBuilds: async () => doneBuildsReport,
    freeDoneBuilds: async () => ({ report: doneBuildsReport, freedBytes: 0 }),
    markThread: async (_operationId: string, thread: string, change: ThreadMarkChange) => {
      const now = Date.now()
      const held = marks.get(thread) ?? { thread, status: null, statusAt: null, by: null, unreadAt: null }
      if (change.review) {
        const { action, id } = change.review
        if (tidy === "partial" && titles.get(thread)?.title === "Update keyboard shortcuts") throw new Error("Owner unavailable")
        if (tidy === "error" || (action === "undo" ? approvals.get(thread) !== id : held.tidy?.id !== id)) throw new Error("Suggestion changed")
        if (action === "approve") approvals.set(thread, id)
        else approvals.delete(thread)
        change = { status: action === "approve" ? "done" : null }
      }
      const entry: ThreadMarkEntry = {
        ...held,
        tidy: undefined,
        doneRequest: change.status === "done" ? crypto.randomUUID() : undefined,
        ...(change.status !== undefined && { status: change.status, statusAt: change.status === null ? null : now, by: change.status === null ? null : "person" }),
        ...(change.unread !== undefined && { unreadAt: change.unread ? now : null }),
      }
      marks.set(thread, entry)
      emit({ type: "thread-marks", marks: [entry] })
      return entry
    },
    renameThread: async (_operationId: string, thread: string, title: string | null) => {
      const entry: ThreadTitleEntry = title === null ? { thread, title: null } : { thread, title, source: "user" }
      if (title === null) titles.delete(thread)
      else titles.set(thread, entry)
      emit({ type: "thread-titles", titles: [entry] })
      return entry
    },
    // As the host's: a generated title, never over a person's; this one is canned, as no model runs here.
    regenerateThreadTitle: async (thread: string) => {
      if (titles.get(thread)?.source === "user" || titles.get(thread)?.source === "frozen") return null
      const entry: ThreadTitleEntry = { thread, title: "Retry failed charges with backoff", source: "auto" }
      titles.set(thread, entry)
      emit({ type: "thread-titles", titles: [entry] })
      return entry
    },
    importThreadTitles: async () => [],
    worktrees: async () => listedWorktrees(),
    // As the host reads them (`ProjectIdentities`): the scene's own, else a repository named for its folder, as `folderSource` says.
    projectStaging: async request => {
      const view: StagingView = staging.get(request.threadId) ?? { context: "fixture", phase: "new" }
      if (request.action === "enable") {
        view.phase = "running"
        view.base = request.commit
        view.queue = { destination: "Local staging · Git check", revision: request.commit, changes: [], attempts: [] }
      }
      if (request.action === "submit" && view.queue && view.base) {
        const id = "Change " + (view.queue.changes.length + 1)
        const failed = request.commit.startsWith("f")
        const candidate = crypto.randomUUID().replaceAll("-", "") + "12345678"
        view.queue.changes.push({ id, head: request.commit, status: failed ? "failed" : "landed", ...(!failed && { commit: candidate }) })
        view.queue.attempts.push({ batch: crypto.randomUUID(), base: view.base, ids: [id], candidate, result: failed ? "fail" : "pass" })
      }
      if (request.action === "disable") view.phase = "disabled"
      staging.set(request.threadId, view)
      return structuredClone(view)
    },
    projectCoordination: async ({ threadId }) => {
      if (new URLSearchParams(globalThis.location?.search).has("memoryError")) throw new Error("Reconnect this project.")
      if (scene === "apex" && threadId === APEX_THREAD) return {
        projectId: "fixture", version: 1, threads: [{ threadId: APEX_THREAD, title: APEX_TITLE }],
        claims: [{ id: "mobile", ownerThreadId: APEX_THREAD, path: "ios", updatedAt: 1 }],
        decisions: [{ id: "refresh", version: 1, updatedAt: 1, ownerThreadId: APEX_THREAD, summary: "Refresh the account list when the app returns.", evidenceIds: [] }], evidence: [],
      }
      return (scene === "rail" && railProject(threadId)) || { projectId: "fixture", version: 0, threads: [], claims: [], decisions: [], evidence: [] }
    },
    projectCoordinate: async () => { throw new Error("Open a Thread on a host with project coordination.") },
    projectApexDraft: async (folder, account) => projectChats.get(JSON.stringify([account, folder])) ?? "",
    projectApexRelease: async () => ({ kind: "unlinked" }),
    projectApex: async (folder, account) => {
      const key = JSON.stringify([account, folder])
      const conversation = projectChats.get(key) ?? crypto.randomUUID()
      projectChats.set(key, conversation)
      return { conversation, thread: liveSnapshots.get(conversation)?.threadId }
    },
    projectIdentities: async (folders: string[]) => Object.fromEntries(folders.map((folder) => {
      const named = sceneIdentity(folder)
      return [folder, named !== undefined ? named : new URLSearchParams(globalThis.location?.search).get("remote") === "none" ? null : `github.com/acme/${folder.split("/").filter(Boolean).at(-1)?.toLowerCase() ?? "shop"}`]
    })),
    chatFolders: async () => ({ root: "/Users/you/Mako/Chats", projects: [] }),
    makeChatProject: async ({ to }: { folder: string; to: string }) => ({ path: to.replace(/^~\//, "/Users/you/") }),
    checkoutHeads: async (folders: string[]) =>
      Object.fromEntries(
        folders.map((folder) => {
          const own = folder === setupWorktree?.path ? setupWorktree : scene === "rail" ? RAIL_WORKTREES.find((worktree) => worktree.path === folder) : undefined
          return [folder, own ? { kind: "branch" as const, name: own.branch } : (MOCK_HEADS.get(folder) ?? null)]
        })
      ),
    threadApp: async () => {
      throw new Error("The mock desk runs no apps; ?app=<scenario> shows one.")
    },
    startThreadApp: async () => ({ problems: ["The mock desk runs no apps."] }),
    stopThreadApp: async () => {},
    restartThreadApp: async () => ({ problems: ["The mock desk runs no apps."] }),
    checkThreadApp: async () => ({ problems: ["The mock desk runs no apps."] }),
    makeRoomForThreadApp: async () => ({ problems: ["The mock desk runs no apps."] }),
    takeTurnForThreadApp: async () => ({ problems: ["The mock desk runs no apps."] }),
    threadAppOutput: async () => ({ text: "", cursor: { file: "", offset: 0 }, reset: false }),
    threadAppMarks: async () => [],
    followThreadApps: async () => ({ kind: "unavailable" }),
    windowShown: async () => false,
    viewHints: async () => null,
    followConversationApp: async () => ({ kind: "unavailable" }),
    conversationApp: async () => ({ folder: "/fixture", app: { kind: "none", project: "fixture", root: "/fixture" } }),
    probeThreadApp: async () => {
      throw new Error("The mock desk runs no apps; ?app=<scenario> shows one.")
    },
    threadAppRoom: async () => ({ at: Date.now(), pressure: "normal", apps: [], fits: [], marks: [] }),
    stopThreadApps: async () => {},
    projectAppSetup: async () => {
      throw new Error("The mock desk runs no apps; ?app=<scenario> shows one.")
    },
    approveRecipe: async () => {},
    worktreeRemoval: async (path: string) => {
      const suite = scene === "rail" ? railSuiteRemoval(path) : undefined
      if (suite) return suite
      const summary = RAIL_SUMMARIES.find((candidate) => candidate.path === path)
      if (!summary && path !== sinceWorktree?.path) throw new Error("Mako didn't make this worktree, so it won't remove it.")
      const folder = path.split("/").at(-1)
      const landing = path === sinceWorktree?.path
        ? sinceLanded ? { kind: "merged" as const, into: "main" } : { kind: "open" as const, into: "main", commits: 3 }
        : summary?.landing ?? { kind: "unknown" as const }
      return { held: summary?.changes && path !== sinceWorktree?.path ? `${folder} has changes that aren't committed. Commit or discard them, then remove the worktree.` : null, landing }
    },
    removeWorktree: async (path: string) => {
      if (scene !== "rail") throw new Error("The mock desk has no worktrees to remove.")
      removedWorktrees.add(path)
      return listedWorktrees()
    },
    wantWorktree: async () => {},
    worktreeStartPoint: async () => mockStartPoint(),
    projectSettings: async (folder: string) => projectSettingsOf(folder),
    saveProjectSettings: async (folder: string, change: ProjectSettingsChange) => {
      if (change.baseBranch === null) projectBases.delete(folder)
      else projectBases.set(folder, change.baseBranch)
      return projectSettingsOf(folder)
    },
    skipWorktree: async (conversationId: string) => worktreeSkips.get(conversationId)?.(),
    worktreeBranches: async () => {
      const hours = (count: number) => Date.now() - count * 3_600_000
      return [
        { name: "main", remote: false, at: hours(1), checkedOut: "/Users/you/mako" },
        { name: "mako/retry-budget", remote: false, at: hours(3), checkedOut: "/Users/you/.mako/worktrees/mako-1a2b3c4d/retry-budget" },
        { name: "fix/login-redirect", remote: false, at: hours(20), checkedOut: null },
        { name: "origin/billing-webhooks", remote: true, at: hours(30), checkedOut: null },
        { name: "release/2026.10", remote: false, at: hours(80), checkedOut: null },
        { name: "origin/docs-refresh", remote: true, at: hours(200), checkedOut: null },
      ]
    },
    worktreeSummaries: async (): Promise<WorktreeSummary[]> => [
      ...madeWorktrees.map((worktree) => ({ path: worktree.path, into: "main", ahead: 0, changes: 0, landing: { kind: "empty" as const }, pull: null, behind: { from: "origin/main", commits: 0 } })),
      ...(scene === "apex" ? apexWorktreeSummaries() : []),
      ...(scene === "rail" ? RAIL_SUMMARIES.map((summary) => summary.path !== sinceWorktree?.path ? summary : {
        ...summary,
        ahead: sinceLanded ? 0 : 3,
        landing: sinceLanded ? { kind: "merged" as const, into: "main" } : { kind: "open" as const, into: "main", commits: 3 },
        pull: sinceOpen && summary.pull ? {
          ...summary.pull,
          number: sinceOpen.number,
          state: sinceOpen.state === "merged" ? "merged" as const : "open" as const,
          checks: sinceOpen.checks.some((check) => check.state === "failed") ? "failed" as const : summary.pull.checks,
        } : null,
        behind: sinceBehind(),
      }) : []),
    ],
    worktreePulls: async () => {
      await new Promise((resolve) => setTimeout(resolve, 500))
      const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString()
      return [
        { number: 812, title: "Fix the login redirect after SSO", branch: "fix/login-redirect", draft: false, author: "ann", updatedAt: ago(2), cross: false },
        { number: 809, title: "Billing webhooks retry with backoff", branch: "billing-webhooks", draft: true, author: "ana", updatedAt: ago(26), cross: false },
        { number: 801, title: "Typo in the README", branch: "patch-1", draft: false, author: "outside-contributor", updatedAt: ago(120), cross: true },
      ]
    },
    worktreeInventory: async () => (scene === "rail" ? railInventory(removedWorktrees) : { worktrees: [], spares: { count: 0, bytes: null } }),
    ...mockStorage(),
    worktreeReview: async (path: string): Promise<WorktreeReview> => {
      if (!sinceWorktree || path !== sinceWorktree.path) throw new Error("Worktrees are unavailable in the mock bridge")
      return {
        path,
        branch: sinceWorktree.branch,
        into: "main",
        base: sinceWorktree.base,
        commits: sinceLanded ? 0 : 3,
        files: sinceLanded ? [] : [{ path: "src/billing/webhooks.ts", insertions: 42, deletions: 7 }, { path: "src/billing/retry.ts", insertions: 18, deletions: 2 }],
        merge: sinceConflict ? { ok: false, reason: "Commit or discard this worktree's changes first." } : { ok: true, into: "main" },
        behind: sinceBehind(),
      }
    },
    worktreeUpdate: async (): Promise<WorktreeUpdate> => {
      await new Promise((resolve) => setTimeout(resolve, 700))
      sinceConflict = true
      return { kind: "conflicts", from: "origin/main", files: ["src/billing/retry.ts"] }
    },
    worktreeReviewDiffs: async () => ({ diffs: [], truncated: 0 }),
    mergeWorktree: async (path: string) => {
      if (!sinceWorktree || path !== sinceWorktree.path) throw new Error("Worktrees are unavailable in the mock bridge")
      await new Promise((resolve) => setTimeout(resolve, 600))
      sinceLanded = true
      return { branch: sinceWorktree.branch, into: "main" }
    },
    workspaceMoves: async () => workspaceMoves,
    workspaceMoveHold: async () => ({ companions: [] }),
    answerWorkspaceMove: async (id, answer) => {
      const request = workspaceMoves.requests.find((candidate) => candidate.id === id)
      if (!request) return
      workspaceMoves = {
        requests: workspaceMoves.requests.flatMap((candidate) =>
          candidate.id !== id ? [candidate] : answer === "deny" ? [] : [{ ...candidate, state: "allowed" as const }]),
        alwaysAllowed: answer === "always" && !workspaceMoves.alwaysAllowed.includes(request.project)
          ? [...workspaceMoves.alwaysAllowed, request.project]
          : workspaceMoves.alwaysAllowed,
      }
      emit({ type: "workspace-moves", moves: workspaceMoves })
    },
    forgetWorkspaceMoves: async (project) => {
      workspaceMoves = { ...workspaceMoves, alwaysAllowed: workspaceMoves.alwaysAllowed.filter((candidate) => candidate !== project) }
      emit({ type: "workspace-moves", moves: workspaceMoves })
    },
    bringWithWorkspaceMove: async (id, bring) => {
      workspaceMoves = { ...workspaceMoves, requests: workspaceMoves.requests.map((candidate) => (candidate.id === id ? { ...candidate, bring } : candidate)) }
      emit({ type: "workspace-moves", moves: workspaceMoves })
    },
    bringStayedChanges: async () => { throw new Error("Worktrees are unavailable in the mock bridge") },
    putBackMovedFiles: async () => { throw new Error("Worktrees are unavailable in the mock bridge") },
    workspaceMoveOutcome: async () => null,
    answerAgentAsk: async (conversationId: string, ask: string, allow: boolean) => {
      const snapshot = liveSnapshots.get(conversationId)
      const pending = snapshot?.control?.asks?.find((each) => each.id === ask)
      if (!snapshot?.control || !pending) return { outcome: "missing", ask } as const
      // As the host: a proposal is approved where its change is shown (its card's `decide`); its ask only declines.
      if (pending.want.kind === "proposal" && allow) throw new Error("A proposal is approved where its change is shown: its card in Automations or the Inbox. Its ask only declines.")
      const proposal = pending.want.kind === "proposal" ? pending.want : undefined
      if (proposal?.of === "automation") automationMock.decideByAsk(ask, allow)
      else if (proposal) mockConfigProposals().decide(proposal.of, proposal.proposal, allow)
      settleAgentAsk(conversationId, ask)
      return { outcome: "answered", ask, allow, want: pending.want } as const
    },
    threadChanges: async () => null,
    changeUsage: async () => null,
    resolveFileReferences: async () => null,
    liveTurnMedia: (_id, checks) => mockTurnMedia(checks),
    resolveTurnMedia: mockTurnMedia,
    pageBundle: async () => ({ kind: "off" }),
    chooseFileReference: async () => undefined,
    lostVersions: async () => [],
    restoreVersion: async () => { throw new Error("The mock bridge keeps no versions") },
    accessChoices: async () => accessChoices,
    chooseAccess: async (harness, mode) => {
      accessChoices = { ...accessChoices, [harness]: { mode } }
      emit({ type: "access-choices", choices: accessChoices })
      return accessChoices
    },
    adoptAccessChoices: async (modes) => {
      accessChoices = { ...Object.fromEntries(Object.entries(modes).map(([harness, mode]) => [harness, { mode }])), ...accessChoices }
      return accessChoices
    },
    // The account's preferences, kept in memory: a theme chosen here is the one every mock window applies.
    preferences: async () => preferenceValues,
    preferencesFile: async () => "/Users/you/.mako/preferences.json",
    setPreference: async (name, value) => {
      preferenceValues = { ...preferenceValues, [name]: value ?? undefined }
      // The account holds its default plan's daily spend to the ceiling, as the gateway does at the next start.
      if (name === "cloud.dailySpendCents" && finChoices.cloud) finChoices = { ...finChoices, cloud: { ...finChoices.cloud, dailySpendCents: readPreference("cloud.dailySpendCents", value) ?? CLOUD_SPEND_DEFAULT_CENTS } }
      emit({ type: "preferences", values: preferenceValues })
      preferenceWindows?.postMessage(preferenceValues)
      return preferenceValues
    },
    limitApproval: async (_scope, edit) => {
      if (edit) approval = { ...edit, revision: crypto.randomUUID() }
      return approval
    },
    finDefaults: async () => finChoices,
    chooseFinDefault: async (harness, settings) => {
      const chosen = { ...finChoices.chosen }
      if (settings) chosen[harness] = settings
      else delete chosen[harness]
      finChoices = { ...finChoices, chosen }
      return finChoices
    },
    saveFinPolicy: async ({ rules, otherwise }) => {
      const { forFins, forLeads, forApexes } = finChoices.policy
      finChoices = { ...finChoices, policy: { rules, ...(otherwise && { otherwise }), ...(forFins && { forFins }), ...(forLeads && { forLeads }), ...(forApexes && { forApexes }) } }
      return finChoices
    },
    saveRoleRules: async (role, text) => {
      finChoices = { ...finChoices, policy: { ...finChoices.policy, [role]: text.trim() || undefined } }
      return finChoices
    },
    chooseRunOut: async (choice) => {
      finChoices = { ...finChoices, onRunOut: choice, onRunOutChosen: true }
      return finChoices
    },
    planBuilds: async () => planBuilds,
    recordPlanBuild: async (planId, build) => {
      planBuilds = { ...planBuilds, [planId]: build }
      emit({ type: "plan-builds", builds: planBuilds })
    },
    claimPlanBuild: async (_claimId, planId, target, seen) => {
      const current = planBuilds[planId]
      if ((current?.at ?? null) !== seen) return { claimed: false, current }
      const build = { ...target, at: Date.now() }
      planBuilds = { ...planBuilds, [planId]: build }
      emit({ type: "plan-builds", builds: planBuilds })
      return { claimed: true, build }
    },
    releasePlanBuild: async () => {},
    // As the host's store with `oneConversation`: `+` on a plain Thread makes a new Thread in its place, and on an Apex
    // a new conversation of it that leads its Fins from then on (`ThreadGroup.live`). Replayed by operation, as a
    // receipt is.
    threadCreateSession: async (operationId: string, thread: string) => {
      const made = placements.get(operationId)
      if (made) return made
      const apex = (await window.mako?.apexes())?.some((entry) => entry.thread === thread) === true
      const session = SessionIdSchema.parse(crypto.randomUUID())
      const placement = { thread: apex ? ThreadIdSchema.parse(thread) : ThreadIdSchema.parse(crypto.randomUUID()), session }
      placements.set(operationId, placement)
      sessionThreads.set(session, placement.thread)
      if (!apex) origins.set(placement.thread, { thread: placement.thread, why: "new", from: ThreadIdSchema.parse(thread) })
      else {
        const first = [...liveSnapshots.values()].find((snapshot) => snapshot.threadId === thread && snapshot.sessionId)?.sessionId
        const before = apexGroups.get(thread)?.sessions ?? (first ? [{ id: SessionIdSchema.parse(first), origin: "started" as const, started: true }] : [])
        const group: ThreadGroup = { id: placement.thread, sessions: [...before, { id: session, origin: "new", started: false }], live: session }
        if (group.sessions.length > 1) {
          apexGroups.set(thread, group)
          emit({ type: "thread-group", change: { thread, group } })
        }
      }
      return placement
    },
    threadOrigin: async (thread: string) => origins.get(thread) ?? null,
    threadSplits: async () => [],
    archiveThread: async (command) => {
      const { threadArchiveKey } =
        await import("@mako/host/contracts/thread-lifecycle")
      const key = threadArchiveKey(command.target)
      if (command.archived) archivedThreads.add(key)
      else archivedThreads.delete(key)
      const snapshot = {
        revision: ++archiveRevision,
        keys: [...archivedThreads],
      }
      emit({ type: "thread-archives", snapshot })
      return snapshot
    },
    stopThread: async () => false,
    openTab: async (options) => {
      const tab = mockTab(`tab-${++tabCount}`)
      const cwd = options?.cwd
      if (!cwd) return tab
      // A tab opened in a folder is a new Thread there, as the host opens it: nothing said yet.
      return {
        ...tab,
        session: { meta: { ...meta, cwd, sessionId: tab.id, sessionFile: undefined, sessionName: undefined, leafId: null }, messages: [], tree: [] },
        git: { ...GIT, cwd, root: cwd },
      }
    },
    closeTab: async (id: string) => ({ tabs: [id], activeId: "tab-1" }),
    activateTab: async () => true,
    fork: async () => ({
      cancelled: false as const,
      text: "",
      tab: mockTab(`tab-${++tabCount}`),
    }),
    listSessions: async () => sessions(),
    openSession: async () => ({ meta, messages: MESSAGES, tree: TREE }),
    newSession: async () => ({ meta, messages: [], tree: [] }),
    setCwd: async (cwd: string) => {
      meta = { ...meta, cwd }
      openedCwd = cwd
      return { ...mockTab("tab-1"), git: { ...GIT, cwd, root: cwd } }
    },
    setName: async (name: string) => update({ sessionName: name }),
    prompt: async () => {
      update({ isStreaming: true, isIdle: false })
      emit({
        type: "stream",
        message: {
          id: "draft",
          role: "assistant",
          streaming: true,
          blocks: [],
        },
      })
      setTimeout(() => {
        emit({
          type: "stream",
          message: {
            id: "draft",
            role: "assistant",
            streaming: true,
            blocks: [{ type: "text", text: "Working on it…" }],
          },
        })
      }, 400)
      setTimeout(() => {
        emit({ type: "stream", message: null })
        update({ isStreaming: false, isIdle: true })
      }, 2400)
    },
    abort: async () => update({ isStreaming: false, isIdle: true }),
    clearQueue: async () => update({ queued: { steering: [], followUp: [] } }),
    navigateTree: async () => ({ meta, messages: MESSAGES, tree: TREE }),
    compact: async () => update({ isCompacting: false }),
    setAutoCompaction: async (enabled: boolean) =>
      update({ autoCompaction: enabled }),
    listModels: async () => MODELS,
    setModel: async (provider: string, id: string) => {
      const model = MODELS.find(
        (entry) => entry.provider === provider && entry.id === id
      )
      if (model) update({ model, thinkingLevels: model.thinkingLevels })
    },
    setThinking: async (level) => update({ thinkingLevel: level }),
    capabilities: async () => capabilities,
    setActiveTools: async () => {},
    runCommand: async () => {},
    // Enough matches to scroll: a handful of files with several lines each, then two conversations.
    search: async (query: string) => {
      const files = ["src/state/session.ts", "src/state/acp.ts", "src/components/composer/composer.tsx", "src/lib/retry.ts", "electron/host/live.ts", "docs/retries.md"].map((path, file) => ({
        path,
        lines: Array.from({ length: 7 }, (_, at) => ({ line: 12 + file * 3 + at * 17, text: `  const attempt${at} = await ${query}(request, { backoff: ${250 * (at + 1)} })` })),
        more: file === 0 ? 4 : 0,
      }))
      const threads = [
        { path: "/mock/threads/retry-backoff.jsonl", title: "Retry failed charges with backoff", cwd: "/mock/projects/api", modified: new Date(Date.now() - 3_600_000).toISOString() },
        { path: "/mock/threads/queue-drain.jsonl", title: "Drain the webhook queue", cwd: "/mock/projects/api", modified: new Date(Date.now() - 86_400_000).toISOString() },
      ].map((thread) => ({ ...thread, lines: [{ role: "user" as const, text: `where did the ${query} logic go?` }, { role: "assistant" as const, text: `It moved into retry.ts; ${query} wraps every charge.` }], more: 0 }))
      const total = files.reduce((sum, file) => sum + file.lines.length + file.more, 0) + threads.reduce((sum, thread) => sum + thread.lines.length, 0)
      return { query, files, threads, total, truncated: false, elapsed: 3 }
    },
    watchFile: async () => {},
    stageFilePart: async (name: string, data: string, into?: { path: string; offset: number }) => {
      // Pieces are whole three-byte groups, so their base64 joins: the file is what `stageFile` makes of them so far.
      const whole = (into ? STAGED_PARTS.get(into.path) ?? "" : "") + data
      const staged = await getMako().stageFile(name, whole)
      STAGED_PARTS.set(staged.path, whole)
      return staged
    },
    stageFilePath: async (sourcePath: string) => ({
      path: sourcePath,
      name: sourcePath.split("/").pop() ?? "f",
      size: 1,
    }),
    pathForFile: () => null,
    resolveFileUrl: (url) => url,
    unwatchFile: async () => {},
    createWorkspaceText: async (cwd: string, path: string) => `${cwd}/${path}`,
    readFile: async (path: string) => {
      const media = STAGED_MEDIA.get(path)
      if (media) return { path, contents: "", size: media.length, binary: true, truncated: false, media: "image" as const, mimeType: media.slice(5, media.indexOf(";")), previewUrl: media }
      const staged = STAGED_TEXT.get(path)
      if (staged !== undefined) return { path, contents: staged, size: staged.length, binary: false, truncated: false }
      return {
        path,
        contents: `// ${path}\n// The browser mock has no filesystem; this stands in for one.\n`,
        size: 96,
        binary: false,
        truncated: false,
      }
    },
    readThreadFile: async (_threadPath: string, path: string) => ({
      path,
      contents: `// ${path}\n// The browser mock has no filesystem; this stands in for one.\n`,
      size: 96,
      binary: false,
      truncated: false,
    }),
    filesFolders: async (paths: string[], options?: FileFoldersOptions) => mockFileIndex().folders(paths, options),
    filesFind: async (query: string, limit?: number) => mockFileIndex().find(query, limit),
    filesGrep: async (query: string) => mockGrep(query),
    listFiles: async () =>
      [
        "src/components/composer/composer.tsx",
        "src/components/rail/session-rail.tsx",
        "src/components/transcript/turn.tsx",
        "src/state/store.ts",
        "src/state/session.ts",
        "src/index.css",
        "electron/host.ts",
        "electron/shared.ts",
        "package.json",
        "README.md",
      ].map((path) => ({
        path,
        changed: GIT.files.some((file) => file.path === path),
      })),

    gitStage: async () => {},
    gitUnstage: async () => {},
    gitStageAll: async () => {},
    gitUnstageAll: async () => {},
    gitInit: async () => {},
    gitDiscard: async () => ({ stash: "0".repeat(40) }),
    gitRestoreDiscarded: async () => {},
    gitChangedSince: async () => ({ base: "b".repeat(40), files: GIT.files }),
    liveTurnChanges: async () => ({ root: GIT.root ?? "", files: GIT.files.slice(0, 2).map((file) => ({ ...file, staged: false })) }),
    liveTurnDiff: async (_id: string, _requestId: string, path: string) => ({ path, binary: false, oldFile: { name: path, contents: "const turn = 1\n" }, newFile: { name: path, contents: "const turn = 2\n" } }),
    liveTurnHunks: async (_id: string, _requestId: string, path: string) => ({ kind: "text" as const, path, hunks: [{ oldStart: 1, newStart: 1, kinds: "-+", lines: ["const turn = 1", "const turn = 2"] }], oldLines: 1, newLines: 1, limited: false, body: "journal" as const }),
    liveTurnWriters: async () => null,
    ...mockDiffComments,
    ...mockBackups,
    liveTurnUndoPreview: async (_id: string, scope: TurnUndoScope) => ({ scope, checkout: GIT.root ?? "", undo: [], kept: [], left: [], token: "mock" }),
    liveTurnUndo: async () => ({ files: 0, backup: "", left: [] }),
    gitDefaultBranch: async () => "main",
    gitSinceDiff: async (_base: string, path: string) => ({ path, binary: false, oldFile: { name: path, contents: "const base = 1\n" }, newFile: { name: path, contents: "const base = 2\n" } }),
    gitCommit: async () => {},
    gitPush: async () => {},
    gitCommitFiles: async () => [
      {
        path: "src/state/store.ts",
        status: "modified" as const,
        insertions: 41,
        deletions: 3,
        binary: false,
      },
      {
        path: "src/components/rail/session-rail.tsx",
        status: "modified" as const,
        insertions: 12,
        deletions: 9,
        binary: false,
      },
    ],
    gitCommitDiffAll: async () => ({
      diffs: [
        {
          path: "src/state/store.ts",
          binary: false,
          oldFile: {
            name: "src/state/store.ts",
            contents: "const before = 1\n",
          },
          newFile: {
            name: "src/state/store.ts",
            contents: "const after = 2\n",
          },
        },
        {
          path: "src/components/rail/session-rail.tsx",
          binary: false,
          oldFile: {
            name: "src/components/rail/session-rail.tsx",
            contents: "old\n",
          },
          newFile: {
            name: "src/components/rail/session-rail.tsx",
            contents: "new\n",
          },
        },
      ],
      truncated: 0,
    }),
    gitCommitFileDiff: async (_hash: string, path: string) => ({
      path,
      binary: false,
      oldFile: { name: path, contents: "const before = 1\n" },
      newFile: { name: path, contents: "const after = 2\n" },
    }),
    gitLog: async () => [
      {
        hash: "a1",
        shortHash: "a1b2c3d",
        subject: "Reconcile message identity across host updates",
        author: "You",
        date: new Date(Date.now() - 3_600_000).toISOString(),
        files: 3,
        insertions: 88,
        deletions: 12,
      },
      {
        hash: "b2",
        shortHash: "e4f5a6b",
        subject: "Group the transcript by exchange",
        author: "You",
        date: new Date(Date.now() - 9_000_000).toISOString(),
        files: 6,
        insertions: 240,
        deletions: 190,
      },
      {
        hash: "c3",
        shortHash: "c7d8e9f",
        subject: "Drop the brand hue for an achromatic ramp",
        author: "You",
        date: new Date(Date.now() - 86_400_000).toISOString(),
        files: 2,
        insertions: 41,
        deletions: 33,
      },
    ],
    generateCommitMessage: async () => ({
      message: "Reserve a gutter for the turn navigator",
      model: "agent:claude/claude-haiku-4-5",
      modelLabel: "Haiku 4.5 · Claude Code",
      scope: "staged",
      files: 2,
      warnings: [],
      requests: 1,
    }),
    cancelCommitGeneration: async () => {},
    chooseUtilityModel: async (task: UtilityTask | "titles" | "suggestions", choice: string) => {
      if (task === "titles") {
        if (choice === "on") delete utilityChoices.titles
        else utilityChoices.titles = false
      }
      else if (task === "suggestions") {
        if (choice === "on") delete utilityChoices.suggestions
        else utilityChoices.suggestions = false
      }
      else utilityChoices[task] = choice
    },
    saveHarnessOrder: async (order: string[]) => {
      mockHarnessOrder = [...order]
    },
    savedHarnessOrder: async () => [...mockHarnessOrder],
    utilityModelSettings: async () => ({
      providers: MOCK_PROVIDERS,
      connections: [...mockConnections],
      issues: [],
      secureStorage: true,
      work: mockUtilityWork(),
    }),
    utilityModelCatalog: async (input) => ({
      source: input.source,
      models: [
        {
          id: "gemini-3.8-flash",
          name: "Gemini 3.8 Flash",
          contextTokens: 1_048_576,
        },
      ],
      fetchedAt: Date.now(),
      stale: false,
    }),
    connectUtilityModel: async (input) => {
      const connection: UtilityConnection = { provider: input.provider, model: input.model, name: input.name, baseUrl: input.baseUrl, contextTokens: input.contextTokens }
      mockConnections = [...mockConnections.filter((entry) => entry.provider !== input.provider), connection]
        .sort((a, b) => MOCK_PROVIDERS.findIndex(({ id }) => id === a.provider) - MOCK_PROVIDERS.findIndex(({ id }) => id === b.provider))
      return connection
    },
    disconnectUtilityModel: async (provider) => {
      mockConnections = mockConnections.filter((entry) => entry.provider !== provider)
      if (utilityChoices.commit.startsWith(`${provider}/`)) utilityChoices.commit = "auto"
    },

    stageFile: async (name: string, data: string) => {
      const path = `/tmp/mako-attachments/${name}`
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
      // A staged picture reads back as one, so a sent capture's chip can show it.
      const image = /\.(png|jpe?g)$/i.exec(name)
      if (image) STAGED_MEDIA.set(path, `data:image/${image[1]!.toLowerCase() === "png" ? "png" : "jpeg"};base64,${data}`)
      else STAGED_TEXT.set(path, new TextDecoder().decode(bytes))
      return { path, name, size: bytes.length }
    },
    defaultCommitPrompt: async () =>
      "You are an expert at writing Git commits.",
    computerDriver: async () => ({
      executable: "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
      version: "0.28.0",
      verified: "0.28.0",
      outdated: false,
      detail: "CUA Driver 0.28.0",
    }),
    updateComputerDriver: async () => ({
      executable: "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
      version: "0.28.0",
      verified: "0.28.0",
      outdated: false,
      detail: "CUA Driver 0.28.0",
    }),
    computerPermissions: async () => ({
      supported: true,
      persistentAcrossUpdates: true,
      accessibility: true,
      screenRecording: "granted" as const,
    }),
    requestComputerPermissions: async () => ({
      supported: true,
      persistentAcrossUpdates: true,
      accessibility: true,
      screenRecording: "granted" as const,
    }),
    revokeComputerPermissions: async () => ({
      supported: true,
      persistentAcrossUpdates: true,
      accessibility: true,
      screenRecording: "granted" as const,
    }),
    nativeWindowVideo: false,
    controlPreviewSource: async () => null,
    controlPreviewPage: async () => null,
    ...mockAppshots,
    controlPreview: async () => null,
    elementPickSource: async () => false,
    controlVideo: async () => encodeControlVideoBatch({ live: false, packets: [] }),
    // The mock desk has no other device: a screen view says so, as a device that can't be reached would.
    screenViewRead: async () => { throw new Error("The mock desk has no other device to show") },
    screenViewOpen: async () => crypto.randomUUID(),
    screenViewInput: async () => undefined,
    screenViewLeave: async () => undefined,
    controlPreviewFrame: async () => "ended" as const,
    // Element picks: a fixture's tabs, and a pick the "person" finishes 1.5 s
    // after it starts (a cancel before then ends it), so the whole loop,
    // chips included, can be seen without a browser.
    elementPickTargets: async () => ({
      browsers: [
        { id: "chrome", name: "Chrome", kind: "browser" as const, status: "connected" as const },
        { id: "arc", name: "Arc", kind: "browser" as const, status: "setup-required" as const },
      ],
      tabs: [
        { browser: "chrome", tab: "t1", title: "Pricing · Fixture app", url: "http://rail-re-render-audit.thread.localhost:20140/pricing", inUse: false },
        { browser: "chrome", tab: "t2", title: "Checkout", url: "https://shop.example.com/checkout", inUse: true },
        { browser: "chrome", tab: "t3", title: "Design tokens – Docs", url: "https://docs.example.com/tokens", inUse: false },
      ],
    }),
    freezeElementPick: async ({ id }: { id: string }) => {
      pickStarted.set(id, Date.now())
      const canvas = document.createElement("canvas")
      canvas.width = 980
      canvas.height = 600
      const ctx = canvas.getContext("2d")
      if (!ctx) throw new Error("No fixture canvas")
      const targets: PinTarget[] = [
        { x: 60, y: 68, width: 530, height: 62, tag: "h1", role: "heading", component: "Pricing", source: { file: "src/Pricing.tsx", line: 12 } },
      ]
      const box = (x: number, y: number, width: number, height: number, fill: string) => {
        ctx.fillStyle = fill
        ctx.beginPath()
        ctx.roundRect(x, y, width, height, 12)
        ctx.fill()
      }
      const text = (line: string, x: number, y: number, size: number, color = "#292933") => {
        ctx.font = `550 ${size}px system-ui`
        ctx.fillStyle = color
        ctx.fillText(line, x, y)
      }
      box(0, 0, 980, 600, "#f3f2ef")
      text("Northwind   /   Pricing", 60, 48, 17, "#706b64")
      text("Find your workspace", 60, 114, 44)
      for (const [i, name] of ["Starter", "Team", "Studio"].entries()) {
        const x = 60 + i * 292
        box(x, 164, 276, 290, "#ffffff")
        text(name, x + 24, 212, 24)
        text(["$9", "$24", "$48"][i]!, x + 24, 283, 40)
        text(["1 project", "12 projects", "Unlimited projects"][i]!, x + 24, 328, 16, "#706b64")
        box(x + 24, 372, 228, 56, i === 1 ? "#5448ba" : "#292933")
        text("Start a trial", x + 89, 406, 17, "#ffffff")
        targets.push({ x: x + 24, y: 182, width: 174, height: 42, tag: "h2" }, { x: x + 24, y: 234, width: 125, height: 60, tag: "p" },
          { x: x + 24, y: 372, width: 228, height: 56, tag: "button" })
      }
      text("Billing email", 60, 532, 17)
      box(194, 498, 310, 52, "#323232")
      return { id, width: 980, height: 600, x: 0, y: 0, targets, masks: [{ x: 194, y: 498, width: 310, height: 52 }], png: canvas.toDataURL("image/png").split(",")[1]! }
    },
    checkElementFrame: async (id: string) => pickStarted.has(id) ? "same" as const : "gone" as const,
    startElementPick: async (request: { id: string }) => {
      pickStarted.set(request.id, Date.now())
      return { status: "picking" as const, title: "Pricing · Fixture app", url: "http://rail-re-render-audit.thread.localhost:20140/pricing" }
    },
    waitElementPick: async (id: string, waitMs: number) => {
      const left = (pickStarted.get(id) ?? 0) + 1_500 - Date.now()
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(left, waitMs))))
      if (!pickStarted.has(id)) return { status: "cancelled" as const, by: "mako" as const, reason: "Cancelled in Mako." }
      if (left > waitMs) return { status: "picking" as const, title: "Pricing · Fixture app", url: "http://rail-re-render-audit.thread.localhost:20140/pricing" }
      return { status: "picked" as const, pick: mockPick() }
    },
    cancelElementPick: async (id: string) => {
      pickStarted.delete(id)
      return { status: "cancelled" as const, by: "mako" as const, reason: "Cancelled in Mako." }
    },
    surfaceWindow: async () => {},
    prepareBrowserExtension: async () => ({
      directory: "/fixture/mako-browser",
      extensionId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    }),
    browserControlStatus: async () => [
      {
        id: "chrome",
        name: "Google Chrome",
        connection: { status: "disconnected" as const },
      },
    ],
    preferBrowser: async (browser) => [{ id: "chrome", name: "Google Chrome", preferred: browser === "chrome", connection: { status: "disconnected" as const } }],
    connectBrowser: async () => [
      {
        id: "chrome",
        name: "Google Chrome",
        connection: { status: "connected" as const, generation: "fixture" },
      },
    ],
    disconnectBrowser: async () => [
      {
        id: "chrome",
        name: "Google Chrome",
        connection: { status: "disconnected" as const },
      },
    ],
    integrations: async () => INTEGRATIONS,
    discoverMcp: async () => ({ ...MCP }),
    ...mockAuthoring(),
    previewMcpSync: async (serverId, target) => ({
      serverId,
      target,
      action: "add" as const,
      summary: `Add server to ${target.provider}`,
    }),
    applyMcpSync: async () => MCP,
    changeMcpList: async (change) => {
      MCP.servers = mockMcpListChange(MCP.servers, change)
      return MCP
    },
    discoverSkills: async () => SKILLS,
    resolveSkillReferences: async (names, harness) =>
      names.map((name) => {
        const skill = SKILLS.skills.find((entry) => entry.name === name)
        const delivery = skillDeliveryFor(SKILLS.skills, SKILLS.providers, name, harness)
        return delivery.kind === "handover"
          ? { name, delivery, description: skill?.description, hash: skill?.hash, body: `# ${name}\n\nFixture instructions for ${name}.` }
          : { name, delivery, description: skill?.description, hash: skill?.hash }
      }),
    previewSkillSync: async (skillId, target) => ({
      skillId,
      target,
      action: "add" as const,
      summary: `Add skill to ${target.provider}`,
    }),
    previewSkillRemove: async (skillId, target) => ({
      skillId,
      target,
      action: "remove" as const,
      summary: `Remove skill from ${target.provider}`,
    }),
    applySkillSync: async () => SKILLS,

    selectGitRepository: async () => GIT,
    gitRemote: async () => ({ status: { cwd: META.cwd, ahead: 0, behind: 0, files: [] } }),
    gitStatus: async () => gitStatus(),
    gitDiff: async (path: string) => ({
      path,
      binary: false,
      oldFile: {
        name: path,
        contents: "const sessions = useSession((state) => state)\n",
      },
      newFile: {
        name: path,
        contents: "const sessions = useSession((state) => state.sessions)\n",
      },
    }),
    gitDiffAll: async () => ({
      diffs: [
        {
          path: "src/state/session.ts",
          binary: false,
          oldFile: {
            name: "src/state/session.ts",
            contents: "const sessions = useSession((state) => state)\n",
          },
          newFile: {
            name: "src/state/session.ts",
            contents:
              "const sessions = useSession((state) => state.sessions)\n",
          },
        },
      ],
      truncated: 0,
    }),
    listPlugins: async () => {
      const asked = new URLSearchParams(location.search).get("plugins")
      if (asked === "none") return []
      const plugins = [
        {
          id: "thread-counter",
          source:
            "export function setup(){ mako.registerSlot('rail.footer', () => React.createElement('div', { style: { padding: '6px 10px', fontSize: 10.5, opacity: 0.5 } }, 'plugin: ' + mako.threads.read().threads.length + ' threads')) }",
        },
      ]
      // The demo's failing plugin only when asked for (`plugins=broken`): its "didn't load" toast sat over the top right of
      // every screenshot taken of the mock desk (Settings, the composer's notices) and went on its own clock eight seconds
      // after the start, which a measure of the desk (`audit-desk-performance.mjs`) would count.
      if (asked === "broken")
        plugins.push({ id: "broken-example", source: "export function setup(){ throw new Error('deliberate failure for the demo') }" })
      return plugins
    },
    pluginsDir: async () => "/tmp/mako/plugins",
    writePlugin: async () => {},
    deletePlugin: async () => {},
    revealPlugins: async () => {},
    // `?github=off` is a desk whose gh CLI isn't signed in, and `?github=other` one signed in as someone else.
    githubSignIn: async () => ({ code: "ABCD-1234", url: "https://github.com/login/device" }),
    githubCliInstall: async () => {
      await new Promise((resolve) => setTimeout(resolve, 1200))
      return { via: "homebrew" as const }
    },
    githubSignInFinished: async () => {
      await new Promise((resolve) => setTimeout(resolve, 1500))
      return { signedIn: true as const }
    },
    githubSignInCancel: async () => {},
    githubSignInAccount: async () => ({ signedIn: true as const }),
    // `?github=cloud-unknown`: an account Mako knows no GitHub account of; Connect GitHub links one through the App's
    // device flow, its code approved a few seconds after it's asked for, and the access is granted from then on.
    githubConnect: async () => ({ connected: false as const, reason: "no-sign-in" as const }),
    githubAccount: async () => {
      if (params.get("signin") === "github")
        return { id: MOCK_GITHUB_USER_ID, login: "you", source: "sign-in" as const }
      return mockGitHubLinked
    },
    githubDisconnect: async (expected) => {
      if (expected.id !== mockGitHubLinked?.id || expected.linkedAt !== mockGitHubLinked.linkedAt) return "changed" as const
      mockGitHubLinked = null
      Object.assign(globalThis, { __mockGitHubLinked: false })
      return "disconnected" as const
    },
    githubDeviceStart: async () => {
      mockDeviceAskedAt = Date.now()
      return { flow: "6f0c9c46-0d4e-4a43-9d4b-4f1f4f1a2b3c", userCode: "WDJB-MJHT", verificationUri: "https://github.com/login/device", expiresAt: Date.now() + 900_000, intervalMs: 5_000 }
    },
    githubDevicePoll: async () => {
      if (Date.now() - mockDeviceAskedAt < 8_000) return { state: "pending" as const, retryInMs: 5_000 }
      mockGitHubLinked = { id: MOCK_GITHUB_USER_ID, login: "you", source: "linked", linkedAt: new Date().toISOString() }
      Object.assign(globalThis, { __mockGitHubLinked: true })
      return { state: "linked" as const, github: mockGitHubLinked }
    },
    githubDeviceCancel: async () => {},
    githubStatus: async () => {
      const github = new URLSearchParams(globalThis.location?.search).get("github")
      if (github === "off") return { installed: true, authenticated: false }
      // A cloud machine whose account has no GitHub access for its repository (`?app=cloud-thread&github=cloud-off`).
      if (github === "cloud-off" || github === "cloud-unknown") return { installed: true, authenticated: false, cloud: true as const, repo: "acme/shop" }
      const user = github === "other" ? { login: "ada-work", userId: "9100224" } : { login: "you", userId: MOCK_GITHUB_USER_ID }
      return { installed: true, authenticated: true, ...user, repo: "you/mako", defaultBranch: "main" }
    },
    pullRequest: async () => sinceOpen,
    pullRequests: async () => [],
    // `?github=off` makes the window say why first; this answers only a signed-in desk.
    pullRequestSearch: async (request) => ({
      status: "ready",
      repository: "you/mako",
      pulls: matchPullRequests(MOCK_PULLS, request.query).slice(0, pullSearchLimit(request.limit)),
    }),
    issueSearch: async (request) => ({
      status: "ready",
      repository: "you/mako",
      issues: matchIssues(MOCK_ISSUES, request.query).slice(0, pullSearchLimit(request.limit)),
    }),
    pullBranches: async () => ["main", "release"],
    // The Apex scene's project has no GitHub remote, so its rail is the one its checks measure.
    boardPull: async (request) => mockPullDetail(request),
    boardIssue: async (request) => mockIssueDetail(request),
    projectBoard: async (request) => scene === "apex" ? { kind: request.kind, projects: request.folders.map((folder) => ({ folder, repositories: [] })), repositories: {}, pulls: [], issues: [] } : mockBoard(request),
    createPull: async (options) => {
      if (!sinceWorktree) return null
      await new Promise((resolve) => setTimeout(resolve, 600))
      sinceOpen = { ...sincePull(815), title: options.title, draft: Boolean(options.draft), reviewDecision: "none", checks: [{ name: "test", state: "passed" }] }
      return sinceOpen
    },
    mergePull: async () => {
      if (!sinceOpen) return null
      await new Promise((resolve) => setTimeout(resolve, 600))
      sinceOpen = { ...sinceOpen, state: "merged" }
      sinceLanded = true
      return sinceOpen
    },
    rerunChecks: async () => 0,
    // The fixture's GitHub owners (`acme` and `harbor`, `projectSettingsOf`) each have a picture; any other owner has none.
    projectImage: async (folder: string) => (folder === "/Users/you/mako" ? REPOSITORY_LOGO : undefined),
    repoAvatar: async (owner: string) => ({ acme: ACME_AVATAR, harbor: HARBOR_AVATAR })[owner.split("/")[0]!],
    // A GitHub-style identicon, so screenshots of the identity show a picture as GitHub would draw one.
    userAvatar: async () =>
      new URLSearchParams(globalThis.location?.search).get("github") === "off" ? undefined : MOCK_GITHUB_AVATAR,
    openUrl: async (url: string) => {
      if (url.startsWith("https://github.com/apps/")) setTimeout(() => (mockAccessGranted = true), 3_000)
    },
    githubAccess: async () => {
      if (new URLSearchParams(globalThis.location?.search).get("github") === "cloud-unknown" && !mockGitHubLinked) return { state: "no-github" as const }
      return { state: mockAccessGranted || mockGitHubLinked ? "granted" as const : "not-installed" as const, ...!(mockAccessGranted || mockGitHubLinked) && { install: "https://github.com/apps/mako/installations/new" } }
    },
    threads: async () => {
      const fixture = mockThreads()
      const threads = scene === "rail" ? fixture.threads.map(railRef) : [...keptThreads(), ...(scene === "busy" ? busyRefs() : []), ...(scene === "long-thread" ? longRefs() : []), ...(scene === "apex" && !remoteApex ? [...apexRefs(), ...benchScene.refs] : []), ...(scene === "automations" ? automationRefs() : []), ...(scene === PROJECT_IDENTITY_SCENE ? projectIdentityRefs() : scene === AWAY_DEVICE_SCENE ? awayDeviceRefs() : fixture.threads)]
      if (scene === "rail" && !railRunsSent) {
        railRunsSent = true
        setTimeout(() => {
          for (const run of RAIL_RUNS) emit({ type: "thread-run", run })
        }, 1_500)
      }
      // Every catalog row is a Thread's, as the host's store places it: its id stands for the Thread its marks and name are kept on.
      return { ...fixture, threads: threads.map(withThreadId), activity: {} }
    },
    openThread: async (path: string) => ({
      // Opening a transcript keeps the placement its listing supplied.
      ref: withThreadId(
        [...keptThreads(), ...mockThreads().threads.map((ref) => (scene === "rail" ? railRef(ref) : ref))].find((ref) => ref.path === path) ??
        (path.includes("devin")
          ? {
              harness: "devin" as const,
              nativeId: "dv-1",
              path,
              cwd: "/Users/you/api",
              title: "Wire the payments retry queue",
              model: "adaptive",
              updatedAt: new Date().toISOString(),
              locked: true,
            }
          : path.includes("claude-2")
            ? {
                harness: "claude" as const,
                nativeId: "cl-2",
                path,
                cwd: "/Users/you/api",
                title: "Ship the billing webhooks",
                model: "claude-opus-5",
                updatedAt: new Date().toISOString(),
                lineage: [
                  {
                    harness: "devin" as const,
                    title: "Ship the billing webhooks",
                  },
                ],
              }
            : {
                harness: "codex" as const,
                nativeId: "cx-1",
                path,
                cwd: "/Users/you/api",
                title: "Trace the flaky webhook retry",
                model: "gpt-5.2-codex",
                updatedAt: new Date().toISOString(),
              })
      ),
      entries: [
        { type: "user", id: "u1", text: "The webhook retry is flaky under load — trace it." },
        { type: "thinking", id: "a1:0", text: "Look at the queue consumer first." },
        { type: "tool", id: "a1:1", name: "shell", status: "completed", input: "rg 'retry' src/queue", output: "src/queue/consumer.ts:42" },
        { type: "tool", id: "a1:2", name: "read", status: "completed", input: "src/queue/consumer.ts", output: "const retry = attempt + 1" },
        { type: "tool", id: "a1:3", name: "edit", status: "completed", input: "src/queue/consumer.ts", output: "updated retry cap" },
        { type: "text", id: "a1:4", text: "The retry drops the idempotency key on the second attempt. Fixing." },
        { type: "user", id: "u2", text: "Does the dead-letter queue see these?" },
        { type: "text", id: "a2:0", text: "No — they retry forever. Adding a cap of 5 with backoff." },
        { type: "user", id: "u3", text: "Ship it with a regression test please." },
        { type: "tool", id: "a3:0", name: "shell", status: "completed", input: "npm test -- retry", output: "12 passing" },
        { type: "text", id: "a3:1", text: "Capped retries with jittered backoff, test locks the idempotency key." },
      ],
    }),
    pageThread: async (path: string, before?: number, limit = 100) => {
      const bridge = window.mako
      if (!bridge) return null
      const thread = await bridge.openThread(path)
      if (!thread) return null
      const total = thread.entries.length
      const end = Math.min(total, before ?? total)
      const size = Math.min(200, Math.max(1, limit))
      const start = Math.max(0, end - size)
      return {
        ref: thread.ref,
        entries: thread.entries.slice(start, end),
        start,
        total,
        hasEarlier: start > 0,
      }
    },
    previewThread: async () => null,
    transcriptDocument: async (source, depth) => {
      const thread = source.kind === "file" ? await window.mako?.openThread(source.path) : null
      if (!thread) throw new Error("The mock desk has no running session to read")
      // The builder writes files and hashes with Node, so the mock desk shows a stand-in for its copy.
      return { title: thread.ref.title, harness: thread.ref.harness, markdown: `# ${thread.ref.title ?? "Untitled session"}\n\nThe mock desk's ${depth} copy of ${thread.entries.length} entries; a real host builds it with \`buildTranscript\`.\n` }
    },
    threadEntry: async (path: string, id: string) => {
      const thread = await window.mako?.openThread(path)
      return thread?.entries.find((entry) => entry.id === id) ?? null
    },
    // The fixture has no native files: an entry's original is the entry
    // itself, written as a JSONL line at the place its record names.
    threadOriginal: async (path: string, id: string) => {
      const thread = await window.mako?.openThread(path)
      const entry = thread?.entries.find((each) => each.id === id)
      if (!entry) return null
      const text = `${JSON.stringify(entry.type === "unread" && entry.raw !== undefined ? entry.raw : entry)}\n`
      const file = entry.record?.file ?? path.split("#")[0]!
      const rows = entry.record?.rows
      if (rows?.length)
        return { kept: false, parts: rows.map((row) => ({ kind: "row" as const, file, table: row.table, key: row.key, columns: { value: { type: "text" as const, text } } })) }
      const from = entry.record?.ranges?.[0]?.[0] ?? 0
      return { kept: false, parts: [{ kind: "range" as const, file, from, to: from + new TextEncoder().encode(text).length, text }] }
    },
    threadContexts: mockThreadContexts,
    ...mockCloudAccount(emit, (conversation) => liveSnapshots.get(conversation)?.session.title ?? acpSessions.get(conversation)?.title),
    ...scene === PROJECT_IDENTITY_SCENE && { cloudHistory: projectIdentityCloudHistory },
    ...mockSimulators(emit),
    ...mockCarriedFiles(),
    ...mockGlobalInstructions(),
    ...mockProjectVariables(),
    ...mockEnvironmentSetup(),
    ...mockCloudStart(),
    ...mockSetup(),
    ...mockGitHubToken(),
    ...mockCloudAccess(),
    ...mockApiKeys(),
    ...mockModelConnections(),
    providerConnections: async () => [],
    providerConnectionAction: async () => {
      throw new Error("Fixture providers keep no sign-in")
    },
    ...(() => {
      // The fixture keeps its logins in memory, so switching, removing,
      // adding and signing in again can be tried without a host. Each
      // provider asks for what its real sign-in does: Claude takes a code
      // when the browser can't hand back, Grok the address the browser
      // ended on, Devin always a code, and Cursor's page is opened by the
      // window. A sign-in "finishes" 20 seconds after it starts, or a moment
      // after something is pasted. The Devin account selected here no longer
      // exists, as when its folder was deleted outside Mako.
      const providers = [
        { provider: "claude", label: "Claude Code", mode: "selectable", loginCommand: "claude /login", apiKey: true, keyCheck: true, nativeLogin: true },
        { provider: "codex", label: "Codex", mode: "selectable", loginCommand: "codex login", apiKey: true, keyCheck: true, nativeLogin: true },
        { provider: "cursor", label: "Cursor", mode: "selectable", loginCommand: "cursor-agent login", nativeLogin: true },
        { provider: "grok", label: "Grok Build", mode: "selectable", loginCommand: "grok login", apiKey: true, keyCheck: true, nativeLogin: true },
        { provider: "devin", label: "Devin", mode: "selectable", loginCommand: "devin auth login", nativeLogin: true },
        {
          provider: "opencode",
          label: "OpenCode",
          mode: "observed",
          loginCommand: "opencode auth login",
          readOnlyReason: "OpenCode keeps its logins inside the database that holds its sessions, so a second OpenCode login would split your OpenCode history.",
        },
        { provider: "antigravity", label: "Antigravity", mode: "selectable", loginCommand: "agy acp --login", apiKey: true, keyCheck: true, nativeLogin: true, kinds: [
          { id: "enterprise", label: "Gemini Enterprise", action: "Sign in with Gemini Enterprise", fields: [], browser: true },
          { id: "agent-platform", label: "Agent Platform", action: "Use Agent Platform", fields: [
            { id: "project", label: "Google Cloud project ID", placeholder: "my-project" },
            { id: "location", label: "Location", value: "global" },
            { id: "credentials", label: "Service account key", placeholder: "/path/to/key.json", optional: true,
              hint: "Leave empty to use the Application Default Credentials from gcloud auth application-default login." },
          ] },
        ] },
      ] satisfies AccountProviderInfo[]
      const MOCK_KEY_NAMES = new Map([["antigravity", "Gemini API key"], ["claude", "Anthropic API key"], ["codex", "OpenAI API key"], ["grok", "xAI API key"]])
      const pasteKinds = new Map<string, NonNullable<AccountLogin["paste"]>>([["claude", "code"], ["grok", "address"], ["devin", "code"]])
      const pageUrls = new Map([
        ["claude", "https://claude.ai/oauth/authorize?code=true&client_id=fixture"],
        ["codex", "https://auth.openai.com/oauth/authorize?client_id=fixture"],
        ["cursor", "https://cursor.com/loginDeepControl?challenge=fixture"],
        ["grok", "https://auth.x.ai/oauth2/authorize?client_id=fixture"],
        ["devin", "https://app.devin.ai/auth/cli/continue?state=fixture"],
        ["antigravity", "https://accounts.google.com/o/oauth2/auth?client_id=fixture"],
      ])
      let list: HarnessAccount[] = [
        { harness: "claude", name: "default", portableIdentity: "a".repeat(64), email: "personal@example.com", dir: "~/.claude", active: true, route: "native" },
        {
          harness: "claude",
          name: "account-work",
          portableIdentity: "b".repeat(64),
          email: "work@example.com",
          plan: "team",
          dir: "~/.mako/accounts/claude/account-work",
          active: false,
          source: "mako",
          route: "managed",
          signedOut: true,
        },
        {
          harness: "claude",
          name: "account-team",
          portableIdentity: "c".repeat(64),
          email: "team@example.com",
          dir: "~/.mako/accounts/claude/account-team",
          active: false,
          source: "mako",
          route: "managed",
        },
        { harness: "codex", name: "default", portableIdentity: "d".repeat(64), email: "codex@example.com", dir: "~/.codex", active: false, route: "native" },
        {
          harness: "codex",
          name: "personal",
          email: "personal@work.dev",
          dir: "~/.mako/accounts/codex/personal",
          active: true,
          source: "mako",
          route: "managed",
        },
        { harness: "cursor", name: "default", email: "developer@example.com", dir: "~/.cursor", active: true, source: "cli" },
        { harness: "grok", name: "default", email: "developer@example.com", dir: "~/.grok/auth.json", active: true, source: "cli" },
        {
          harness: "devin",
          name: "default",
          email: "developer@example.com",
          dir: "~/.local/share/devin/credentials.toml",
          active: false,
          source: "cli",
        },
        { harness: "devin", name: "account-old", dir: "", active: true, source: "mako", missing: true },
        {
          harness: "opencode",
          name: "openai",
          providerId: "openai",
          authType: "oauth",
          email: "developer@example.com",
          accountId: "account-example",
          dir: "~/.local/share/opencode/opencode.db",
          active: true,
          source: "model-provider",
        },
        {
          harness: "opencode",
          name: "google",
          providerId: "google",
          authType: "api",
          dir: "~/.local/share/opencode/opencode.db",
          active: true,
          source: "model-provider",
        },
      ]
      const logins = new Map<string, { login: AccountLogin; finish: (result: AccountLoginResult) => void; result: Promise<AccountLoginResult> }>()
      let added = 0
      // The kind each fixture sign-in in flight was started as, for the account it adds.
      const loginKinds = new Map<string, AccountLoginKind>()
      const startLogin = async (harness: string, renew?: string, kind?: AccountLoginKind): Promise<AccountLogin> => {
        await new Promise((resolve) => setTimeout(resolve, 700))
        const id = `fixture-login-${Date.now()}`
        if (kind) loginKinds.set(id, kind)
        const login: AccountLogin = {
          id,
          harness,
          // Agent Platform loads its credentials with no page to open, signing in again too (the kind it was added as).
          ...(kind?.id ?? list.find((account) => account.harness === harness && account.name === renew)?.kind) !== "agent-platform" && { url: pageUrls.get(harness) ?? "https://example.com/fixture-sign-in" },
          // A real window would open these; the fixture leaves the browser alone.
          openPage: false,
        }
        const paste = pasteKinds.get(harness)
        if (paste) login.paste = paste
        if (harness === "devin") login.pasteOnly = true
        if (renew) login.renew = renew
        let resolve!: (result: AccountLoginResult) => void
        const result = new Promise<AccountLoginResult>((done) => { resolve = done })
        logins.set(id, { login, finish: resolve, result })
        setTimeout(() => finish(id), 20_000)
        void result.finally(() => logins.delete(id))
        return login
      }
      const finish = (id: string) => {
        const running = logins.get(id)
        if (!running) return
        const { harness, renew } = running.login
        if (renew) {
          list = list.map((account) => {
            if (account.harness !== harness || account.name !== renew) return account
            const signedIn = { ...account }
            delete signedIn.signedOut
            return signedIn
          })
          mockRenewed.add(`${harness}:${renew}`)
          mockSignedInAt.set(`${harness}:${renew}`, Date.now())
          const email = list.find((account) => account.harness === harness && account.name === renew)?.email
          running.finish(email === undefined ? { status: "renewed", name: renew } : { status: "renewed", name: renew, email })
          return
        }
        added += 1
        const name = `account-fixture${added}`
        const kind = loginKinds.get(id)
        loginKinds.delete(id)
        if (kind?.id === "agent-platform") {
          const label = `${kind.fields.project || "my-project"} · ${kind.fields.location || "global"}`
          list = [...list, { harness, name, label, plan: "Agent Platform", kind: "agent-platform", dir: `~/.mako/accounts/${harness}/${name}`, active: false, source: "mako", route: "managed" }]
          running.finish({ status: "added", name })
          return
        }
        const email = `teammate${added > 1 ? added : ""}@example.com`
        list = [...list, { harness, name, email, ...kind && { plan: "Gemini Enterprise", kind: kind.id }, dir: `~/.mako/accounts/${harness}/${name}`, active: false, source: "mako", route: "managed" }]
        running.finish({ status: "added", name, email })
      }
      fixtureAccounts = () => list
      const sessionsOn = (harness: string, name: string) => [...liveSnapshots].flatMap(([id, snapshot]) => {
        const account = snapshot.session.executionContext?.account
        return snapshot.session.harness === harness && account?.kind === "configured" && account.name === name &&
          snapshot.session.status !== "closed" && snapshot.session.connection !== "disconnected"
          ? [{ id, snapshot }]
          : []
      })
      const removalWait = (snapshot: LiveSnapshot): AccountRemovalWait | undefined =>
        snapshot.session.backgroundTasks ? "background" : snapshot.permissions.length ? "approval" : snapshot.session.status === "running" ? "turn" : undefined
      const watchRemoval = (harness: string, name: string) => {
        const timer = setInterval(() => {
          const account = list.find((entry) => entry.harness === harness && entry.name === name)
          if (!account?.removing) return clearInterval(timer)
          if (sessionsOn(harness, name).some(({ snapshot }) => removalWait(snapshot))) return
          clearInterval(timer)
          list = list.filter((entry) => entry !== account)
          emit({ type: "account-removal", harness, name, event: { status: "removed" } })
        }, 500)
      }
      return {
        accounts: async () => ({ providers, accounts: list }),
        addAccountKey: async (harness, key) => {
          const name = "key." + crypto.randomUUID()
          // Named as the host names a saved key: what its provider calls it and its last four characters.
          const label = apiKeyLabel(MOCK_KEY_NAMES.get(harness) ?? "API key", key)
          list = [...list.map(account => account.harness === harness ? { ...account, active: false } : account),
            { harness, name, label, dir: "", active: true, source: "mako", route: "managed", authType: "api" }]
        },
        // Check access as a provider answers it: a key reaches these models, one starting "bad" is refused.
        checkAccountKey: async (_harness, key) => {
          await new Promise((resolve) => setTimeout(resolve, 400))
          if (key.trim().startsWith("bad")) throw new Error("The endpoint refused this key. Check the key and its permissions.")
          return { models: [{ id: "fixture-large", name: "Fixture Large" }, { id: "fixture-fast", name: "Fixture Fast" }, { id: "fixture-mini" }], truncated: false }
        },
        captureAccount: async () => {},
        selectAccount: async (harness: string, name: string | null) => {
          await new Promise((resolve) => setTimeout(resolve, 250))
          accountSwitchedAt.set(harness, Date.now())
          list = list
            .filter((account) => account.harness !== harness || !account.missing)
            .map((account) => account.harness === harness ? { ...account, active: account.name === (name ?? "default") } : account)
        },
        accountRemovalPlan: async (harness: string, name: string): Promise<AccountRemovalPlan> => ({
          sessions: sessionsOn(harness, name).map(({ id, snapshot }) => {
            const entry: AccountRemovalSession = { conversation: id, title: snapshot.session.title || "Untitled conversation" }
            const waitingFor = removalWait(snapshot)
            if (waitingFor) entry.waitingFor = waitingFor
            return entry
          }),
          runs: 0,
          elsewhere: false,
        }),
        // As the host does: idle sessions let go at once, busy ones keep the
        // account until their work ends, and the last one finishes the removal.
        removeAccount: async (harness: string, name: string): Promise<AccountRemovalOutcome> => {
          if (sessionsOn(harness, name).some(({ snapshot }) => removalWait(snapshot))) {
            list = list.map((account) => account.harness === harness && account.name === name ? { ...account, removing: true } : account)
            watchRemoval(harness, name)
            return { status: "pending" }
          }
          list = list.filter((account) => account.harness !== harness || account.name !== name)
          return { status: "removed" }
        },
        keepAccount: async (harness: string, name: string) => {
          const pending = list.some((account) => account.harness === harness && account.name === name && account.removing)
          if (pending) list = list.map((account) => {
            if (account.harness !== harness || account.name !== name) return account
            const kept = { ...account }
            delete kept.removing
            return kept
          })
          return pending
        },
        startAccountLogin: (harness: string, renew?: string) => startLogin(harness, renew),
        startAccountKindLogin: (harness: string, kind: AccountLoginKind) => startLogin(harness, undefined, kind),
        waitAccountLogin: async (id: string) => {
          const running = logins.get(id)
          if (!running) throw new Error("This sign-in already ended.")
          return running.result
        },
        submitAccountLoginCode: async (id: string) => {
          await new Promise((resolve) => setTimeout(resolve, 600))
          finish(id)
        },
        cancelAccountLogin: async (id: string) => {
          logins.get(id)?.finish({ status: "cancelled" })
        },
      }
    })(),
    ...(() => {
    // Devin's daily window resets shortly after load, and a spent reset
    // empties the personal Codex account, so both are visible here.
    const loadedAt = Date.now()
    let personalReset = false
    return {
    useResetCredit: async (harness: string, name: string): Promise<ResetCreditOutcome> => {
      await new Promise((resolve) => setTimeout(resolve, 600))
      if (harness === "claude" && name === "default") return "busy"
      if (harness !== "codex" || name !== "personal") return "no-credit"
      personalReset = true
      return "reset"
    },
    accountUsagePlaces: async () => mockAccountUsage(Date.now(), params.has("usage-report")),
    // A Mac in use whose banners show: asks stay here.
    noticeRoute: async () => ({ to: "mac" as const, why: "touched" as const, idleSeconds: 4, banners: { authorization: "authorized" as const, alert: "enabled" as const, alertStyle: "banner" as const, focus: "off" as const } }),
    ...mockCloudMachine(emit),
    accountCooldowns: async (harness: string, name: string) => mockCooldowns.get(`${harness}:${name}`) ?? [],
    usageShown: async () => undefined,
    threadWatched: async () => undefined,
    accountUsage: async (harness: string, name: string): Promise<AccountUsage> => {
      // Each provider answers at its own pace; Grok starts a process to ask.
      await new Promise((resolve) => setTimeout(resolve, harness === "grok" ? 1_400 : 350))
      const hour = 3_600_000
      const day = 24 * hour
      const now = Date.now()
      if (params.has("usage-report") && harness === "claude" && name === "account-team") return { status: "missing-credentials" }
      const devinReset = loadedAt + 25_000
      const fixtures = new Map(Object.entries({
        "claude:default": {
          status: "ok",
          plan: "max",
          windows: [
            { usedPercent: 42, windowMinutes: 300, resetsAt: now + 2 * hour + 13 * 60_000 },
            { usedPercent: 18, windowMinutes: 10_080, resetsAt: now + 3 * day },
            { usedPercent: 81, windowMinutes: 10_080, resetsAt: now + 3 * day, scope: "Opus" },
          ],
          balances: [{ label: "Extra usage", remaining: 37.6, total: 50, unit: "usd" }],
          // Claude's kinds: a 5-hour reset it takes only at a limit, a model's own, and a weekly one.
          resetCredits: {
            available: 4,
            expiresAt: loadedAt + 9 * day,
            options: [
              { id: "session-gift", kind: "session", label: "5-hour reset", description: "Refills the 5-hour limit.", available: 2, expiresAt: loadedAt + 9 * day, atLimitOnly: true },
              { id: "launch-opus", kind: "model", scope: "Opus", label: "Opus reset", description: "Refills the Opus limit and gives back what it used of the week. It doesn't reset the whole week.", available: 1, expiresAt: loadedAt + 80 * day },
              { id: "weekly-gift", kind: "weekly", label: "Weekly reset", description: "Refills the weekly limit.", available: 1, expiresAt: null },
            ],
          },
        },
        "claude:account-team": {
          status: "ok",
          plan: "enterprise",
          windows: [
            { usedPercent: 12, windowMinutes: 300, resetsAt: now + 3 * hour + 40 * 60_000 },
            { usedPercent: 44, windowMinutes: 10_080, resetsAt: now + 2 * day },
          ],
        },
        "claude:account-work": mockRenewed.has("claude:account-work")
          ? {
              status: "ok",
              plan: "team",
              windows: [
                { usedPercent: 6, windowMinutes: 300, resetsAt: now + 4 * hour },
                { usedPercent: 31, windowMinutes: 10_080, resetsAt: now + 5 * day },
              ],
            }
          : { status: "missing-credentials" },
        "codex:default": {
          status: "ok",
          plan: "pro",
          windows: [{ usedPercent: 23, windowMinutes: 10_080, resetsAt: now + 4 * day }],
          balances: [{ label: "Credits", remaining: 62_494, unit: "credits", prepaid: true }],
        },
        "codex:personal": personalReset
          ? {
              status: "ok",
              plan: "plus",
              windows: [
                { usedPercent: 0, windowMinutes: 300, resetsAt: now + 5 * hour },
                { usedPercent: 0, windowMinutes: 10_080, resetsAt: now + 7 * day },
              ],
              resetCredits: { available: 1, expiresAt: loadedAt + 22 * day },
            }
          : {
              status: "ok",
              plan: "plus",
              windows: [
                { usedPercent: 34, windowMinutes: 300, resetsAt: loadedAt + 48 * 60_000 },
                { usedPercent: 92, windowMinutes: 10_080, resetsAt: loadedAt + 1.5 * day },
              ],
              resetCredits: {
                available: 2,
                expiresAt: loadedAt + 22 * day,
                options: [{ id: "RateLimitResetCredit_mock", kind: "full", label: "Full reset", description: "Thanks for using Codex! You've been granted one free rate limit reset.", available: 2, expiresAt: loadedAt + 22 * day }],
              },
            },
        "cursor:default": {
          status: "ok",
          plan: "Team",
          windows: [{ usedPercent: 37, windowMinutes: 43_200, resetsAt: now + 25 * day }],
          balances: [
            { label: "On-demand", remaining: 20, total: 20, unit: "usd" },
            { label: "Promotional credit", remaining: 3_730.31, total: 5_000, unit: "usd" },
          ],
        },
        "grok:default": {
          status: "ok",
          plan: "X Premium+",
          windows: [{ usedPercent: 2, windowMinutes: 10_080, resetsAt: now + 2 * day }],
        },
        "devin:default": {
          status: "ok",
          plan: "Teams",
          windows: [
            now < devinReset
              ? { usedPercent: 97, windowMinutes: 1_440, resetsAt: devinReset }
              : { usedPercent: 0, windowMinutes: 1_440, resetsAt: devinReset + day },
            { usedPercent: 18, windowMinutes: 10_080, resetsAt: loadedAt + 3 * day },
          ],
          balances: [{ label: "Extra usage", remaining: 39.5, unit: "usd" }],
        },
        "opencode:openai": {
          status: "ok",
          plan: "plus",
          windows: [
            { usedPercent: 28, windowMinutes: 300, resetsAt: now + 40 * 60_000 },
            { usedPercent: 61, windowMinutes: 10_080, resetsAt: now + 3 * day },
          ],
        },
        "opencode:google": { status: "unavailable", detail: "API keys have no plan limits" },
      } satisfies Record<string, AccountUsage>))
      return fixtures.get(`${harness}:${name}`) ?? { status: "unavailable" }
    },
    }
    })(),
    harnessProfiles: async () => profiles(),
    harnessAvailability: async () => ({
      codex: true,
      claude: true,
      cursor: true,
      grok: true,
      devin: true,
      opencode: true,
      antigravity: !removedDownload,
    }),
    // One harness at each version standing: Codex below its oldest, OpenCode
    // between oldest and tested, Devin at tested and Grok newer than tested.
    harnessUpdates: async () => mockRuntimeReadings(),
    removeHarnessDownload: async () => {
      removedDownload = true
      return mockRuntimeReadings().antigravity!
    },
    reinstallHarnessDownload: async () => {
      removedDownload = false
      return { ...mockRuntimeReadings().antigravity!, result: { at: Date.now(), outcome: "installed" as const } }
    },
    runHarnessInstall: async (provider: string) => ({ binary: `/Users/you/.local/bin/${provider}`, installed: "1.0.0", channel: "self" as const, checkedAt: Date.now(), result: { at: Date.now(), outcome: "installed" as const, to: "1.0.0" } }),
    // An update goes to the tested version, so the reading comes back at it.
    runHarnessUpdate: async (provider: string) => {
      await new Promise((resolve) => setTimeout(resolve, 1_200))
      return {
        provider,
        binary: `/Users/you/.nvm/versions/node/v24.19.0/bin/${provider}`,
        installed: "0.159.3",
        latest: "0.159.3",
        channel: "npm",
        checkedAt: Date.now(),
        latestCheckedAt: Date.now(),
        result: { at: Date.now() - 1_200, outcome: "updated", from: "0.140.0", to: "0.159.3" },
        versions: { oldest: "0.146.0", tested: "0.159.3", standing: "tested" },
      }
    },
    daemonStatus: async () => ({
      pid: 4242,
      startedAt: Date.now() - 7_200_000,
      sessions: 414,
    }),
    daemonLogin: async () => false,
    setDaemonLogin: async () => {},
    followThread: async () => {},
    unfollowThread: async () => {},
    harnessDescriptors: async () => fixtureHarnesses.map((entry) => ({ ...entry, ...MOCK_MODES.get(entry.provider) })),
    resolveContinuation: async (path: string) => {
      const snapshot = await window.mako!.liveAttach(path)
      if (snapshot) return { transport: "attached", provider: snapshot.session.harness, conversationId: snapshot.session.id, snapshot }
      const plan = await window.mako!.continuationPlan(path)
      return plan.transport === "attached" ? { transport: "unavailable", reason: "Mock owner unavailable" } : plan
    },
    resolveOwner: async (path: string) => {
      const snapshot = await window.mako!.liveAttach(path)
      return snapshot ? { transport: "attached", provider: snapshot.session.harness, conversationId: snapshot.session.id, snapshot } : null
    },
    restorePlan: async (path: string): Promise<RestorePlan> => {
      const ref = keptThreads().find((thread) => thread.path === path)
      if (!ref || ref.copyOnly) return { kind: "none" }
      return { kind: "native" }
    },
    unreadRecords: async () => unreadReport(),
    storeFormats: async (): Promise<StoreFormats> => ownStores,
    streamOriginal: async (frame: RecordRef): Promise<EntryOriginal> => {
      const from = frame.ranges?.[0]?.[0] ?? 0
      const text = `${JSON.stringify({ at: "2026-10-17T09:31:02.481Z", message: { jsonrpc: "2.0", method: "_x.ai/session/checkpoint", params: { sessionId: "7f1e", checkpoint: { turn: 4, files: 2 } } } })}\n`
      return { kept: false, parts: [], stream: [{ kind: "range", file: `/Users/you/.mako/records/streams/${(frame.file ?? "").split(":")[1] ?? ""}`, from, to: from + new TextEncoder().encode(text).length, text }] }
    },
    continuationPlan: async (path: string) => {
      const thread = await window.mako?.openThread(path)
      if (!thread)
        return { transport: "refused", reason: "Missing mock native thread" }
      return planContinuation(thread.ref, {
        live: { available: true, canResume: true },
        nativeInstalled: true,
        running: false,
        external: null,
      })
    },
    rememberThreadMode: async (path: string, modeId: string) => {
      const thread = await window.mako?.openThread(path)
      return thread ? { ...thread.ref, accessMode: modeId } : null
    },
    liveStart: async (
      harness: string,
      cwd: string,
      options: LiveStartOptions
    ) => {
      if (slowStart) {
        // As a cloud Thread's start reads: its project coming up, then its harness starting.
        emit({ type: "cloud-start-step", conversationId: options.conversationId, step: "preparing", project: "mako" })
        await new Promise((resolve) => setTimeout(resolve, 20_000))
        emit({ type: "cloud-start-step", conversationId: options.conversationId, step: "starting", project: "mako" })
        await new Promise((resolve) => setTimeout(resolve, 6_000))
      }
      const session: LiveSessionState = {
        id: options.conversationId,
        nativeId: `mock-${harness}-${++acpCount}`,
        harness,
        title: options.title,
        cwd,
        status: "ready",
        connection: "connected",
        modes: MOCK_MODES.get(harness)?.modes ?? [],
        currentMode: options.modeId ?? MOCK_MODES.get(harness)?.defaultMode ?? null,
        configOptions: [],
        // The host reports the tuning it started with until the provider says otherwise.
        settings: options.tuning,
        executionContext: accountContext(harness),
      }
      acpSessions.set(session.id, session)
      const base = options.threadPath
        ? ((await window.mako?.pageThread(options.threadPath)) ?? null)
        : null
      if (setupScene && options.initialRequest?.text === ENVIRONMENT_SETUP_PROMPT) {
        const thread = ThreadIdSchema.parse(crypto.randomUUID())
        if (options.worktree) {
          setupWorktree = {
            path: `${SETUP_WORKTREE_ROOT}/mako-set-up`,
            thread,
            repoRoot: cwd,
            project: cwd,
            branch: "mako/set-up",
            base: "4f1c2e9",
            createdAt: Date.now(),
          }
        }
        if (options.purpose) {
          purposes.push({ thread, kind: options.purpose, project: cwd, createdAt: Date.now() })
          emit({ type: "thread-purposes", purposes: [...purposes] })
        }
        const working: LiveSessionState = { ...session, cwd: setupWorktree?.path ?? cwd, status: "running" }
        acpSessions.set(session.id, working)
        const snapshot: LiveSnapshot = {
          session: working,
          revision: 0,
          createdAt: Date.now(),
          threadId: thread,
          threadPath: options.threadPath,
          base,
          permissions: [],
          requests: [{ ...options.initialRequest, status: "dispatching" }],
          blocks: [{ type: "user", requestId: options.initialRequest.id, text: options.initialRequest.text }],
        }
        liveSnapshots.set(session.id, snapshot)
        beginSetup(session.id, options.title ?? "Set up", harness, working.cwd)
        return snapshot
      }
      // A `+` draft's Session starts in the Thread its placement named: a new one beside a plain Thread, or the Apex.
      const placed = options.session ? sessionThreads.get(options.session) : undefined
      const thread = placed ?? ThreadIdSchema.parse(crypto.randomUUID())
      if (placed && options.session) {
        const group = apexGroups.get(placed)
        if (group) {
          const started: ThreadGroup = { ...group, sessions: group.sessions.map((member) => (member.id === options.session ? { ...member, started: true } : member)) }
          apexGroups.set(placed, started)
          emit({ type: "thread-group", change: { thread: placed, group: started } })
        }
      }
      if (making && options.worktree && !options.resume && !options.session) {
        const made = await makeWorktree(options.conversationId, cwd, thread, options.title ?? options.initialRequest?.text, options.worktreeStart)
        if (made) session.cwd = made.path
      }
      const request: LiveRequest | undefined = options.initialRequest
        ? { ...options.initialRequest, attachments: keptLikeTheHost(options.initialRequest.attachments), status: "completed" }
        : undefined
      const reply = request ? mockReply(session, request, options.tuning) : null
      const snapshot: LiveSnapshot = {
        session: reply?.permission ? { ...session, status: "running" } : session,
        revision: 0,
        createdAt: Date.now(),
        // The host files every session under a Thread; the mock stamps one so a new Thread can open beside it.
        threadId: thread,
        sessionId: options.session ?? SessionIdSchema.parse(crypto.randomUUID()),
        threadPath: options.threadPath,
        base,
        permissions: reply?.permission ? [reply.permission, ...reply.alsoAsked ?? []] : [],
        requests: request ? [request] : [],
        blocks: request && reply ? reduceLiveUpdates([], withHarness(session.harness, framed(session.id, session.harness, reply.updates))) : [],
      }
      // Started on another device (`LiveStartOptions.device`): in its checkout there, named as that device's, as the
      // host's start on a device answers. What was asked is kept for a check to read (`__mockDeviceStarts`).
      if (options.device) {
        const listed = await window.mako?.cloudDevices().catch(() => undefined)
        const device = listed?.devices.find((each) => each.id === options.device)
        if (!device) throw new Error("That device isn't on your account.")
        mockDeviceStarts.push({ device: device.id, harness, cwd, worktree: options.worktree === true, cloud: options.cloud !== undefined, tuning: options.tuning, ...(options.account && { account: options.account }) })
        const folder = !options.listedProject && device.kind === "runtime" ? `/home/ada/projects/${cwd.split("/").filter(Boolean).at(-1) ?? "project"}` : cwd
        const there: LiveSnapshot = { ...snapshot, session: { ...snapshot.session, cwd: folder }, elsewhere: device.name, elsewhereKind: device.kind }
        acpSessions.set(session.id, there.session)
        liveSnapshots.set(session.id, there)
        return presented(there)
      }
      acpSessions.set(session.id, snapshot.session)
      liveSnapshots.set(session.id, snapshot)
      return options.review ? startLiveReview(session.id, options.review) : presented(snapshot)
    },
    liveCapture: async (id: string, path: string) => {
      const existing = [...liveSnapshots.values()].find(
        (snapshot) => snapshot.threadPath === path
      )
      if (existing) return existing
      const base = await window.mako?.pageThread(path)
      if (!base) throw new Error("Missing mock source")
      const snapshot: LiveSnapshot = {
        session: {
          id,
          harness: base.ref.harness,
          cwd: base.ref.cwd ?? "",
          title: base.ref.title,
          status: "ready",
          connection: "disconnected",
          modes: [],
          currentMode: null,
          configOptions: [],
        },
        revision: 0,
        createdAt: Date.now(),
        base,
        threadPath: path,
        blocks: [],
        requests: [],
        permissions: [],
      }
      liveSnapshots.set(id, snapshot)
      return snapshot
    },
    nativeReceipt: async (id: string) =>
      nativeRequests.find((request) => request.input.id === id) ?? null,
    nativeDismiss: async (id: string) => {
      const request = nativeRequests.find((request) => request.input.id === id)
      if (request) request.status = "dismissed"
    },
    nativeEditQueued: async () => [],
    nativeRequests: async () => nativeRequests,
    nativeSubmit: async (input: NativeRequestInput) => {
      const thread = await window.mako?.openThread(input.path)
      if (!thread) throw new Error("Missing mock native thread")
      const request: NativeRequest = {
        input,
        ref: thread.ref,
        status: "completed",
      }
      nativeRequests.push(request)
      return request
    },
    liveMergeFork: async (id: string, mergeId: string) => {
      const source = liveSnapshots.get(id)
      const parent = source?.control?.ancestry
        ? liveSnapshots.get(source.control.ancestry.parentId)
        : undefined
      if (!parent) throw new Error("Missing mock parent")
      const control = parent.control ?? {
        merges: [],
        activeBindingId: parent.session.id,
        bindings: [],
        transfers: [],
      }
      const next: LiveSnapshot = {
        ...parent,
        revision: parent.revision + 1,
        control: {
          ...control,
          merges: [
            ...control.merges,
            {
              id: mergeId,
              sourceId: id,
              sourceRevision: source?.revision ?? 0,
              status: "pending",
              manifest: {
                file: "/mock/fork.md",
                digest: "fixture",
                sourceRevision: source?.revision ?? 0,
                fromBlock: 0,
                toBlock: source?.blocks.length ?? 0,
                includesBase: false,
                losses: [],
              },
            },
          ],
        },
      }
      liveSnapshots.set(parent.session.id, next)
      return next
    },
    liveAction: async () => {
      throw new Error("Provider controls require the real host")
    },
    liveAcknowledgeAction: async () => {
      throw new Error("Provider controls require the real host")
    },
    // `?app=rewind`: a turn another Thread and the person worked alongside, its files' writers from the journal.
    liveRewindPreview: async (id: string, requestId: string) => {
      const live = liveSnapshots.get(id)
      const request = live?.requests.find((item) => item.id === requestId)
      const after = request?.snapshots?.after
      if (!live || after?.kind !== "ready") throw new Error("Workspace rewind requires the real host")
      if (checkpointScene === "gone") throw new Error(REWIND_POINT_GONE)
      return mockRewindPreview(after.snapshot, live.threadId ?? "", (thread, title) => {
        titles.set(thread, { thread, title, source: "user" })
        emit({ type: "thread-titles", titles: [{ thread, title, source: "user" }] })
      })
    },
    liveRewind: async () => {
      throw new Error("Workspace rewind requires the real host")
    },
    liveRecoverRewinds: async () => [],
    liveFork: async (id: string, input: ForkInput) => {
      const parent = liveSnapshots.get(id)
      if (!parent) throw new Error("Missing mock source")
      // The person's move of a Session mid-turn is queued, as the host queues it (`WorkspaceMoves.choose`): the
      // conversation comes back as it stands, and its card above the composer cancels the move.
      if (input.worktree && input.move && parent.session.status === "running") {
        if (!workspaceMoves.requests.some((request) => request.conversationId === id)) {
          workspaceMoves = { ...workspaceMoves, requests: [...workspaceMoves.requests, { id: crypto.randomUUID(), conversationId: id, harness: parent.session.harness, ...parent.session.title && { title: parent.session.title }, project: parent.session.cwd, changed: 2, state: "allowed", chosen: true }] }
          emit({ type: "workspace-moves", moves: workspaceMoves })
        }
        return parent
      }
      // A fork is a Thread of its own in its parent's place, its header naming the parent (`threadOrigin`).
      const forked = ThreadIdSchema.parse(crypto.randomUUID())
      if (parent.threadId && !input.move) origins.set(forked, { thread: forked, why: "fork", from: ThreadIdSchema.parse(parent.threadId) })
      const fork: LiveSnapshot = {
        ...parent,
        ...(!input.move && { threadId: forked, sessionId: SessionIdSchema.parse(crypto.randomUUID()) }),
        session: {
          ...parent.session,
          id: input.id,
          title: input.move ? parent.session.title : "Fork",
          harness: input.provider,
          connection: "disconnected",
        },
        control: {
          merges: [],
          ancestry: {
            kind: "fork",
            parentId: id,
            sourceRevision: parent.revision,
            point: JSON.stringify(input.point),
          },
          activeBindingId: input.id,
          bindings: [],
          transfers: [],
        },
        revision: 0,
        threadPath: undefined,
        requests: [],
      }
      liveSnapshots.set(input.id, fork)
      return fork
    },
    liveTransfer: async (id: string, input: TransferInput) => {
      const snapshot = liveSnapshots.get(id)
      if (!snapshot) throw new Error("Missing mock session")
      const control = snapshot.control ?? {
        activeBindingId: id,
        bindings: [
          {
            id,
            provider: snapshot.session.harness,
            coveredBlocks: snapshot.blocks.length,
            includesBase: true,
          },
        ],
        transfers: [],
      }
      if (control.transfers.some((transfer) => transfer.input.id === input.id))
        return snapshot
      const bindingId = crypto.randomUUID()
      // The transcript the new session reads, as the host's builder writes one: what the transcript's "Continued from" line opens.
      const asked = snapshot.blocks.filter((block) => block.type === "user" && !block.steeringFor)
      const file = `/mock/transcripts/${input.id}/transcript.md`
      STAGED_TEXT.set(file, [
        `# The conversation so far, from ${snapshot.session.harness}`,
        "",
        `${asked.length} turn${asked.length === 1 ? "" : "s"}, newest first after this index. Search this folder with rg, or call thread_search.`,
        "",
        "## Index",
        ...asked.map((block, index) => `${index + 1}. ${block.type === "user" ? block.text.split("\n")[0] : ""}`),
      ].join("\n"))
      const manifest = {
        file,
        digest: "fixture",
        sourceRevision: snapshot.revision,
        fromBlock: 0,
        toBlock: snapshot.blocks.length,
        includesBase: true,
        losses: [],
        turns: asked.length,
        from: [snapshot.session.harness],
      }
      const next: LiveSnapshot = {
        ...snapshot,
        revision: snapshot.revision + 1,
        session: {
          ...snapshot.session,
          harness: input.provider,
          connection: "connected",
          status: "ready",
          currentMode: input.modeId ?? null,
          modes: input.modeId
            ? [{ id: input.modeId, name: input.modeId }]
            : [],
          settings: input.tuning,
        },
        requests: [
          ...snapshot.requests,
          {
            id: input.id,
            text: input.text,
            attachments: input.attachments,
            status: "completed",
            context: [manifest],
          },
        ],
        control: {
          merges: [],
          ...control,
          activeBindingId: bindingId,
          bindings: [
            ...control.bindings,
            {
              id: bindingId,
              provider: input.provider,
              coveredBlocks: snapshot.blocks.length,
              includesBase: true,
              tuning: input.tuning,
              modeId: input.modeId,
            },
          ],
          transfers: [
            ...control.transfers,
            {
              input,
              createdAt: Date.now(),
              state: {
                kind: "accepted",
                bindingId,
                manifest,
              },
            },
          ],
        },
        blocks: [
          ...snapshot.blocks,
          {
            type: "user",
            provider: input.provider,
            requestId: input.id,
            text: input.text,
          },
          {
            type: "text",
            text: `Finished with ${input.provider}: ${input.text}`,
          },
        ],
      }
      liveSnapshots.set(id, next)
      return next
    },
    liveEditQueued: async (id, input) => {
      const snapshot = liveSnapshots.get(id)
      if (!snapshot) throw new Error("Missing mock session")
      const next: LiveSnapshot = {
        ...snapshot,
        revision: snapshot.revision + 1,
        requests: snapshot.requests.map((request) => {
          if (request.id !== input.requestId) return request
          if (request.status !== "queued" && request.status !== "held")
            throw new Error("This message has already started")
          if (request.text !== input.expectedText && !(input.change.kind === "edit" && input.change.text === request.text))
            throw new Error("This queued message changed. Review its latest text before editing.")
          switch (input.change.kind) {
            case "edit":
              return { ...request, status: request.signIn ? "held" : "queued", editing: undefined, text: input.change.text, attachments: input.change.attachments ?? request.attachments }
            case "pause":
              return { ...request, status: "held", wake: undefined, editing: true }
            case "resume":
              return { ...request, status: request.signIn ? "held" : "queued", wake: undefined, editing: undefined }
            case "remove":
              return { ...request, status: "canceled", signIn: undefined }
            case "at":
              return request.retry ? { ...request, retry: { ...request.retry, at: Math.max(input.change.at, request.retry.until ?? 0) } } : request.wake ? { ...request, wake: { ...request.wake, at: input.change.at } } : request
          }
        }),
      }
      liveSnapshots.set(id, next)
      return next
    },
    // As the host does: a failed message's words, held until the time asked for.
    liveContinueWithHistory: async (id: string) => liveSnapshots.get(id) ?? null,
    liveHoldUntil: async (id, requestId, input) => {
      const snapshot = liveSnapshots.get(id)
      const failed = snapshot?.requests.find((request) => request.id === input.after && request.status === "failed")
      if (!snapshot || !failed) throw new Error("That message is no longer waiting to be sent again.")
      const held: LiveRequest = { id: requestId, text: failed.text, attachments: failed.attachments, displayText: failed.displayText, status: "held", wake: { at: input.at, after: failed.id } }
      emitRequests(id, { ...snapshot, revision: snapshot.revision + 1, requests: [...snapshot.requests, held] })
      return held
    },
    liveClearQueue: async (id: string) => {
      const snapshot = liveSnapshots.get(id)
      if (!snapshot) throw new Error("Missing mock session")
      return snapshot
    },
    // As the host does: the folder made again or chosen, what waited for it goes. The project chosen must be where it moved.
    liveFolderRemake: async (id: string) => {
      await new Promise((resolve) => setTimeout(resolve, 700))
      return releaseMockFolder(id, "on its branch mako/retry-billing-webhooks. Its files are that commit's: installed packages and build output went with the folder, so install again before you build or test.")
    },
    liveFolderChoose: async (id: string, folder: string) => {
      const hold = liveSnapshots.get(id)?.requests.find((request) => request.folder)?.folder
      if (hold?.gone.kind === "moved" && hold.gone.project && folder !== MOCK_MOVED_PROJECT)
        return { kind: "failed" as const, why: `${folder} doesn't hold this Thread's branch mako/retry-billing-webhooks, so it isn't the project the worktree was made from. Choose the folder ${hold.gone.project} moved to.` }
      await new Promise((resolve) => setTimeout(resolve, 500))
      return releaseMockFolder(id)
    },
    liveSignInReadiness: async (id: string) => {
      await new Promise((resolve) => setTimeout(resolve, 150))
      return signInReadiness(id)
    },
    liveSignInResume: async (id: string, anyway: boolean) => {
      const snapshot = liveSnapshots.get(id)
      const hold = signInPauses.get(id)
      if (!snapshot || !hold) return "resumed"
      if (!anyway && signInReadiness(id) !== "ready") return "signed-out"
      signInPauses.delete(id)
      await new Promise((resolve) => setTimeout(resolve, 900))
      const cut = snapshot.requests.find((request) => request.signIn && request.status === "interrupted")
      const updates: LiveUpdate[] = []
      const continuation: LiveRequest[] = []
      if (cut) {
        const request: LiveRequest = {
          id: crypto.randomUUID(), text: continueTurnPrompt("signed-out", "mako"), attachments: [], status: "completed",
          continues: { requestId: cut.id, reason: "signed-out", auto: true },
        }
        continuation.push(request)
        updates.push({ kind: "user", requestId: request.id, text: request.text },
          { kind: "text", text: "Picking up where I stopped: the sync worker now uses the shared retry policy, and its tests pass." })
      }
      const released = snapshot.requests.map((request): LiveRequest => {
        if (!request.signIn) return request
        const rest = { ...request }
        delete rest.signIn
        if (request.status !== "held") return rest
        updates.push(...mockReply(snapshot.session, request, snapshot.session.settings).updates)
        return { ...rest, status: "completed" }
      })
      const first = snapshot.requests.findIndex((request) => request.status === "held" && request.signIn)
      const requests = first === -1 ? [...released, ...continuation] : [...released.slice(0, first), ...continuation, ...released.slice(first)]
      const next: LiveSnapshot = {
        ...snapshot,
        session: { ...snapshot.session, status: "ready", error: undefined },
        revision: snapshot.revision + 1,
        requests,
        blocks: reduceLiveUpdates(snapshot.blocks, withHarness(snapshot.session.harness, updates)),
      }
      emitRequests(id, next, updates)
      return "resumed"
    },
    liveEarlier: async (id: string) => {
      const snapshot = liveSnapshots.get(id)
      if (!snapshot) throw new Error("Missing mock session")
      return snapshot
    },
    liveBind: async (id: string, path: string) => {
      const snapshot = liveSnapshots.get(id)
      if (!snapshot) throw new Error("Missing mock session")
      return { ...snapshot, threadPath: path }
    },
    liveFilesFolders: async (_id: string, paths: string[], options?: FileFoldersOptions) => mockFileIndex().folders(paths, options),
    liveFilesFind: async (_id: string, query: string, limit?: number) => mockFileIndex().find(query, limit),
    liveFilesGrep: async (_id: string, query: string) => mockGrep(query),
    readLiveFile: async (_id: string, path: string) => {
      awayRepair?.read()
      return awayFile(path) ?? {
        path,
        contents: "Mock file",
        size: 9,
        binary: false,
        truncated: false,
      }
    },
    liveAttach: async () => null,
    remoteFin: async (parent: string, thread: string) => {
      const fin = parent === APEX_CONVERSATION && remoteApex && apexSummaries().find((summary) => summary.threadId === thread && summary.parent)
      return fin ? { ...fin, elsewhere: "Studio Mac", elsewhereKind: "desktop" } : null
    },
    liveSnapshot: async (id: string) => liveSnapshots.get(id) ?? null,
    // `?prompt-suggestion`: the host's answer to a window asking for a turn's next prompt, said in a batch as it is.
    liveSuggest: async (id: string) => {
      const snapshot = liveSnapshots.get(id)
      const after = snapshot && new URLSearchParams(window.location.search).has("prompt-suggestion") ? suggestionTurn(snapshot) : undefined
      if (!snapshot || !after) return null
      const suggestion: PromptSuggestion = { text: MOCK_PROMPT_SUGGESTION, after, by: "utility" }
      const next = { ...snapshot, revision: snapshot.revision + 1, suggestion }
      liveSnapshots.set(id, next)
      emit({ type: "live-batch", batch: { id, revision: next.revision, updates: [], suggestion } })
      return suggestion
    },
    liveContextBreakdown: async (id: string) => {
      const session = liveSnapshots.get(id)?.session
      return session?.harness === "claude" && session.usage?.used && session.usage.size
        ? mockClaudeBreakdown(session.usage.used, session.usage.size)
        : null
    },
    modelTrace: async (target, turn) => mockModelTrace("live" in target ? liveSnapshots.get(target.live)?.session.harness : undefined, turn.words ?? ""),
    liveRead: async (id: string, input: LiveHistoryRead) => {
      const snapshot = await window.mako!.liveSnapshot(id)
      const value = longRead && id === LONG_CONVERSATION ? longRead(input)
        : snapshot && streamsScene ? presentedRead(snapshot, input) : snapshot
      const data = JSON.stringify(value)
      return { record: "00000000-0000-4000-8000-000000000001", offset: 0, data, total: data.length, next: null }
    },
    liveContinue: async (id, _bindingId, requestId, text, attachments, tuning) => {
      await window.mako!.livePrompt(id, requestId, text, attachments, tuning)
      const snapshot = await window.mako!.liveSnapshot(id)
      if (!snapshot) throw new Error("Mock session is closed")
      return snapshot
    },
    preparePromptFiles: async (_id, files) => files,
    cancelPromptFiles: async () => undefined,
    livePrompt: async (
      id: string,
      requestId: string,
      text: string,
      attachments = [],
      tuning?: SessionSettings
    ) => {
      let snapshot = liveSnapshots.get(id)
      if (!snapshot) throw new Error("Mock session is closed")
      if (setupScene && text === ENVIRONMENT_SETUP_PROMPT) {
        const asked: LiveRequest = { id: requestId, text, attachments, status: "dispatching" }
        const session: LiveSessionState = { ...snapshot.session, status: "running" }
        liveSnapshots.set(id, { ...snapshot, session, requests: [...snapshot.requests, asked] })
        pushLive(id, [{ kind: "user", requestId, text }])
        beginSetup(id, snapshot.session.title ?? "Set up", snapshot.session.harness, session.cwd)
        return asked
      }
      // As the host does: the account follows the global selection on the
      // next message, waits while background work holds the old process,
      // and nothing sends when the agent reports someone else.
      const launched = snapshot.session.executionContext?.account
      const selected = accountContext(snapshot.session.harness)
      if (launched?.kind === "configured" && selected?.account.kind === "configured" && launched.name !== selected.account.name) {
        if (snapshot.session.backgroundTasks) {
          const waiting: LiveRequest = { id: requestId, text, attachments, status: "queued", accountSwitch: { reason: "selection", waitingFor: "background" } }
          const next = { ...snapshot, revision: snapshot.revision + 1, requests: [...snapshot.requests, waiting] }
          liveSnapshots.set(id, next)
          emit({ type: "live-batch", batch: { id, revision: next.revision, updates: [], session: snapshot.session, requests: next.requests } })
          return waiting
        }
        snapshot = { ...snapshot, session: { ...snapshot.session, executionContext: selected } }
      }
      const confirmation = snapshot.session.executionContext?.confirmation
      if (confirmation?.kind === "differs") {
        const refused: LiveRequest = {
          id: requestId, text, attachments, status: "failed", failure: "wrong-account",
          nativeDelivery: { attemptId: crypto.randomUUID(), bindingId: id, ownerEpoch: "fixture", evidence: { kind: "not-accepted", source: "preflight", reason: "signed in as someone else" } },
          error: `This agent is signed in as ${confirmation.principal}, not ${confirmation.expected}, the account this session started with. Nothing was sent. Sign ${confirmation.expected} in again in Settings › Accounts, or choose the account it is signed in as.`,
        }
        const next = { ...snapshot, revision: snapshot.revision + 1, requests: [...snapshot.requests, refused] }
        liveSnapshots.set(id, next)
        acpSessions.set(id, next.session)
        emit({ type: "live-batch", batch: { id, revision: next.revision, updates: [], session: next.session, requests: next.requests } })
        return refused
      }
      // As the host does: while the account is signed out, new messages join the paused work.
      const paused = signInPauses.get(id)
      if (paused) {
        const waiting: LiveRequest = { id: requestId, text, attachments, status: "held", signIn: paused }
        emitRequests(id, { ...snapshot, revision: snapshot.revision + 1, requests: [...snapshot.requests, waiting] })
        return waiting
      }
      // A message that says "as this Mac wakes" waits, as the host holds it,
      // while this Mac checks with its account, then runs here.
      if (/as this Mac wakes/i.test(text) && !ownerChecked.has(requestId)) {
        ownerChecked.add(requestId)
        const waiting: LiveRequest = { id: requestId, text, attachments, status: "queued", ownerCheck: { since: Date.now() } }
        emitRequests(id, { ...snapshot, revision: snapshot.revision + 1, requests: [...snapshot.requests, waiting] })
        setTimeout(() => {
          const held = liveSnapshots.get(id)
          if (!held) return
          liveSnapshots.set(id, { ...held, requests: held.requests.filter((request) => request.id !== requestId) })
          void window.mako!.livePrompt(id, requestId, text, attachments, tuning)
        }, 6_000)
        return waiting
      }
      // A message that mentions signing out plays an account that signs out
      // partway through the turn, after the provider accepted it.
      if (/sign(?:s|ed)? out/i.test(text)) {
        const at = Date.now()
        const account = snapshot.session.executionContext?.account
        const hold: SignInHold = { harness: snapshot.session.harness, account: account?.kind === "configured" ? account.name : "default", credential: "fixture", at }
        signInPauses.set(id, hold)
        const error = "Failed to authenticate: OAuth session expired and could not be refreshed"
        const cut: LiveRequest = {
          id: requestId, text, attachments, status: "interrupted", failure: "auth", error, signIn: hold,
          interruption: { reason: "signed-out", at },
          nativeDelivery: { attemptId: crypto.randomUUID(), bindingId: id, ownerEpoch: "fixture", evidence: { kind: "accepted", source: "native-response" } },
        }
        const updates: LiveUpdate[] = [
          { kind: "user", requestId, text },
          { kind: "text", text: "Moved the retry policy into `src/net/retry.ts` and switched the fetch client and the upload queue over to it. Next: the sync worker and its tests." },
        ]
        emitRequests(id, {
          ...snapshot,
          session: { ...snapshot.session, status: "failed", error },
          revision: snapshot.revision + 1,
          requests: [...snapshot.requests, cut],
          blocks: reduceLiveUpdates(snapshot.blocks, withHarness(snapshot.session.harness, updates)),
        }, updates)
        return cut
      }
      // "the folder is gone", "the worktree is gone", "the project moved", "the disk is unplugged": the start finds the
      // folder gone, as the host's does, and the message waits for it (`FolderHold`) under the line that brings it back.
      const gone = mockFolderGone(text, snapshot.session.cwd)
      if (gone) {
        const waiting: LiveRequest = { id: requestId, text, attachments, status: "held", folder: gone }
        emitRequests(id, { ...snapshot, session: { ...snapshot.session, status: "ready", connection: "hibernated" }, revision: snapshot.revision + 1, requests: [...snapshot.requests, waiting] })
        return waiting
      }
      // "the keychain is locked": the sign-in's read finds this Mac's keychain locked or held by a dialog, as the host's
      // does, and the message waits and goes by itself once it reads (`RetryCause` "keychain").
      if (/the keychain is locked/i.test(text)) {
        const at = Date.now()
        const waiting: LiveRequest = { id: requestId, text, attachments, status: "held", retry: { at: at + 60_000, attempt: 3, since: at - 2 * 60_000, cause: "keychain", reason: "This Mac's keychain didn't answer for this login (it timed out): it's locked, or a keychain dialog is open. Mako tries again by itself." } }
        emitRequests(id, { ...snapshot, session: { ...snapshot.session, status: "ready", connection: "hibernated" }, revision: snapshot.revision + 1, requests: [...snapshot.requests, waiting] })
        return waiting
      }
      // "fail as rate-limited", "fail as auth after it started", "hit the usage limit": a turn that fails the way
      // that kind does, with the provider's own words, so each failure row can be looked at.
      const failing = mockFailure(text)
      if (failing) {
        const at = Date.now()
        if (failing.limit) {
          const account = snapshot.session.executionContext?.account
          const name = account?.kind === "configured" ? account.name : "default"
          emit({ type: "account-usage", harness: snapshot.session.harness, name, usage: { status: "ok", plan: "max", windows: [{ usedPercent: 100, windowMinutes: 300, resetsAt: failing.limit }, { usedPercent: 64, windowMinutes: 10_080, resetsAt: at + 4 * 86_400_000 }] } })
        }
        const failed: LiveRequest = failing.kind === "uncertain"
          ? { id: requestId, text, attachments, status: "uncertain", nativeDelivery: { attemptId: crypto.randomUUID(), bindingId: id, ownerEpoch: "fixture", evidence: { kind: "submitted", source: "transport-call" } } }
          : failing.kind === "host-quit"
            ? { id: requestId, text, attachments, status: "interrupted", interruption: { reason: "host-quit", at }, nativeDelivery: { attemptId: crypto.randomUUID(), bindingId: id, ownerEpoch: "fixture", evidence: { kind: "accepted", source: "native-response" } } }
            : {
                id: requestId, text, attachments, status: "failed", failure: failing.kind, error: failing.error,
                nativeDelivery: { attemptId: crypto.randomUUID(), bindingId: id, ownerEpoch: "fixture", evidence: failing.started ? { kind: "accepted", source: "native-response" } : { kind: "not-accepted", source: "preflight", reason: "refused before it ran" } },
              }
        const updates: LiveUpdate[] = failing.unsent ? [] : [
          { kind: "user", requestId, text },
          ...failing.started || failing.kind === "host-quit" ? [{ kind: "text" as const, text: "Reading `src/net/retry.ts` and the two clients that call it." }] : [],
          // As a harness does: a started turn that fails also writes its own marker, in its own words.
          ...failing.started && failing.error ? [{ kind: "event" as const, ...turnFailedEvent(failing.error.split("\n", 1)[0], failing.error) }] : [],
        ]
        const session: LiveSessionState = failing.kind === "host-quit" || failing.kind === "uncertain"
          ? { ...snapshot.session, status: "ready", connection: "hibernated" }
          : { ...snapshot.session, status: "failed", error: failing.error }
        emitRequests(id, { ...snapshot, session, revision: snapshot.revision + 1, requests: [...snapshot.requests, failed], blocks: reduceLiveUpdates(snapshot.blocks, withHarness(snapshot.session.harness, updates)) }, updates)
        return failed
      }
      // "ask and then exit": the agent asks to run a command, and its process exits before anyone answers.
      if (/ask (?:me )?and then exit/i.test(text)) {
        const updates: LiveUpdate[] = [{ kind: "user", requestId, text }, { kind: "text", text: "I'll run the suite to check the retry change." }]
        const asked: LivePermissionRequest = { id: crypto.randomUUID(), sessionId: id, title: "npm test -- --run src/net", kind: "execute", gone: true,
          options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }, { optionId: "always", name: "Always allow", kind: "allow_always" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] }
        const session: LiveSessionState = { ...snapshot.session, status: "ready", connection: "disconnected" }
        const next = { ...snapshot, session, permissions: [asked], revision: snapshot.revision + 1, requests: [...snapshot.requests, { id: requestId, text, attachments, status: "completed" as const }], blocks: reduceLiveUpdates(snapshot.blocks, withHarness(snapshot.session.harness, updates)) }
        liveSnapshots.set(id, next)
        acpSessions.set(id, session)
        emit({ type: "live-batch", batch: { id, revision: next.revision, updates, session, permissions: [asked], requests: next.requests } })
        return next.requests.at(-1)!
      }
      if (/in the browser/i.test(text)) {
        const running: LiveRequest = { id: requestId, text, attachments, status: "dispatching" }
        const session: LiveSessionState = { ...snapshot.session, status: "running" }
        liveSnapshots.set(id, { ...snapshot, session, requests: [...snapshot.requests, running] })
        pushLive(id, [{ kind: "user", requestId, text }])
        playBrowserTurn(id)
        return running
      }
      if (/type ?check/i.test(text)) {
        const running: LiveRequest = { id: requestId, text, attachments, status: "dispatching" }
        const session: LiveSessionState = { ...snapshot.session, status: "running" }
        liveSnapshots.set(id, { ...snapshot, session, requests: [...snapshot.requests, running] })
        pushLive(id, [{ kind: "user", requestId, text }])
        playBuildWaitTurn(id, /memory/i.test(text))
        return running
      }
      if (/run the (?:\w+ )?(?:tests|suite)/i.test(text)) {
        const running: LiveRequest = { id: requestId, text, attachments, status: "dispatching" }
        const session: LiveSessionState = { ...snapshot.session, status: "running" }
        liveSnapshots.set(id, { ...snapshot, session, requests: [...snapshot.requests, running] })
        pushLive(id, [{ kind: "user", requestId, text }])
        playSuiteTurn(id)
        return running
      }
      const request: LiveRequest = {
        id: requestId,
        text,
        attachments: keptLikeTheHost(attachments),
        status: "completed",
      }
      const settings = tuning
        ? { ...snapshot.session.settings, ...tuning, options: { ...snapshot.session.settings?.options, ...tuning.options } }
        : snapshot.session.settings
      const reply = mockReply({ ...snapshot.session, settings }, request, settings)
      if (reply.changed) request.snapshots = mockTurnSnapshots(GIT.root ?? snapshot.session.cwd, rewindScene)
      const { permission } = reply
      const updates = framed(id, snapshot.session.harness, reply.updates)
      if (streamsScene && snapshot.blocks.length) {
        // The record lands in a batch of its own, and the window reads a new view for it, before the reply streams.
        const landed = { ...snapshot, ...landRecord(id, snapshot), revision: snapshot.revision + 1 }
        liveSnapshots.set(id, landed)
        emit({ type: "live-batch", batch: { id, revision: landed.revision, updates: [], base: landed.base, baseCoveredBlocks: landed.baseCoveredBlocks } })
        await new Promise((resolve) => setTimeout(resolve, 400))
        snapshot = liveSnapshots.get(id) ?? landed
      }
      const session: LiveSessionState = {
        ...snapshot.session,
        settings,
        // "Keep working" leaves the turn running, for what a Thread at work offers (a handoff to the cloud).
        status: permission || /keep working/i.test(text) ? "running" : "ready",
      }
      if (/in the background/i.test(text)) session.backgroundTasks = 1
      const permissions = permission ? [permission, ...reply.alsoAsked ?? []] : []
      const next = {
        ...snapshot,
        session,
        permissions,
        revision: snapshot.revision + 1,
        requests: [...snapshot.requests, request],
        blocks: reduceLiveUpdates(snapshot.blocks, withHarness(snapshot.session.harness, updates)),
      }
      liveSnapshots.set(id, next)
      acpSessions.set(id, session)
      emit({
        type: "live-batch",
        batch: {
          id,
          revision: next.revision,
          updates,
          session,
          permissions,
          requests: next.requests,
        },
      })
      return request
    },
    // The mock desk reaches every device: it holds no answer.
    heldWrites: async () => [],
    livePermission: async (id: string, requestId: string, response: LivePermissionResponse) => {
      const snapshot = liveSnapshots.get(id)
      const asked = snapshot?.permissions.find((permission) => permission.id === requestId)
      if (!snapshot || !asked) return
      const approved = response.kind === "choice" && response.optionId === asked.implementsPlan?.approve
      // Approvals asked together wait behind the one answered; the turn runs on until the last.
      const permissions = snapshot.permissions.filter((permission) => permission.id !== requestId)
      const session: LiveSessionState = {
        ...snapshot.session,
        status: permissions.length ? "running" : "ready",
        currentMode: approved ? (MOCK_PLAN_APPROVALS.get(snapshot.session.harness)?.after ?? null) : snapshot.session.currentMode,
      }
      const updates: LiveUpdate[] = asked.implementsPlan
        ? [{ kind: "text", text: approved ? "Plan approved. Implementing it now — Finished." : "Still planning. Tell me what to change." }]
        : response.kind === "answers"
          ? [{ kind: "text", text: `Thanks. Going with ${Object.values(response.answers).map((values) => values.join(" and ")).join("; ")}.` }]
          : []
      const next = { ...snapshot, session, permissions, revision: snapshot.revision + 1, blocks: reduceLiveUpdates(snapshot.blocks, withHarness(snapshot.session.harness, updates)) }
      liveSnapshots.set(id, next)
      acpSessions.set(id, session)
      emit({ type: "live-batch", batch: { id, revision: next.revision, updates, session, permissions } })
      // As the host does: approving a plan builds it in this conversation.
      if (approved && asked.implementsPlan)
        await window.mako!.recordPlanBuild(asked.implementsPlan.plan, { at: Date.now(), conversation: id })
    },
    liveSetMode: async (id: string, modeId: string) => {
      const session = acpSessions.get(id)
      if (!session) return
      const next = { ...session, currentMode: modeId }
      acpSessions.set(id, next)
      const snapshot = liveSnapshots.get(id)
      if (snapshot) {
        const updated = {
          ...snapshot,
          session: next,
          revision: snapshot.revision + 1,
        }
        liveSnapshots.set(id, updated)
        emit({
          type: "live-batch",
          batch: { id, revision: updated.revision, session: next, updates: [] },
        })
      }
    },
    liveGoal: async (id: string, command: GoalCommand) => {
      const snapshot = liveSnapshots.get(id)
      if (!snapshot) throw new Error("This conversation is no longer available")
      const now = Date.now()
      const by = ["claude", "codex", "grok"].includes(snapshot.session.harness) ? "harness" : "mako"
      const current = snapshot.goal
      const goal: ConversationGoal | undefined = command.kind === "set"
        ? { objective: command.objective, status: "active", by, setAt: now, updatedAt: now, turns: 0, tokenBudget: command.tokenBudget, tokensUsed: command.tokenBudget && 0 }
        : command.kind === "clear" || !current ? undefined
          : { ...current, status: command.kind === "pause" ? "paused" : "active", note: undefined, updatedAt: now }
      const publish = (next: ConversationGoal | undefined) => {
        const latest = liveSnapshots.get(id)
        if (!latest) return latest
        const updated: LiveSnapshot = { ...latest, goal: next, revision: latest.revision + 1 }
        liveSnapshots.set(id, updated)
        emit({ type: "live-batch", batch: { id, revision: updated.revision, goal: next ?? null, updates: [] } })
        return updated
      }
      const updated = publish(goal)!
      // A budgeted goal spends most of its budget, then the rest, as turns would.
      const budget = goal?.tokenBudget
      if (command.kind === "set" && budget) {
        const spend = (share: number, status: ConversationGoal["status"], delay: number) => setTimeout(() => {
          const latest = liveSnapshots.get(id)?.goal
          if (latest?.setAt !== goal.setAt || latest.status !== "active") return
          publish({ ...latest, status, tokensUsed: Math.round(budget * share), turns: (latest.turns ?? 0) + 1, updatedAt: Date.now() })
        }, delay)
        spend(0.62, "active", 900)
        spend(1.04, "budget-limited", 2_400)
      }
      return updated
    },
    // As the host does: a turn of the conversation, queued behind a running
    // one; each harness reports its findings the way it does natively.
    liveReview: async (id: string, target: ReviewTarget) => startLiveReview(id, target),
    // As the host does: one answer at a time, streamed into the side
    // conversation, which never joins the transcript and ends on close.
    liveSideQuestion: async (id: string, command: SideQuestionCommand) => {
      const snapshot = liveSnapshots.get(id)
      if (!snapshot) throw new Error("This conversation is no longer available")
      if (command.kind === "close") {
        stopSideAnswer(id)
        return setSide(id, undefined)
      }
      const answering = snapshot.side?.exchanges.find((exchange) => exchange.status === "answering")
      if (command.kind === "stop") {
        stopSideAnswer(id)
        if (answering) changeExchange(id, answering.id, (current) => ({ ...current, status: "stopped", answeredAt: Date.now() }))
        return liveSnapshots.get(id)!
      }
      if (answering) throw new Error("Wait for the answer, or stop it, before asking another.")
      if (!snapshot.requests.length) throw new Error("Send a message first, then ask a side question.")
      const side = snapshot.side ?? { id: crypto.randomUUID(), by: snapshot.session.harness === "cursor" ? "fork" : "harness", exchanges: [] }
      const exchange: SideExchange = { id: crypto.randomUUID(), question: command.question, answer: "", status: "answering", askedAt: Date.now() }
      const updated = setSide(id, { ...side, exchanges: [...side.exchanges, exchange] })
      const reply = mockSideAnswer(command.question, side.exchanges)
      const timers: ReturnType<typeof setTimeout>[] = []
      if (reply.kind === "failed") {
        timers.push(setTimeout(() => changeExchange(id, exchange.id, (current) => ({ ...current, status: "failed", error: reply.error, answeredAt: Date.now() })), 1_200))
      } else {
        const words = reply.text.split(/(?<=\s)/)
        let at = 1_100
        words.forEach((word, index) => {
          at += /\n/.test(word) ? 120 : 28 + (index % 5) * 9
          timers.push(setTimeout(() => changeExchange(id, exchange.id, (current) => ({ ...current, answer: current.answer + word })), at))
        })
        timers.push(setTimeout(() => {
          sideAnswers.delete(id)
          changeExchange(id, exchange.id, (current) => ({ ...current, status: "answered", answeredAt: Date.now() }))
        }, at + 60))
      }
      sideAnswers.set(id, timers)
      return updated
    },
    // Pause all, as the host holds it: since when, said to every window.
    pauseAll: async () => {
      mockPaused = mockPaused ?? { at: Date.now() }
      emit({ type: "pause-all", paused: mockPaused })
      return 1
    },
    resumeAll: async (conversations?: string[]) => {
      if (!conversations) mockPaused = null
      emit({ type: "pause-all", paused: mockPaused })
      return 1
    },
    pauseAllState: async () => mockPaused,
    agentsFirst: async () => true,
    agentsLandCancel: async () => ({ stopped: true }),
    liveStopAgent: async (id: string, nativeId: string) => {
      const snapshot = liveSnapshots.get(id)
      const agent = snapshot?.nativeAgents?.agents.find((candidate) => candidate.nativeId === nativeId && candidate.stoppable && (candidate.state.kind === "working" || candidate.state.kind === "waiting"))
      if (!snapshot?.nativeAgents || !agent) return false
      const stopped = (candidate: NativeAgent): NativeAgent => ({
        ...candidate,
        stoppable: false,
        state: { kind: "canceled" },
        settledAt: Date.now(),
        ...(candidate.child && { child: { ...candidate.child, state: { kind: "ended", outcome: "stopped" } } }),
      })
      const nativeAgents = { ...snapshot.nativeAgents, agents: snapshot.nativeAgents.agents.map((candidate) => candidate === agent ? stopped(candidate) : candidate) }
      const next = { ...snapshot, revision: snapshot.revision + 1, nativeAgents }
      liveSnapshots.set(id, next)
      emit({ type: "live-batch", batch: { id, revision: next.revision, updates: [], nativeAgents } })
      return true
    },
    liveWaitStop: async (id: string, wait: string) => {
      const snapshot = liveSnapshots.get(id)
      if (snapshot?.turnWait?.wait !== wait) return false
      const next = { ...snapshot, revision: snapshot.revision + 1, turnWait: undefined }
      liveSnapshots.set(id, next)
      emit({ type: "live-batch", batch: { id, revision: next.revision, updates: [], turnWait: null } })
      return true
    },
    liveCancel: cancelLive,
    liveCancelRequest: async (id: string, expected: string | null) => {
      const snapshot = liveSnapshots.get(id)
      if (!snapshot || !acpSessions.has(id)) return false
      const running = snapshot.requests.filter(request => request.status === "dispatching")
      if (expected === null ? running.length > 0 || snapshot.session.status === "running" || snapshot.session.status === "starting"
        : !expected.trim() || running.length !== 1 || running[0]?.id !== expected) return false
      await cancelLive(id)
      return true
    },
    livePrewarm: async () => "unchanged" as const,
    launchPrewarm: async () => {},
    cloudPrepare: async () => "none" as const,
    cloudOfferProjects: async () => "none" as const,
    /**
     * A fixture's move: its steps a moment apart, as a real one takes them; `?move=busy` stays here, as a Thread
     * with a turn running does. `?move=main`: a Thread in the main checkout goes onto its own branch first, and takes
     * files from outside its folder and two repositories along, a secret staying. `?follow=stopped`: once moved, the
     * person changes its worktree here and following stops.
     */
    threadMove: async (conversationId: string, move: string, handOff?: ThreadHandOff) => {
      const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
      const step = (next: ThreadMoveStep) => emit({ type: "thread-move-step", conversationId, move, step: next })
      const scene = new URLSearchParams(globalThis.location?.search)
      if (!handOff && scene.get("move") === "busy") {
        const reason = "Moves happen between turns: Codex is running a turn."
        step({ kind: "kept-here", reason })
        return { kind: "kept-here" as const, reason }
      }
      // `?move=access`: a project repository Mako's GitHub App can't read yet, said before anything boots; once the
      // person opens the App's page (`openUrl`), the cloud says it can a few seconds later, and the move goes on.
      if (!handOff && scene.get("move") === "access" && !mockAccessGranted) {
        const reason = "Mako's GitHub App can't read acme/shop-private yet, so a cloud machine couldn't clone it. Give the App access to it; the move goes on once it can."
        const access = { repository: "acme/shop-private", install: "https://github.com/apps/mako/installations/new" }
        step({ kind: "kept-here", reason, access })
        return { kind: "kept-here" as const, reason, access }
      }
      const main = scene.get("move") === "main"
      const steps: ThreadMoveStep[] = handOff ? [{ kind: "packing" }, { kind: "pausing" }, { kind: "handing-over" }, { kind: "resuming" }] : [...main ? [{ kind: "own-branch" } as const] : [], { kind: "packing" }, { kind: "handing-over" }, { kind: "resuming" }]
      for (const next of steps) {
        step(next)
        await waitMovePhase()
      }
      const carried: MoveCarried | undefined = main ? { repositories: 2, outside: 3, left: [{ path: "/Users/you/.aws/credentials", why: "secret" }] } : undefined
      step({ kind: "moved", conversations: [conversationId], ...handOff && { continued: true }, ...carried && { carried } })
      if (scene.get("follow") === "stopped") {
        await pause(600)
        emit({ type: "thread-follow-stopped", conversations: [conversationId], folders: [MOCK_RETURN_WORKTREE], at: Date.now() })
      }
      return { kind: "moved" as const, cloudThread: "t-0123456789abcdef" }
    },
    /** A fixture's offer: a Thread on a pushed branch, its one session sent a minute before its device went quiet. */
    threadContinueOffer: async (): Promise<ThreadContinueOffer> => ({ offer: MOCK_CONTINUE_OFFER(), waiting: 1 }),
    /**
     * A fixture's continue: the account's phases a moment apart, as a real one takes them. `?continue=failed`: the
     * machine couldn't clone the branch; `?continue=lost`: an answer lost on the way, then asked again.
     */
    threadContinue: async (conversationId: string, op: string): Promise<ThreadContinueOutcome> => {
      const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
      const scene = new URLSearchParams(globalThis.location?.search).get("continue")
      const step = (next: ThreadContinueStep) => emit({ type: "thread-continue-step", conversationId, op, step: next })
      const heard = (phase: "making" | "arriving" | "continued" | "failed", reason?: string) => mockContinues.heard(op, { at: Date.now(), method: phase === "making" ? "POST" : "GET", correlationId: crypto.randomUUID(), ms: 140, asked: { kind: "state", state: { op, thread: MOCK_CONTINUE_THREAD, threadTitle: "Retry failed charges with backoff", from: MOCK_CONTINUE_DEVICE, by: MOCK_CONTINUE_BY, cloudThread: MOCK_CONTINUE_CLOUD_THREAD, folder: "/Users/ada/src/payments", repository: { url: "https://github.com/ada/payments", branch: "mako/retry-backoff" }, sessions: [{ session: MOCK_CONTINUE_SESSION, conversation: MOCK_CONTINUE_CONVERSATION, harness: "codex", nativeId: "019a0000-0000-7000-8000-00000000c0de", generation: 3, folder: "/Users/ada/src/payments" }], waiting: [], phase, ...phase !== "making" && { machine: "mako-machine-7f3a" }, ...reason && { reason }, at: new Date().toISOString(), changedAt: new Date().toISOString() } } })
      mockContinues.pressed(op, MOCK_CONTINUE_SESSION, { thread: MOCK_CONTINUE_THREAD, title: "Retry failed charges with backoff" })
      await pause(500)
      heard("making")
      step({ kind: "making" })
      await pause(1_400)
      if (scene === "lost") {
        step({ kind: "unconfirmed", reason: "The network connection was lost." })
        await pause(2_000)
      }
      heard("arriving")
      step({ kind: "arriving" })
      await pause(1_800)
      if (scene === "failed") {
        const reason = "The cloud machine couldn't clone mako/retry-backoff: the branch isn't on GitHub any more."
        heard("failed", reason)
        step({ kind: "failed", reason })
        return { kind: "failed", reason }
      }
      heard("continued")
      step({ kind: "continued", cloudThread: MOCK_CONTINUE_CLOUD_THREAD })
      return { kind: "continued", cloudThread: MOCK_CONTINUE_CLOUD_THREAD }
    },
    /** Nothing keeps the fixture's Threads here: a version never does. */
    threadHarnessCheck: async (): Promise<ThreadHarnessCheck> => ({ kind: "moves" }),
    /** A fixture has no agents at work, so none to hand to the cloud. */
    handOffCandidates: async (): Promise<HandOffCandidate[]> => [],
    handOff: async (handOff: string): Promise<HandOffResult[]> => {
      const candidates = (await window.mako!.handOffCandidates()).filter((candidate) => !candidate.refusal)
      return Promise.all(candidates.map(async (candidate) => ({ conversationId: candidate.conversationId, outcome: await window.mako!.threadMove(candidate.conversationId, `${handOff}:${candidate.thread}`, { why: "quit" }) })))
    },
    commitAttribution: async () => mockCommitAttribution.value,
    setCommitAttribution: async (change: { on: boolean }) => {
      mockCommitAttribution.value = change
      return change
    },
    conversationSettings: async (): Promise<ConversationSettings> => mockConversationSettings.value,
    setConversationSettings: async (settings: ConversationSettings): Promise<ConversationSettings> => {
      mockConversationSettings.value = settings
      emit({ type: "conversation-settings", settings })
      return settings
    },
    keepAwake: async (): Promise<KeepAwakeState> => mockKeepAwakeState(),
    setKeepAwake: async (change: Partial<KeepAwakeSettings>): Promise<KeepAwakeState> => {
      mockKeepAwake.settings = { ...mockKeepAwake.settings, ...change }
      const state = mockKeepAwakeState()
      emit({ type: "keep-awake", state })
      return state
    },
    handOffSettings: async (): Promise<HandOffSettings> => mockHandOffSettings(),
    setHandOffOnSleep: async (onSleep: boolean): Promise<HandOffSettings> => {
      mockHandOffOnSleep.value = onSleep
      const settings = mockHandOffSettings()
      emit({ type: "handoff-settings", settings })
      return settings
    },
    changeHandOffSettings: async (change: HandOffChange): Promise<HandOffSettings> => {
      mockCheckpointChange(change)
      if (change.checkpoints !== undefined) mockHandOffOnSleep.checkpoints = change.checkpoints
      if (change.offline !== undefined) mockHandOffOnSleep.offline = change.offline
      if (change.project) mockHandOffOnSleep.off = change.project.checkpoints ? mockHandOffOnSleep.off.filter((folder) => folder !== change.project!.folder) : [...mockHandOffOnSleep.off, change.project.folder]
      const settings = mockHandOffSettings()
      emit({ type: "handoff-settings", settings })
      return settings
    },
    /** A Thread held for the account's word since this Mac went away runs here: nothing waits any more. */
    awayHeldConversations: async (): Promise<string[]> => [],
    cloudCheckpoints: async () => mockCloudCheckpoints(),
    deleteCloudCheckpoints: async (thread?: string) => mockDeleteCloudCheckpoints(thread),
    runHandedOffHere: async (): Promise<number> => {
      emit({ type: "away-held", conversations: [] })
      return 1
    },
    /** A fixture's way back: its steps a moment apart, as a real one takes them. */
    threadReturn: async (conversationId: string, move: string, options?: ThreadReturnOptions) => {
      const step = (next: ThreadReturnStep) => emit({ type: "thread-return-step", conversationId, move, step: next })
      if (mockReturnScene.value === "project-gone") {
        // Refused before the cloud is asked anything, until the person chooses where the project is now.
        if (options?.project !== MOCK_MOVED_PROJECT) {
          const reason = "Its project, /Users/you/Projects/billing-api, isn't on this Mac anymore: it was moved or deleted. It goes on in the cloud."
          const missing = { folder: MOCK_RETURN_WORKTREE, project: "/Users/you/Projects/billing-api" }
          step({ kind: "stayed", reason, missing })
          return { kind: "stayed" as const, reason, missing }
        }
        mockReturnScene.value = ""
      }
      for (const next of [{ kind: "packing" }, { kind: "bringing" }] as const) {
        step(next)
        await waitMovePhase()
      }
      if (mockReturnScene.value === "names") {
        mockReturnScene.value = ""
        const reason = "Windows can't hold both docs/README.md and docs/Readme.md, whose names differ only by case. Rename one, then try again."
        const fix = { kind: "rename" as const, there: ["docs/README.md", "docs/Readme.md"] }
        step({ kind: "stayed", reason, fix })
        return { kind: "stayed" as const, reason, fix }
      }
      if (mockReturnScene.value === "uncommitted") {
        mockReturnScene.value = ""
        const reason = "This Mac keeps docs/README.md and docs/Readme.md as one file, and more than one of them has changes in no commit. Only one would be kept."
        const fix = { kind: "commit" as const, there: ["docs/README.md", "docs/Readme.md"] }
        step({ kind: "stayed", reason, fix })
        return { kind: "stayed" as const, reason, fix }
      }
      if (mockReturnScene.value === "unsettled-cloud" || mockReturnScene.value === "unsettled-here") {
        const waitsOn = mockReturnScene.value === "unsettled-cloud" ? "cloud" as const : "here" as const
        mockReturnScene.value = ""
        const reason = waitsOn === "cloud"
          ? "Mako couldn't hear the cloud: The network connection was lost. The cloud let the Thread go and this Mac hasn't taken it, so it runs nowhere until Mako hears. Ask again, or Mako asks when it next starts."
          : "This Mac couldn't finish taking the Thread: database is locked. The cloud let it go, so it runs nowhere until this Mac does. Ask again, or Mako asks when it next starts."
        step({ kind: "unsettled", reason, waitsOn })
        return { kind: "unsettled" as const, reason, waitsOn }
      }
      if (mockReturnScene.value === "merged") {
        // The person changed its worktree and a file outside it while it was away: merged, one conflict, one waiting.
        mockReturnScene.value = ""
        const landed = { merged: ["src/webhooks/retry.ts", "notes/todo.md"], conflicts: ["src/webhooks/retry.ts"], outside: { placed: ["/tmp/billing-replay.sh"], removed: [], waiting: ["/Users/you/.config/billing/state.json"], failed: [{ path: "/Users/you/bin/billing-sync", why: "permission denied" }], kept: "/Users/you/.mako/cloud/outside/thread-billing" } }
        step({ kind: "back", conversations: [conversationId], landed })
        return { kind: "back" as const, landed }
      }
      if (mockReturnScene.value === "guessed" || mockReturnScene.value === "apart") {
        const nothing = { merged: [], conflicts: [], outside: { placed: [], removed: [], waiting: [] } }
        const landed = mockReturnScene.value === "guessed" ? { ...nothing, guessed: true as const, mine: "mako/fix-webhooks-mac" } : { ...nothing, apart: { folder: "/Users/you/mako/worktrees/billing/fix-webhooks", conversations: [conversationId] } }
        mockReturnScene.value = ""
        step({ kind: "back", conversations: [conversationId], landed })
        return { kind: "back" as const, landed }
      }
      step({ kind: "back", conversations: [conversationId] })
      return { kind: "back" as const }
    },
    liveClose: async (id: string) => {
      const session = acpSessions.get(id)
      if (!session) return
      const snapshot = liveSnapshots.get(id)
      if (snapshot) {
        const closed: LiveSessionState = {
          ...session,
          status: "closed",
          connection: "disconnected",
        }
        const updated = {
          ...snapshot,
          session: closed,
          revision: snapshot.revision + 1,
        }
        liveSnapshots.set(id, updated)
        emit({
          type: "live-batch",
          batch: {
            id,
            revision: updated.revision,
            session: closed,
            updates: [],
          },
        })
      }
      acpSessions.delete(id)
    },
    threadRun: async () => null,
    threadIndexSearch: async (query: ThreadIndexQuery) => mockIndexSearch(indexedThreads(), query),
    threadIndexOlder: async (query: ThreadIndexOlder) => mockIndexOlder(query),
    threadIndexOpen: async (thread: string) => mockIndexOpen(indexedThreads(), thread),
    harnessTuning: async (harness: string, _cwd?: string, force?: boolean, account?: string) => {
      if (harness === "claude" && account === "account-team") {
        const team = { id: "team-model", label: "Team model", options: [] }
        return { id: harness, label: "Claude Code", available: true, transport: "acp" as const, models: [team], settings: { model: team.id } }
      }
      // The new account's models take a discovery to list, a few seconds on a real host.
      if (force && Date.now() - (accountSwitchedAt.get(harness) ?? 0) < 5_000) await new Promise((resolve) => setTimeout(resolve, 2_500))
      return profiles().find((profile) => profile.id === harness) ?? {
        id: harness,
        label: harness,
        available: false,
        transport: "acp" as const,
        models: [],
      }
    },
    abortThreadRun: async () => {},
    usage: async () => fixtureUsageSummary(Date.now(), preferenceValues["usage.prices"]),
    ...automationMock.bridge,
    // Deciding a proposal settles the ask that carried it, wherever it waits, as the host's `decide` does.
    configProposal: async (of: Exclude<ProposalKind, "automation">, proposal: string) => mockConfigProposals().read(of, proposal),
    // A server's value is kept by the host alone: the mock keeps only which names were given, for its checks.
    provideMcpSecret: async () => {},
    // The person's browser signs them in at once on the mock desk; only the server's name is kept.
    signInMcpServer: async () => ({ signedIn: true }),
    signOutMcpServer: async () => {},
    retryMcpServer: async (server: string) => {
      MCP.servers = MCP.servers.map((each) => each.name === server ? { ...each, waiting: undefined, availability: "available" } : each)
    },
    decideConfigProposal: async (of: Exclude<ProposalKind, "automation">, proposal: string, approve: boolean) => {
      const decided = mockConfigProposals().decide(of, proposal, approve)
      const ask = decided && mockConfigProposals().askOf(proposal)
      if (ask) for (const [conversationId] of liveSnapshots) settleAgentAsk(conversationId, ask)
      return decided
    },
    decideAutomationProposal: async (proposal: string, approve: boolean) => {
      const decided = await automationMock.bridge.decideAutomationProposal(proposal, approve)
      if (decided.ask) for (const [conversationId] of liveSnapshots) settleAgentAsk(conversationId, decided.ask)
      return decided
    },
    lifecycleState: async () => mockLifecycle(params.get("lifecycle")),
    lifecycleCommand: async () => mockLifecycle(params.get("lifecycle")),
    quitClient: async () => {},
    reconnectHost: async () => {},
    checkoutUpdate: async () => ({ kind: "idle" }),
    restartClient: async () => {},
    acknowledgeShutdown: async () => {},
    installationState: async () => ({
      distribution: "development" as const,
      build: null,
      source: null,
      local: { kind: "idle" as const },
      checkout: null,
      reading: false,
      installed: null,
    }),
    selectUpdateSource: async () => ({
      distribution: "development" as const,
      build: null,
      source: null,
      local: { kind: "idle" as const },
      checkout: null,
      reading: false,
      installed: null,
    }),
    checkUpdateSource: async () => ({
      distribution: "development" as const,
      build: null,
      source: null,
      local: { kind: "idle" as const },
      checkout: null,
      reading: false,
      installed: null,
    }),
    buildUpdate: async () => {},
    measureUpdateAgain: async () => {},
    setUpdateAutomatic: async (on: boolean) => ({
      distribution: "local" as const,
      build: null,
      source: null,
      local: { kind: "idle" as const },
      checkout: null,
      reading: false,
      installed: null,
      auto: { on, step: on ? { kind: "watching" as const } : { kind: "off" as const }, lookedAt: null, nextAt: null, failed: null },
    }),
    updateState: async (): Promise<UpdateState> => ({ status: "unsupported", version: "0.0.0-mock" }),
    checkUpdates: async () => ({ status: "unsupported" as const, version: "0.0.0-mock" }),
    installUpdate: async () => {},
    relaunch: async () => {},
    openPreviewWindow: async () => {},
    crashes: async () => [],
    crashesDir: async () => "/tmp/mako/crashes",
    hostLogPath: async () => "",
    sessionReaderHistory: async () => ({ since: new Date().toISOString(), lost: 0, events: [], logPath: "" }),
    syncReadings: async () => ({
      at: Date.now(),
      follows: [],
      list: {
        gaps: [],
        changeMs: { samples: 0 },
        ownerChecks: [
          { why: "wake", at: Date.now() - 3 * 3_600_000, outcome: "gave-up", ms: 10_000 },
          { why: "wake", at: Date.now() - 4 * 60_000, outcome: "heard", ms: 1_420 },
          { why: "unheard", at: Date.now() - 40_000, outcome: "heard", ms: 640 },
        ],
      },
    }),
    // One area of each state, so Diagnostics › Sync shows how each reads.
    syncAreas: async () => ({
      at: Date.now(),
      areas: [
        { area: "session-uploads", label: "Sessions sent to the account", state: "pending" as const, lastOkAt: Date.now() - 2 * 60_000, lastAt: Date.now() - 5_000, last: { op: "send sessions", outcome: "pending" }, pending: 3 },
        { area: "settings-sync", label: "Settings", state: "failing" as const, lastOkAt: Date.now() - 3 * 3_600_000, lastAt: Date.now() - 60_000, last: { op: "push", outcome: "failed", reason: "signed-out" }, failing: { since: Date.now() - 40 * 60_000, count: 4, reason: "signed-out", error: "The account answered 401" } },
        { area: "thread-list", label: "The account's list of Threads", state: "ok" as const, lastOkAt: Date.now() - 20_000, lastAt: Date.now() - 20_000, facts: { seq: 4182 } },
        { area: "thread-index", label: "This Mac's Threads in the account", state: "pending" as const, lastOkAt: Date.now() - 30_000, lastAt: Date.now() - 30_000, last: { op: "publish", outcome: "pending" }, pending: 4786, said: "In the account: 1,204 of 5,990 Threads, 4,786 waiting" },
        { area: "cold-storage", label: "Cold storage", state: "held" as const, lastOkAt: Date.now() - 26 * 3_600_000, lastAt: Date.now() - 600_000, last: { op: "keep threads", outcome: "held", reason: "power" }, held: { reason: "power", since: Date.now() - 15 * 60_000 } },
      ],
    }),
    // The mock's list is read already: reading it again changes nothing.
    threadListReadAgain: async () => undefined,
    trace: async () => ({ lines: [], devices: [{ name: "here", outcome: "read" as const, lines: 0 }], truncated: false }),
    // The mock has no account's Thread index: Search shows other devices' Threads through `cloudHistory` instead.
    accountThreadIndex: async () => null,
    continueReadings: async () => mockContinues.readings(),
    fileEventsService: async () => mockFileEvents,
    // `?versions` shows the first prompt of a conversation as edited once: its fork holds the second version.
    livePromptVersions: async (id: string) => {
      const versioned = new URLSearchParams(globalThis.location?.search).has("versions")
      const firstRequest = liveSnapshots.get(id)?.requests[0]?.id
      return versioned && firstRequest ? { [firstRequest]: { conversations: [id, `${id}-edited`], at: 0 } } : {}
    },
    mcpSignIns: async () => mockMcpSignIns,
    mcpSignIn: async (harness: string, server: string) => {
      const known = mockMcpSignIns.servers.find((each) => each.harness === harness && each.server === server)
      const others = mockMcpSignIns.servers.filter((each) => each !== known)
      if (known?.way === "settings") return mockMcpSignIns
      if (!known || known.way === "page") {
        setMcpSignIns({ servers: others })
        return mockMcpSignIns
      }
      setMcpSignIns({ servers: [...others, { ...known, state: { kind: "signing-in" } }] })
      setTimeout(() => setMcpSignIns({ servers: mockMcpSignIns.servers.filter((each) => each.server !== server) }), 2_000)
      return mockMcpSignIns
    },
    // `?mock&unopened` shows a saved conversation the host couldn't open.
    unopenedConversations: async () =>
      new URLSearchParams(globalThis.location?.search).has("unopened")
        ? [{ conversation: "6f1c2a90-3b7e-4d2a-9c41-8e5b0f7d2a13", journal: "conversations/6f1c2a90-3b7e-4d2a-9c41-8e5b0f7d2a13.sqlite", error: "file is not a database" }]
        : [],
    fileEventsRestart: async () => {
      const before = mockFileEvents
      setFileEvents({ ...before, restarting: "restarting" })
      await new Promise((resolve) => setTimeout(resolve, 2_500))
      setFileEvents({ ...before, restarting: "measuring" })
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      setFileEvents(mockFileEventsService("fseventsd-restarted"))
      return mockFileEvents
    },
    fileEventsDismiss: async () => {
      setFileEvents({ ...mockFileEvents, notice: false, ...(mockFileEvents.restart && { restart: { ...mockFileEvents.restart, seen: true } }) })
      return mockFileEvents
    },
    makoFootprint: async () => ({
      at: new Date().toISOString(),
      processes: [
        { pid: 501, role: "app", cpuPercent: 0.4, cpuSeconds: 308, memoryBytes: 84 * 1024 ** 2 },
        { pid: 502, role: "graphics", cpuPercent: 6.2, cpuSeconds: 8_942, memoryBytes: 45 * 1024 ** 2 },
        { pid: 503, role: "window", cpuPercent: 2.8, cpuSeconds: 6_868, memoryBytes: 307 * 1024 ** 2 },
        { pid: 504, role: "host", cpuPercent: 3.1, cpuSeconds: 12_541, memoryBytes: 373 * 1024 ** 2 },
        { pid: 505, role: "sync daemon", cpuPercent: 0.1, cpuSeconds: 6_048, memoryBytes: 134 * 1024 ** 2 },
        { pid: 506, role: "file watcher", cpuPercent: 0, cpuSeconds: 1, memoryBytes: 70 * 1024 ** 2 },
      ],
      agents: { count: 4, cpuPercent: 11.5, memoryBytes: 912 * 1024 ** 2 },
      watching: {
        roots: [{ root: "/Users/mock/Code/mako", watches: 2 }, { root: "/Users/mock/Code/notes", watches: 1 }],
        streams: 3,
        child: { pid: 506, since: Date.now() - 3 * 3_600_000 },
        starts: { first: 1, crash: 0, silence: 1, recovery: 0 },
        delivery: { ok: true, lagMs: 9_400, since: Date.now() - 2 * 3_600_000 },
        eventsLastHour: 1_284,
        droppedLastHour: 3,
        droppedBy: { kernel: 3 },
      },
      rescans: {
        roots: 4,
        lastHour: 7,
        filesLastHour: 31_850,
        msLastHour: 1_240,
        lossesLastHour: 9,
        backedOff: [{ root: "/Users/mock/Code/mako", everyMs: 8 * 60_000 }],
      },
    }),
    // A lead and its Fins: the Apex rests warm while they work (nothing holds it for them), one Fin runs a turn, one is
    // held by its open window, one by a watcher it armed, and the rest are hibernated.
    providerResidency: async () => ({
      entries: [
        { conversationId: "c-fin-audit", provider: "claude", title: "Audit the sync daemon", state: "active" as const, hold: "turn" as const },
        { conversationId: "c-fin-docs", provider: "codex", title: "Rewrite the usage docs", state: "protected" as const, hold: "watched" as const, idleSince: Date.now() - 4 * 60_000 },
        { conversationId: "c-fin-ci", provider: "claude", title: "Watch CI on the release branch", state: "protected" as const, hold: "watcher" as const, idleSince: Date.now() - 52 * 60_000 },
        { conversationId: "c-apex", provider: "claude", title: "Make Mako lighter on memory", state: "warm" as const, hold: "idle" as const, idleSince: Date.now() - 3 * 60_000, hibernatesAt: Date.now() + 7 * 60_000 },
        { conversationId: "c-old-1", provider: "claude", title: "Shared MCP servers", state: "hibernated" as const },
        { conversationId: "c-old-2", provider: "opencode", title: "One OpenCode server", state: "hibernated" as const },
      ],
      active: 1,
      warm: 1,
      protected: 2,
      hibernated: 2,
      disconnected: 0,
      warmLimit: 3,
      idleMs: 10 * 60_000,
      memory: { loaded: 0, unloaded: 0, bytes: 0, pinnedBytes: 0, budget: 128 * 1024 * 1024, loads: [], held: [] },
    }),
    agentsDiagnostics: async () => ({
      fins: 7,
      running: 4,
      followed: 1,
      queued: 1,
      notices: 2,
      budget: TREE_BUDGET,
      trees: [{ apex: "6f1c2d4e-8a9b-4c3d-9e2f-1a2b3c4d5e6f", running: 3, started: 5 }, { apex: "0b9a8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d", running: 1, started: 2 }],
      routes: { forwarded: 9, sent: 2, redirected: 1, direct: 4 },
      answers: { apex: 3, passed: 1, refused: 1, person: 2 },
    }),
    agentsThreadSpend: async (conversation: string) => (conversation === APEX_CONVERSATION ? apexThreadSpend() : null),
    agentsRedirect: async (_conversation: string, input: { to: string }) => ({ to: input.to, withdrawn: true, delivery: "turn" as const }),
    // As the host draws it: an event in the Apex's conversation, and no turn of the Apex's.
    agentsDirect: async (conversation: string, wire: AgentsDirectInput): Promise<AgentsDirected | AgentRefused> => {
      const input = unwrapReviewedNote(wire)
      const snapshot = liveSnapshots.get(conversation)
      const agent = snapshot?.nativeAgents?.agents.find((each) => each.child?.thread === input.to)
      if (!snapshot || !agent?.child?.name) return { refused: "unknown-child", why: "That isn't one of this Thread's Fins." }
      const direct = { exchange: input.exchange, to: agent.child.name, fin: agent.child.thread, request: input.request, received: crypto.randomUUID(), delivery: "turn" as const, at: Date.now() }
      if (!snapshot.blocks.some((block) => block.type === "event" && block.direct?.request === input.request)) {
        const event = { kind: "event" as const, label: `You wrote to ${direct.to} directly`, body: input.text, direct }
        const next = { ...snapshot, revision: snapshot.revision + 1, blocks: [...snapshot.blocks, { type: "event" as const, label: event.label, body: event.body, direct }] }
        liveSnapshots.set(conversation, next)
        emit({ type: "live-batch", batch: { id: conversation, revision: next.revision, updates: [event] } })
      }
      return { to: direct.to, fin: direct.fin, delivery: direct.delivery }
    },
    agentsNextPlace: async (conversation: string, notice?: string) => {
      if (!notice) return { label: "Codex", harness: "codex" }
      shiverNextCalls++
      const agent = liveSnapshots.get(conversation)?.nativeAgents?.agents.find(agent => agent.child?.limitNotice?.id === notice && agent.child.limitNotice.waiting)
      return shiverLimitRoom && agent?.child ? { label: "Codex", harness: "codex", choice: { notice, place: "codex", waits: [{ thread: agent.child.thread, request: agent.child.limitNotice!.waiting!.version ?? shiverWait }] } } : null
    },
    // The host's places from a limit: a Thread's own account "personal" is out (on its 5-hour limit once the scene's
    // reading names it), "work" has room, then Codex; a tree's the one place its notice finds (Codex), or "work" first and three Fins waiting in the
    // accounts scene.
    agentsLimitPlaces: async (conversation: string, notice?: string) => {
      const harness = liveSnapshots.get(conversation)?.session.harness ?? "claude"
      const work = { place: `${harness}:account-work`, label: "work@example.com", why: "account" as const, harness, account: "account-work" }
      const codex = { place: "codex", label: "Codex", why: "harness" as const, harness: "codex" }
      if (!notice) return { harness, from: "personal@example.com", ...(limitWindowNamed && { window: MOCK_LIMIT_WINDOW }), places: [work, codex] }
      const next = await window.mako!.agentsNextPlace(conversation, notice)
      if (!next?.choice) return null
      // As the host lists them (`noticeWaits`): every Fin its notice counts, the first the one it's on.
      const agents = liveSnapshots.get(conversation)?.nativeAgents?.agents ?? []
      const carrier = agents.find(agent => agent.child?.limitNotice?.id === notice)
      const others = agents.filter(agent => agent !== carrier && agent.child && agent.provider === carrier?.provider && agent.child.state?.kind === "idle")
      const count = carrier?.child?.limitNotice?.waiting?.count ?? 1
      const waits = [
        ...next.choice.waits.map(wait => ({ ...wait, name: carrier?.title ?? "Sheet motion" })),
        ...others.slice(0, Math.max(0, count - 1)).map((agent, index) => ({ thread: agent.child!.thread, request: `1ead1ead-0000-4000-8000-0000000000d${index}`, name: agent.title })),
      ]
      if (!treeOnAccount) return { harness, places: [{ place: next.harness, label: next.label, why: "harness" as const, harness: next.harness }], waits }
      return { harness, from: "personal@example.com", places: [work, codex], waits: [...waits.slice(0, 1), { thread: "1ead1ead-0000-4000-8000-0000000000f2", request: "1ead1ead-0000-4000-8000-0000000000e2", name: "Docs pass" }, { thread: "1ead1ead-0000-4000-8000-0000000000f3", request: "1ead1ead-0000-4000-8000-0000000000e3", name: "Icon audit" }] }
    },
    // The click goes, and the transcript says it as the host's `continueAt` does, in the move's words (`movedWords`).
    agentsContinueAt: async (conversation: string, _id: string, place?: string) => {
      continueCalls.push(conversation)
      const harness = liveSnapshots.get(conversation)?.session.harness ?? "claude"
      const step = place === "codex" ? { why: "harness" as const, harness: "codex" } : { why: "account" as const, harness, account: "account-work", label: "work@example.com" }
      const words = movedWords({ step, from: { harness, account: "personal@example.com" }, ...(limitWindowNamed && { window: MOCK_LIMIT_WINDOW }) }, harnessLabel, Date.now())
      pushLive(conversation, [{ kind: "event", label: words.to, detail: words.why }])
      return true
    },
    agentsSwitchAccount: async (conversation: string, _id: string, account: string) => {
      const snapshot = liveSnapshots.get(conversation)
      const control = snapshot?.control
      if (!snapshot || !control || snapshot.session.status === "running") return false
      switchCalls.push({ conversation, account })
      const id = control.activeBindingId
      const binding = control.bindings.find((item) => item.id === id)
      const bindings = binding
        ? control.bindings.map((item) => item.id === id ? { ...item, account } : item)
        : [...control.bindings, { id, provider: snapshot.session.harness, account, coveredBlocks: snapshot.blocks.length, includesBase: true }]
      const next = { ...snapshot, revision: snapshot.revision + 1, control: { ...control, bindings } }
      liveSnapshots.set(conversation, next)
      emit({ type: "live-batch", batch: { id: conversation, revision: next.revision, updates: [], control: next.control } })
      return true
    },
    agentsAccountRoom: async () => mockRoom,
    agentsBackPlace: async (conversation: string) => mockBacks.get(conversation) ?? null,
    agentsGoBack: async (conversation: string) => {
      const back = mockBacks.get(conversation)
      if (!back || back.at > Date.now()) return false
      backCalls.push(conversation)
      mockBacks.delete(conversation)
      return true
    },
    // The limit card's Wait menu: kept for the scene to read (`apexScene.waitChoices`), the wait itself left as it shows.
    agentsWaitUntil: async (conversation: string, request: string, until: LimitWaitUntil, choice: LimitWaitChoice) => {
      waitUntilCalls.push({ conversation, request, until, choice })
      return true
    },
    agentsContinueNext: async (conversation: string, request: string, choice?: LimitNoticeChoice) => {
      if (!choice) { continueCalls.push(conversation); return true }
      shiverContinueCalls.push({ conversation, request, choice })
      const snapshot = liveSnapshots.get(conversation)
      if (!snapshot?.nativeAgents || !shiverLimitRoom) return false
      const agents = snapshot.nativeAgents.agents.map(agent => {
        if (agent.child?.limitNotice?.id !== choice.notice) return agent
        const child = { ...agent.child }; delete child.limitNotice
        return { ...agent, child }
      })
      const nativeAgents = { ...snapshot.nativeAgents, agents }
      const next = { ...snapshot, revision: snapshot.revision + 1, nativeAgents }
      liveSnapshots.set(conversation, next)
      emit({ type: "live-batch", batch: JSON.parse(JSON.stringify({ id: conversation, revision: next.revision, updates: [], nativeAgents })) })
      return true
    },
    // As the host answers it: the Fin goes on, and its entry says so in the Apex's next batch.
    agentsRespond: async (conversation: string, wire: AgentsRespondInput): Promise<AgentsAnswered | AgentRefused> => {
      const input = unwrapReviewed(wire)
      respondCalls.push({ conversation, ...input })
      const snapshot = liveSnapshots.get(conversation)
      const agent = snapshot?.nativeAgents?.agents.find((each) => each.child?.thread === input.fin)
      const open = agent?.child?.state && openAsk(agent.child.state)
      if (!snapshot?.nativeAgents || !agent?.child) return { refused: "unknown-child", why: "That isn't one of this Thread's Fins." }
      // A limit's notice goes no further than the person having seen it (`Agents.respond`).
      if (input.ask.startsWith("limit:")) {
        const child = { ...agent.child }
        delete child.limitNotice
        const nativeAgents = { ...snapshot.nativeAgents, agents: snapshot.nativeAgents.agents.map((each) => (each === agent ? { ...agent, child } : each)) }
        const next = { ...snapshot, revision: snapshot.revision + 1, nativeAgents }
        liveSnapshots.set(conversation, next)
        emit({ type: "live-batch", batch: JSON.parse(JSON.stringify({ id: conversation, revision: next.revision, updates: [], nativeAgents })) })
        return { answered: "person", child: agent.child.thread, name: agent.child.name ?? agent.title }
      }
      if (input.staged && input.ask === "report:swipe:372" && new URLSearchParams(location.search).has("decisionConflict"))
        return { refused: "conflict", why: "This question was answered on another device." }
      if (agent.child.questions?.some(q => q.ask.id === input.ask)) {
        const child = { ...agent.child, questions: agent.child.questions.filter(q => q.ask.id !== input.ask) }
        const nativeAgents = { ...snapshot.nativeAgents, agents: snapshot.nativeAgents.agents.map(each => each === agent ? { ...agent, child } : each) }
        const next = { ...snapshot, revision: snapshot.revision + 1, nativeAgents }
        liveSnapshots.set(conversation, next)
        emit({ type: "live-batch", batch: { id: conversation, revision: next.revision, updates: [], nativeAgents } })
        return { answered: "report", child: child.thread, name: child.name ?? agent.title, ask: input.ask, delivery: "turn" }
      }
      if (!open?.ask || open.ask.id !== input.ask) return { refused: "conflict", why: `${agent.child.name ?? agent.title} no longer waits on that: it was answered.` }
      const picked = input.option === undefined ? input.answer : open.ask.options?.[input.option]?.label
      const going: ChildState = { kind: "working", step: "Read your answer", ...(open.ask.kind === "report" && picked && { answered: { by: "person" as const, answer: picked } }) }
      const moved: NativeAgent = { ...agent, state: { kind: "working" }, child: { ...agent.child, state: going } }
      // The decisions scene models a host that delivered this exact selection. Typing "Plain" is a different answer.
      const decidedTone = input.ask === "report:push-wording:tone" && new URLSearchParams(location.search).get("fins") === "decisions"
      const agents = snapshot.nativeAgents.agents.map((each): NativeAgent => {
        if (each === agent) return moved
        if (!decidedTone || each.child?.name !== "haptics" || each.child.state?.kind !== "queued") return each
        const state: ChildState = input.option === 0
          ? { kind: "starting", step: "launching" }
          : { kind: "queued", ahead: 0, reason: "tree-running", refused: "A different choice answered the question. Review the result." }
        return { ...each, child: { ...each.child, state } }
      })
      const nativeAgents = { ...snapshot.nativeAgents, agents }
      const next = { ...snapshot, revision: snapshot.revision + 1, nativeAgents }
      liveSnapshots.set(conversation, next)
      emit({ type: "live-batch", batch: JSON.parse(JSON.stringify({ id: conversation, revision: next.revision, updates: [], nativeAgents })) })
      return { child: agent.child.thread, name: agent.child.name ?? agent.title, answered: open.ask.kind, ...(open.ask.kind === "report" && { delivery: "turn" as const, ask: input.ask }) }
    },
    nativeRouting: async () => [
      { harness: "claude", state: "control", via: "The PreToolUse callback Mako registers denies a routed `Agent` or `Workflow` call with a message naming `agents_start`.", verified: { version: "2.1.314", how: "test:native-routing-live" }, installed: "2.1.314" },
      { harness: "codex", state: "control", via: "`agents.enabled = false` in the config `thread/start`, `thread/resume` and `thread/fork` carry.", verified: { version: "0.166.0", how: "test:native-routing-live" }, installed: "0.166.0" },
      { harness: "grok", state: "unverified", via: "`GROK_SUBAGENTS=0` and `GROK_WORKFLOWS=0` in the agent's environment, which remove `spawn_subagent` and `workflow`.", verified: { version: "1.0.70", how: "test:native-routing-live" }, installed: "1.0.74" },
      { harness: "opencode", state: "unverified", via: "A deny on the `subagent` permission, last in the Build and Plan agents' rules.", verified: { version: "2.2.3", how: "test:native-routing-live" } },
    ],
    clearCrashes: async () => {},
    reportCrash: async () => {},
    telemetry: async () => ({ ...mockTelemetry }),
    chooseTelemetry: async (choice) => {
      mockTelemetry = { ...mockTelemetry, ...choice }
      return { ...mockTelemetry }
    },
    // Where the fixture's project moved to, for the way back and for a message waiting on its folder alike.
    savedWorktree: async () => null,
    projectSync: async (_scope, enabled) => enabled ?? true,
    projectHints: async () => [],
    // The Studio proves its checkout is this one only while it's there to ask (`awayScene.linkAsks` counts each ask).
    projectLink: async ({ folder }, local) => {
      if (scene !== AWAY_DEVICE_SCENE) return null
      linkAsks.push(folder)
      return folder === AWAY_FOLDER && local === AWAY_LOCAL ? AWAY_LOCAL : null
    },
    projectHere: async (_request, approved) => approved ? { folder: "/Users/someone/store" } : { preview: {
      device: "d1", github: true, repositories: ["api", "web"].map(path => ({ path, remote: `https://github.com/example/store-${path}` })),
    } },
    pickFolder: async () => (mockReturnScene.value === "project-gone" || [...liveSnapshots.values()].some((snapshot) => snapshot.requests.some((request) => request.folder)) ? MOCK_MOVED_PROJECT : null),
    ...projects,
    externalEditors: async () => [
      { id: "zed", label: "Zed", available: true },
      { id: "cursor", label: "Cursor", available: true },
      { id: "vscode", label: "Visual Studio Code", available: true },
    ],
    openInEditor: async (path: string) => {
      const refused = cloudOpenRefusal(path)
      if (refused) throw new Error(refused)
    },
    revealPath: async (path: string) => {
      const refused = cloudOpenRefusal(path)
      if (refused) throw new Error(refused)
    },
    // What was copied last, for a check to read back (`window.mockClipboard`): the mock has no clipboard of its own.
    copy: async (text: string) => void Reflect.set(window, "mockClipboard", text),
    // `?notifications=blocked` or `=granted`: what macOS answers for banners; else this desk has none.
    notify: async () => (MOCK_NOTIFICATIONS === "granted" ? { delivered: true } : { delivered: false, reason: MOCK_NOTIFICATIONS === "blocked" ? "denied" : "unsupported" }),
    dismissNotification: async () => {},
    setBadgeCount: async () => {},
    notificationPermission: async () => MOCK_NOTIFICATION_PERMISSION,
    requestNotificationPermission: async () => MOCK_NOTIFICATION_PERMISSION,
    openNotificationSettings: async () => true,
    onEvent: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return {
    setLiveSnapshot(snapshot: LiveSnapshot): void {
      liveSnapshots.set(snapshot.session.id, snapshot)
      acpSessions.set(snapshot.session.id, snapshot.session)
    },
  }
}

/** What Claude's `/context` itemizes, scaled to the session's reading. */
function mockClaudeBreakdown(used: number, size: number): ContextBreakdown {
  const fixed = { system: 3_100, tools: 14_600, mcp: 9_800, memory: 2_400, agents: 900 }
  const messages = Math.max(0, used - Object.values(fixed).reduce((sum, tokens) => sum + tokens, 0))
  const buffer = Math.round(size * 0.165)
  return {
    used,
    size,
    categories: [
      { name: "System prompt", tokens: fixed.system, kind: "used" },
      { name: "System tools", tokens: fixed.tools, kind: "used" },
      { name: "MCP tools", tokens: fixed.mcp, kind: "used" },
      { name: "Custom agents", tokens: fixed.agents, kind: "used" },
      { name: "Memory files", tokens: fixed.memory, kind: "used" },
      { name: "Messages", tokens: messages, kind: "used" },
      { name: "Free space", tokens: Math.max(0, size - used - buffer), kind: "free" },
      { name: "Autocompact buffer", tokens: buffer, kind: "buffer" },
    ],
    items: [
      { group: "mcp", name: "linear", tokens: 6_200 },
      { group: "mcp", name: "github", tokens: 3_600 },
      { group: "memory", name: "~/project/CLAUDE.md", tokens: 1_700 },
      { group: "memory", name: "~/.claude/CLAUDE.md", tokens: 700 },
    ],
  }
}

/** Effort levels in the catalog's words (`model-catalog.ts`): "Medium", "Extra high". */
const mockEffort = (current: string, values: string[]) => ({
  kind: "select" as const,
  id: "effort",
  label: "Reasoning",
  role: "reasoning" as const,
  current,
  values: values.map((value) => ({ value, label: value === "xhigh" ? "Extra high" : value.charAt(0).toUpperCase() + value.slice(1) })),
})
const mockFast = {
  kind: "boolean" as const,
  id: "fast",
  label: "Fast mode",
  role: "speed" as const,
  current: false,
}
/** A fast switch the model has, but can't use here, as Claude Code reports Opus 5.6 off Google Cloud. */
const mockNoFast = { ...mockFast, disabledReason: "Fast mode is not available for this model." }
const mockPlan = {
  kind: "boolean" as const,
  id: "plan",
  label: "Plan mode",
  role: "plan" as const,
  current: false,
}
const mockContext = (current: string, values: string[]) => ({
  kind: "select" as const,
  id: "context",
  label: "Context",
  role: "context" as const,
  current,
  values: values.map((value) => ({ value, label: value.toUpperCase() })),
})
const mockModel = (
  id: string,
  label: string,
  options: (ReturnType<typeof mockEffort> | ReturnType<typeof mockContext> | typeof mockFast | typeof mockNoFast | typeof mockPlan)[] = [],
  contextWindow?: number
) => ({ id, label, options, contextWindow })

/** Catalogs shaped like the real harnesses report, so fixture pickers read true. */
const MOCK_PROFILES = [
  {
    id: "claude",
    label: "Claude Code",
    available: true,
    transport: "acp" as const,
    defaultModel: "claude-opus-5-6",
    settings: { model: "claude-opus-5-6" },
    models: [
      // As Claude Code 2.1.356 reports Opus 5.6 off Google Cloud: it starts at medium and has no fast lane there.
      mockModel("claude-opus-5-6", "Opus 5.6", [mockEffort("medium", ["low", "medium", "high", "xhigh", "max"]), mockNoFast], 1_000_000),
      mockModel("claude-opus-5-5", "Opus 5.5", [mockEffort("medium", ["low", "medium", "high", "xhigh", "max"]), mockFast], 1_000_000),
      mockModel("claude-fable-5-2", "Fable 5.2", [mockEffort("high", ["low", "medium", "high", "xhigh", "max"]), mockFast], 1_000_000),
      mockModel("claude-sonnet-5-6", "Sonnet 5.6", [mockEffort("medium", ["low", "medium", "high", "xhigh", "max"])], 1_000_000),
      mockModel("opus[1m]", "Opus 5", [mockEffort("high", ["low", "medium", "high", "xhigh", "max"]), mockFast], 1_000_000),
      mockModel("claude-fable-5-1", "Fable 5.1", [mockEffort("high", ["low", "medium", "high", "xhigh", "max"])], 1_000_000),
      mockModel("claude-sonnet-5", "Sonnet 5", [mockEffort("medium", ["low", "medium", "high"])], 400_000),
      { ...mockModel("claude-sonnet-5-5", "Sonnet 5.5", [], 1_000_000), unavailable: "This version of Claude Code doesn't support it yet. Update Claude Code to use it." },
      mockModel("claude-haiku-4-5", "Haiku 4.5", [], 200_000),
    ],
  },
  {
    id: "codex",
    label: "Codex",
    available: true,
    transport: "app-server" as const,
    defaultModel: "gpt-5.6-sol",
    settings: { model: "gpt-5.6-sol" },
    models: [
      mockModel("gpt-6.1-sol", "GPT-6.1 Sol", [mockEffort("low", ["low", "medium", "high", "xhigh", "max", "ultra"]), mockFast]),
      mockModel("gpt-6-astra", "GPT-6 Astra", [mockEffort("high", ["low", "medium", "high", "xhigh"]), mockFast]),
      mockModel("gpt-6-luna", "GPT-6 Luna", [mockEffort("medium", ["low", "medium", "high", "xhigh", "max"]), mockFast]),
      mockModel("gpt-5.6-sol", "GPT-5.6 Sol", [mockEffort("medium", ["low", "medium", "high", "xhigh", "max", "ultra"]), mockFast]),
      mockModel("gpt-5.6-terra", "GPT-5.6 Terra", [mockEffort("medium", ["low", "medium", "high"])]),
      mockModel("gpt-5.6-luna", "GPT-5.6 Luna", [mockEffort("low", ["low", "medium"])]),
      mockModel("gpt-5.5", "GPT-5.5", [mockEffort("medium", ["low", "medium", "high"])]),
    ].map((model) => ({ ...model, options: [...model.options, mockPlan] })),
  },
  {
    id: "cursor",
    label: "Cursor",
    available: true,
    transport: "acp" as const,
    defaultModel: "claude-fable-5",
    settings: { model: "claude-fable-5" },
    models: [
      mockModel("claude-fable-5", "Claude Fable 5", [mockContext("1m", ["300k", "1m"]), mockEffort("high", ["low", "medium", "high", "xhigh", "max"])]),
      mockModel("auto-smart", "Auto"),
      mockModel("composer-2.5", "Composer 2.5", [mockFast]),
      mockModel("claude-opus-5-5", "Claude Opus 5.5", [mockContext("1m", ["300k", "1m"]), mockEffort("medium", ["low", "medium", "high", "xhigh", "max"]), mockFast]),
      mockModel("gpt-5.6-sol", "GPT-5.6 Sol", [mockContext("1m", ["272k", "1m"]), mockEffort("medium", ["low", "medium", "high"]), mockFast]),
      mockModel("grok-4.7", "Grok 4.7", [mockEffort("high", ["low", "medium", "high", "xhigh"]), mockFast]),
    ].map((model) => ({ ...model, options: [...model.options, mockPlan] })),
  },
  {
    id: "grok",
    label: "Grok Build",
    available: true,
    transport: "acp" as const,
    defaultModel: "grok-4.7",
    settings: { model: "grok-4.7" },
    models: [
      mockModel("grok-4.7", "Grok 4.7", [mockEffort("high", ["low", "high"])]),
      mockModel("grok-4.7-build-fast", "Grok 4.7 Build Fast"),
      mockModel("grok-4.6", "Grok 4.6"),
      mockModel("grok-4.5", "Grok 4.5"),
    ],
  },
  {
    id: "devin",
    label: "Devin",
    available: true,
    transport: "acp" as const,
    defaultModel: "adaptive",
    settings: { model: "adaptive" },
    models: [
      mockModel("adaptive", "Adaptive"),
      mockModel("swe-2", "SWE-2", [mockEffort("medium", ["medium", "high", "max"])]),
      mockModel("gpt-6-astra", "GPT-6 Astra", [mockEffort("high", ["low", "medium", "high"])]),
      mockModel("gpt-6-luna", "GPT-6 Luna", [mockEffort("medium", ["none", "low", "medium", "high", "xhigh", "max"]), mockFast]),
    ],
  },
  {
    id: "opencode",
    label: "OpenCode",
    available: true,
    transport: "acp" as const,
    defaultModel: "opencode/x-preview-f-free",
    settings: { model: "opencode/x-preview-f-free" },
    models: [
      mockModel("opencode/x-preview-f-free", "Ox Alpha Free (Unlimited)", [mockEffort("high", ["minimal", "low", "medium", "high", "xhigh"])]),
      mockModel("openai/gpt-5.4", "GPT-5.4", [mockEffort("medium", ["low", "medium", "high"])]),
      mockModel("anthropic/claude-opus-5-5", "Claude Opus 5.5"),
    ],
  },
  {
    id: "antigravity",
    label: "Antigravity",
    available: true,
    transport: "acp" as const,
    defaultModel: "gemini-3-pro",
    settings: { model: "gemini-3-pro" },
    models: [mockModel("gemini-3-pro", "Gemini 3 Pro"), mockModel("gemini-3-flash", "Gemini 3 Flash")],
  },
]

interface MockModes {
  modes: LiveSessionMode[]
  defaultMode: string
}

/** Access ladders shaped like the real harnesses declare them, plan included where they plan by mode. */
const MOCK_MODES = new Map<string, MockModes>([
  ["claude", {
    defaultMode: "default",
    modes: [
      { id: "default", name: "Default", access: "ask" },
      { id: "acceptEdits", name: "Accept edits", access: "edits" },
      { id: "plan", name: "Plan", access: "plan" },
      { id: "bypassPermissions", name: "Bypass permissions", access: "full" },
    ],
  }],
  ["opencode", {
    defaultMode: "build",
    modes: [
      { id: "build", name: "Build", access: "full" },
      { id: "plan", name: "Plan", access: "plan" },
    ],
  }],
  ["grok", {
    defaultMode: "access:ask",
    modes: [
      { id: "plan", name: "Plan", access: "plan", enforcement: "provider" },
      { id: "access:ask", name: "Ask before acting", access: "ask", enforcement: "launch" },
      { id: "access:auto", name: "Auto review", access: "auto", enforcement: "launch" },
      { id: "access:full", name: "Full access", access: "full", enforcement: "launch" },
    ],
  }],
  ["devin", {
    defaultMode: "accept-edits",
    modes: [
      { id: "accept-edits", name: "Code", access: "edits" },
      { id: "ask", name: "Ask", access: "chat" },
      { id: "plan", name: "Plan", access: "plan" },
      { id: "bypass", name: "Bypass Permissions", access: "full" },
    ],
  }],
])

interface MockPlanApproval {
  request: Omit<LivePermissionRequest, "id" | "sessionId" | "implementsPlan">
  approve: string
  /** The mode the harness moves to once the plan is approved. */
  after: string
}

/** Each harness's own plan approval, as its adapter presents it; OpenCode's plan is its reply and asks nothing. */
const MOCK_PLAN_APPROVALS = new Map<string, MockPlanApproval>([
  ["claude", {
    approve: "allow_once",
    after: "acceptEdits",
    request: {
      title: "Start implementing the proposed plan?",
      kind: "ExitPlanMode",
      options: [
        { optionId: "allow_once", name: "Approve plan", kind: "allow_once" },
        { optionId: "reject_once", name: "Keep planning", kind: "reject_once" },
      ],
    },
  }],
  ["grok", {
    approve: "approved",
    after: "access:ask",
    request: {
      title: "Build the proposed plan?",
      kind: "switch_mode",
      options: [
        { optionId: "approved", name: "Yes, build it", kind: "allow_once" },
        { optionId: "keep-planning", name: "No, keep planning", kind: "reject_once" },
        { optionId: "abandoned", name: "Abandon the plan", kind: "reject_always" },
      ],
    },
  }],
  ["devin", {
    approve: "plan_accept_edits",
    after: "accept-edits",
    request: {
      title: "Exit plan mode",
      kind: "switch_mode",
      options: [
        { optionId: "plan_normal", name: "Yes, implement plan", kind: "allow_once" },
        { optionId: "plan_accept_edits", name: "Yes, implement plan and accept edits", kind: "allow_once" },
        { optionId: "plan_bypass", name: "Yes, implement plan and bypass permissions", kind: "allow_once" },
        { optionId: "reject_once", name: "No, plan needs changes", kind: "reject_once" },
      ],
    },
  }],
])

let mockPlans = 0

/** "Ask me some questions": a question form of four, one of each shape the card steps through. */
function mockQuestions(session: LiveSessionState, request: LiveRequest): LivePermissionRequest {
  return {
    id: `questions-${request.id}`,
    sessionId: session.id,
    title: "Before I change the retry logic",
    kind: "other",
    options: [],
    questions: [
      { id: "scope", header: "Scope", question: "Which part should the change cover?", isSecret: false, allowOther: false, options: [
        { label: "Only the retry module", description: "src/net/retry.ts and its test" },
        { label: "Every caller", description: "The webhooks and the sync job too" },
      ] },
      { id: "backoff", header: "Backoff", question: "How should waits between attempts grow?", isSecret: false, allowOther: true, options: [
        { label: "Exponential", description: "1s, 2s, 4s, with jitter" },
        { label: "Linear", description: "1s, 2s, 3s" },
        { label: "Fixed", description: "1s every time" },
      ] },
      { id: "checks", header: "Checks", question: "Which checks should run before I call it done?", isSecret: false, allowOther: false, valueType: "string-array", options: [
        { label: "Unit tests", description: "" },
        { label: "Lint", description: "" },
        { label: "Typecheck", description: "" },
      ] },
      { id: "name", header: "Branch", question: "What should the branch be called?", isSecret: false, allowOther: false, options: [] },
    ],
  }
}

/** "Ask me about the wake barrier", or "Ask me one question": a question form as an agent words it (`mock-questions.ts`). */
function mockAskedForm(session: LiveSessionState, request: LiveRequest, title: string, questions: LiveInputQuestion[]): LivePermissionRequest {
  return { id: `questions-${request.id}`, sessionId: session.id, title, kind: "other", options: [], questions }
}

interface MockReply {
  updates: LiveUpdate[]
  permission?: LivePermissionRequest
  /** Approvals asked with `permission`, as parallel tool calls ask them; answered in turn after it. */
  alsoAsked?: LivePermissionRequest[]
  /** The reply edited files: its request gets checkpoints either side, as the host saves them, for `liveTurnChanges`. */
  changed?: boolean
}

/** Checkpoints either side of a turn in `scope`, both saved. */
function mockTurnSnapshots(scope: string, rewind?: "shared" | "refused"): NonNullable<LiveRequest["snapshots"]> {
  const snapshot = (createdAt: number) => ({ kind: "ready" as const, snapshot: { id: crypto.randomUUID(), scope, createdAt, files: 2, ...rewind === "shared" && { shared: [crypto.randomUUID()] } } })
  if (rewind === "refused") return { before: snapshot(Date.now() - 1_000), after: { kind: "unavailable", reason: "Resolve this workspace's merge conflicts before a checkpoint can be taken." } }
  return { before: snapshot(Date.now() - 1_000), after: snapshot(Date.now()) }
}

/** A rewind's preview with the journal's writers: this Thread's files, the person's save, and another Thread's. */
function mockRewindPreview(target: WorkspaceSnapshot, thread: string, named: (thread: string, title: string) => void): RewindPreview {
  const other = "mock-thread-retry-tests"
  named(other, "Fix the flaky retry test")
  const writers = {
    "src/components/session-rail.tsx": [{ kind: "thread", thread, sure: true }],
    "src/state/session-store.ts": [{ kind: "thread", thread, sure: true }],
    "src/net/retry.test.ts": [{ kind: "thread", thread: other, sure: true }],
    "src/net/retry.ts": [{ kind: "thread", thread: other, sure: true }, { kind: "thread", thread, sure: false }],
    "README.md": [{ kind: "person" }],
  } satisfies FileWriters
  const changedFiles = Object.keys(writers)
  return { target, current: { ...target, id: crypto.randomUUID(), createdAt: Date.now() }, changedFiles, changedFileCount: changedFiles.length, stagingChanged: false, writers }
}

/** A planning turn answers with a Markdown plan, and waits on the harness's own plan approval where it has one. */
/** What the fixture's side question answers: the rail audit the fixture conversation shows. */
function mockSideAnswer(question: string, earlier: readonly SideExchange[]): { kind: "answered"; text: string } | { kind: "failed"; error: string } {
  if (/\bfail/i.test(question)) return { kind: "failed", error: "The answer stopped partway: the provider closed the connection." }
  if (/in detail|walk me through/i.test(question)) return {
    kind: "answered",
    text: [
      "The rail called `useSession((state) => state)`, so its selector returned the **whole store object**.",
      "",
      "1. Every streamed token replaces the store object, because the store never mutates in place.",
      "2. The hook compares the selected value by identity, sees a new object each time, and re-renders the rail.",
      "3. The rail rebuilds every session row, even though none of them changed.",
      "",
      "Selecting `state.sessions` returns the same array until the session list itself changes, so a token no longer reaches the rail at all.",
    ].join("\n"),
  }
  if (/re-?render|rail|token/i.test(question)) return {
    kind: "answered",
    text: [
      "Because the rail selected the **entire store object**:",
      "",
      "```ts",
      "const sessions = useSession((state) => state)",
      "```",
      "",
      "Each streamed token makes a new store object, so the rail saw a change every time. Selecting `state.sessions` alone means it only wakes when the session list changes.",
    ].join("\n"),
  }
  if (/other|else|left|still/i.test(question)) return {
    kind: "answered",
    text: earlier.length
      ? "Only the **status bar**. It reads five scalars from the store and could collapse them into one shallow-compared selector. `chat-pane.tsx` had the same pattern, but this change deletes it."
      : "The status bar reads five scalars and could collapse them into one shallow-compared selector.",
  }
  return { kind: "answered", text: `That hasn't come up in this conversation yet, so I can't say. Ask the agent once its turn ends.` }
}

/** The mock project's review: Codex names files by absolute path, the others relative to the project. */
function mockReviewReport(root?: string): ReviewReport {
  const at = (path: string) => root ? `${root}/${path}` : path
  return {
    summary: "The retry policy is sound, but it ignores the server's own back-off, and the upload queue can resend a canceled upload.",
    findings: [
      {
        title: "Retries ignore the server's Retry-After header",
        body: "`retry.ts` backs off on its own schedule, so a 429 that asks for 30 seconds is retried after 2. The upload queue then spends its third attempt early and drops the file.",
        path: at("src/net/retry.ts"), line: 42, endLine: 48, priority: 1,
      },
      {
        title: "A canceled upload is sent again",
        body: "`cancel()` clears the timer but leaves the entry in `pending`, so the next retry tick sends it.",
        path: at("src/upload/queue.ts"), line: 88, priority: 2,
      },
      {
        title: "No test covers the last retry",
        body: "`retry.test.ts` stops at the second attempt; the give-up path after the third has no test.",
        path: at("src/net/retry.test.ts"), line: 12, priority: 3,
      },
    ],
  }
}

function mockReply(
  session: LiveSessionState,
  request: LiveRequest,
  tuning: SessionSettings | undefined
): MockReply {
  const user: LiveUpdate = { kind: "user", requestId: request.id, text: request.text, ...request.attachments.length && { attachments: drawnAttachments(request.attachments) } }
  if (/ask me some questions/i.test(request.text))
    return { updates: [user, { kind: "text", text: "A few things before I change the retry logic." }], permission: mockQuestions(session, request) }
  if (/ask me about the wake barrier/i.test(request.text))
    return { updates: [user, { kind: "text", text: "Three decisions before I write the wake barrier." }], permission: mockAskedForm(session, request, WAKE_QUESTIONS_TITLE, WAKE_QUESTIONS) }
  if (/ask me one question/i.test(request.text))
    return { updates: [user, { kind: "text", text: "One thing first." }], permission: mockAskedForm(session, request, "Claude has a question", PORT_QUESTION) }
  if (/ask to open a link/i.test(request.text))
    return {
      updates: [user, { kind: "text", text: "The docs server needs you to sign in on its page." }],
      permission: {
        id: `approval-${request.id}`, sessionId: session.id, title: "docs: Sign in to the docs server", kind: "fetch",
        link: { url: "https://example.com/sign-in", opens: "open" },
        options: [{ optionId: "open", name: "Open link", kind: "allow_once" }, { optionId: "decline", name: "Decline", kind: "reject_once" }],
      },
    }
  if (/ask three at once/i.test(request.text)) {
    const options = [{ optionId: "allow", name: "Allow once", kind: "allow_once" as const }, { optionId: "deny", name: "Deny", kind: "reject_once" as const }]
    const [permission, ...alsoAsked] = ["npm test -- --run src/net", "npm run lint", "git diff --stat"].map((title, index) => ({ id: `approval-${request.id}-${index}`, sessionId: session.id, title, kind: "execute" as const, options }))
    return { updates: [user, { kind: "text", text: "Checking three things in parallel." }], permission, alsoAsked }
  }
  if (/ask before running/i.test(request.text))
    return {
      updates: [user, { kind: "text", text: "I'll run the suite to check the retry change." }],
      permission: {
        id: `approval-${request.id}`, sessionId: session.id, title: "npm test -- --run src/net", kind: "execute",
        options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }, { optionId: "always", name: "Always allow", kind: "allow_always" }, { optionId: "deny", name: "Deny", kind: "reject_once" }],
      },
    }
  const planning = tuning?.options?.plan === true ||
    session.modes.some((mode) => mode.id === session.currentMode && mode.access === "plan")
  if (!planning && /how do i run the checks/i.test(request.text)) return { updates: [user, { kind: "text", text: [
    "Install once, then run the checks from the project folder:",
    "",
    "```bash",
    "npm ci",
    "npm run lint",
    "```",
    "",
    "The rail's suite on its own, as it ran here:",
    "",
    "```console",
    "$ npm run test:rail",
    "",
    "> mako@0.1.0 test:rail",
    "> tsx scripts/test-rail.ts",
    "",
    "rail: 42 passed",
    "```",
    "",
    "The selector it changed:",
    "",
    "```ts",
    "const sessions = useSession((state) => state.sessions)",
    "```",
  ].join("\n") }] }
  if (!planning && /re-?renders? on every token/i.test(request.text)) return { updates: [user, { kind: "text", text: [
    "The rail selected the entire store object, so every streamed token re-rendered it:",
    "",
    "```ts",
    "const sessions = useSession((state) => state)",
    "```",
    "",
    "I changed it to select only `state.sessions`. The status bar reads five scalars the same way; I'll look at it next.",
  ].join("\n") }], changed: true }
  if (!planning) return { updates: [user, { kind: "text", text: `Finished: ${request.text}` }] }
  const id = `mock-plan-${++mockPlans}`
  const subject = request.text.replace(/\s+/g, " ").trim().slice(0, 60) || "the change"
  const text = [
    `# Plan: ${subject}`,
    "",
    "## Context",
    "The composer resolves settings per target; the change touches the state layer and one control, nothing in the host.",
    "",
    "## Steps",
    "1. Add the state in `src/state/` with a pure mapping and tests for each harness shape.",
    "2. Wire the control into the composer's routing row, beside access, and write the new value through `/Users/you/mako/src/components/composer/use-composer-settings.ts` so every target resolves it once.",
    "3. Cover the edge cases: a session that is starting, a launch-only mode, a failed start.",
    "4. Keep the native mode in step: when the harness reports its own mode change, follow it instead of re-sending ours.",
    "",
    "## Files",
    "- `src/state/composer-settings.ts`: the mapping and its target resolution",
    "- `src/components/composer/composer-routing.tsx`: the control beside access",
    "- `scripts/test-composer-settings.ts`: one case per harness shape",
    "",
    "## Risks",
    "- A harness that only accepts the mode at launch: the control locks once the session runs, and says why.",
    "- Two windows changing the same session: the host's value wins and both windows follow it.",
    "",
    "## Verification",
    "- `npm run lint` and `npm run typecheck`",
    "- The plan and approval suites, then a look in the dev desk",
  ].join("\n")
  const updates: LiveUpdate[] = [
    user,
    { kind: "proposed-plan", id, text, status: "proposed", replace: true },
  ]
  const approval = MOCK_PLAN_APPROVALS.get(session.harness)
  if (!approval) return { updates }
  return {
    updates,
    permission: {
      ...approval.request,
      id: `approval-${id}`,
      sessionId: session.id,
      implementsPlan: { plan: id, approve: approval.approve },
    },
  }
}

const MOCK_FAILURES = new Map<ProviderFailureKind, string>([
  ["rate-limited", "429 {\"type\":\"error\",\"error\":{\"type\":\"rate_limit_error\",\"message\":\"This request would exceed your account's rate limit. Please try again later.\"}}"],
  ["auth", "401 {\"type\":\"error\",\"error\":{\"type\":\"authentication_error\",\"message\":\"OAuth token has expired. Please obtain a new token or refresh your existing token.\"}}"],
  ["context-exhausted", "400 {\"type\":\"error\",\"error\":{\"type\":\"invalid_request_error\",\"message\":\"prompt is too long: 213456 tokens > 200000 maximum\"}}"],
  ["transcript-rejected", "400 {\"type\":\"error\",\"error\":{\"type\":\"invalid_request_error\",\"message\":\"messages.14: `tool_use` ids were found without `tool_result` blocks immediately after: toolu_01Q8\"}}"],
  ["provider-unavailable", "500 {\"type\":\"error\",\"error\":{\"type\":\"api_error\",\"message\":\"Internal server error\"}}"],
  ["network", "request to https://api.anthropic.com/v1/messages failed, reason: socket hang up"],
  ["plan", "402 Payment Required: your credit balance is too low to access the Anthropic API."],
  ["launch-failed", "claude exited with code 1 during initialize: Error: invalid MCP config at .mcp.json: servers.linear.command must be a string"],
  ["launch-stalled", "Claude Code produced no output for 20s during session/new (initialize had finished; the process is alive)"],
  ["missing-folder", "/Users/you/mako-feature no longer exists. Open this in a folder that exists."],
  ["wrong-account", "This agent is signed in as sam@work.dev, not you@mako.dev, the account this session started with."],
  ["session-lost", "Session not found: 3f1c9a2e-5b7d-4e0a-9c11-2d4f6a8b0e13"],
  ["keychain-denied", "This Mac's keychain refused this login (security exited 51). Send again, and when macOS asks, unlock the keychain or choose Always Allow."],
  ["unknown", "The agent ended the turn without a result."],
])

/** The folder hold a mock message asks for, by its words; see the livePrompt branch that plays it. */
function mockFolderGone(text: string, cwd: string): FolderHold | undefined {
  const at = Date.now()
  if (/the folder is gone/i.test(text)) return { path: MOCK_MOVED_PROJECT, gone: { kind: "moved" }, at }
  if (/the project moved/i.test(text)) return { path: MOCK_RETURN_WORKTREE, gone: { kind: "moved", project: MOCK_MOVED_PROJECT }, at }
  if (/the worktree is gone/i.test(text)) return { path: MOCK_RETURN_WORKTREE, gone: { kind: "worktree", branch: "mako/retry-billing-webhooks", why: `Git couldn't add it to ${MOCK_MOVED_PROJECT}: another Git process holds the repository's lock (index.lock).` }, at }
  if (/the disk is unplugged/i.test(text)) return { path: `/Volumes/Work/Code/${cwd.split("/").filter(Boolean).at(-1) ?? "billing-api"}`, gone: { kind: "volume", volume: "/Volumes/Work" }, at }
  return undefined
}

/** The failure a mock message asks for, by its words; see the livePrompt branch that plays it. */
function mockFailure(text: string): { kind: ProviderFailureKind | "uncertain" | "host-quit"; error?: string; started: boolean; unsent: boolean; limit?: number } | undefined {
  if (/hit the usage limit/i.test(text)) {
    const reset = new Date()
    reset.setHours(reset.getHours() + 2, 40, 0, 0)
    return { kind: "rate-limited", error: "Claude AI usage limit reached|" + Math.floor(reset.getTime() / 1000), started: false, unsent: false, limit: reset.getTime() }
  }
  if (/lose the reply/i.test(text)) return { kind: "uncertain", started: true, unsent: false }
  if (/quit mid-?turn/i.test(text)) return { kind: "host-quit", started: true, unsent: false }
  const named = /^fail as ([a-z-]+)/i.exec(text.trim())?.[1]
  const kind = PROVIDER_FAILURE_KINDS.find((candidate) => candidate === named)
  if (!kind) return undefined
  return { kind, error: MOCK_FAILURES.get(kind), started: /after it started/i.test(text), unsent: kind === "missing-folder" || kind === "wrong-account" || kind === "launch-failed" || kind === "keychain-denied" }
}

/** fseventsd as `?app=fseventsd` and `?app=fseventsd-restarted` read it, and healthy for every other scene. */
function mockFileEventsService(scene: string | null): FileEventsService {
  const now = Date.now()
  const GB = 1024 ** 3
  const MB = 1024 ** 2
  const context = { watched: 6, streams: 7, childStarts: 0, turnsRunning: 2, wakes: 0 }
  // A day of samples, every 15 minutes, of a daemon that has grown for a month and is still growing.
  const degradedDay: FileEventsSample[] = Array.from({ length: 96 }, (_, index) => ({
    at: now - (96 - index) * 15 * 60_000,
    pid: 338,
    residentBytes: Math.round((9.8 + (0.7 * index) / 95) * GB),
    lagMs: 2_350 + ((index * 37) % 500),
    beats: 6,
    state: "degraded",
    context: { ...context, turnsRunning: index % 5, wakes: index === 40 ? 1 : 0 },
  }))
  if (scene === "fseventsd")
    return {
      state: "degraded",
      degraded: { since: now - 47 * 60_000, lag: true, memory: true },
      lagMs: 2_600,
      slowestMs: 4_200,
      beats: 6,
      pid: 338,
      residentBytes: Math.round(10.5 * GB),
      readAt: now - 20_000,
      history: degradedDay,
      notice: true,
    }
  if (scene === "fseventsd-restarted") {
    const at = now - 40_000
    return {
      state: "healthy",
      lagMs: 54,
      slowestMs: 61,
      beats: 5,
      pid: 19_513,
      residentBytes: Math.round(8.2 * MB),
      readAt: now - 5_000,
      notice: false,
      settlingUntil: now + 9 * 60_000,
      history: [
        ...degradedDay.slice(-5),
        { at, pid: 19_513, residentBytes: Math.round(8.2 * MB), lagMs: 54, beats: 5, state: "healthy", why: "restarted", context },
      ],
      restart: {
        at,
        outcome: "restarted",
        before: { lagMs: 2_600, residentBytes: Math.round(10.5 * GB) },
        after: { lagMs: 54, residentBytes: Math.round(8.2 * MB) },
        evidence: "/Users/mock/Library/Application Support/Mako/crashes/fseventsd-2026-11-03T22-41-07-512Z",
      },
    }
  }
  return {
    state: "healthy",
    lagMs: 52,
    slowestMs: 66,
    beats: 6,
    pid: 19_513,
    residentBytes: Math.round(11.8 * MB),
    readAt: now - 30_000,
    notice: false,
    history: Array.from({ length: 96 }, (_, index) => ({
      at: now - (96 - index) * 15 * 60_000,
      pid: 19_513,
      residentBytes: Math.round((8.4 + (3.4 * index) / 95) * MB),
      lagMs: 48 + ((index * 13) % 18),
      beats: 6,
      state: "healthy" as const,
      context: { ...context, turnsRunning: index % 4 },
    })),
  }
}

/** The browser mock's project: the paths its `listFiles` names, browsable and searchable as a host's index is. */
const MOCK_PATHS = ["src/components/composer/composer.tsx", "src/components/rail/session-rail.tsx", "src/components/transcript/turn.tsx", "src/state/store.ts", "src/state/session.ts", "src/index.css", "electron/host.ts", "electron/shared.ts", "package.json", "README.md"]
let mockIndex: FileIndexCore | undefined
function mockFileIndex(): FileIndexCore {
  mockIndex ??= new FileIndexCore(MOCK_PATHS)
  return mockIndex
}
function mockGrep(query: string): FileGrepResults {
  return { query, files: [{ path: "src/state/session.ts", lines: [{ line: 1, text: `// ${query}` }], more: 0 }], total: 1, more: false, ms: 1 }
}

/** Every place of the account, as a fixture account keeps them: this Mac, a cloud machine a Fin ran on, and plans. */
export function mockAccountUsage(now: number, verified = false): AccountUsageAnswer {
  const hour = Math.floor(now / 3_600_000)
  return {
    ...(verified && { verifiedLimits: [{
      harness: "claude", portableIdentity: "c".repeat(64), source: "Studio Mac",
      readAt: now - 420_000, validUntil: now + 60_000,
      windows: [{ usedPercent: 27, windowMinutes: 300, resetsAt: now + 3_600_000 }],
    }] }),
    places: [
      { id: "device-mac", kind: "device", digest: { name: "Studio Mac", at: now - 120_000, sources: ["Claude Code", "Codex"], hours: [[hour - 30, 0, 4_200_000, 3.12, 0, 41], [hour - 2, 1, 1_900_000, 1.4, 1.4, 12]], limits: [{ harness: "claude", account: "you@example.com", plan: "max", readAt: now - 120_000, windows: [{ usedPercent: 38, windowMinutes: 300, resetsAt: now + 2 * 3_600_000 }, { usedPercent: 61, windowMinutes: 10_080, resetsAt: now + 3 * 86_400_000 }] }] } },
      { id: "machine:m-0123456789abcdef", kind: "machine", digest: { name: "Cloud machine", at: now - 600_000, sources: ["Claude Code"], hours: [[hour - 5, 0, 2_600_000, 2.05, 0, 23]], limits: [] } },
    ],
  }
}
