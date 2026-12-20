import { BUILD_WAIT_MOST_MS, type BuildGate } from "../contracts/build-gate.js"
import { providerCall, failureEvidenceOf, ProviderFailureError, providerTextEvidence, HostFailureError, providerExitEvidence } from "../contracts/provider-failure.js"
import type { WriteHolds } from "./write-holds.js"
import type { ProjectTrust } from "./host.js"
import { folderTrustStep } from "./folder-trust-step.js"
import { CALL_GATE_HOLD_MS } from "./call-gate.js"
import type { ApprovalSubmission, NativeApprovalIdentity } from "../contracts/approval-response.js"
import { handOff, preparePrompt, preparePromptAsync, TurnInProgressError, type PromptDispatch } from "./prompt-dispatch.js"
import { z } from "zod"
import { randomUUID } from "node:crypto"
import { SHUTDOWN_GRACE_MS, type AdmittedStartOptions, type DriverSideQuestion, type ProviderSteerInput, type ProviderSteerResult } from "./live-driver.js"
import { createLiveEngine } from "./live-engine.js"
import { AcpPromptTurn, type AcpTurnEnding } from "./acp-prompt-turn.js"
import { AcpCompaction, compactionOutcome, STORE_COMPACTED } from "./acp-compaction.js"
import { durationText, manualCompaction, MODEL_STALL_PROMPT, MODEL_STALLED, modelRequestFailedEvent, modelStalledEvent, retriesEvent, TURN_RESUME_PROMPT, type TranscriptEvent } from "@mako/sessions/events"
import type { ProviderTurnCause } from "@mako/sessions/provider-turn"
import type { NativeNotice } from "../contracts/native-activity.js"
import { turnVerdict } from "./acp-turn-verdict.js"
import { openAuthenticatedSession } from "./acp-authentication.js"
import { acpAnsweredRequest, acpDefaultMode, acpInitialSelection, acpModeChange, acpNativeModes, acpReportedMode, acpSessionModes, readOnlyMakoOption } from "./acp-access.js"
import { acpClientCapabilities, inertPromptCommands, midTurnMarker, TURN_CONTENT, type AcpLaunchOptions, type AcpAgentObserver } from "./acp-source.js"
import { accessModeId, accessTierOfModeId, carriedPlanReturn, type AccessTier } from "../contracts/access.js"
import { heavy } from "../base/heavy-packages.js"
import { adapters } from "./heavy.js"
/**
 * Interactive foreign agents, over ACP.
 *
 * The reply drivers run a harness's CLI headlessly — fine for one more turn,
 * blind for real work: no streaming, no steering, and tool approvals decided
 * in advance. ACP (the Agent Client Protocol) is the other mode: the agent
 * runs as a subprocess speaking JSON-RPC over stdio, streams every thought
 * and tool call as it happens, and *asks* before doing anything its mode
 * does not already allow — which is exactly the part headless running gives
 * up. Claude Code ships an official adapter; Grok, Devin and OpenCode speak
 * it natively.
 *
 * This host keeps the protocol entirely on this side of the IPC boundary.
 * The renderer sees three things: a session (status, modes), a stream of
 * updates (text, thinking, tool calls, plan), and the occasional permission
 * or structured-input request it must answer. Everything else — handshakes, schema versions,
 * process lifecycle — stays here.
 */

import type { ChildProcessWithoutNullStreams } from "node:child_process"
import { closeProviderProcess, endProviderProcess, killedForMemory, MEMORY_KILL, providerProcessGone, spawnProviderProcess } from "./provider-process.js"
import { CommandGroups, type CommandGroupLedger } from "../base/command-groups.js"
import { homedir } from "node:os"
import { acpPromptBlocks, stagedReadOption } from "./acp-prompt.js"
import { acpReadable, acpWritable, inWireOrder, screenSessionUpdates, type LossySessionUpdate, type RefusedSessionUpdate } from "./acp-stream.js"
import type {
  Client,
  ClientSideConnection as Connection,
  CreateElicitationRequest,
  CreateElicitationResponse,
  LoadSessionRequest,
  LoadSessionResponse,
  McpServer,
  NewSessionRequest,
  NewSessionResponse,
  PromptResponse,
  RequestPermissionRequest,
  SessionConfigOption,
  SessionModeState,
  SessionNotification,
} from "@agentclientprotocol/sdk"
import { launchContext, reportedRuntime } from "../base/execution-context.js"
import { ACP_NATIVE_IDENTITY } from "./acp-live-driver.js"
import { readRuntimeVersion } from "./runtime-updates.js"
import { parseVersion } from "../contracts/runtime-version.js"
import { ProviderStartupWatch, stderrDetail } from "./provider-startup.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { ToolDelivery } from "./tool-delivery.js"
import { acpDelivery, acpLayer } from "./acp-layer.js"
import { applyLayerEnvironment, layerOf } from "./mako-layer.js"
import { instructionText, type LayerCapabilities, type MakoLayer } from "../contracts/mako-layer.js"
import { MAKO_COMPUTER_SERVER } from "../contracts/mcp-reach.js"
import { carriedBlocks } from "../contracts/primer.js"
import { bindProviderPid } from "../base/provider-children.js"
import { errorMessage } from "../base/error-message.js"
import { objectValue } from "../base/json-values.js"
import { basename } from "node:path"
import { applyAcpSettings } from "./acp-config.js"
import { acpObservedSettings } from "@mako/sessions/acp-decoder"
import { AcpDecoder, acpAnswer, type AcpRecord } from "./acp-decoder.js"
import { lineOf, nativeStream, streamRuntime, withFrame, type NativeStream, type RecordedLine } from "./native-stream.js"
import { AcpLiveFilesWatch } from "./acp-live-files.js"
import { AcpStallWatch } from "./acp-stall.js"
import type { LiveUpdate } from "@mako/sessions/live-content"
import { deliverDecoded } from "../contracts/native-decoding.js"
import { normalizeAcpOptions } from "@mako/sessions/model-catalog"
import type { AcpBackgroundObserver, AcpBackgroundReport, AcpLaunch, AcpNotificationDecoding, AcpProviderTurnCause, AcpSidePeer, AcpStoredTurnEnd, AcpTuning, AcpTurnWatch, AcpTurnWatchInput, ProviderAcpSource } from "./acp-source.js"
import type { DiscoveryProcesses } from "./discovery-process.js"
import { historyOnly, SessionUsage, type UsageObservation } from "./session-usage.js"
import { AcpModelWindow, acpNotificationUsage, acpUsageReading } from "./acp-usage.js"
import type { JsonObject } from "../contracts/json.js"
import { environmentForExecutable } from "../base/executable.js"
import { acpMcpServers } from "../tools/index.js"
import type { McpTransport } from "../contracts/mcp-skills-integrations.js"
import type { LiveInputQuestion, LivePermissionRequest, LivePermissionResponse, PromptAttachment, LiveSessionState } from "../contracts/providers-acp.js"
import type { LiveDriverEvent } from "../contracts/live-conversations.js"
import { childInput } from "@mako/sessions/child-input"

interface OpenedAcpSession {
  sessionId: string
  modes: SessionModeState | null
  model?: string
  configOptions: SessionConfigOption[]
  /** The reply itself, for what a source reads from it beyond ACP's fields (`modelWindow`). */
  reply: JsonObject
}

interface LegacySessionModelRequest {
  sessionId: string
  modelId: string
}

interface Live {
  agents?: AcpAgentObserver
  /** The agent's own files, read while its turn runs (`ProviderAcpSource.liveFiles`). */
  liveFiles?: AcpLiveFilesWatch
  /** Watches the running turn for a model that stopped answering (`ProviderAcpSource.stallRecovery`). */
  stall?: AcpStallWatch
  /** How often the running turn's model stopped answering so far. */
  stalls: number
  /** What a turn's store is read with (`ProviderAcpSource.watchTurn`). */
  turnWatchInput: AcpTurnWatchInput
  /** The running turn's store, watched from where the turn began (`ProviderAcpSource.watchTurn`). */
  turnWatch?: AcpTurnWatch
  /** The agent said something during the running turn: words, thinking, a call or a plan. */
  turnOutput?: boolean
  /** The agent said it lost what runs its turns (`ProviderAcpSource.agentGone`): its reason, until the next prompt. */
  agentGone?: string
  /** The model the agent last answered a turn on, in this process. */
  answeredModel?: string
  /** Mako ended the process to carry its turn on in a new one (`AcpTurnEnd` `restart`): what the exit reports. */
  restartCause?: string
  /** This process carries on a turn Mako ended the last one for (`restartCause`), until its first turn begins. */
  restartedFor?: string
  /**
   * What the agent said as its reply that draws as the turn failing (`ProviderAcpSource.agentMessage`), while the
   * turn's store may yet say Mako carries it on (`watchTurn`): drawn once the turn fails, never if it goes on.
   */
  heldFailures?: (() => void)[]
  /** Ends a turn still running when the process's account stops working in it (`AcpLaunch.lifetime`). */
  lifetimeTimer?: NodeJS.Timeout
  /** Mako is cancelling the request that hung and carrying the turn on. */
  recovering?: boolean
  /** The session's calls the agent reported starting and hasn't ended: a command, a subagent, a search. */
  openCalls: Set<string>
  /** The groups the agent's commands lead apart from its own, for a source whose commands outlive it (`commandGroups`). */
  commandGroups?: { groups: CommandGroups; commands: Set<string> }
  /** The subagents the agent's evidence says are working. */
  workingAgents: Set<string>
  /** What the person sent into the running turn that the agent hasn't said anything after yet. */
  waitingSteers: { text: string; attachments: PromptAttachment[] }[]
  /** Told when the agent next goes on with its turn, which a steer sent before then counts as its taking it (`liveSteer`). */
  wentOn: (() => void)[]
  compaction?: AcpCompaction
  usage: SessionUsage
  /** The model list the window is read from, for a source that declares `modelWindow`. */
  models: AcpModelWindow
  id: string
  harness: string
  cwd: string
  /** Mako's call hooks for `session/resume`, where the launch routes calls (`AcpCallHooks.meta`). */
  callHooks?: JsonObject
  emit(event: LiveDriverEvent): void
  child: ChildProcessWithoutNullStreams
  connection: Connection | null
  sessionId: string | null
  state: LiveSessionState
  pendingPermissions: Map<string, (response: LivePermissionResponse) => void>
  startup: AbortController
  promptCapabilities: {
    image?: boolean
    audio?: boolean
    embeddedContext?: boolean
  }
  configOptions: SessionConfigOption[]
  mcpServers: McpServer[]
  /** Until the session's first prompt: the agent saying the MCP servers it was handed settled (`AcpMcpStartupDecoder.settled`). */
  mcpSettling?: Promise<void>
  turn: AcpPromptTurn | null
  /**
   * Reports the running prompt accepted. ACP answers `session/prompt` only
   * when the turn ends, so the agent's first output for the turn is the
   * receipt; a process that dies mid-turn then leaves a turn its saved
   * session holds, which Mako continues rather than sends again.
   */
  turnReceipt?: () => void
  /** A turn the agent started itself is running; the agent's own notification ends it. */
  providerTurn?: boolean
  /**
   * The agent announced a turn it will start itself. Only an announced turn
   * opens: output after the agent ended a turn, such as a thought chunk
   * trailing a cancel, stays with the turn it came from.
   */
  providerTurnCause?: ProviderTurnCause
  /**
   * A turn the agent announced while another ran, which it starts once that
   * one ends: grok 1.0.46 reported a subagent's `subagent_finished` with
   * `will_wake` 0.6 s before its parent's turn completed, then ran the wake.
   * The turn ending never clears it; the next prompt Mako sends does.
   */
  heldCause?: ProviderTurnCause
  /** The announced cause is the store's (`AcpStoredTurns`): the turn it opens ends when the store says so. */
  storedCause?: boolean
  /** Stops following the store for the end of the turn the agent started itself (`AcpStoredTurns.watch`). */
  storedEnd?: () => void
  /** Updates wait behind one that waits on the store for its cause, so they're taken in wire order. */
  ordering?: Promise<void>
  /** The agent advertised `session/close`. */
  closesSession?: boolean
  background?: AcpBackgroundObserver
  /** Waiting for the running turn to settle, or for the session to end. */
  settling: Array<() => void>
  /** Stop is closing and resuming the session to end its background work; a prompt waits for it. */
  reopening?: Promise<void>
  /** The person's answer to Mako's trust card before the session opened (`AcpFolderTrust`), which answers the agent's own request. */
  trustAnswer?: JsonObject
  /** Only one native mode request may own the acknowledgment at a time. */
  changingMode?: boolean
  /** The last mode the agent itself reported, including one replayed while a session loads. */
  nativeMode?: string
  /** The tier the process was launched with, for providers that read it at start. */
  launchAccess: AccessTier | null
  /** While the session plans, the mode Plan replaced (`carriedPlanReturn`): the level the agent's own build option should keep. */
  planReturn?: string
  /** Re-read the admitted store after native persistence, never on token updates. */
  locateNativePath(): string | undefined
  /** Where a native fork after the turn that just ended starts, for an agent that forks natively. */
  checkpoint?(): string | undefined
  /** Every frame of this launch's wire, when the host keeps streams. */
  stream?: NativeStream<AcpRecord>
  /** Tells this launch's decoder the prompt Mako sent and drew, so an agent's echo of it draws nothing (`AcpUpdateDecoder.sent`). */
  sent?: (text: string, attachments: number) => void
  /** Where the side answer being written takes its side chain's updates. */
  sideListener?: (update: SessionNotification) => void
}


/**
 * A session request's `_meta`: the source's own for the launch's settings, Mako's call hooks where the launch routes
 * calls, what the agent is told of the MCP servers it's handed (`ProviderAcpSource.mcpServersMeta`), and Mako's blocks
 * for the agent's system prompt where it takes them (`ProviderAcpSource.systemPrompt`). Parts that share an agent's
 * namespace (agy's `antigravity`) are merged, so one never drops another's.
 */
export function sessionMeta(
  source: ProviderAcpSource,
  tuning: AcpTuning | undefined,
  routesCalls: boolean,
  mcpServers: readonly McpServer[],
  prompt?: NewSessionRequest["_meta"]
): NewSessionRequest["_meta"] {
  const parts = [
    tuning ? source.sessionMetadata?.(tuning) : undefined,
    routesCalls ? source.callHooks?.meta : undefined,
    mcpServers.length ? source.mcpServersMeta?.(mcpServers.map((server) => server.name)) : undefined,
    prompt,
  ].filter((part) => part != null)
  return parts.length ? parts.reduce<SessionMeta>((merged, part) => mergeMeta(merged, part), {}) : undefined
}

type SessionMeta = NonNullable<NewSessionRequest["_meta"]>

/** `b` over `a`, object values merged key by key at every depth; any other value of `b` wins. */
function mergeMeta(a: SessionMeta, b: SessionMeta): SessionMeta {
  const merged: SessionMeta = { ...a }
  for (const [key, value] of Object.entries(b)) {
    const before = MetaObject.safeParse(merged[key]).data
    const after = MetaObject.safeParse(value).data
    merged[key] = before && after ? mergeMeta(before, after) : value
  }
  return merged
}

/** A `_meta` value that is an object of its own (an agent's namespace), not a list or a scalar. */
const MetaObject = z.lazy(() => z.record(z.string(), z.unknown()))

function newSessionRequest(
  cwd: string,
  source: ProviderAcpSource,
  tuning: AcpTuning | undefined,
  mcpServers: NewSessionRequest["mcpServers"],
  routesCalls: boolean,
  prompt?: NewSessionRequest["_meta"]
): NewSessionRequest {
  const request: NewSessionRequest = { cwd, mcpServers }
  const meta = sessionMeta(source, tuning, routesCalls, mcpServers, prompt)
  if (meta) request._meta = meta
  return request
}

function loadSessionRequest(
  sessionId: string,
  cwd: string,
  source: ProviderAcpSource,
  tuning: AcpTuning | undefined,
  mcpServers: LoadSessionRequest["mcpServers"],
  routesCalls: boolean,
  prompt?: NewSessionRequest["_meta"]
): LoadSessionRequest {
  const request: LoadSessionRequest = { sessionId, cwd, mcpServers }
  const meta = sessionMeta(source, tuning, routesCalls, mcpServers, prompt)
  if (meta) request._meta = meta
  return request
}

const LegacyAcpModelsSchema = z.lazy(() => z.object({ models: z.object({ currentModelId: z.string() }).nullish() }))

const ReplySchema = z.lazy(() => z.record(z.string(), z.json()))

function replyJson(response: NewSessionResponse | LoadSessionResponse): JsonObject {
  return ReplySchema.parse(JSON.parse(JSON.stringify(response)))
}

function legacyAcpModel(response: NewSessionResponse | LoadSessionResponse): string | undefined {
  const parsed = LegacyAcpModelsSchema.safeParse(response)
  return parsed.success ? parsed.data.models?.currentModelId : undefined
}

function parseNewAcpSession(response: NewSessionResponse): OpenedAcpSession {
  return {
    sessionId: response.sessionId,
    modes: response.modes ?? null,
    model: legacyAcpModel(response),
    configOptions: response.configOptions ?? [],
    reply: replyJson(response),
  }
}

function parseLoadedAcpSession(
  response: LoadSessionResponse,
  sessionId: string
): OpenedAcpSession {
  return {
    sessionId,
    modes: response.modes ?? null,
    model: legacyAcpModel(response),
    configOptions: response.configOptions ?? [],
    reply: replyJson(response),
  }
}

/** How long a cancelled request has to be answered before Mako sends the turn on regardless, or ends an agent that won't. */
const STALL_CANCEL_WAIT_MS = 30_000

/**
 * What a launch can do of what its source declares: one with no hook to answer its calls (`AcpLaunch.callsUnchecked`)
 * answers none of them as they're made, so its instructions carry the refused routes as rules (`carriedBlocks`).
 */
export function launchReach(layer: LayerCapabilities, launch: Pick<AcpLaunch, "callsUnchecked">): LayerCapabilities {
  return launch.callsUnchecked ? { ...layer, interception: { kind: "fallback", via: "words", loses: "This launch has no hook: its calls run unchecked." } } : layer
}

/** A computer-only grant still carries the project's files, but has no Thread tools to route calls to. */
export function acpInstructionText(layer: MakoLayer, reach: LayerCapabilities): string | undefined {
  if (!layer.instructions.some((block) => block.id === "routes")) return instructionText(layer)
  const computer = layer.servers.some(server => server.name === MAKO_COMPUTER_SERVER)
  return instructionText({ ...layer, instructions: [...layer.instructions, ...carriedBlocks(reach, computer)] })
}

/** Follows which of the session's calls are open: started, and neither completed nor failed. */
function followCalls(live: Pick<Live, "openCalls">, update: SessionNotification["update"]): void {
  if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return
  if (update.status === "completed" || update.status === "failed") live.openCalls.delete(update.toolCallId)
  else if (update.sessionUpdate === "tool_call" || update.status) live.openCalls.add(update.toolCallId)
}

/**
 * Has the agent's table read again while one of its commands may be starting or running: a command call that is
 * open, or background work it reports running.
 */
function followCommandGroups(live: Pick<Live, "commandGroups" | "state">, update: SessionNotification["update"]): void {
  const watch = live.commandGroups
  if (!watch) return
  if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
    if (update.status === "completed" || update.status === "failed") watch.commands.delete(update.toolCallId)
    else if (update.kind === "execute") watch.commands.add(update.toolCallId)
    if (watch.commands.has(update.toolCallId)) return watch.groups.note()
  }
  if ((live.state.backgroundTasks ?? 0) > 0) watch.groups.note()
}

/** A compaction that ends while one Mako asked for is pending is that one. */
function asManualCompaction(notice: NativeNotice): NativeNotice {
  return notice.kind === "event" ? { ...notice, event: manualCompaction(notice.event) } : notice
}

export interface AcpEngineDependencies {
  /** Where launch version reads take their turn with the host's other discovery. */
  processes: DiscoveryProcesses
  /** Whether the harness reads MCP servers Mako prepares for it. */
  servesMcp(): boolean
  toolDelivery?: ReadonlyMap<string, ToolDelivery>
  serversVia?: "session" | "launch"
  /** The app's own files, where a bundled adapter is found. */
  appRoot: string
  /** Where a launch keeps the native approvals it observed. */
  approvalRoot: string
  /** Mako's data folder (`HarnessContext.dataRoot`), for a launch that keeps files of Mako's own there. */
  dataRoot?: string
  /** Where a prompt's attachments are staged (`stagedAttachmentsFolder`), for a launch that lets its agent read them unasked. */
  attachments?: string
  /** Where streams go (`HarnessContext.streams`); without it none are written. */
  streams?: string
  /** Where calls that may write wait for their turn's checkpoint (`HarnessContext.writeHolds`). */
  writeHolds?: WriteHolds
  /** Where a build the agent starts waits for room on the machine (`HarnessContext.builds`). */
  builds?: BuildGate
  /** Where the groups an agent's commands lead are kept for the next host (`HarnessContext.commandGroups`). */
  commandGroups?: CommandGroupLedger
  /** Hears, once a session's agent answered `initialize`, whether its system prompt holds Mako's blocks (`ProviderAcpSource.systemPrompt`). */
  instructionsHeld?(conversationId: string, held: boolean): void
  /** Hears that the agent's own trust card trusted a session's folder once it had opened without its files (`AcpFolderTrust`). */
  trustedLate?(conversationId: string): void
  /** Where the person's trust in a project is kept beyond this host (`HarnessContext.projectTrust`). */
  projectTrust?: ProjectTrust
  /** Hears when a session's process should be let go between turns, or that it no longer needs to be (`AcpLaunch.lifetime`). */
  renewBy?(conversationId: string, at: number | undefined): void
}

/**
 * How long a restart's cause stays with the session it carried on (`Live.restartedFor`): long enough for the
 * continuation Mako sends once the process is gone (`AUTO_CONTINUE_DELAY_MS`, then the reopen), and no longer, so a
 * restart hours later is a first again.
 */
const RESTART_CARRIED_MS = 10 * 60_000
/** How often a turn the lifetime would cut while it waits on the person is looked at again. */
const LIFETIME_WAIT_MS = 30_000

export type AcpEngine = ReturnType<typeof createAcpEngine>

/** One ACP agent's sessions, each a process this engine started and closes. */
export function createAcpEngine(source: ProviderAcpSource, dependencies: AcpEngineDependencies) {
  const harness = source.provider
  const engine = createLiveEngine<Live>()
  const sessions = engine.sessions
  const closingSessions = new Map<string, Promise<void>>()
  // What the harness last said loads in a folder, for this engine's life (`AcpCallHooks.writes.personCodeRuns`).
  const personCodeAnswers = new Map<string, boolean>()
  // The native sessions whose process Mako just ended to carry their turn on in a new one, and why (`Live.restartedFor`).
  const restarts = new Map<string, { cause: string; at: number }>()

  async function requestElicitation(
    live: Live,
    params: CreateElicitationRequest,
    native?: NativeApprovalIdentity
  ): Promise<CreateElicitationResponse> {
    const [{ CreateElicitationRequest: ElicitationRequest }, { elicitationContent, elicitationForm }] =
      await Promise.all([heavy.acpSdk.load("ACP elicitation"), adapters.acpElicitation.load("ACP elicitation")])
    if (!ElicitationRequest.isForm(params)) return { action: "cancel" }
    const form = elicitationForm(params.requestedSchema.properties ?? {}, new Set(params.requestedSchema.required ?? []))
    if (!form) return { action: "cancel" }
    const response = await askUser(live, params.message, form.questions, native)
    if (response.kind !== "answers") return { action: "decline" }
    const content = elicitationContent(form.questions, response.answers, form.others)
    return content ? { action: "accept", content } : { action: "decline" }
  }

  /**
   * Put questions to the user on the conversation's question card and wait.
   * A closed session answers every open question with a dismissal.
   */
  async function askUser(
    live: Live,
    title: string,
    questions: LiveInputQuestion[],
    native?: NativeApprovalIdentity
  ): Promise<LivePermissionResponse> {
    const requestId = `${live.id}-input-${live.pendingPermissions.size}-${Date.now()}`
    const request: LivePermissionRequest = {
      id: requestId,
      native,
      sessionId: live.id,
      title,
      options: [],
      questions,
    }
    return engine.ask(live, request)
  }

  /**
   * Start an interactive agent in `cwd`. With `resume`, the agent loads that
   * native session instead of starting empty — Claude Code's adapter supports
   * this, which makes "keep working on this exact session, interactively" real
   * rather than a transcript hand-off.
   */
  async function startAcp(cwd: string, options: AdmittedStartOptions): Promise<LiveSessionState> {
    const { trace } = options
    const delivery = dependencies.toolDelivery?.get(options.conversationId) ?? new ToolDelivery(options.conversationTools)
    const { ClientSideConnection, ndJsonStream, PROTOCOL_VERSION, RequestError } =
      await trace.step("sdk-load", () => heavy.acpSdk.load(`${harness} session`))
    const policy = source.access
    // A chosen launch tier wins, from the mode or, when the mode is a native one
    // such as Plan, from the level beside it; a stale one falls back to the
    // provider's declared default so the process always launches at the level
    // the desk will report, never at a leftover configuration the user cannot see.
    const requestedAccess = [options.modeId, options.launchModeId]
      .map((modeId) => (modeId ? accessTierOfModeId(modeId) : null))
      .find((tier) => tier && policy?.launch?.includes(tier))
    const launchTier = requestedAccess ?? policy?.default
    const launchAccess =
      launchTier && policy?.launch?.includes(launchTier) ? launchTier : null
    const { env, account } = options.accountLaunch
    const workingDir = cwd || homedir()
    const launchOptions: AcpLaunchOptions = {
      cwd: workingDir,
      appPath: dependencies.appRoot,
      ...dependencies.dataRoot && { dataRoot: dependencies.dataRoot },
      ...dependencies.attachments && { attachments: dependencies.attachments },
      execPath: process.execPath,
      resume: options.resume,
      nativePath: options.threadPath,
      env,
      tuning: options.tuning,
    }
    if (launchAccess) launchOptions.access = launchAccess
    if (options.nativeCalls) launchOptions.routesCalls = true
    const adapter = acpLayer(harness, source.layer, source.nativeRouting)
    if (adapter.apply(layerOf({ nativeRouting: options.nativeRouting }), options.conversationId).spawnsOff())
      launchOptions.nativeSpawnsOff = true
    const spec = await trace.step("runtime-discovery", () => source.launch(launchOptions))
    if (!spec) throw new Error(`${harness} does not speak ACP here yet`)

    const id = options.conversationId
    // The owner supplies a generation-fenced sink. Old connection events must
    // not mutate a replacement owner or undo deliberate hibernation.
    const send = options.emit
    const mcpSnapshot = await trace.step("mcp-preparation", () => options.mcpSnapshot?.() ?? Promise.resolve({ cwd: workingDir, generatedAt: Date.now(), servers: [], providers: [] }))

    // The nested-session guard: Claude Code refuses to start inside another
    // Claude Code. Mako is not one, but it may have been *launched from* one,
    // and the variable would be inherited. The selected account's config home
    // rides in the same way it does for headless runs.
    delete env.CLAUDECODE
    delete env.CLAUDE_CODE_ENTRYPOINT
    spec.configureEnvironment(env)
    const accountHeld = (spec.accountVariables ?? []).map((name) => [name, env[name]] as const)
    applyLayerEnvironment(env, options)
    // A project's own GEMINI_API_KEY is for its app; the agent keeps the account its launch was decided for.
    for (const [name, value] of accountHeld) if (value === undefined) delete env[name]; else env[name] = value
    const executable = await dependencies.processes.executables.find(spec.command, env)
    if (!executable) throw new Error(`${harness} is not installed`)
    // Before MCP preparation: a native fork only copies the session, so it starts none of the conversation's servers.
    const forkEnvironment = options.fork ? environmentForExecutable(executable, env) : undefined
    const fork = source.fork
    if (options.fork && fork?.kind !== "native") throw new Error(`${harness} has no native fork`)

    const preparedServers = acpMcpServers(mcpSnapshot, harness, ["stdio", "http", "sse"])
    const makoMcp = adapter.apply(layerOf({ conversationTools: options.conversationTools }), options.conversationId).servers
    preparedServers.push(...makoMcp)
    const makoServers = new Set(makoMcp.map((server) => server.name))
    const launchServers = preparedServers.map((server) => ({ name: server.name, process: "command" in server && !makoServers.has(server.name) }))
    // A source whose own config carries Mako's hook says whether this launch holds writes before that config is written.
    const hookHolds = dependencies.writeHolds && options.nativeCalls && spec.holdsWrites
      ? await trace.step("settings", () => spec.holdsWrites!({ env, cwd: workingDir, servers: launchServers }))
      : false
    const disposeMcp = await trace.step("mcp-preparation", () => spec.prepareMcp?.(preparedServers, env, hookHolds))
    const approvals = await trace.step("observation", () => spec.prepareApprovals?.({
      root: dependencies.approvalRoot, env,
      previous: options.observedApprovals ?? [],
      publish: decision => send({ type: "live-approval-decision", id, decision }),
    }))
    // This launch's writes are held only where Mako's hooks gate them and nothing the person set up runs beside them.
    const writes = dependencies.writeHolds && options.nativeCalls ? source.callHooks?.writes : undefined
    const holdsWrites = hookHolds || (writes ? !await writes.personCodeRuns({ executable, env, cwd: workingDir, servers: launchServers }, personCodeAnswers) : false)
    const launchedAt = Date.now()
    const child = trace.sync("spawn", () => spawnProviderProcess(executable, spec.args, {
      cwd: workingDir,
      env: environmentForExecutable(executable, env),
    }, { kind: `acp:${harness}`, owner: id, session: options.resume ?? null }))

    child.once("close", () => {
      spec.ended?.()
      void approvals?.dispose().catch(() => hostWarn("acp", "Approval observation cleanup failed", { harness, conversation: id }))
      void disposeMcp?.().catch(() => console.error("Provider MCP configuration cleanup failed"))
    })

    const context = launchContext("acp", ACP_NATIVE_IDENTITY, account, executable)
    const live: Live = {
      id,
      harness,
      cwd: workingDir,
      ...options.nativeCalls && source.callHooks && { callHooks: source.callHooks.meta },
      child,
      connection: null,
      sessionId: null,
      state: {
        executionContext: context,
        id,
        harness,
        cwd: workingDir,
        title: options.title,
        status: "starting",
        connection: "starting",
        modes: [],
        currentMode: null,
        configOptions: [],
      },
      pendingPermissions: new Map(),
      stalls: 0,
      turnWatchInput: { locate: () => located(), env, launchedAt },
      openCalls: new Set(),
      ...source.commandGroups && child.pid && { commandGroups: { groups: new CommandGroups(child.pid, { ...dependencies.commandGroups && { ledger: dependencies.commandGroups } }), commands: new Set<string>() } },
      workingAgents: new Set(),
      waitingSteers: [],
      wentOn: [],
      usage: new SessionUsage(),
      models: new AcpModelWindow(source),
      settling: [],
      startup: new AbortController(),
      promptCapabilities: {},
      configOptions: [],
      mcpServers: [],
      turn: null,
      launchAccess,
      // A start in Plan names the level beside it; a wake, the one the host kept (`LiveSessionState.planReturn`).
      ...options.launchModeId && { planReturn: options.launchModeId },
      locateNativePath: () => located(),
      checkpoint: fork?.kind === "native"
        ? () => live.sessionId ? fork.checkpoint({ nativeId: live.sessionId, env, cwd: workingDir }) : undefined
        : undefined,
      emit: send,
    }
    sessions.set(id, live)
    dependencies.writeHolds?.attend(id, holdsWrites)
    // The session's last process was ended to carry its turn on here: a turn that needs that again fails as itself.
    const carried = options.resume ? restarts.get(options.resume) : undefined
    if (options.resume) restarts.delete(options.resume)
    if (carried && Date.now() - carried.at < RESTART_CARRIED_MS) live.restartedFor = carried.cause
    // An account whose sign-in stops working in a process that runs on: let go between turns from `renewAfterMs`, a
    // turn still running at `cutAfterMs` carried on in a new process (`AcpLaunch.lifetime`).
    const lifetime = spec.lifetime
    if (lifetime) {
      dependencies.renewBy?.(id, launchedAt + lifetime.renewAfterMs)
      const cut = () => {
        live.lifetimeTimer = undefined
        if (live.state.status !== "running" || !live.turn || live.restartCause || live.state.connection !== "connected") return
        // A turn waiting on the person keeps its card: it's looked at again shortly, and carried on once it's answered.
        if (live.pendingPermissions.size) {
          live.lifetimeTimer = setTimeout(cut, LIFETIME_WAIT_MS)
          live.lifetimeTimer.unref()
          return
        }
        hostWarn("acp", "the account's sign-in stops working in this process; carrying the running turn on in a new one", { harness, conversation: id, ageMs: Date.now() - launchedAt })
        restart(live, lifetime.reason)
      }
      live.lifetimeTimer = setTimeout(cut, Math.max(0, launchedAt + lifetime.cutAfterMs - Date.now()))
      live.lifetimeTimer.unref()
    }
    let open: (sessionId: string | null) => void = () => undefined
    const opened = new Promise<string | null>((resolve) => { open = resolve })
    live.startup.signal.addEventListener("abort", () => open(null), { once: true })

    let stderr = ""
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000)
    })
    const watch = new ProviderStartupWatch(child, { harness, stderr: () => stderr })
    hostLog("acp", "spawned", {
      harness,
      conversation: id,
      pid: child.pid,
      command: basename(executable),
      args: spec.args.join(" "),
      cwd: workingDir,
      resume: options.resume,
      mcpServers: preparedServers.length,
    })
    const located = () =>
      live.sessionId
        ? ((source.resume.kind === "native" ? source.resume.locate({ nativeId: live.sessionId, cwd: workingDir, env }) : undefined) ?? live.state.nativePath)
        : live.state.nativePath
    child.on("exit", (code, signal) => {
      live.storedEnd?.()
      live.storedEnd = undefined
      clearTimeout(live.lifetimeTimer)
      if (spec.lifetime) dependencies.renewBy?.(id, undefined)
      // A failure the agent said as its reply was held for its turn's end: one Mako ended the process to carry on is
      // never drawn, any other exit draws it, as the turn ends on it.
      const held = live.heldFailures?.splice(0) ?? []
      if (!live.restartCause) for (const draw of held) draw()
      live.agents?.dispose()
      live.liveFiles?.dispose()
      live.stall?.dispose()
      live.compaction?.dispose()
      live.startup.abort()
      // Its commands' own groups, which its exit leaves running when it didn't close its session (`commandGroups`).
      void live.commandGroups?.groups.end().then((groups) => {
        if (groups.length) hostLog("acp", "ended the commands the agent left running", { harness, conversation: id, pid: child.pid, groups: groups.join(",") })
      })
      hostLog("acp", "exited", {
        harness,
        conversation: id,
        pid: child.pid,
        code,
        signal,
        status: live.state.status,
        // Durable logs carry no native output; a failure says it on the session.
        stderrBytes: stderr.length,
      })
      engine.release(live)
      if (live.state.status === "closed") return
      // A process Mako ended to carry its turn on in a new one is a dropped connection: the turn goes on by itself.
      const restart = live.restartCause
      const memory = !restart && killedForMemory(child)
      update(live, {
        status: "failed",
        connection: "disconnected",
        nativePath: located(),
        backgroundTasks: 0,
        failureEvidence: restart ? { kind: "network", source: "host" } : memory ? MEMORY_KILL.evidence : providerExitEvidence(stderrDetail(stderr)),
        error:
          restart ||
          (memory ? MEMORY_KILL.message : undefined) ||
          stderrDetail(stderr) ||
          `${spec.command} exited${signal ? ` on ${signal}` : code === null ? "" : ` with code ${code}`}`,
      })
    })

    // Its output is all read once its pipes close: the launch's stream is finished.
    child.once("close", () => live.stream?.ended())

    const decoder = new AcpDecoder(source, () => live.state.settings)
    live.sent = (text, attachments) => decoder.sent(text, attachments)
    const stream = nativeStream<AcpRecord>(harness, id, () => ({ settings: { model: live.state.settings?.model ?? null } }), dependencies.streams, () => live.state.nativeId)
    if (stream) live.stream = stream
    /**
     * Records a message as `acpDecoderSource` reads it: `{ method, params }`, `{ request, params }`
     * for one the agent waits on, `{ response, result }` for the reply that opened the session, or
     * `{ observed, ... }` for what the source's observer read beside the wire.
     */
    const record = (message: AcpRecord) => stream?.record(message)
    // A state patch goes through `update`, which settles waiters once the turn ends.
    const sink = { ...engine.sink<never>(live, { effect: () => undefined }), patch: (patch: Partial<LiveSessionState>) => update(live, patch) }
    /**
     * An allowed command the agent asked about waits for a build slot before the answer lets it run: the ACP path for
     * an agent whose hooks don't reach Mako. One whose hooks did took the slot there, and passes here at once.
     */
    const allowed = async (params: RequestPermissionRequest, optionId: string) => {
      const line = acpShellLine(params.toolCall)
      if (line && params.options.find((option) => option.optionId === optionId)?.kind.startsWith("allow")) await dependencies.builds?.enter(id, line, BUILD_WAIT_MOST_MS)
      return { outcome: { outcome: "selected" as const, optionId } }
    }
    const client: Client = {
      async requestPermission(params: RequestPermissionRequest) {
        record({ request: "session/request_permission", params })
        const request: LivePermissionRequest = {
          id: `${id}-perm-${live.pendingPermissions.size}-${Date.now()}`,
          native: await approvals?.identify(params).catch(() => undefined),
          sessionId: id,
          ...decoder.permission(params, planReturnTier(live)).request,
        }
        // A read of a file Mako staged for the prompt, where the agent's own rules can't allow its folder (`stagedReads`).
        const staged = source.stagedReads ? stagedReadOption(dependencies.attachments, params.toolCall, params.options) : undefined
        if (staged !== undefined) {
          hostLog("acp", "allowed a read of a staged attachment", { harness, conversation: id })
          return { outcome: { outcome: "selected" as const, optionId: staged } }
        }
        // One of Mako's own tools that only reads, where the agent asks whatever its server lists (`asksReadOnlyTools`).
        const own = source.asksReadOnlyTools?.tool(params.toolCall, live.mcpServers.map((server) => server.name))
        const looked = readOnlyMakoOption(own, options.conversationTools?.readOnlyTool, params.options)
        if (looked !== undefined) {
          hostLog("acp", "allowed one of Mako's own read-only tools", { harness, conversation: id, tool: own ?? null })
          return { outcome: { outcome: "selected" as const, optionId: looked } }
        }
        // A tier Mako makes true by answering (`AcpAccessPolicy.answered`) approves the call it covers without a card.
        const approved = acpAnsweredRequest(source.access, live.state.currentMode, request, params.toolCall.toolCallId)
        if (approved !== undefined) {
          hostLog("acp", "approved a call the access level covers", { harness, conversation: id, mode: live.state.currentMode, tool: params.toolCall.kind ?? params.toolCall.title ?? null })
          return allowed(params, approved)
        }
        const response = await engine.ask(live, request)
        const chosen = response.kind === "choice" ? response.optionId : null
        if (chosen === null) return { outcome: { outcome: "cancelled" as const } }
        return allowed(params, chosen)
      },
      async extMethod(method: string, params: JsonObject) {
        // A call hook records nothing: it's Mako's, not the transcript's. It answers at once, but for a call that may
        // write, which waits for its turn's checkpoint where the turn holds writes.
        if (source.callHooks?.method === method && options.nativeCalls) {
          const answer = source.callHooks.answer(params, options.nativeCalls())
          // A build waits for its slot before the checkpoint, so the checkpoint holds the workspace as it runs.
          const shell = dependencies.builds && source.callHooks.shell?.(params)
          if (shell && !shell.before) dependencies.builds?.ended(id, shell.command)
          else if (shell && answer.decision !== "deny") await dependencies.builds?.enter(id, shell.command, BUILD_WAIT_MOST_MS)
          if (source.callHooks.writes?.holds(params, answer)) await dependencies.writeHolds?.beforeWrite(id, undefined, CALL_GATE_HOLD_MS)
          return answer
        }
        const frame = record({ request: method, params })
        const vendor = decoder.request(method, params)
        // Grok asks about folder trust from a task it starts with the session, so the request can land before session/new's reply.
        const sessionId = live.sessionId ?? (vendor ? await opened : null)
        if (!vendor || vendor.sessionId !== sessionId) {
          engine.unknown(live, method, vendor ? "unreadable" : "unknown", params)
          throw RequestError.methodNotFound(method)
        }
        withFrame(frame, () => engine.emitUpdates(live, vendor.updates))
        // Asked before the session opened: the person's answer stands for this process.
        if (vendor.trust && live.trustAnswer) return live.trustAnswer
        const response = await engine.ask(live, {
          id: `${id}-request-${live.pendingPermissions.size}-${Date.now()}`,
          sessionId: id,
          ...vendor.ask.request,
        })
        const answer = acpAnswer(vendor.ask, response)
        // Trusted on the agent's own card, its session goes on without the files it read only as it opened.
        if (vendor.trust && source.folderTrust?.granted(answer)) {
          dependencies.trustedLate?.(id)
          dependencies.projectTrust?.keep(live.cwd, harness)
        }
        return answer
      },
      async unstable_createElicitation(params: CreateElicitationRequest) {
        return requestElicitation(live, params, approvals?.identifyElicitation?.(params))
      },
      async sessionUpdate(params: SessionNotification) {
        if (live.sessionId && params.sessionId !== live.sessionId) return
        // Before everything else: a side answer is neither transcript nor a turn the agent started.
        if (side?.chain?.(params)) {
          live.sideListener?.(params)
          record({ method: "session/update", params })
          return
        }
        return inOrder(() => {
          if (!awaitsStoredCause(params.update.sessionUpdate)) return takeUpdate(params)
          return (async () => {
            const cause = await stored!.unannounced().catch(() => undefined)
            if (cause && awaitsStoredCause(params.update.sessionUpdate)) {
              live.providerTurnCause = cause
              live.storedCause = true
            }
            takeUpdate(params)
          })()
        })
      },
      async extNotification(method: string, params: JsonObject) {
        live.stall?.progress()
        const frame = record({ method, params })
        const report = background?.extension?.(method, params)
        reportBackground(report)
        const observed = observeProviderTurn(method, params)
        const startup = mcpStartup?.decode(method, params)
        const native = startup ?? source.decodeNotification?.(method, params)
        const decoded = native && (startup || native.connectionWide) ? { ...native, sessionId: native.sessionId ?? live.sessionId ?? undefined } : native
        if (decoded) withFrame(frame, () => applyNotification(decoded, { method, params }))
        else if (!observed && !report) engine.unknown(live, method, "unknown", { method, params })
      },
    }
    /** Updates are taken in wire order: one waiting on the store holds those after it. */
    function inOrder(take: () => Promise<void> | void): Promise<void> | void {
      const next = live.ordering ? live.ordering.catch(() => undefined).then(take) : take()
      if (!next) return
      live.ordering = next
      void next.finally(() => { if (live.ordering === next) live.ordering = undefined }).catch(() => undefined)
      return next
    }
    /**
     * Output while no turn runs and none was announced, from an agent whose store says which run it came from
     * (`AcpStoredTurns`): it waits for the store to name the run's cause, so a run the agent started itself opens a turn.
     */
    function awaitsStoredCause(kind: string): boolean {
      return Boolean(stored && live.sessionId && TURN_CONTENT.has(kind) && live.providerTurnCause === undefined && live.heldCause === undefined &&
        !live.providerTurn && !live.compaction && (live.state.status === "ready" || live.state.status === "failed"))
    }
    /** The store says the turn the agent started itself ended: it settles, with what it spent. */
    function endStoredTurn(end: AcpStoredTurnEnd): void {
      live.storedEnd = undefined
      for (const tokens of end.spent) record({ observed: "spent", tokens })
      observeUsage(end.spent.map((tokens) => ({ kind: "spent" as const, tokens })))
      if (!live.providerTurn) return
      live.providerTurn = false
      if (live.state.status !== "running") return
      const nativePath = located()
      update(live, end.failure
        ? { status: "failed", lastStop: "failed", error: end.failure, failureEvidence: providerTextEvidence(end.failure), nativePath }
        : { status: "ready", nativePath, lastStop: end.interrupted ? "interrupted" : "completed" })
    }
    function takeUpdate(params: SessionNotification): void {
      // Recorded after what the host drew for it (a turn it opens, a marker), so a replay draws those first, as live did.
      let recorded = false
      try {
        live.stall?.progress()
        reportBackground(background?.sessionUpdate?.(params))
        followCommandGroups(live, params.update)
        announceProviderTurn(providerTurns?.updateCause?.(params))
        // Before the child filter: a subagent's reading is never transcript, and its spend is the conversation's.
        if (params.update.sessionUpdate === "usage_update") {
          const read = acpUsageReading(source, params.update)
          observeUsage(read.observations ?? [])
          return
        }
        if (live.agents?.observe(params) === "child") return
        // After the child filter: a child's call isn't the transcript's, so neither is what its output files say.
        live.liveFiles?.files.observe(params.update)
        followCalls(live, params.update)
        approvals?.observe?.(params)
        live.compaction?.observe(params.update)
        if (params.update.sessionUpdate === "config_option_update") {
          live.configOptions = params.update.configOptions
          const native = acpNativeModes(live.configOptions)
          if (native) acpObserveNativeMode(id, native.currentModeId)
        }
        if (params.update.sessionUpdate === "current_mode_update") {
          acpObserveNativeMode(id, params.update.currentModeId)
          return
        }
        if (params.update.sessionUpdate === "available_commands_update") {
          update(live, {
            commands: params.update.availableCommands.map((command) => ({
              name: command.name,
              description: command.description || undefined,
              hint: command.input?.hint ? String(command.input.hint) : undefined,
            })),
          })
          return
        }
        const cause = live.providerTurnCause ?? live.heldCause
        if (cause !== undefined && !live.compaction && TURN_CONTENT.has(params.update.sessionUpdate) &&
          (live.state.status === "ready" || live.state.status === "failed")) {
          live.providerTurn = true
          update(live, { status: "running", nativeRunId: undefined, error: undefined, lastStop: undefined })
          // The observer read the cause from several notifications and timed it by the host's clock, which a replay can't.
          const frame = live.stream?.prompted({ turn: JSON.parse(JSON.stringify(cause)) })
          withFrame(frame, () => engine.emitUpdate(live, { kind: "provider-turn", ...cause }))
          live.providerTurnCause = undefined
          live.heldCause = undefined
          if (live.storedCause && stored) {
            live.storedEnd?.()
            live.storedEnd = stored.watch(endStoredTurn)
          }
          live.storedCause = undefined
        }
        // The agent saying it lost what runs its turns is no answer of the turn's: its end carries the turn on in a new process.
        const gone = params.update.sessionUpdate === "agent_message_chunk" && params.update.content.type === "text" && live.turn && !live.providerTurn
          ? source.agentGone?.(params.update.content.text) : undefined
        if (gone) live.agentGone = gone
        if (live.turn && !live.providerTurn && !live.compaction && TURN_CONTENT.has(params.update.sessionUpdate)) {
          live.turnReceipt?.()
          if (!gone) live.turnOutput = true
        }
        // The agent went on past what the person sent: it had it.
        if (TURN_CONTENT.has(params.update.sessionUpdate)) {
          live.waitingSteers = []
          for (const went of live.wentOn.splice(0)) went()
        }
        const frame = record({ method: "session/update", params })
        recorded = true
        const decoded = decoder.update(params, live.turn?.stopping === true)
        // The agent's reply says its turn failed, but its store, read as the turn ends, may say Mako carries it on
        // (`watchTurn`): the marker waits for that, so a turn that goes on by itself never shows it.
        const failure = live.turn && !live.providerTurn && live.turnWatch && params.update.sessionUpdate === "agent_message_chunk" &&
          params.update.content.type === "text" && source.agentMessage?.(params.update.content.text) !== undefined
        if (failure) (live.heldFailures ??= []).push(() => withFrame(frame, () => deliverDecoded(decoded, sink)))
        else withFrame(frame, () => deliverDecoded(decoded, sink))
      } finally {
        if (!recorded) record({ method: "session/update", params })
      }
    }
    /**
     * A notification for another session is not this conversation's; an unknown one is logged either way.
     * Notices said while the session is still opening (MCP servers failing to start) wait for its id.
     */
    function applyNotification(notified: AcpNotificationDecoding, raw?: JsonObject): void {
      // What of a child's spend this session counts is read before the notification is screened by session.
      const params = objectValue(raw?.["params"])
      const decoded = childSpend && params ? { ...notified, usage: childSpend.screen(params, notified.usage) } : notified
      const { sessionId, kind, notices, state, id: noticeId } = decoded
      if ((notices?.length || decoded.usage?.length) && !live.sessionId) {
        opening.push({ decoded, line: lineOf() })
        return
      }
      if (notices && sessionId !== live.sessionId) return
      if (notices === undefined && raw) {
        engine.unknown(live, kind, "unknown", raw)
        return
      }
      const marked = live.compaction ? notices?.map(asManualCompaction) : notices
      engine.observe(live, kind, marked, noticeId)
      if (notices && state) update(live, state)
      const observations = notices ? [...acpNotificationUsage(decoded), ...decoded.models ? live.models.relisted(decoded.models) : []] : []
      if (observations.length) observeUsage(observations)
      const outcome = live.compaction && notices ? compactionOutcome(notices, decoded.usage) : undefined
      if (outcome) live.compaction?.confirm(outcome)
    }
    /** Spend reported before the session opened is history `session/load` replays, already counted when it happened. */
    function observeUsage(observations: UsageObservation[]): void {
      if (!observations.length) return
      const usage = live.usage.observe(...live.sessionId ? observations : historyOnly(observations))
      if (usage) update(live, { usage })
    }
    /**
     * An update the SDK would have dropped. The provider's decoder reads a kind
     * of its own; anything else is logged, a malformed known kind under its own name.
     */
    function refusedUpdate({ params, kind, known }: RefusedSessionUpdate): void {
      const decoded = known ? undefined : source.decodeNotification?.("session/update", params)
      if (decoded) applyNotification(decoded, { method: "session/update", params })
      else engine.unknown(live, known ? `session/update/${kind}/invalid` : `session/update/${kind}`, known ? "unreadable" : "unknown", { method: "session/update", params })
    }
    /** The SDK kept this update but not all of it; each lost place is logged once. */
    function lossyUpdate({ params, kind, paths }: LossySessionUpdate): void {
      const mirrored = source.mirroredUpdateFields ?? []
      for (const path of paths) if (!mirrored.some((field) => path === field || path.startsWith(field + ".") || path.startsWith(field + "[")))
        engine.unknown(live, `session/update/${kind}/lost/${path}`, "unreadable", { method: "session/update", params })
    }
    const mcpStartup = source.mcpStartup?.()
    const childSpend = source.childSpend?.()
    const opening: { decoded: AcpNotificationDecoding; line: RecordedLine | undefined }[] = []
    const background = source.observeBackground?.()
    live.background = background
    const providerTurns = source.providerTurns?.()
    const stored = providerTurns?.stored
    const side = source.sideQuestions.kind === "native" ? source.sideQuestions : undefined
    function announceProviderTurn(cause: AcpProviderTurnCause | undefined): void {
      if (!cause || cause.sessionId !== live.sessionId) return
      const announced = { reason: cause.reason, ...cause.cause && { cause: cause.cause }, ...cause.body && { body: cause.body } }
      if (live.state.status !== "running") {
        live.providerTurnCause = announced
        return
      }
      if (cause.wakes) {
        live.heldCause = announced
        return
      }
      if (providerTurns?.midTurn !== "marker") return
      // Taken into the running turn, where saved history draws it. The observer timed it by the host's clock, which a replay can't.
      const marker = midTurnMarker(cause)
      const frame = live.stream?.drawn(JSON.parse(JSON.stringify({ kind: "event", ...marker })))
      withFrame(frame, () => engine.event(live, marker))
    }
    /** Whether the notification is one the provider-turn observer knows. */
    function observeProviderTurn(method: string, params: JsonObject): boolean {
      if (!providerTurns || !live.sessionId) return false
      const cause = providerTurns.cause?.(method, params)
      announceProviderTurn(cause)
      const ended = providerTurns.ended(method, params)
      if (ended?.sessionId !== live.sessionId) return Boolean(cause || ended)
      live.providerTurnCause = undefined
      if (!live.providerTurn) return true
      live.providerTurn = false
      if (live.state.status === "running")
        update(live, { status: "ready", nativePath: located(), lastStop: ended.interrupted ? "interrupted" : "completed" })
      return true
    }
    function reportBackground(report: AcpBackgroundReport | undefined): void {
      if (!report || !live.sessionId || report.sessionId !== live.sessionId) return
      for (const item of report.items ?? []) engine.emitAgent(live, item)
      if (report.running !== (live.state.backgroundTasks ?? 0))
        update(live, { backgroundTasks: report.running })
    }

    const from = options.fork
    // Runs alongside the handshake, in its own agent process; the session opens once it has the copy.
    const forking = from && forkEnvironment && fork?.kind === "native"
      ? trace.step("session-fork", () => fork.open({
          nativeId: from.nativeId,
          checkpoint: from.runId,
          executable,
          args: spec.args,
          env: forkEnvironment,
          cwd: workingDir,
          clientCapabilities: acpClientCapabilities(source),
          owner: id,
          signal: live.startup.signal,
        }))
      : undefined
    // Awaited when the session opens; a launch that fails before then reports its own error.
    forking?.catch(() => undefined)

    const connection = new ClientSideConnection(
      () => client,
      inWireOrder(await screenSessionUpdates(ndJsonStream(acpWritable(childInput(child)), acpReadable(child.stdout)), refusedUpdate, lossyUpdate))
    )
    live.connection = connection

    try {
      const initialized = await trace.step("handshake", () => watch.step("initialize", providerCall(connection.initialize({
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: acpClientCapabilities(source),
        }))))
      let runtime = reportedRuntime(initialized.agentInfo?.version, "ACP initialize.agentInfo")
      const versionArgs = spec.versionArgs
      if (runtime.kind === "unavailable" && versionArgs) {
        const output = await trace.step("runtime-discovery", () => readRuntimeVersion(dependencies.processes, executable, versionArgs, env, "launch")).catch(() => undefined)
        runtime = reportedRuntime(output === undefined ? undefined : parseVersion(output), "launch executable version query")
      }
      streamRuntime(live.stream, runtime)
      update(live, { executionContext: { ...context, runtime } })
      const advertised = initialized.agentCapabilities?.promptCapabilities ?? {}
      live.promptCapabilities = source.readsUnadvertised?.image ? { ...advertised, image: true } : advertised
      live.closesSession = Boolean(initialized.agentCapabilities?.sessionCapabilities?.close)
      const mcpCapabilities = initialized.agentCapabilities?.mcpCapabilities
      const transports: McpTransport[] = ["stdio"]
      if (mcpCapabilities?.http) transports.push("http")
      if (mcpCapabilities?.sse) transports.push("sse")
      live.mcpServers = dependencies.servesMcp()
        ? acpMcpServers(
            mcpSnapshot,
            harness,
            transports
          )
        : []
      const inConfig = spec.prepareMcp && dependencies.serversVia === "launch"
      if (mcpCapabilities?.http) live.mcpServers.push(...makoMcp)
      // An agent that takes HTTP servers neither in its session nor in a config of the launch's own never sees Mako's tools.
      else if (makoMcp.length && !inConfig) hostWarn("acp", "Mako's servers not delivered: the agent takes no HTTP MCP servers", { harness, conversation: id })
      // An agent that keeps only what fits its tool budget is handed what fits, Mako's own first, then the servers added
      // to Mako, then the rest; what doesn't fit is reached through `mako`'s `more_tools` (`tools/tool-overflow.ts`).
      const budget = source.layer.toolBudget
      const fit = options.conversationTools?.fitTools
      if (budget && fit && live.mcpServers.some((server) => !makoMcp.includes(server))) {
        const offered = live.mcpServers
        const priority = [...offered.filter((server) => makoMcp.includes(server)), ...offered.filter((server) => !makoMcp.includes(server))]
        const handed = new Set(await trace.step("mcp-preparation", () => fit(priority, budget.bytes, { cwd: workingDir, env: environmentForExecutable(executable, env) })))
        live.mcpServers = offered.filter((server) => handed.has(server))
      }
      acpDelivery(delivery, makoMcp, inConfig ? preparedServers : live.mcpServers)
      // Mako's blocks go into the agent's own system prompt where it offers that, and Mako's note leaves them out: with
      // them, what the agent's reach leaves Mako to say, as the note would carry it (`carriedBlocks`): on a launch with
      // no hook to answer its calls (`callsUnchecked`), the refused routes as rules too; and the project's instruction
      // files it doesn't read itself (`instruction-reach.ts`).
      delivery.reach = launchReach(source.layer, spec)
      const blocks = source.systemPrompt?.offered(initialized.agentCapabilities) ? acpInstructionText(layerOf(options, delivery), delivery.reach) : undefined
      const systemPrompt = blocks === undefined ? undefined : source.systemPrompt!.meta(blocks)
      dependencies.instructionsHeld?.(id, systemPrompt !== undefined)
      const resume = forking ? await forking : options.resume
      if (forking) hostLog("acp", "forked natively", { harness, conversation: id, from: options.fork?.nativeId, session: resume })
      // A session the agent loads or forks keeps the instructions it opened with, so only a new one is asked about.
      if (!resume) await askFolderTrust(live, workingDir, env, options.unattended === true, trace)
      const accountSignIn = source.accountSignIn
      const session = await openAuthenticatedSession({
        methods: initialized.authMethods ?? [],
        configured: spec.authenticateWith,
        signal: live.startup.signal,
        unattended: options.unattended,
        // Its sign-in is the account's: Mako's Sign in fixes it, or, where only checking it failed, a try in a while.
        ...accountSignIn && { refuse: (cause: unknown) => {
          const unchecked = accountSignIn.unchecked(env, launchedAt)
          hostWarn("acp", unchecked ? "the agent couldn't check its account's sign-in" : "the agent's account is signed out", { harness, conversation: id })
          return unchecked
            ? new HostFailureError("network", unchecked, { cause })
            : new HostFailureError("auth", "The account this session runs on is signed out, or its sign-in was refused. Sign in again, then send the message.", { cause })
        } },
        select: async (methods) => {
          const requestId = `${id}-authenticate-${Date.now()}`
          const request: LivePermissionRequest = {
            id: requestId, sessionId: id, kind: "authentication",
            title: `${harness} requires sign-in before opening this session. Choose the provider's sign-in method to continue.`,
            options: methods.map((method) => ({ optionId: method.id, name: method.name, kind: "allow_once" })),
          }
          const response = await trace.step("human-sign-in", () => engine.ask(live, request))
          return response.kind === "choice" ? response.optionId : null
        },
        authenticate: async (methodId) => {
          await trace.step("human-sign-in", () => providerCall(connection.authenticate({ methodId })))
        },
        open: async () => {
          if (!resume) {
            const created = await trace.step("session-open", () => watch.step("session/new", providerCall(connection.newSession(
              newSessionRequest(workingDir, source, options.tuning, live.mcpServers, options.nativeCalls !== undefined, systemPrompt)
            ))))
            record({ response: "session/new", result: created })
            return parseNewAcpSession(created)
          }
          stream?.opening()
          const resuming = source.resume
          if (resuming?.kind === "native" && resuming.beforeLoad)
            await trace.step("session-resume", () => resuming.beforeLoad!({ nativeId: resume, cwd: workingDir, env }))
          const reply = await trace.step("session-resume", () => watch.step("session/load", providerCall(connection.loadSession(
            loadSessionRequest(resume, workingDir, source, options.tuning, live.mcpServers, options.nativeCalls !== undefined, systemPrompt)
          ))))
          record({ response: "session/load", result: reply })
          stream?.opened()
          return parseLoadedAcpSession(reply, resume)
        },
      })
      live.sessionId = session.sessionId
      if (live.child.pid) bindProviderPid(live.child.pid, session.sessionId)
      if (live.mcpServers.length && mcpStartup?.settled) live.mcpSettling = mcpStartup.settled
      open(session.sessionId)
      stored?.opened(located)
      observeUsage(live.models.opened(session.reply))
      for (const { decoded, line } of opening.splice(0))
        if ((decoded.sessionId ?? session.sessionId) === session.sessionId)
          withFrame(line, () => applyNotification({ ...decoded, sessionId: session.sessionId, usage: decoded.usage && historyOnly(decoded.usage) }))
      const agents = source.agents
      live.agents = await trace.step("observation", () => agents?.kind !== "observed" ? undefined : agents.observe({
        nativeId: session.sessionId, cwd: workingDir, env, observedAgents: options.observedAgents,
        publish: (agent) => {
          if (live.startup.signal.aborted) return
          if (agent.state.kind === "working") live.workingAgents.add(agent.nativeId)
          else live.workingAgents.delete(agent.nativeId)
          live.stall?.progress()
          engine.emitAgent(live, agent)
        },
        spent: (tokens) => {
          if (live.startup.signal.aborted) return
          record({ observed: "spent", tokens })
          observeUsage([{ kind: "spent", tokens }])
        },
      }))
      if (live.startup.signal.aborted) {
        live.agents?.dispose()
        throw new Error("Provider disconnected while restoring child observations")
      }
      const files = source.liveFiles?.({ nativeId: session.sessionId, env, since: launchedAt })
      if (files) live.liveFiles = new AcpLiveFilesWatch(files, () => live.state.status === "running", (reading) => {
        if (reading.activity !== undefined || reading.outputs.length) live.stall?.progress()
        if (reading.activity?.kind === "retrying" && reading.activity.retryAt !== undefined) live.stall?.waitUntil(reading.activity.retryAt)
        if (reading.activity !== undefined) engine.activity(live, reading.activity)
        for (const { id: call, output } of reading.outputs) {
          const drawn: LiveUpdate = { kind: "tool-update", id: call, output }
          withFrame(live.stream?.drawn(JSON.parse(JSON.stringify(drawn))), () => engine.emitUpdate(live, drawn))
        }
      })
      const recovery = source.stallRecovery
      if (recovery) live.stall = new AcpStallWatch(recovery.afterMs, {
        // A turn the agent started itself has no prompt of Mako's to cancel and resume.
        running: () => live.state.status === "running" && live.turn?.acceptsSteering === true && !live.recovering && !live.compaction && !live.providerTurn,
        busy: () => live.openCalls.size > 0 || (live.state.backgroundTasks ?? 0) > 0 || live.workingAgents.size > 0 || live.pendingPermissions.size > 0,
        stalled: (silentMs) => void recoverStall(live, silentMs),
      })
      live.configOptions = session.configOptions
      live.state.settings = acpObservedSettings(live.configOptions, session.model)
      const applied = await trace.step("settings", () => applyTuning(live, options.tuning, true))
      // Providers that moved their mode vocabulary to a config option send no
      // session.modes; the option is the same fact in another field.
      const sessionModes = session.modes ?? acpNativeModes(live.configOptions)
      const modes = acpSessionModes(policy, sessionModes)
      const requestedModeId =
        options.modeId && modes.some((mode) => mode.id === options.modeId)
          ? options.modeId
          : acpDefaultMode(policy)
      if (requestedModeId) {
        // Grok 1.0.46 lists no modes on load; the mode it restored arrives only in the replay.
        const restored = sessionModes?.currentModeId ?? live.nativeMode ?? null
        const change = acpModeChange(policy, modes, requestedModeId, launchAccess, harness, restored)
        if (change.kind === "native" && change.nativeModeId !== restored) {
          await trace.step("settings", () => watch.step("session/set_mode", providerCall(connection.setSessionMode({ sessionId: session.sessionId, modeId: change.nativeModeId }))))
          if (sessionModes) sessionModes.currentModeId = change.nativeModeId
          live.nativeMode = change.nativeModeId
          live.configOptions = live.configOptions.map(option =>
            option.type === "select" && (option.category === "mode" || option.id === "mode")
              ? { ...option, currentValue: change.nativeModeId } : option)
        }
      }
      const selection = acpInitialSelection(policy, modes, sessionModes, requestedModeId)
      update(live, {
        nativeId: session.sessionId,
        nativePath: located(),
        status: "ready",
        connection: "connected",
        modes,
        currentMode: selection.currentMode,
        launchMode: launchAccess ? accessModeId(launchAccess) : undefined,
        configOptions: normalizeAcpOptions(live.configOptions),
        settings: { ...applied.settings, options: { ...applied.settings.options, ...acpObservedSettings(live.configOptions).options } },
      })
      for (const notice of spec.notices ?? []) engine.event(live, notice, `launch:${notice.label}`)
      watch.dispose()
      hostLog("acp", "ready", {
        harness,
        conversation: id,
        pid: child.pid,
        nativeId: session.sessionId,
        steps: watch.summary(),
        model: applied.settings.model,
        mode: selection.currentMode,
      })
      return live.state
    } catch (error) {
      // The agent's stderr explains a death; it does not explain a refusal
      // raised on this side. Devin traces every dispatch to stderr at INFO, so
      // preferring stderr here once replaced "cannot change effort" with a
      // timing line and the real cause was invisible.
      const died = child.exitCode !== null || child.signalCode !== null
      watch.dispose()
      const message =
        error instanceof Error ? errorMessage({ error }) : `The ${harness} agent failed to start`
      const surfaced = (died && stderrDetail(stderr)) || message
      hostWarn("acp", "start failed", {
        harness,
        conversation: id,
        pid: child.pid,
        error: surfaced,
        steps: watch.summary(),
        exited: died,
        code: child.exitCode,
        signal: child.signalCode,
        stderr: stderr.slice(-600),
      })
      // One that outlives this stays in `sessions` for the next close; what the start reports is why it failed.
      await liveClose(id).catch(() => undefined)
      throw new ProviderFailureError(surfaced, error instanceof HostFailureError || surfaced === message ? failureEvidenceOf({ error }) : providerTextEvidence(surfaced), { cause: error })
    }
  }

  async function applyTuning(live: Live, tuning?: AcpTuning, initial = false) {
    const connection = live.connection
    const sessionId = live.sessionId
    if (!connection || !sessionId) throw new Error("This provider session is not connected")
    const result = await applyAcpSettings({
      settings: tuning ?? {},
      observed: live.state.settings ?? {},
      options: live.configOptions,
      launchOptionIds: initial ? source.launchOptionIds : undefined,
      setModel: (model) => setLegacySessionModel(live, model),
      setOption: async (option, value) => {
        const response = value === true || value === false
          ? await providerCall(connection.setSessionConfigOption({ sessionId, configId: option.id, type: "boolean", value }))
          : await providerCall(connection.setSessionConfigOption({ sessionId, configId: option.id, value }))
        return response.configOptions
      },
    })
    live.configOptions = result.options
    return result
  }

  async function setLegacySessionModel(
    live: Live,
    modelId: string
  ): Promise<void> {
    const connection = live.connection
    const sessionId = live.sessionId
    if (!connection || !sessionId) return
    await providerCall(connection.request<void, LegacySessionModelRequest>(
      "session/set_model",
      {
        sessionId,
        modelId,
      }
    ))
    const usage = live.usage.observe(...live.models.switched(modelId))
    if (usage) update(live, { usage })
  }

  /** Begin dispatch; the correlated ACP response reports delivery asynchronously. */
  async function livePrompt(
    id: string,
    text: string,
    attachments: PromptAttachment[],
    tuning: AcpTuning | undefined,
    dispatch: PromptDispatch
  ): Promise<void> {
    const { live, connection, sessionId } = preparePrompt(dispatch, () => {
      const live = sessions.get(id)
      if (!live?.sessionId || !live.connection)
        throw new Error("This interactive session is not running")
      if (live.state.status === "running")
        throw new TurnInProgressError("The agent")
      if (live.compaction)
        throw new Error("The agent has not confirmed compaction yet. Wait for it, or press Stop, before sending again.")
      return { live, connection: live.connection, sessionId: live.sessionId }
    })
    const compact = source.compaction
    if (compact?.kind === "supported" && text.trim() === compact.command && attachments.length === 0) {
      handOff(dispatch, { kind: "submitted", source: "transport-call" })
      await liveCompact(id, randomUUID())
      return
    }
    let applied: Awaited<ReturnType<typeof applyTuning>>
    try {
      applied = await preparePromptAsync(dispatch, async () => {
        await live.reopening
        return applyTuning(live, tuning)
      })
    } catch (error) {
      hostWarn("acp", "settings refused", { harness: live.harness, conversation: id, error: errorMessage({ error }) })
      throw error
    }
    preparePrompt(dispatch, () => {
      if (live.state.status === "closed" || live.turn?.acceptsSteering)
        throw new Error("The session changed while preparing the prompt")
    })
    // What the agent's store says of the turn as it ends (`ProviderAcpSource.watchTurn`), watched from here. The first
    // turn of a process Mako started to carry a turn on knows why, and gets no second restart for it.
    const restartedFor = live.restartedFor
    live.restartedFor = undefined
    const watch = source.watchTurn?.({ ...live.turnWatchInput, ...restartedFor !== undefined && { restarted: restartedFor } })
    const model = live.state.settings?.model ?? undefined
    const facts = { command: /^\s*\/\S/.test(text), modelAnswered: model !== undefined && live.answeredModel === model }
    let resumed = false
    const ending = (): AcpTurnEnding | undefined => {
      if (live.turn !== turn || live.state.connection !== "connected") return undefined
      const gone = live.agentGone
      const end = gone ? { kind: "restart" as const, error: gone } : watch?.ended({ ...facts, output: live.turnOutput === true })
      if (!end) {
        if (live.turnOutput && model !== undefined) live.answeredModel = model
        return undefined
      }
      const said = { harness: live.harness, conversation: id, error: end.error }
      if ((end.kind === "resume" && !resumed) || (end.kind === "restart" && !live.restartCause && restartedFor === undefined))
        // Mako carries the turn on: what the agent said of its failure is never drawn, and the quiet line or the
        // continuation says it instead.
        live.heldFailures = []
      else drawHeldFailures(live)
      if (end.kind === "resume" && !resumed) {
        resumed = true
        hostWarn("acp", "a model request failed partway; carrying the turn on in the same session", said)
        drawMarker(live, modelRequestFailedEvent("retrying"))
        const again = acpPromptBlocks(TURN_RESUME_PROMPT, [], live.promptCapabilities, source.linksRead?.reads)
        return { kind: "resume", prompt: async () => {
          live.sent?.(TURN_RESUME_PROMPT, 0)
          live.stall?.progress()
          const response = await providerCall(connection.prompt({ sessionId, prompt: again }))
          observeUsage(live, response)
          return response
        } }
      }
      if (end.kind === "restart" && !live.restartCause && restartedFor === undefined) {
        // The process can't go on; its exit reads as a dropped connection, and the turn goes on by itself in a new one
        // from the saved session, once (`LiveAutoContinue`).
        hostWarn("acp", "the agent can't go on in this process; ending it so the turn goes on in a new one", said)
        restart(live, end.error)
        return { kind: "held" }
      }
      hostWarn("acp", "the agent's store says the turn failed", said)
      // A second request that failed partway in the same turn, or a process that can't go on twice (in this process, or
      // in the first turn of the one Mako started for it), fails as itself.
      if (end.kind !== "failed") return { kind: "failed", error: end.error, failureEvidence: providerTextEvidence(end.error) }
      return { kind: "failed", error: end.error, failureEvidence: end.failureEvidence ?? providerTextEvidence(end.error), ...end.failureLink && { failureLink: end.failureLink } }
    }
    const turn = new AcpPromptTurn((result) => {
      if (live.turn !== turn || live.state.status === "closed" || live.state.connection === "disconnected") return
      // A turn that ended without its store's word (stopped, or its prompt refused) draws what the agent said of it.
      drawHeldFailures(live)
      const verdict = turnVerdict(result)
      // A prompt that failed because the connection closed is the process
      // ending, and its exit reports the turn with the disconnect in one
      // update. A process that closed its pipes without exiting is ended so
      // that exit comes.
      if (verdict.status === "failed" && connection.signal.aborted) {
        void endProviderProcess(live.child)
        return
      }
      if (verdict.status === "failed")
        hostWarn("acp", "prompt failed", {
          harness: live.harness,
          conversation: id,
          stop: verdict.lastStop,
          error: verdict.error,
        })
      update(live, { ...verdict, nativePath: live.locateNativePath(), nativeForkId: verdict.status === "ready" ? live.checkpoint?.() : undefined })
    }, ending)
    const said = promptText(live, text)
    const prompt = preparePrompt(dispatch, () => acpPromptBlocks(said, attachments, live.promptCapabilities, source.linksRead?.reads))
    handOff(dispatch, { kind: "submitted", source: "transport-call", correlationId: turn.id })
    live.turn = turn
    live.turnReceipt = () => {
      if (live.turn !== turn) return
      live.turnReceipt = undefined
      dispatch.report({ kind: "accepted", source: "native-echo", referenceId: turn.id })
    }
    live.providerTurn = false
    live.providerTurnCause = undefined
    live.heldCause = undefined
    live.storedCause = undefined
    live.storedEnd?.()
    live.storedEnd = undefined
    live.stalls = 0
    live.waitingSteers = []
    live.turnWatch = watch
    live.turnOutput = false
    live.agentGone = undefined
    live.heldFailures = undefined
    update(live, { status: "running", nativeRunId: turn.id, nativeForkId: undefined, error: undefined, lastStop: undefined, settings: applied.settings, configOptions: normalizeAcpOptions(applied.options) })
    engine.emitUpdate(live, { kind: "user", text })
    live.sent?.(said, attachments.length)
    live.stream?.prompted({ text, shown: dispatch.shown, shownAt: dispatch.shownAt, attachments })
    void turn.send(async () => {
      await mcpSettled(live)
      const response = await providerCall(connection.prompt({ sessionId, prompt }))
      observeUsage(live, response)
      return response
    }).then(
      () => dispatch.report({ kind: "accepted", source: "native-response" }),
      (error: Error) => dispatch.report({ kind: "uncertain", reason: error.message })
    )
    await Promise.resolve()
  }

  /** A prompt's words as the agent is sent them: its commands past the first word inert where it runs them anywhere (`commandsAnywhere`). */
  function promptText(live: Live, text: string): string {
    return source.commandsAnywhere ? inertPromptCommands(text, live.state.commands?.map((command) => command.name.replace(/^\//, "")) ?? []) : text
  }

  /** A prompt's reply, recorded, and the usage it counts (`ProviderAcpSource.promptUsage`). */
  function observeUsage(live: Live, response: PromptResponse): void {
    if (!source.promptUsage) return
    live.stream?.record({ response: "session/prompt", result: response })
    const usage = live.usage.observe(...source.promptUsage(response))
    if (usage) update(live, { usage })
  }

  /**
   * Ends a process that can't go on, so its exit reads as a dropped connection and the turn goes on by itself in a new
   * one from the saved session, once (`LiveAutoContinue`). The new process's first turn knows why (`restartedFor`).
   */
  function restart(live: Live, cause: string): void {
    live.restartCause = cause
    const now = Date.now()
    for (const [session, { at }] of restarts) if (now - at >= RESTART_CARRIED_MS) restarts.delete(session)
    if (live.sessionId) restarts.set(live.sessionId, { cause, at: now })
    void endProviderProcess(live.child)
  }

  /** Draws the failures the agent said during the turn, held for its end (`Live.heldFailures`). */
  function drawHeldFailures(live: Live): void {
    for (const draw of live.heldFailures?.splice(0) ?? []) draw()
  }

  /** Draws a marker Mako says of the turn, recorded where it was drawn so a replay draws it there too. */
  function drawMarker(live: Live, marker: TranscriptEvent): void {
    const frame = live.stream?.drawn(JSON.parse(JSON.stringify({ kind: "event", ...marker })))
    withFrame(frame, () => engine.event(live, marker))
  }

  /**
   * The running turn's model stopped answering (`ProviderAcpSource.stallRecovery`): one quiet line, then the request
   * that hung is cancelled and the same session carries on, with the person's waiting message where the agent lost
   * it. Once the retries are spent, the next stall fails the turn instead, and what it did so far stands.
   */
  async function recoverStall(live: Live, silentMs: number): Promise<void> {
    const recovery = source.stallRecovery
    const { turn, connection, sessionId } = live
    if (!recovery || !turn?.acceptsSteering || !connection || !sessionId || live.recovering) return
    // The store may already say how the turn ended, its prompt left unanswered: a finished reply ends it completed, a
    // failure as itself (a 502, not a stall). Its request is cancelled either way, so the agent lets go of the prompt.
    const stored = live.turnWatch?.stalled()
    if (stored) {
      const said = { harness: live.harness, conversation: live.id, silentMs, ...stored.kind === "failed" && { error: stored.error } }
      if (stored.kind === "replied") {
        hostWarn("acp", "the turn went silent after its reply finished; ending it completed", said)
        turn.finished()
      } else {
        hostWarn("acp", "the turn went silent after it failed; ending it with its failure", said)
        turn.failed(stored.error, stored.failureEvidence ?? providerTextEvidence(stored.error), stored.failureLink)
      }
      await connection.cancel({ sessionId }).catch(() => undefined)
      setTimeout(() => {
        if (live.turn === turn && live.state.status === "running") void endProviderProcess(live.child)
      }, STALL_CANCEL_WAIT_MS).unref()
      return
    }
    live.stalls += 1
    const facts = { harness: live.harness, conversation: live.id, silentMs, stall: live.stalls, retries: recovery.retries }
    if (live.stalls > recovery.retries) {
      hostWarn("acp", "the model stopped answering again; ending the turn", facts)
      const error = `${MODEL_STALLED}: nothing for ${durationText(silentMs)}${recovery.retries ? `, after Mako asked again ${recovery.retries === 1 ? "once" : `${recovery.retries} times`}` : ""}. What the turn did so far stands.`
      turn.failed(error, failureEvidenceOf({ error: new HostFailureError("network", error) }))
      if (recovery.retries) drawMarker(live, retriesEvent({ count: recovery.retries, outcome: "gave-up" }, MODEL_STALLED))
      await connection.cancel({ sessionId }).catch(() => undefined)
      // An agent that doesn't answer even its cancel is ended, and its exit fails the turn.
      setTimeout(() => {
        if (live.turn === turn && live.state.status === "running") void endProviderProcess(live.child)
      }, STALL_CANCEL_WAIT_MS).unref()
      return
    }
    const steers = live.waitingSteers.splice(0)
    const resend = recovery.steers === "resent" && steers.length > 0
    const text = resend ? steers.map((steer) => steer.text).join("\n\n") : MODEL_STALL_PROMPT
    const attachments = resend ? steers.flatMap((steer) => steer.attachments) : []
    hostWarn("acp", "the model stopped answering; asking again", { ...facts, resumedWith: resend ? "the waiting message" : steers.length ? "a continue, after the message the agent kept" : "a continue" })
    drawMarker(live, modelStalledEvent("retrying"))
    const prompt = acpPromptBlocks(promptText(live, text), attachments, live.promptCapabilities, source.linksRead?.reads)
    live.recovering = true
    try {
      await turn.recover(() => connection.cancel({ sessionId }), async () => {
        live.recovering = false
        live.stall?.progress()
        live.sent?.(promptText(live, text), attachments.length)
        const response = await providerCall(connection.prompt({ sessionId, prompt }))
        observeUsage(live, response)
        return response
      }, STALL_CANCEL_WAIT_MS)
    } catch (error) {
      hostWarn("acp", "the stalled turn did not resume", { ...facts, error: errorMessage({ error }) })
    } finally {
      live.recovering = false
    }
  }

  async function liveCompact(id: string, actionId: string): Promise<void> {
    const live = sessions.get(id)
    const spec = source.compaction
    if (!live?.sessionId || !live.connection || spec?.kind !== "supported")
      throw new Error("This connection does not support verified compaction")
    if (live.state.status === "running" || live.compaction)
      throw new Error("Wait for the current operation to finish")
    const connection = live.connection
    const sessionId = live.sessionId
    const operation = new AcpCompaction(spec, (result) => {
      if (live.compaction !== operation || live.state.connection !== "connected") return
      // Unconfirmed is not over: the provider may still be compacting, and its
      // confirmation or a Stop settles it.
      if (result.kind !== "uncertain") {
        live.compaction = undefined
        // A harness that says nothing of its compaction on the wire: the transcript marks it where it completed, as its saved
        // history draws it, and the meter waits for the next reply. The stream records it so a replay reads the same.
        if (result.kind === "completed" && spec.completion.kind === "store") {
          const frame = live.stream?.record({ ...STORE_COMPACTED })
          withFrame(frame, () => engine.compacted(live, { trigger: STORE_COMPACTED.result.trigger }))
          const usage = live.usage.observe({ kind: "compacted" })
          if (usage) update(live, { usage })
        }
        update(live, { status: result.kind === "completed" ? "ready" : "failed",
          lastStop: result.kind === "completed" ? "completed" : "failed",
          error: result.kind === "completed" ? undefined : result.reason })
      }
      live.emit({ type: "live-action-result", id, actionId, result })
    }, live.locateNativePath)
    live.compaction = operation
    // The stream says the compaction was asked for, as `live.compaction` tells this host, so a replay words it as the person's too.
    live.stream?.prompted({ compaction: true })
    update(live, { status: "running", nativeRunId: actionId, lastStop: undefined, error: undefined })
    operation.start(() => providerCall(connection.prompt({ sessionId, prompt: [{ type: "text", text: spec.command }] })))
  }

  async function liveSteer(id: string, input: ProviderSteerInput): Promise<ProviderSteerResult> {
    const live = sessions.get(id)
    if (!live?.sessionId || !live.connection)
      throw new Error("This interactive session is not connected")
    const turn = live.turn
    const declared = source.steering
    const steering = declared?.kind === "supported" ? declared.wire : undefined
    if (!steering || live.state.status !== "running" || turn?.id !== input.expectedRunId || !turn.acceptsSteering)
      return { kind: "not-accepted", reason: "The provider turn has already changed or does not support steering" }
    const connection = live.connection
    const sessionId = live.sessionId
    if (steering !== "concurrent-prompt" && steering !== "interrupting-prompt") {
      if (input.attachments.length) return { kind: "not-accepted", reason: "This agent takes only text in the middle of a turn" }
      const reply = await providerCall(connection.extMethod(steering.extension, { sessionId, text: input.text }))
      if (!steering.taken.safeParse(reply).success)
        return { kind: "not-accepted", reason: `The agent did not take the message: ${JSON.stringify(reply)?.slice(0, 200)}` }
      live.stream?.steered(input.text, input.shown)
      live.waitingSteers.push({ text: input.text, attachments: input.attachments })
      live.stall?.progress()
      return { kind: "accepted" }
    }
    // An agent asking the person something holds its prompt open on the answer, and refuses another meanwhile (agy:
    // "the running prompt is waiting for a permission or question answer"): the message waits in the queue and goes
    // once the turn ends, rather than sent and lost.
    if (live.pendingPermissions.size > 0)
      return { kind: "not-accepted", reason: "The agent is waiting on an answer from you; the message goes once the turn ends" }
    const prompt = acpPromptBlocks(promptText(live, input.text), input.attachments, live.promptCapabilities, source.linksRead?.reads)
    // The agent answers a prompt sent into its turn only when the whole turn
    // ends, and reads it at its next step: Mako shows it where it was sent,
    // as the agent's record places it, not after the answer it steered.
    const went = new Promise<void>((resolve) => live.wentOn.push(resolve))
    const steered = turn.steer(() => providerCall(connection.prompt({ sessionId, prompt })), went)
    live.stream?.steered(input.text, input.shown)
    const waiting = { text: input.text, attachments: input.attachments }
    live.waitingSteers.push(waiting)
    // The person's message restarts the model's silence: agy ends the request that hung and asks its model again with
    // the message, so a stall counted from before it cancelled that request 107 s in and failed the turn the message
    // was waiting on (2026-12-07). Silence counts from it, as from Mako's own continue.
    live.stall?.progress()
    const taken = await steered
    if ("taken" in taken) return { kind: "accepted" }
    live.waitingSteers = live.waitingSteers.filter((each) => each !== waiting)
    hostWarn("acp", "steered message refused", { harness: live.harness, conversation: id, error: taken.refused })
    return { kind: "not-accepted", reason: `The agent didn't take it into this turn (${taken.refused.replace(/[.\s]+$/, "")}), so it goes as the next message.` }
  }

  async function liveSideQuestion(id: string, question: DriverSideQuestion): Promise<string> {
    const live = sessions.get(id)
    const side = source.sideQuestions
    if (side.kind !== "native") throw new Error(`This agent can't answer side questions. ${side.reason}`)
    if (!live?.sessionId || !live.connection || live.state.status === "closed")
      throw new Error("This interactive session is not connected")
    const connection = live.connection
    const peer: AcpSidePeer = {
      sessionId: live.sessionId,
      extMethod: async (method, params) => z.json().parse(await providerCall(connection.extMethod(method, params))),
      prompt: (params) => providerCall(connection.prompt(params)),
      listen: (listener) => {
        live.sideListener = listener
        return () => {
          if (live.sideListener === listener) live.sideListener = undefined
        }
      },
    }
    return side.ask(peer, question)
  }

  function acpRespondPermission(
    id: string,
    requestId: string,
    response: LivePermissionResponse
  ): ApprovalSubmission {
    return engine.respondPermission(id, requestId, response)
  }

  async function liveSetMode(id: string, modeId: string): Promise<void> {
    const live = sessions.get(id)
    if (!live?.sessionId || !live.connection || live.state.status === "closed" || live.state.connection === "disconnected" || live.startup.signal.aborted)
      throw new Error("This session is no longer connected. Reconnect before changing its mode.")
    if (live.changingMode) throw new Error("A mode change is already waiting for the agent. Wait for its acknowledgment.")
    if (live.reopening) throw new Error("This session is reconnecting. Wait before changing its mode.")
    const policy = source.access
    const change = acpModeChange(policy, live.state.modes, modeId, live.launchAccess, live.harness, live.state.currentMode)
    if (change.kind === "unchanged") {
      update(live, { currentMode: change.modeId })
      return
    }
    const connection = live.connection
    const sessionId = live.sessionId
    const nativeMode = change.nativeModeId
    live.changingMode = true
    try {
      await providerCall(connection.setSessionMode({ sessionId, modeId: nativeMode }))
      if (sessions.get(id) !== live || live.connection !== connection || live.sessionId !== sessionId || live.startup.signal.aborted)
        throw new Error("The session ended before its mode change was acknowledged.")
      live.nativeMode = nativeMode
      live.configOptions = live.configOptions.map((option) =>
        option.type === "select" && (option.category === "mode" || option.id === "mode")
          ? { ...option, currentValue: nativeMode } : option
      )
      update(live, { currentMode: change.modeId, configOptions: normalizeAcpOptions(live.configOptions), settings: acpObservedSettings(live.configOptions, live.state.settings?.model) })
    } finally {
      live.changingMode = false
    }
  }

  /** Project the mode reported by the native runtime. */
  function acpObserveNativeMode(id: string, nativeMode: string): void {
    const live = sessions.get(id)
    if (!live) return
    const policy = source.access
    live.nativeMode = nativeMode
    update(live, { currentMode: acpReportedMode(policy, nativeMode, live.launchAccess, live.state.currentMode) })
  }

  async function liveCancel(id: string): Promise<void> {
    const live = sessions.get(id)
    if (!live?.sessionId || !live.connection) return
    live.turn?.cancel()
    // The protocol requires pending permission requests to settle as cancelled
    // once the client cancels; an agent may otherwise wait on them forever.
    engine.release(live)
    const end = () => void endBackground(live)
    if (live.state.status === "running") live.settling.push(end)
    else end()
    try {
      await live.connection.cancel({ sessionId: live.sessionId })
    } catch (error) {
      live.settling = live.settling.filter((settle) => settle !== end)
      throw error
    }
  }

  /** One background entry the provider can end alone; the turn and the rest keep running. */
  async function liveStopBackground(id: string, nativeId: string): Promise<void> {
    const live = sessions.get(id)
    const { background, connection, sessionId } = live ?? {}
    if (!live || !background?.stopOne || !connection || !sessionId) throw new Error(`${source.provider} cannot stop one task in this session`)
    await background.stopOne({
      sessionId,
      running: live.state.backgroundTasks ?? 0,
      request: async (method, params) => { await providerCall(connection.request(method, params)) },
      reopen: async () => { throw new Error("Stopping one task never reopens the session") },
    }, nativeId)
  }

  /** Before a session opens, its folder's trust settled (`folderTrustStep`): granted, or asked, and nothing starts until it's answered. */
  async function askFolderTrust(live: Live, cwd: string, env: NodeJS.ProcessEnv, unattended: boolean, trace: AdmittedStartOptions["trace"]): Promise<void> {
    const trust = source.folderTrust
    const kept = dependencies.projectTrust
    const step = await folderTrustStep(trust, { cwd, env, harness, unattended, ...kept && { kept } })
    if (!trust || step.kind === "none") return
    if (step.kind === "grant") {
      await trust.grant(step.folders, env)
      hostLog("acp", step.from === "account" ? "folder trust carried from the account" : "folder trust carried from its project", { harness: live.harness, conversation: live.id })
      return
    }
    const response = await trace.step("human-trust", () => engine.ask(live, { id: `${live.id}-trust-${Date.now()}`, sessionId: live.id, ...step.ask.request }))
    const answer = acpAnswer(step.ask, response)
    live.trustAnswer = answer
    if (trust.granted(answer)) {
      await trust.grant(step.folders, env)
      kept?.keep(cwd, harness)
    }
    hostLog("acp", "folder trust answered before the session opened", { harness: live.harness, conversation: live.id, trusted: trust.granted(answer) })
  }

  /** Stop ends the session's background work too, once its turn has settled. */
  async function endBackground(live: Live): Promise<void> {
    const { background, connection, sessionId } = live
    if (!background || !connection || !sessionId || live.state.status === "closed" || live.state.connection === "disconnected") return
    try {
      await background.stop({
        sessionId,
        running: live.state.backgroundTasks ?? 0,
        request: async (method, params) => { await providerCall(connection.request(method, params)) },
        reopen: () => {
          const reopening = (async () => {
            await providerCall(connection.closeSession({ sessionId }))
            await providerCall(connection.resumeSession({ sessionId, cwd: live.cwd, mcpServers: live.mcpServers, ...live.callHooks && { _meta: live.callHooks } }))
            live.providerTurnCause = undefined
          })().finally(() => {
            if (live.reopening === reopening) live.reopening = undefined
          })
          live.reopening = reopening
          return reopening
        },
      })
    } catch (error) {
      hostWarn("acp", "Background work was not ended", { harness: live.harness, conversation: live.id, error: errorMessage({ error }) })
    }
    // What the agent ran and stopped holding when its turn was cancelled, left under init in its group (`commandGroups`).
    const orphans = await live.commandGroups?.groups.endOrphans().catch(() => [])
    if (orphans?.length) hostLog("acp", "ended what the stopped turn left running", { harness: live.harness, conversation: live.id, processes: orphans.join(",") })
  }

  async function liveClose(id: string): Promise<void> {
    dependencies.writeHolds?.forget(id)
    const closing = closingSessions.get(id)
    if (closing) return closing
    const live = sessions.get(id)
    if (!live) return
    const operation = (async () => {
      live.agents?.dispose()
      live.stall?.dispose()
      live.compaction?.dispose()
      live.storedEnd?.()
      live.storedEnd = undefined
      update(live, { status: "closed" })
      live.startup.abort()
      live.stream?.closed()
      engine.release(live)
      await endAgent(live)
      if (sessions.get(id) === live) sessions.delete(id)
    })()
    closingSessions.set(id, operation)
    try {
      await operation
    } finally {
      if (closingSessions.get(id) === operation)
        closingSessions.delete(id)
    }
  }

  /**
   * End the agent the way its own client does, so the background work it
   * started ends with it. Grok stops its tasks on `session/close` and Devin
   * stops its shells when stdin closes; a signal leaves either one's work
   * running with nothing left to report it.
   */
  async function endAgent(live: Live): Promise<void> {
    const { child } = live
    if (providerProcessGone(child)) return
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()))
    let timer: ReturnType<typeof setTimeout> | undefined
    // An agent that never answers `session/close` is ended by this, and past it there is nothing left to wait for.
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => { void endProviderProcess(child); resolve() }, SHUTDOWN_GRACE_MS)
    })
    if (live.closesSession && live.connection && live.sessionId)
      await Promise.race([live.connection.closeSession({ sessionId: live.sessionId }).catch(() => undefined), exited, deadline])
    clearTimeout(timer)
    await closeProviderProcess(child, "input", SHUTDOWN_GRACE_MS)
  }

  function stop(): void {
    for (const id of sessions.keys()) void liveClose(id).catch(() => undefined)
  }

  function update(live: Live, patch: Partial<LiveSessionState>): void {
    if (patch.currentMode !== undefined)
      live.planReturn = carriedPlanReturn({ ...live.state, planReturn: live.planReturn }, { modes: patch.modes ?? live.state.modes, currentMode: patch.currentMode })
    if (patch.configOptions && !patch.settings) {
      patch.settings = acpObservedSettings(live.configOptions, live.state.settings?.model)
    }
    engine.patch(live, patch)
    if (live.state.status === "running") {
      live.liveFiles?.arm()
      live.stall?.arm()
    } else for (const settle of live.settling.splice(0)) settle()
  }

  return {
    start: startAcp,
    prompt: livePrompt,
    compact: liveCompact,
    steer: liveSteer,
    sideQuestion: liveSideQuestion,
    respondPermission: acpRespondPermission,
    setMode: liveSetMode,
    observeNativeMode: acpObserveNativeMode,
    cancel: liveCancel,
    stopBackground: liveStopBackground,
    close: liveClose,
    stop,
  }
}

/** The longest a session's first prompt waits for its agent's MCP servers to settle (`AcpMcpStartupDecoder.settled`). */
export const MCP_SETTLE_WAIT_MS = 10_000

/**
 * Holds a session's first prompt until the agent says the MCP servers Mako handed it settled, at most
 * `MCP_SETTLE_WAIT_MS`: an agent that runs a prompt without servers still connecting would run the first turn without
 * Mako's own tools. Every later prompt goes at once.
 */
async function mcpSettled(live: { mcpSettling?: Promise<void>; harness: string }): Promise<void> {
  const settling = live.mcpSettling
  if (!settling) return
  live.mcpSettling = undefined
  const began = performance.now()
  let timer: NodeJS.Timeout | undefined
  const late = await Promise.race([
    settling.then(() => false),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(true), MCP_SETTLE_WAIT_MS); timer.unref() }),
  ])
  clearTimeout(timer)
  if (late) hostWarn("acp", "the agent's MCP servers didn't settle before its first prompt; it goes without those still connecting", { harness: live.harness, ms: MCP_SETTLE_WAIT_MS })
  else hostLog("acp", "the first prompt waited for the agent's MCP servers", { harness: live.harness, ms: Math.round(performance.now() - began) })
}

/** The tier of the mode Plan replaced, for an agent whose build option names the level it goes on at (`AcpPlanDecoder.approval`). */
function planReturnTier(live: Pick<Live, "planReturn" | "state">): AccessTier | undefined {
  const mode = live.planReturn
  if (!mode) return undefined
  return live.state.modes.find((offered) => offered.id === mode)?.access ?? accessTierOfModeId(mode) ?? undefined
}

/** What an `execute` call's input carries by ACP's convention: its command, as one line or its words. */
const ExecuteInput = z.lazy(() => z.object({ command: z.union([z.string(), z.array(z.string())]) }).loose())

/** The command an agent asks to run (`kind: "execute"`), as one line; undefined for any other call. */
function acpShellLine(toolCall: RequestPermissionRequest["toolCall"]): string | undefined {
  if (toolCall.kind !== "execute") return undefined
  const command = ExecuteInput.safeParse(toolCall.rawInput).data?.command
  return Array.isArray(command) ? command.join(" ") : command
}
