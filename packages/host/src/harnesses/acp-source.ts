import type { z } from "zod"
import type { AcpDecoderHooks, AcpPlanDecoder as AcpUpdatePlans } from "@mako/sessions/acp-decoder"
import type { LayerCapabilities } from "../contracts/mako-layer.js"
import type { NativeRoutingCapability } from "../contracts/native-routing.js"
import type { LaunchCalls } from "../contracts/native-calls.js"
import type { ModelRouteAdapter } from "./model-routes.js"
import type { AccountContinuation } from "../contracts/several-accounts.js"
import type { McpServer, ClientCapabilities, SessionNotification, CreateElicitationRequest } from "@agentclientprotocol/sdk"
import type { NativeAgentObservation } from "../contracts/native-agents.js"
import type { SessionSettings } from "@mako/sessions/settings"
import type { ProviderCapability } from "./registry.js"
import type { DriverAbsent, DriverSideQuestion, NativeFork, NativeResume, ProviderLiveDriver, ProviderSteerResult } from "./live-driver.js"
import type { InitializeResponse, RequestPermissionRequest, NewSessionRequest, PromptRequest, PromptResponse } from "@agentclientprotocol/sdk"
import type { AccessTier } from "../contracts/access.js"
import type { AcpAccessPolicy } from "./acp-access.js"
import type { NativeApprovalDecision, NativeApprovalIdentity } from "../contracts/approval-response.js"
import type { JsonObject, JsonValue } from "../contracts/json.js"
import type { NativeActivityObservation, NativeNotice } from "../contracts/native-activity.js"
import type { LivePermissionRequest, LiveSessionState, TokenCounts } from "../contracts/providers-acp.js"
import type { LiveUpdate } from "@mako/sessions/live-content"
import { event, type TranscriptEvent } from "@mako/sessions/events"
import type { ProviderTurnCause } from "@mako/sessions/provider-turn"
import type { UsageObservation } from "./session-usage.js"

export type AcpTuning = SessionSettings

interface AcpNativeMode {
  id: string
  name: string
  description?: string
}

export interface AcpLaunchOptions {
  appPath: string
  /** Mako's data folder, for a launch that keeps files of Mako's own there. */
  dataRoot?: string
  /**
   * The folder Mako stages a prompt's attachments in (`stagedAttachmentsFolder`), outside the project: a source whose
   * agent asks before it reads outside its folders grants reads of this folder alone, its harness's own way.
   */
  attachments?: string
  execPath: string
  resume?: string
  nativePath?: string
  env?: NodeJS.ProcessEnv
  tuning?: AcpTuning
  /** The access tier selected before launch, for providers that read it from flags or environment. */
  access?: AccessTier
  /** The folder the process runs in, for providers whose settings depend on it. */
  cwd: string
  /** The launch takes the agent's own spawning out (`spawnsRemoved`), for a source whose `nativeRouting` is `at-launch`. */
  nativeSpawnsOff?: boolean
  /** The launch routes the agent's calls (`ProviderStartOptions.nativeCalls`), for a source that gates them by a hook of its own. */
  routesCalls?: boolean
  /** The process only answers `initialize`, to warm the agent ahead of a start (`startPrefetch`): it opens no session. */
  warmup?: boolean
}

export interface AcpLaunch {
  /** Explicit credential method to authenticate before opening even a cached session. */
  authenticateWith?: string
  /** Asked of the executable only when initialize names no build: it omits agentInfo.version, or reports one that names none (`namesBuild`). */
  versionArgs?: string[]
  command: string
  args: string[]
  configureEnvironment(env: NodeJS.ProcessEnv): void
  /** The account's sign-in variables: a Thread's Setup values never replace, add or remove them for the agent. */
  accountVariables?: readonly string[]
  /** Shown in the conversation once the session is ready, such as the provider's own permission rules. */
  notices?: TranscriptEvent[]
  /**
   * This launch has no hook to answer the agent's calls as they're made, though its source's `layer.interception` is
   * native: its instructions carry the refused routes as rules (`UNCHECKED_CALLS`), as for a harness with no hook.
   */
  callsUnchecked?: true
  /** The launch's process exited: what the launch holds for it, such as a folder only it may run in, is let go. */
  ended?(): void
  /**
   * How long the agent's process can work for this launch's account, where its sign-in goes stale in a process that
   * runs on (agy's Agent Platform credentials past 60 minutes, t3code #48319): from `renewAfterMs` a process at rest is
   * let go between turns (`ProviderLiveDriver.renewBy`), and the next message wakes a new one; at `cutAfterMs` a turn
   * still running is carried on in a new process from the saved session, as a stale sign-in's is (`AcpTurnEnd`
   * `restart`), its exit saying `reason`.
   */
  lifetime?: { renewAfterMs: number; cutAfterMs: number; reason: string }
  /** `holdsWrites`: what this launch's `holdsWrites` answered, for a config that installs its hook to match. */
  prepareMcp?(servers: readonly McpServer[], env: NodeJS.ProcessEnv, holdsWrites?: boolean): Promise<() => Promise<void>>
  /**
   * For a source that gates calls by a command hook in the launch's own config (`ProviderAcpSource.hookWrites`):
   * whether this launch can hold its agent's writes, so nothing the person set up runs beside that hook. Asked before
   * `prepareMcp`, with the person's own config still in `env`, and of the MCP servers Mako passes the launch
   * (`process`: run as a process and not Mako's own). False when it can't say.
   */
  holdsWrites?(launch: { env: NodeJS.ProcessEnv; cwd: string; servers: readonly { name: string; process: boolean }[] }): Promise<boolean>
  /** Observe native decisions without taking over the provider's permission policy. */
  prepareApprovals?(input: {
    root: string
    env: NodeJS.ProcessEnv
    previous: readonly NativeApprovalIdentity[]
    publish(decision: NativeApprovalDecision): void
  }): Promise<AcpApprovalObserver>
}

export interface AcpApprovalObserver {
  identify(request: RequestPermissionRequest): Promise<NativeApprovalIdentity | undefined>
  identifyElicitation?(request: CreateElicitationRequest): NativeApprovalIdentity | undefined
  observe?(notification: SessionNotification): void
  dispose(): Promise<void>
}

/** Provider-owned process launch and environment for an interactive ACP agent. */
/**
 * Reopening an ACP session in a new agent process, with `session/load`.
 * `locate` finds the session's source from its id alone once the agent has
 * written it. A session is resumed only from a located source, and the
 * thread catalog finds one only after it has indexed the file, so without
 * it a process that dies in a new session's first turn could not be
 * continued.
 */
export type AcpResume =
  | (Omit<Extract<NativeResume, { kind: "native" }>, "locate"> & {
      locate(input: { nativeId: string; cwd: string; env: NodeJS.ProcessEnv }): string | undefined
      /** Run before `session/load` in `cwd`, for an agent that loads a session only from where it keeps it. */
      beforeLoad?(input: { nativeId: string; cwd: string; env: NodeJS.ProcessEnv }): Promise<void>
    })
  | DriverAbsent

/**
 * How a second `session/prompt` during a running turn behaves, verified
 * against the real agent. `concurrent-prompt` folds it into the running
 * turn; `interrupting-prompt` cancels the current step and continues with
 * the message. `extension` names the agent's own request, sent
 * `{ sessionId, text }`, that joins the running turn at its next step;
 * `outcome` parses only definite replies so the queue never repeats a
 * message the agent may have received.
 */
export type AcpSteering =
  | { kind: "supported"; via: string; hears: string; wire: "concurrent-prompt" | "interrupting-prompt" | { extension: string; outcome: z.ZodType<ProviderSteerResult> } }
  | DriverAbsent

/** Subagents, observed by the provider's own child evidence; shared ACP owns only binding lifetime and delivery. */
export type AcpAgents =
  | {
      kind: "observed"
      via: string
      /**
       * Whether an update on the session belongs to a child, which the
       * transcript never shows, live or replayed: what the observer's
       * `observe` answers "child" for, read from the update alone.
       */
      child?(update: SessionNotification): boolean
      /**
       * Where the observer reads a child's spend that the agent reports
       * nowhere on the wire, which it hands on as `spent`: a stream then
       * records `observed/spent` frames for the decoder to count.
       */
      spend?: string
      observe(input: {
        nativeId: string
        observedAgents?: readonly NativeAgentObservation[]
        cwd: string
        env: NodeJS.ProcessEnv
        publish(agent: NativeAgentObservation): void
        /**
         * Spend a child made that the agent reports nowhere on the wire,
         * read from the child's own evidence (its store): what each read
         * adds, never a running total, and none of what the session's own
         * replies count. The session counts it, and its stream records it
         * (`AcpObservedRecord`) so a replay counts it where live did.
         */
        spent(tokens: TokenCounts): void
      }): Promise<AcpAgentObserver> | AcpAgentObserver
    }
  | DriverAbsent

/**
 * What Mako's ACP client offers an agent at `initialize`, before a source's
 * own `clientCapabilities`. An agent offers some tools only to a client that
 * can answer them: Devin 3000.10.23 hides `ask_user_question` from one
 * without `elicitation.form`.
 */
export function acpClientCapabilities(source: Pick<ProviderAcpSource, "clientCapabilities"> | undefined): ClientCapabilities {
  return {
    fs: { readTextFile: false, writeTextFile: false },
    session: { configOptions: { boolean: {} } },
    elicitation: { form: {} },
    ...source?.clientCapabilities,
  }
}

/** What a native fork has to work with: the session, the checkpoint it forks at, and the agent as the driver launches it. */
export interface AcpForkInput {
  nativeId: string
  /** What `checkpoint` read when the turn the fork follows ended. */
  checkpoint: string
  executable: string
  args: readonly string[]
  env: NodeJS.ProcessEnv
  cwd: string
  clientCapabilities: ClientCapabilities
  /** The conversation the fork is for, which owns any process it starts. */
  owner: string
  /** Aborted when the conversation closes before it has started. */
  signal: AbortSignal
}

/**
 * How an ACP agent forks. A native fork reads, as each turn ends, the
 * agent's own name for that point in the session, the turn's checkpoint;
 * `open` makes the agent's copy of the session ending there and returns its
 * id, which the driver opens with `session/load`, as it resumes a session.
 */
type AcpFork =
  | (Extract<NativeFork, { kind: "native" }> & {
      checkpoint(session: { nativeId: string; env: NodeJS.ProcessEnv; cwd: string }): string | undefined
      open(input: AcpForkInput): Promise<string>
    })
  | Exclude<NativeFork, { kind: "native" }>

/** The live session's connection, as a side question uses it. */
export interface AcpSidePeer {
  sessionId: string
  /** The agent's reply as JSON; each side question reads its own shape from it. */
  extMethod(method: string, params: JsonObject): Promise<JsonValue>
  prompt(params: PromptRequest): Promise<PromptResponse>
  /** Hands the side chain's updates (see `AcpSideQuestions.chain`) to `listener` until the returned function runs. */
  listen(listener: (update: SessionNotification) => void): () => void
}

/**
 * The harness's own side question over its ACP connection. `chain`: the
 * session updates that belong to a side answer, which the transcript never
 * shows, live or replayed.
 */
export type AcpSideQuestions =
  | {
      kind: "native"
      via: string
      chain?(update: SessionNotification): boolean
      ask(peer: AcpSidePeer, question: DriverSideQuestion): Promise<string>
    }
  | DriverAbsent

/**
 * A failure the harness's own store recorded for a prompt: its words, and where the harness knows them, its kind
 * (`failureEvidence`; without it the words alone don't decide one) and the page that clears it.
 */
export interface AcpPromptFailure {
  error: string
  failureEvidence?: import("../contracts/provider-failure-evidence.js").ProviderFailureEvidence
  failureLink?: import("../contracts/provider-failure.js").FailureLink
}

export interface ProviderAcpSource extends ProviderCapability, AcpDecoderHooks<AcpPlanDecoder>, Pick<ProviderLiveDriver, "nativeSource" | "approvalEvidence" | "planning" | "approvalAnswerDigest" | "backgroundStop" | "nativePromptIdentity" | "questions" | "goals" | "review" | "attachments"> {
  /** What its model saw, where this harness keeps a record of it; without one, ACP's own words (`ACP_MODEL_TRACE`). */
  modelTrace?: ProviderLiveDriver["modelTrace"]
  /** Reads spend on the prompt reply for agents that report it there. */
  promptUsage?(result: PromptResponse | JsonObject): UsageObservation[]
  /**
   * For an agent that says a turn's failure only in its own store and ends the prompt `end_turn` regardless (agy keeps
   * the error as the turn's last step): what the store says of each turn, watched from when it began (`AcpTurnWatch`).
   */
  watchTurn?(input: AcpTurnWatchInput): AcpTurnWatch
  /**
   * An agent that signs in as the account Mako launched it on, never by a method picked in the session (agy reads a
   * Google sign-in from the account's own folder, and a key or an Agent Platform project from its environment and
   * settings): an `auth_required` as its session opens is that account signed out, which Mako's Sign in fixes, so the
   * start fails as `auth` rather than asking which of the agent's own methods to use. `unchecked` reads the agent's own
   * record since the launch (`since`, host epoch ms) for a sign-in it only couldn't check, its reason (agy's refresh
   * that never reached Google, t3code #41406): that start fails as `network`, and goes again by itself.
   */
  accountSignIn?: { unchecked(env: NodeJS.ProcessEnv, since: number): string | undefined }
  /**
   * The words an agent says, as its reply, when it lost what runs its turns and can't go on in this process (agy's
   * "Agent connection was lost and could not be re-established: …", after which it answers every prompt "Session not
   * found"): its reason, else undefined. Mako ends the process once the prompt ends, and the turn goes on in a new
   * one from the saved session (`turnRecovery`).
   */
  agentGone?(text: string): string | undefined
  /**
   * An agent that runs one of its slash commands named anywhere in a prompt, not only at its start (agy 1.5.22 ran
   * `/goal` quoted mid-sentence, and looped on it): every command it lists that isn't the prompt's first word is sent
   * with a word joiner after its slash, which the model reads as the same words and the agent runs as nothing
   * (`inertPromptCommands`). A command the prompt starts with runs as the person meant.
   */
  commandsAnywhere?: { verified: string }
  fork: AcpFork
  sideQuestions: AcpSideQuestions
  /** ACP itself carries no suggestion; an agent's extension for one is a gap Mako hasn't built, said with why. */
  promptSuggestions: DriverAbsent
  agents: AcpAgents
  compaction: import("./acp-compaction.js").AcpCompactionSpec
  /**
   * Prompt content the agent reads though its `initialize` does not
   * advertise it, each with the run that showed it. Sent inline, not as a
   * file link the model would have to open.
   */
  readsUnadvertised?: { image?: { verified: string } }
  /**
   * What the agent reads of a file its prompt links to, where that isn't any file: `text` for one that reads a text
   * file's words into the prompt and drops any other file, with the run that showed it. Such a file is named in the
   * prompt's words instead (`acpPromptBlocks`).
   */
  linksRead?: { reads: "text"; verified: string }
  /**
   * For an agent that asks before reading outside its folders and takes no rule for a folder at launch: Mako answers
   * its read of a file it staged for the prompt (`stagedReadOption`), each of the call's locations in that folder, so
   * the person isn't asked for a file they attached. `verified` is the run that showed the ask.
   */
  stagedReads?: { verified: string }
  /**
   * For an agent that asks before every MCP tool, one its server lists as read-only (`readOnlyHint`) too: Mako answers
   * for its own `mako` tools it lists so (`readOnlyMakoOption`), and for no other server's. An automation's run at Accept
   * edits otherwise waits on its first look at its own worktree with nobody there to allow it. `tool` is the `mako` tool
   * a call names as the agent writes it, `undefined` where the name could be another handed server's; `verified` is the
   * run that showed the ask.
   */
  asksReadOnlyTools?: { tool(call: RequestPermissionRequest["toolCall"], servers: readonly string[]): string | undefined; verified: string }
  /** Provider evidence of background commands, and how Stop ends them. Required when Stop ends background work. */
  observeBackground?(): AcpBackgroundObserver
  /**
   * For an agent that leaves what a cancelled turn's script started running under init, in the agent's own group: after
   * Stop Mako ends that (`CommandGroups.endOrphans`). What any provider leaves as it exits ends for all of them
   * (`ProviderGroups`). `via` is the run that showed it.
   */
  commandGroups?: { via: string }
  /**
   * What the agent writes only to its own files while a turn runs and says over ACP once the turn or the call ends
   * (agy's retries of a refused model request, a backgrounded command's output so far), read once a second while a
   * turn runs. Opened once the session has its id; what it reads the host draws and records as drawn.
   */
  liveFiles?(input: { nativeId: string; env: NodeJS.ProcessEnv; since: number }): AcpLiveFiles
  /** How Mako recovers a turn whose model stopped answering, for an agent that waits on it with no limit of its own. */
  stallRecovery?: AcpStallRecovery
  /**
   * Turns the agent starts on its own. Declared only by an agent that reports
   * when such a turn ends, over ACP or in its store (`stored`): without that, a
   * turn opened on unprompted output could never settle, so its output stays
   * with the previous turn.
   */
  providerTurns?(): AcpProviderTurnObserver
  /**
   * What one of the provider's vendor notifications (`_`-prefixed method),
   * or a `session/update` of a kind ACP does not declare, means in Mako's
   * shared vocabulary. Pure, so it is tested on recorded
   * payloads. `undefined` for a method the provider does not own.
   */
  decodeNotification?(method: string, params: JsonObject): AcpNotificationDecoding | undefined
  /** Whose reading a `usage_update` is, and what its `_meta` adds to ACP's own used, size and cost. Pure. */
  usageUpdate?(meta: JsonObject | undefined): AcpUsageReading
  /**
   * For an agent that reports a child's spend on the child's own session,
   * which its parent's count holds only in part (Grok's `GrokWokenSpend`):
   * what of each vendor notification's spend the session counts. Opened once
   * per launch, live and replayed, and shown every vendor notification before
   * it's screened by session. Without it a notification's spend counts as it is.
   */
  childSpend?(): AcpChildSpend
  /**
   * The window of the current model in ACP's model list (`models` in the
   * reply that opens the session, or a list the agent sends later), for an
   * agent that names its windows there and not in `usage_update`. Pure.
   */
  modelWindow?(models: JsonObject): number | undefined
  /**
   * How the agent reports its MCP servers starting, opened once per session:
   * which servers it will start, and which did not, as setup notices.
   * Consulted before `decodeNotification`. A notice naming no session is the
   * connection's, so this session's, even said before the session has an id.
   */
  mcpStartup?(): AcpMcpStartupDecoder
  /** Vendor requests (`_`-prefixed methods) the agent sends and waits on. */
  requests?: AcpVendorRequests
  /** The agent reads a project's own files only in a folder the person trusts (`AcpFolderTrust`). */
  folderTrust?: AcpFolderTrust
  /** A permission request's title when the agent leaves the tool call's title out. */
  permissionTitle?(request: RequestPermissionRequest): string | undefined
  clientCapabilities?: Pick<ClientCapabilities, "_meta">
  /** How the agent's own spawns go to Mako on every Thread with `agents_start`; an `at-launch` source reads `AcpLaunchOptions.nativeSpawnsOff`, a `per-call` one answers its hook. */
  nativeRouting: NativeRoutingCapability
  /** How the agent takes the Mako layer (`acpLayer`). */
  layer: LayerCapabilities
  /** Which of the person's model connections the agent runs on (`ProviderLiveDriver.modelRoutes`). */
  modelRoutes: ModelRouteAdapter
  /** Whether its session goes on under another account (`ProviderLiveDriver.accountContinuation`). */
  accountContinuation: AccountContinuation
  resume: AcpResume
  steering: AcpSteering
  access?: AcpAccessPolicy
  /** Update fields the agent repeats under a name the SDK drops, whose values the decoder reads elsewhere: never counted as lost. */
  mirroredUpdateFields?: readonly string[]
  /**
   * The session modes the installed agent advertises, recorded from a real
   * `session/new` so the ladder can be offered before a session exists. The
   * ids must match what the agent sends; a saved choice is validated against
   * the live list when the session starts.
   */
  nativeModes?: readonly AcpNativeMode[]
  launchOptionIds?: readonly string[]
  sessionMetadata?(tuning: SessionSettings): NewSessionRequest["_meta"]
  /**
   * What the session request's `_meta` tells the agent of the MCP servers Mako hands it in `mcpServers`, by name, where
   * the agent needs telling how to offer them (agy 1.5.26 offers a client's servers' tools only by name, through its
   * `call_mcp_tool`, unless they're named eager). Merged with the request's other `_meta` (`sessionMeta`).
   */
  mcpServersMeta?(names: readonly string[]): NonNullable<NewSessionRequest["_meta"]>
  /**
   * Where the agent takes Mako's blocks into its own system prompt, when its `initialize` offers it: the session
   * request's `_meta` carrying them (`systemPrompt.meta`), on every `session/new` and `session/load`, so Mako's note
   * leaves them out. An agent that doesn't offer it hears them in the note, as any ACP agent does.
   */
  systemPrompt?: {
    via: string
    offered(capabilities: InitializeResponse["agentCapabilities"]): boolean
    meta(text: string): NonNullable<NewSessionRequest["_meta"]>
  }
  /** How the agent asks Mako before its tool calls, where it can: Mako answers each from the Thread's routing (`ProviderStartOptions.nativeCalls`). */
  callHooks?: AcpCallHooks
  /**
   * Where the agent instead runs a command hook from its launch's config before each of its tools, posting the call
   * to Mako's conversation server and waiting for the answer (`heldAnswer`): a launch that says so
   * (`AcpLaunch.holdsWrites`) sends a turn's message at once, and a call that may write waits for its checkpoint
   * (`ProviderLiveDriver.firstWrite`, whose `submitRuns` this carries).
   */
  hookWrites?: { via: string; submitRuns?(text: string): boolean }
  available(appPath: string): boolean
  launch(options: AcpLaunchOptions): Promise<AcpLaunch | null>
}

/**
 * A turn is stalled when it is open and nothing has happened for `afterMs`: no update from the agent, nothing new in
 * its own files (`liveFiles`), no message from the person sent into it, and nothing it waits on: no call open (a command, a subagent, a long write the agent
 * reported starting), no background task, no subagent working, no question or approval for the person, no retry the
 * agent is waiting out. Mako then says so in one quiet line, cancels the request that hung and sends
 * `MODEL_STALL_PROMPT` into the same session, which keeps everything the turn did; after `retries` such recoveries the
 * next stall fails the turn instead. `afterMs` must pass the longest silence the agent keeps while still working, a
 * model writing a large call before it says anything of it.
 */
export interface AcpStallRecovery {
  /** The evidence for `afterMs` and for how the agent takes a cancel and the prompt after it. */
  via: string
  afterMs: number
  retries: number
  /**
   * What became of a message the person sent into the turn while it was stalled: `kept`, the agent put it in the
   * session as it arrived, so the resumed request carries it; `resent`, it's lost with the cancelled request, so it is
   * the resumed prompt.
   */
  steers: "kept" | "resent"
}

/** What a turn's store is read with: where the session's store is, the launch's environment, and when it started. */
export interface AcpTurnWatchInput {
  locate: () => string | undefined
  env: NodeJS.ProcessEnv
  /** Host epoch ms the launch started: the agent's logs before it are another launch's. */
  launchedAt: number
  /**
   * This launch's first turn carries on one whose process Mako ended so it could go on in a new one (`AcpTurnEnd`
   * `restart`), for this cause: what needed the restart, said again, is the account's or the agent's own fault, and
   * fails the turn as itself.
   */
  restarted?: string
}

/** What Mako knows of the turn as one of its prompts ends, beside the store (`AcpTurnWatch.ended`). */
export interface AcpTurnFacts {
  /** The agent said something over ACP during the turn: words, thinking, a call or a plan. */
  output: boolean
  /** The prompt was a slash command, which runs the agent's own code and may say nothing. */
  command: boolean
  /** The model answered a turn before this one in this process, on the model this turn runs. */
  modelAnswered: boolean
}

/**
 * What the store says of a turn whose prompt ended `end_turn`:
 * - `failed`: the turn failed with `error`, classified by its words.
 * - `resume`: it failed on something the same session gets past (a model request that failed partway, its stream cut):
 *   Mako sends `TURN_RESUME_PROMPT` into the turn, once a turn; a second is `failed`.
 * - `restart`: the agent's process can't go on (its sign-in token went stale in it, it ran a prompt without its model):
 *   Mako ends the process and the turn goes on in a new one from the saved session (`turnRecovery`), once.
 */
export type AcpTurnEnd = { kind: "resume" | "restart"; error: string } | ({ kind: "failed" } & AcpPromptFailure)

/** What the store says of a turn that went silent (`stallRecovery`): its reply finished, or a failure ended it. */
type AcpStalledTurn = { kind: "replied" } | ({ kind: "failed" } & AcpPromptFailure)

/** A turn's store, watched from where the turn began (`ProviderAcpSource.watchTurn`). */
export interface AcpTurnWatch {
  /** One of the turn's prompts ended `end_turn` with no other in flight: undefined when the turn went as it said. */
  ended(facts: AcpTurnFacts): AcpTurnEnd | undefined
  /** The turn went silent: read before Mako cancels and asks again; undefined when the store says nothing of an end. */
  stalled(): AcpStalledTurn | undefined
}

export interface AcpLiveFiles {
  /** Every update of the session, so it follows which calls run. */
  observe(update: SessionNotification["update"]): void
  /** What its files added since the last read. */
  read(): Promise<AcpLiveReading>
  dispose(): void
}

export interface AcpLiveReading {
  /** What the turn is doing that it says nowhere else; `null` once that's over. */
  activity?: NativeActivityObservation | null
  /** Running calls' output so far, whole. */
  outputs: readonly { id: string; output: string }[]
}

export interface AcpBackgroundReport {
  sessionId: string
  running: number
  /** The work the report names, for the roster: each changed entry, observed as any agent is. */
  items?: readonly NativeAgentObservation[]
}

/** What Stop can use to end a session's background work once its turn is cancelled. */
interface AcpBackgroundControl {
  sessionId: string
  /** The session's running count as last reported. */
  running: number
  /** A vendor request (`_`-prefixed method) whose answer Stop does not need. */
  request(method: string, params: JsonObject): Promise<void>
  /** Close the session, which ends the work it started, and resume it in the same process. */
  reopen(): Promise<void>
}

/** Each hook returns the named session's running count when the notification reports one. */
export interface AcpBackgroundObserver {
  sessionUpdate?(notification: SessionNotification): AcpBackgroundReport | undefined
  /** Vendor notifications (`_`-prefixed methods), whose payloads the provider parses. */
  extension?(method: string, params: JsonObject): AcpBackgroundReport | undefined
  /** End all of the session's background work, as Stop does on every harness. */
  stop(control: AcpBackgroundControl): Promise<void>
  /** End one entry it reported `stoppable`, leaving the rest running. */
  stopOne?(control: AcpBackgroundControl, nativeId: string): Promise<void>
}

/**
 * Whose reading a `usage_update` is. The main agent's moves the context
 * meter and adds its spend; a subagent's own call adds its spend to the
 * conversation's and leaves the main context alone; a repeat of a reading
 * already counted adds nothing.
 */
export type AcpUsageReading =
  | { of: "agent"; observations: UsageObservation[] }
  | { of: "subagent"; observations: UsageObservation[] }
  /** A reading that restates a call already counted; what it carries besides (a running bill) still counts. */
  | { of: "repeat"; observations?: UsageObservation[] }

export interface AcpNotificationDecoding {
  /** The session the notification names; notices for another session are not applied. */
  sessionId?: string
  /**
   * The notification's specific kind, the method plus the payload's own
   * discriminator where it has one (`_x.ai/session_notification/auto_compact_started`),
   * so an unknown one is logged under its own name.
   */
  kind: string
  /** `[]` for a notification deliberately not shown; `undefined` for one the provider does not know. */
  notices: NativeNotice[] | undefined
  state?: Pick<Partial<LiveSessionState>, "title">
  /** What the notification says about tokens, cost or the window, for the session's usage meter. */
  usage?: UsageObservation[]
  /** A new model list in ACP's shape, replacing the one the session opened with; `modelWindow` reads it. */
  models?: JsonObject
  /** About the agent process rather than one session; Mako runs one session per process, so it is this session's. */
  connectionWide?: true
  /** The native event's own id, when the provider gives one; it names the notification's markers. */
  id?: string
}

/** What of a vendor notification's spend a session counts (`ProviderAcpSource.childSpend`), notification by notification. */
export interface AcpChildSpend {
  screen(params: JsonObject, usage: UsageObservation[] | undefined): UsageObservation[] | undefined
}

export interface AcpMcpStartupDecoder {
  /** `undefined` for a notification that says nothing about MCP startup. */
  decode(method: string, params: JsonObject): AcpNotificationDecoding | undefined
  /**
   * Resolves once the agent says every MCP server it was handed has settled, connected or failed, for an agent that
   * starts them behind its session's opening and runs a prompt without those still connecting. The session's first
   * prompt waits for it (at most `MCP_SETTLE_WAIT_MS`), so Mako's own tools are there for its first turn.
   */
  settled?: Promise<void>
}

/** A plan the user builds by answering a request with `approve`. */
export interface AcpPlanApproval {
  plan: string
  approve: string
}

/**
 * One session's plan handover: the proposed-plan updates a session update
 * carries, and on the live side the plan a permission request builds.
 */
export interface AcpPlanDecoder extends AcpUpdatePlans {
  /** The plan a permission request builds, and the option that builds it at `planReturn`, the tier Plan replaced. */
  approval?(request: RequestPermissionRequest, planReturn?: AccessTier): AcpPlanApproval | undefined
}

/** What the agent is sent when the user picks `optionId`. */
interface AcpAnswer {
  optionId: string
  result: JsonObject
}

/** A request put to the user: what the desk shows, and for a vendor request, what each choice sends. */
export interface AcpAsk {
  request: Pick<LivePermissionRequest, "title" | "detail" | "kind" | "options" | "implementsPlan" | "questions" | "feedbackOption">
  /** Absent for ACP's own permission request, whose answer is the chosen option. */
  answers?: AcpAnswer[]
  /** What the agent is sent for `request.feedbackOption` chosen with the person's words. */
  feedback?(text: string): JsonObject
  /** For a request that asks `questions`: what the agent is sent for the user's answers, by question ID. */
  answered?(answers: Record<string, string[]>): JsonObject
  /** Sent when the request ends with no choice, as when the session stops. */
  dismissed?: JsonObject
}

/**
 * The vendor requests an agent sends, each read as a question for the user
 * and the answer each choice sends back. Pure. Mako answers any other
 * method, or one that does not parse, method-not-found.
 */
/**
 * An agent's hooks a client registers over ACP: `meta` goes into the `_meta`
 * of `session/new`, `session/load` and `session/resume`, and each matching
 * call arrives as a `method` request that Mako answers at once, with no one
 * asked. A hook that isn't answered in time fails open.
 */
export interface AcpCallHooks {
  meta: JsonObject
  method: string
  answer(params: JsonObject, thread: LaunchCalls, spawnsOff?: boolean): JsonObject
  /**
   * A hook's shell call, where the agent's hooks cover its shell: the command, and whether the hook runs before it
   * (a build waits there for its slot, `BuildGate`) or after it (its slot frees). The hook's timeout must outlast the
   * wait (`BUILD_HOOK_SECONDS`).
   */
  shell?(params: JsonObject): { command: string; before: boolean } | undefined
  /** The answer to a hook after a shell call, with words the model reads beneath its output (`ProviderStartOptions.keptNotes`). */
  withWords?(answer: JsonObject, words: string): JsonObject
  /**
   * Where the hooks cover the agent's tools that may write and the agent waits for their answer: a turn's message
   * goes at once and such a call waits for its checkpoint (`ProviderLiveDriver.firstWrite`, `WriteHolds`).
   */
  writes?: {
    via: string
    /** Whether a hook's call, answered so, is one that runs and may write. */
    holds(params: JsonObject, answer: JsonObject): boolean
    /**
     * Whether the person's own setup runs code beside these hooks, so a launch can't hold writes: asked of the harness
     * itself, as the launch runs it, with the MCP servers Mako passes it (`process`: run as a process and not Mako's
     * own). True when it can't say.
     */
    personCodeRuns(launch: { executable: string; env: NodeJS.ProcessEnv; cwd: string; servers: readonly { name: string; process: boolean }[] }, answers: Map<string, boolean>): Promise<boolean>
  }
}

export interface AcpVendorRequests {
  methods: ReadonlySet<string>
  decode(method: string, params: JsonObject): AcpVendorRequest | undefined
}

export interface AcpVendorRequest {
  /** The session the request names; one for another session is refused. */
  sessionId: string
  /** Transcript content the request carries, such as the plan it asks to approve. */
  updates: LiveUpdate[]
  ask: AcpAsk
  /** The agent asks to trust `folders` (`AcpFolderTrust`): answered as the person answered before the session opened, if they did. */
  trust?: { folders: readonly string[] }
}

/**
 * An agent that reads a project's own files (its instructions, skills, MCP
 * servers and hooks) only in a folder the person trusts, and reads its
 * instructions only as a new session opens. Mako asks before a new session
 * opens in an untrusted folder, so no turn runs without them unasked: a Fin's
 * harness waits on the card, which its Apex hears as what it waits on. The
 * agent's own trust request (`AcpVendorRequest.trust`) is then answered with
 * that answer, never asked again.
 */
export interface AcpFolderTrust {
  /**
   * `trusted`: the agent reads the project's files, or it has none the agent would skip. `inherited`: the person
   * trusts the project this folder is Mako's copy of (a Fin's folder of
   * several repositories), so Mako grants `folders` without asking.
   * `untrusted`: Mako asks `ask` before the session opens, and grants
   * `folders` on an answer `granted` reads as trust.
   */
  standing(cwd: string, env: NodeJS.ProcessEnv, place?: "cloud"): { kind: "trusted" } | { kind: "inherited"; folders: readonly string[] } | { kind: "untrusted"; folders: readonly string[]; ask: AcpAsk }
  /** Whether the person has trusted the folder's project in the agent itself, whatever it holds (not `standing`'s "nothing to skip"). */
  trusts(cwd: string, env: NodeJS.ProcessEnv): boolean
  /** Whether an answer, to Mako's ask or the agent's request, trusts the folder. */
  granted(answer: JsonObject): boolean
  /** Records the trust where the agent reads it, as the agent itself writes it. */
  grant(folders: readonly string[], env: NodeJS.ProcessEnv): Promise<void>
}

/** Output that begins a turn: a turn the agent announced opens at the first of it while the session is idle. A tool update can still belong to the turn before. */
export const TURN_CONTENT: ReadonlySet<string> = new Set(["agent_message_chunk", "agent_thought_chunk", "tool_call", "plan"])

/** Vendor notifications about turns the agent started itself. */
/**
 * A turn the agent says it starts on its own, and why. `wakes`: the agent
 * said it will run that turn even when it announced it while another turn
 * ran (Grok's `will_wake`), so it opens the turn the agent starts after the
 * running one.
 */
export type AcpProviderTurnCause = { sessionId: string; wakes?: true } & ProviderTurnCause

export interface AcpProviderTurnObserver {
  /** The agent announced the next turn it starts on its own, and why. Without an announcement, no turn opens. */
  cause?(method: string, params: JsonObject): AcpProviderTurnCause | undefined
  /** The same announcement, carried by a session update; it sees child-owned updates too. */
  updateCause?(notification: SessionNotification): AcpProviderTurnCause | undefined
  /** The agent ended its current turn; `interrupted` when a cancel ended it. */
  ended(method: string, params: JsonObject): { sessionId: string; interrupted: boolean } | undefined
  /**
   * What a cause reported while a turn runs becomes. `marker`: the agent
   * takes it into that turn and its store keeps it there, so it is drawn
   * where it arrived, as saved history draws it (Devin writes a completion
   * that arrives mid-turn into the turn as its `<subagent_completion_notification>`).
   * Absent: it draws nothing, unless the cause says the agent `wakes` on it.
   */
  midTurn?: "marker"
  /**
   * For an agent that says nothing over ACP of a turn it starts itself but its output, nor of its end, and keeps both
   * in a store the host reads (agy, `antigravityOwnTurns`). Output that comes while no turn runs and none was
   * announced waits for the store to say which run it came from: one the agent started itself opens a turn with its
   * cause, which ends when the store says that run did, with what it spent.
   */
  stored?: AcpStoredTurns
}

/** A store's account of the turns an agent starts itself (`AcpProviderTurnObserver.stored`). */
export interface AcpStoredTurns {
  /** The session opened, its store where `locate` says: what it holds now was there before. */
  opened(locate: () => string | undefined): void
  /** Output came while no turn runs and none was announced: the cause of the run of the agent's own it belongs to, or none. */
  unannounced(): Promise<ProviderTurnCause | undefined>
  /** Follows the run the last cause opened, calling `ended` once the store says it ended; returns what stops following. */
  watch(ended: (end: AcpStoredTurnEnd) => void): () => void
}

/** How a run of the agent's own ended, as its store says. */
export interface AcpStoredTurnEnd {
  /** A cancel (Stop) ended it. */
  interrupted: boolean
  /** The error that ended it. */
  failure?: string
  /** What its model calls spent, which no prompt reply counted. */
  spent: TokenCounts[]
}

/** The marker a cause reported while a turn runs draws in that turn, for an agent whose `midTurn` is `marker`. */
export function midTurnMarker(cause: ProviderTurnCause): TranscriptEvent {
  return { ...event(cause.reason, undefined, cause.body), ...cause.cause && { cause: cause.cause } }
}

export interface AcpAgentObserver {
  /** Child-owned events are consumed before parent content/settings projection. */
  observe(notification: SessionNotification): "child" | void
  dispose(): void
}

/** What keeps a slash command inert: a word joiner after the slash, invisible and read as the same words. */
const INERT_COMMAND = "/\u2060"

/**
 * `text` with each of `commands` (names without their slash) that isn't its first word made inert
 * (`ProviderAcpSource.commandsAnywhere`): a quoted command, a Fin's report naming one, a person asking what one does.
 */
export function inertPromptCommands(text: string, commands: readonly string[]): string {
  if (!commands.length || !text.includes("/")) return text
  const names = new Set(commands.map((name) => name.toLowerCase()))
  const lead = /^\s*\/[^\s/]+/.exec(text)?.[0].length ?? 0
  return text.slice(0, lead) + text.slice(lead).replace(/(^|[\s"'`([{])\/([^\s/]+)(?=$|[\s"'`)\]},.;:!?])/g, (whole, before: string, name: string) =>
    names.has(name.toLowerCase()) ? `${before}${INERT_COMMAND}${name}` : whole)
}
