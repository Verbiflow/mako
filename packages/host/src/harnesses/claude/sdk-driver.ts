import type { ProviderFailureEvidence } from "../../contracts/provider-failure-evidence.js"
import { providerCall, providerTextEvidence, providerExitEvidence, failureEvidenceOf, HostFailureError, ProviderFailureError } from "../../contracts/provider-failure.js"
import type { ChildProcess } from "node:child_process"
import { handOff, preparePrompt, preparePromptAsync, TurnInProgressError, type PromptDispatch } from "../prompt-dispatch.js"
import { ClaudeAgents } from "./sdk-agents.js"
import { randomUUID } from "node:crypto"
import { homedir } from "node:os"
import { setTimeout as delay } from "node:timers/promises"
import { launchContext, reportedIdentity, reportedRuntime } from "../../base/execution-context.js"
import { NO_NATIVE_EXCLUSION } from "../../contracts/execution-context.js"
import { join } from "node:path"
import type {
  Options,
  Query,
  SDKMessage,
  SDKTaskNotificationMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk"
import { liveStep, stagedCall } from "../../base/live-steps.js"
import type { SessionSettings } from "@mako/sessions/settings"
import { causeBody, claudeTaskOutput, outputBody, UNNAMED_TURN, type KeptOutputs, type ProviderTurnCause } from "@mako/sessions"
import { claudeTaskCause, claudeTaskMarker, parseClaudeTaskNotification } from "@mako/sessions/harnesses"
import type { NativeAgentObservation } from "../../contracts/native-agents.js"
import type { LiveSessionMode, LiveSessionState } from "../../contracts/providers-acp.js"
import { createLiveEngine, type LiveEngineApi } from "../live-engine.js"
import type {
  ProviderLiveDriver,
  AdmittedStartOptions,
  ProviderStartOptions,
  ProviderSteerResult,
} from "../live-driver.js"
import {
  ClaudeInput,
  ClaudeModeSchema,
  ClaudeTuningSchema,
  claudeInputContent,
} from "./input.js"
import { ClaudeDecoder, claudeRestores } from "./decoder.js"
import { claudeContextBreakdown } from "./context-breakdown.js"
import { mergeWindows } from "../../contracts/account-usage.js"
import { deliverDecoded, type DecodedSink } from "../../contracts/native-decoding.js"
import type { SelectedAccount } from "../../contracts/accounts.js"
import { nativeStream, streamRuntime, withFrame, type NativeStream } from "../native-stream.js"
import { spawnClaudeProcess } from "./sdk-process.js"
import { closeProviderProcess, endedForMemory, MEMORY_KILL } from "../provider-process.js"
import { CLAUDE_DIALOG_KINDS, ClaudePermissions } from "./sdk-permissions.js"
import { ClaudeApprovalObserver, claudeApprovalAnswerDigest, readClaudeApprovalDecisions } from "./approval-observer.js"
import type { ClaudePermissionObserver, prepareClaudePermissionObserver } from "./permission-observer.js"
import { ClaudeTranscript } from "./sdk-transcript.js"
import { CallBounds } from "../call-bounds.js"
import type { WriteHolds } from "../write-holds.js"
import { claudeSubmitRunsServer } from "./person-code.js"
import { claudeCallHooks } from "./call-hooks.js"
import { CLAUDE_SPAWNS, claudeFinStop, claudeSubagentStart } from "./routing.js"
import { CallNotes } from "../call-notes.js"
import { ClaudeRequests, ClaudeTranscriptTail, openedTurnLines, takenIn, TASK_PROMPT_WAIT_MS, transcriptNotification, type TranscriptNotification, type TranscriptTailStats } from "./transcript-tail.js"
import { claudeGoalFeedback, claudeGoalLine, readClaudeGoal } from "./goals.js"
import { claudeReviewCommand } from "./review.js"
import { askClaudeSideQuestion } from "./side-questions.js"
import { ProviderStartupWatch, STARTUP_TOTAL_MS, stderrDetail } from "../provider-startup.js"
import type { ProviderLaunchTrace } from "../provider-launch.js"
import { hostLog, hostWarn } from "../../base/host-log.js"
import { CLAUDE_AUTH_LOG, claudeAuthDiagnostics } from "./auth-diagnostics.js"
import type { ClaudeCredentialState } from "./accounts.js"
import { claudeStopReason } from "./sdk-notices.js"
import { claudeAcknowledged, claudeCommandLifecycle, claudeOwnTurnEnded, claudePromptSuggestion, claudeTurnGoesOn } from "./sdk-message-kinds.js"
import { fileResumeEvidence } from "../native-continuation.js"
import { readClaudeTurn } from "./turn-outcome.js"
import { claudeSessionCheckpoint } from "./session-checkpoint.js"
import { claudeProcessProbe } from "./process-probe.js"
import { claudeLayer } from "./layer.js"

/** Claude's permission modes, placed on the shared access ladder. */
export const CLAUDE_MODES: LiveSessionMode[] = [
  { id: "default", name: "Ask for approval", access: "ask", enforcement: "provider" },
  { id: "acceptEdits", name: "Accept edits", access: "edits", enforcement: "provider" },
  { id: "plan", name: "Plan", access: "plan", enforcement: "provider" },
  { id: "dontAsk", name: "Deny unapproved tools", access: "deny", enforcement: "provider" },
  { id: "auto", name: "Automatic approval review", access: "auto", enforcement: "provider" },
  { id: "bypassPermissions", name: "Bypass permissions", access: "full", enforcement: "provider" },
]

type ClaudeQuery = Pick<
  Query,
  | typeof Symbol.asyncIterator
  | "initializationResult"
  | "setModel"
  | "applyFlagSettings"
  | "setPermissionMode"
  | "close"
> & Partial<Pick<Query, "getContextUsage" | "stopTask" | "reloadPlugins">> & {
  /**
   * The SDK's `Query.interrupt`, with the option its implementation takes and its types leave out (0.3.326):
   * `cancelQueued` sends the control request's `cancel_queued`, which a CLI that says `interrupt_cancel_queued_v1`
   * honours by dropping every message it still had queued.
   */
  interrupt(options?: { cancelQueued?: boolean }): ReturnType<Query["interrupt"]>
}

/** The capability a CLI says at each turn's `init` when an interrupt can also drop what it had queued. */
const CANCELS_QUEUED = "interrupt_cancel_queued_v1"
/**
 * How long a Stop that keeps the process waits for the CLI: for the interrupt's answer, the stopped turn's result and
 * each background task's stop, together. Past it Stop closes the process, as it always did, so Stop never hangs.
 */
const STOP_KEPT_MS = 2_000

const CLAUDE_NATIVE_IDENTITY = { kind: "reported", via: "SDK initialization.account" } as const
/** Past Mako's own pipe release, so the SDK's stream can still report the exit first. */
const PROCESS_EXIT_GRACE_MS = 1_500
const GOAL_COMMAND = /^\/goal(\s|$)/
interface Receipt {
  /** The steered message, recorded when Claude echoes it, and what Mako showed for it where that differs. */
  text: string
  shown?: string
  resolve(result: ProviderSteerResult): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}
interface Live {
  /** Makes its skills plugin match the skills as they are now, for `reloadPlugins`; absent without the plugin. */
  skills?(): Promise<void>
  /** The reasoning level and fast lane the process is known to have (`tune`); undefined when a message may have changed them. */
  tuned: ClaudeFlags | undefined
  /** Amends the launch account's usage: a turn reporting its limits moves the meter without a request. */
  observeUsage: AdmittedStartOptions["observeUsage"]
  compaction?: { actionId: string; runId: string; confirmed: boolean }
  decoder: ClaudeDecoder
  sink?: DecodedSink<never>
  stream: NativeStream<SDKMessage | { transcript: readonly TranscriptNotification[] }> | null
  state: LiveSessionState
  query: ClaudeQuery
  input: ClaudeInput
  agents: ClaudeAgents
  permissions: ClaudePermissions
  approvals: ClaudeApprovalObserver
  disposeApprovals(): Promise<void>
  authDiagnostics: ReturnType<typeof claudeAuthDiagnostics>
  transcript: ClaudeTranscript
  emit: ProviderStartOptions["emit"]
  promptReceipt?: { id: string; dispatch: PromptDispatch }
  /**
   * Mako's message, sent, until its turn ends. A result of a turn Claude started on a notification (`origin`) that
   * doesn't name it ends that turn, not this one (`claudeOwnTurnEnded`).
   */
  awaitingTurn?: string
  /** What the CLI said it can do at its last `init` (`capabilities`); empty before the first turn. */
  capabilities: ReadonlySet<string>
  /** A Stop that keeps the process is under way (`keepStopped`): the next result is the stopped turn's, and ends it. */
  interrupt?: { ended(): void }
  receipts: Map<string, Receipt>
  closed: boolean
  steered: boolean
  finishing: boolean
  /**
   * What the SDK said of each background task that settled, by task id,
   * until the transcript shows Claude took it in: the marker when no
   * transcript can be read, else the cause of the turn Claude runs on it
   * when its line can't be read.
   */
  told: Map<string, ProviderTurnCause>
  /** Tasks started in the foreground: their tool's result reports them, and their notification is not an event. */
  foreground: Set<string>
  /** Settles what the level dropped once no event has said its end for `DROPPED_GRACE_MS` between turns. */
  droppedTimer?: ReturnType<typeof setTimeout>
  /** The session's transcript, read forward for the notifications the SDK leaves out; made once its path is known. */
  tail?: ClaudeTranscriptTail
  /** Where kept copies of command output are (`KeptOutputs`). */
  outputs?: KeptOutputs
  /** Where each model request starts, so each reads the transcript once. */
  requests: ClaudeRequests
  /** How many notifications the transcript had queued when a request last waited for them to be taken in. */
  waited: { queued: number }
  /** Prompt lines read when a turn ended, before Claude opened the turn it runs on them. */
  prompts: TranscriptNotification[]
  /** The reader's counts at its last report in the host log. */
  reported?: TranscriptTailStats
  /** The prompt line of the last turn Claude started itself, so the next one never reads it again. */
  providerTurnPrompt?: string
  /** The session has had a goal, so each turn's end reads where it stands. */
  goals: boolean
  /** The running goal's condition, as Mako set it or last read it; its Stop hook's feedback names it. */
  goalCondition?: string
  exited(): Promise<void>
  /** Whether Linux ended its process for memory, once its exit is seen (`endedForMemory`). */
  endedForMemory(): Promise<boolean>
  /** Ends its process, SIGKILL if it must: resolves once it's gone, rejects if it outlives that (`closeProviderProcess`). */
  end(): Promise<void>
}
export interface ClaudeSdkConfiguration {
  options: Options
  account: SelectedAccount
  /** Makes the launch's skills plugin match the Thread's and project's skills again (`claudeThreadPlugin`). */
  skills?(): Promise<void>
}

export interface ClaudeSdkDependencies {
  available(): boolean
  configure(cwd: string, options: AdmittedStartOptions, trace: ProviderLaunchTrace): Promise<ClaudeSdkConfiguration>
  /** Claude's SDK is loaded by the first query, so asking for one is async. */
  query(input: {
    prompt: AsyncIterable<SDKUserMessage>
    options: Options
  }): Promise<ClaudeQuery>
  /** Loads what `query` loads, apart from it, so a launch's trace says how long the package took. */
  loadSdk?(): Promise<void>
  interruptTimeoutMs?: number
  /** How long a Stop that keeps the process waits for the CLI before it closes it instead (`STOP_KEPT_MS`). */
  stopKeptMs?: number
  receiptTimeoutMs?: number
  prepareApprovals?: (input: Omit<Parameters<typeof prepareClaudePermissionObserver>[0], "root" | "settings">) => Promise<ClaudePermissionObserver | undefined>
  inspectCredentials?: (env: NodeJS.ProcessEnv) => Promise<ClaudeCredentialState>
  /** The config folder an account's sessions are kept under (`claudeConfigDir`). */
  configDir(account: string): string
  /** Where streams go (`HarnessContext.streams`); without it none are written. */
  streams?: string
  /** Kept copies of what background commands printed, for when Claude Code's output files are gone. */
  outputs?: KeptOutputs
  /** Where each tool asks whether its turn's checkpoint holds the workspace yet (`HarnessContext.writeHolds`). */
  writeHolds?: WriteHolds
  /** Whether the person's own code runs in a session started with these options (`ClaudeSettingsReader.personCodeRuns`). */
  personCodeRuns?: (config: Options) => Promise<boolean>
}

type Engine = LiveEngineApi<Live>

/**
 * How long a task the level dropped waits for the notification that says how it ended, between turns: a level or a
 * result settles it in a turn, and nothing may come between them. A notification follows its level within a second
 * as a rule; a slow one past this still reaches the Fin, whose result then stands alone (`Agents.current`).
 */
const DROPPED_GRACE_MS = 30_000

/** Between turns, settles what the level dropped once nothing said its end within `DROPPED_GRACE_MS`. */
function settleDroppedLater(engine: Engine, live: Live): void {
  clearTimeout(live.droppedTimer)
  live.droppedTimer = undefined
  if (!live.agents.dropping || live.state.status === "running") return
  live.droppedTimer = setTimeout(() => {
    live.droppedTimer = undefined
    if (live.closed || live.state.status === "running") return
    for (const observed of live.agents.settleDropped()) engine.emitAgent(live, observed)
  }, DROPPED_GRACE_MS)
  live.droppedTimer.unref()
}

function stop(live: Live): void {
  live.stream?.closed()
  live.closed = true
  clearTimeout(live.droppedTimer)
  live.input.close()
  live.permissions.close()
  live.query.close()
  void live.disposeApprovals()
  for (const receipt of live.receipts.values()) {
    clearTimeout(receipt.timer)
    receipt.reject(
      new Error(
        "Claude disconnected before confirming steering delivery. Do not resend automatically."
      )
    )
  }
  live.receipts.clear()
  live.promptReceipt = undefined
  live.awaitingTurn = undefined
}

/** The turn a Stop interrupted is over, its process kept: ready for the next message, with nothing of it left waiting. */
function endStopped(engine: Engine, live: Live, nativePath: string | undefined): void {
  if (live.closed) return
  const ended = live.interrupt
  live.interrupt = undefined
  live.awaitingTurn = undefined
  live.steered = false
  live.finishing = false
  live.promptReceipt = undefined
  live.compaction = undefined
  live.permissions.close()
  for (const receipt of live.receipts.values()) {
    clearTimeout(receipt.timer)
    receipt.reject(new Error("Claude was stopped before confirming steering delivery. Do not resend automatically."))
  }
  live.receipts.clear()
  engine.patch(live, { nativePath, status: "ready", lastStop: "interrupted", error: undefined, failureEvidence: undefined, backgroundTasks: 0 })
  ended?.ended()
}

/**
 * Stop without ending the process, where the CLI can do all of what Stop means: the turn ends (`interrupt`), what the
 * process had queued is gone (`cancel_queued`, which a CLI saying `CANCELS_QUEUED` honours), and each background task
 * ends (`stop_task`). `kept` once all of it is done and the session is ready, connected, for the next message, which
 * then costs what it costs in a terminal rather than a relaunch. `unasked` when the CLI can't (an older one, or no
 * turn of this process has said what it can do yet), and `unanswered` when it didn't do it all within `withinMs`,
 * something it had queued survived, or a message was queued behind the running command: the caller closes the
 * process then, as Stop always did.
 */
async function keepStopped(engine: Engine, live: Live, withinMs: number): Promise<"kept" | "unasked" | "unanswered"> {
  const stopTask = live.query.stopTask?.bind(live.query)
  if (!live.capabilities.has(CANCELS_QUEUED) || !stopTask || live.closed) return "unasked"
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), withinMs) })
  const running = live.state.status === "running"
  const done = (async () => {
    if (running) {
      const run = live.state.nativeRunId
      const ended = new Promise<void>((resolve) => { live.interrupt = { ended: resolve } })
      const receipt = await live.query.interrupt({ cancelQueued: true })
      if (receipt?.still_queued.length) throw new Error("the interrupt left messages queued")
      // Its own message never started (it was still queued, and went with the rest): no turn is left to report an end.
      if (live.interrupt && run && receipt?.cancelled?.includes(run)) endStopped(engine, live, await live.transcript.locate(live.state.nativeId))
      // With a message queued behind it (a steer it held for the command's end), the CLI lets the running command
      // finish before it ends the turn (2.1.x, seen against the scripted model: six seconds for a six-second command,
      // and a second interrupt changes nothing). Stop doesn't wait for that: closing the process ends the command now.
      else if (receipt?.cancelled?.length) return "queued" as const
      await ended
    }
    for (const task of live.agents.running()) await stopTask(task)
    return "done" as const
  })()
  try {
    const outcome = await Promise.race([done, late])
    if (outcome === "late") {
      // Whatever it answers later finds the process closed.
      done.catch(() => {})
      return "unanswered"
    }
    if (outcome === "queued") return "unanswered"
    if (live.closed) return "unanswered"
    // With no turn to stop, Stop still says what it did: the session's background work is over.
    if (!running)
      engine.patch(live, { status: "ready", lastStop: "interrupted", error: undefined, failureEvidence: undefined, backgroundTasks: 0 })
    return "kept"
  } catch (error) {
    hostWarn("claude-sdk", "a stop couldn't keep the process", { conversation: live.state.id, error: error instanceof Error ? error.message : String(error) })
    return "unanswered"
  } finally {
    clearTimeout(timer)
    live.interrupt = undefined
  }
}

function acknowledge(live: Live, message: SDKMessage): void {
  const ids = claudeAcknowledged(message)
  const prompt = live.promptReceipt
  if (prompt && ids.has(prompt.id)) {
    live.promptReceipt = undefined
    prompt.dispatch.report({ kind: "accepted", source: "native-echo", referenceId: prompt.id })
  }
  for (const id of ids) {
    const receipt = live.receipts.get(id)
    if (!receipt) continue
    clearTimeout(receipt.timer)
    live.receipts.delete(id)
    live.stream?.steered(receipt.text, receipt.shown)
    receipt.resolve({ kind: "accepted" })
  }
}

/** What the decoder makes of a message reaches the session; plan-limit windows move the account's meter. */
function decode(engine: Engine, live: Live, message: SDKMessage): void {
  const frame = live.stream?.record(message)
  live.sink ??= engine.sink(live, { effect: () => undefined, usage: (windows) => live.observeUsage((previous) => mergeWindows(previous, windows, Date.now())) })
  const sink = live.sink
  withFrame(frame, () => deliverDecoded(live.decoder.decode(message), sink))
}

/**
 * What the SDK's task notification says of a task, when the transcript's
 * line for it can't be read. For an agent its `summary` is the agent's
 * report, not Claude's sentence, so the agent's name comes from its
 * `task_started` and the report becomes what opens; a command's output is
 * read from its output file.
 */
function sdkTaskTurn(message: SDKTaskNotificationMessage, agent: NativeAgentObservation | undefined, outputs: KeptOutputs | undefined): ProviderTurnCause {
  const outcome = message.status === "failed" ? "failed" : message.status === "stopped" ? "stopped" : "finished"
  if (agent?.title) {
    const turn: ProviderTurnCause = {
      reason: `Agent "${agent.title}" ${outcome === "stopped" ? "was stopped" : outcome}`,
      cause: { kind: "agent", name: agent.title.slice(0, 200), agentId: message.task_id, outcome, ...message.usage && { durationMs: message.usage.duration_ms } },
    }
    const report = causeBody(message.summary)
    if (report) turn.body = report
    return turn
  }
  const reason = message.summary.replace(/\s+/g, " ").trim().slice(0, 500)
  if (!reason) return UNNAMED_TURN
  const cause = claudeTaskCause(reason, message.status)
  const body = cause?.kind === "command" ? outputBody(claudeTaskOutput(message.output_file, message.task_id, outputs)?.output) : undefined
  return { reason, ...cause && { cause }, ...body && { body } }
}

/** How long a turn Claude started waits for its prompt to reach the transcript: Claude Code writes it within a tenth of a second. */
/** Settled tasks remembered for their notification; a turn sees a few. */
const MAX_TOLD = 64

/** The reader of the session's current transcript, made the first time its path is known. */
function transcriptTail(live: Live): ClaudeTranscriptTail | undefined {
  const path = live.transcript.path
  if (!path) return undefined
  if (live.tail?.path !== path) {
    logTranscriptReads(live)
    live.tail = new ClaudeTranscriptTail(path, live.state.nativeId, live.outputs)
    live.reported = undefined
  }
  return live.tail
}

/** Whether the transcript may hold a notification the SDK left out: background work runs, settled, or is queued. */
function armed(live: Live): boolean {
  return (live.state.backgroundTasks ?? 0) > 0 || live.told.size > 0 || (live.tail?.waiting() ?? 0) > 0
}

/**
 * Draws what the transcript gained: a notification taken in mid-turn as
 * the marker saved history draws for it, and a turn Claude ran on one,
 * each citing its line. Recorded in the stream, so a replay draws the
 * same. `openedAt` stamps a turn the driver opens, as the moment `init`
 * arrived.
 */
function drawTranscript(engine: Engine, live: Live, found: readonly TranscriptNotification[], openedAt?: number): void {
  if (!found.length) return
  const frame = live.stream?.record({ transcript: found })
  for (const item of found) {
    const task = parseClaudeTaskNotification(item.text)?.taskId
    if (task) live.told.delete(task)
    if (item.kind === "prompt") live.providerTurnPrompt = item.record
  }
  live.sink ??= engine.sink(live, { effect: () => undefined, usage: (windows) => live.observeUsage((previous) => mergeWindows(previous, windows, Date.now())) })
  const sink = live.sink
  withFrame(frame, () => {
    const decoded = live.decoder.transcript(found)
    deliverDecoded(openedAt === undefined ? decoded : decoded.map((item) =>
      item.kind === "update" && item.update.kind === "provider-turn" ? { ...item, update: { ...item.update, at: openedAt } } : item), sink)
  })
}

/**
 * The lines up to and including the prompt of the turn Claude just
 * opened on a notification: read when the last turn ended, or read now,
 * waiting for Claude Code to flush it. Without a transcript reader, the
 * newest prompt in the transcript's end.
 */
async function providerTurnLines(live: Live, openedAt: number): Promise<TranscriptNotification[]> {
  const fresh = (item: TranscriptNotification) => item.kind === "prompt" && item.record !== live.providerTurnPrompt
  const closed = () => live.closed
  const held = await openedTurnLines(live.prompts, fresh, undefined, 0, closed)
  if (held) return held
  // Without a fresh prompt among them, only what was taken in mid-turn is still to draw.
  const leftover = () => live.prompts.splice(0).filter((item) => item.kind === "queued")
  if (!(await live.transcript.locate(live.state.nativeId).catch(() => undefined))) return leftover()
  const tail = live.tail?.path === live.transcript.path ? live.tail : undefined
  if (tail) return (await openedTurnLines(live.prompts, fresh, () => tail.read(), openedAt + TASK_PROMPT_WAIT_MS, closed)) ?? leftover()
  for (const deadline = openedAt + TASK_PROMPT_WAIT_MS; ;) {
    const prompt = await live.transcript.taskNotification(live.state.nativeId, openedAt - 10_000).catch(() => undefined)
    if (prompt && prompt.id !== live.providerTurnPrompt) return [transcriptNotification("prompt", prompt.id, new Date(prompt.at).toISOString(), prompt.text, live.outputs)]
    if (live.closed || Date.now() >= deadline) return leftover()
    await delay(50)
  }
}

async function openProviderTurn(engine: Engine, live: Live): Promise<void> {
  const at = Date.now()
  live.decoder.startTurn()
  live.transcript.reset()
  engine.patch(live, {
    status: "running",
    nativeForkId: undefined,
    nativeRunId: undefined,
    lastStop: undefined,
    error: undefined,
    failureEvidence: undefined,
  })
  const found = await providerTurnLines(live, at)
  if (live.closed) return
  drawTranscript(engine, live, found, at)
  if (found.some((item) => item.kind === "prompt")) return
  // The line was never read: the SDK's word on the oldest task still told, else that something finished.
  const [told] = live.told
  if (told) live.told.delete(told[0])
  const turn = told?.[1] ?? UNNAMED_TURN
  const frame = live.stream?.prompted({ turn: JSON.parse(JSON.stringify(turn)) })
  withFrame(frame, () => engine.emitUpdate(live, { kind: "provider-turn", ...turn, at }))
}

/** What reading the transcript cost since the last report, in the host log: a turn with background work reports once. */
function logTranscriptReads(live: Live): void {
  const stats = live.tail?.stats
  if (!stats || stats.reads === live.reported?.reads) return
  const before = live.reported ?? { reads: 0, bytes: 0, parsed: 0, notifications: 0, jumps: 0, ms: 0, maxMs: 0 }
  hostLog("claude-sdk", "transcript reads", {
    conversation: live.state.id, reads: stats.reads - before.reads, bytes: stats.bytes - before.bytes,
    parsed: stats.parsed - before.parsed, notifications: stats.notifications - before.notifications,
    jumps: stats.jumps - before.jumps, ms: Math.round((stats.ms - before.ms) * 10) / 10, maxMs: Math.round(stats.maxMs * 10) / 10,
  })
  live.reported = { ...stats }
}

/**
 * The roster entry a notification settled: a command's or monitor's output
 * joins it, and only an agent or workflow names the turn it wakes.
 */
function notifiedAgent(engine: Engine, live: Live, message: SDKTaskNotificationMessage): NativeAgentObservation | undefined {
  const entry = live.agents.get(message.task_id)
  if (entry?.work === "command" || entry?.work === "monitor") {
    const output = claudeTaskOutput(message.output_file, message.task_id, live.outputs)?.output
    const read = output ? live.agents.withOutput(message.task_id, output) : undefined
    if (read) engine.emitAgent(live, read)
  }
  return entry?.work === "agent" || entry?.work === "workflow" ? entry : undefined
}

/** A task the SDK says settled: nothing for one run in the foreground, else remembered until the transcript shows it taken in. */
function settled(engine: Engine, live: Live, message: SDKTaskNotificationMessage, agent: NativeAgentObservation | undefined): void {
  if (live.foreground.delete(message.task_id)) return
  const told = sdkTaskTurn(message, agent, live.outputs)
  // Without a transcript, what the SDK said is all there is: the marker saved history draws for the queued notification.
  if (live.state.status === "running" && !transcriptTail(live)) {
    engine.event(live, { ...claudeTaskMarker(told), source: { harness: "claude", record: message.uuid, via: "wire" } }, message.uuid)
    return
  }
  live.told.delete(message.task_id)
  live.told.set(message.task_id, told)
  if (live.told.size > MAX_TOLD) live.told.delete(live.told.keys().next().value!)
}

/** Only `next` rejects with a native SDK failure; errors in Mako's loop body stay host errors. */
function nativeMessages(query: ClaudeQuery): AsyncIterable<SDKMessage> {
  return { [Symbol.asyncIterator]() {
    const iterator = query[Symbol.asyncIterator]()
    return { next: () => providerCall(iterator.next()), return: iterator.return?.bind(iterator), throw: iterator.throw?.bind(iterator) }
  } }
}

async function pump(engine: Engine, live: Live): Promise<void> {
  try {
    for await (const message of nativeMessages(live.query)) {
      if (live.closed) return
      // It comes after the turn's result, once the turn has settled; the host offers it only while that turn stands.
      const suggested = claudePromptSuggestion(message)
      if (suggested !== undefined) {
        if (live.state.status !== "running") live.emit({ type: "live-prompt-suggestion", id: live.state.id, text: suggested })
        continue
      }
      if (message.type === "system" && message.subtype === "init" && live.state.executionContext) {
        live.capabilities = new Set(message.capabilities ?? [])
        const runtime = reportedRuntime(message.claude_code_version, "system/init.claude_code_version")
        streamRuntime(live.stream, runtime)
        engine.patch(live, { executionContext: { ...live.state.executionContext, runtime } })
      }
      if (live.state.status === "starting" && message.type === "system" &&
        (message.subtype === "hook_started" || message.subtype === "hook_response"))
        hostLog("claude-sdk", "startup event", {
          conversation: live.state.id, event: message.subtype,
        })
      acknowledge(live, message)
      // Cancelled, it never runs: the next result ends the turn on screen.
      const lifecycle = claudeCommandLifecycle(message)
      if (live.awaitingTurn && lifecycle?.state === "cancelled" && lifecycle.command_uuid === live.awaitingTurn) live.awaitingTurn = undefined
      live.authDiagnostics.observe(message)
      live.transcript.observe(message)
      live.approvals.observe(message)
      if (message.type === "system" && message.subtype === "compact_boundary" &&
        message.compact_metadata.trigger === "manual" && live.compaction)
        live.compaction.confirmed = true
      for (const observed of live.agents.project(message)) engine.emitAgent(live, observed)
      settleDroppedLater(engine, live)
      const agent = message.type === "system" && message.subtype === "task_notification" ? notifiedAgent(engine, live, message) : undefined
      if (message.type === "system" && message.subtype === "task_started" && message.is_backgrounded === false) live.foreground.add(message.task_id)
      if (message.type === "system" && message.subtype === "task_updated" && message.patch.is_backgrounded) live.foreground.delete(message.task_id)
      if (message.type === "system" && message.subtype === "task_notification" && !message.ambient) settled(engine, live, message, agent)
      // `init` opens every turn and never arrives between turns (SDK 0.3.283).
      // Mako marks its own turns running before sending, so an `init` while
      // settled is a turn Claude started itself, after a task notification.
      if (message.type === "system" && message.subtype === "init" &&
        (live.state.status === "ready" || live.state.status === "failed"))
        await openProviderTurn(engine, live)
      // A model request starts: what Claude took in for it is drawn before its reply.
      if (live.requests.starts(message)) {
        const tail = live.state.status === "running" && armed(live) ? transcriptTail(live) : undefined
        if (tail) {
          const found = await takenIn(tail, live.waited, () => live.closed)
          if (live.closed) return
          drawTranscript(engine, live, found)
        }
      }
      const declined = message.type === "result" && live.decoder.declined(message)
      decode(engine, live, message)
      const unmet = live.goalCondition === undefined ? undefined : claudeGoalFeedback(message, live.goalCondition)
      if (unmet) live.emit({ type: "live-goal", id: live.state.id, goal: unmet })
      if (message.type === "conversation_reset") {
        live.transcript.follow(message.new_conversation_id)
        engine.patch(live, { nativePath: live.transcript.path, nativeForkId: undefined })
      }
      if (message.type !== "result" || live.state.status !== "running") continue
      // A Stop that keeps the process: this result is the turn it stopped, whatever it says of itself (an aborted
      // turn reports `error_during_execution`), and Stop ends it interrupted.
      if (live.interrupt) {
        endStopped(engine, live, await live.transcript.locate(live.state.nativeId))
        if (live.closed) return
        continue
      }
      if (live.compaction && message.user_message_uuid &&
        message.user_message_uuid !== live.compaction.runId &&
        !message.user_message_uuids?.includes(live.compaction.runId)) continue
      if (claudeTurnGoesOn(message, live.steered)) continue
      // A turn Claude started on a notification ended while Mako's message waited behind it (its notice of background
      // work it found stopped, as a session reopens, makes no model call): Mako's turn is still to come, and its own
      // result ends it.
      if (live.awaitingTurn && claudeOwnTurnEnded(message, live.awaitingTurn)) continue
      live.awaitingTurn = undefined
      live.steered = false
      live.finishing = true
      live.permissions.close()
      const nativeForkId = message.is_error
        ? undefined
        : await live.transcript.forkPoint(live.state.nativeId)
      if (live.goals) await reportGoal(live)
      if (live.closed) return
      // What the transcript gained by the turn's end: a notification taken in
      // after the last request, and the prompt of a turn Claude is about to
      // run on one, which waits for that turn's `init`.
      if (armed(live)) {
        const found = live.tail?.read() ?? []
        drawTranscript(engine, live, found.filter((item) => item.kind === "queued"))
        live.prompts.push(...found.filter((item) => item.kind === "prompt"))
      }
      logTranscriptReads(live)
      // SDK subtype "success" also carries API failures; is_error is authoritative.
      const nativeFailure = declined ? "The model declined the request" : message.is_error
        ? (message.subtype === "success" ? message.result : message.errors.join("\n")) ||
          claudeStopReason(message) || "Claude ended the turn with an error"
        : undefined
      const failure = nativeFailure?.slice(0, 2000)
      if (failure) live.authDiagnostics.failure(failure)
      const failureEvidence = declined ? { kind: "model-refusal" as const, source: "native-error" as const } : await live.authDiagnostics.failureEvidence(nativeFailure) ?? (nativeFailure ? providerTextEvidence(nativeFailure) : undefined)
      if (live.closed) return
      engine.patch(live, {
        nativePath: live.transcript.path,
        nativeForkId,
        status: message.is_error || declined ? "failed" : "ready",
        lastStop: message.is_error || declined ? "failed" : "completed",
        error: failure,
        failureEvidence,
      })
      live.finishing = false
      if (live.compaction) {
        const compact = live.compaction
        live.compaction = undefined
        live.emit({ type: "live-action-result", id: live.state.id, actionId: compact.actionId,
          result: message.is_error
            ? { kind: "failed", reason: failure ?? "Compaction failed", failureEvidence }
            : compact.confirmed ? { kind: "completed" }
              : { kind: "uncertain", reason: "The provider ended the turn without confirming compaction." } })
      }
    }
    if (!live.closed) throw new Error("Claude Code closed its SDK stream")
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    const evidence = failureEvidenceOf({ error })
    await disconnect(engine, live, detail, { evidence, ...(evidence.source !== "host" && { nativeText: detail }) })
  } finally {
    // The SDK's stream ended with its process, whether Mako closed it or it exited: the launch's stream is finished.
    live.stream?.ended()
  }
}

/** Where Claude's goal stands at a turn's end, from its newest `goal_status` record, which Claude has written by its result. */
async function reportGoal(live: Live): Promise<void> {
  const path = await live.transcript.locate(live.state.nativeId)
  const goal = path === undefined ? undefined : await readClaudeGoal(path)
  if (goal === undefined || live.closed) return
  if (goal) live.goals = true
  live.goalCondition = goal?.status === "active" ? goal.objective : undefined
  live.emit({ type: "live-goal", id: live.state.id, goal })
}

/** The session's process is gone: one failed and disconnected update, with the transcript it resumes from. */
interface DisconnectFailure { evidence: ProviderFailureEvidence; nativeText?: string }
async function disconnect(engine: Engine, live: Live, detail: string, failure: DisconnectFailure = { evidence: { kind: "network", source: "host" } }): Promise<void> {
  if (live.closed) return
  // The SDK's stream can end before Node sees the process exit: what ended it is read from the exit.
  if (await live.endedForMemory()) {
    detail = MEMORY_KILL.message
    failure = { evidence: MEMORY_KILL.evidence }
  }
  if (live.closed) return
  if (failure.nativeText) live.authDiagnostics.failure(failure.nativeText)
  const failureEvidence = failure.nativeText ? await live.authDiagnostics.failureEvidence(failure.nativeText) ?? failure.evidence : failure.evidence
  const nativePath = await live.transcript.locate(live.state.nativeId)
  if (live.closed) return
  stop(live)
  engine.patch(live, {
    nativePath,
    status: "failed",
    connection: "disconnected",
    error: detail,
    failureEvidence,
    lastStop: "failed",
    backgroundTasks: 0,
  })
}

/** The reasoning level and fast lane a selection names, as the launch or `applyFlagSettings` set them. */
type ClaudeFlags = Pick<ReturnType<(typeof ClaudeTuningSchema)["parse"]>, "effort" | "fast">
function launchTuning(settings: SessionSettings | undefined): ClaudeFlags {
  const tuning = ClaudeTuningSchema.safeParse(settings?.options ?? {}).data
  return { ...tuning?.effort !== undefined && { effort: tuning.effort }, ...tuning?.fast !== undefined && { fast: tuning.fast } }
}

/**
 * The model, reasoning and fast lane a message asks for, set on the running process only where they differ from what
 * it has: its launch took the selection it started with, and each change is a round trip the message waits for
 * (`applyFlagSettings` alone held every message about 20 ms when it went with each one, `npm run bench:actions`).
 * `live.tuned` is what the process is known to have; undefined once a message may have changed it there (a slash
 * command such as `/effort`), so the next selection is set whole. A new model takes the reasoning and fast lane again.
 */
async function tune(live: Live, settings?: SessionSettings): Promise<void> {
  if (!settings) return
  const tuning = ClaudeTuningSchema.parse(settings.options ?? {})
  if (
    tuning.agentTeams !== undefined &&
    tuning.agentTeams !== live.state.settings?.options?.agentTeams
  )
    throw new Error("Change agent teams by starting a new Claude session")
  const remodeled = Boolean(settings.model && settings.model !== live.state.settings?.model)
  const model = settings.model
  if (model && remodeled) await stagedCall(live.state.id, "claude setModel", () => providerCall(live.query.setModel(model)))
  const has = remodeled ? undefined : live.tuned
  const effort = tuning.effort !== undefined && tuning.effort !== has?.effort ? tuning.effort : undefined
  const fast = tuning.fast !== undefined && tuning.fast !== has?.fast ? tuning.fast : undefined
  if (effort !== undefined || fast !== undefined) {
    await stagedCall(live.state.id, "claude applyFlagSettings", () => providerCall(live.query.applyFlagSettings({
      ...effort !== undefined && { effortLevel: effort },
      ...fast !== undefined && { fastMode: fast },
    })))
    live.tuned = { ...live.tuned, ...effort !== undefined && { effort }, ...fast !== undefined && { fast } }
  }
  live.state = {
    ...live.state,
    settings: {
      ...live.state.settings,
      ...settings,
      options: { ...live.state.settings?.options, ...settings.options },
    },
  }
}

/** The driver itself; its start prefetch is the live driver's (`createClaudeLiveDriver`), beside the settings reader it warms. */
export function createClaudeSdkDriver(
  dependencies: ClaudeSdkDependencies
): Omit<ProviderLiveDriver, "startPrefetch"> {
  const engine = createLiveEngine<Live>()
  const sessions = engine.sessions
  const starting = new Map<string, symbol>()
  // Each routing note once per conversation, across its launches: a resumed session still holds what it heard.
  const callNotes = new CallNotes()
  function requireLive(id: string): Live {
    const live = sessions.get(id)
    if (!live || live.closed)
      throw new Error("This Claude session is disconnected")
    return live
  }
  return {
    provider: "claude",
    launchEnvironment: { kind: "prepared", via: "SDK configuration consumes AdmittedStartOptions.accountLaunch." },
    makoInstructions: { via: "`systemPrompt.append` on the claude_code preset, which Claude Code keeps out of its transcript." },
    ...dependencies.writeHolds && { firstWrite: { via: "The PreToolUse callback Mako registers, which every tool call passes, a subagent's included, and which Claude Code awaits before the tool runs.", submitRuns: claudeSubmitRunsServer } },
    nativeIdentity: CLAUDE_NATIVE_IDENTITY,
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: { kind: "supplied-message-id", evidence: "SDKUserMessage.uuid is dispatch.attemptId; the native history reader preserves it as the user entry ID." },
    approvalEvidence: { kind: "native-decisions", recovery: "retained-observer", nativeRequests: ["structured-question", ...(dependencies.prepareApprovals ? ["tool-permission" as const] : [])], coverage: "Parent AskUserQuestion results in the saved branch; parent tool decisions from the bundled runtime's local native event exporter, retained before delivery. Existing telemetry configuration, custom runtimes, child tools and MCP elicitation retain submission evidence unless a matching observer is available. Missing native events never confirm an answer." },
    planning: { via: "mode", mode: "plan", proposal: "ExitPlanMode's `plan` input, built by answering its permission request",
      feedback: { kind: "in-refusal", via: "the deny message of ExitPlanMode's permission answer, which Claude reads as the tool's result" } },
    approvalAnswerDigest: claudeApprovalAnswerDigest,
    resume: {
      kind: "native",
      via: "The Agent SDK's `resume` option with the session ID, after the session file is checked.",
      wake: "The next message starts a new `claude` process that resumes the session from its file.",
      ...fileResumeEvidence(claudeProcessProbe, claudeSessionCheckpoint),
      readTurn: readClaudeTurn,
      async locate(binding) {
        const account = binding.executionContext?.account
        const name = account?.kind === "configured" ? account.name : "default"
        return new ClaudeTranscript(dependencies.configDir(name)).locate(binding.nativeId)
      },
      elsewhere: {
        via: "The same `resume` from the new folder: Claude finds the session by ID and keeps writing its file under the folder it started in.",
        verified: "scripts/test-claude-resume-elsewhere-live.mjs against Claude Code 2.1.290 with a stand-in model.",
      },
    },
    fork: { kind: "native", point: "checkpoint", via: "The Agent SDK's `forkSession` at a checkpoint (`resumeSessionAt`)." },
    questions: { kind: "request", via: "AskUserQuestion reaches Mako as a tool approval carrying its questions; the answers return as the tool's input." },
    nativeAgents: { kind: "observed", via: "Agent and Workflow tool calls and their sidechain messages." },
    nativeRouting: { kind: "per-call", via: "The PreToolUse callback Mako registers refuses every `Agent` (`Task`) call, in the turn or the background and of any type but Mako's own `fin`, and every `Workflow`, with words naming `agents_start` that the model reads as the call's result; agent teams are off; SubagentStart adds the native-child paragraph to a subagent that runs anyway.", verified: { version: "2.1.334", how: "test:native-routing-live (2026-12-03), against the scripted model in a scratch home: on an ordinary Thread and an Apex the model's `Agent` call (in the turn, `general-purpose`) was refused and the model read the agents_start message next, no subagent asked the model or was observed; with no Mako tools the child ran and was observed" }, spawns: CLAUDE_SPAWNS },
    layer: claudeLayer.capabilities,
    modelRoutes: { kind: "planned", wires: ["anthropic"], via: "`ANTHROPIC_BASE_URL` and a key in one launch's environment, the account profile's own sign-in left as it is; no adapter uses it yet." },
    accountContinuation: { kind: "resumes", via: "Every account's profile links the CLI's own `projects` store, so `resume` under another account opens the same session file, and its next turn sends the transcript to the API on that account's credentials; nothing of the session is kept on Anthropic's side.", verified: "Claude Code 2.1.335, 2026-12-03 (`scripts/prove-claude-account-switch.ts`): in a scratch home with no `~/.claude`, one account signed in through Mako's login and an older one with a store of its own, a session started on the first resumed under the second; the scripted model heard only the second account's token, with the first account's prompt, answer and thinking block and signature in the request, and the older store was merged into the shared one at its launch." },
    modeSwitching: { kind: "native", via: "Claude Code's permission modes, set on the running query with `setPermissionMode`." },
    backgroundStop: { kind: "ends-on-stop", how: "Stop interrupts the turn, drops what the process had queued and stops each background task (`interrupt` with `cancel_queued`, `stop_task`), with or without a running turn, and keeps the process; a CLI that can't, or doesn't within two seconds, has its process closed instead, which ends them, and the next prompt resumes the session. One task stops alone through the SDK's `stopTask`, from its row in the Agents panel." },
    stopNativeAgent: async (id, nativeId) => {
      const { query } = requireLive(id)
      if (!query.stopTask) throw new Error("This Claude session cannot stop one task")
      await providerCall(query.stopTask(nativeId))
    },
    turnRecovery: {
      kind: "continues",
      accepted: "The SDK's echo of the prompt's user message, as the turn starts.",
      exit: "The SDK stream's failure when the process dies settles the session failed and disconnected in one update, with the transcript found by session ID when no hook has reported it yet.",
      tests: ["scripts/test-claude-sdk.ts", "scripts/test-turn-recovery-live.mjs"],
    },
    goals: {
      kind: "native",
      via: "The `/goal` command as a message; Claude has no pause, so Mako pauses with `/goal clear` and resumes by setting the goal again. Its Stop hook's feedback reports each unmet verdict as the turn runs, and the transcript's newest `goal_status` record reports where it stands at the turn's end.",
      budget: "mako",
      send: (command) => ({ via: "message", texts: [command.kind === "set" || command.kind === "resume" ? `/goal ${command.objective}` : "/goal clear"] }),
    },
    promptSuggestions: {
      kind: "pushed",
      via: "The Agent SDK's `promptSuggestions` option, set as the session launches: Claude Code sends one `prompt_suggestion` after a turn's `result`, from that turn's prompt cache. It sends none on a session's first turn, in plan mode, after an API error or near the plan's limit.",
    },
    sideQuestions: {
      kind: "native",
      via: "Its `/btw`, through the SDK's `side_question` control request, with the side conversation's earlier exchanges as its history.",
      ask: async (id, question) => askClaudeSideQuestion(requireLive(id).query, question),
      close: async () => {},
    },
    review: {
      kind: "native",
      via: "Its `/code-review` command as a message, the target as its argument. Launched with `CLAUDE_CODE_REPORT_FINDINGS`, it reviews inline and reports through `ReportFindings`.",
      start: { via: "message", text: claudeReviewCommand },
    },
    modes: CLAUDE_MODES,
    defaultMode: "default",
    available: () => dependencies.available(),
    start: async (cwd, options) => {
      const { trace } = options
      const conversationId = options.conversationId
      if (
        starting.has(options.conversationId) ||
        (sessions.has(options.conversationId) &&
          !sessions.get(options.conversationId)?.closed)
      )
        throw new Error("This Claude binding is already connected")
      const generation = Symbol()
      starting.set(options.conversationId, generation)
      const nativeId = options.fork ? options.conversationId : (options.resume ?? options.conversationId)
      const publishDecision = (decision: import("../../contracts/approval-response.js").NativeApprovalDecision) => options.emit({ type: "live-approval-decision", id: options.conversationId, decision })
      const approvals = new ClaudeApprovalObserver(nativeId, options.observedApprovals ?? [], publishDecision)
      let config: Options
      let account: SelectedAccount
      let skills: ClaudeSdkConfiguration["skills"]
      let toolApprovals: ClaudePermissionObserver | undefined
      try {
        const configured = await trace.step("configuration", () => dependencies.configure(cwd, options, trace))
        config = configured.options
        account = configured.account
        skills = configured.skills
        // Every launch holds its writes, so the message goes at once. Where the person's own code may run beside Mako's
        // hook (anything in the settings Claude Code resolves for it, `settingsRunCode`; unasked, it may), every tool
        // waits, reads included. Their code that runs with no tool or beside Mako's hook (a SessionStart,
        // UserPromptSubmit or Stop hook, their own hook on a tool) isn't held: what it writes before the checkpoint holds
        // the workspace lands in the checkpoint, not the turn's changes (`WriteHolds`). A stdio MCP server of theirs
        // doesn't count: Claude Code calls a server's tool only after the PreToolUse callback answers, which holds every
        // tool not known to only read (`claudeCallHooks`), so what such a tool writes waits for the checkpoint like an
        // edit. The two messages that reach a server with no tool call, its prompt as a command and a mention of its
        // resource, wait for the checkpoint themselves (`claudeSubmitRunsServer`).
        // Traced as Codex's and OpenCode's same check is (`settings`): the first one starts the settings reader's worker.
        if (dependencies.writeHolds) {
          const personCode = !dependencies.personCodeRuns || await trace.step("settings", () => dependencies.personCodeRuns!(config))
          dependencies.writeHolds.attend(conversationId, true, { everyTool: personCode })
        }
        toolApprovals = await trace.step("observation", async () => {
          try {
            return await dependencies.prepareApprovals?.({ config, sessionId: nativeId,
              previous: options.fork ? [] : options.observedApprovals ?? [], publish: publishDecision })
          } catch {
            hostWarn("claude-sdk", "Native tool decisions remain unconfirmed: observation unavailable", { conversation: conversationId })
            return undefined
          }
        })
        if (!options.fork && options.resume && options.threadPath) {
          try {
            for (const decision of await readClaudeApprovalDecisions(options.threadPath, nativeId, options.observedApprovals ?? [])) publishDecision(decision)
          } catch { hostWarn("claude-sdk", "Native answer history could not be reconciled", { conversation: options.conversationId }) }
        }
        if (starting.get(options.conversationId) !== generation)
          throw new Error("Claude was closed while configuring")
      } catch (error) {
        await toolApprovals?.dispose()
        throw error
      } finally {
        if (starting.get(options.conversationId) === generation)
          starting.delete(options.conversationId)
      }
      const input = new ClaudeInput()
      const transcript = new ClaudeTranscript((config.env ?? process.env).CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), (path) => {
        if (live.closed) return
        // Read from here on: what the file holds already is the session's history.
        transcriptTail(live)
        if (live.state.nativePath !== path) engine.patch(live, { nativePath: path })
      }, { ...options.resume && !options.fork && options.threadPath !== undefined && { path: options.threadPath }, cwd })
      const decoder = new ClaudeDecoder({
        get state() { return live.state },
        restores: claudeRestores(options),
      })
      const permissions = new ClaudePermissions(
        options.conversationId,
        options.emit,
        approvals,
        toolApprovals,
        // The mode Claude reports, and the one the session launched in until it has.
        () => ClaudeModeSchema.safeParse(sessions.get(options.conversationId)?.state.currentMode ?? options.modeId).data
      )
      if (options.modeId === "plan") permissions.planReturn = ClaudeModeSchema.safeParse(options.launchModeId).data
      let exited = Promise.resolve()
      let claudeChild: ChildProcess | undefined
      let disposedApprovals: Promise<void> | undefined
      const disposeApprovals = () => disposedApprovals ??= exited.then(() => toolApprovals?.dispose()).then(() => {}, () => {
        hostWarn("claude-sdk", "Approval observation cleanup failed", { conversation: conversationId })
      })
      const startedAt = Date.now()
      let startupFinished = false
      let startupWatch: ProviderStartupWatch | undefined
      let startupStderr = () => ""
      let observeSpawn: (watch: ProviderStartupWatch) => void = () => undefined
      let processGone: (detail: string) => void = () => undefined
      const spawned = new Promise<ProviderStartupWatch>((resolve) => {
        observeSpawn = resolve
      })
      hostLog("claude-sdk", "initializing", { conversation: conversationId })
      const authDiagnostics = claudeAuthDiagnostics(config.env ?? process.env, fields =>
        hostWarn(CLAUDE_AUTH_LOG, "Native authentication failure", { conversation: conversationId, ...fields }),
      dependencies.inspectCredentials)
      const routing = (options.nativeRouting || options.nativeCalls) && {
        spawns: options.nativeRouting !== undefined,
        ...options.nativeCalls && { calls: options.nativeCalls },
        conversation: conversationId,
        notes: callNotes,
      }
      const callHooks = claudeCallHooks(new CallBounds(conversationId), routing, dependencies.writeHolds && ((signal, mayWrite) => mayWrite ? dependencies.writeHolds!.beforeWrite(conversationId, signal) : dependencies.writeHolds!.beforeTool(conversationId, signal)))
      let query: ClaudeQuery
      // The Agent SDK's package, which the first query of a host loads: traced apart from the query, which spawns.
      if (dependencies.loadSdk) await trace.step("sdk-load", () => dependencies.loadSdk!())
      try { query = await dependencies.query({
        prompt: input,
        options: {
          ...config,
          hooks: {
            ...config.hooks,
            SessionStart: [
              ...(config.hooks?.SessionStart ?? []),
              { hooks: [transcript.hook] },
            ],
            // A fresh session reports its transcript at the first prompt, not only when that turn ends.
            UserPromptSubmit: [...(config.hooks?.UserPromptSubmit ?? []), { hooks: [transcript.hook] }],
            // A Fin's turn about to end with no report is sent back once to make one (`claudeFinStop`).
            Stop: [...(config.hooks?.Stop ?? []), { hooks: [transcript.hook, ...options.finStop ? [claudeFinStop(options.finStop)] : []] }],
            PostCompact: [...(config.hooks?.PostCompact ?? []), { hooks: [decoder.hook] }],
            // Each call's exact bounds and the files it wrote, for attribution (`CallBounds`). A call that may write waits
            // here for its turn's checkpoint, at most `BEFORE_CHECKPOINT_WAIT_MS`; the timeout, in seconds, stays well past
            // that, so Claude Code never lets the call go on its own while it waits.
            PreToolUse: [...(config.hooks?.PreToolUse ?? []), { hooks: [callHooks.pre], timeout: 30 }],
            PostToolUse: [...(config.hooks?.PostToolUse ?? []), { hooks: [callHooks.post] }],
            PostToolUseFailure: [...(config.hooks?.PostToolUseFailure ?? []), { hooks: [callHooks.post] }],
            ...routing?.spawns && { SubagentStart: [...(config.hooks?.SubagentStart ?? []), { hooks: [claudeSubagentStart] }] },
          },
          spawnClaudeCodeProcess: (options) => {
            const { child, stderr } = trace.sync("spawn", () => spawnClaudeProcess(options, conversationId))
            claudeChild = child
            if (!startupFinished) {
              startupWatch = new ProviderStartupWatch(child, { harness: "Claude", stderr })
              startupStderr = stderr
              observeSpawn(startupWatch)
              hostLog("claude-sdk", "process spawned", {
                conversation: conversationId, pid: child.pid, ms: Date.now() - startedAt,
              })
            }
            exited = new Promise<void>((resolve) => {
              child.once("exit", (code, signal) => {
                const fields = { conversation: conversationId, pid: child.pid, code, signal, ms: Date.now() - startedAt }
                if (code === 0 || signal === "SIGTERM") hostLog("claude-sdk", "process exited", fields)
                // Durable logs carry no native output; the failure itself surfaces through startup.
                else hostWarn("claude-sdk", "process exited", { ...fields, stderrBytes: stderr().length })
                resolve()
                // The SDK's stream reports the exit with Claude's own words,
                // unless a process Claude started still holds its output open.
                setTimeout(() => processGone(stderrDetail(stderr()) ||
                  `Claude Code exited${signal ? ` on ${signal}` : code === null ? "" : ` with code ${code}`}`), PROCESS_EXIT_GRACE_MS).unref()
              })
              child.once("error", () => resolve())
            })
            void exited.then(disposeApprovals)
            return child
          },
          canUseTool: permissions.tool,
          onElicitation: permissions.elicitation,
          onUserDialog: permissions.dialog,
          supportedDialogKinds: [...CLAUDE_DIALOG_KINDS],
        },
      }) } catch (error) {
        await disposeApprovals()
        const message = error instanceof Error ? error.message : String(error)
        const evidence = await authDiagnostics.failureEvidence(message)
        throw evidence ? new ProviderFailureError(message, evidence, { cause: error }) : error
      }
      processGone = (detail) => {
        const nativeText = stderrDetail(startupStderr())
        void disconnect(engine, live, detail, { evidence: providerExitEvidence(nativeText), ...(nativeText && { nativeText }) })
      }
      const context = launchContext("claude-agent-sdk", CLAUDE_NATIVE_IDENTITY, account, config.pathToClaudeCodeExecutable)
      const live: Live = {
        ...skills && { skills },
        observeUsage: options.observeUsage,
        query,
        exited: () => exited,
        endedForMemory: () => endedForMemory(claudeChild),
        end: () => (claudeChild ? closeProviderProcess(claudeChild) : exited),
        input,
        permissions,
        approvals,
        disposeApprovals,
        authDiagnostics,
        transcript,
        emit: options.emit,
        decoder,
        stream: nativeStream("claude", options.conversationId, () => ({ settings: { model: options.tuning?.model ?? null } }), dependencies.streams, () => live.state.nativeId),
        agents: new ClaudeAgents(options.observedAgents),
        told: new Map(),
        foreground: new Set(),
        outputs: dependencies.outputs,
        waited: { queued: 0 },
        prompts: [],
        requests: new ClaudeRequests(),
        capabilities: new Set(),
        receipts: new Map(),
        closed: false,
        steered: false,
        finishing: false,
        goals: false,
        tuned: launchTuning(options.tuning),
        state: {
          executionContext: context,
          id: options.conversationId,
          harness: "claude",
          cwd,
          title: options.title,
          nativeId: options.fork
            ? options.conversationId
            : (options.resume ?? options.conversationId),
          status: "starting",
          connection: "starting",
          modes: CLAUDE_MODES,
          currentMode: null,
          configOptions: [],
          settings: options.tuning,
        },
      }
      sessions.set(live.state.id, live)
      void pump(engine, live)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const initialization = providerCall(query.initializationResult())
        const initialized = await trace.step("sdk-initialization", () => Promise.race([
          initialization,
          spawned.then((watch) => watch.step("SDK initialization", initialization)),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new HostFailureError("launch-stalled", `Claude did not finish SDK initialization within ${STARTUP_TOTAL_MS / 1000} s`)),
              STARTUP_TOTAL_MS
            )
          }),
        ]))
        if (live.closed)
          throw new Error("Claude disconnected during initialization")
        // A resumed session's hooks have not reported its transcript yet, and
        // recovery refuses a reopened session that names no source.
        if (options.resume) await trace.step("session-resume", () => transcript.locate(live.state.nativeId))
        if (live.closed)
          throw new Error("Claude disconnected during initialization")
        transcriptTail(live)
        engine.patch(live, {
          executionContext: {
            ...(live.state.executionContext ?? context),
            identity: reportedIdentity(initialized.account.email, initialized.account.apiProvider ?? "firstParty", CLAUDE_NATIVE_IDENTITY.via),
          },
          status: "ready",
          connection: "connected",
          nativePath: transcript.path,
        })
        hostLog("claude-sdk", "initialized", {
          conversation: conversationId, ms: Date.now() - startedAt,
          steps: startupWatch?.summary(),
        })
        if (options.resume) void reportGoal(live)
        return live.state
      } catch (error) {
        if (!(error instanceof HostFailureError) && error instanceof Error) authDiagnostics.failure(error.message)
        hostWarn("claude-sdk", "initialization failed", {
          conversation: conversationId, ms: Date.now() - startedAt,
          spawned: startupWatch !== undefined, steps: startupWatch?.summary(),
        })
        stop(live)
        if (error instanceof HostFailureError) throw error
        // The SDK's own "process exited" can win the race with the watch; what
        // Claude printed is the cause either way.
        const detail = stderrDetail(startupStderr())
        const message = error instanceof Error ? error.message : String(error)
        const combined = detail && !message.includes(detail) ? `${message}: ${detail}` : message
        const evidence = await authDiagnostics.failureEvidence(combined)
        if (evidence) throw new ProviderFailureError(combined, evidence, { cause: error })
        throw combined !== message ? new ProviderFailureError(combined, providerTextEvidence(detail), { cause: error }) : error
      } finally {
        startupFinished = true
        clearTimeout(timer)
        startupWatch?.dispose()
      }
    },
    async prompt(id, text, attachments, settings, dispatch) {
      const { live, content } = await preparePromptAsync(dispatch, async () => {
        const live = requireLive(id)
        if (live.state.status === "running")
          throw new TurnInProgressError("Claude")
        const content = await claudeInputContent(text, attachments)
        liveStep(live.state.id, "claude prompt prepared")
        try { await tune(live, settings) } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          const evidence = await live.authDiagnostics.failureEvidence(message)
          if (evidence) throw new ProviderFailureError(message, evidence, { cause: error })
          throw error
        }
        return { live, content }
      })
      preparePrompt(dispatch, () => {
        const current = requireLive(id)
        if (current !== live) throw new Error("Claude changed while preparing the prompt")
        // A turn Claude started itself while the message was prepared (a notice of background work it found ended).
        if (current.state.status === "running") throw new TurnInProgressError("Claude")
      })
      const uuid = dispatch.attemptId
      // Before the input queue holds it: its consumer takes what it holds even if the prompt then fails.
      handOff(dispatch, { kind: "submitted", source: "sdk-input", correlationId: uuid })
      live.promptReceipt = { id: uuid, dispatch }
      live.awaitingTurn = uuid
      // The input queue refuses before holding the message, so a refusal
      // means Claude never saw it; the turn is marked running only once it
      // is queued. Its consumer resumes after this synchronous section.
      try {
        preparePrompt(dispatch, () => live.input.send({
          type: "user",
          uuid,
          session_id: live.state.nativeId,
          parent_tool_use_id: null,
          message: { role: "user", content },
        }))
      } catch (error) {
        live.promptReceipt = undefined
        live.awaitingTurn = undefined
        throw error
      }
      live.stream?.prompted({ text, shown: dispatch.shown, shownAt: dispatch.shownAt, attachments })
      // A command may set the reasoning level or the fast lane in the process itself: the next selection is set whole.
      if (text.trimStart().startsWith("/")) live.tuned = undefined
      if (GOAL_COMMAND.test(text)) {
        live.goals = true
        const condition = claudeGoalLine(text)
        if (condition !== undefined) live.goalCondition = condition ?? undefined
      }
      live.decoder.startTurn()
      live.transcript.reset()
      // With no background work, nothing this turn writes is read: the reader starts again where the turn does.
      if (!armed(live)) live.tail?.skip()
      engine.patch(live, {
        status: "running",
        nativeForkId: undefined,
        nativeRunId: uuid,
        lastStop: undefined,
        error: undefined,
        failureEvidence: undefined,
      })
      engine.emitUpdate(live, { kind: "user", text })
    },
    // Seen with the Agent SDK 0.3.314 (`scripts/probe-steer-semantics.ts`): steered 4 s into a 15 s command, the model
    // heard it in the request after the command returned, and a Stop ended the turn in 0.2 s. Measured again
    // 2026-11-03: heard 11.2 s after the steer, stopped in 0.1 s. The person's steer restarts the turn.
    steering: { kind: "supported", lands: "step", landing: "restart", hears: "at its next step, once the command or subagent it's running returns", via: "A message sent while a turn runs joins the running query and is read at its next step.", async steer(id, input) {
      const live = requireLive(id)
      const content = await claudeInputContent(input.text, input.attachments)
      if (
        live.closed ||
        live.finishing ||
        live.state.status !== "running" ||
        live.state.nativeRunId !== input.expectedRunId
      )
        return {
          kind: "not-accepted",
          reason: "The Claude turn has already changed",
        }
      const uuid = randomUUID()
      const receipt = new Promise<ProviderSteerResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          live.receipts.delete(uuid)
          reject(
            new Error(
              "Claude has not confirmed steering delivery. Do not resend automatically."
            )
          )
        }, dependencies.receiptTimeoutMs ?? 120_000)
        live.receipts.set(uuid, { text: input.text, shown: input.shown, resolve, reject, timer })
      })
      try {
        live.input.send({
          type: "user",
          uuid,
          session_id: live.state.nativeId,
          parent_tool_use_id: null,
          priority: "now",
          message: { role: "user", content },
        })
        live.steered = true
      } catch (error) {
        const pending = live.receipts.get(uuid)
        if (pending) {
          clearTimeout(pending.timer)
          live.receipts.delete(uuid)
          pending.reject(
            error instanceof Error ? error : new Error(String(error))
          )
        }
      }
      return receipt
    } },
    compaction: { kind: "supported", async start(id, actionId) {
      const live = requireLive(id)
      if (live.state.status === "running")
        throw new Error("Wait for Claude to finish before compacting")
      const uuid = randomUUID()
      live.compaction = { actionId, runId: uuid, confirmed: false }
      engine.patch(live, {
        status: "running",
        nativeRunId: uuid,
        lastStop: undefined,
        error: undefined,
        failureEvidence: undefined,
      })
      live.input.send({
        type: "user",
        uuid,
        session_id: live.state.nativeId,
        parent_tool_use_id: null,
        message: { role: "user", content: "/compact" },
      })
    } },
    // `summary` answers from the last response's usage without a token-count request per category.
    attachments: {
      images: { kind: "inline", via: "A base64 `image` block of a PNG, JPEG, GIF or WebP under 20 MB, read from the staged file (`claudeInputContent`)." },
      files: { kind: "text", via: "The staged file's name, type and path, appended to the prompt's words; its folder's reads allowed at launch (`Read(//<folder>/**)`), so its model reads it unasked." },
    },
    contextBreakdown: { kind: "itemized", via: "The Agent SDK's `getContextUsage`, by category.", async read(id) {
      const { query } = requireLive(id)
      if (!query.getContextUsage) throw new Error("This Claude session cannot itemize its context")
      return claudeContextBreakdown(await providerCall(query.getContextUsage({ detail: "summary" })))
    } },
    async permission(id, requestId, response, dispatch) {
      dispatch.assertCurrent()
      const live = sessions.get(id)
      dispatch.report(live ? live.permissions.respond(requestId, response)
        : { kind: "not-submitted", pending: false, reason: "request-ended" })
    },
    async skillsChanged(id) {
      const live = sessions.get(id)
      const reload = live?.query.reloadPlugins
      if (!live?.skills || !reload || live.closed) return
      await live.skills()
      // Plugins are read again at once, mid-turn too: a skill made this turn is the agent's next step's.
      await providerCall(reload.call(live.query))
    },
    async setMode(id, modeId) {
      const live = requireLive(id)
      const mode = ClaudeModeSchema.parse(modeId)
      const left = ClaudeModeSchema.safeParse(live.state.currentMode).data
      if (mode === "plan" && left && left !== "plan") live.permissions.planReturn = left
      await providerCall(live.query.setPermissionMode(mode))
      engine.patch(live, { currentMode: mode })
    },
    async cancel(id) {
      const live = requireLive(id)
      // Where Stop closes the process (`keepStopped` couldn't keep it) it exits non-zero; this line is what tells that
      // exit from a crash in the log.
      hostLog("claude-sdk", "stop requested", { conversation: id, approvalsOpen: live.permissions.open })
      // Stopped, Mako's message waiting behind a turn of Claude's own won't run: the stop's result ends it.
      live.awaitingTurn = undefined
      const kept = await keepStopped(engine, live, dependencies.stopKeptMs ?? STOP_KEPT_MS)
      if (kept === "kept") return
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        // An interrupt the CLI already took isn't asked again: only the close is left.
        if (kept === "unasked") await Promise.race([
          live.query.interrupt(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  new Error(
                    "Claude interrupt timed out; the process was closed"
                  )
                ),
              dependencies.interruptTimeoutMs ?? 20_000
            )
          }),
        ])
      } finally {
        clearTimeout(timer)
        // A CLI that can't drop what it had queued on an interrupt, or didn't answer one in time, leaves SDK-queued
        // input behind. Closing its process makes Stop definitive; the next prompt resumes the same native session.
        hostLog("claude-sdk", "stop closes the process", { conversation: id, why: kept })
        stop(live)
        await live.end()
        // A first turn stopped early has no hook-reported transcript; the next prompt resumes from this one.
        const nativePath = await live.transcript.locate(live.state.nativeId)
        // The interrupt's own `error_during_execution` result may have settled
        // the turn as failed first; Stop ends it interrupted.
        engine.patch(live, {
          nativePath,
          status: "ready",
          connection: "disconnected",
          lastStop: "interrupted",
          error: undefined,
          failureEvidence: undefined,
          backgroundTasks: 0,
        })
      }
    },
    async close(id) {
      starting.delete(id)
      dependencies.writeHolds?.forget(id)
      const live = sessions.get(id)
      if (!live) return
      stop(live)
      // Kept until its process is gone: a close that can't say so rejects, and the next one tries again.
      await live.end()
      if (sessions.get(id) === live) sessions.delete(id)
      await live.disposeApprovals()
    },
  }
}
