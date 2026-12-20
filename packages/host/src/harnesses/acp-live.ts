import type { ChildProcessWithoutNullStreams } from "node:child_process"
import type { CommandGroupLedger } from "../base/command-groups.js"
import type { BuildGate } from "../contracts/build-gate.js"
import type { DiscoveryProcesses } from "./discovery-process.js"
import type { ProjectTrust } from "./host.js"
import type { ToolDelivery } from "./tool-delivery.js"
import type { WriteHolds } from "./write-holds.js"
import type { ClientSideConnection, McpServer, SessionConfigOption, SessionNotification } from "@agentclientprotocol/sdk"
import type { ProviderTurnCause } from "@mako/sessions/provider-turn"
import type { CommandGroups } from "../base/command-groups.js"
import type { AccessTier } from "../contracts/access.js"
import type { JsonObject } from "../contracts/json.js"
import type { LiveDriverEvent } from "../contracts/live-conversations.js"
import type { LivePermissionResponse, LiveSessionState, PromptAttachment } from "../contracts/providers-acp.js"
import type { AcpCompaction } from "./acp-compaction.js"
import type { AcpRecord } from "./acp-decoder.js"
import type { AcpLiveFilesWatch } from "./acp-live-files.js"
import type { AcpPromptTurn } from "./acp-prompt-turn.js"
import type { AcpAgentObserver, AcpBackgroundObserver, AcpTurnWatch, AcpTurnWatchInput } from "./acp-source.js"
import type { AcpStallWatch } from "./acp-stall.js"
import type { AcpModelWindow } from "./acp-usage.js"
import type { NativeStream } from "./native-stream.js"
import type { SessionUsage } from "./session-usage.js"

/** What the host gives an ACP engine (`createAcpEngine`). */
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

/** What the ACP engine holds of one launch: its process, its session, the running turn and what watches them. */
export interface AcpLive {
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
  connection: ClientSideConnection | null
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
