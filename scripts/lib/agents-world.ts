import { threadHistoryTools } from "@mako/host/conversations/thread-history"
import { launchContext } from "@mako/host/base/execution-context"
import { ProviderFailureError, providerTextEvidence } from "@mako/host/contracts/provider-failure"
import type { ProviderFailureEvidence } from "@mako/host/contracts/provider-failure-evidence"
import { randomUUID } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { EntrySchema, type Entry } from "@mako/sessions/entries"
import type { ThreadPage, ThreadRef } from "@mako/sessions"
import type { SessionModel, SessionSettings } from "@mako/sessions/settings"
import type { PromptAttachment } from "@mako/host/contracts/providers-acp"
import type { HarnessLimit } from "@mako/host/contracts/account-usage"
import type { AccountContinuation, FallbackConnection } from "@mako/host/contracts/fin-fallback"
import type { UsageLimit } from "@mako/sessions/events"
import { ExecutionAccountChanged, ExecutionIdentityMismatch } from "@mako/host/harnesses/accounts"
import { withExecutionAdmission, type AccountAdmission } from "@mako/host/harnesses/execution-admission"
import { FIN_LOGIN_PREFIX, finLoginName, type FinPolicy, type RunOut } from "@mako/host/contracts/fin-tuning"
import type { LiveStartOptions } from "@mako/host/contracts/live-conversations"
import { HostJobs } from "@mako/host/base/host-jobs"
import { HostCallInputs } from "@mako/host/contracts/host-call-inputs"
import { ACCESS_TIERS, accessModeId, type AccessTier } from "@mako/host/contracts/access"
import type { AgentCaller, TreeBudget } from "@mako/host/contracts/agents"
import type { ProviderBinding, ResumeVerdict } from "@mako/host/contracts/conversation-control"
import { assessResumeEvidence } from "@mako/host/harnesses/native-continuation"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { LivePermissionRequest, LivePermissionResponse, LiveSessionMode, LiveSessionState, LiveSessionUsage, TokenCounts } from "@mako/host/contracts/providers-acp"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { ProcessReads } from "@mako/host/conversations/agent-runs"
import { Agents } from "@mako/host/conversations/agents"
import { ROOM_WATCH_JOB } from "@mako/host/conversations/fin-room"
import type { AgentsDeps } from "@mako/host/conversations/agent-deps"
import { Apexes } from "@mako/host/conversations/apexes"
import { ContextRoom } from "@mako/host/conversations/context-room"
import { LeadNotes } from "@mako/host/conversations/lead-notes"
import { withoutShared } from "@mako/host/contracts/shared-notes"
import type { HarnessProfiles } from "@mako/host/harnesses/harness-profiles"
import { continueOn, type ContinueOn } from "@mako/host/conversations/continue-on"
import { carriedTuning } from "@mako/host/harnesses/harness-models"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import type { AdmittedLiveDriver, ProviderLiveDriver, ProviderSteerResult, SteerCapability } from "@mako/host/harnesses/live-driver"
import { handOff } from "@mako/host/harnesses/prompt-dispatch"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import { ThreadStore } from "@mako/host/threads/store"
import { fixtureResume, noCapabilities } from "../fixtures/driver-capabilities.ts"
import type { NativeTurnReader } from "@mako/host/harnesses/native-turn"
import type { WorktreeRestored } from "@mako/host/contracts/thread-worktrees"

/** The host's jobs without the engine's room watch. */
class WithoutRoomWatch extends HostJobs {
  override every(...[name, ...rest]: Parameters<HostJobs["every"]>): () => void {
    return name === ROOM_WATCH_JOB ? () => {} : super.every(name, ...rest)
  }
}

/** The six harnesses, as an Apex or a child runs on them here: each a scripted driver, two of them steering at the next step as Claude's and OpenCode's do. */
export const HARNESSES = ["claude", "codex", "cursor", "grok", "opencode", "devin"] as const
/** Every harness a Thread here can start a Fin on: the six, and Antigravity, which per-harness cases don't run on. */
export const STARTABLE = [...HARNESSES, "antigravity"] as const
/**
 * The harnesses a test's per-harness cases run on: all six, or those `MAKO_TEST_HARNESSES` names (comma-separated), so
 * CI can spread one test's harnesses over several shards. A test still pairs harnesses from all six.
 */
export const TESTED_HARNESSES: readonly (typeof HARNESSES)[number][] = (() => {
  const named = process.env.MAKO_TEST_HARNESSES?.split(",").map((each) => each.trim()).filter(Boolean)
  if (!named?.length) return HARNESSES
  const unknown = named.filter((each) => !HARNESSES.some((harness) => harness === each))
  if (unknown.length) throw new Error(`MAKO_TEST_HARNESSES names no harness ${unknown.join(", ")}; there are ${HARNESSES.join(", ")}`)
  return HARNESSES.filter((harness) => named.includes(harness))
})()
const STEERS_AT_STEP = new Set<string>(["claude", "opencode"])
/** An approval's answers, as ACP harnesses offer them. */
export const APPROVAL_OPTIONS: LivePermissionRequest["options"] = [
  { optionId: "allow", name: "Allow once", kind: "allow_once" },
  { optionId: "always", name: "Always allow", kind: "allow_always" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
]
/** Every access tier, as a harness that offers Mako's modes lists them. */
const MODES = ACCESS_TIERS.map((info) => ({ id: accessModeId(info.tier), name: info.label, access: info.tier }))

/** One turn a scripted model takes: what it was sent, and who it is. */
export interface ScriptedTurn {
  world: AgentsWorld
  conversation: string
  harness: string
  /** What it was asked, without what Mako says of its lead's other Fins (`sharedBlock`), whose words another script may look for; `prompts` has it whole. */
  text: string
  /** Its Session, the caller its tools speak for. */
  caller: AgentCaller
}

/**
 * How a scripted turn ends besides its reply (`AgentsWorld.endWith`): `limit`, its harness's own word that a usage
 * limit refused it (a marker, as a decoder reads one from the native message's fields); `fail`, the turn failed with
 * these words.
 */
export interface ScriptedEnd {
  lastStop?: string
  limit?: UsageLimit
  fail?: string
  failureEvidence?: ProviderFailureEvidence
}

/** What a scripted model does with a turn: its reply, once whatever it calls has answered. `hold` keeps the turn running until it resolves. */
export type Script = (turn: ScriptedTurn) => Promise<string> | string

/** One of a harness's accounts as the world's person keeps it: at its limit until `spentUntil` (null: no reset named). */
export interface WorldAccount {
  unusable?: boolean
  name: string
  portableIdentity?: string
  spentUntil?: number | null
  spentModel?: string
  /** The limit it's out on, as its reading or cooldown names it ("5-hour limit", `HarnessAccounts.limitWindow`). */
  window?: string
}

/** One launch of a harness's session as admission resolved it: the account it ran on, and the native session it resumed. */
export interface WorldLaunch {
  conversation: string
  harness: string
  account: string
  resume?: string
}

export interface WorldOptions {
  profiles?: Pick<HarnessProfiles, "resolveLaunch">
  resolvingLaunch?: (provider: string, account?: string) => Promise<void>
  root: string
  /** Whether the store is one conversation per Thread (`ThreadStoreOptions.oneConversation`); a test may switch it before `restart`. */
  oneConversation?: boolean
  controlInstructions?: ConstructorParameters<typeof LiveConversations>[0]["controlInstructions"]
  /** The store looks for other processes' commits once a turn of the loop, as the host's does (`threads/index.ts`): a bench's cost is then the host's. */
  versionPerTurn?: boolean
  /** Whether a conversation's next request waits before it runs (`LiveDependencies.ownerCheck`), as the host's `ownerHold` says. */
  ownerCheck?: ConstructorParameters<typeof LiveConversations>[0]["ownerCheck"]
  /** The account a fresh launch here is the person's on (`LiveDependencies.publicationOwner`): what its store publishes for. */
  publicationOwner?: string
  script: Script
  /**
   * Whether a Fin whose turn ends with no report is asked once to make one (`AgentsDeps.reportAsks`). Off unless true,
   * so a script written for one turn per Fin keeps its subject.
   */
  reportAsks?: boolean
  /** The `mako` tools each conversation's agent was listed (`AgentsDeps.toolsListed`); absent, every tool counts as listed. */
  toolsListed?: (conversation: string) => ReadonlySet<string> | undefined
  /** Scripted native facts, never a provider/model call. Ordinary fixtures represent a killed, unfinished run. */
  nativeTurn?: NativeTurnReader | false
  nativeInspection?: Extract<ProviderLiveDriver["resume"], { kind: "native" }>["inspect"]
  /** How far a session's record goes, as the host reads it once a turn is quiet or its record is found. */
  checkpoint?: ConstructorParameters<typeof LiveConversations>[0]["checkpoint"]
  budget?: Partial<TreeBudget>
  /** Each event the host sends its windows, as it sends it. */
  events?: (event: HostEvent) => void
  /** What the host keeps of conversations in memory (`LiveDependencies.conversationMemory`); the host's own without it. */
  conversationMemory?: ConstructorParameters<typeof LiveConversations>[0]["conversationMemory"]
  /** How long a harness at rest stays connected before it hibernates (`LiveDependencies.providerIdleMs`). */
  providerIdleMs?: number
  /** This Mac's load as a start reads it (`AgentsDeps.capacity`); a start says nothing of it without one. */
  capacity?: AgentsDeps["capacity"]
  /** What this device's capacity hears from the engine's looks (`AgentsDeps.observeCapacity`). */
  observeCapacity?: AgentsDeps["observeCapacity"]
  /** How many Fins this device runs at once (`AgentsDeps.finLimit`); `DEVICE_CEILING` without it. */
  finLimit?: () => number
  /** While that number is below its usual one, the usual one and why (`AgentsDeps.finLowered`). */
  finLowered?: AgentsDeps["finLowered"]
  /** Runs after a Fin's start has written its edge, before the start answers: a launch slow to reply. */
  replying?: (options: LiveStartOptions) => Promise<void> | void
  /** Runs as a harness is asked to cancel a turn, before the turn stops: a harness slow to stop. */
  cancelling?: (conversation: string) => Promise<void> | void
  /** Runs as a Fin's start prepares its worktree and profile, before its edge is written (`mako:live-start`). */
  preparing?: (options: LiveStartOptions) => Promise<void> | void
  /** Operations this device lends another place's Threads (`AgentsDeps.lent`). */
  lent?: () => number
  /** Takes up what the last host left as the host does, each conversation read in a slice at a time first (`resumed`); at once without it. */
  resumeInSlices?: boolean
  /** The host has begun to stop while it still starts (`ConversationsDeps.stopping`). */
  stopping?: () => boolean
  /** Test override for the wait before Mako continues a turn its exit cut short. */
  autoContinueDelayMs?: number
  /** A harness's real driver in place of its scripted one: a proof that runs that harness's own CLI (`prove-run-out.ts`). */
  real?: Partial<Record<string, ProviderLiveDriver>>
  /** A harness closing a session, awaited before it's closed (a switch retiring its source, say). */
  closing?: (binding: string, harness: string) => Promise<void> | void
  /** Each scripted harness keeps its own transcript on disk, a user entry for each prompt it takes, which `history` reads. */
  transcripts?: true
  /** Awaited before a transcript is read, as a slow store makes it wait. */
  reading?: (path: string) => Promise<void> | void
  /** Runs as a launch applies its mode: after its harness started, before its first message is sent. */
  launching?: (conversation: string) => Promise<void> | void
  /** Every steer is refused, as a harness whose turn moved on refuses one. */
  refuseSteers?: true
  /**
   * No room watch (`ROOM_WATCH_JOB`): what waits for a place starts only from the event that freed it, so a start that
   * comes at all came before the next look, however slow the runner.
   */
  noRoomWatch?: true
  /** A harness's own modes, as its real driver declares them, in place of Mako's tier ids. */
  ladders?: Partial<Record<string, readonly LiveSessionMode[]>>
  /** The Sessions the catalog lists, each one a run a shell may have started: none are followed without it. */
  catalog?: AgentsDeps["catalog"]
  /** The processes a new Session's is looked for among. */
  processes?: ProcessReads
  /** Runs as a harness starts, before its driver names the native session it opened (`native-<conversation>`). */
  starting?: (conversation: string, harness: string) => Promise<void> | void
  /** Hears each prompt and steer as its harness takes it, before its turn goes on: what a killed host's harnesses took stays known. */
  heard?: (heard: Heard) => void
  /** Hears each conversation's work move (`LiveConversations.noteWork`), as the account's row of it is told. */
  workMoved?: (conversation: string) => void
  /** What a new conversation of each harness starts on, as its profile says (Mako's pick). */
  defaults?: Partial<Record<string, SessionSettings>>
  /** Each harness's catalog, as its profile lists it; a harness without one has none read. */
  catalogs?: Partial<Record<string, readonly SessionModel[]>>
  /**
   * A folder's own catalog, where its project lists models of its own (an opencode.json's providers): what a Fin's
   * model is decided by there (`finChoices`), while `catalogs` stays the newest one held from any folder (`catalogOf`).
   */
  folderCatalogs?: Partial<Record<string, readonly SessionModel[]>>
  /** Harnesses whose driver never names where its session's records are: a binding of theirs has no path to resume. */
  unlocated?: readonly string[]
  /** The person's Settings › Models and what they last used, by harness. */
  fins?: { chosen?: Partial<Record<string, SessionSettings>>; used?: Partial<Record<string, SessionSettings>> }
  /** Harnesses whose account in use is at its limit, as `HarnessAccounts.limited` reads them. */
  limits?: Partial<Record<string, HarnessLimit>>
  /** The person's harness order. */
  order?: readonly string[]
  /** The person's rules for Fins, as they stand when read. */
  policy?: () => FinPolicy
  /** Whether a conversation asked to move into its worktree and hasn't yet. */
  movePending?: (conversation: string) => "agent" | "person" | undefined
  /**
   * A harness's steering as its real driver declares it, in place of the world's (Claude and OpenCode at the next
   * step, the rest none). `holds`: each steer waits for `answerSteer`, as Cursor holds one while its subagent runs.
   */
  steering?: Partial<Record<string, Pick<Extract<SteerCapability, { kind: "supported" }>, "lands"> & Partial<Pick<Extract<SteerCapability, { kind: "supported" }>, "answersOnEnd" | "hears">> & { holds?: true }>>
  /** How long an ask waits on its Apex alone before the person is asked too (`AgentsDeps.apexAnswerMs`). */
  apexAnswerMs?: number
  /** How long a Fin's ended held work has to start its harness's turn (`AgentsDeps.wakeGraceMs`). */
  wakeGraceMs?: number
  /** How long a working Apex's turn runs before what waits for its end is steered in once (`AgentsDeps.focusMs`). */
  focusMs?: number
  /** How long results that ask nothing wait for the Fins still at work (`AgentsDeps.holdMs`). */
  holdMs?: number
  /** How long a working Fin may show no activity before its Apex hears it (`AgentsDeps.quietMs`). */
  quietMs?: number
  /** How long a collision's notice waits for the rest of its burst (`AgentsDeps.collideMs`). */
  collideMs?: number
  /** The engine's timers for those waits (`AgentsDeps.later`): a fake clock a test advances itself. */
  later?: AgentsDeps["later"]
  /** The pull requests the host last read for a worktree's branch (`AgentsDeps.heldPulls`). */
  heldPulls?: AgentsDeps["heldPulls"]
  heldPullState?: AgentsDeps["heldPullState"]
  /** The engine's clock (`AgentsDeps.now`), for a case that needs two moments to read the same. */
  now?: () => number
  /** Repo-relative files a Fin changed (e.g. git status in its worktree). */
  changedFiles?: AgentsDeps["changedFiles"]
  /** What a Fin's own worktree holds that hasn't landed (`AgentsDeps.unlanded`). */
  unlanded?: AgentsDeps["unlanded"]
  /**
   * What makes a retired worktree again for a conversation about to run in a folder that's gone, as the host wires
   * `ThreadWorktreeService.restoreRetired` to both the live engine's starts and the engine's deliveries.
   */
  restoreWorktree?: (conversation: string, cwd: string) => Promise<WorktreeRestored | undefined> | undefined
  /** Whether a session may be resumed, as its harness's ownership check says; resumable without it. */
  resumeVerdict?: (binding: ProviderBinding) => Promise<ResumeVerdict>
  /** Harnesses whose background work outlives their turn, as Claude Code's commands and Monitors do; any other ends with it. */
  backgroundOutlivesTurn?: readonly string[]
  /** Hears the account each launch runs on, when it's pinned to one. */
  launchedOn?: (harness: string, account: string | undefined) => void
  /** The harnesses whose session goes on under another account (`ProviderLiveDriver.accountContinuation`). */
  resumesUnderAccount?: readonly string[]
  /** Every harness goes on in its own session in another folder (`resume.elsewhere`), as the six do: a Thread moves onto its own branch as itself. */
  elsewhere?: boolean
  /** Each scripted session runs in the folder its start named, rather than the world's root. */
  inStartedFolder?: boolean
  /** The conversations an `@` picker offers and their transcripts (`AgentsDeps.references`). */
  references?: AgentsDeps["references"]
  /** A harness refusing a prompt before taking it, with its words: nothing was sent. A promise answers late, as a slow refusal does. */
  refusePrompt?: (conversation: string, harness: string) => string | undefined | Promise<string | undefined>
  /** A refusal of a prompt before it's sent, as the harness's own error (`TurnInProgressError`, say): thrown after "not-accepted". */
  refusePromptWith?: (conversation: string, harness: string) => Error | undefined
  /**
   * Each harness's accounts in the person's order, read as they stand (change one to spend it), and which is
   * selected: with them a Fin whose account runs out moves (`AgentsDeps.accounts`), and every launch goes through
   * execution admission on the account it runs on (`launches`).
   */
  accounts?: Partial<Record<string, WorldAccount[]>>
  selected?: Partial<Record<string, string>>
  /** What each harness declares of going on under another account; absent, `resumes`. */
  continuation?: Partial<Record<string, AccountContinuation>>
  /** The person's model connections as each harness's routes take them. */
  connections?: Partial<Record<string, FallbackConnection[]>>
  /** When a plan runs out (`RunOut`), as it stands when read; absent, continue. */
  approval?: AgentsDeps["limitApproval"]
  runOut?: () => RunOut
  /** Runs as a harness's catalog is read for a Fin, before it answers: a hand-off's preparation reads it. */
  readingChoices?: (harness: string) => Promise<void> | void
  /** Runs as a harness's accounts are read, before they answer: `all` is a move's read of every one. */
  readingAccounts?: (harness: string, all: boolean) => Promise<void> | void
  /** A pull request as GitHub would say it stands (`AgentsDeps.readPull`): a stub, never the network. */
  readPull?: AgentsDeps["readPull"]
  /** Merges and leaves merge queues for a lead's `land` (`AgentsDeps.landing`): a stub, never GitHub. */
  landing?: AgentsDeps["landing"]
  /** Git for Fins' pull requests beside their bases (`AgentsDeps.pullBases`), on a script's own repositories. */
  pullBases?: AgentsDeps["pullBases"]
  /** A conversation's app check under way, heard as it ends (`AgentsDeps.watchCheck`): a stub, never a real check. */
  watchCheck?: AgentsDeps["watchCheck"]
  /** The person's answer on a device to a call that waits for it (`AgentsDeps.watchDeviceAsk`): a stub. */
  watchDeviceAsk?: AgentsDeps["watchDeviceAsk"]
  /** What runs a wait's commands and scripts here, on another device, and asks the person first (`WaitScripts`). */
  waitRuns?: AgentsDeps["waitRuns"]
  deviceCall?: AgentsDeps["deviceCall"]
  /** Each harness says the access its session runs on, as a real one's does, and takes a change of it. */
  saysMode?: true
  commandAsk?: AgentsDeps["commandAsk"]
  /** The conversation's app checks under way (`AgentsDeps.checksUnderWay`): a stub. */
  checksUnderWay?: AgentsDeps["checksUnderWay"]
  /** How this host reaches the person's other devices (`AgentsDeps.away`): with it, a Fin can be placed on one. */
  away?: AgentsDeps["away"]
  /** This device's own record, as an API run's key reaches it (`AgentsDeps.apiRunHere`). */
  apiRunHere?: AgentsDeps["apiRunHere"]
  /** What the account's runs say binds a placed Fin's lead's tree (`AgentsDeps.apiRunBound`). */
  apiRunBound?: AgentsDeps["apiRunBound"]
  /** Tells the account of a same-device handoff from an API run's tree (`AgentsDeps.apiRunHanded`). */
  apiRunHanded?: AgentsDeps["apiRunHanded"]
  /** On a cloud machine: where a Fin's notices go, the account (`AgentsDeps.post`); without it they go to its Apex's device. */
  post?: AgentsDeps["post"]
  /** On a device: the account, for its trees (`AgentsDeps.tree`); without it every notice goes from device to device. */
  tree?: AgentsDeps["tree"]
  /** Mail to Apexes on other hosts, through the account (`AgentsDeps.mail`). */
  mail?: AgentsDeps["mail"]
  /** The person's Apexes the account lists elsewhere (`AgentsDeps.accountApexes`). */
  accountApexes?: AgentsDeps["accountApexes"]
  /** That list read again over the network, as a cloud machine reads it (`AgentsDeps.readAccountApexes`). */
  readAccountApexes?: AgentsDeps["readAccountApexes"]
  /** The Git remote a folder is a checkout of (`AgentsDeps.remoteOf`). */
  remoteOf?: AgentsDeps["remoteOf"]
  /** This host's checkout of a remote, for a Fin placed here (`AgentsDeps.checkoutOf`). */
  checkoutOf?: AgentsDeps["checkoutOf"]
  /** What another device clones for a folder (`AgentsDeps.folderSource`). */
  folderSource?: AgentsDeps["folderSource"]
  /** A folder's project identity (`AgentsDeps.projectIdentity`). */
  projectIdentity?: AgentsDeps["projectIdentity"]
  /** This host's folder of a project folder, for a Fin placed here (`AgentsDeps.projectCheckoutOf`). */
  projectCheckoutOf?: AgentsDeps["projectCheckoutOf"]
  /** Cloud Fins open on this host (`AgentsDeps.cloudFins`): absent, `place: cloud` is refused as it ships. */
  cloudFins?: AgentsDeps["cloudFins"]
  /** The cloud's bounds as the account's last reading says them (`AgentsDeps.cloudLimits`). */
  cloudLimits?: AgentsDeps["cloudLimits"]
  /** Whether a cloud machine runs each harness (`AgentsDeps.cloud`): absent, nothing is held back. */
  cloud?: AgentsDeps["cloud"]
  /** The harnesses a Fin can start on here, in place of every one (a cloud machine's, those that run in the cloud). */
  harnesses?: readonly string[]
  verifySource?: AgentsDeps["verifySource"]
  /** The instruction files a Fin's worktree lacks of the checkout it's made from (`AgentsDeps.instructionEdits`). */
  instructionEdits?: AgentsDeps["instructionEdits"]
  /** The most access a Fin placed here from another device may have (`AgentsDeps.placedCeiling`). */
  placedCeiling?: AgentsDeps["placedCeiling"]
  /**
   * What each scripted turn spends, as its harness's meter would read it after the turn: the driver adds it to the
   * session's running usage (`LiveSessionUsage.tokens`, `cost`) as it ends, so Mako measures the turn's spend as it does
   * a real harness's. `size`/`used` set the context reading the session reports with it.
   */
  spend?: (turn: ScriptedTurn) => { tokens: TokenCounts; cost?: number; used?: number; size?: number } | undefined
  /** Each harness's account as memory holds it (`AgentsDeps.standing`). */
  standing?: AgentsDeps["standing"]
  price?: AgentsDeps["price"]
}

/** A message a scripted harness took: a turn's prompt, or a steer into a running one. */
export interface Heard {
  kind: "prompt" | "steer"
  conversation: string
  harness: string
  text: string
  /** The words Mako shows for it, where they differ from the harness's (`withoutFinReports`: a wake's with its reports' cards). */
  shown?: string
}

/**
 * A host as far as children go, with every harness a scripted model: the
 * real Thread store, `LiveConversations` and `Agents`, wired as the host
 * wires them, and a driver per harness whose turns the script answers. A
 * restart closes the host as Mako's exit does and opens a new one on the
 * same store and journals.
 */
export class AgentsWorld {
  readonly root: string
  readonly contextRoom: ContextRoom
  readonly options: WorldOptions
  /** Every prompt a driver was sent, in order: a turn lost or run twice shows here. */
  /** Each prompt as its harness was sent it, and the words Mako shows for it (`shown`: a wake's with its reports' cards). */
  readonly prompts: { conversation: string; harness: string; text: string; shown?: string; at: number; settings?: SessionSettings; attachments: PromptAttachment[] }[] = []
  /** Every session a driver started or resumed, with the selection it was started on. */
  readonly starts: { conversation: string; harness: string; resume?: string; tuning?: SessionSettings }[] = []
  /** Each steer as its harness took it, and, where Mako shows other words for it, those (`shown`). */
  readonly steers: { conversation: string; text: string; shown?: string; at: number }[] = []
  /** Conversations whose Threads the person archived (`AgentsDeps.archived`). */
  readonly archived = new Set<string>()
  /** Every answer to an approval a driver was sent: its conversation, its harness's request, and the answer. */
  readonly answers: { conversation: string; request: string; response: LivePermissionResponse; at: number }[] = []
  readonly events: HostEvent[] = []
  apexes!: Apexes
  /** Every launch admission resolved, in order, with the account it ran on (`WorldOptions.accounts`). */
  readonly launches: WorldLaunch[] = []
  private readonly inputs = new HostCallInputs()
  /** When each of `events` was emitted, by its place. */
  readonly eventAt: number[] = []
  private asking = new Map<string, { observationId: string; answered: (response: LivePermissionResponse) => void }>()
  store!: ThreadStore
  live!: LiveConversations
  agents!: Agents
  /** The one way a Thread goes on on another harness, as the host composes it. */
  continueOn!: ContinueOn
  /** Each move through `continueOn`, in order: who asked and what it went to. */
  readonly continued: { conversation: string; to: string; kind: string; by: string }[] = []
  jobs!: HostJobs
  /** Settles once this host took up what the last one left (`WorldOptions.resumeInSlices`). */
  resumed!: Promise<void>
  private running = new Set<Promise<unknown>>()
  private holds = new Map<string, () => void>()
  private ends = new Map<string, ScriptedEnd>()
  private heldSteers = new Map<string, (answer: ProviderSteerResult) => void>()

  /** Each conversation's driver callback, from its latest start. */
  private emits = new Map<string, (event: LiveDriverEvent) => void>()

  constructor(options: WorldOptions) {
    this.root = options.root
    this.contextRoom = new ContextRoom(join(this.root, "compaction-points.json"))
    this.options = options
    // A world opened on a store a host left (a test's next process after a kill) is a host after another, as `restart` is.
    this.restartedSinceSettle = existsSync(join(options.root, "threads.sqlite"))
    mkdirSync(join(options.root, "journals"), { recursive: true })
    this.open()
  }

  /** Opens the host: the store, the conversations and the engine, and what the last host left. */
  open(): void {
    this.exiting = false
    this.store = new ThreadStore(join(this.root, "threads.sqlite"), { now: () => Date.now(), ...(this.options.oneConversation && { oneConversation: true }), ...(this.options.versionPerTurn && { versionPerTurn: true }) })
    this.jobs = this.options.noRoomWatch ? new WithoutRoomWatch() : new HostJobs()
    const admission = this.options.accounts ? this.admission() : undefined
    const drivers = new Map<string, AdmittedLiveDriver>(STARTABLE.map((harness) => {
      const driver = this.options.real?.[harness] ?? this.driver(harness)
      return [harness, admission ? withExecutionAdmission(driver, admission) : driver]
    }))
    const live = new LiveConversations({
      contextRoom: this.contextRoom,
      ...(this.options.stopping && { stopping: this.options.stopping }),
      ...(this.options.controlInstructions && { controlInstructions: this.options.controlInstructions }),
      ...(this.options.ownerCheck && { ownerCheck: this.options.ownerCheck }),
      ...(this.options.publicationOwner && { publicationOwner: () => this.options.publicationOwner }),
      workMoved: (conversation) => this.options.workMoved?.(conversation),
      appPath: this.root,
      root: join(this.root, "journals"),
      driver: (provider) => drivers.get(provider),
      // A real harness's launch reads the person's MCP servers: a sealed home has none.
      ...(this.options.real && { mcpSnapshot: async (cwd: string) => ({ cwd, generatedAt: Date.now(), servers: [], providers: [] }) }),
      history: async (path) => {
        const ref = this.options.catalog?.ref(path)
        if (ref) return this.options.catalog!.page(path)
        if (!this.options.transcripts) return null
        await this.options.reading?.(path)
        if (!existsSync(path)) return null
        const entries = readFileSync(path, "utf8").split("\n").filter(Boolean).map((line): Entry => EntrySchema.parse(JSON.parse(line)))
        return { ref: { harness: "claude", nativeId: path, path }, entries, start: 0, total: entries.length, hasEarlier: false }
      },
      emit: (event) => {
        this.options.events?.(event)
        this.events.push(event)
        this.eventAt.push(Date.now())
      },
      threads: this.store,
      agents: () => this.agents,
      settled: (id) => this.agents?.moved(id),
      turnStarted: (id) => this.agents?.turnStarted(id),
      ...(this.options.restoreWorktree && { restoreWorktree: (id: string, cwd: string) => (existsSync(cwd) ? undefined : this.options.restoreWorktree?.(id, cwd)?.then(() => undefined)) }),
      autoContinueDelayMs: this.options.autoContinueDelayMs ?? 10,
      ...(this.options.conversationMemory && { conversationMemory: this.options.conversationMemory }),
      ...(this.options.providerIdleMs !== undefined && { providerIdleMs: this.options.providerIdleMs }),
      ...(this.options.checkpoint && { checkpoint: this.options.checkpoint }),
      // A scripted inspection stands for the harness's as the host's own assessment reads it (`assessProviderResume`).
      resumeVerdict: this.options.resumeVerdict ?? (this.options.nativeInspection
        ? async (binding: ProviderBinding) => assessResumeEvidence(binding, await this.options.nativeInspection!(binding))
        : async () => ({ kind: "resumable", record: "same" })),
    })
    this.live = live
    const continuing = continueOn({ live, resolveLaunch: async (provider, cwd, tuning, _changed, target) => {
      await this.options.resolvingLaunch?.(provider, target.account)
      if (this.options.profiles) return this.options.profiles.resolveLaunch(provider, cwd, tuning, target)
      return tuning
    }, carried: async (provider, _cwd, tuning) => tuning && carriedTuning(this.options.catalogs?.[provider], tuning), switched: () => {}, resumesUnderAccount: (harness) => this.options.resumesUnderAccount?.includes(harness) ?? (this.options.continuation?.[harness]?.kind ?? "resumes") === "resumes"})
    this.continueOn = (id, continuation, actor, stillDecided) => {
      const to = continuation.kind === "words" ? continuation.input.provider : continuation.kind === "move" ? continuation.move.to.harness : continuation.reply.provider
      this.continued.push({ conversation: id, to, kind: continuation.kind, by: actor?.kind ?? "person" })
      return continuing(id, continuation, actor, stillDecided)
    }
    // `thread_history`'s tools over this world's conversations, as the host builds them: `agents_read`'s search reads them.
    const history = threadHistoryTools({
      conversations: () => this.live.summaries(),
      snapshot: (id) => this.live.historySnapshot(id),
      resident: (id) => this.live.loaded(id),
      cold: (id) => this.live.coldSearch(id),
      store: () => this.store,
      catalog: { list: () => [], nativePath: () => undefined, ref: () => undefined, open: async () => null, entry: async () => null },
      bundle: { live: (id) => this.live.transcriptBundle(id), native: async () => null },
    })
    const deps: AgentsDeps = {
      history: () => history,
      store: () => this.store,
      catalog: this.options.catalog ?? emptyCatalog(),
      jobs: this.jobs,
      live: this.live,
      continueOn: this.continueOn,
      ...(this.options.references && { references: this.options.references }),
      startLive: async (harness, cwd, options) => {
        // As `mako:live-start` does: a Fin's worktree and profile are prepared, then a stopped one writes no edge. Each
        // host starts on its own conversations: a start the last one left preparing never reaches the next host's.
        await this.options.preparing?.(options)
        if (options.parent && !options.resume && !agents.startWanted(options.parent.op)) throw new Error("The Thread that started it stopped it before it started.")
        // Parsed as the host parses it, so what a schema drops never reaches the start here either.
        await live.start(...this.inputs.of("mako:live-start").parse([harness, cwd, options]))
        await this.options.replying?.(options)
      },
      harnesses: () => this.options.harnesses ?? STARTABLE,
      runs: () => this.options.catalog !== undefined,
      harnessLabel: (harness) => harness[0]!.toUpperCase() + harness.slice(1),
      modes: (harness) => drivers.get(harness)?.modes,
      finChoices: async (harness) => {
        await this.options.readingChoices?.(harness)
        const recommended = this.options.defaults?.[harness]
        const chosen = this.options.fins?.chosen?.[harness]
        const used = this.options.fins?.used?.[harness]
        return { models: this.options.folderCatalogs?.[harness] ?? this.options.catalogs?.[harness] ?? [], ...(recommended && { recommended }), ...(chosen && { chosen }), ...(used && { used }) }
      },
      catalogOf: (harness) => this.options.catalogs?.[harness],
      ...((this.options.limits || this.options.accounts) && { limited: async (harness: string) => this.options.limits?.[harness] ?? this.selectedLimit(harness) }),
      ...(this.options.accounts && {
        finLoginName: async (harness, choice) => choice.startsWith(FIN_LOGIN_PREFIX) ? finLoginName(this.options.accounts?.[harness] ?? [], choice) : choice,
        accounts: async (harness: string, _on?: string, all = false, model?: string) => {
          await this.options.readingAccounts?.(harness, all)
          return (this.options.accounts?.[harness] ?? []).map((account) => ({
          name: account.name,
          label: account.name,
          ...(account.unusable && { unusable: true }),
          active: account.name === (this.options.selected?.[harness] ?? "default"),
          ...(account.spentUntil !== undefined && (!account.spentModel || account.spentModel === model) && { spent: { until: account.spentUntil } }),
          }))
        },
        limitWindow: async (harness: string, account: string) => this.options.accounts?.[harness]?.find((each) => each.name === account)?.window,
        connections: async (harness: string) => this.options.connections?.[harness] ?? [],
        accountContinuation: (harness: string) => this.options.continuation?.[harness] ?? { kind: "resumes" as const, via: "Scripted model" },
        ...(this.options.approval && {
          limitApproval: this.options.approval,
          verifyLimitAccount: async (harness, name, login, model, source) => {
            const entries = this.options.accounts?.[harness] ?? []
            const row = entries.find(entry => entry.name === name)
            if (finLoginName(entries, login) !== name) return
            return () => (row?.spentUntil !== undefined && (!row.spentModel || row.spentModel === model)) === source
          },
        }),
        ...(this.options.runOut && { runOut: this.options.runOut }),
      }),
      ...(this.options.now && { now: this.options.now }),
      ...(this.options.changedFiles && { changedFiles: this.options.changedFiles }),
      ...(this.options.order && { harnessOrder: async () => this.options.order! }),
      ...(this.options.policy && { finPolicy: this.options.policy }),
      ...(this.options.movePending && { movePending: this.options.movePending }),
      reportAsks: this.options.reportAsks === true,
      ...(this.options.toolsListed && { toolsListed: this.options.toolsListed }),
      ...(this.options.budget && { budget: this.options.budget }),
      ...(this.options.capacity && { capacity: this.options.capacity }),
      ...(this.options.observeCapacity && { observeCapacity: this.options.observeCapacity }),
      ...(this.options.finLimit && { finLimit: this.options.finLimit }),
      ...(this.options.finLowered && { finLowered: this.options.finLowered }),
      ...(this.options.lent && { lent: this.options.lent }),
      exiting: () => this.exiting,
      ...(this.options.processes && { processes: this.options.processes }),
      ...(this.options.apexAnswerMs !== undefined && { apexAnswerMs: this.options.apexAnswerMs }),
      ...(this.options.wakeGraceMs !== undefined && { wakeGraceMs: this.options.wakeGraceMs }),
      ...(this.options.focusMs !== undefined && { focusMs: this.options.focusMs }),
      ...(this.options.holdMs !== undefined && { holdMs: this.options.holdMs }),
      ...(this.options.quietMs !== undefined && { quietMs: this.options.quietMs }),
      ...(this.options.collideMs !== undefined && { collideMs: this.options.collideMs }),
      ...(this.options.later && { later: this.options.later }),
      ...(this.options.heldPulls && { heldPulls: this.options.heldPulls }),
      ...(this.options.heldPullState && { heldPullState: this.options.heldPullState }),
      ...(this.options.restoreWorktree && { restoreWorktree: (conversation: string) => {
        const cwd = live.session(conversation)?.cwd
        return cwd === undefined || existsSync(cwd) ? undefined : this.options.restoreWorktree?.(conversation, cwd)
      } }),
      ...(this.options.readPull && { readPull: this.options.readPull }),
      ...(this.options.landing && { landing: this.options.landing }),
      ...(this.options.pullBases && { pullBases: this.options.pullBases }),
      ...(this.options.watchCheck && { watchCheck: this.options.watchCheck }),
      ...(this.options.watchDeviceAsk && { watchDeviceAsk: this.options.watchDeviceAsk }),
      ...(this.options.waitRuns && { waitRuns: this.options.waitRuns }),
      ...(this.options.deviceCall && { deviceCall: this.options.deviceCall }),
      ...(this.options.commandAsk && { commandAsk: this.options.commandAsk }),
      ...(this.options.checksUnderWay && { checksUnderWay: this.options.checksUnderWay }),
      ...(this.options.now && { now: this.options.now }),
      ...(this.options.changedFiles && { changedFiles: this.options.changedFiles }),
      ...(this.options.unlanded && { unlanded: this.options.unlanded }),
      ...(this.options.away && { away: this.options.away }),
      ...(this.options.apiRunHere && { apiRunHere: this.options.apiRunHere }),
      ...(this.options.apiRunBound && { apiRunBound: this.options.apiRunBound }),
      ...(this.options.apiRunHanded && { apiRunHanded: this.options.apiRunHanded }),
      ...(this.options.post && { post: this.options.post }),
      ...(this.options.tree && { tree: this.options.tree }),
      ...(this.options.mail && { mail: this.options.mail }),
      ...(this.options.accountApexes && { accountApexes: this.options.accountApexes }),
      ...(this.options.readAccountApexes && { readAccountApexes: this.options.readAccountApexes }),
      ...(this.options.remoteOf && { remoteOf: this.options.remoteOf }),
      ...(this.options.checkoutOf && { checkoutOf: this.options.checkoutOf }),
      ...(this.options.publicationOwner && { owner: () => this.options.publicationOwner }),
      ...(this.options.folderSource && { folderSource: this.options.folderSource }),
      ...(this.options.projectIdentity && { projectIdentity: this.options.projectIdentity }),
      ...(this.options.projectCheckoutOf && { projectCheckoutOf: this.options.projectCheckoutOf }),
      ...(this.options.cloudFins && { cloudFins: this.options.cloudFins }),
      ...(this.options.cloudLimits && { cloudLimits: this.options.cloudLimits }),
      ...(this.options.cloud && { cloud: this.options.cloud }),
      ...(this.options.verifySource && { verifySource: this.options.verifySource }),
      ...(this.options.instructionEdits && { instructionEdits: this.options.instructionEdits }),
      ...(this.options.placedCeiling && { placedCeiling: this.options.placedCeiling }),
      ...(this.options.standing && { standing: this.options.standing }),
      ...(this.options.price && { price: this.options.price }),
      archived: (conversation) => this.archived.has(conversation),
      notes: new LeadNotes(join(this.root, "user")),
      contextRoom: this.contextRoom,
    }
    const agents = new Agents(deps)
    this.agents = agents
    // Deliberate Apexes, as the host builds them beside the engine (`openConversations`): nothing for an Apex without a profile.
    this.apexes = new Apexes({
      store: () => this.store,
      live,
      agents: () => agents,
      startLive: async (harness, cwd, options) => {
        await live.start(harness, cwd, options)
      },
      archived: (conversation) => this.archived.has(conversation),
      userRoot: join(this.root, "user"),
      emit: (event) => this.events.push(event),
      // The engine's clock: a world on a fixed day read Between Apexes by today's, and mail it sent fell out of the
      // week (test-apex-mail.ts, run by nothing from its writing on 2026-11-28 until it was found red on 2026-12-08).
      ...(this.options.now && { now: this.options.now }),
    })
    agents.apexes = this.apexes
    if (this.options.resumeInSlices) {
      // As the host does (`openConversations`), each conversation read in a slice at a time first.
      this.resumed = (async () => {
        await this.live.continueRestartedInSlices()
        await this.agents.resumeInSlices()
        this.live.armWakes()
      })()
      return
    }
    // As the host does (`openConversations`): the turns an exit cut short go on before the engine looks at what waits.
    this.live.continueRestarted()
    this.agents.resume()
    // As the host's start arms it: held messages' times (`LiveConversations.armWakes`).
    this.live.armWakes()
    this.resumed = Promise.resolve()
  }

  /** The selected account of `harness` when it's at its limit, as `HarnessAccounts.limited` reads it. */
  private selectedLimit(harness: string): HarnessLimit | undefined {
    const name = this.options.selected?.[harness] ?? "default"
    const account = this.options.accounts?.[harness]?.find((each) => each.name === name)
    return account?.spentUntil !== undefined ? { account: name, until: account.spentUntil } : undefined
  }

  /** Execution admission as the host's accounts decide it, on the world's: the pin, else the selected account. */
  private admission(): AccountAdmission {
    const wanted = (provider: string, pinned?: string) => pinned ?? this.options.selected?.[provider] ?? "default"
    return {
      resolve: async (provider, _binding, pinned) => {
        const name = wanted(provider, pinned)
        return { env: {}, account: { name }, selection: { kind: "selectable", name, ...(pinned !== undefined && { pinned: true as const }) } }
      },
      assertCurrent: async (provider, launch, pinned, login) => {
        if (launch.selection.kind === "selectable" && launch.selection.name !== wanted(provider, pinned)) throw new ExecutionAccountChanged("selection")
        if (login && finLoginName(this.options.accounts?.[provider] ?? [], login) !== launch.account.name) throw new Error("The approved login changed.")
      },
      principal: async () => undefined,
      mismatch: (principal, expected) => new ExecutionIdentityMismatch(principal, expected),
      observeUsage: () => {},
    }
  }

  /** Mako's exit up to its last step: running turns are cut short and left for the next host, their scripts never answering. */
  async startExit(): Promise<void> {
    this.exiting = true
    this.holds.clear()
    this.running.clear()
    await this.live.closeForExit()
  }

  /** An exit that didn't happen, as an install that failed: this host goes on. */
  callOffExit(): void {
    this.exiting = false
  }

  /** Closes the host as Mako's exit does. */
  async close(): Promise<void> {
    await this.startExit()
    await this.live.stop()
    this.agents.dispose()
    this.jobs.stop()
    this.store.close()
  }

  async restart(): Promise<void> {
    this.restartedSinceSettle = true
    await this.close()
    this.open()
    await this.resumed
  }

  /** A new host after one that ended without closing its conversations (a crash, a kill): they reopen as they were left. */
  async crashed(): Promise<void> {
    this.restartedSinceSettle = true
    this.holds.clear()
    this.running.clear()
    await this.live.stop()
    this.agents.dispose()
    this.jobs.stop()
    this.store.close()
    this.open()
    await this.resumed
  }

  /** A top-level conversation on `harness` at `access`, on `tuning`'s model, titled `title`: an Apex once it starts a child. */
  async apex(harness: string, access: AccessTier = "auto", tuning?: SessionSettings, title = `${harness} apex`): Promise<{ conversation: string; caller: AgentCaller }> {
    await this.resumed
    const conversation = randomUUID()
    const modeId = this.options.ladders?.[harness]?.find((mode) => mode.access === access)?.id ?? accessModeId(access)
    await this.live.start(harness, this.root, { conversationId: conversation, title, modeId, ...(tuning && { tuning }) })
    return { conversation, caller: this.caller(conversation) }
  }

  caller(conversation: string): AgentCaller {
    const session = this.store.journalPlacement(conversation)?.session
    if (!session) throw new Error(`${conversation} has no Session`)
    return { kind: "agent", session }
  }

  /** The person sends `text` to a conversation. */
  say(conversation: string, text: string): string {
    const request = randomUUID()
    // Pending for `settle` until the host has taken it: a turn it starts is counted from then.
    const sending = Promise.resolve(this.live.submit(conversation, request, text, [])).catch(() => {})
    this.sending.add(sending)
    void sending.finally(() => this.sending.delete(sending))
    return request
  }

  /**
   * The conversation's harness asks the person, as its running turn would: an
   * approval with `options`, or with `questions` a question asked as one.
   * Resolves with the answer once one reaches the harness, which ends the ask.
   */
  ask(conversation: string, title: string, asked: Pick<LivePermissionRequest, "options" | "questions"> = { options: APPROVAL_OPTIONS }): Promise<LivePermissionResponse> {
    const id = `ask-${randomUUID()}`
    const observationId = randomUUID()
    return new Promise((answered) => {
      this.asking.set(`${conversation}:${id}`, { observationId, answered })
      this.live.observe({ type: "live-permission", request: { id, observationId, sessionId: conversation, title, ...asked } })
    })
  }

  /** The conversation's running turn ends this way once its script replies: refused by a usage limit, or failed. */
  endWith(conversation: string, end: ScriptedEnd): void {
    this.ends.set(conversation, end)
  }

  /** Lets a held turn end (`hold`). */
  release(conversation: string): void {
    this.holds.get(conversation)?.()
  }

  /** Answers the steer a holding harness (`steering.holds`) keeps for a conversation; false when it keeps none. */
  answerSteer(conversation: string, answer: ProviderSteerResult): boolean {
    const held = this.heldSteers.get(conversation)
    this.heldSteers.delete(conversation)
    held?.(answer)
    return Boolean(held)
  }

  /** Holds a conversation's current turn until `release`: a script awaits this to stay running. */
  /** Whether a restart or crash came since the last settle, which then waits out what the new host's timers start. */
  private restartedSinceSettle = false
  /** This host is closing its conversations, as one that quits does (`AgentsDeps.exiting`). */
  private exiting = false
  /** The person's messages `say` sent that the host hasn't taken yet. */
  private readonly sending = new Set<Promise<unknown>>()

  hold(conversation: string): Promise<void> {
    return new Promise((resolve) => this.holds.set(conversation, () => {
      this.holds.delete(conversation)
      resolve()
    }))
  }

  /**
   * Every turn has ended and, unless `wakes` is "ignore", no wake is pending, for `quietMs` in a row. A digest held for
   * its window counts as pending until it's sent, so after work the world counts, the quiet only has to outlast the
   * result window (`RESULT_COALESCE_MS`): 300 ms. Where it can't count what comes next it waits 2.6 s, past the digest
   * window: with `wakes` "ignore", and the first settle after a restart, whose resume and re-notices run on the
   * engine's own timers. At 2.6 s every settle, settling was most of each case's time in the suites built on this world.
   */
  async settle(quietMs?: number, timeoutMs = 20_000, wakes: "wait" | "ignore" = "wait"): Promise<void> {
    quietMs ??= wakes === "ignore" || this.restartedSinceSettle ? 2_600 : 300
    this.restartedSinceSettle = false
    const deadline = Date.now() + timeoutMs
    let quietSince = Date.now()
    let seen = this.prompts.length
    const before = seen
    // What restarted the quiet, and how often: the state at the deadline can read idle when something flips on and
    // off faster than `quietMs`, so a failure names what kept resetting it.
    const resets = new Map<string, number>()
    const reset = (why: string) => resets.set(why, (resets.get(why) ?? 0) + 1)
    // How late the polls ran: a host holding this process's thread (a synchronous wait in it) starves them, and then
    // few polls run at all, so a failure says that rather than what the state reads at the deadline.
    let polled = Date.now()
    let longestGap = 0
    while (Date.now() - quietSince < quietMs) {
      if (Date.now() > deadline) {
        // Everything `busy` counts, so a failure on CI names what never settled, not only turns and wakes.
        const work = this.live.lifecycleWork().map((item) => `${item.id} ${item.status}`).join(", ") || "none"
        const why = [...resets].map(([what, times]) => `${what} ×${times}`).join(", ") || "none"
        throw new Error(`Still busy after ${timeoutMs} ms: ${this.running.size} turns, ${this.agents.wakes.pending()} wakes, ${this.sending.size} sends, ${this.prompts.length - before} prompts meanwhile; work: ${work}; quiet reset by: ${why}; longest gap between polls ${Math.max(longestGap, Date.now() - polled)} ms`)
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
      longestGap = Math.max(longestGap, Date.now() - polled)
      polled = Date.now()
      const work = this.live.lifecycleWork()
      if (this.running.size > 0) reset("turns")
      if (this.sending.size > 0) reset("sends")
      if (wakes === "wait" && this.agents.wakes.pending() > 0) reset("wakes")
      for (const item of work) reset(`work ${item.id} ${item.status}`)
      if (this.prompts.length !== seen) reset("prompts")
      const busy = this.running.size > 0 || this.sending.size > 0 || (wakes === "wait" && this.agents.wakes.pending() > 0) || work.length > 0
      if (busy || this.prompts.length !== seen) {
        seen = this.prompts.length
        quietSince = Date.now()
      }
    }
  }

  private driver(harness: string): ProviderLiveDriver {
    const modes = this.options.ladders?.[harness] ?? MODES
    const state = (id: string, patch: Partial<LiveSessionState> = {}): LiveSessionState => ({
      id, nativeId: `native-${id}`, ...!this.options.unlocated?.includes(harness) && { nativePath: join(this.root, "native", id) }, harness, cwd: this.root,
      status: "ready", connection: "connected", modes: [...modes], currentMode: null, configOptions: [], ...patch,
    })
    return {
      ...noCapabilities,
      modes,
      approvalEvidence: { kind: "submission-only", reason: "Scripted model" },
      launchEnvironment: this.options.accounts ? { kind: "prepared", via: "Scripted model" } : { kind: "unavailable", reason: "Scripted model" },
      nativeIdentity: { kind: "unavailable", reason: "Scripted model" },
      nativeExclusion: NO_NATIVE_EXCLUSION,
      nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
      planning: { via: "setting", option: "plan", proposal: "Scripted model", feedback: { kind: "next-message", reason: "Scripted model" } },
      backgroundStop: this.options.backgroundOutlivesTurn?.includes(harness)
        ? { kind: "ends-on-stop", how: "Scripted model: its background work outlives its turn, as Claude Code's does" }
        : { kind: "ends-with-turn", evidence: "Scripted model" },
      turnRecovery: { kind: "manual", reason: "Scripted model" },
      resume: fixtureResume({
        inspect: this.options.nativeInspection ?? (async () => ({ kind: "available", checkpoint: "scripted-record", strategy: "same-session" })),
        ...this.options.nativeTurn !== false && { readTurn: this.options.nativeTurn ?? (async () => ({ kind: "unfinished" })) },
        ...this.options.elsewhere && { elsewhere: { via: "Scripted model", verified: "Scripted model" } },
      }),
      ...((STEERS_AT_STEP.has(harness) || this.options.steering?.[harness]) && {
        steering: {
          kind: "supported" as const,
          lands: "step" as const,
          // What a driver that doesn't say otherwise is heard as: at its next step, once its command returns.
          hears: this.options.steering?.[harness]?.lands === "interrupt" ? "at once, cutting what it's running now short" : "at its next step, once what it's running now returns",
          ...this.options.steering?.[harness],
          via: "Scripted model",
          steer: async (id: string, input: { text: string; shown?: string }): Promise<ProviderSteerResult> => {
            if (this.options.refuseSteers) return { kind: "not-accepted" as const, reason: "The turn moved on" }
            if (this.options.steering?.[harness]?.holds) {
              const answer = await new Promise<ProviderSteerResult>((resolve) => this.heldSteers.set(id, resolve))
              if (answer.kind !== "accepted") return answer
            }
            this.steers.push({ conversation: id, text: input.text, ...(input.shown !== undefined && { shown: input.shown }), at: Date.now() })
            this.options.heard?.({ kind: "steer", conversation: id, harness, text: input.text, ...(input.shown !== undefined && { shown: input.shown }) })
            return { kind: "accepted" as const }
          },
        },
      }),
      ...(this.options.resumesUnderAccount?.includes(harness) && { accountContinuation: { kind: "resumes" as const, via: "Scripted model" } }),
      provider: harness,
      available: () => true,
      start: async (_cwd, options) => {
        // Admission hands every launch its account; a world without accounts runs none through it.
        const launched = this.options.accounts ? options.accountLaunch : undefined
        if (launched) this.launches.push({ conversation: this.live.ownerOf(options.conversationId), harness, account: launched.account.name, ...(options.resume && { resume: options.resume }) })
        this.starts.push({ conversation: this.live.ownerOf(options.conversationId), harness, ...(options.resume && { resume: options.resume }), ...(options.tuning && { tuning: options.tuning }) })
        await this.options.starting?.(options.conversationId, harness)
        this.options.launchedOn?.(harness, options.pinnedAccount?.())
        // What the harness says goes through the callback its start was given, fenced as a real driver's is (`driverEvents`).
        this.emits.set(options.conversationId, options.emit)
        const started: Partial<LiveSessionState> = options.resume ? { nativeId: options.resume, ...(options.threadPath && { nativePath: options.threadPath }) } : {}
        // The account it launched on, as a real driver's session says it (`launchContext`).
        if (launched) started.executionContext = launchContext("scripted", { kind: "unavailable", reason: "Scripted model" }, { name: launched.account.name })
        // A harness that goes on in another folder says the folder it was started in.
        if (this.options.elsewhere || this.options.inStartedFolder) started.cwd = _cwd
        if (this.options.saysMode && options.modeId) started.currentMode = options.modeId
        return state(options.conversationId, started)
      },
      prompt: async (binding, text, attachments, settings, dispatch) => {
        const id = this.live.ownerOf(binding)
        const refusal = this.options.refusePromptWith?.(id, harness)
        if (refusal) {
          dispatch.report({ kind: "not-accepted", source: "preflight", reason: refusal.message })
          throw refusal
        }
        const refused = await this.options.refusePrompt?.(id, harness)
        if (refused) {
          dispatch.report({ kind: "not-accepted", source: "preflight", reason: refused })
          throw new ProviderFailureError(refused, providerTextEvidence(refused))
        }
        handOff(dispatch, { kind: "submitted", source: "transport-call" })
        const path = this.live.snapshot(id)?.session.nativePath ?? state(id).nativePath ?? ""
        // A session another program runs (a linked CLI's) keeps its own transcript, which the catalog reads.
        if (this.options.transcripts && path.startsWith(this.root)) {
          mkdirSync(dirname(path), { recursive: true })
          appendFileSync(path, `${JSON.stringify({ type: "user", text, messageId: dispatch.attemptId } satisfies Entry)}\n`)
        }
        this.prompts.push({ conversation: id, harness, text, ...(dispatch.shown !== undefined && { shown: dispatch.shown }), at: Date.now(), ...(settings && { settings }), attachments })
        this.options.heard?.({ kind: "prompt", conversation: id, harness, text, ...(dispatch.shown !== undefined && { shown: dispatch.shown }) })
        // A hand-off's new session reports under its own binding, through the callback its start was given, fenced as a real driver's is.
        const session = { ...(this.live.snapshot(id)?.session ?? state(binding)), id: binding }
        const emit = this.emits.get(binding) ?? ((event: LiveDriverEvent) => this.live.observe(event))
        emit({ type: "live-session", session: { ...session, status: "running", nativeRunId: `run-${this.prompts.length}` } })
        const turn = (async () => {
          const reply = await this.options.script({ world: this, conversation: id, harness, text: withoutShared(text), caller: this.caller(id) })
          const end = this.ends.get(id) ?? {}
          this.ends.delete(id)
          emit({ type: "live-update", id: binding, update: { kind: "text", text: reply } })
          if (end.limit) emit({ type: "live-update", id: binding, update: { kind: "event", label: "Rate limited", detail: "Reached your usage limit", tone: "warning", limit: end.limit } })
          const before = this.live.snapshot(id)?.session ?? session
          const spent = this.options.spend?.({ world: this, conversation: id, harness, text, caller: this.caller(id) })
          const ended = { ...before, id: binding, ...(spent && { usage: metered(before.usage, spent) }) }
          emit({ type: "live-session", session: end.fail ? { ...ended, status: "failed", lastStop: end.lastStop ?? "failed", error: end.fail, failureEvidence: end.failureEvidence ?? providerTextEvidence(end.fail) } : { ...ended, status: "ready", lastStop: end.lastStop, error: undefined, failureEvidence: undefined } })
        })()
        this.running.add(turn)
        void turn.finally(() => this.running.delete(turn))
      },
      permission: async (id, request, response, dispatch) => {
        dispatch.report({ kind: "submitted", source: "callback" })
        this.answers.push({ conversation: id, request, response, at: Date.now() })
        const asked = this.asking.get(`${id}:${request}`)
        if (!asked) return
        this.asking.delete(`${id}:${request}`)
        setTimeout(() => {
          this.live.observe({ type: "live-permission-ended", id, requestId: request, observationId: asked.observationId, source: "native-resolution" })
          asked.answered(response)
        }, 0)
      },
      cancel: async (id) => {
        // A harness slow to stop: its turn goes on until this resolves.
        await this.options.cancelling?.(id)
        this.holds.get(id)?.()
        // A cancelled turn takes its open asks with it, unanswered.
        for (const [key, asked] of this.asking) {
          if (!key.startsWith(`${id}:`)) continue
          this.asking.delete(key)
          this.live.observe({ type: "live-permission-ended", id, requestId: key.slice(id.length + 1), observationId: asked.observationId, source: "request-aborted" })
          asked.answered({ kind: "choice", optionId: null })
        }
      },
      close: async (id) => {
        await this.options.closing?.(id, harness)
      },
      setMode: async (id, modeId) => {
        await this.options.launching?.(id)
        const session = this.options.saysMode && this.live.snapshot(this.live.ownerOf(id))?.session
        if (session) this.emits.get(id)?.({ type: "live-session", session: { ...session, id, currentMode: modeId } })
      },
    }
  }
}

/** A session's meter after a turn that spent `spent`: its running totals grown by it, and its context as the turn left it. */
function metered(usage: LiveSessionUsage | undefined, spent: { tokens: TokenCounts; cost?: number; used?: number; size?: number }): LiveSessionUsage {
  const was = usage?.tokens ?? { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
  return {
    ...usage,
    tokens: { input: was.input + spent.tokens.input, cacheRead: was.cacheRead + spent.tokens.cacheRead, cacheWrite: was.cacheWrite + spent.tokens.cacheWrite, output: was.output + spent.tokens.output },
    ...(spent.cost !== undefined && { cost: { amount: (usage?.cost?.amount ?? 0) + spent.cost, currency: "USD" } }),
    ...(spent.used !== undefined && { used: spent.used }),
    ...(spent.size !== undefined && { size: spent.size }),
  }
}

/** A host with no conversations, for an engine that only follows runs a Thread's shell started: `shown` hears each roster change. */
export function noConversations(shown: (conversation: string) => void): AgentsDeps["live"] {
  const none = () => {
    throw new Error("There's no conversation here")
  }
  return {
    session: () => undefined, held: () => undefined, atWork: () => false, resumeHeld: none, stopHolds: () => 0, rewriteWaiting: () => false, wakeDue: () => [], snapshot: () => null, editQueued: none, switchSettled: none, stopMark: () => 0, pinnedAccount: () => undefined, submit: none,
    act: async () => none(), switching: () => false, cancel: async () => {}, continueTurn: none, leftUnsettled: () => false, leftSignInHold: () => false, turnCut: () => false, tookWorkAt: () => undefined, strandedRequest: () => undefined, waitingOn: () => undefined, workOf: () => undefined, pendingAsk: () => undefined, permission: async () => none(), steersAtStep: () => false, steering: () => undefined, interrupt: none,
    turnReply: () => undefined, connectedSession: () => null, nativeIds: () => [], childrenChanged: shown, recordDirect: () => false, recordNote: () => false, rewordWaiting: () => false, retimeLimitWait: () => [], adoptPin: () => {}, readIn: async () => true, listed: () => [],
  }
}

/** No Session is followed here: every child is a conversation Mako drives. */
function emptyCatalog(): AgentsDeps["catalog"] {
  return {
    nativePath: () => undefined,
    ref: (): ThreadRef | undefined => undefined,
    page: async (): Promise<ThreadPage | null> => null,
    activityFor: () => undefined,
    subscribe: () => () => {},
    announce: () => {},
  }
}

/** A catalog of the Sessions a Thread's shell runs started, written by the test: what `agents_link` and the follower read. */
export function fakeCatalog() {
  const sessions = new Map<string, { ref: ThreadRef; entries: Entry[] }>()
  const subscribers = new Set<(event: HostEvent) => void>()
  const catalog: AgentsDeps["catalog"] = {
    nativePath: (identity) => [...sessions.values()].find((session) => session.ref.harness === identity.harness && session.ref.nativeId === identity.nativeId)?.ref.path,
    ref: (path) => sessions.get(path)?.ref,
    async page(path, before, limit = 50) {
      const session = sessions.get(path)
      if (!session) return null
      const end = before ?? session.entries.length
      const start = Math.max(0, end - limit)
      return { ref: session.ref, entries: session.entries.slice(start, end), start, total: session.entries.length, hasEarlier: start > 0 } satisfies ThreadPage
    },
    activityFor: () => undefined,
    subscribe(subscriber) {
      subscribers.add(subscriber)
      return () => subscribers.delete(subscriber)
    },
    announce: () => {},
  }
  return {
    catalog,
    write(ref: ThreadRef, entries: Entry[]) {
      sessions.set(ref.path, { ref, entries })
      for (const subscriber of subscribers) subscriber({ type: "thread-ref", ref })
    },
  }
}
