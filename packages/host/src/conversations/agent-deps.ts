import type { CheckWatch } from "../contracts/turn-waits.js"
import type { LimitApproval } from "../contracts/limit-policy.js"
import type { GlobalInstructionFile } from "../contracts/cloud-global-instructions.js"
import type { LastSleep } from "../base/machine-sleep.js"
import type { CloudPlacement } from "../contracts/cloud-placement.js"
import type { SessionModel, SessionSettings } from "@mako/sessions/settings"
import type { HostJobs } from "../base/host-jobs.js"
import type { AgentsSent } from "../contracts/agent-tools.js"
import type { WorktreeRestored } from "../contracts/thread-worktrees.js"
import type { AccountContinuation, FallbackAccount, FallbackConnection } from "../contracts/fin-fallback.js"
import type { AccessTier } from "../contracts/access.js"
import type { FinDelivery, TreeBudget, HeldPull } from "../contracts/agents.js"
import type { InstructionEdits } from "../contracts/children.js"
import type { HarnessLimit, HarnessStanding } from "../contracts/account-usage.js"
import type { Price } from "./agent-status.js"
import type { CloudFinLimits, FinPolicy, RunOut } from "../contracts/fin-tuning.js"
import type { FolderSource, PlaceProject } from "../contracts/place-checkout.js"
import type { LiveStartOptions } from "../contracts/live-conversations.js"
import type { LiveSessionMode } from "../contracts/providers-acp.js"
import type { ThreadCatalog, ThreadStore } from "../threads/index.js"
import type { ProcessReads } from "./agent-runs.js"
import type { ThreadHistoryTools } from "./thread-history.js"
import type { ContinueOn } from "./continue-on.js"
import type { LiveConversations } from "./live-conversations.js"
import type { MacReading } from "./mac-capacity.js"
import type { PullLander } from "./pull-landings.js"
import type { PullUpkeepGit } from "./pull-upkeep.js"
import type { LeftWork } from "./unwaited-work.js"
import type { WaitCommand, WaitScriptsDeps } from "./wait-scripts.js"
import type { NoticePost, PlaceLink, TreeAccount } from "./agent-places.js"
import type { ContextRoom } from "./context-room.js"
import type { LeadNotes } from "./lead-notes.js"
import type { FinSourceStart } from "./fin-source.js"
import type { UnlandedWork } from "./fin-unlanded.js"
import type { CommittedFinSource } from "../contracts/fin-source.js"
import type { CloudFinAnswer, CloudFinPlace, CloudFinPlaced, CloudFinStart } from "@mako/protocol/cloud-fins"
import type { ApexFinCall } from "@mako/protocol/apex-cloud"
import type { ApiRunBound } from "@mako/protocol/device-runs"
import type { AccountApex, MailAccount } from "./apex-mail.js"
import type { PullReading } from "../contracts/pull-waits.js"
import type { PullTarget as ReadTarget } from "../git/index.js"
import type { PollAnswers } from "../base/poll-answers.js"

/** What a message into a child's Thread became, and when the child hears it. */
export interface Delivered extends Pick<AgentsSent, "continuity"> {
  delivery: FinDelivery
  hears: string
  deduped?: true
}

/** A top-level Thread of the person's another may message (`topThreads`), with the conversation that speaks for it. */
export interface OtherApexRef {
  thread: string
  conversation: string
  title?: string
}

export type Live = Pick<
  LiveConversations,
  "session" | "held" | "nativeIds" | "atWork" | "resumeHeld" | "stopHolds" | "rewriteWaiting" | "rewordWaiting" | "retimeLimitWait" | "adoptPin" | "wakeDue" | "snapshot" | "editQueued" | "switchSettled" | "stopMark" | "pinnedAccount" | "submit" | "act" | "cancel" | "continueTurn" | "leftUnsettled" | "leftSignInHold" | "turnCut" | "tookWorkAt" | "strandedRequest" | "waitingOn" | "workOf" | "pendingAsk" | "permission" | "steersAtStep" | "steering" | "interrupt" | "turnReply" | "childrenChanged" | "connectedSession" | "recordDirect" | "recordNote" | "switching" | "readIn" | "listed"
> & Partial<Pick<LiveConversations, "holdAttachments" | "keepUploads" | "waitChanged" | "expect" | "idleChanged">>

/** What starting a Fin in the cloud asks of the account and this device (`AgentsDeps.cloudFins`). */
export interface CloudFins {
  /** The harnesses the cloud's machines run, as the cloud says. */
  harnesses(): Promise<readonly string[]>
  /**
   * The Fin's folder as a committed, pushed source (`captureFinSource`), or with `start`, the pushed tip of the
   * workspace branch it's asked to work on, or with none of its base, in each of the folder's repositories; throws,
   * saying why, when it isn't one.
   */
  capture(folder: string, start: FinSourceStart | undefined): Promise<CommittedFinSource>
  reserve(start: CloudFinStart): Promise<CloudFinAnswer>
  start(place: CloudFinPlace): Promise<CloudFinPlaced>
  cancel(start: CloudFinStart): Promise<CloudFinAnswer>
}

export interface AgentsDeps {
  /** Which reads of the agents tools repeat the caller's last answer (`PollAnswers`); one of its own when absent. */
  polls?: PollAnswers
  /** `thread_history`'s tools, for `agents_read`'s `search` of one Fin; absent until the host builds them. */
  history?: () => ThreadHistoryTools | undefined
  store(): ThreadStore | undefined
  /**
   * The account this device is signed in to now (`LiveDependencies.publicationOwner`): a Fin placed here is admitted
   * under it, and starts only while it still is (`ThreadStore.markPlacedStart`). None on a host that publishes nothing.
   */
  owner?(): string | undefined
  catalog: Pick<ThreadCatalog, "nativePath" | "ref" | "page" | "activityFor" | "subscribe" | "announce"> & Partial<Pick<ThreadCatalog, "readRef" | "watchWrites">>
  jobs: HostJobs
  live: Live
  /** This Thread continues on that harness (`continueOn`): a Fin's move and its relaunch both. */
  continueOn: ContinueOn
  /** Every conversation on this device, as an `@` picker offers them, and each one's transcript: what `context` attaches. */
  references?: Pick<ThreadCatalog, "list" | "transcriptArtifact">
  /** Starts a conversation as `mako:live-start` does: its worktree, its profile and its mode. */
  startLive(harness: string, cwd: string, options: LiveStartOptions): Promise<void>
  /** The harnesses a Fin can run on: those with a live driver here (on a cloud machine, those that run in the cloud). */
  harnesses(): readonly string[]
  /**
   * Whether a cloud machine runs `harness` (`HarnessDefinition.cloud`): the one declaration every cloud placement here
   * reads. A harness without it is never chosen for the cloud; named for it, it's refused with why and the nearest that
   * runs there. Absent (a test's world), nothing is held back.
   */
  cloud?(harness: string): CloudPlacement
  /** Whether `harness` has a CLI a Thread's shell can run, so a Session of it can be one started there. */
  runs(harness: string): boolean
  harnessLabel(harness: string): string
  /** The modes `harness`'s live driver declares, each with its access tier; undefined for one that declares none. */
  modes(harness: string): readonly LiveSessionMode[] | undefined
  /**
   * Who waits on a conversation's move into its worktree that hasn't happened yet: its agent, which asked and carries on
   * from Mako's word of how it went, or the person, who chose it.
   */
  movePending?(conversation: string): "agent" | "person" | undefined
  /**
   * Whether a Fin whose turn ends with no report is asked once to make one (`finStop`, `askToReport`): yes unless
   * false, which a test's world sets so a script written for one turn per Fin keeps its subject.
   */
  reportAsks?: boolean
  /**
   * The `mako` tools a conversation's agent was listed (`ConversationMcp.listed`): it's asked to call only one of them.
   * Undefined for one never listed any. Absent (a test's world that serves no tools), every tool counts as listed.
   */
  toolsListed?(conversation: string): ReadonlySet<string> | undefined
  /** Whether the person archived a conversation's Thread: a Fin's work ends there for good, until they restore it. */
  archived?(conversation: string): boolean
  /** The person's account for new Fins on this harness, independent of the default model. */
  finAccount?(harness: string): string | undefined
  /** What a Fin of `harness` in `cwd` may run on: the harness's catalog, Mako's pick for it, and the person's own choices there. */
  finChoices?(harness: string, cwd: string, account?: string): Promise<FinChoices>
  /** `harness`'s catalog as this host last read it, for a Fin's row; undefined before it's read. */
  catalogOf?(harness: string): readonly SessionModel[] | undefined
  /** `harness`'s account in use when it's at its limit (`HarnessAccounts.limited`); undefined while it has room. */
  limited?(harness: string): Promise<HarnessLimit | undefined>
  /**
   * `harness`'s account in use, or `account` (one a conversation is pinned to), as memory holds it (`HarnessAccounts.heldStanding`):
   * how it's billed and its last reading of limits. Never a read of its usage; `agents_status` says it has none without it.
   */
  standing?(harness: string, account?: string): Promise<HarnessStanding>
  /** What tokens of `model` cost at API prices where the harness said no cost (`priceEstimate`); undefined for a model with no price. */
  price?: Price
  /** The harnesses in the person's order (Settings › Models), most preferred first: where a Fin goes when its Apex's harness is at its limit. */
  harnessOrder?(): Promise<readonly string[]>
  /** The person's rules for which work goes to which harness and model (Settings › Models). */
  finPolicy?(): FinPolicy | undefined
  /** Whether the destination supports selecting this login for a single Thread. */
  finLoginName?(harness: string, choice: string): Promise<string | undefined>
  /**
   * A harness's accounts in the person's order as a Fin's fallback order reads them (`HarnessAccounts.standing`):
   * with it, a Fin whose account runs out starts on, or goes on at, the next step of its order (`FinMoves`).
   */
  accounts?(harness: string, on?: string, all?: boolean, model?: string): Promise<readonly FallbackAccount[]>
  /** The limit `account` is out on, as every line names it ("5-hour limit", `HarnessAccounts.limitWindow`). */
  limitWindow?(harness: string, account: string, model?: string, until?: number): Promise<string | undefined>
  /** The person's model connections as `harness`'s declared routes take them. */
  connections?(harness: string): Promise<readonly FallbackConnection[]>
  /** Whether `harness`'s session goes on under another account (`ProviderLiveDriver.accountContinuation`). */
  accountContinuation?(harness: string): AccountContinuation | undefined
  /** When a plan runs out mid-work (`RunOut`, Settings › Models); absent, ask. */
  runOut?(): RunOut
  limitApproval?(): LimitApproval
  verifyLimitAccount?(harness: string, account: string, login: string, model: string, source: boolean): Promise<(() => boolean) | undefined>
  budget?: Partial<TreeBudget>
  /** The host is closing its conversations to quit, restart or update: what waits is the next host's to start. */
  exiting?(): boolean
  /** How many of the person's Fins run at once on this device, every tree's: its capacity (`FinCapacity`); `DEVICE_CEILING` without it. */
  finLimit?(): number
  /** While `finLimit` is below what this device's hardware gives, that number and why (`FinCapacity.lowered`), for a refused start's words. */
  finLowered?(): { normal: number; why: string; lately?: number } | undefined
  /** Operations this device runs for another place's Threads under borrowing's leases: each takes a Fin's place here. */
  lent?(): number
  /** Reads the machine for its capacity, with the Fins at work here and their harnesses, as what waits is looked at. */
  observeCapacity?(working: number, mix: Readonly<Record<string, number>>, fins?: readonly { conversation: string; harness: string }[]): Promise<void>
  /** The places a start may name (`here`, `device:<name>`, `cloud`); only `here` until placement lands. */
  places?(): readonly string[]
  /** How this host reaches the person's other devices (`PlaceLink`); without it a Fin starts here only. */
  away?: PlaceLink
  /**
   * On a device: its own record in the account, read fresh, as a place an API run's tree may reach (`apiRunUnreachable`):
   * a Fin of such a tree is placed or moved here only if its key names this device and it accepts API runs. Undefined
   * where the record can't be read. A cloud machine has none: the cloud is a place a key names.
   */
  apiRunHere?(): Promise<{ id: string; name: string; apiRuns?: boolean } | undefined>
  /**
   * On a cloud machine: where the notices of a Fin here go, the account, in place of its Apex's device's runtime
   * (`NoticePost`). A device gives none, and sends each to that runtime itself.
   */
  post?: NoticePost
  /**
   * On a device: the account, for its trees (`TreeAccount`). With it this device keeps a record there of each Fin it
   * places elsewhere, and posts there the notices of a Fin here whose Apex's device does the same, so a Fin's report
   * reaches its Apex with the two devices never on at once. Without it every notice goes from device to device.
   */
  tree?: TreeAccount
  /**
   * Mail to the person's Apexes on other hosts, through the account (`MailAccount`): with it, `agents_send` reaches an
   * Apex on another device or in the cloud, and this host answers what they send its Apexes. Without it, `apex:`
   * reaches this host's Threads alone.
   */
  mail?: MailAccount
  /** The person's Apexes the account lists on other devices and in the cloud (`AccountApex`); none without it. */
  accountApexes?(): readonly AccountApex[]
  /**
   * The grant this device gave a cloud Apex for a relayed call on its Fin here (`DeviceTrustHost.check`), under the
   * person's protection mode; written down in Settings › Devices either way. Absent, nothing is checked.
   */
  relayedTrust?(call: ApexFinCall, label: string): Promise<{ run: true } | { run: false; refusal: string; why: string }>
  /** That list read again where it's read over the network (a cloud machine's), before a send or a list needs it. */
  readAccountApexes?(): Promise<void>
  /** The Git remote `cwd`'s repository is a checkout of (its `origin`), which a Fin placed elsewhere works in a checkout of; undefined for a folder with none. */
  remoteOf?(cwd: string): Promise<string | undefined>
  /** A checkout of `remote` on this device for a Fin placed here: one it has, or a clone it makes; refused with why. */
  checkoutOf?(remote: string): Promise<{ folder: string } | { refused: string }>
  /**
   * What another device clones for `cwd` (`FolderSource`): with no origin there, a project folder's members, so a Fin
   * placed elsewhere from a project folder works in that device's folder of the same project, as a new Thread's start does.
   */
  folderSource?(cwd: string): Promise<FolderSource>
  /** The project identity the account knows `cwd` by, sent with its members so the device finds its own folder of it. */
  projectIdentity?(cwd: string): Promise<string | undefined>
  /** This device's folder of a project folder for a Fin placed here (`PlacedCheckouts.findSameProject`): its own, or its repositories cloned. */
  projectCheckoutOf?(project: PlaceProject): Promise<{ folder: string } | { refused: string }>
  /** Verify an already prepared private checkout and return the source's confined cwd before its brief is started. */
  verifySource?(folder: string, source: CommittedFinSource): Promise<string>
  /** The version of moves between devices this host takes (`AgentsCapabilities.moves`); absent on a cloud machine. */
  deviceMoves?: number
  /** The instruction files `folder` has changed and not committed, which a Fin's worktree made from it lacks (`instructionEdits`). */
  instructionEdits?(folder: string): Promise<InstructionEdits | undefined>
  /** Each Thread's notes; without it none are kept or read. */
  notes?: LeadNotes
  /** How full each context is, and where its harness compacts. */
  contextRoom?: Pick<ContextRoom, "now" | "near">
  /** A Thread's own data folder, which any of its agents may send files from (`filesToSend`). */
  threadData?(thread: string): string | undefined
  /**
   * The most access a Fin started here from another device may have: without it, `PLACED_CEILING` on a device, and its
   * lead's on a cloud machine, which the account made for that Fin alone.
   */
  placedCeiling?(): AccessTier
  /**
   * On a device: what the account's runs say binds the tree of a placed Fin's lead, by where the lead runs and its
   * Thread there (`@mako/protocol/device-runs`'s `ApiRunBoundAsk`); null where no run has it; undefined from a gateway
   * that can't say (the start's own binding then holds, at this device's ceiling). Throws where the account can't be
   * read. A start that brings an API run's binding is held to this answer, never to the binding it brought.
   */
  apiRunBound?(lead: { device: string; thread: string; handed?: { key: string; mail: string } }): Promise<{ bound: ApiRunBound; access: AccessTier } | null | undefined>
  /**
   * Tells the account that `sender`, of an API run's tree, sent `apex` work on this device in the message `mail`
   * (`API_RUN_HANDED_PATH`), so a Fin that message's answering turn places on another device is held to the run's key.
   * Its words where the account wouldn't take it; throws where it can't be reached.
   */
  apiRunHanded?(handed: { sender: string; apex: string; mail: string; key: string; via?: string }): Promise<string | undefined>
  /** What bounds the cloud's Fins (the person's plan and spend ceiling), once Fins start there; nothing without it. */
  cloudLimits?(): CloudFinLimits
  /**
   * Starting Fins in the cloud, once that's open: no shipping wiring gives it yet, so `place: cloud` is refused as it
   * always was. With it, a start is reserved by the account, made into its cloud Thread on a machine of its own, and
   * placed there with its committed source, all under its one op (`CloudFins`).
   */
  cloudFins?: CloudFins
  /** The person's own instruction files, once they said they go to cloud machines: a cloud Fin's start carries them. */
  globalInstructions?(): Promise<readonly GlobalInstructionFile[] | undefined>
  /** A cloud machine writes the instruction files a Fin's start carried under its home (`placeGlobalInstructions`); absent elsewhere. */
  carryHome?(files: readonly GlobalInstructionFile[]): Promise<void>
  /** This Mac's cores, memory and load (`MacCapacity`): a start's answer says when it's busy, and it starts anyway. */
  capacity?: { read(): Promise<MacReading> }
  processes?: ProcessReads
  /** `APEX_ANSWER_MS`, shorter in tests. */
  apexAnswerMs?: number
  /** `WAKE_GRACE_MS`: how long a Fin's ended held work has to start its harness's turn before nothing woke it; shorter in tests. */
  wakeGraceMs?: number
  /** `FOCUS_MS`: how long a working Apex's turn runs before what waits for its end is steered in once; shorter in tests. */
  focusMs?: number
  /** `HOLD_RESULTS_MS`: how long an all-wait's results wait for the rest; shorter in tests. */
  holdMs?: number
  /** How long a working Fin may show no activity before its Apex hears it (`QuietWatch`); `QUIET_MS` without it. */
  quietMs?: number
  /** The system's record of its last sleep (`readLastSleep`): a Fin's quiet counts from the machine's last wake. */
  lastSleep?: LastSleep
  /** How long a collision's notice waits for the rest of its burst (`FinCollisions`); `COLLIDE_BURST_MS` without it. */
  collideMs?: number
  /**
   * The pull requests whose head is `branch` in `repoRoot`, as this host last read them (the worktree summaries'),
   * without asking GitHub; none before any were read.
   */
  heldPulls?(repoRoot: string, branch: string): readonly HeldPull[]
  /** How the pull request `key` names (`pullKey`) stood in those same readings, whatever its branch; undefined for one in none. */
  heldPullState?(key: string): HeldPull["state"] | undefined
  /**
   * Makes again the worktree Mako retired from under a finished Fin, before a message reaches its conversation
   * (`ThreadWorktreeService.restoreRetired`), and says how it went; undefined when it had none retired.
   */
  restoreWorktree?(conversation: string): Promise<WorktreeRestored | undefined> | undefined
  /** Runs `run` once after `ms` on an unreferenced timer, and returns what cancels it: a test's fake clock instead. */
  later?(ms: number, run: () => void): () => void
  /** One pull request a Fin waits on, as GitHub says it stands now (`readPull`); without it nothing is watched. */
  readPull?(target: ReadTarget): Promise<PullReading | null>
  /** Merges on GitHub for a lead's `land`, and leaves a merge queue; without it that disposition is refused. */
  landing?: PullLander
  /** Git for Fins' pull requests beside their bases (`PullUpkeep`); without it none is kept current. */
  pullBases?: PullUpkeepGit
  /** A conversation's app check under way, heard as it ends (`EnvironmentTools.watchCheck`); false when none is. */
  watchCheck?(conversation: string, tier: "quick" | "full", onEnd: (words: string) => void, signal: AbortSignal, item: CheckWatch): Promise<boolean>
  /** Reads the person's answer to a call of the conversation's on a device until it comes (`RemoteControl.watchAsk`); false when no such ask waits. */
  watchDeviceAsk?(conversation: string, device: string, ask: string, onEnd: (words: string) => void, signal: AbortSignal): Promise<boolean>
  /** The commands and scripts this host runs for waits (`WaitRuns`); without it a wait runs none here. */
  waitRuns?: WaitScriptsDeps["runs"]
  /** The servers agents left running by hand (`KeptServers`), which end with their Thread. */
  leftServers?: { end(of: { thread: string } | { session: string }, why: string): Promise<void> }
  /** One operation of the conversation's Thread on another of the person's devices (`RemoteControl.call`). */
  deviceCall?: WaitScriptsDeps["device"]
  /**
   * What a wait would run, asked of the person for a Thread whose access asks before a command (`AgentAskGate`): one ask
   * at a time, the newest. `retire`: its Thread doesn't wait for it any more.
   */
  commandAsk?: {
    raise(conversation: string, want: { kind: "command"; why: string; commands: WaitCommand[]; wait: string }): string
    retire(conversation: string): void
  }
  /** The conversation's app checks running or waiting for a build slot now, each with when it began (`EnvironmentTools.checksUnderWay`). */
  checksUnderWay?(conversation: string): Promise<readonly { tier: "quick" | "full"; since: number }[]>
  /** What the conversation's Thread left running on other devices: commands and transfers (`RemoteControl.left`). */
  deviceWork?(conversation: string): readonly LeftWork[]
  /**
   * Repo-relative files a Fin modified in its own worktree (e.g. `git status --porcelain`), catching shell writes
   * alongside `statedWrites` for the soft `outsideTouches` report audit.
   */
  changedFiles?(child: string, cwd: string): Promise<readonly string[] | undefined>
  /** What a Fin's own worktree changed that its project's main branch doesn't have (`unlandedWork`). */
  unlanded?(child: string): Promise<UnlandedWork | undefined>
  now?(): number
}

/** What a Fin of one harness may run on (`AgentsDeps.finChoices`). */
export interface FinChoices {
  /** Its catalog; empty while it hasn't been read. */
  models: readonly SessionModel[]
  /** Mako's pick for the harness (`HarnessDefaults.work`). */
  recommended?: SessionSettings
  /** The person's Settings › Models choice for it. */
  chosen?: SessionSettings
  /** The model the person last started or sent with on it. */
  used?: SessionSettings
}
