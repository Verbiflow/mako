import type { HostWarmup } from "./host-warmup.js"
import type { SessionCode } from "./session-code.js"
import type { InstructionReach } from "../contracts/instruction-reach.js"
import type { MakoProcesses } from "../threads/index.js"
import type { StartPrefetch } from "./start-prefetch.js"
import type { ApprovalSubmission } from "../contracts/approval-response.js"
import type { GoalCommand, GoalStatus } from "../contracts/live-goals.js"
import type { EarlierExchange } from "../contracts/live-side-questions.js"
import type { ReviewTarget } from "../contracts/live-reviews.js"
import { ApprovalEvidenceCapabilitySchema, type ApprovalEvidenceCapability } from "./approval-capability.js"
import type { PromptDispatch } from "./prompt-dispatch.js"
import type { NativeAgentObservation } from "../contracts/native-agents.js"
import type { SessionSettings } from "@mako/sessions/settings"
import { SHOW_MEDIA_LINE } from "@mako/sessions/turn-media"
import { primerBlocks } from "../contracts/primer.js"
import type { ProviderBinding } from "../contracts/conversation-control.js"
import type { NativeResumeEvidence } from "./native-continuation.js"
import type { NativeTurnReader } from "./native-turn.js"
import type { LivePermissionResponse, PromptAttachment, LiveSessionState, LiveSessionMode, LiveSteering, TokenCounts } from "../contracts/providers-acp.js"
import type { LiveDriverEvent, LiveStartOptions } from "../contracts/live-conversations.js"
import type { McpRegistrySnapshot } from "../contracts/mcp-skills-integrations.js"
import type { ProviderCapability } from "./registry.js"
import type { ToolGrant } from "../tools/index.js"
import type { ControlLaunch } from "@mako/control-runtime/session"
import type { ThreadEnvironment } from "../contracts/thread-environments.js"
import type { AccountLaunch } from "./accounts.js"
import type { UsageAmendment } from "./account-usage-readings.js"
import type { ProviderLaunchTrace } from "./provider-launch.js"
import type { InstructionBlock, LayerCapabilities } from "../contracts/mako-layer.js"
import type { NativeRoutingCapability, RoutedThread } from "../contracts/native-routing.js"
import type { CallThread } from "../contracts/native-calls.js"
import type { ModelRouteAdapter } from "./model-routes.js"
import type { AccountContinuation } from "../contracts/several-accounts.js"
import type { ToolDelivery } from "./tool-delivery.js"
import { conversationServer, MAKO_COMPUTER_SERVER, MAKO_THREAD_SERVER } from "../contracts/mcp-reach.js"
import { LaunchEnvironmentCapabilitySchema, NativeIdentityCapabilitySchema, NativeExclusionCapabilitySchema, type LaunchEnvironmentCapability, type NativeIdentityCapability, type NativeExclusionCapability } from "../contracts/execution-context.js"
import { NativePromptIdentityCapabilitySchema, type NativePromptIdentityCapability } from "../contracts/native-prompt-identity.js"

/** Admission resolves separately from the correlated live-action-result event.
 * A provider must confirm completion, failure, or cancellation; idle is not proof.
 * An exception means delivery is unknown and must never cause an automatic replay.
 */
export type ProviderCompaction =
  | { kind: "supported"; start(id: string, actionId: string): Promise<void> }
  /** The harness compacts on its own as the context fills, and Mako cannot start it. */
  | { kind: "automatic"; reason: string }
  | { kind: "unavailable"; reason: string }

/** How long a closing provider has to end its own work before it is terminated. */
export const SHUTDOWN_GRACE_MS = 5_000

/**
 * Stop ends the turn and the background work the conversation started, on
 * every harness. A harness either ends that work on Stop, with or without a
 * running turn, or never lets it outlive the turn that started it. A harness
 * that can do neither means Stop leaves background work running on all of
 * them instead. The host holds `ends-with-turn` to its word: when a turn
 * ends, whatever its roster still shows at work in that process ends with
 * it, and a journal read later heals the same (`endedTurnsOnRead`).
 */
export type BackgroundStop =
  | { kind: "unobserved"; reason: string }
  | { kind: "ends-on-stop"; how: string }
  | { kind: "ends-with-turn"; evidence: string }

/**
 * How a turn survives the provider's process dying under it. The host
 * decides for every harness: a turn the provider accepted is reopened on its
 * native session and continued once, and anything else is left to the user.
 * What the host cannot see is the driver's share, stated here with the tests
 * that kill the process mid-turn and prove it:
 * - `accepted`: when `prompt` reports `accepted`. It must be as soon as the
 *   provider shows it has the prompt, not at turn end, or a death mid-turn
 *   leaves an unknown outcome.
 * - `exit`: how the death reaches the host: one session update with
 *   `status: "failed"` and `connection: "disconnected"` together, carrying
 *   the `nativePath` a new session resumes from when the driver knows it.
 * - `tests`: scripts, each run by an npm script, that kill the process
 *   mid-turn and check both.
 * A provider whose sessions cannot be reopened says why instead.
 */
export type TurnRecovery =
  | { kind: "continues"; accepted: string; exit: string; tests: readonly string[] }
  | { kind: "manual"; reason: string }

/**
 * A capability the driver doesn't have, with the reason the window shows:
 * `unavailable` when the harness has no such thing, `not-built` when it has
 * one Mako doesn't drive yet, which is a gap to close.
 */
export type DriverAbsent =
  | { kind: "unavailable"; reason: string }
  | { kind: "not-built"; reason: string }

/**
 * Reopening a native session in a new process. Mako closes an idle
 * conversation's process exactly when its session can be reopened, so this
 * also decides residency.
 * - `via`: how the harness reopens it.
 * - `wake`: what the next message does once Mako has closed the process.
 * - `checkpoint`: a digest of the session's source that moves when the
 *   session does; undefined when there is no source.
 * - `inspect`: native identity, source and ownership facts; shared policy
 *   decides eligibility.
 * - `locate`: where the harness keeps the session named by
 *   `binding.nativeId`, for a binding whose source was never reported, as
 *   when the process ended inside its first turn. `cwd` is the folder the
 *   session ran in and `env` the environment of its account; undefined when
 *   no record exists yet.
 */
export type NativeResume =
  | {
      kind: "native"
      via: string
      wake: string
      checkpoint(path: string): Promise<string | undefined>
      /** `mako`: the harness processes Mako's hosts recorded, each with the session it holds (`ProviderProbeTarget.mako`). */
      inspect(binding: ProviderBinding, mako?: MakoProcesses): Promise<NativeResumeEvidence>
      /** Exact native turn outcome, before a crash continuation opens or sends anything. Missing support proves no outcome. */
      readTurn?: NativeTurnReader
      locate?(binding: ProviderBinding, cwd: string, env: NodeJS.ProcessEnv): Promise<string | undefined>
      elsewhere?: ResumeElsewhere
      /** Measured not to go on in another folder: why, and the run that showed it. Left out with `elsewhere`, it's unmeasured. */
      staysPut?: ResumeStaysPut
      /**
       * How the harness itself refuses to open a session another of its processes writes, raised as `SessionBusyError`,
       * and the run that showed it. With it, a wake after Mako closed the session itself skips the ownership probe
       * (`docs/delivery-queue.md`, "Who has a session open"): the refusal is what holds.
       */
      refusesSecondWriter?: { via: string; verified: string }
    }
  | DriverAbsent

/**
 * Whether the session goes on in another folder under its native ID, as a
 * Thread's move into its worktree needs, verified against the real harness:
 * the next message resumes it there, with `via` saying how. Left out, the
 * move forks the conversation with its history instead.
 */
export interface ResumeElsewhere {
  via: string
  verified: string
}

/** A session measured to keep its first folder when resumed in another: a move forks it with its history. */
export interface ResumeStaysPut {
  reason: string
  verified: string
}

/**
 * The session a fork starts from: its native ID, the run it forks at, and its
 * native store when known. `steers` counts the messages Mako sent into that
 * run while it ran, for a harness that stores them like the prompts that open
 * turns.
 */
export interface NativeForkSource {
  nativeId: string
  runId: string
  path?: string
  steers?: number
}

/**
 * Forking a conversation at an answer. `native`: the harness forks its own
 * session, at a completed run or at a checkpoint inside one. `transcript`:
 * it has no fork of its own, so the fork opens a new session of the harness
 * whose first turn reads the transcript of the history up to that answer, as
 * a switch to another harness does; Mako never writes a session the harness
 * didn't. A native fork's `declines` says why the harness can't fork one
 * session itself, when it can't; that fork goes the `transcript` way.
 */
export type NativeFork =
  | { kind: "native"; point: "run" | "checkpoint"; via: string; declines?(source: NativeForkSource): Promise<string | undefined> }
  | { kind: "transcript"; via: string }
  | DriverAbsent

/**
 * Adding a message to the running turn. `lands` says what the harness does
 * with it. `answersOnEnd`: the harness answers every steer it still holds
 * when its turn ends, so a turn that ends, even stopped or failed, leaves no
 * steer whose fate is unknown: its answer is on its way. `hears`: when the
 * agent hears a steer it took, as another agent reads it in `agents_send`'s
 * result ("hears it …"), seen on a real run of the harness. `landing`: how
 * the person's message reaches the agent within `STEER_LANDS_MS`.
 */
export type SteerCapability =
  | { kind: "supported"; lands: LiveSteering; landing?: SteerLanding; answersOnEnd?: true; hears: string; via: string; steer(id: string, input: ProviderSteerInput): Promise<ProviderSteerResult> }
  | DriverAbsent

/**
 * How a message the person sends into a running turn reaches the agent at once, picked per harness from the latency
 * `scripts/probe-steer-semantics.ts` measures on it. `native` (the default): its own steer is heard at once.
 * `confirm`: its own steer is heard at once unless the agent is in a step it holds steers through, and the harness
 * says which by confirming delivery; one it hasn't confirmed within `STEER_LANDS_MS` is sent as a `restart`.
 * `restart`: its own steer waits for the running command to return, so Mako stops the turn and sends the message as
 * the next one, telling the agent what the stopped turn left (`steered`). An agent's own steer (`agents_send`) and a
 * question's answer always go natively.
 */
export type SteerLanding = "native" | "confirm" | "restart"

/** How long a person's steer may wait for a `confirm` harness to confirm it before the turn is restarted for it. */
export const STEER_LANDS_MS = 1_000

/** When an agent hears a steer its harness took, as its declaration says. */
export function steerHeard(steering: Extract<SteerCapability, { kind: "supported" }>): string {
  return steering.hears
}

/**
 * How the agent asks the user a question. `request`: a blocking native
 * request carrying the questions, answered through `permission`.
 * `session`: a nonblocking session question; ordinary user input retires
 * its form, exact answers preserve other questions, and native history
 * supplies the same retirement evidence after external continuation.
 * `history` is read-only catch-up that rejects unavailable or incomplete
 * evidence and never returns partial history.
 */
export type QuestionCapability =
  | { kind: "request"; via: string }
  | {
      kind: "session"
      via: string
      encodeAnswer(question: import("../contracts/live-questions.js").NativeQuestion, answers: Record<string, string[]>): string
      history?(binding: ProviderBinding): Promise<import("../contracts/live-questions.js").NativeQuestionHistory>
    }
  | DriverAbsent

/** Subagents the harness starts, observed with their progress and results. */
export type NativeAgentsCapability = { kind: "observed"; via: string } | DriverAbsent

/**
 * How a prompt's attachments reach the agent, each staged as a file first. `images`: `inline` when the model sees the
 * image itself, as the harness's own client sends it; `path` when the agent is only told where the file is. `files`:
 * any other file, by its staged path, as a link the harness reads (`link`) or named in the prompt's words (`text`).
 * Every harness takes both today; the session flows' `image` flow holds `inline` on the real CLI, and `files` holds `files`.
 */
export interface AttachmentCapability {
  images: { kind: "inline" | "path"; via: string } | DriverAbsent
  files: { kind: "link" | "text"; via: string } | DriverAbsent
}

/** What fills the running session's context, by category. */
export type ContextBreakdownCapability =
  | { kind: "itemized"; via: string; read(id: string): Promise<import("../contracts/providers-acp.js").ContextBreakdown> }
  | DriverAbsent

/**
 * What the model saw in a turn (`contracts/model-trace.ts`), read from the harness's own record of a session:
 * `recorded` reads the file at a session's path into its turns; `unknowable` says what the record never holds, each
 * a sentence. An absent one says why there's nothing to read. `harnesses/model-trace.ts` picks the turn and hides,
 * scrubs and cuts what it found.
 */
export type ModelTraceCapability =
  | { kind: "recorded"; via: string; unknowable: readonly string[]; read(path: string): Promise<import("./model-trace.js").RecordedTurns> }
  | (DriverAbsent & { unknowable: readonly string[] })

/**
 * A goal command as a driver receives it. `replacing`: an unfinished goal is
 * set already. `from`: the status a resumed goal stands at, with the objective
 * for a harness that has to be told it again.
 */
export type DriverGoalCommand =
  | (Extract<GoalCommand, { kind: "set" }> & { replacing: boolean })
  | { kind: "resume"; objective: string; from: GoalStatus; tokenBudget?: number }
  | Extract<GoalCommand, { kind: "pause" | "clear" }>

/**
 * How one goal command reaches the harness: as messages, the way its own
 * client types them, the last carrying the command; or as a call to the
 * running session. Each message goes as written, with nothing before it.
 */
export type GoalDelivery =
  | { via: "message"; texts: readonly [...string[], string] }
  | { via: "call"; run(id: string): Promise<void> }

/**
 * Keeping the agent at an objective across turns. `native`: the harness keeps
 * its own goal and reports on it, and `send` says how each of Mako's commands
 * reaches it. `mako`: the harness has none, and Mako's loop keeps the agent at
 * it, continuing after each turn until the agent reports it done or blocked.
 */
export type GoalsCapability =
  | {
      kind: "native"
      via: string
      /**
       * Who holds a goal to its token budget. `harness`: the harness, given
       * it with the goal. `mako`: Mako counts the conversation's tokens and
       * stops the turn that spends the last of it.
       */
      budget: "harness" | "mako"
      send(command: DriverGoalCommand): GoalDelivery
    }
  | { kind: "mako"; reason: string }

/** One side question as a driver receives it. */
export interface DriverSideQuestion {
  /** The side conversation it belongs to: its first question opens it, and `close` ends it. */
  side: string
  question: string
  /** The side conversation's answered exchanges, oldest first, for a harness that doesn't keep them itself. */
  earlier: readonly EarlierExchange[]
  /** The answer's text as it arrives; a harness that answers whole calls it never. */
  stream(text: string): void
  /** Aborted when the user stops the answer. */
  signal: AbortSignal
}

/**
 * A question asked beside the turn, answered from the conversation's context
 * without interrupting the turn or joining the conversation. `native`: the
 * harness's own. `fork`: Mako asks a copy of the session, which `close`
 * discards. `ask` resolves with the whole answer once it is written.
 */
export type SideQuestionsCapability =
  | {
      kind: "native" | "fork"
      via: string
      ask(id: string, question: DriverSideQuestion): Promise<string>
      close(id: string, side: string): Promise<void>
    }
  | DriverAbsent

/**
 * A next prompt the harness suggests itself after a turn (`contracts/prompt-suggestions.ts`). `pushed`: it sends one
 * after each turn once its session was asked to as it launched (`ProviderStartOptions.promptSuggestions`), which the
 * driver passes on as `live-prompt-suggestion`. `asked`: Mako asks it for one, for the completed turn `run` names, as
 * that turn ends while a window shows the Thread or once one does. Absent, Mako asks a one-shot call instead
 * (`OneShotRoutes`).
 */
export type PromptSuggestionsCapability =
  | { kind: "pushed"; via: string }
  | { kind: "asked"; via: string; ask(id: string, run: string, signal: AbortSignal): Promise<AskedSuggestion | undefined> }
  | DriverAbsent

/**
 * Naming the harness's own session after the Thread's generated title, so its own list (a resume picker, its app)
 * shows the same name. `native`: the harness's own call, on the running session.
 */
export type SessionTitleCapability =
  | { kind: "native"; via: string; set(id: string, title: string): Promise<void> }
  | DriverAbsent

/** What an `asked` harness answered: its text (none when it had no next step), the model that wrote it, and what it spent where the harness says. */
export interface AskedSuggestion {
  text: string | undefined
  model?: string
  tokens?: TokenCounts
}

/**
 * How a review reaches the harness: as the command its own client types,
 * sent as written with nothing before it, or as a call that starts the
 * review's turn the way `prompt` starts one, reporting delivery through the
 * same dispatch.
 */
export type ReviewStart =
  | { via: "message"; text(target: ReviewTarget): string }
  | { via: "call"; run(id: string, target: ReviewTarget, settings: SessionSettings | undefined, dispatch: PromptDispatch): Promise<void> }

/**
 * Starting a code review. `native`: the harness's own review. `mako`: the
 * harness has none, and Mako's review prompt asks the agent for one. Either
 * way the review is a turn of the conversation, and its findings show as the
 * review's card when they arrive as data or in a `mako-review` block.
 */
export type ReviewCapability =
  | { kind: "native"; via: string; start: ReviewStart }
  /** `reviewer`: how the prompt tells the agent to hand the review to a reviewer of its own. */
  | { kind: "mako"; reason: string; reviewer?: string }

/** Changing the running session's mode. `single`: the harness runs one mode, and why. */
export type ModeSwitching = { kind: "native"; via: string } | { kind: "single"; reason: string }

/**
 * A running agent's grant to Mako's own MCP servers: `mako-computer` for
 * browser and computer use and, when the host serves it, `mako` for the
 * Thread's worktree, app and recipe; plus the control CLI when it started.
 */
export interface ConversationTools extends ToolGrant {
  control?: ControlLaunch
}

/** Mako's servers for one launch, by the names the agent sees. Every adapter adds exactly these. */
export function conversationServers(tools: ConversationTools): Array<{ name: string; url: string }> {
  const servers = [{ name: MAKO_COMPUTER_SERVER, url: tools.computerUrl }]
  if (tools.makoUrl) servers.push({ name: MAKO_THREAD_SERVER, url: tools.makoUrl })
  // The servers on Mako's list that name secrets: every adapter hands them over as it hands Mako's own.
  if (tools.servers) servers.push(...tools.servers.filter(server => !conversationServer(server.name)))
  return servers
}

/**
 * How media reaches the person, on its own. A launch's words are
 * `launchBlocks`: the primer when it's on, and this line when it's off.
 */
export function conversationInstructions(tools: ConversationTools | undefined): string | undefined {
  return tools?.makoUrl ? SHOW_MEDIA_LINE : undefined
}

/** Why an unattended start (`ProviderStartOptions.unattended`) that needed a person to sign in failed. */
export const UNATTENDED_SIGN_IN = "It isn't signed in here, and nobody is here to sign it in."

/** What a conversation owner starts a session with. Host-only: never in the renderer wire contract or journals. */
export interface ProviderStartOptions extends LiveStartOptions {
  /** Known native occurrences from this binding, including answered ones. Keep
   * identities on callback replay; observe only, never send saved answers again. */
  observedApprovals?: import("../contracts/approval-response.js").NativeApprovalIdentity[]
  /** Prior child identities for this exact resumed binding; states require fresh evidence. */
  observedAgents?: NativeAgentObservation[]
  /** The harness's last session totals for this exact resumed binding, which its process may restore. */
  observedUsage?: import("../contracts/providers-acp.js").NativeTotals
  /** The owner's generation-fenced sink: a replaced or hibernated owner hears nothing more. */
  emit: (event: LiveDriverEvent) => void
  mcpSnapshot?: () => Promise<McpRegistrySnapshot>
  fork?: NativeForkSource
  conversationTools?: ConversationTools
  /** Set on the agent process with `applyThreadEnvironment`, beside the control environment. */
  threadEnvironment?: ThreadEnvironment
  /** The project's instruction files this harness doesn't load itself (`LiveDrivers` reads them as it starts). */
  projectInstructions?: InstructionReach
  /**
   * Present where the host serves `agents_start`, so the harness's own spawns
   * go to Mako (`nativeRouting` capability), and the Thread's role as Mako's
   * instructions read it now. Absent: every native spawn is the harness's own.
   */
  nativeRouting?: () => RoutedThread
  /**
   * The Thread as native calls read it now (`routeShellCall`,
   * `routeNativeTool`): where the harness asks before a call, its shell
   * commands and own tools that Mako has tools for are routed. Absent where
   * the host serves no Mako tools.
   */
  nativeCalls?: () => CallThread
  /**
   * Asked as a turn is about to end, where the harness asks first (Claude Code's Stop hook): the words that send a Fin
   * back to call `agents_report` (`Agents.finStop`), or undefined to let the turn end. Absent where the host serves no
   * Mako tools; a harness that can't ask hears Mako's note after its turn instead.
   */
  finStop?: () => string | undefined
  /**
   * Nobody is at this host to sign a harness in (a cloud machine, whose sign-ins come from the account): a start that
   * would ask a person to sign in fails at once, saying the harness isn't signed in, instead of waiting for an answer.
   */
  unattended?: boolean
  /**
   * The account this conversation runs on instead of the harness's selected one: a Fin moved off an account at its
   * limit (`contracts/fin-fallback.ts`). Read as it launches and before each input, so a pin set or cleared since
   * reopens the session on the account it names, as a change of selection does. Absent: the selected account.
   */
  pinnedAccount?: () => string | undefined
  /**
   * Whether this launch carries Mako's instruction blocks (`primerText`),
   * and on Claude the `fin` subagent and the in-process `mako` server.
   * Absent means yes. The eval's off arm passes false: only how media is
   * shown, over HTTP.
   */
  primer?: boolean
  /** Claude: `false` serves `mako` over HTTP rather than in-process (`ToolGrant.makoServer`). The eval's arm for that comparison. */
  inProcessMako?: boolean
  /**
   * Whether a harness that suggests a next prompt by itself (`promptSuggestions` `pushed`) is asked to, read as it
   * launches: the person's switch is on and only the person drives the Thread, never a Fin. Absent means no.
   */
  promptSuggestions?: () => Promise<boolean>
}

type LaunchWording = Pick<ProviderStartOptions, "conversationTools" | "primer" | "nativeRouting" | "nativeCalls" | "threadEnvironment">

/**
 * The layer's instruction blocks for one launch. The `routes` and `policy`
 * blocks when the primer is on. Only how media is shown when it's off.
 */
export function launchBlocks(options: LaunchWording, delivery?: ToolDelivery): InstructionBlock[] {
  if (!options.conversationTools?.makoUrl || (delivery && delivery.thread !== "offered")) return []
  if (options.primer === false) return [{ id: "show-media", text: SHOW_MEDIA_LINE }]
  const recipe = options.threadEnvironment?.recipe ?? options.nativeCalls?.().recipe
  return primerBlocks({
    role: options.nativeRouting?.().role ?? "thread",
    // A committed recipe waiting for approval isn't "no recipe": the guide would only set up another in its place.
    noRecipe: recipe?.kind === "none" && !("unapproved" in recipe && recipe.unapproved),
    computer: !delivery || delivery.computer === "offered",
  })
}

/** The blocks as one text, for a harness that takes them in one append slot. */
export function launchInstructions(options: LaunchWording): string | undefined {
  const blocks = launchBlocks(options)
  return blocks.length ? blocks.map((block) => block.text).join("\n\n") : undefined
}

/** What a driver's own start receives: the owner's options and the account admission launched it on. */
export interface AdmittedStartOptions extends ProviderStartOptions {
  /** This launch's trace, opened by admission; the driver records its phases on it. */
  trace: ProviderLaunchTrace
  /** The account's environment, held while the session runs. Use it; never resolve the selection again. */
  accountLaunch: AccountLaunch
  /** Amends that account's usage from limits the session reported, so its meter moves without a request. */
  observeUsage(amend: UsageAmendment): void
}

/**
 * How the harness plans natively: a mode on its ladder, or a setting chosen
 * per send beside the model. `proposal` names the native record that carries
 * the plan to Mako's plan card, live and in saved history.
 */
export type PlanningCapability = (
  | { via: "mode"; mode: string; proposal: string }
  | { via: "setting"; option: string; proposal: string }
) & { feedback: PlanFeedback }

/**
 * How what the person types in reply to a plan reaches the agent. In the
 * refusal, the plan request names the answer that carries the words
 * (`LivePermissionRequest.feedbackOption`); otherwise they go as the next
 * message.
 */
export type PlanFeedback =
  | { kind: "in-refusal"; via: string }
  | { kind: "next-message"; reason: string }

export interface ProviderLiveDriver extends ProviderCapability {
  launchEnvironment: LaunchEnvironmentCapability
  /**
   * Where the harness takes Mako's instruction blocks as its own, never as
   * the person's words: Claude's appended system prompt, Codex's turn
   * context, OpenCode's instructions file. Absent, Mako's note before a
   * prompt carries them once, and again when they change, and every reader
   * of history strips that note. `holds`, where the slot is the agent's to
   * offer per session (Antigravity's system prompt): whether this
   * conversation's session took them; false sends them in the note.
   */
  makoInstructions?: { via: string; holds?(conversationId: string): boolean }
  /**
   * Whether this conversation's session opened without the project's instruction files, which its harness reads only
   * as a session opens, though it would read them now: Grok's, trusted on its own card mid-conversation. Mako hands
   * them all over in its words then (`LiveDrivers.projectFiles`).
   */
  projectFilesUnread?(conversationId: string): boolean
  /**
   * Whether the person has trusted `folder`'s project in this harness itself, for a harness that reads a project's own
   * files only in a folder they trust: what a Mac keeps for the repository in the account (`ProjectTrust`).
   */
  projectTrusted?(folder: string): boolean
  /**
   * Where the harness runs Mako's code before each of its agent's tools, every
   * tool that may write included, and waits for its answer: a turn's first
   * write waits for the turn's checkpoint to hold the workspace (`WriteHolds`),
   * so the checkpoint is exact. A turn's message goes at once either way; absent,
   * the harness's first report of a tool decides whether the checkpoint was in
   * time (`LiveCheckpoints.begin`).
   */
  firstWrite?: {
    via: string
    /**
     * Where the agent can write into a command left running from an earlier turn with no hook between (Codex's
     * `write_stdin`), why: a turn holds no writes while one of the conversation's commands runs, and its first
     * reported tool decides instead.
     */
    openCommands?: string
    /**
     * Whether submitting `text` runs the person's code with no tool call between, which nothing could hold or
     * report: a message that does waits for the checkpoint itself (`LiveCheckpoints.beforeSubmission`), at most the
     * checkpoint's wait. Told from the text as it is sent, in the harness's own syntax; where that can't be told
     * surely, true.
     */
    submitRuns?(text: string): boolean
  }
  /** Native principal evidence, separately from configured account selection. */
  nativeIdentity: NativeIdentityCapability
  nativeExclusion: NativeExclusionCapability
  /** Whether an accepted reference identifies a stored user message, independently of the native run ID. */
  nativePromptIdentity: NativePromptIdentityCapability
  /** Required only for native atomic exclusion. Acquisition must precede
   * opening/resuming, and protect against the native CLI as well as Mako.
   * Failed acquisition must leave no executing session behind. Native writes
   * must themselves remain excluded/fenced; a host assertion is not a lock. */
  startExclusive?(cwd: string, options: AdmittedStartOptions): Promise<{
    session: LiveSessionState
    lease: {
      /** Fail if the native authority no longer grants this executor ownership. */
      assertHeld(): Promise<void>
      /** Idempotently release this exact native grant after execution/children
       * have ended. Never release a replacement executor's grant. */
      release(): Promise<void>
    }
  }>
  /** Native record identity within a physical file, for DB/SDK locators.
   * Undefined rejects an invalid locator; ordinary transcript files omit it. */
  nativeSource?(path: string, nativeId: string | undefined): { path: string; record: string } | undefined
  approvalEvidence: ApprovalEvidenceCapability
  planning: PlanningCapability
  /** Hash the exact provider encoding before sending, without retaining answer text. */
  approvalAnswerDigest?(request: import("../contracts/providers-acp.js").LivePermissionRequest, response: LivePermissionResponse): string | undefined
  /*
   * Each capability below is declared once, here: its implemented variant
   * carries what implements it, and an absent one says why. The catalog the
   * window and the audit read is projected from these fields alone.
   */
  resume: NativeResume
  fork: NativeFork
  steering: SteerCapability
  questions: QuestionCapability
  nativeAgents: NativeAgentsCapability
  /** How the harness's own spawns go to Mako instead, on every Thread with `agents_start` (`contracts/native-routing.ts`). */
  nativeRouting: NativeRoutingCapability
  /** How the harness takes the Mako layer (`contracts/mako-layer.ts`): its adapter's capabilities. Every installed harness declares it (`test-harness-definitions.ts`). */
  layer: LayerCapabilities
  /** Which of the person's model connections it runs on, and how (`contracts/model-routes.ts`). */
  modelRoutes: ModelRouteAdapter
  /**
   * Whether its session goes on under another of the person's accounts of it (`contracts/fin-fallback.ts`): a Fin
   * whose account runs out mid-turn resumes there only where this says so.
   */
  accountContinuation: AccountContinuation
  contextBreakdown: ContextBreakdownCapability
  /** What the model saw in a turn, read from the session's record, or why it can't be. */
  modelTrace: ModelTraceCapability
  /** How a prompt's images and files reach the agent. */
  attachments: AttachmentCapability
  compaction: ProviderCompaction
  goals: GoalsCapability
  sideQuestions: SideQuestionsCapability
  promptSuggestions: PromptSuggestionsCapability
  sessionTitle: SessionTitleCapability
  review: ReviewCapability
  modeSwitching: ModeSwitching
  /** The modes a fresh session will offer, declared without starting one. */
  modes?: readonly LiveSessionMode[]
  /** The mode a fresh session runs under when nothing was chosen — the level the chip reports before launch. */
  defaultMode?: string
  backgroundStop: BackgroundStop
  /**
   * How long a ready process of this harness stays warm with nothing to do before it hibernates
   * (`live-hibernation.ts`), where that differs from `PROVIDER_IDLE_MS`: what its idle process holds weighed against
   * what reopening it costs, which prewarm-on-typing hides. `evidence` says what was measured.
   */
  idleWindow?: { ms: number; evidence: string }
  /**
   * When a session's process should be let go between turns (host epoch ms), where its account stops working in a
   * process that runs on (Antigravity on Agent Platform, `AcpLaunch.lifetime`): from then a ready one hibernates at
   * once, and the next message wakes it in a new process (`live-hibernation.ts`). Undefined for a process that runs on.
   */
  renewBy?(id: string): number | undefined
  /**
   * Stops one roster entry the provider can stop alone (one it observed as
   * `stoppable`), leaving the session and the rest of its work running.
   */
  stopNativeAgent?(id: string, nativeId: string): Promise<void>
  /**
   * A skill the session reaches was written while it runs: the session takes it now, where the harness can load what
   * Mako hands its launch again (Claude's plugin, `reloadPlugins`). Without it, the `skills` block says it.
   */
  skillsChanged?(id: string): Promise<void>
  turnRecovery: TurnRecovery
  /** What its start runs first, run ahead while a cloud machine boots (`StartPrefetch`). */
  startPrefetch: StartPrefetch
  /**
   * What its first launch loads into the host itself, which the host loads once it's ready and idle, for a harness the
   * person has used here (`host-warmup.ts`): packages and readers only, never the harness's process.
   */
  hostWarmup?: HostWarmup
  /**
   * The code that runs its sessions, where it loads at its first use rather than with the host (`session-code.ts`):
   * the driver it hands each session call to, which declares what this one does.
   */
  sessionCode?: SessionCode
  available(appPath: string): boolean
  start(cwd: string, options: AdmittedStartOptions): Promise<LiveSessionState>
  /**
   * Resolving this call is not a receipt. Report native evidence through the
   * attempt-scoped dispatch, and keep the receipt and process-death promises
   * `turnRecovery` declares.
   */
  prompt(
    id: string,
    text: string,
    attachments: PromptAttachment[],
    settings: SessionSettings | undefined,
    dispatch: PromptDispatch
  ): Promise<void>
  permission(
    id: string,
    requestId: string,
    response: LivePermissionResponse,
    dispatch: ApprovalDispatch
  ): Promise<void>
  /** Stop owns foreground, background and child effects as declared above.
   * Native interrupt acknowledgement is not cleanup evidence. Adapters must
   * retain ownership of late native events from stopped runs, never dispatch
   * replacement input, and report failed/unknown cleanup instead of readiness.
   */
  cancel(id: string): Promise<void>
  close(id: string): void | Promise<void>
  setMode(id: string, modeId: string): Promise<void>
  /** As the host quits: close every session still open, ending its process the way its own client does. */
  stop?(): void
}

/** A registered driver as the host hands it out: admission chooses each start's account. */
export type AdmittedLiveDriver = Omit<ProviderLiveDriver, "start"> & {
  start(cwd: string, options: ProviderStartOptions): Promise<LiveSessionState>
  /** The harness's declared oldest version, which a reopened session's runtime change is judged by. */
  runtimeOldest?(): string | undefined
  /**
   * Reads what a prompt's admission reads (the launch account's selection and credential revision, who it is signed
   * in as), ahead of the prompt and deciding nothing: begun as a message leaves the queue, they are read while its
   * prompt is put together, and its own admission, still made as it is sent, finds them held or under way. Never throws.
   */
  admitAhead?(id: string): void
  /**
   * A close of the binding's process failed, so it may still be alive and write its session: settles once a later close
   * confirms it gone, which admission tries by itself (on its exit and on a backoff), for a start of the binding, which
   * waits for it, and whenever this is asked, since something waits on the answer. Undefined when nothing of the binding
   * lingers. The binding's owner takes no input meanwhile, so a conversation lets go of such a process rather than send
   * to it.
   */
  lingering?(id: string): Promise<void> | undefined
}

export interface ProviderSteerInput {
  id: string
  expectedRunId: string
  text: string
  /** What Mako shows for the message, where it differs from `text` (a question's reply); its stream keeps both. */
  shown?: string
  attachments: PromptAttachment[]
}

/** A thrown transport error means delivery is unknown, never permission to resend. */
export type ProviderSteerResult =
  { kind: "accepted" } | { kind: "not-accepted"; reason: string }

/**
 * What the interface cannot type: the invariants a driver must keep. The
 * registry runs this at install, so a driver that contradicts itself fails
 * at startup rather than at a call site months later.
 */
export function validateLiveDriver(driver: ProviderLiveDriver): void {
  if (!driver.startPrefetch?.via.trim())
    throw new Error(`${driver.provider}: explain its start prefetch`)
  if (driver.hostWarmup && !driver.hostWarmup.via.trim())
    throw new Error(`${driver.provider}: explain what its host warm-up loads`)
  LaunchEnvironmentCapabilitySchema.parse(driver.launchEnvironment)
  NativeIdentityCapabilitySchema.parse(driver.nativeIdentity)
  NativeExclusionCapabilitySchema.parse(driver.nativeExclusion)
  NativePromptIdentityCapabilitySchema.parse(driver.nativePromptIdentity)
  if ((driver.nativeExclusion.kind === "atomic") !== Boolean(driver.startExclusive))
    throw new Error(`${driver.provider}: native atomic exclusion requires an exclusive start implementation, declared together`)
  ApprovalEvidenceCapabilitySchema.parse(driver.approvalEvidence)
  const interactive = driver.approvalEvidence.kind !== "no-interactive-requests"
  if (!interactive && driver.modes?.some(mode => mode.access === "ask" || mode.access === "edits"))
    throw new Error(`${driver.provider}: an asking mode requires native interactive requests`)
  if (driver.questions.kind === "request" && !interactive)
    throw new Error(`${driver.provider}: questions asked through a native request need interactive requests`)
  const resumes = driver.resume.kind === "native"
  const modeCount = driver.modes?.length ?? 0
  if ((driver.modeSwitching.kind === "native") !== modeCount > 1)
    throw new Error(`${driver.provider}: mode switching is ${driver.modeSwitching.kind} with ${modeCount} mode${modeCount === 1 ? "" : "s"} declared`)
  if (driver.modelRoutes.kind !== "absent" && !driver.modelRoutes.wires.length)
    throw new Error(`${driver.provider}: model routes name the wires they take`)
  if (driver.modelRoutes.kind === "accepts" && !driver.modelRoutes.kinds.length)
    throw new Error(`${driver.provider}: model routes name the kinds of connection they take`)
  for (const [name, text] of declaredTexts(driver))
    if (!text.trim()) throw new Error(`${driver.provider}: explain its ${name} declaration`)
  for (const mode of driver.modes ?? [])
    if (mode.access && mode.enforcement !== "provider" && mode.enforcement !== "launch" && mode.enforcement !== "mako")
      throw new Error(`${driver.provider}: mode ${mode.id} names a tier with no enforcer`)
  if (driver.defaultMode && !driver.modes?.some((mode) => mode.id === driver.defaultMode))
    throw new Error(`${driver.provider}: defaultMode ${driver.defaultMode} is not one of its declared modes`)
  const planning = driver.planning
  if (!planning) throw new Error(`${driver.provider}: doesn't say how it plans`)
  if (planning.via === "mode" && driver.modes?.find((mode) => mode.id === planning.mode)?.access !== "plan")
    throw new Error(`${driver.provider}: plans through mode ${planning.mode}, which its ladder doesn't offer as Plan`)
  if (planning.via === "mode" && planning.mode === driver.defaultMode)
    throw new Error(`${driver.provider}: a fresh session can't start in Plan unasked`)
  if (planning.via === "setting" && driver.modes?.some((mode) => mode.access === "plan"))
    throw new Error(`${driver.provider}: plans through a setting and a mode at once`)
  if (!planning.proposal.trim()) throw new Error(`${driver.provider}: says nothing of how its plan reaches Mako`)
  if (!(planning.feedback?.kind === "in-refusal" ? planning.feedback.via : planning.feedback?.reason ?? "").trim())
    throw new Error(`${driver.provider}: says nothing of how a reply to its plan reaches it`)
  const background = driver.backgroundStop
  const reason = background?.kind === "ends-on-stop" ? background.how : background?.kind === "ends-with-turn" ? background.evidence : background?.kind === "unobserved" ? background.reason : ""
  if (!reason.trim())
    throw new Error(`${driver.provider}: declare how Stop ends its background work, or the evidence that none outlives its turn`)
  if (driver.accountContinuation?.kind === "resumes" && !resumes)
    throw new Error(`${driver.provider}: a session goes on under another account on its native session, which needs native resume`)
  const recovery = driver.turnRecovery
  if (recovery?.kind === "continues") {
    if (!resumes)
      throw new Error(`${driver.provider}: a turn is continued on its native session, which needs native resume`)
    if (!recovery.accepted.trim() || !recovery.exit.trim() || !recovery.tests.length)
      throw new Error(`${driver.provider}: declare when a prompt is accepted, how a process death is reported, and the tests that prove both`)
  } else if (!recovery?.reason.trim())
    throw new Error(`${driver.provider}: declare how a turn survives its process dying, or why it cannot`)
}

/** The words each capability declaration carries, so none is left empty. */
function declaredTexts(driver: ProviderLiveDriver): [string, string][] {
  const text = (value: { kind: string; via?: string; reason?: string }) => value.via ?? value.reason ?? ""
  const { resume, fork, steering, questions, nativeAgents, nativeRouting, modelRoutes, contextBreakdown, compaction, goals, sideQuestions, promptSuggestions, sessionTitle, review, modeSwitching } = driver
  const texts: [string, string][] = [
    ["resume", text(resume)], ["fork", text(fork)], ["steering", text(steering)], ["questions", text(questions)],
    ["subagents", text(nativeAgents)], ["native routing", text(nativeRouting)], ["model routes", text(modelRoutes)], ["context breakdown", text(contextBreakdown)],
    ["compaction", compaction.kind === "supported" ? "started by Mako" : compaction.reason], ["goals", text(goals)],
    ["side questions", text(sideQuestions)], ["prompt suggestions", text(promptSuggestions)], ["session title", text(sessionTitle)], ["review", text(review)], ["mode switching", text(modeSwitching)],
  ]
  if (resume.kind === "native") texts.push(["idle wake", resume.wake])
  // A trace says what its harness keeps from Mako, readable or not: an empty list would read as "nothing hidden".
  if (driver.modelTrace) texts.push(["model trace", text(driver.modelTrace)], ["model trace's unknowns", driver.modelTrace.unknowable.join(" ")])
  if (steering.kind === "supported") texts.push(["steering's hearing", steering.hears])
  const continuation = driver.accountContinuation
  texts.push(["account continuation", continuation ? continuation.kind === "resumes" ? continuation.via : continuation.reason : ""])
  if (continuation && continuation.kind !== "unsupported" && continuation.verified !== undefined) texts.push(["account continuation's evidence", continuation.verified])
  const { images, files } = driver.attachments ?? {}
  texts.push(["images", images ? text(images) : ""], ["files", files ? text(files) : ""])
  // A routing control is declared only once it was seen to work: on which build, and how.
  if (nativeRouting.kind !== "instructions") texts.push(["native routing's version", nativeRouting.verified.version], ["native routing's check", nativeRouting.verified.how])
  return texts
}

/** Call immediately before answering a native request, after any adapter awaits. */
export interface ApprovalDispatch {
  assertCurrent(): void
  report(result: ApprovalSubmission): void
}
